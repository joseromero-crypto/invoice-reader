import {createHmac,createHash,timingSafeEqual} from 'node:crypto';
import {photoReport} from './photos';
import {PROBLEM_LABELS} from '../lean/photo.ts';
import type {SupabaseClient} from '@supabase/supabase-js';
import {match,pickKeys} from '../lean/match.ts';
import {RECEPTION_CONTRACT,receptionRows} from '../lean/reception.ts';
import type {Transcription} from '../lean/transcribe.ts';
import {adminClient,check,HttpError} from './auth';
import {limits} from './config';
import {catalog,cityItems,hubCity} from './workspace';
import {leanMappings} from './rematch';
import {unmatchedReport} from './unmatched';
import {unmatchedJson} from '../lean/unmatched.ts';

// mh-recibo (static page, anon key, no user sign-in) sends reception photos here and reads the result back.
// Reads made this way run as one service account (RECEPCION_ACTOR_ID: an admin member with no password anyone knows),
// so the worker's claim/finish functions and extraction_jobs.requested_by work unchanged.

export const MAX_READS_PER_SESSION=10;
const SESSION_HOURS=24,LIST_DAYS=7;

// mh-recibo's hub slug ↔ hubs.name: "MH San Nicolás" → "mh-san-nicolas". Its test hub is our "Pruebas de facturas".
export const hubSlug=(name:string)=>name==='Pruebas de facturas'?'test-hub':name.normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
export function hubForSlug<H extends {name:string}>(hubs:H[],slug:string):H|null{const found=hubs.filter(h=>hubSlug(h.name)===slug);return found.length===1?found[0]:null;}

export interface RecEvent {id:number;tipo:string;hub:string;ts:string;receptor:string|null;detalle:any}
// A session is real and current when: its id starts with a hub slug we know, it has an 'abrir' event from the last 24 h
// for that hub, and the last admin delete/reopen isn't a 'borrar' (a reopen after a delete brings it back).
// hours: how old the 'abrir' may be (24 for uploads; Infinity for photos: mh-recibo's comercial view opens any past invoice, Dec 4).
export function checkSession<H extends {name:string}>(sessionId:string,events:RecEvent[],hubs:H[],now=Date.now(),hours=SESSION_HOURS):{hub:H;receptor:string|null}{
 const slug=sessionId.split('__')[0]??'',hub=hubForSlug(hubs,slug);
 if(!hub)throw new HttpError(404,'Hub de mh-recibo desconocido.');
 const sorted=[...events].sort((a,b)=>a.id-b.id);
 const opened=sorted.filter(e=>e.tipo==='abrir'&&e.hub===slug).at(-1);
 if(!opened)throw new HttpError(404,'Recepción no encontrada.');
 if(now-new Date(opened.ts).getTime()>hours*3600e3)throw new HttpError(410,`La recepción tiene más de ${hours>48?Math.round(hours/24)+' días':hours+' horas'}.`);
 const admin=sorted.filter(e=>e.tipo==='admin'&&['borrar','reabrir'].includes(e.detalle?.accion)).at(-1);
 if(admin?.detalle?.accion==='borrar')throw new HttpError(410,'La recepción fue borrada.');
 return {hub,receptor:opened.receptor??null};
}

// CORS: only the origins in MH_RECIBO_ORIGIN (comma-separated). A request from any other origin, or with none, is refused.
export const allowedOrigins=(env=process.env.MH_RECIBO_ORIGIN)=>(env??'').split(',').map(s=>s.trim().replace(/\/$/,'')).filter(Boolean);
export function corsHeaders(origin:string|null,env=process.env.MH_RECIBO_ORIGIN):Record<string,string>|null{
 if(!origin||!allowedOrigins(env).includes(origin))return null;
 return {'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600',Vary:'Origin'};
}

