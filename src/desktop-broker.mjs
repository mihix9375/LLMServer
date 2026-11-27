import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import {win32} from 'node:path';
import {localEditTools,editOperation} from './local-tools.mjs';
export const desktopTools=['desktop.observe','desktop.screenshot','desktop.video','desktop.click','desktop.click_at','desktop.drag','desktop.type','desktop.key','desktop.hold_key','desktop.scroll','desktop.sequence','desktop.sustain','desktop.release'];
export const localTools=['local.list','local.read','local.write','local.run'];
// v64-1: the protocol-3 operations behind LocalFile.FetchFromServer / WorkspaceFile.FetchFromPC (src/fetch.mjs); never a session tool themselves
export const transferOperations=['local.put','local.get','local.put_abort'];
export class DesktopBroker {
  constructor({timeoutMs=45000}={}){this.sessions=new Map();this.timeoutMs=timeoutMs;this.shared=null;}
  create({tools=desktopTools,windowTitle=''}={},id=randomUUID()){
    const maxTools=desktopTools.length+localTools.length;
    if(!Array.isArray(tools)||!tools.length||tools.length>maxTools||tools.some(tool=>![...desktopTools,...localTools].includes(tool)))throw Error('Invalid PC capabilities');
    if(this.sessions.size>=16&&!this.sessions.has(id)){
      for(const [sid,s] of this.sessions)if(!s.pending&&!this.available(sid))this.sessions.delete(sid);
      if(this.sessions.size>=16)throw Error('Too many PC sessions');
    }
    const token=randomBytes(24).toString('hex');this.sessions.set(id,{token,tools:[...new Set(tools)],windowTitle:String(windowTitle||'').slice(0,200),seen:Date.now()});return {id,token};
  }
  capabilities(id){if(!this.available(id))return [];const session=this.sessions.get(id),tools=[...session.tools];if(session.protocol>=2){if(tools.includes('local.read'))tools.push('local.search');if(tools.includes('local.write')){tools.splice(tools.indexOf('local.write'),1);tools.push('local.create');if(tools.includes('local.read'))tools.push(...localEditTools.filter(tool=>tool!=='local.create'));}}if(tools.includes('local.run'))tools.push('local.expect');const out=tools.includes('local.list')?[...tools,'local.info']:tools;
    // v64-1: the Fetch tools need the protocol-3 helper (local.put / local.get, GUI v66); writing to the PC needs the write permission, reading from it the read permission
    if(session.protocol>=3){if(session.tools.includes('local.write'))out.push('local.fetch');if(session.tools.includes('local.read'))out.push('workspace.fetch');}return out;}
  async environment(id,signal){
    if(!this.available(id)||!this.sessions.get(id).tools.includes('local.list'))return {connected:false,kind:'user-pc',reason:'PCのGUI接続またはlocal.listの許可がありません'};
    const session=this.sessions.get(id);if(session.environment)return {...session.environment,connected:true};
    try{return await this.perform(id,'local.info',{},signal);}catch(e){signal?.throwIfAborted();return {connected:false,kind:'user-pc',reason:e.message};}
  }
  auth(id,token){const s=this.sessions.get(id);if(!s || typeof token!=='string' || Buffer.byteLength(token)!==Buffer.byteLength(s.token) || !timingSafeEqual(Buffer.from(token),Buffer.from(s.token)))throw Error('PC操作セッションが無効です');s.seen=Date.now();return s;}
  available(id){const s=this.sessions.get(id);return !!s && Date.now()-s.seen<120000;}
  connection(id){const s=this.sessions.get(id);return {required:!!id,connected:!!id&&this.available(id),pending:!!s?.pending};}
  reconnect(id,options){
    if(typeof id!=='string'||!/^[0-9a-f-]{36}$/.test(id))throw Error('Invalid PC session id');
    const previous=this.sessions.get(id);
    if(previous?.pending||this.available(id))throw Object.assign(Error('PC接続は使用中です。別の接続で実行中の操作は引き継げません'),{status:409});
    // A job-authorized caller may renew an abandoned session, but never replay
    // an in-flight operation or inherit stale file revisions/capabilities.
    return this.create(options,id);
  }
  poll(id,token){return this.auth(id,token).pending?.action||null;}
  waitPoll(id,token,waitMs=0,signal=null){
    const s=this.auth(id,token);
    const clamped=Math.min(20000,Math.max(0,Number(waitMs)||0));
    if(signal?.aborted)return Promise.resolve(null);
    if(clamped<=0||s.pending?.action)return Promise.resolve(this.poll(id,token));
    if(s.pollWaiter){const prev=s.pollWaiter;s.pollWaiter=null;prev(null);}
    return new Promise(resolve=>{
      let settled=false;
      const finish=val=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);if(s.pollWaiter===finish)s.pollWaiter=null;s.seen=Date.now();resolve(val);};
      const onAbort=()=>finish(null);
      const timer=setTimeout(()=>finish(null),clamped);
      timer.unref?.();
      s.pollWaiter=finish;
      signal?.addEventListener('abort',onAbort,{once:true});
    });
  }
  complete(id,token,actionId,result){
    const s=this.auth(id,token);if(s.ack===actionId||s.retired?.has(actionId))return {accepted:true};
    if(!s.pending || s.pending.action.id!==actionId)throw Error('Stale PC action');
    const pending=s.pending;s.pending=null;s.ack=actionId;
    // v64-1: a file a Fetch replaced on the PC must be read again before a line edit (its old revision would still pass the gate)
    if(pending.action.tool==='local.put'&&pending.action.args?.final&&!result?.error){const landed=typeof result?.absolutePath==='string'&&win32.isAbsolute(result.absolutePath)?result.absolutePath:win32.resolve(s.environment?.workspaceRoot??s.workspaceRoot??'',String(pending.action.args.path??''));s.versions?.delete(win32.resolve(landed).toLowerCase());}s.retired??=new Set();s.retired.add(actionId);while(s.retired.size>32)s.retired.delete(s.retired.values().next().value);
    if(result?.error)pending.reject(Object.assign(Error('PC: '+String(result.error).slice(0,500)),{toolResult:{...result}}));else{
      if(result?.localProtocol>=2)s.protocol=result.localProtocol;
      if(typeof result?.workspaceRoot==='string')s.workspaceRoot=result.workspaceRoot;
      const rawPath=result?.absolutePath??result?.path??pending.action.args?.path;
      const absolute=typeof rawPath==='string'&&(win32.isAbsolute(rawPath)||(s.environment?.workspaceRoot??s.workspaceRoot))?win32.resolve(s.environment?.workspaceRoot??s.workspaceRoot??'',rawPath):null;
      if(pending.action.tool==='local.read'&&typeof absolute==='string'){s.readFiles??=new Set();s.readFiles.add(win32.resolve(absolute).toLowerCase());}
      if(typeof result?.version==='string'&&/^[a-f0-9]{64}$/.test(result.version)&&typeof absolute==='string'&&win32.isAbsolute(absolute)){
       s.versions??=new Map();const key=win32.resolve(absolute).toLowerCase(),old=s.versions.get(key),revision=old?.version===result.version?old.revision:'r'+(s.revision=(s.revision||0)+1);s.versions.set(key,{version:result.version,revision,fromRead:pending.action.tool==='local.read'});while(s.versions.size>256)s.versions.delete(s.versions.keys().next().value);result={...result,revision};
      }pending.resolve(result);
    }
    return {accepted:true};
  }
  progress(id,token,actionId,output){
    const s=this.auth(id,token);if(s.retired?.has(actionId))return {accepted:true,ignored:true};if(!s.pending || s.pending.action.id!==actionId)throw Error('Stale PC action');
    if(s.pending.action.tool!=='local.run')throw Error('Only local commands produce progress');
    const patch={stdout:String(output?.stdout??'').slice(0,16000),stderr:String(output?.stderr??'').slice(0,8000),truncated:!!output?.truncated};
    s.pending.onProgress?.(patch);return {accepted:true};
  }
  close(id,token){const s=this.auth(id,token);if(s.pollWaiter){const wake=s.pollWaiter;s.pollWaiter=null;wake(null);}s.pending?.reject(Error('PC操作を終了しました'));this.sessions.delete(id);if(this.shared?.id===id)this.shared=null;return {closed:true};}
  registerShared(id,token,{windowTitle='',computerName=''}={}){
    const s=this.auth(id,token);
    const title=String(windowTitle||'').slice(0,200);
    if(title)s.windowTitle=title;
    this.shared={id,windowTitle:title,computerName:String(computerName||'').slice(0,80),registeredAt:new Date().toISOString()};
    return {shared:true,id,windowTitle:this.shared.windowTitle,computerName:this.shared.computerName};
  }
  windowTitle(id){
    if(this.shared?.id===id&&this.shared.windowTitle)return this.shared.windowTitle;
    return this.sessions.get(id)?.windowTitle||'';
  }
  unregisterShared(id,token){
    this.auth(id,token);
    if(this.shared?.id===id)this.shared=null;
    return {shared:false};
  }
  sharedInfo(){
    if(!this.shared)return {available:false,id:null,windowTitle:null,computerName:null,busy:false};
    if(!this.available(this.shared.id)){this.shared=null;return {available:false,id:null,windowTitle:null,computerName:null,busy:false};}
    const s=this.sessions.get(this.shared.id);
    return {available:true,id:this.shared.id,windowTitle:this.shared.windowTitle,computerName:this.shared.computerName,busy:!!s?.pending};
  }
  async perform(id,tool,args,signal,onProgress){
    signal?.throwIfAborted();if(!this.available(id))throw Error('PC操作が許可されていないか、GUIが切断されています');
    const s=this.sessions.get(id),info=tool==='local.info',edit=localEditTools.includes(tool),modern=edit||tool==='local.search',transfer=transferOperations.includes(tool);
    if(modern&&!(s.protocol>=2))throw Error('この操作には新しいPCヘルパーが必要です');
    if(transfer&&!(s.protocol>=3))throw Error('ファイルの受け渡しには protocol 3 の PC ヘルパー（GUI v66）が必要です');
    const permitted=transfer?s.tools.includes(tool==='local.get'?'local.read':'local.write'):info?s.tools.includes('local.list'):edit?s.tools.includes('local.write')&&(tool==='local.create'||s.tools.includes('local.read')):tool==='local.search'?s.tools.includes('local.read'):s.tools.includes(tool);
    if(!permitted)throw Error('このPC操作は許可されていません');if(s.pending)throw Error('PC action is already pending');
    if(tool==='local.replace'){
     const stripLines=t=>typeof t==='string'?t.replace(/^\s*\d+\s*[|:]\s?/gm,''):t;
     if(typeof args.oldText==='string'&&/^\s*\d+\s*[|:]\s?/m.test(args.oldText)){
      args={...args,oldText:stripLines(args.oldText),...(typeof args.newText==='string'&&/^\s*\d+\s*[|:]\s?/m.test(args.newText)?{newText:stripLines(args.newText)}:{})};
     }
    }
    let effectiveTool=tool;
    if(tool==='local.create'){
     const key=win32.resolve(s.environment?.workspaceRoot??s.workspaceRoot??'',args.path??'').toLowerCase();
     if(args.overwrite===true||s.readFiles?.has(key)||s.versions?.has(key)){
      effectiveTool='local.write';
     }
    }
    if(edit&&effectiveTool!=='local.create'&&effectiveTool!=='local.write'){
     const key=win32.resolve(s.environment?.workspaceRoot??s.workspaceRoot??'',args.path??'').toLowerCase(),snapshot=s.versions?.get(key);
     if(snapshot&&args.revision!==snapshot.revision&&(tool==='local.replace'||snapshot.fromRead)){
      args={...args,revision:snapshot.revision};
     }
     if(!snapshot||args.revision!==snapshot.revision)throw Object.assign(Error('編集対象の版が一致しません。LocalFile.Read で最新のrevisionと行番号を取得してください'),{toolResult:{error:'編集対象の版が一致しません。local.readで最新のrevisionと行番号を取得してください',code:'STALE_REVISION',changed:false,executed:false,readRequired:true}});
     args={...args,operation:editOperation(tool),expectedVersion:snapshot.version};
    }
    return new Promise((resolve,reject)=>{
      const finish=(fn,value)=>{if(s.pending?.action?.id){s.retired??=new Set();s.retired.add(s.pending.action.id);while(s.retired.size>32)s.retired.delete(s.retired.values().next().value);}clearTimeout(timer);signal?.removeEventListener('abort',abort);s.pending=null;fn(value);};
      if(tool==='local.run'&&args.timeoutSeconds!==undefined&&(!Number.isInteger(args.timeoutSeconds)||args.timeoutSeconds<1||args.timeoutSeconds>3600)){reject(Error('timeoutSeconds must be between 1 and 3600'));return;}
      const abort=()=>finish(reject,signal.reason);const timer=setTimeout(()=>finish(reject,Error('PC操作がタイムアウトしました')),tool==='local.run'?Math.max(this.timeoutMs,((args.timeoutSeconds||120)+15)*1000):this.timeoutMs);
      s.pending={action:{id:randomUUID(),tool:info?'local.list':edit&&effectiveTool!=='local.create'&&effectiveTool!=='local.write'?'local.edit':effectiveTool,args:info?{path:'.',includeHidden:false}:args},onProgress,resolve:value=>{
        if(info){if(typeof value?.workspaceRoot!=='string'||!value.workspaceRoot){finish(reject,Error('PCの作業フォルダー情報が返りませんでした'));return;}
          const shell=typeof value.shell==='string'&&value.shell.trim()?value.shell.trim():'PowerShell';
          const shellMajor=Number.isInteger(value.shellMajor)?value.shellMajor:undefined;
          const shellVersion=typeof value.shellVersion==='string'&&value.shellVersion.trim()?value.shellVersion.trim():undefined;
          s.environment={kind:'user-pc',platform:'windows',shell,...(shellMajor!==undefined?{shellMajor}:{}),...(shellVersion?{shellVersion}:{}),localProtocol:value.localProtocol??1,computerName:typeof value.computerName==='string'?value.computerName:undefined,workspaceRoot:value.workspaceRoot,readOnlyRoots:Array.isArray(value.readOnlyRoots)?value.readOnlyRoots:[],relativePathBase:'.',serverWorkspaceIsDifferent:true,administrator:!!value.administrator,winget:!!value.winget,networkPolicy:value.networkPolicy||'download_allowed',internetDownload:value.internetDownload??true,allowUpload:value.allowUpload??false};value={...s.environment,connected:true};}
        finish(resolve,value);
      },reject:error=>finish(reject,error)};
      if(s.pollWaiter){const wake=s.pollWaiter;s.pollWaiter=null;wake(s.pending.action);}
      signal?.addEventListener('abort',abort,{once:true});
    });
  }
}
