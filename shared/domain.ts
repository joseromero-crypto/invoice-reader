import { z } from 'zod';
import {PrintedReadingSchema} from './printed-reading.ts';
import {BasicReadingSchema} from './basic-reading.ts';
export const ProductSchema = z.object({id:z.string(),sku:z.string(),name:z.string(),nameColumn:z.string().optional(),supplier:z.string(),supplierSku:z.string().nullable(),barcode:z.string().nullable(),unit:z.string(),purchaseUnit:z.string().optional(),perPurchaseUnit:z.number().nullable().optional(),aliases:z.array(z.string()).optional(),otherCity:z.string().optional(),purchasingOff:z.boolean().optional(),raw:z.record(z.string(),z.unknown()).optional()});
export type Product = z.infer<typeof ProductSchema>;
export type Candidate = {product:Product; evidence:string[]; flags:string[]; score:number};
export const CorrectionsSchema=z.object({description:z.string().max(1000).optional(),supplierSku:z.string().max(100).nullable().optional(),barcode:z.string().max(100).nullable().optional()}).strict();
export type Corrections=z.infer<typeof CorrectionsSchema>;
export type Row = {id:string;revision?:number;sourceRow:number;sourcePage?:number;description:string;supplierSku:string|null;barcode:string|null;billedQuantity:number|null;billedUnit:string|null;price:string|null;amount:string|null;proposedQuantity:number|null;actualQuantity:number|null;confirmedQuantity:number|null;product:Product|null;candidates:Product[];evidence:string[];proposalEvidence?:string[];flags:string[];resolvedFlags:string[];conversion:string;confirmed:boolean;receptionMarked?:boolean;annotationAssociation?:{flags:string[];check:boolean;marks:string[]};quantityAlignment?:{flags:string[];cells:string[];evidence?:Record<string,unknown>};sourceDetails?:Record<string,unknown>;corrections?:Corrections;
 // Lean reader (lean/match.ts): proposal status, reasons in Spanish, printed quantity headers.
 status?:'ok'|'review'|'excluded';reasons?:string[];mappingSupplier?:string;columns?:string[];caseSize?:number;manual?:boolean};
