import {mkdir,readFile,writeFile,readdir,rm,stat,lstat,readlink,statfs} from 'node:fs/promises';
import {join,dirname,resolve,sep,isAbsolute} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execFileP=promisify(execFile);
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// v58 (COLLAB 10-27 17:25, 17:30): an optional Linux root file system (Ubuntu, like WSL) for workspace.run. scripts/build-linux-rootfs.sh
// makes the archive (<name>.tar.zst, <name>.tar.zst.sha256) in a booked slot; scripts/extract-linux-rootfs.sh (the qwen27-rootfs user
// unit) puts it in /srv/qwen-ram/rootfs/<sha12> with a marker .qwen-rootfs.json {sha256,archive,at}. The API only checks the marker.
// A command then runs with that folder as a read-only base of / and a per-workspace overlay (upper and work) next to it in the same
// tmpfs; the overlay lives while the workspace is open (released or suspended: removed; API start: every leftover removed).
export const ROOTFS_MARKER='.qwen-rootfs.json';
export const imageDir=(root,sha)=>join(root,sha.slice(0,12));
// when less than this is left in the memory area after a command that hit ENOSPC, the overlay is what filled it
const AREA_LOW=2**29;
function inside(base,path){const root=resolve(base),target=resolve(path);if(target===root||!target.startsWith(root+sep))throw Error('Overlay path escapes its root');return target;}
// Files made in a sandbox belong to us on the host, but overlayfs makes its work folder mode 000 and a command may chmod anything:
// a first plain removal that fails is followed by chmod u+rwX (it does not follow links) and a second one.
export async function removeTree(base,path){const target=inside(base,path);
 try{await rm(target,{recursive:true,force:true});}catch{await execFileP('/usr/bin/chmod',['-R','u+rwX','--',target]).catch(()=>{});await rm(target,{recursive:true,force:true});}}
export class LinuxImage {
 constructor({archive,root}){this.archive=archive;this.root=root;this.overlays=join(dirname(root),'overlay');this.sums=null;this.labels=new Map();this.live=new Map();}
 // the checksum in <archive>.sha256 (sha256sum's "<hash>  <name>" or the bare hash), cached until the file changes
 async sha(){const file=this.archive+'.sha256';
  try{const info=await stat(file),key=[info.ino,info.size,info.mtimeMs].join(':');if(this.sums?.key===key)return this.sums.sha;
   const sha=(await readFile(file,'utf8')).trim().split(/\s+/)[0].toLowerCase();this.sums={key,sha:/^[0-9a-f]{64}$/.test(sha)?sha:null};return this.sums.sha;}
  catch{this.sums=null;return null;}}
 // ready only when the folder for this archive's checksum carries a marker with the same checksum (extraction finished)
 async status(){const sha=await this.sha();if(!sha)return {ready:false,reason:'アーカイブの sha256 が読めません'};
  const dir=imageDir(this.root,sha);let marker;try{marker=JSON.parse(await readFile(join(dir,ROOTFS_MARKER),'utf8'));}catch{return {ready:false,reason:'展開済みの印がありません'};}
  if(marker?.sha256!==sha)return {ready:false,reason:'展開済みの印が別の版です'};
  return {ready:true,sha,dir,label:await this.label(dir)};}
 // "Ubuntu 24.04" from the image's own os-release (never the host's: an absolute link inside the image would point at the host)
 async label(dir){if(this.labels.has(dir))return this.labels.get(dir);let label='Linux';
  for(const rel of ['usr/lib/os-release','etc/os-release']){try{const file=join(dir,rel),info=await lstat(file);if(info.isSymbolicLink()&&isAbsolute(await readlink(file)))continue;
   const text=await readFile(file,'utf8'),get=key=>text.match(new RegExp('^'+key+'="?([^"\\n]*)"?\\s*$','m'))?.[1];const name=get('NAME'),version=get('VERSION_ID')||get('VERSION_CODENAME');
   if(name){label=name+(version?' '+version:'');break;}}catch{}}
  this.labels.set(dir,label);return label;}
 // The overlay a command of workspace `id` runs on, made on its first command and kept until discard(); it stays on the image it was
 // made on (extract-linux-rootfs.sh does not remove a folder that an overlay names in <overlay>/image). Not ready: {reason}.
 async prepare(id){if(!uuid.test(id))throw Error('Invalid workspace ID');const live=this.live.get(id);if(live)return {overlay:await live};
  const status=await this.status();if(!status.ready)return {reason:status.reason};
  const meanwhile=this.live.get(id);if(meanwhile)return {overlay:await meanwhile};// a command started at the same time made it: a second make would remove its upper
  const made=this.make(id,status);this.live.set(id,made);made.catch(()=>this.live.delete(id));return {overlay:await made,label:status.label};}
 async make(id,{dir,sha}){const base=join(this.overlays,id),upper=join(base,'upper'),work=join(base,'work');
  await removeTree(this.overlays,base).catch(()=>{});await mkdir(upper,{recursive:true,mode:0o700});await mkdir(work,{mode:0o700});await writeFile(join(base,'image'),sha.slice(0,12)+'\n',{mode:0o600});
  return {lower:dir,upper,work};}
 // the workspace is released or suspended: nothing in its overlay is needed any more
 async discard(id){this.live.delete(id);await removeTree(this.overlays,join(this.overlays,id));}
 // API start (after the instance lock): leftovers of an earlier run; overlay mounts lived in the sandboxes' own mount namespaces
 async cleanup(){let names=[];try{names=await readdir(this.overlays);}catch(e){if(e.code!=='ENOENT')throw e;}this.live.clear();
  for(const name of names)await removeTree(this.overlays,join(this.overlays,name)).catch(e=>console.error('Leftover Linux overlay not removed:',name,e.message));}
 // the memory area (the tmpfs that holds the overlays) is nearly full
 async low(){try{const info=await statfs(dirname(this.root));return Number(info.bavail)*Number(info.bsize)<AREA_LOW;}catch{return true;}}
}
