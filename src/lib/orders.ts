import "server-only";
import { randomInt } from "node:crypto";
import { db } from "./db";
import { fullOrderInclude, sendOrderConfirmation, sendPaymentReceived } from "./emails";
import { dayKey, formatDate, formatDayShort, formatTime } from "./format";
import { getSettings } from "./settings";

/** Durée pendant laquelle une commande Stripe non payée bloque une place. */
export const STRIPE_HOLD_MINUTES = 40;

const ACTIVE_STATUSES = ["AWAITING_PAYMENT", "CONFIRMED", "READY", "PICKED_UP"] as const;

export function generateReference() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += alphabet[randomInt(alphabet.length)];
  return `BR-${s}`;
}

/** Annule les commandes Stripe abandonnées pour libérer les créneaux. */
export async function releaseAbandonedOrders() {
  await db.order.updateMany({
    where: {
      status: "AWAITING_PAYMENT",
      createdAt: { lt: new Date(Date.now() - STRIPE_HOLD_MINUTES * 60_000) },
    },
    data: { status: "CANCELLED" },
  });
}

export async function getBookableSlots() {
  await releaseAbandonedOrders();
  const settings = await getSettings();
  const minStart = new Date(Date.now() + Number(settings.leadTimeHours || 24) * 3_600_000);
  const points = await db.pickupPoint.findMany({
    where: { active: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      slots: {
        where: { active: true, startsAt: { gte: minStart } },
        orderBy: { startsAt: "asc" },
        include: { _count: { select: { orders: { where: { status: { in: [...ACTIVE_STATUSES] } } } } } },
      },
    },
  });
  return points.map((p) => ({
    id: p.id,
    name: p.name,
    address: p.address,
    details: p.details,
    slots: p.slots.map((s) => ({
      id: s.id,
      day: dayKey(s.startsAt),
      dayLabel: formatDate(s.startsAt),
      dayShort: formatDayShort(s.startsAt),
      timeLabel: `${formatTime(s.startsAt)} – ${formatTime(s.endsAt)}`,
      remaining: Math.max(0, s.capacity - s._count.orders),
    })),
  }));
}

export type CreateOrderInput = {
  customerName: string;
  email: string;
  phone: string;
  note: string;
  pickupSlotId: string;
  paymentMethod: "STRIPE" | "TRANSFER" | "CASH";
  items: { productId: string; variantId?: string | null; quantity: number }[];
};

export class OrderError extends Error {}

/** Nombre d'essais d'une commande quand plusieurs clients visent le même créneau au même instant. */
const PLACE_ATTEMPTS = 4;

/**
 * Conflit entre deux transactions sérialisables (Postgres 40001).
 * Prisma l'annonce avec le code P2034 ; avec l'adaptateur pg, l'erreur du pilote arrive telle quelle.
 */
export function isSerializationConflict(err: unknown) {
  for (let e: unknown = err, depth = 0; typeof e === "object" && e !== null && depth < 4; depth++) {
    const o = e as { code?: unknown; originalCode?: unknown; kind?: unknown; cause?: unknown };
    if (o.code === "P2034" || o.code === "40001" || o.originalCode === "40001" || o.kind === "TransactionWriteConflict") return true;
    e = o.cause;
  }
  return false;
}

