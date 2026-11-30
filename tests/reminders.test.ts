import { beforeEach, describe, expect, it, vi } from "vitest";
import { localToDate } from "@/lib/format";
import { sendDueReminders } from "@/lib/reminders";
import { saveSettings } from "@/lib/settings";
import { db, insertOrder, makeSlot, resetDb } from "./helpers/db";

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string }[], failFor: new Set<string>() }));
vi.mock("@/lib/email", () => {
  const deliver = async (to: string, subject: string) => {
    if (mail.failFor.has(to)) throw new Error("SMTP indisponible");
    mail.sent.push({ to, subject });
  };
  return { emailConfigured: () => true, sendEmail: deliver, deliverEmail: deliver };
});

beforeEach(async () => {
  await resetDb();
  mail.sent.length = 0;
  mail.failFor.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

// Heures données dans le fuseau de la boutique (Europe/Paris).
const at = (day: string, time: string) => localToDate(day, time);
const orderFor = async (pickup: Date, data: Partial<Parameters<typeof insertOrder>[0]> = {}) => {
  const slot = await makeSlot({ startsAt: pickup });
  return insertOrder({ pickupSlotId: slot.id, createdAt: at("2026-12-07", "12:00"), ...data });
};
const reminded = async () => (await db.order.findMany({ where: { reminderSentAt: { not: null } }, select: { email: true } })).map((o) => o.email).sort();

describe("rappel de la veille", () => {
  const now = at("2026-12-10", "17:05"); // heure du rappel par défaut : 17 h

  it("rappelle uniquement les commandes à retirer demain", async () => {
    await orderFor(at("2026-12-11", "00:15"), { email: "demain-tot@exemple.test" });
    await orderFor(at("2026-12-11", "10:00"), { email: "demain@exemple.test" });
    await orderFor(at("2026-12-11", "23:30"), { email: "demain-tard@exemple.test", status: "READY" });
    await orderFor(at("2026-12-10", "18:00"), { email: "aujourdhui@exemple.test" });
    await orderFor(at("2026-12-12", "00:15"), { email: "apres-demain@exemple.test" });
    await orderFor(at("2026-12-11", "10:00"), { email: "annulee@exemple.test", status: "CANCELLED" });
    await orderFor(at("2026-12-11", "10:00"), { email: "deja-retiree@exemple.test", status: "PICKED_UP" });
    await orderFor(at("2026-12-11", "10:00"), { email: "paiement-en-cours@exemple.test", status: "AWAITING_PAYMENT" });
    // Commandée aujourd'hui : sa confirmation vient de partir, pas de rappel en plus.
    await orderFor(at("2026-12-11", "10:00"), { email: "commandee-aujourdhui@exemple.test", createdAt: at("2026-12-10", "09:00") });

    expect(await sendDueReminders(now)).toBe(3);

    const expected = ["demain-tard@exemple.test", "demain-tot@exemple.test", "demain@exemple.test"];
    expect(mail.sent.map((m) => m.to).sort()).toEqual(expected);
    expect(await reminded()).toEqual(expected);
    expect(mail.sent[0].subject).toMatch(/à retirer demain/);
  });

  it("n'envoie chaque rappel qu'une fois, même si la vérification repasse", async () => {
    await orderFor(at("2026-12-11", "10:00"));

    expect(await sendDueReminders(now)).toBe(1);
    expect(await sendDueReminders(at("2026-12-10", "17:15"))).toBe(0);
    expect(await sendDueReminders(at("2026-12-10", "23:55"))).toBe(0);
    expect(mail.sent).toHaveLength(1);
  });

  it("n'envoie pas deux fois quand deux vérifications tournent en même temps", async () => {
    for (let i = 0; i < 5; i++) await orderFor(at("2026-12-11", "10:00"), { email: `client${i}@exemple.test` });

    const counts = await Promise.all([sendDueReminders(now), sendDueReminders(now), sendDueReminders(now)]);

    expect(counts.reduce((a, b) => a + b)).toBe(5);
    expect(mail.sent).toHaveLength(5);
  });

  it("attend l'heure réglée dans les paramètres", async () => {
    await orderFor(at("2026-12-11", "10:00"));

    expect(await sendDueReminders(at("2026-12-10", "16:59"))).toBe(0);
    await saveSettings({ reminderHour: "9" });
    expect(await sendDueReminders(at("2026-12-10", "08:59"))).toBe(0);
    expect(await sendDueReminders(at("2026-12-10", "09:00"))).toBe(1);
  });

  it("rattrape les rappels si le serveur était arrêté à l'heure prévue", async () => {
    await orderFor(at("2026-12-11", "10:00"));
    expect(await sendDueReminders(at("2026-12-10", "22:40"))).toBe(1);
  });

  it("n'envoie rien quand le rappel est désactivé", async () => {
    await orderFor(at("2026-12-11", "10:00"));
    await saveSettings({ reminderEnabled: "false" });
    expect(await sendDueReminders(now)).toBe(0);
    expect(mail.sent).toHaveLength(0);
  });

  it("retente au passage suivant un envoi qui a échoué, sans bloquer les autres", async () => {
    await orderFor(at("2026-12-11", "10:00"), { email: "en-panne@exemple.test" });
    await orderFor(at("2026-12-11", "11:00"), { email: "ok@exemple.test" });
    mail.failFor.add("en-panne@exemple.test");

    expect(await sendDueReminders(now)).toBe(1);
    expect(await reminded()).toEqual(["ok@exemple.test"]);

    mail.failFor.clear();
    expect(await sendDueReminders(at("2026-12-10", "17:15"))).toBe(1);
    expect(mail.sent.map((m) => m.to)).toEqual(["ok@exemple.test", "en-panne@exemple.test"]);
  });

  it("vise le bon jour autour du changement d'heure (journée de 23 h le 28 mars 2027)", async () => {
    await orderFor(at("2027-03-28", "00:30"), { email: "dimanche-tot@exemple.test", createdAt: at("2027-03-20", "12:00") });
    await orderFor(at("2027-03-28", "23:30"), { email: "dimanche-tard@exemple.test", createdAt: at("2027-03-20", "12:00") });
    await orderFor(at("2027-03-29", "00:15"), { email: "lundi@exemple.test", createdAt: at("2027-03-20", "12:00") });

    expect(await sendDueReminders(at("2027-03-27", "17:05"))).toBe(2);
    expect(await reminded()).toEqual(["dimanche-tard@exemple.test", "dimanche-tot@exemple.test"]);

    // Le lendemain (journée courte), le rappel du lundi part bien.
    expect(await sendDueReminders(at("2027-03-28", "17:05"))).toBe(1);
  });

  it("vise le bon jour autour du retour à l'heure d'hiver (journée de 25 h le 25 octobre 2026)", async () => {
    await orderFor(at("2026-10-25", "23:30"), { email: "dimanche@exemple.test", createdAt: at("2026-10-20", "12:00") });
    await orderFor(at("2026-10-26", "00:15"), { email: "lundi@exemple.test", createdAt: at("2026-10-20", "12:00") });

    expect(await sendDueReminders(at("2026-10-24", "17:05"))).toBe(1);
    expect(await reminded()).toEqual(["dimanche@exemple.test"]);
  });
});
