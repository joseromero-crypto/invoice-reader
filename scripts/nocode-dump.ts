// The CH rows with no product code (gap "Sin código en la factura") and what match() suggests for them, plus the Monterrey
// catalog as a lookup file, for building and scoring a description answer key. Free: saved reads only.
//   node --import tsx scripts/nocode-dump.ts [--dir private/invoices/guadalupe/all] [--out private/nocode-key/suggestions.json]
import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {match} from '../lean/match.ts';
import {adminClient} from '../server/auth';
import {catalog,cityItems} from '../server/workspace';
import {leanMappings} from '../server/rematch';
const arg=(k:string,d:string)=>{const i=process.argv.indexOf(`--${k}`);return i>0?process.argv[i+1]:d;};
const DIR=arg('dir','private/invoices/guadalupe/all'),OUT=arg('out','private/nocode-key/suggestions.json');
const db=adminClient();const raw=await catalog(db,'Monterrey'),items=cityItems(raw,'Monterrey');
const hub=(await db.from('hubs').select('org_id').eq('name','CH Guadalupe').single()).data!;const mappings=await leanMappings(db,hub.org_id,raw);
const rows:any[]=[];
for(const f of readdirSync(DIR).sort()){const p=join(DIR,f,'read.json');if(!existsSync(p))continue;const t=JSON.parse(readFileSync(p,'utf8')).transcription;
 const r=match(t,items,mappings,{mode:'recepcion'});
 r.proposals.forEach((x:any,i:number)=>{if(x.gap!=='Sin código en la factura')return;
  rows.push({id:`${f}#${i+1}`,printed:t.supplier,supplier:r.supplier,desc:x.row.description,unit:x.row.unit,cands:x.candidates.slice(0,3).map((c:any)=>`${c.sku} ${c.name} (${c.score.toFixed(2)})`)});});}
writeFileSync(OUT,JSON.stringify(rows,null,1));
if(!existsSync('private/nocode-key/catalog.tsv'))writeFileSync('private/nocode-key/catalog.tsv',items.filter((i:any)=>!i.otherCity).map((i:any)=>`${i.sku}\t${i.supplier??''}\t${i.name}`).join('\n'));
console.log(rows.length,'rows');
