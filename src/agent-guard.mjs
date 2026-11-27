import {createHash} from 'node:crypto';
import {isFileEdit,localEditTools} from './local-tools.mjs';
import {expectEvidence,expectCasesForNext,onlyEndDiffers,endOnlyAdvice,reDeriveAdvice} from './expect.mjs';
import {plannedText} from './planned-cases.mjs';
import {requestTestId} from './case-plan.mjs';
// v63.4 §3: WorkspaceShell.CheckCases (workspace.check) runs the 27B's cases through the same Expect path (design §3.2; review code-F2)
export const isExpectTool=tool=>String(tool).endsWith('.expect')||tool==='workspace.check';
const fields=['tool','path','pages','command','text','pattern','includeHidden','timeoutSeconds','element','key','keys','mode','ms','fps','amount','x','y','w','h','fromX','fromY','toX','toY','durationMs','button','actions','tier','revision','oldText','newText','line','position','startLine','lineCount','deleteCount','query','filePattern','recursive','cases','match','to','overwrite'];
const modifying=new Set(['workspace.write','workspace.replace','workspace.append','workspace.run','workspace.storage','local.write',...localEditTools,'local.run','workspace.expect','workspace.check','local.expect','desktop.click','desktop.click_at','desktop.drag','desktop.type','desktop.key','desktop.hold_key','desktop.sustain','desktop.release','desktop.scroll','desktop.sequence','workspace.fetch','local.fetch']);
const failed=result=>!!result?.error||(typeof result?.exitCode==='number'&&result.exitCode!==0);
const buildFailedRow=(result,executed)=>executed&&result?.code==='BUILD_FAILED'&&!!result.build;
// v63.3 (iii): a passing case that compared output (an expected stdout, or an expected stderr) counts until the next line-changing write
const comparedOutput=(action,result)=>result.cases.some((out,index)=>!!out?.pass&&(!!out.checkedStdout||action.cases?.[index]?.expectedStderr!==undefined));
// v63.8-2 (COLLAB 11-01 04:37, R7 + cap 6): the 3-failures breaker counts a tool's failures as before, but the count restarts at 1 when a line-changing edit
// happened since that tool's previous failure AND this failure's whole normalised output differs from the previous one's (the 8B is fixing one error after
// another: three w4 runs of 10-31 stopped at "--input-type, SyntaxError, then a third error"). Six raw failures in a row of one tool always stop.
export const FAIL_CAP=6;
export const DUP_TEXT='同一操作の反復を抑止しました';
export const DUP_GUIDE='同じ引数・同じコマンドの再実行はブロックされています。エラー出力やファイル内容を確認し、別のコマンド・別の編集内容・未確認ファイルの調査・または27Bへの相談/完了報告へ切り替えてください。';
// the stall's text (the same operation again, nothing new): also the breaker's text when the counted "failures" are repeats of a command that had succeeded
export const stallText=n=>`同じ操作で変更・新しい情報が${n}回続けて得られていません。結果を保存し、27Bへ完了可否または別の方針を相談します。`;
const failText=n=>`同じツールで${n}回続けて失敗しました。このアプローチを中断し、途中結果を保存して計画担当へ戻します。`;
const directStallText=n=>`同じ操作で変更・新しい情報が${n}回続けて得られていません。同じ読み取りや操作を繰り返さず、WorkspaceFile.Replace・WorkspaceShell.Run・Task.Finishなど別の操作へ切り替えてください。`;
const directFailText=n=>`同じツールで${n}回続けて失敗しました。エラー内容を確認し、別の方法または別ツールへ切り替えてください。`;
// v63.8-fix (COLLAB 11-01, review-P3 m4): the number the planner.ask reason names (agent.mjs): a failure breaker's own count above 3 (the cap: 6), else 3 as before (failures 3, the stall, a repeat of a success, build, case_vs_program)
export const failReasonCount=breaker=>!breaker?.kind&&!breaker?.stalled&&breaker?.failures>3&&String(breaker.message??'').startsWith(failText(breaker.failures))?breaker.failures:3;
// v63.8-fix2 (COLLAB 11-01, review-F24 m3): the reason itself: above 3 (the cap) the outputs kept changing, so it names the tool, not "the same failure"; 3 and every other breaker keep the old text
// v63.8-text (COLLAB 11-01 15:26 Q3, Windows 15:27; the 27B read "同じ失敗" as a failure): the stall and a repeat of a success (its message is the stall text) say what happened, with the message's own number
export const failReasonText=breaker=>{const stall=!breaker?.kind&&String(breaker?.message??'').match(/^同じ操作で変更・新しい情報が(\d+)回/);if(breaker?.stalled===true||stall)return '同じ操作で変更・新しい情報が'+(stall?.[1]??3)+'回続けて得られなかったため27Bへ相談します';
 const n=failReasonCount(breaker);return n>3?'同じツールで'+n+'回続けて失敗したため27Bへ相談します':'同じ失敗が3回続いたため27Bへ相談します';};
