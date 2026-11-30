"use client";

import Link from "next/link";
import { useActionState, useMemo, useState } from "react";
import { QuantityStepper } from "@/components/add-to-cart";
import { useCart } from "@/components/cart";
import { formatPrice, PAYMENT_LABELS } from "@/lib/format";
import { placeOrder, type CheckoutState } from "./actions";

type Point = {
  id: string;
  name: string;
  address: string;
  details: string;
  slots: { id: string; day: string; dayLabel: string; dayShort: { weekday: string; date: string }; timeLabel: string; remaining: number }[];
};

export function CheckoutForm({
  points,
  paymentMethods,
  leadTimeHours,
}: {
  points: Point[];
  paymentMethods: (keyof typeof PAYMENT_LABELS)[];
  leadTimeHours: number;
}) {
  const cart = useCart();
  const [state, action, pending] = useActionState<CheckoutState, FormData>(placeOrder, null);
  const [slotId, setSlotId] = useState("");
  const [payment, setPayment] = useState(paymentMethods.length === 1 ? paymentMethods[0] : "");

  // Les créneaux sont rangés par jour, puis une ligne par point de retrait.
  const days = useMemo(() => {
    const map = new Map<string, { label: string; short: Point["slots"][number]["dayShort"]; full: boolean; rows: { point: Point; slots: Point["slots"] }[] }>();
    for (const p of points) {
      for (const s of p.slots) {
        if (!map.has(s.day)) map.set(s.day, { label: s.dayLabel, short: s.dayShort, full: true, rows: [] });
        const d = map.get(s.day)!;
        if (s.remaining > 0) d.full = false;
        if (d.rows.at(-1)?.point.id !== p.id) d.rows.push({ point: p, slots: [] });
        d.rows.at(-1)!.slots.push(s);
      }
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => ({ day, ...d }));
  }, [points]);

  // Un seul jour affiché à la fois : sans choix du client, le premier jour qui a encore de la place.
  const [viewedDay, setViewedDay] = useState("");
  const shownDay = days.find((d) => d.day === viewedDay) ?? days.find((d) => !d.full) ?? days[0];

  const chosenPoint = points.find((p) => p.slots.some((s) => s.id === slotId));
  const chosenSlot = chosenPoint?.slots.find((s) => s.id === slotId);
  const chosen = chosenPoint && chosenSlot ? { point: chosenPoint, slot: chosenSlot } : null;

  if (!cart.ready) return <p className="text-chocolat/75">Chargement du panier…</p>;

  if (cart.lines.length === 0)
    return (
      <div className="max-w-md py-6">
        <p className="text-lg">Votre panier est vide. Choisissez vos pâtisseries sur la carte de Noël.</p>
        <Link href="/" className="btn mt-5">
          Voir la carte
        </Link>
      </div>
    );

  const missing = !chosen ? "Choisissez un créneau de retrait." : !payment ? "Choisissez un mode de paiement." : null;

  return (
    <form action={action} className="grid items-start gap-10 lg:grid-cols-[1fr_360px]">
      <input type="hidden" name="items" value={JSON.stringify(cart.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, quantity: l.quantity })))} />
      <input type="hidden" name="pickupSlotId" value={chosen?.slot.id ?? ""} />
      <input type="hidden" name="paymentMethod" value={payment} />

      <div className="space-y-10">
        <Step n={1} title="Retrait">
          {days.length === 0 ? (
            <p className="text-chocolat/75">Aucun créneau de retrait n&apos;est disponible pour le moment.</p>
          ) : (
            <div>
              <p className="text-sm text-chocolat/75">
                {days.length > 1 ? "Choisissez le jour, puis votre créneau" : "Choisissez votre créneau"}, à côté du point de retrait qui vous
                convient. Seuls les créneaux à plus de {leadTimeHours} heures sont proposés. Votre commande est préparée le jour même du retrait.
              </p>
              {days.length > 1 && (
                <div role="group" aria-label="Jour de retrait" className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-2">
                  {days.map((d) => {
                    const shown = d.day === shownDay.day;
                    const holdsChoice = chosen?.slot.day === d.day;
                    return (
                      <button
                        type="button"
                        key={d.day}
                        aria-pressed={shown}
                        aria-controls="creneaux-du-jour"
                        aria-label={`${d.label}${d.full ? " (complet)" : ""}${holdsChoice ? " (créneau choisi)" : ""}`}
                        disabled={d.full}
                        onClick={() => setViewedDay(d.day)}
                        className={`relative rounded-xl border px-1 py-2 text-center leading-tight transition-colors disabled:cursor-not-allowed disabled:border-transparent disabled:bg-transparent disabled:text-chocolat/45 disabled:line-through ${shown ? "border-chocolat bg-chocolat text-white" : holdsChoice ? "border-2 border-chocolat bg-papier" : "border-cacao/35 bg-papier hover:border-chocolat"}`}
                      >
                        <span className={`block text-xs ${shown ? "text-white/80" : "text-chocolat/70"}`}>{d.short.weekday}</span>
                        <span className="block text-sm font-semibold whitespace-nowrap">{d.short.date}</span>
                        {holdsChoice && (
                          <span aria-hidden className={`absolute top-1 right-1.5 h-1.5 w-1.5 rounded-full ${shown ? "bg-white" : "bg-pervenche"}`} />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
              <section id="creneaux-du-jour" role="radiogroup" aria-label={`Créneaux du ${shownDay.label}`} className="mt-5">
                <h3 className="font-semibold first-letter:uppercase">{shownDay.label}</h3>
                <div className="mt-2 divide-y divide-cacao/20 rounded-lg border border-cacao/25 bg-papier/60">
                  {shownDay.rows.map(({ point: p, slots }) => (
                    <div
                      key={p.id}
                      className={`grid gap-x-5 gap-y-2 px-4 py-3 sm:grid-cols-[13rem_1fr] sm:items-center ${chosen?.point.id === p.id && chosen.slot.day === shownDay.day ? "bg-papier" : ""}`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium">{p.name}</div>
                        <div className="text-sm text-chocolat/75">{p.address}</div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {slots.map((s) => (
                          <button
                            type="button"
                            role="radio"
                            aria-checked={slotId === s.id}
                            aria-label={`${shownDay.label}, ${s.timeLabel}, ${p.name}${s.remaining === 0 ? " (complet)" : ""}`}
                            key={s.id}
                            disabled={s.remaining === 0}
                            onClick={() => setSlotId(s.id)}
                            className={`rounded-full border px-4 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:border-transparent disabled:bg-transparent disabled:text-chocolat/45 disabled:line-through ${slotId === s.id ? "border-chocolat bg-chocolat text-white" : "border-cacao/35 bg-papier hover:border-chocolat"}`}
                          >
                            {s.timeLabel}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </Step>

        <Step n={2} title="Vos coordonnées">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="label" htmlFor="customerName">Nom et prénom</label>
              <input className="input" id="customerName" name="customerName" required autoComplete="name" />
            </div>
            <div>
              <label className="label" htmlFor="email">Email</label>
              <input className="input" id="email" name="email" type="email" required autoComplete="email" />
              <p className="mt-1 text-sm text-chocolat/75">Pour recevoir la confirmation.</p>
            </div>
            <div>
              <label className="label" htmlFor="phone">Téléphone</label>
              <input className="input" id="phone" name="phone" type="tel" required autoComplete="tel" />
              <p className="mt-1 text-sm text-chocolat/75">En cas d&apos;imprévu le jour du retrait.</p>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="note">Une précision pour la boulangerie ? (facultatif)</label>
              <textarea className="input" id="note" name="note" rows={2} />
            </div>
          </div>
        </Step>

        <Step n={3} title="Paiement">
          {paymentMethods.length === 0 && <p className="text-chocolat/75">Aucun mode de paiement n&apos;est disponible pour le moment.</p>}
          <div className="space-y-2">
            {paymentMethods.map((m) => (
              <label
                key={m}
                className={`flex cursor-pointer items-start gap-3 rounded-lg border-2 bg-papier p-4 transition-colors ${payment === m ? "border-chocolat" : "border-cacao/20 hover:border-cacao"}`}
              >
                <input type="radio" name="_payment" checked={payment === m} onChange={() => setPayment(m)} className="mt-1 accent-chocolat" />
                <span>
                  <span className="block font-semibold">{PAYMENT_LABELS[m]}</span>
                  <span className="block text-sm text-chocolat/75">{PAYMENT_HELP[m]}</span>
                </span>
              </label>
            ))}
          </div>
        </Step>
      </div>

      <aside className="lg:sticky lg:top-6">
        <div className="rounded-2xl border-2 border-cacao bg-papier px-6 pt-6 pb-5 outline-2 -outline-offset-[10px] outline-cacao/50 outline-dotted">
          <h2 className="text-center font-display text-3xl leading-none">Votre commande</h2>
          <ul className="mt-5 space-y-4">
            {cart.lines.map((l) => (
              <li key={l.key}>
                <div className="flex items-end">
                  <span className="font-medium">{l.name}</span>
                  <span className="leader" aria-hidden />
                  <span>{formatPrice(l.priceCents * l.quantity)}</span>
                </div>
                <div className="mt-2 flex items-center gap-3 text-sm">
                  <QuantityStepper value={l.quantity} onChange={(v) => cart.setQuantity(l.key, v)} label={l.name} />
                  <span className="text-chocolat/75">{formatPrice(l.priceCents)} pièce</span>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-5 flex items-end border-t border-cacao/50 pt-3 text-lg font-semibold">
            <span>Total</span>
            <span className="flex-1" />
            <span>{formatPrice(cart.totalCents)}</span>
          </div>
          <div className="mt-4 border-t border-dotted border-cacao/50 pt-3 text-sm" aria-live="polite">
            <div className="font-semibold">Retrait</div>
            {chosen ? (
              <>
                <div className="first-letter:uppercase">
                  {chosen.slot.dayLabel}, {chosen.slot.timeLabel}
                </div>
                <div>{chosen.point.name}</div>
                <div className="text-chocolat/75">{chosen.point.address}</div>
                {chosen.point.details && <div className="mt-1 text-chocolat/75">{chosen.point.details}</div>}
              </>
            ) : (
              <div className="text-chocolat/75">Créneau à choisir.</div>
            )}
          </div>
        </div>

        <div className="mt-5 space-y-3">
          {state?.error && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              {state.error}
            </p>
          )}
          <button type="submit" className="btn w-full py-3 text-base" disabled={pending || Boolean(missing)}>
            {pending ? "Envoi de la commande…" : payment === "STRIPE" ? "Payer et commander" : "Commander"}
          </button>
          {missing && <p className="text-center text-sm text-chocolat/75">{missing}</p>}
        </div>
      </aside>
    </form>
  );
}

const PAYMENT_HELP = {
  STRIPE: "Paiement sécurisé par Stripe, immédiatement.",
  TRANSFER: "Les coordonnées bancaires s'affichent après la commande.",
  CASH: "Vous payez en retirant votre commande.",
} as const;

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-4 flex items-baseline gap-3 border-b border-cacao/40 pb-2">
        <span className="font-display text-3xl leading-none text-pervenche">{n}.</span>
        <span className="font-display text-3xl leading-none">{title}</span>
      </h2>
      {children}
    </section>
  );
}
