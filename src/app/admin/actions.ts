"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { OrderStatus } from "@/generated/prisma/client";
import { checkPassword, createSession, destroySession, requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { fullOrderInclude, sendOrderCancelled, sendOrderReady, sendTestEmail } from "@/lib/emails";
import { sniffImageMime } from "@/lib/images";
import { archivableWhere, readOrderFilters } from "@/lib/order-filters";
import { markOrderPaidManually } from "@/lib/orders";
import { clientIp, record, reset, retryAfter, waitLabel } from "@/lib/rate-limit";
import { addSlots, removeSlot, SlotError } from "@/lib/slots";
import { saveSettings, SETTING_DEFAULTS, type SettingKey } from "@/lib/settings";

export type FormState = { error?: string; ok?: string } | null;

/* ---------- Authentification ---------- */

// Échecs de connexion tolérés par fenêtre de 15 minutes : par adresse IP, et au total
// (le plafond global borne une attaque répartie sur de nombreuses adresses).
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_PER_IP = 5;
const LOGIN_MAX_GLOBAL = 100;

export async function login(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!process.env.ADMIN_PASSWORD) return { error: "ADMIN_PASSWORD n'est pas configuré sur le serveur." };
  const ipKey = `login:ip:${await clientIp()}`;
  const wait = Math.max(await retryAfter(ipKey, LOGIN_MAX_PER_IP), await retryAfter("login:global", LOGIN_MAX_GLOBAL));
  if (wait > 0) return { error: `Trop de tentatives. Réessayez dans ${waitLabel(wait)}.` };
  if (!checkPassword(String(formData.get("password") ?? ""))) {
    await record(ipKey, LOGIN_WINDOW_MS);
    await record("login:global", LOGIN_WINDOW_MS);
    return { error: "Mot de passe incorrect." };
  }
  await reset(ipKey);
  await createSession();
  redirect("/admin");
}

export async function logout() {
  await destroySession();
  redirect("/admin/login");
}

