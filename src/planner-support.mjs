import {expectLabel} from './expect.mjs';
// Evidence summaries only: these never grant tools or decide semantic completion.
const clip=(value,size)=>{const text=String(value??'');return text.length>size?text.slice(0,size)+'…[抜粋]':text;};
// v63.1 (Windows 12:45): an Expect row shows its label, not its 0/1 exitCode (the planner read 1 as a program crash)
const command=row=>row?row.expect?{tool:row.tool,command:clip(row.command,300),expect:expectLabel(row),...(row.expect.rewrittenToFailedOutput?.length?{rewrittenToFailedOutput:row.expect.rewrittenToFailedOutput}:{}),stdout:clip(row.stdout,240),finishedAt:row.finishedAt}
 :{tool:row.tool,command:clip(row.command,300),exitCode:row.exitCode,stdout:clip(row.stdout,240),stderr:clip(row.stderr,240),finishedAt:row.finishedAt}:null;
export function delegationRecord(action,batch,step){
 const results=new Map((batch.results||[]).map((row,index)=>[row.id??index,row]));
 return {step,scope:action.design?.scope,summary:clip(action.design?.summary,300),tasks:(action.tasks||[]).map((task,index)=>{
  const result=results.get(task.id??index),checks=result?.checks||[];
  // v63.7 F4 (COLLAB 10-31 16:50, 17:05, 17:15): why a task failed. stopReason not_achieved with every check passed = the worker itself said
  // achieved=false (worker_report); with a failed check = checks. Other stops (no_judgement, circuit_breaker...) also pass their checks, so the
  // stop reason, not the checks alone, decides.
  const failedBy=result&&!result.achieved&&result.stopReason==='not_achieved'?(checks.some(row=>!row.passed)?'checks':'worker_report'):undefined;
  return {id:task.id??String(index+1),component:task.component,phase:task.phase,target:task.target??'workspace',dependsOn:task.dependsOn||[],title:task.title,acceptance:task.acceptance,requireCommand:!!task.requireCommand,status:result?(result.achieved?'completed':result.stopReason==='no_judgement'?'undetermined':'failed'):'pending',
   ...(failedBy?{failedBy}:{}),...(result?{answer:String(result.answer??''),stopReason:result.stopReason,checks:{passed:checks.filter(row=>row.passed).length,failed:checks.filter(row=>!row.passed)},lastCommand:result.evidence?.commands?.at(-1)??null,writtenFiles:[...new Set((result.evidence?.writtenFiles||[]).map(row=>row.path))],...(result.noJudgement?{noJudgement:result.noJudgement}:{}),...(result.plannedCases?{plannedCases:result.plannedCases.missing?{...result.plannedCases,note:'27B の case 無し（'+result.plannedCases.missing+'）。この担当は 8B の case だけで確かめました'}:result.plannedCases}:{}),...(result.snapshotRestored?{snapshotRestored:{...result.snapshotRestored,note:'担当が止まったので、27B の case が初めて落ちた時のプログラムに戻しました'+(result.snapshotRestored.failed?.length?`（戻せなかった物: ${result.snapshotRestored.failed.join('・')}。担当の書き換えが残っています）`:'')}}:{})}:{})};
 })};
}
// consult 1 Q7 (A3): a task with the 27B's cases is not asked to write cases of its own; it fixes the program against them
const plannedUndetermined='27B の case がある担当（plannedCases.count>0）には、Expect の case を書かせず、Worker.Resume で「落ちた 27B の case（noJudgement.caseVsProgram）に合うようにプログラムを直し、WorkspaceShell.CheckCases を流してから終える」と頼みます。case が依頼と食い違うと見るなら、その理由を添えて、担当に Task.DisputeCase で返すよう頼みます。';
function progress(record){
 if(!record)return null;
 const tasks=record.tasks||[],failed=tasks.filter(row=>row.status==='failed'),undetermined=tasks.filter(row=>row.status==='undetermined'),pending=tasks.filter(row=>row.status==='pending');
 // Keep failures and verification/review evidence before routine completed work.
 const selected=[...failed,...undetermined,...tasks.filter(row=>['verify','review'].includes(row.phase)&&row.status!=='pending'),...pending,...tasks.slice().reverse()];
 const details=[...new Map(selected.map(row=>[row.id,row])).values()].slice(0,4).map(row=>detail(row));
 return {scope:record.scope,summary:record.summary,total:tasks.length,counts:{completed:tasks.filter(row=>row.status==='completed').length,failed:failed.length,...(undetermined.length?{undetermined:undetermined.length}:{}),pending:pending.length},...(undetermined.length?{undeterminedMeaning:'undetermined（判断なし）は、担当が欠陥の有無を判断せずに止まったという意味で、欠陥が有ることも無いことも示しません。止まる前に失敗したコマンドは noJudgement.failedCommands にあります（多くは担当が自分で書いた検査の誤り。プログラム自体が落ちている場合もあります）。Worker.Resumeが使えるなら「依頼の期待値をcasesに書いてWorkspaceShell.Expect（PCはLocalShell.Expect）で照合する」と具体的に頼み直し、使えなければ別の確かめを計画します。'+(undetermined.some(row=>row.plannedCases?.count>0)?plannedUndetermined:'')}:{}),index:tasks.slice(0,32).map(({id,phase,status})=>({id,phase,status})),details,omittedIndex:Math.max(0,tasks.length-32),omittedDetails:Math.max(0,tasks.length-details.length),detailsAccess:'Planner.ReadResults(taskIds)で必要な担当を最大4件ずつ参照可能。taskIds=[]はstartIndexから最大32件の索引。省略・抜粋を確認済みとみなしません。',verificationScope:'各担当の時点の記録。過去の成功は後続の編集後の成功を保証しません。全体の意味的達成は元の依頼と照合します。'};
}
function detail(row,limit=300){return {...row,title:clip(row.title,100),acceptance:clip(row.acceptance,limit),answer:row.answer===undefined?undefined:clip(row.answer,limit),checks:row.checks?{passed:row.checks.passed,failed:row.checks.failed.slice(0,4).map(check=>({...check,path:clip(check.path,160),error:clip(check.error,limit)})),omittedFailed:Math.max(0,row.checks.failed.length-4)}:undefined,lastCommand:command(row.lastCommand),writtenFiles:row.writtenFiles?.slice(-6),excerpted:!!(row.acceptance?.length>limit||row.answer?.length>limit||row.checks?.failed.length>4||row.writtenFiles?.length>6)};}
export function readPlannerResults(record,taskIds,startIndex=0){
 if(!record)throw Error('参照する担当記録がありません');
 if(!Array.isArray(taskIds)||taskIds.length>4||taskIds.some(id=>typeof id!=='string')||new Set(taskIds).size!==taskIds.length||!Number.isSafeInteger(startIndex)||startIndex<0)throw Error('taskIdsは重複なし最大4件、startIndexは0以上の整数です');
 if(!taskIds.length)return {step:record.step,total:record.tasks.length,index:record.tasks.slice(startIndex,startIndex+32).map(({id,phase,status})=>({id,phase,status})),nextIndex:startIndex+32<record.tasks.length?startIndex+32:null};
 const byId=new Map(record.tasks.map(row=>[row.id,row]));for(const id of taskIds)if(!byId.has(id))throw Error('担当IDがありません: '+id);
 return {step:record.step,total:record.tasks.length,tasks:taskIds.map(id=>detail(byId.get(id),1200)),source:'checkpoint task results; excerpts only, not current revalidation'};
}
export const failedByMeaning='failedBy の worker_report は、確認条件は全部通り、担当が自分で achieved=false と報告したという意味です（checks は、確認条件が落ちたという意味で、落ちた物は checks.failed にあります）。worker_report の時は、担当の answer の言い分を読んで次を決めます。';
export const reviewReported='review の担当が、欠陥を報告して achieved=false で返りました（failedBy: worker_report）。同じ review を Worker.Resume で再開せず、Worker.Delegate で、報告された欠陥を直す担当を scope=implementation で新しく出します（直した後の統合検証とレビューも、その計画に入れます）。';
export function plannerSupport({config,state,input,evidence={}}){
 const record=state.plannerDelegation,plan=progress(record),resume=state.delegationResume;
 const complete=state.lastDelegation?.achieved&&(!plan||plan.counts.failed===0&&!plan.counts.undetermined&&plan.counts.pending===0);
 const mode=resume?'recover':complete?'final-review':record?'replan-or-report':'plan-or-answer';
 const latest=(state.observations||[]).at(-1);
 const result={source:'harness observations; advisory, not permission or completion',mode,
  requestRule:'今回のgoalと最新の追加指示が基準。過去の会話や環境資料の提案を新しい依頼・実装済みの事実に置き換えません。',
  decision:resume?'失敗担当の証拠と未達条件に絞って原因を区別し、Worker.Resumeへ短い修正方針を渡します。元設計と完了担当は保持します。':complete?'下の担当別の成果・失敗条件・実コマンドを元の依頼へ照合します。不足は8Bへ渡し、なければTask.Finish。検証されていない要件は明示します。':'説明だけなら根拠を使って回答。実作業なら責務・境界・成功条件を決めて委譲。環境の再確認や計画の言い換えだけを繰り返しません。',
  environment:{execution:'順次実行は現在のハーネス設定です。並列化できないハードウェア上の理由は未測定です。',pc:input.localEnvironment?.connected?{connected:true,root:input.localEnvironment.workspaceRoot,shell:input.localEnvironment.shell??'Windows PowerShell 5.1',...(input.localEnvironment.administrator?{administrator:true}:{}),...(input.localEnvironment.winget?{winget:true}:{}),networkPolicy:input.localEnvironment.networkPolicy??'download_allowed'}:{connected:false},adapterRule:'workerAdapters.availableが登録/ロード/倍率/呼出し形式の事実。roleAdapters/phaseAdaptersは候補順で、未登録名の能力は使えません。自由な担当名と能力特化LoRAの有無は別です。'},
  evidenceRule:'最後の1コマンドのexit 0を全計画の合格に拡大しません。失敗した過去コマンドだけでも現在の失敗とは断定しません。ファイル存在・起動受付・動作検証は区別します。'};
 if(!resume&&!complete&&config.requireTaskDecomposition)result.planChecklist=['実装は異なる責務のcomponentを2つ以上。ファイル/API/入出力/境界を決め、同一依頼の丸投げを避ける。調査・説明だけならinspection。','各taskへ既存component ID、target、phase、先行ID dependsOn、担当範囲と観測可能なacceptance。全実装後のverifyはrequireCommand=true、その後にreview。','workerは登録モデル容量内。明示LoRAが不要なら自動選択に任せる。利用不能なLoRA名を捏造しない。'];
 if(plan)result.plan=plan;
 // v63.7 F4: what failedBy means, and a review that reported a defect is fixed by a new implementation task, not resumed (e0d00664: 153 resumes
 // of one review). Only when such a row is shown, so the planner's texts are otherwise unchanged. reviewReported only when the task waiting for
 // a resume is that review; it then replaces the resume decision (agent.mjs replaces the other two resume texts with it too), so the planner
 // is not told both to resume and not to.
 const reported=(plan?.details||[]).filter(row=>row.failedBy==='worker_report');
 if(reported.length)result.failedByMeaning=failedByMeaning;
 const resumed=resume?.action?.tasks?.[resume.failedTaskIndex],resumedId=resumed?resumed.id??String(resume.failedTaskIndex+1):undefined;
 if(resume&&reported.some(row=>row.phase==='review'&&row.id===resumedId)){result.reviewReported=reviewReported;result.decision=reviewReported;}
 // v65: the code the 8B was given, for the 27B too (only on a failure turn; the fix is in the observation itself)
 if(latest?.result?.error)result.latestDiagnostic={tool:latest.tool,error:clip(latest.result.error,450),executed:latest.result.executed,...(latest.result.code?{code:latest.result.code}:{})};
 const reads=evidence.readFiles||[];if(reads.length)result.readIndex=reads.slice(-6).map(({tool,path,sha256})=>({tool,path,sha256}));
 return result;
}
// v63.3: why the command evidence does not count (workerCompletion commandBlockedBy)
const blockedText={expect_failed:'最新の照合（Expect）が合っていません（その後のコマンドは照合ではありません）。',output_not_compared:'最後の書き換え（行を変える書き込み）より後に、出力を比べて一致した case（27B の case か 8B 自身の Expect）がありません。',
 planned_cases:'27B の case のうち、最後の書き換えの後に通っていない物があります（casesNotPassed）。',own_expect_failed:'8B 自身の最新の照合（Expect）が合っていません（その後に書き換えはありません）。'};
