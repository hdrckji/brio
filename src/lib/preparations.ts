import { itemLabel } from "./format";

type OrderForPrep = {
  status: string;
  items: { productName: string; variantName?: string | null; quantity: number }[];
  pickupSlot: { pickupPoint: { name: string } };
};

export type Preparation = { label: string; quantity: number; byPoint: { name: string; quantity: number }[] };

/** Une commande compte dans les préparations tant qu'elle est à faire ou à remettre : ni annulée, ni déjà retirée, ni en attente de paiement. */
export function countsForPreparation(order: { status: string }) {
  return order.status === "CONFIRMED" || order.status === "READY";
}

/**
 * Rassemble les articles identiques (même produit, même goût) de plusieurs commandes :
 * quantité totale à préparer, et détail par point de retrait.
 */
export function summarizePreparations(orders: OrderForPrep[]): Preparation[] {
  const byLabel = new Map<string, { quantity: number; byPoint: Map<string, number> }>();
  for (const order of orders) {
    if (!countsForPreparation(order)) continue;
    const point = order.pickupSlot.pickupPoint.name;
    for (const item of order.items) {
      const label = itemLabel(item);
      const entry = byLabel.get(label) ?? { quantity: 0, byPoint: new Map<string, number>() };
      entry.quantity += item.quantity;
      entry.byPoint.set(point, (entry.byPoint.get(point) ?? 0) + item.quantity);
      byLabel.set(label, entry);
    }
  }
  return [...byLabel.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "fr"))
    .map(([label, e]) => ({
      label,
      quantity: e.quantity,
      byPoint: [...e.byPoint.entries()].sort(([a], [b]) => a.localeCompare(b, "fr")).map(([name, quantity]) => ({ name, quantity })),
    }));
}