// what a failed result printed: stderr, stdout and the tool's error (not the guard's own duplicate text). Every line is normalised BEFORE it is cut
// (paths, :line:col, temp names, hex ids, durations, timestamps; digits of printed values stay, so an assertion that shows other numbers is another output)
// v63.8-fix (COLLAB 11-01, review-P3 m2): each raw line is cut to 4000 chars before the replaces (the path rule is quadratic on a long line without a slash: 100,000 chars took 11 s); then normalise, cut to 160 a line / 1500 in all, as before
const pathBase=(all,base)=>/^[\\/]|[A-Za-z_]/.test(all.slice(0,all.length-base.length))?base:all;
export function failureSignature(result){
 const err=typeof result?.error==='string'&&!result.error.startsWith(DUP_TEXT)?result.error:'';
 const text=[result?.stderr,result?.stdout,err].filter(Boolean).map(String).join('\n').replace(/\x1b\[[0-9;]*[A-Za-z]/g,'');
 const lines=text.split('\n').map(line=>line.slice(0,4000)
  .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g,'<ts>').replace(/\b(?:duration_ms|duration|elapsed|time)\b[ :=]+[\d.]+(?:\s?m?s)?/gi,'<dur>')
  .replace(/\(\s*[\d.]+\s?m?s\s*\)/g,'(<dur>)').replace(/\b\d+(?:\.\d+)?\s?ms\b/g,'<dur>').replace(/\bpid[ =:]*\d+/gi,'pid')
  .replace(/file:\/\/\/?/g,'/').replace(/(?:[A-Za-z]:)?(?:[\w.@+~\-]*[\\/])+([\w.@+~\-]+)/g,pathBase)
  .replace(/:\d+(?::\d+)?\b/g,'').replace(/\bline \d+\b/gi,'line N').replace(/\b(?:tmp|temp)[\w.\-]*\b/gi,'<tmp>')
  .replace(/\b[0-9a-f]{8,}\b/gi,'<hex>').replace(/\s+/g,' ').trim().slice(0,160)).filter(Boolean);
 return createHash('sha256').update(lines.join('|').slice(0,1500)).digest('hex').slice(0,16);
}
// v63.3 (iv-a), (iv-b), C (COLLAB 10-30 13:20, 13:25, 13:55): a failure history per case. A case is command + stdin (as expect.mjs
// sameCase); a meaningful write is a line-changing write of a non-data file (not .txt/.log/.csv); build Runs do not count.
const dataFile=path=>/\.(txt|log|csv)$/i.test(String(path??''));
const caseKey=item=>item?.planned&&item.id?'planned\u0000'+item.id:String(item?.command)+'\u0000'+String(item?.stdin??'');
const cut=(text,max)=>{const value=String(text??'');return value.length>max?value.slice(0,max)+'…':value;};
const expectedOf=item=>JSON.stringify([item?.expectedStdout??null,item?.expectedStderr??null,item?.expectedExitCode??0]);
// the hand-back shows what failed: the exit code, the stream or the limit, from the case row's mismatch (self-review 10-30 G-F1)
function failedParts(item,out){const m=out?.mismatch||{},expected=[],actual=[];
 if(m.limit){expected.push('上限内で終わる');actual.push(m.limit.message);}
 if(m.exitCode){expected.push(`exit ${m.exitCode.expected}`);actual.push(`exit ${m.exitCode.actual}`);}
 if(m.stdout){expected.push(String(item?.expectedStdout??'')||'（空）');actual.push(String(out.stdout??'')||'（空）');}
 if(m.stderr){expected.push('stderr '+(String(item?.expectedStderr??'')||'（空）'));actual.push('stderr '+(String(out.stderr??'')||'（空）'));}
 if(!expected.length){expected.push(String(item?.expectedStdout??item?.expectedStderr??`exit ${item?.expectedExitCode??0}`));actual.push(String(out?.stdout||out?.stderr||`exit ${out?.exitCode}`));}
 return {expected:cut(expected.join(' / '),200),actual:cut(actual.join(' / '),200)};}
