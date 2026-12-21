import { describe, expect, it } from "vitest";
import { summarizePreparations } from "@/lib/preparations";

const order = (point: string, items: [string, string, number][], status = "CONFIRMED") => ({
  status,
  pickupSlot: { pickupPoint: { name: point } },
  items: items.map(([productName, variantName, quantity]) => ({ productName, variantName, quantity })),
});

describe("summarizePreparations", () => {
  it("rassemble le même article de plusieurs commandes", () => {
    const result = summarizePreparations([
      order("Atelier", [["Madeleines", "", 2], ["Stollen", "", 1]]),
      order("Marché", [["Madeleines", "", 3]]),
    ]);
    expect(result).toEqual([
      { label: "Madeleines", quantity: 5, byPoint: [{ name: "Atelier", quantity: 2 }, { name: "Marché", quantity: 3 }] },
      { label: "Stollen", quantity: 1, byPoint: [{ name: "Atelier", quantity: 1 }] },
    ]);
  });

  it("garde les goûts séparés", () => {
    const result = summarizePreparations([
      order("Atelier", [["Cougnou", "chocolat", 1], ["Cougnou", "sucre", 2]]),
      order("Atelier", [["Cougnou", "chocolat", 4]]),
    ]);
    expect(result.map((p) => [p.label, p.quantity])).toEqual([["Cougnou (chocolat)", 5], ["Cougnou (sucre)", 2]]);
  });

  it("ne compte que les commandes à préparer ou à remettre", () => {
    const result = summarizePreparations([
      order("Atelier", [["Madeleines", "", 1]], "CONFIRMED"),
      order("Atelier", [["Madeleines", "", 2]], "READY"),
      order("Atelier", [["Madeleines", "", 10]], "CANCELLED"),
      order("Atelier", [["Madeleines", "", 20]], "PICKED_UP"),
      order("Atelier", [["Madeleines", "", 40]], "AWAITING_PAYMENT"),
    ]);
    expect(result).toEqual([{ label: "Madeleines", quantity: 3, byPoint: [{ name: "Atelier", quantity: 3 }] }]);
  });

  it("ne renvoie rien sans commande à préparer", () => {
    expect(summarizePreparations([])).toEqual([]);
    expect(summarizePreparations([order("Atelier", [["Madeleines", "", 1]], "CANCELLED")])).toEqual([]);
  });
});
