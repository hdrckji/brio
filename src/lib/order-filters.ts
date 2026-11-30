import type { Prisma } from "@/generated/prisma/client";
import { ORDER_STATUS_LABELS, localToDate } from "./format";

/** Filtres de la liste des commandes de l'admin (paramètres d'URL, repris tels quels par l'archivage groupé). */
export const ORDER_FILTER_KEYS = ["q", "statut", "point", "jour", "paiement", "archives"] as const;
export type OrderFilters = Record<(typeof ORDER_FILTER_KEYS)[number], string>;

export function readOrderFilters(get: (key: string) => unknown): OrderFilters {
  const out = {} as OrderFilters;
  for (const k of ORDER_FILTER_KEYS) {
    const v = get(k);
    out[k] = typeof v === "string" ? v : "";
  }
  return out;
}

/** Une recherche porte aussi sur les archives : on doit pouvoir retrouver une commande rangée par sa référence. */
export function archiveScope(f: OrderFilters): "active" | "archived" | "all" {
  if (f.archives === "1") return "archived";
  if (f.archives === "ALL" || f.q) return "all";
  return "active";
}

/** Condition Prisma des filtres, hors archivage. */
export function orderWhere(f: OrderFilters): Prisma.OrderWhereInput {
  const where: Prisma.OrderWhereInput = {};
  if (f.statut && f.statut in ORDER_STATUS_LABELS) where.status = f.statut as keyof typeof ORDER_STATUS_LABELS;
  else if (f.statut !== "ALL") where.status = { not: "CANCELLED" };
  const slotFilter: Prisma.PickupSlotWhereInput = {};
  if (f.point) slotFilter.pickupPointId = f.point;
  if (/^\d{4}-\d{2}-\d{2}$/.test(f.jour)) {
    const start = localToDate(f.jour, "00:00");
    slotFilter.startsAt = { gte: start, lt: new Date(start.getTime() + 86_400_000) };
  }
  if (Object.keys(slotFilter).length) where.pickupSlot = slotFilter;
  if (f.paiement === "TRANSFER_PENDING") Object.assign(where, { paymentMethod: "TRANSFER", paymentStatus: "PENDING" });
  if (f.q)
    where.OR = [
      { reference: { contains: f.q, mode: "insensitive" } },
      { customerName: { contains: f.q, mode: "insensitive" } },
      { email: { contains: f.q, mode: "insensitive" } },
      { phone: { contains: f.q } },
    ];
  return where;
}

/** Commandes payées, pas encore archivées, parmi celles que les filtres affichent. */
export function archivableWhere(f: OrderFilters): Prisma.OrderWhereInput {
  return { AND: [orderWhere(f), { archivedAt: null, paymentStatus: "PAID" }] };
}
