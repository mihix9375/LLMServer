import { mkdir, lstat, readdir, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import { resolve, join, dirname, relative, sep, basename } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { WorkspaceStorage } from './storage.mjs';
import {fileDiff} from './file-diff.mjs';
import {LinuxImage} from './linux-rootfs.mjs';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// v57.1 (user 10-27 22:0x): commands may use the E cores 12-15 at 400% while the API and the models stay on 12-13. workCpus and
// workCpuQuota from the config; without them, the API's own CPUs and 200% as before.
export function commandCpus(config,status){if(config.workCpus)return {affinity:'CPUAffinity='+config.workCpus.replaceAll(',',' '),quota:config.workCpuQuota||'200%'};return {affinity:workspaceCpuAffinity(status),quota:config.workCpuQuota||'200%'};}
export function workspaceCpuAffinity(status){
 const mask=status.match(/^Cpus_allowed_list:\s*([0-9,-]+)\s*$/m)?.[1];
 if(!mask||!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(mask))throw Error('Cannot determine allowed workspace CPUs');
 return 'CPUAffinity='+mask.replaceAll(',',' ');
}
export async function checkedPath(root,path='.') {
  if(typeof path!=='string' || path.length>160 || (path!=='.' && (!/^[A-Za-z0-9_./-]+$/.test(path) || path.split('/').some(p=>!p || p==='.' || p==='..'))))throw Error('Use a relative workspace path without traversal');
  const target=resolve(root,path);if(target!==root && !target.startsWith(root+sep))throw Error('Path escapes workspace');
  let current=root;
  for(const part of relative(root,target).split(sep).filter(Boolean)){
    current=join(current,part);try{if((await lstat(current)).isSymbolicLink())throw Error('Workspace symlinks are not supported');}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  return target;
}
// v58: image={lower,upper,work} (src/linux-rootfs.mjs) runs the command in the Linux image: the extracted folder is the read-only base
// of / and upper/work (one file system, in the memory area) take the writes, which later commands of the workspace still see. uid 0
// like WSL, still no network. The framework's own node stays reachable: /nix/store read-only (or just its folder when it is not a
// store path) and first in PATH, so `node` is the framework's v24, not an old one from apt.
const IMAGE_PATH=':/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
export function sandboxArgs(root,command,cwd='.',nodeBin=dirname(process.execPath),image=null) {
  const chdir=['--chdir',cwd==='.'?'/workspace':'/workspace/'+cwd];
  if(image)return ['--unshare-all','--die-with-parent','--new-session','--overlay-src',image.lower,'--overlay',image.upper,image.work,'/','--uid','0','--gid','0',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp',...(nodeBin.startsWith('/nix/store/')?['--ro-bind','/nix/store','/nix/store']:['--ro-bind',nodeBin,nodeBin]),
    '--bind',root,'/workspace',...chdir,'--clearenv','--setenv','HOME','/workspace/.home','--setenv','PATH',nodeBin+IMAGE_PATH,'--setenv','LANG','C.UTF-8',
    '--','/bin/bash','-c',command];
  return ['--unshare-all','--die-with-parent','--new-session','--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib','/lib64',
    '--ro-bind','/nix/store','/nix/store','--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/home','--dir','/etc',
    '--bind',root,'/workspace',...chdir,'--clearenv','--setenv','HOME','/workspace/.home','--setenv','PATH',nodeBin+':/usr/bin:/bin','--setenv','LANG','C.UTF-8',
    '--','/bin/bash','-c',command];
}
// bwrap refused the mount before it ran anything: stderr is that one line and nothing else, stdout is empty, and the attempt ended at once
// (a command that merely prints such a line, or has run for a while, is never run again)
const overlayBusy=(result,ms,quickMs)=>result?.exitCode!==0&&!result?.stdout&&ms<quickMs&&/^bwrap: Can't make overlay mount [^\n]*Device or resource busy$/.test(String(result?.stderr).trim());
export class Workspace {
  constructor(config,{runner,ram}={}){this.root=resolve(config.workspaceRoot);this.runner=runner;this.slice=config.workSlice||null;this.cpuConfig={workCpus:config.workCpus,workCpuQuota:config.workCpuQuota};this.timeoutMs=config.workspaceTimeoutMs||120000;this.storage=new WorkspaceStorage(config,{ram});
    this.image=config.linuxRootfs?new LinuxImage(config.linuxRootfs):null;this.imageNotices=new Map();this.busyWaitMs=25;this.busyQuickMs=1000;this.lanes=new Map();}
  currentRoot(id){return this.storage.current(id);}
  get nvmeEnabled(){return this.storage.nvmeEnabled;}
  async accelerate(id,tier){const result=await this.storage.tier(id,tier);return {...result,path:'/workspace'};}
  // v58: the Linux overlay of a workspace lives while it is open; it goes when the workspace is released or suspended (also when that fails)
  async release(id){if(id==='selfmod')return;try{return await this.storage.release(id);}finally{await this.dropImage(id);}}
  async suspend(id){if(id==='selfmod')return;try{return await this.storage.suspend(id);}finally{await this.dropImage(id);}}
  async dropImage(id){this.imageNotices.delete(id);if(this.image&&uuid.test(id))await this.image.discard(id).catch(e=>console.error('Linux overlay not removed:',id,e.message));}
  // at API start (the instance lock is held): the overlays of an earlier run are not needed
  async recover(){if(this.image){await this.image.cleanup();const status=await this.image.status();console.error('Linux image:',status.ready?status.label+' '+status.sha.slice(0,12):'not ready ('+status.reason+'); commands run as before');}return this.storage.recover();}
  // what the job's storage notice says: the memory/SSD notice of the storage and, once per open workspace, that the Linux image was not ready
  notice(id){return [this.storage.notices?.get(id),this.imageNotices.get(id)].filter(Boolean).join('。')||undefined;}
  // the Linux image when it is ready (for the models' environment text), else null
  async imageInfo(){if(!this.image)return null;const status=await this.image.status();return status.ready?{label:status.label}:null;}
  workspaceId(root){if(root===(process.env.QWEN_SELFMOD_PATH||resolve(dirname(fileURLToPath(import.meta.url)), '..')))return 'selfmod';return [...this.storage.active].find(([,path])=>path===root)?.[0]??(uuid.test(basename(root))?basename(root):null);}
  // the overlay for this command, or null (today's sandbox) while the image is not ready, with one notice per open workspace
  async imageFor(id){
    if(!this.image || id==='selfmod')return null;
    const {overlay,reason}=id?await this.image.prepare(id):{reason:'作業場を特定できません'};
    if(overlay)return overlay;
    if(id&&!this.imageNotices.has(id))this.imageNotices.set(id,'Linux イメージの準備ができていないため、従来の環境で実行しました（'+reason+'）');
    return null;
  }
  async open(id){
    if(id==='selfmod'){
      const target=process.env.QWEN_SELFMOD_PATH||resolve(dirname(fileURLToPath(import.meta.url)), '..');
      await mkdir(join(target,'.home'),{recursive:true,mode:0o700});
      return target;
    }
    if(!uuid.test(id))throw Error('Invalid workspace ID');
    await mkdir(this.root,{recursive:true,mode:0o700});
    if(await realpath(this.root)!==this.root)throw Error('Workspace root must not contain symlinks');
    const root=await this.storage.open(id);try{if((await lstat(root)).isSymbolicLink())throw Error('Workspace must not be a symlink');}catch(e){if(e.code!=='ENOENT')throw e;}
    await mkdir(root,{recursive:true,mode:0o700});await checkedPath(root,'.home');await mkdir(join(root,'.home'),{recursive:true,mode:0o700});return root;
  }
  async list(root,path='.'){
    const entries=await readdir(await checkedPath(root,path),{withFileTypes:true});
    return entries.slice(0,200).map(e=>({name:e.name,type:e.isSymbolicLink()?'symlink':e.isDirectory()?'directory':'file'}));
  }
  async read(root,path){const file=await checkedPath(root,path);const s=await lstat(file);if(!s.isFile() || s.size>65536)throw Error('Read a regular text file up to 64 KiB');return {content:await readFile(file,'utf8')};}
  async checks(root,checks=[]){return Promise.all(checks.map(async check=>{try{const file=await checkedPath(root,check.path);let s;try{s=await lstat(file);}catch(e){if(e.code==='ENOENT'&&check.type==='file_absent')return {...check,passed:true};throw e;}const passed=s.isFile()&&(check.type==='file_exists'||check.type==='file_contains'&&s.size<=65536&&(await readFile(file,'utf8')).includes(check.text));return {...check,passed};}catch(e){return {...check,passed:false,error:e.message};}}));}
  async write(root,path,text){const id=this.storage.ramEnabled?[...this.storage.active].find(([,p])=>p===root)?.[0]:null;let original=null;
    if(id)try{const info=await lstat(await checkedPath(root,path));if(info.isFile()&&info.size<=65536)original=await readFile(await checkedPath(root,path));}catch{}
    try{return await this.writeFile(root,path,text);}catch(e){if(e.code!=='ENOSPC'||!id)throw e;
      const notice=await this.storage.checkRam(id,{force:true,again:false});const next=this.storage.current(id);if(!notice||next===root)throw e;
      const file=await checkedPath(next,path);if(original)await writeFile(file,original,{mode:0o600});else await rm(file,{force:true});
      return {...await this.writeFile(next,path,text),storage:notice};}}
  async replace(root,path,oldText,newText){
    const file=await checkedPath(root,path);if(file===root)throw Error('Specify a filename');
    const s=await lstat(file);if(!s.isFile()||s.size>65536)throw Error('Read a regular text file up to 64 KiB');
    const current=await readFile(file,'utf8');
    const stripPrefix=t=>typeof t==='string'?t.replace(/^\s*\d+\s*[|:]\s?/gm,''):'';
    const rawOld=String(oldText??''),rawNew=String(newText??'');
    const cleanOld=stripPrefix(rawOld),cleanNew=/^\s*\d+\s*[|:]\s?/m.test(rawOld)&&/^\s*\d+\s*[|:]\s?/m.test(rawNew)?stripPrefix(rawNew):rawNew;
    let updated=null;
    if(rawOld&&current.includes(rawOld))updated=current.replace(rawOld,rawNew);
    else if(cleanOld&&current.includes(cleanOld))updated=current.replace(cleanOld,cleanNew);
    else if(cleanOld&&current.replaceAll('\r\n','\n').includes(cleanOld.replaceAll('\r\n','\n'))){
      const normCurrent=current.replaceAll('\r\n','\n'),normOld=cleanOld.replaceAll('\r\n','\n'),normNew=cleanNew.replaceAll('\r\n','\n');
      updated=normCurrent.replace(normOld,normNew);
      if(current.includes('\r\n'))updated=updated.replaceAll('\n','\r\n');
    }
    if(updated===null)throw Object.assign(Error('置換対象の文字列がファイル内に見つかりません'),{code:'TEXT_NOT_FOUND',toolResult:{error:'置換対象の文字列がファイル内に見つかりません',code:'TEXT_NOT_FOUND',changed:false,executed:false}});
    const res=await this.write(root,path,updated);
    return {...res,changed:true,replaced:true,operation:'replace'};
  }
  async append(root,path,text){
    const file=await checkedPath(root,path);if(file===root)throw Error('Specify a filename');
    let current='';
    try{const s=await lstat(file);if(!s.isFile()||s.size>65536)throw Error('Read a regular text file up to 64 KiB');current=await readFile(file,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
    const updated=current+String(text??'');
    const res=await this.write(root,path,updated);
    return {...res,changed:true,appended:true,operation:'append'};
  }
  // v64-1: the same move to the SSD as write() when the memory workspace is full, for any writer (a Fetch from the PC: src/fetch.mjs)
  async onFullDisk(root,write){const id=this.storage.ramEnabled?[...this.storage.active].find(([,p])=>p===root)?.[0]:null;
    try{return await write(root);}catch(e){if(e.code!=='ENOSPC'||!id)throw e;
      const notice=await this.storage.checkRam(id,{force:true,again:false});const next=this.storage.current(id);if(!notice||next===root)throw e;
      return {...await write(next),storage:notice};}}
  async writeFile(root,path,text){
    if(typeof text!=='string' || Buffer.byteLength(text)>65536)throw Error('Write content must fit 64 KiB');
    const file=await checkedPath(root,path);if(file===root)throw Error('Specify a filename');let before='',created=false,omitted;
    try{const info=await lstat(file);if(!info.isFile()||info.size>65536)omitted='large';else{const bytes=await readFile(file);if(bytes.includes(0))omitted='binary';else try{before=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{omitted='encoding';}}}catch(e){if(e.code==='ENOENT')created=true;else omitted='unreadable';}
    await mkdir(dirname(file),{recursive:true,mode:0o700});await writeFile(file,text,{mode:0o600});return {written:path,bytes:Buffer.byteLength(text),diff:fileDiff(before,text,{created,omitted})};
  }
  // v57: a command can fill the memory workspace (a build); past the limit it goes back to the SSD before the next step, which
  // resolves the root again (rootPath() in agent.mjs), and the result says so
  async run(root,command,cwd='.',signal,onOutput=()=>{}){const wid=this.workspaceId(root),id=this.storage.ramEnabled?[...this.storage.active].find(([,path])=>path===root)?.[0]:null;
    const options={memoryMax:id?await this.storage.commandMemoryMax(id):null,workspaceId:wid,tookMs:0};let result=await this.runCommand(root,command,cwd,signal,onOutput,options);
    // overlayfs keeps the upper folder busy until the previous command's mount namespace is released, which the kernel does a moment
    // after its bwrap exited (seen once in a test run): bwrap then refuses the mount before it runs anything, and it is tried again
    // (only that one bwrap line, no output, within a second: the command itself never ran)
    for(let tries=0;tries<7&&overlayBusy(result,options.tookMs,this.busyQuickMs);tries++){await new Promise(done=>setTimeout(done,this.busyWaitMs*2**tries));signal?.throwIfAborted();result=await this.runCommand(root,command,cwd,signal,onOutput,options);}
    // the memory area filled up during the command (the kernel enforces its size): the workspace moves to the SSD at once
    const imaged=!!wid&&!!this.image?.live.has(wid);if(!id&&!imaged)return result;
    const text=String(result.stdout)+String(result.stderr),full=result.exitCode!==0&&/No space left on device/.test(text)&&!/file watchers/.test(text);
    // v58: the Linux overlay sits in the same memory area. When the command ran in the image and that area is nearly full, the overlay
    // (or this command's own output) filled it: the result says so and nothing is moved, since moving the workspace frees none of
    // the overlay (and a write outside /workspace is not kept anyway). Otherwise as in v57.
    const overlayFull=imaged&&full&&await this.image.low();
    const notice=overlayFull?'Linux 環境の書き込み領域（メモリ）が満杯です。/workspace の外への書き込みを減らしてください（その領域は作業場を開いている間だけ残ります）':id?await this.storage.checkRam(id,{force:full}):null;
    return notice?{...result,storage:notice}:result;
  }
  // the commands of one workspace in the image run one after another: they share one upper/work pair, and a second overlay mount on it
  // is refused as busy. A queued command that was stopped meanwhile never starts.
  lane(id,task,signal){const next=(this.lanes.get(id)||Promise.resolve()).then(()=>{signal?.throwIfAborted();return task();}),tail=next.catch(()=>{});
    this.lanes.set(id,tail);tail.then(()=>{if(this.lanes.get(id)===tail)this.lanes.delete(id);});return next;}
  async runCommand(root,command,cwd='.',signal,onOutput=()=>{},options={}){const {memoryMax,workspaceId}=options;
    signal?.throwIfAborted();if(typeof command!=='string' || !command.trim() || command.length>4000)throw Error('Command must contain 1–4000 characters');
    await checkedPath(root,cwd);
    // an overlay that cannot be made (the memory area is full) is an error of this command, not a silent return to the old sandbox
    const image=await this.imageFor(workspaceId??this.workspaceId(root)).catch(e=>{throw Error('Linux 環境の書き込み領域を作れませんでした（'+(e.code==='ENOSPC'?'メモリの領域が満杯です':e.message)+'）');});
    const args=sandboxArgs(root,command,cwd,undefined,image),go=async()=>{const started=Date.now();try{return await this.spawnCommand(args,memoryMax,signal,onOutput);}finally{options.tookMs=Date.now()-started;}};
    return image?this.lane(workspaceId??this.workspaceId(root),go,signal):go();
  }
  async spawnCommand(args,memoryMax,signal,onOutput){
    if(this.runner)return this.runner(args,{signal,onOutput});
    if(process.platform!=='linux')throw Error('Workspace execution is available on the Linux server');
    const {affinity,quota}=commandCpus(this.cpuConfig,this.cpuConfig.workCpus?'':await readFile('/proc/self/status','utf8'));
    const unit='qwen-work-'+randomUUID()+'.service';
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(Error('Command time limit exceeded')),this.timeoutMs+5000);
    const combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    try{return await new Promise((resolve,reject)=>{
      const child=spawn('/usr/bin/systemd-run',['--user','--wait','--pipe','--quiet','--collect','--unit='+unit,...(this.slice?['--slice='+this.slice]:[]),'-p','MemoryMax='+(memoryMax?String(Math.floor(memoryMax)):'2G'),'-p','TasksMax=128','-p','CPUQuota='+quota,'-p',affinity,'-p','RuntimeMaxSec='+Math.ceil(this.timeoutMs/1000),'/usr/bin/bwrap',...args],{stdio:['ignore','pipe','pipe'],signal:combined});
      let out='',err='',size=0;const decoders={out:new StringDecoder('utf8'),err:new StringDecoder('utf8')};child.on('error',reject);
      const publish=()=>onOutput({stdout:out.slice(0,16000),stderr:err.slice(0,8000),truncated:out.length>16000||err.length>8000});
      const collect=which=>chunk=>{size+=chunk.length;if(size>1048576){controller.abort(Error('Command output limit exceeded'));return;}const text=decoders[which].write(chunk);if(which==='out')out+=text;else err+=text;publish();};
      child.stdout.on('data',collect('out'));child.stderr.on('data',collect('err'));
      child.on('close',code=>{out+=decoders.out.end();err+=decoders.err.end();publish();resolve({exitCode:code??-1,stdout:out.slice(0,16000),stderr:err.slice(0,8000),truncated:out.length>16000||err.length>8000});});
    });}finally{
      clearTimeout(timer);
      if(combined.aborted)await new Promise(resolve=>execFile('/usr/bin/systemctl',['--user','stop',unit],{timeout:10000},()=>resolve()));
    }
  }
  async artifacts(root){
    const files=[];let visited=0;
    const walk=async(dir,depth)=>{if(depth>5)return;for(const e of await readdir(dir,{withFileTypes:true})){
      if(++visited>500 || files.length>=40)return;if(e.name.startsWith('.') || ['node_modules','build','target','venv','__pycache__'].includes(e.name) || e.isSymbolicLink())continue;
      const file=join(dir,e.name),path=relative(root,file).split(sep).join('/');
      if(e.isDirectory()){await walk(file,depth+1);continue;}
      if(!e.isFile() || !/^[A-Za-z0-9_./-]{1,160}$/.test(path) || (await lstat(file)).size>65536)continue;
      const bytes=await readFile(file);if(bytes.includes(0))continue;let content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{continue;}
      files.push({path,content,taskId:'agent'});
    }};await walk(root,0);return files;
  }
}
