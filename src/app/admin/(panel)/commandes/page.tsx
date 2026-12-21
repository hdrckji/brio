import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { ConfirmButton } from "@/components/action-form";
import { ArchivedBadge, PaymentBadge, StatusBadge } from "@/components/badges";
import { db } from "@/lib/db";
import { ORDER_STATUS_LABELS, formatDateTime, formatPrice, itemLabel } from "@/lib/format";
import { ORDER_FILTER_KEYS, archivableWhere, archiveScope, orderWhere, readOrderFilters } from "@/lib/order-filters";
import { releaseAbandonedOrders } from "@/lib/orders";
import { requireAdmin } from "@/lib/auth";
import { archivePaidOrders } from "../../actions";

export default async function OrdersPage({ searchParams }: PageProps<"/admin/commandes">) {
  await requireAdmin();
  await releaseAbandonedOrders();
  const sp = await searchParams;
  const filters = readOrderFilters((k) => sp[k]);
  const { q, statut: status, point, jour: day, paiement, archives } = filters;
  const scope = archiveScope(filters);
  const base = orderWhere(filters);
  const where: Prisma.OrderWhereInput =
    scope === "all" ? base : { AND: [base, { archivedAt: scope === "archived" ? { not: null } : null }] };

  const [orders, points, hiddenArchived, archivable] = await Promise.all([
    db.order.findMany({
      where,
      include: { pickupSlot: { include: { pickupPoint: true } }, items: true },
      orderBy: { pickupSlot: { startsAt: "asc" } },
      take: 500,
    }),
    db.pickupPoint.findMany({ orderBy: { name: "asc" } }),
    scope === "active" ? db.order.count({ where: { AND: [base, { archivedAt: { not: null } }] } }) : 0,
    scope === "archived" ? 0 : db.order.count({ where: archivableWhere(filters) }),
  ]);
  const withArchives = new URLSearchParams(Object.entries({ ...filters, archives: "ALL" }).filter(([, v]) => v)).toString();
  const printQuery = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-5xl leading-none">Commandes</h1>
        {orders.length > 0 && (
          <Link href={`/admin/commandes/imprimer${printQuery ? `?${printQuery}` : ""}`} className="btn-secondary">
            Imprimer {orders.length > 1 ? `ces ${orders.length} commandes` : "cette commande"}
          </Link>
        )}
      </div>
      <form className="card flex flex-wrap items-end gap-3 text-sm">
        <div>
          <label className="label">Recherche</label>
          <input className="input" name="q" defaultValue={q} placeholder="Réf., nom, email…" />
        </div>
        <div>
          <label className="label">Statut</label>
          <select className="input" name="statut" defaultValue={status}>
            <option value="">Toutes sauf annulées</option>
            <option value="ALL">Toutes</option>
            {Object.entries(ORDER_STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Point de retrait</label>
          <select className="input" name="point" defaultValue={point}>
            <option value="">Tous</option>
            {points.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Jour de retrait</label>
          <input className="input" type="date" name="jour" defaultValue={day} />
        </div>
        <div>
          <label className="label">Paiement</label>
          <select className="input" name="paiement" defaultValue={paiement}>
            <option value="">Tous</option>
            <option value="TRANSFER_PENDING">Virements en attente</option>
          </select>
        </div>
        <div>
          <label className="label">Archives</label>
          <select className="input" name="archives" defaultValue={archives}>
            <option value="">Masquer les archivées</option>
            <option value="1">Archivées seulement</option>
            <option value="ALL">Toutes</option>
          </select>
        </div>
        <button className="btn">Filtrer</button>
        <Link href="/admin/commandes" className="btn-secondary">Réinitialiser</Link>
      </form>

      {(hiddenArchived > 0 || archivable > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-chocolat/75">
            {hiddenArchived > 0 && (
              <>
                {hiddenArchived} commande{hiddenArchived > 1 ? "s archivées masquées" : " archivée masquée"}.{" "}
                <Link href={`/admin/commandes?${withArchives}`} className="text-pervenche hover:underline">
                  Les afficher
                </Link>
              </>
            )}
          </p>
          {archivable > 0 && (
            <form action={archivePaidOrders}>
              {ORDER_FILTER_KEYS.map((k) => (
                <input key={k} type="hidden" name={k} value={filters[k]} />
              ))}
              <ConfirmButton
                className="btn-secondary"
                message={`Archiver ${archivable > 1 ? `les ${archivable} commandes payées affichées` : "la commande payée affichée"} ? Elles quittent cette liste mais restent comptées dans la production, le tableau de bord et l'export.`}
              >
                {archivable > 1 ? `Archiver les ${archivable} commandes payées` : "Archiver la commande payée"}
              </ConfirmButton>
            </form>
          )}
        </div>
      )}

      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-creme text-left text-chocolat/70">
            <tr>
              <th className="px-4 py-2">Réf.</th>
              <th className="px-4 py-2">Client</th>
              <th className="px-4 py-2">Retrait</th>
              <th className="px-4 py-2">Articles</th>
              <th className="px-4 py-2 text-right">Total</th>
              <th className="px-4 py-2">Statut</th>
              <th className="px-4 py-2">Paiement</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-chocolat/10">
            {orders.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-chocolat/75">Aucune commande.</td></tr>
            )}
            {orders.map((o) => (
              <tr key={o.id} className="hover:bg-creme/50">
                <td className="px-4 py-2 font-semibold">
                  <Link href={`/admin/commandes/${o.id}`} className="text-pervenche hover:underline">{o.reference}</Link>
                </td>
                <td className="px-4 py-2">
                  <div>{o.customerName}</div>
                  <div className="text-xs text-chocolat/75">{o.phone}</div>
                </td>
                <td className="px-4 py-2">
                  <div>{formatDateTime(o.pickupSlot.startsAt)}</div>
                  <div className="text-xs text-chocolat/75">{o.pickupSlot.pickupPoint.name}</div>
                </td>
                <td className="px-4 py-2 text-xs">
                  {o.items.map((i) => `${i.quantity}× ${itemLabel(i)}`).join(", ")}
                </td>
                <td className="px-4 py-2 text-right">{formatPrice(o.totalCents)}</td>
                <td className="px-4 py-2">
                  <StatusBadge status={o.status} />
                  {o.archivedAt && <> <ArchivedBadge /></>}
                </td>
                <td className="px-4 py-2"><PaymentBadge method={o.paymentMethod} status={o.paymentStatus} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