export type Document = {id:string;scannedAt?:string;invoiceDate?:string|null;metadataRevision?:number;supplier:string;reference:string;image:string|null;images?:string[];pages:number;expectedPages:number|null;notices?:string[];warnings:string[];rows:Row[];printedTotal:string|null;jobStatus?:string;jobError?:string;purpose?:'captura'|'recepcion'};
export type Audit = {at:string;action:string;rowId:string|null;before:unknown;after:unknown};
export type Workspace = {documents:Document[];products:Product[];audit:Audit[];mode:'synthetic'|'private'|'live';sessionId?:string;hubId?:string;readOnly?:boolean;catalogExample?:boolean;catalogVersion?:string|null;catalogUnchanged?:boolean};
const nullableText=z.string().nullable();
// Normalized coordinates in the uploaded image after EXIF rotation. Keep marks
// independent of rows so a neighboring-row assignment can be checked in code.
const pointSchema=z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)});
// Reuse identical shapes so the SDK emits shared definitions rather than
// separate nullable branches for each evidence inventory. Domain semantics stay
// the same; this reduces the provider's compiled grammar, not source evidence.
const nullablePoint=pointSchema.nullable();
const nullableBaseline=z.object({start:pointSchema,end:pointSchema}).nullable();
const nullableQuantity=z.number().nonnegative().nullable();
const nullablePage=z.number().int().positive().nullable();
export const AnnotationEvidenceSchema=z.object({
 rows:z.array(z.object({sourceRow:z.number().int().positive(),sourcePage:z.number().int().positive(),inspection:z.enum(['complete','uncertain']),baseline:nullableBaseline})),
 marks:z.array(z.object({id:z.string().min(1),sourcePage:z.number().int().positive(),kind:z.enum(['check','cross','circle','same_quantity','changed_quantity','return','ambiguous','signature']),text:nullableText,quantity:nullableQuantity,position:nullablePoint,candidateRows:z.array(z.number().int().positive()),anchorSupplierSku:nullableText,association:z.enum(['certain','ambiguous'])}))
});
// Independently located printed cells; item baselines stop BEFORE the quantity
// column so an already selected number cannot define its own row geometry.
export const QuantityEvidenceSchema=z.object({
 rows:z.array(z.object({sourceRow:z.number().int().positive(),sourcePage:z.number().int().positive(),baseline:nullableBaseline})),
 cells:z.array(z.object({id:z.string().min(1),sourcePage:z.number().int().positive(),text:nullableText,value:nullableQuantity,position:nullablePoint,candidateRows:z.array(z.number().int().positive()),anchorSupplierSku:nullableText,association:z.enum(['certain','ambiguous'])}))
});
export const ExtractionSchema=z.object({readingMode:z.enum(['basic-v1','basic-v2']).optional(),basicReading:BasicReadingSchema.optional(),printedReading:PrintedReadingSchema.optional(),supplier:nullableText,reference:nullableText,date:z.string().date().nullable(),currency:nullableText,printedPage:nullablePage,printedPageCount:nullablePage,printedTotal:nullableText,warnings:z.array(z.string()),annotationEvidence:AnnotationEvidenceSchema.optional(),quantityEvidence:QuantityEvidenceSchema.optional(),rows:z.array(z.object({sourcePage:z.number().int().positive(),sourceRow:z.number().int().positive(),supplierSku:nullableText,barcode:nullableText,description:z.string().min(1),quantity:nullableQuantity,unit:nullableText,packContents:z.number().positive().nullable(),price:nullableText,discount:nullableText,tax:nullableText,amount:nullableText,rawText:z.string(),reception:z.object({kind:z.enum(['none','check','cross','circle','same_quantity','changed_quantity','return','ambiguous','signature']),text:nullableText,quantity:nullableQuantity}).optional(),fieldUncertainties:z.array(z.object({field:z.enum(['supplierSku','barcode','description','quantity']),reason:z.string().min(1)})).optional(),receptionMarked:z.boolean().optional(),flags:z.array(z.string())})).min(1)});
export function mainRows(d:Document){return d.rows.filter(r=>r.flags.length===0);}
export function pendingRows(d:Document){return d.rows.filter(r=>r.flags.length>0);}
export function pieces(rows:Row[]){return rows.reduce((sum,r)=>sum+(r.confirmedQuantity??r.proposedQuantity??0),0);}
export function confirmRow(row:Row,product:Product,quantity:number,identityChecked:boolean,corrections:Corrections={}):Row{
 if(!identityChecked||!Number.isInteger(quantity)||quantity<0)throw Error('Confirma la presentación y una cantidad entera válida.');
 return {...row,product,proposalEvidence:row.proposalEvidence??row.evidence,evidence:['Identidad y cantidad verificadas por receptor',...(product.id===row.product?.id&&Object.keys(corrections).length===0?row.evidence:[])],corrections:CorrectionsSchema.parse(corrections),actualQuantity:quantity,confirmedQuantity:quantity,confirmed:true,resolvedFlags:[...row.resolvedFlags,...row.flags],flags:[]};
}
const headers=['item_name','pieces','calii_sku','supplier_sku','barcode','evidence','calii_product_id','document_ref','source_row'];
export function csvCell(value:unknown){let s=String(value??'');if(/^[\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
export const needsSourceReview=(d:Document)=>d.rows.some(r=>['basic-v1','basic-v2'].includes(String(r.sourceDetails?.readingMode)));
export function exportCsv(documents:Document[],partial=false,sourceReviewed=false){
 if(documents.some(needsSourceReview)&&!sourceReviewed)throw Error('Revisa las fotos originales y la lista completa antes de exportar.');
 const excluded=documents.flatMap(d=>d.rows.filter(r=>!r.confirmed||r.flags.length).map(r=>`${d.reference} / ${r.sourceRow}`));
 const warnings=documents.flatMap(d=>d.warnings);
 if(!partial&&(excluded.length||warnings.length))throw Error('Hay filas sin confirmar o advertencias. Usa la exportación parcial explícita.');
 const rows=documents.flatMap(d=>d.rows.filter(r=>r.confirmed&&!r.flags.length&&r.product).map(r=>[r.product!.name,r.confirmedQuantity,r.product!.sku,r.corrections&&'supplierSku' in r.corrections?r.corrections.supplierSku:r.supplierSku,r.corrections&&'barcode' in r.corrections?r.corrections.barcode:r.barcode,r.evidence.join('; '),r.product!.id,d.reference,r.sourceRow]));
 if(!rows.length)throw Error('Confirma al menos una fila contra recepción física.');
 return {csv:'\uFEFF'+[headers.map(csvCell).join(','),...rows.map(r=>r.map(csvCell).join(','))].join('\r\n'),excluded,warnings};
}
export function cents(value:string){if(!/^-?\d+(\.\d{1,8})?$/.test(value))throw Error('Importe inválido');const negative=value.startsWith('-');const [a,b='']=value.replace('-','').split('.');const rounded=BigInt(a)*100n+BigInt(b.slice(0,2).padEnd(2,'0'))+(Number(b[2]??'0')>=5?1n:0n);return rounded*(negative?-1n:1n);}
export function formatCents(value:bigint){const n=value<0n?-value:value;return `${value<0n?'-':''}${n/100n}.${String(n%100n).padStart(2,'0')}`;}
export function taxCents(amount:bigint,basisPoints:bigint){return (amount*basisPoints+5000n)/10000n;}
export function convertQuantity(quantity:number|null,sourceUnit:string|null,catalogUnit:string,verifiedFactor?:number){
 if(quantity===null)return {quantity:null,flag:'Cantidad ilegible'};
 if(!Number.isFinite(quantity)||quantity<0)return {quantity:null,flag:'Cantidad inválida'};
 const pieceUnit=(value:string)=>['pieza','piezas','pza','pzas','pz'].includes(value.toLowerCase().replace(/[().\s]/g,''));
 const unit=(sourceUnit??'').trim().toLowerCase();
 if(['kg','g','l','ml'].includes(unit)&&unit!==catalogUnit)return {quantity:null,flag:'Requiere flujo de unidades de peso o volumen'};
 if(verifiedFactor&&verifiedFactor>0&&Number.isInteger(quantity*verifiedFactor))return {quantity:quantity*verifiedFactor,flag:null};
 if(unit===catalogUnit||(pieceUnit(unit)&&pieceUnit(catalogUnit)))return {quantity,flag:null};
 return {quantity:null,flag:'Conversión de empaque sin verificar'};
}
