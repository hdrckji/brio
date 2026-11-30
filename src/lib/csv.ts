// Écriture CSV pour Excel (FR) : séparateur point-virgule, cellules protégées contre l'exécution de formules.

// Un tableur exécute comme formule une cellule qui commence par = + - @ : on la neutralise avec une apostrophe.
// Les valeurs purement numériques (téléphone « +32 470… ») ne peuvent rien exécuter et restent intactes.
export const neutralizeFormula = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^[+\-]?[\d\s().\/-]*$/.test(s) ? `'${s}` : s);

export function csvCell(v: string | number) {
  const s = typeof v === "number" ? String(v) : neutralizeFormula(v);
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** BOM + point-virgule pour une ouverture correcte dans Excel (FR). */
export function toCsv(rows: (string | number)[][]) {
  return "﻿" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
}
