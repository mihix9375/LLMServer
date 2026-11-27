import {toolNames,internalToolName} from './tool-names.mjs';
import {nativeDescription} from './tool-guide.mjs';
const recognized=new Set([...Object.keys(toolNames),...Object.values(toolNames)]);
export const actionBranches=schema=>Array.isArray(schema?.oneOf)&&schema.oneOf.length&&schema.oneOf.every(row=>typeof row.properties?.tool?.const==='string');
export function nativeToolRequest(system,user,schema){
 if(!actionBranches(schema))return null;let input;try{input=JSON.parse(user);}catch{return null;}if(!input||typeof input!=='object'||Array.isArray(input))return null;
 // Each tool's description is its card in tool-guide.mjs (the same text as verification/TOOLS-for-AI.md).
 const tools=schema.oneOf.map(branch=>{const {tool,...properties}=branch.properties;return {type:'function',function:{name:tool.const,description:nativeDescription(internalToolName(tool.const)),parameters:{type:'object',properties,required:branch.required.filter(name=>name!=='tool'),additionalProperties:false}}};});
 const {observations=[],...context}=input,messages=[{role:'system',content:system+'\n応答は独立したJSON本文ではなく、提供された関数を1回だけ呼び出します。過去の関数と結果は実行済みの履歴です。残っている要件だけを進め、未達の要件がなければTask.Finishで結果を報告します。'}, {role:'user',content:JSON.stringify(context)}];
 const notices=[];let index=0;
 for(const row of observations){
  if(!recognized.has(row.tool)){notices.push(row);continue;}
  const {tool:_,...args}=row.action??{path:row.path,reason:row.reason},id='call'+String(++index).padStart(5,'0');
  messages.push({role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name:row.tool,arguments:JSON.stringify(args)}}]}, {role:'tool',tool_call_id:id,content:JSON.stringify(row.result)});
 }
 if(index){const status={};for(const key of ['goal','nextDecision','completionReadiness','decisionSupport','rolePolicy','executionEvidence','circuitBreaker','efficiency','step','answeredQuestions','interruptions'])if(input[key]!==undefined)status[key]=input[key];if(notices.length)status.harnessNotices=notices;messages.at(-1).content=JSON.stringify({result:JSON.parse(messages.at(-1).content),harnessStatus:status});}
 else if(notices.length)messages[1].content=JSON.stringify({...context,harnessNotices:notices});
 return {messages,tools,tool_choice:'required',parallel_tool_calls:false};
}
function matches(value,schema){
 if(schema.const!==undefined&&value!==schema.const||schema.enum&&!schema.enum.includes(value))return false;
 if(schema.oneOf)return schema.oneOf.filter(branch=>matches(value,branch)).length===1;
 if(schema.type==='object'){if(!value||typeof value!=='object'||Array.isArray(value))return false;if(schema.required?.some(key=>!Object.hasOwn(value,key)))return false;for(const [key,item] of Object.entries(value)){if(!schema.properties?.[key]){if(schema.additionalProperties===false)return false;}else if(!matches(item,schema.properties[key]))return false;}}
 else if(schema.type==='array'){if(!Array.isArray(value)||value.length<(schema.minItems??0)||value.length>(schema.maxItems??Infinity))return false;if(schema.items&&value.some(item=>!matches(item,schema.items)))return false;}
 else if(schema.type==='string'){if(typeof value!=='string'||value.length<(schema.minLength??0)||value.length>(schema.maxLength??Infinity)||schema.pattern&&!new RegExp(schema.pattern).test(value))return false;}
 else if(schema.type==='boolean'&&typeof value!=='boolean')return false;
 else if(['integer','number'].includes(schema.type)&&(typeof value!=='number'||!Number.isFinite(value)||schema.type==='integer'&&!Number.isInteger(value)||value<(schema.minimum??-Infinity)||value>(schema.maximum??Infinity)))return false;
 return true;
}
export function nativeAction(message,schema){
 if(message?.tool_calls?.length!==1)throw Object.assign(Error('Model must return exactly one tool call; no action executed'),{code:'MODEL_TOOL_INVALID'});
 const call=message.tool_calls[0],tool=call.function?.name,branch=schema.oneOf.find(row=>row.properties.tool.const===tool);if(!branch)throw Object.assign(Error('Model selected an unavailable tool; no action executed'),{code:'MODEL_TOOL_INVALID'});
 let args;try{args=JSON.parse(call.function.arguments);}catch{throw Object.assign(Error('Model tool arguments are incomplete; no action executed'),{code:'MODEL_TOOL_INVALID'});}
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.hasOwn(args,'tool'))throw Object.assign(Error('Invalid tool argument object; no action executed'),{code:'MODEL_TOOL_INVALID'});
 const result={tool,...args};if(!matches(result,branch))throw Object.assign(Error('Model tool arguments failed schema validation; no action executed'),{code:'MODEL_TOOL_INVALID'});return result;
}