export function plannerAdviceSupport(details={}){
 const proof=details.executionEvidence||{},ready=details.completionReadiness||{};
 return {scope:'今の8B担当だけへの助言。全計画の完了認定や実装の代行ではありません。',question:clip(details.question,600),task:details.taskContext?.task,
  mechanicalReadiness:ready.ready??null,commandRequired:!!ready.commandRequired,lastCommandAfterEditPassed:ready.commandPassed??null,...(ready.commandExitIgnored!==undefined?{commandExitIgnored:ready.commandExitIgnored}:{}),
  // H5: when the only unmet condition is the command evidence (no failed listed check), show it too, so the advisor's taskComplete=false rule applies.
  // v63.8-fix (COLLAB 11-01, review-P2 M4): an investigate probe exit != 0 is accepted (commandExitIgnored), so the edit-order entry must not ask for exit 0
  // v63.8-fix2 (COLLAB 11-01, review-F24 m8): an investigate task needs no exit 0 at all (no command yet, or an exit-0 one before the last edit), so the plain text is used for the whole phase
  failedChecks:[...(ready.checks||[]).filter(row=>!row.passed).slice(0,4).map(row=>({type:row.type,path:row.path,error:clip(row.error,240)})),...(ready.ready===false&&!(ready.checks||[]).some(row=>!row.passed)&&(ready.commandRequired&&!ready.commandPassed||ready.commandBlockedBy)?[{type:'command_after_last_edit',path:'command',error:blockedText[ready.commandBlockedBy]??(details.taskContext?.task?.phase==='investigate'||ready.commandExitIgnored!==undefined?'最後の編集の後に実行したコマンドがありません。':'最後の編集の後に exit 0 で終わったコマンドがありません。')}]:[])],lastCommand:command(proof.commands?.at(-1)),
  // v63.4 §3.1: the 27B's cases are the index in taskContext.task plus the one case in question (details.plannedCase, once); here only
  // which are not passed and what the 8B can do with them
  ...(details.taskContext?.task?.cases?.length?{casesNotPassed:ready.casesNotPassed,plannedCasesNote:'27B の case（C…）は 8B が変えられません。落ちた case には、プログラムを直す・achieved=false で期待と実際を報告する・依頼と食い違うなら Task.DisputeCase で返す、のどれかを助言します。'}:{}),
  readIndex:(proof.readFiles||[]).slice(-6).map(({tool,path,sha256,truncated})=>({tool,path,sha256,truncated})),
  responseContract:'観測された原因と次の1操作・その確認条件だけを具体化。証拠にない原因は仮説と呼ぶ。情報がなければ不足を1点に絞る。lastCommandAfterEditPassedは直近の実行だけの判定。failedChecksが残る時はtaskComplete=false。意味的要件も実証拠で満たす時だけtaskComplete=true。'};
}
