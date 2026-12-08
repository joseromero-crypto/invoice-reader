import {useState} from 'react';
import {Camera,Download,LoaderCircle,TriangleAlert} from 'lucide-react';
import {PHOTO_SHEET,PROBLEM_LABELS,photoTable,type PhotoGroup,type PhotoIssue,type PhotoProblem} from '../lean/photo';
import {download,XLSX} from './lib/download';
import {xlsx} from './lib/xlsx';
import {api} from './lib/supabase';
export type PhotoReportData={groups:PhotoGroup[];issues:PhotoIssue[];since:string;days:number};
const PROBLEMS=Object.keys(PROBLEM_LABELS) as PhotoProblem[];
const excel=(issues:PhotoIssue[])=>download(xlsx(photoTable(issues),PHOTO_SHEET) as Uint8Array<ArrayBuffer>,`fotos-con-problemas-${new Date().toISOString().slice(0,10)}.xlsx`,XLSX);
// Uploads whose photo stopped short, came out curled or couldn't be read, per hub and person, so the pattern shows.
export default function PhotoReport({load=()=>api('catalog',{action:'photos'})}:{load?:()=>Promise<PhotoReportData>}){
 const [report,setReport]=useState<PhotoReportData|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function run(){setBusy(true);setError('');try{setReport(await load());}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 const total=report?.groups.reduce((a,g)=>a+g.reads,0)??0,bad=report?.issues.length??0;
 return <div className="masterview-card">
  <div className="masterview-heading"><h2>Fotos con problemas</h2>{report&&bad>0&&<div className="unmatched-actions"><button className="text-button" onClick={()=>excel(report.issues)}><Download size={15}/> Descargar Excel</button></div>}</div>
  <p className="catalog-help">Lecturas donde no se ve el total que el proveedor siempre imprime, la foto salió chueca o doblada, el total no cuadra o no se pudo leer. Por hub y por persona.</p>
  {!report&&<button className="secondary" disabled={busy} onClick={run}>{busy?<LoaderCircle size={16} className="spin"/>:<Camera size={16}/>} {busy?'Revisando lecturas…':'Ver reporte'}</button>}
  {error&&<div className="catalog-errors" role="alert"><strong><TriangleAlert size={15}/> No se pudo generar el reporte.</strong><p>{error}</p></div>}
  {report&&<>
   <p className="catalog-help">{bad} de {total} lecturas con algún problema en los últimos {report.days} días.</p>
   {report.groups.length>0&&<div className="table-scroll"><table className="masterview-table"><thead><tr><th>Hub</th><th>Quién</th><th>Lecturas</th><th>Con problema</th>{PROBLEMS.map(p=><th key={p}>{PROBLEM_LABELS[p]}</th>)}</tr></thead>
    <tbody>{report.groups.map(g=><tr key={`${g.hub}|${g.who}`}><td>{g.hub}</td><td>{g.who}</td><td>{g.reads}</td><td><strong>{g.withProblems||''}</strong></td>{PROBLEMS.map(p=><td key={p}>{g.counts[p]||''}</td>)}</tr>)}</tbody></table></div>}
  </>}
 </div>;
}
