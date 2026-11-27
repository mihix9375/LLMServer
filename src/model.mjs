import {readModelStream,repeatRule,stripThinkingText} from './model-stream.mjs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {totalmem,freemem} from 'node:os';
import {modelToolContract,internalToolAction} from './tool-names.mjs';
import {nativeToolRequest,nativeAction} from './native-tools.mjs';
import {guardMessages} from './prompt-guard.mjs';
import {noteRequest,noteRequestFailure} from './request-context.mjs';
import {grammarSchema} from './grammar-schema.mjs';
import {DEFAULT_SAMPLING} from './config.mjs';
const execFileAsync = promisify(execFile);
function toImageDataUrl(img) {
  if (typeof img === 'string') {
    const trimmed = img.trim();
    if (!trimmed) return null;
    return /^(?:data:|https?:\/\/)/i.test(trimmed) ? trimmed : `data:image/png;base64,${trimmed}`;
  }
  if (img && typeof img === 'object') {
    if (typeof img.url === 'string' && img.url) return img.url;
    if (typeof img.image_url?.url === 'string' && img.image_url.url) return img.image_url.url;
    if (typeof img.dataUrl === 'string' && img.dataUrl) return img.dataUrl;
    if (typeof img.base64 === 'string' && img.base64) {
      if (/^(?:data:|https?:\/\/)/i.test(img.base64)) return img.base64;
      const mime = typeof img.mime === 'string' && img.mime ? img.mime : 'image/png';
      return `data:${mime};base64,${img.base64}`;
    }
  }
  return null;
}
function toVideoDataUrl(vid) {
  if (typeof vid === 'string') {
    const trimmed = vid.trim();
    if (!trimmed) return null;
    return /^(?:data:|https?:\/\/)/i.test(trimmed) ? trimmed : `data:video/mp4;base64,${trimmed}`;
  }
  if (vid && typeof vid === 'object') {
    if (typeof vid.url === 'string' && vid.url) return vid.url;
    if (typeof vid.video_url?.url === 'string' && vid.video_url.url) return vid.video_url.url;
    if (typeof vid.dataUrl === 'string' && vid.dataUrl) return vid.dataUrl;
    if (typeof vid.base64 === 'string' && vid.base64) {
      if (/^(?:data:|https?:\/\/)/i.test(vid.base64)) return vid.base64;
      const mime = typeof vid.mime === 'string' && vid.mime ? vid.mime : 'video/mp4';
      return `data:${mime};base64,${vid.base64}`;
    }
  }
  return null;
}
function buildMediaParts(text, imageUrls = [], videoUrls = []) {
  if (!imageUrls.length && !videoUrls.length) return text;
  return [
    { type: 'text', text },
    ...videoUrls.map(url => ({ type: 'video_url', video_url: { url } })),
    ...imageUrls.map(url => ({ type: 'image_url', image_url: { url } })),
  ];
}
export class ModelClient {
  constructor(config, { fetchImpl = fetch, perfStats = null } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.perfStats = perfStats || { lastPerf: null, history: [], vramCache: null };
  }
  forConfig(config) { return new ModelClient(config, { fetchImpl: this.fetch, perfStats: this.perfStats }); }
  nativeTools(){return this.config.toolProtocol!==undefined?this.config.toolProtocol==='native':String(this.config.adapter??'').split('+').some(name=>this.config.adapters?.[name]?.toolProtocol==='native');}
  reasoning(effort=this.config.reasoningEffort||'none'){return effort==='none'?{enable_thinking:false}:{enable_thinking:true,reasoning_effort:effort};}
  async props() {
    const res = await this.fetch(`${this.config.modelUrl}/props`, { headers: this.headers(), signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw Error(`Model props HTTP ${res.status}`);
    return res.json();
  }
  async loraAdapters(){
    const response=await this.fetch(this.config.modelUrl+'/lora-adapters',{headers:this.headers(),signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw Error('Worker adapters HTTP '+response.status);return response.json();
  }
  // Every POST goes through here: fingerprint row before fetch, exact body kept when the transport fails or the server answers 5xx (the original error behaviour is untouched).
  async #post(path, body, signal, requestStage) {
    const text = JSON.stringify(body), sent = await noteRequest(path, text, requestStage);
    let res;
    try { res = await this.fetch(this.config.modelUrl + path, { method: 'POST', headers: this.headers(), body: text, signal }); }
    catch (error) { await noteRequestFailure(sent, { error, signal }); throw error; }
    if (res.status >= 500) await noteRequestFailure(sent, { status: res.status });
    return Object.defineProperty(res, 'requestNote', { value: sent });
  }
  async countPrompt(messages, signal, toolOptions={}, requestStage, reasoningEffort=this.config.reasoningEffort) {
    signal?.throwIfAborted();
    messages=guardMessages(messages,{maxRun:this.config.promptMaxRun??2000}).messages;
    const key=createHash('sha256').update(JSON.stringify([this.config.modelUrl,this.config.model,this.reasoning(reasoningEffort),messages,toolOptions])).digest('hex');
    if(this.promptCountCache?.key===key&&Date.now()-this.promptCountCache.time<10000)return this.promptCountCache.tokens;
    const post = async (path, body) => {
      const res = await this.#post(path, body, signal, requestStage);
      if (!res.ok) throw Error(`Context preflight ${path} HTTP ${res.status}`);
      return res.json();
    };
    const hasMediaArray = messages.some(m => Array.isArray(m?.content));
    let rendered;
    try {
      rendered = await post('/apply-template', { messages, ...toolOptions, chat_template_kwargs: this.reasoning(reasoningEffort) });
    } catch (error) {
      if (!hasMediaArray || signal?.aborted) throw error;
      const textMessages = messages.map(m => !Array.isArray(m?.content) ? m : {
        ...m,
        content: m.content.map(part => part?.type === 'text' ? String(part.text ?? '') : (part?.type === 'video_url' || part?.type === 'input_video') ? '[video]' : part?.type === 'image_url' ? '[image]' : '').filter(Boolean).join('\n')
      });
      rendered = await post('/apply-template', { messages: textMessages, ...toolOptions, chat_template_kwargs: this.reasoning(reasoningEffort) });
    }
    if (typeof rendered.prompt !== 'string') throw Error('Model did not return a rendered prompt');
    const encoded = await post('/tokenize', { content: rendered.prompt, add_special: true, parse_special: true });
    if (!Array.isArray(encoded.tokens)) throw Error('Model did not return prompt tokens');
    this.promptCountCache={key,tokens:encoded.tokens.length,time:Date.now()};
    return encoded.tokens.length;
  }
  async countToolPrompt(system,user,schema,signal,{images=[],videos=[],reasoningEffort=this.config.reasoningEffort}={}){
    const c=this.config.toolNaming==='legacy'?{system,user,schema}:modelToolContract(system,user,schema);
    const guarded=guardMessages([{role:'user',content:c.user}],{maxRun:this.config.promptMaxRun??2000}).messages[0].content;
    const imageUrls=Array.isArray(images)?images.map(toImageDataUrl).filter(Boolean):[];
    const videoUrls=Array.isArray(videos)?videos.map(toVideoDataUrl).filter(Boolean):[];
    const native=this.nativeTools()?nativeToolRequest(c.system,guarded,c.schema??schema):null;
    if(native){
      let {messages,...options}=native;
      if(imageUrls.length||videoUrls.length){
        const lastUser=messages.findLastIndex(row=>row.role==='user');
        messages=messages.map((m,idx)=>idx!==lastUser||typeof m.content!=='string'?m:{...m,content:buildMediaParts(m.content,imageUrls,videoUrls)});
      }
      return this.countPrompt(messages,signal,options,undefined,reasoningEffort);
    }
    const userContent=buildMediaParts(guarded,imageUrls,videoUrls);
    return this.countPrompt([{role:'system',content:c.system},{role:'user',content:userContent}],signal,{},undefined,reasoningEffort);
  }
  headers() {
    const key = process.env[this.config.apiKeyEnv];
    return { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) };
  }
  async doctor() {
    const res = await this.fetch(`${this.config.modelUrl}/v1/models`, {
      headers: this.headers(), signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw Error(`Model API HTTP ${res.status}`);
    return res.json();
  }
  recordPerf({ stage, start, promptTokens, contextWindow, data, sampling }) {
    const elapsedSeconds = Math.max(0.001, (Date.now() - start) / 1000);
    const actualPromptTokens = data?.usage?.prompt_tokens ?? data?.timings?.prompt_n ?? promptTokens ?? 0;
    const messageText = typeof data?.choices?.[0]?.message?.content === 'string'
      ? data.choices[0].message.content
      : JSON.stringify(data?.choices?.[0]?.message || {});
    const completionTokens = data?.usage?.completion_tokens ?? data?.timings?.predicted_n ?? Math.max(1, Math.ceil(messageText.length / 4));
    const tokensPerSec = Number((data?.timings?.predicted_per_second ?? (completionTokens / elapsedSeconds)).toFixed(2));
    const promptTokensPerSec = Number((data?.timings?.prompt_per_second ?? (data?.timings?.prompt_ms > 0 ? (actualPromptTokens * 1000) / data.timings.prompt_ms : 0)).toFixed(2));
    const evalMsPerToken = Number((data?.timings?.predicted_ms && data?.timings?.predicted_n ? data.timings.predicted_ms / data.timings.predicted_n : (tokensPerSec > 0 ? 1000 / tokensPerSec : 0)).toFixed(2));
    const promptMsPerToken = Number((data?.timings?.prompt_ms && data?.timings?.prompt_n ? data.timings.prompt_ms / data.timings.prompt_n : (promptTokensPerSec > 0 ? 1000 / promptTokensPerSec : 0)).toFixed(2));
    const totalTokens = actualPromptTokens + completionTokens;
    const usageRatio = Number(Math.min(1, totalTokens / Math.max(1, contextWindow)).toFixed(4));
    const entry = {
      timestamp: new Date().toISOString(),
      model: this.config.model,
      stage: stage || 'chat',
      promptTokens: actualPromptTokens,
      completionTokens,
      totalTokens,
      contextWindow,
      usageRatio,
      elapsedSeconds: Number(elapsedSeconds.toFixed(3)),
      tokensPerSec,
      promptTokensPerSec,
      evalMsPerToken,
      promptMsPerToken,
      sampling,
      timings: data?.timings || null,
    };
    this.perfStats.lastPerf = entry;
    if (Array.isArray(this.perfStats.activeCollector)) this.perfStats.activeCollector.push(entry);
    this.perfStats.history.push(entry);
    if (this.perfStats.history.length > 20) this.perfStats.history.shift();
    return entry;
  }
  async queryVram() {
    if (this.perfStats.vramCache && Date.now() - this.perfStats.vramCache.at < 2000) return this.perfStats.vramCache.value;
    let value = { available: false, totalMiB: 0, usedMiB: 0, freeMiB: 0, usageRatio: 0, utilizationPercent: 0 };
    try {
      const { stdout } = await execFileAsync('nvidia-smi', ['--query-gpu=memory.total,memory.used,memory.free,utilization.gpu', '--format=csv,noheader,nounits'], { timeout: 1500 });
      const firstLine = String(stdout || '').trim().split('\n')[0] || '';
      const parts = firstLine.split(',').map(s => Number(s.trim()));
      if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite) && parts[0] > 0) {
        const [totalMiB, usedMiB, freeMiB, util = 0] = parts;
        value = {
          available: true,
          totalMiB,
          usedMiB,
          freeMiB,
          usageRatio: Number((usedMiB / totalMiB).toFixed(4)),
          utilizationPercent: Number.isFinite(util) ? util : 0,
        };
      }
    } catch {}
    this.perfStats.vramCache = { at: Date.now(), value };
    return value;
  }
  async perf(configOverride = this.config) {
    const c = configOverride || this.config || {};
    const last = this.perfStats?.lastPerf || null;
    const contextWindow = c.contextWindow ?? 8192;
    const promptTokens = last?.promptTokens ?? 0;
    const completionTokens = last?.completionTokens ?? 0;
    const totalTokens = promptTokens + completionTokens;
    const usageRatio = Number(Math.min(1, totalTokens / Math.max(1, contextWindow)).toFixed(4));
    const totalBytes = totalmem();
    const freeBytes = freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const vram = await this.queryVram();
    return {
      model: c.model || 'qwen27',
      tokensPerSec: last?.tokensPerSec ?? 0,
      promptTokensPerSec: last?.promptTokensPerSec ?? 0,
      evalMsPerToken: last?.evalMsPerToken ?? 0,
      promptMsPerToken: last?.promptMsPerToken ?? 0,
      context: {
        promptTokens,
        completionTokens,
        totalTokens,
        contextWindow,
        usageRatio,
        usagePercent: Number((usageRatio * 100).toFixed(1)),
      },
      sampling: {
        temperature: c.temperature ?? DEFAULT_SAMPLING.temperature,
        top_p: c.top_p ?? DEFAULT_SAMPLING.top_p,
        top_k: c.top_k ?? DEFAULT_SAMPLING.top_k,
        min_p: c.min_p ?? DEFAULT_SAMPLING.min_p,
        repeat_penalty: c.repeat_penalty ?? DEFAULT_SAMPLING.repeat_penalty,
        presence_penalty: c.presence_penalty ?? DEFAULT_SAMPLING.presence_penalty,
        frequency_penalty: c.frequency_penalty ?? DEFAULT_SAMPLING.frequency_penalty,
      },
      vram,
      memory: {
        totalBytes,
        usedBytes,
        freeBytes,
        usageRatio: Number((usedBytes / Math.max(1, totalBytes)).toFixed(4)),
        totalGb: Number((totalBytes / (1024 ** 3)).toFixed(2)),
        usedGb: Number((usedBytes / (1024 ** 3)).toFixed(2)),
      },
      lastGeneration: last,
      history: this.perfStats?.history || [],
    };
  }
  async #resolveLora() {
    let lora = this.config.lora;
    if (Array.isArray(lora) && lora.length === 0) {
      const loaded = await this.loraAdapters();
      if (!Array.isArray(loaded) || loaded.some(row => !Number.isSafeInteger(row.id) || row.id < 0)) throw Error('Cannot verify disabled LoRA selection');
      lora = loaded.map(({ id }) => ({ id, scale: 0 }));
    }
    return lora;
  }
  #samplingFields({ temperature, top_p, top_k, min_p, repeat_penalty, presence_penalty, frequency_penalty, dry_multiplier, dry_base, dry_allowed_length, dry_penalty_last_n, top_n_sigma } = {}) {
    const out = {
      temperature: Number.isFinite(temperature) ? temperature : this.config.temperature ?? DEFAULT_SAMPLING.temperature,
      top_p: Number.isFinite(top_p) ? top_p : this.config.top_p ?? DEFAULT_SAMPLING.top_p,
      top_k: Number.isInteger(top_k) ? top_k : this.config.top_k ?? DEFAULT_SAMPLING.top_k,
      min_p: Number.isFinite(min_p) ? min_p : this.config.min_p ?? DEFAULT_SAMPLING.min_p,
      repeat_penalty: Number.isFinite(repeat_penalty) ? repeat_penalty : this.config.repeat_penalty ?? DEFAULT_SAMPLING.repeat_penalty,
      presence_penalty: Number.isFinite(presence_penalty) ? presence_penalty : this.config.presence_penalty ?? DEFAULT_SAMPLING.presence_penalty,
      frequency_penalty: Number.isFinite(frequency_penalty) ? frequency_penalty : this.config.frequency_penalty ?? DEFAULT_SAMPLING.frequency_penalty,
    };
    const dryMul = dry_multiplier ?? this.config.dry_multiplier;
    if (dryMul !== undefined && dryMul !== null) {
      if (!Number.isFinite(dryMul) || dryMul < 0 || dryMul > 4) throw Error('Invalid dry_multiplier');
      if (dryMul > 0) {
        out.dry_multiplier = dryMul;
        const dryBase = dry_base ?? this.config.dry_base;
        if (dryBase !== undefined && dryBase !== null) {
          if (!Number.isFinite(dryBase) || dryBase < 1 || dryBase > 4) throw Error('Invalid dry_base');
          out.dry_base = dryBase;
        }
        const dryLen = dry_allowed_length ?? this.config.dry_allowed_length;
        if (dryLen !== undefined && dryLen !== null) {
          if (!Number.isInteger(dryLen) || dryLen < 1 || dryLen > 16) throw Error('Invalid dry_allowed_length');
          out.dry_allowed_length = dryLen;
        }
        const dryLast = dry_penalty_last_n ?? this.config.dry_penalty_last_n;
        if (dryLast !== undefined && dryLast !== null) {
          if (!Number.isInteger(dryLast) || dryLast < -1 || dryLast > 8192) throw Error('Invalid dry_penalty_last_n');
          out.dry_penalty_last_n = dryLast;
        }
      }
    }
    const sigma = top_n_sigma ?? this.config.top_n_sigma;
    if (sigma !== undefined && sigma !== null) {
      if (!Number.isFinite(sigma) || sigma < -1 || sigma > 10) throw Error('Invalid top_n_sigma');
      if (sigma > 0) out.top_n_sigma = sigma;
    }
    return out;
  }
  // v63.7: temperature - this call's own (F2's one retry after a repeating stop); stopRepeating - stop a streamed output that keeps writing the
  // same text (F1; the agent turns it on for the 8B worker only)
  async chat(system, user, schema, { signal, log = async () => {}, stage,onPartial,maxTokens=this.config.maxTokens,reasoningEffort=this.config.reasoningEffort,reasoningBudgetTokens=this.config.reasoningBudgetTokens,temperature,top_p,top_k,min_p,repeat_penalty,presence_penalty,frequency_penalty,dry_multiplier,dry_base,dry_allowed_length,dry_penalty_last_n,top_n_sigma,stopRepeating=false, skipPreflightCount=false, images=[], videos=[] } = {}) {
    signal?.throwIfAborted();
    const contract=this.config.toolNaming==='legacy'?{system,user,schema,named:false}:modelToolContract(system,user,schema);
    ({system,user,schema}=contract);
    // Collapse pathological runs before the size check and the native split, so both see what the server will get.
    const inputGuard=guardMessages([{role:'user',content:user}],{maxRun:this.config.promptMaxRun??2000});user=inputGuard.messages[0].content;
    if(contract.named&&onPartial){const original=onPartial;onPartial=patch=>original(internalToolAction(patch));}
    const native=this.nativeTools()?nativeToolRequest(system,user,schema):null;
    if (system.length + user.length > this.config.maxInputChars) throw Error('Input exceeds maxInputChars; reduce task count or artifact size');
    if(!Number.isInteger(maxTokens)||maxTokens<128||maxTokens>this.config.maxTokens)throw Error('Invalid per-request output budget');
    if(reasoningBudgetTokens!==undefined&&(!Number.isInteger(reasoningBudgetTokens)||reasoningBudgetTokens< -1||reasoningBudgetTokens>8192))throw Error('Invalid per-request reasoning budget');
    // This server treats an empty lora map as "use server defaults". Spell
    // out zero scales so none/legacy [] never accidentally enable an adapter.
    const lora = await this.#resolveLora();
    const imageUrls = Array.isArray(images) ? images.map(toImageDataUrl).filter(Boolean) : [];
    const videoUrls = Array.isArray(videos) ? videos.map(toVideoDataUrl).filter(Boolean) : [];
    const userContent = buildMediaParts(user, imageUrls, videoUrls);
    let messages = native?.messages ?? [{ role: 'system', content: system }, { role: 'user', content: userContent }];
    if (native?.messages && (imageUrls.length || videoUrls.length)) {
      const lastUser = native.messages.findLastIndex(row => row.role === 'user');
      messages = native.messages.map((m, idx) => idx !== lastUser || typeof m.content !== 'string'
        ? m
        : { ...m, content: buildMediaParts(m.content, imageUrls, videoUrls) });
    }
    const sampling = this.#samplingFields({ temperature, top_p, top_k, min_p, repeat_penalty, presence_penalty, frequency_penalty, dry_multiplier, dry_base, dry_allowed_length, dry_penalty_last_n, top_n_sigma });
    const isStream = typeof onPartial === 'function';
    const body = {
      model: this.config.model,
      messages,
      ...sampling,
      max_tokens: maxTokens, stream: isStream,
      ...(isStream ? { stream_options: { include_usage: true } } : {}),
      chat_template_kwargs:this.reasoning(reasoningEffort),...(reasoningEffort&&reasoningEffort!=='none'?{reasoning_effort:reasoningEffort,reasoning_format:'deepseek'}:{}),cache_prompt: this.config.cachePrompt===true,
      ...(reasoningEffort&&reasoningEffort!=='none'&&Number.isInteger(reasoningBudgetTokens)?{reasoning_budget_tokens:reasoningBudgetTokens}:{}),
      ...(native?{tools:native.tools,tool_choice:native.tool_choice,parallel_tool_calls:false}:{response_format: { type: 'json_schema', json_schema: { name: 'result', strict: true, schema: grammarSchema(schema) } }}),
      ...(lora?{lora}:{}),
    };
    const guard=guardMessages(body.messages,{maxRun:this.config.promptMaxRun??2000});body.messages=guard.messages;
    const start = Date.now();
    const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs)]) : AbortSignal.timeout(this.config.timeoutMs);
    const promptTokens = skipPreflightCount === true ? null : await this.countPrompt(body.messages, combined,native?{tools:native.tools,tool_choice:native.tool_choice,parallel_tool_calls:false}:{},stage,reasoningEffort);
    const contextWindow = this.config.contextWindow ?? 8192;
    if (promptTokens !== null && promptTokens + body.max_tokens + 64 > contextWindow) {
      if ((imageUrls.length > 0 || videoUrls.length > 0) && contextWindow - promptTokens - 64 >= 128) {
        body.max_tokens = contextWindow - promptTokens - 64;
      } else {
        await log({ stage, error: 'context_budget_exceeded', promptTokens, maxTokens: body.max_tokens, contextWindow });
        throw Object.assign(Error(`Context budget exceeded: prompt ${promptTokens} + output ${body.max_tokens} + margin 64 > ${contextWindow}.`),{code:'CONTEXT_BUDGET_UNRESOLVABLE',promptTokens,maxTokens:body.max_tokens,contextWindow});
      }
    }
    const res = await this.#post('/v1/chat/completions', body, combined, stage);
    if (!res.ok) throw Error(`Model HTTP ${res.status}: ${(await res.text()).slice(0, 1000)}`);
    // A connection that dies while the answer streams in is a transport failure too: keep the request.
    // v63.7 F1: a repeating stop is not a transport failure: it leaves its own trace row (where, how many times, how much was kept) and no
    // failed-requests copy
    let data;try{data = body.stream&&/^text\/event-stream/i.test(res.headers.get('content-type')||'')?await readModelStream(res,onPartial,stopRepeating?{repeat:repeatRule}:{}):await res.json();}catch(error){
      if(error?.code==='MODEL_OUTPUT_REPEATING'){await log({stage:'model:repeating',requestStage:stage,elapsedSeconds:(Date.now()-start)/1000,promptTokens:promptTokens??0,field:error.field,repeats:error.repeats,at:error.at,keptCharacters:String(error.kept??'').length,reasoningCharacters:error.reasoningCharacters,contentCharacters:error.contentCharacters,request:body});Object.assign(error,{maxTokens:body.max_tokens,promptTokens:promptTokens??0});throw error;}
      await noteRequestFailure(res.requestNote,{error,signal:combined});throw error;}
    const reportedPromptTokens = promptTokens ?? data?.usage?.prompt_tokens ?? data?.timings?.prompt_n ?? 0;
    this.recordPerf({
      stage,
      start,
      promptTokens: reportedPromptTokens,
      contextWindow,
      data,
      sampling,
    });
    await log({ stage, elapsedSeconds: (Date.now() - start) / 1000, promptTokens: reportedPromptTokens, contextWindow, ...(inputGuard.collapsed.length+guard.collapsed.length?{promptGuard:[...inputGuard.collapsed,...guard.collapsed]}:{}), request: body, response: data });
    if (!['stop',...(native?['tool_calls']:[])].includes(data.choices?.[0]?.finish_reason)) throw Object.assign(Error('Model output incomplete; increase maxTokens or simplify request'),{code:data.choices?.[0]?.finish_reason==='length'?'MODEL_OUTPUT_TRUNCATED':'MODEL_OUTPUT_INCOMPLETE',maxTokens:body.max_tokens,promptTokens:reportedPromptTokens,contextWindow});
    if(native){const action=nativeAction(data.choices?.[0]?.message,schema);return contract.named?internalToolAction(action):action;}
    const content = data.choices[0].message?.content;
    if (typeof content !== 'string') throw Error('Model returned no text');
    const result=JSON.parse(content);return contract.named?internalToolAction(result):result;
  }
  async chatText(messages, { signal, log = async () => {}, stage = 'chat:reply', onPartial, maxTokens = this.config.maxTokens, reasoningEffort = this.config.reasoningEffort ?? 'none', reasoningBudgetTokens = this.config.reasoningBudgetTokens, temperature, top_p, top_k, min_p, repeat_penalty, presence_penalty, frequency_penalty, dry_multiplier, dry_base, dry_allowed_length, dry_penalty_last_n, top_n_sigma, skipPreflightCount = true, images = [], videos = [] } = {}) {
    signal?.throwIfAborted();
    if (!Array.isArray(messages) || !messages.length) throw Error('messages must be a non-empty array');
    if (!Number.isInteger(maxTokens) || maxTokens < 128 || maxTokens > 8192) throw Error('Invalid per-request output budget');
    if (reasoningBudgetTokens !== undefined && (!Number.isInteger(reasoningBudgetTokens) || reasoningBudgetTokens < -1 || reasoningBudgetTokens > 8192)) throw Error('Invalid per-request reasoning budget');
    const lora = await this.#resolveLora();
    const imageUrls = Array.isArray(images) ? images.map(toImageDataUrl).filter(Boolean) : [];
    const videoUrls = Array.isArray(videos) ? videos.map(toVideoDataUrl).filter(Boolean) : [];
    let outMessages = messages.map(m => ({ ...m }));
    if (imageUrls.length || videoUrls.length) {
      const lastUser = outMessages.findLastIndex(row => row.role === 'user');
      if (lastUser >= 0 && typeof outMessages[lastUser].content === 'string') {
        outMessages[lastUser] = { ...outMessages[lastUser], content: buildMediaParts(outMessages[lastUser].content, imageUrls, videoUrls) };
      }
    }
    const guard = guardMessages(outMessages, { maxRun: this.config.promptMaxRun ?? 2000 });
    outMessages = guard.messages;
    const textChars = outMessages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : Array.isArray(m.content) ? m.content.reduce((k, p) => k + (p?.type === 'text' ? String(p.text ?? '').length : 0), 0) : 0), 0);
    if (Number.isFinite(this.config.maxInputChars) && textChars > this.config.maxInputChars) throw Error('Input exceeds maxInputChars; reduce task count or artifact size');
    const sampling = this.#samplingFields({ temperature, top_p, top_k, min_p, repeat_penalty, presence_penalty, frequency_penalty, dry_multiplier, dry_base, dry_allowed_length, dry_penalty_last_n, top_n_sigma });
    const isStream = typeof onPartial === 'function';
    const body = {
      model: this.config.model,
      messages: outMessages,
      ...sampling,
      max_tokens: maxTokens,
      stream: isStream,
      ...(isStream ? { stream_options: { include_usage: true } } : {}),
      chat_template_kwargs: this.reasoning(reasoningEffort),
      reasoning_format: 'deepseek',
      ...(reasoningEffort && reasoningEffort !== 'none' ? { reasoning_effort: reasoningEffort } : {}),
      ...(reasoningEffort && reasoningEffort !== 'none' && Number.isInteger(reasoningBudgetTokens) ? { reasoning_budget_tokens: reasoningBudgetTokens } : {}),
      cache_prompt: this.config.cachePrompt === true,
      ...(lora ? { lora } : {}),
    };
    const start = Date.now();
    const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(this.config.timeoutMs)]) : AbortSignal.timeout(this.config.timeoutMs);
    const promptTokens = skipPreflightCount === true ? null : await this.countPrompt(body.messages, combined, {}, stage, reasoningEffort);
    const contextWindow = this.config.contextWindow ?? 8192;
    if (promptTokens !== null && promptTokens + body.max_tokens + 64 > contextWindow) {
      if (contextWindow - promptTokens - 64 >= 128) {
        body.max_tokens = contextWindow - promptTokens - 64;
      } else {
        await log({ stage, error: 'context_budget_exceeded', promptTokens, maxTokens: body.max_tokens, contextWindow });
        throw Object.assign(Error(`Context budget exceeded: prompt ${promptTokens} + output ${body.max_tokens} + margin 64 > ${contextWindow}.`), { code: 'CONTEXT_BUDGET_UNRESOLVABLE', promptTokens, maxTokens: body.max_tokens, contextWindow });
      }
    }
    const res = await this.#post('/v1/chat/completions', body, combined, stage);
    if (!res.ok) throw Error(`Model HTTP ${res.status}: ${(await res.text()).slice(0, 1000)}`);
    let data;
    try {
      data = body.stream && /^text\/event-stream/i.test(res.headers.get('content-type') || '')
        ? await readModelStream(res, onPartial, { plainText: true, publishIntervalMs: 50 })
        : await res.json();
    } catch (error) {
      await noteRequestFailure(res.requestNote, { error, signal: combined });
      throw error;
    }
    const reportedPromptTokens = promptTokens ?? data?.usage?.prompt_tokens ?? data?.timings?.prompt_n ?? 0;
    this.recordPerf({ stage, start, promptTokens: reportedPromptTokens, contextWindow, data, sampling });
    await log({ stage, elapsedSeconds: (Date.now() - start) / 1000, promptTokens: reportedPromptTokens, contextWindow, ...(guard.collapsed.length ? { promptGuard: guard.collapsed } : {}), request: body, response: data });
    const rawContent = typeof data.choices?.[0]?.message?.content === 'string' ? data.choices[0].message.content : '';
    const text = stripThinkingText(rawContent).trim();
    const finishReason = data.choices?.[0]?.finish_reason || 'stop';
    if (!text) throw Error('Model returned no text');
    return {
      text,
      truncated: finishReason === 'length',
      finishReason,
      reasoning: data.choices?.[0]?.message?.reasoning_content || '',
      usage: data?.usage || null,
      timings: data?.timings || null,
    };
  }
}
