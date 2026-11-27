import {mkdir,lstat,readdir,readFile,rename,rm,realpath,statfs,copyFile,readlink,symlink,appendFile,open,utimes} from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execFileP=promisify(execFile);
import {join,resolve} from 'node:path';
// v57 (user 10-27: keep the work in memory, about 20GB, so the disk is not read and written): a running job's records (data/<id>)
// and its workspace live under ramWorkRoot (a tmpfs such as /dev/shm/qwen27). The SSD copy is the one that survives: it is written at
// the job's boundaries (end, interruption, question, API stop) and every ramSyncIntervalMs for what changed.
// The writers of the records stage <file>.json.tmp (saveJson, writeJob) and rename it; a sync never copies those (outside the
// artifacts/ folder, where a model may name a file anything).
export const stagedFile=(name,path=name)=>name.endsWith('.json.tmp')&&!path.startsWith('artifacts/');
// Records a sync never deletes on the SSD, even when the memory copy lost them (Windows 17:25, hole 2).
export const keptRecords=new Set(['job.json','trace.jsonl','actions.jsonl']);
async function exists(path){try{await lstat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
// Allocated bytes (st_blocks), not the apparent size: a sparse 'truncate -s 400G' costs nothing in memory and must not look like
// 400GB (Windows review 14). An entry that cannot be read (a model may chmod 000 a folder) counts as 0 instead of failing every
// admit() and with it every later workspace open (Windows review 10).
export async function treeBytes(dir){let total=0;const walk=async path=>{let entries;try{entries=await readdir(path,{withFileTypes:true});}catch{return;}
 for(const entry of entries){const child=join(path,entry.name);if(entry.isDirectory())await walk(child);else{try{const info=await lstat(child);total+=Math.min(info.size,Number(info.blocks)*512);}catch{}}}};await walk(dir);return total;}
// What a tree holds now (size and mtime per file, target per link): the starting point of the next sync.
export async function treeManifest(dir){const manifest=new Map();const walk=async rel=>{for(const entry of await readdir(join(dir,rel),{withFileTypes:true})){const path=rel?rel+'/'+entry.name:entry.name;if(stagedFile(entry.name,path))continue;
 if(entry.isDirectory()){await walk(path);continue;}const info=await lstat(join(dir,path));if(entry.isSymbolicLink())manifest.set(path,{link:await readlink(join(dir,path))});else if(entry.isFile())manifest.set(path,{size:info.size,mtimeMs:info.mtimeMs,ctimeMs:info.ctimeMs});}};
 await walk('');return manifest;}
// Copies src to dst for the files whose size or mtime changed in src since `manifest` (updated in place).
// appendOnly(path): records that are only ever appended (trace.jsonl, actions.jsonl); a grown one gets the new bytes appended when
//   the dst copy still has the old length. Anything else is copied whole (a workspace .jsonl can be rewritten).
// keep(name): never deleted on dst. skip(name,path): never copied (writers' staging files). newerOnly: copy only when src is newer
//   than dst (recovery from memory: a newer SSD job.json is never replaced by an older memory one); copies keep the source mtime,
//   so the comparison is between the two files' own times.
// src is decided by sandboxed commands while they run: every directory and file is opened without following links (O_NOFOLLOW,
//   O_NONBLOCK for FIFOs) and read through its descriptor, so a link or FIFO swapped in after the listing is never followed or
//   waited on (review round 2). dst is ours: a link or an entry of the wrong type there is removed, never written through.
// Copies are staged in <dst>.sync-stage (same file system, outside the tree, so no name in the tree is ever overwritten) and
//   renamed into place. Per-file errors do not stop the rest; they are returned in stats.errors and the path keeps a manifest entry
//   that never matches, so it is copied (or deleted) next time. Deletions run only for paths the manifest holds, never below a
//   directory that could not be read, and never through a link. A missing src (or a failed guard) stops before anything changes.
const {O_RDONLY,O_NOFOLLOW,O_NONBLOCK,O_DIRECTORY}=fsConstants;
const RETRY={size:-1,mtimeMs:-1};
export async function syncTree(src,dst,manifest,{keep=new Set(),guard,appendOnly=()=>false,skip=stagedFile,newerOnly=false}={}){
 if(!await exists(src)||(guard&&!await guard()))throw Error('Memory copy is missing; nothing was written back: '+src);
 const root=await lstat(dst).catch(e=>{if(e.code==='ENOENT')return null;throw e;});if(root&&!root.isDirectory())throw Error('Sync destination is not a directory: '+dst);
 const stage=dst+'.sync-stage';await rm(stage,{recursive:true,force:true});await mkdir(stage,{recursive:true,mode:0o700});let staged=0;
 const seen=new Set(),unread=[],stats={copied:0,appended:0,deleted:0,bytes:0,errors:[],unreadable:[],skipped:[]};
 const directory=async to=>{const info=await lstat(to).catch(e=>{if(e.code==='ENOENT')return null;throw e;});if(info&&!(info.isDirectory()&&!info.isSymbolicLink()))await rm(to,{recursive:true,force:true});await mkdir(to,{recursive:true,mode:0o700});};
 const walk=async(rel,dirPath)=>{let handle,entries;
  let reading=false;
  try{await directory(join(dst,rel));reading=true;handle=await open(dirPath,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);entries=await readdir('/proc/self/fd/'+handle.fd,{withFileTypes:true});}
  catch(e){await handle?.close().catch(()=>{});if(e.code!=='ENOENT'){unread.push(rel);(reading&&rel&&(e.code==='EACCES'||e.code==='EPERM')?stats.unreadable:stats.errors).push((rel||'.')+': '+e.code);}return;}
  const base='/proc/self/fd/'+handle.fd;
  try{for(const entry of entries){const path=rel?rel+'/'+entry.name:entry.name,from=base+'/'+entry.name,to=join(dst,path);if(skip(entry.name,path))continue;
   let file,reading=false;
   try{
    if(entry.isDirectory()){manifest.delete(path);await walk(path,from);continue;}
    seen.add(path);const previous=manifest.get(path);
    if(entry.isSymbolicLink()){const target=await readlink(from);let current=null;try{current=await readlink(to);}catch{}if(current!==target){await rm(to,{recursive:true,force:true});await symlink(target,to);stats.copied++;}manifest.set(path,{link:target});continue;}
    if(!entry.isFile()){seen.delete(path);continue;}
    reading=true;try{file=await open(from,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);}catch(e){if(e.code==='ELOOP'){seen.delete(path);continue;}throw e;}
    const info=await file.stat();reading=false;if(!info.isFile()){seen.delete(path);continue;}
    // unchanged in memory = skipped, whatever dst holds (after a job leaves memory its job.json is written on the SSD; the last
    // sync of the memory copy must not put the older one back)
    if(previous&&previous.size===info.size&&previous.mtimeMs===info.mtimeMs&&previous.ctimeMs===info.ctimeMs)continue;
    const there=await lstat(to).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(there&&!there.isFile())await rm(to,{recursive:true,force:true});
    // file times are coarse and cp keeps whole milliseconds: within 1 ms with the same size is the same file
    if(newerOnly&&there?.isFile()&&(there.mtimeMs>info.mtimeMs+1||Math.abs(there.mtimeMs-info.mtimeMs)<=1&&there.size===info.size)){manifest.set(path,{size:info.size,mtimeMs:info.mtimeMs,ctimeMs:info.ctimeMs});continue;}
    if(previous?.size>=0&&appendOnly(path)&&info.size>previous.size&&there?.isFile()&&there.size===previous.size){
     const bytes=Buffer.alloc(info.size-previous.size);await file.read(bytes,0,bytes.length,previous.size);await appendFile(to,bytes);stats.appended++;stats.bytes+=bytes.length;
    }else{const temp=join(stage,String(++staged));
     // a sparse file (allocated well under its size) is copied with its holes kept (Windows review 2: skipping it lost it); cp gets
     // our descriptor through /proc/<our pid>/fd (/proc/self in cp would be its own table)
     if(info.size>2**20&&Number(info.blocks)*512<info.size/2)await execFileP('/usr/bin/cp',['--sparse=always','--','/proc/'+process.pid+'/fd/'+file.fd,temp]);else await copyFile('/proc/self/fd/'+file.fd,temp);
     await rename(temp,to);stats.copied++;stats.bytes+=Math.min(info.size,Number(info.blocks)*512);}
    await utimes(to,info.atimeMs/1000,info.mtimeMs/1000);
    manifest.set(path,{size:info.size,mtimeMs:info.mtimeMs,ctimeMs:info.ctimeMs});
   }catch(e){if(e.code==='ENOENT'){seen.delete(path);manifest.delete(path);continue;}(reading&&(e.code==='EACCES'||e.code==='EPERM')?stats.unreadable:stats.errors).push(path+': '+(e.code||e.message));seen.add(path);manifest.set(path,RETRY);}
   finally{await file?.close().catch(()=>{});}
  }}finally{await handle.close().catch(()=>{});}};
 try{await walk('',src);
  // a path is deleted only when each directory above it on dst is a real directory (lstat, no link); its entry goes only when done
  const insideDst=async path=>{let current=dst;for(const part of path.split('/').slice(0,-1)){current=join(current,part);const info=await lstat(current).catch(()=>null);if(!info||info.isSymbolicLink()||!info.isDirectory())return false;}return true;};
  for(const path of [...manifest.keys()])if(!seen.has(path)){if(unread.some(dir=>!dir||path.startsWith(dir+'/')))continue;if(keep.has(path.split('/').at(-1))&&!path.startsWith('artifacts/')){manifest.delete(path);continue;}
   try{if(await insideDst(path)){await rm(join(dst,path),{recursive:true,force:true});stats.deleted++;}manifest.delete(path);}catch(e){stats.errors.push(path+': '+(e.code||e.message));}}
 }finally{await rm(stage,{recursive:true,force:true}).catch(()=>{});}
 return stats;
}
// the record files that are only appended to
export const recordAppendOnly=path=>!path.startsWith('artifacts/')&&/(^|\/)(trace|actions)\.jsonl$/.test(path);
const GB=2**30,TMPFS_MAGIC=0x01021994;
// The memory area (user 10-27 19:0x: a dedicated area with protection): /srv/qwen-ram, a tmpfs of its own (14GB, mode 700) whose
// size the kernel enforces (ENOSPC), and whose pages are protected from reclaim and swap by MemoryMin on the slice that writes them
// (qwenwork.slice) and its ancestors. The program only estimates before it puts something in (statfs: the allocated space, which
// sparse or unreadable files cannot distort) and keeps a floor of free space; running out while writing is handled where it happens
// (workspace.run / write: the workspace goes to the SSD; job.json: written on the SSD).
export class RamWork {
 constructor(config,{free}={}){this.root=config.ramWorkRoot?resolve(config.ramWorkRoot):null;this.mountRequired=!!config.ramWorkMount;this.floor=(config.ramWorkFloorMB??256)*2**20;
  this.interval=config.ramSyncIntervalMs??600000;if(free)this.free=free;}
 get enabled(){return !!this.root;}
 // the root must be our own closed directory, not a link; in production also its own tmpfs mount (hole 9, Windows 19:06)
 async init(){if(!this.enabled)return;if(!this.mountRequired)await mkdir(this.root,{recursive:true,mode:0o700});const info=await lstat(this.root);
  if(!info.isDirectory()||info.isSymbolicLink())throw Error('ramWorkRoot must be a directory, not a link');
  if(typeof process.getuid==='function'&&info.uid!==process.getuid())throw Error('ramWorkRoot must belong to this user');
  if(info.mode&0o077)throw Error('ramWorkRoot must not be accessible to other users (mode 700)');
  if(await realpath(this.root)!==this.root)throw Error('ramWorkRoot must not contain symlinks');
  if(this.mountRequired){const parent=await lstat(resolve(this.root,'..'));if(parent.dev===info.dev)throw Error('ramWorkRoot must be its own mount (the qwen tmpfs)');
   const fs=await statfs(this.root);if(Number(fs.type)!==TMPFS_MAGIC)throw Error('ramWorkRoot must be a tmpfs');}
  for(const sub of ['data','workspaces'])await mkdir(join(this.root,sub),{recursive:true,mode:0o700});}
 data(id){return join(this.root,'data',id);}
 get workspaces(){return join(this.root,'workspaces');}
 async free(){const s=await statfs(this.root);return Number(s.bavail)*Number(s.bsize);}
 // room for `extra` more bytes with the floor left free
 async admit(extra=0){let free;try{free=await this.free();}catch(e){return {ok:false,reason:'memory area unreadable: '+e.message,free:0};}
  const ok=free-extra>=this.floor;return {ok,reason:ok?null:'メモリの領域の空きが足りません',free};}
}
