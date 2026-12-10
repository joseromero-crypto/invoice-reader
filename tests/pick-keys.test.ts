import { describe, it, expect } from 'vitest';
import { match, pickKeys, normCode, type CatalogItem } from '../lean/match.ts';
import { receptionRows } from '../lean/reception.ts';
import type { Transcription, TranscribedRow } from '../lean/transcribe.ts';

const item = (o: Partial<CatalogItem>): CatalogItem => ({ id: '1', name: 'x', sku: 'S', supplier: 'Bimbo', supplierSku: '', barcodes: [], purchaseUnit: 'Pieza', perPurchaseUnit: 1, ...o });
const row = (o: Partial<TranscribedRow>): TranscribedRow => ({ photo: 1, codes: [], description: '', quantities: ['5'], unit: null, mark: 'none', note: null, ...o });
const doc = (rows: TranscribedRow[]): Transcription => ({ supplier: 'BIMBO S.A. DE C.V.', documentRef: null, date: null, quantityColumns: ['CANT'], printedTotals: [], rows });

describe('picks from mh-recibo (Dec 9)', () => {
  const blanco = item({ id: 'b', sku: 'EDY684', name: 'Pan blanco Bimbo 620g' });
  const integral = item({ id: 'i', sku: 'ITL146', name: 'Pan integral Bimbo 620g' });

  it('saves a code-less row under its description, and a coded row under its codes', () => {
    const t = doc([row({ description: 'Pan Blanco 1p 620g 5 BOLSA' }), row({ codes: [{ header: 'CODIGO', value: '0668' }], description: 'BISTEC' })]);
    expect(pickKeys(t, 0)).toEqual(['DESCPANBLANCO1P620G5BOLSA']);
    expect(pickKeys(t, 1)).toEqual(['668']);
    expect(pickKeys(t, 5)).toEqual([]);
  });

  it('saves nothing for a description printed on two rows of the invoice', () => {
    const t = doc([row({ description: 'PAQ. ARROZ' }), row({ description: 'PAQ. ARROZ' })]);
    expect(pickKeys(t, 0)).toEqual([]);
  });

  it('the next ticket proposes the remembered product first, never sure', () => {
    const t = doc([row({ description: 'Pan Blanco 1p 620g 5 BOLSA' })]);
    const maps = new Map(pickKeys(t, 0).map(k => [`Bimbo|${normCode(k)}`, 'i']));
    const r = match(t, [blanco, integral], maps, { mode: 'recepcion' });
    const [rec] = receptionRows(t, r, [blanco, integral]);
    expect(rec.confident).toBe(false);
    expect(rec.sku).toBeNull();
    expect(rec.candidates[0].sku).toBe('ITL146');
    const cap = match(t, [blanco, integral], maps).proposals[0];
    expect(cap.item?.id).toBe('i');
    expect(cap.status).toBe('review');
  });
});
