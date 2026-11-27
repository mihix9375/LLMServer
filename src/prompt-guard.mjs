// llama.cpp's Ministral pre-tokenizer falls back to std::regex, which recurses once per repeated character; a 25k same-class run (the 8B's runaway JSON escaping) overflows the 8 MiB stack and kills llama-server. Collapse such runs before any text reaches /apply-template, /tokenize or /v1/chat/completions.
const LETTER=/^[\p{L}\p{M}]$/u,SPACE=/^\s$/u,DIGIT=/^\p{N}$/u;
const kindOf=code=>{
 if(code<128){if(code>=48&&code<=57)return 'digit';if(code>=65&&code<=90||code>=97&&code<=122)return 'letter';return code===32||code>=9&&code<=13?'space':'punct';}
 const ch=String.fromCodePoint(code);return LETTER.test(ch)?'letter':SPACE.test(ch)?'space':DIGIT.test(ch)?'digit':'punct';
};
function scanRuns(text,visit){
 let kind=null,start=0;
 for(let i=0;i<text.length;){const code=text.codePointAt(i),next=kindOf(code);if(next!==kind){if(kind)visit(kind,start,i);kind=next;start=i;}i+=code>0xffff?2:1;}
 if(kind)visit(kind,start,text.length);
}
export function longestRun(text){
 let best={kind:'letter',length:0};
 if(typeof text==='string')scanRuns(text,(kind,start,end)=>{if(end-start>best.length)best={kind,length:end-start};});
 return best;
}
const isHigh=code=>code>=0xd800&&code<=0xdbff,isLow=code=>code>=0xdc00&&code<=0xdfff;
export function collapseLongRuns(text,{maxRun=2000,keepHead=1000,keepTail=200}={}){
 if(typeof text!=='string'||text.length<=maxRun)return {text,collapsed:[]};
 const head=Math.max(0,Math.min(keepHead,maxRun-1)),tail=Math.max(0,Math.min(keepTail,maxRun-1-head)),collapsed=[],parts=[];let copied=0;
 scanRuns(text,(kind,start,end)=>{
  const length=end-start;if(length<=maxRun)return;
  let h=head,t=tail;if(h>0&&isHigh(text.charCodeAt(start+h-1)))h--;if(t>0&&isLow(text.charCodeAt(end-t)))t--;
  const omitted=length-h-t;
  parts.push(text.slice(copied,start+h),`〔同じ種類の文字が${length}文字続くため${omitted}文字を省略〕`);copied=end-t;collapsed.push({kind,length});
 });
 if(!collapsed.length)return {text,collapsed};
 parts.push(text.slice(copied));return {text:parts.join(''),collapsed};
}
// Walks a string the way the model will see it: JSON text is collapsed value by value (so escapes are never cut in half) and re-serialized only when something changed.
function guardString(value,opts,collapsed){
 if(typeof value!=='string'||value.length<=opts.maxRun)return value;
 const lead=value.trimStart()[0];
 // JSON text (object, array, or a bare string literal such as a tool result that is just a string) is handled structurally.
 if(lead==='{'||lead==='['||lead==='"'){
  let parsed;try{parsed=JSON.parse(value);}catch{parsed=undefined;}
  if(parsed!==undefined&&parsed!==null&&(typeof parsed==='object'||typeof parsed==='string')){
   // Runs are measured on decoded values, but serialization doubles backslashes and quotes at every nesting
   // level. Halve the per-value limit until the text the server will tokenize is itself within maxRun.
   for(let limit=opts.maxRun;limit>=64;limit=Math.floor(limit/2)){
    const scaled=limit===opts.maxRun?opts:{...opts,maxRun:limit,keepHead:Math.floor(limit/2),keepTail:Math.floor(limit/10)};
    const local=[],next=guardValue(parsed,scaled,local),text=local.length?JSON.stringify(next):value;
    if(longestRun(text).length<=opts.maxRun){collapsed.push(...local);return text;}
   }
  }
 }
 const result=collapseLongRuns(value,opts);collapsed.push(...result.collapsed);return result.text;
}
function guardValue(value,opts,collapsed){
 if(typeof value==='string')return guardString(value,opts,collapsed);
 if(Array.isArray(value)){let changed=false;const out=value.map(item=>{const next=guardValue(item,opts,collapsed);changed||=next!==item;return next;});return changed?out:value;}
 if(value&&typeof value==='object'){let changed=false;const out=Object.fromEntries(Object.entries(value).map(([key,item])=>{const nextKey=key.length>opts.maxRun?collapseKey(key,opts,collapsed):key,next=guardValue(item,opts,collapsed);changed||=next!==item||nextKey!==key;return [nextKey,next];}));return changed?out:value;}
 return value;
}
function collapseKey(key,opts,collapsed){const result=collapseLongRuns(key,opts);collapsed.push(...result.collapsed);return result.text;}
export function guardMessages(messages,{maxRun=2000}={}){
 const collapsed=[],opts={maxRun};
 if(!Array.isArray(messages))return {messages,collapsed};
 let any=false;
 const out=messages.map(message=>{
  if(!message||typeof message!=='object')return message;
  let next=message;const set=(key,value)=>{if(next===message)next={...message};next[key]=value;};
  const {content,tool_calls:calls}=message;
  if(typeof content==='string'){const fixed=guardString(content,opts,collapsed);if(fixed!==content)set('content',fixed);}
  else if(Array.isArray(content)){let changed=false;const parts=content.map(part=>{if(part?.type!=='text'||typeof part.text!=='string')return part;const fixed=guardString(part.text,opts,collapsed);if(fixed===part.text)return part;changed=true;return {...part,text:fixed};});if(changed)set('content',parts);}
  if(Array.isArray(calls)){
   let changed=false;
   const fixedCalls=calls.map(call=>{
    const args=call?.function?.arguments;if(args===undefined||args===null)return call;
    const fixed=guardValue(args,opts,collapsed);if(fixed===args)return call;
    changed=true;return {...call,function:{...call.function,arguments:fixed}};
   });
   if(changed)set('tool_calls',fixedCalls);
  }
  if(next!==message)any=true;return next;
 });
 return {messages:any?out:messages,collapsed};
}
export function escapeRunaway(text,{limit=256}={}){
 if(typeof text!=='string'||text.length<limit)return null;
 let longest=0;for(const run of text.matchAll(new RegExp('\\\\{'+limit+',}','g')))longest=Math.max(longest,run[0].length);
 return longest?{length:longest}:null;
}
export function escapeRunawayResult(step,options){
 const found=[escapeRunaway(step?.text,options),escapeRunaway(step?.newText,options)].filter(Boolean).sort((a,b)=>b.length-a.length)[0];
 return found?{error:`書き込む内容に${found.length}文字連続のバックスラッシュがあります。JSONのエスケープが暴走しています。通常の文字で内容を書き直してください。エスケープを重ねないでください。`,executed:false,code:'ESCAPE_RUNAWAY'}:null;
}
