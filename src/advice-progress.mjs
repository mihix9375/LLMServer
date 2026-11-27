import {createHash} from 'node:crypto';
import {advisorToolGuide} from './tool-guide.mjs';
import {adviceFingerprint} from './reasoning-support.mjs';

// Inspired by Strata's model-independent TurnGuard, adapted to return an
// unfinished worker to its planner rather than stop an otherwise useful job.
// See THIRD_PARTY_NOTICES/Strata.txt for the pinned source and MIT notice.
const factTools=new Set(['workspace.list','workspace.ocr','workspace.view_image','local.list','local.search','web.search','desktop.observe','local.info']);
const volatile=new Set(['checkedAt','startedAt','finishedAt','durationMs','elapsedMs','timestamp','revision','warning','message','reused','executed','navigation']);
function stable(value){
 if(Array.isArray(value))return value.map(stable);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().filter(key=>!volatile.has(key)).map(key=>[key,stable(value[key])]));
 return value;
}
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Keep successful observations across the short display history, so losing an
// old list/search from that history cannot look like fresh progress. Full tool
// output stays in actions.jsonl; this ledger holds only bounded digests.
export function recordAdviceFact(state,action,result){
 if(!factTools.has(action.tool)||result?.error||result?.reused||result?.executed===false)return;
 const key=JSON.stringify([action.tool,action.path??'.',action.pages??action.query??action.text??'',action.filePattern??'',action.includeHidden??false,action.recursive??false]);
 state.adviceFacts??={};state.adviceFacts[key]=hash(stable(result));
 state.adviceFacts=Object.fromEntries(Object.entries(state.adviceFacts).slice(-32));
}
export function adviceProgressFingerprint(details,facts={}){
 // Cache identity still includes the question. Only *progress* ignores wording.
 return hash([adviceFingerprint({...details,question:undefined,recent:[]}),Object.entries(facts).sort(([a],[b])=>a.localeCompare(b))]);
}
export function recordAdviceReply(state,key,reply,stepId){
 if(reply.needsHuman)return {count:0,handoff:false};
 const prior=state.adviceProgress;
 if(stepId!==undefined&&prior?.stepId===stepId)return {count:prior.count,handoff:prior.count>=3&&!reply.taskComplete};
 const count=prior?.key===key?prior.count+1:1;
 state.adviceProgress={key,count,...(stepId!==undefined?{stepId}:{})};
 return {count,handoff:count>=3&&!reply.taskComplete};
}
// The advisor sees the same cards and recipes as the 8B (tool-guide.mjs) for the tools this worker really has.
export function advisorToolContract(tools,{capabilities=[],nvmeEnabled=false,finishRequired=false}={}){
 return advisorToolGuide(tools.filter(tool=>finishRequired?tool==='finish':tool==='finish'||tool.startsWith('workspace.')&&(tool!=='workspace.storage'||nvmeEnabled)&&(tool!=='workspace.fetch'||capabilities.includes(tool))||tool==='web.search'||(tool.startsWith('local.')||tool.startsWith('desktop.'))&&capabilities.includes(tool)));
}
