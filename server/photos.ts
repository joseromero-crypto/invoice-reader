import type {SupabaseClient} from '@supabase/supabase-js';
import {photoProblems,type PhotoRead} from '../lean/photo.ts';
import {check} from './auth';
import {personName,recepcionActor} from './recepcion';
import {inTurns,retried} from './workspace';
// «Fotos con problemas»: the last DAYS of uploads per hub and person. The newest READS reads give each supplier its history
// (does it usually print a total?), and only small JSON paths are read, never whole raw_results.
export const DAYS=30,READS=600;const PAGE=200;
export async function photoReport(db:SupabaseClient,orgId:string,now=Date.now()){
 const since=new Date(now-DAYS*86400000).toISOString();
 const pages=await inTurns(READS/PAGE,i=>retried(async()=>check(await db.from('extraction_jobs')
  .select('created_at,status,error,requested_by,supplier:raw_result->>matchedSupplier,printed:raw_result->>supplier,reference:raw_result->>reference,totals:raw_result->transcription->printedTotals,documents!inner(warnings,external_ref,receiving_sessions!inner(hubs!inner(name)))')
  .eq('org_id',orgId).in('status',['complete','failed']).order('created_at',{ascending:false}).range(i*PAGE,(i+1)*PAGE-1))??[]));
 const jobs=(pages.flat() as any[]).filter(j=>j.documents.receiving_sessions.hubs.name!=='Pruebas de facturas');
 // Who took the photo: mh-recibo uploads name the receptor who opened that reception; app uploads name the Google account.
 const sessions=[...new Set(jobs.filter(j=>j.created_at>=since).map(j=>j.documents.external_ref).filter(Boolean))] as string[];
 const receptor=new Map<string,string>();
 for(let i=0;i<sessions.length;i+=100){
  const events=check(await db.from('rec_events').select('session_id,receptor,ts').eq('tipo','abrir').in('session_id',sessions.slice(i,i+100)).order('ts'))??[];
  for(const e of events as any[])if(e.receptor&&!receptor.has(e.session_id))receptor.set(e.session_id,e.receptor);
 }
 const actor=process.env.RECEPCION_ACTOR_ID?recepcionActor():null,names=new Map<string,string|null>();
 for(const id of new Set(jobs.filter(j=>j.created_at>=since&&!j.documents.external_ref&&j.requested_by&&j.requested_by!==actor).map(j=>j.requested_by as string))){
  const got=await db.auth.admin.getUserById(id);names.set(id,got.error?null:personName(got.data.user));
 }
 const reads:PhotoRead[]=jobs.map(j=>({at:j.created_at,hub:j.documents.receiving_sessions.hubs.name,
  who:j.documents.external_ref?receptor.get(j.documents.external_ref)??'MH Recibo':names.get(j.requested_by)??null,
  supplier:j.supplier??j.printed??null,reference:j.reference??null,status:j.status,error:j.error??null,
  warnings:Array.isArray(j.documents.warnings)?j.documents.warnings.map(String):[],totals:Array.isArray(j.totals)?j.totals:null}));
 return {...photoProblems(reads,since),since,days:DAYS};
}
