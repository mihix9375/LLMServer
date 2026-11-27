// v63.4 §3 (COLLAB 10-30 18:10-20:50; verification/v63-4-design.md §3): the 8B side of the 27B's cases. The 8B runs them with
// WorkspaceShell.CheckCases and cannot change them; Task.DisputeCase asks the 27B (judgeCase) when a case seems to contradict the request.
// This module keeps the case index the 8B sees, the gate for a dispute, the judge call, and every text the 8B gets about these cases
// (one place, so no other text tells the 8B to fix a case it cannot change).
import {caseSchema,caseProblem,requestTestId} from './case-plan.mjs';
// what the 8B's input carries for the cases (the full case is in each CheckCases row)
export const casesIndex=cases=>(cases||[]).map(({id,rule})=>({id,rule}));
const normalized=text=>String(text??'').normalize('NFKC').replace(/[\s`'"「」『』]/g,'');
// the machine check for kind=presentation: equal once whitespace is collapsed, letters are lowercased and number words are compared as numbers
const numberWord=word=>/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(word)?String(Number(word)):word;
const presentationForm=text=>String(text??'').replace(/\r\n/g,'\n').trim().toLowerCase().split(/\s+/).filter(Boolean).map(numberWord).join(' ');
export const presentationOnly=(expected,actual,match='trimEnd')=>String(expected??'').trim()!==String(actual??'').trim()&&(match==='contains'?presentationForm(actual).includes(presentationForm(expected)):presentationForm(expected)===presentationForm(actual));
// design §11(c): the verify's pass a review may start from; production (agent.mjs) and the driver (v51-ab.mjs) call the same two
export const keepPlannedPass=(planned,task,result)=>{if(planned&&task?.phase==='verify'&&result?.achieved&&result.plannedPass)planned.lastPass=result.plannedPass;};
export const plannedPassFor=(planned,task)=>task?.phase==='review'?planned?.lastPass:undefined;
// the stream that the case compares and that failed: stdout when the case has an expected stdout, else stderr
const failedStream=(item,last)=>item.expectedStdout!==undefined?{expected:item.expectedStdout,actual:last.stdout,match:item.match}:{expected:item.expectedStderr,actual:last.stderr,match:'contains'};
export const disputeLimits=Object.freeze({perCase:2,perTask:3});
// the 8B gets CheckCases and DisputeCase, and planned_cases applies, only here (design §3.2, §4: no cases, the planner, the advisor or a PC task keep the 8B's own path)
export const plannedMode=(config={})=>config.modelRole==='worker'&&Array.isArray(config.cases)&&config.cases.length>0&&(config.checkTarget??'workspace')==='workspace';
// what runExpect runs for CheckCases: the case as the 27B wrote it, why = "C2: rule"
export const plannedRows=cases=>(cases||[]).map(item=>({id:item.id,why:`${item.id}: ${item.rule}`,command:item.command,stdin:item.stdin,...(item.files?.length?{files:item.files}:{}),
 ...(item.expectedStdout!==undefined?{expectedStdout:item.expectedStdout}:{}),...(item.expectedStderr!==undefined?{expectedStderr:item.expectedStderr}:{}),expectedExitCode:item.expectedExitCode??0,match:item.match,rule:item.rule,quote:item.quote,...(item.requestTest?{requestTest:true}:{})}));
// the sources a Run can change behind the counter (sed -i, cat >) and that the snapshot keeps (design §3.6)
export const sourceFile=path=>/\.(cpp|cc|c|h|hpp|mjs|js|sh|py)$/i.test(String(path));
// planned_cases (design §3.5) as two flows that do not depend on their order: every 27B case passed since the last change of the program and one
// compared output (a passing case of the 8B's own counts too: the (iii) idea); the 8B's own newest Expect since that change, when there is one, passed
export function plannedBlock(config,guardState={}){
 if(!plannedMode(config))return null;
 const passed=new Set(guardState?.plannedPassed||[]),missing=config.cases.map(item=>item.id).filter(id=>!passed.has(id));
 if(missing.length)return {kind:'planned_cases',missing};
 if(guardState?.ownLast===false)return {kind:'own_expect_failed'};
 if(!guardState?.outputCompared)return {kind:'output_not_compared',plannedHasOutput:config.cases.some(item=>item.expectedStdout!==undefined||item.expectedStderr!==undefined)};
 return null;
}
// v63.8-3(i) (COLLAB 11-01 04:37, R4 with achieved): the snapshot against the sources as they are now (the comparison restoreSnapshot makes): the files it would write back (changed or gone) and the files it would remove (added since)
export function snapshotDelta(snapshotFiles=[],nowFiles=[]){
 const kept=new Map(snapshotFiles.map(file=>[file.path,file.content])),rewrite=[...kept].filter(([path,content])=>nowFiles.find(file=>file.path===path)?.content!==content).map(([path])=>path),remove=nowFiles.filter(file=>!kept.has(file.path)).map(file=>file.path);
 return {rewrite,remove,differs:rewrite.length>0||remove.length>0};
}
// v63.8-3(i) (COLLAB 11-01 04:37, R4): would the harness run the 27B's cases once, on the program as it is, in front of the restore at a no_judgement stop? Only when the stop is about the 27B's cases
// (plannedBlock says a case has no pass) AND the evidence is stale: the program changed after the last CheckCases (plannedChanged), or a case without a pass has no result because it was replaced since
// (caseReplaced deletes its plannedLast row). Never: when the program equals the snapshot (nothing to lose), when the last CheckCases was a BUILD_FAILED and nothing changed the program since (it would
// fail the same way), or when the signal is aborted. guardState = guard.state; differs = the snapshotDelta(...) result (or its .differs); lastRow = the newest planned command row (CheckCases or its build row).
// -> {rerun, reason}: reason is why it runs (program_changed | case_replaced) or why not (not_planned_cases | aborted | same_as_snapshot | fresh | build_failed)
export function rerunAtStop({config,guardState={},differs=false,lastRow=null,aborted=false}){
 const block=plannedBlock(config,guardState),changesProgram=differs?.differs??differs;
 if(block?.kind!=='planned_cases')return {rerun:false,reason:'not_planned_cases'};
 if(aborted)return {rerun:false,reason:'aborted'};
 if(!changesProgram)return {rerun:false,reason:'same_as_snapshot'};
 const last=guardState?.plannedLast||{},changed=!!guardState?.plannedChanged;
 if(!changed&&!block.missing.some(id=>!last[id]))return {rerun:false,reason:'fresh'};
 if(lastRow?.build&&lastRow.exitCode!==0&&guardState?.buildUnchanged)return {rerun:false,reason:'build_failed'};
 return {rerun:true,reason:changed?'program_changed':'case_replaced'};
}
export const plannedBlockText=block=>block.kind==='planned_cases'?plannedText.finishRefused(block.missing):block.kind==='own_expect_failed'?plannedText.ownFailed:block.plannedHasOutput?plannedText.noOutputCompared:plannedText.noOutputCase;
// decisionSupport's next step for the 27B's cases (null: the 8B's own Expect, a failed Run and the rest keep their branches)
export function plannedNext({config,guardState={},commands=[]}){
 if(!plannedMode(config))return null;
 const ids=config.cases.map(item=>item.id),last=guardState.plannedLast||{},track=Object.values(guardState.caseTrack||{});
 const newest=commands.at(-1),latestPlanned=commands.findLast(row=>row?.source==='planned'&&row.expect),failing=ids.filter(id=>last[id]&&!last[id].pass);
 if(newest?.build&&newest.exitCode!==0)return plannedText.buildFailed(newest.command,newest.exitCode);
 if(newest&&newest===latestPlanned&&newest.restoreFailed)return plannedText.restoreFailed(newest.restoreFailed);
 if(!ids.some(id=>last[id]))return plannedText.notRunYet(ids);
 // the newest command is that CheckCases and the program has not changed since (a write adds no command row)
 if(newest&&newest===latestPlanned&&failing.length&&!guardState.plannedChanged){
  const rows=(newest.expect?.cases||[]).filter(row=>!row.pass);
  if(rows.length&&rows.every(row=>row.ran&&row.endOnly))return plannedText.endOnly(failing);
  const again=track.filter(row=>row.planned&&row.reDerive).map(row=>row.id);
  return again.length?plannedText.reDerive(again):plannedText.failed(failing);}
 const block=plannedBlock(config,guardState);
 if(!block)return null;
 if(block.kind==='planned_cases')return failing.length&&!guardState.plannedChanged?plannedText.failed(failing):plannedText.stale(block.missing);
 // the 8B's own failing Expect, when it is the newest command, keeps its own branch (its case can be fixed)
 if(block.kind==='own_expect_failed')return newest?.expect&&newest.source!=='planned'?null:plannedText.ownFailed;
 return plannedBlockText(block);
}
// the gate (design §3.3): only a case that failed in the latest CheckCases; the quote from the request, the task's instruction or the case's
// quote; presentation only when the machine check agrees; at most 2 per case and 3 per task; never a case the 27B already kept
export function disputeGate({cases=[],plannedLast={},disputes=[],request='',instruction='',args={},plannedChanged=false}){
 const item=cases.find(row=>row.id===args.case);
 if(!item)return {error:`case ${args.case} はこの担当の 27B の case にありません（${cases.filter(row=>!row.requestTest).map(row=>row.id).join('・')}）`,code:'DISPUTE_UNKNOWN_CASE'};
 // v63.5-1: T1 is the test the request names, not a case of the 27B
 if(item.requestTest)return {error:`${item.id} は依頼が名指しした試験で、27B の case ではないので、Task.DisputeCase では返せません。プログラムを直すか、achieved=false で落ちた試験を報告します。`,code:'DISPUTE_REQUEST_TEST'};
 const last=plannedLast[item.id];
 if(!last||!last.ran||last.pass)return {error:`case ${item.id} は最新の WorkspaceShell.CheckCases で落ちていません。返せるのは、最新で落ちた case だけです。`,code:'DISPUTE_NOT_FAILED'};
 // review logic-13 (a): the failure must be of the program as it is now
 if(plannedChanged)return {error:`case ${item.id} が落ちた後にプログラムが変わりました。WorkspaceShell.CheckCases をもう一度流して、まだ落ちる時に返します。`,code:'DISPUTE_STALE'};
 if(!['presentation','contradicts_request','other'].includes(args.kind))return {error:'kind は presentation・contradicts_request・other のどれかです',code:'DISPUTE_INVALID'};
 const quote=normalized(args.quote);
 if(!quote||![request,instruction,item.quote].some(text=>normalized(text).includes(quote)))return {error:'quote は、依頼の文（delegatedContext.request）・この担当の指示・その case の quote のどれかの写しにします',code:'DISPUTE_QUOTE'};
 if(args.kind==='presentation'&&(({expected,actual,match})=>expected===undefined||!presentationOnly(expected,actual,match))(failedStream(item,last)))return {error:'その違いは出し方だけではありません。プログラムを直します。',code:'DISPUTE_NOT_PRESENTATION'};
 if(disputes.some(row=>row.case===item.id&&!row.superseded&&row.verdict==='program_wrong'&&!row.rejectedFix))return {error:`case ${item.id} は 27B が依頼どおりと判定済みです。プログラムを直すか、achieved=false で期待と実際を報告します。`,code:'DISPUTE_KEPT'};
 const own=disputes.filter(row=>!row.auto);   // v63.6 review judge-2: the harness's automatic and same-flaw rows do not use the 8B's own limits
 if(own.filter(row=>row.case===item.id&&!row.superseded).length>=disputeLimits.perCase||own.length>=disputeLimits.perTask)return {error:'この担当で返せる回数を使い切りました。プログラムを直すか、achieved=false で期待と実際を報告します。',code:'DISPUTE_LIMIT'};
 return {ok:true,item,last};
}
// judgeCase (design §3.4): the 27B decides; a case_wrong verdict brings a whole replacement that passes the same lint; no "waive"
export const judgeInstruction=`あなたは 27B の計画役です。統合検証の担当（8B）が、あなたの書いた case が依頼と食い違うと返してきました。依頼の文・case・担当の引用と説明・実際の出力を見て判定します。
・case が依頼の文と食い違う、または依頼が決めていない出し方（数の表示の形・空白・大文字小文字）を完全一致にしている時は case_wrong とし、依頼どおりに直した case を fixedCase に書きます（同じ形。command・stdin・files・期待値・match）。
・case が依頼の文どおりで、プログラムの出力が依頼に反している時は program_wrong です。
・担当の言い分だけで case を直しません。依頼の文で確かめます。case を外す判定はありません。
・dispute.kind が auto の時は、担当は異議を出していません。担当がこの case の前で先へ進めずに止まりかけたので、ハーネスが判定を頼んでいます。同じように依頼の文で判定します。
・case が作業場のファイルを読む時は、input.workspaceFiles（計画役が case を書いた時に見せた中身: 頭 40 行と行数）で期待値を確かめます。見せていない中身を推測で決めて判定しません。`;
export const judgeSchema={type:'object',properties:{verdict:{type:'string',enum:['case_wrong','program_wrong']},reason:{type:'string',minLength:1,maxLength:300},fixedCase:caseSchema},required:['verdict','reason'],additionalProperties:false};
// v63.6 (b'') unjust fixes (COLLAB 10-31 13:40): the judge sees the workspace files as the planner saw them when it wrote the cases (it guessed
// token-filter's tokens.txt had no "ghi"); a file not shown to the planner (too big, binary, secret-like) is not shown here either
// Windows 13:45: the same view as the planner's (judgeWorkspaceFiles builds it with workspaceInputs); a changed file carries one line saying so
export const filesInput=files=>{const list=files||[],changed=list.filter(file=>file?.changedSinceCases).map(file=>file.path);return {workspaceFiles:list,...(changed.length?{workspaceNote:`workspaceFiles のうち ${changed.join('・')} は、case を書いた後に作業場で変わっています（今の中身を見せています）。`}:{})};};
export async function judgeCase({model,request,item,dispute,actual,workspaceFiles=[],existing=[],signal,log}){
 const reply=await model.chat(judgeInstruction,JSON.stringify({request:String(request??''),case:item,dispute,actual,...filesInput(workspaceFiles)}),judgeSchema,{signal,log,stage:'judgeCase'});
 if(reply?.verdict==='case_wrong'){const fixed=reply.fixedCase,problem=fixed?caseProblem(fixed,{goal:request,workspaceFiles,existing}):'missing';
  if(problem)return {verdict:'program_wrong',reason:`27B の直した case が確かめを通らなかった（${problem}）ため、case はそのままです。`,rejectedFix:problem};
  return {verdict:'case_wrong',reason:reply.reason,fixedCase:{id:item.id,...fixed}};}
 return {verdict:'program_wrong',reason:reply?.reason??''};
}
// v63.5-4 (COLLAB 10-31 03:15): before the stall breaker (the same action 3 times) stops a task whose 27B case fails, the harness asks the
// 27B to judge that case once (17 of the 19 no-judgement stops on the 6 added tasks were Reads in front of a case wrong on the correct
// version, with no dispute). Only when no dispute was made in the task, the newest CheckCases is of the program as it is, and a 27B case
// (not T1) failed there; the first such case is judged with its actual output. Once per task (the caller keeps that).
// v63.6-1 (COLLAB 10-31 08:55): up to autoJudgeLimit automatic judgements in a task, each of a different case; a case that was judged already
// (an automatic judgement, a same-flaw review or the 8B's dispute) is not judged again; id: the case the (iv) case_vs_program stop names (v63.8-3(ii) cvpSkip: agent.mjs no longer judges at that stop and passes no id).
// v63.8-U (COLLAB 11-01 20:00, (1)(a)): a later automatic judgement in the same task only after the program was written since the previous one
// (writtenSinceJudge, from the guard's edit count; the caller passes it). In the records the one useful second judgement came after a write; four of
// the five second judgements of the v63.8 plan A had no write (all five program_wrong, none changed a result; review-U, u-apply.md: 6 of 8 recorded
// second judgements blocked, 319 s, no useful one lost)
export const autoJudgeLimit=3;
export function autoJudgeTarget({cases=[],plannedLast={},disputes=[],plannedChanged=false,id=null,writtenSinceJudge=true}){
 if(plannedChanged||!writtenSinceJudge||disputes.filter(row=>row.auto&&!row.batch).length>=autoJudgeLimit)return null;
 // review judge-1: a same-flaw row that kept the case ("not the same flaw") is not a judgement of that case
 const judged=new Set(disputes.filter(row=>!(row.batch&&row.verdict==='kept')).map(row=>row.case));
 // review auto-2: a check whose files were not put back says nothing about the case
 const item=cases.find(row=>!row.requestTest&&(id===null||row.id===id)&&!judged.has(row.id)&&plannedLast[row.id]?.ran&&!plannedLast[row.id].pass&&!plannedLast[row.id].restoreFailed);
 return item?{item,last:plannedLast[item.id]}:null;
}
// v63.8-3(ii) carryOwn (COLLAB 11-01 04:37; checker's correction: the carried rows must not use the review's limit): the case_wrong verdicts and same-flaw replacements the 27B made earlier in the same plan
// (planned.disputes in agent.mjs, the driver's verify rows) reach the next task as rows batch:true: autoJudgeTarget does not judge those cases again (a replacement that still fails is program_wrong by
// construction) and does not count them in autoJudgeLimit (it counts auto && !batch); the same-flaw review leaves them out of its others like any judged case. One row a case, only what the 27B replaced; idempotent (a carried row stays one).
export const carryOwnRows=rows=>[...new Map((rows||[]).filter(row=>row?.case&&(row.carried||row.verdict==='case_wrong'&&row.fixedCase)).map(row=>[row.case,{case:row.case,kind:'auto',auto:true,batch:true,carried:true,verdict:'case_wrong'}])).values()];
export const autoDispute=Object.freeze({kind:'auto',quote:'',explanation:'担当（8B）から異議は出ていません。担当はこの case の前で同じ操作を 3 回くり返し、先へ進めずに止まりかけています。case が依頼の文どおりかを判定してください。'});
// v63.6-1: the (iv) case_vs_program stop (3 line-changing writes, or the same failure again without a meaningful write)
export const autoDisputeCaseVsProgram=Object.freeze({kind:'auto',quote:'',explanation:'担当（8B）から異議は出ていません。担当はこの case が合わないまま、プログラムの書き換えを続けても合わず、先へ進めずに止まりかけています。case が依頼の文どおりかを判定してください。'});
// review texts-6: the (iv) stop's other cause - the same failure again with no meaningful rewrite in between
export const autoDisputeCaseIdentical=Object.freeze({kind:'auto',quote:'',explanation:'担当（8B）から異議は出ていません。この case は、意味のある書き換えの無いまま、同じ期待値でまた合わず、担当は先へ進めずに止まりかけています。case が依頼の文どおりかを判定してください。'});
// v63.6-1: after a case_wrong verdict, one call: which of the other failing 27B cases have the same flaw (a list of replacements)
export const sameFlawInstruction=`あなたは 27B の計画役です。あなたの書いた case のうち judged の case は、依頼の文と食い違っていたので直しました（judged.reason が理由、judged.fixedCase が直した case）。同じ担当のほかの case のうち、今のプログラムで落ちている物を others に並べます（actual は実際の出力）。
・others の各 case が、judged と同じ誤り（同じ理由で依頼の文と食い違う）を持つかを、依頼の文で確かめます。
・同じ誤りを持つ case だけ sameFlaw=true とし、依頼どおりに直した case を fixedCase に書きます（同じ形。command・stdin・files・期待値・match）。
・違う理由で落ちている case（プログラムの出力が依頼に反している物を含む）は sameFlaw=false です。プログラムの今の出力に合わせて case を直すことはしません。
・迷う時は sameFlaw=false です。
・case が作業場のファイルを読む時は、input.workspaceFiles（計画役が case を書いた時に見せた中身: 頭 40 行と行数）で期待値を確かめます。見せていない中身を推測で決めて判定しません。`;
export const sameFlawSchema={type:'object',properties:{cases:{type:'array',items:{type:'object',properties:{id:{type:'string'},sameFlaw:{type:'boolean'},reason:{type:'string',minLength:1,maxLength:300},fixedCase:caseSchema},required:['id','sameFlaw','reason'],additionalProperties:false}}},required:['cases'],additionalProperties:false};
// -> [{id, verdict:'case_wrong', reason, fixedCase} | {id, verdict:'kept', reason, rejectedFix?}] for the given others only (an id the 27B
// invents is ignored); a replacement passes the same lint as a judged one or the case stays
export async function reviewSameFlaw({model,request,judged,others=[],workspaceFiles=[],existing=[],signal,log}){
 if(!others.length)return [];
 const reply=await model.chat(sameFlawInstruction,JSON.stringify({request:String(request??''),judged,others,...filesInput(workspaceFiles)}),sameFlawSchema,{signal,log,stage:'reviewSameFlaw'});
 const byId=new Map(others.map(row=>[row.case.id,row.case])),seen=new Set(),out=[];
 for(const row of reply?.cases||[]){const item=byId.get(row.id);if(!item||seen.has(row.id))continue;seen.add(row.id);
  if(!row.sameFlaw){out.push({id:row.id,verdict:'kept',reason:row.reason});continue;}
  // review sameflaw-unbounded: the replacement keeps the case's command, stdin, files, rule and quote, changes what it expects, and passes the lint
  const fixed=row.fixedCase,keep=['command','stdin','files','rule','quote'],expects=['expectedStdout','expectedStderr','expectedExitCode','match'],same=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
  const problem=!fixed?'missing':keep.find(k=>!same(fixed[k],item[k]))?'changed_'+keep.find(k=>!same(fixed[k],item[k])):expects.every(k=>same(fixed[k],item[k]))?'unchanged':caseProblem(fixed,{goal:request,workspaceFiles,existing});
  out.push(problem?{id:row.id,verdict:'kept',reason:row.reason,rejectedFix:problem}:{id:row.id,verdict:'case_wrong',reason:row.reason,fixedCase:{id:row.id,...fixed}});}
 return out;
}
// v63.8-3(ii) sfGate (COLLAB 11-01 04:37; v63-8-analysis/item3ii-notes.md section 3): before the same-flaw call, the edit-transfer test. The judged case's expectedStdout old -> new is read as a token
// diff; when the fix only deletes text (e.g. "weight":0,), the same deletion (digits and the value after a key generalised, adjacent keys also one by one; some set of occurrences, see the matcher below) is tried on the expected output of each other failing case, and a case that then equals its actual
// output (exit code too) fails for that flaw alone. The call is made only when >= 1 other case does. An edit the test cannot read (another field changed, an insertion, no deletion, too long) or an
// other case it cannot assess (no expectedStdout, match other than trimEnd, an actual output cut by the guard's 400 characters, an expected output of more than 2000 characters, a removed run of more than 200 tokens) leaves the call as it was. Pure.
// -> {call, reason, removed?, transfers?}: reason edit_unreadable:<why> | unreadable_other:<ids> | transfers | no_transfer
const editTokens=text=>String(text??'').match(/"(?:[^"\\]|\\.)*"|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|\s+|[\s\S]/gu)||[];
function editRuns(a,b){const n=a.length,m=b.length;if(n*m>4e6)return null;const dp=Array.from({length:n+1},()=>new Uint16Array(m+1)),gone=new Uint8Array(n);
 for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)dp[i][j]=a[i]===b[j]?dp[i+1][j+1]+1:Math.max(dp[i+1][j],dp[i][j+1]);
 const removed=[],added=[];let i=0,j=0,cr=null,ca=null;const flush=()=>{if(cr!==null){removed.push(cr);cr=null;}if(ca!==null){added.push(ca);ca=null;}};
 while(i<n||j<m){if(i<n&&j<m&&a[i]===b[j]){flush();i++;j++;}else if(i<n&&(j>=m||dp[i+1][j]>=dp[i][j+1])){cr=(cr??'')+a[i];gone[i]=1;i++;}else{ca=(ca??'')+b[j];j++;}}
 flush();return {removed:removed.filter(run=>run.trim()),added:added.filter(run=>run.trim()),gone};}
// v63.8-fix4 (COLLAB 11-01 08:06; v63.8-fix5, review-I-b M2): the walk above matches a token as early as it can, so a deletion can be read at another place than the one that makes sense: deleting
// "meta":{...} and "c":0 together reads as ,"meta":{"a":1 and ,"c":0} (neither balanced, no key to cut out), deleting the middle line of OK: a=1 / OK: b=2 / OK: c=3 reads as b=2\nOK: . Each deleted block is
// slid left, as git does, while the kept token before it equals its own last token (the kept text stays the same): ,"meta":{"a":1},"c":0 and \nOK: b=2. The slid runs are tried as well as the diff's own runs,
// never instead of them; [] when nothing moves. (Only to the left: the walk matches a token whenever it can, so a deleted block never starts with the kept token after it)
function slidRuns(a,gone){const del=[...gone];let moved=false;
 for(let i=0;i<a.length;){if(!del[i]){i++;continue;}let e=i;while(e<a.length&&del[e])e++;const end=e;let s=i;
  while(s>0&&!del[s-1]&&a[s-1]===a[e-1]){del[s-1]=1;del[e-1]=0;s--;e--;moved=true;}
  i=end;}
 if(!moved)return [];const runs=[];let run=null;a.forEach((token,i)=>{if(del[i])run=(run??'')+token;else if(run!==null){runs.push(run);run=null;}});if(run!==null)runs.push(run);return runs.filter(run=>run.trim());}
// v63.8-fix (COLLAB 11-01, review-P5 M1/M2): the other case transfers when SOME set of non-overlapping occurrences of the removed runs, deleted from its expected output, gives its actual output (CRLF folded,
// trailing whitespace ignored): a reachability DP over (i in expected, j in actual), no regex, no backtracking. Equal characters advance both; at i a run's match of length L>0 advances i by L; once actual is
// used up the rest of expected must be whitespace or deleted. A number token matches a whole number (optional minus, never inside a digit run); whitespace is optional between a run's tokens and at both ends of every form;
// a run that starts or ends with , or ; is also tried with that separator at the other end and without it, a run with neither also with , or ; before or after it (the key before the value or after it, a single element)
const isDigit=c=>c>='0'&&c<='9',isSpace=c=>c!==undefined&&/\s/.test(c),isBlank=token=>/^\s+$/.test(token),SEPARATORS=[',',';'];
const numberEnd=(s,p)=>{let q=p;if(s[q]==='-')q++;if(!isDigit(s[q])||(q===p&&isDigit(s[p-1])))return -1;while(isDigit(s[q]))q++;if(s[q]==='.'&&isDigit(s[q+1])){q++;while(isDigit(s[q]))q++;}return q;};
// v63.8-fix4 (COLLAB 11-01 08:06): a value is a quoted string (escapes inside) or one word of letters and digits (a number with its minus and decimal points, true, null, red, 合格, 3件, 1.2.3); it always follows a key's ":"
// and optional whitespace. A key's ":" (v63.8-fix5, review-I-a m4, review-I-b m5/m6) has a word or a quoted string before it and no ":" after it: not "::", not a ":" that starts the run
const isWordChar=c=>c!==undefined&&/[\p{L}\p{N}_]/u.test(c),isValueToken=token=>(token.length>1&&token[0]==='"')||isWordChar(token[0]),keyColon=(token,before,after)=>token===':'&&after!==':'&&isValueToken(before??'');
const valueEnd=(s,p)=>{if(s[p]==='"'){for(let q=p+1;q<s.length;q++){if(s[q]==='\\')q++;else if(s[q]==='"')return q+1;}return -1;}
 let q=p;if(s[q]==='-'&&isDigit(s[q+1]))q++;if(!isWordChar(s[q]))return -1;while(isWordChar(s[q])||(s[q]==='.'&&isDigit(s[q-1])&&isDigit(s[q+1])))q++;return q;};
function runForms(run){const tokens=editTokens(run);let a=0,b=tokens.length;while(a<b&&isBlank(tokens[a]))a++;while(b>a&&isBlank(tokens[b-1]))b--;
 // v63.8-fix2 (COLLAB 11-01, review-F13 m1): optional whitespace at both ends of every form; a run that starts or ends with , or ; also gets that separator at the other end and without it; a run with none also gets , or ; before it and after it
 const core=tokens.slice(a,b),lead=SEPARATORS.includes(core[0])?core[0]:null,trail=core.length>1&&SEPARATORS.includes(core.at(-1))?core.at(-1):null,mid=core.slice(lead?1:0,trail?-1:undefined),forms=new Map(),add=form=>forms.set(form.join('\0'),form);add(core);
 if(core.length>1){if(lead)add([...core.slice(1),lead]);if(trail)add([trail,...core.slice(0,-1)]);}
 // v63.8-fix3 (COLLAB 11-01, review-G m1): a form needs a non-blank token; a run such as ", ," would otherwise give a form that deletes any whitespace
 if(mid.some(token=>!isBlank(token))){if(lead||trail)add(mid);if(lead&&trail){add([lead,...mid]);add([...mid,trail]);}if(!lead&&!trail)for(const separator of SEPARATORS){add([separator,...core]);add([...core,separator]);}}
 return [...forms.values()].flatMap(form=>[true,false].map(general=>{const out=[{k:'ws'}],space=()=>{if(out.at(-1).k!=='ws')out.push({k:'ws'});};
  // v63.8-fix4 (COLLAB 11-01 08:06): the value after a key's ":" is any value, so "tag":"a" also deletes "tag":"b" and "w":0 also "w":null; the key stays as it is (the tokens of one word, such as 合 and 格
  // or 1.2 . 3, are one value). v63.8-fix5 (review-I-a M1, review-I-b M1): every form is also kept as it was, values not generalised, so nothing that transferred before stops transferring (5kg against 7 kg)
  let colon=false,word=false,last='';form.forEach((token,k)=>{if(word&&(isWordChar(token[0])||(token==='.'&&isDigit(form[k-1]?.at(-1))&&isDigit(form[k+1]?.[0]))))return;word=false;if(isBlank(token)||(token==='-'&&isDigit(form[k+1]?.[0])&&!/^["\w]/.test(form[k-1]??'')))return;space();
   if(general&&colon&&isValueToken(token)){out.push({k:'val'});word=token[0]!=='"';}else out.push(isDigit(token[0])?{k:'num'}:{k:'lit',s:token});colon=keyColon(token,last,form[k+1]);last=token;});
  space();return out;}));}
// v63.8-fix4 (COLLAB 11-01 08:06): a run of two or more adjacent keys is also tried one key at a time (,"weight":0,"count":0 also as "weight":0 and "count":0, each with the separator forms above): the run is cut
// at , ; and line breaks outside brackets, only when every bracket of the run closes inside it; a piece is a key when it has a key's ":" (keyColon) outside brackets
function keyPieces(run){const tokens=editTokens(run),pieces=[{tokens:[],key:false}];let depth=0,last='';
 for(const [k,token] of tokens.entries()){if(/^[{[(]$/.test(token))depth++;else if(/^[}\])]$/.test(token)&&--depth<0)return [];
  if(depth===0&&(SEPARATORS.includes(token)||(isBlank(token)&&token.includes('\n')))){pieces.push({tokens:[],key:false});last='';continue;}
  const piece=pieces.at(-1);if(depth===0&&keyColon(token,last,tokens[k+1]))piece.key=true;piece.tokens.push(token);if(!isBlank(token))last=token;}
 const keys=depth?[]:pieces.filter(piece=>piece.key);return keys.length>1?keys.map(piece=>piece.tokens.join('')):[];}
// the end positions of one form's matches at p (a whitespace element takes any number of whitespace characters). Every form starts with a whitespace element that is followed by a literal, a number or a value, which never
// starts with whitespace: the leading one goes to the end of the whitespace run (skip[p], the first non-space at or after p), not to every position in it
function formEnds(form,s,p,skip){let at=[p];
 for(const [index,element] of form.entries()){const next=new Set();for(const q of at){if(element.k==='lit'){if(s.startsWith(element.s,q))next.add(q+element.s.length);}else if(element.k==='num'){const e=numberEnd(s,q);if(e>=0)next.add(e);}else if(element.k==='val'){const e=valueEnd(s,q);if(e>=0)next.add(e);}else if(index===0)next.add(skip[q]);else{for(let e=q;e<=skip[q];e++)next.add(e);}}
  if(!next.size)return [];at=[...next];}
 return at.filter(e=>e>p);}
function deletionReaches(expected,actual,forms){const n=expected.length,m=actual.length,W=m+1,seen=new Uint8Array((n+1)*W),ends=[],skip=new Int32Array(n+1);seen[0]=1;skip[n]=n;for(let i=n-1;i>=0;i--)skip[i]=isSpace(expected[i])?skip[i+1]:i;
 for(let i=0;i<=n;i++)for(let j=Math.max(0,m-(n-i));j<=Math.min(i,m);j++){if(!seen[i*W+j])continue;if(i===n){if(j===m)return true;continue;}
  if(j<m&&expected[i]===actual[j])seen[(i+1)*W+j+1]=1;
  if(j===m&&isSpace(expected[i]))seen[(i+1)*W+j]=1;
  const here=ends[i]??=[...new Set(forms.flatMap(form=>formEnds(form,expected,i,skip)))];for(const e of here)seen[e*W+j]=1;}
 return false;}
const eolFold=text=>String(text??'').replace(/\r\n/g,'\n');
const actualCut=text=>String(text??'').length>=400||String(text??'').includes('…[抜粋]');
export function editTransfer({original,fixedCase,others=[]}={}){
 if(!original||!fixedCase)return {call:true,reason:'edit_unreadable:no_fixed_case'};
 const changed=[...new Set([...Object.keys(original),...Object.keys(fixedCase)])].filter(key=>JSON.stringify(original[key]??null)!==JSON.stringify(fixedCase[key]??null));
 if(changed.some(key=>key!=='expectedStdout'))return {call:true,reason:'edit_unreadable:changes_'+changed.filter(key=>key!=='expectedStdout').join('_')};
 const before=editTokens(original.expectedStdout),diff=editRuns(before,editTokens(fixedCase.expectedStdout));
 if(!diff)return {call:true,reason:'edit_unreadable:too_long'};
 if(diff.added.length)return {call:true,reason:'edit_unreadable:inserts'};
 if(!diff.removed.length)return {call:true,reason:'edit_unreadable:no_deletion'};
 const removed=[...new Set(diff.removed)],transfers={},runTooLong=removed.some(run=>editTokens(run).length>200);
 // v63.8-fix4/fix5: the forms of the diff's runs, of the slid runs (only when the diff's runs are read; a slid run can be longer than 200 tokens, its work stays within the original's tokens) and of
 // the keys of both, one by one
 const slid=runTooLong?[]:slidRuns(before,diff.gone).filter(run=>!removed.includes(run));
 const forms=[...new Map([...removed,...slid].flatMap(run=>[run,...keyPieces(run)]).flatMap(runForms).map(form=>[JSON.stringify(form),form])).values()];
 for(const {case:item,actual} of others){
  if(!item)continue;
  // v63.8-fix (review-P5 M2; v63.8-fix2 review-F13 m8: 200, CJK text is one token per character): bounded work: a run of more than 200 tokens or an expected output of more than 2000 characters is not assessed (the call is made)
  if(runTooLong||!actual||item.expectedStdout===undefined||(item.match??'trimEnd')!=='trimEnd'||actualCut(actual.stdout)||String(item.expectedStdout).length>2000){transfers[item.id]=null;continue;}
  transfers[item.id]=(actual.exitCode??0)===(item.expectedExitCode??0)&&deletionReaches(eolFold(item.expectedStdout),eolFold(actual.stdout).trimEnd(),forms);}
 const ids=value=>Object.keys(transfers).filter(id=>transfers[id]===value);
 if(ids(true).length)return {call:true,reason:'transfers',removed,transfers};
 if(ids(null).length)return {call:true,reason:'unreadable_other:'+ids(null).join('・'),removed,transfers};
 return {call:false,reason:'no_transfer',removed,transfers};
}
// every text the 8B gets about the 27B's cases (design §3.6)
const ids=list=>list.join('・');
// v63.5-1: T1 (the request's test) is named apart from the 27B's cases; it cannot be disputed
const ofCases=list=>list.filter(id=>id!==requestTestId),hasTest=list=>list.includes(requestTestId);
const named=list=>ofCases(list).length&&hasTest(list)?`27B の case と依頼の試験（${ids(list)}）`:hasTest(list)?`依頼の試験（${ids(list)}）`:`27B の case（${ids(list)}）`;
// (review: the request may ask the 8B to write the test file itself, node-hex-contrast; what is never done is fitting a test to the output)
// consult round 1 Q7 (v63-5-discussion-1.json): say that T1 failed on its exit code and is not a 27B case
const testFailed=`依頼の試験 ${requestTestId} が落ちています（終了コードが 0 ではありません）。${requestTestId} は依頼が名指しした試験で、27B の case ではないので、Task.DisputeCase では返せません。落ちた試験の行（failedTests）を読み、依頼に照らしてプログラムを直し、WorkspaceShell.CheckCases をもう一度流します。試験をプログラムの今の出力に合わせて書き換えることはしません。直せない時は achieved=false で落ちた試験を報告します。`;
const testAlsoFailed=`依頼の試験 ${requestTestId} も落ちています（落ちた試験の行は failedTests にあります。${requestTestId} には異議を出せません）。`;
// the planner's record names T1 apart; without T1 the v63.4 wording
export const plannedPathLabel=list=>hasTest(list)?named(list):'27B の case '+ids(list);
export const plannedText={
 notRunYet:list=>`この担当には ${named(list)}があります。まず WorkspaceShell.CheckCases で流します。`,
 // without T1 exactly the v63.4 text (an empty list too: review t1-3)
 // (b'') line break, COLLAB 10-31 05:37 proposal 1: when 27B cases fail too, their text and one short T1 sentence (the long T1 text beside the
 // cases text made the 8B rewrite beyond the defect more often: v63-5-replay*.json); the long text when T1 alone fails
 failed:list=>hasTest(list)?(ofCases(list).length?plannedText.casesFailed(ofCases(list))+testAlsoFailed:testFailed):plannedText.casesFailed(list),
 casesFailed:list=>`27B の case ${ids(list)} が合いません。case は 27B が依頼から書いた物で、変えられません。期待と実際の最初の違いを読み、プログラムを直して WorkspaceShell.CheckCases をもう一度流します。直せない時は achieved=false で期待と実際を報告します。case が依頼の文と食い違うと思えば Task.DisputeCase で返します（違いが数の表示・空白・大文字小文字だけなら kind=presentation）。`,
 stale:list=>`${named(list)}を流した後に書き換えがありました。WorkspaceShell.CheckCases をもう一度流して、今のプログラムで確かめます。`,
 reDerive:list=>!hasTest(list)?plannedText.casesReDerive(list):[ofCases(list).length?plannedText.casesReDerive(ofCases(list)):'',hasTest(list)?`依頼の試験 ${requestTestId} は、行を変える書き換えの後にも、また落ちました。落ちた試験の行を読み、プログラムのどこが試験に反するかを、次の WorkspaceFile.Write の reason に 1 行で書いてから、プログラムを直します。`:''].join(''),
 casesReDerive:list=>`27B の case ${ids(list)} は、行を変える書き換えの後にも、また合いませんでした。この case は 27B が依頼から書いた物で、変えられません。プログラムのどこが case の rule に反するかを、次の WorkspaceFile.Write の reason に 1 行で書いてから、プログラムを直します（case は変えません）。case が依頼と食い違うと思えば Task.DisputeCase で返します。`,
 endOnly:list=>`27B の case ${ids(ofCases(list))} は、末尾の空白・改行だけが違います。プログラムが余分な空白・改行を出しているなら直します。case の match が原因なら Task.DisputeCase（kind=presentation）で返します。`,
 // the v63.4 wording stays as it was when T1 is not in the list
 finishRefused:list=>(hasTest(list)?`${named(list)}のうち、最後の書き換えの後に通っていない物があります。`:`27B の case のうち、最後の書き換えの後に通っていない物があります（${ids(list)}）。`)+'WorkspaceShell.CheckCases で流して通してから finish します。依頼を満たさない点として報告するなら achieved=false で終えます。'+(hasTest(list)&&!ofCases(list).length?'':'case が依頼と食い違うと思えば Task.DisputeCase で返します。'),
 noOutputCompared:'27B の case のうち、出力を比べる case が、最後の書き換えの後に通っていません。WorkspaceShell.CheckCases で流して通してから finish します。',
 noOutputCase:'27B の case には、出力を比べる物がありません。依頼が決めた出力を、自分の WorkspaceShell.Expect の case（expectedStdout か expectedStderr）で比べて一致を確かめてから finish します。依頼を満たさない点として報告するなら achieved=false で終えます。',
 ownFailed:'自分で足した Expect の最新が合っていません（その後に書き換えはありません）。その case を依頼の文と見比べ、依頼どおりならプログラムを直し、誤りなら case を直すか外して流し直します。27B の case だけで finish する時も、自分の case の失敗は残せません。',
 judgedProgram:(id,reason)=>`27B は case ${id} を依頼どおりと判定しました（${reason}）。プログラムを直すか、achieved=false で期待と実際を報告します。`,
 judgedCase:(id,reason)=>`27B は case ${id} を直しました（${reason}）。WorkspaceShell.CheckCases をもう一度流します。`,
 runChanged:paths=>`このコマンドでソース（${paths.slice(0,4).join('・')}）が変わりました。プログラムの書き換えとして数えます。27B の case は WorkspaceShell.CheckCases でもう一度流します。`,
 tryFixFirst:list=>`${hasTest(list)?named(list):'27B の case '+ids(list)} が落ちた後、まだ直しを試していません。まずプログラムを直して WorkspaceShell.CheckCases を流します。直せなければ achieved=false で、落ちた case と実際の出力を報告します。`,
 goalLine:list=>`この担当には ${named(list)}があります。WorkspaceShell.CheckCases で流し、落ちたらプログラムを直します。case は変えられません。case が依頼と食い違うと思ったら、Task.DisputeCase で返します。`+(hasTest(list)?`${requestTestId} は依頼が名指しした試験で、終了コードが 0 なら通りです（出力は比べません。落ちた時は、落ちた試験の行が failedTests に出ます）。`:''),
 buildFailed:(command,exitCode)=>`27B の case の build（${command}）が exit ${exitCode} で失敗しました。case は流していません。コンパイラのエラーを読んでプログラムを直し、WorkspaceShell.CheckCases をもう一度流します。`,
 restored:(paths,failed=[])=>(paths.length?`27B の case が初めて落ちた時のプログラムに戻しました（${paths.join('・')}）。`+(failed.length?'':'この担当の書き換えは残っていません。'):'27B の case が初めて落ちた時のプログラムと同じなので、戻す物はありませんでした。')+(failed.length?`戻せなかった物があります（${failed.join('・')}）。その物は担当の書き換えが残っています。`:''),
 restoreFailed:paths=>`27B の case が書いたファイルを元に戻せませんでした（${paths.join('・')}）。この CheckCases の結果は使えません。WorkspaceShell.Run でそのファイルを確かめて直してから、WorkspaceShell.CheckCases をもう一度流します。`,
 // v63.9 (COLLAB 11-03 12:15 (2)): the build failed on its own line (case-plan.mjs buildLineFault); the harness took it out for this task
 buildDropped:(command,reason)=>`27B の case の build（${command}）は、プログラムではなく build の行そのもの（${{no_input:'入力のファイルが無い',command_not_found:'コマンドが無い',unknown_option:'知らないオプション',library_not_found:'-l のライブラリが無い'}[reason]??reason}）で失敗しました。27B の誤り（case_wrong と同じ扱い）として、この担当では build を外し、case だけを流しました。build が要る case が落ちる時は、依頼のとおりに自分でビルドしてから WorkspaceShell.CheckCases をもう一度流します。`,
 buildStuck:count=>`27B の case の build が ${count} 回続けて失敗しました。このアプローチを中断し、途中結果を保存して計画担当へ戻します。`,
 inherited:list=>`verify の担当が ${named(list)}をすべて通した後、プログラムは変わっていません。通った物として始めます。プログラムを変えたら WorkspaceShell.CheckCases で流し直します。`,
 // COLLAB 10-31 04:20 (a): a verify or review task does not change the files of the request's test
 testFileProtected:'依頼の試験 T1 のファイルは、この担当では変えられません。プログラムを直して CheckCases を流すか、直せなければ achieved=false で落ちた試験を報告します。',
 testFileRestored:paths=>`このコマンドで依頼の試験のファイル（${paths.join('・')}）が変わったので、元に戻しました。依頼の試験 T1 のファイルは、この担当では変えられません。プログラムを直して CheckCases を流すか、直せなければ achieved=false で落ちた試験を報告します。`,
 autoJudgedCase:(id,reason)=>`先へ進めなかったので、ハーネスが 27B に case ${id} の判定を頼みました。27B は case ${id} を直しました（${reason}）。直した case で WorkspaceShell.CheckCases をもう一度流します。`,
 autoJudgedProgram:(id,reason)=>`ハーネスが 27B に case ${id} の判定を頼み、27B は依頼どおりと判定しました（${reason}）。`,
 autoJudgeFailed:id=>`ハーネスが 27B に case ${id} の判定を頼みましたが、判定を受け取れませんでした。`,
 // v63.6-1: the same-flaw review after a case_wrong verdict
 sameFlawFixed:list=>`27B は、同じ誤りのある case ${ids(list)} も直しました。`,
 // review judge-4: the (iv) refusal of a write, then the case was replaced
 // Windows 09:40 (2): the harness's rerun after a Run changed the sources
 rerunPassed:id=>`コマンドでプログラムが変わったので、ハーネスが 27B の case を流し直しました。case ${id} は通りました。WorkspaceShell.CheckCases で全部を確かめます。`,
 writeNotMade:'この書き換えは行っていません（4 回目の書き換えとして止めました）。直した case の結果を見てから、要るなら書き換えます。',
 // v63.6-2 (COLLAB 10-31 08:55): the harness ends a task whose checks all passed when the 8B was about to stall instead of finishing
 autoFinished:list=>`ハーネスが確認条件を満たしたため終了しました（通った物: ${ids(list)}）。担当（8B）は finish を出さずに、同じ操作をくり返して止まりかけていました。`,
 // v63.8-3(i) (COLLAB 11-01 04:37): the harness's own run of the cases in front of the restore at a stop
 autoFinishedAtStop:list=>`止まる前にハーネスが 27B の case を流し直したところ、すべて通り（通った物: ${ids(list)}）、確認条件も満たしていたため終了しました。担当（8B）は finish を出さずに止まりかけていました。`,
// v63.8-text (COLLAB 11-01 15:26 Q5, Windows 15:27): say why it ends without a judgement (a finish check is not met)
 rerunKept:list=>`止まる前にハーネスが 27B の case を流し直したところ、すべて通りました（${ids(list)}）が、確認条件の一部を満たしていないため、判断せずに返します。プログラムは戻さず、そのまま残しています。`,
// v63.8-fix (COLLAB 11-01, review-P4 m3): a rerun whose case files could not be put back has no failed case row (rerunFailed would list none); rerunFailed answers it with this sentence (v63.8-fix2, review-F13 m4: it says the result is unusable, nothing about the restore)
 rerunNotRestored:'止まる前にハーネスが 27B の case を流し直しましたが、27B の case が書いたファイルを元に戻せず、この流し直しの結果は使えませんでした。',
 rerunFailed:(list,code)=>code==='FILES_NOT_RESTORED'?plannedText.rerunNotRestored:`止まる前にハーネスが 27B の case を流し直しましたが、${code==='BUILD_FAILED'?'build が通らず case を流せませんでした':`${ids(list)} が通りませんでした`}。`,
 unresolved:'この担当は判断せずに止まりました。その結果は依頼と照らしていない途中結果です。事実として扱わず、27B の case を WorkspaceShell.CheckCases で流して確かめます。'
};
