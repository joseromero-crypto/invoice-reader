import {z} from 'zod';
import {failure,HttpError} from '../../server/auth';
import {corsHeaders,elegir,fotosProblemas,listHub,photos,readSession,recalcular,sinCoincidencia,start,submit} from '../../server/recepcion';
import {limits} from '../../server/config';
// For mh-recibo (no user sign-in): start → PUT each photo to its signed URL → submit → poll read. See CLAUDE.md.
const sessionId=z.string().trim().min(10).max(200).regex(/^[a-z0-9-]+__[^\s]+$/);
const Input=z.discriminatedUnion('action',[
 z.object({action:z.literal('start'),sessionId,photoCount:z.number().int().min(1).max(8)}),
 z.object({action:z.literal('submit'),sessionId,documentId:z.string().uuid()}),
 z.object({action:z.literal('read'),sessionId}),
 z.object({action:z.literal('photos'),sessionId,readId:z.string().uuid()}),
 z.object({action:z.literal('sinCoincidencia')}),
 z.object({action:z.literal('fotosProblemas')}),
 z.object({action:z.literal('elegir'),sessionId,readId:z.string().uuid(),sourceRow:z.number().int().min(1).max(500),sku:z.string().trim().min(1).max(40)}),
 z.object({action:z.literal('recalcular'),sessionId,readId:z.string().uuid(),picks:z.array(z.object({sourceRow:z.number().int().min(1).max(500),sku:z.string().trim().min(1).max(40)})).min(1).max(500)}),
 z.object({action:z.literal('list'),hubSlug:z.string().trim().min(1).max(80),since:z.string().datetime({offset:true}).nullable().optional()})]);
export default async function handler(request:Request){
 const cors=corsHeaders(request.headers.get('origin'));
 if(!cors)return new Response(null,{status:403});
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 const answer=(r:Response)=>{for(const [k,v] of Object.entries(cors))r.headers.set(k,v);return r;};
 try{
  if(request.method!=='POST')throw new HttpError(405,'POST required');
  const parsed=Input.safeParse(await request.json().catch(()=>null));if(!parsed.success)throw new HttpError(400,'Invalid request');const b=parsed.data;
  if(b.action==='start'){if(b.photoCount>limits().maxPages)throw new HttpError(400,'Demasiadas fotos.');return answer(Response.json(await start(b.sessionId,b.photoCount)));}
  if(b.action==='submit')return answer(Response.json(await submit(request,b.sessionId,b.documentId),{status:202}));
  if(b.action==='photos')return answer(Response.json(await photos(b.sessionId,b.readId)));
  if(b.action==='read')return answer(Response.json(await readSession(b.sessionId)));
  if(b.action==='sinCoincidencia')return answer(Response.json(await sinCoincidencia()));
  if(b.action==='elegir')return answer(Response.json(await elegir(b.sessionId,b.readId,b.sourceRow,b.sku)));
  if(b.action==='recalcular')return answer(Response.json(await recalcular(b.sessionId,b.readId,b.picks)));
  if(b.action==='fotosProblemas')return answer(Response.json(await fotosProblemas()));
  return answer(Response.json(await listHub(b.hubSlug,b.since??null)));
 }catch(e){return answer(failure(e));}
}
