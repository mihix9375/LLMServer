import {mkdir,lstat,readdir,readFile,writeFile,rename,rm,cp,realpath,symlink,chmod,open} from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import {createGzip,createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {createInterface} from 'node:readline';
import {createHash,randomUUID} from 'node:crypto';
import {resolve,join,dirname,sep} from 'node:path';
import {syncTree,treeBytes} from './ram-work.mjs';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
async function exists(path){try{await lstat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
async function digest(path){const hash=createHash('sha256');for await(const bytes of createReadStream(path))hash.update(bytes);return hash.digest('hex');}
function inside(base,path){const root=resolve(base),target=resolve(path);if(target===root||!target.startsWith(root+sep))throw Error('Storage path escapes managed root');return target;}
async function remove(base,path){await rm(inside(base,path),{recursive:true,force:true});}
function member(root,path){if(typeof path!=='string'||!path||path.includes('\0')||path.includes('\\')||path.split('/').some(p=>!p||p==='.'||p==='..'))throw Error('Invalid workspace archive member');return inside(root,join(root,path));}
export class WorkspaceStorage {
  constructor(config,{ram}={}){this.root=resolve(config.workspaceRoot);this.archiveRoot=config.workspaceArchiveRoot?resolve(config.workspaceArchiveRoot):null;this.nvmeRoot=config.workspaceNvmeRoot?resolve(config.workspaceNvmeRoot):null;this.active=new Map();
    // v57: with ramWorkRoot (and archives) a workspace opens in memory. Its 10-minute copy goes to archives/ram-backup/<id> (complete:
    // the first sync after opening copies every file; <id>.complete marks a full copy), never to workspaceRoot/<id>, which open()
    // would prefer over the newer archive (hole 1). A lease {id,tier:'ram',path} says where it is. Every change of place runs in the
    // workspace's own order (serial), and the lease goes first: a memory or backup folder without a lease is never used again.
    this.ram=ram?.enabled&&this.archiveRoot?ram:null;this.ramRoot=this.ram?.workspaces??null;this.ramBackups=this.archiveRoot?join(this.archiveRoot,'ram-backup'):null;this.manifests=new Map();this.notices=new Map();this.ops=new Map();this.checked=new Map();this.retryAt=new Map();this.backingUp=new Set();}
  get ramEnabled(){return !!this.ram;}
  inRam(id){return !!this.ramRoot&&this.current(id)===join(this.ramRoot,id);}
  serial(id,task){const next=(this.ops.get(id)||Promise.resolve()).catch(()=>{}).then(task);this.ops.set(id,next);return next;}
  // Copies the workspace into memory if it fits (its size counted before the copy); any failure removes the partial copy and the
  // caller opens it on the SSD instead (review finding: a full tmpfs must not fail the job).
  async openRam(id){const target=join(this.ramRoot,id),ssd=join(this.root,id);await mkdir(this.ramRoot,{recursive:true,mode:0o700});if(await realpath(this.ramRoot)!==this.ramRoot)throw Error('Memory workspace root must not contain symlinks');
    // a memory copy that still has its lease (a failed release, or a stop that left it for the next start) is the newest: it is
    // adopted before any admission, never replaced by an older SSD copy (Windows review 2)
    if(await exists(target)&&await exists(this.lease(id))){let lease={};try{lease=JSON.parse(await readFile(this.lease(id),'utf8'));}catch{}if(lease.tier==='ram'&&lease.state!=='archived'){this.active.set(id,target);this.manifests.set(id,new Map());return target;}}
    const fromSsd=await exists(ssd);if(fromSsd&&(await lstat(ssd)).isSymbolicLink())throw Error('Workspace must not be a symlink');
    // an archive holds gzip of base64 lines: its size is a rough lower bound of the tree, so four times it is the estimate
    const size=fromSsd?await treeBytes(ssd):await exists(this.archive(id))?(await lstat(this.archive(id))).size*4:0,room=await this.ram.admit(size).catch(e=>({ok:false,reason:e.message}));
    if(!room.ok)throw Object.assign(Error(room.reason),{fallback:true});
    try{if(await exists(target))await remove(this.ramRoot,target);
      if(fromSsd)await cp(ssd,target,{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false});else if(await exists(this.archive(id)))await this.restore(id,target);else await mkdir(target,{recursive:true,mode:0o700});}
    catch(e){await remove(this.ramRoot,target).catch(()=>{});throw Object.assign(e,{fallback:true});}
    await this.dropRamBackup(id);await this.writeLease(id,{id,tier:'ram',path:target});this.active.set(id,target);this.manifests.set(id,new Map());
    return target;}
  // after a command: past the limit, the workspace goes back to the SSD before the next step (Windows 17:17, 5). At most one walk of
  // the memory tree per 5 seconds; a failed check never fails the command that already ran.
  // after a command: under the floor of free space, the workspace goes back to the SSD before the next step (statfs only, no walk).
  // force (the command or a write hit ENOSPC): it goes regardless. Not while its backup runs (the next command checks again); a
  // failed eviction is tried again after a minute, never every command.
  async checkRam(id,{force=false,again=force}={}){if(!this.inRam(id)||this.backingUp.has(id)&&!force||Date.now()<(this.retryAt.get(id)||0))return null;
    try{return await this.serial(id,async()=>{if(!this.inRam(id))return null;const room=force?{ok:false,reason:'メモリの領域が満杯になりました'}:await this.ram.admit(0);if(room.ok)return null;
      await this.returnToSsd(id);const notice='作業場をメモリからSSDへ戻しました（'+room.reason+'）'+(again?'。もう一度実行してください':'');this.notices.set(id,notice);return notice;});}
    catch(e){this.retryAt.set(id,Date.now()+60000);console.error('Memory workspace move failed; tried again in a minute:',id,e.message);return null;}}
  // (Windows review 12) files a command writes into a memory workspace are charged to its cgroup: the command may use 2GB plus the
  // free space of the memory area, at most 6GB more (Windows review 2: a runaway command must not take 16GB of protected memory); a
  // build that writes more fails with ENOSPC there and the workspace moves to the SSD
  async commandMemoryMax(id){if(!this.inRam(id))return null;let free=0;try{free=await this.ram.free();}catch{}return 2*2**30+Math.min(Math.max(free,0),6*2**30);}
  // the 10-minute copy of every workspace in memory; deletions are mirrored inside the backup only. Workspace files are copied whole
  // (no append shortcut) and none is skipped by name. A sync without errors marks the backup complete.
  async backupRam(){const done=[];for(const id of [...this.active.keys()]){if(!this.inRam(id))continue;
      try{done.push(await this.serial(id,async()=>{if(!this.inRam(id))return {id,skipped:true};this.backingUp.add(id);try{const manifest=this.manifests.get(id)??new Map();this.manifests.set(id,manifest);
        const stats=await syncTree(join(this.ramRoot,id),join(this.ramBackups,id),manifest,{skip:()=>false});
        // one unreadable file (a model may chmod 000) must not make the whole backup unusable: it is complete apart from those, listed
        if(!stats.errors.length)await writeFile(join(this.ramBackups,id+'.complete'),JSON.stringify({at:new Date().toISOString(),unreadable:stats.unreadable,skipped:stats.skipped})+'\n',{mode:0o600});return {id,...stats};}finally{this.backingUp.delete(id);}}));}
      catch(e){done.push({id,copied:0,appended:0,deleted:0,bytes:0,errors:[e.message]});}}
    return done;}
  get nvmeEnabled(){return !!(this.nvmeRoot&&this.archiveRoot);}
  async init(){await mkdir(this.root,{recursive:true,mode:0o700});if(await realpath(this.root)!==this.root)throw Error('Workspace root must not contain symlinks');if(this.archiveRoot)await mkdir(join(this.archiveRoot,'leases'),{recursive:true,mode:0o700});}
  archive(id){return join(this.archiveRoot,id+'.qws.gz');}
  lease(id){return join(this.archiveRoot,'leases',id+'.json');}
  async open(id){if(!uuid.test(id))throw Error('Invalid workspace ID');await this.init();if(this.active.has(id))return this.active.get(id);if(this.ramEnabled){try{return await this.openRam(id);}catch(e){if(!e.fallback)throw e;this.notices.set(id,'作業場はSSDで動かします（'+e.message+'）');}}const root=join(this.root,id);if(await exists(root)){if((await lstat(root)).isSymbolicLink())throw Error('Workspace must not be a symlink');}else if(this.archiveRoot&&await exists(this.archive(id)))await this.restore(id,root);else await mkdir(root,{recursive:true,mode:0o700});this.active.set(id,root);return root;}
  current(id){return this.active.get(id);}
  async restore(id,target){const archive=this.archive(id),expected=(await readFile(archive+'.sha256','utf8')).trim();if(await digest(archive)!==expected)throw Error('Workspace archive checksum mismatch');
    const base=dirname(target),stage=join(base,id+'.restore-'+randomUUID());await mkdir(stage,{mode:0o700});let file,links=[];
    try{const unzip=createReadStream(archive).pipe(createGunzip()),lines=createInterface({input:unzip,crlfDelay:Infinity});
      for await(const line of lines){const row=JSON.parse(line);if(row.type==='directory'){await mkdir(member(stage,row.path),{recursive:true,mode:row.mode&0o777});}
        else if(row.type==='file'){if(file)throw Error('Invalid archive file boundary');const path=member(stage,row.path);await mkdir(dirname(path),{recursive:true,mode:0o700});file=await open(path,'wx',row.mode&0o777);}
        else if(row.type==='chunk'){if(!file||typeof row.data!=='string'||row.data.length>90000)throw Error('Invalid archive chunk');await file.writeFile(Buffer.from(row.data,'base64'));}
        else if(row.type==='end'){if(!file)throw Error('Invalid archive end');await file.close();file=null;}
        else if(row.type==='symlink'){member(stage,row.path);if(typeof row.target!=='string'||row.target.includes('\0'))throw Error('Invalid archive link');links.push(row);}
        else throw Error('Unknown archive record');
      }
      if(file)throw Error('Truncated workspace archive');
      // Links are restored last so archive members can never write through a link.
      for(const link of links){const path=member(stage,link.path);await mkdir(dirname(path),{recursive:true,mode:0o700});await symlink(link.target,path);}
      await rename(stage,target);
    }catch(e){await file?.close().catch(()=>{});await remove(base,stage);throw e;}
  }
  async compress(id,root=join(this.root,id),base=this.root,{keepSource=false,beforeCommit}={}){if(!this.archiveRoot)return {tier:'ssd',compressed:false};if(!await exists(root))return {tier:'ssd',compressed:await exists(this.archive(id))};
    async function* records(dir,prefix=''){for(const entry of await readdir(dir,{withFileTypes:true})){const path=join(dir,entry.name),name=prefix?prefix+'/'+entry.name:entry.name,s=await lstat(path);
      if(s.isSymbolicLink()){const {readlink}=await import('node:fs/promises');yield JSON.stringify({type:'symlink',path:name,target:await readlink(path)})+'\n';}
      else if(s.isDirectory()){yield JSON.stringify({type:'directory',path:name,mode:s.mode&0o777})+'\n';yield* records(path,name);}
      else if(s.isFile()){yield JSON.stringify({type:'file',path:name,mode:s.mode&0o777})+'\n';for await(const chunk of createReadStream(path,{highWaterMark:65536}))yield JSON.stringify({type:'chunk',data:chunk.toString('base64')})+'\n';yield '{"type":"end"}\n';}
      else throw Error('Unsupported special file; workspace retained uncompressed');
    }}
    const archive=this.archive(id),temp=archive+'.tmp-'+randomUUID();
    try{await pipeline(Readable.from(records(root)),createGzip({level:6}),createWriteStream(temp,{mode:0o600}));const hash=await digest(temp);if(beforeCommit)await beforeCommit(hash);await rename(temp,archive);await writeFile(archive+'.sha256',hash+'\n',{mode:0o600});if(!keepSource)await remove(base,root);return {tier:'ssd',compressed:true,archive};}
    catch(e){await remove(this.archiveRoot,temp);throw e;}
  }
  async tier(id,tier){if(!['ssd','nvme'].includes(tier))throw Error('Unknown storage tier');const current=await this.open(id),ssd=join(this.root,id);
    // in memory both answers are 'already there': the card says to switch back to ssd after nvme, which must not evict it (review)
    if(this.inRam(id))return {tier:'ram',path:current,notice:'The workspace is already in memory; no move was needed.'};
    if(tier==='ssd'){if(current!==ssd)await this.serial(id,()=>this.returnToSsd(id));return {tier:'ssd',path:this.current(id)};}
    if(!this.nvmeEnabled)throw Error('NVMe scratch storage is not configured');await mkdir(this.nvmeRoot,{recursive:true,mode:0o700});if(await realpath(this.nvmeRoot)!==this.nvmeRoot)throw Error('NVMe root must not contain symlinks');const target=join(this.nvmeRoot,id);if(current===target)return {tier,path:target};
    if(await exists(target))throw Error('NVMe workspace requires recovery');await cp(current,target,{recursive:true,dereference:false,errorOnExist:true,force:false});await writeFile(this.lease(id),JSON.stringify({id}),{mode:0o600});this.active.set(id,target);return {tier,path:target,notice:'Temporary NVMe copy; returned to SSD and released when work pauses or ends.'};
  }
  async returnToSsd(id){const ram=this.inRam(id),source=ram?join(this.ramRoot,id):join(this.nvmeRoot,id),sourceBase=ram?this.ramRoot:this.nvmeRoot,target=join(this.root,id),backup=join(this.root,id+'.backup-'+randomUUID());
    const stage=await this.copyToSsdStage(id,source,{plain:ram});let moved=false;
    try{if(await exists(target)){await rename(target,backup);moved=true;}await rename(stage,target);}catch(e){if(moved&&!await exists(target))await rename(backup,target);throw e;}
    this.active.set(id,target);
    // (Windows review 1) from memory: the new SSD copy is in place, so the backup marker and the lease go before anything is
    // deleted; a crash after that leaves only folders without a lease, which recover() removes
    if(ram){await rm(join(this.ramBackups,id+'.complete'),{force:true});await rm(this.lease(id),{force:true});if(moved)await remove(this.root,backup);await remove(sourceBase,source);await this.dropRamBackup(id);this.manifests.delete(id);}
    else{if(moved)await remove(this.root,backup);await remove(sourceBase,source);await rm(this.lease(id),{force:true});}
  }
  // The workspace is forgotten (active) only when the release succeeded or the copy it used is gone; after a failure it stays active
  // at its current place, as production does, so the next open() continues from the newest copy (review round 2).
  async release(id){if(!uuid.test(id))throw Error('Invalid workspace ID');if(!this.active.has(id))return {tier:'ssd',compressed:!!this.archiveRoot};
    return this.serial(id,async()=>{let result;
      try{if(this.nvmeRoot&&this.current(id)===join(this.nvmeRoot,id))await this.returnToSsd(id);
        if(this.inRam(id)){const memory=join(this.ramRoot,id);
          // the memory copy vanished: a complete 10-minute copy becomes the archive, otherwise the SSD copy and archive stay as they are
          if(!await exists(memory)){const kept=await this.recoverRam(id,{path:null,lease:{}});this.forget(id);throw Error('メモリの作業場が失われました（'+kept+'）');}
          try{result=await this.compress(id,memory,this.ramRoot,{keepSource:true,beforeCommit:this.archived(id,memory)});}
          catch(e){await this.returnToSsd(id);this.forget(id);throw e;}// a FIFO or socket: kept uncompressed on the SSD, as before v57
          await this.afterRam(id,memory);result={...result,tier:'ssd',from:'ram'};}
        else result=await this.compress(id);}
      catch(e){const current=this.current(id);if(current&&!await exists(current))this.forget(id);throw e;}
      this.forget(id);return result;});}
  async writeLease(id,lease){const file=this.lease(id),temp=file+'.tmp-'+randomUUID();await writeFile(temp,JSON.stringify(lease),{mode:0o600});await rename(temp,file);}
  // (Windows review 2, stop time) when the API stops, a memory workspace is not compressed (that can exceed the user manager's
  // 120 s): it gets one more incremental backup and a completion marker and keeps its lease; the next start archives it from memory
  // (API-only restart) or from the backup (reboot).
  async suspend(id){if(!this.inRam(id))return this.release(id);return this.serial(id,async()=>{const manifest=this.manifests.get(id)??new Map();this.backingUp.add(id);
      try{const stats=await syncTree(join(this.ramRoot,id),join(this.ramBackups,id),manifest,{skip:()=>false});if(!stats.errors.length)await writeFile(join(this.ramBackups,id+'.complete'),JSON.stringify({at:new Date().toISOString(),unreadable:stats.unreadable,stop:true})+'\n',{mode:0o600});return {tier:'ram',suspended:true,complete:!stats.errors.length};}
      finally{this.backingUp.delete(id);this.forget(id);}});}
  forget(id){this.active.delete(id);this.notices.delete(id);this.checked.delete(id);this.retryAt.delete(id);}
  async dropRamBackup(id){if(this.ramBackups){await rm(join(this.ramBackups,id+'.complete'),{force:true});await rm(join(this.ramBackups,id),{recursive:true,force:true});}}
  // The archive now holds the newest content. The older SSD copy (which open() would prefer over the archive) goes first, then the
  // lease, then the memory copy and the 10-minute copy: a crash before the lease is gone archives the memory copy again at the next
  // start; a crash after it leaves only lease-less folders, which recover() removes (review round 2).
  async afterRam(id,memory){const ssd=join(this.root,id);if(await exists(ssd))await remove(this.root,ssd);await rm(join(this.ramBackups,id+'.complete'),{force:true});if(memory&&await exists(memory))await remove(dirname(memory),memory);await this.dropRamBackup(id);this.manifests.delete(id);await rm(this.lease(id),{force:true});}
  // the lease says the archive with this checksum is the newest copy (written before the archive is renamed into place)
  archived(id,path){return hash=>this.writeLease(id,{id,tier:'ram',path,state:'archived',sha:hash});}
  // a copy to the SSD that fails halfway leaves nothing behind
  async copyToSsdStage(id,source,{plain=false}={}){const stage=join(this.root,id+'.return-'+randomUUID());
    try{await cp(source,stage,{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false,...(plain?{filter:async p=>{const info=await lstat(p);return info.isFile()||info.isDirectory()||info.isSymbolicLink();}}:{})});return stage;}
    catch(e){await remove(this.root,stage).catch(()=>{});throw e;}}
  // One memory lease: the memory copy (API-only restart) or a complete 10-minute copy (memory lost) becomes the archive; with neither,
  // the archive or SSD copy the workspace was opened from is still the newest and stays. A copy that cannot be archived (FIFO,
  // socket) is kept uncompressed on the SSD without the special files.
  async recoverRam(id,{path,lease={}}){const backup=this.ramBackups&&join(this.ramBackups,id);
    // committed: the archive with the recorded checksum is in place; only the cleanup was cut off (Windows review 1)
    if(lease.state==='archived'&&await exists(this.archive(id))&&await digest(this.archive(id))===lease.sha){await writeFile(this.archive(id)+'.sha256',lease.sha+'\n',{mode:0o600});await this.afterRam(id,path);return '控えはでき上がっていました（片付けだけ）';}
    const complete=backup&&await exists(join(this.ramBackups,id+'.complete'))&&await exists(backup);
    const source=path&&await exists(path)&&!(await lstat(path)).isSymbolicLink()?path:complete?backup:null;
    if(!source){await rm(this.lease(id),{force:true});await this.dropRamBackup(id);return '控えか SSD の写しを使います';}
    try{await this.compress(id,source,dirname(source),{keepSource:true,beforeCommit:this.archived(id,path)});}
    catch(e){const target=join(this.root,id),stage=await this.copyToSsdStage(id,source,{plain:true});
      // the SSD copy is in place: marker and lease first, then the other copies (as in returnToSsd)
      if(await exists(target))await remove(this.root,target);await rename(stage,target);await rm(join(this.ramBackups,id+'.complete'),{force:true});await rm(this.lease(id),{force:true});
      if(path&&await exists(path))await remove(dirname(path),path);await this.dropRamBackup(id);this.manifests.delete(id);return 'SSD に圧縮せずに残しました';}
    await this.afterRam(id,path);return source===path?'メモリの写しから控えを作りました':'10 分ごとの写しから控えを作りました';}
  async recover(){await this.init();if(!this.archiveRoot)return;const leased=new Set();
    for(const file of await readdir(join(this.archiveRoot,'leases'))){const id=file.slice(0,-5);if(!file.endsWith('.json')||!uuid.test(id))continue;
      try{let lease={};try{lease=JSON.parse(await readFile(this.lease(id),'utf8'));}catch{}
        if(lease.tier==='ram'){const path=typeof lease.path==='string'&&lease.path.endsWith(sep+id)?lease.path:null;console.error('Memory workspace recovered:',id,await this.recoverRam(id,{path,lease}));continue;}
        if(!this.nvmeEnabled){leased.add(id);continue;}if(await exists(join(this.nvmeRoot,id))){this.active.set(id,join(this.nvmeRoot,id));await this.returnToSsd(id);this.active.delete(id);}else await rm(this.lease(id),{force:true});}
      // one workspace that cannot be recovered must not keep the API from starting: its lease and copies stay for inspection
      catch(e){leased.add(id);console.error('Workspace recovery failed, kept for inspection:',id,e.message);}}
    // memory or backup folders without a lease (a crash between copying and writing the lease, or after the lease was removed) are
    // never newer than the archive or SSD copy
    for(const [base,kind] of [[this.ramRoot,'memory'],[this.ramBackups,'backup']]){if(!base)continue;let names=[];try{names=await readdir(base);}catch{}
      for(const name of names){const id=name.slice(0,36);if(!uuid.test(id)||leased.has(id))continue;if(name===id&&await exists(this.lease(id)))continue;await rm(join(base,name),{recursive:true,force:true}).catch(e=>console.error('Leftover workspace copy not removed:',name,e.message));}}
  }
}
