import { describe, it, expect } from 'vitest';
import { match, packOf, rowCodes, mappingKeys, descriptionKey, SHIFT_WARNING, type CatalogItem } from '../lean/match.ts';
import type { Transcription, TranscribedRow } from '../lean/transcribe.ts';
import { receptionRecord, RECEPTION_CONTRACT } from '../lean/reception.ts';

const item = (o: Partial<CatalogItem>): CatalogItem => ({ id: '1', name: 'x', sku: 'S', supplier: 'Arca Continental', supplierSku: '', barcodes: [], purchaseUnit: 'Caja', perPurchaseUnit: 12, ...o });
const row = (o: Partial<TranscribedRow>): TranscribedRow => ({ photo: 1, codes: [], description: '', quantities: [], unit: null, mark: 'check', note: null, ...o });
const doc = (cols: string[], rows: TranscribedRow[], printedTotals: Transcription['printedTotals'] = []): Transcription => ({ supplier: null, documentRef: null, date: null, quantityColumns: cols, printedTotals, rows });

const catalog = [
  item({ id: 'topo', name: 'Agua mineral Topo Chico 600ml', supplierSku: '1152', barcodes: ['7501055300000'], perPurchaseUnit: 12 }),
  item({ id: 'coca', name: 'Refresco Coca Cola Sin Azúcar 2.5L', supplierSku: '2574', perPurchaseUnit: 8 }),
  item({ id: 'activia', name: 'Activia fresa 225g', supplier: 'Danone', supplierSku: '180174', barcodes: ['7501032398071'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
];

describe('packs', () => {
  it('reads what one Retool unit holds from the Masterview name', () => {
    expect(packOf('Refresco Coca Cola Original 355ml (12-pack)')).toEqual({ n: 12, kind: 'pack' });
    expect(packOf('Leche entera Alpura 1L (4 Pack)')).toEqual({ n: 4, kind: 'pack' });
    expect(packOf('Jabón de barra azul Escudo 110g 3-pack')).toEqual({ n: 3, kind: 'pack' });
    expect(packOf('Pack toallitas desinfectantes Clorox 30pz (4-pack)')).toEqual({ n: 4, kind: 'pack' });
    expect(packOf('Huevo blanco San Juan caja 18pz')).toEqual({ n: 18, kind: 'contenido' });
    expect(packOf('Flan vainilla LALA 100g / 6pz')).toEqual({ n: 6, kind: 'contenido' });
    expect(packOf('Chocolates minis Snickers 8.5g (45pz)')).toEqual({ n: 45, kind: 'contenido' });
    expect(packOf('Avena instantánea Granvita 8 sobres 35g c/u')).toEqual({ n: 8, kind: 'contenido' });
    expect(packOf('Plátano chiapas racimo (5-7 pz)')).toBeNull();
    expect(packOf('Bisquet Nūbe 1pz')).toBeNull();
    expect(packOf('Refresco lata Coca Cola 355ml')).toBeNull();
    expect(packOf('Bolsas de basura grandes Fácil Pack 20pz')).toEqual({ n: 20, kind: 'contenido' });
  });

  const packs = [
    item({ id: 'zbz', name: 'Refresco Coca Cola Original 355ml (12-pack)', supplierSku: '1192', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'uth', name: 'Refresco original vidrio Coca Cola 235ml (12-pack)', supplierSku: '2442', purchaseUnit: 'Caja', perPurchaseUnit: 1 }),
    item({ id: 'lata', name: 'Refresco lata Coca Cola 355ml', supplierSku: '1190', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'huevo', name: 'Huevo blanco San Juan caja 18pz', supplierSku: 'H18', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'flauta', name: 'Flautas de tinga de pollo Chonchi 600g (12pz)', supplierSku: 'FL1', purchaseUnit: 'Caja', perPurchaseUnit: 12 }),
  ];
  const arca = (code: string, q: [string, string]) => row({ codes: [{ header: 'DESCRIPCION', value: code }], quantities: q, unit: 'CAJAS' });

  it('Arca "12 MPK": CAJAS 3 / PIEZAS 36 of a 12-pack is 3 for Retool, and asks a person', () => {
    const r = match(doc(['CAJAS', 'PIEZAS'], [arca('1192', ['3.000', '36']), arca('2442', ['5.000', '60']), arca('1190', ['1.000', '24'])]), packs);
    expect(r.proposals[0]).toMatchObject({ quantity: 3, status: 'review', quantityOk: true });
    expect(r.proposals[0].reasons).toContain('paquete de 12: Retool cuenta 3 paquetes');
    expect(r.proposals[1]).toMatchObject({ quantity: 5, status: 'review' });
    expect(r.proposals[2]).toMatchObject({ quantity: 24, status: 'ok' }); // single cans: supplier packs are ignored
  });

  it('a pieces-only number on a pack that could be either is unsure', () => {
    const r = match(doc(['PIEZAS'], [row({ codes: [{ header: 'CLAVE', value: '1192' }], quantities: ['36'] })]), packs, new Map(), { mode: 'recepcion' });
    expect(r.proposals[0]).toMatchObject({ quantity: 36, quantityOk: false, confident: true });
    expect(r.proposals[0].reasons).toContain('paquete de 12: ¿36 paquetes o 3 paquetes? (la factura imprime 36)');
  });

  it('contents items convert only on proof, with no question; the catalog factor wins when it explains the numbers', () => {
    const r = match(doc(['CAJAS', 'PIEZAS'], [arca('H18', ['2', '36']), arca('FL1', ['1', '12'])]), packs);
    expect(r.proposals[0]).toMatchObject({ quantity: 2, status: 'ok' });
    expect(r.proposals[1]).toMatchObject({ quantity: 12, status: 'ok' });
  });

  it('the mh-recibo record says how Retool counts it', () => {
    const t = doc(['CAJAS', 'PIEZAS'], [arca('1192', ['3.000', '36']), arca('1190', ['1.000', '24'])]);
    const rec = receptionRecord(t, match(t, packs, new Map(), { mode: 'recepcion' }), packs);
    expect(rec.rows[0]).toMatchObject({ piezas: 3, packKind: 'pack', packSize: 12, retoolUnit: 'paquete', facturaImprime: null, quantityOk: true, confident: true });
    expect(rec.rows[1]).toMatchObject({ piezas: 24, packKind: null, retoolUnit: 'pieza', facturaImprime: null });
    // Cajas of 24 proven by the pieces total: 2 cajas = 4 paquetes de 12. The invoice's own 2 is quoted, never 48 piezas.
    const t2 = doc(['CANTIDAD'], [row({ codes: [{ header: 'CLAVE', value: '1192' }], description: 'COCA COLA 355ML 24 PK', quantities: ['2'] })], [{ label: 'Total de piezas', value: '48' }]);
    const rec2 = receptionRecord(t2, match(t2, packs, new Map(), { mode: 'recepcion' }), packs);
    expect(rec2.rows[0]).toMatchObject({ piezas: 4, retoolUnit: 'paquete', facturaImprime: 2 });
    expect(rec2.rows[0].notes.join(' ')).not.toMatch(/48|piezas\)/);
  });
});

describe('lean match', () => {
  it('uses the printed PIEZAS column and cross-checks cajas × catalog pieces', () => {
    const r = match(doc(['CAJAS', 'PIEZAS'], [
      row({ codes: [{ header: 'DESCRIPCION', value: '1152' }, { header: 'CVEPROD', value: '50202310' }], quantities: ['5.000', '60'] }),
      row({ codes: [{ header: 'DESCRIPCION', value: '2574' }], quantities: ['5.000', '38'] }),
    ]), catalog);
    expect(r.supplier).toBe('Arca Continental');
    expect(r.proposals[0]).toMatchObject({ quantity: 60, status: 'ok', matchedBy: 'supplierSku' });
    expect(r.proposals[0].item?.id).toBe('topo');
    expect(r.proposals[1].status).toBe('review'); // 5 × 8 ≠ 38
  });

  it('never multiplies by the catalog factor without proof on the invoice', () => {
    const t = doc(['CANT.'], [row({ codes: [{ header: 'CLAVE', value: '01152' }], quantities: ['3'], unit: 'CAJAS' })]);
    for (const mode of ['captura', 'recepcion'] as const) {
      const p = match(t, catalog, undefined, { mode }).proposals[0];
      expect(p).toMatchObject({ quantity: 3, quantityOk: false, confident: true, status: 'review' });
      expect(p.reasons.join()).toContain('¿3 piezas o 3 cajas (= 36 pz)?');
    }
    // Danone prints the same number under two CAJAS headers; that proves nothing either.
    const two = match(doc(['CANTIDAD (CAJAS - ZZ)', 'CANTIDAD (CAJAS - EA)'], [row({ codes: [{ header: 'CLAVE', value: '01152' }], quantities: ['6.00', '6.00'] })]), catalog).proposals[0];
    expect(two).toMatchObject({ quantity: 6, quantityOk: false, status: 'review' });
  });

  it('matches by barcode even when the supplier code changed, and never uses SAT codes', () => {
    const r = match(doc(['CANTIDAD (CAJAS - ZZ)', 'CANTIDAD (CAJAS - EA)'], [
      row({ codes: [{ header: 'CODIGO INTERNO', value: '209973' }, { header: 'CLAVE PROD. SERV.', value: '50131700' }, { header: 'CODIGO DE BARRAS', value: '7501032398071' }], quantities: ['3.00', '3.00'] }),
    ]), catalog);
    expect(r.proposals[0]).toMatchObject({ matchedBy: 'barcode', quantity: 3, status: 'ok' });
  });

  it('excludes crossed rows and sends unclear marks to review', () => {
    const r = match(doc(['PIEZAS'], [
      row({ codes: [{ header: 'CLAVE', value: '1152' }], quantities: ['12'], mark: 'cross' }),
      row({ codes: [{ header: 'CLAVE', value: '1152' }], quantities: ['12'], mark: 'other', note: '8' }),
    ]), catalog);
    expect(r.proposals.map(p => p.status)).toEqual(['excluded', 'review']);
  });

  it('blocks bulk confirm when the printed total does not add up', () => {
    const r = match(doc(['PIEZAS'], [row({ codes: [{ header: 'CLAVE', value: '1152' }], quantities: ['12'] })], [{ label: 'TOTAL PIEZAS', value: '24' }]), catalog);
    expect(r.totalsOk).toBe(false);
    expect(r.proposals[0].status).toBe('review');
  });

  it('suggests candidates but never auto-picks by description', () => {
    const r = match(doc(['PIEZAS'], [row({ codes: [{ header: 'CLAVE', value: 'ZZZ' }], description: 'TOPO CHICO AGUA MINERAL 600ML', quantities: ['12'], unit: 'PZ' })]), catalog);
    expect(r.proposals[0].item).toBeNull();
    expect(r.proposals[0].candidates[0]?.id).toBe('topo');
    expect(r.proposals[0].status).toBe('review');
  });

  it("suggests the invoice supplier's own products first, and disabled products last", () => {
    const alp = (o: Partial<CatalogItem>) => item({ supplier: 'Alpura', purchaseUnit: 'Pieza', perPurchaseUnit: 1, ...o });
    const cat = [
      alp({ id: 'leche', name: 'Leche entera Alpura 1L', supplierSku: 'LEUP420' }),
      alp({ id: 'leche2', name: 'Leche light Alpura 1L', supplierSku: 'LEUP421' }),
      alp({ id: 'yog', name: 'Yoghurt bebible de fresa Alpura 220ml', supplierSku: 'YOBP001' }),
      alp({ id: 'v200', name: 'Leche deslactosada chocolate Alpura Vaquitas 200ml', supplierSku: 'LESA825', purchasingOff: true }),
      alp({ id: 'v180', name: 'Leche deslactosada chocolate Alpura Vaquitas 180ml', supplierSku: 'SA80' }),
      item({ id: 'lala', name: 'Yoghurt bebible fresa LALA 220g', supplier: 'LALA', supplierSku: '027784' }),
    ];
    const known = (code: string) => row({ codes: [{ header: 'CODIGO', value: code }], quantities: ['1'], unit: 'PZ' });
    const r = match(doc(['CANT.'], [known('LEUP420'), known('LEUP421'),
      // A size neither product has keeps the own match weak (220G now counts against Alpura's 220ml, Dec 1).
      row({ codes: [{ header: 'CODIGO', value: 'YOBP060' }], description: 'YOGHURT BEB FRESA PAST 1KG CED', quantities: ['1'], unit: 'PZ' }),
      row({ codes: [{ header: 'CODIGO', value: 'PTELS00029' }], description: 'LECHE DESLACTOSADA CHOCOLATE VAQUITAS', quantities: ['1'], unit: 'PZ' }),
    ]), cat);
    expect(r.supplier).toBe('Alpura');
    expect(r.proposals[2].candidates[0].id).toBe('yog');
    expect(r.proposals[2].candidates.map(c => c.id)).toContain('lala');
    expect(r.proposals[3].candidates.map(c => c.id).slice(0, 2)).toEqual(['v180', 'v200']);
    expect(r.proposals[3].candidates[1].purchasingOff).toBe(true);
    expect(r.proposals[3].item).toBeNull();
  });

  it('treats an unlabeled column as pieces when it adds up to a printed pieces total (Bimbo)', () => {
    const bimbo = [item({ id: 'pan', name: 'Pan blanco Bimbo 620g', supplier: 'Bimbo', barcodes: ['7500810029183'], perPurchaseUnit: 5 }), item({ id: 'arte', name: 'Pan artesano Bimbo 567g', supplier: 'Bimbo', barcodes: ['7501030452553'], perPurchaseUnit: 5 })];
    const rows = [row({ codes: [{ header: 'COD BARRAS', value: '7500810029183' }], quantities: ['30'] }), row({ codes: [{ header: 'COD BARRAS', value: '7501030452553' }], quantities: ['25'] })];
    const r = match(doc(['CANT'], rows, [{ label: 'PIEZAS EN VENTA', value: '55' }]), bimbo);
    expect(r.proposals.map(p => [p.status, p.quantity])).toEqual([['ok', 30], ['ok', 25]]);
    // Without the total it stays a question (30 piezas or 30 cajas?).
    expect(match(doc(['CANT'], rows), bimbo).proposals[0].status).toBe('review');
    // A pieces total a few off (one row misread) still says pieces when cajas would be far off; the mismatch stays.
    const near = match(doc(['CANT'], rows, [{ label: 'PIEZAS EN VENTA', value: '58' }]), bimbo, new Map(), { mode: 'recepcion' });
    expect(near.proposals.map(p => [p.quantity, p.quantityOk])).toEqual([[30, true], [25, true]]);
    expect(near.totalsOk).toBe(false);
    // Too far off (> 10%), or closer to the cajas reading: still a question.
    expect(match(doc(['CANT'], rows, [{ label: 'PIEZAS EN VENTA', value: '70' }]), bimbo, new Map(), { mode: 'recepcion' }).proposals[0].quantityOk).toBe(false);
    expect(match(doc(['CANT'], rows, [{ label: 'PIEZAS EN VENTA', value: '275' }]), bimbo, new Map(), { mode: 'recepcion' }).proposals[0].quantityOk).toBe(false);
  });

  it('ignores a short code that only matches unrelated products of other suppliers (Coca-Cola Light "14")', () => {
    const cat = [...catalog, item({ id: 'light', name: 'Refresco lata Coca Cola Light 355ml', supplierSku: '1193' }), item({ id: 'almendra', name: 'Almendra en hojuelas Calii 250g', supplier: 'Aligonza', supplierSku: '14' }), item({ id: 'galleta', name: 'Galletas de avena Liz Bakery 152g', supplier: 'Flor de Liz', supplierSku: '14' })];
    const r = match(doc(['CAJAS', 'PIEZAS'], [
      row({ codes: [{ header: 'DESCRIPCION', value: '1152' }], quantities: ['1', '12'] }),
      row({ codes: [{ header: 'DESCRIPCION', value: '2574' }], quantities: ['1', '8'] }),
      row({ codes: [{ header: 'DESCRIPCION', value: '14' }], description: 'COCA-COLA LIGHT 355 ML NR LAT 24', quantities: ['1', '24'] }),
    ]), cat);
    const p = r.proposals[2];
    expect(p.item).toBeNull();
    expect(p.reasons).not.toContain('clave de proveedor en varios productos');
    expect(p.candidates[0].id).toBe('light');
    expect(p.candidates.map(c => c.id)).not.toContain('almendra');
  });

  describe('city-aware', () => {
    const away = (o: Partial<CatalogItem>, otherCity = 'Saltillo') => item({ otherCity, ...o });
    const arca = doc(['PIEZAS'], [row({ codes: [{ header: 'CLAVE', value: '7777' }], description: 'AGUA MINERAL 600 ML', quantities: ['12'] })]);

    it('offers a product from another city as a labelled candidate, never as the item', () => {
      const r = match(arca, [...catalog, away({ id: 'salt', name: 'Agua mineral local 600ml', supplierSku: '7777' })]);
      const p = r.proposals[0];
      expect(p.item).toBeNull();
      expect(p.status).toBe('review');
      expect(p.candidates[0]).toMatchObject({ id: 'salt', otherCity: 'Saltillo' });
      expect(p.reasons.join()).toContain('Otra ciudad (Saltillo)');
    });

    it('prefers the hub city row of a code over another city', () => {
      const r = match(doc(['PIEZAS'], [row({ codes: [{ header: 'CLAVE', value: '1152' }], description: 'AGUA MINERAL TOPO CHICO 600 ML', quantities: ['12'] })]),
        [...catalog, away({ id: 'salt', name: 'Agua mineral Topo Chico 600ml', supplierSku: '1152' })]);
      expect(r.proposals[0]).toMatchObject({ matchedBy: 'supplierSku', status: 'ok' });
      expect(r.proposals[0].item?.id).toBe('topo');
    });

    it('a saved mapping to a product from another city stays in review', () => {
      const saved = new Map([['ARCA|7777', 'salt']]);
      const t = { ...arca, supplier: 'ARCA' };
      const p = match(t, [...catalog, away({ id: 'salt', name: 'Otro producto', supplier: 'Otro' })], saved).proposals[0];
      expect(p.status).toBe('review');
      expect(p.item).toBeNull();
    });

    it('labels description candidates from another city and finds regional names through aliases', () => {
      const t = doc(['PIEZAS'], [row({ description: 'JITOMATE SALADET AHORRAMAS', quantities: ['3'], unit: 'PZA' })]);
      const r = match(t, [
        item({ id: 'tomate', name: 'Tomate huaje ahorramás', aliases: ['Jitomate saladet ahorramás'] }),
        away({ id: 'solo', name: 'Jitomate saladet orgánico' }, 'CDMX'),
      ]);
      expect(r.proposals[0].item).toBeNull();
      expect(r.proposals[0].candidates[0]).toMatchObject({ id: 'tomate', name: 'Tomate huaje ahorramás' });
      expect(r.proposals[0].candidates[0].otherCity).toBeUndefined();
      const elsewhere = match(t, [item({ id: 'tomate', name: 'Tomate huaje ahorramás' }), away({ id: 'solo', name: 'Jitomate saladet orgánico' }, 'CDMX')]);
      expect(elsewhere.proposals[0].item).toBeNull();
      expect(elsewhere.proposals[0].candidates.find(c => c.id === 'solo')).toMatchObject({ otherCity: 'CDMX' });
    });

    it('does not auto-confirm a barcode Masterview gives to two SKUs, even across cities', () => {
      const t = doc(['PIEZAS'], [row({ codes: [{ header: 'CODIGO DE BARRAS', value: '7501005113373' }], description: 'X', quantities: ['3'] })]);
      const here = item({ id: 'a', name: 'Producto A', barcodes: ['7501005113373'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 });
      const r = match(t, [here, away({ id: 'b', name: 'Producto B', barcodes: ['7501005113373'] }, 'CDMX')]);
      expect(r.proposals[0]).toMatchObject({ matchedBy: 'barcode', status: 'review' });
      expect(r.proposals[0].item?.id).toBe('a');
      expect(r.proposals[0].candidates[0]).toMatchObject({ id: 'b', otherCity: 'CDMX' });
    });

    it('lets the supplier code settle a shared barcode, and the same SKU in another city is not a conflict', () => {
      const code = { header: 'CODIGO DE BARRAS', value: '7501005113373' };
      const here = item({ id: 'a', barcodes: [code.value], supplierSku: '55', purchaseUnit: 'Pieza', perPurchaseUnit: 1 });
      const other = away({ id: 'b', barcodes: [code.value] }, 'CDMX');
      const both = doc(['PIEZAS'], [row({ codes: [code, { header: 'CLAVE', value: '55' }], quantities: ['3'] })]);
      expect(match(both, [here, other]).proposals[0].status).toBe('ok');
      const alone = doc(['PIEZAS'], [row({ codes: [code], quantities: ['3'] })]);
      expect(match(alone, [here, away({ id: 'a', barcodes: [code.value] }, 'CDMX')]).proposals[0].status).toBe('ok');
    });

    it('votes the supplier with the hub city first, then the whole catalog, without widening the code lookup', () => {
      const lines = [row({ codes: [{ header: 'CLAVE', value: '301' }], description: 'REFRESCO 1.25L', quantities: ['24'] }), row({ codes: [{ header: 'CLAVE', value: '302' }], description: 'REFRESCO 2L', quantities: ['24'] })];
      const r = match(doc(['PIEZAS'], lines), [
        item({ id: 'jamon', name: 'Jamón serrano 100g', supplier: 'Otro', supplierSku: '301' }),
        away({ id: 'r1', name: 'Refresco 1.25L', supplier: 'Bebidas Norte', supplierSku: '301' }),
        away({ id: 'r2', name: 'Refresco 2L', supplier: 'Bebidas Norte', supplierSku: '302' }),
      ]);
      expect(r.supplier).toBe('Bebidas Norte');
      expect(r.proposals[0].item).toBeNull();
      expect(r.proposals[0].status).toBe('review');
    });
  });

  describe('reception mode', () => {
    const recepcion = { mode: 'recepcion' } as const;
    const topo = { header: 'CLAVE', value: '1152' };

    it('uses the printed quantity and only notes handwriting', () => {
      const t = doc(['PIEZAS'], [
        row({ codes: [topo], quantities: ['12'], handQuantities: ['8'], mark: 'check' }),
        row({ codes: [topo], quantities: ['24'], handDelta: '-2', mark: 'none' }),
      ]);
      const captura = match(t, catalog).proposals;
      expect(captura.map(p => p.quantity)).toEqual([8, 22]);
      const r = match(t, catalog, new Map(), recepcion).proposals;
      expect(r.map(p => p.quantity)).toEqual([12, 24]);
      expect(r.every(p => p.confident && p.quantityOk && p.status === 'ok')).toBe(true);
      expect(r.every(p => p.reasons.includes('marca a mano en hoja de recepción'))).toBe(true);
    });

    it('ignores page marks: an unticked row among ticks is not a reason', () => {
      const t = doc(['PIEZAS'], [row({ codes: [topo], quantities: ['12'] }), row({ codes: [topo], quantities: ['12'] }), row({ codes: [topo], quantities: ['12'], mark: 'none' })]);
      expect(match(t, catalog).proposals[2].reasons).toContain('sin palomita');
      const p = match(t, catalog, new Map(), recepcion).proposals[2];
      expect(p).toMatchObject({ status: 'ok', reasons: [], confident: true });
    });

    it('keeps a crossed-out row, read as printed, with a note', () => {
      const t = doc(['PIEZAS'], [row({ codes: [topo], quantities: ['12'], mark: 'cross' }), row({ codes: [topo], quantities: ['6'], mark: 'none' })]);
      expect(match(t, catalog).proposals[0].status).toBe('excluded');
      const p = match(t, catalog, new Map(), recepcion).proposals[0];
      expect(p.status).not.toBe('excluded');
      expect(p).toMatchObject({ quantity: 12, confident: true, item: { id: 'topo' } });
      expect(p.reasons[0]).toMatch(/tachado.*como impreso/);
    });

    it('a saved mapping is a candidate, not the product', () => {
      const t = { ...doc(['CANT.'], [row({ codes: [{ header: 'CLAVE', value: 'YOBT910' }], description: 'YOGHURT BAT FRESA 900G', quantities: ['2'], unit: 'CAJAS' })]), supplier: 'ALPURA' };
      const saved = new Map([['ALPURA|YOBT910', 'topo']]);
      const captura = match(t, catalog, saved).proposals[0];
      expect(captura).toMatchObject({ matchedBy: 'mapping', quantity: 2, confident: false });
      const p = match(t, catalog, saved, recepcion).proposals[0];
      expect(p).toMatchObject({ item: null, matchedBy: null, confident: false, quantity: null, quantityOk: false, status: 'review' });
      expect(p.candidates[0]).toMatchObject({ id: 'topo', score: 1 });
    });

    it("another supplier's code and description matches are not confident", () => {
      const cat = [...catalog, item({ id: 'mora', name: 'Yoghurt batido mora Alpura 900g', supplier: 'Alpura', supplierSku: '7001' }), item({ id: 'fresa', name: 'Yoghurt batido fresa Alpura 900g', supplier: 'Alpura', supplierSku: '7002', purchaseUnit: 'Pieza', perPurchaseUnit: 1 })];
      const t = doc(['PIEZAS'], [
        row({ codes: [topo], quantities: ['12'] }), row({ codes: [topo], quantities: ['12'] }),
        row({ codes: [{ header: 'CLAVE', value: '7002' }], description: 'YOGHURT BATIDO FRESA 900G', quantities: ['4'] }),
        row({ codes: [{ header: 'CLAVE', value: 'ZZ9' }], description: 'YOGHURT BATIDO MORA 900G', quantities: ['3'] }),
      ]);
      const [, , other, desc] = match(t, cat, new Map(), recepcion).proposals;
      expect(match(t, cat).supplier).toBe('Arca Continental');
      expect(other).toMatchObject({ item: null, confident: false, quantity: 4 });
      expect(other.candidates[0].id).toBe('fresa');
      expect(desc).toMatchObject({ item: null, confident: false, quantity: 3 });
      expect(desc.candidates[0].id).toBe('mora');
    });

    it('leaves captura exactly as it was', () => {
      const t = doc(['CAJAS', 'PIEZAS'], [row({ codes: [topo], quantities: ['5', '60'], mark: 'cross' }), row({ codes: [topo], quantities: ['1', '12'], handQuantities: [null, '10'] })]);
      expect(match(t, catalog)).toEqual(match(t, catalog, new Map(), { mode: 'captura' }));
    });

    it('builds the record mh-recibo reads', () => {
      const t = doc(['CAJAS', 'PIEZAS'], [
        row({ codes: [topo, { header: 'CVEPROD', value: '50202310' }], description: 'AGUA MINERAL 600ML', quantities: ['5', '60'], mark: 'none' }),
        row({ codes: [{ header: 'CLAVE', value: 'ZZZ' }], description: 'TOPO CHICO AGUA MINERAL 600ML', quantities: ['1', null], unit: 'CAJAS', mark: 'none' }),
      ]);
      const rec = receptionRecord(t, match(t, catalog, new Map(), recepcion), catalog);
      expect(rec.contract).toBe(RECEPTION_CONTRACT);
      expect(rec.rows[0]).toEqual({
        sourceRow: 1, photo: 1, sku: 'S', productName: 'Agua mineral Topo Chico 600ml', matchedBy: 'supplierSku', confident: true, piezas: 60, quantityOk: true,
        printedCodes: [topo, { header: 'CVEPROD', value: '50202310' }], printedDescription: 'AGUA MINERAL 600ML',
        printedQuantities: [{ header: 'CAJAS', value: '5' }, { header: 'PIEZAS', value: '60' }], printedUnit: null, candidates: [], notes: [],
        matchKeys: ['1152', '7501055300000'], packKind: null, packSize: null, retoolUnit: 'pieza', facturaImprime: null,
      });
      expect(rec.rows[1]).toMatchObject({ sourceRow: 2, sku: null, productName: null, matchedBy: null, confident: false, piezas: null, quantityOk: false });
      expect(rec.rows[1].candidates[0]).toEqual({ sku: 'S', name: 'Agua mineral Topo Chico 600ml', score: expect.any(Number), barcodes: ['7501055300000'], supplierSku: '1152' });
      expect(rec.rows[1].matchKeys).toEqual(['ZZZ']);
      expect(rec.rows[1].notes.length).toBeGreaterThan(0);
      expect(JSON.parse(JSON.stringify(rec))).toEqual(rec);
    });
  });
});

describe('Zapopan formats (Nov 30)', () => {
  const p = (t: Transcription, items: CatalogItem[]) => match(t, items).proposals[0];
  it('Corona: "50112000 (CC17003)" is the fiscal code plus the supplier code', () => {
    const r = p(doc(['CANTIDAD'], [row({ codes: [{ header: '(CODIGO) DESCRIPCION', value: '50112000 (CC17003)' }], description: 'CHORIZO F 0.200 KG CORONA', quantities: ['3.00'] }), row({ codes: [{ header: '(CODIGO) DESCRIPCION', value: '50112000 (CJ01004)' }], quantities: ['14.00'] })]),
      [item({ id: 'cho', name: 'Chorizo de cerdo para freir Corona 200g', supplier: 'Corona', supplierSku: 'CC17003', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }), item({ id: 'x', supplier: 'Corona', supplierSku: 'CJ01004' })]);
    expect(r.item?.id).toBe('cho');
    expect(r.status).toBe('ok');
    expect(rowCodes(r.row).keys).toEqual(['CC17003']);
  });
  it('a printed SKU Calii names the product (Sabropollo "COD:ROC211")', () => {
    const pz = { purchaseUnit: 'Pieza', perPurchaseUnit: 1, supplier: 'Sabropollo' };
    const items = [item({ id: 'pech', sku: 'ROC211', name: 'Pechuga de pollo sin hueso Sabropollo 768g', supplierSku: '1010', ...pz }), item({ id: 'mil', sku: 'HLA253', name: 'Milanesa de pollo Sabropollo 720g', supplierSku: '1015', ...pz })];
    const t = doc(['PZA'], [row({ codes: [{ header: 'PRODUCTO', value: '1F4004DA' }, { header: 'COD', value: 'ROC211' }], description: 'PECHUGA DESH S/GRA C', quantities: ['14'] }), row({ codes: [{ header: 'PRODUCTO', value: '1F4014DA' }], description: 'PECHUGA APLANADA GDE HLA253', quantities: ['12'] })]);
    const [a, b] = match(t, items).proposals;
    expect([a.item?.id, a.matchedBy, a.status]).toEqual(['pech', 'caliiSku', 'ok']);
    expect([b.item?.id, b.status]).toEqual(['mil', 'ok']);
    // A supplier code that says otherwise wins, and a person checks it.
    const c = match(doc(['PZA'], [row({ codes: [{ header: 'CLAVE', value: '1015' }, { header: 'COD', value: 'ROC211' }], quantities: ['1'] })]), items).proposals[0];
    expect([c.item?.id, c.status]).toEqual(['mil', 'review']);
  });
  it('a cell with several codes tries each one; "LEES 540" stays one code', () => {
    expect(rowCodes(row({ codes: [{ header: 'CODIGO', value: '50112000 CC17003' }] })).keys).toContain('CC17003');
    expect(rowCodes(row({ codes: [{ header: 'CLAVE', value: 'A12/B34' }] })).keys).toEqual(['A12B34', 'A12', 'B34']);
    expect(rowCodes(row({ codes: [{ header: 'CLAVE', value: 'LEES 540' }] })).keys).toEqual(['LEES540']);
  });
  it('a CAJAS total on a table with no cajas column is not compared', () => {
    const t = doc(['CANTIDAD'], [row({ quantities: ['1.00'] }), row({ quantities: ['33.00'] })]);
    t.printedTotals = [{ label: 'TOTAL DE PIEZAS', value: '34.00' }, { label: 'TOTAL DE CAJAS', value: '0.58 Cajas' }];
    expect(match(t, []).totalsOk).toBe(true);
    t.printedTotals = [{ label: 'TOTAL DE PIEZAS', value: '35.00' }];
    expect(match(t, []).totalsOk).toBe(false);
  });
  it('Arca Guadalajara: "Clave Producto" holds a barcode, not a SAT code', () => {
    const r = p(doc(['Cajas', 'Botellas'], [row({ codes: [{ header: 'Clave Producto', value: '7501055392759' }, { header: 'Material', value: '4244' }], quantities: ['2.00', '24.000'] })]),
      [item({ id: 'lim', name: 'Agua mineral sabor limonada Topo Chico 600ml', barcodes: ['7501055392759'], perPurchaseUnit: 12 })]);
    expect(r.item?.id).toBe('lim');
    expect(r.matchedBy).toBe('barcode');
    expect(r.quantity).toBe(24);
  });
  it('Arca Guadalajara: BOTELLAS counts pieces, so a factor-1 item is not left at the number of cases', () => {
    const r = p(doc(['Cajas', 'Botellas'], [row({ codes: [{ header: 'Material', value: '1177' }], quantities: ['2.00', '12.000'] })]),
      [item({ id: 'tc', name: 'Agua mineral Topo Chico 1.5L', supplierSku: '1177', purchaseUnit: 'Pieza', perPurchaseUnit: 1 })]);
    expect(r.quantity).toBe(12);
    expect(r.status).toBe('ok');
  });
  it('a 12-digit ticket code finds its EAN-13 by check digit', () => {
    const r = p(doc(['CANT'], [row({ codes: [{ header: 'COD. BARRAS', value: '750103045994' }], quantities: ['1'] })]),
      [item({ id: 'gn', name: 'Cacahuates salados Golden Nuts 100g', supplier: 'Barcel', barcodes: ['7501030459941'], perPurchaseUnit: 1 })]);
    expect(r.item?.id).toBe('gn');
  });
  it('unit Caja + "12/..." in the description + catalog Caja × 12 converts cases (Fudsend Chobani)', () => {
    const chobani = [item({ id: 'ch', name: 'Yoghurt griego 20g proteína mango Chobani 190g', supplier: 'Fudsend', supplierSku: '1473', perPurchaseUnit: 12 })];
    const read = (desc: string) => p(doc(['Cantidad'], [row({ codes: [{ header: 'No Identificación', value: '1473' }], description: desc, quantities: ['1'], unit: 'XBX - Caja' })]), chobani);
    expect(read('12/6.7oz Chobani 20G Protein Mango')).toMatchObject({ quantity: 12, status: 'ok' });
    expect(read('8/6.7oz Chobani 20G Protein Mango')).toMatchObject({ quantity: 1, status: 'review' });
  });
  it('matches the printed supplier name by whole words', () => {
    const items = [item({ id: 'fl', name: 'Caja de cartón', supplier: 'Fast Logistics' }), item({ id: 'tt', name: 'Totopos para chilaquiles cuadro Totofast 250g', supplier: 'Santiago/Totofast' })];
    expect(match({ ...doc(['Cantidad'], [row({ description: 'Chilaquiles Cuadro Chico 250g', quantities: ['72'] })]), supplier: 'TOTOFAST GDL' }, items).supplier).toBe('Santiago/Totofast');
  });
});

describe('caja size proven by the printed pieces total (FEMSA, Nov 30)', () => {
  const femsa = [
    item({ id: 'c600', name: 'Refresco Coca Cola Original 600ml', supplier: 'FEMSA', barcodes: ['75007614'], perPurchaseUnit: 24 }),
    item({ id: 'ades', name: 'Leche de soya sin endulzar Ades 946ml', supplier: 'FEMSA', barcodes: ['7501005102735'], perPurchaseUnit: 12 }),
    item({ id: 'ciel', name: 'Agua natural Ciel 600ml', supplier: 'FEMSA', barcodes: ['7501055307906'], perPurchaseUnit: 12 }),
    item({ id: 'pk4', name: 'Refresco Coca Cola 600ml (4-Pack)', supplier: 'FEMSA', barcodes: ['7501055307043'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
  ];
  const r = (bc: string, description: string, q: string) => row({ codes: [{ header: 'UPC', value: bc }], description, quantities: [q], unit: 'CAJA' });
  const rows = [r('75007614', 'COCA COLA 600 ML 24 PK', '2'), r('7501005102735', 'ADES SOYA NATURAL S/A 3PK', '1'), r('7501055307906', 'CIEL 600 ML PET NR 12 G', '1'), r('7501055307043', 'COCA-COLA-ORIGINAL-600ML- NR-4PK TD', '5')];

  it('multiplies by the description pack (else the catalog factor) when the sum proves it', () => {
    // 2×24 + 1×3 + 1×12 (catalog) + 5×4 = 83
    const m = match(doc(['CANTIDAD'], rows, [{ label: 'Total de piezas', value: '83' }]), femsa);
    expect(m.totalsOk).toBe(true);
    expect(m.proposals.map(p => p.quantity)).toEqual([48, 3, 12, 5]);
    expect(m.proposals.map(p => p.status)).toEqual(['ok', 'review', 'ok', 'review']);
    expect(m.proposals[1].reasons.join()).toMatch(/cajas de 3.*caja de 12/);
    expect(m.proposals[3].reasons.join()).toMatch(/paquete de 4: Retool cuenta 5 paquetes/);
    expect(m.proposals.map(p => p.caseSize)).toEqual([24, 3, 12, 4]);
  });

  it('keeps asking when the total does not prove it, or nothing prints a pack', () => {
    const wrong = match(doc(['CANTIDAD'], rows, [{ label: 'Total de piezas', value: '84' }]), femsa);
    expect(wrong.proposals[0]).toMatchObject({ quantity: 2, status: 'review' });
    expect(wrong.proposals[0].caseSize).toBeUndefined();
    // Catalog factors alone (2×24 + 1×12 = 60) never prove anything.
    const plain = match(doc(['CANTIDAD'], [r('75007614', 'COCA COLA 600 ML', '2'), r('7501055307906', 'CIEL 600 ML', '1')], [{ label: 'Total de piezas', value: '60' }]), femsa);
    expect(plain.proposals[0]).toMatchObject({ quantity: 2, status: 'review' });
  });
});

describe('CH Guadalupe formats (Nov 30)', () => {
  const p = (t: Transcription, items: CatalogItem[]) => match(t, items).proposals[0];
  it('a GTIN-14 case code, even with the SAT code stuck on, finds its unit EAN-13 (Más Bodega P&G)', () => {
    const ace = [item({ id: 'ace', name: 'Detergente líquido 1 para todo Ace 4.85L', supplier: 'Más Bodega P&G', barcodes: ['7500435257985'], perPurchaseUnit: 2 })];
    expect(p(doc(['Caj'], [row({ codes: [{ header: 'Codigo Barras', value: '1750043525798212161902' }], description: 'ACE 1 PARA TODO 4.85 LT', quantities: ['62'] })]), ace).item?.id).toBe('ace');
  });
  it('the same barcode on two different products is not used, and the document warns', () => {
    const items = [item({ id: 'salvo', name: 'Lavatrastes líquido pure limón Salvo 750ml', barcodes: ['7500435147900'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 })];
    const bc = (d: string) => row({ codes: [{ header: 'Codigo Barras', value: '7500435147900' }], description: d, quantities: ['3'], unit: 'PZA' });
    const r = match(doc(['Cant'], [bc('LAVATRASTES SALVO PURE 750'), bc('ORAL-B COMPLETE BLUE 4IN1')]), items);
    expect(r.proposals.map(x => x.item?.id ?? null)).toEqual([null, null]);
    expect(r.warnings[0]).toMatch(/recorridos/);
    // Two OC lines of the same product (Golmex: two orders on one copy) are not a misread.
    expect(match(doc(['Cant'], [bc('Salvo'), bc('Salvo')]), items).warnings).toEqual([]);
  });
  it('the case size printed in the description, equal to the catalog factor, converts cases', () => {
    const one = (desc: string, unit: string, n = 24) => p(doc(['Cantidad'], [row({ codes: [{ header: 'Código', value: 'K1' }], description: desc, quantities: ['2'], unit })]),
      [item({ id: 'k', name: 'Croissant Nūbe 65g', supplier: 'Europastry', supplierSku: 'K1', perPurchaseUnit: n })]);
    expect(one('Croissant Fully Baked (24u)', 'XBX-Cajas')).toMatchObject({ quantity: 48, status: 'ok' });
    expect(one('PRAGNA ESPECIERO AJO EN POLVO 10/70 GR', 'CAJA', 10)).toMatchObject({ quantity: 20, status: 'ok' });
    expect(one('WILD PROTEIN BAR CARAMELO 45g 16U DISPLAY', 'Unidades', 16)).toMatchObject({ quantity: 32, status: 'ok' });
    // A piece unit doesn't prove pieces when the description says a case of the catalog's N (D&D Carlos V "10/17GR" Pza 1 = 1 box of 10).
    expect(one('Croissant Fully Baked (24u)', 'Pieza')).toMatchObject({ quantity: 2, status: 'review', quantityOk: false });
    expect(one('Croissant Fully Baked (20u)', 'XBX-Cajas')).toMatchObject({ quantity: 2, status: 'review' }); // catalog disagrees
  });
  it('an unlabeled column equal to Cajas × the catalog factor counts pieces (Calii OC copy: Pedido / Cajas)', () => {
    const ob = [item({ id: 'ob', name: 'Mini obleas sabor chocolate Chocko Obleas 18g', supplier: 'Golmex', barcodes: ['7503024522754'], perPurchaseUnit: 10 })];
    const r = (q: [string, string]) => p(doc(['Pedido', 'Cajas'], [row({ codes: [{ header: 'Código', value: '7503024522754' }], quantities: q, unit: 'Pz' })]), ob);
    expect(r(['50', '5'])).toMatchObject({ quantity: 50, status: 'ok' });
    expect(r(['40', '5'])).toMatchObject({ quantity: 5, status: 'review' });
  });
  it('printed supplier names need every distinctive word of the catalog name', () => {
    const items = [item({ id: 'a', supplier: 'Impulsora Sahuayo' }), item({ id: 'b', supplier: 'Verde Valle' }), item({ id: 'c', supplier: 'Come Verde' }),
      item({ id: 'd', supplier: 'Pasteurizadora Aguascalientes SA de CV' }), item({ id: 'e', supplier: 'Cremería Aguascalientes' }), item({ id: 'f', supplier: 'Bachoco Congelados' })];
    const sup = (s: string) => match({ ...doc(['Cantidad'], [row({ description: 'x', quantities: ['1'] })]), supplier: s }, items).supplier;
    expect(sup('IMPULSORA SANA')).toBeNull();
    expect(sup('GRUPO COME VERDE')).toBe('Come Verde');
    expect(sup('CREMERIA AGUASCALIENTES, S.A. DE C.V.')).toBe('Cremería Aguascalientes');
    expect(sup('BACHOCO, S.A. DE C.V.')).toBe('Bachoco Congelados');
  });
  it('unit keys and codes shared by different products are not product codes', () => {
    expect(rowCodes(row({ codes: [{ header: 'Código', value: 'H87' }, { header: 'CVEUDM', value: 'PZA' }] })).keys).toEqual([]);
    const dips = [item({ id: 'dip', name: 'Dip jocoque chipotle Sta Evelia 250g', supplier: 'Sta Evelia', supplierSku: 'DIP', purchaseUnit: 'Pieza', perPurchaseUnit: 1 })];
    const dip = (d: string) => row({ codes: [{ header: 'CLAVE', value: 'DIP' }], description: d, quantities: ['15'], unit: 'PZA' });
    expect(match(doc(['Cant'], [dip('DIP PIQUIN'), dip('DIP CHIPOTLE')]), dips).proposals.map(x => x.status)).toEqual(['review', 'review']);
  });
});

describe('the invoice proves or contradicts its own unit (CH Guadalupe sheet, Nov 30)', () => {
  const p = (t: Transcription, items: CatalogItem[]) => match(t, items).proposals[0];
  const tuna = [item({ id: 'pdi', name: 'Atún en agua Dolores 133g', supplier: 'Pinsa', barcodes: ['7501045403915'], perPurchaseUnit: 36 })];
  const pinsa = (desc: string, unit = 'EA', items = tuna) => p(doc(['CANT'], [row({ codes: [{ header: 'NO IDENTIFICACION', value: '7501045403915' }], description: desc, quantities: ['71'], unit })]), items);
  it('"CAJA ... 36 - 133 GR" with the catalog factor converts, even under a pieces unit (Pinsa: 255 printed, 8,676 received)', () => {
    expect(pinsa('CAJA ATUN DOLORES AGUA AF 36 - 133 GR')).toMatchObject({ quantity: 2556, status: 'ok' });
  });
  it('a pieces unit is never ok when the description says it is a case the catalog does not explain', () => {
    expect(pinsa('CAJA ATUN DOLORES AGUA AF 24 - 133 GR')).toMatchObject({ quantity: 71, status: 'review' });
    expect(pinsa('CAJA ATUN DOLORES AGUA AF 36 - 133 GR', 'EA', [{ ...tuna[0], purchaseUnit: 'Pieza', perPurchaseUnit: 1 }])).toMatchObject({ quantity: 71, status: 'review' });
    expect(pinsa('ATUN DOLORES AGUA 133 GR')).toMatchObject({ quantity: 71, status: 'ok' }); // no case on the row: pieces
  });
  it('PZS (Calii FDR reingreso form) is a pieces unit', () => {
    const chips = [item({ id: 'ch', name: 'Papas saladas Calii 200g', supplier: 'Chips Inc', barcodes: ['767203600078'], perPurchaseUnit: 15 })];
    expect(p(doc(['Cantidad en FDR'], [row({ codes: [{ header: 'Código de barras', value: '767203600078' }], quantities: ['15'], unit: 'PZS' })]), chips)).toMatchObject({ quantity: 15, status: 'ok' });
  });
  it('a caja unit alone never converts: it still asks', () => {
    const d = [item({ id: 'cep', name: 'Cepillo dental Colgate 2pz', supplier: 'Decasa', barcodes: ['7702010631207'], perPurchaseUnit: 12 })];
    expect(p(doc(['Cant'], [row({ codes: [{ header: 'Codigo de Barras', value: '7702010631207' }], description: 'CEP COLGATE T.ACC MED 2X1', quantities: ['7'], unit: 'CJS' })]), d)).toMatchObject({ quantity: 7, status: 'review' });
  });
});

describe('case sizes printed elsewhere on the row (CH Guadalupe, Dec 2)', () => {
  const p = (r: Partial<TranscribedRow>, it: Partial<CatalogItem> = {}) =>
    match(doc(['Cant'], [row({ codes: [{ header: 'EAN', value: '7501000000017' }], quantities: ['3'], ...r })]), [item({ barcodes: ['7501000000017'], supplier: 'X', ...it })]).proposals[0];
  it('the unit cell names the case: "Caja 12 XBX", "CJA12", "C/U 12pzs", "CAJA4-17PZ"', () => {
    expect(p({ unit: 'Caja 12 XBX' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ unit: 'CJA12' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ unit: 'C/U 12pzs' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ unit: 'CAJA4-17PZ' }, { perPurchaseUnit: 68 })).toMatchObject({ quantity: 204, status: 'ok' });
    expect(p({ unit: 'CAJA 12 PZAS' }, { perPurchaseUnit: 42 })).toMatchObject({ quantity: 3, status: 'review' }); // disagrees with Masterview
  });
  it('the quantity cell names the case (Susalia "1.0000 Caja de 12")', () => {
    expect(p({ quantities: ['3.0000 Caja de 12'], unit: 'XBX' })).toMatchObject({ quantity: 36, status: 'ok' });
  });
  it('count × size, size × count and size / count in the description, under a case unit', () => {
    expect(p({ description: 'DORITOS NACHO HBSF2 146GRX12X1', unit: 'Caja' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ description: 'Gld Arsl Lemon Fresh 400ml/12 MX', unit: 'XBX-MCS' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ description: 'Zplc Slider Stor Qt 15ct/12 MX', unit: 'XBX-MCS' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ description: 'SLIMPOP 110g LIMON CAJA/12', unit: 'XBX' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ description: "PREGO TRADICIONAL CAMPBELL'SCJ12/680", unit: 'XBX' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ description: 'Pato FDiscs ST BrisaMar 36mL/38g 12 MX', unit: 'XBX-MCS' })).toMatchObject({ quantity: 3, status: 'review' });
  });
  it('count × size proves a case without a case word, but never under a pieces unit and never raises a doubt by itself', () => {
    expect(p({ description: 'BERTOLLI EV VT 12x0.500L MEX', unit: 'UV' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ description: 'BERTOLLI EV VT 12x0.500L MEX', unit: 'PZA' })).toMatchObject({ quantity: 3 }); // pieces unit: not converted
    expect(p({ description: 'DANETTE FLAN VAINILLA 200G (2X100G)' }, { purchaseUnit: 'Pieza', perPurchaseUnit: 1 })).toMatchObject({ quantity: 3, status: 'ok' });
  });
  it('Decasa Empaque: A/size, A/B/size (A or A × B), decimals; and a blank Unidad de compra with the same number', () => {
    expect(p({ description: 'DET LIQ AXION LIMON | Empaque 12/900', unit: 'CJS' })).toMatchObject({ quantity: 36, status: 'ok' });
    expect(p({ description: 'SUAV SUAVITEL | Empaque 4/4.8', unit: 'CJS' }, { perPurchaseUnit: 4 })).toMatchObject({ quantity: 12, status: 'ok' });
    expect(p({ description: 'TOC PALMOLIVE | Empaque 18/4/120', unit: 'CJS' }, { perPurchaseUnit: 18 })).toMatchObject({ quantity: 54, status: 'ok' });
    expect(p({ description: 'TALCO MENNEN AZUL | Empaque 4/6/200', unit: 'CJS' }, { perPurchaseUnit: 24 })).toMatchObject({ quantity: 72, status: 'ok' });
    expect(p({ description: 'TALCO MENNEN AZUL | Empaque 4/6/200', unit: 'CJS' }, { perPurchaseUnit: 12 })).toMatchObject({ quantity: 3, status: 'review' });
    expect(p({ description: 'PASTA ESTRELLA LA MODERNA 20/200 G', unit: 'CAJA' }, { purchaseUnit: '', perPurchaseUnit: 20 })).toMatchObject({ quantity: 60, status: 'ok' });
    expect(p({ description: 'PASTA ESTRELLA LA MODERNA', unit: 'CAJA' }, { purchaseUnit: '', perPurchaseUnit: 20 })).toMatchObject({ quantity: 3, status: 'review' });
  });
  it('a long number before a slash is not a case (Erma "Lotes: 31608636/12-nov.-2027")', () => {
    expect(p({ description: 'CORRUGADO MINI PIZZA PEPPERONI 108 PZ Lotes: 31608636/12-nov.-2027/6', unit: 'CAJA' }, { perPurchaseUnit: 1 })).toMatchObject({ quantity: 3, status: 'ok' });
  });
});

describe('a code one character off this supplier\'s own code (Grupo Ibarra dot-matrix, Dec 2)', () => {
  const items = [item({ id: 'nut', name: 'Crema de avellana Nutella 350g', supplier: 'Grupo Ibarra', supplierSku: '22060' }), item({ id: 'mix', name: 'Bokados Mix 85g', supplier: 'Grupo Ibarra', supplierSku: '22040' }),
    item({ id: 'x', name: 'Sal La Fina 1kg', supplier: 'Grupo Ibarra', supplierSku: '29687' }), item({ id: 'y', name: 'Atún en agua Tuny 75g', supplier: 'Grupo Ibarra', supplierSku: '41000' })];
  const r = (code: string, description: string) => row({ codes: [{ header: 'CLAVE', value: code }], description, quantities: ['2'], unit: 'CJA' });
  it('leads the suggestions when the description agrees, never as an exact match', () => {
    const [a, b] = match({ ...doc(['CANTIDAD'], [r('22050', 'CREMA DE AVELLANA NUTELLA 350 GR.'), r('29887', 'SAL LA FINA BOTE 1 KG.'), r('41000', 'ATUN EN AGUA TUNY POUCH 75 GR.')]), supplier: 'GRUPO IBARRA' }, items).proposals;
    expect(a).toMatchObject({ item: null, status: 'review', confident: false });
    expect(a.candidates[0].id).toBe('nut');
    expect(a.reasons.join(' ')).toContain('difiere en un carácter de 22060');
    expect(b.candidates[0].id).toBe('x');
  });
  it('is not suggested when the names disagree', () => {
    const [a] = match({ ...doc(['CANTIDAD'], [r('29688', 'TINTE NUTRISSE RUBIO AZHAR NO.121 PZ.'), r('41000', 'ATUN'), r('22060', 'NUTELLA')]), supplier: 'GRUPO IBARRA' }, items).proposals;
    expect(a.reasons.join(' ')).not.toContain('difiere en un carácter');
  });
});

describe('a repeated mark with extra words on some rows (Qualtia RK 234165, Dec 2)', () => {
  it('still counts as the page\'s tick; the row with the extra note stops on it', () => {
    const items = [item({ barcodes: ['7501057720253'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 })];
    const r = (note: string) => row({ codes: [{ header: 'CODIGO CLIENTE', value: '7501057720253' }], quantities: ['2'], mark: 'other', note });
    const ps = match(doc(['PIEZAS'], [r('purple scribble mark beside code'), r('purple scribble mark beside code'), r('purple scribble mark beside code; purple line through quantity area')]), items).proposals;
    expect(ps.map(x => x.status)).toEqual(['ok', 'ok', 'review']);
  });
});

describe('quantities slid against the products by a bad photo (Arca DNL 5698057675, MH Guadalupe Nov 30)', () => {
  // The rows as read: from row 2 on, each product got the next row's CAJAS / PIEZAS. TotalPiezas still adds up.
  const read: [string, string, string][] = [
    ['T CH AGUA MINERAL 600 ML NR PET 12', '1.000', '12'], ['T CH AGUA MINERAL 1.50 L NR PET 6', '3.000', '12'],
    ['CIEL AGUA PURIF 5.00 L NR PET 4', '3.000', '24'], ['COCA-COLA ZERO 2.50 L NR PET 8', '1.000', '3'],
    ['ADES FRUTAL MANZAN 946 ML NR TPK 3', '1.000', '3'], ['ADES SOYA NATURAL 946 ML NR TPK 3', '1.000', '6'],
    ['DEL VALLE MANGO 1.00 L NR PET 6', '1.000', '6'], ['DEL VALLE NC MANZ 1.00 L NR PET 6', '1.000', '8'],
    ['COCA-COLA 2.50 L NR PET 8', '2.000', '16'], ['COCA-COLA ZERO 1.75 L NR PET 8', '1.000', '4'],
    ['SCL LECHE FRESA 180 ML NR TPK 4', '3.000', '12'], ['SCL LECHE CHOCOLAT 180 ML NR TPK 4', '1.000', '6'],
    ['VITAMIN W ENERGY 500 ML NR PET 6', '1.000', '6'], ['CIEL 0% AZÚ LIMÓN 1.00 L NR PET 6', '1.000', '6'],
  ];
  const t = (rows: [string, string, string][]) => doc(['CAJAS', 'PIEZAS'], rows.map(([description, c, p]) => row({ description, quantities: [c, p], unit: 'CAJAS', mark: 'none' })));
  it('warns on the page and makes the slid rows unsure, in both modes, with the usual note', () => {
    for (const mode of ['captura', 'recepcion'] as const) {
      const r = match(t(read), catalog, new Map(), { mode });
      expect(r.warnings).toContain(SHIFT_WARNING);
      expect(r.proposals.map((p, i) => p.quantityOk ? null : i + 1).filter(Boolean)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(r.proposals[3].reasons).toContain('CAJAS 1 × 8 pz/caja = 8, pero PIEZAS dice 3');
      expect(r.proposals[0].reasons.join()).not.toMatch(/pz\/caja/);
    }
  });
  it('a normal Arca page, and one odd row, get no warning', () => {
    const right = read.map(([d], i) => { const n = +d.match(/(\d+)$/)![1], c = (i % 3) + 1; return [d, `${c}.000`, String(c * n)] as [string, string, string]; });
    expect(match(t(right), catalog).warnings).not.toContain(SHIFT_WARNING);
    right[4] = [right[4][0], '1.000', '5'];
    expect(match(t(right), catalog).warnings).not.toContain(SHIFT_WARNING);
  });
});

describe('"Clave prod." is a product code unless it holds a SAT code (CH Guadalupe, Dec 1)', () => {
  const row = (codes: { header: string; value: string }[]) => ({ codes, description: 'x', quantities: ['1'], unit: 'PZA', mark: 'none' } as unknown as TranscribedRow);
  it('keeps Tía Ofilia and Zumitam codes printed under "Clave prod."', () => {
    expect(rowCodes(row([{ header: 'Clave prod.', value: 'PT100CO04' }])).keys).toEqual(['PT100CO04']);
    expect(rowCodes(row([{ header: 'Clave prod.', value: '7503027758044' }])).barcodes).toContain('7503027758044');
  });
  it('still drops SAT codes, whatever they start with', () => {
    expect(rowCodes(row([{ header: 'Clave prod.', value: '10151500' }])).keys).toEqual([]);
    expect(rowCodes(row([{ header: 'ClaveProdServ', value: '10151500' }])).keys).toEqual([]);
    expect(rowCodes(row([{ header: 'Clave Producto/Servicio', value: '50171832' }])).keys).toEqual([]);
  });
});

describe('description suggestions for rows with no code (CH Guadalupe, Dec 1)', () => {
  const chik = [
    item({ id: 'ched', name: 'Queso cheddar rebanado Calii 250g', supplier: 'Quesos Chi-K' }),
    item({ id: 'chedp', name: 'Queso cheddar picante Calii 250g', supplier: 'Quesos Chi-K' }),
    item({ id: 'mozz', name: 'Perlas de queso mozzarella Calii 400gr', supplier: 'Quesos Chi-K' }),
    item({ id: 'bolsa', name: 'Bolsa mediana ecológica Servibolsa 20pz', supplier: 'Comercializadora Cantú' }),
    item({ id: 'tort', name: 'Tortillas de harina Calii 20pz', supplier: '2 Villas' }),
    item({ id: 'tortc', name: 'Tortillas de harina crudas Calii 20pz', supplier: '2 Villas' }),
    item({ id: 'cesar', name: 'Aderezo césar Clemente Jacques 237g', supplier: 'Sierra Madre' }),
    item({ id: 'cesar2', name: 'Aderezo césar Clemente Jacques 473g', supplier: 'Sierra Madre' }),
    item({ id: 'oli', name: 'Aceite de oliva extra virgen Oli 250ml', supplier: 'Otro', supplierSku: '213' }),
  ];
  const plain = (description: string) => row({ codes: [], description, quantities: ['1'], unit: 'PZ' });
  it('tolerates a one-letter slip and names the supplier by a short joined brand', () => {
    const r = match({ ...doc(['CANT'], [plain('QUESO MOZARELLA'), plain('QUESO CHEDDAR')]), supplier: 'LACTEOS Y DULCES REGIONALES CHI-K' }, chik);
    expect(r.supplier).toBe('Quesos Chi-K');
    expect(r.proposals[0].candidates[0].id).toBe('mozz');
    expect(r.proposals[1].candidates[0].id).toBe('ched'); // fewer words the invoice doesn't print
  });
  it('lets the descriptions outvote a surname in a person\'s legal name', () => {
    const r = match({ ...doc(['CANT'], [plain('Tortilla de harina Calii 20 pzs'), plain('Tortilla de harina crudas Calii 20pz')]), supplier: 'MARTHA MELISSA MIRANDA CANTU' }, chik);
    expect(r.supplier).toBe('2 Villas');
    expect(r.proposals.map(p => p.candidates[0].id)).toEqual(['tort', 'tortc']);
    expect(r.proposals.every(p => p.status === 'review' && !p.item)).toBe(true);
  });
  it('matches a size printed in another unit', () => {
    expect(match(doc(['CANT'], [plain('ADEREZO CESAR 237 ML')]), chik).proposals[0].candidates[0].id).toBe('cesar');
  });
  it('never takes another supplier\'s code on a size match alone (Qualtia tocino 250G vs Oli 250ml, code 213)', () => {
    const cat = [...chik, item({ id: 'toc', name: 'Tocino ahumado Kir 250g', supplier: 'Qualtia', barcodes: ['7501147512133'] }), item({ id: 'jam', name: 'Jamón de pavo Kir 250g', supplier: 'Qualtia', barcodes: ['7501147500000'] })];
    const r = match(doc(['CANT'], [row({ codes: [{ header: 'CODIGO CLIENTE', value: '7501147500000' }], description: 'JAMON PAVO KIR 250G', quantities: ['1'], unit: 'PQ' }), row({ codes: [{ header: 'CODIGO', value: '213' }, { header: 'CODIGO CLIENTE', value: '7501147512133' }], description: 'T TOCINO AHUMADO KIR 250G', quantities: ['1'], unit: 'PQ' })]), cat);
    expect(r.supplier).toBe('Qualtia');
    expect(r.proposals[1].item?.id).toBe('toc');
    expect(r.proposals[1].reasons.join(' ')).not.toMatch(/apunta a otro producto/);
  });
  it('remembers a pick by its description when the row has no code, as a suggestion only', () => {
    const rowA = plain('Tortilla de harina Calii 20 pzs');
    expect(mappingKeys(rowA)).toEqual([descriptionKey('Tortilla de harina Calii 20 pzs')]);
    expect(mappingKeys(row({ codes: [{ header: 'Clave', value: '50221300' }], description: 'Paquete de tortilla' }))).toEqual([descriptionKey('Paquete de tortilla')]);
    const t = { ...doc(['CANT'], [rowA, plain('Tortilla de harina crudas Calii 20pz')]), supplier: 'MARTHA MELISSA MIRANDA CANTU' };
    const maps = new Map([[`2 Villas|${descriptionKey('Tortilla de harina Calii 20 pzs')}`, 'tortc']]);
    const cap = match(t, chik, maps), rec = match(t, chik, maps, { mode: 'recepcion' });
    expect(cap.proposals[0].item?.id).toBe('tortc');
    expect(cap.proposals[0].status).toBe('review');
    expect(rec.proposals[0].item).toBeNull();
    expect(rec.proposals[0].candidates[0].id).toBe('tortc');
    // The same description twice on one invoice is never looked up.
    const twice = match({ ...t, rows: [rowA, rowA] }, chik, maps);
    expect(twice.proposals[0].item).toBeNull();
  });
});

describe('a quantity of 0 is never sure (D&D, CH Guadalupe Dec 9)', () => {
  // "Cant 40 | Cja 2 | Pza 0": the Pza column is the loose pieces left over, and reading it gave 44 rows of 0, all marked sure.
  const ac = item({ id: 'activia', name: 'Activia fresa 225g', supplier: 'Danone', supplierSku: '180174', purchaseUnit: 'Pieza', perPurchaseUnit: 1 });
  it('sends a 0 to review in both modes, but not a crossed-out row', () => {
    const t = doc(['PIEZAS'], [row({ codes: [{ header: 'Clave', value: '180174' }], quantities: ['0'], unit: 'PZA' })]);
    for (const mode of ['captura', 'recepcion'] as const) {
      const p = match(t, [ac], undefined, { mode }).proposals[0];
      expect(p).toMatchObject({ quantity: 0, quantityOk: false, status: 'review' });
      expect(p.reasons).toContain('la factura dice 0: confirma la cantidad');
    }
    const crossed = match(doc(['PIEZAS'], [row({ codes: [{ header: 'Clave', value: '180174' }], quantities: ['0'], mark: 'cross' })]), [ac]).proposals[0];
    expect(crossed.reasons).not.toContain('la factura dice 0: confirma la cantidad');
  });
  it('asks when another count on the row is bigger than the pieces taken, never when pieces is the biggest', () => {
    const code = [{ header: 'Clave', value: '180174' }];
    for (const mode of ['captura', 'recepcion'] as const) {
      // D&D "Cant 42 | Cja 2 | Pza 2": 2 cajas of 20 plus 2 loose; taking Pza would say 2.
      const p = match(doc(['Cant', 'Cja', 'Pza'], [row({ codes: code, quantities: ['42', '2', '2'], unit: 'PZA' })]), [ac], undefined, { mode }).proposals[0];
      expect(p).toMatchObject({ quantity: 2, quantityOk: false, status: 'review' });
      expect(p.reasons).toContain('la factura imprime Pza 2 y Cant 42: confirma la cantidad');
      // Sold loose (Kit Kat "Cant 3 | Cja 0 | Pza 3") and Peñafiel "CANTIDAD 1 | TOTAL PIEZAS 12" stay sure.
      for (const [cols, q] of [[['Cant', 'Cja', 'Pza'], ['3', '0', '3']], [['CANTIDAD', 'TOTAL PIEZAS'], ['1', '12']]] as const) {
        const ok = match(doc([...cols], [row({ codes: code, quantities: [...q] })]), [ac], undefined, { mode }).proposals[0];
        expect(ok.quantityOk).toBe(true);
      }
    }
  });
});

describe('a count in the description is a question, not a sure number (D&D Carlos V, CH Guadalupe Dec 9)', () => {
  // "DULCE CARLOS V SIN AZUCAR 10/17GR (8)", Cant 1 | Cja 0 | Pza 1: one box of 10 bars arrived (OC 10 Pz). D&D's clave
  // 07-0199 isn't SKU Proveedor (Masterview TLC308: 6901, Caja × 10), so the row had no product and the 1 went out sure.
  const cv = item({ id: 'tlc', name: 'Chocolate con leche sin azúcar Carlos V 17g', supplier: 'D&D', supplierSku: '6901', purchaseUnit: 'Caja', perPurchaseUnit: 10 });
  const marg = item({ id: 'kvv', name: 'Margarina con sal La Villita 90g', supplier: 'D&D', supplierSku: '82139', purchaseUnit: 'Pieza', perPurchaseUnit: 1 });
  const r = (code: string, description: string, q: string) => row({ codes: [{ header: 'Clave', value: code }], description, quantities: [q, '0', q], unit: 'PZA' });
  it('asks when the number is not a whole number of the printed cases, with no product or a matching caja', () => {
    for (const mode of ['captura', 'recepcion'] as const) {
      for (const code of ['07-0199', '6901']) {
        const p = match(doc(['Cant', 'Cja', 'Pza'], [r(code, 'DULCE CARLOS V SIN AZUCAR 10/17GR (8)', '1')]), [cv, marg], undefined, { mode }).proposals[0];
        expect(p).toMatchObject({ quantity: 1, quantityOk: false, status: 'review' });
        expect(p.reasons.join(' ')).toContain('¿1 piezas o 1 caja de 10 (= 10 pz)?');
      }
    }
  });
  it('keeps a whole number of cases, and a product Masterview counts by the piece', () => {
    for (const mode of ['captura', 'recepcion'] as const) {
      // Okko "Almendra 20/75g" 20 Pieza: already pieces.
      expect(match(doc(['Cant', 'Cja', 'Pza'], [r('07-0199', 'DULCE CARLOS V SIN AZUCAR 10/17GR (8)', '20')]), [cv], undefined, { mode }).proposals[0].quantityOk).toBe(true);
      // Sigma "MARGARINA 24/90G" PZA 2 = OC 2 Pz, Masterview Pieza × 1.
      expect(match(doc(['Cant', 'Cja', 'Pza'], [r('82139', 'MARGARINA 24/90G CON SAL LVI', '2')]), [marg], undefined, { mode }).proposals[0].quantityOk).toBe(true);
      // Count × size is one item.
      expect(match(doc(['Cant', 'Cja', 'Pza'], [r('82139', 'DANETTE FLAN VAINILLA 200G (2X100G)', '3')]), [marg], undefined, { mode }).proposals[0].quantityOk).toBe(true);
    }
  });
});

describe('a product picked in mh-recibo checks the quantity (recalcular, Dec 10)', () => {
  // The same D&D row without "10/17GR": nothing on the paper asks, only the picked product's Caja × 10 can.
  const cv = item({ id: 'tlc', sku: 'TLC308', name: 'Chocolate con leche sin azúcar Carlos V 17g', supplier: 'D&D', supplierSku: '6901', purchaseUnit: 'Caja', perPurchaseUnit: 10 });
  const flan = item({ id: 'flan', sku: 'FLN2', name: 'Flan Sigma 100g (2-pack)', supplier: 'D&D', supplierSku: 'F2', purchaseUnit: 'Pieza', perPurchaseUnit: 1 });
  const t = doc(['Cantidad'], [
    row({ codes: [{ header: 'Clave', value: '07-0199' }], description: 'DULCE CARLOS V SIN AZUCAR', quantities: ['1'], unit: null }),
    row({ codes: [{ header: 'Clave', value: '07-0500' }], description: 'FLAN SIGMA 100G', quantities: ['5'], unit: null }),
  ]);
  it('without a pick the number stays as printed; with it, Masterview asks and the record says how Retool counts', () => {
    const plainRead = match(t, [cv, flan], undefined, { mode: 'recepcion' });
    expect(plainRead.proposals[0]).toMatchObject({ item: null, quantity: null, quantityOk: false });
    const picked = match(t, [cv, flan], undefined, { mode: 'recepcion', picks: new Map([[0, cv], [1, flan]]) });
    expect(picked.proposals[0]).toMatchObject({ item: null, confident: false, quantity: 1, quantityOk: false, status: 'review' });
    expect(picked.proposals[0].reasons.join(' ')).toContain('¿1 piezas o 1 cajas (= 10 pz)? El catálogo compra por caja de 10');
    const rec = receptionRecord(t, picked, [cv, flan]).rows;
    expect(rec[0]).toMatchObject({ sku: null, confident: false, piezas: 1, quantityOk: false, retoolUnit: 'pieza' });
    expect(rec[1]).toMatchObject({ sku: null, confident: false, piezas: 5, packKind: 'pack', packSize: 2, retoolUnit: 'paquete' });
    // The saved record (no picks) is unchanged.
    expect(receptionRecord(t, plainRead, [cv, flan]).rows[0]).toMatchObject({ quantityOk: false, retoolUnit: null });
  });
  it('the D&D row as printed ("10/17GR", Pza 1) asks with the pick too', () => {
    const dd = doc(['Cant', 'Cja', 'Pza'], [row({ codes: [{ header: 'Clave', value: '07-0199' }], description: 'DULCE CARLOS V SIN AZUCAR 10/17GR (8)', quantities: ['1', '0', '1'], unit: 'PZA' })]);
    const p = match(dd, [cv], undefined, { mode: 'recepcion', picks: new Map([[0, cv]]) }).proposals[0];
    expect(p).toMatchObject({ quantity: 1, quantityOk: false });
    expect(p.reasons.join(' ')).toContain('(= 10 pz)?; el catálogo compra por caja de 10');
  });
});

describe('the supplier the receiver chose in mh-recibo is the supplier (Mr Tofu 7877, CH Guadalupe Dec 10)', () => {
  // Mr Tofu printed its own codes 575 and 434; T2S has them for two La Costeña items, won the code vote and made two
  // Beyond Meat rows "sure" as Elote and Salsa arriera. The receiver had chosen Mr Tofu and the header said MR.TOFU.
  const cat = [
    item({ id: 'elote', name: 'Elote dorado en granos La Costeña 220g', supplier: 'T2S', supplierSku: '575', purchaseUnit: 'Caja', perPurchaseUnit: 24 }),
    item({ id: 'salsa', name: 'Salsa arriera La Costeña 475g', supplier: 'T2S', supplierSku: '434', purchaseUnit: 'Caja', perPurchaseUnit: 12 }),
    item({ id: 'balls', name: 'Albóndigas veganas Beyond Meat 290g', supplier: 'Mr Tofu', supplierSku: '6434', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'brat', name: 'Salchicha vegana original Beyond Meat 400g', supplier: 'Mr Tofu', supplierSku: 'IIQ', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'mila', name: 'Milanesas de seitan veganas Soi-Yah! 500g', supplier: 'Mr Tofu', supplierSku: '672', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
  ];
  const c = (v: string) => [{ header: 'Producto', value: '50192702' }, { header: 'No Identificación', value: v }];
  const t: Transcription = { ...doc(['Cantidad'], [
    row({ codes: c('575'), description: 'BEYOND MEAT - BEYOND MEATBALLS', quantities: ['37'], unit: 'H87 - PIEZA' }),
    row({ codes: c('28'), description: 'COLPAC - DESHEBRADA', quantities: ['40'], unit: 'H87 - PIEZA' }),
    row({ codes: c('672'), description: 'COLPAC - MILANESA DE SEITAN', quantities: ['67'], unit: 'H87 - PIEZA' }),
    row({ codes: c('434'), description: 'BEYOND MEAT - BEYOND BRAT ORIGINAL SAUSAGE', quantities: ['30'], unit: 'H87 - PIEZA' }),
  ]), supplier: 'QWARE CONSULTING (MR.TOFU)' };

  it('without a choice, the code vote still decides (Invoice Reader on its own: unchanged)', () => {
    expect(match(t, cat, undefined, { mode: 'recepcion' }).supplier).toBe('T2S');
  });
  it('with the choice, never another supplier\'s product as sure; its own code is sure; the disagreement is asked', () => {
    for (const mode of ['captura', 'recepcion'] as const) {
      const r = match(t, cat, undefined, { mode, supplier: 'mr tofu' });
      expect(r.supplier).toBe('Mr Tofu');
      expect(r.proposals.map(p => p.item?.id ?? null)).toEqual([null, null, 'mila', null]);
      expect(r.proposals.map(p => p.confident)).toEqual([false, false, true, false]);
      expect(r.proposals[0].candidates[0]?.id).toBe('balls');
      expect(r.proposals[3].candidates[0]?.id).toBe('brat');
      expect(r.warnings).toContain('Elegiste Mr Tofu, pero 2 renglones tienen códigos de T2S en Masterview. Si la factura sí es de Mr Tofu, sigue con Mr Tofu; si no, revisa que sea la factura correcta.');
    }
  });
  it('mappings are looked up under the chosen supplier', () => {
    const r = match(t, cat, new Map([['Mr Tofu|28', 'mila']]), { mode: 'captura', supplier: 'Mr Tofu' });
    expect(r.proposals[1]).toMatchObject({ matchedBy: 'mapping', status: 'review' });
    expect(r.proposals[1].item?.id).toBe('mila');
  });
});

describe('mh-recibo supplier names that cover several Masterview suppliers', () => {
  const cat = [
    item({ id: 'arr', name: 'Hamburguesas de arrachera Bachoco 904g', supplier: 'Bacomsa Res', supplierSku: '101', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'pol', name: 'Pechuga de pollo Bachoco 1kg', supplier: 'Bacomsa Pollo', supplierSku: '201', purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'mar', name: 'Pingüinos Marinela 80g', supplier: 'Marinela', barcodes: ['7501000112345'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'mar2', name: 'Gansito Marinela 50g', supplier: 'Marinela', barcodes: ['7501000154321'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
    item({ id: 'pan', name: 'Pan blanco Bimbo 680g', supplier: 'Bimbo', barcodes: ['7501000100000'], purchaseUnit: 'Pieza', perPurchaseUnit: 1 }),
  ];
  it('"Bacomsa" is Bacomsa Res and Bacomsa Pollo: their codes stay sure', () => {
    const t = doc(['CANT'], [row({ codes: [{ header: 'Clave', value: '101' }], description: 'HAMBURGUESA ARRACHERA 904 GRS', quantities: ['12'] }), row({ codes: [{ header: 'Clave', value: '201' }], description: 'PECHUGA POLLO 1KG', quantities: ['3'] })]);
    const r = match(t, cat, undefined, { mode: 'recepcion', supplier: 'Bacomsa' });
    expect(r.proposals.map(p => [p.item?.id, p.confident])).toEqual([['arr', true], ['pol', true]]);
    expect(r.warnings.filter(w => w.startsWith('Elegiste'))).toEqual([]);
  });
  it('another supplier\'s barcodes that still find the product don\'t ask (Bimbo ticket with Marinela products)', () => {
    const t = doc(['PIEZAS'], [row({ codes: [{ header: 'EAN', value: '7501000112345' }], description: 'PINGUINOS', quantities: ['6'] }), row({ codes: [{ header: 'EAN', value: '7501000154321' }], description: 'GANSITO', quantities: ['4'] })]);
    const r = match(t, cat, undefined, { mode: 'recepcion', supplier: 'Bimbo' });
    expect(r.supplier).toBe('Bimbo');
    expect(r.proposals.every(p => p.confident)).toBe(true);
    expect(r.warnings.filter(w => w.startsWith('Elegiste'))).toEqual([]);
  });
});
