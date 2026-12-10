// Lean reader, step 2: deterministic matching + quantity rules. No AI, no cost.
// Input: a Transcription (lean/transcribe.ts) and the Calii catalog.
// Output: one proposal per row with a status the review screen can act on:
//   ok       → exact Masterview match (barcode, or this supplier's SKU), quantity resolved, row ticked (see pageMarks).
//              Bulk-confirmable. Nothing else may be ok: a saved mapping is one person's earlier pick, not Masterview.
//   review   → something needs a human (reasons say what). Never auto-confirmed.
//   excluded → row crossed out on the invoice. Left out of the receiving list by default.

import type { Transcription, TranscribedRow } from './transcribe.ts';

export interface CatalogItem {
  id: string;
  name: string;          // "Item" column (exact Retool text)
  sku: string;           // Calii sku
  supplier: string;      // Proveedor
  supplierSku: string;   // SKU Proveedor
  barcodes: string[];    // Código de Barras (may hold several)
  purchaseUnit: string;  // Unidad de compra (Caja / Pieza / '')
  perPurchaseUnit: number | null; // Peso neto o piezas (por unidad de compra)
  aliases?: string[];    // the Item text in other cities, for description candidates
  otherCity?: string;    // this entry is that city's row, not the hub's: a candidate, never auto-selected
  purchasingOff?: boolean; // "Deshabilitar compras" in this city: still matchable by code, last among suggestions
  byWeight?: boolean;    // Calii Unit kg: Retool counts this item in kilos (CAFISON, Maroa, Sabropollo pechuga)
}

export interface Candidate { id: string; name: string; sku: string; score: number; otherCity?: string; purchasingOff?: boolean }

export interface Proposal {
  row: TranscribedRow;
  item: CatalogItem | null;
  matchedBy: 'barcode' | 'supplierSku' | 'caliiSku' | 'mapping' | null;
  candidates: Candidate[];
  quantity: number | null;
  quantityBasis: string;
  status: 'ok' | 'review' | 'excluded';
  reasons: string[];
  confident: boolean;    // product from an exact Masterview code (barcode, or this supplier's SKU) with nothing disputing it
  quantityOk: boolean;   // quantity resolved by the rules, nothing to check
  gap: string | null;    // why Masterview couldn't answer this row by itself; null = exact match. For the report to commercial.
  caseSize?: number;     // pieces per billed caja, proven by the invoice's pieces total (casesProof); the Review screen reuses it
  quantityItem?: CatalogItem; // the product a person picked for this row (MatchOptions.picks): the quantity was checked against it
}

export interface MatchResult {
  supplier: string | null;
  proposals: Proposal[];
  totalsOk: boolean | null;   // null = invoice prints no quantity total
  warnings: string[];         // document-level, shown above the list; a failed total blocks bulk confirm
}

// captura (default): the receiver's sheet, handwriting rules over printing, a person confirms every row.
// recepcion: the clean invoice scanned on arrival and never confirmed here (mh-recibo reads it). Printed numbers only,
// marks ignored, nothing excluded, and a product is given only when `confident`; otherwise item is null and the
// tentative product leads the candidates.
// supplier: the supplier the receiver chose in mh-recibo (rec_events 'abrir' detalle.proveedor, the Masterview name). It is the
// invoice's supplier, full stop: codes that point to another supplier only add a warning that asks, they never replace it
// (Dec 10, CH Guadalupe Mr Tofu 7877: T2S had 2 of its 6 codes, won the vote and made two Beyond Meat rows "sure" La Costeña).
// picks: products a person picked in mh-recibo, by 0-based row. Only the quantity is checked against them (Masterview's caja,
// packs, kg): identity, confident and the record's sku stay as the codes say, since a pick is one person's choice. Without
// this a row read with no product kept a quantity nothing had checked (D&D Carlos V Dec 9: "10/17GR" Pza 1, picked as
// TLC308 Caja × 10, went out as a sure 1).
export interface MatchOptions { mode?: 'captura' | 'recepcion'; supplier?: string | null; picks?: ReadonlyMap<number, CatalogItem> }

// Confirmed supplier code → Calii id mappings learned from past receipts (key: `${supplier}|${code}`).
export type Mappings = Map<string, string>;

