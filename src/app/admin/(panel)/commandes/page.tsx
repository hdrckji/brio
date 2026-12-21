import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { ConfirmButton } from "@/components/action-form";
import { ArchivedBadge, PaymentBadge, StatusBadge } from "@/components/badges";
import { db } from "@/lib/db";
import { ORDER_STATUS_LABELS, dayKey, formatDate, formatPrice, formatTime, itemLabel } from "@/lib/format";
import { ORDER_FILTER_KEYS, archivableWhere, archiveScope, orderWhere, readOrderFilters } from "@/lib/order-filters";
import { releaseAbandonedOrders } from "@/lib/orders";
import { summarizePreparations } from "@/lib/preparations";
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
  const dayPrintQuery = (jour: string) => new URLSearchParams(Object.entries({ ...filters, jour }).filter(([, v]) => v)).toString();

  // Commandes regroupées par jour de retrait : aujourd'hui et les jours à venir d'abord, puis les jours passés (du plus récent au plus ancien).
  const today = dayKey(new Date());
  const byDay = new Map<string, { label: string; orders: typeof orders }>();
  for (const o of orders) {
    const key = dayKey(o.pickupSlot.startsAt);
    if (!byDay.has(key)) byDay.set(key, { label: formatDate(o.pickupSlot.startsAt), orders: [] });
    byDay.get(key)!.orders.push(o);
  }
  const days = [...byDay.entries()]
    .map(([key, d]) => ({ key, ...d, preparations: summarizePreparations(d.orders) }))
    .sort((a, b) => (a.key >= today && b.key >= today ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key)));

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

      {orders.length === 0 && <p className="card py-6 text-center text-sm text-chocolat/75">Aucune commande.</p>}
      {orders.length === 500 && (
        <p className="text-sm font-semibold">Seules les 500 premières commandes sont affichées : affinez les filtres (par jour, par exemple).</p>
      )}

      {days.map((d, i) => (
        <section key={d.key} className="space-y-2">
          {d.key < today && (i === 0 || days[i - 1].key >= today) && (
            <h2 className="border-t border-chocolat/20 pt-5 font-display text-2xl text-chocolat/75">Retraits passés</h2>
          )}
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-2">
            <h2 className="font-display text-3xl leading-none first-letter:uppercase">{d.label}</h2>
            {d.key === today && <span className="rounded-full bg-pervenche px-2.5 py-0.5 text-xs font-semibold text-white">Aujourd&apos;hui</span>}
            <span className="text-sm text-chocolat/75">
              {d.orders.length} commande{d.orders.length > 1 ? "s" : ""}
            </span>
            <Link href={`/admin/commandes/imprimer?${dayPrintQuery(d.key)}`} className="ml-auto text-sm text-pervenche hover:underline">
              Imprimer ce jour
            </Link>
          </div>
          {d.preparations.length > 0 && (
            <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
              <span className="font-semibold">À préparer :</span>
              {d.preparations.map((p) => (
                <span key={p.label}>
                  <span className="font-semibold tabular-nums">{p.quantity} ×</span> {p.label}
                </span>
              ))}
            </p>
          )}
          <ul className="card divide-y divide-chocolat/10 p-0 text-sm">
            {d.orders.map((o) => (
              <li key={o.id}>
                {/* Toute la ligne ouvre la commande. */}
                <Link
                  href={`/admin/commandes/${o.id}`}
                  className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-creme/60 focus-visible:bg-creme/60 lg:grid-cols-[8.5rem_14rem_minmax(0,1fr)_5.5rem_15rem_1rem]"
                >
                  <div className="order-1">
                    <div className="font-semibold tabular-nums">
                      {formatTime(o.pickupSlot.startsAt)} – {formatTime(o.pickupSlot.endsAt)}
                    </div>
                    <div className="text-xs text-chocolat/75">{o.pickupSlot.pickupPoint.name}</div>
                  </div>
                  <div className="order-3 col-span-2 lg:order-2 lg:col-span-1">
                    <div className="font-medium">{o.customerName}</div>
                    <div className="text-xs text-chocolat/75">
                      <span className="font-semibold text-pervenche">{o.reference}</span> · {o.phone}
                    </div>
                  </div>
                  <div className="order-4 col-span-2 lg:order-3 lg:col-span-1">{o.items.map((i) => `${i.quantity} × ${itemLabel(i)}`).join(", ")}</div>
                  <div className="order-2 text-right font-medium tabular-nums lg:order-4">{formatPrice(o.totalCents)}</div>
                  <div className="order-5 col-span-2 flex flex-wrap gap-1 lg:col-span-1 lg:justify-end">
                    <StatusBadge status={o.status} />
                    <PaymentBadge method={o.paymentMethod} status={o.paymentStatus} />
                    {o.archivedAt && <ArchivedBadge />}
                  </div>
                  <div className="order-6 hidden text-lg text-chocolat/50 lg:block" aria-hidden>
                    ›
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
