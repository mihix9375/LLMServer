import {newestExpectFailed} from './expect.mjs';
import {plannedMode,plannedBlock,plannedText,casesIndex} from './planned-cases.mjs';
// v63.7 F3 (COLLAB 10-31 16:50, 17:05, 17:15): an investigate worker read "achieved=false when any requirement is unmet" (Task.Finish) as the
// target program's missing parts and returned false while its own report was done (ba3560ef). The goal line and the investigate next step
// say what this task's requirement is; the shared card and the other phases are unchanged.
export const investigateAchieved='この担当の要件は、調べて報告することです（成功条件）。対象のプログラムの足りない所・直す所は、報告の中身で、この担当の未達ではありません。見つけて具体的に報告できたら achieved=true です。achieved=false は、読めない・調べきれない所が残った時だけです。';
export const investigateFinish='見つけた足りない所・直す所は報告の中身で、この担当の未達ではありません。具体的に報告できたら achieved=true で finish します。';
// v63.8-1 (COLLAB 11-01 04:37): on an investigate task the exit of a probe Run ("where cl" exits 1 = cl is not installed) is the observation, not a
// failure to repair (97bdb4d5 worker-2-0: finish pushed back by command_exit, +3 rows, 20 s). One helper for every place that asked "the last command
// must exit 0" (the finish checks, finishRequired, the finish-after-achieved=false repair, completionReadiness, the next-decision texts). Expect and
// build rows (cases) and every other phase keep the rule; requireCommand's "run a command at least once" is not touched.
export const probeExitIgnored=(config,row)=>config?.delegatedContext?.task?.phase==='investigate'&&!!row&&typeof row.exitCode==='number'&&row.exitCode!==0&&!row.expect&&!row.build;
export const commandExitOk=(config,row)=>!row||row.exitCode===0||probeExitIgnored(config,row);
const nonempty={type:'string',minLength:1};
const id={type:'string',pattern:'^[a-zA-Z][a-zA-Z0-9_-]{0,47}$'};
export const designSchema={type:'object',properties:{summary:nonempty,scope:{type:'string',enum:['implementation','inspection']},components:{type:'array',minItems:1,items:{type:'object',properties:{id,name:nonempty,responsibility:nonempty,interface:nonempty},required:['id','name','responsibility','interface'],additionalProperties:false}}},required:['summary','scope','components'],additionalProperties:false};
export const taskPlanFields={id,component:id,target:{type:'string',enum:['workspace','local']},phase:{type:'string',enum:['investigate','implement','integrate','verify','review']},dependsOn:{type:'array',items:id,uniqueItems:true}};
// Windows-only code cannot be built or run by the server's g++ (e0d00664: 2 hours of stub windows.h/conio.h on Linux).
// Portable code (#ifdef _WIN32 with a POSIX branch) builds on the server, so it is not sent back. Only the conditional compilation counts: a passing mention of termios does not make Windows-only code portable (Qwen27 v48 round 2).
const portable=/_WIN32/;
const windowsOnly=[/#\s*include\s*<(windows|conio|winsock2|tchar|direct|process)\.h>/i,/\b(_kbhit|_getch|SetConsoleCursorInfo|SetConsoleTitle|GetAsyncKeyState|GetStdHandle|WinMain|CreateWindowEx[AW]?)\b/];
const filled=value=>typeof value==='string'&&value.trim().length>0;
const validId=value=>typeof value==='string'&&/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(value);
// v66 (COLLAB 11-03 06:45, v65-analysis/proposal.md §1 v66): every refusal names its rule, the field and what the 27B wrote there (quote), as
// PLAN_REJECTED keys beside the unchanged text (tests and records match the text); agent.mjs counts them per job (PLAN_STALLED).
export const planRules=Object.freeze({design:'R1 design に summary・scope・components',component:'R2 component に id・name・responsibility・interface',tasks:'R3 tasks の配列',
 taskId:'R4 task id の形',duplicateId:'R5 task id の重複',unknownComponent:'R6 未定義の component',phase:'R7 phase の値',empty:'R8 title・instruction・acceptance が空',
 assignee:'R9 assignee の形',target:'R10 target は local か workspace',dependsOn:'R11 dependsOn は先行タスクの id だけ',windowsOnly:'R12 鯖で動かせない Windows 専用のコード',
 split:'R13 実装を 2 つ以上の component に分ける',sameInstruction:'R14 実装の指示が同じ',componentWithoutTask:'R15 担当の無い component',integrationVerify:'R16 全実装に依存する統合検証',
 verifyCommand:'R17 統合検証は requireCommand=true',review:'R18 統合検証の後のレビュー',inspectionMixed:'R19 inspection に実装を混ぜない'});
const quoteOf=value=>{const text=typeof value==='string'?value:JSON.stringify(value)??String(value);return text.length>80?text.slice(0,80)+'…':text;};
// v67: the restricted planner (the only one offered Planner.RequestException) reads the master sentence in the R13 refusal; others keep the v66 bytes
// C (COLLAB 11-04 21:35): {direct} = Planner.DirectWork is offered at this call (agent.mjs directBranch): the R13 refusal then names it instead of tiny,
// with its own fix and next (withFix keeps own keys). Without it every byte is v67's.
export function validateDelegation(action,{restricted=false,direct=false}={}){
 const fail=(message,rule,field,value,more)=>{const error='再設計が必要です: '+message+'。実行は開始していません。成立している責務・インターフェース・依存関係は保持し、指摘した項目を修正してください';
  throw Object.assign(Error(error),{toolResult:{error,code:'PLAN_REJECTED',rule:planRules[rule],...(field?{field}:{}),...(value!==undefined?{quote:quoteOf(value)}:{}),...(more??{})}});};
 const {design,tasks}=action;
 const inspectionHint=Array.isArray(tasks)&&tasks.length&&tasks.every(task=>task?.phase==='investigate')&&design?.scope!=='inspection'?'。調査だけの計画なら design.scope="inspection" にし、調べる対象を design.components に定義して各調査担当の component にそのIDを指定します':'';
 if(!design||!filled(design.summary)||!['implementation','inspection'].includes(design.scope)||!Array.isArray(design.components)||!design.components.length){const [field,value]=!design||typeof design!=='object'?['design',design===undefined?undefined:design]:!filled(design.summary)?['design.summary',design.summary??'']:!['implementation','inspection'].includes(design.scope)?['design.scope',design.scope??'']:['design.components',design.components??''];fail('designに設計方針・scope・componentsが必要です','design',field,value);}
 const components=new Map();
 for(const [ci,component] of design.components.entries()){if(!component||!validId(component.id)||components.has(component.id)||!['name','responsibility','interface'].every(key=>filled(component[key]))){const key=!component||typeof component!=='object'?null:!validId(component.id)||components.has(component.id)?'id':['name','responsibility','interface'].find(k=>!filled(component[k]));
  fail('componentのID・責務・公開インターフェースを明記してください','component','design.components['+ci+']'+(key?'.'+key:''),key?component[key]??'':component);}components.set(component.id,component);}
 if(!Array.isArray(tasks)||!tasks.length)fail('tasks配列を指定してください。textだけの丸投げは受け付けません','tasks','tasks',action.text??tasks);
 const seen=new Map();
 for(const [index,task] of tasks.entries()){
  const label='tasks['+index+']'+(task?.id?' ('+task.id+')':'');
  if(!task||!validId(task.id))fail(label+'.idは英字で始まる48文字以内の半角英数字・_・-で指定してください','taskId','tasks['+index+'].id',task?.id);
  if(seen.has(task.id))fail(label+'.idが重複しています','duplicateId','tasks['+index+'].id',task.id);
  if(!components.has(task.component))fail(label+'.component='+JSON.stringify(task.component)+'は未定義です。design.componentsのID '+[...components.keys()].join(', ')+' のいずれかを指定してください。verify/reviewも既存のcomponentを参照できます'+inspectionHint,'unknownComponent','tasks['+index+'].component',task.component);
  if(!taskPlanFields.phase.enum.includes(task.phase))fail(label+'.phaseは'+taskPlanFields.phase.enum.join('/')+'です','phase','tasks['+index+'].phase',task.phase);
  for(const key of ['title','instruction','acceptance'])if(!filled(task[key]))fail(label+'.'+key+'に具体的な内容が必要です','empty','tasks['+index+'].'+key,task[key]??'');
  if(task.assignee!==undefined&&(!filled(task.assignee)||task.assignee.length>40||/[\r\n\x00-\x1f\x7f]/.test(task.assignee)))fail(label+'.assigneeは改行なしの40文字以内の担当名です','assignee','tasks['+index+'].assignee',task.assignee);
  if(task.target!==undefined&&!['local','workspace'].includes(task.target))fail('task.targetはlocal（Windows PC）またはworkspace（鯖）です','target','tasks['+index+'].target',task.target);
  if(!Array.isArray(task.dependsOn)||new Set(task.dependsOn).size!==task.dependsOn.length||task.dependsOn.some(dependency=>!seen.has(dependency)))fail('dependsOnは先行タスクのIDだけを指定してください（重複・自己参照・循環・未定義は禁止）','dependsOn','tasks['+index+'].dependsOn',Array.isArray(task.dependsOn)?(unknown=>unknown.length?unknown:task.dependsOn.filter((dependency,k)=>task.dependsOn.indexOf(dependency)!==k).length?task.dependsOn:task.dependsOn)(task.dependsOn.filter(dependency=>!seen.has(dependency))):task.dependsOn);
  {const text=[task.instruction,task.acceptance,...(task.checks||[]).map(check=>check?.text)].filter(Boolean).join('\n');
   // v64-1: a task that builds the Windows exe with x86_64-w64-mingw32-g++ -static can check that on the server (the build, objdump -p); running stays on the PC
   if(task.target==='workspace'&&task.requireCommand===true&&windowsOnly.some(pattern=>pattern.test(text))&&!portable.test(text)&&!/x86_64-w64-mingw32/.test(text))fail(label+'は鯖（target=workspace）でコマンドを使って確かめる担当ですが、Windows専用のコード（windows.h・conio.h・_kbhitなど）を扱います。鯖ではこの部分を動かせません（x86_64-w64-mingw32-g++ -static で exe を作ることはできますが、動かして確かめるのは PC です）。'+(task.phase==='verify'?'検証はPCの担当（target="local"）にしてください':'PCで確かめる担当（target="local"）にするか、鯖ではコマンドを使わない担当（requireCommand=false）にするか、#ifdef _WIN32 とPOSIXの代わり（termiosなど）を持つ移植できる形にしてください'),'windowsOnly','tasks['+index+']',(windowsOnly.map(pattern=>text.match(pattern)?.[0]).find(Boolean)));}
  seen.set(task.id,task);
 }
 const implementations=tasks.filter(task=>task.phase==='implement');
 const reaches=(task,target,visited=new Set())=>task.dependsOn.some(dependency=>{if(dependency===target)return true;if(visited.has(dependency))return false;visited.add(dependency);return reaches(seen.get(dependency),target,visited);});
 if(design.scope==='implementation'){
  if(components.size<2||implementations.length<2||new Set(implementations.map(task=>task.component)).size<2)fail('実装自体を2つ以上の責務へ分割し、異なるcomponentへ実装担当を割り当ててください。「実装一式＋テスト」だけでは不十分です。'+(restricted&&direct?'分けられないほど小さい作業は Planner.DirectWork で自分でやります':restricted?'分けられないほど小さい作業は委譲せずに自分でやります（いまはPlanner.RequestExceptionのtinyで1操作だけ）':'極小の1操作にはtiny例外を使えます')+inspectionHint,'split','tasks',tasks.map(task=>task.id+':'+task.phase+':'+task.component),restricted&&direct?{fix:'分けられない小さな作業は Planner.DirectWork を出す。そうでなければ 2 つ以上の component に分けて Worker.Delegate を出し直す。',next:'DirectWork か分けて Worker.Delegate'}:undefined);
  if(new Set(implementations.map(task=>task.instruction.trim())).size!==implementations.length)fail('実装タスクの指示が同一です。依頼全文を繰り返さず担当ごとの差分を明記してください','sameInstruction','tasks[].instruction',(dup=>implementations.filter(task=>task.instruction.trim()===dup).map(task=>task.id).join(',')+': '+dup)(implementations.map(task=>task.instruction.trim()).find((text,k,all)=>all.indexOf(text)!==k)));
  for(const component of components.values())if(!tasks.some(task=>task.component===component.id))fail(component.id+'の担当がありません','componentWithoutTask','design.components',component.id);
  const verifiers=tasks.filter(task=>task.phase==='verify'&&implementations.every(implementation=>reaches(task,implementation.id)));
  if(!verifiers.length)fail('すべての実装に依存する独立した統合検証タスクを追加してください。verify.dependsOnには先行する実装ID '+implementations.map(task=>task.id).join(', ')+' を指定できます。既存の責務分割を維持し、不足する依存関係を修正してください','integrationVerify','tasks[].dependsOn',tasks.map(task=>task.id+':'+task.phase+(task.phase==='verify'?'<-'+task.dependsOn.join(','):'')));
  if(verifiers.some(task=>task.requireCommand!==true))fail('統合検証はrequireCommand=trueで実際のコマンド実行証拠を要求してください','verifyCommand','tasks[].requireCommand',verifiers.filter(task=>task.requireCommand!==true).map(task=>task.id));
  if(!tasks.some(task=>task.phase==='review'&&verifiers.some(verifier=>reaches(task,verifier.id))))fail('統合検証の結果を確認する8Bのレビュータスクを追加してください','review','tasks',tasks.map(task=>task.id+':'+task.phase));
 }else if(implementations.length||tasks.some(task=>task.phase==='integrate'))fail('inspection計画には実装を混ぜられません','inspectionMixed','tasks',tasks.filter(task=>['implement','integrate'].includes(task.phase)).map(task=>task.id));
 return tasks;
}
export function delegatedGoal(task,repairInstruction,cases=[]){
 const phase={investigate:'この担当は調査です。根拠と発見事項、後続担当へ渡す修正箇所を整理してfinishします。指示や成功条件に必要な場合を除き実装・ビルドは行いません。同じ資料を確認目的だけで読み直しません。'+investigateAchieved,implement:'割り当てられた範囲を実装し、この担当の成功条件に必要な検証とセルフレビューを行ってfinishします。別担当の実装や全体の統合検証を引き受け直しません。',integrate:'担当する結合箇所を実装・確認してfinishします。既に完了した別コンポーネントを作り直しません。',verify:'この担当は統合検証です。依存成果を使い、成功条件のテストを実行して証拠を報告します。正常系・異常系を含む関連テストは1つのテストコマンドへまとめられます。失敗があれば修正・再検証し、成功なら同じテストを繰り返さずfinishします。',review:'この担当はレビューです。依存成果の変更と実テスト結果を照合し、具体的な欠陥がある場合だけ修正・再検証します。欠陥や未達条件がなければ調査や検証を際限なく増やさずfinishします。'}[task.phase]??'実装・実行検証・セルフレビューまで自分でループしてください。';
 return `${task.assignee?'担当名: '+task.assignee+'\n':''}作業: ${task.title}\n指示: ${task.instruction}${repairInstruction?'\n27Bの修正方針: '+repairInstruction:''}\n成功条件: ${task.acceptance}\n${phase}\n${cases.length?plannedText.goalLine(cases.map(item=>item.id))+'\n':''}どうしても分からない点はplanner.askで27Bへ相談し、助言を受けて自分で続行してください。`;
}
// v63.3 D (COLLAB 10-30 13:55): a dependency that stopped without judgement passes on its failing cases as not checked against the request,
// so a review makes its own cases instead of taking them as facts (the measurement driver uses the same helper)
export const unresolvedNote='この担当は判断せずに止まりました。合わない case は依頼と照らしていない途中結果です。事実として扱わず、依頼の文から自分で case を作ります。';
// v63.4 (review design-4): a task with the 27B's cases gets the note that sends it to CheckCases (it does not make cases of its own for them)
export const unresolvedMark=(result,planned=false)=>['no_judgement','circuit_breaker'].includes(result?.stopReason)?{notCheckedAgainstRequest:planned?plannedText.unresolved:unresolvedNote}:{};
export function delegatedContext(design,task,results=[],tasks=[],{request,cases=[]}={}){
 const byId=new Map(tasks.map(row=>[row.id,row])),dependencies=new Set();
 const visit=id=>{if(dependencies.has(id))return;dependencies.add(id);for(const parent of byId.get(id)?.dependsOn||[])visit(parent);};
 for(const id of task.dependsOn||[])visit(id);
 const relevant=results.filter(result=>dependencies.has(result.id)),selected=relevant.slice(-8),perAnswer=Math.min(1800,Math.floor(4800/Math.max(1,selected.length)));
 // Worker-side compaction edits this context in place; give each task its own copy so the planner's design stays whole.
 return {design:structuredClone(design),task:{id:task.id,component:task.component,target:task.target,phase:task.phase,dependsOn:task.dependsOn,...(cases.length?{cases:casesIndex(cases)}:{})},...(request?{request:String(request).slice(0,1200)}:{}),dependencyIndex:relevant.map(row=>({id:row.id,achieved:row.achieved})),previousResults:selected.map(result=>({id:result.id,title:result.title,achieved:result.achieved,...unresolvedMark(result,cases.length>0),answer:String(result.answer||'').slice(0,perAnswer),commands:(result.evidence?.commands||[]).slice(-2).map(({command,exitCode,stdout,stderr})=>({command:String(command||'').slice(0,600),exitCode,stdout:String(stdout||'').slice(0,600),stderr:String(stderr||'').slice(0,300)})),writtenFiles:(result.evidence?.writtenFiles||[]).slice(-10)}))};
}
export function pendingDelegation(resume){
 if(!resume)return null;
 const tasks=resume.action.tasks;
 return {failedTaskId:tasks[resume.failedTaskIndex]?.id,completed:resume.batch.results.filter(row=>row.achieved).map(row=>({id:row.id,title:row.title})),remaining:tasks.slice(resume.failedTaskIndex).map(row=>({id:row.id,title:row.title,phase:row.phase,target:row.target})),instruction:'worker.resumeにfailedTaskIdと短い修正方針textを渡してください。完了した担当は再実行せず、この担当と後続の実装・統合検証・レビューを元の計画どおり続けます。'};
}
export function workerCompletion(config,checks,evidence,{lastWriteStep=0,lastCommandStep=0,guard}={}){
 const declared=(config.checks||[]).length>0||!!config.requireCommand;
 const command=evidence.commands?.at(-1);
 // v63.3 B: a passing Run after an Expect that did not match is not a check (the newest Expect decides)
 // v63.3: what keeps the command evidence from counting (the planner's advice packet words its failed check from it)
 // v63.4 §3.5: with the 27B's cases, planned_cases decides (two flows: its cases and the 8B's own Expect)
 const planned=plannedMode(config)?plannedBlock(config,guard):null;
 const blocked=plannedMode(config)?planned&&(planned.kind==='planned_cases'?'planned_cases':planned.kind):newestExpectFailed(evidence.commands)?'expect_failed':null;
 // v63.8-1: commandPassed = the command evidence counts (an investigate probe's exit != 0 counts; commandExitIgnored says so)
 const commandPassed=!!command&&commandExitOk(config,command)&&lastCommandStep>=lastWriteStep&&!blocked;
 return {ready:declared&&checks.length===(config.checks||[]).length&&checks.every(check=>check.passed)&&(!config.requireCommand||commandPassed)&&(!command||commandPassed)&&!blocked,mechanicalOnly:true,checks,commandRequired:!!config.requireCommand,commandPassed,...(probeExitIgnored(config,command)?{commandExitIgnored:command.exitCode}:{}),...(blocked?{commandBlockedBy:blocked}:{}),...(planned?.missing?{casesNotPassed:planned.missing}:{}),
  instruction:'これは機械的な条件の検証結果です。instructionとacceptanceに未実行の項目が残っていればそこだけ実行し、残りや具体的不具合がなければfinishで結果を返してください。同じ読み取り・コンパイルを確認目的だけで繰り返してはいけません。別担当の作業は後続タスクへ残します。'};
}
export function compactEvidence(evidence={}){
 const commands=evidence.commands||[],files=evidence.writtenFiles||[];
 return {commandCount:commands.length,commands:commands.slice(-4).map(row=>({...row,command:String(row.command||'').slice(0,700),stdout:String(row.stdout||'').slice(0,600),stderr:String(row.stderr||'').slice(0,300),...(row.expect?{expect:{...row.expect,cases:(row.expect.cases||[]).map(item=>({...item,why:String(item.why||'').slice(0,60),stdout:String(item.stdout||'').slice(0,item.pass?60:200)}))}}:{})})),writtenFiles:[...new Map(files.map(row=>[row.tool+'\n'+row.path,row])).values()].slice(-10),writtenFileCount:new Set(files.map(row=>row.tool+'\n'+row.path)).size,readFiles:(evidence.readFiles||[]).slice(-8).map(({tool,path,sha256,truncated})=>({tool,path,sha256,truncated}))};
}
// v66 first round (COLLAB 11-03 06:45: warnings only, "返すが止めない", then refuse after the rejection rate is known): checks a plan that
// passed validateDelegation; each warning {rule, field, quote, fix} goes back to the 27B with the delegation result and into the trace.
//  W1 a workspace task (target=workspace) whose text names a PC path (C:\..., \\server), or a local task naming /workspace
//  W2 a checks[].path that is not plain relative (absolute, /workspace/..., ./, a backslash, a drive letter)
//  W3 a task text (instruction + acceptance + checks) over 3000 characters: the 8B's request is about 11-13k of its 16k tokens before it
//  W4 a plan of several tasks with a task that has no target (the instructions require one)
const PC_PATH=/(?<![A-Za-z0-9])[A-Za-z]:\\[\w.-]{2,}(?:\\[\w.+-]*)*|(?<![\\\w])\\\\[A-Za-z0-9][\w.-]*\\[\w$.-]+/,SERVER_PATH=/(?<![\w.])\/workspace(?![\w-])(?:\/[\w.\/+-]*)?/;
const FETCH_TO_PC=/FetchFromServer|local\.fetch|鯖から|サーバーから/,FETCH_TO_SERVER=/FetchFromPC|workspace\.fetch|PCから/;
export function planWarnings(action){
 const tasks=Array.isArray(action?.tasks)?action.tasks:[],out=[];
 for(const [index,task] of tasks.entries()){
  const text=[task.instruction,task.acceptance,...(task.checks||[]).map(check=>[check?.text,check?.path,check?.command].filter(Boolean).join(' '))].filter(Boolean).join('\n');
  const pcPath=FETCH_TO_SERVER.test(text)?null:text.match(PC_PATH)?.[0],serverPath=FETCH_TO_PC.test(text)?null:text.match(SERVER_PATH)?.[0];
  if(task.target==='workspace'&&pcPath)out.push({rule:'W1 鯖の担当に PC のパス',field:'tasks['+index+']',quote:quoteOf(pcPath),fix:'鯖の担当は /workspace からの相対パスで書く。PC で扱うなら target="local" の担当にする'});
  if(task.target==='local'&&serverPath)out.push({rule:'W1 PC の担当に鯖のパス',field:'tasks['+index+']',quote:quoteOf(serverPath),fix:'PC の担当は PC の作業フォルダーからの相対パスで書く。鯖で扱うなら target="workspace" にする'});
  // W2 only the paths the harness cannot resolve: a .. segment; a drive letter or backslash in a server task; /workspace in a PC task
  for(const [k,check] of (task.checks||[]).entries())if(typeof check?.path==='string'&&(/(?:^|[\/\\])\.\.(?:[\/\\]|$)/.test(check.path)||(task.target==='workspace'&&/^[A-Za-z]:|\\/.test(check.path))||(task.target==='local'&&/^\/workspace(?:\/|$)/.test(check.path))))
   out.push({rule:'W2 checks の path がその担当の作業場で読めない',field:'tasks['+index+'].checks['+k+'].path',quote:quoteOf(check.path),fix:'path はその担当の作業場からの相対で書く（.. を使わない。鯖は / 区切り、PC に /workspace は無い）'});
  if(text.length>3000)out.push({rule:'W3 8B の入力に対して長い指示',field:'tasks['+index+']',quote:String(text.length)+' 字',fix:'指示と成功条件を 3000 字以内に縮める。依頼の全文は繰り返さず、その担当の差分だけを書く'});
 }
 // W4 once for the plan (the tasks listed in field), so a plan without any target costs one warning
 const untargeted=tasks.length>1?tasks.map((task,index)=>task?.target===undefined?index:null).filter(index=>index!==null):[];
 if(untargeted.length)out.push({rule:'W4 target が無い',field:'tasks['+untargeted.join(',')+'].target',quote:'(なし)',fix:'各担当の target に local（PC）か workspace（鯖）を書く'});
 return out;
}
