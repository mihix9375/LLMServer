import {win32} from 'node:path';
import {evaluateChecks} from './options.mjs';
const namespace=tool=>tool?.startsWith('local.')?'local':tool?.startsWith('workspace.')?'workspace':undefined;
export function checkTarget(config,evidence={}){
 const explicit=config.checkTarget??config.delegatedContext?.task?.target;
 if(explicit!==undefined){if(!['local','workspace'].includes(explicit))throw Error('Invalid task target');return explicit;}
 // Old checkpoints did not declare a target. Infer only from actual operations,
 // never from a Windows path mentioned in model prose or from a connected PC.
 const targets=new Set([...(evidence.writtenFiles||[]),...(evidence.readFiles||[]),...(evidence.commands||[])].map(row=>namespace(row.tool)).filter(Boolean));
 if(targets.size>1)return 'ambiguous';
 return targets.values().next().value||'workspace';
}
export function createTaskChecks({config,workspace,root,evidence,revision,signal,log=async()=>{}}){
 let epoch,cache=new Map();
 return async({fresh=false}={})=>{
  const checks=config.checks||[];if(!checks.length)return [];
  const target=checkTarget(config,evidence());
  if(target==='ambiguous')return checks.map(check=>({...check,target,passed:false,error:'鯖とPCの両方を操作しています。task.targetで確認先を明記してください'}));
  if(target==='workspace')return (workspace.checks?await workspace.checks(root(),checks):evaluateChecks(await workspace.artifacts(root()),checks)).map(check=>({...check,target}));
  const next=revision();if(fresh||epoch!==next){cache.clear();epoch=next;}
  const results=[];
  for(const check of checks){
   signal?.throwIfAborted();
   if(check.type==='file_absent'){
    try{
     if(!config.desktopBroker||!config.desktopSession)throw Error('PC操作セッションがありません');
     const listing=await config.desktopBroker.perform(config.desktopSession,'local.list',{path:win32.dirname(check.path),includeHidden:true},signal);
     if(listing?.error)throw Error(listing.error);
     if(!Array.isArray(listing?.entries)||listing.truncated||listing.contextTruncated||listing.includeHidden!==true)throw Error('省略のない隠し項目を含むPC一覧が必要です');
     const name=win32.basename(check.path).toLowerCase(),present=listing.entries.some(entry=>typeof entry.name==='string'&&entry.name.toLowerCase()===name);
     results.push({...check,target,source:'local.list',passed:!present,checkedAt:new Date().toISOString()});
    }catch(error){signal?.throwIfAborted();results.push({...check,target,source:'local.list',passed:false,error:error.message});}
    continue;
   }
   if(!cache.has(check.path)){
    try{
     if(!config.desktopBroker||!config.desktopSession)throw Error('PC操作セッションがありません');
     const file=await config.desktopBroker.perform(config.desktopSession,'local.read',{path:check.path,pattern:''},signal);
     if(file?.error)throw Error(file.error);
     if(typeof file?.content!=='string')throw Error('PCファイルの内容が返りませんでした');
     cache.set(check.path,{content:file.content,checkedAt:new Date().toISOString()});
    }catch(error){signal?.throwIfAborted();cache.set(check.path,{error:error.message,checkedAt:new Date().toISOString()});}
   }
   const file=cache.get(check.path);
   if(check.type==='file_exists'&&file.error){
    try{
     const listing=await config.desktopBroker.perform(config.desktopSession,'local.list',{path:win32.dirname(check.path),includeHidden:true},signal);
     if(listing?.error||!Array.isArray(listing?.entries)||listing.contextTruncated||listing.includeHidden!==true)throw Error(listing?.error||'PC一覧のメタデータが不完全です');
     const name=win32.basename(check.path).toLowerCase(),entry=listing.entries.find(row=>typeof row.name==='string'&&row.name.toLowerCase()===name),passed=entry?.type==='file';
     results.push({...check,target,source:'local.list',passed,checkedAt:new Date().toISOString(),...(!passed?{error:entry?'通常ファイルではありません':listing.truncated?'PC一覧が省略され、対象の有無を確認できません':file.error}:{})});
    }catch(error){signal?.throwIfAborted();results.push({...check,target,source:'local.list',passed:false,error:file.error,metadataError:error.message});}
    continue;
   }
   const passed=!file.error&&(check.type==='file_exists'||check.type==='file_contains'&&file.content.includes(check.text));
   results.push({...check,target,source:'local.read',passed:!!passed,checkedAt:file.checkedAt,...(file.error?{error:file.error}:{})});
  }
  await log({stage:'acceptance:local',checks:results});return results;
 };
}
export function fileEvidenceKey(tool,path){return (namespace(tool)||tool)+'\n'+(namespace(tool)==='local'?win32.normalize(path).toLowerCase():path.replace(/^\/workspace\//,''));}
// workspace.write accepts '/workspace/x' (the sandbox mount) and the executor strips it; checks go through checkedPath, which rejects a leading '/'.
export function workspaceRelativePath(path){if(path==='/workspace'||path==='/workspace/')return '.';if(typeof path==='string'&&path.startsWith('/workspace/'))return path.slice('/workspace/'.length);return path;}
export async function checkWrittenFiles({files,config,workspace,root,signal}){
 const results=[];
 // H5: a written path that is the folder of another written file is not checked as a file (v41: workspace.write "src" then src/x.mjs, 15 false failures); the child's own check covers it.
 const key=file=>namespace(file.tool)+'\n'+String(file.path).replace(/\\/g,'/').replace(/^\/workspace\//,'').replace(/\/+$/,'');
 const folders=new Set(files.flatMap(file=>{const parts=key(file).split('/');return parts.slice(1).map((_,i)=>parts.slice(0,i+1).join('/'));}));
 for(const file of files){
  if(file.expectedAbsent!==true&&folders.has(key(file)))continue;
  const target=namespace(file.tool),absent=file.expectedAbsent===true;
  const checked=await createTaskChecks({config:{...config,checkTarget:target,checks:[{type:absent?'file_absent':'file_exists',path:target==='workspace'?workspaceRelativePath(file.path):file.path,text:''}]},workspace,root,evidence:()=>({writtenFiles:[file]}),revision:()=>0,signal})({fresh:true});
  results.push({...checked[0],type:absent?'written_file_absent':'written_file_exists'});
 }
 return results;
}
// Only the harness's own path validation makes a harness-generated written-file check unrepairable by the worker;
// a missing file, ENOTDIR, a symlink in the way etc. stay in the worker's repair loop.
const harnessPathError=/^(Use a relative workspace path without traversal|Path escapes workspace|Specify a filename|Invalid workspace ID|Workspace must not be a symlink|Workspace root must not contain symlinks)$/;
export const unverifiableWrittenCheck=check=>!!check&&['written_file_exists','written_file_absent'].includes(check.type)&&check.passed===false&&check.target==='workspace'&&typeof check.error==='string'&&harnessPathError.test(check.error.trim());
export function unverifiedFilesNote(checks){
 const failed=checks.filter(check=>!check.passed);if(!failed.length||!failed.every(unverifiableWrittenCheck))return '';
 return '\n\n注記: ハーネスが書き込み済みファイルの存在を確認できませんでした（'+[...new Set(failed.map(check=>check.error.trim()))].join(' / ').slice(0,300)+'）。ファイル自体は作成済みの可能性があります。担当では修正できないため、計画担当が判断してください。';
}
export function knownFileAsDirectory(action,evidence,environment){
 if(action.tool!=='local.run'||!action.path||action.path==='.')return false;
 const normalize=path=>win32.resolve(environment?.workspaceRoot||'C:\\',path).toLowerCase();
 const target=normalize(action.path);
 return [...(evidence.writtenFiles||[]),...(evidence.readFiles||[])].some(row=>namespace(row.tool)==='local'&&typeof row.path==='string'&&normalize(row.path)===target);
}
