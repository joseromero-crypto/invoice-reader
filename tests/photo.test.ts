import {describe,expect,it} from 'vitest';
import {hasQuantityTotal,missingTotal,photoProblems,MISSING_TOTAL,type PhotoRead} from '../lean/photo';

const pz=(v:string)=>[{label:'PIEZAS EN VENTA',value:v}];
const bimboHistory=[pz('160'),pz('75'),pz('207'),pz('41'),pz('93'),[{label:'TOTAL',value:'$2,124.93'}].concat(pz('78'))];

describe('missing total', () => {
  it('only counts quantity totals, not money', () => {
    expect(hasQuantityTotal([{label:'TOTAL',value:'$2,124.93'}])).toBe(false);
    expect(hasQuantityTotal([{label:'TOTAL A PAGAR',value:'11092.42'}])).toBe(false);
    expect(hasQuantityTotal(pz('61'))).toBe(true);
    expect(hasQuantityTotal([{label:'RENGLONES',value:'10'}])).toBe(true);
    expect(hasQuantityTotal(null)).toBe(false);
  });
  it('warns when a supplier that almost always prints a total has none (Bimbo, Contry Nov 27)', () => {
    const w=missingTotal('Bimbo',[],bimboHistory);
    expect(w).toMatch(new RegExp(`^${MISSING_TOTAL}`));
    expect(w).toContain('"PIEZAS EN VENTA"');
    expect(w).toContain('vuelve a tomar la foto completa');
  });
  it('stays quiet with a total, too little history, or a supplier that rarely prints one', () => {
    expect(missingTotal('Bimbo',pz('16'),bimboHistory)).toBeNull();
    expect(missingTotal('Bimbo',[],bimboHistory.slice(0,4))).toBeNull();
    expect(missingTotal('Navarro',[],[pz('3'),[],[],[],[],[]])).toBeNull();
    expect(missingTotal(null,[],bimboHistory)).toBeNull();
  });
});

describe('fotos con problemas', () => {
  const read=(o:Partial<PhotoRead>):PhotoRead=>({at:'2026-12-04T10:00:00Z',hub:'MH Contry',who:'Líder Contry',supplier:'Bimbo',reference:null,status:'complete',error:null,warnings:[],totals:pz('50'),...o});
  it('counts each problem per hub and person, and leaves our own failures out', () => {
    const reads=[
      read({totals:[]}),                                                                     // no total
      read({warnings:['Las cantidades no cuadran con los productos: vuelve a tomar la foto derecha y plana']}),
      read({who:'Otro',warnings:['Total impreso "PIEZAS 10" no cuadra con la suma leída (12). Revisa renglón por renglón.']}),
      read({status:'failed',error:'No se pudo leer la factura: unparsable output (stop_reason max_tokens)',totals:null}),
      read({status:'failed',error:'No se pudo leer la factura: sin respuesta',totals:null,hub:'MH Cumbres'}),
      ...Array.from({length:6},()=>read({at:'2026-11-01T10:00:00Z'})),                        // history, before the window
    ];
    const r=photoProblems(reads,'2026-11-20T00:00:00Z');
    const contry=r.groups.find(g=>g.hub==='MH Contry'&&g.who==='Líder Contry')!;
    expect(contry).toMatchObject({reads:3,withProblems:2,counts:{sinTotal:1,chueca:1,noCuadra:0,noLeida:0}});
    expect(r.groups.find(g=>g.who==='Otro')!.counts.noCuadra).toBe(1);
    expect(r.groups.find(g=>g.hub==='MH Cumbres')!.counts.noLeida).toBe(1);
    expect(r.issues).toHaveLength(4);
  });
});