// The dispatch to extract-background carries this instead of a user's JWT.
export const workerSignature=(jobId:string,key=process.env.SUPABASE_SECRET_KEY)=>{if(!key)throw new HttpError(503,'Supabase server configuration missing');return createHmac('sha256',key).update(`recepcion:${jobId}`).digest('hex');};
export function signedWorker(request:Request,jobId:string){
 const sig=request.headers.get('x-recepcion-signature');if(!sig)return false;
 const want=Buffer.from(workerSignature(jobId)),got=Buffer.from(sig);
 if(want.length!==got.length||!timingSafeEqual(want,got))throw new HttpError(401,'Invalid signature');
 return true;
}
export function recepcionActor(){const id=process.env.RECEPCION_ACTOR_ID;if(!id)throw new HttpError(503,'Falta RECEPCION_ACTOR_ID.');return id;}
async function actorOrg(db:SupabaseClient,actor:string){
 const m=check(await db.from('members').select('org_id,role').eq('user_id',actor))!;
 if(m.length!==1||m[0].role!=='admin')throw new HttpError(503,'RECEPCION_ACTOR_ID debe ser un admin de una sola organización.');
 return m[0].org_id as string;
}
async function sessionHub(db:SupabaseClient,orgId:string,sessionId:string,hours=SESSION_HOURS){
 const events=check(await db.from('rec_events').select('id,tipo,hub,ts,receptor,detalle').eq('session_id',sessionId).in('tipo',['abrir','admin']).order('id'))! as RecEvent[];
 const hubs=check(await db.from('hubs').select('id,name').eq('org_id',orgId).eq('active',true))!;
 return checkSession(sessionId,events,hubs,Date.now(),hours);
}
// The supplier the receiver chose when opening the reception in mh-recibo ('abrir' detalle.proveedor, Masterview's name).
// match() treats it as the invoice's supplier (MatchOptions.supplier). Null for reads not made from an mh-recibo session.
export async function chosenSupplier(db:SupabaseClient,sessionId:string|null|undefined):Promise<string|null>{
 if(!sessionId)return null;
 const e=check(await db.from('rec_events').select('detalle').eq('session_id',sessionId).eq('tipo','abrir').order('id',{ascending:false}).limit(1).maybeSingle()) as any;
 const p=e?.detalle?.proveedor;return typeof p==='string'&&p.trim()?p.trim():null;
}
const pagePath=(orgId:string,documentId:string,n:number)=>`${orgId}/${documentId}/page-${n}`;
const isPhoto=(b:Buffer)=>(b[0]===0xff&&b[1]===0xd8)||(b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47)||(b.subarray(0,4).toString('latin1')==='RIFF'&&b.subarray(8,12).toString('latin1')==='WEBP');

export async function start(sessionId:string,photoCount:number){
 const db=adminClient(),actor=recepcionActor(),orgId=await actorOrg(db,actor);
 const {hub}=await sessionHub(db,orgId,sessionId);
 // Abuse guard for an endpoint anyone can call: not a spend fence (a hub may legitimately re-read a few times).
 const {count,error}=await db.from('documents').select('id',{count:'exact',head:true}).eq('org_id',orgId).eq('external_ref',sessionId);if(error)throw error;
 if((count??0)>=MAX_READS_PER_SESSION)throw new HttpError(429,`Ya hay ${MAX_READS_PER_SESSION} lecturas en esta recepción.`);
 const session=check(await db.from('receiving_sessions').insert({org_id:orgId,hub_id:hub.id,created_by:actor}).select('id').single())!;
 const document=check(await db.from('documents').insert({org_id:orgId,session_id:session.id,purpose:'recepcion',external_ref:sessionId}).select('id').single())!;
 const uploads=[];
 for(let n=1;n<=photoCount;n++){const path=pagePath(orgId,document.id,n),u=check(await db.storage.from('invoices').createSignedUploadUrl(path))!;uploads.push({page:n,signedUrl:u.signedUrl,token:u.token,path});}
 return {documentId:document.id,uploads};
}

