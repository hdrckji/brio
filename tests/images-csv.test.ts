import { describe, expect, it } from "vitest";
import { csvCell, neutralizeFormula, toCsv } from "@/lib/csv";
import { sniffImageMime } from "@/lib/images";

const bytes = (head: number[] | string, length = 32) => {
  const b = new Uint8Array(length);
  b.set(typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head);
  return b;
};

describe("sniffImageMime", () => {
  it("reconnaît les formats acceptés d'après leur contenu", () => {
    expect(sniffImageMime(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageMime(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffImageMime(bytes("GIF89a"))).toBe("image/gif");
    expect(sniffImageMime(bytes("RIFF\0\0\0\0WEBP"))).toBe("image/webp");
    expect(sniffImageMime(bytes("\0\0\0\x1cftypavif"))).toBe("image/avif");
  });

  it("refuse un SVG, du HTML ou un fichier trop court", () => {
    expect(sniffImageMime(bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 80))).toBeNull();
    expect(sniffImageMime(bytes("<!doctype html><script>"))).toBeNull();
    expect(sniffImageMime(bytes([0xff, 0xd8, 0xff], 3))).toBeNull();
    expect(sniffImageMime(bytes("RIFF\0\0\0\0WAVE"))).toBeNull();
  });
});

describe("export CSV", () => {
  it("neutralise ce qu'un tableur exécuterait comme formule", () => {
    expect(neutralizeFormula("=HYPERLINK(\"http://x\")")).toBe("'=HYPERLINK(\"http://x\")");
    expect(neutralizeFormula("+SUM(A1)")).toBe("'+SUM(A1)");
    expect(neutralizeFormula("-2+cmd|' /C calc'!A0")).toBe("'-2+cmd|' /C calc'!A0");
    expect(neutralizeFormula("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(neutralizeFormula("\t=1+1")).toBe("'\t=1+1");
  });

  it("laisse intacts les numéros de téléphone et le texte courant", () => {
    expect(neutralizeFormula("+32 470 12 34 56")).toBe("+32 470 12 34 56");
    expect(neutralizeFormula("-5")).toBe("-5");
    expect(neutralizeFormula("Sans gluten = important")).toBe("Sans gluten = important");
  });

  it("met entre guillemets les cellules contenant un séparateur, un guillemet ou un retour à la ligne", () => {
    expect(csvCell("Martin; Camille")).toBe('"Martin; Camille"');
    expect(csvCell('dit "Cam"')).toBe('"dit ""Cam"""');
    expect(csvCell("ligne 1\nligne 2")).toBe('"ligne 1\nligne 2"');
    expect(csvCell(12)).toBe("12");
  });

  it("produit un fichier lisible par Excel : BOM, point-virgule, CRLF", () => {
    expect(toCsv([["Réf", "Total"], ["BR-ABC123", "12,00"]])).toBe("﻿Réf;Total\r\nBR-ABC123;12,00");
  });
});
