import {withFix} from './tool-guide.mjs';
export const localEditTools=['local.create','local.replace','local.insert','local.delete_lines','local.replace_lines'];
export const workspaceEditTools=['workspace.write','workspace.replace','workspace.append'];
export const isFileEdit=tool=>workspaceEditTools.includes(tool)||tool==='local.write'||localEditTools.includes(tool);
export const editOperation=tool=>tool==='local.create'?'create':tool.startsWith('workspace.')?tool.slice('workspace.'.length):tool.slice('local.'.length);
// v63.7 F5 (COLLAB 10-31 16:50, 17:05, 17:15): a worker does not write the other side of its task's target (e0d00664 and ba3560ef: a
// target=workspace implement worker rewrote an old copy on the PC). Reading and running stay on both sides (a target=local verify reads the
// server's code to copy it; an investigate task runs `where g++` on the PC); a task without a target is not touched. A refusal, not a hidden
// tool, so the 8B reads why and what to do instead. Not marked refused: like ESCAPE_RUNAWAY it counts as a failed call, so a worker that keeps
// sending it meets the 3-failure breaker (a refused row is not counted, and a worker has no step limit). Desktop.Observe only looks, so it passes.
const sideText={workspace:'この担当の作業場所は鯖（workspace）です。PC のファイルの書き換えと PC の操作はしません。鯖の同じファイルを WorkspaceFile.Read と WorkspaceFile.Write で直してください。',
 local:'この担当の作業場所は PC（local）です。鯖のファイルは書き換えません。PC の同じファイルを LocalFile の道具で直してください。'};
const copyText={workspace:'PC に写すのが要るなら、',local:'鯖に写すのが要るなら、'};
const fetchText={workspace:'その事を finish の報告に書いてください（PC の担当か計画役が LocalFile.FetchFromServer で写します）。',local:'その事を finish の報告に書いてください（鯖の担当か計画役が WorkspaceFile.FetchFromPC で写します）。'};
// v64-1: a Fetch writes on its destination side (local.fetch the PC, workspace.fetch the server); when the job has the Fetch toward the
// task's side, the refusal names it instead of asking the planner (the planner had no way across either: COLLAB 11-02 03:12 §1).
export function targetSideRefusal(tool,target,{askPlanner=true,fetch=null}={}){
 const other=target==='workspace'?(tool==='local.write'||tool==='local.fetch'||localEditTools.includes(tool)||String(tool).startsWith('desktop.')&&tool!=='desktop.observe'):target==='local'?workspaceEditTools.includes(tool)||tool==='workspace.fetch':false;
 if(other&&fetch)return {error:sideText[target]+copyText[target]+fetchText[target],code:'TARGET_SIDE_REFUSED',executed:false,target};
 // Planner.Ask is offered to a worker only when the run has a planner to ask (not under plannerWorkPolicy legacy or in the measurement driver)
 return other?{error:sideText[target]+copyText[target]+(askPlanner?'Planner.Ask で計画役に頼んでください。':'その事を finish の報告に書いてください（achieved=false）。'),code:'TARGET_SIDE_REFUSED',executed:false,target}:null;
}
// Every tool result a model sees passes here, so this is where the fix for its error code is added (tool-guide.mjs errorFixes); the GUI activity row does not show it.
export function boundToolResult(result){
 const output=withFix(result);
 if(JSON.stringify(output).length<=12000)return output;
 for(const [length,count] of [[3000,20],[1500,10],[600,5],[200,2]]){
  const trim=value=>{
   if(typeof value==='string'&&value.length>length)return value.slice(0,Math.floor(length*0.7))+'\n[中略: 完全な結果は実行ログに保存済み]\n'+value.slice(-Math.floor(length*0.2));
   if(Array.isArray(value))return value.slice(0,count).map(trim);
   if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,trim(item)]));
   return value;
  };
  const bounded=trim(output);if(bounded&&typeof bounded==='object'&&!Array.isArray(bounded)){bounded.truncated=true;bounded.contextTruncated=true;}
  if(JSON.stringify(bounded).length<=12000)return bounded;
 }
 const essential={};for(const key of ['error','code','changed','executed','exitCode','revision','version','path','matchCount','readRequired','navigation','message'])if(output?.[key]!==undefined)essential[key]=typeof output[key]==='string'?output[key].slice(0,512):output[key];
 return {...essential,truncated:true,contextTruncated:true,preview:JSON.stringify(output).slice(0,2000)};
}