// Registers the uploaded photos (hash checked again by the worker) and dispatches the read the same way the app does.
export async function submit(request:Request,sessionId:string,documentId:string){
 const db=adminClient(),actor=recepcionActor(),orgId=await actorOrg(db,actor);
 const document=check(await db.from('documents').select('id,session_id').eq('org_id',orgId).eq('id',documentId).eq('external_ref',sessionId).eq('purpose','recepcion').maybeSingle());if(!document)throw new HttpError(404,'Lectura no encontrada.');
 let job=check(await db.from('extraction_jobs').select('*').eq('org_id',orgId).eq('document_id',documentId).maybeSingle());
 if(job&&job.status!=='failed'&&job.status!=='uncertain')return {status:job.status};
 if(!process.env.ANTHROPIC_API_KEY)throw new HttpError(503,'Anthropic configuration missing');
 const existing=check(await db.from('source_pages').select('page_number').eq('org_id',orgId).eq('document_id',documentId))!;
 if(!existing.length){
  for(let n=1;n<=limits().maxPages;n++){
   const got=await db.storage.from('invoices').download(pagePath(orgId,documentId,n));if(got.error||!got.data)break;
   if(got.data.size>limits().maxUploadBytes)throw new HttpError(400,'Foto demasiado grande.');
   const buffer=Buffer.from(await got.data.arrayBuffer());if(!isPhoto(buffer))throw new HttpError(400,'La foto no es JPG, PNG ni WebP.');
   check(await db.from('source_pages').insert({org_id:orgId,document_id:documentId,object_path:pagePath(orgId,documentId,n),content_hash:createHash('sha256').update(buffer).digest('hex'),page_number:n}));
  }
  const pages=check(await db.from('source_pages').select('id').eq('org_id',orgId).eq('document_id',documentId))!;if(!pages.length)throw new HttpError(400,'Sube al menos una foto.');
 }
 if(job)job=check(await db.from('extraction_jobs').update({status:'queued',error:null,requested_by:actor,created_at:new Date().toISOString()}).eq('org_id',orgId).eq('id',job.id).in('status',['failed','uncertain']).select().single())!;
 else{const created=await db.from('extraction_jobs').insert({org_id:orgId,document_id:documentId,requested_by:actor}).select().single();if(created.error?.code==='23505')return {status:'queued'};job=check(created)!;}
 const dispatched=await fetch(new URL('/.netlify/functions/extract-background',request.url),{method:'POST',headers:{'X-Recepcion-Signature':workerSignature(job.id),'Content-Type':'application/json'},body:JSON.stringify({jobId:job.id})});
 if(!dispatched.ok){check(await db.from('extraction_jobs').update({status:'failed',error:'Background dispatch failed'}).eq('org_id',orgId).eq('id',job.id).eq('status','queued'));throw new HttpError(503,'No se pudo iniciar la lectura.');}
 return {status:'queued'};
}

// Captura scans read before Nov 17 have no reception record: their rows are built here, like old reads.
// A read is rebuilt when it's done and has no rows or rows saved before matchKeys, packKind, photo or facturaImprime existed (free: saved
// transcription + current catalog). Not written back.
async function withMatchKeys(db:SupabaseClient,orgId:string,reads:any[]){
 const stale=reads.filter(r=>r.status==='done'&&(!r.rows.length||r.rows.some((row:any)=>!Array.isArray(row.matchKeys)||!('packKind' in row)||!('photo' in row)||!('facturaImprime' in row))));if(!stale.length)return reads;
 const jobs=check(await db.from('extraction_jobs').select('document_id,raw_result').eq('org_id',orgId).in('document_id',stale.map(r=>r.read_id)))!;
 const mappingsFor=new Map<string,any>();
 for(const read of stale){
  const t=jobs.find(j=>j.document_id===read.read_id)?.raw_result?.transcription as Transcription|undefined;if(!t)continue;
  const city=await hubCity(db,read.hub_id);
  if(!mappingsFor.has(String(city))){const raw=await catalog(db,city);mappingsFor.set(String(city),{items:cityItems(raw,city),mappings:await leanMappings(db,orgId,raw)});}
  const {items,mappings}=mappingsFor.get(String(city));
  read.rows=receptionRows(t,match(t,items,mappings,{mode:'recepcion',supplier:await chosenSupplier(db,read.external_ref)}),items);
 }
 return reads;
}

