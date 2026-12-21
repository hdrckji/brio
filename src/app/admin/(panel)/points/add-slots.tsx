"use client";

import { useActionState, useState } from "react";
import { addSlotsAction, type FormState } from "../../actions";

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${day}T12:00:00Z`));

/** Ajout de créneaux : on choisit un ou plusieurs jours, l'horaire habituel du point est déjà rempli. */
export function AddSlots({
  pickupPointId,
  today,
  defaultStart,
  defaultEnd,
  defaultCapacity,
}: {
  pickupPointId: string;
  today: string;
  defaultStart: string;
  defaultEnd: string;
  defaultCapacity: number;
}) {
  const [days, setDays] = useState<string[]>([]);
  const [picking, setPicking] = useState("");
  const [startTime, setStartTime] = useState(defaultStart);
  const [endTime, setEndTime] = useState(defaultEnd);
  const [capacity, setCapacity] = useState(String(defaultCapacity));
  const [split, setSplit] = useState("");
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await addSlotsAction(prev, formData);
    if (result?.ok) setDays([]);
    return result;
  }, null);

  const maxDay = `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`;
  // Au clavier, le navigateur signale des dates intermédiaires (année « 0002 ») : on n'ajoute qu'une date plausible.
  const pickDay = (value: string) => {
    if (value >= today && value <= maxDay) {
      setDays((d) => (d.includes(value) ? d : [...d, value].sort()));
      setPicking("");
    } else setPicking(value);
  };
  const id = (name: string) => `${name}-${pickupPointId}`;

  return (
    <form action={action} className="space-y-3 border-t border-chocolat/10 px-4 py-4 text-sm">
      <input type="hidden" name="pickupPointId" value={pickupPointId} />
      {days.map((d) => (
        <input key={d} type="hidden" name="days" value={d} />
      ))}
      <div className="font-semibold">Ajouter des créneaux</div>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div>
          <label className="label" htmlFor={id("jour")}>
            {days.length === 0 ? "Jour" : "Ajouter un autre jour"}
          </label>
          <input className="input w-44" id={id("jour")} type="date" min={today} max={maxDay} value={picking} onChange={(e) => pickDay(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor={id("de")}>De</label>
          <input className="input w-32" id={id("de")} type="time" name="startTime" required value={startTime} onChange={(e) => setStartTime(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor={id("a")}>À</label>
          <input className="input w-32" id={id("a")} type="time" name="endTime" required value={endTime} onChange={(e) => setEndTime(e.target.value)} />
        </div>
        <button type="submit" className="btn" disabled={pending || days.length === 0}>
          {pending ? "…" : days.length > 1 ? `Ajouter ces ${days.length} jours` : "Ajouter"}
        </button>
      </div>
      {days.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Jours choisis">
          {days.map((d) => (
            <li key={d} className="flex items-center gap-1 rounded-full border border-chocolat/30 bg-creme py-1 pr-1 pl-3">
              <span>{dayLabel(d)}</span>
              <button
                type="button"
                aria-label={`Enlever ${dayLabel(d)}`}
                className="grid h-6 w-6 place-items-center rounded-full hover:bg-kraft"
                onClick={() => setDays((all) => all.filter((x) => x !== d))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <details className="text-chocolat/80">
        <summary className="cursor-pointer select-none">Plus d&apos;options</summary>
        <div className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-3">
          <div>
            <label className="label" htmlFor={id("max")}>Commandes max par créneau</label>
            <input className="input w-32" id={id("max")} type="number" name="capacity" min={1} required value={capacity} onChange={(e) => setCapacity(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor={id("decoupe")}>Découper la plage en créneaux de (minutes)</label>
            <input className="input w-32" id={id("decoupe")} type="number" name="splitMinutes" min={5} step={5} placeholder="Non" value={split} onChange={(e) => setSplit(e.target.value)} />
          </div>
        </div>
        <p className="mt-2 text-xs text-chocolat/75">
          Sans découpage, chaque jour reçoit un seul créneau, de l&apos;heure de début à l&apos;heure de fin.
        </p>
      </details>
      {state?.error && <p role="alert" className="rounded-md bg-red-50 p-3 text-red-700">{state.error}</p>}
      {state?.ok && <p role="status" className="rounded-md bg-green-50 p-3 text-green-800">{state.ok}</p>}
    </form>
  );
}
