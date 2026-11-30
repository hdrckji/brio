import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_MAX_AGE, createSessionValue, isValidSessionValue, safeEqual, sign } from "@/lib/session";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("cookie de session admin", () => {
  it("accepte une session qu'il vient de créer", () => {
    expect(isValidSessionValue(createSessionValue())).toBe(true);
  });

  it("refuse une valeur absente ou mal formée", () => {
    for (const v of [undefined, null, "", "admin", "admin.123", "n'importe quoi", `admin.${Date.now() + 1000}.`]) expect(isValidSessionValue(v)).toBe(false);
  });

  it("refuse une date d'expiration modifiée", () => {
    const [prefix, , signature] = createSessionValue().split(".");
    expect(isValidSessionValue(`${prefix}.${Date.now() + 10 * 365 * 86_400_000}.${signature}`)).toBe(false);
  });

  it("refuse une signature faite avec un autre secret", () => {
    const value = createSessionValue();
    vi.stubEnv("SESSION_SECRET", "un-autre-secret");
    expect(isValidSessionValue(value)).toBe(false);
  });

  it("refuse un autre rôle, même correctement signé", () => {
    const payload = `client.${Date.now() + 1000}`;
    expect(isValidSessionValue(`${payload}.${sign(payload)}`)).toBe(false);
  });

  it("expire au bout de la durée prévue", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const value = createSessionValue();
    vi.setSystemTime(Date.now() + SESSION_MAX_AGE * 1000 - 60_000);
    expect(isValidSessionValue(value)).toBe(true);
    vi.setSystemTime(Date.now() + 120_000);
    expect(isValidSessionValue(value)).toBe(false);
  });

  it("compare sans erreur des chaînes de longueurs différentes", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
