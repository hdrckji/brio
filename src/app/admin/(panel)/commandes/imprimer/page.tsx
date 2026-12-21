import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { PrintButton } from "@/components/print-button";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { fullOrderInclude, type FullOrder } from "@/lib/emails";
import { ORDER_STATUS_LABELS, dayKey, formatDate, formatDateTime, formatPrice, formatTime, itemLabel, localToDate } from "@/lib/format";
import { archiveScope, orderWhere, readOrderFilters } from "@/lib/order-filters";
import { releaseAbandonedOrders } from "@/lib/orders";
import { summarizePreparations } from "@/lib/preparations";

export const metadata = { title: "Commandes à imprimer" };

/** Ce qu'il reste à faire au comptoir pour le paiement. */
function paymentNote(o: FullOrder) {
  if (o.paymentStatus === "PAID") return { text: "Payé", due: false };
  if (o.paymentStatus === "REFUNDED") return { text: "Remboursé", due: false };
  if (o.paymentMethod === "CASH") return { text: "À encaisser (espèces)", due: true };
  if (o.paymentMethod === "TRANSFER") return { text: "Virement non reçu", due: true };
  return { text: "Paiement par carte en cours", due: true };
}

const SHEETS = [
  { value: "tout", label: "Préparations et commandes" },
  { value: "preparations", label: "Préparations seules" },
  { value: "commandes", label: "Commandes seules" },
] as const;