// the case_vs_program hand-back (13:25): the case, the worker's one line on where the program breaks the rule, the rule numbers
function handBack(row,cause){
 const line=row.line||'書いていない';
 const message=`case_vs_program: ${cause==='writes'?'同じ case が合わないまま、行を変える書き換えが 3 回続きました。4 回目の書き換えは行いません。':'同じ case が、意味のある書き換え（データでないファイルの、行が変わる書き換え）無しに、同じ期待値でまた合いませんでした。'}${row.id===requestTestId?'依頼の試験 T1 は異議の対象ではないので、落ちたまま計画役に返します。':'case が誤りか、プログラムが誤りかの判断を 27B に返します。'}${row.planned?(row.id===requestTestId?`依頼の試験 ${row.id}（依頼が名指しした試験）`:`27B の case ${row.id}（rule: ${row.rule}／quote: ${row.quote}）`):`case ${row.n}`}: command=${row.command}${row.stdin!==undefined?' stdin='+JSON.stringify(row.stdin):''} ${row.planned?(row.id===requestTestId?'依頼の試験の期待':'27B が書いた期待'):'担当が書いた期待'}=${JSON.stringify(row.expected)} 実際=${JSON.stringify(row.actual)}。プログラムのどこが依頼に反するか（担当の 1 行）: ${line}。`+(row.failedTests?`落ちた試験: ${cut(row.failedTests,300)}`:'');
 if(row.planned)return {message,contents:{cause,case:row.id,planned:true,...(row.failedTests?{requestTest:true,failedTests:row.failedTests}:{}),rule:row.rule,quote:row.quote,command:row.command,...(row.stdin!==undefined?{stdin:row.stdin}:{}),expected:row.expected,actual:row.actual,line}};
 return {message,contents:{cause,case:row.n,command:row.command,...(row.stdin!==undefined?{stdin:row.stdin}:{}),expected:row.expected,actual:row.actual,line}};
}
export class AgentGuard {
 constructor(state={}){this.state=state;state.recent??=[];state.failures??={};state.epoch??=0;state.commands??=[];state.writes??=[];state.reads??=[];}
 inspect(action){
  const key=createHash('sha256').update(JSON.stringify(fields.filter(k=>action[k]!==undefined).map(k=>[k,action[k]]))).digest('hex');
  // v63.3 (iv-b): while a case keeps failing, the 4th line-changing write since it started failing is refused and the planner judges
  if(this.caseHandBack!==false&&isFileEdit(action.tool)&&!dataFile(action.path)){const over=Object.values(this.state.caseTrack||{}).find(row=>row.writes>=3);
   if(over){const hand=handBack(over,'writes');return {key,duplicate:false,result:{error:hand.message,code:'CASE_VS_PROGRAM',executed:false,refused:true,caseVsProgram:hand.contents}};}}
  const prior=this.state.recent.filter(row=>row.key===key&&row.epoch===this.state.epoch).at(-1);
  const occurrences=this.state.recent.filter(row=>row.key===key&&row.epoch===this.state.epoch).length;
  if(!prior)return {key,duplicate:false};
  if((action.tool==='desktop.screenshot'||action.tool==='desktop.video'||action.tool==='desktop.zoom')&&!failed(prior.result))return {key,duplicate:true,warning:'最新の画面・動画または拡大領域は既に取得済みで、この入力に添付されています。',result:{error:'直前に同じ画面・動画または同じ範囲の拡大を取得済みです。このターンに添付されている最新の画像・OCR結果を確認し、別の領域を拡大するか Desktop.HoldKey / Desktop.ClickAt / Desktop.Drag / Desktop.Key / Desktop.Sequence / User.Ask / Task.Finish を選んでください。',code:'DUPLICATE_OP',executed:false,reused:true}};
  if(['desktop.key','desktop.hold_key','desktop.sustain','desktop.click_at','desktop.drag','desktop.scroll','desktop.sequence'].includes(action.tool)&&!failed(prior.result))return {key,duplicate:false};
  const warning='同じ操作を繰り返しています。前回の結果を確認し、空出力や失敗なら別の方法・質問・27Bへの引き継ぎを選んでください。';
  // Never replay a shell command with possible side effects. Reads are cached briefly only.
  const readSoft=action.tool.endsWith('.read')&&!failed(prior.result);
  const cacheWindow=action.tool==='local.read'?30000:2000;
  const reuse=action.tool!=='desktop.screenshot'&&(action.tool.endsWith('.run')||isExpectTool(action.tool)||(!modifying.has(action.tool)&&Date.now()-prior.time<cacheWindow));
  if(reuse&&readSoft&&occurrences<2){
   const readGuidance='既に最新の内容を取得済みです。次は編集・実行・finishのいずれかを選択してください';
   return {key,duplicate:true,warning:readGuidance,result:{...prior.result,reused:true,executed:false,warning:readGuidance,message:readGuidance,navigation:'[System Navigation] '+readGuidance,previousExecutionAt:prior.time}};
  }
  return {key,duplicate:true,warning,...(reuse?{result:{...prior.result,reused:true,executed:false,warning,previousExecutionAt:prior.time,...(occurrences>=2?{error:DUP_TEXT+'。別のアプローチが必要です。',...(prior.result?.code?{}:{code:'DUPLICATE_OP'})}:{})}}:{})};
 }
 record(action,decision,result){
  const executed=result?.executed!==false&&!result?.reused;
  if(executed&&!failed(result)&&action.tool.endsWith('.read')&&typeof result?.content==='string'){
   const path=action.tool==='workspace.read'&&action.path.startsWith('/workspace/')?action.path.slice(11):action.path,key=action.tool+'\n'+path,observedSha256=createHash('sha256').update(result.content).digest('hex');this.state.reads=this.state.reads.filter(row=>row.tool+'\n'+row.path!==key);this.state.reads.push({tool:action.tool,path,content:result.content.slice(0,3000),truncated:!!result.truncated||result.content.length>3000,sha256:result.version??observedSha256,observedSha256,...(Number.isInteger(result.startLine)?{startLine:result.startLine,endLine:result.endLine,partialLine:!!result.partialLine,numbered:!!result.numbered}:{})});this.state.reads=this.state.reads.slice(-8);
  }
  const write=isFileEdit(action.tool),diff=result?.diff;
  const unchanged=write&&!!diff&&!diff.created&&!diff.omitted&&!diff.truncated&&!diff.newlineChanged&&diff.added===0&&diff.removed===0;
  if(executed&&modifying.has(action.tool)&&!unchanged)this.state.epoch++;
  if(write&&executed&&!failed(result)&&!unchanged)this.state.noProgress={};
  // v63.1 review: a write that changed lines makes the newest Expect's result stale (newline-only writes do not)
  const editedLines=write&&executed&&!failed(result)&&!!diff&&(diff.created||diff.omitted||diff.truncated||diff.added>0||diff.removed>0);
  // v63.8-2: the edits seen so far (the failure counter below asks whether one happened since a tool's previous failure)
  if(editedLines)this.state.editSeq=(this.state.editSeq||0)+1;
  // v63.3: a meaningful write counts toward every case that is failing now; after the (iv-a) hint its reason is the worker's one line
  if(editedLines&&!dataFile(action.path)&&!this.state.buildBroken)for(const row of Object.values(this.state.caseTrack||{})){if(!(localEditTools.includes(action.tool)&&row.writeBetween))row.writes++;row.writeBetween=true;if(row.reDerive)row.line=cut(action.reason||action.thoughtSummary,200)||row.line;}
  let stalled=0,caseBreaker=null;
  if(executed&&!failed(result)&&(unchanged||['workspace.read','workspace.ocr','workspace.view_image','local.read','local.search','workspace.list','local.list','local.info'].includes(action.tool))){
   this.state.noProgress??={};const value=unchanged?'unchanged':JSON.stringify(Array.isArray(result)?result:result?.content??result?.entries??result)??'null';
   const fingerprint=createHash('sha256').update(value).digest('hex'),previous=this.state.noProgress[decision.key];stalled=previous?.fingerprint===fingerprint?previous.count+1:1;
   this.state.noProgress[decision.key]={fingerprint,count:stalled};this.state.noProgress=Object.fromEntries(Object.entries(this.state.noProgress).slice(-32));
   // v63.1 (COLLAB 10-29 12:05): after a failed Expect, rewriting the same program or reading it again cannot change that case; the
   // generic "go on to run or finish" contradicted the failed check (v63 comparison: all 10 no-judgement stops were this loop)
   // The newest Expect decides (Windows 12:50: a passing build Run after it must not bring back "go on to finish"). When a line-changing
   // write or any Run (sed -i, a rebuild) came after it, its result may be stale: run the same Expect again; otherwise the case hint.
   const latest=this.state.commands.findLast(row=>row.expect),afterFailedExpect=!!latest&&latest.exitCode!==0,stale=afterFailedExpect&&!!this.state.changedSinceExpect,
    // v63.2 (COLLAB 14:43 F3, F1): the first sentence follows the path (a same-content write or a re-read); a case that differs only at
    // the very end gets the trimEnd advice instead
    plannedLatest=latest?.source==='planned',rows=Object.values(this.state.caseTrack||{}).filter(row=>row.reDerive&&!!row.planned===plannedLatest),
    reDerive=rows.map(row=>plannedLatest?row.id:row.n),failingPlanned=Object.entries(this.state.plannedLast||{}).filter(([,row])=>!row.pass).map(([id])=>id),
    // v63.8-3(i) (3i-9): every case that failed in the newest CheckCases was replaced since (its result is gone): the case text would name no case; say that the replaced cases are to be run again
    replacedNow=(this.state.replacedCases||[]).filter(id=>!this.state.plannedLast?.[id]),
    caseHint=plannedLatest?(latest.restoreFailed?plannedText.restoreFailed(latest.restoreFailed):stale?(reDerive.length?plannedText.reDerive(reDerive):plannedText.stale(Object.keys(this.state.plannedLast||{}))):!failingPlanned.length&&replacedNow.length?plannedText.stale(replacedNow):onlyEndDiffers(latest)?plannedText.endOnly(failingPlanned):plannedText.failed(failingPlanned))
     :stale?(reDerive.length?reDeriveAdvice(reDerive):'最後の照合（Expect）は合っていません。その後に書き換えかコマンドがあったので、まず同じ Expect をやり直して、今のプログラムで確かめます。')
     :onlyEndDiffers(latest)?'最後の照合（Expect）の'+endOnlyAdvice
     :(unchanged?'同じ内容で書き直しても、合わない case の結果は変わりません。':'読み直しでは、合わない case の結果は変わりません。')+'その case の stdin・command・期待値を依頼の文と見比べ、依頼の文に書かれた値・規則どおりに作れているか確かめます。作れていなければ case を直して Expect をやり直し、依頼どおりの case なら依頼を満たさない点として報告します。';
   if(unchanged){result.unchanged=true;result.message='ファイルは既に同じ内容です。差分はありません。'+(afterFailedExpect?caseHint:'再書き込みせず、必要な実行検証または担当の完了へ進んでください。');}
   else if(stalled===2&&afterFailedExpect&&result&&typeof result==='object'&&!Array.isArray(result))result.message='同じ内容をもう一度読みました。'+caseHint;
   else if(stalled===2&&!afterFailedExpect&&action.tool.endsWith('.read')&&result&&typeof result==='object'&&!Array.isArray(result)){result.message='既に最新の内容を取得済みです。次は編集・実行・finishのいずれかを選択してください';result.navigation='[System Navigation] 既に最新の内容を取得済みです。次は編集・実行・finishのいずれかを選択してください';}
   if(stalled>=3){result.error=this.directMode?directStallText(3):stallText(3);result.noProgress=true;if(!result.code)result.code='NO_PROGRESS';}
  }
  // v63.1: a write that only adds or drops the final newline changes no line, so say so (it still counts as a change, as before)
  if(write&&executed&&!failed(result)&&!!diff&&!diff.created&&!diff.omitted&&!diff.truncated&&diff.newlineChanged&&diff.added===0&&diff.removed===0&&result&&typeof result==='object'){
   result.message='中身の行は変わっていません（ファイル末尾の改行の有無だけが変わりました）。行の内容を直したことにはなりません。';
  }
  // outputCompared (planned_cases' output condition, from v63.3 (iii)) is cleared by any line-changing write, a data file too (it can be the program's input); a Run that edits the
  // program (sed -i) does not clear it: none of 122 recorded Runs did that, and clearing on every Run would let a build revoke it (15:27)
  if(editedLines)this.programChanged();
  // v63.8-2: `ok` = the operation's first result did not fail; a reused copy inherits it from the row it copies, so it survives the 8-row window (the original has left it after 8 repeats)
  // v63.8-fix (COLLAB 11-01, review-P3 m1): `sig` = the original's failure signature, carried the same way (an error-only original has no stdout/stderr for its copy to show); a row without it (old state) takes the copy's own
  // v63.8-fix2 (COLLAB 11-01, review-F24 m5): an executed BUILD_FAILED row keeps the count (below) and never reads a signature, so none is computed or stored for it
  const buildFailed=result?.code==='BUILD_FAILED'&&executed;
  let originOk=true,failSig;
  if(!result?.refused){const origin=result?.reused?this.state.recent.findLast(row=>row.key===decision.key&&row.epoch===this.state.epoch):null;originOk=origin?origin.ok??!failed(origin.result):!failed(result);
   failSig=origin?.sig??(failed(result)&&!buildFailed?failureSignature(result):undefined);
   this.state.recent.push({key:decision.key,epoch:this.state.epoch,time:Date.now(),result,ok:originOk,...(failSig!==undefined?{sig:failSig}:{})});this.state.recent=this.state.recent.slice(-8);}
  // v63.3: a case_vs_program refusal is not a tool failure (it must not reach the 3-failures breaker); it hands back at once
  if(action.tool==='workspace.check'&&executed){this.state.buildFailures=buildFailed?(this.state.buildFailures||0)+1:0;this.state.buildUnchanged=buildFailed;}
  // v63.8-2 (R7 + cap 6): failTrack[tool]={raw,sig,seq,rep} (raw consecutive failures, the previous failure's output signature and edit count, how many counted
  // rows repeated a command that had succeeded) is trusted only while failures[tool]>0, so every `state.guard.failures={}` reset (advice, answers) clears it too
  const tool=action.tool,prior=this.state.failures[tool]||0,track=prior>0?this.state.failTrack?.[tool]:null;let count,raw,rep=track?.rep||0;
  if(result?.refused||buildFailed){count=prior;raw=track?.raw||prior;}
  else if(failed(result)){const sig=failSig,seq=this.state.editSeq||0,restart=!!track&&seq>track.seq&&sig!==track.sig;
   raw=(track?.raw||prior)+1;count=restart?1:prior+1;rep=(restart?0:rep)+(this.repeatOfSuccess(result,originOk)?1:0);(this.state.failTrack??={})[tool]={raw,sig,seq,rep};}
  else{count=0;raw=0;rep=0;if(this.state.failTrack)delete this.state.failTrack[tool];}
  this.state.failures[tool]=count;
  if(result?.refused&&result.caseVsProgram)caseBreaker={open:true,kind:'case_vs_program',tool:action.tool,failures:0,message:result.error,caseVsProgram:result.caseVsProgram};
  if(action.tool==='workspace.check'&&executed)this.state.buildBroken=result?.code==='BUILD_FAILED';
  if(action.tool==='workspace.check'&&buildFailedRow(result,executed))this.buildRow(action,result);
  if(action.tool.endsWith('.run')&&executed&&typeof result?.exitCode==='number'){
   if(result.exitCode===0)this.state.noProgress={};
   this.state.commands.push({tool:action.tool,command:action.command,exitCode:result.exitCode,stdout:String(result.stdout||'').slice(0,1200),stderr:String(result.stderr||'').slice(0,600),startedAt:result.startedAt||new Date().toISOString(),finishedAt:result.finishedAt||new Date().toISOString()});
   this.state.commands=this.state.commands.slice(-30);this.state.changedSinceExpect=true;
  }
  if(isExpectTool(action.tool)&&executed&&Array.isArray(result?.cases)){const planned=action.tool==='workspace.check';this.expectRow(action,result);if(!planned)this.state.lastExpect=expectCasesForNext(action,result);
   // v63.3: the failure history per case: (iv-a) a case that fails again after a meaningful write; C the same case with the same expected
   // value failing again with no meaningful write in between (a build Run alone is not one) hands back on that 2nd failure
   const track=this.state.caseTrack??={},seen=new Set(),again=[];let identical=null;
   (action.cases||[]).forEach((item,index)=>{const out=result.cases[index],id=caseKey(planned?{...item,planned:true}:item);if(seen.has(id))return;seen.add(id);if(!out?.ran)return;const old=track[id];
    if(out.pass){delete track[id];return;}
    const now={n:index+1,...(planned?{planned:true,id:item.id,rule:cut(item.rule,120),quote:cut(item.quote,120),...(item.requestTest&&out.failedTests?{failedTests:cut(out.failedTests,400)}:{})}:{}),command:cut(item.command,300),stdin:item.stdin===undefined?undefined:cut(item.stdin,200),...failedParts(item,out),why:cut(item.why,120),expectedKey:expectedOf(item),observed:JSON.stringify([out.exitCode,cut(out.stdout,400),cut(out.stderr,200)])};
    if(!old){track[id]={...now,writes:0,writeBetween:false,reDerive:false};return;}
    // a case whose expected value was changed (what (iv-a) asks for) starts again: earlier writes and the re-derive do not carry over (Windows 15:05)
    if(old.expectedKey!==now.expectedKey){Object.assign(old,now,{writes:0,writeBetween:false,reDerive:false,line:undefined});return;}
    if(out.endOnly)old.reDerive=false;else if(old.writeBetween){old.reDerive=true;again.push(planned?item.id:now.n);}else if(old.expectedKey===now.expectedKey&&old.observed===now.observed&&!identical)identical={...old,...now};
    Object.assign(old,now,{writeBetween:false});});
   for(const id of Object.keys(track))if(!seen.has(id)&&id.startsWith('planned\u0000')===planned)delete track[id];
   if(!planned)this.state.ownLast=!!result.pass;
   if(planned){this.plannedUpdate(action,result);
    // (iv-b) for the 27B's cases (design §3.6, review code-F8): an edit that lowered the number of failing cases is progress, not a repeat
    // review t1-1: a failed T1 counts as its failing tests (one when the runner does not say), so progress inside T1 is progress
    const failing=(action.cases||[]).reduce((n,item,index)=>{const out=result.cases[index];return out&&!out.pass?n+(out.requestTest&&out.failedCount>0?out.failedCount:1):n;},0);
    if(this.state.plannedFailing!==undefined&&failing<this.state.plannedFailing)for(const row of Object.values(track))if(row.planned)row.writes=0;
    this.state.plannedFailing=failing;}
   this.state.caseTrack=Object.fromEntries(Object.entries(track).slice(-16));
   // v63.3 (iii) after (b'') 15:27 (a): a passing case that compared output counts until the next line-changing write
   if(comparedOutput(action,result))this.state.outputCompared=true;
   const notes=[];if(again.length)notes.push(planned?plannedText.reDerive(again):reDeriveAdvice(again));
   if(notes.length)result.note=[result.note,...notes].filter(Boolean).join(' ');
   if(identical&&this.caseHandBack!==false)caseBreaker={open:true,kind:'case_vs_program',tool:action.tool,failures:0,...(({message,contents})=>({message,caseVsProgram:contents}))(handBack(identical,'identical'))};}
  if(write&&executed&&!failed(result))this.state.writes.push({tool:action.tool,path:action.path});
  // v64-1: a verified Fetch is a written file on its destination side (the path in the tool's own namespace, with its SHA-256)
  if(/\.fetch$/.test(action.tool)&&result?.verified===true&&!failed(result))this.state.writes.push({tool:action.tool,path:result.to,sha256:result.sha256,verified:true});
  if(caseBreaker)return caseBreaker;
  if(stalled>=3)return {open:true,tool:action.tool,failures:stalled,message:result.error,stalled:true,changedSinceCheck:!!this.state.changedSinceExpect};
  // count>=3: three in a row as before (or three since a restart); raw>=FAIL_CAP: six in a row whatever the edits. When every counted row repeated a command that had succeeded the stall's text is used (nothing failed; the stop position is the same)
  if(count>=3||raw>=FAIL_CAP)return {open:true,tool:action.tool,failures:Math.max(raw,count),message:count>=3&&rep===count?(this.directMode?directStallText(count):stallText(count)):(this.directMode?directFailText(Math.max(raw,count)):failText(Math.max(raw,count)))};
  // v63.9 (loop 9e85e642): only a CheckCases row opens it. buildFailures changes only on an executed CheckCases, so at 5 and over it opened on every
  // step (a read, a write, the duplicate suppression's copy) until a build passed: each step went back to the 27B
  if(action.tool==='workspace.check'&&(this.state.buildFailures||0)>=5)return {open:true,tool:action.tool,failures:this.state.buildFailures,message:plannedText.buildStuck(this.state.buildFailures)};
  return null;
 }
 // v63.8-2: the duplicate suppression's error on a reused result whose original did not fail (exit 0, or no error): the same operation was repeated, nothing failed
 repeatOfSuccess(result,originOk){
  if(!result?.reused||typeof result.error!=='string'||!result.error.startsWith(DUP_TEXT))return false;
  return typeof result.exitCode==='number'?result.exitCode===0:!!originOk;
 }
 // v63.8-3(i) (COLLAB 11-01 04:37, R4): what one executed Expect or CheckCases run leaves in the evidence: its commands row (record() and foldPlannedRun use these three), the 27B cases'
 // results and passes, and the build row of a failed build
 expectRow(action,result){const row={...expectEvidence(action.tool,action,result),source:action.tool==='workspace.check'?'planned':'own',...(result.restoreFailed?{restoreFailed:result.restoreFailed}:{}),startedAt:result.startedAt||new Date().toISOString(),finishedAt:result.finishedAt||new Date().toISOString()};this.state.commands.push(row);this.state.commands=this.state.commands.slice(-30);this.state.changedSinceExpect=false;}
 buildRow(action,result){const build=result.build;
  this.state.commands.push({tool:action.tool,command:build.command,exitCode:build.exitCode,stdout:String(build.stdout||'').slice(0,1200),stderr:String(build.stderr||'').slice(0,600),build:true,source:'planned',startedAt:result.startedAt||new Date().toISOString(),finishedAt:result.finishedAt||new Date().toISOString()});this.state.commands=this.state.commands.slice(-30);this.state.changedSinceExpect=true;}
 plannedUpdate(action,result){this.state.plannedChanged=false;this.state.plannedLast??={};this.state.plannedPassed??=[];this.state.plannedOutputPassed??=[];
  (action.cases||[]).forEach((item,index)=>{const out=result.cases[index]||{};this.state.plannedLast[item.id]={pass:!!out.pass&&!result.restoreFailed,ran:!!out.ran,...(result.restoreFailed?{restoreFailed:true}:{}),exitCode:out.exitCode,stdout:String(out.stdout??'').slice(0,400),stderr:String(out.stderr??'').slice(0,200)};
   this.state.plannedPassed=this.state.plannedPassed.filter(id=>id!==item.id);this.state.plannedOutputPassed=this.state.plannedOutputPassed.filter(id=>id!==item.id);
   if(out.pass&&!result.restoreFailed){this.state.plannedPassed.push(item.id);if(item.expectedStdout!==undefined||item.expectedStderr!==undefined)this.state.plannedOutputPassed.push(item.id);}});}
 // v63.8-3(i): the harness's own CheckCases run at a stop (runPlannedCases' output, action.cases = the rows it ran) as the evidence a CheckCases step would have left: the commands row, plannedLast /
 // plannedPassed / plannedOutputPassed / outputCompared / plannedChanged, the build counters. NOT the (iv) case history (caseTrack) or plannedFailing (the stop is over). false: nothing was run
 foldPlannedRun(action,result){
  if(!result||result.executed===false)return false;
  const buildFailed=result.code==='BUILD_FAILED';this.state.buildFailures=buildFailed?(this.state.buildFailures||0)+1:0;this.state.buildUnchanged=buildFailed;this.state.buildBroken=buildFailed;
  if(buildFailedRow(result,true))this.buildRow(action,result);
  if(Array.isArray(result.cases)){this.expectRow(action,result);this.plannedUpdate(action,result);if(comparedOutput(action,result))this.state.outputCompared=true;}
  return true;}
 // v63.2: the newest Expect's cases for runExpect's previous (not part of the evidence the planner sees)
 lastExpect(){return this.state.lastExpect||[];}
 // v63.6 (Windows 09:40 (2)): the harness's rerun saw the case pass: its (iv) count starts again
 caseTrackReset(id){if(this.state.caseTrack)delete this.state.caseTrack['planned\u0000'+id];}
 caseReplaced(id){this.state.epoch++;if(!(this.state.replacedCases??=[]).includes(id))this.state.replacedCases.push(id);this.state.plannedPassed=(this.state.plannedPassed||[]).filter(row=>row!==id);this.state.plannedOutputPassed=(this.state.plannedOutputPassed||[]).filter(row=>row!==id);
  if(this.state.plannedLast)delete this.state.plannedLast[id];if(this.state.caseTrack)delete this.state.caseTrack['planned\u0000'+id];this.state.plannedFailing=undefined;}
 // v63.4 §3: the program changed (a line-changing write, or a Run that changed a source file): the passes of the 27B's cases and the
 // output comparison no longer hold, and every failing case counts the change (review risk-I15: sed -i must not get around the counter)
 programChanged({byRun=false}={}){if(Object.values(this.state.plannedLast||{}).some(row=>!row.pass))this.state.plannedFixTried=true;this.state.changedSinceExpect=true;this.state.outputCompared=false;this.state.plannedPassed=[];this.state.plannedOutputPassed=[];this.state.plannedChanged=true;this.state.ownLast=null;this.state.buildUnchanged=false;
  if(!byRun)return null;
  for(const row of Object.values(this.state.caseTrack||{})){row.writes++;row.writeBetween=true;}
  const over=this.caseHandBack!==false&&Object.values(this.state.caseTrack||{}).find(row=>row.writes>3);
  if(!over)return null;const hand=handBack(over,'writes');return {open:true,kind:'case_vs_program',tool:'workspace.run',failures:0,message:hand.message,caseVsProgram:hand.contents};}
 evidence(){return {commands:this.state.commands,writtenFiles:this.state.writes.slice(-30),readFiles:this.state.reads};}
}
