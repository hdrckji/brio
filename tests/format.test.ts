import { describe, expect, it } from "vitest";
import { dayKey, formatDayShort, formatPrice, formatSlot, itemLabel, localToDate, toLocalInput } from "@/lib/format";

// Fuseau de la boutique pendant les tests : Europe/Paris (voir vitest.config.ts).
const iso = (d: Date) => d.toISOString();

describe("localToDate", () => {
  it("convertit une heure d'hiver (UTC+1)", () => {
    expect(iso(localToDate("2026-12-24", "10:00"))).toBe("2026-12-24T09:00:00.000Z");
  });

  it("convertit une heure d'été (UTC+2)", () => {
    expect(iso(localToDate("2026-07-01", "10:00"))).toBe("2026-07-01T08:00:00.000Z");
  });

  it("gère minuit, qui tombe la veille en UTC", () => {
    expect(iso(localToDate("2026-12-24", "00:00"))).toBe("2026-12-23T23:00:00.000Z");
  });

  it("reste juste de part et d'autre du passage à l'heure d'été (28 mars 2027)", () => {
    expect(iso(localToDate("2027-03-28", "01:30"))).toBe("2027-03-28T00:30:00.000Z");
    expect(iso(localToDate("2027-03-28", "03:30"))).toBe("2027-03-28T01:30:00.000Z");
    expect(iso(localToDate("2027-03-28", "10:00"))).toBe("2027-03-28T08:00:00.000Z");
  });

  it("reste juste de part et d'autre du passage à l'heure d'hiver (25 octobre 2026)", () => {
    expect(iso(localToDate("2026-10-25", "01:30"))).toBe("2026-10-24T23:30:00.000Z");
    expect(iso(localToDate("2026-10-25", "03:30"))).toBe("2026-10-25T02:30:00.000Z");
    expect(iso(localToDate("2026-10-25", "10:00"))).toBe("2026-10-25T09:00:00.000Z");
  });

  it("donne un instant plausible pour une heure qui existe deux fois (2 h 30 le 25 octobre)", () => {
    expect(["2026-10-25T00:30:00.000Z", "2026-10-25T01:30:00.000Z"]).toContain(iso(localToDate("2026-10-25", "02:30")));
  });
});

describe("dayKey et toLocalInput", () => {
  it("donne le jour de la boutique, pas le jour UTC", () => {
    expect(dayKey(new Date("2026-12-24T23:30:00Z"))).toBe("2026-12-25");
    expect(dayKey(new Date("2026-12-24T22:30:00Z"))).toBe("2026-12-24");
    expect(dayKey(new Date("2026-07-01T22:30:00Z"))).toBe("2026-07-02");
  });

  it("fait l'aller-retour avec localToDate", () => {
    for (const [day, time] of [["2026-12-24", "09:15"], ["2026-07-01", "18:45"], ["2027-03-28", "12:00"]] as const) {
      const d = localToDate(day, time);
      expect(toLocalInput(d)).toBe(`${day}T${time}`);
      expect(dayKey(d)).toBe(day);
    }
  });
});

describe("libellés", () => {
  // Intl insère des espaces insécables : on les normalise pour comparer.
  const plain = (s: string) => s.replace(/[  ]/g, " ");

  it("affiche les prix en euros", () => {
    expect(plain(formatPrice(1250))).toBe("12,50 €");
    expect(plain(formatPrice(0))).toBe("0,00 €");
  });

  it("affiche un créneau à l'heure de la boutique", () => {
    expect(formatSlot(new Date("2026-12-24T09:00:00Z"), new Date("2026-12-24T10:00:00Z"))).toBe("jeudi 24 décembre, de 10:00 à 11:00");
  });

  it("abrège le jour pour les pastilles du panier", () => {
    expect(formatDayShort(new Date("2026-12-02T09:00:00Z"))).toEqual({ weekday: "mer.", date: "2 déc." });
  });

  it("ajoute la déclinaison au nom du produit", () => {
    expect(itemLabel({ productName: "Cougnou", variantName: "chocolat" })).toBe("Cougnou (chocolat)");
    expect(itemLabel({ productName: "Stollen", variantName: "" })).toBe("Stollen");
  });
});
