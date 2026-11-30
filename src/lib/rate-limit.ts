import "server-only";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { db } from "./db";

// Limiteur à fenêtre fixe, compté en base : les compteurs survivent aux redéploiements
// et sont partagés si le site tourne sur plusieurs instances.

/** La clé contient une adresse IP ou un email : on ne garde en base que son hachage. */
const hashKey = (key: string) => createHash("sha256").update(key).digest("base64url");

/** Secondes à attendre si la limite est atteinte, sinon 0. Ne compte rien. */
export async function retryAfter(key: string, limit: number) {
  const row = await db.rateLimit.findUnique({ where: { key: hashKey(key) } });
  const now = Date.now();
  if (!row || row.resetAt.getTime() <= now || row.count < limit) return 0;
  return Math.ceil((row.resetAt.getTime() - now) / 1000);
}

/** Compte un événement pour cette clé (une seule requête : deux événements simultanés sont tous deux comptés). */
export async function record(key: string, windowMs: number) {
  const now = new Date();
  const resetAt = new Date(now.getTime() + windowMs);
  await db.$executeRaw`
    INSERT INTO "RateLimit" ("key", "count", "resetAt") VALUES (${hashKey(key)}, 1, ${resetAt})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN 1 ELSE "RateLimit"."count" + 1 END,
      "resetAt" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN EXCLUDED."resetAt" ELSE "RateLimit"."resetAt" END`;
}

export async function reset(key: string) {
  await db.rateLimit.deleteMany({ where: { key: hashKey(key) } });
}

/** Ménage des fenêtres terminées, lancé avec les tâches de fond (voir reminders.ts). */
export async function purgeExpiredRateLimits(now = new Date()) {
  const { count } = await db.rateLimit.deleteMany({ where: { resetAt: { lte: now } } });
  return count;
}

/** IP du visiteur. X-Real-IP est posé par l'hébergeur (Railway) et n'est pas falsifiable par le client. */
export async function clientIp() {
  const h = await headers();
  return h.get("x-real-ip")?.trim() || h.get("x-forwarded-for")?.split(",").pop()?.trim() || "inconnue";
}

export function waitLabel(seconds: number) {
  return seconds < 90 ? "une minute" : `${Math.ceil(seconds / 60)} minutes`;
}
