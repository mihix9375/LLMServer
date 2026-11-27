// v64-1 (COLLAB 11-02 03:12 §4, 17:34): the import table of a Windows .exe/.dll, read on the server and returned as an observation (never an
// error): a fetched or freshly linked exe that needs libstdc++-6.dll / libgcc_s_seh-1.dll does not start on a PC without MinGW (cf23549b).
// From the v64 analysis (verification/v64-analysis/scratch-d-tools-compat/pe-imports.mjs; fuzzed with 3,300 damaged inputs, 0 throws).
// a DLL name comes from the file's bytes: only printable ASCII, 64 characters, reaches the model
const cleanName=name=>String(name).replace(/[^\x20-\x7e]/g,'?').slice(0,64);
const MACHINES={0x14c:'x86',0x8664:'x64',0xaa64:'arm64',0x1c4:'arm',0x200:'ia64'};
const SUBSYSTEMS={1:'native',2:'windows-gui',3:'windows-console',5:'os2-console',7:'posix-console',9:'wince',10:'efi-app',14:'xbox'};
export function parsePE(buf,{maxImports=512,maxFunctions=4096}={}){
 const u16=o=>{if(o<0||o+2>buf.length)throw new RangeError('eof');return buf.readUInt16LE(o);};
 const u32=o=>{if(o<0||o+4>buf.length)throw new RangeError('eof');return buf.readUInt32LE(o);};
 try{
  if(buf.length<0x40||u16(0)!==0x5a4d)return {ok:false,error:'not a PE (no MZ)'};
  const pe=u32(0x3c);if(u32(pe)!==0x00004550)return {ok:false,error:'not a PE (no PE signature)'};
  const nSec=u16(pe+6),optSize=u16(pe+20),chars=u16(pe+22),opt=pe+24;
  const magic=u16(opt),plus=magic===0x20b;if(magic!==0x10b&&!plus)return {ok:false,error:'unknown optional header magic 0x'+magic.toString(16)};
  const subsystem=u16(opt+68),dllChars=u16(opt+70);
  const ndd=u32(opt+(plus?108:92)),dd=opt+(plus?112:96);
  const sections=[];for(let i=0;i<Math.min(nSec,96);i++){const s=opt+optSize+i*40;sections.push({va:u32(s+12),vsize:u32(s+8),raw:u32(s+20),rawSize:u32(s+16)});}
  const off=rva=>{for(const s of sections){const size=Math.max(s.vsize,s.rawSize);if(rva>=s.va&&rva<s.va+size)return s.raw+(rva-s.va);}return rva<u32(opt+60)?rva:-1;};// headers: rva = file offset
  const str=rva=>{let o=off(rva);if(o<0)throw new RangeError('bad rva');let e=o;while(e<buf.length&&buf[e]!==0&&e-o<260)e++;return buf.toString('latin1',o,e);};
  const dir=i=>i<ndd?{rva:u32(dd+i*8),size:u32(dd+i*8+4)}:{rva:0,size:0};
  const thunks=(rva)=>{if(!rva)return 0;let o=off(rva),n=0;const w=plus?8:4;
   while(o>=0&&o+w<=buf.length&&n<maxFunctions){const v=plus?buf.readBigUInt64LE(o):BigInt(buf.readUInt32LE(o));if(v===0n)break;n++;o+=w;}return n;};
  const imports=[],delay=[];
  const imp=dir(1);if(imp.rva){let o=off(imp.rva);for(let i=0;o>=0&&i<maxImports;i++,o+=20){const name=u32(o+12);if(!name&&!u32(o)&&!u32(o+16))break;imports.push({dll:str(name),functions:thunks(u32(o)||u32(o+16))});}}
  const del=dir(13);if(del.rva){let o=off(del.rva);for(let i=0;o>=0&&i<maxImports;i++,o+=32){const attr=u32(o),name=u32(o+4);if(!name)break;
   const base=attr&1?0:(plus?Number(buf.readBigUInt64LE(opt+24)):u32(opt+28));delay.push({dll:str(name-base),functions:thunks(u32(o+16)?u32(o+16)-base:0)});}}
  return {ok:true,format:plus?'PE32+':'PE32',machine:MACHINES[u16(pe+4)]??'0x'+u16(pe+4).toString(16),isDll:!!(chars&0x2000),
   subsystem:SUBSYSTEMS[subsystem]??subsystem,subsystemVersion:u16(opt+48)+'.'+u16(opt+50),timestamp:u32(pe+8),dllCharacteristics:dllChars,
   imports,delayImports:delay,dotNet:!!dir(14).rva};
 }catch(e){return {ok:false,error:e instanceof RangeError?'truncated or damaged PE ('+e.message+')':String(e.message||e)};}
}
// What the machine itself would answer about each DLL name. A server-side list can only be a hint: the PC must decide.
// - API sets (api-ms-win-*, ext-ms-win-*) are resolved by the loader of Windows 10/11.
// - SYSTEM32: DLLs that every Windows 10/11 has (KnownDLLs plus the usual ones). msvcrt.dll and ucrtbase.dll are in System32 of Windows 10/11.
// - REDIST: shipped by the Visual C++ redistributable, NOT part of Windows (a clean PC may lack it).
// - TOOLCHAIN: runtimes of MinGW-w64 / MSYS2 / Cygwin; never part of Windows.
const SYSTEM32=new Set(['kernel32.dll','kernelbase.dll','ntdll.dll','user32.dll','gdi32.dll','advapi32.dll','shell32.dll','shlwapi.dll','ole32.dll','oleaut32.dll','comdlg32.dll','comctl32.dll','ws2_32.dll','wsock32.dll','winmm.dll','msvcrt.dll','ucrtbase.dll','rpcrt4.dll','sechost.dll','imm32.dll','version.dll','winspool.drv','setupapi.dll','psapi.dll','crypt32.dll','bcrypt.dll','wininet.dll','winhttp.dll','iphlpapi.dll','dbghelp.dll','imagehlp.dll','shcore.dll','combase.dll','d3d11.dll','dxgi.dll','opengl32.dll','glu32.dll','xinput1_4.dll','dwmapi.dll','uxtheme.dll','wldap32.dll','secur32.dll','netapi32.dll','userenv.dll','msimg32.dll',
 // v64-1 review: more DLLs every Windows 10/11 has in System32
 'mswsock.dll','dnsapi.dll','ncrypt.dll','cfgmgr32.dll','powrprof.dll','propsys.dll','urlmon.dll','wtsapi32.dll','hid.dll','avrt.dll','normaliz.dll','oleacc.dll','d2d1.dll','dwrite.dll','d3d9.dll','d3d12.dll','d3dcompiler_47.dll','dinput8.dll','dsound.dll','xinput9_1_0.dll','mfplat.dll','mfreadwrite.dll','windowscodecs.dll','winusb.dll','setupapi.dll','wintrust.dll','credui.dll','mpr.dll','ntdll.dll','bcryptprimitives.dll','gdiplus.dll','comctl32.dll','shfolder.dll','version.dll','api-ms-win-crt-runtime-l1-1-0.dll']);