// The same shape public.reception_reads() returns, for a captura document (that function only returns recepcion ones).
export function captureRead(d:any,j:any,hub:{id:string;name:string;city:string|null},now=Date.now()){
 const dead=!!j&&((j.status==='processing'&&j.lease_until&&new Date(j.lease_until).getTime()<now)||(j.status==='queued'&&new Date(j.created_at).getTime()<now-120e3));
 const raw=j?.raw_result??{};
 return {read_id:d.id,contract_version:RECEPTION_CONTRACT,hub_id:hub.id,hub_name:hub.name,hub_city:hub.city,created_at:d.created_at,
  status:j?.status==='complete'?'done':j&&(['failed','uncertain'].includes(j.status)||dead)?'failed':'processing',
  error:j&&['failed','uncertain'].includes(j.status)?j.error:dead?'La lectura no terminó.':null,
  requested_by:j?.requested_by??null,
  supplier:raw.matchedSupplier||d.supplier||null,printed_supplier:raw.transcription?.supplier||null,
  reference:d.reference??null,invoice_date:d.invoice_date??null,totals_ok:typeof raw.totalsOk==='boolean'?raw.totalsOk:null,
  warnings:d.warnings??[],rows:(j?.status==='complete'?raw.reception?.rows:null)??[] as any[],external_ref:null,purpose:'captura'};
}

// "LALA · CWB-02783952 · 17 nov · 9:05 a. m. · José Romero" (Monterrey time), for mh-recibo's pick list.
const MTY='America/Monterrey';
export function readLabel(r:{supplier:string|null;printed_supplier:string|null;reference:string|null;created_at:string;scanned_by:string|null}){
 const at=new Date(r.created_at);
 const day=new Intl.DateTimeFormat('es-MX',{timeZone:MTY,day:'numeric',month:'short'}).format(at).replace('.','');
 const time=new Intl.DateTimeFormat('es-MX',{timeZone:MTY,hour:'numeric',minute:'2-digit'}).format(at);
 return [r.supplier||r.printed_supplier||'Proveedor sin identificar',r.reference||'Sin folio',day,time,r.scanned_by].filter(Boolean).join(' · ');
}
// Who scanned it: the Google account's name, else the email before the @. mh-recibo's own uploads say "MH Recibo".
export const personName=(u:any)=>{const n=String(u?.user_metadata?.full_name??u?.user_metadata?.name??'').trim();return n||(u?.email?String(u.email).split('@')[0]:null);};
async function withNames(db:SupabaseClient,reads:any[]){
 const actor=recepcionActor(),names=new Map<string,string|null>();
 for(const id of new Set(reads.map(r=>r.requested_by).filter(Boolean))){
  if(id===actor){names.set(id,'MH Recibo');continue;}
  const got=await db.auth.admin.getUserById(id);names.set(id,got.error?null:personName(got.data.user));
 }
 for(const r of reads){r.purpose??='recepcion';r.scanned_by=r.requested_by?names.get(r.requested_by)??null:null;r.label=readLabel(r);}
 return reads;
}

export async function readSession(sessionId:string){
 const db=adminClient(),orgId=await actorOrg(db,recepcionActor());
 const reads=check(await db.rpc('reception_reads',{p_external_ref:sessionId}))! as any[];
 return {reads:await withNames(db,await withMatchKeys(db,orgId,reads))};
}
// Reads scanned in Invoice Reader (no external_ref) for that hub, in either mode, so mh-recibo can offer one when none
// is linked. Newest first.
export async function listHub(slug:string,since:string|null){
 const db=adminClient(),orgId=await actorOrg(db,recepcionActor());
 const hub=hubForSlug(check(await db.from('hubs').select('id,name,city').eq('org_id',orgId).eq('active',true))!,slug);if(!hub)throw new HttpError(404,'Hub de mh-recibo desconocido.');
 const floor=Date.now()-LIST_DAYS*864e5,from=new Date(Math.max(floor,since?new Date(since).getTime():floor)).toISOString();
 const reception=(check(await db.rpc('reception_reads',{p_hub_id:hub.id,p_since:from}))! as any[]).filter(r=>!r.external_ref);
 const docs=check(await db.from('documents').select('id,created_at,supplier,reference,invoice_date,warnings,receiving_sessions!inner(hub_id)').eq('org_id',orgId).eq('purpose','captura').eq('receiving_sessions.hub_id',hub.id).gte('created_at',from).order('created_at',{ascending:false}).limit(200))! as any[];
 const jobs=docs.length?check(await db.from('extraction_jobs').select('document_id,status,error,requested_by,lease_until,created_at,raw_result').eq('org_id',orgId).in('document_id',docs.map(d=>d.id)))!:[];
 const captura=docs.map(d=>captureRead(d,jobs.find(j=>j.document_id===d.id),hub));
 const reads=[...reception,...captura].sort((a,b)=>b.created_at.localeCompare(a.created_at)||String(b.read_id).localeCompare(String(a.read_id)));
 return {reads:await withNames(db,await withMatchKeys(db,orgId,reads))};
}

