const clip=(value,limit)=>{
 const text=String(value??'');if(text.length<=limit)return text;
 const head=Math.ceil(limit*.68),tail=Math.floor(limit*.22);
 return text.slice(0,head)+'\n…[context omitted]…\n'+text.slice(-tail);
};
const asJson=value=>{try{return JSON.stringify(value)??'';}catch{return String(value);}};
const shrinkResult=(result,limit)=>({summary:clip(asJson(result),limit),truncated:true});

const head=(value,limit)=>{const text=String(value??'');return text.length>limit?text.slice(0,limit)+'…':text;};
const PLANNER_STATIC=['workerRuntime','workerComposition','harness'];
// Levels 0..COMPACT_LEVELS-1. At PLANNER_SUPPORT_LEVEL the planner record shrinks to the failed tasks;
// agent.mjs lowers the planner output reserve to PLANNER_RESERVE_TOKENS just before that level.
export const COMPACT_LEVELS=18,PLANNER_SUPPORT_LEVEL=7,PLANNER_RESERVE_TOKENS=6144;
/** The part of plannerSupport that must survive compaction: which tasks failed, why, and the last command (about 220 characters per task in e0d00664). */
export function plannerSupportMemo(support){
 const failed=(support?.plan?.details||[]).filter(row=>row.status==='failed'||row.status==='undetermined').map(row=>({id:row.id,phase:row.phase,status:row.status,stopReason:row.stopReason,answer:head(row.answer,300),...(row.failedBy?{failedBy:row.failedBy}:{}),...(row.snapshotRestored?{snapshotRestored:row.snapshotRestored}:{}),...(row.plannedCases?{plannedCases:row.plannedCases}:{}),...(row.lastCommand?{lastCommand:{command:head(row.lastCommand.command,200),...(row.lastCommand.expect?{expect:row.lastCommand.expect}:{exitCode:row.lastCommand.exitCode})}}:{}),...(row.noJudgement?{noJudgement:{...row.noJudgement,failedCommands:(row.noJudgement.failedCommands||[]).map(item=>item.expect?{command:head(item.command,160),expect:item.expect,summary:head(item.summary,160)}:{command:head(item.command,160),exitCode:item.exitCode,stderr:head(item.stderr,120)})}}:{})}));
 // v63.2 (Windows 14:55): a task that finished on an Expect with cases rewritten to an earlier failed output stays too, for 27B to check
 const rewritten=(support?.plan?.details||[]).filter(row=>row.status!=='failed'&&row.status!=='undetermined'&&row.lastCommand?.rewrittenToFailedOutput?.length).map(row=>({id:row.id,phase:row.phase,status:row.status,lastCommand:{command:head(row.lastCommand.command,200),expect:row.lastCommand.expect}}));
 if(!failed.length&&!rewritten.length&&!support?.latestDiagnostic)return null;
 return {source:support.source,mode:support.mode,reduced:true,...(support.plan?{counts:support.plan.counts}:{}),...(support.plan?.undeterminedMeaning?{undeterminedMeaning:support.plan.undeterminedMeaning}:{}),...(support.failedByMeaning?{failedByMeaning:support.failedByMeaning}:{}),...(support.reviewReported?{reviewReported:support.reviewReported}:{}),...(failed.length?{failed}:{}),...(rewritten.length?{rewritten}:{}),...(support.latestDiagnostic?{latestDiagnostic:support.latestDiagnostic}:{}),...(support.plan?{detailsAccess:'全文はPlanner.ReadResults(taskIds)で参照'}:{})};
}
/** Progressively removes redundant context while keeping the current goal and task intact. */
export function compactAgentInput(input,level){
 const observations=input.observations||[],results=input.delegatedContext?.previousResults||[],evidence=input.executionEvidence;
 switch(level){
  case 0:
   {let changed=false;
    if(input.interruptions?.length>1){input.interruptions=input.interruptions.slice(-1);changed=true;}
    if(input.conversation?.length>2){input.conversation=input.conversation.slice(-2);changed=true;}
    const keep=observations.at(-1)?.tool?.startsWith('model.')?2:1;
    if(observations.length>keep){input.observations=observations.slice(-keep);changed=true;}
    return changed;
   }
  case 1:{
   const latest=observations.at(-1);if(!latest)return false;
   const size=asJson(latest.result).length,limit=size>12000?5000:size>5000?2200:size>2200?1000:size>1000?500:0;
   if(!limit)return false;latest.result=shrinkResult(latest.result,limit);latest.truncated=true;return true;
  }
  case 2:
   if(results.length>3){input.delegatedContext.previousResults=results.slice(-3);input.delegatedContext.truncated=true;return true;}
   return false;
  case 3:{
   const latest=results.at(-1);if(!latest)return false;
   const answer=String(latest.answer??'');if(answer.length>900){latest.answer=clip(answer,900);input.delegatedContext.truncated=true;return true;}
   for(const key of ['commands','writtenFiles'])if(Array.isArray(latest[key])&&latest[key].length>(key==='commands'?2:6)){latest[key]=latest[key].slice(-(key==='commands'?2:6));input.delegatedContext.truncated=true;return true;}
   const command=latest.commands?.at(-1);if(command)for(const key of ['stdout','stderr','command']){const limit=key==='command'?400:600;if(String(command[key]??'').length>limit){command[key]=clip(command[key],limit);input.delegatedContext.truncated=true;return true;}}
   return false;
  }
  case 4:
   if(Array.isArray(input.files)&&input.files.length>80){input.files=input.files.slice(-80);input.filesTruncated=true;return true;}
   return false;
  case 5:{
   if(!evidence)return false;
   const failed=[...(evidence.commands||[])].filter(row=>row.exitCode!==0).at(-1),last=(evidence.commands||[]).at(-1);
   const commands=[...new Set([failed,last].filter(Boolean))];
   if((evidence.commands||[]).length>commands.length){evidence.commands=commands;return true;}
   if((evidence.readFiles||[]).length>5){evidence.readFiles=evidence.readFiles.slice(-5);return true;}
   if((evidence.writtenFiles||[]).length>8){evidence.writtenFiles=evidence.writtenFiles.slice(-8);return true;}
   const command=commands.at(-1);if(command)for(const key of ['stdout','stderr','command']){const limit=key==='command'?500:700;if(String(command[key]??'').length>limit){command[key]=clip(command[key],limit);return true;}}
   return false;
  }
  case 6:{
   // Planner only: the static worker/harness descriptions repeat on every request, so they go before the failure record does.
   if(!input.plannerSupport)return false;let changed=false;
   for(const key of PLANNER_STATIC)if(input[key]!==undefined){delete input[key];changed=true;}
   if(changed)input.contextCompacted=true;return changed;
  }
  case PLANNER_SUPPORT_LEVEL:
   if(input.plannerSupport&&!input.plannerSupport.reduced){
    for(const row of observations){if(row.result?.detailsInPlannerSupport){row.result={...row.result,detailsInPlannerSupport:'省略部はPlanner.ReadResults(taskIds)で参照',contextReduced:true};}}
    const memo=plannerSupportMemo(input.plannerSupport);
    if(memo)input.plannerSupport=memo;else delete input.plannerSupport;
    input.contextCompacted=true;return true;
   }
   return false;
  case 8:{
   const design=input.delegatedContext?.design;if(!design)return false;
   if(typeof design.summary==='string'&&design.summary.length>900){design.summary=clip(design.summary,900);input.delegatedContext.truncated=true;return true;}
   const components=design.components||[];
   for(const component of components)for(const key of ['responsibility','interface'])if(typeof component[key]==='string'&&component[key].length>450){component[key]=clip(component[key],450);input.delegatedContext.truncated=true;return true;}
   return false;
  }
  case 9:
   if(Array.isArray(input.answeredQuestions)&&input.answeredQuestions.length>1){input.answeredQuestions=input.answeredQuestions.slice(-1);return true;}
   return false;
  case 10:
   if(input.previousGoal!==undefined||input.previousAnswer!==undefined){delete input.previousGoal;delete input.previousAnswer;input.contextCompacted=true;return true;}
   return false;
  case 11:
   if(Array.isArray(input.files)&&input.files.length>24){input.files=input.files.slice(-24);input.filesTruncated=true;return true;}
   return false;
  case 12:
   if(observations.length&&!observations.at(-1).truncated&&asJson(observations.at(-1).result).length>280){const latest=observations.at(-1);latest.result=shrinkResult(latest.result,280);latest.truncated=true;return true;}
   return false;
  case 13:
   if(input.delegatedContext?.previousResults?.length>1){input.delegatedContext.previousResults=input.delegatedContext.previousResults.slice(-1);input.delegatedContext.truncated=true;return true;}
   return false;
  case 14:
   if(evidence){const failed=[...(evidence.commands||[])].filter(row=>row.exitCode!==0).at(-1),last=(evidence.commands||[]).at(-1),keep=[...new Set([failed,last].filter(Boolean))];if((evidence.commands||[]).length>keep.length){evidence.commands=keep;return true;}if((evidence.readFiles||[]).length>2){evidence.readFiles=evidence.readFiles.slice(-2);return true;}if((evidence.writtenFiles||[]).length>3){evidence.writtenFiles=evidence.writtenFiles.slice(-3);return true;}}
   return false;
  case 15:
   if(input.delegatedContext){const design=input.delegatedContext.design;if(design?.components?.length>3){const current=input.delegatedContext.task?.component;design.components=design.components.filter(row=>row.id===current).slice(0,3);input.delegatedContext.truncated=true;return true;}}
   return false;
  case 16:
   if(input.conversation?.length>1){input.conversation=input.conversation.slice(-1);return true;}
   return false;
  case 17:
   {let changed=false;
    if(input.localEnvironment){const {connected,kind,reason,workspaceRoot,shell}=input.localEnvironment,next={connected,kind,reason,workspaceRoot,shell};if(asJson(next)!==asJson(input.localEnvironment)){input.localEnvironment=next;changed=true;}}
    if(input.clock&&(input.clock.iso||input.clock.display||input.clock.time)){input.clock={date:input.clock.date};changed=true;}
    return changed;
   }
  default:return false;
 }
}