const REDIST=/^(?:vcruntime\d+(?:_\d)?|msvcp\d+(?:_\d)?|concrt\d+|vcomp\d+|msvcr\d+|msvcp\d+d?|vcruntime\d+d|ucrtbased|mfc\d+u?)\.dll$/i;
const TOOLCHAIN=/^(?:libgcc_s_(?:seh|dw2|sjlj)-\d+|libstdc\+\+-\d+|libwinpthread-\d+|libgomp-\d+|libssp-\d+|libatomic-\d+|libquadmath-\d+|libgfortran-\d+|libobjc-\d+|libgnat-\d+|libgnarl-\d+|cygwin1|msys-2\.0)\.dll$/i;
export function classifyDll(name,{shipped=[]}={}){
 const n=name.toLowerCase();
 if(shipped.some(s=>s.toLowerCase()===n))return 'shipped';
 if(/^(?:api|ext)-ms-win-/.test(n))return 'api-set';
 if(SYSTEM32.has(n))return 'system32';
 if(TOOLCHAIN.test(n))return 'toolchain-runtime';
 if(REDIST.test(n))return 'redistributable';
 return 'unknown';
}
export function importReport(pe,{shipped=[]}={}){
 if(!pe.ok)return {ok:false,error:pe.error};
 const rows=[...pe.imports.map(i=>({...i,delay:false})),...pe.delayImports.map(i=>({...i,delay:true}))].map(i=>({dll:i.dll,delay:i.delay,functions:i.functions,class:classifyDll(i.dll,{shipped})}));
 const missing=rows.filter(r=>!r.delay&&(r.class==='toolchain-runtime'||r.class==='unknown'));
 const risky=rows.filter(r=>r.class==='redistributable');
 return {ok:true,machine:pe.machine,format:pe.format,subsystem:pe.subsystem,subsystemVersion:pe.subsystemVersion,isDll:pe.isDll,rows,likelyMissing:missing.map(r=>r.dll),mayBeMissing:risky.map(r=>r.dll)};
}
// The model-facing observation: short, and "unknown" stays "check on the PC" (the server only knows names, the PC decides).
const cleanNote=note=>note.replace(/[^\x20-\x7e\u3000-\u30ff\u4e00-\u9fff\uff01-\uff5e、。（）]/g,'?');
export function peObservation(buf,{shipped=[]}={}){
 if(!Buffer.isBuffer(buf)||buf.length<2||buf[0]!==0x4d||buf[1]!==0x5a)return null;
 const r=importReport(parsePE(buf),{shipped});if(!r.ok)return {ok:false,note:'PE として読めませんでした（'+r.error+'）。'};
 const needs=r.likelyMissing,unknown=r.rows.filter(row=>row.class==='unknown'&&!row.delay).map(row=>row.dll);
 const note=needs.filter(dll=>!unknown.includes(dll)).length?'MinGW の実行時の DLL（'+needs.filter(dll=>!unknown.includes(dll)).join('、')+'）を読み込みます。MinGW の無い PC では起動しません。x86_64-w64-mingw32-g++ に -static を付けて作り直してください。'
  :unknown.length?'Windows に無いかもしれない DLL（'+unknown.join('、')+'）を読み込みます。PC で Test-Path C:\\Windows\\System32\\<名前> を 1 回ずつ確かめてください（PATH では確かめません）。'
  :r.mayBeMissing.length?'Visual C++ の再頒布物（'+r.mayBeMissing.join('、')+'）を読み込みます。入っていない PC では起動しません。'
  :'Windows の標準の DLL だけを読み込みます。';
 return {ok:true,machine:r.machine,subsystem:r.subsystem,isDll:r.isDll,imports:r.rows.slice(0,64).map(row=>({dll:cleanName(row.dll),class:row.class,...(row.delay?{delay:true}:{})})),likelyMissing:needs.map(cleanName),note:cleanNote(note)};
}
