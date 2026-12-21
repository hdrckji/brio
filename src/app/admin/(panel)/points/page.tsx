import Link from "next/link";
import { db } from "@/lib/db";
import { PointForm } from "./point-form";
import { PointSlots } from "./point-slots";
import { requireAdmin } from "@/lib/auth";

export default async function PointsPage() {
  await requireAdmin();
  const points = await db.pickupPoint.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      slots: {
        where: { endsAt: { gte: new Date() } },
        orderBy: { startsAt: "asc" },
        include: { _count: { select: { orders: { where: { status: { not: "CANCELLED" } } } } } },
      },
    },
  });
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-5xl leading-none">Points de retrait et créneaux</h1>
        <p className="mt-2 max-w-2xl text-sm text-chocolat/75">
          Pour ajouter des créneaux, choisissez le ou les jours sous le point de retrait : l&apos;horaire habituel est déjà rempli. « Retirer »
          enlève un créneau de la vente.
        </p>
      </div>
      {points.length === 0 && <p className="text-sm text-chocolat/75">Aucun point de retrait pour le moment.</p>}
      {points.map((p) => (
        <section key={p.id} id={`point-${p.id}`} className="card scroll-mt-4 p-0">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-3">
            <div>
              <h2 className="text-lg font-semibold">
                {p.name}
                {!p.active && <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">Masqué aux clients</span>}
              </h2>
              <div className="text-sm text-chocolat/75">{p.address}</div>
            </div>
            <Link href={`/admin/points/${p.id}`} className="text-sm text-pervenche hover:underline">
              Modifier le point
            </Link>
          </div>
          <PointSlots
            pointId={p.id}
            // Les créneaux retirés ne restent affichés que s'il y a encore des commandes à y remettre.
            slots={p.slots.filter((s) => s.active || s._count.orders > 0).map((s) => ({ ...s, orders: s._count.orders }))}
          />
        </section>
      ))}
      <details className="card" open={points.length === 0}>
        <summary className="cursor-pointer font-semibold select-none">Ajouter un point de retrait</summary>
        <div className="mt-4">
          <PointForm />
        </div>
      </details>
    </div>
  );
}