// "Ver foto": short-lived links to a read's photos, for a real mh-recibo session of the same hub. The read must be that
// session's own or one not linked anywhere (the ones list offers). Links last 10 minutes; ask again to reopen. No age limit
// (Jose, 2026-12-04): the photos are kept anyway, and comercial reopens old invoices from mh-recibo's calendar.
export async function photos(sessionId:string,readId:string){
 const db=adminClient(),orgId=await actorOrg(db,recepcionActor());
 const {hub}=await sessionHub(db,orgId,sessionId,Infinity);
 const d=check(await db.from('documents').select('id,external_ref,receiving_sessions!inner(hub_id)').eq('org_id',orgId).eq('id',readId).maybeSingle()) as any;
 if(!d||d.receiving_sessions.hub_id!==hub.id||(d.external_ref&&d.external_ref!==sessionId))throw new HttpError(404,'Lectura no encontrada.');
 const pages=check(await db.from('source_pages').select('page_number,object_path').eq('org_id',orgId).eq('document_id',readId).order('page_number'))!;
 if(!pages.length)return {photos:[]};
 const signed=check(await db.storage.from('invoices').createSignedUrls(pages.map(p=>p.object_path),600))!;
 return {photos:pages.map((p,i)=>({page:p.page_number,url:signed[i]?.signedUrl??null})).filter(p=>p.url)};
}

// A receiver picked or corrected the product on an invoice line in mh-recibo: remember it like a pick in the review
// screen (supplier + the row's codes, else its description). Like every mapping it only pre-fills a suggestion on the
// next read (first candidate in recepción) and never makes a row sure. Same session/read checks as photos.
export async function elegir(sessionId:string,readId:string,sourceRow:number,sku:string){
 const db=adminClient(),actor=recepcionActor(),orgId=await actorOrg(db,actor);
 const {hub}=await sessionHub(db,orgId,sessionId,Infinity);
 const d=check(await db.from('documents').select('id,external_ref,receiving_sessions!inner(hub_id)').eq('org_id',orgId).eq('id',readId).maybeSingle()) as any;
 if(!d||d.receiving_sessions.hub_id!==hub.id||(d.external_ref&&d.external_ref!==sessionId))throw new HttpError(404,'Lectura no encontrada.');
 const job=check(await db.from('extraction_jobs').select('raw_result').eq('org_id',orgId).eq('document_id',readId).eq('status','complete').maybeSingle()) as any;
 const t=job?.raw_result?.transcription as Transcription|undefined;if(!t?.rows?.[sourceRow-1])throw new HttpError(404,'Renglón no encontrado.');
 const product=check(await db.from('mv_products').select('id').eq('sku',sku.trim().toUpperCase()).maybeSingle()) as any;if(!product)throw new HttpError(404,'SKU no encontrado en Masterview.');
 // The receiver's chosen supplier first: reads saved before Dec 10 may carry a wrong guess (Mr Tofu 7877 → T2S).
 const supplier=String((await chosenSupplier(db,d.external_ref))??job.raw_result.matchedSupplier??t.supplier??'').trim(),keys=supplier?pickKeys(t,sourceRow-1):[];
 const sure=(job.raw_result.reception?.rows??[]).find((r:any)=>r.sourceRow===sourceRow);
 if(!keys.length||(sure?.confident&&sure.sku===sku.trim().toUpperCase()))return {saved:false,keys:[]};
 check(await db.from('supplier_mappings').upsert(keys.map(k=>({org_id:orgId,supplier,supplier_sku:k,mv_product_id:product.id,confirmed_by:actor,confirmed_at:new Date().toISOString()})),{onConflict:'org_id,supplier,supplier_sku'}));
 return {saved:true,keys};
}

