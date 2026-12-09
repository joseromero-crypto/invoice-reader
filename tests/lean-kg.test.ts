import { describe, it, expect } from 'vitest';
import { catalogItem, match, quantity, unitWeightKg, type CatalogItem } from '../lean/match.ts';
import type { Transcription, TranscribedRow } from '../lean/transcribe.ts';

const item = (o: Partial<CatalogItem>): CatalogItem => ({ id: '1', name: 'x', sku: 'S', supplier: 'Sabropollo', supplierSku: '', barcodes: [], purchaseUnit: 'Pieza', perPurchaseUnit: 1, ...o });
const row = (o: Partial<TranscribedRow>): TranscribedRow => ({ photo: 1, codes: [], description: '', quantities: [], unit: null, mark: 'check', note: null, ...o });
const doc = (cols: string[], rows: TranscribedRow[]): Transcription => ({ supplier: null, documentRef: null, date: null, quantityColumns: cols, printedTotals: [], rows });

describe('billed by kg (Nov 30)', () => {
  const pechuga = item({ id: 'pe', sku: 'ROC211', name: 'Pechuga de pollo sin hueso y sin piel Sabropollo 768g', purchaseUnit: 'Caja', perPurchaseUnit: 18.24 });
  const molida = item({ id: 'mo', sku: 'MOL001', name: 'Carne molida de res Sabropollo 500g' });

  it('asks kg or pieces when the row only prints a weight, even on an exact code', () => {
    const t = doc(['KGS/PZA'], [
      row({ codes: [{ header: 'COD', value: 'ROC211' }], description: 'PECHUGA DESH', quantities: ['11.06'], unit: 'CAJ:1' }),
      row({ description: 'CARNE MOLIDA CHAROLA', quantities: ['6.06'], unit: 'CAJ:1' }),
    ]);
    const r = match(t, [pechuga, molida], new Map());
    expect(r.proposals[0].item?.id).toBe('pe');
    expect(r.proposals[0].status).toBe('review');
    expect(r.proposals[0].quantity).toBe(11.06);
    expect(r.proposals[0].reasons.join()).toContain('¿11.06 kg o 14 piezas');
    expect(r.proposals[1].reasons.join()).toContain('facturado en kg (6.06 kg)');
    expect(quantity(t.rows[1], t.quantityColumns, molida).note).toBe('facturado en kg: ¿6.06 kg o 12 piezas (6.06 kg ÷ 500 g)?');
  });

  it('asks on a KG unit column (Maroa KGM, HyH KG, Guerreros KILOS)', () => {
    for (const unit of ['KGM Kilogramo', 'KG', 'KILOS']) {
      const q = quantity(row({ quantities: ['36.32'], unit }), ['Cant'], item({ name: 'Filete de tilapia' }));
      expect(q).toMatchObject({ q: 36.32, ok: false, note: 'facturado en kg: ¿36.32 kg o piezas?' });
    }
  });

  it('uses printed units and never asks when the row also prints them (Bafar UNIDADES + KILOS)', () => {
    const q = quantity(row({ quantities: ['9.000', '1.800'] }), ['UNIDADES', 'KILOS'], item({ name: 'Chorizo de pavo Sabori 200g' }));
    expect(q).toMatchObject({ q: 9, ok: true });
  });

  it('takes the kilos when Masterview counts the item in kg (CAFISON, Calii Unit kg; OCs in Kg)', () => {
    const bistec = item({ id: 'bi', sku: 'ARR111', name: 'Bistec especial de res Campo Regio 500g', supplier: 'CAFISON', supplierSku: '668', purchaseUnit: 'Caja', byWeight: true });
    const t = doc(['CANTIDAD'], [row({ codes: [{ header: 'CODIGO', value: '0668' }], description: 'BISTEC 500 GR (PAQ) CAFISON', quantities: ['15.4'], unit: 'KG' })]);
    const r = match(t, [bistec], new Map());
    expect(r.proposals[0]).toMatchObject({ quantity: 15.4, quantityOk: true, status: 'ok' });
    expect(r.proposals[0].reasons.join()).not.toMatch(/piezas/);
    expect(catalogItem({ id: '1', Item: 'x', 'Calii Unit': 'kg' }).byWeight).toBe(true);
    expect(catalogItem({ id: '1', Item: 'x', 'Calii Unit': 'pz' }).byWeight).toBeUndefined();
  });

  it('leaves piece invoices alone', () => {
    expect(quantity(row({ quantities: ['12'], unit: 'PZA' }), ['Cantidad'], item({ name: 'Leche 1L' }))).toMatchObject({ q: 12, ok: true });
  });

  it('reads a unit weight from the product name', () => {
    expect(unitWeightKg('Milanesa de pollo Sabropollo 720g')).toBe(0.72);
    expect(unitWeightKg('Queso Oaxaca 1kg')).toBe(1);
    expect(unitWeightKg('Leche 1L')).toBeNull();
  });
});
