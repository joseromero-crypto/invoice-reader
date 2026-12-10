import {createHash} from 'node:crypto';
import {transcribe,type ImageInput,type ReadResult} from '../lean/transcribe.ts';
import {prepareImage} from '../lean/image.ts';
import {match} from '../lean/match.ts';
import {leanRows,isoDate} from './lean-rows.ts';
import {receptionRecord} from '../lean/reception.ts';
import {HISTORY,hasQuantityTotal,missingTotal} from '../lean/photo.ts';
import {asProducts,catalog,cityItems,hubCity} from './workspace';
import {leanMappings} from './rematch';
import {requireHub} from './hubs';
import {limits} from './config';
import {adminClient,authorize,check,HttpError} from './auth';
import {chosenSupplier,recepcionActor,signedWorker} from './recepcion';
// Failures the receiver can't fix by retrying: no credit on the Anthropic account, or a bad/revoked key.
export const NO_CREDIT='Error de lectura, favor de capturar directo en Retool y contactar a José para cargar créditos a la aplicación.';
export function readFailure(error:string|null){
 if(/credit balance|purchase credits|billing/i.test(error??'')||/^HTTP 40[123]\b/.test(error??''))return NO_CREDIT;
 if(/^HTTP (429|5\d\d)\b/.test(error??''))return 'El servicio de lectura está saturado. Reintenta en unos minutos o captura directo en Retool.';
 return `No se pudo leer la factura: ${error??'sin respuesta'}`.slice(0,300);
}
// A database error is no use to a receiver, and the photo was fine: say what to do.
export const SERVER_BUSY='El servidor está ocupado y no terminó la lectura. Reintenta en un momento o captura directo en Retool.';
export const workerFailure=(e:unknown)=>!(e instanceof HttpError)?'No se pudo leer la factura. Reintenta o agrega los renglones a mano.':/statement timeout|upstream request timeout/i.test(e.message)?SERVER_BUSY:e.message;
const isImage=(b:Buffer)=>(b[0]===0xff&&b[1]===0xd8)||(b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47)||(b.subarray(0,4).toString('latin1')==='RIFF'&&b.subarray(8,12).toString('latin1')==='WEBP');
// A read sent by mh-recibo (server/recepcion.ts) carries a signature instead of a user's JWT and runs as its service account.
async function worker(request:Request,jobId:string){
 if(!signedWorker(request,jobId))return authorize(request);
 const db=adminClient(),userId=recepcionActor(),job=check(await db.from('extraction_jobs').select('org_id').eq('id',jobId).maybeSingle());if(!job)throw new HttpError(404,'Job not found');
 return {db,orgId:job.org_id as string,userId};
}
// Lean reader: photos → one transcription call (lean/transcribe.ts) → deterministic catalog match (lean/match.ts).
export async function extractJob(request:Request,jobId:string){
 const {db,orgId,userId}=await worker(request,jobId);
 const job=check(await db.from('extraction_jobs').select('*').eq('id',jobId).eq('org_id',orgId).maybeSingle());if(!job||job.requested_by!==userId)throw new HttpError(404,'Job not found');
 const document=check(await db.from('documents').select('*').eq('id',job.document_id).eq('org_id',orgId).single())!;
 const receiving=check(await db.from('receiving_sessions').select('hub_id').eq('org_id',orgId).eq('id',document.session_id).single())!;
 await requireHub(db,orgId,userId,receiving.hub_id);
 const pages=check(await db.from('source_pages').select('*').eq('document_id',document.id).eq('org_id',orgId).order('page_number'))!;
 const apiKey=process.env.ANTHROPIC_API_KEY,model=process.env.ANTHROPIC_MODEL||'claude-sonnet-5-5';if(!apiKey)throw new HttpError(503,'Anthropic configuration missing');
 // The lease (claim token + expiry) keeps one job from being processed twice.
 const claimed:any=check(await db.rpc('claim_extraction',{p_job:job.id,p_actor:userId,p_limit:null}));if(!claimed)return;
 const started=Date.now();let read:ReadResult|undefined;
 const fail=(error:string)=>db.from('extraction_jobs').update({status:'failed',error,model,...(read?{raw_result:{transcription:read.transcription},usage:read.usage,estimated_cost_usd:read.costUsd}:{}),duration_ms:Date.now()-started,lease_until:null,updated_at:new Date().toISOString()}).eq('org_id',orgId).eq('id',job.id).eq('status','processing').eq('claim_token',claimed.claim_token);
 try{
 if(!pages.length||pages.length>limits().maxPages)throw new HttpError(400,'Número de fotos inválido.');
 const images:ImageInput[]=[];
 for(const page of pages){
  if(!page.object_path.startsWith(`${orgId}/${document.id}/`))throw new HttpError(400,'Foto de otra organización.');
  const blob=check(await db.storage.from('invoices').download(page.object_path))!;if(blob.size>limits().maxUploadBytes)throw new HttpError(400,'Foto demasiado grande.');
  const buffer=Buffer.from(await blob.arrayBuffer());if(!isImage(buffer))throw new HttpError(400,'La foto no es JPG, PNG ni WebP.');
  if(createHash('sha256').update(buffer).digest('hex')!==page.content_hash)throw new HttpError(400,'La foto no coincide con la registrada.');
  images.push(await prepareImage(buffer));
 }
 // The catalog loads while the model reads, so it adds no wait; a failure is reported once the read is saved.
 const loading=hubCity(db,receiving.hub_id).then(async city=>({city,rawProducts:await catalog(db,city)}));loading.catch(()=>{});
 read=await transcribe(apiKey,model,images);
 const t=read.transcription;if(!t||!Array.isArray(t.rows))throw new HttpError(502,readFailure(read.error));
 const {city,rawProducts}=await loading,products=asProducts(rawProducts,city);
 // Reception reads (documents.purpose) use printed numbers only and give a product only when sure of it; mh-recibo reads raw.reception.
 const purpose=document.purpose==='recepcion'?'recepcion':'captura';
 // A read sent from mh-recibo: the supplier the receiver chose is the invoice's supplier (never a guess from one code).
 const chosen=await chosenSupplier(db,document.external_ref);
 const items=cityItems(rawProducts,city),mappings=await leanMappings(db,orgId,rawProducts),result=match(t,items,mappings,{mode:purpose,supplier:chosen});
 // Every read saves the reception record (captura ones too, matched again in reception mode, free) so mh-recibo can offer it.
 const reception=receptionRecord(t,purpose==='recepcion'?result:match(t,items,mappings,{mode:'recepcion',supplier:chosen}),items);
 const supplier=result.supplier??t.supplier,reference=t.documentRef,warnings=[...result.warnings];
 if(read.error)warnings.push(`Lectura incompleta (${read.error}). Revisa que estén todos los renglones.`);
 // No quantity total from a supplier that almost always prints one: the photo likely stops before the end (lean/photo.ts).
 if(result.supplier&&!hasQuantityTotal(t.printedTotals)){
  const history=check(await db.from('extraction_jobs').select('totals:raw_result->transcription->printedTotals').eq('org_id',orgId).eq('status','complete').eq('raw_result->>matchedSupplier',result.supplier).neq('id',job.id).order('created_at',{ascending:false}).limit(HISTORY))??[];
  const missing=missingTotal(result.supplier,t.printedTotals,(Array.isArray(history)?history:[]).map((h:any)=>h.totals));if(missing)warnings.push(missing);
 }
 // A reception read of the same invoice isn't a captured one: duplicates are only looked for among captura reads.
 if(reference&&supplier&&purpose==='captura'){const duplicates=check(await db.from('documents').select('id,receiving_sessions!inner(hub_id)').eq('org_id',orgId).eq('receiving_sessions.hub_id',receiving.hub_id).eq('purpose','captura').eq('supplier',supplier).eq('reference',reference).neq('id',document.id))!;if(duplicates.length)warnings.push('Posible factura duplicada: proveedor y referencia ya registrados en este hub.');}
 // finish_extraction copies supplier/reference/date/warnings from p_raw onto the document.
 const raw={supplier,reference,date:isoDate(t.date),printedTotal:null,printedPageCount:null,warnings,matchedSupplier:result.supplier,totalsOk:result.totalsOk,transcription:t,purpose,reception};
 check(await db.rpc('finish_extraction',{p_job:job.id,p_actor:userId,p_raw:raw,p_rows:leanRows(t,result,products),p_usage:{...read.usage,stopReason:read.stopReason,seconds:read.seconds},p_model:model,p_duration:Date.now()-started,p_cost:read.costUsd,p_token:claimed.claim_token}));
 check(await db.from('extraction_jobs').update({prompt_version:'lean-v2'}).eq('org_id',orgId).eq('id',job.id));
 }catch(e){await fail(workerFailure(e));throw e;}
}