// A receiver tied invoice rows to products in mh-recibo (a pick, or a code that matched an OC line) on rows the read wasn't
// sure of: their quantity was worked out with no product, so nothing checked it against Masterview (D&D Carlos V Dec 9,
// "10/17GR" Pza 1 went out as a sure 1; Masterview TLC308 is Caja × 10, a box of 10 arrived). The read is matched again with
// those products pinned (MatchOptions.picks) and those rows come back in the record shape: piezas, quantityOk and notes now
// answer for the picked product. sku/confident stay as the codes say. A SKU Masterview doesn't have in any city gives an unsure
// quantity. Same session/read checks as photos. Free (saved transcription + current catalog), nothing written.
export async function recalcular(sessionId:string,readId:string,picks:{sourceRow:number;sku:string}[]){
 const db=adminClient(),orgId=await actorOrg(db,recepcionActor());
 const {hub}=await sessionHub(db,orgId,sessionId,Infinity);
 const d=check(await db.from('documents').select('id,external_ref,receiving_sessions!inner(hub_id)').eq('org_id',orgId).eq('id',readId).maybeSingle()) as any;
 if(!d||d.receiving_sessions.hub_id!==hub.id||(d.external_ref&&d.external_ref!==sessionId))throw new HttpError(404,'Lectura no encontrada.');
 const job=check(await db.from('extraction_jobs').select('raw_result').eq('org_id',orgId).eq('document_id',readId).eq('status','complete').maybeSingle()) as any;
 const t=job?.raw_result?.transcription as Transcription|undefined;if(!t?.rows?.length)throw new HttpError(404,'Lectura no encontrada.');
 const city=await hubCity(db,hub.id),raw=await catalog(db,city),items=cityItems(raw,city),mappings=await leanMappings(db,orgId,raw);
 const want=picks.filter(p=>p.sourceRow>=1&&p.sourceRow<=t.rows.length);
 const pinned=new Map<number,any>(),unknown=new Set<number>();
 for(const p of want){
  const sku=p.sku.trim().toUpperCase(),it=items.find(x=>x.sku===sku&&!x.otherCity)??items.find(x=>x.sku===sku);
  if(it)pinned.set(p.sourceRow-1,it);else unknown.add(p.sourceRow);
 }
 const result=match(t,items,mappings,{mode:'recepcion',supplier:await chosenSupplier(db,d.external_ref),picks:pinned});
 const rows=receptionRows(t,result,items).filter(r=>want.some(p=>p.sourceRow===r.sourceRow));
 for(const r of rows)if(unknown.has(r.sourceRow)){r.quantityOk=false;r.notes.push('el SKU elegido no está en Masterview: confirma la cantidad');}
 return {rows};
}

// «Sin coincidencia» for mh-recibo: the same rows as the Masterview screen's CSV download, read-only.
export async function sinCoincidencia(){
 const db=adminClient(),orgId=await actorOrg(db,recepcionActor()),report=await unmatchedReport(db,orgId);
 return {generado:new Date().toISOString(),rows:unmatchedJson(report.rows)};
}

// «Fotos con problemas» for mh-recibo's admin view (server/photos.ts), read-only, same shape as the old Masterview card.
export async function fotosProblemas(){
 const db=adminClient(),orgId=await actorOrg(db,recepcionActor()),report=await photoReport(db,orgId);
 return {generado:new Date().toISOString(),since:report.since,days:report.days,labels:PROBLEM_LABELS,groups:report.groups,issues:report.issues};
}
