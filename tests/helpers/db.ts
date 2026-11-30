import { db } from "@/lib/db";
import type { CreateOrderInput } from "@/lib/orders";

export { db };

/** Vide toutes les tables. À appeler dans un beforeEach. */
export async function resetDb() {
  if (!/test/.test(new URL(process.env.DATABASE_URL!).pathname)) throw new Error("Refus de vider une base qui n'est pas une base de test.");
  await db.$executeRawUnsafe(
    `TRUNCATE "OrderItem", "Order", "PickupSlot", "PickupPoint", "ProductVariant", "Product", "Setting", "RateLimit" CASCADE`,
  );
}

const HOUR = 3_600_000;
export const hoursFromNow = (h: number) => new Date(Date.now() + h * HOUR);

export async function makeProduct(data: { name?: string; priceCents?: number; active?: boolean; variants?: { name: string; priceCents?: number | null; active?: boolean }[] } = {}) {
  return db.product.create({
    data: {
      name: data.name ?? "Stollen",
      priceCents: data.priceCents ?? 1200,
      active: data.active ?? true,
      variants: { create: (data.variants ?? []).map((v, i) => ({ name: v.name, priceCents: v.priceCents ?? null, active: v.active ?? true, sortOrder: i })) },
    },
    include: { variants: { orderBy: { sortOrder: "asc" } } },
  });
}

export async function makePoint(data: { name?: string; active?: boolean } = {}) {
  return db.pickupPoint.create({ data: { name: data.name ?? "Atelier", address: "12 rue du Four", active: data.active ?? true } });
}

/** Créneau d'une heure ; par défaut dans 3 jours, 4 places, sur un nouveau point de retrait. */
export async function makeSlot(data: { startsAt?: Date; capacity?: number; active?: boolean; pickupPointId?: string } = {}) {
  const pickupPointId = data.pickupPointId ?? (await makePoint()).id;
  const startsAt = data.startsAt ?? hoursFromNow(72);
  return db.pickupSlot.create({
    data: { pickupPointId, startsAt, endsAt: new Date(startsAt.getTime() + HOUR), capacity: data.capacity ?? 4, active: data.active ?? true },
  });
}

export function orderInput(data: Partial<CreateOrderInput> & Pick<CreateOrderInput, "pickupSlotId" | "items">): CreateOrderInput {
  return { customerName: "Camille Martin", email: "camille@exemple.test", phone: "+32 470 12 34 56", note: "", paymentMethod: "CASH", ...data };
}

/** Commande insérée directement, pour préparer un état précis (rappels, paiements). */
export async function insertOrder(data: {
  pickupSlotId: string;
  status?: "AWAITING_PAYMENT" | "CONFIRMED" | "READY" | "PICKED_UP" | "CANCELLED";
  paymentMethod?: "STRIPE" | "TRANSFER" | "CASH";
  paymentStatus?: "PENDING" | "PAID";
  createdAt?: Date;
  stripeSessionId?: string;
  email?: string;
}) {
  return db.order.create({
    data: {
      reference: `BR-T${Math.random().toString(36).slice(2, 9).toUpperCase()}`,
      customerName: "Camille Martin",
      email: data.email ?? "camille@exemple.test",
      phone: "+32 470 12 34 56",
      pickupSlotId: data.pickupSlotId,
      paymentMethod: data.paymentMethod ?? "CASH",
      paymentStatus: data.paymentStatus ?? "PENDING",
      status: data.status ?? "CONFIRMED",
      totalCents: 1200,
      stripeSessionId: data.stripeSessionId,
      createdAt: data.createdAt,
      items: { create: [{ productName: "Stollen", unitPriceCents: 1200, quantity: 1 }] },
    },
  });
}
