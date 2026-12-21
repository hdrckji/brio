import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, ConfirmButton } from "@/components/action-form";
import { db } from "@/lib/db";
import { deleteAllSlots, deletePickupPoint } from "../../../actions";
import { PointForm } from "../point-form";
import { PointSlots } from "../point-slots";
import { requireAdmin } from "@/lib/auth";

export default async function PointPage({ params, searchParams }: PageProps<"/admin/points/[id]">) {
  await requireAdmin();
  const { id } = await params;
  const sp = await searchParams;
  const showPast = sp.passes === "1";
  const point = await db.pickupPoint.findUnique({
    where: { id },
    include: {
      slots: {
        where: showPast ? {} : { endsAt: { gte: new Date() } },
        orderBy: { startsAt: "asc" },
        include: { _count: { select: { orders: { where: { status: { not: "CANCELLED" } } } } } },
      },
    },
  });
  if (!point) notFound();
  // Tous les créneaux du point, y compris les passés masqués dans la liste.
  const totalSlots = await db.pickupSlot.count({ where: { pickupPointId: id } });

  return (
    <div className="space-y-6">
      <Link href="/admin/points" className="text-sm text-chocolat/75 hover:text-chocolat">Points de retrait et créneaux</Link>
      <h1 className="font-display text-5xl leading-none">{point.name}</h1>

      <PointForm point={point} />

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-2xl">Créneaux</h2>
          <Link href={showPast ? `/admin/points/${id}` : `/admin/points/${id}?passes=1`} className="text-sm text-pervenche hover:underline">
            {showPast ? "Masquer les créneaux passés" : "Afficher aussi les créneaux passés"}
          </Link>
        </div>
        <div className="card p-0">
          <PointSlots pointId={point.id} slots={point.slots.map((s) => ({ ...s, orders: s._count.orders }))} emptyText="Aucun créneau." />
        </div>
        {/* Le formulaire reste affiché une fois tout supprimé, pour garder le message de résultat. */}
        <ActionForm action={deleteAllSlots} className="space-y-3">
          <input type="hidden" name="pickupPointId" value={point.id} />
          {totalSlots > 0 && (
            <ConfirmButton
              message={`Supprimer les ${totalSlots} créneau(x) de ce point de retrait, passés compris ? Ceux qui ont déjà des commandes seront fermés, pas supprimés.`}
              className="text-sm text-red-700 hover:underline"
            >
              Supprimer tous les créneaux
            </ConfirmButton>
          )}
        </ActionForm>
      </section>

      <form action={deletePickupPoint} className="border-t border-chocolat/10 pt-6">
        <input type="hidden" name="id" value={point.id} />
        <ConfirmButton message="Supprimer ce point de retrait ? S'il a déjà des commandes, il sera seulement désactivé.">
          Supprimer le point de retrait
        </ConfirmButton>
      </form>
    </div>
  );
}
