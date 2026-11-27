// Public action summaries and tool output, never the model's private reasoning.
import {isFileEdit,editOperation} from './local-tools.mjs';
const clipped=(value,max)=>String(value??'').slice(0,max);
export function actionActivity(step,input,output) {
  const compatibleEdit=isFileEdit(input.tool)&&input.tool.startsWith('local.')&&input.tool!=='local.write';
  const activity={step,tool:clipped(input.tool==='worker.resume'?'worker.delegate':compatibleEdit?'local.write':input.tool,40),...(input.tool==='worker.resume'||compatibleEdit?{operation:input.tool}:{}),reason:clipped(input.reason,500),thoughtSummary:clipped(input.thoughtSummary,1200),path:clipped(input.path,160),command:clipped(input.command??(Array.isArray(input.cases)?input.cases.map(item=>item?.command).join(' ; '):undefined),4000),status:'running',startedAt:new Date().toISOString()};
  if(isFileEdit(input.tool)){activity.editOperation=input.tool.endsWith('.write')?'write':editOperation(input.tool);if(input.startLine)activity.editRange={startLine:input.startLine,deleteCount:input.deleteCount};if(input.line)activity.editRange={line:input.line,position:input.position};}
  if(['web.search','local.search','text.classify','worker.delegate','worker.resume','user.ask','planner.ask','planner.exception'].includes(input.tool))activity.query=clipped(input.query||input.text||(input.tool==='planner.exception'?input.toolName+' · '+input.purpose:input.tasks?.map(t=>t.title).join(' → ')),500);
  if(input.tool==='local.fetch'||input.tool==='workspace.fetch')activity.query=clipped(input.path+' → '+(input.to||'(同じ名前)')+(input.overwrite?' · overwrite':''),500);
  if(output!==undefined)Object.assign(activity,actionResult(output));
  return activity;
}
export function actionResult(output) {
  return {...(output?.kind==='user-pc'?{pcEnvironment:{computerName:output.computerName,workspaceRoot:output.workspaceRoot,platform:output.platform,connected:output.connected}}:{}),status:output?.error || (typeof output?.exitCode==='number' && output.exitCode!==0) || output?.pass===false?'failed':'completed',...(Array.isArray(output?.cases)&&typeof output?.passed==='number'?{expect:{passed:output.passed,failed:output.failed,notRun:output.notRun}}:{}),finishedAt:new Date().toISOString(),
    ...(output?.error?{error:clipped(output.error,2000)}:{}),
    ...(output?.warning?{warning:clipped(output.warning,2000)}:{}),
    ...(output?.reused?{reused:true,executed:false}:{}),
    ...(output?.message?{message:clipped((({create:'新規作成',replace:'文字列置換',append:'追記',insert:'行挿入',delete_lines:'行削除',replace_lines:'行範囲置換'})[output.operation]??'')+(output.operation?' · ':'')+output.message,1000)}:{}),
    ...(output?.startedAt?{executionStartedAt:output.startedAt}:{}),
    ...(output?.finishedAt?{executionFinishedAt:output.finishedAt}:{}),
    ...(output?.circuitBreaker?{circuitBreaker:output.circuitBreaker}:{}),
    ...(typeof output?.exitCode==='number'?{exitCode:output.exitCode,stdout:clipped(output.stdout,16000),stderr:clipped(output.stderr,8000),truncated:!!output.truncated}:{}),
    ...(typeof output?.bytes==='number'?{bytes:output.bytes}:{}),
    ...(output?.diff?{diff:output.diff}:{}),
    ...(output?.code?{errorCode:output.code,readRequired:!!output.readRequired}:{}),
    ...(Array.isArray(output?.matches)?{fileMatches:output.matches.slice(0,50)}:{}),
    ...(Array.isArray(output?.checks)?{checks:output.checks}:{}),
    ...(Array.isArray(output?.results)?{searchResults:output.results.slice(0,5)}:{}),
    ...(output?.genre && output?.intent?{classification:output}:{}),
    ...(output?.workerModel?{workerModel:clipped(output.workerModel,120),workerAnswer:clipped(output.workerAnswer,8000),workerAchieved:!!output.achieved}:{}),
  };
}
export function updateActivity(job,entry) {
  if(!Number.isSafeInteger(entry.step) || entry.step<1)throw Error('Invalid activity step');
  job.activity??=[];
  const index=job.activity.findIndex(row=>row.step===entry.step);
  if(index<0)job.activity.push({...entry});else job.activity[index]={...job.activity[index],...entry};
  // workerActivity is the cumulative log of one delegation batch, so only its newest row needs it; keeping every resume's copy grew job.json quadratically (291 MB for 192 resumes).
  // The row receiving it is the newest of its batch: agent.mjs sends workerActivity only to the current step, and a resume is always a new step.
  if(Array.isArray(entry.workerActivity)){const row=job.activity[index<0?job.activity.length-1:index],origin=row.resumedFromStep??row.step;for(const other of job.activity)if(other!==row&&other.workerActivity&&(other.resumedFromStep??other.step)===origin&&['worker.delegate','worker.session'].includes(other.tool))delete other.workerActivity;}
  job.activityRevision=(job.activityRevision||0)+1;
}
export function stopActivity(job,status) {
  for(const row of job.activity||[])if(row.status==='running')updateActivity(job,{step:row.step,status,finishedAt:new Date().toISOString(),...(row.workerActivity?{workerActivity:row.workerActivity.map(child=>child.status==='running'?{...child,status,finishedAt:new Date().toISOString()}:child)}:{})});
}
