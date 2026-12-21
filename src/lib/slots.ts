import "server-only";
import { db } from "./db";
import { dayKey, localToDate } from "./format";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export class SlotError extends Error {}

export type SlotPlan = {
  /** Jours "YYYY-MM-DD" dans le fuseau de la boutique. */
  days: string[];
  startTime: string;
  endTime: string;
  /** Découpe la plage en créneaux de cette durée (minutes). Absent : un seul créneau par jour, sur toute la plage. */
  splitMinutes?: number | null;
};

/** Créneaux à créer : un par jour sur toute la plage horaire, ou la plage découpée en créneaux réguliers. */
export function planSlots(plan: SlotPlan, now = new Date()) {
  const days = [...new Set(plan.days)].sort();
  if (days.length === 0) throw new SlotError("Choisissez au moins un jour.");
  if (days.some((d) => !DAY.test(d) || Number.isNaN(Date.parse(`${d}T12:00:00Z`)))) throw new SlotError("Date invalide.");
  if (days[0] < dayKey(now)) throw new SlotError("Un des jours choisis est déjà passé.");
  if (!TIME.test(plan.startTime) || !TIME.test(plan.endTime)) throw new SlotError("Indiquez l'heure de début et l'heure de fin.");
  const start = toMin(plan.startTime);
  const end = toMin(plan.endTime);
  if (end <= start) throw new SlotError("L'heure de fin doit être après l'heure de début.");
  const step = plan.splitMinutes || end - start;
  if (!Number.isInteger(step) || step < 5) throw new SlotError("Durée d'un créneau : 5 minutes au minimum.");
  if (step > end - start) throw new SlotError("La durée d'un créneau dépasse la plage horaire.");

  const slots: { startsAt: Date; endsAt: Date }[] = [];
  for (const day of days) {
    for (let m = start; m + step <= end; m += step) {
      slots.push({ startsAt: localToDate(day, toTime(m)), endsAt: localToDate(day, toTime(m + step)) });
    }
  }
  if (slots.length > 500) throw new SlotError("Trop de créneaux d'un coup (500 au maximum).");
  return slots;
}

/**
 * Ajoute les créneaux à un point de retrait. Un créneau qui existe déjà à la même heure n'est pas doublé :
 * s'il avait été retiré (fermé), il est rouvert.
 */
export async function addSlots(pickupPointId: string, plan: SlotPlan, capacity: number, now = new Date()) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10_000) throw new SlotError("Nombre de commandes par créneau : 1 au minimum.");
  const wanted = planSlots(plan, now);
  const existing = await db.pickupSlot.findMany({
    where: { pickupPointId, startsAt: { in: wanted.map((s) => s.startsAt) } },
    select: { id: true, startsAt: true, active: true },
  });
  const byStart = new Map(existing.map((e) => [e.startsAt.getTime(), e]));
  const fresh = wanted.filter((s) => !byStart.has(s.startsAt.getTime()));
  const closed = existing.filter((e) => !e.active).map((e) => e.id);
  await db.$transaction([
    db.pickupSlot.createMany({ data: fresh.map((s) => ({ ...s, pickupPointId, capacity })) }),
    db.pickupSlot.updateMany({ where: { id: { in: closed } }, data: { active: true } }),
  ]);
  return { created: fresh.length, reopened: closed.length, alreadyThere: existing.length - closed.length };
}

/**
 * Retire un créneau de la vente. Sans aucune commande il est supprimé ; sinon il est seulement fermé,
 * pour que les commandes déjà passées gardent leur créneau.
 */
export async function removeSlot(id: string) {
  const slot = await db.pickupSlot.findUnique({ where: { id }, include: { _count: { select: { orders: true } } } });
  if (!slot) return null;
  if (slot._count.orders > 0) await db.pickupSlot.update({ where: { id }, data: { active: false } });
  else await db.pickupSlot.delete({ where: { id } });
  return { pickupPointId: slot.pickupPointId, deleted: slot._count.orders === 0 };
}
