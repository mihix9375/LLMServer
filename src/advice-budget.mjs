import {plannerAdviceSupport} from './planner-support.mjs';
import {compactAdvicePayload,ADVICE_COMPACT_LEVELS,adaptiveOutputTokens} from './context-budget.mjs';

/** The advice request body exactly as askPlanner has always built it (key order and clipping unchanged). */
export const advicePayload=({goal,localEnvironment,details,reasoningSupport=true})=>({goal,localEnvironment,...details,...(reasoningSupport?{advisorSupport:plannerAdviceSupport(details)}:{}),recent:(details.recent||[]).slice(-3).map(row=>({...row,result:String(JSON.stringify(row.result)??'').slice(0,2500)})),executionEvidence:{commands:(details.executionEvidence?.commands||[]).slice(-3),writtenFiles:(details.executionEvidence?.writtenFiles||[]).slice(-5),readFiles:(details.executionEvidence?.readFiles||[]).slice(-4)}});

/**
 * Fits an advice payload into the advisor's context window like the main loop does: measure with the real system prompt and schema,
 * shrink level by level, then lower the output reserve; when it already fits (or nothing can be measured) the payload is sent untouched.
 * Returns {user,maxTokens,reasoningBudgetTokens}; if even that cannot fit, the shrunk request is returned so ModelClient.chat fails as before.
 */
export async function fitAdvice({advisor,payload,instructions,schema,signal}){
 const config=advisor?.config||{},contextWindow=config.contextWindow,outputTokens=Math.min(config.maxTokens??4096,4096),reasoningTokens=Math.min(config.reasoningBudgetTokens>=0?config.reasoningBudgetTokens:2048,2048);
 const request=(body,maxTokens=outputTokens)=>({user:JSON.stringify(body),maxTokens,reasoningBudgetTokens:maxTokens<outputTokens?Math.min(reasoningTokens,Math.max(0,maxTokens-1536)):reasoningTokens});
 const countSignal=()=>{const timeout=AbortSignal.timeout(config.timeoutMs||180000);return signal?AbortSignal.any([signal,timeout]):timeout;};
 const count=typeof advisor?.countToolPrompt==='function'?user=>advisor.countToolPrompt(instructions,user,schema,countSignal()):typeof advisor?.countPrompt==='function'?user=>advisor.countPrompt([{role:'system',content:instructions},{role:'user',content:user}],countSignal()):null;
 if(!count||!Number.isInteger(contextWindow))return request(payload);
 let body=payload,level=0,fresh=false;
 try{
  for(;;){
   const size=await count(JSON.stringify(body));
   if(size+outputTokens+64<=contextWindow)return request(body);
   if(body===payload){body=JSON.parse(JSON.stringify(payload));body.contextCompacted=true;fresh=true;}
   let compacted=false;
   while(level<ADVICE_COMPACT_LEVELS)if(compactAdvicePayload(body,level++)){compacted=true;break;}
   if(compacted||fresh){fresh=false;continue;}
   const reduced=adaptiveOutputTokens(contextWindow,size,outputTokens,64,512);
   return reduced===null?request(body):request(body,reduced);
  }
 }catch(error){if(signal?.aborted)throw error;return request(body);}
}
