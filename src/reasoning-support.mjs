import {createHash} from 'node:crypto';
import {onlyEndDiffers,endOnlyAdvice,newestExpectFailed,reDeriveAdvice} from './expect.mjs';
import {plannedMode,plannedBlock,plannedNext} from './planned-cases.mjs';
import {investigateFinish,commandExitOk} from './delegation-plan.mjs';
import {isPowerShell7} from './powershell-guard.mjs';
export function adviceFingerprint({question,task,taskContext,executionEvidence={},completionReadiness={},answers=[],revision,recent=[],availableTools}){
 const {checks=[],...readiness}=completionReadiness;
 return createHash('sha256').update(JSON.stringify({question,task,taskContext,revision,answers,readiness,availableTools,checks:checks.map(({checkedAt,...check})=>check),externalObservations:recent.filter(row=>['web.search','desktop.observe','local.info'].includes(row.tool)),commands:executionEvidence.commands,writtenFiles:executionEvidence.writtenFiles,readFiles:executionEvidence.readFiles?.map(({content,...file})=>({...file,observedSha256:file.observedSha256??createHash('sha256').update(content??'').digest('hex')})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))})).digest('hex');
}
const clip=(text,limit)=>{if(typeof text!=='string'||text.length<=limit)return text;const tail=Math.floor(limit/3);return text.slice(0,limit-tail)+'\n[中略: 完全な結果は実行ログに保存済み]\n'+text.slice(-tail);};
// Summarize only older display copies. Persistent results and latest diagnostics
// remain intact, and this summary never grants completion or tool permissions.
export function compactObservations(rows=[]){
 rows=structuredClone(rows);return rows.map((row,index)=>{
  if(index===rows.length-1||!row.result||typeof row.result!=='object'||Array.isArray(row.result))return row;
  const result={...row.result};let changed=false;
  if(row.tool.endsWith('.read')&&typeof result.content==='string'&&rows.slice(index+1).some(next=>next.tool===row.tool&&(next.path??next.result?.path)===(row.path??result.path)&&next.result?.content===result.content)){result.content='[同一ファイルの本文は後続の観測に保持しています]';result.repeatedContentInLaterObservation=true;changed=true;}
  for(const field of ['content','stdout','stderr','workerAnswer'])if(typeof result[field]==='string'&&result[field].length>1200){result[field]=clip(result[field],1200);changed=true;}
  if(result.diff?.hunks?.length){const {hunks,...summary}=result.diff;result.diff={...summary,detailsInExecutionLog:true};changed=true;}
  return changed?{...row,result,contextCompacted:true}:row;
 });
}
export function decisionSupport({config,state,evidence,readiness,localEnvironment}){
 const task=config.delegatedContext?.task,commands=evidence.commands||[],last=commands.at(-1),checks=readiness?.checks||[];
 const planner=config.modelRole!=='worker'&&(config.plannerWorkPolicy!=='direct'||!!config.planMode)&&!!config.modelProfiles?.worker?.enabled;
 // v63.3 B (COLLAB 10-30 13:55): the newest Expect decides; a Run after an Expect that did not match is not a check
 // v63.4 §3.5-3.6: with the 27B's cases, their next step comes from plannedNext (one place for the texts); the branches below keep the
 // 8B's own Expect (its rows only) and the failed Run
 const planned=!planner&&plannedMode(config),plannedHint=planned?plannedNext({config,guardState:state.guard,commands}):null;
 const ownRows=planned?commands.filter(row=>row?.source!=='planned'):commands;
 const pendingExpect=newestExpectFailed(ownRows),reDerive=Object.values(state.guard?.caseTrack||{}).filter(row=>row?.reDerive&&!row.planned).map(row=>row.n);
 const verificationCurrent=planner?null:!!last&&commandExitOk(config,last)&&(state.lastCommandStep||0)>=(state.lastWriteStep||0)&&!(planned?plannedBlock(config,state.guard):pendingExpect);
 const failed=[...(state.observations||[])].reverse().find(row=>row.result?.error||typeof row.result?.exitCode==='number'&&row.result.exitCode!==0);
 const lastOperation=(state.observations||[]).at(-1);
 let next='担当の指示・成功条件に必要な未実行項目を1つ進めます。';
 if(state.circuitBreaker)next=config.modelRole==='worker'?'同じ失敗を再実行せず、原因を区別して方針を変えるか27Bへ相談します。':'同じ失敗操作を繰り返さず、WorkspaceFile.Replaceでの部分置換やWorkspaceShell.Runでの検証、またはTask.Finishへ方針を切り替えます。';
 else if(checks.some(row=>!row.passed))next='未達の確認条件を満たす作業だけ進めます。ファイル存在だけで動作検証済みとは扱いません。';
 else if(plannedHint)next=plannedHint;
 else if(last?.expect&&last.exitCode!==0&&onlyEndDiffers(last))next='最後の照合（Expect）の'+endOnlyAdvice;
 // v63.3 (iv-a): a case that failed again after a line-changing write is re-derived from the rules before the next edit
 // (self-review 10-30: only while that Expect is the last command and only for a worker; a later failing Run keeps its own branch)
 else if(!planner&&pendingExpect&&last===pendingExpect&&reDerive.length)next='最後の照合（Expect）の'+reDeriveAdvice(reDerive);
 else if(last?.expect&&last.exitCode!==0)next='最後の照合（Expect）で合わない case があります。期待値は依頼の文から書くものです。まず、その case の入力と期待値を依頼の文と見比べ、依頼の文に書かれた値・規則でその期待値を言えるか確かめます。言えるなら、期待と実際の最初に違う行を読み、プログラムを直して照合し直すか、依頼を満たさない点として具体的に報告します。言えないなら、依頼の文に合わせて case を直し（実際の出力に合わせるのではありません）、プログラムは変えません。';
 // v63.2 consult 2 (Qwen27 P2/P4): a passing Expect whose expected value was rewritten to an earlier failed output is not yet a check
 // (only while that Expect is current and only for a worker: verificationCurrent is null for a planner; review 10-30 10:43 A/B)
 else if(last?.expect&&last.exitCode===0&&last.expect.rewrittenToFailedOutput?.length&&verificationCurrent)next=`最後の照合（Expect）は一致しましたが、case ${last.expect.rewrittenToFailedOutput.join('・')} の期待値は、前に合わなかった時の実際の出力に書き換えられています。その書き換えた期待値が、依頼の文に書かれた値・規則どおりか確かめます。依頼どおりでなければ、依頼の文から期待値を書き直して Expect をやり直し、合わなければ依頼を満たさない点として報告します。依頼どおりなら次へ進みます。`;
 else if(last&&!commandExitOk(config,last))next='最後のコマンドが失敗しています。stderrを読み、構文・引数・コードなどの具体的な原因を同じ8Bで修正して再実行します。失敗を説明するだけでfinishしたり、直ちに27Bへ返したりしません。';
 else if(!planner&&pendingExpect&&last!==pendingExpect)next=reDerive.length?'最後の照合（Expect）の'+reDeriveAdvice(reDerive):'最後の照合（Expect）は合っていません。その後のコマンドは照合ではないので、まだ確かめられていません。直した所があれば同じ Expect をやり直して、合うことを確かめます。';
 else if(config.requireCommand&&!verificationCurrent)next='最後の編集後の実行検証が必要です。関連する検証は失敗箇所が分かる1つのテストコマンドにまとめられます。';
 else if(readiness?.ready)next='機械的な条件は確認済みです。指示・成功条件にも未実行項目がなければfinish。追加の欠陥がない限り同じ確認を繰り返しません。';
 else if(task?.phase==='review')next='依存先の変更と実テスト結果を照合します。具体的な欠陥があれば修正後に再検証し、なければfinishします。';
 if(config.modelRole!=='worker'&&state.delegationResume)next='元の分割計画には未完了担当があります。失敗の根拠を確認し、短い修正方針をworker.resumeへ渡します。完了済み担当と設計を作り直す必要はありません。';
 else if(config.modelRole!=='worker'&&state.lastDelegation?.achieved)next='8Bの全担当が完了しています。成果・実行証拠・元の依頼を照合して最終確認し、不足がなければfinishします。';
 if(task?.phase==='investigate'&&evidence.readFiles?.length&&!state.circuitBreaker&&!config.requireCommand&&commandExitOk(config,last)&&!checks.some(row=>!row.passed))next='この担当の資料は読取済みです。指示・成功条件に対して不足する情報だけ補い、根拠と発見事項をまとめてfinishします。編集やビルドを自己目的化しません。'+investigateFinish;
 const result={source:'observed tool results; advisory only',phase:task?.phase??'planning',target:task?.target??config.checkTarget??'unspecified',changedFiles:[...new Set((evidence.writtenFiles||[]).map(row=>row.path))].slice(-8),readFiles:(evidence.readFiles||[]).map(row=>row.path).slice(-6),checks:{passed:checks.filter(row=>row.passed).map(row=>row.path),pending:checks.filter(row=>!row.passed).map(row=>({path:row.path,error:clip(row.error,300)}))},commandRequired:!!config.requireCommand,verificationCurrent,nextDecision:next};
 if(evidence.readFiles?.length)result.latestReadSlices=evidence.readFiles.slice(-6).map(({tool,path,sha256,observedSha256,startLine,endLine,partialLine,numbered,truncated})=>({tool,path,fileVersion:sha256,observedSha256,startLine,endLine,partialLine,numbered,truncated}));
 if(last)result.lastExecutedCommand={tool:last.tool,command:clip(last.command,500),exitCode:last.exitCode,afterLastEdit:verificationCurrent};
 if(failed)result.lastFailure={tool:failed.tool,path:failed.path,error:clip(failed.result.error??failed.result.stderr??'',500),exitCode:failed.result.exitCode,...(failed.result.code?{code:failed.result.code}:{}),hasNewerObservation:lastOperation!==failed};
 if(config.modelRole==='worker'&&(task?.target==='local'||config.checkTarget==='local')){result.pc={connected:!!localEnvironment?.connected,workspaceRoot:localEnvironment?.workspaceRoot??null,shell:localEnvironment?.shell??'PowerShell',pathConvention:'local.run.pathは作業ディレクトリ。ファイル名はcommandへ指定します。',readPattern:'local.readは単一ファイルの行番号付き読取です。本文検索はlocal.searchのquery、対象ファイル名はfilePatternで指定します。'};if(isPowerShell7(localEnvironment))result.pc.shellNote='PowerShell 7 (pwsh): &&・|| および UTF-8 既定出力が使えます。';if(localEnvironment?.administrator)result.pc.administrator=true;if(localEnvironment?.winget)result.pc.winget=true;if(localEnvironment?.networkPolicy)result.pc.networkPolicy=localEnvironment.networkPolicy;if(localEnvironment?.internetDownload)result.pc.internetDownload=true;}
 if(task)result.scope='自分の担当だけを完了し、後続の実装・統合検証・レビューはその担当に残します。';
 return result;
}