export function adaptiveOutputTokens(contextWindow,promptTokens,configuredMaxTokens,margin=64,minimum=128){
 const available=contextWindow-promptTokens-margin;
 return available<minimum?null:Math.min(configuredMaxTokens,available);
}

// Advice (worker -> planner consult) payloads: these top-level fields and the copies of them inside advisorSupport/taskContext are the request itself, never shortened.
const adviceKept=path=>['goal','question','task','availableTools','taskContext.task','advisorSupport.task','advisorSupport.question'].includes(path);
const clipStrings=(node,limit,path='')=>{
 if(!node||typeof node!=='object')return false;let changed=false;
 for(const key of Object.keys(node)){
  const at=Array.isArray(node)?path:path?path+'.'+key:key,value=node[key];if(adviceKept(at))continue;
  if(typeof value==='string'){if(value.length>limit){node[key]=clip(value,limit);changed=true;}}else if(clipStrings(value,limit,at))changed=true;
 }
 return changed;
};
export const ADVICE_COMPACT_LEVELS=12;
/** Progressively shrinks a built advice payload in place (pass a deep copy); true if this level changed something, false if it had nothing to shrink or the levels are exhausted. */
export function compactAdvicePayload(payload,level){
 const recent=payload.recent,evidence=payload.executionEvidence,context=payload.taskContext;
 switch(level){
  case 0:{let changed=false;for(const row of Array.isArray(recent)?recent:[])if(typeof row?.result==='string'&&row.result.length>800){row.result=clip(row.result,800);changed=true;}return changed;}
  case 1:if(Array.isArray(recent)&&recent.length>1){payload.recent=recent.slice(-1);return true;}return false;
  case 2:{
   if(!Array.isArray(evidence?.commands))return false;let changed=false;
   if(evidence.commands.length>2){evidence.commands=evidence.commands.slice(-2);changed=true;}
   for(const row of evidence.commands){for(const key of ['stdout','stderr'])if(String(row?.[key]??'').length>400){row[key]=clip(row[key],400);changed=true;}for(const item of row?.expect?.cases||[])if(String(item.stdout??'').length>120){item.stdout=clip(item.stdout,120);changed=true;}}
   return changed;
  }
  case 3:{
   if(!Array.isArray(evidence?.readFiles))return false;let changed=false;
   if(evidence.readFiles.length>2){evidence.readFiles=evidence.readFiles.slice(-2);changed=true;}
   for(const row of evidence.readFiles)if(String(row?.content??'').length>600){row.content=clip(row.content,600);row.truncated=true;changed=true;}
   return changed;
  }
  case 4:if(evidence?.writtenFiles?.length>3){evidence.writtenFiles=evidence.writtenFiles.slice(-3);return true;}return false;
  case 5:if(clipStrings(context,1500,'taskContext')){context.truncated=true;return true;}return false;
  case 6:{const advisor=clipStrings(payload.advisorSupport,800,'advisorSupport'),readiness=clipStrings(payload.completionReadiness,800,'completionReadiness');return advisor||readiness;}
  case 7:
   if(payload.localEnvironment&&typeof payload.localEnvironment==='object'){const {connected,kind,reason,workspaceRoot,shell}=payload.localEnvironment,next={connected,kind,reason,workspaceRoot,shell};if(asJson(next)===asJson(payload.localEnvironment))return false;payload.localEnvironment=next;return true;}
   return false;
  case 8:if(context?.previousResults?.length>2){context.previousResults=context.previousResults.slice(-2);context.truncated=true;return true;}return false;
  case 9:return clipStrings(payload,1500);
  case 10:if(context?.previousResults?.length>1){context.previousResults=context.previousResults.slice(-1);context.truncated=true;return true;}return false;
  case 11:return clipStrings(payload,400);
  default:return false;
 }
}
