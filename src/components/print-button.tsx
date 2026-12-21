"use client";

export function PrintButton({ children = "Imprimer", className = "btn" }: { children?: React.ReactNode; className?: string }) {
  return (
    <button type="button" className={`${className} print:hidden`} onClick={() => window.print()}>
      {children}
    </button>
  );
}
