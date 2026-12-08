// Incomplete photos: a supplier that prints a quantity total at the bottom almost every time (Bimbo "PIEZAS EN VENTA",
// LALA "TOTAL EN PIEZAS", Arca "TotalPiezas") and none on this read means the photo stopped before the end of the ticket or
// a page is missing (Contry Bimbo Nov 27 and Dec 4: no total, so nothing proved pieces on 34 rows). Judged from the
// supplier's own history, so suppliers that never print a total never trigger it. No AI, no cost.
import type { Transcription } from './transcribe.ts';

type Totals = Transcription['printedTotals'] | null | undefined;
const money = (label: string, value: string) => /\$/.test(value) || /IMPORTE|PAGAR|\bIVA\b|IEPS|MONTO|SALDO|PRECIO/i.test(label);
// Any printed total that isn't money: pieces, cajas, kilos, renglones, items. Seeing one means the bottom made it into the photo.
export const quantityTotals = (totals: Totals) => (totals ?? []).filter(x => x?.label && x.value != null && !money(x.label, String(x.value)) && /\d/.test(String(x.value)));
export const hasQuantityTotal = (totals: Totals) => quantityTotals(totals).length > 0;

export const MISSING_TOTAL = 'No se ve el total';
export const MIN_HISTORY = 5, USUAL_SHARE = 0.8, HISTORY = 30; // HISTORY: newest reads of the supplier looked at

// history: this supplier's other saved reads (their printedTotals), newest first.
export function missingTotal(supplier: string | null, totals: Totals, history: Totals[]): string | null {
  if (!supplier || hasQuantityTotal(totals) || history.length < MIN_HISTORY) return null;
  const withTotal = history.filter(hasQuantityTotal);
  if (withTotal.length < USUAL_SHARE * history.length) return null;
  const labels = new Map<string, number>();
  for (const h of withTotal) for (const x of quantityTotals(h)) {
    const l = x.label.replace(/\(?\s*(?:photo|foto)\s*\d+\s*\)?/i, '').replace(/[:=]\s*$/, '').trim();
    labels.set(l, (labels.get(l) ?? 0) + 1);
  }
  // A bare "Total" tells the receiver nothing; name the label only when it says what it counts.
  const usual = [...labels].filter(([l]) => /[A-Z]{3,}/i.test(l.replace(/\bTOTAL(ES)?\b/gi, ''))).sort((a, b) => b[1] - a[1])[0]?.[0];
  return `${MISSING_TOTAL} de la factura${usual ? ` ("${usual}")` : ''}: ${supplier} casi siempre lo imprime al final. Puede faltar el final del ticket o una página: vuelve a tomar la foto completa, hasta el final.`;
}

// «Fotos con problemas» (Masterview screen): every upload in the window, counted per hub and per person, so the pattern
// shows. Recomputed from the saved reads every time, so reads from before the warning existed count too.
export interface PhotoRead {
  at: string; hub: string; who: string | null; supplier: string | null; reference: string | null;
  status: string; error: string | null; warnings: string[]; totals: Totals;
}
export type PhotoProblem = 'sinTotal' | 'chueca' | 'noCuadra' | 'noLeida';
export const PROBLEM_LABELS: Record<PhotoProblem, string> = {
  sinTotal: 'No se ve el total', chueca: 'Foto chueca o doblada', noCuadra: 'El total no cuadra', noLeida: 'No se pudo leer',
};
export interface PhotoIssue { at: string; hub: string; who: string; supplier: string; reference: string; problems: PhotoProblem[] }
export interface PhotoGroup { hub: string; who: string; reads: number; withProblems: number; counts: Record<PhotoProblem, number> }

// Failures that aren't the photo's fault: our token limit, credits, a busy service or server.
const notThePhoto = (error: string | null) => /max_tokens|cr[eé]dito|saturado|servidor|HTTP \d/i.test(error ?? '');
const SHIFTED = 'vuelve a tomar la foto derecha', MISMATCH = 'no cuadra con la suma leída';

// reads: newest first, all of them (older reads give each supplier its history); only those on or after `since` count.
export function photoProblems(reads: PhotoRead[], since: string) {
  const bySupplier = new Map<string, PhotoRead[]>();
  for (const r of reads) if (r.status === 'complete' && r.supplier) bySupplier.set(r.supplier, [...(bySupplier.get(r.supplier) ?? []), r]);
  const issues: PhotoIssue[] = [], groups = new Map<string, PhotoGroup>();
  for (const r of reads) {
    if (r.at < since) continue;
    const problems: PhotoProblem[] = [];
    if (r.status === 'failed') { if (!notThePhoto(r.error)) problems.push('noLeida'); }
    else if (r.status === 'complete') {
      const others = (bySupplier.get(r.supplier ?? '') ?? []).filter(o => o !== r).slice(0, HISTORY).map(o => o.totals);
      if (r.warnings.some(w => w.startsWith(MISSING_TOTAL)) || missingTotal(r.supplier, r.totals, others)) problems.push('sinTotal');
      if (r.warnings.some(w => w.includes(SHIFTED))) problems.push('chueca');
      if (r.warnings.some(w => w.includes(MISMATCH))) problems.push('noCuadra');
    } else continue; // still processing
    const who = r.who ?? 'Sin nombre', key = `${r.hub}|${who}`;
    const g = groups.get(key) ?? { hub: r.hub, who, reads: 0, withProblems: 0, counts: { sinTotal: 0, chueca: 0, noCuadra: 0, noLeida: 0 } };
    g.reads++; if (problems.length) g.withProblems++;
    for (const p of problems) g.counts[p]++;
    groups.set(key, g);
    if (problems.length) issues.push({ at: r.at, hub: r.hub, who, supplier: r.supplier ?? 'Proveedor sin identificar', reference: r.reference ?? 'Sin folio', problems });
  }
  return { groups: [...groups.values()].sort((a, b) => b.withProblems - a.withProblems || a.hub.localeCompare(b.hub) || a.who.localeCompare(b.who)), issues };
}

export function photoTable(issues: PhotoIssue[]): string[][] {
  return [['Fecha', 'Hub', 'Quién', 'Proveedor', 'Folio', 'Problema'],
    ...issues.map(i => [i.at.slice(0, 10), i.hub, i.who, i.supplier, i.reference, i.problems.map(p => PROBLEM_LABELS[p]).join(' / ')])];
}
export const PHOTO_SHEET = { sheet: 'Fotos con problemas', widths: [12, 18, 24, 26, 22, 40], numbers: [] as number[] };
