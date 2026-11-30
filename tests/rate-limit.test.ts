import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientIp, purgeExpiredRateLimits, record, reset, retryAfter, waitLabel } from "@/lib/rate-limit";
import { db, resetDb } from "./helpers/db";

const requestHeaders = vi.hoisted(() => ({ current: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders.current }));

const MINUTE = 60_000;

beforeEach(resetDb);
afterEach(() => vi.useRealTimers());

describe("limites de débit", () => {
  it("laisse passer jusqu'à la limite, puis indique le temps d'attente", async () => {
    for (let i = 0; i < 4; i++) await record("login:ip:1.2.3.4", 15 * MINUTE);
    expect(await retryAfter("login:ip:1.2.3.4", 5)).toBe(0);

    await record("login:ip:1.2.3.4", 15 * MINUTE);
    const wait = await retryAfter("login:ip:1.2.3.4", 5);
    expect(wait).toBeGreaterThan(14 * 60);
    expect(wait).toBeLessThanOrEqual(15 * 60);
  });

  it("compte chaque clé séparément", async () => {
    for (let i = 0; i < 5; i++) await record("login:ip:1.2.3.4", 15 * MINUTE);
    expect(await retryAfter("login:ip:5.6.7.8", 5)).toBe(0);
    expect(await retryAfter("inconnue", 5)).toBe(0);
  });

  it("repart de zéro quand la fenêtre est terminée, sans la prolonger entre-temps", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(start + i * MINUTE);
      await record("cle", 10 * MINUTE);
    }
    // La fenêtre court depuis le premier événement, pas depuis le dernier.
    vi.setSystemTime(start + 9 * MINUTE);
    expect(await retryAfter("cle", 5)).toBe(60);

    vi.setSystemTime(start + 10 * MINUTE + 1000);
    expect(await retryAfter("cle", 5)).toBe(0);
    await record("cle", 10 * MINUTE);
    expect((await db.rateLimit.findFirstOrThrow()).count).toBe(1);
  });

  it("oublie les échecs après une connexion réussie", async () => {
    for (let i = 0; i < 5; i++) await record("login:ip:1.2.3.4", 15 * MINUTE);
    await reset("login:ip:1.2.3.4");
    expect(await retryAfter("login:ip:1.2.3.4", 5)).toBe(0);
  });

  it("compte tous les événements simultanés", async () => {
    await Promise.all(Array.from({ length: 25 }, () => record("rafale", MINUTE)));
    expect((await db.rateLimit.findFirstOrThrow()).count).toBe(25);
  });

  it("ne garde en base ni adresse IP ni email en clair", async () => {
    await record("commande:email:camille@exemple.test", MINUTE);
    await record("commande:ip:203.0.113.7", MINUTE);
    const keys = (await db.rateLimit.findMany()).map((r) => r.key).join(" ");
    expect(keys).not.toMatch(/camille|exemple|203\.0\.113/);
  });

  it("supprime les fenêtres terminées", async () => {
    await record("ancienne", MINUTE);
    await record("recente", 60 * MINUTE);
    expect(await purgeExpiredRateLimits(new Date(Date.now() + 10 * MINUTE))).toBe(1);
    expect(await db.rateLimit.count()).toBe(1);
    expect(await retryAfter("recente", 1)).toBeGreaterThan(0);
  });
});

describe("adresse IP du visiteur", () => {
  it("prend X-Real-IP, posé par l'hébergeur", async () => {
    requestHeaders.current = new Headers({ "x-real-ip": " 203.0.113.7 ", "x-forwarded-for": "10.0.0.1" });
    expect(await clientIp()).toBe("203.0.113.7");
  });

  it("à défaut, prend le dernier saut de X-Forwarded-For (le début est falsifiable par le client)", async () => {
    requestHeaders.current = new Headers({ "x-forwarded-for": "1.1.1.1, 198.51.100.4" });
    expect(await clientIp()).toBe("198.51.100.4");
  });

  it("a une valeur de repli", async () => {
    requestHeaders.current = new Headers();
    expect(await clientIp()).toBe("inconnue");
  });
});

describe("waitLabel", () => {
  it("arrondit le temps d'attente en minutes", () => {
    expect(waitLabel(30)).toBe("une minute");
    expect(waitLabel(300)).toBe("5 minutes");
    expect(waitLabel(301)).toBe("6 minutes");
  });
});
