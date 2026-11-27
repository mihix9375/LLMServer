// v64-1 (COLLAB 11-02 03:12 §1, 03:23, 03:26 §5, 17:34): copy one file between the server workspace and the user's PC workspace.
// The 11-01 snake.exe (2,572,927 B) took 17.9 minutes and never arrived: the attachment path is closed during a job (409), and the
// 8B / planner had no way across but retyping text. LocalFile.FetchFromServer (local.fetch) and WorkspaceFile.FetchFromPC
// (workspace.fetch) move the bytes over the PC helper's protocol-3 operations local.put / local.get in 1 MiB raw chunks (base64), and
// the receiving side checks size and SHA-256 before the file appears (a mismatch leaves nothing behind). No overwrite unless asked;
// an overwrite reports what it replaced (a PC file cannot be restored).
import {createHash,randomUUID} from 'node:crypto';
import {lstat,open,readFile,rename,rm,link,mkdir} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {dirname,basename,join} from 'node:path';
import {win32} from 'node:path';
import {checkedPath} from './workspace.mjs';
import {peObservation} from './pe-imports.mjs';
export const fetchLimits=Object.freeze({fileBytes:8*1024*1024,chunkBytes:1024*1024,pathChars:240,protocol:3});
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export class FetchError extends Error{constructor(code,message,extra={}){super(message);this.code=code;this.toolResult={error:message,code,changed:false,...extra};}}
// Path rules per side and role:
//  'server-source'  a server file to send: relative to /workspace (a leading /workspace/ is dropped); checkedPath's rules (letters, digits,
//                   _ . - /, 160 characters, no '..', no links). Windows naming does not apply to a file that stays on the server.
//  'server'         a server destination: the same, and it must name a file (not end in a separator).
//  'pc'             a PC destination: the checks safeArtifact applies to job artifacts on the PC (reserved device names even with an
//                   extension, <>"|?*, control characters, ':', a trailing dot or space, '..'), 240 characters (Qwen27Desktop.exe has no
//                   long-path manifest), relative to the PC workspace (an absolute path inside pcRoot is made relative); a file name.
//  'pc-source'      a PC file to bring in: the same name rules; an absolute path is passed on as it is (the helper decides, a read-only
//                   root the user chose is fine), still without '..', ':' after the drive or a trailing dot or space.
const RESERVED=/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\..*)?$/i;
export function transferName(path,side,{pcRoot}={}){
 let text=typeof path==='string'?path.trim():'';
 const bad=why=>new FetchError('FETCH_BAD_PATH','転送先・転送元のパスが使えません（'+why+'）。'+(side.startsWith('server')?'鯖の作業場の中の相対パスで、英数字・_ . - / の名前にしてください。':'PC の作業場の中の相対パスで、普通のファイル名にしてください。'),{path});
 if(!text)throw bad('空です');
 if(/[\u0000-\u001f]/.test(text))throw bad('制御文字があります');
 const destination=side==='server'||side==='pc';
 if(destination&&/[\\/]$/.test(text))throw bad('to はファイルの名前です。フォルダーで終わらせず、ファイル名まで書いてください');
 if(side.startsWith('server')){
  text=text.replace(/^\/workspace(?:\/|$)/,'');
  if(text.length>160)throw bad('160 字を超えています');if(!/^[A-Za-z0-9_./-]+$/.test(text))throw bad('英数字・_ . - / 以外の文字があります');
  if(text.startsWith('/'))throw bad('/workspace の外の絶対パスです');
  const parts=text.split('/').filter(part=>part&&part!=='.');if(!parts.length)throw bad('ファイル名がありません');if(parts.includes('..'))throw bad('.. があります');
  return parts.join('/');
 }
 if(text.length>fetchLimits.pathChars)throw bad(fetchLimits.pathChars+' 字を超えています');
 if(/[<>"|?*]/.test(text))throw bad('使えない文字があります');
 const drive=/^[A-Za-z]:[\\/]/.test(text)?text.slice(0,3):'',absolute=!!drive||/^[\\/]/.test(text)||/^[A-Za-z]:/.test(text);
 const check=parts=>{if(!parts.length)throw bad('ファイル名がありません');for(const part of parts){if(part==='..')throw bad('.. があります');if(/[. ]$/.test(part))throw bad('末尾が . か空白です');if(RESERVED.test(part))throw bad(part+' は Windows の予約名です');if(part.includes(':'))throw bad(': があります');}};
 if(absolute&&side==='pc-source'){if(!drive)throw bad('ドライブの無い絶対パスです');check(text.slice(3).split(/[\\/]+/).filter(part=>part&&part!=='.'));return text;}
 if(absolute){const rootText=String(pcRoot??'').replace(/[\\/]+$/,''),norm=text.replace(/\//g,'\\');
  if(!rootText||!norm.toLowerCase().startsWith(rootText.replace(/\//g,'\\').toLowerCase()+'\\'))throw bad('PC の作業場（'+(rootText||'不明')+'）の外です');text=norm.slice(rootText.length+1);}
 const parts=text.split(/[\\/]+/).filter(part=>part&&part!=='.');check(parts);
 return parts.join('\\');
}
const serverPath=async(root,path)=>{try{return await checkedPath(root,path);}catch(e){throw new FetchError('FETCH_BAD_PATH','鯖の作業場のパスが使えません（'+e.message+'）。英数字・_ . - / の相対パスにしてください。',{path});}};
// Server -> PC. perform(tool,args) is DesktopBroker.perform bound to the job's PC session.
export async function fetchToPC({root,path,to,overwrite=false,perform,signal,pcRoot}){
 const started=Date.now(),source=transferName(path,'server-source'),target=transferName(to||basename(source),'pc',{pcRoot});
 const file=await serverPath(root,source);let info;
 try{info=await lstat(file);}catch(e){if(e.code==='ENOENT')throw new FetchError('FETCH_SOURCE_MISSING','鯖の作業場に '+source+' がありません。WorkspaceFile.List で名前を確かめてください。',{path:source});throw e;}
 if(!info.isFile())throw new FetchError('FETCH_NOT_A_FILE',source+' は普通のファイルではありません（フォルダーやリンクは送れません）。',{path:source});
 if(info.size>fetchLimits.fileBytes)throw new FetchError('FETCH_TOO_LARGE',source+' は '+info.size+' バイトで、送れる大きさ（'+fetchLimits.fileBytes+' バイト）を超えています。',{path:source,bytes:info.size});
 const bytes=await readFile(file);if(bytes.length!==info.size)throw new FetchError('FETCH_SOURCE_CHANGED',source+' が読む間に変わりました。書き終わってから送り直してください。',{path:source});
 const hash=sha256(bytes),transferId=randomUUID(),chunks=Math.max(1,Math.ceil(bytes.length/fetchLimits.chunkBytes));let result;
 try{
  for(let index=0;index<chunks;index++){
   signal?.throwIfAborted();const offset=index*fetchLimits.chunkBytes,piece=bytes.subarray(offset,offset+fetchLimits.chunkBytes);
   result=await perform('local.put',{path:target,transferId,index,offset,total:bytes.length,sha256:hash,base64:piece.toString('base64'),final:index===chunks-1,overwrite:!!overwrite});
  }
 }catch(error){
  // the helper drops its temp file itself on a failed final check; a failure before the final chunk leaves it, so ask once (best effort)
  try{await perform('local.put_abort',{path:target,transferId});}catch{}
  throw pcError(error,target);
 }
 if(result?.sha256!==hash||result?.bytes!==bytes.length)throw new FetchError('FETCH_HASH_MISMATCH','PC で受け取ったファイルの大きさか SHA-256 が合いません。PC には何も残していません。もう一度送ってください。',{path:target,expected:{bytes:bytes.length,sha256:hash},got:{bytes:result?.bytes,sha256:result?.sha256}});
 return {path:source,to:result.path??target,absolutePath:result.absolutePath,bytes:bytes.length,sha256:hash,verified:true,chunks,seconds:Math.round((Date.now()-started)/100)/10,
  ...(result.replaced?{replaced:result.replaced}:{}),...peField(bytes,source)};
}
// PC -> server. putBytes(root,path,bytes,{overwrite}) is the workspace's checked, atomic write (workspace.mjs putBytes).
export async function fetchFromPC({root,path,to,overwrite=false,perform,putBytes,signal}){
 const started=Date.now(),source=transferName(path,'pc-source'),target=transferName(to||win32.basename(source),'server');
 // the destination is checked before anything is pulled from the PC (writeBytesAtomic checks it again when it writes)
 try{const info=await lstat(await serverPath(root,target));if(!info.isFile())throw new FetchError('FETCH_NOT_A_FILE','鯖の '+target+' はフォルダーかリンクなので、そこへは写せません。to にファイル名まで書いてください。',{path:target});
  if(!overwrite)throw new FetchError('FETCH_EXISTS',target+' は鯖の作業場に既にあります。別の名前にするか、置き換えるなら overwrite=true にしてください。',{path:target,bytes:info.size});}catch(e){if(e.code!=='ENOENT')throw e;}
 const parts=[];let offset=0,total=null,hash=null,chunks=0;
 do{
  signal?.throwIfAborted();let piece;
  try{piece=await perform('local.get',{path:source,offset,length:fetchLimits.chunkBytes});}catch(error){throw pcError(error,source);}
  if(total===null){total=piece?.total;hash=piece?.sha256;if(!Number.isInteger(total)||total<0||!/^[a-f0-9]{64}$/.test(String(hash)))throw new FetchError('FETCH_PC_UNAVAILABLE','PC のヘルパーの答えが読めませんでした（local.get）。',{path:source});
   if(total>fetchLimits.fileBytes)throw new FetchError('FETCH_TOO_LARGE',source+' は '+total+' バイトで、送れる大きさ（'+fetchLimits.fileBytes+' バイト）を超えています。',{path:source,bytes:total});}
  else if(piece?.total!==total||piece?.sha256!==hash)throw new FetchError('FETCH_SOURCE_CHANGED','PC の '+source+' が送る間に変わりました。書き終わってから送り直してください。',{path:source});
  const bytes=Buffer.from(String(piece?.base64??''),'base64');
  if(bytes.length!==piece?.bytes||bytes.length>fetchLimits.chunkBytes||(bytes.length===0&&offset<total))throw new FetchError('FETCH_HASH_MISMATCH','PC から受け取った塊の大きさが合いません。鯖には何も残していません。もう一度送ってください。',{path:source});
  parts.push(bytes);offset+=bytes.length;chunks++;
 }while(offset<total);
 const bytes=Buffer.concat(parts);
 if(bytes.length!==total||sha256(bytes)!==hash)throw new FetchError('FETCH_HASH_MISMATCH','PC から受け取ったファイルの大きさか SHA-256 が合いません。鯖には何も残していません。もう一度送ってください。',{path:source,expected:{bytes:total,sha256:hash},got:{bytes:bytes.length,sha256:sha256(bytes)}});
 const written=await putBytes(root,target,bytes,{overwrite:!!overwrite,sha256:hash});
 return {path:source,to:target,bytes:bytes.length,sha256:hash,verified:true,chunks,seconds:Math.round((Date.now()-started)/100)/10,
  ...(written?.replaced?{replaced:written.replaced}:{}),...(written?.storage?{storage:written.storage}:{}),...peField(bytes,target)};
}
// The server-side write: a temp file in the same folder, written, flushed, read back and hashed, then linked into place (link fails when
// the name exists, so no overwrite slips through between the check and the rename) or renamed over it when overwrite was asked.
export async function writeBytesAtomic(root,path,bytes,{overwrite=false,sha256:want=sha256(bytes)}={}){
 const file=await serverPath(root,path);if(file===root)throw new FetchError('FETCH_BAD_PATH','ファイル名を指定してください。',{path});
 let replaced=null;
 try{const info=await lstat(file);if(!info.isFile())throw new FetchError('FETCH_NOT_A_FILE',path+' は普通のファイルではないので、置き換えられません。',{path});
  if(!overwrite)throw new FetchError('FETCH_EXISTS',path+' は鯖の作業場に既にあります。別の名前にするか、置き換えるなら overwrite=true にしてください。',{path,bytes:info.size});
  replaced={bytes:info.size,sha256:await fileSha256(file)};}catch(e){if(e.code!=='ENOENT')throw e;}
 await mkdir(dirname(file),{recursive:true,mode:0o700});await serverPath(root,path);
 const temp=join(dirname(file),'.'+basename(file)+'.qwen-fetch-'+randomUUID().slice(0,8));
 try{
  const handle=await open(temp,'wx',0o600);try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
  const back=await readFile(temp);if(back.length!==bytes.length||sha256(back)!==want)throw new FetchError('FETCH_HASH_MISMATCH','鯖に書いたファイルを読み直すと合いませんでした。何も残していません。',{path});
  if(overwrite)await rename(temp,file);else{try{await link(temp,file);}catch(e){if(e.code==='EEXIST')throw new FetchError('FETCH_EXISTS',path+' は鯖の作業場に既にあります。',{path});throw e;}await rm(temp,{force:true});}
 }catch(error){await rm(temp,{force:true});throw error;}
 return {written:path,bytes:bytes.length,...(replaced?{replaced}:{})};
}
// A helper answer with a FETCH_ code keeps it; any other answer from the helper is a refusal to read (FETCH_PC_REFUSED: retrying unchanged
// does not help); no answer at all (time-out, disconnect, the protocol or permission gate) is FETCH_PC_UNAVAILABLE.
function pcError(error,path){
 if(error instanceof FetchError)return error;
 const answered=error?.toolResult,code=answered?.code,message=String(answered?.error??error?.message??error).replace(/^PC: /,'').slice(0,300);
 if(typeof code==='string'&&code.startsWith('FETCH_'))return Object.assign(new FetchError(code,message,{path}),{toolResult:{...answered,error:message,changed:false}});
 if(answered)return new FetchError('FETCH_PC_REFUSED','PC のヘルパーが断りました（'+message+(code?'、'+code:'')+'）。',{path,helperCode:code});
 return new FetchError('FETCH_PC_UNAVAILABLE','PC との受け渡しができませんでした（'+message.slice(0,200)+'）。',{path});
}
const fileSha256=file=>new Promise((resolve,reject)=>{const hash=createHash('sha256');createReadStream(file).on('error',reject).on('data',chunk=>hash.update(chunk)).on('end',()=>resolve(hash.digest('hex')));});
function peField(bytes,path){if(!/\.(?:exe|dll)$/i.test(path))return {};const pe=peObservation(bytes);return pe?{pe}:{};}