export async function createOrder(input: CreateOrderInput) {
  await releaseAbandonedOrders();
  const settings = await getSettings();
  if (settings.shopOpen !== "true") throw new OrderError("Les commandes sont actuellement fermées.");

  // Regroupe les lignes identiques (même produit et même déclinaison)
  const quantities = new Map<string, { productId: string; variantId: string | null; quantity: number }>();
  for (const it of input.items) {
    if (it.quantity <= 0) continue;
    const variantId = it.variantId || null;
    const key = `${it.productId}:${variantId ?? ""}`;
    const line = quantities.get(key) ?? { productId: it.productId, variantId, quantity: 0 };
    line.quantity += it.quantity;
    quantities.set(key, line);
  }
  if (quantities.size === 0) throw new OrderError("Votre panier est vide.");

  const productIds = [...new Set([...quantities.values()].map((l) => l.productId))];
  const products = await db.product.findMany({
    where: { id: { in: productIds }, active: true },
    include: { variants: { where: { active: true } } },
  });
  const byId = new Map(products.map((p) => [p.id, p]));

  const items = [...quantities.values()].map((line) => {
    const product = byId.get(line.productId);
    if (!product) throw new OrderError("Un article de votre panier n'est plus disponible. Merci de vérifier votre panier.");
    let variant = null;
    if (product.variants.length > 0) {
      variant = product.variants.find((v) => v.id === line.variantId);
      if (!variant)
        throw new OrderError(`Le choix « ${product.name} » de votre panier n'est plus disponible. Retirez-le puis ajoutez-le à nouveau.`);
    } else if (line.variantId) {
      throw new OrderError(`« ${product.name} » a changé depuis votre ajout au panier. Retirez-le puis ajoutez-le à nouveau.`);
    }
    return {
      productId: product.id,
      productName: product.name,
      variantId: variant?.id ?? null,
      variantName: variant?.name ?? "",
      unitPriceCents: variant?.priceCents ?? product.priceCents,
      quantity: line.quantity,
    };
  });
  const totalCents = items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0);
  const minStart = new Date(Date.now() + Number(settings.leadTimeHours || 24) * 3_600_000);

  // Transaction sérialisable : deux clients ne peuvent pas prendre la dernière place en même temps.
  // Quand deux commandes se croisent, Postgres en refuse une : on la rejoue, elle voit alors l'état à jour
  // (créneau complet ou encore libre).
  const place = () =>
    db.$transaction(
      async (tx) => {
        const slot = await tx.pickupSlot.findUnique({
          where: { id: input.pickupSlotId },
          include: { pickupPoint: true },
        });
        if (!slot || !slot.active || !slot.pickupPoint.active)
          throw new OrderError("Ce créneau de retrait n'est pas disponible.");
        if (slot.startsAt < minStart)
          throw new OrderError(`Les commandes doivent être passées au moins ${settings.leadTimeHours} h avant le retrait.`);
        const taken = await tx.order.count({
          where: { pickupSlotId: slot.id, status: { in: [...ACTIVE_STATUSES] } },
        });
        if (taken >= slot.capacity) throw new OrderError("Ce créneau est complet, merci d'en choisir un autre.");

        return tx.order.create({
          data: {
            reference: generateReference(),
            customerName: input.customerName,
            email: input.email,
            phone: input.phone,
            note: input.note,
            pickupSlotId: slot.id,
            paymentMethod: input.paymentMethod,
            status: input.paymentMethod === "STRIPE" ? "AWAITING_PAYMENT" : "CONFIRMED",
            totalCents,
            items: { create: items },
          },
          include: fullOrderInclude,
        });
      },
      { isolationLevel: "Serializable" },
    );

  let order: Awaited<ReturnType<typeof place>> | undefined;
  for (let attempt = 1; !order; attempt++) {
    try {
      order = await place();
    } catch (err) {
      if (!isSerializationConflict(err)) throw err;
      if (attempt >= PLACE_ATTEMPTS) throw new OrderError("Ce créneau vient d'être très demandé, merci de réessayer.");
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.random() * 60));
    }
  }

  if (order.status === "CONFIRMED") await sendOrderConfirmation(order);
  return order;
}

/** Idempotent : appelé par le webhook Stripe et par la page de retour. */
export async function markStripeOrderPaid(orderId: string, sessionId: string) {
  const updated = await db.order.updateMany({
    where: { id: orderId, stripeSessionId: sessionId, paymentStatus: "PENDING" },
    data: { paymentStatus: "PAID" },
  });
  if (updated.count === 0) return;
  // Si la commande avait été libérée entre-temps, on la réactive : le client a payé.
  await db.order.updateMany({
    where: { id: orderId, status: { in: ["AWAITING_PAYMENT", "CANCELLED"] } },
    data: { status: "CONFIRMED" },
  });
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: fullOrderInclude });
  await sendOrderConfirmation(order);
}

export async function markOrderPaidManually(orderId: string) {
  const updated = await db.order.updateMany({
    where: { id: orderId, paymentStatus: "PENDING" },
    data: { paymentStatus: "PAID" },
  });
  if (updated.count === 0) return;
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: fullOrderInclude });
  if (order.paymentMethod === "TRANSFER") await sendPaymentReceived(order);
}
