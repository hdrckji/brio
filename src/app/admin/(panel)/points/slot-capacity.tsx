"use client";

import { useState, useTransition } from "react";
import { setSlotCapacity } from "../../actions";

/** Nombre maximum de commandes d'un créneau : s'enregistre tout seul quand on quitte le champ. */
export function SlotCapacity({ id, capacity, label }: { id: string; capacity: number; label: string }) {
  const [value, setValue] = useState(String(capacity));
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");
  const [pending, startTransition] = useTransition();

  const save = () => {
    const n = Number(value);
    if (n === capacity) return;
    if (!Number.isInteger(n) || n < 1) return setStatus("error");
    startTransition(async () => {
      const result = await setSlotCapacity(id, n);
      setStatus(result?.error ? "error" : "saved");
    });
  };

  return (
    <span className="inline-flex items-center gap-1">
      <input
        className={`input w-16 px-2 py-1 text-center tabular-nums ${status === "error" ? "border-red-500" : ""}`}
        type="number"
        min={1}
        aria-label={label}
        aria-invalid={status === "error"}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setStatus("idle");
        }}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
      <span className="w-4 text-green-700" aria-live="polite">
        {pending ? "…" : status === "saved" ? "✓" : ""}
      </span>
    </span>
  );
}
