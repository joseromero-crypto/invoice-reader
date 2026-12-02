// How well does a hub's city catalog answer that hub's invoices? Reads every invoice folder under --dir (one paid call each,
// ~$0.05, saved as read.json and reused after), plus every read already saved in the app for that hub (free), matches them
// all with the live armado-ch catalog and mappings exactly like server/extract.ts, and writes REPORT.md per row and per supplier.
//   set -a; . ./.env.local; set +a
//   node --import tsx scripts/hub-check.ts --hub "MH Zapopan" --dir private/invoices/zapopan
// Folder layout: <dir>/<invoice name>/*.jpg (pages in name order). A hand-typed transcription.json in a folder is used instead
// of a paid read (marked "a mano" in the report). --no-app skips the app's saved reads. --mode recepcion matches the way
// mh-recibo uses the read (printed codes and quantities only) and writes REPORT-recepcion.md, with the rows Masterview
// can't answer listed per supplier for commercial.
import {readFileSync,writeFileSync,existsSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {transcribe,type ReadResult} from '../lean/transcribe.ts';
import {prepareImage} from '../lean/image.ts';
import {match,rowCodes,type Proposal} from '../lean/match.ts';
import type {Transcription} from '../lean/transcribe.ts';
import {adminClient} from '../server/auth';
import {catalog,cityItems,hubCity} from '../server/workspace';
import {leanMappings} from '../server/rematch';

const arg=(k:string)=>{const i=process.argv.indexOf(`--${k}`);return i>0?process.argv[i+1]:undefined;};
const HUB=arg('hub')!,DIR=arg('dir')!,MODE=arg('mode')==='recepcion'?'recepcion':'captura';if(!HUB||!DIR)throw Error('--hub and --dir are required');
const db=adminClient();
const hub=(await db.from('hubs').select('id,org_id').eq('name',HUB).single()).data!;
const city=await hubCity(db,hub.id);

// Local folders: paid read once, then reused.
const invoices:{name:string,source:string,t:Transcription}[]=[];
const folders=readdirSync(DIR).filter(f=>statSync(join(DIR,f)).isDirectory()).sort();
const spendFile='private/lean-bench/spend.json',spend=JSON.parse(readFileSync(spendFile,'utf8'));
await Promise.all(folders.map(async f=>{
 const saved=join(DIR,f,'read.json'),failed=join(DIR,f,'read-failed.json'),typed=join(DIR,f,'transcription.json');let read:ReadResult;
 if(existsSync(typed)){invoices.push({name:f,source:'a mano',t:JSON.parse(readFileSync(typed,'utf8'))});return;}
 if(existsSync(saved))read=JSON.parse(readFileSync(saved,'utf8'));
 else if(existsSync(failed)){console.log(`${f}: failed before, not re-read (delete read-failed.json to retry)`);return;}
 else{
  const photos=readdirSync(join(DIR,f)).filter(p=>/\.(jpe?g|png|webp)$/i.test(p)).sort();
  read=await transcribe(process.env.ANTHROPIC_API_KEY!,process.env.ANTHROPIC_MODEL||'claude-sonnet-5-5',await Promise.all(photos.map(p=>prepareImage(readFileSync(join(DIR,f,p))))));
  writeFileSync(read.transcription?saved:failed,JSON.stringify(read,null,2));
  spend.totalUsd+=read.costUsd;spend.calls.push({run:'hub-check',invoice:`${HUB}/${f}`,model:process.env.ANTHROPIC_MODEL||'claude-sonnet-5-5',usd:read.costUsd,usage:read.usage,at:new Date().toISOString()});
  console.log(`read ${f}: $${read.costUsd.toFixed(4)}`);
 }
 if(read.transcription)invoices.push({name:f,source:'foto local',t:read.transcription});else console.log(`${f}: no transcription (${read.error})`);
}));
writeFileSync(spendFile,JSON.stringify(spend,null,2));

// Reads already saved in the app for this hub.
if(!process.argv.includes('--no-app')){
 const jobs=(await db.from('extraction_jobs').select('created_at,raw_result,documents!inner(receiving_sessions!inner(hub_id))').eq('documents.receiving_sessions.hub_id',hub.id).eq('status','complete').order('created_at')).data??[];
 for(const j of jobs as any[])if(j.raw_result?.transcription?.rows)invoices.push({name:`${j.raw_result.supplier??'?'} ${j.raw_result.reference??''}`.trim(),source:'app',t:j.raw_result.transcription});
}

const raw=await catalog(db,city),items=cityItems(raw,city),mappings=await leanMappings(db,hub.org_id,raw);
const local=items.filter(i=>!i.otherCity);
const out:string[]=[`# ${HUB} (${city}): catalog check`,'',`${new Date().toISOString().slice(0,10)} · ${invoices.length} invoices · catalog ${local.length} ${city} rows`,''];
const rec={invoices:0,rows:0,both:0,skuOnly:0,gaps:new Map<string,number>()};
const recSup=new Map<string,{rows:number,noCode:number,missing:number,codes:string[],other:number,qty:number,qWhy:Map<string,number>}>();
function tally(sup:string,p:Proposal){
 rec.rows++;const v=recSup.get(sup)??{rows:0,noCode:0,missing:0,codes:[] as string[],other:0,qty:0,qWhy:new Map()};recSup.set(sup,v);v.rows++;
 if(p.confident&&p.item){
  if(p.quantityOk)rec.both++;else{rec.skuOnly++;v.qty++;const w=(p.reasons.find(r=>/piezas|cajas|kg|paquete|cantidad|unidad/.test(r))??p.reasons[0]??'?').replace(/[\d.,]+/g,'N').replace(/\(.*$/,'').trim();v.qWhy.set(w,(v.qWhy.get(w)??0)+1);}
  return;
 }
 const g=p.gap??'Código contradice el código de barras';rec.gaps.set(g,(rec.gaps.get(g)??0)+1);
 if(p.gap==='Sin código en la factura')v.noCode++;else if(p.gap==='No está en Masterview'){v.missing++;const {keys,barcodes}=rowCodes(p.row);const k=new Set([...keys,...barcodes]);v.codes.push(...p.row.codes.filter(c=>k.has(c.value.toUpperCase().replace(/[^0-9A-Z]/g,'').replace(/^0+(?=\d+$)/,''))).map(c=>c.value.trim()));}else v.other++;
}
const bySupplier=new Map<string,{inv:number,rows:number,ok:number,review:number,picked:number,noCode:number,gaps:Map<string,number>}>();
for(const inv of invoices.sort((a,b)=>a.name.localeCompare(b.name))){
 const r=match(inv.t,items,mappings,{mode:MODE});
 rec.invoices++;
 const sup=r.supplier??`(sin proveedor en catálogo) ${inv.t.supplier??''}`;
 const s=bySupplier.get(sup)??{inv:0,rows:0,ok:0,review:0,picked:0,noCode:0,gaps:new Map()};bySupplier.set(sup,s);
 s.inv++;
 out.push(`## ${inv.name} (${inv.source})`,'',`Printed supplier: ${inv.t.supplier??'—'} → catalog supplier: **${r.supplier??'none'}** · totals ${r.totalsOk===null?'not printed':r.totalsOk?'ok':'MISMATCH'}${r.warnings.length?` · ${r.warnings.join('; ')}`:''}`,'');
 out.push('| # | Codes | Description | Qty | Status | Product | Gap / reasons |','|---|---|---|---|---|---|---|');
 r.proposals.forEach((p:Proposal,i)=>{
  tally(sup,p);
  s.rows++;if(p.status==='ok')s.ok++;else if(p.status==='review')s.review++;
  if(p.item)s.picked++;if(!p.row.codes.length)s.noCode++;
  if(p.gap)s.gaps.set(p.gap,(s.gaps.get(p.gap)??0)+1);
  const top=p.item?`${p.item.sku} ${p.item.name}`:p.candidates[0]?`(cand.) ${p.candidates[0].sku} ${p.candidates[0].name}`:'—';
  out.push(`| ${i+1} | ${p.row.codes.map(c=>`${c.header}:${c.value}`).join(' ')||'—'} | ${p.row.description} | ${p.quantity??'?'} | ${p.status} | ${top.replace(/\|/g,'/')} | ${[p.gap,...p.reasons].filter(Boolean).join('; ').replace(/\|/g,'/')} |`);
 });
 out.push('');
}
const summary=['## Per supplier','','| Supplier | Invoices | Rows | ok | review | product proposed | rows with no code | Gaps |','|---|---|---|---|---|---|---|---|',
 ...[...bySupplier].sort((a,b)=>b[1].rows-a[1].rows).map(([k,s])=>`| ${k} | ${s.inv} | ${s.rows} | ${s.ok} | ${s.review} | ${s.picked} | ${s.noCode} | ${[...s.gaps].map(([g,n])=>`${g} (${n})`).join('; ')} |`),''];
out.splice(4,0,...summary);
if(MODE==='recepcion'){
 const pct=(n:number)=>`${Math.round(100*n/rec.rows)}%`,top=[...rec.gaps].sort((a,b)=>b[1]-a[1]);
 const head=[`## Recepción: printed codes and quantities only`,'',`${rec.invoices} invoices · ${rec.rows} rows`,'',
  '| Row | Rows | Share |','|---|---|---|',
  `| SKU and piezas sure | ${rec.both} | ${pct(rec.both)} |`,`| SKU sure, piezas to confirm | ${rec.skuOnly} | ${pct(rec.skuOnly)} |`,
  ...top.map(([g,n])=>`| No SKU: ${g} | ${n} | ${pct(n)} |`),'',
  '### Rows Masterview can\'t answer, per supplier','','| Supplier | Rows | Sin código en la factura | Code not in Masterview (as printed) | Other |','|---|---|---|---|---|',
  ...[...recSup].sort((a,b)=>b[1].rows-a[1].rows).filter(([,v])=>v.noCode+v.missing+v.other).map(([k,v])=>`| ${k} | ${v.rows} | ${v.noCode||''} | ${v.missing?`${v.missing}: ${[...new Set(v.codes)].slice(0,8).join(', ')}${new Set(v.codes).size>8?'…':''}`:''} | ${v.other||''} |`),'',
  '### Piezas to confirm, per supplier','','| Supplier | Rows | Why |','|---|---|---|',
  ...[...recSup].filter(([,v])=>v.qty).sort((a,b)=>b[1].qty-a[1].qty).map(([k,v])=>`| ${k} | ${v.qty} | ${[...v.qWhy].sort((a,b)=>b[1]-a[1]).map(([w,n])=>`${w} (${n})`).join('; ')} |`),''];
 out.splice(4,0,...head);writeFileSync(join(DIR,'REPORT-recepcion.md'),out.join('\n'));console.log(head.join('\n'));
}else{writeFileSync(join(DIR,'REPORT.md'),out.join('\n'));console.log(summary.join('\n'));}
