import { createServer } from 'node:http';
import {createServer as createHttpsServer} from 'node:https';
import { gzipSync } from 'node:zlib';
import {adapterProfiles} from './adapters.mjs';
import {projectConversationForApi,projectJobForApi} from './api-projection.mjs';
import {ModelClient} from './model.mjs';
import {createAutoTune} from './autotune.mjs';
import {workModeCatalog} from './work-modes.mjs';
import {slashCommandCatalog} from './slash-commands.mjs';
import {resolveGpuCapabilities} from './gpu-info.mjs';
export function createApi(jobs, settings, {tls}={}) {
  const autoTune = jobs.autoTune || createAutoTune(jobs, settings);
  jobs.autoTune = autoTune;
  let perfCache = { at: 0, promise: null, value: null };
  return (tls?listener=>createHttpsServer({...tls,minVersion:'TLSv1.2'},listener):createServer)(async (req, res) => {
    function send(status, value)
    {
      const raw = Buffer.from(JSON.stringify(value));
      const acceptsGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
      const compressed = acceptsGzip && raw.length >= 2048 ? gzipSync(raw, { level: 1 }) : null;
      const useGzip = compressed && compressed.length < raw.length;
      const body = useGzip ? compressed : raw;
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(useGzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}),
      });
      res.end(body);
    }
    async function json() {
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw Object.assign(Error('Content-Type must be application/json'), { status: 415 });
      let size = 0; const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 3000000) throw Object.assign(Error('Body too large'), { status: 413 });
        chunks.push(chunk);
      }
      let value;
      try { value = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw Error('Invalid JSON'); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected JSON object');
      return value;
    }
    async function optionalJson() {
      let size = 0; const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 3000000) throw Object.assign(Error('Body too large'), { status: 413 });
        chunks.push(chunk);
      }
      if (!size) return {};
      let value;
      try { value = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw Error('Invalid JSON'); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected JSON object');
      return value;
    }
    try {
      // Direct HTTPS / local API use only. Reject cross-origin browser requests and DNS rebinding.
      const host = req.headers.host || '';
      let hostname = '';
      try { if (host) hostname = new URL('https://' + host).hostname; } catch { hostname = ''; }
      const allowed=tls?['127.0.0.1','localhost','[::1]',jobs.config?.https?.host,jobs.config?.https?.publicHost,...(jobs.config?.https?.publicHosts||[])].filter(Boolean):['127.0.0.1','localhost','[::1]'];
      if (!hostname || !allowed.includes(hostname) || req.headers.origin) return send(403, { error: 'Configured host without Origin only' });
      const access=jobs.access?.enabled?jobs.access:null,identity=access?.identity(req)||{ip:req.socket.remoteAddress,system:true};
      const requireAdmin=()=>{if(access&&!access.admin(identity))throw Object.assign(Error('管理元IPのみ実行できます'),{status:403});};
      const authorize=(id,options)=>access?.require(id,identity,options);
      const jobAccess=(id,write=false)=>{const job=jobs.jobs.get(id);if(job)authorize(job.conversationId||job.id,{write});return job;};
      const project=(job,options)=>{const projected=projectJobForApi(job,options);const value=access?access.projectJob(projected,identity):projected;return value&&!value.readOnly&&jobs.desktopBroker?.connection?{...value,pcConnection:jobs.desktopBroker.connection(job.options?.desktopSession)}:value;};
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') { if (access?.ownerOnly) requireAdmin(); const sharedDesktop=jobs.desktopBroker?.sharedInfo?(()=>{const s=jobs.desktopBroker.sharedInfo();return {available:s.available,windowTitle:s.windowTitle,computerName:s.computerName,busy:s.busy};})():{available:false,windowTitle:null,computerName:null,busy:false}; return send(jobs.fatal ? 503 : 200, { service: 'qwen27-framework', apiVersion: access?8:7, status: jobs.fatal ? 'error' : 'ok', active: jobs.active&&(!access||access.role(jobs.jobs.get(jobs.active.id)?.conversationId,identity))?jobs.active.id:null, queued: jobs.pending.length, model: jobs.config.model, reconfiguring: !!jobs.reconfiguring, clientIp:identity.ip,historyAccess:!!access,transport:tls?'https':'http',capabilities:{workspace:process.platform==='linux',desktop:!!jobs.desktopBroker,sharedDesktop,activity:true,interruptions:true,modelReasoning:true,conversations:true,userQuestions:true,unlimitedSteps:true,localCli:!!jobs.desktopBroker,search:'DuckDuckGo+Bing+X+GoogleMaps+News',textClassification:!!jobs.classifier?.enabled,ocr:jobs.config?.ocr?.enabled!==false,viewImage:true,visionAssist:jobs.config?.vision?.enabled!==false?'Florence-2+YOLOE+Geometry':false,stagedUploads:true,worker:!!jobs.config.modelProfiles?.worker?.enabled,workerFirst:!!jobs.config.modelProfiles?.worker?.enabled&&jobs.config.plannerWorkPolicy==='worker-first',planMode:true,autoTune:true,slashCommands:true,memory:true,scheduler:true,compact:true,modelRestart:true,gpu:resolveGpuCapabilities(jobs.config),workModes:workModeCatalog()},workspaceRoot:jobs.config.workspaceRoot }); }
      if (req.method === 'GET' && url.pathname === '/commands') { requireAdmin(); return send(200, { commands: slashCommandCatalog() }); }
      if(req.method==='GET'&&url.pathname==='/identity'){if(access?.ownerOnly)requireAdmin();return send(200,{ip:identity.ip,administrator:access?access.admin(identity):true});}
      if(req.method==='POST' && url.pathname==='/desktop/sessions' && jobs.desktopBroker){requireAdmin();return send(201,jobs.desktopBroker.create(await json()));}
      if(url.pathname==='/desktop/shared' && jobs.desktopBroker){
        requireAdmin();
        if(req.method==='GET')return send(200,jobs.desktopBroker.sharedInfo());
        if(req.method==='POST'){const body=await json();return send(200,body.enabled===false?jobs.desktopBroker.unregisterShared(body.id,body.token):jobs.desktopBroker.registerShared(body.id,body.token,{windowTitle:body.windowTitle,computerName:body.computerName}));}
      }
      const pc=url.pathname.match(/^\/desktop\/([0-9a-f-]{36})\/(poll|result|progress|close)$/);
      if(pc && req.method==='POST' && jobs.desktopBroker){
        const body=await json(),broker=jobs.desktopBroker;
        if(pc[2]==='poll'){
          if(Number(body?.waitMs)>0){
            const controller=new AbortController();
            const onResClose=()=>{if(!res.writableEnded)controller.abort(Error('Desktop poll disconnected'));};
            const onReqAborted=()=>controller.abort(Error('Desktop poll aborted'));
            res.on('close',onResClose);req.on('aborted',onReqAborted);
            try{
              const action=await broker.waitPoll(pc[1],body?.token,body.waitMs,controller.signal);
              if(controller.signal.aborted||res.writableEnded||res.destroyed)return;
              return send(200,{action});
            }finally{res.removeListener('close',onResClose);req.removeListener('aborted',onReqAborted);}
          }
          return send(200,{action:broker.poll(pc[1],body?.token)});
        }
        if(pc[2]==='close')return send(200,broker.close(pc[1],body.token));
        if(pc[2]==='progress')return send(200,broker.progress(pc[1],body.token,body.actionId,body.output));
        return send(200,broker.complete(pc[1],body.token,body.actionId,body.result));
      }
      if (url.pathname === '/settings' && settings) {
        if (req.method === 'GET') { requireAdmin(); return send(200, await settings.get()); }
        if (req.method === 'POST') {if(access&&!access.admin(identity))return send(403,{error:'モデル設定の変更は管理元IPだけが行えます'});return send(200, await settings.update(await json()));}
      }
      if (url.pathname === '/tune/status' && req.method === 'GET') {
        requireAdmin();
        return send(200, autoTune.status());
      }
      if (url.pathname === '/tune/auto' && req.method === 'POST') {
        if (access && !access.admin(identity)) return send(403, { error: '自動チューニングは管理元IPだけが行えます' });
        const body = await optionalJson();
        return send(200, await autoTune.start(body));
      }
      if (url.pathname === '/tune/apply' && req.method === 'POST') {
        if (access && !access.admin(identity)) return send(403, { error: 'チューニング結果の適用は管理元IPだけが行えます' });
        const body = await optionalJson();
        return send(200, await autoTune.apply(body.settings));
      }
      if (url.pathname === '/models/status' && jobs.modelManager) {
        if (req.method === 'GET') { requireAdmin(); return send(200, await jobs.modelManager.status()); }
      }
      if (url.pathname === '/models/perf' && req.method === 'GET') {
        requireAdmin();
        const now = Date.now();
        if (perfCache.value && now - perfCache.at < 2000) return send(200, perfCache.value);
        if (!perfCache.promise) {
          perfCache.promise = (async () => {
            const perfClient = jobs.model?.perf ? jobs.model : new ModelClient(jobs.config || {});
            const [perfData, serviceStatus] = await Promise.all([
              perfClient.perf(jobs.config || {}),
              jobs.modelManager ? jobs.modelManager.status().catch(() => null) : Promise.resolve(null),
            ]);
            const result = { ...perfData, ...(serviceStatus ? { serviceStatus } : {}) };
            perfCache = { at: Date.now(), promise: null, value: result };
            return result;
          })().catch(err => { perfCache.promise = null; throw err; });
        }
        return send(200, await perfCache.promise);
      }
      if (url.pathname === '/models/start' && jobs.modelManager) {
        if (req.method === 'POST') {
          if (access && !access.admin(identity)) return send(403, { error: 'モデルの起動は管理元IPだけが行えます' });
          if (jobs.reconfiguring || jobs.closing) return send(409, { error: 'モデル設定の変更中またはシャットダウン中です' });
          return send(200, await jobs.modelManager.start());
        }
      }
      if (url.pathname === '/models/stop' && jobs.modelManager) {
        if (req.method === 'POST') {
          if (access && !access.admin(identity)) return send(403, { error: 'モデルの停止は管理元IPだけが行えます' });
          if (jobs.reconfiguring || jobs.closing || jobs.active || jobs.pending?.length || [...(jobs.jobs?.values() || [])].some(j => ['creating', 'queued', 'running'].includes(j.status))) {
            return send(409, { error: '実行中または待機中のジョブがあるためモデルを停止できません' });
          }
          return send(200, await jobs.modelManager.stop());
        }
      }
      if (url.pathname === '/models/restart' && jobs.modelManager) {
        if (req.method === 'POST') {
          if (access && !access.admin(identity)) return send(403, { error: 'モデルの再起動は管理元IPだけが行えます' });
          if (jobs.reconfiguring || jobs.closing || jobs.active || jobs.pending?.length || [...(jobs.jobs?.values() || [])].some(j => ['creating', 'queued', 'running'].includes(j.status))) {
            return send(409, { error: '実行中または待機中のジョブがあるためモデルを再起動できません' });
          }
          return send(200, await jobs.modelManager.restart());
        }
      }
      if (url.pathname === '/memory' && jobs.memory) {
        if (req.method === 'GET') { requireAdmin(); return send(200, { items: jobs.memory.list() }); }
        if (req.method === 'POST') { requireAdmin(); return send(201, await jobs.memory.add(await json())); }
      }
      const memoryItem = url.pathname.match(/^\/memory\/([A-Za-z0-9_-]{4,64})$/);
      if (memoryItem && req.method === 'DELETE' && jobs.memory) {
        requireAdmin();
        const removed = await jobs.memory.remove(memoryItem[1]);
        return send(removed ? 200 : 404, removed ? { deleted: memoryItem[1] } : { error: 'Memory entry not found' });
      }
      if (url.pathname === '/schedules' && jobs.scheduler) {
        if (req.method === 'GET') { requireAdmin(); return send(200, { schedules: jobs.scheduler.list() }); }
        if (req.method === 'POST') {
          requireAdmin();
          const body = await json();
          if (body.conversationId) authorize(body.conversationId, { write: true });
          return send(201, await jobs.scheduler.create(body));
        }
      }
      const scheduleItem = url.pathname.match(/^\/schedules\/([A-Za-z0-9_-]{4,64})$/);
      if (scheduleItem && req.method === 'DELETE' && jobs.scheduler) {
        requireAdmin();
        const removed = await jobs.scheduler.remove(scheduleItem[1]);
        return send(removed ? 200 : 404, removed ? { deleted: scheduleItem[1] } : { error: 'Schedule not found' });
      }
      if(req.method==='POST' && url.pathname==='/classify'){
        requireAdmin();
        const body=await json();if(!jobs.classifier?.enabled)return send(503,{error:'文章分類モデルが設定されていません'});
        const controller=new AbortController();const disconnect=()=>{if(!res.writableEnded)controller.abort(Error('Classification client disconnected'));};res.once('close',disconnect);
        try{return send(200,await jobs.classifier.classify(body,{signal:controller.signal}));}finally{res.removeListener('close',disconnect);}
      }
      if(req.method==='GET' && url.pathname==='/model-profiles'){requireAdmin();return send(200,{planner:{name:'Qwen27',model:jobs.config.model,contextWindow:jobs.config.contextWindow,maxTokens:jobs.config.maxTokens},...jobs.config.modelProfiles});}
      if(req.method==='GET' && url.pathname==='/worker/adapters'){
        requireAdmin();
        const profile=jobs.config.modelProfiles?.worker;if(!profile?.enabled)return send(503,{error:'実作業用モデルが設定されていません'});
        return send(200,await jobs.model.forConfig({...jobs.config,...profile}).loraAdapters());
      }
      if(req.method==='GET'&&url.pathname==='/worker/adapter-profiles'){
        requireAdmin();
        const profile=jobs.config.modelProfiles?.worker;if(!profile?.enabled)return send(503,{error:'実作業用モデルが設定されていません'});
        return send(200,adapterProfiles(profile,await jobs.model.forConfig({...jobs.config,...profile}).loraAdapters()));
      }
      if(req.method==='GET'&&url.pathname==='/conversations')return send(200,access?access.list(jobs.conversations(),identity):jobs.conversations());
      const sharing=url.pathname.match(/^\/conversations\/([0-9a-f-]{36})\/access$/);if(sharing&&access){if(!jobs.conversation(sharing[1]))return send(404,{error:'Conversation not found'});if(req.method==='GET')return send(200,access.policy(sharing[1],identity));if(req.method==='POST')return send(200,await access.share(sharing[1],identity,await json()));}
      const conversation=url.pathname.match(/^\/conversations\/([0-9a-f-]{36})$/);if(req.method==='GET'&&conversation){const value=jobs.conversation(conversation[1]);const projected=value?projectConversationForApi(value):null;return send(value?200:404,projected?(access?access.projectConversation(projected,identity):projected):{error:'Conversation not found'});}
      const compactConv=url.pathname.match(/^\/conversations\/([0-9a-f-]{36})\/compact$/);if(req.method==='POST'&&compactConv){authorize(compactConv[1],{write:true});return send(200,await jobs.compactConversation(compactConv[1],await optionalJson()));}
      const clientIp=identity.system?access?.ownerIp:identity.ip;
      if(req.method==='POST'&&url.pathname==='/uploads'){if(access?.ownerOnly)requireAdmin();return send(201,await jobs.stageUploads((await json()).files,clientIp));}
      const stagedUpload=url.pathname.match(/^\/uploads\/([A-Za-z0-9_-]{8,80})$/);
      if(stagedUpload&&req.method==='DELETE'){if(access?.ownerOnly)requireAdmin();return send(200,await jobs.removeStagedUpload(stagedUpload[1],clientIp));}
      const files=url.pathname.match(/^\/conversations\/([0-9a-f-]{36})\/files$/);if(files){authorize(files[1],{write:true});if(req.method==='POST'){const body=await json();return send(201,await jobs.files(files[1],{files:body.files,uploadIds:body.uploadIds,clientIp}));}if(req.method==='GET')return send(200,await jobs.files(files[1],{path:url.searchParams.get('path')}));}
      const answer=url.pathname.match(/^\/jobs\/([0-9a-f-]{36})\/answer$/);if(req.method==='POST'&&answer){jobAccess(answer[1],true);return send(202,project(await jobs.answer(answer[1],await json())));}
      const reconnect=url.pathname.match(/^\/jobs\/([0-9a-f-]{36})\/desktop$/);if(req.method==='POST'&&reconnect){jobAccess(reconnect[1],true);return send(200,jobs.reconnectDesktop(reconnect[1],await json()));}
      const interruption=url.pathname.match(/^\/jobs\/([0-9a-f-]{36})\/interrupt$/);if(req.method==='POST'&&interruption){jobAccess(interruption[1],true);return send(202,project(await jobs.interrupt(interruption[1],await json(),clientIp)));}
      if (req.method === 'GET' && url.pathname === '/jobs') return send(200, [...jobs.jobs.values()].filter(job=>!access||access.role(job.conversationId||job.id,identity)).map(({ id, conversationId, goal, title, titleSource, status, stage, createdAt }) => ({ id, conversationId, goal, title, titleSource, status, stage, createdAt })));
      const match = url.pathname.match(/^\/jobs\/([0-9a-f-]{36})(\/cancel)?$/);
      if (match && req.method === 'GET' && !match[2]) {
        const job = jobAccess(match[1]);
        const full = url.searchParams.get('full') === '1';
        return send(job ? 200 : 404, job?project(job, { full }):{ error: 'Job not found' });
      }
      if (match && req.method === 'POST' && match[2]) {
        jobAccess(match[1],true);const job = await jobs.cancel(match[1]);
        return send(job ? 200 : 404, job?project(job):{ error: 'Job not found' });
      }
      if (req.method === 'POST' && url.pathname === '/jobs') {
        const body = await json();
        if (body.options?.selfMaintenance) requireAdmin();
        if (!body.options?.conversationId && !body.options?.parentJobId && access?.ownerOnly) requireAdmin();
        if(body.options?.conversationId)authorize(body.options.conversationId,{write:true});if(body.options?.parentJobId)jobAccess(body.options.parentJobId,true);
        const job = await jobs.submit(body.goal, body.options,body.files||[],clientIp,body.uploadIds||[]);
        return send(202, { id: job.id, conversationId:job.conversationId, title: job.title, titleSource: job.titleSource, status: job.status, options: job.options,workspaceId:job.workspaceId });
      }
      send(404, { error: 'Route not found' });
    } catch (e) { if (!res.headersSent) send(e.status || (e.message === 'Queue is full' ? 429 : 400), { error: e.message }); }
  });
}