const clean = (v: unknown) => { const s = String(v ?? '').trim(); return s === '-' || s === "'-" ? '' : s; };
// One Retool masterview row (CSV export, or the whitelisted raw columns in the database) → CatalogItem.
export function catalogItem(r: Record<string, unknown>): CatalogItem {
  const n = parseFloat(clean(r['Peso neto o piezas (por unidad de compra)']).replace(',', '.'));
  return {
    id: clean(r['id']),
    name: clean(r['Item']),
    sku: clean(r['sku']),
    supplier: clean(r['Proveedor']),
    supplierSku: clean(r['SKU Proveedor']),
    barcodes: clean(r['Código de Barras']).split(/[,;/\s]+/).filter(Boolean),
    purchaseUnit: clean(r['Unidad de compra']),
    perPurchaseUnit: Number.isFinite(n) && n > 0 ? n : null,
    ...(/^(true|s[ií]|1)$/i.test(clean(r['Deshabilitar compras'])) ? { purchasingOff: true } : {}),
    ...(/^kgs?$/i.test(clean(r['Calii Unit'])) ? { byWeight: true } : {}),
  };
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export function normCode(v: string): string {
  const s = String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s;
}
const isBarcodeHeader = (h: string) => /BARRA|EAN|UPC|GTIN/i.test(h);
// SAT unit keys aren't product codes either: CH Guadalupe's Granjas Orespi prints "Código: H87" on every egg row, Bokados
// "CVEUDM", Wild Foods "Código Unidad". Saved as a mapping key, one pick would pre-fill every row.
const isUnitCode = (h: string, v: string) =>
  /UNIDAD|\bUDM\b|CVEUDM|\bU\.?M\.?$/i.test(h) || /^(H87|E48|KGM|GRM|LTR|MLT|XBX|XPK|XUN|XKI|XPX|XBG|XBO|XCN|XCT|XSA|XLT|ACT)$/i.test(v.trim());
// "Clave prod." is fiscal only when it holds an 8-digit SAT code: Tía Ofilia (PT100CO04), Zumitam and TR Derivados (EAN-13)
// print their own codes under it (CH Guadalupe, Dec 1). "Clave Prod. Serv." / ClaveProdServ is always fiscal.
const isFiscal = (h: string, v: string) =>
  /CVE ?PROD|PROD\.? ?SERV|\bSAT\b|CLAVE ?SAT|OBJETO/i.test(h) || /CLAVE ?PROD(?!UCTO)/i.test(h) && /^\d{8}$/.test(v.trim()) || /^5\d{7}$/.test(v.replace(/\D/g, '')) || isUnitCode(h, v);

export function rowCodes(row: TranscribedRow) {
  const barcodes = new Set<string>(), keys = new Set<string>(), calii = new Set<string>();
  // Several codes in one cell: Corona prints "50112000 (CC17003)", the fiscal code and its own code in parentheses.
  // Every piece is tried as well as the whole cell. Spaces only split when every piece has a digit ("LEES 540" stays one).
  const parts = (row.codes ?? []).flatMap(c => {
    const byMark = c.value.split(/[()\/,;|]+/).map(s => s.trim()).filter(Boolean);
    const bySpace = c.value.split(/[\s()\/,;|]+/).filter(Boolean);
    const pieces = bySpace.length > 1 && bySpace.every(s => /\d/.test(s)) ? bySpace : byMark;
    if (pieces.length < 2) return [c];
    const split = pieces.map(value => ({ header: c.header, value }));
    // With a fiscal code in it, the whole cell isn't a code ("50112000CC17003").
    return split.some(p => isFiscal(p.header, p.value)) ? split : [c, ...split];
  });
  // Our own SKU (ABC123): some suppliers print it (Sabropollo "COD:ROC211"). No barcode has that shape.
  for (const s of [...parts.map(c => c.value), row.description ?? '']) for (const m of s.matchAll(/\b[A-Z]{3}\d{3}\b/g)) calii.add(m[0]);
  for (const c of parts) {
    const n = normCode(c.value); if (!n) continue;
    if (isBarcodeHeader(c.header)) { barcodes.add(n); continue; }
    if (isFiscal(c.header, c.value)) continue;
    keys.add(n);
    if (/^\d{8,14}$/.test(n)) barcodes.add(n); // long numeric code may be a barcode
  }
  for (const m of (row.description ?? '').matchAll(/\d{8,14}/g)) if (!/^5\d{7}$/.test(m[0])) barcodes.add(normCode(m[0]));
  return { barcodes: [...barcodes], keys: [...keys], calii: [...calii] };
}
// Narrow route tickets print 12 of an EAN-13's 13 digits (Barcel Zapopan "750103045994" = Golden Nuts 7501030459941).
// The 13th is the check digit, so it can be computed; the 12-digit code stays too (it may be a real UPC-A, Takis 757528038205).
// Matching only: mapping keys and reception matchKeys keep the codes as printed.
export function ean13(code: string): string | null {
  if (!/^\d{12}$/.test(code)) return null;
  const sum = [...code].reduce((a, d, i) => a + +d * (i % 2 ? 3 : 1), 0);
  return code + ((10 - sum % 10) % 10);
}

// A GTIN-14 is a case code: indicator digit, the unit's 12 digits, check digit (Toyo "10073575295802"). Más Bodega P&G
// prints it with the SAT code stuck on ("17500435257982" + "12161902"). The unit's EAN-13 is computed from it.
export function unitGtin(code: string): string | null {
  const m = code.match(/^[1-8](\d{12})\d(?:\d{8})?$/);
  return m ? normCode(ean13(m[1])!) : null;
}

// Codes a confirmed mapping is saved under and looked up by (fiscal codes never count).
// A row with no code at all is remembered by its printed description (small suppliers print only the SAT code, which names
// a category: Di'delis prints 10151500 on 26 products). Like any mapping it only pre-fills a suggestion, never an ok row.
export const descriptionKey = (description: string | null | undefined) => { const k = normCode(fold(description ?? '')); return k.length >= 4 ? `DESC${k}` : null; };
export function mappingKeys(row: TranscribedRow): string[] {
  const c = rowCodes(row), codes = [...new Set([...c.keys, ...c.barcodes])], d = descriptionKey(row.description);
  return codes.length ? codes : d ? [d] : [];
}
// Keys for a pick made outside the review screen (mh-recibo): the row's codes, else its description, unless another
// row of the same invoice prints that description (match() ignores a description key then, so it isn't saved).
export function pickKeys(t: Transcription, i: number): string[] {
  const row = t.rows[i]; if (!row) return [];
  const keys = mappingKeys(row), d = descriptionKey(row.description);
  const same = (r: TranscribedRow) => fold(r.description ?? '').trim() === fold(row.description ?? '').trim();
  return keys.length === 1 && keys[0] === d && t.rows.some((r, j) => j !== i && same(r)) ? [] : keys;
}
// Supplier name mappings are keyed by: the catalog supplier when detected, else the printed name.
export const mappingSupplier = (r: MatchResult, t: Transcription) => r.supplier ?? t.supplier?.trim() ?? '';

// ---------- description similarity (fallback suggestions only) ----------
// Invoice shorthand → the word the catalog uses (Alpura prints "YOGHURT BAT FRESA", "LECHE DESL").
const SHORTHAND: Record<string, string> = { bat: 'batido', beb: 'bebible', desl: 'deslactosado', deslactosada: 'deslactosado', yog: 'yoghurt', yogurt: 'yoghurt', mant: 'mantequilla', ent: 'entera', crrco: 'carranco' };
function tokens(s: string): Set<string> {
  const t = fold(s)
    .replace(/(\d+(?:[.,]\d+)?)\s*(ml|m\.l\.|lt|lto|lts|litros?|l|g|gr|grs|kg|oz|pz|pzs)(?![a-z])/g, (_, n, u) => {
      let v = parseFloat(n.replace(',', '.')), unit = /^(gr|grs)$/.test(u) ? 'g' : /^(lt|lto|lts|litros?)$/.test(u) ? 'l' : u === 'm.l.' ? 'ml' : u === 'pzs' ? 'pz' : u;
      if (unit === 'ml' && v >= 1000) { v /= 1000; unit = 'l'; } // "1000 ML" = 1L
      return ` ${String(v)}${unit} `;
    })
    .split(/[^a-z0-9.]+/).filter(w => w.length > 1 && !['de', 'con', 'sin', 'nr', 'pet', 'la', 'el', 'pz'].includes(w));
  return new Set(t.map(w => SHORTHAND[w] ?? w));
}
// One slip in a long word still counts ("MOZARELLA" = mozzarella, "tortilla" = tortillas). Words of 5 letters only differ
// by a plural s, so pollo ≠ polvo; sizes and other numbers must match exactly.
function oneEdit(a: string, b: string) {
  if (a.length > b.length) [a, b] = [b, a];
  if (b.length - a.length > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return a.length === b.length ? a.slice(i + 1) === b.slice(i + 1) : a.slice(i) === b.slice(i + 1);
}
function nearWord(w: string, b: Set<string>) {
  if (b.has(w)) return true;
  if (w.length < 5 || /\d/.test(w)) return false;
  for (const x of b) {
    if (x.length < 5 || /\d/.test(x)) continue;
    if (Math.min(w.length, x.length) >= 6 ? oneEdit(w, x) : w + 's' === x || x + 's' === w) return true;
  }
  return false;
}
// The same size in another unit: "237 ML" = 237g (Clemente Jacques prints ml, Masterview g). Weak on its own: tocino 250g
// isn't aceite 250ml, so it counts like a word, not like a size.
const otherUnit = (w: string, b: Set<string>) => { const m = w.match(/^(\d+(?:\.\d+)?)(ml|g)$/); return !!m && b.has(m[1] + (m[2] === 'ml' ? 'g' : 'ml')); };
const sharesWord = (a: Set<string>, b: Set<string>) => [...a].some(w => !/\d/.test(w) && nearWord(w, b));
function similarity(a: Set<string>, b: Set<string>) {
  let hit = 0; for (const w of a) hit += nearWord(w, b) ? (/\d/.test(w) ? 2 : 1) : otherUnit(w, b) ? 1 : 0; // sizes weigh double
  let tot = 0; for (const w of a) tot += /\d/.test(w) ? 2 : 1;
  return tot ? hit / tot : 0;
}

// Tokenizing 18,000 catalog names took most of a match() call, and a catalog item never changes once read.
const nameTokens = new WeakMap<CatalogItem, Set<string>[]>();

// ---------- quantities ----------
export const num = (s: string | null | undefined) => {
  if (s == null) return null; const m = String(s).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : null;
};
// What one Retool unit holds, read from the Masterview name. Retool counts the item, so a "(12-pack)" is 1 even
// when a supplier prints the 12 cans (Arca: CAJAS 3, PIEZAS 36). Two kinds, because they are handled differently:
//   pack      → the name says N-pack: a consumer pack of things sold on their own too (Coca Cola 355ml (12-pack)).
//               Every row with one asks a person to confirm packs vs pieces.
//   contenido → the name says Npz / N sobres / N rollos / caja Npz: what's inside one unit (huevo caja 18pz, flan
//               6pz, Aspirina 40pz). Converted only when the invoice proves it (CAJAS × N = PIEZAS); no question.
// N = 1 and ranges ("racimo (5-7 pz)") are not counts.
export interface PackInfo { n: number; kind: 'pack' | 'contenido' }
export function packOf(name: string | null | undefined): PackInfo | null {
  const f = fold(name ?? '');
  const pack = f.match(/(?<![\d.,-])(\d+)\s*-?\s*(?:pack|pk|mpk)\b/);
  if (pack && +pack[1] > 1) return { n: +pack[1], kind: 'pack' };
  const inside = f.match(/(?<![\d.,]|\d\s?-\s?)(\d+)\s*(?:pz|pzs|pza|pzas|piezas|sobres|rollos|latas|botellas|paquetes)\b/);
  if (inside && +inside[1] > 1) return { n: +inside[1], kind: 'contenido' };
  return null;
}
// The safety question for N-pack rows, in packs only: one pack is one piece in Retool (Jose, Dec 8), so loose pieces
// (pack × N) are never shown. A pieces-only invoice gets its own number quoted as printed.
export function packNote(item: CatalogItem | null, q: number | null, converted: boolean): { note: string; ok: boolean } | null {
  const p = packOf(item?.name);
  if (!p || p.kind !== 'pack' || q == null) return null;
  if (converted || q % p.n !== 0 || q === 0) return { note: `paquete de ${p.n}: Retool cuenta ${q} paquete${q === 1 ? '' : 's'}`, ok: true };
  // A pieces-only invoice can't tell 36 packs from 36 cans: a person decides.
  return { note: `paquete de ${p.n}: ¿${q} paquetes o ${q / p.n} paquete${q / p.n === 1 ? '' : 's'}? (la factura imprime ${q})`, ok: false };
}

// Arca Guadalajara prints CAJAS / BOTELLAS where Arca Monterrey prints CAJAS / PIEZAS.
const isPieceHeader = (h: string) => /PIEZ|PZA|\bPZS?\b|BOTELL|\bEA\b(?!.*CAJ)/i.test(h) && !/CAJ/i.test(h);
const isCaseHeader = (h: string) => /CAJ|\bCJ\b|BULTO|\bCS\b/i.test(h);
// PZS: Calii's own FDR reingreso form; Unidades: Wild Foods (CH Guadalupe sheet: what was received = the printed number).
const pieceUnit = (u: string | null) => !!u && /^(PZ|PZA|PZAS|PZS|PIEZA|PIEZAS|PIEZA\(S\)|EA|H87|UNIDAD|UNIDADES|UN|UND)$/i.test(u.trim());
const caseUnit = (u: string | null) => !!u && /CAJ|^CJ$|XBX|^CS$/i.test(u.trim());

// Handwriting rules over printing: a number written by the receiver, or a signed adjustment ("-2"), replaces the
// printed quantity. Printed columns that weren't corrected are dropped so a stale PIEZAS can't win over corrected
// CAJAS. row.quantities stays printed, so the printed totals still check against it.
function handwritten(row: TranscribedRow, printed: (number | null)[]): { vals: (number | null)[]; note: string } | null {
  const written = printed.map((_, i) => num(row.handQuantities?.[i]));
  const delta = num(row.handDelta);
  const changed = written.findIndex((v, i) => v != null && v !== printed[i]);
  const known = printed.flatMap((v, i) => v == null ? [] : [i]);
  if (changed >= 0) {
    const before = printed[changed], after = written[changed]!;
    const off = delta != null && before != null && before + delta !== after ? `, pero la marca ${row.handDelta} da ${before + delta}` : '';
    return { vals: written, note: `corregido a mano: impreso ${before ?? 'vacío'}, escrito ${after}${off}` };
  }
  if (!delta) return null;
  if (known.length !== 1 || printed[known[0]]! + delta < 0) return { vals: printed, note: `marca a mano ${row.handDelta}: ajusta la cantidad` };
  const before = printed[known[0]]!;
  return { vals: printed.map((v, i) => i === known[0] ? before + delta : v), note: `corregido a mano: impreso ${before}, marca ${row.handDelta}` };
}

export function quantity(row: TranscribedRow, cols: string[], item: CatalogItem | null, ignoreHand = false, caseSize?: number | null): { q: number | null; basis: string; ok: boolean; note?: string; packs?: boolean } {
  const printed = cols.map((_, i) => num(row.quantities?.[i]));
  const hand = ignoreHand ? null : handwritten(row, printed);
  const vals = hand?.vals ?? printed;
  let q = fromColumns(row, cols, vals, item, factorProven(cols, printed, item) || packPrinted(row, item), caseSize ?? null);
  q = describedCountDoubt(row, vals, item, q);
  // A hand-corrected quantity is always read by a person, whatever the conversion says.
  return hand ? { ...q, ok: false, note: q.note ? `${hand.note}; ${q.note}` : hand.note } : q;
}

// The description prints a count per billed unit ("DULCE CARLOS V SIN AZUCAR 10/17GR", "12x0.500L", "(24u)") and the number
// taken is the printed one, unconverted: 1 can be 1 bar or 1 display of 10. CH Guadalupe D&D Dec 9: Pza 1, no product (D&D's
// clave isn't SKU Proveedor), so it went out sure; Masterview's TLC308 is Caja × 10, OC 10, a box of 10 arrived. Without a
// product nothing can check it. Never sure when the number isn't a whole number of those cases (20 with "20/75g" is already
// pieces: Okko, La Pasiega) and either there's no product or Masterview's own caja is that same N. With a product that
// Masterview counts by the piece, the printed number stands (Sigma "MARGARINA 24/90G" PZA 2, 5, 7, 11, 17 = OC Pz on every
// read; Cremería Americana "Caja 60 pz" 14 = OC 14 Pz). The question carries "(= N pz)" and "caja de N", so mh-recibo settles
// it against the OC. Count × size ("DANETTE 200G (2X100G)") is one item, never a doubt.
export function describedCount(row: TranscribedRow): number | null {
  const own = printedCaseSize(row);
  if (own) return own;
  const d = fold(row.description ?? '');
  const m = d.match(new RegExp(`(?<![\\d.,\\/-])(\\d{1,3})\\s*\\/\\s*\\d+(?:[.,]\\d+)?\\s*${SIZE_UNIT}\\b`)) ?? d.match(/\(\s*(\d+)\s*u\s*\)/);
  return m && +m[1] > 1 ? +m[1] : null;
}
function describedCountDoubt(row: TranscribedRow, vals: (number | null)[], item: CatalogItem | null, q: ReturnType<typeof fromColumns>): ReturnType<typeof fromColumns> {
  const n = describedCount(row), v = q.q;
  if (!q.ok || q.packs || v == null || !n || item?.byWeight || /\bkg\b/.test(q.basis)) return q;
  if (v >= n && Math.abs(v / n - Math.round(v / n)) < 1e-6) return q;
  if (!vals.some(x => x != null && Math.abs(x - v) < 1e-6)) return q;
  if (item && !(/caja/i.test(item.purchaseUnit) && item.perPurchaseUnit === n && packOf(item.name)?.n !== n)) return q;
  const by = item ? `; el catálogo compra por caja de ${n}` : '';
  return { ...q, ok: false, note: `la factura dice ${n} por unidad: ¿${v} piezas o ${v} caja${v === 1 ? '' : 's'} de ${n} (= ${+(v * n).toFixed(3)} pz)?${by}` };
}

// The row itself prints CAJAS × factor = PIEZAS, so its factor holds even when a hand correction leaves only cajas.
function factorProven(cols: string[], printed: (number | null)[], item: CatalogItem | null) {
  const pz = printed[cols.findIndex(isPieceHeader)], cj = printed[cols.findIndex(isCaseHeader)], n = item?.perPurchaseUnit;
  return pz != null && cj != null && !!n && Math.abs(cj * n - pz) < 1e-6;
}
// The row says it is billed by the case (unit "XBX - Caja") and its description starts with the case size, which is
// the catalog's own factor (Fudsend "12/6.7oz Chobani", Caja × 12): three sources agree, so the cases convert.
// A pack size printed in the description: FEMSA "COCA COLA 600 ML 24 PK", "CIEL 10 L PET NR 1PK". A count, never a weight.
export function printedPackSize(description: string | null | undefined): number | null {
  const m = fold(description ?? '').match(/(?<![\d.,]|\d\s?-\s?)(\d+)\s*-?\s*(?:pack|pk|mpk)\b/); // "NR-4PK" yes, "2-4pk" no
  return m && +m[1] > 0 ? +m[1] : null;
}
// Cajas whose size the invoice proved (casesProof): pieces = cajas × size, then into the Retool unit.
function byProvenCase(v: number, size: number, item: CatalogItem | null): { q: number | null; basis: string; ok: boolean; note?: string; packs?: boolean } {
  const pz = v * size, basis = `${v} caja${v === 1 ? '' : 's'} × ${size} = ${pz} piezas (cuadra con el total impreso)`;
  if (!item) return { q: pz, basis, ok: false, note: basis };
  const pack = packOf(item.name);
  if (pack && pack.n > 1) return pz % pack.n === 0
    ? { q: pz / pack.n, basis: pack.kind === 'pack' ? `${v} caja${v === 1 ? '' : 's'} = ${pz / pack.n} paquete${pz / pack.n === 1 ? '' : 's'} de ${pack.n} (cuadra con el total impreso)` : `${basis} = ${pz / pack.n} × ${pack.n}`, ok: true, packs: pack.kind === 'pack' }
    : { q: pz, basis, ok: false, note: `la factura no da paquetes completos de ${pack.n}: revisa la cantidad` };
  const n = /caja/i.test(item.purchaseUnit) ? item.perPurchaseUnit : null;
  // The total proves the invoice's size; a catalog that disagrees is shown to a person (FEMSA Ades "3PK", catálogo caja de 12).
  if (n && n > 1 && n !== size) return { q: pz, basis, ok: false, note: `la factura trae cajas de ${size} (cuadra con el total impreso); el catálogo dice caja de ${n}` };
  return { q: pz, basis, ok: true };
}
// CH Guadalupe formats of the same thing: Empacados "AJO EN POLVO 10/70 GR" and Pinsa "24/135 G" (unit CAJA),
// Europastry "Croissant (24u)" (XBX-Cajas), and Wild Foods "45g 16U DISPLAY", where the display is the case itself.
// CH Guadalupe, Dec 2: the unit cell or the quantity cell often names the case size itself. Marinter "Caja 12 XBX",
// Preferred Popcorn "CJA12" and "CAJA4-17PZ" (4 × 17), Kool Farming "CAJA 12 PZAS", Comercial Hispana "C/U 12pzs";
// Susalia's quantity cell "1.0000 Caja de 12". 63 rows, every one equal to Masterview's caja factor when the product is right.
const SIZE_UNIT = '(?:ml|g|gr|grs|gramos|oz|kg|l|lt|lts)';
function cellCaseSize(row: TranscribedRow): number | null {
  const u = fold(row.unit ?? '').trim();
  const m = u.match(/^(?:caja|cajas|cja|cjs|cj)\s*(?:de\s+|con\s+)?(\d+)(?:\s*-\s*(\d+))?\s*(?:pz|pzs|pza|pzas|piezas|xbx)?$/)
    ?? u.match(/^c\/u\s*(\d+)\s*(?:pz|pzs|pza|pzas|piezas)$/);
  if (m) { const n = +m[1] * (m[2] ? +m[2] : 1); return n > 1 ? n : null; }
  for (const q of row.quantities ?? []) {
    const c = fold(q ?? '').match(/\b(?:caja|cajas|cja)\s+(?:de|con)\s+(\d+)\b/);
    if (c && +c[1] > 1) return +c[1];
  }
  return null;
}
const caseWord = (row: TranscribedRow) => caseUnit(row.unit) || /^(CJ[AS]?|BULTO)$/i.test(row.unit?.trim() ?? '')
  || /\b(caja|cajas|charola|cja|exhibidor)\b/.test(fold(row.description ?? ''));
export function printedCaseSize(row: TranscribedRow): number | null {
  const d = fold(row.description ?? '');
  const display = d.match(/(?<![\d.,])(\d+)\s*u\s+display\b/);
  if (display) return +display[1];
  const cell = cellCaseSize(row);
  if (cell) return cell;
  // The case word can be in the unit or in the description: Pinsa prints unit "EA" on "CAJA ATUN DOLORES AGUA AF 36 - 133 GR"
  // and "CHAROLA ATUN ... 24-135 GR", and bills cajas (Nov 25: 255 printed, 8,676 cans received = Σ cajas × N).
  if (!caseWord(row)) return null;
  const m = d.match(/^\s*(\d+)\s*\/\s*\d/) ?? d.match(new RegExp(`(?<![\\d.,\\/-])(\\d+)\\s*[\\/-]\\s*\\d+(?:[.,]\\d+)?\\s*${SIZE_UNIT}\\b`)) ?? d.match(/\(\s*(\d+)\s*u\s*\)/)
    // Count × size and size × count: Kerrygold "200gx10", Pepsico "146GRX15X1"; SCJ "175g/4", Ziploc "15ct/12".
    // Not "36mL/38g": a number with a unit after it is another size.
    ?? d.match(COUNT_BY_SIZE)
    ?? d.match(new RegExp(`\\d\\s*(?:${SIZE_UNIT}|ct)\\s*[x\\/]\\s*(\\d+)(?![\\d.,]|\\s*${SIZE_UNIT}(?![a-z]))`))
    // Absormex bultos "PH ELITE 12R 200HD 4/12" (4 packs of 12 rolls), "3/32s"; servilletas "200HD X9". The first number of a
    // plain N/M is the case count; the caller still needs it to equal Masterview's factor.
    ?? d.match(/(?<![\d.,\/:])(\d{1,3})\s*\/\s*\d{1,3}(?:[.,]\d+)?(?![\d.,\/])/) ?? d.match(/\bx\s*(\d{1,3})\s*$/)
    // Preferred Popcorn "CAJA/12", "CAJA CON 12 PZ", "CAJA 12"; T2S "CAMPBELL'SCJ12/680", "CJ 15 PZ".
    ?? d.match(new RegExp(`(?:\\bcaja|\\bcja|cj)\\s*(?:\\/|con|de)?\\s*(\\d+)(?![\\d.,]|\\s*${SIZE_UNIT}\\b)`));
  return m && +m[1] > 1 ? +m[1] : null;
}
// A blank Unidad de compra with "Peso neto o piezas" = N counts too when the row prints a case of exactly N (T2S "CJ12/680"
// on Prego, Masterview 12 and no unit; La Moderna "20/200G", 20): the case word, the printed count and the catalog agree.
// Count × size names a multi-unit by itself: Deoleo "BERTOLLI EV VT 12x0.500L" (unit "UV"), "CAR V.E. PET 24x100ml". Without a
// case word it only proves a case that equals Masterview's factor, under a unit that doesn't say pieces; it never raises a
// doubt on its own ("DANETTE FLAN 200G (2X100G)" is one item of two cups).
const COUNT_BY_SIZE = new RegExp(`(?<![\\d.,])(\\d+)\\s*x\\s*\\d+(?:[.,]\\d+)?\\s*${SIZE_UNIT}(?![a-z])`);
function multiUnitSize(row: TranscribedRow): number | null {
  if (pieceUnit(row.unit)) return null;
  const m = fold(row.description ?? '').match(COUNT_BY_SIZE);
  return m && +m[1] > 1 ? +m[1] : null;
}
// Decasa's Empaque "18/4/120" (18 packs of 4 bars), "4/6/200" (4 × 6 talcos), "36/2/100": cases of A, or of A × B single items,
// depending on what the Masterview item is. Either can prove a case, only by equalling Masterview's factor.
function nestedCaseSizes(row: TranscribedRow): number[] {
  if (!caseWord(row)) return [];
  const m = fold(row.description ?? '').match(/(?<![\d.,\/:])(\d{1,3})\s*\/\s*(\d{1,3})\s*\/\s*\d+(?:[.,]\d+)?(?![\d.,\/])/);
  return m ? [+m[1], +m[1] * +m[2]].filter(n => n > 1) : [];
}
function packPrinted(row: TranscribedRow, item: CatalogItem | null) {
  const n = item?.perPurchaseUnit, sizes = [printedCaseSize(row) ?? multiUnitSize(row), ...nestedCaseSizes(row)];
  return !!n && n > 1 && sizes.includes(n) && (/caja/i.test(item!.purchaseUnit) || !item!.purchaseUnit.trim());
}

// Billed by weight only (Sabropollo "KGS/PZA" 6.06, Maroa/HyH unit KG, Guerreros KILOS). Masterview's Calii Unit says
// how Retool counts the item: kg (CAFISON, Maroa, Sabropollo pechuga; every OC line for those items is in Kg, 90 of 90 on
// Dec 9) takes the kilos as printed; pieces (Sabropollo molida: OC 12 Pz, billed 6.06 kg) or no product asks, with a
// piece estimate from the weight in the name. A row that also prints units (Bafar UNIDADES + KILOS) uses the units.
const kgHeader = (h: string) => /\bKGS?\b|KILO/i.test(h);
const kgUnit = (u: string | null) => !!u && /^(KGS?|KGM|KILO(GRAMO)?S?)\b/i.test(u.trim());
export function unitWeightKg(name: string | null | undefined): number | null {
  const m = fold(name ?? '').match(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(kg|kgs|g|gr|grs|gramos)\b/);
  if (!m) return null;
  const w = parseFloat(m[1].replace(',', '.')) / (/^k/.test(m[2]) ? 1 : 1000);
  return w > 0 ? w : null;
}
function byKg(row: TranscribedRow, cols: string[], vals: (number | null)[], item: CatalogItem | null): { q: number; basis: string; ok: boolean; note?: string } | null {
  const used = vals.flatMap((v, i) => v == null ? [] : [i]);
  if (!used.length) return null;
  const weightOnly = used.every(i => kgHeader(cols[i] ?? ''))
    || (kgUnit(row.unit) && used.every(i => !kgHeader(cols[i] ?? '') ? !isPieceHeader(cols[i] ?? '') && !isCaseHeader(cols[i] ?? '') && !/UNID/i.test(cols[i] ?? '') : true));
  if (!weightOnly) return null;
  const v = vals[used[0]]!, w = unitWeightKg(item?.name), est = w ? Math.round(v / w) : 0;
  if (item?.byWeight) return { q: v, basis: `${v} kg (Retool cuenta este producto en kg)`, ok: true };
  const note = !item ? `facturado en kg (${v} kg): elige el producto y confirma si Retool lo cuenta en kg o en piezas`
    : est >= 1 ? `facturado en kg: ¿${v} kg o ${est} pieza${est === 1 ? '' : 's'} (${v} kg ÷ ${+(w! * 1000).toFixed(0)} g)?`
    : `facturado en kg: ¿${v} kg o piezas?`;
  return { q: v, basis: `${v} kg`, ok: false, note };
}

// The invoice decides the quantity. Masterview's factor checks it or suggests it, and never multiplies on its own:
// Unidad de compra is how we buy, which isn't always how the supplier bills (Danone Silk, Caja × 6 but billed by the
// piece, read as 36 instead of 6 on Nov 25).
function fromColumns(row: TranscribedRow, cols: string[], vals: (number | null)[], item: CatalogItem | null, proven: boolean, caseSize: number | null = null): { q: number | null; basis: string; ok: boolean; note?: string; packs?: boolean } {
  const kg = byKg(row, cols, vals, item);
  if (kg) return kg;
  const ci = cols.findIndex((h, i) => isCaseHeader(h) && vals[i] != null);
  const n = item?.perPurchaseUnit ?? null;
  const itemByCase = !!item && /caja/i.test(item.purchaseUnit);
  // A column with no unit in its header that equals Cajas × the catalog factor on this row counts pieces: Calii's own
  // printed OC (CH Guadalupe "Copia para recibo": Pedido 10 / Cajas 1, caja de 10).
  let pi = cols.findIndex((h, i) => isPieceHeader(h) && vals[i] != null);
  if (pi < 0 && ci >= 0 && itemByCase && n && n > 1)
    pi = cols.findIndex((h, i) => i !== ci && !isCaseHeader(h) && vals[i] != null && Math.abs(vals[ci]! * n - vals[i]!) < 1e-6);
  if (pi >= 0) {
    const pz = vals[pi]!;
    // PIEZAS counts what's inside the Retool unit (Arca "12 MPK": CAJAS 3, PIEZAS 36 = 3 packs of 12). Only when the
    // catalog's own factor doesn't already explain the numbers (Chonchi flautas (12pz) come Caja × 12 bags).
    const pack = packOf(item?.name), cj = ci >= 0 ? vals[ci]! : null;
    if (pack && cj != null && Math.abs(cj * pack.n - pz) < 1e-6 && !(itemByCase && n && Math.abs(cj * n - pz) < 1e-6) && (!n || n === 1)) {
      const what = pack.kind === 'pack' ? `paquete${cj === 1 ? '' : 's'} de ${pack.n}` : `en Retool`;
      return { q: cj, basis: `${cols[ci]} ${cj} = ${cj} ${what} (la factura también imprime ${cols[pi]} ${pz})`, ok: true, packs: true };
    }
    if (ci >= 0 && itemByCase && n && Math.abs(vals[ci]! * n - pz) > 1e-6)
      return { q: pz, basis: `${cols[pi]} ${pz}`, ok: false, note: `${cols[ci]} ${vals[ci]} × ${n} pz/caja = ${vals[ci]! * n}, pero ${cols[pi]} dice ${pz}` };
    const other = cols.findIndex((h, j) => j !== pi && !kgHeader(h) && vals[j] != null && vals[j]! > pz + 1e-6);
    if (other >= 0) return { q: pz, basis: `${cols[pi]} ${pz}`, ok: false, note: `la factura imprime ${cols[pi]} ${pz} y ${cols[other]} ${vals[other]}: confirma la cantidad` };
    return { q: pz, basis: ci >= 0 && n && itemByCase ? `${cols[pi]} ${pz} (= ${vals[ci]} cajas × ${n})` : `${cols[pi]} ${pz}`, ok: true };
  }
  const oi = ci >= 0 ? ci : vals.findIndex(v => v != null);
  if (oi < 0) return { q: null, basis: 'sin cantidad legible', ok: false };
  const v = vals[oi]!;
  const inCases = ci >= 0 || caseUnit(row.unit);
  if (caseSize) return byProvenCase(v, caseSize, item);
  if (!item) return pieceUnit(row.unit) && !inCases
    ? { q: v, basis: `${v} ${row.unit}`, ok: true }
    : { q: null, basis: `${cols[oi] ?? 'cantidad'} ${v} (elige el producto para convertir)`, ok: false };
  if (proven && !item.purchaseUnit.trim() && n && n > 1) return { q: v * n, basis: `${v} cajas × ${n} pz/caja (impreso en el renglón; Masterview: ${n} piezas, sin unidad de compra)`, ok: true, packs: true };
  if (!item.purchaseUnit || (itemByCase && !n)) return { q: v, basis: `${cols[oi]} ${v}`, ok: false, note: 'el catálogo no tiene unidad de compra/piezas por caja' };
  // The invoice says this row is a case of N that the catalog doesn't explain: never ok on the printed number alone.
  // A count that is the Masterview item's own pack ("45g 5U DISPLAY" = Wild Foods bars (5-pack)) is the item, not a case of it.
  const own = printedCaseSize(row), saysCase = own && packOf(item.name)?.n !== own ? own : null;
  if (!itemByCase || n === 1) return saysCase
    ? { q: v, basis: `${cols[oi]} ${v}`, ok: false, note: `la factura dice caja de ${saysCase}: ¿${v} piezas o ${v} cajas (= ${v * saysCase} pz)? El catálogo compra por ${item.purchaseUnit || 'pieza'}` }
    : { q: v, basis: `${cols[oi]} ${v} (catálogo: 1 ${item.purchaseUnit || 'pieza'} = 1)`, ok: true };
  // Cajas × Masterview's own factor is already in Retool units, packs included (Decasa "12/2" Colgate 2x1: 2 cajas = 24 packs).
  if (proven) return { q: v * n!, basis: `${v} cajas × ${n} pz/caja (impreso en el renglón)`, ok: true, packs: true };
  if (!inCases && pieceUnit(row.unit) && !saysCase) return { q: v, basis: `${v} ${row.unit}`, ok: true };
  if (saysCase) return { q: v, basis: `${cols[oi]} ${v}`, ok: false, note: `la factura dice caja de ${saysCase} y el catálogo caja de ${n}: ¿${v} piezas o ${v} cajas?` };
  return { q: v, basis: `${cols[oi]} ${v}`, ok: false, note: `¿${v} piezas o ${v} cajas (= ${v * n!} pz)? El catálogo compra por caja de ${n}` };
}

// ---------- quantities shifted against the products (a bad photo) ----------
// A page photographed sideways or curled can slide the quantity columns against the descriptions: Arca DNL 5698057675
// (MH Guadalupe, Nov 30), from row 2 to about row 12 each product got the next row's CAJAS/PIEZAS (Coca-Cola Zero 2.5L,
// 3 cajas / 24 pz, read as 1 / 3). The totals still add up, so only the rows can show it: CAJAS × pieces per caja ≠
// PIEZAS on several rows close together, or the numbers fitting a neighbour's caja size instead of their own. The right
// numbers aren't guessed: the page is flagged so the hub takes the photo again.
export const SHIFT_WARNING = 'Las cantidades no cuadran con los productos: vuelve a tomar la foto derecha y plana';
// Arca prints the pieces per caja last, after the container: "COCA-COLA 2.50 L NR PET 8", "SCL LECHE FRESA 180 ML NR TPK 4".
// Also "COCA-COLA 355 ML NR LAT 12 MPK" / FEMSA "24 PK" and Cremería Americana "Caja 60 pz". A consumer "(2-pack)" isn't a caja.
const statedCaseSize = (row: TranscribedRow) => {
  const d = row.description ?? '';
  const m = d.match(/\b(?:PET|TPK|VID|VIDRIO|LAT|LATA|BOT|TETRA)\s+(\d{1,3})\s*$/i) ?? d.match(/(?<![\d.,-])(\d{1,3})\s*M?PK\s*$/i)
    ?? d.match(/\bcaja\s+(?:de\s+)?(\d{1,3})\s*(?:pz|pzs|piezas)\b/i);
  return m && +m[1] > 1 ? +m[1] : printedCaseSize(row);
};
function shiftedRows(rows: TranscribedRow[], cols: string[], items: (CatalogItem | null)[]): Map<number, string> | null {
  const ci = cols.findIndex(isCaseHeader), pi = cols.findIndex(isPieceHeader);
  if (ci < 0 || pi < 0) return null;
  // The caja size the invoice prints on the row; Masterview's factor only when it prints none. A row that fails only
  // against Masterview may just be a catalog that disagrees with the supplier, so it counts only by fitting a neighbour.
  const size = rows.map((r, i) => {
    const it = items[i], n = it && /caja/i.test(it.purchaseUnit) && it.perPurchaseUnit && it.perPurchaseUnit > 1 ? it.perPurchaseUnit : null;
    const own = statedCaseSize(r);
    return own ? { n: own, stated: true } : n ? { n, stated: false } : null;
  });
  const out = new Map<number, string>();
  const photos = [...new Set(rows.map(r => r.photo ?? null))];
  for (const photo of photos) {
    const idx = rows.flatMap((r, i) => (r.photo ?? null) === photo && r.mark !== 'cross' ? [i] : []);
    // Rows that can be checked: cajas and piezas printed, and a caja size known.
    const check = idx.flatMap(i => {
      const c = num(rows[i].quantities?.[ci]), p = num(rows[i].quantities?.[pi]), s = size[i];
      return c != null && p != null && c > 0 && p > 0 && s ? [{ i, c, p, n: s.n, stated: s.stated }] : [];
    });
    const fails = check.map((x, k) => {
      if (Math.abs(x.c * x.n - x.p) < 1e-6) return null;
      const fitsNeighbour = [check[k - 1], check[k + 1]].some(y => y && y.n !== x.n && Math.abs(x.c * y.n - x.p) < 1e-6);
      return x.stated || fitsNeighbour ? { k, ...x, fitsNeighbour } : null;
    }).filter(x => x != null);
    // Clusters of failing rows at most 3 checkable rows apart: 3 or more, or 2 that each fit a neighbour's caja size.
    const clusters: (typeof fails)[] = [];
    for (const f of fails) { const last = clusters.at(-1); if (last && f.k - last.at(-1)!.k <= 3) last.push(f); else clusters.push([f]); }
    for (const cl of clusters) {
      const neighbours = cl.filter(f => f.fitsNeighbour).length;
      if (!(cl.length >= 3 || (cl.length >= 2 && neighbours >= 2))) continue;
      const failed = new Map(cl.map(f => [f.i, `${cols[ci]} ${f.c} × ${f.n} pz/caja = ${f.c * f.n}, pero ${cols[pi]} dice ${f.p}`]));
      // The rows in between were read from the same slid columns, even when their numbers happen to fit.
      for (const i of idx.filter(i => i >= cl[0].i && i <= cl.at(-1)!.i)) out.set(i, failed.get(i) ?? 'cantidades de esta parte de la hoja recorridas: confirma la cantidad');
    }
  }
  return out.size ? out : null;
}

// ---------- marks ----------
// What a repeated mark looks like in a read: the same highlighter comes back as "code highlighted in yellow" or
// "yellow highlighter on code", and as mark "other" or "none", from one read to the next.
// firstClause: the repeated mark is what the note says first; a row that adds more ("purple scribble mark beside code; purple
// line through quantity area", Qualtia RK 234165) still counts toward the page's mark, and stops on its own extra note.
function markKind(row: TranscribedRow, firstClause = false): string | null {
  const whole = fold(row.note ?? '').trim(), note = firstClause ? whole.split(';')[0].trim() : whole;
  if (row.mark === 'check' || row.mark === 'cross' || !note || /\d|\bno\b|falt|devuel|rechaz/.test(note)) return null;
  if (/highlight|yellow|marcatexto|resaltad|amarill/.test(note)) return 'highlight';
  if (/dash|line|stroke|guion|raya/.test(note)) return 'dash';
  return note;
}
// A mark repeated down the page says the row was looked at, not that something is wrong with it, so it counts as a
// tick: any mark on every row that isn't crossed out, a dash or highlighter on at least half of them (Cumbres ticks
// LALA with dashes). A page with no marks at all has nothing to compare, so it isn't a reason to stop on every row.
// A page with no ticks and only a stray note or two (Arca DNL 5694665657: one circled "PNS OC" among 22 rows) is still
// an unticked page: the noted rows stop on their own note, the others don't stop for "sin palomita".
function pageMarks(rows: TranscribedRow[]): { neutral: Set<string>; unmarked: boolean; allCrossed: boolean } {
  const open = rows.filter(r => r.mark !== 'cross'), kinds = new Map<string, number>();
  for (const r of open) { const k = markKind(r, true); if (k) kinds.set(k, (kinds.get(k) ?? 0) + 1); }
  const neutral = [...kinds].filter(([k, n]) => n >= 2 && (n === open.length || (['dash', 'highlight'].includes(k) && n * 2 >= open.length))).map(([k]) => k);
  const marked = open.filter(r => r.mark !== 'none');
  const unmarked = open.length >= 2 && !marked.some(r => r.mark === 'check') && marked.length * 4 <= open.length;
  return { neutral: new Set(neutral), unmarked, allCrossed: rows.length >= 2 && !open.length };
}

// Words in catalog supplier names that say which line or city, not who (Bachoco Congelados = BACHOCO, S.A. DE C.V.).
const GENERIC_SUPPLIER_WORDS = new Set(['congelados', 'natural', 'huevo', 'monterrey', 'guadalajara', 'cdmx', 'comercial', 'comercializadora', 'bebidas', 'alimentos', 'productos', 'grupo', 'mexico', 'distribuidora']);

// ---------- main ----------
export function match(t: Transcription, catalog: CatalogItem[], mappings: Mappings = new Map(), opts: MatchOptions = {}): MatchResult {
  const reception = opts.mode === 'recepcion';
  // The hub's city comes first; entries with otherCity are only looked at when the hub's own rows explain nothing.
  const local = catalog.filter(c => !c.otherCity);
  const index = (items: CatalogItem[]) => {
    const barcode = new Map<string, CatalogItem[]>(), sku = new Map<string, CatalogItem[]>();
    for (const it of items) {
      for (const b of it.barcodes) { const k = normCode(b); if (k.length >= 6) barcode.set(k, [...(barcode.get(k) ?? []), it]); }
      const k = normCode(it.supplierSku); if (k) sku.set(k, [...(sku.get(k) ?? []), it]);
    }
    return { barcode, sku };
  };
  const { barcode: byBarcode, sku: skuGlobal } = index(local), everywhere = index(catalog);
  const byCalii = new Map<string, CatalogItem[]>();
  for (const c of local) { const k = c.sku.toUpperCase(); byCalii.set(k, [...(byCalii.get(k) ?? []), c]); }

  const rows = t.rows ?? [];
  // A printed pieces total (e.g. Bimbo "PIEZAS EN VENTA 136") that equals the sum of an unlabeled
  // quantity column proves that column counts pieces.
  const cols = (t.quantityColumns ?? []).map((h, i) => {
    if (isPieceHeader(h) || isCaseHeader(h)) return h;
    const sum = rows.reduce((a, r) => a + (num(r.quantities?.[i]) ?? 0), 0);
    const total = (t.printedTotals ?? []).find(x => /PIEZ|PZA/i.test(x.label) && !/CAJ/i.test(x.label) && num(x.value) === sum);
    return sum > 0 && total ? `${h} (piezas: suma = ${total.label} ${num(total.value)})` : h;
  });
  const codes = rows.map(r => { const c = rowCodes(r); return { ...c, barcodes: [...new Set(c.barcodes.flatMap(b => [b, ean13(b) ?? b, unitGtin(b) ?? b]))] }; });
  const marks = pageMarks(rows);
  // A code printed on several rows with different descriptions names a family, not a product (Sta Evelia "CLAVE: DIP" on
  // four flavours, Fudsend "S0137702" on five yogurts). It never matches a supplier code or a saved mapping.
  // The same barcode on two different products is a misread, and the rows after it may be shifted (Más Bodega P&G Nov 28:
  // Salvo's barcode read again on ORAL-B, then Pantene got ORAL-B's): that barcode isn't used, and the document warns.
  const shared = new Set<string>(), sharedBarcodes = new Set<string>();
  { const seen = new Map<string, string>(), seenBc = new Map<string, string>();
    const note = (m: Map<string, string>, out: Set<string>, k: string, d: string) => { const prev = m.get(k); if (prev === undefined) m.set(k, d); else if (prev !== d) out.add(k); };
    codes.forEach((c, i) => { const d = fold(rows[i].description ?? '').trim();
      for (const k of c.keys) note(seen, shared, k, d);
      for (const b of new Set(rowCodes(rows[i]).barcodes)) if (b.length >= 11) note(seenBc, sharedBarcodes, b, d); }); } // EAN/UPC/GTIN, not SAT codes

  // Supplier: the catalog supplier whose barcodes/SKUs explain the most rows (printed legal names often
  // differ from catalog names, e.g. "Comercializadora de Lácteos" = LALA). Fall back to the printed name.
  const vote = (ix: ReturnType<typeof index>) => {
    const votes = new Map<string, number>();
    codes.forEach(c => {
      const hit = new Set<string>();
      for (const b of c.barcodes) for (const it of ix.barcode.get(b) ?? []) hit.add(it.supplier);
      for (const k of c.keys) if (!shared.has(k)) for (const it of ix.sku.get(k) ?? []) hit.add(it.supplier);
      for (const s of hit) votes.set(s, (votes.get(s) ?? 0) + 1);
    });
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
    return ranked[0] && ranked[0][1] >= Math.max(2, rows.length * 0.3) ? ranked[0][0] : null;
  };
  const printedName = (items: CatalogItem[]) => {
    if (!t.supplier) return null;
    // Whole words: "TOTOFAST GDL" is Santiago/Totofast, not Fast Logistics.
    // Every distinctive word of the catalog name, most words first: "IMPULSORA SANA" isn't Impulsora Sahuayo, "GRUPO COME
    // VERDE" isn't Verde Valle, "CREMERIA AGUASCALIENTES" is Cremería Aguascalientes before Pasteurizadora Aguascalientes.
    // Spaced or joined spellings count too: "ALIMENTOS AD HOC" = AdHoc.
    const spaced = fold(t.supplier).split(/\s+/).map(w => w.replace(/[^a-z0-9]/g, '')).filter(Boolean);
    const printed = new Set([...fold(t.supplier).split(/[^a-z0-9]+/), ...spaced, ...spaced.slice(1).map((w, k) => spaced[k] + w)]);
    const words = (s: string) => fold(s).split(/[^a-z0-9]+/).filter(w => w.length > 3 && !GENERIC_SUPPLIER_WORDS.has(w));
    // A short brand written with a joiner names the supplier by itself: "LACTEOS Y DULCES REGIONALES CHI-K" = Quesos Chi-K.
    const brands = (s: string) => fold(s).split(/\s+/).filter(w => /[a-z0-9][-&'][a-z0-9]/.test(w)).map(w => w.replace(/[^a-z0-9]/g, '')).filter(w => w.length >= 3);
    // "Santiago/Totofast": either name counts on its own.
    const names = [...new Set(items.map(c => c.supplier))].filter(Boolean)
      .flatMap(s => s.split('/').map(alt => ({ s, w: words(alt), b: brands(alt) })))
      .filter(x => x.w.length && x.w.every(w => printed.has(w)) || x.b.some(b => printed.has(b)));
    return names.sort((a, b) => b.w.length - a.w.length)[0]?.s ?? null;
  };
  const withTokens = (it: CatalogItem) => {
    let names = nameTokens.get(it);
    if (!names) nameTokens.set(it, names = [it.name, ...(it.aliases ?? [])].map(tokens));
    return [it, names] as const;
  };
  // With no code to go by, the descriptions vote: the supplier whose products are clearly the best fit for at least half the
  // rows. It replaces a printed-name guess that explains fewer rows (2 Villas prints its owner's name, "MARTHA MELISSA
  // MIRANDA CANTU", which named Comercializadora Cantú, a bag distributor) and fills in an unknown one (Buffets Económicos
  // Veinte = Buchakas). It only changes suggestions and the mapping key: no row is ever ok on a description.
  const describedBy = () => {
    const votes = new Map<string, number>(), localTokens = local.map(withTokens);
    let described = 0;
    for (const r of rows) {
      const d = tokens(r.description ?? ''); if (d.size < 2) continue;
      described++;
      let best = 0, who = new Set<string>();
      for (const [it, names] of localTokens) {
        const sc = Math.max(...names.map(tk => similarity(d, tk)));
        if (sc > best + 1e-9) { best = sc; who = new Set([it.supplier]); } else if (Math.abs(sc - best) < 1e-9) who.add(it.supplier);
      }
      if (best >= 0.75 && who.size === 1) { const s = [...who][0]; votes.set(s, (votes.get(s) ?? 0) + 1); }
    }
    return { votes, need: Math.max(2, Math.ceil(described / 2)) };
  };
  const byCode = vote({ barcode: byBarcode, sku: skuGlobal });
  // The receiver's choice, as Masterview spells it. mh-recibo's "Bacomsa" is Masterview's "Bacomsa Res" and "Bacomsa Pollo":
  // with no exact name, every supplier named "<choice> …" belongs to it, and the codes say which one (for the mapping key).
  const family = new Set<string>();
  if (opts.supplier?.trim()) {
    const want = fold(opts.supplier).trim(), names = [...new Set(catalog.map(c => c.supplier))];
    for (const n of names) if (fold(n).trim() === want) family.add(n);
    if (!family.size) for (const n of names) if (fold(n).trim().startsWith(want + ' ')) family.add(n);
  }
  const most = (set: Set<string>) => [...set].sort((a, b) => local.filter(c => c.supplier === b).length - local.filter(c => c.supplier === a).length)[0];
  const chosen = !opts.supplier?.trim() ? null : !family.size ? opts.supplier.trim() : byCode && family.has(byCode) ? byCode : most(family);
  let supplier = chosen ?? byCode ?? printedName(local) ?? vote(everywhere) ?? printedName(catalog);
  if (!chosen && !byCode && rows.length && !rows.some((_, i) => codes[i].keys.length || codes[i].barcodes.length)) {
    const { votes, need } = describedBy(), [top] = [...votes.entries()].sort((a, b) => b[1] - a[1]);
    if (top && top[0] !== supplier && top[1] >= need && top[1] > (supplier ? votes.get(supplier) ?? 0 : 0)) supplier = top[0];
  }
  const pool = family.size ? local.filter(c => family.has(c.supplier)) : supplier ? local.filter(c => c.supplier === supplier) : local;
  const bySku = index(pool).sku;
  const poolTokens = pool.map(withTokens);
  // Description candidates also cover products the hub's city doesn't have, once each.
  const localIds = new Set(local.map(c => c.id));
  const exclusive = [...new Map(catalog.filter(c => !localIds.has(c.id)).reverse().map(c => [c.id, c])).values()];
  const allTokens = supplier || exclusive.length ? [...local, ...exclusive].map(withTokens) : poolTokens;
  const candidate = (c: CatalogItem, score: number): Candidate => ({ id: c.id, name: c.name, sku: c.sku, score, ...(c.otherCity ? { otherCity: c.otherCity } : {}), ...(c.purchasingOff ? { purchasingOff: true } : {}) });
  const distinct = (items: CatalogItem[]) => items.filter((c, k, a) => a.findIndex(x => x.id === c.id) === k);

  const propose = (caseSizes: (number | null)[] | null) => rows.map((row, i): Proposal => {
    const caseSize = caseSizes?.[i] ?? null, proven = caseSize ? { caseSize } : {};
    const reasons: string[] = [];
    const bad = new Set(rowCodes(row).barcodes.filter(b => sharedBarcodes.has(b)).flatMap(b => [b, ean13(b) ?? b, unitGtin(b) ?? b]));
    const barcodes = codes[i].barcodes.filter(b => !bad.has(b)), calii = codes[i].calii, keys = codes[i].keys.filter(k => !shared.has(k) && !bad.has(k));
    let item: CatalogItem | null = null, matchedBy: Proposal['matchedBy'] = null;

    const mapSupplier = supplier ?? t.supplier?.trim() ?? '';
    const mappedAway: CatalogItem[] = [];
    let mapped: CatalogItem | null = null;
    // No code: the printed description, unless another row of this invoice prints the same one (Nor-Ver "PAQ. ARROZ NOR VER").
    const dk = !codes[i].keys.length && !codes[i].barcodes.length && !rows.some((r, j) => j !== i && fold(r.description ?? '').trim() === fold(row.description ?? '').trim()) ? descriptionKey(row.description) : null;
    for (const k of [...keys, ...barcodes, ...(dk ? [dk] : [])]) {
      const id = mappings.get(`${mapSupplier}|${k}`); if (!id) continue;
      const hit = local.find(c => c.id === id);
      if (hit) { mapped = hit; break; }
      mappedAway.push(...catalog.filter(c => c.id === id));
    }
    const bcHits = [...new Set(barcodes.flatMap(b => byBarcode.get(b) ?? []))];
    let skuHits = [...new Set(keys.flatMap(k => bySku.get(k) ?? []))];
    const desc = tokens(row.description ?? '');
    // Distributors (e.g. Alpura routes) also deliver other brands: fall back to the whole catalog, but only
    // to items whose name resembles the printed description (short codes like "14" repeat across suppliers).
    // A name that merely resembles the description is not an exact match, so these rows are never ok.
    const ownSku = skuHits.length > 0;
    if (!ownSku) skuHits = [...new Set(keys.flatMap(k => skuGlobal.get(k) ?? []))].filter(it => { const n = tokens(it.name); return similarity(desc, n) >= 0.3 && sharesWord(desc, n); });
    if (!item && bcHits.length === 1) { item = bcHits[0]; matchedBy = 'barcode'; }
    else if (!item && bcHits.length > 1) reasons.push('código de barras en varios productos del catálogo');
    if (!item && skuHits.length === 1) { item = skuHits[0]; matchedBy = 'supplierSku'; }
    else if (!item && skuHits.length > 1) reasons.push('clave de proveedor en varios productos');
    if (item && matchedBy === 'supplierSku' && !ownSku) reasons.push(`la clave es de otro proveedor en Masterview (${item.supplier}); confirma el producto`);
    // Our own SKU printed on the invoice names the product outright (Sabropollo "COD:ROC211"). It decides when no barcode or
    // supplier code did, and a disagreement with them goes to a person.
    const caliiHits = distinct(calii.flatMap(k => byCalii.get(k) ?? []));
    if (!item && caliiHits.length === 1) { item = caliiHits[0]; matchedBy = 'caliiSku'; }
    else if (item && caliiHits.length && !caliiHits.includes(item)) reasons.push(`el SKU Calii impreso (${calii.join('/')}) es otro producto (${caliiHits[0].name})`);
    // Masterview decides. A saved mapping only fills in the product when Masterview has no answer, and a person checks it.
    if (item && mapped && mapped.id !== item.id) reasons.push(`un mapeo guardado dice otro producto (${mapped.name}); se usó Masterview`);
    if (!item && mapped) { item = mapped; matchedBy = 'mapping'; reasons.push('sin coincidencia en Masterview: producto de un mapeo guardado, verifícalo'); }
    if (item && matchedBy === 'barcode' && skuHits.length && !skuHits.includes(item)) reasons.push(`clave ${keys.join('/')} apunta a otro producto (${skuHits[0].name}); se usó el código de barras`);
    // Masterview gives this barcode to another SKU too (in any city): the barcode alone can't confirm the product.
    const sameBarcode = item && matchedBy === 'barcode' && !skuHits.includes(item)
      ? distinct(barcodes.flatMap(b => everywhere.barcode.get(b) ?? [])).filter(c => c.id !== item!.id) : [];
    if (sameBarcode.length) reasons.push('código de barras de varios SKU en Masterview; confirma el producto');
    // Nothing in the hub's city: codes from other cities only suggest a product, for a person to pick.
    const away = item ? [] : distinct([...mappedAway, ...(bcHits.length || skuHits.length ? [] : [
      ...barcodes.flatMap(b => everywhere.barcode.get(b) ?? []),
      ...keys.flatMap(k => everywhere.sku.get(k) ?? []).filter(it => similarity(desc, tokens(it.name)) >= 0.3),
    ])].filter(c => c.otherCity));
    for (const c of away) reasons.push(`Otra ciudad (${c.otherCity}): el código coincide con ${c.name}`);
    const exact = matchedBy === 'barcode' || matchedBy === 'caliiSku' || (matchedBy === 'supplierSku' && ownSku), found = matchedBy;
    // Every reason so far is about identity: an exact code with none of them is a product we are sure of.
    const confident = exact && !reasons.length;
    // Reception: a product we aren't sure of is only a suggestion (fresa vs mora: only codes tell them apart).
    const held = reception && item && !confident ? [item] : [];
    if (held.length) { item = null; matchedBy = null; }

    // A product with purchasing switched off in this city is rarely what arrived (Alpura "SABORIZADA 180 ML" was picked
    // as the disabled 200 ml Vaquitas), so it sorts as if it scored 0.3 less.
    const sortKey = (c: Candidate) => c.score - (c.purchasingOff ? 0.3 : 0);
    // Ties go to the name with fewer words the invoice doesn't print: "Tortilla de harina Calii 20 pzs" is Tortillas de harina
    // Calii 20pz, not Tortillas de harina crudas Calii 20pz; "QUESO CHEDDAR" isn't queso cheddar picante.
    const extra = new Map<string, number>();
    const rank = (list: (readonly [CatalogItem, Set<string>[]])[]) => list.map(([it, names]) => {
      const sc = Math.max(...names.map(tk => similarity(desc, tk)));
      if (sc > 0.25) extra.set(it.id, Math.min(...names.map(tk => [...tk].filter(w => !nearWord(w, desc)).length)));
      return candidate(it, sc);
    }).filter(c => c.score > 0.25).sort((a, b) => sortKey(b) - sortKey(a) || (extra.get(a.id) ?? 0) - (extra.get(b.id) ?? 0)).slice(0, 3);
    // The invoice supplier's own products come first; a weak own match keeps its top two places and the best other
    // suppliers' products fill in (Alpura "YOGHURT BEB FRESA PAST 220G" scored LALA 220g above Alpura 220ml).
    const own = item ? [] : rank(poolTokens);
    let candidates = own;
    if (!item && (own[0]?.score ?? 0) < 0.5) candidates = [...own.slice(0, 2), ...rank(allTokens).filter(c => !own.some(o => o.id === c.id))].slice(0, 3);
    for (const c of bcHits.length > 1 ? bcHits : skuHits.length > 1 ? skuHits : []) candidates.unshift(candidate(c, 1));
    const disputed = mapped && mapped.id !== item?.id ? [mapped] : [];
    // A printed code one digit away from this supplier's own code, on a product the description also names: a misread of faded
    // print or a typo in SKU Proveedor (Grupo Ibarra dot-matrix "22040" CREMA DE AVELLANA NUTELLA = 22060 Nutella 350g). Never
    // an exact match: one digit is also how a supplier tells two products apart (Bokados 2782 Bokachito, 2792 Bokados Mix), so
    // it only leads the suggestions, with the reason, and only when the names agree.
    const nearCode = item || bcHits.length || skuHits.length || !supplier ? [] : pool.filter(it => {
      const sk = normCode(it.supplierSku);
      if (sk.length < 3 || !keys.some(k => k.length >= 3 && k !== sk && oneEdit(k, sk) && (k.length === sk.length || Math.min(k.length, sk.length) >= 4))) return false;
      const n = withTokens(it)[1];
      return n.some(tk => similarity(desc, tk) >= 0.5 && sharesWord(desc, tk));
    });
    for (const c of nearCode) reasons.push(`la clave ${keys.find(k => oneEdit(k, normCode(c.supplierSku)))} difiere en un carácter de ${c.supplierSku} (${c.name}) en Masterview: confirma el producto`);
    candidates = [...held, ...away, ...sameBarcode, ...disputed, ...nearCode].map(c => candidate(c, 1)).concat(candidates).filter((c, k, a) => a.findIndex(x => x.id === c.id) === k);
    if (!item && !away.length && !held.length) reasons.push(candidates.length ? 'elegir producto (sin código coincidente)' : 'producto no encontrado en catálogo');

    const gap = !barcodes.length && !keys.length ? 'Sin código en la factura'
      : bcHits.length > 1 || skuHits.length > 1 ? 'Código en varios productos de Masterview'
      : sameBarcode.length ? 'Código de barras en varios SKU de Masterview'
      : exact ? null
      : found === 'supplierSku' ? 'Clave de otro proveedor en Masterview'
      : away.length ? 'Solo en Masterview de otra ciudad' : 'No está en Masterview';

    const picked = opts.picks?.get(i) ?? null, qItem = picked ?? item, pin = picked ? { quantityItem: picked } : {};
    const q0 = quantity(row, cols, qItem, reception, caseSize);
    if (!q0.ok) reasons.push(q0.note ?? 'confirmar cantidad');
    // N-pack products always carry the safety note: packs vs pieces is the mistake Retool can't catch (Arca 1 caja
    // of 12 MPK confirmed as 12). In captura it sends the row to review; in recepcion it is a note, and the quantity
    // is unsure only when the invoice can't tell packs from pieces.
    const pk = q0.ok ? packNote(qItem, q0.q, !!q0.packs) : null;
    if (pk) reasons.push(pk.note);
    // 0 on a row that isn't crossed out is never sure, whatever column it came from: a listed product almost always
    // arrived (D&D Dec 9: "Cant 40 | Cja 2 | Pza 0" read from the loose-pieces column gave 44 rows of 0, all marked sure).
    const zero = q0.ok && q0.q === 0 && row.mark !== 'cross';
    if (zero) reasons.push('la factura dice 0: confirma la cantidad');
    const q = (pk && !pk.ok) || zero ? { ...q0, ok: false } : q0;

    let status: Proposal['status'];
    const quantityOk = q.ok && q.q != null;
    if (reception) {
      // The reception sheet should be clean: handwriting is noted, never used, and a crossed row still counts as printed.
      const hand = row.handQuantities?.some(v => num(v) != null) || num(row.handDelta) != null;
      if (row.mark === 'cross') reasons.unshift('renglón tachado en hoja de recepción: se leyó como impreso');
      else if (row.mark !== 'none' || hand || clean(row.note)) reasons.push('marca a mano en hoja de recepción');
      return { row, item, matchedBy, candidates, quantity: q.q, quantityBasis: q.basis, status: confident && quantityOk ? 'ok' : 'review', reasons, gap, confident, quantityOk, ...proven, ...pin };
    }
    const ticked = marks.unmarked || marks.neutral.has(markKind(row) ?? '');
    if (marks.allCrossed) { status = 'review'; reasons.unshift('todos los renglones vienen tachados: confirma qué llegó'); }
    else if (row.mark === 'cross') { status = 'excluded'; reasons.unshift('tachado en la factura'); }
    else {
      if (row.mark === 'none' && !ticked) reasons.push('sin palomita');
      if (row.mark === 'other' && !marks.neutral.has(markKind(row) ?? '') && !/^(corregido|marca) a mano/.test(q.note ?? '')) reasons.push(`marca a mano: ${row.note ?? 'no clara'}`);
      status = reasons.length ? 'review' : 'ok';
    }
    return { row, item, matchedBy, candidates, quantity: q.q, quantityBasis: q.basis, status, reasons, gap, confident, quantityOk, ...proven, ...pin };
  });
  // FEMSA bills cajas with the pack in the description ("COCA COLA 600 ML 24 PK", CANTIDAD 1) and prints only a pieces
  // total. When Σ cajas × (the description's pack, else the catalog's caja factor) equals that total and the plain sum
  // doesn't, the invoice itself proves every row's caja size (Propimex XHC3467517, Nov 30: 190 cajas = "Total de piezas
  // 1,116"). At least one row must print its pack, so the catalog's factor alone never proves anything.
  const first = propose(null);
  const casesProof = (() => {
    if (cols.length !== 1 || isPieceHeader(cols[0])) return null;
    const printed = rows.map(r => num(r.quantities?.[0]) ?? 0), plain = printed.reduce((a, x) => a + x, 0);
    const own = rows.map(r => printedPackSize(r.description));
    if (!own.some(n => n != null && n > 1)) return null;
    const sizes = rows.map((r, i) => {
      const it = first[i].quantityItem ?? first[i].item, n = it && /caja/i.test(it.purchaseUnit) ? it.perPurchaseUnit : null;
      return own[i] ?? (n && n > 0 ? n : 1);
    });
    if (rows.some((r, i) => sizes[i] > 1 && pieceUnit(r.unit))) return null;
    const pieces = printed.reduce((a, x, i) => a + x * sizes[i], 0);
    const total = (t.printedTotals ?? []).find(x => /PIEZ|PZA/i.test(x.label) && !/CAJ/i.test(x.label) && num(x.value) === pieces);
    return total && pieces !== plain ? { sizes, total } : null;
  })();
  // A pieces total a few off the plain sum (one row misread or missed) still says the column counts pieces, when reading
  // the catalog's cajas would land much further from it (Bimbo route tickets, Avícola NX25029 Nov 26: 166 read vs PIEZAS EN
  // VENTA 160, as cajas 600+; Zapopan Dec 4: 137 vs 145). The mismatch stays a document warning, as before.
  const piecesNear = (() => {
    if (casesProof || cols.length !== 1 || isPieceHeader(cols[0]) || isCaseHeader(cols[0])) return null;
    const printed = rows.map(r => num(r.quantities?.[0]) ?? 0), plain = printed.reduce((a, x) => a + x, 0);
    const asCases = printed.reduce((a, x, i) => {
      const it = first[i].quantityItem ?? first[i].item, n = it && /caja/i.test(it.purchaseUnit) ? it.perPurchaseUnit : null;
      return a + x * (n && n > 1 ? n : 1);
    }, 0);
    if (asCases === plain) return null;
    return (t.printedTotals ?? []).find(x => {
      const v = num(x.value);
      return /PIEZ|PZA/i.test(x.label) && !/CAJ/i.test(x.label) && v != null && v > 0
        && Math.abs(plain - v) <= 0.1 * v && Math.abs(plain - v) < Math.abs(asCases - v);
    }) ?? null;
  })();
  if (piecesNear) cols[0] = `${cols[0]} (piezas: ${piecesNear.label} ${num(piecesNear.value)}, cerca de la suma leída)`;
  const proposals = casesProof ? propose(casesProof.sizes) : piecesNear ? propose(null) : first;
  // Free sanity check: printed quantity totals vs the sum of each quantity column.
  const warnings: string[] = [];
  const shifted = shiftedRows(rows, cols, proposals.map(p => p.quantityItem ?? p.item));
  if (shifted) {
    warnings.push(SHIFT_WARNING);
    for (const [i, note] of shifted) {
      const p = proposals[i];
      if (p.status === 'excluded') continue;
      p.quantityOk = false; p.status = 'review';
      if (!p.reasons.some(r => r.includes(' pz/caja = '))) p.reasons.push(note); // quantity() may have said it already
    }
  }
  // Codes of another supplier only ask when they cost a row its product (Bimbo tickets carry Marinela barcodes: still sure, no question).
  if (chosen && byCode && byCode !== chosen && !family.has(byCode)) {
    const n = proposals.filter((p, i) => !p.confident && (codes[i].barcodes.some(b => (byBarcode.get(b) ?? []).some(it => it.supplier === byCode)) || codes[i].keys.some(k => !shared.has(k) && (skuGlobal.get(k) ?? []).some(it => it.supplier === byCode)))).length;
    if (n) warnings.push(`Elegiste ${chosen}, pero ${n} ${n === 1 ? 'renglón tiene un código' : 'renglones tienen códigos'} de ${byCode} en Masterview. Si la factura sí es de ${chosen}, sigue con ${chosen}; si no, revisa que sea la factura correcta.`);
  }
  if (sharedBarcodes.size) warnings.push(`El código de barras ${[...sharedBarcodes].join(', ')} se leyó en renglones de productos distintos: revisa que los códigos de los renglones siguientes no estén recorridos.`);
  let totalsOk: boolean | null = null;
  // "TotalCantidad (photo 2)": the model says which photo the total is on (Qualtia RK 262247 / 262246, Nov 24).
  const onPhoto = (label: string) => { const m = label.match(/\(?\s*(?:photo|foto)\s*(\d+)\s*\)?/i); return m ? +m[1] : null; };
  const baseLabel = (label: string) => label.replace(/\(?\s*(?:photo|foto)\s*\d+\s*\)?/i, '').trim().toUpperCase();
  // "307 97.29": one total per quantity column, printed on one line (PIEZAS, KILOS). The k-th number belongs to column k.
  const numbers = (value: string) => { const p = value.trim().split(/\s+/); return p.length > 1 && p.length === cols.length && p.every(x => /^\d[\d,]*(?:\.\d+)?$/.test(x)) ? p.map(x => num(x)!) : null; };
  const sumsOf = (rs: TranscribedRow[]) => cols.map((_, i) => rs.reduce((a, r) => a + (num(r.quantities?.[i]) ?? 0), 0));
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  for (const t0 of t.printedTotals ?? []) {
    const v = num(t0.value); if (v == null || /KILO|\bKG|PESO|LITRO|IMPORTE|\$/i.test(t0.label)) continue;
    if (t0 === casesProof?.total) { totalsOk = totalsOk ?? true; continue; }
    const photo = onPhoto(t0.label), ownRows = photo == null ? [] : rows.filter(r => r.photo === photo);
    if (/RENGL|PARTIDAS|LINEAS/i.test(t0.label)) {
      if (v !== rows.length && !(photo != null && v === ownRows.length)) { totalsOk = false; warnings.push(`La factura dice ${v} renglones y se leyeron ${rows.length}.`); } else totalsOk = totalsOk ?? true;
      continue;
    }
    const sums = sumsOf(rows);
    // Two invoices in one upload each print their own total under the same label: together they must equal the rows.
    const sameLabel = (t.printedTotals ?? []).filter(x => baseLabel(x.label) === baseLabel(t0.label));
    // A total that says its photo must equal that photo's rows, or the whole invoice (a total on the last page).
    const check = (value: number, k: number | null, totals: number[]) => {
      const together = totals.length > 1 ? totals.reduce((a, x) => a + x, 0) : value;
      const pick = (s: number[]) => k == null ? s : [s[k]];
      return pick(sums).some(x => near(x, value) || near(x, together)) || (ownRows.length > 0 && pick(sumsOf(ownRows)).some(x => near(x, value)));
    };
    const many = numbers(t0.value);
    // A column nobody filled on the rows (KILOS of dashes) can't be checked; at least one column has to be.
    const filled = many ? many.map((_, k) => k).filter(k => rows.some(r => num(r.quantities?.[k]) != null)) : [];
    const okHere = filled.length
      ? filled.every(k => check(many![k], k, sameLabel.map(x => numbers(x.value)?.[k] ?? 0)))
      : check(v, null, sameLabel.map(x => num(x.value) ?? 0));
    // Some invoices total a different unit than any column (e.g. TotalPiezas on a cajas-only table): only
    // count a mismatch when the label names a unit we can compare.
    // A CAJAS total on a table with no cajas column counts something else (Cremería Americana "0.58 Cajas" of 34 pieces,
    // Sabropollo "CAJAS: 3" of 26.46 kg).
    const comparable = sums.length > 0 && (/PIEZ|PZA|CAJ|CANT|UNID/i.test(t0.label)) && !(/CAJ/i.test(t0.label) && !cols.some(isCaseHeader));
    if (okHere) totalsOk = totalsOk ?? true;
    else if (comparable) { totalsOk = false; warnings.push(`Total impreso "${t0.label} ${t0.value}" no cuadra con la suma leída (${sums.join(' / ')}). Revisa renglón por renglón.`); }
  }
  if (totalsOk === false) for (const p of proposals) if (p.status === 'ok') { p.status = 'review'; p.reasons.push('el total de la factura no cuadra'); }
  return { supplier, proposals, totalsOk, warnings };
}
