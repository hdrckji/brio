import { beforeEach, describe, expect, it } from "vitest";
import { localToDate } from "@/lib/format";
import { SlotError, addSlots, planSlots, removeSlot } from "@/lib/slots";
import { db, insertOrder, makePoint, resetDb } from "./helpers/db";

beforeEach(resetDb);

// Heures données dans le fuseau de la boutique (Europe/Paris).
const now = localToDate("2026-12-20", "09:00");
const iso = (d: Date) => d.toISOString();

describe("planSlots", () => {
  it("crée un seul créneau par jour, sur toute la plage", () => {
    const slots = planSlots({ days: ["2026-12-24", "2026-12-23"], startTime: "18:00", endTime: "18:15" }, now);
    expect(slots.map((s) => [iso(s.startsAt), iso(s.endsAt)])).toEqual([
      ["2026-12-23T17:00:00.000Z", "2026-12-23T17:15:00.000Z"],
      ["2026-12-24T17:00:00.000Z", "2026-12-24T17:15:00.000Z"],
    ]);
  });

  it("ignore un jour choisi deux fois", () => {
    expect(planSlots({ days: ["2026-12-24", "2026-12-24"], startTime: "18:00", endTime: "18:15" }, now)).toHaveLength(1);
  });

  it("découpe la plage en créneaux réguliers quand on le demande", () => {
    const slots = planSlots({ days: ["2026-12-24"], startTime: "08:00", endTime: "10:00", splitMinutes: 45 }, now);
    // 08:00, 08:45 ; le reste (09:30–10:00) est trop court pour un créneau entier.
    expect(slots.map((s) => iso(s.startsAt))).toEqual(["2026-12-24T07:00:00.000Z", "2026-12-24T07:45:00.000Z"]);
    expect(iso(slots[1].endsAt)).toBe("2026-12-24T08:30:00.000Z");
  });

  it("suit l'heure d'été : 18 h reste 18 h pour le client", () => {
    const [slot] = planSlots({ days: ["2027-07-01"], startTime: "18:00", endTime: "18:15" }, now);
    expect(iso(slot.startsAt)).toBe("2027-07-01T16:00:00.000Z");
  });

  it("accepte aujourd'hui, refuse un jour passé", () => {
    expect(planSlots({ days: ["2026-12-20"], startTime: "18:00", endTime: "18:15" }, now)).toHaveLength(1);
    expect(() => planSlots({ days: ["2026-12-19"], startTime: "18:00", endTime: "18:15" }, now)).toThrow(SlotError);
  });

  it.each([
    ["aucun jour", { days: [], startTime: "18:00", endTime: "18:15" }],
    ["date inexistante", { days: ["2026-13-45"], startTime: "18:00", endTime: "18:15" }],
    ["heure manquante", { days: ["2026-12-24"], startTime: "", endTime: "18:15" }],
    ["fin avant le début", { days: ["2026-12-24"], startTime: "18:15", endTime: "18:00" }],
    ["découpage plus long que la plage", { days: ["2026-12-24"], startTime: "18:00", endTime: "18:15", splitMinutes: 30 }],
    ["découpage trop court", { days: ["2026-12-24"], startTime: "18:00", endTime: "18:15", splitMinutes: 2 }],
  ])("refuse : %s", (_label, plan) => {
    expect(() => planSlots(plan, now)).toThrow(SlotError);
  });
});

describe("addSlots et removeSlot", () => {
  const plan = { days: ["2026-12-23", "2026-12-24"], startTime: "18:00", endTime: "18:15" };

  it("ajoute les créneaux au point, sans doubler ceux qui existent", async () => {
    const point = await makePoint();
    expect(await addSlots(point.id, plan, 10, now)).toEqual({ created: 2, reopened: 0, alreadyThere: 0 });
    const again = await addSlots(point.id, { ...plan, days: ["2026-12-24", "2026-12-31"] }, 10, now);
    expect(again).toEqual({ created: 1, reopened: 0, alreadyThere: 1 });
    const slots = await db.pickupSlot.findMany({ where: { pickupPointId: point.id } });
    expect(slots).toHaveLength(3);
    expect(slots.every((s) => s.capacity === 10 && s.active)).toBe(true);
  });

  it("garde les créneaux des autres points séparés", async () => {
    const [a, b] = [await makePoint({ name: "A" }), await makePoint({ name: "B" })];
    await addSlots(a.id, plan, 10, now);
    expect(await addSlots(b.id, plan, 5, now)).toEqual({ created: 2, reopened: 0, alreadyThere: 0 });
  });

  it("refuse une capacité nulle", async () => {
    const point = await makePoint();
    await expect(addSlots(point.id, plan, 0, now)).rejects.toThrow(SlotError);
  });

  it("supprime un créneau sans commande", async () => {
    const point = await makePoint();
    await addSlots(point.id, plan, 10, now);
    const [slot] = await db.pickupSlot.findMany({ orderBy: { startsAt: "asc" } });
    expect(await removeSlot(slot.id)).toEqual({ pickupPointId: point.id, deleted: true });
    expect(await db.pickupSlot.count()).toBe(1);
  });

  it("ferme sans le supprimer un créneau qui a des commandes, puis le rouvre si on le rajoute", async () => {
    const point = await makePoint();
    await addSlots(point.id, plan, 10, now);
    const [slot] = await db.pickupSlot.findMany({ orderBy: { startsAt: "asc" } });
    const order = await insertOrder({ pickupSlotId: slot.id });

    expect(await removeSlot(slot.id)).toEqual({ pickupPointId: point.id, deleted: false });
    expect((await db.pickupSlot.findUniqueOrThrow({ where: { id: slot.id } })).active).toBe(false);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).pickupSlotId).toBe(slot.id);

    expect(await addSlots(point.id, { ...plan, days: ["2026-12-23"] }, 10, now)).toEqual({ created: 0, reopened: 1, alreadyThere: 0 });
    expect((await db.pickupSlot.findUniqueOrThrow({ where: { id: slot.id } })).active).toBe(true);
  });

  it("ne fait rien pour un créneau déjà supprimé", async () => {
    expect(await removeSlot("inconnu")).toBeNull();
  });
});