/* ---------- Produits ---------- */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function parsePrice(raw: FormDataEntryValue | string | null) {
  const n = Number(String(raw ?? "").replace(",", ".").trim());
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

export async function saveProduct(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const priceCents = parsePrice(formData.get("price"));
  if (!name) return { error: "Le nom est obligatoire." };
  if (priceCents === null) return { error: "Prix invalide." };

  const data: {
    name: string;
    description: string;
    priceCents: number;
    sortOrder: number;
    active: boolean;
    imageData?: Uint8Array<ArrayBuffer> | null;
    imageMime?: string | null;
    imageVersion?: { increment: number };
  } = {
    name,
    priceCents,
    description: String(formData.get("description") ?? "").trim(),
    sortOrder: Number(formData.get("sortOrder") || 0) || 0,
    active: formData.get("active") === "on",
  };

  const image = formData.get("image");
  if (image instanceof File && image.size > 0) {
    if (image.size > MAX_IMAGE_BYTES) return { error: "Image trop lourde (5 Mo max)." };
    const bytes = new Uint8Array(await image.arrayBuffer());
    // Le type est déduit du contenu : celui annoncé par le navigateur n'est pas fiable (un SVG peut contenir du script).
    const mime = sniffImageMime(bytes);
    if (!mime) return { error: "Format non pris en charge : utilisez une photo JPG, PNG, WebP, GIF ou AVIF." };
    data.imageData = bytes;
    data.imageMime = mime;
    data.imageVersion = { increment: 1 };
  } else if (formData.get("removeImage") === "on") {
    data.imageData = null;
    data.imageMime = null;
    data.imageVersion = { increment: 1 };
  }

  // Déclinaisons (goûts) : envoyées en JSON par l'éditeur
  let variants: { id?: string; name: string; priceCents: number | null; active: boolean; sortOrder: number }[];
  try {
    const raw = z
      .array(z.object({ id: z.string().optional(), name: z.string(), price: z.string(), active: z.boolean() }))
      .parse(JSON.parse(String(formData.get("variants") || "[]")));
    variants = [];
    for (const [i, v] of raw.entries()) {
      const name = v.name.trim();
      if (!name) continue;
      let variantPrice: number | null = null;
      if (v.price.trim()) {
        variantPrice = parsePrice(v.price);
        if (variantPrice === null) return { error: `Prix invalide pour le goût « ${name} ».` };
      }
      variants.push({ id: v.id, name, priceCents: variantPrice, active: v.active, sortOrder: i });
    }
  } catch {
    return { error: "Liste des goûts invalide." };
  }
  if (new Set(variants.map((v) => v.name.toLowerCase())).size !== variants.length)
    return { error: "Deux goûts portent le même nom." };

  await db.$transaction(async (tx) => {
    const product = id
      ? await tx.product.update({ where: { id }, data })
      : await tx.product.create({ data: { ...data, imageVersion: data.imageData ? 1 : 0 } });
    const keep = variants.filter((v) => v.id).map((v) => v.id!);
    // Les goûts retirés sont supprimés ; les commandes passées gardent leur nom (variantName).
    await tx.productVariant.deleteMany({ where: { productId: product.id, id: { notIn: keep } } });
    for (const v of variants) {
      const values = { name: v.name, priceCents: v.priceCents, active: v.active, sortOrder: v.sortOrder };
      if (v.id) await tx.productVariant.update({ where: { id: v.id, productId: product.id }, data: values });
      else await tx.productVariant.create({ data: { ...values, productId: product.id } });
    }
  });

  revalidatePath("/", "layout");
  redirect("/admin/produits");
}

export async function deleteProduct(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id"));
  // Les lignes de commande gardent le nom et le prix ; le lien produit passe à null.
  await db.product.delete({ where: { id } });
  revalidatePath("/", "layout");
  redirect("/admin/produits");
}

/* ---------- Points de retrait ---------- */

export async function savePickupPoint(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const data = {
    name: String(formData.get("name") ?? "").trim(),
    address: String(formData.get("address") ?? "").trim(),
    details: String(formData.get("details") ?? "").trim(),
    sortOrder: Number(formData.get("sortOrder") || 0) || 0,
    active: formData.get("active") === "on",
  };
  if (!data.name || !data.address) return { error: "Nom et adresse sont obligatoires." };
  if (id) {
    await db.pickupPoint.update({ where: { id }, data });
    revalidatePath("/admin/points", "layout");
    return { ok: "Point de retrait enregistré." };
  }
  await db.pickupPoint.create({ data });
  // Retour à la liste, où l'on ajoute directement ses créneaux.
  revalidatePath("/admin/points", "layout");
  redirect("/admin/points");
}

export async function deletePickupPoint(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id"));
  const orders = await db.order.count({ where: { pickupSlot: { pickupPointId: id } } });
  if (orders > 0) {
    // On ne supprime pas l'historique : on désactive.
    await db.pickupPoint.update({ where: { id }, data: { active: false } });
  } else {
    await db.pickupPoint.delete({ where: { id } });
  }
  redirect("/admin/points");
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Ajoute un créneau par jour choisi (ou plusieurs, si la plage est découpée). */
export async function addSlotsAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const pickupPointId = String(formData.get("pickupPointId") ?? "");
  if (!pickupPointId) return { error: "Point de retrait manquant." };
  const split = String(formData.get("splitMinutes") ?? "").trim();
  try {
    const r = await addSlots(
      pickupPointId,
      {
        days: formData.getAll("days").map(String),
        startTime: String(formData.get("startTime") ?? ""),
        endTime: String(formData.get("endTime") ?? ""),
        splitMinutes: split ? Number(split) : null,
      },
      Number(formData.get("capacity") || 10),
    );
    revalidatePath("/admin/points", "layout");
    const parts = [
      r.created > 0 && `${plural(r.created, "créneau ajouté", "créneaux ajoutés")}`,
      r.reopened > 0 && `${plural(r.reopened, "créneau rouvert", "créneaux rouverts")}`,
      r.alreadyThere > 0 && `${plural(r.alreadyThere, "existait déjà", "existaient déjà")}`,
    ].filter(Boolean);
    return { ok: `${parts.join(", ")}.` };
  } catch (err) {
    if (err instanceof SlotError) return { error: err.message };
    throw err;
  }
}

export async function removeSlotAction(formData: FormData) {
  await requireAdmin();
  await removeSlot(String(formData.get("id")));
  revalidatePath("/admin/points", "layout");
}

export async function reopenSlot(formData: FormData) {
  await requireAdmin();
  await db.pickupSlot.updateMany({ where: { id: String(formData.get("id")) }, data: { active: true } });
  revalidatePath("/admin/points", "layout");
}

/** Appelée directement depuis le champ « commandes max » d'un créneau. */
export async function setSlotCapacity(id: string, capacity: number): Promise<FormState> {
  await requireAdmin();
  if (typeof id !== "string" || !Number.isInteger(capacity) || capacity < 1 || capacity > 10_000)
    return { error: "Nombre invalide : 1 au minimum." };
  await db.pickupSlot.updateMany({ where: { id }, data: { capacity } });
  revalidatePath("/admin/points", "layout");
  return { ok: "Enregistré." };
}

export async function deleteAllSlots(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const pickupPointId = String(formData.get("pickupPointId") ?? "");
  if (!pickupPointId) return { error: "Point de retrait manquant." };
  // Comme pour un créneau seul : ceux qui ont des commandes (même annulées) sont fermés, pas supprimés.
  const [deleted, , kept] = await db.$transaction([
    db.pickupSlot.deleteMany({ where: { pickupPointId, orders: { none: {} } } }),
    db.pickupSlot.updateMany({ where: { pickupPointId }, data: { active: false } }),
    db.pickupSlot.count({ where: { pickupPointId } }),
  ]);
  revalidatePath("/admin/points", "layout");
  return {
    ok: `${deleted.count} créneau(x) supprimé(s).${kept > 0 ? ` ${kept} créneau(x) avec des commandes conservé(s) et fermé(s).` : ""}`,
  };
}

/* ---------- Commandes ---------- */

export async function setOrderStatus(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id"));
  const status = String(formData.get("status")) as OrderStatus;
  const notify = formData.get("notify") === "on";
  if (!["CONFIRMED", "READY", "PICKED_UP", "CANCELLED"].includes(status)) return;
  const order = await db.order.update({ where: { id }, data: { status }, include: fullOrderInclude });
  if (notify && status === "READY") await sendOrderReady(order);
  if (notify && status === "CANCELLED") await sendOrderCancelled(order);
  revalidatePath(`/admin/commandes/${id}`);
}

export async function markPaid(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id"));
  await markOrderPaidManually(id);
  revalidatePath(`/admin/commandes/${id}`);
}

export async function markPickedUpAndPaid(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id"));
  await db.order.update({ where: { id }, data: { status: "PICKED_UP", paymentStatus: "PAID" } });
  revalidatePath(`/admin/commandes/${id}`);
}

/** Archiver ne fait que ranger la commande hors de la liste : elle reste comptée partout ailleurs. */
export async function setOrderArchived(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id"));
  const archive = formData.get("archived") === "1";
  await db.order.updateMany({
    where: archive ? { id, archivedAt: null, paymentStatus: "PAID" } : { id },
    data: { archivedAt: archive ? new Date() : null },
  });
  revalidatePath(`/admin/commandes/${id}`);
  revalidatePath("/admin/commandes");
}

/** Archive d'un coup les commandes payées que les filtres de la liste affichent. */
export async function archivePaidOrders(formData: FormData) {
  await requireAdmin();
  const filters = readOrderFilters((k) => formData.get(k));
  await db.order.updateMany({ where: archivableWhere(filters), data: { archivedAt: new Date() } });
  revalidatePath("/admin/commandes");
}

/* ---------- Paramètres ---------- */

const BOOL_KEYS: SettingKey[] = ["shopOpen", "reminderEnabled", "paymentStripe", "paymentTransfer", "paymentCash"];

export async function updateSettings(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const values: Partial<Record<SettingKey, string>> = {};
  for (const key of Object.keys(SETTING_DEFAULTS) as SettingKey[]) {
    if (BOOL_KEYS.includes(key)) values[key] = formData.get(key) === "on" ? "true" : "false";
    else values[key] = String(formData.get(key) ?? "").trim();
  }
  const lead = Number(values.leadTimeHours);
  if (!Number.isFinite(lead) || lead < 0) return { error: "Délai minimum invalide." };
  const reminderHour = Number(values.reminderHour);
  if (!Number.isInteger(reminderHour) || reminderHour < 0 || reminderHour > 23)
    return { error: "Heure du rappel invalide : un nombre entier entre 0 et 23." };
  if (!values.shopName) return { error: "Le nom de la boutique est obligatoire." };
  await saveSettings(values);
  revalidatePath("/", "layout");
  return { ok: "Paramètres enregistrés." };
}

export async function sendTestEmailAction(_prev: FormState, formData: FormData): Promise<FormState> {
  await requireAdmin();
  const to = String(formData.get("testEmail") ?? "").trim();
  if (!z.email().safeParse(to).success) return { error: "Adresse email invalide." };
  try {
    await sendTestEmail(to);
  } catch (err) {
    console.error("Échec du mail test", err);
    return { error: `Échec de l'envoi : ${err instanceof Error ? err.message : String(err)}` };
  }
  return { ok: `Email de test envoyé à ${to}. Pense à regarder dans les spams.` };
}
