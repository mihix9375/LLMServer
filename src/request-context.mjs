import {AsyncLocalStorage} from 'node:async_hooks';
import {appendFile,mkdir,writeFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
// Per-runAgent store {dir,log}: lets ModelClient leave a fingerprint of every POST in that agent's trace.jsonl and keep the exact body of a request that died, without threading a logger through every call.
export const requestContext=new AsyncLocalStorage();
export const FAILED_REQUEST_LIMIT=20,FAILED_REQUEST_MAX_BYTES=2*1024*1024,FAILED_REQUEST_KEEP_BYTES=1024*1024;
export const traceLogger=dir=>row=>appendFile(join(dir,'trace.jsonl'),JSON.stringify({...row,time:new Date().toISOString()})+'\n',{mode:0o600});
// Nested runs (worker delegation) log to their own trace but share the job's failed-requests folder and its cap.
export const withRequestContext=(dir,fn)=>requestContext.run({dir,log:traceLogger(dir),rootDir:requestContext.getStore()?.rootDir??dir},fn);
const quietLog=async(store,row)=>{try{await store.log(row);}catch{}};
export const bodyFingerprint=text=>({bytes:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex').slice(0,16)});
export async function noteRequest(path,text,requestStage){
 const store=requestContext.getStore();if(!store?.dir||typeof store.log!=='function')return null;
 const sent={store,path,text,requestStage,...bodyFingerprint(text)};
 await quietLog(store,{stage:'model:request',path,bytes:sent.bytes,sha256:sent.sha256,requestStage});
 return sent;
}
// The caller's own cancellation is not a failure; a timeout (AbortSignal.timeout) is.
const ownAbort=signal=>!!signal?.aborted&&signal.reason?.name!=='TimeoutError';
let lastStamp=0;
const stamp=()=>{lastStamp=Math.max(Date.now(),lastStamp+1);return new Date(lastStamp).toISOString().replaceAll(':','-');};
export const failedRequestBytes=text=>{
 const buffer=Buffer.from(text);if(buffer.length<=FAILED_REQUEST_MAX_BYTES)return buffer;
 const omitted=buffer.length-2*FAILED_REQUEST_KEEP_BYTES;
 return Buffer.concat([buffer.subarray(0,FAILED_REQUEST_KEEP_BYTES),Buffer.from(`\n[truncated: ${omitted} of ${buffer.length} bytes omitted; first ${FAILED_REQUEST_KEEP_BYTES} and last ${FAILED_REQUEST_KEEP_BYTES} bytes kept]\n`),buffer.subarray(buffer.length-FAILED_REQUEST_KEEP_BYTES)]);
};
export async function pruneFailedRequests(folder,keep=FAILED_REQUEST_LIMIT){
 const names=(await readdir(folder)).filter(name=>name.endsWith('.json')).sort();
 for(const name of names.slice(0,Math.max(0,names.length-keep)))await rm(join(folder,name),{force:true});
}
export async function noteRequestFailure(sent,details={}){
 const {error,status,signal}=details,failed='error' in details;
 if(!sent||failed&&ownAbort(signal))return;
 const {store,path,sha256,requestStage}=sent,row={stage:'model:request_failed',path,sha256,requestStage};
 if(status!==undefined)row.status=status;
 if(failed){row.error=String(error?.message??error);const cause=error?.cause?.code??error?.cause?.message;if(cause)row.cause=String(cause);}
 try{
  const folder=join(store.rootDir??store.dir,'failed-requests'),file=join(folder,`${stamp()}-${path.replace(/^\/+/,'').replace(/[^A-Za-z0-9._-]+/g,'-')||'request'}-${sha256}.json`);
  await mkdir(folder,{recursive:true});const same=(await readdir(folder)).find(name=>name.endsWith(`-${sha256}.json`));
  if(same)row.savedAs=join(folder,same);else{await writeFile(file,failedRequestBytes(sent.text),{mode:0o600});row.savedAs=file;await pruneFailedRequests(folder);}
 }catch(e){row.saveError=String(e?.message??e);}
 await quietLog(store,row);
}