/** Articles identiques rassemblés pour la journée : ce qu'il faut préparer en tout, et pour quel point de retrait. */
function Preparations({ orders, severalPoints }: { orders: FullOrder[]; severalPoints: boolean }) {
  const preparations = summarizePreparations(orders);
  const total = preparations.reduce((sum, p) => sum + p.quantity, 0);
  return (
    <div className="card break-inside-avoid p-0 print:rounded-none print:border-0">
      <h3 className="flex flex-wrap items-baseline gap-x-3 px-4 pt-3 pb-2 print:px-0 print:pt-0">
        <span className="text-lg font-semibold">À préparer</span>
        <span className="text-sm text-chocolat/75 print:text-black">hors commandes annulées et déjà retirées</span>
        {total > 0 && (
          <span className="ml-auto text-sm">
            {total} pièce{total > 1 ? "s" : ""}
          </span>
        )}
      </h3>
      {preparations.length === 0 ? (
        <p className="border-t border-chocolat/40 px-4 py-2 text-sm print:border-black print:px-2">Rien à préparer.</p>
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead className="text-left text-xs">
            <tr className="border-y border-chocolat/40 print:border-black">
              <th className="w-8 px-2 py-1" aria-label="Fait" />
              <th className="w-20 px-2 py-1 text-right">Quantité</th>
              <th className="px-2 py-1">Article</th>
              {severalPoints && <th className="w-[45%] px-2 py-1">Par point de retrait</th>}
            </tr>
          </thead>
          <tbody>
            {preparations.map((p) => (
              <tr key={p.label} className="break-inside-avoid border-b border-chocolat/25 align-top print:border-black/50">
                <td className="px-2 py-2">
                  <span className="mt-0.5 block h-4 w-4 rounded-sm border-2 border-chocolat print:border-black" aria-hidden />
                </td>
                <td className="px-2 py-2 text-right text-base font-semibold tabular-nums">{p.quantity}</td>
                <td className="px-2 py-2 text-base">{p.label}</td>
                {severalPoints && <td className="px-2 py-2">{p.byPoint.map((b) => `${b.name} : ${b.quantity}`).join(" · ")}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/**
 * Feuille imprimable : les commandes que la liste affiche avec les mêmes filtres (ou une seule avec ?id=),
 * regroupées par jour puis par point de retrait, dans l'ordre des créneaux.
 */
export default async function PrintOrdersPage({ searchParams }: PageProps<"/admin/commandes/imprimer">) {
  await requireAdmin();
  await releaseAbandonedOrders();
  const sp = await searchParams;
  const id = typeof sp.id === "string" ? sp.id : "";
  // Ce que la feuille contient : les préparations (articles rassemblés), le détail des commandes, ou les deux.
  const sheet = sp.feuille === "preparations" || sp.feuille === "commandes" ? sp.feuille : "tout";
  const showPreparations = !id && sheet !== "commandes";
  const showOrders = Boolean(id) || sheet !== "preparations";
  const filters = readOrderFilters((k) => sp[k]);
  const scope = archiveScope(filters);
  const base = orderWhere(filters);
  const where: Prisma.OrderWhereInput = id
    ? { id }
    : scope === "all"
      ? base
      : { AND: [base, { archivedAt: scope === "archived" ? { not: null } : null }] };

  const [orders, point, hiddenArchived] = await Promise.all([
    db.order.findMany({ where, include: fullOrderInclude, orderBy: [{ pickupSlot: { startsAt: "asc" } }, { customerName: "asc" }], take: 500 }),
    !id && filters.point ? db.pickupPoint.findUnique({ where: { id: filters.point }, select: { name: true } }) : null,
    !id && scope === "active" ? db.order.count({ where: { AND: [base, { archivedAt: { not: null } }] } }) : 0,
  ]);

  // jour -> point de retrait -> commandes
  const days = new Map<string, { label: string; orders: FullOrder[]; points: Map<string, { name: string; address: string; orders: FullOrder[] }> }>();
  for (const o of orders) {
    const key = dayKey(o.pickupSlot.startsAt);
    if (!days.has(key)) days.set(key, { label: formatDate(o.pickupSlot.startsAt), orders: [], points: new Map() });
    days.get(key)!.orders.push(o);
    const points = days.get(key)!.points;
    const p = o.pickupSlot.pickupPoint;
    if (!points.has(p.id)) points.set(p.id, { name: p.name, address: p.address, orders: [] });
    points.get(p.id)!.orders.push(o);
  }

  const criteria: string[] = [];
  if (!id) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(filters.jour)) criteria.push(formatDate(localToDate(filters.jour, "12:00")));
    if (point) criteria.push(point.name);
    if (filters.statut in ORDER_STATUS_LABELS) criteria.push(ORDER_STATUS_LABELS[filters.statut as keyof typeof ORDER_STATUS_LABELS].toLowerCase());
    else if (filters.statut === "ALL") criteria.push("annulées comprises");
    if (filters.paiement === "TRANSFER_PENDING") criteria.push("virements en attente");
    if (scope === "archived") criteria.push("archivées");
    if (filters.q) criteria.push(`recherche « ${filters.q} »`);
  }
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
  const backHref = id ? `/admin/commandes/${id}` : `/admin/commandes${query.size ? `?${query}` : ""}`;
  const withArchives = new URLSearchParams(Object.entries({ ...filters, archives: "ALL" }).filter(([, v]) => v)).toString();
  const toCollect = orders.filter((o) => o.status !== "CANCELLED" && o.paymentStatus === "PENDING").reduce((sum, o) => sum + o.totalCents, 0);

  return (
    <div className="space-y-5 print:space-y-3 print:text-black">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={backHref} className="text-sm text-chocolat/75 hover:text-chocolat">
          {id ? "Retour à la commande" : "Retour aux commandes"}
        </Link>
        {!id && (
          <nav className="flex flex-wrap gap-1 text-sm" aria-label="Contenu de la feuille">
            {SHEETS.map((v) => (
              <Link
                key={v.value}
                href={`/admin/commandes/imprimer?${new URLSearchParams([...query, ...(v.value === "tout" ? [] : [["feuille", v.value]])])}`}
                aria-current={sheet === v.value ? "page" : undefined}
                className={`rounded-full border px-3 py-1.5 ${sheet === v.value ? "border-chocolat bg-chocolat text-white" : "border-chocolat/25 bg-white hover:border-chocolat"}`}
              >
                {v.label}
              </Link>
            ))}
          </nav>
        )}
        <PrintButton>Imprimer</PrintButton>
      </div>
      {hiddenArchived > 0 && (
        <p className="rounded-md bg-orange-50 p-3 text-sm text-orange-800 print:hidden">
          {hiddenArchived} commande{hiddenArchived > 1 ? "s archivées ne sont" : " archivée n'est"} pas sur cette feuille.{" "}
          <Link href={`/admin/commandes/imprimer?${withArchives}`} className="font-semibold underline">
            Les inclure
          </Link>
        </p>
      )}

      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1 border-b-2 border-chocolat pb-2 print:border-black">
        <div>
          <h1 className="font-display text-4xl leading-none print:text-2xl">{sheet === "preparations" && !id ? "Préparations" : "Commandes"}</h1>
          {criteria.length > 0 && <p className="mt-1 first-letter:uppercase">{criteria.join(" · ")}</p>}
        </div>
        <p className="text-sm">
          {orders.length} commande{orders.length > 1 ? "s" : ""}
          {toCollect > 0 && <> · reste à encaisser {formatPrice(toCollect)}</>} · imprimé le {formatDateTime(new Date())}
        </p>
      </header>

      {orders.length === 0 && <p className="card text-sm text-chocolat/75">Aucune commande à imprimer avec ces filtres.</p>}
      {orders.length === 500 && (
        <p className="text-sm font-semibold">Seules les 500 premières commandes sont affichées : affinez les filtres (par jour, par exemple).</p>
      )}

      {[...days.entries()].map(([key, day]) => (
        <section key={key} className="space-y-3">
          <h2 className="font-display text-3xl first-letter:uppercase print:text-xl">{day.label}</h2>
          {showPreparations && <Preparations orders={day.orders} severalPoints={day.points.size > 1} />}
          {showOrders && [...day.points.entries()].map(([pid, p]) => (
            <div key={pid} className="card p-0 print:rounded-none print:border-0">
              <h3 className="flex flex-wrap items-baseline gap-x-3 px-4 pt-3 pb-2 print:px-0 print:pt-0">
                <span className="text-lg font-semibold">{p.name}</span>
                <span className="text-sm text-chocolat/75 print:text-black">{p.address}</span>
                <span className="ml-auto text-sm">
                  {p.orders.length} commande{p.orders.length > 1 ? "s" : ""}
                </span>
              </h3>
              <table className="w-full border-collapse text-sm">
                <thead className="text-left text-xs">
                  <tr className="border-y border-chocolat/40 print:border-black">
                    <th className="w-8 px-2 py-1" aria-label="Fait" />
                    <th className="w-28 px-2 py-1">Créneau</th>
                    <th className="w-[26%] px-2 py-1">Client</th>
                    <th className="px-2 py-1">Articles</th>
                    <th className="w-[22%] px-2 py-1 text-right">Paiement</th>
                  </tr>
                </thead>
                <tbody>
                  {p.orders.map((o) => {
                    const pay = paymentNote(o);
                    return (
                      <tr key={o.id} className="break-inside-avoid border-b border-chocolat/25 align-top print:border-black/50">
                        <td className="px-2 py-2">
                          <span className="mt-0.5 block h-4 w-4 rounded-sm border-2 border-chocolat print:border-black" aria-hidden />
                        </td>
                        <td className="px-2 py-2 whitespace-nowrap tabular-nums">
                          {formatTime(o.pickupSlot.startsAt)} – {formatTime(o.pickupSlot.endsAt)}
                        </td>
                        <td className="px-2 py-2">
                          <div className="font-semibold">{o.customerName}</div>
                          <div>{o.phone}</div>
                          <div className="text-xs">
                            {o.reference}
                            {o.status !== "CONFIRMED" && <> · {ORDER_STATUS_LABELS[o.status]}</>}
                          </div>
                        </td>
                        <td className="px-2 py-2">
                          <ul>
                            {o.items.map((i) => (
                              <li key={i.id}>
                                <span className="font-semibold tabular-nums">{i.quantity} ×</span> {itemLabel(i)}
                              </li>
                            ))}
                          </ul>
                          {o.note && <p className="mt-1 text-xs italic">Note : {o.note}</p>}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <div className="font-semibold tabular-nums">{formatPrice(o.totalCents)}</div>
                          <div className={pay.due ? "font-semibold" : ""}>{pay.text}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
