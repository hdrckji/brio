import "server-only";
import { db } from "./db";
import { fullOrderInclude, sendOrderReminder } from "./emails";
import { dayKey, localToDate } from "./format";
import { purgeExpiredRateLimits } from "./rate-limit";
import { getSettings } from "./settings";

/** Minuit (fuseau de la boutique) du jour qui suit celui commençant à `dayStart` ; +36 h pour enjamber un changement d'heure. */
function nextDayStart(dayStart: Date) {
  return localToDate(dayKey(new Date(dayStart.getTime() + 36 * 3_600_000)), "00:00");
}

/**
 * Envoie le rappel aux commandes à retirer demain, à partir de l'heure réglée dans les paramètres.
 * Sans effet si on l'appelle plusieurs fois : chaque commande est marquée avant l'envoi.
 * Les commandes passées aujourd'hui sont ignorées, leur confirmation vient de partir.
 */
export async function sendDueReminders(now = new Date()) {
  const s = await getSettings();
  if (s.reminderEnabled !== "true") return 0;
  const today = dayKey(now);
  const hour = Math.min(23, Math.max(0, Math.trunc(Number(s.reminderHour)) || 0));
  if (now < localToDate(today, `${String(hour).padStart(2, "0")}:00`)) return 0;

  const todayStart = localToDate(today, "00:00");
  const tomorrowStart = nextDayStart(todayStart);
  const orders = await db.order.findMany({
    where: {
      status: { in: ["CONFIRMED", "READY"] },
      reminderSentAt: null,
      createdAt: { lt: todayStart },
      pickupSlot: { startsAt: { gte: tomorrowStart, lt: nextDayStart(tomorrowStart) } },
    },
    include: fullOrderInclude,
  });

  let sent = 0;
  for (const order of orders) {
    // Réservation atomique : deux passages simultanés n'envoient pas deux fois le même rappel.
    const claim = await db.order.updateMany({ where: { id: order.id, reminderSentAt: null }, data: { reminderSentAt: now } });
    if (claim.count === 0) continue;
    try {
      await sendOrderReminder(order);
      sent++;
    } catch (err) {
      console.error("Échec du rappel, nouvel essai au prochain passage", { reference: order.reference, err });
      await db.order.updateMany({ where: { id: order.id }, data: { reminderSentAt: null } });
    }
  }
  if (sent > 0) console.log(`[rappels] ${sent} rappel(s) de retrait envoyé(s)`);
  return sent;
}

const CHECK_EVERY_MS = 10 * 60_000;
const globalForReminders = globalThis as unknown as { brioReminderTimer?: ReturnType<typeof setInterval> };

/** Lancé une fois au démarrage du serveur (src/instrumentation.ts). */
export function startReminderScheduler() {
  if (globalForReminders.brioReminderTimer) return;
  const tick = () => {
    sendDueReminders().catch((err) => console.error("Rappels de retrait", err));
    purgeExpiredRateLimits().catch((err) => console.error("Ménage des limites de débit", err));
  };
  globalForReminders.brioReminderTimer = setInterval(tick, CHECK_EVERY_MS);
  globalForReminders.brioReminderTimer.unref();
  setTimeout(tick, 30_000).unref();
}
