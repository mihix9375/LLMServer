// Read only public, top-level JSON string fields; strings inside tool arguments
// are never interpreted as answer deltas.
function stringAt(text,start){let value='',i=start+1;for(;i<text.length;i++){const c=text[i];if(c==='"')return {value,end:i+1,closed:true};if(c==='\\'){if(i+1>=text.length)break;const n=text[++i];if(n==='u'){if(i+4>=text.length)break;const digits=text.slice(i+1,i+5);if(!/^[0-9a-f]{4}$/i.test(digits))break;value+=String.fromCharCode(parseInt(digits,16));i+=4;}else{const escapes={'"':'"','\\':'\\','/':'/','n':'\n','r':'\r','t':'\t','b':'\b','f':'\f'};if(!(n in escapes))break;value+=escapes[n];}}else value+=c;}if(/[\uD800-\uDBFF]$/.test(value))value=value.slice(0,-1);return {value,end:text.length,closed:false};}
export function partialFields(text){const out={};let depth=0;for(let i=0;i<text.length;){const c=text[i];if(c==='"'){const token=stringAt(text,i);if(depth===1&&token.closed){let next=token.end;while(/\s/.test(text[next]||'')&&next<text.length)next++;if(text[next]===':'){next++;while(/\s/.test(text[next]||'')&&next<text.length)next++;if(text[next]==='"'){const value=stringAt(text,next);out[token.value]=value.value;i=value.end;continue;}}}i=token.end;continue;}if(c==='{'||c==='[')depth++;else if(c==='}'||c===']')depth--;i++;}return out;}
// v63.7 F1 (COLLAB 10-31 16:50, 17:05, 17:15): a stream that keeps writing the same text is stopped (the 8B wrote one paragraph about 40 times
// in its reasoning until max_tokens, ba3560ef). Only the reasoning and content that is not JSON are looked at: tool arguments and JSON content
// repeat on purpose (code, lists). The rule: the text is at least minLength long and its newest `window` characters occur at least `times` times
// within its newest `span` characters, checked every `every` new characters, and the text is not inside an open ``` block (code written in the
// prose repeats its own lines). The F1 scan over all 14,946 recorded outputs (20:3x): 4 times stops all 45 outputs cut at max_tokens and 4
// that ended in a valid tool call (one code in the prose, three loops of 4-5 paragraphs that got out); skipping open ``` blocks removes the
// code one and 1 of the 45 (a loop inside a code block). 5 times stops 1 that got out, but a recurring 292-character loop only at 2,363
// tokens (4 times: 1,509; v63-7-stop-points.json), past the line of 2,048.
export const repeatRule=Object.freeze({window:160,times:4,span:4000,minLength:600,every:200});
export const insideCode=text=>(String(text??'').match(/```/g)||[]).length%2===1;
// -> null, or {repeats, at (the text length), first (where the repeated text first began), kept (the text before it, at most 800 characters)}
export function repeating(text,rule=repeatRule){
 const s=String(text??'');if(s.length<rule.minLength||insideCode(s))return null;
 const tail=s.slice(-rule.window),scope=s.slice(-rule.span);let repeats=0;
 for(let i=scope.indexOf(tail);i>=0;i=scope.indexOf(tail,i+1))repeats++;
 if(repeats<rule.times)return null;
 const first=s.indexOf(tail);return {repeats,at:s.length,first,kept:s.slice(0,first).slice(0,800)};
}
// v63.7 F2: what the 8B is told after a stop (nothing ran; the start of what it thought, at most 400 characters)
export const repeatingText=kept=>`前の出力が同じ文の繰り返しになったので止めました（何も実行していません）。${String(kept??'').trim()?`考えた内容（途中まで）: ${String(kept).trim().slice(0,400)}。`:''}次の 1 操作を道具の呼び出しで出してください。`;
export function stripThinkingText(text, { streaming = false } = {})
{
 let s = String(text ?? '');
 s = s.replace(/^(?:\s*<think>[\s\S]*?<\/think>\s*)+/i, '');
 s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
 if (/<\/think>/i.test(s)) s = s.replace(/^[\s\S]*<\/think>\s*/i, '');
 if (/<think>/i.test(s)) s = s.replace(/^\s*<think>[\s\S]*$/i, '').replace(/<think>[\s\S]*$/i, '');
 if (streaming) s = s.replace(/^\s*<(?:t|th|thi|thin|think)$/i, '').replace(/<(?:t|th|thi|thin|think)$/i, '');
 return s;
}
export async function readModelStream(response,onPartial,{repeat=null,plainText=false,publishIntervalMs=100}={}){
 if(!response.body)throw Error('Model returned no stream');const reader=response.body.getReader(),decoder=new TextDecoder();let buffered='',content='',reasoning='',reasoningCharacters=0,finish,usage,timings,last=0,previous='',toolCalls=[];
 // F1: checked every repeat.every new characters of the reasoning and of non-JSON content
 // (counted on the characters received so far: the kept reasoning is only its newest 16,000 characters, so its length stops growing)
 const checked={reasoning:0,content:0};
 const watch=(field,text,total)=>{if(!repeat||total-checked[field]<repeat.every)return;checked[field]=total;if(field==='content'&&/^\s*[{[]/.test(text))return;const hit=repeating(text,repeat);
  if(hit)throw Object.assign(Error(`Model output repeating (${field})`),{code:'MODEL_OUTPUT_REPEATING',field,repeats:hit.repeats,at:hit.at,kept:hit.kept,reasoningCharacters,contentCharacters:content.length});};
 async function publish(force=false){
  if(typeof onPartial!=='function'||(!force&&Date.now()-last<publishIntervalMs))return;
  if(plainText){
   const cleaned=stripThinkingText(content,{streaming:!force});
   const patch={...(reasoningCharacters?{modelReasoning:reasoning,reasoningCharacters}:{}),...(cleaned?{answer:cleaned}:{})};
   const text=JSON.stringify(patch);
   if(text!==previous&&(patch.answer!==undefined||patch.modelReasoning)){previous=text;last=Date.now();await onPartial(patch);}
   return;
  }
  const first=toolCalls[0],fields=first?{...partialFields(first.function.arguments),tool:first.function.name}:partialFields(content),patch={...(fields.tool?{tool:fields.tool}:{}),...(fields.thoughtSummary?{thoughtSummary:fields.thoughtSummary}:{}),...(reasoningCharacters?{modelReasoning:reasoning,reasoningCharacters}:{}),...((['finish','Task.Finish'].includes(fields.tool)&&fields.answer!==undefined)||fields.final_answer!==undefined?{answer:fields.answer??fields.final_answer}:{})};const text=JSON.stringify(patch);if(text!==previous&&(patch.answer!==undefined||patch.thoughtSummary||patch.modelReasoning)){previous=text;last=Date.now();await onPartial(patch);}
 }
 async function line(text){if(!text.startsWith('data:'))return;const data=text.slice(5).trim();if(!data||data==='[DONE]')return;const row=JSON.parse(data);if(row.error)throw Error(row.error.message||String(row.error));const choice=row.choices?.[0];for(const delta of choice?.delta?.tool_calls||[]){const index=delta.index??0;if(!Number.isInteger(index)||index<0||index>15)throw Error('Invalid streamed tool call index');const call=toolCalls[index]??={id:'',type:'function',function:{name:'',arguments:''}};if(delta.id)call.id+=delta.id;if(delta.function?.name)call.function.name+=delta.function.name;if(delta.function?.arguments)call.function.arguments+=delta.function.arguments;}if(typeof choice?.delta?.content==='string')content+=choice.delta.content;const thought=choice?.delta?.reasoning_content??choice?.delta?.reasoning;if(typeof thought==='string'){reasoningCharacters+=thought.length;reasoning=(reasoning+thought).slice(-16000);if(/^[\uDC00-\uDFFF]/.test(reasoning))reasoning=reasoning.slice(1);}if(choice?.finish_reason)finish=choice.finish_reason;usage=row.usage||usage;timings=row.timings||timings;watch('reasoning',reasoning,reasoningCharacters);watch('content',content,content.length);await publish();}
 try{for(;;){const {value,done}=await reader.read();buffered+=decoder.decode(value,{stream:!done});let at;while((at=buffered.indexOf('\n'))>=0){await line(buffered.slice(0,at).replace(/\r$/,''));buffered=buffered.slice(at+1);}if(done)break;}if(buffered.trim())await line(buffered);await publish(true);return {choices:[{finish_reason:finish,message:{content,...(reasoning?{reasoning_content:reasoning}:{}),...(toolCalls.length?{tool_calls:toolCalls}:{})}}],usage,timings};}catch(e){await reader.cancel(e).catch(()=>{});throw e;}finally{reader.releaseLock();}
}
