import { ConfirmButton, SubmitButton } from "@/components/action-form";
import { dayKey, formatDate, formatDayShort, formatTime, toLocalInput } from "@/lib/format";
import { removeSlotAction, reopenSlot } from "../../actions";
import { AddSlots } from "./add-slots";
import { SlotCapacity } from "./slot-capacity";

export type SlotRow = { id: string; startsAt: Date; endsAt: Date; capacity: number; active: boolean; orders: number };

const localTime = (d: Date) => toLocalInput(d).slice(11, 16);

/** Horaire et capacité proposés pour un nouveau créneau : ceux qui reviennent le plus souvent sur ce point. */
function usualSlot(slots: SlotRow[]) {
  const counts = new Map<string, { n: number; start: string; end: string; capacity: number }>();
  for (const s of slots.filter((x) => x.active)) {
    const key = `${localTime(s.startsAt)}-${localTime(s.endsAt)}`;
    const entry = counts.get(key) ?? { n: 0, start: localTime(s.startsAt), end: localTime(s.endsAt), capacity: s.capacity };
    entry.n++;
    counts.set(key, entry);
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  return best ?? { start: "", end: "", capacity: 10 };
}

/** Créneaux d'un point de retrait : la liste, le retrait en un clic et l'ajout par jours. */
export function PointSlots({ pointId, slots, emptyText = "Aucun créneau à venir." }: { pointId: string; slots: SlotRow[]; emptyText?: string }) {
  const usual = usualSlot(slots);
  return (
    <div>
      {slots.length === 0 ? (
        <p className="px-4 py-3 text-sm text-chocolat/75">{emptyText}</p>
      ) : (
        <ul className="text-sm">
          {slots.map((s, i) => {
            const firstOfDay = i === 0 || dayKey(slots[i - 1].startsAt) !== dayKey(s.startsAt);
            const slotLabel = `${formatDate(s.startsAt)}, ${formatTime(s.startsAt)}`;
            const short = formatDayShort(s.startsAt);
            return (
              // Téléphone : jour et heure sur une ligne avec l'action, les commandes dessous. Ordinateur : quatre colonnes.
              <li
                key={s.id}
                className={`grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-4 py-2 sm:grid-cols-[13rem_7.5rem_1fr_auto] ${firstOfDay ? "border-t border-chocolat/10" : ""} ${s.active ? "" : "text-chocolat/60"}`}
              >
                <div className="hidden font-medium first-letter:uppercase sm:block">{firstOfDay && formatDate(s.startsAt)}</div>
                <div className="tabular-nums">
                  <span className="font-medium first-letter:uppercase sm:hidden">{short.weekday} {short.date} · </span>
                  {formatTime(s.startsAt)} – {formatTime(s.endsAt)}
                </div>
                <div className="order-last col-span-2 sm:order-none sm:col-span-1">
                  {s.active ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span className={s.orders >= s.capacity ? "font-semibold text-pervenche" : ""}>
                        {s.orders} commande{s.orders > 1 ? "s" : ""} sur
                      </span>
                      <SlotCapacity id={s.id} capacity={s.capacity} label={`Commandes max, ${slotLabel}`} />
                    </span>
                  ) : (
                    <span>
                      Fermé{s.orders > 0 && ` · ${s.orders} commande${s.orders > 1 ? "s" : ""} à remettre`}
                    </span>
                  )}
                </div>
                <form action={s.active ? removeSlotAction : reopenSlot} className="text-right">
                  <input type="hidden" name="id" value={s.id} />
                  {!s.active ? (
                    <SubmitButton className="text-pervenche hover:underline">Rouvrir</SubmitButton>
                  ) : s.orders > 0 ? (
                    <ConfirmButton
                      className="text-red-700 hover:underline"
                      message={`Ce créneau a ${s.orders} commande${s.orders > 1 ? "s" : ""}. Il sera fermé aux nouvelles commandes ; celles déjà passées ne changent pas. Continuer ?`}
                    >
                      Retirer
                    </ConfirmButton>
                  ) : (
                    <SubmitButton className="text-red-700 hover:underline">Retirer</SubmitButton>
                  )}
                </form>
              </li>
            );
          })}
        </ul>
      )}
      <AddSlots pickupPointId={pointId} today={dayKey(new Date())} defaultStart={usual.start} defaultEnd={usual.end} defaultCapacity={usual.capacity} />
    </div>
  );
}
