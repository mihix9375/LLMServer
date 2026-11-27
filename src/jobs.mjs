import { mkdir, readdir, readFile, unlink, open, rm, cp, writeFile, rename, lstat } from 'node:fs/promises';
import { join, basename, relative, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import {RamWork,treeBytes,treeManifest,syncTree,keptRecords,stagedFile,recordAppendOnly} from './ram-work.mjs';
import { randomUUID } from 'node:crypto';
import { runEngine, saveJson } from './engine.mjs';
import { jobOptions } from './options.mjs';
import { chatTitle, jobTitle } from './chat-title.mjs';
import { runAgent } from './agent.mjs';
import { DesktopBroker } from './desktop-broker.mjs';
import { actionActivity, updateActivity, stopActivity } from './activity.mjs';
import { TextClassifier } from './classifier.mjs';
import { Workspace } from './workspace.mjs';
import {putAttachments,getAttachment,attachmentList,validateAttachments} from './attachments.mjs';
import {StagedUploads} from './uploads.mjs';
import {UserQuestionPending,UserInterruption,failureResult} from './interaction.mjs';
import {ConversationAccess} from './conversation-access.mjs';
import {resolveAdapter} from './adapters.mjs';
import {ModelManager} from './model-manager.mjs';
import {MemoryStore} from './memory.mjs';
import {JobScheduler} from './scheduler.mjs';
import {applySlashDirective} from './slash-commands.mjs';
import {runFastChat,canUseFastChat} from './chat-fast.mjs';
export function checkGoal(goal) {
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 6000) throw Error('goal must contain 1–6000 characters');
  return goal.trim();
}
function mergeJobPerf(prevPerf, entries = [], { createdAt, startedAt, finishedAt, finalize = false } = {}) {
  const prev = prevPerf && typeof prevPerf === 'object' ? prevPerf : {};
  let completionTokens = prev.completionTokens || 0;
  let promptTokens = prev.promptTokens || 0;
  let calls = prev.calls || 0;
  let predictedN = prev._predictedN || 0;
  let predictedMs = prev._predictedMs || 0;
  let evalSec = prev._evalSec || 0;
  let lastTps = prev.tokensPerSec || 0;
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    calls++;
    if (Number.isFinite(e.completionTokens) && e.completionTokens > 0) completionTokens += e.completionTokens;
    if (Number.isFinite(e.promptTokens) && e.promptTokens > 0) promptTokens = e.promptTokens;
    const pn = e.timings?.predicted_n;
    const pm = e.timings?.predicted_ms;
    if (Number.isFinite(pn) && pn > 0 && Number.isFinite(pm) && pm > 0) {
      predictedN += pn;
      predictedMs += pm;
    }
    if (Number.isFinite(e.completionTokens) && e.completionTokens > 0 && Number.isFinite(e.tokensPerSec) && e.tokensPerSec > 0) {
      evalSec += e.completionTokens / e.tokensPerSec;
    }
    if (Number.isFinite(e.tokensPerSec) && e.tokensPerSec > 0) lastTps = e.tokensPerSec;
  }
  let tokensPerSec = 0;
  if (predictedN > 0 && predictedMs > 0) tokensPerSec = Number(((predictedN * 1000) / predictedMs).toFixed(1));
  else if (completionTokens > 0 && evalSec > 0) tokensPerSec = Number((completionTokens / evalSec).toFixed(1));
  else if (lastTps > 0) tokensPerSec = Number(lastTps.toFixed(1));
  let elapsedMs;
  if (finishedAt) {
    const startMs = Date.parse(createdAt || startedAt || '');
    const endMs = Date.parse(finishedAt);
    elapsedMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
  }
  return {
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(tokensPerSec > 0 ? { tokensPerSec } : {}),
    ...(completionTokens > 0 ? { completionTokens } : {}),
    ...(promptTokens > 0 ? { promptTokens } : {}),
    calls,
    ...(finalize ? {} : { _predictedN: predictedN, _predictedMs: predictedMs, _evalSec: evalSec }),
  };
}
export class Jobs {
  constructor(config, model, engine = runEngine) {
    this.config = config; this.model = model; this.engine = engine;
    this.desktopBroker = new DesktopBroker();
    this.classifier = new TextClassifier(config);
    this.modelManager = new ModelManager({
      units: (config?.plannerWorkPolicy === 'direct' || !config?.modelProfiles?.worker?.enabled) ? ['qwen27-model.service'] : undefined
    });
    this.memory = new MemoryStore(config?.dataDir);
    this.scheduler = new JobScheduler(config?.dataDir, {
      onTrigger: async s => this.submit(s.goal, { ...(s.options || {}), ...(s.conversationId ? { conversationId: s.conversationId } : {}) }),
    });
    // v57: ramWorkRoot keeps a running job's records and workspace in memory (ram-work.mjs); persistIntervalMs coalesces the job.json
    // writes of the running job (activity, stage, answer, budget) to one per interval; state changes are written at once.
    this.ram=new RamWork(config);this.ramDirs=new Map();this.ramManifests=new Map();this.leaving=new Map();this.leaveDelayMs=config.ramLeaveDelayMs??5000;
    this.persistInterval=config.persistIntervalMs??2000;this.jobJsonOnSsd=new Set();this.kept=new Set();this.leavingIds=new Set();this.leaveCalls=new Set();this.persistTimers=new Map();this.persistStats={calls:0,writes:0,ms:0,bytes:0};this.ramStats={syncs:0,copied:0,appended:0,deleted:0,bytes:0,errors:0};
    this.workspace=config.workspaceRoot?new Workspace(config,{ram:this.ram}):null;
    this.uploads=config?.dataDir?new StagedUploads(join(config.dataDir,'_staged')):null;
    this.jobs = new Map(); this.pending = []; this.active = null; this.running = null; this.closing = false;
    this.access=new ConversationAccess(config);this.writes=new Map();
  }
  async init() {
    await mkdir(this.config.dataDir, { recursive: true, mode: 0o700 });
    await this.uploads?.init();
    this.lockPath = join(this.config.dataDir, 'instance.lock');
    try { this.lock = await open(this.lockPath, 'wx', 0o600); }
    catch (e) { if (e.code === 'EEXIST') throw Error(`Data directory is locked: ${this.lockPath}. Stop the other instance; after a crash verify its PID before removing this lock.`); throw e; }
    try {
      await this.lock.writeFile(String(process.pid));
      // v57: recovery runs only with the lock held (another instance's memory copies are never touched); records left in memory
      // by an API-only restart go back to the SSD before the SSD is read; after a reboot the SSD copy (at most one sync old) is used
      if(this.ram.enabled){await this.ram.init();await this.recoverRam();this.syncTimer=setInterval(()=>this.syncRam().catch(e=>{this.ramStats.errors++;console.error('Memory sync failed:',e.message);}),this.ram.interval);this.syncTimer.unref?.();}
      await this.workspace?.recover();
      for (const entry of await readdir(this.config.dataDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) continue;
        const file = join(this.config.dataDir, entry.name, 'job.json');
        let raw;
        try { raw = await readFile(file, 'utf8'); }
        catch (e) { if (e.code === 'ENOENT') continue; throw e; }
        const job = JSON.parse(raw);
        if (job.id !== entry.name) throw Error('Stored job id mismatch');
        if(!job.activity){
          try{for(const line of (await readFile(join(this.dir(job.id),'actions.jsonl'),'utf8')).trim().split('\n')){
            try{const row=JSON.parse(line);if(Number.isSafeInteger(row.step)&&row.step>=1)updateActivity(job,actionActivity(row.step,row.input,row.output));}catch{/* Retain valid rows from old logs. */}
          }}catch(e){if(e.code!=='ENOENT')throw e;}
        }
        if (['queued', 'running'].includes(job.status)) {
          job.status = 'interrupted'; job.error = 'Previous process ended; submit a new job to retry';
          job.result??=failureResult(Error('前の処理が中断されました。同じチャットから続けられます。'),{iterations:job.stepCount||0});
          stopActivity(job,'interrupted');
          job.finishedAt = new Date().toISOString();
          await saveJson(file, job);
        }
        this.jobs.set(job.id, job);
      }
      const rootId=job=>job.conversationId||((job.options?.parentJobId&&this.jobs.has(job.options.parentJobId))?rootId(this.jobs.get(job.options.parentJobId)):job.id);
      for(const job of this.jobs.values())if(!job.conversationId){job.conversationId=rootId(job);await this.persist(job);}
      await this.access.init(this.conversations());
      await this.memory?.init();
      await this.scheduler?.init();
    } catch (e) { await this.release(); throw e; }
    return this;
  }
  dir(id) { return this.ramDirs.get(id)??join(this.config.dataDir, id); }
  // urgent=false (activity, stage, answer, budget, title of the running job): coalesced into one write per persistInterval and not
  // awaited; the API reads this.jobs, so nothing on screen waits for the file. Everything else is written at once, in order.
  persist(job,{urgent=true}={}) {this.persistStats.calls++;
    if(!urgent&&this.persistInterval>0&&this.active?.id===job.id){if(!this.persistTimers.has(job.id)){const timer=setTimeout(()=>{this.persistTimers.delete(job.id);this.writeJob(job).catch(e=>console.error('Job save failed:',e.message));},this.persistInterval);timer.unref?.();this.persistTimers.set(job.id,timer);}return Promise.resolve();}
    const timer=this.persistTimers.get(job.id);if(timer){clearTimeout(timer);this.persistTimers.delete(job.id);}
    return this.writeJob(job);}
  // The text is taken when the write runs (the newest state) and has no indentation (a 291MB job.json took 1.8 s per write).
  // The place is decided inside the queue, so a switch between SSD and memory (also queued) never splits two writes (hole 3).
  // When job.json cannot be written in memory (tmpfs full, folder gone), it is written on the SSD from then on, while the rest of the
  // records stay in memory and keep being synced (review finding: dropping the memory folder orphaned the engine's live records).
  writeJob(job){const next=(this.writes.get(job.id)||Promise.resolve()).catch(()=>{}).then(async()=>{const start=performance.now(),text=JSON.stringify(job),ssd=join(this.config.dataDir,job.id),write=async dir=>{const file=join(dir,'job.json');await writeFile(file+'.tmp',text,{mode:0o600});await rename(file+'.tmp',file);};
      const dir=this.jobJsonOnSsd.has(job.id)?ssd:this.dir(job.id);
      try{await write(dir);}catch(e){if(dir===ssd||!['ENOENT','ENOSPC','EDQUOT'].includes(e.code))throw e;
        this.jobJsonOnSsd.add(job.id);job.storageError='メモリに job.json を書けないため SSD に書きます: '+e.code;await write(ssd);}
      this.persistStats.writes++;this.persistStats.ms+=performance.now()-start;this.persistStats.bytes+=text.length;});
    this.writes.set(job.id,next);return next;}
  queued(id,task){const next=(this.writes.get(id)||Promise.resolve()).catch(()=>{}).then(task);this.writes.set(id,next);return next;}
  syncOptions(id){return {keep:keptRecords,appendOnly:recordAppendOnly,skip:(name,path)=>stagedFile(name,path)||path==='job.json'&&(this.jobJsonOnSsd.has(id)||!this.ramDirs.has(id))};}
  // Before the job runs: its records are copied into memory, if they fit (hole 6). The copy is made beside the target and renamed
  // into place (a kill during the copy leaves a folder recovery ignores). A leave still pending for the job finishes first; a memory
  // folder still there after it (its write-back failed) is written back once more, and if that fails it is adopted as it is: it
  // holds the newest records (review finding: replacing it with the SSD copy lost them).
  async enterRam(job){if(!this.ram.enabled||this.ramDirs.has(job.id))return;await this.leaving.get(job.id)?.run();
    const id=job.id,ssd=join(this.config.dataDir,id),ram=this.ram.data(id);
    await this.queued(id,async()=>{
      if(await lstat(ram).then(()=>true,()=>false)){const manifest=this.ramManifests.get(id);
        try{const stats=manifest?await syncTree(ram,ssd,manifest,this.syncOptions(id)):await syncTree(ram,ssd,new Map(),{...this.syncOptions(id),newerOnly:true});this.count(stats);if(stats.errors.length||stats.unreadable?.length)throw Error(stats.errors[0]??stats.unreadable[0]);await rm(ram,{recursive:true,force:true});this.kept.delete(id);}
        catch(e){this.ramManifests.set(id,manifest??await treeManifest(ram));this.ramDirs.set(id,ram);this.kept.delete(id);job.storageError='書き戻せなかったメモリの記録をそのまま使います: '+e.message;return;}}
      let stage;try{const room=await this.ram.admit(await treeBytes(ssd));if(!room.ok){job.storageNotice='記録はSSDで動かします（'+room.reason+'）';return;}
        stage=ram+'.entering-'+randomUUID();await cp(ssd,stage,{recursive:true,preserveTimestamps:true,filter:path=>path===ssd||!stagedFile(basename(path),relative(ssd,path).split(sep).join('/'))});await rename(stage,ram);stage=null;
        this.ramManifests.set(id,await treeManifest(ram));this.ramDirs.set(id,ram);delete job.storageNotice;}
      catch(e){if(stage)await rm(stage,{recursive:true,force:true}).catch(()=>{});else await rm(ram,{recursive:true,force:true}).catch(()=>{});this.ramDirs.delete(id);job.storageNotice='記録はSSDで動かします（'+e.message+'）';}});}
  // At the job's end (finished, cancelled, failed, waiting for an answer): everything is written back and the SSD is the place again.
  // Trace rows the engine did not await can still arrive in the memory copy, so it is synced once more after leaveDelayMs and removed.
  // A copy whose write-back failed is kept (recovery or the next enterRam takes it).
  leaveRam(job,options){const call=this.leaveRamOnce(job,options);this.leaveCalls.add(call);call.finally(()=>this.leaveCalls.delete(call)).catch(()=>{});return call;}
  async leaveRamOnce(job,{now=false}={}){const id=job.id,ram=this.ramDirs.get(id);if(!ram||this.leavingIds.has(id))return;this.leavingIds.add(id);const ssd=join(this.config.dataDir,id),manifest=this.ramManifests.get(id)??new Map();
    await this.queued(id,async()=>{try{const stats=await syncTree(ram,ssd,manifest,this.syncOptions(id));this.count(stats);if(stats.errors.length||stats.unreadable?.length)throw Error(stats.errors[0]??stats.unreadable[0]);}catch(e){job.storageError='記録の書き戻しに失敗しました: '+e.message;}this.ramDirs.delete(id);this.leavingIds.delete(id);});
    // a failed write-back is recorded on the SSD copy too (the job's last write went to memory)
    if(job.storageError)await this.writeJob(job);
    const entry={};entry.run=()=>entry.promise??=(clearTimeout(entry.timer),(async()=>{try{if(!this.ramDirs.has(id)){if(!await lstat(ram).then(()=>true,()=>false)){this.kept.delete(id);this.ramManifests.delete(id);this.jobJsonOnSsd.delete(id);return;}const stats=await syncTree(ram,ssd,manifest,this.syncOptions(id));this.count(stats);if(stats.errors.length||stats.unreadable?.length)throw Error(stats.errors[0]??stats.unreadable[0]);
          await rm(ram,{recursive:true,force:true});this.ramManifests.delete(id);this.jobJsonOnSsd.delete(id);}}
      catch(e){this.ramStats.errors++;this.kept.add(id);console.error('Memory copy kept after a failed write-back:',id,e.message);}finally{if(this.leaving.get(id)===entry)this.leaving.delete(id);}})());
    this.leaving.set(id,entry);if(now)return entry.run();entry.timer=setTimeout(()=>entry.run(),this.leaveDelayMs);entry.timer.unref?.();}
  // The engine was given memory paths; the stored result names the SSD places the files end up in (the memory copies are removed
  // at the job's end; review round 2: artifactDir pointed to a deleted folder)
  ssdPaths(job,result){if(!result||typeof result!=='object')return result;const pairs=[[this.ramDirs.get(job.id),join(this.config.dataDir,job.id)],...(this.workspace?.storage.ramRoot?[[this.workspace.storage.ramRoot,this.workspace.storage.root]]:[])].filter(([from])=>from);
    const map=value=>{if(typeof value!=='string')return value;for(const [from,to] of pairs)if(value===from||value.startsWith(from+sep))return to+value.slice(from.length);return value;};
    for(const key of ['artifactDir','workspaceDir'])if(key in result)result[key]=map(result[key]);return result;}
  count(stats){this.ramStats.syncs++;for(const key of ['copied','appended','deleted','bytes'])this.ramStats[key]+=stats[key]||0;this.ramStats.errors+=stats.errors?.length||0;}
  // Every ramSyncIntervalMs: the changed records of the running job and every workspace in memory go to the SSD. A memory copy
  // without job.json is treated as lost: nothing is written and nothing on the SSD is deleted (hole 2). One failure does not stop
  // the others.
  async syncRam(){for(const [id,ram] of [...this.ramDirs]){const ssd=join(this.config.dataDir,id),manifest=this.ramManifests.get(id)??new Map();
      try{await this.queued(id,async()=>{if(this.ramDirs.get(id)!==ram)return;this.count(await syncTree(ram,ssd,manifest,{...this.syncOptions(id),guard:async()=>this.jobJsonOnSsd.has(id)||await lstat(join(ram,'job.json')).then(()=>true,()=>false)}));});}
      catch(e){this.ramStats.errors++;console.error('Memory sync failed:',id,e.message);}}
    await this.retryKept();
    for(const stats of await this.workspace?.storage.backupRam()??[])this.count(stats);}
  // memory copies kept after a failed write-back: tried again (10-minute sync, stop); removed once everything reached the SSD
  async retryKept(){for(const id of [...this.kept]){if(this.ramDirs.has(id)){this.kept.delete(id);continue;}const ram=this.ram.data(id),ssd=join(this.config.dataDir,id),manifest=this.ramManifests.get(id)??new Map();
      try{await this.queued(id,async()=>{if(this.ramDirs.has(id)||!this.kept.has(id))return;if(!await lstat(ram).then(()=>true,()=>false)){this.kept.delete(id);this.ramManifests.delete(id);this.jobJsonOnSsd.delete(id);return;}const stats=await syncTree(ram,ssd,manifest,this.syncOptions(id));this.count(stats);if(stats.errors.length||stats.unreadable?.length)throw Error(stats.errors[0]??stats.unreadable[0]);
        await rm(ram,{recursive:true,force:true});this.kept.delete(id);this.ramManifests.delete(id);this.jobJsonOnSsd.delete(id);});}
      catch(e){this.ramStats.errors++;console.error('Memory copy still not written back:',id,e.message);}}}
  // Records left in memory by an API-only restart: copied back where newer than the SSD (a newer SSD job.json is never replaced;
  // an unreadable memory job.json is not copied), then removed. Folders still being copied in (.entering-*) are partial: removed.
  async recoverRam(){const root=join(this.ram.root,'data');for(const name of await readdir(root)){const ram=join(root,name);
      if(/^[0-9a-f-]{36}\.entering-/.test(name)){await rm(ram,{recursive:true,force:true});continue;}if(!/^[0-9a-f-]{36}$/.test(name))continue;
      let readable=false;try{JSON.parse(await readFile(join(ram,'job.json'),'utf8'));readable=true;}catch{}
      if(!readable){console.error('Memory copy without a readable job.json kept for inspection:',ram);continue;}
      const stats=await syncTree(ram,join(this.config.dataDir,name),new Map(),{keep:keptRecords,skip:stagedFile,newerOnly:true});
      if(stats.errors.length){console.error('Memory copy kept after a failed recovery:',ram,stats.errors[0]);continue;}await rm(ram,{recursive:true,force:true});}}
  conversations(){const groups=new Map();const sorted=[...this.jobs.values()].sort((a,b)=>{const ka=a.createdAt||'',kb=b.createdAt||'';return ka<kb?-1:ka>kb?1:0;});for(const job of sorted){const id=job.conversationId||job.id,previous=groups.get(id);groups.set(id,{id,title:job.title||job.goal,goal:previous?.goal||job.goal,createdAt:previous?.createdAt||job.createdAt||'',updatedAt:job.finishedAt||job.startedAt||job.createdAt||'',status:job.status,achieved:typeof job.result?.achieved==='boolean'?job.result.achieved:null,latestJobId:job.id,messageCount:(previous?.messageCount||0)+1});}return [...groups.values()].sort((a,b)=>a.updatedAt<b.updatedAt?-1:a.updatedAt>b.updatedAt?1:0);}
  conversation(id){const jobs=[];for(const job of this.jobs.values())if((job.conversationId||job.id)===id)jobs.push(job);jobs.sort((a,b)=>{const ka=a.createdAt||'',kb=b.createdAt||'';return ka<kb?-1:ka>kb?1:0;});return jobs.length?{id,title:jobs.at(-1).title,jobs}:null;}
  reconnectDesktop(id,body){
    const job=this.jobs.get(id);if(!job)throw Object.assign(Error('Job not found'),{status:404});
    if(!['running','queued','waiting_user'].includes(job.status)||!job.options?.desktopSession)throw Object.assign(Error('再接続できるPC作業がありません'),{status:409});
    // Preserve the session ID captured by running workers. No cancellation,
    // requeue or model restart is needed to resume polling on a new GUI.
    return {...this.desktopBroker.reconnect(job.options.desktopSession,body),jobId:id,workspaceId:job.workspaceId};
  }
  async stageUploads(files, clientIp) {
    if (!this.uploads) throw Object.assign(Error('Staged uploads are not enabled'), { status: 503 });
    return this.uploads.stage(files, clientIp);
  }
  async removeStagedUpload(id, clientIp) {
    if (!this.uploads) throw Object.assign(Error('Staged uploads are not enabled'), { status: 503 });
    return this.uploads.remove(id, clientIp);
  }
  async interrupt(id,body,clientIp){const job=this.jobs.get(id);if(!job)throw Object.assign(Error('Job not found'),{status:404});const requestId=body?.requestId;if(typeof requestId!=='string'||!/^[A-Za-z0-9-]{1,80}$/.test(requestId))throw Error('Expected interruption requestId');const inlineFiles=body?.files!==undefined?validateAttachments(body.files):[];const uploadIds=Array.isArray(body?.uploadIds)?body.uploadIds:[];const rawText=(inlineFiles.length||uploadIds.length)&&(typeof body?.text!=='string'||!body.text.trim())?'添付したファイルを確認してください。':body?.text;const text=checkGoal(rawText);const previous=job.interruptions?.find(row=>row.id===requestId);if(previous){if(previous.text!==text)throw Object.assign(Error('Interruption ID was already used'),{status:409});return job;}const resolved=uploadIds.length&&this.uploads?await this.uploads.resolve(uploadIds,inlineFiles,clientIp):{files:inlineFiles,stagedIds:[]};const files=resolved.files;if(this.closing||job.cancelRequested||!['queued','running'].includes(job.status))throw Object.assign(Error('この依頼は実行中ではありません。同じチャットで続けて送信してください。'),{status:409});let saved=[];if(files.length){if(!this.workspace||!job.workspaceId)throw Error('Attachments require workspace mode');const wasActive=this.active?.id===id;try{saved=await putAttachments(this.workspace,job.workspaceId,files.map(({path,base64})=>({path,base64})));await this.uploads?.consume(resolved.stagedIds);job.attachments=[...(job.attachments||[]),...saved];}finally{if(!wasActive)await this.workspace.release(job.workspaceId).catch(()=>{});}}job.interruptions??=[];const stageStep=Number(job.stage?.match(/^agent:(\d+)$/)?.[1]||0),afterStep=Math.max(stageStep,0,...(job.activity||[]).map(row=>row.step||0));job.interruptions.push({id:requestId,text,createdAt:new Date().toISOString(),afterStep,status:'pending',...(saved.length?{attachments:saved}:{})});job.interruptRevision=(job.interruptRevision||0)+1;job.activityRevision=(job.activityRevision||0)+1;if(this.active?.id===id)this.active.controller.abort(new UserInterruption());await this.persist(job);return job;}
  async answer(id,body){const job=this.jobs.get(id);if(!job)throw Object.assign(Error('Job not found'),{status:404});if(!body||typeof body.questionId!=='string'||typeof body.answer!=='string'||!body.answer.trim()||body.answer.length>6000)throw Error('Expected questionId and answer');
    if(job.userAnswers?.[body.questionId]===body.answer&&job.status!=='waiting_user')return job;
    if(this.reconfiguring)throw Object.assign(Error('Model settings are changing'),{status:409});
    if(this.closing)throw Object.assign(Error('Shutting down'),{status:409});
    if(this.fileAccess?.has(job.conversationId))throw Object.assign(Error('Workspace file transfer is in progress'),{status:409});
    if(job.status!=='waiting_user'||job.question?.id!==body.questionId)throw Object.assign(Error('Question is no longer waiting for an answer'),{status:409});
    if(body.desktopSession!==undefined){if(!this.desktopBroker.available(body.desktopSession))throw Error('PC session is not connected');job.options.desktopSession=body.desktopSession;}
    else if((body.useSharedDesktop||job.options?.useSharedDesktop||job.options?.workMode==='pc_control')&&!this.desktopBroker.available(job.options?.desktopSession)){
      const shared=this.desktopBroker.sharedInfo?.();
      if(shared?.available)job.options.desktopSession=shared.id;
    }
    job.userAnswers??={};job.userAnswers[body.questionId]=body.answer;job.questionHistory??=[];job.questionHistory.push({...job.question,answer:body.answer});job.question=null;job.resumeState=true;job.status='queued';job.stage='queued';await this.persist(job);this.pending.push(id);this.kick();return job;
  }
  async submit(goal, options = {}, files=[],clientIp,uploadIds=[]) {
    const resolved=uploadIds?.length&&this.uploads?await this.uploads.resolve(uploadIds,files||[],clientIp):{files:validateAttachments(files||[]),stagedIds:[]};
    files=resolved.files;
    if(files.length&&(typeof goal!=='string'||!goal.trim()))goal='添付したファイルを確認してください。';
    goal = checkGoal(goal);
    const role=options?.modelRole??'planner';if(!['planner','worker'].includes(role))throw Error('Invalid modelRole');
    const profile=role==='worker'?this.config.modelProfiles?.worker:null;
    if(role==='worker' && !profile?.enabled)throw Error('実作業用モデルが設定されていません');
    const directive = applySlashDirective(goal, options);
    options = jobOptions({ ...options, ...directive.optionsPatch }, {...this.config,...profile});
    if(options.conversationId&&this.fileAccess?.has(options.conversationId))throw Object.assign(Error('Workspace file transfer is in progress'),{status:409});
    if(options.conversationId&&!options.parentJobId){const chat=this.conversation(options.conversationId);if(!chat)throw Error('Conversation not found');const previous=chat.jobs.at(-1);if(['running','queued','creating','waiting_user'].includes(previous.status))throw Object.assign(Error('Conversation has unfinished work or a pending question'),{status:409});options.parentJobId=previous.id;}
    if(options.execution==='workspace' && process.platform!=='linux')throw Error('Workspace jobs run on the Linux server');
    if(!options.desktopSession && (options.useSharedDesktop || options.workMode==='pc_control')){
      const shared=this.desktopBroker.sharedInfo?.();
      if(shared?.available){options.desktopSession=shared.id;if(!options.execution)options.execution='workspace';}
      else if(options.useSharedDesktop)throw Error('PC連携待機中のWindowsクライアントが見つかりません。PC側の「作業環境」で対象ウィンドウを選び「PC連携待機」をオンにしてください');
    }
    if(options.desktopSession && !this.desktopBroker.available(options.desktopSession))throw Error('PC session is not connected');
    if (options.parentJobId) {
      if(this.fileAccess?.has(this.jobs.get(options.parentJobId)?.conversationId))throw Object.assign(Error('Workspace file transfer is in progress'),{status:409});
      const parent = this.jobs.get(options.parentJobId);
      if (!parent?.result||['creating','queued','running','waiting_user'].includes(parent.status)) throw Error('parentJobId must refer to a completed job or a finished job with a final answer');
    }
    if (this.reconfiguring) throw Object.assign(Error('Model settings are changing'), { status: 409 });
    if (this.closing) throw Error('Shutting down');
    // Includes reservations while concurrent HTTP submissions are being persisted.
    if ([...this.jobs.values()].filter(x => ['creating', 'queued'].includes(x.status)).length >= this.config.maxQueue) throw Error('Queue is full');
    const parent = options.parentJobId ? this.jobs.get(options.parentJobId) : null;
    const job = { id: randomUUID(), conversationId:parent?.conversationId||parent?.id||randomUUID(), goal, modelName:profile?.name||'Qwen27', title: jobTitle(parent || { goal }), titleSource: parent?.titleSource === 'model' ? 'model' : 'fallback', options, status: 'creating', stage: 'queued', createdAt: new Date().toISOString(),activity:[],activityRevision:0 };
    if(options.execution==='workspace'||parent?.workspaceId)job.workspaceId=parent?.workspaceId || job.conversationId;
    if(options.selfMaintenance){
      if(this.access?.enabled&&!this.access.admin?.({ip:clientIp,system:!clientIp}))throw Object.assign(Error('管理元IPのみ自己保守モードを実行できます'),{status:403});
      if(process.env.QWEN_ALLOW_SELF_MAINTENANCE!=='1'&&!this.config.selfMaintenance)throw Error('Self-maintenance mode is not permitted');
      job.workspaceId='selfmod';
      job.selfMaintenance=true;
    }
    this.jobs.set(job.id, job);
    try {
      await this.access.claim(job.conversationId,clientIp||this.access.ownerIp);
      await mkdir(this.dir(job.id), { mode: 0o700 });
      if(files.length){if(!this.workspace||!job.workspaceId)throw Error('Attachments require workspace mode');try{job.attachments=await putAttachments(this.workspace,job.workspaceId,files.map(({path,base64})=>({path,base64})));await this.uploads?.consume(resolved.stagedIds);}finally{await this.workspace.release(job.workspaceId).catch(()=>{});}}
      if (this.closing || job.cancelRequested) { job.status = 'cancelled'; job.finishedAt = new Date().toISOString(); job.result = failureResult(Error(this.closing ? 'サービス停止により実行前に中断しました。' : 'ユーザーが処理を中断しました。'), { iterations: 0 }); await this.persist(job); return job; }
      job.status = 'queued';
      await this.persist(job);
      if (this.closing || job.cancelRequested) { job.status = 'cancelled'; job.finishedAt = new Date().toISOString(); job.result = failureResult(Error(this.closing ? 'サービス停止により実行前に中断しました。' : 'ユーザーが処理を中断しました。'), { iterations: 0 }); await this.persist(job); return job; }
      this.pending.push(job.id);
      this.kick();
      return job;
    } catch (e) { this.jobs.delete(job.id); await rm(this.dir(job.id), { recursive: true, force: true }).catch(() => {}); throw e; }
  }
  kick() {
    if (this.running || this.closing || !this.pending.length) return;
    this.running = this.drain().catch(e => {
      this.fatal = e; this.closing = true;
      console.error('Queue stopped:', e.message);
    }).finally(() => { this.running = null; this.kick(); });
  }
  async drain() {
    while (!this.closing && this.pending.length) {
      const job = this.jobs.get(this.pending.shift());
      if (job.status !== 'queued') continue;
      const controller = new AbortController();
      this.active = { id: job.id, controller };
      const jobPerfEntries = [];
      if (this.model?.perfStats) this.model.perfStats.activeCollector = jobPerfEntries;
      let waitingQuestion,requeue=false;job.status = 'running'; job.startedAt ??= new Date().toISOString();
      try {
        await this.enterRam(job);
        await this.persist(job);
        const profile=job.options.modelRole==='worker'?this.config.modelProfiles?.worker:null;
        const config = { ...this.config,...profile,...job.options };
        if (config.workMode === 'pc_control' || config.workMode === 'chat') config.requireTaskDecomposition = false;
        if (config.workMode === 'chat' && job.options.execution !== 'workspace') config.maxTasks = 1;
        if(profile&&config.plannerWorkPolicy!=='legacy'&&this.model.forConfig){let client;const planner=()=>client??=this.model.forConfig({...this.config,modelRole:'planner',lora:undefined});config.plannerAdvisorModel={config:{contextWindow:this.config.contextWindow},chat:(...args)=>planner().chat(...args),countToolPrompt:(...args)=>planner().countToolPrompt(...args)};}
        if(profile){config.lora=job.options.lora??((job.options.adapter??'none')==='none'?[]:await resolveAdapter(profile,job.options.adapter,this.model.forConfig({...config,lora:[]})));job.modelAdapter=job.options.adapter??'explicit-ids';await this.persist(job);}
        config.textClassifier=this.classifier;
        config.agentBudget={used:job.stepCount||0};config.userAnswers=job.userAnswers||{};config.resumeState=!!job.resumeState;
        config.interruptions=job.interruptions||[];for(const row of config.interruptions)if(row.status==='pending')row.status='applied';
        const extraContext=[];
        const comp=await this.loadCompaction(job.conversationId);
        if(comp?.summary)extraContext.push({user:'[過去の会話の圧縮サマリー (/compact)]',assistant:comp.summary});
        const memBlock=this.memory?.contextBlock?.();
        if(memBlock)extraContext.push({user:'[永続学習メモリ (/learn)]',assistant:memBlock});
        const histLimit=config.workMode==='chat'?12:6,uLimit=config.workMode==='chat'?800:700,aLimit=config.workMode==='chat'?1000:900;
        config.conversationContext=[...extraContext,...(this.conversation(job.conversationId)?.jobs||[]).filter(row=>row.id!==job.id&&row.result).slice(-histLimit).map(row=>({user:row.goal.slice(0,uLimit),assistant:row.result.review.final_answer.slice(0,aLimit)}))];
        config.workspaceId=job.workspaceId;config.desktopBroker=this.desktopBroker;
        if(job.attachments?.length)config.attachments=job.attachments;
        {
          const currentPaths=new Set((job.attachments||[]).map(att=>att.path));
          const pastMap=new Map();
          for(const row of (this.conversation(job.conversationId)?.jobs||[])){
            if(row.id===job.id||!Array.isArray(row.attachments))continue;
            for(const att of row.attachments){if(att?.path&&!currentPaths.has(att.path))pastMap.set(att.path,att);}
          }
          const pastAttachments=[...pastMap.values()].slice(-20);
          if(pastAttachments.length)config.pastAttachments=pastAttachments;
        }
        if (job.options?.parentJobId) config.chatTitle = job.title;
        if (job.options?.parentJobId) {
          const parent = this.jobs.get(job.options.parentJobId);
          config.previousWork = { goal: parent.goal, answer: parent.result.review.final_answer,
            feedback: parent.result.review.feedback, checks: parent.result.checks, achieved: parent.result.achieved,
            artifacts: parent.result.artifacts };
        }
        const model = this.model.forConfig ? this.model.forConfig(config) : this.model;
        const directedGoal=job.options.slashCommand?applySlashDirective(job.goal,job.options).goal:job.goal;
        const useFastChat=typeof model.chatText==='function'&&canUseFastChat({job,config,rawGoal:directedGoal});
        const engine=useFastChat?runFastChat:(job.options.execution==='workspace'?runAgent:this.engine);
        controller.signal.throwIfAborted();
        const currentSection=config.attachments?.length
          ?'【添付ファイル案内】\nユーザーから以下のファイルが提供され、作業場（/workspace）に配置されています:\n'+config.attachments.map(att=>`- /workspace/${att.path} (${/\.(png|jpe?g|gif|webp|bmp)$/i.test(att.path)?'画像ファイル':'ファイル'}, ${Math.round(att.bytes/1024)||1}KB)`).join('\n')+'\n※ 画像は 27B Vision（mmproj）にも入力されますが、27B Vision は装飾文字・細字・小さい文字を見誤りやすいため、通常の印刷文字は attachmentOcr（事前 GLM-OCR 結果）または WorkspaceFile.Ocr(path, pages="") を基準にしてください。ただし立体筆文字・強い装飾・牌などで OCR が不自然に文字化けしている場合は OCR に盲従せず 27B Vision の画像本体と突合して確認してください（画像確認だけの依頼で不要なシェルコマンドを実行しないでください）。'
          :'';
        const pastSection=config.pastAttachments?.length
          ?'【過去の会話で添付されたファイル】\n以下のファイルが過去のやり取りから作業場（/workspace）に残っています:\n'+config.pastAttachments.map(att=>`- /workspace/${att.path} (${/\.(png|jpe?g|gif|webp|bmp)$/i.test(att.path)?'画像ファイル':'ファイル'}, ${Math.round(att.bytes/1024)||1}KB)`).join('\n')+'\n※ 過去の画像は自動的にはビジョン入力や事前 OCR に含まれません。視覚確認には WorkspaceFile.ViewImage(path)、文字読み取りには WorkspaceFile.Ocr(path, pages="")（PDF は pages="1-5" 等）を必ず使用してください。'
          :'';
        const attachmentHeader=(currentSection||pastSection)
          ?[currentSection,pastSection].filter(Boolean).join('\n\n')+'\n\n【依頼内容】\n'
          :'';
        const rawGoal=job.options.execution==='workspace'?directedGoal:directedGoal+(config.interruptions.length?'\n\n追加指示（新しいものを優先）:\n'+config.interruptions.map(row=>row.text).join('\n\n'):'');
        const effectiveGoal=attachmentHeader+rawGoal;
        const result = await engine({ goal: effectiveGoal, rawGoal: directedGoal, config, dir: this.dir(job.id), model,
          ...(this.workspace?{workspace:this.workspace}:{}),
          onAnswer:async text=>{if(job.partialAnswer===text)return;job.partialAnswer=text;job.partialAnswerRevision=(job.partialAnswerRevision||0)+1;await this.persist(job,{urgent:false});},
          onBudget:async used=>{job.stepCount=used;await this.persist(job,{urgent:false});},
          onQuestion:async question=>{job.question=question;job.stage='waiting_user';await this.persist(job);throw new UserQuestionPending(question);},
          signal: controller.signal, onStage: async stage => { job.stage = stage; await this.persist(job,{urgent:false}); },
          onActivity: (entry,{transient=false}={})=>{updateActivity(job,entry);return transient?undefined:this.persist(job,{urgent:false});},
          onTitle: async value => {
            controller.signal.throwIfAborted();
            const title = chatTitle(value);
            if (!job.options?.parentJobId && title) { job.title = title; job.titleSource = 'model'; await this.persist(job,{urgent:false}); }
          },
        });
        if(controller.signal.reason instanceof UserInterruption)throw controller.signal.reason;
        job.status = controller.signal.aborted?'cancelled':'completed'; job.result = this.ssdPaths(job,result);
      } catch (e) {
        if(controller.signal.reason instanceof UserInterruption&&!job.cancelRequested&&!this.closing){requeue=true;job.resumeState=true;job.stage='interrupting';delete job.partialAnswer;job.partialAnswerRevision=(job.partialAnswerRevision||0)+1;stopActivity(job,'interrupted');}
        else if(e instanceof UserQuestionPending){waitingQuestion=e.question;job.stage='waiting_user';job.question=e.question;}
        else {job.status = controller.signal.aborted ? 'cancelled' : 'failed';job.error = e.message;job.result=failureResult(e,{iterations:job.stepCount||0});}
      } finally {
        if (this.model?.perfStats?.activeCollector === jobPerfEntries) this.model.perfStats.activeCollector = null;
      }
      {const timer=this.persistTimers.get(job.id);if(timer){clearTimeout(timer);this.persistTimers.delete(job.id);}}
      if(this.closing&&this.ramDirs.has(job.id))try{await this.writeJob(job);await this.queued(job.id,async()=>{if(this.ramDirs.has(job.id))this.count(await syncTree(this.ramDirs.get(job.id),join(this.config.dataDir,job.id),this.ramManifests.get(job.id)??new Map(),this.syncOptions(job.id)));});}catch(e){console.error('Records not written back before the workspace:',e.message);}
      if(job.workspaceId&&this.workspace&&this.workspace.currentRoot?.(job.workspaceId))try{const notice=this.workspace.notice(job.workspaceId);if(notice)job.storageNotice=notice;job.workspaceStorage=this.closing?await this.workspace.suspend(job.workspaceId):await this.workspace.release(job.workspaceId);}catch(e){job.storageError=e.message;}
      if(requeue){if(jobPerfEntries.length)job.perf=mergeJobPerf(job.perf,jobPerfEntries,{finalize:false});job.status='queued';job.stage='queued';this.active=null;await this.persist(job);this.pending.unshift(job.id);continue;}
      if(waitingQuestion)job.status='waiting_user';this.active=null;
      if(job.status==='waiting_user'&&jobPerfEntries.length)job.perf=mergeJobPerf(job.perf,jobPerfEntries,{finalize:false});
      if(job.status!=='waiting_user'){stopActivity(job,job.status==='completed'?'completed':job.status);job.finishedAt = new Date().toISOString();job.perf=mergeJobPerf(job.perf,jobPerfEntries,{createdAt:job.createdAt,startedAt:job.startedAt,finishedAt:job.finishedAt,finalize:true});}
      await this.persist(job);
      this.active = null;
      await this.leaveRam(job);
    }
  }
  async cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    job.cancelRequested=true;
    if (this.active?.id === id) this.active.controller.abort(Error('Cancelled by user'));
    else if (job.status === 'queued'||job.status==='waiting_user') {
      this.pending = this.pending.filter(x => x !== id);
      job.status = 'cancelled'; job.finishedAt = new Date().toISOString();
      job.perf = mergeJobPerf(job.perf, [], { createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt, finalize: true });
      job.result=failureResult(Error('ユーザーが処理を中断しました。'),{iterations:job.stepCount||0});stopActivity(job,'cancelled');
      await this.persist(job);
      // a job cancelled while requeued after an interruption still has its records in memory (review finding)
      await this.leaveRam(job);
    }
    return job;
  }
  async files(conversationId,{path,files,uploadIds,clientIp}={}) {
    const chat=this.conversation(conversationId);if(!chat)throw Error('Conversation not found');const latest=chat.jobs.at(-1);if(!this.workspace||!latest.workspaceId)throw Error('Workspace mode required');
    if(['running','queued','creating'].includes(latest.status)||this.fileAccess?.has(conversationId))throw Object.assign(Error('Workspace is busy'),{status:409});
    this.fileAccess??=new Set();this.fileAccess.add(conversationId);try{if(files||uploadIds?.length){const resolved=uploadIds?.length&&this.uploads?await this.uploads.resolve(uploadIds,files||[],clientIp):{files:validateAttachments(files||[]),stagedIds:[]};const stored=await putAttachments(this.workspace,latest.workspaceId,resolved.files.map(({path:p,base64})=>({path:p,base64})));await this.uploads?.consume(resolved.stagedIds);return stored;}if(path)return await getAttachment(this.workspace,latest.workspaceId,path);return await attachmentList(this.workspace,latest.workspaceId);}finally{await this.workspace.release(latest.workspaceId);this.fileAccess.delete(conversationId);}
  }
  async loadCompaction(conversationId) {
    if (!conversationId || !this.config?.dataDir) return null;
    try { return JSON.parse(await readFile(join(this.config.dataDir, 'compactions', `${conversationId}.json`), 'utf8')); }
    catch { return null; }
  }
  async compactConversation(conversationId, { focus = '' } = {}) {
    const chat = this.conversation(conversationId);
    if (!chat) throw Object.assign(Error('Conversation not found'), { status: 404 });
    const lines = [];
    for (const j of chat.jobs.slice(-16))
    {
      const ans = j.result?.review?.final_answer || j.error || j.status || '';
      const arts = (j.result?.artifacts || []).map(a => a.path).filter(Boolean).join(', ');
      lines.push(`- 依頼: ${String(j.goal || '').slice(0, 220)}\n  結果(${j.status}): ${String(ans).slice(0, 320)}${arts ? `\n  成果物: ${arts}` : ''}`);
    }
    let summary = (focus ? `焦点: ${focus}\n` : '') + lines.join('\n');
    if (this.model?.chat && !this.active)
    {
      try
      {
        const prompt = `${focus ? `重視する点: ${focus}\n\n` : ''}以下の会話履歴を日本語で簡潔（600文字以内）に要約してください:\n${summary.slice(0, 4000)}`;
        const out = await this.model.chat('会話履歴を簡潔に要約するアシスタントです。', prompt, null, { signal: AbortSignal.timeout(15000), maxTokens: 512 });
        const text = typeof out === 'string' ? out : (out?.final_answer || out?.content || out?.answer || '');
        if (text.trim()) summary = text.trim();
      }
      catch {}
    }
    const payload = { conversationId, summary: summary.slice(0, 2400), compactedJobs: chat.jobs.length, focus: String(focus || ''), updatedAt: new Date().toISOString() };
    if (this.config?.dataDir)
    {
      const dir = join(this.config.dataDir, 'compactions');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, `${conversationId}.json`);
      await writeFile(file + '.tmp', JSON.stringify(payload, null, 2), { mode: 0o600 });
      await rename(file + '.tmp', file);
    }
    return payload;
  }
  async close() {
    this.closing = true;
    this.scheduler?.close();
    this.active?.controller.abort(Error('Framework stopped'));
    if (this.running) await this.running;
    for (const id of this.pending) {
      const job = this.jobs.get(id);
      if (job.status === 'queued') { job.status = 'cancelled'; job.result=failureResult(Error('サービス停止により実行前に中断しました。')); job.finishedAt = new Date().toISOString(); await this.persist(job); }
    }
    this.pending = [];
    clearInterval(this.syncTimer);for(const timer of this.persistTimers.values())clearTimeout(timer);this.persistTimers.clear();
    for(const id of [...this.ramDirs.keys()])await this.leaveRam(this.jobs.get(id),{now:true});
    // a leave started elsewhere (cancel of a requeued job) may still be in its first write-back (Windows review 2)
    while(this.leaveCalls.size)await Promise.allSettled([...this.leaveCalls]);
    for(const entry of [...this.leaving.values()])await entry.run();
    await this.retryKept();
    await this.release();
  }
  async release() {
    if (this.lock) { await this.lock.close(); this.lock = null; await unlink(this.lockPath); }
  }
}
