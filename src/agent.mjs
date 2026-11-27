import {mkdir,appendFile,readFile,lstat,writeFile,rename} from 'node:fs/promises';
import {join,relative,sep,win32,dirname} from 'node:path';
import {repeatingText} from './model-stream.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {Workspace} from './workspace.mjs';
import {saveJson} from './engine.mjs';
import {evaluateChecks} from './options.mjs';
import {chatTitle} from './chat-title.mjs';
import {actionActivity,actionResult} from './activity.mjs';
import {normalizeEdit} from './file-diff.mjs';
import {searchSmart} from './search.mjs';
import {getHarnessClock} from './clock.mjs';
import {UserQuestionPending,UserInterruption,failureResult} from './interaction.mjs';
import {AgentGuard,isExpectTool,failReasonText} from './agent-guard.mjs';
import {tools,directTools,pcControlTools,schemaFor,instructionsFor,restrictedPlanner,clockInstructions,webSearchInstructions} from './agent-protocol.mjs';
import {workerToolGuide,errorResult,errorNext,errorFixes} from './tool-guide.mjs';
import {validateDelegation,planWarnings,delegatedContext,delegatedGoal,workerCompletion,compactEvidence,pendingDelegation,commandExitOk,probeExitIgnored} from './delegation-plan.mjs';
import {resolveAdapter,adapterProfiles} from './adapters.mjs';
import {workerAssignment} from './worker-display.mjs';
import {workerPlan} from './worker-plan.mjs';
import {directTool,grantException,consumeException,adviceSchema,adviceInstructions} from './planner-policy.mjs';
import {createTaskChecks,knownFileAsDirectory,checkTarget,fileEvidenceKey,checkWrittenFiles,unverifiedFilesNote} from './task-checks.mjs';
import {compactObservations,decisionSupport,adviceFingerprint} from './reasoning-support.mjs';
import {plannerSupport,delegationRecord,readPlannerResults} from './planner-support.mjs';
import {workerRuntimeFacts,imageFacts} from './runtime-facts.mjs';
import {recordAdviceFact,adviceProgressFingerprint,recordAdviceReply,advisorToolContract} from './advice-progress.mjs';
import {isFileEdit,boundToolResult,targetSideRefusal} from './local-tools.mjs';
import {recordResume,resumeNews,blockResume,liftResumeBlocks} from './resume-ledger.mjs';
import {compactAgentInput,adaptiveOutputTokens,COMPACT_LEVELS,PLANNER_SUPPORT_LEVEL,PLANNER_RESERVE_TOKENS} from './context-budget.mjs';
import {escapeRunawayResult} from './prompt-guard.mjs';
import {chainOperatorResult,encodingResult} from './powershell-guard.mjs';
import {fetchToPC,fetchFromPC,writeBytesAtomic,fetchLimits,transferName} from './fetch.mjs';
import {missingCommand,mingwStaticViolation,mingwOutput} from './image-commands.mjs';
import {peObservation} from './pe-imports.mjs';
import {runExpect,bashWithStdin,powershellWithStdin,observedStdouts,expectLabel,onlyEndDiffers,endOnlyAdvice,newestExpectFailed,withSourceLines} from './expect.mjs';
import {checkedPath} from './workspace.mjs';
import {stat,rm,readdir} from 'node:fs/promises';
import {directBranch,directConfigured,directLimitsOf,directPathInput,directEntry,directWorkspaceRefusal,workspaceSize,directChildTools,directAvailable,directStop,directGate,directOperationSeconds,directFinishChecks,directHandoffCheck,directSummary,directHandoff,directAnswerBlock,directGoal,directResult,directRules,directTitle,directWrites,directCodeFile,scrubHarness,scrubForDirect,sha12,directDeclared,directTrack,directUndeclaredText,directCovers} from './direct-path.mjs';
import {planCases,directCasesInstruction,candidateNames,workspaceInputs,workspacePaths,withRequestTest,testFileSnapshot,normalPath,requestTestId,judgeWorkspaceFiles,buildLineFault} from './case-plan.mjs';
import {plannedMode,plannedRows,plannedBlock,plannedBlockText,plannedText,disputeGate,judgeCase,sourceFile,casesIndex,keepPlannedPass,plannedPassFor,autoJudgeTarget,autoDispute,autoDisputeCaseVsProgram,autoDisputeCaseIdentical,reviewSameFlaw,plannedPathLabel,snapshotDelta,rerunAtStop,carryOwnRows,editTransfer} from './planned-cases.mjs';
import {schemaProblems} from './schema-check.mjs';
import {withRequestContext} from './request-context.mjs';
import {advicePayload,fitAdvice} from './advice-budget.mjs';
import {getAttachment} from './attachments.mjs';
import {ocrWorkspaceFile} from './ocr.mjs';
import {loadWorkspaceImage} from './view-image.mjs';
import {filterToolsForWorkMode} from './work-modes.mjs';
import {loadPcGuide} from './pc-guides.mjs';
import {framesToMp4} from './pc-video.mjs';
import {extractScreenOcr,zoomScreenRegion} from './screen-ocr.mjs';
import {analyzeImageVision,analyzeScreenSpecialist,formatVisionSummary} from './vision.mjs';
export const actionSchema=schemaFor(tools);
// H9: a whole-file write that would leave less than 30 % of a file of 500+ characters is refused once; sending the same call again goes through.
// In 472 past whole-file writes, 8 did this and every one meant to append or insert (verification/v48-shrink-scan.json).
const SHRINK_MIN_CHARS=500,SHRINK_RATIO=0.3;
function describeExecutedAction(step){
 if(!step||!step.tool)return '';
 const num=v=>Number.isFinite(v)?Number(v).toFixed(2):String(v??'');
 if(step.tool==='desktop.key')return `Key(${step.key})`;
 if(step.tool==='desktop.hold_key')return `HoldKey(${step.key}, ${step.ms}ms)`;
 if(step.tool==='desktop.sustain')return `Sustain(${step.mode||'hold'}, [${Array.isArray(step.keys)?step.keys.join('+'):''}], ${step.ms||15000}ms)`;
 if(step.tool==='desktop.release')return 'Release()';
 if(step.tool==='desktop.click_at')return `ClickAt(${num(step.x)}, ${num(step.y)}, ${step.button||'left'})`;
 if(step.tool==='desktop.drag')return `Drag(${num(step.fromX)},${num(step.fromY)}->${num(step.toX)},${num(step.toY)}, ${step.button||'left'}, ${step.durationMs||300}ms)`;
 if(step.tool==='desktop.scroll')return `Scroll(${step.amount})`;
 if(step.tool==='desktop.sequence')return `Sequence(${Array.isArray(step.actions)?step.actions.map(a=>a.action==='hold_key'?`hold_key(${a.key},${a.ms}ms)`:a.action==='key'?`key(${a.key})`:a.action).join(' -> '):''})`;
 if(step.tool==='desktop.video')return `Video(${step.ms||1500}ms, ${step.fps||4}fps)`;
 return step.tool;
}
// v64-1: the DLL imports of the .exe a successful mingw link just wrote (an observation; any problem reading it just leaves it out)
// (only an exe this run wrote: an older file at that path, or one a `cd` put elsewhere, is left out; DLLs in the same folder count as shipped)
async function builtExeObservation(root,cwd,command,since){
 const exe=mingwOutput(command);if(!exe)return null;
 try{const file=await checkedPath(root,(cwd==='.'?'':cwd.replace(/\/+$/,'')+'/')+exe.replace(/^\.\//,''));const info=await lstat(file);
  if(!info.isFile()||info.size>fetchLimits.fileBytes||!(info.mtimeMs>=since-2000))return null;
  const shipped=(await readdir(dirname(file))).filter(name=>/\.dll$/i.test(name));return peObservation(await readFile(file),{shipped});}catch{return null;}
}
// v64-1: where a workspace.fetch lands, normalised as fetch.mjs does (null when the name is refused there anyway)
const fetchDestination=step=>{try{return transferName(step.to||win32.basename(transferName(step.path,'pc-source')),'server');}catch{return null;}};
// v64-1: a worker gets the Fetch toward its task's own side only (target=workspace brings PC files in, target=local sends server files out)
const fetchTowardTarget=(tool,target)=>target==='workspace'?tool==='workspace.fetch':target==='local'?tool==='local.fetch':true;
function workspacePath(path){if(typeof path!=='string')return path||'.';if(path==='/workspace'||path==='/workspace/')return '.';let p=path.startsWith('/workspace/')?path.slice('/workspace/'.length):path;if(!p.startsWith('/'))p=p.replace(/^(?:\.\/)+/,'').replace(/\/+$/,'');return p||'.';}
export async function runAgent(args){return withRequestContext(args.dir,()=>runAgentBody(args));}
async function runAgentBody({goal,config,dir,model,signal,onStage=async()=>{},onTitle=async()=>{},onActivity=async()=>{},onAnswer=async()=>{},onQuestion=async question=>{throw new UserQuestionPending(question);},onBudget=async()=>{},workspace=new Workspace(config)}){
 await mkdir(dir,{recursive:true});const checkpoint=join(dir,'agent-state.json');let state={count:0,observations:[],title:config.chatTitle,commandCount:0,pending:null};
 if(config.resumeState)try{state=JSON.parse(await readFile(checkpoint,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 // v63.4 review logic-1: with the 27B's cases a repair starts their evidence again (an old pass would be replayed from the reuse cache)
 if(config.repairInstruction){state.circuitBreaker=null;state.taskCompletionApproved=false;state.finishRequired=false;state.finishRepair=null;state.adviceHandoff=false;state.plannerAdviceMemo=null;state.adviceProgress=null;if(state.guard){state.guard.failures={};state.guard.caseTrack={};state.guard.outputCompared=false;if(plannedMode(config)){state.guard.recent=[];state.guard.plannedPassed=[];state.guard.plannedOutputPassed=[];state.guard.ownLast=null;state.guard.plannedChanged=true;state.guard.plannedFailing=undefined;state.guard.buildFailures=0;}};state.snapshotRestored=undefined;state.disputeRefusals=0;state.askTrack=null;state.breakerAsked=null;}
 if(config.delegatedContext?.task?.phase==='review'&&state.lastWriteStep>0)config.requireCommand=true;
 state.guard??={};const guard=new AgentGuard(state.guard);guard.caseHandBack=config.modelRole==='worker';guard.directMode=config.modelRole!=='worker';
 const budget=config.agentBudget||{used:0},startUsed=budget.used,workerEnabled=config.workMode!=='pc_control'&&config.workMode!=='chat'&&config.modelRole!=='worker'&&(config.plannerWorkPolicy!=='direct'||!!config.planMode)&&!!config.modelProfiles?.worker?.enabled&&typeof model.forConfig==='function';
 const restricted=restrictedPlanner(config);
 // Current size of the file a whole-file write replaces: the server file itself, or for the PC the latest observation (state.pcSizes).
 const shrinkingWrite=async step=>{
  let current=null;
  if(step.tool==='workspace.write'){try{const file=await workspace.read(rootPath(),workspacePath(step.path));if(typeof file?.content==='string')current=file.content.length;}catch{}}
  else current=state.pcSizes?.[step.path]??null;
  const text=String(step.text??''),key=JSON.stringify([step.tool,step.path,text]);
  if(current===null||current<SHRINK_MIN_CHARS||text.length>=current*SHRINK_RATIO)return null;
  if(state.shrinkRefused===key){state.shrinkRefused=null;return null;}
  state.shrinkRefused=key;
  return {error:`${step.path}は今${current}字ありますが、この書き込みは全文を${text.length}字に置き換えます（追記ではありません）。何も書いていません。足したいだけなら今の内容に足した全文を渡してください${step.tool==='local.write'?'（PCでは LocalFile.Insert や ReplaceLines が使えます）':''}。本当に短くするなら、同じ内容をもう一度送ってください`,executed:false,code:'WRITE_SHRINKS_FILE',path:step.path,currentChars:current,newChars:text.length};
 };
 // v63.4 §3.6: the sources a Run can change behind the counter, and the snapshot taken when the 27B's cases first fail; a hand-back
 // or a stop without judgement restores it, so the planner never gets a program the worker bent (review risk-I2)
 const sourceFiles=async()=>{const base=rootPath(),files=[];let visited=0;
  const walk=async(dir,depth)=>{if(depth>8)return;let entries=[];try{entries=await readdir(dir,{withFileTypes:true});}catch{return;}
   for(const entry of entries){if(++visited>4000||files.length>=400)return;if(entry.name.startsWith('.')||entry.name==='node_modules'||entry.isSymbolicLink())continue;const full=join(dir,entry.name);
    if(entry.isDirectory()){await walk(full,depth+1);continue;}if(!entry.isFile()||!(config.directChild?directCodeFile(entry.name):sourceFile(entry.name)))continue;
    // C (COLLAB 11-04 21:35): in a direct child a source is any file that is not a data name and has no NUL byte (a .go edit by sed -i is seen, a built binary is not one)
    try{const info=await stat(full);if(info.size>262144)continue;const content=await readFile(full,'utf8');if(config.directChild&&content.includes('\u0000'))continue;files.push({path:relative(base,full).split(sep).join('/'),content});}catch{}}};
  await walk(base,0);return files;};
 const sourceDigest=async()=>Object.fromEntries((await sourceFiles()).map(file=>[file.path,createHash('sha256').update(file.content).digest('hex')]));
 // COLLAB 10-31 04:20 (a): the request's test files (T1) in a verify or review task: a write is refused, and a Run that changed one is followed
 // by putting it back as planCases found it (before the Run's source digest is taken again, so it is not a change of the program)
 const testFiles=plannedMode(config)&&Array.isArray(config.requestTestFiles)?config.requestTestFiles:[];
 const protectedTest=path=>testFiles.some(file=>file.path===normalPath(path));
 const restoreTests=async()=>{const back=[];for(const file of testFiles){if(file.content===null)continue;let now=null;try{now=(await workspace.read(rootPath(),file.path)).content;}catch{}
  if(now!==file.content){try{await workspace.write(rootPath(),file.path,file.content);back.push(file.path);}catch{}}}
  if(back.length){(state.testFileGuard??={refused:0,restored:[]}).restored.push(...back);await log({stage:'tests:restored',paths:back});}return back.length?back:null;};
 const sourcesHash=async()=>createHash('sha256').update(JSON.stringify(Object.entries(await sourceDigest()).sort(([a],[b])=>a.localeCompare(b)))).digest('hex');
 // v63.8-3(i): the comparison is planned-cases.mjs snapshotDelta (the stop's rerun asks the same question); rerun = the harness's own run of the cases in front of this restore, kept in the record
 const restoreSnapshot=async rerun=>{
  if(!state.snapshot)return null;
  const kept=new Map(state.snapshot.files.map(file=>[file.path,file.content])),delta=snapshotDelta(state.snapshot.files,await sourceFiles()),restored=[],removed=[],failed=[];
  for(const path of delta.rewrite){try{await workspace.write(rootPath(),path,kept.get(path));restored.push(path);}catch{failed.push(path);}}
  for(const path of delta.remove)try{await rm(await checkedPath(rootPath(),path),{force:true});removed.push(path);}catch{failed.push(path);}
  state.snapshotRestored={step:state.snapshot.step,restored,removed,...(failed.length?{failed}:{}),...(rerun?{rerun}:{}),at:new Date().toISOString()};await log({stage:'snapshot:restored',...state.snapshotRestored});
  // the guard's evidence described the program before the restore: removed files are no longer written files, and every pass is gone
  if(restored.length||removed.length){guard.state.writes=(guard.state.writes||[]).filter(row=>!removed.includes(String(row.path).replace(/^\/workspace\//,'')));guard.state.epoch++;guard.programChanged();guard.state.plannedFailing=undefined;}
  await save();return state.snapshotRestored;};
 // the planner's reader of workspace files (planCases' inputs; v63.6: read again for each judgement, Windows 13:45)
 const readWorkspaceFile=async path=>{const file=await checkedPath(rootPath(),path).catch(()=>null),info=file?await stat(file).catch(()=>null):null;if(!info?.isFile())return null;if(info.size>65536)return {text:'',size:info.size};return {text:(await workspace.read(rootPath(),path)).content,size:info.size};};
 const plannedCasesFor=async(task,tasks,batch,assignment,step)=>{
  if(!['verify','review'].includes(task.phase))return null;
  if((task.target??'workspace')!=='workspace'||!assignment.design){if(task.phase!=='verify')return null;batch.planned??={};
   return batch.planned[task.id]??={taskId:task.id,cases:[],casesMissing:(task.target??'workspace')!=='workspace'?'target_local':'no_design',dropped:[],quoteMisses:[],attempts:0,workspaceFiles:[],existing:[],disputes:[]};}
  if(task.phase==='review'){const byId=new Map(tasks.map(row=>[row.id,row])),seen=new Set(),deps=[];const visit=id=>{if(seen.has(id))return;seen.add(id);deps.push(id);for(const parent of byId.get(id)?.dependsOn||[])visit(parent);};for(const id of task.dependsOn||[])visit(id);
   const from=tasks.filter(row=>row.phase==='verify'&&deps.includes(row.id)&&batch.planned?.[row.id]).at(-1);return from?batch.planned[from.id]:null;}
  if(task.phase!=='verify')return null;
  batch.planned??={};if(batch.planned[task.id])return batch.planned[task.id];
  budget.used++;await onBudget(budget.used);await onStage('planner:cases');
  const topLevel=(await workspace.list(rootPath())).filter(file=>file.type==='file').map(file=>file.name);
  const read=readWorkspaceFile;
  const workspaceFiles=await workspaceInputs({candidates:candidateNames({goal,design:assignment.design,task,topLevel}),read});
  const existing=await workspacePaths(rootPath());
  let plan;try{plan=await planCases({model,goal,design:assignment.design,task,implementTasks:tasks.filter(row=>row.phase==='implement'),workspaceFiles,existing,reasoningBudgetTokens:config.casePlanReasoningBudget,signal,log});}
  catch(error){if(signal?.aborted)throw error;plan={cases:[],dropped:[],casesMissing:'error: '+String(error?.message).slice(0,200),attempts:0};}
  // v63.5-1: the test the request names joins the 27B's cases as T1 (the record says when it is missing)
  plan=withRequestTest(plan,{goal,existing});
  // COLLAB 10-31 04:20 (a): T1's files as they are now; the verify and review tasks may not change them
  const testFiles=plan.requestTest?.added?await testFileSnapshot(plan.requestTest.testFiles,async path=>(await workspace.read(rootPath(),path)).content):undefined;
  // §4: no cases (none written, all dropped, an error) leaves the verify task on the 8B's own path, and the planner's record says why
  batch.planned[task.id]={taskId:task.id,build:plan.build,buildFromRequest:!!plan.buildFromRequest,cases:plan.cases,dropped:(plan.dropped||[]).map(({index,reason})=>({index,reason})),quoteMisses:plan.quoteMisses||[],casesMissing:plan.casesMissing??null,attempts:plan.attempts,requestTest:plan.requestTest,...(testFiles?{testFiles}:{}),workspaceFiles,existing,disputes:[]};
  await appendFile(join(dir,'cases.jsonl'),JSON.stringify({step,taskId:task.id,time:new Date().toISOString(),...plan,workspaceFiles})+'\n',{mode:0o600});await save();
  await onActivity({step,plannedCases:{taskId:task.id,count:plan.cases.length,...(plan.casesMissing?{missing:plan.casesMissing}:{}),...(plan.requestTest?{requestTest:plan.requestTest}:{})}});
  return batch.planned[task.id];};
 const instructions=instructionsFor(config),structured=restricted&&!!config.requireTaskDecomposition,penaltyAt=config.efficiencyThreshold||((config.workMode==='pc_control'&&config.modelRole!=='worker')?50:20);
 state.initialStepCount??=startUsed;
 let diskQueue=Promise.resolve();
 const enqueueDiskWrite=fn=>{const next=diskQueue.then(fn,fn);diskQueue=next.catch(()=>{});return next;};
 const flushDiskWrites=()=>diskQueue;
 const save=()=>{const snap=JSON.stringify(state,null,2);return enqueueDiskWrite(async()=>{const tmp=checkpoint+'.tmp';await writeFile(tmp,snap,{mode:0o600});await rename(tmp,checkpoint);});};
 const queueSave=()=>{save().catch(()=>{});};
 const log=row=>{const line=JSON.stringify({...row,time:new Date().toISOString()})+'\n';return enqueueDiskWrite(()=>appendFile(join(dir,'trace.jsonl'),line,{mode:0o600}));};
 const logAction=row=>{const line=JSON.stringify(row)+'\n';return enqueueDiskWrite(()=>appendFile(join(dir,'actions.jsonl'),line,{mode:0o600}));};
 let localEnvironment=config.localEnvironment,loadedWorkerAdapters;
 const advisor=restricted?model:config.plannerAdvisorModel;
 const askPlanner=config.askPlanner||(advisor?async (details,onPartial)=>{
  signal?.throwIfAborted();budget.used++;await onBudget(budget.used);await onStage('planner:advice');
  const fit=await fitAdvice({advisor,payload:advicePayload({goal,localEnvironment,details,reasoningSupport:config.reasoningSupport!==false}),instructions:adviceInstructions,schema:adviceSchema,signal});
  const reply=await advisor.chat(adviceInstructions,fit.user,adviceSchema,{signal,log,stage:'planner:advice',onPartial,maxTokens:fit.maxTokens,reasoningBudgetTokens:fit.reasoningBudgetTokens});
  if(typeof reply.answer!=='string'||typeof reply.needsHuman!=='boolean'||reply.taskComplete!==undefined&&typeof reply.taskComplete!=='boolean'||reply.needsHuman&&reply.taskComplete||!reply.needsHuman&&!reply.answer.trim()||reply.needsHuman&&(!reply.question?.trim()||!Array.isArray(reply.options)||reply.options.length>5))throw Error('27Bの助言・質問形式が不正です');
  return reply;
 }:null);
 const evidence=()=>{const rows=[{...guard.evidence(),writtenFiles:guard.evidence().writtenFiles.map(file=>({...file,expectedAbsent:(config.checks||[]).some(check=>check.type==="file_absent"&&fileEvidenceKey(file.tool,file.path)===fileEvidenceKey(checkTarget(config,guard.evidence())+".write",check.path))}))},...(state.delegatedEvidence||[]),...Object.values(state.delegatedRuns||{})];return {commands:[...new Map(rows.flatMap(row=>row.commands||[]).map(row=>[JSON.stringify([row.tool,row.command,row.startedAt,row.finishedAt]),row])).values()].sort((a,b)=>a.startedAt.localeCompare(b.startedAt)),writtenFiles:[...new Map(rows.flatMap(row=>row.writtenFiles||[]).map(row=>[fileEvidenceKey(row.tool,row.path),row])).values()],readFiles:[...new Map(rows.flatMap(row=>row.readFiles||[]).map(row=>[JSON.stringify([row.tool,row.path,row.sha256]),row])).values()].slice(-16)};};
 let root,finished=false,achieved=false,answer='',stopReason='failed',fatal,restoredNow=null,plannedPassNow=null,rerunNow=null,directEnd=null,directTick=null;
 const rootPath=()=>workspace.currentRoot?.(config.workspaceId)||root;
 // the files as they are on disk now (a run-made write, cat > f, is not in the child's own write list)
 const directDiskRows=async child=>{const rows={};for(const path of new Set([...child.files,...Object.keys(state.directFiles??{})])){try{const file=await workspace.read(rootPath(),path);if(typeof file?.content==='string')rows[path]={chars:file.content.length,sha12:sha12(file.content)};}catch{}}return rows;};
 const acceptanceChecks=createTaskChecks({config,workspace,root:rootPath,evidence,revision:()=>guard.state.epoch,signal,log});
 try{
  root=await workspace.open(config.workspaceId);
  const attachmentMeta=Array.isArray(config.attachments)?config.attachments.map(item=>({
   path:item.path,
   fullPath:'/workspace/'+String(item.path||'').replace(/^\/+/,''),
   bytes:item.bytes,
   isImage:/\.(png|jpe?g|gif|webp|bmp)$/i.test(String(item.path||''))
  })):[];
  const pastAttachmentMeta=Array.isArray(config.pastAttachments)?config.pastAttachments.map(item=>({
   path:item.path,
   fullPath:'/workspace/'+String(item.path||'').replace(/^\/+/,''),
   bytes:item.bytes,
   isImage:/\.(png|jpe?g|gif|webp|bmp)$/i.test(String(item.path||''))
  })):[];
  const visionImages=[];
  const viewedImageCache=new Map();
  const pcVideoCache=new Map();
  let cachedPcGuide;
  if(config.modelRole!=='worker'&&attachmentMeta.some(item=>item.isImage)){
   let ocrAdded=false;state.attachmentOcr??={};
   for(const item of attachmentMeta.filter(row=>row.isImage)){
    let loadedImg=null;
    try{const att=await getAttachment(workspace,config.workspaceId,item.path);const ext=item.path.split('.').pop().toLowerCase();const mime=ext==='jpg'?'image/jpeg':`image/${ext}`;if(att?.base64){loadedImg={path:item.fullPath,mime,base64:att.base64};visionImages.push(loadedImg);}}catch{}
    if(config.ocr?.enabled!==false&&config.ocr?.autoAttach!==false&&!state.attachmentOcr[item.path]){
     try{const ocr=await ocrWorkspaceFile({root:rootPath(),path:workspacePath(item.path),pages:'',multiView:true,returnUpright:true,signal,config});const rawText=String(ocr.text||'');const views=Array.isArray(ocr.views)&&ocr.views.length>1?ocr.views.map(v=>({view:String(v?.view||''),text:String(v?.text||'').slice(0,800)})):null;state.attachmentOcr[item.path]={path:item.fullPath,ok:true,engine:ocr.engine,width:ocr.width,height:ocr.height,scale:ocr.scale,text:rawText.slice(0,2000),...(ocr.truncated||rawText.length>2000?{truncated:true}:{}),...(views?{views}:{}),...(ocr.rotatedDegrees?{rotatedDegrees:ocr.rotatedDegrees}:{})};if(loadedImg&&ocr.uprightBase64){loadedImg.base64=ocr.uprightBase64;loadedImg.mime=ocr.uprightMime||'image/jpeg';}ocrAdded=true;}
     catch(err){if(signal?.aborted)throw err;if(err?.code!=='ENOENT'){state.attachmentOcr[item.path]={path:item.fullPath,ok:false,code:err?.toolResult?.code||err?.code||'OCR_FAILED',error:String(err?.message||'OCR に失敗しました').slice(0,240)};ocrAdded=true;}}
    }
    if(loadedImg&&config.vision?.enabled!==false&&config.vision?.autoAttach!==false&&!state.attachmentVision?.[item.path]){
     state.attachmentVision??={};
     const v=await analyzeImageVision({base64:loadedImg.base64,mime:loadedImg.mime,mode:'auto',config,signal});
     if(v){state.attachmentVision[item.path]={path:item.fullPath,ok:true,sceneKind:v.sceneKind,summary:formatVisionSummary(v,{maxChars:900}),elapsedMs:v.elapsedMs};ocrAdded=true;}
    }
   }
   if(ocrAdded)await save();
  }
  if(!localEnvironment&&config.desktopBroker?.environment&&config.desktopSession){await onStage('local:environment');localEnvironment=await config.desktopBroker.environment(config.desktopSession,signal);await log({stage:'local:environment',environment:localEnvironment});}
  const existing=await workspace.list(rootPath());if(config.previousWork?.artifacts&&existing.every(file=>file.name==='.home'))for(const file of config.previousWork.artifacts)await workspace.write(rootPath(),file.path,file.content);
  if(plannedMode(config)&&config.plannedPass&&!state.plannedSeeded){state.plannedSeeded=true;
   const ids=config.cases.map(item=>item.id);
   if(ids.every(id=>config.plannedPass.passed.includes(id))&&await sourcesHash()===config.plannedPass.digest){guard.state.plannedPassed=[...ids];guard.state.plannedLast=Object.fromEntries(ids.map(id=>[id,{pass:true,ran:true,inherited:true}]));guard.state.outputCompared=true;
    state.observations.push({tool:'planner.guidance',result:{message:plannedText.inherited(ids)}});await log({stage:'cases:inherited',ids});}
   await save();}
  // v63.6-2: the finish checks, shared by finish and the automatic finish (claim: the achieved the 8B claims; the same code as finish had)
  const finishChecks=async claim=>{
   const checks=await acceptanceChecks({fresh:true});const proof=evidence();const lastRun=proof.commands.at(-1);
   // H5: the harness's own checks say what is missing and how to satisfy it (their error was empty, so the 8B and the planner could not tell).
   const unmet=(check,error)=>check.passed?check:{...check,error};
   const planned=plannedMode(config),plannedFailing=planned?config.cases.map(item=>item.id).filter(id=>guard.state.plannedLast?.[id]&&!guard.state.plannedLast[id].pass):[];
   // v63.8-1 (COLLAB 11-01 04:37): an investigate probe's exit != 0 is not a check (no command_exit row; the exit stays in lastCommand)
   if(lastRun&&!probeExitIgnored(config,lastRun))checks.push(unmet({type:'command_exit',passed:lastRun.exitCode===0,path:lastRun.command},lastRun.build?plannedText.buildFailed(lastRun.command,lastRun.exitCode):lastRun.restoreFailed?plannedText.restoreFailed(lastRun.restoreFailed):lastRun.expect&&lastRun.source==='planned'?(onlyEndDiffers(lastRun)?plannedText.endOnly(plannedFailing):plannedText.failed(plannedFailing)):lastRun.expect?onlyEndDiffers(lastRun)?'最後の照合（Expect）の'+endOnlyAdvice:`最後の照合（Expect）で ${lastRun.expect.failed+lastRun.expect.notRun} 件が期待と合いませんでした（${lastRun.stdout.slice(0,300)}）。その case の期待値を依頼の文の値・規則で言えるなら、プログラムを直して照合し直すか、依頼を満たさない点としてachieved=falseで報告します。言えないなら、依頼の文に合わせて case を直して照合し直します。`:`最後に実行したコマンド（${String(lastRun.command).slice(0,120)}）が exit ${lastRun.exitCode} でした。直してからコマンドを実行し、exit 0 で終えると満たせます。`));
   // v63.1 (Windows 12:50): the newest Expect failed and a later command (a rebuild) is not a check: achieved=true needs that Expect again.
   // A finish with achieved=false (reporting the defect) is not affected; when the last row is that Expect, command_exit already covers it.
   const lastExpect=proof.commands.findLast(row=>row.expect);
   if(planned){const block=claim!==false?plannedBlock(config,guard.state):null;if(block)checks.push({type:'planned_cases',passed:false,path:block.kind==='planned_cases'?plannedPathLabel(block.missing):block.kind==='own_expect_failed'?'自分の Expect':'出力を比べる case',error:plannedBlockText(block)});}
   else if(claim!==false&&lastExpect&&lastExpect.exitCode!==0&&lastExpect!==lastRun)checks.push({type:'expect_after_edit',passed:false,path:String(lastExpect.command).slice(0,120),error:'最新の照合（Expect）が合っていません（その後のコマンドは照合ではありません）。直した後は同じ Expect をやり直して、合うことを確かめてから finish します。依頼を満たさない点として報告するなら achieved=false で終えます。'});
   if(config.requireCommand)checks.push(unmet({type:'command_was_executed',passed:!!lastRun,path:'command'},'この担当はコマンドの実行が必要ですが、まだ実行していません。成功条件を確かめるコマンドを1回実行すると満たせます。'));
   if(config.requireCommand||lastRun)checks.push(unmet({type:'command_after_last_edit',passed:!!lastRun&&(state.lastCommandStep||0)>=(state.lastWriteStep||0),path:'command'},`最後の編集（step ${state.lastWriteStep||0}）の後に実行したコマンドがありません（最後のコマンドは step ${state.lastCommandStep||0}）。編集の後に確かめるコマンドを実行すると満たせます。`));
   if(config.requireWorkEvidence)checks.push(unmet({type:'work_was_observed',passed:state.observations.some(row=>!row.result?.error&&!row.result?.reused),path:'delegated task'},'成功したツールの結果がまだありません。担当の作業をツールで行うと満たせます。'));
   checks.push(...await checkWrittenFiles({files:proof.writtenFiles,config,workspace,root:rootPath,signal}));
   if(restricted&&state.lastDelegation&&!state.lastDelegation.achieved)checks.push({type:'delegated_work_completed',path:'8Bの未達作業',passed:false});
   if(state.delegationResume)checks.push({type:'delegation_plan_complete',path:pendingDelegation(state.delegationResume).remaining.map(task=>task.id+' '+task.title).join('、'),passed:false});
   // C (COLLAB 11-04 21:35): the direct child's own checks (declared files exist, the disk totals, a verified copy); the planner's: a failed attempt blocks achieved=true until a delegation succeeded
   if(config.directChild&&claim!==false)checks.push(...directFinishChecks({child:config.directChild,state,size:await workspaceSize(rootPath()),existing:new Set(await workspacePaths(rootPath()))}));
   checks.push(...directHandoffCheck(state,claim));
   return {checks,proof,lastRun,planned,plannedFailing,lastExpect};};
  // v63.6 (Windows 09:40 (2)): the 27B's cases as CheckCases runs them (the build first), for the tool and for the harness's own rerun before an
  // (iv) judgement after a Run changed the sources; the same code as the tool had (cases: the rows run, or null when the build failed)
  const runPlannedCases=async(operationSignal,index,quiet=false)=>{const step={};let output;const started=new Date().toISOString();let build=null;const live=patch=>quiet?undefined:onActivity({step:index,...patch},{transient:true});
   // v63.9 (COLLAB 11-03 12:15 (2)): a build taken out for its own line (below) is not run again in this task
   if(config.casesBuild&&!state.casesBuildDropped){let out;try{out=await workspace.run(rootPath(),config.casesBuild,'.',operationSignal,live);}catch(e){if(signal?.aborted)throw e;out={exitCode:typeof e?.toolResult?.exitCode==='number'?e.toolResult.exitCode:-1,stdout:e?.toolResult?.stdout,stderr:e?.message};}
    state.commandCount++;build={command:config.casesBuild,exitCode:out.exitCode,stdout:String(out.stdout||'').slice(0,1200),stderr:String(out.stderr||'').slice(0,600)};}
   // v63.9: a build that failed on its own line (no input files, no such command or option, a missing -l library) is the 27B's mistake: taken out,
   // recorded (trace task:build_dropped, state.casesBuildDropped), and the cases run now without it
   const lineFault=build&&build.exitCode!==0?buildLineFault(build):null;
   if(lineFault){state.casesBuildDropped={command:build.command,reason:lineFault,exitCode:build.exitCode,stderr:build.stderr.slice(0,300),step:index};await log({stage:'task:build_dropped',...state.casesBuildDropped});await config.onBuildDropped?.(state.casesBuildDropped);build=null;}
   if(build&&build.exitCode!==0)output={error:plannedText.buildFailed(build.command,build.exitCode),code:'BUILD_FAILED',executed:true,build,stdout:build.stdout,stderr:build.stderr};
   else{step.cases=plannedRows(config.cases);output=await runExpect({cases:step.cases,planned:true,wrap:bashWithStdin,signal:operationSignal,run:command=>workspace.run(rootPath(),command,'.',operationSignal,live),restoreRun:command=>workspace.run(rootPath(),command,'.',AbortSignal.timeout(15000))});state.commandCount+=(output.cases||[]).filter(row=>row.ran).length;if(build)output.build={command:build.command,exitCode:0};
    // v63.6-3 (COLLAB 10-31 08:55): a failed T1 shows the source lines its stack frames point at (the 8B read the program and the test in turn)
    for(const row of output.cases||[])if(row.requestTest&&row.ran&&!row.pass&&row.failedTests)row.failedTests=await withSourceLines(row.failedTests,async path=>(await workspace.read(rootPath(),path)).content);
    if(lineFault){output.buildDropped={command:state.casesBuildDropped.command,reason:lineFault};output.note=[output.note,plannedText.buildDropped(state.casesBuildDropped.command,lineFault)].filter(Boolean).join(' ');}}
   output.startedAt=started;output.finishedAt=new Date().toISOString();return {output,cases:step.cases??null};};
  // v63.6-1 / Windows 09:40 (1): after a case_wrong verdict (the harness's automatic judgement or the 8B's own Task.DisputeCase), one call:
  // which other 27B cases failing in the newest CheckCases, not judged yet, have the same flaw; the replacements (only what the case expects
  // changes; lint) are rows batch:true, via the judged case, after:'auto'|'dispute'. Returns the ids replaced.
  // v63.8-3(ii) carryOwn (COLLAB 11-01 04:37): the cases the 27B replaced earlier in this plan (config.carriedRows, planned.disputes or the driver's verify rows) count as judged here: no automatic judgement, no same-flaw
  // review of them, and (rows batch:true) no use of autoJudgeLimit. A tree or driver that passes no carriedRows runs as before.
  const carried=carryOwnRows(config.carriedRows);
  const sameFlawReview=async({id,original,fixedCase,reason,trigger,after,index})=>{
   const judgedIds=new Set([...(state.disputes||[]).filter(d=>!(d.batch&&d.verdict==='kept')),...carried].map(d=>d.case)),last=guard.state.plannedLast||{};
   const others=config.cases.filter(item=>!item.requestTest&&item.id!==id&&!judgedIds.has(item.id)&&last[item.id]?.ran&&!last[item.id].pass&&!last[item.id].restoreFailed).map(item=>({case:item,actual:last[item.id]}));
   // v63.8-3(ii) sfGate (COLLAB 11-01 04:37): the call is made only when the judged fix, applied to another failing case, makes that case equal its actual output (editTransfer); an edit it cannot read calls as before
   const transfer=others.length&&typeof config.reviewSameFlaw==='function'?editTransfer({original,fixedCase,others}):null;
   if(transfer&&!transfer.call)await log({stage:'task:same_flaw_skipped',step:index,via:id,after,...(trigger?{trigger}:{}),reason:transfer.reason,others:others.map(o=>o.case.id),removed:transfer.removed});
   // v63.8-fix (COLLAB 11-01, review-P5 m7): a call the gate lets through leaves a row too (reason, removed runs, transfers), so the A/B analysis sees why it was made
   if(transfer?.call)await log({stage:'task:same_flaw_gate',step:index,via:id,after,...(trigger?{trigger}:{}),reason:transfer.reason,removed:transfer.removed,transfers:transfer.transfers});
   let same=[];if(!(transfer&&!transfer.call)&&others.length&&typeof config.reviewSameFlaw==='function'){try{same=await config.reviewSameFlaw({judged:{case:original,reason,fixedCase},others})||[];}catch(error){if(signal?.aborted)throw error;await log({stage:'task:same_flaw',step:index,via:id,error:String(error?.message||error).slice(0,300)});}}
   const fixed=[];state.disputes??=[];
   for(const item of same){const before=others.find(o=>o.case.id===item.id)?.case;if(!before)continue;
    const row={case:item.id,kind:'auto',auto:true,batch:true,via:id,after,...(trigger?{trigger}:{}),quote:'',explanation:'same flaw as '+id,verdict:item.verdict==='case_wrong'?'case_wrong':'kept',reason:String(item.reason||'').slice(0,300),step:index,original:before,...(item.fixedCase?{fixedCase:item.fixedCase}:{}),...(item.rejectedFix?{rejectedFix:item.rejectedFix}:{})};
    state.disputes.push(row);await config.onCaseJudged?.(row);await log({stage:'task:same_flaw',...row});
    if(row.verdict==='case_wrong'){config.cases=config.cases.map(c=>c.id===item.id?item.fixedCase:c);guard.caseReplaced(item.id);fixed.push(item.id);}}
   if(fixed.length&&config.delegatedContext?.task)config.delegatedContext.task.cases=casesIndex(config.cases);
   if(fixed.length)await save();return fixed;};
  // v63.8-fix (COLLAB 11-01, review-P4 m1): an abort in the rerun also drops the stall that caused the stop, as the auto-judge abort handler does, so a resume without repairInstruction does not stop again at once
  const abortRerun=()=>{state.circuitBreaker=null;guard.state.noProgress={};};
  // v63.8-3(i) (COLLAB 11-01 04:37, R4 with achieved): in front of the restore at a no_judgement stop whose evidence is stale (rerunAtStop: the program changed after the last CheckCases, or a replaced case has
  // no result yet) and whose program differs from the snapshot, the harness runs the 27B's cases once on the program as it is and folds the result into the guard as a CheckCases row (commands row,
  // plannedLast, passes, lastCommandStep); the existing rules decide after that. null: no rerun. An abort during the run leaves the program and the snapshot as they are (state saved, nothing restored)
  const stopRerun=async()=>{
   const delta=snapshotDelta(state.snapshot.files,await sourceFiles()),why=rerunAtStop({config,guardState:guard.state,differs:delta.differs,lastRow:guard.evidence().commands.findLast(row=>row.source==='planned'),aborted:!!signal?.aborted});
   if(!why.rerun)return null;
   let ran;try{ran=await runPlannedCases(signal,state.count,true);}catch(error){if(signal?.aborted){abortRerun();await save();throw error;}await log({stage:'task:rerun_cases',step:state.count,after:'stop',error:String(error?.message||error).slice(0,300)});return null;}
   if(signal?.aborted){abortRerun();await save();signal.throwIfAborted();}
   const {output}=ran;if(!guard.foldPlannedRun({tool:'workspace.check',cases:ran.cases??[]},output))return null;
   const rerun={after:'stop',reason:why.reason,pass:!!output.pass&&!output.code,failed:(output.cases||[]).filter(row=>!row.pass).map(row=>row.id),...(output.code?{code:output.code}:{})};
   if(rerun.pass)state.lastCommandStep=Math.max(state.lastCommandStep||0,state.count);
   await log({stage:'task:rerun_cases',step:state.count,...rerun});await save();return rerun;};
  // C (COLLAB 11-04 21:35; c-shortpath/design.md sections 1, 2, 4): Planner.DirectWork. The planner declares a very small job (kind, files, writeChars); the harness
  // checks the envelope (E1-E3, src/direct-path.mjs), makes the cases first for code (E4: planCases with directCasesInstruction; none = DIRECT_UNVERIFIABLE, nothing
  // written), then runs a bounded child on the worker verification path with the planner's own model (cases, CheckCases, finish checks, T1 protection as for an 8B
  // task; no askPlanner, no dispute, no user.ask). A passed finish ends the job (the planner's own finishChecks run once); anything else is a hand-off observation.
  // The child's result is saved in state.pending.directResult before the parent ends or hands off, so a restart does not re-enter a finished child.
  const directCases=async index=>{
   budget.used++;await onBudget(budget.used);await onStage('planner:cases');
   const topLevel=(await workspace.list(rootPath())).filter(file=>file.type==='file').map(file=>file.name);
   const workspaceFiles=await workspaceInputs({candidates:candidateNames({goal,topLevel}),read:readWorkspaceFile}),existing=await workspacePaths(rootPath());
   let plan;try{plan=await planCases({model,goal,workspaceFiles,existing,reasoningBudgetTokens:config.casePlanReasoningBudget,signal,log,instruction:directCasesInstruction});}
   catch(error){if(signal?.aborted)throw error;plan={cases:[],dropped:[],casesMissing:'error: '+String(error?.message).slice(0,200),attempts:0};}
   plan=withRequestTest(plan,{goal,existing});
   const testFiles=plan.requestTest?.added?await testFileSnapshot(plan.requestTest.testFiles,async path=>(await workspace.read(rootPath(),path)).content):undefined;
   await appendFile(join(dir,'cases.jsonl'),JSON.stringify({step:index,taskId:'direct',time:new Date().toISOString(),...plan,workspaceFiles})+'\n',{mode:0o600});
   await onActivity({step:index,plannedCases:{taskId:'direct',count:plan.cases.length,...(plan.casesMissing?{missing:plan.casesMissing}:{}),...(plan.requestTest?{requestTest:plan.requestTest}:{})}});
   return {...plan,testFiles};};
  // the finish of a direct child whose only unmet checks are stale passes: the harness runs the cases once more (the stopRerun template), then the checks decide
  const directRerun=async index=>{
   if(!plannedMode(config)||state.directRerun)return;
   const unmet=(await finishChecks(true)).checks.filter(check=>!check.passed);
   if(!unmet.length||!unmet.every(check=>['planned_cases','command_exit','command_after_last_edit'].includes(check.type)))return;
   const why=rerunAtStop({config,guardState:guard.state,differs:true,lastRow:guard.evidence().commands.findLast(row=>row.source==='planned'),aborted:!!signal?.aborted});if(!why.rerun)return;
   state.directRerun=true;let ran;try{ran=await runPlannedCases(signal,index,true);}catch(error){if(signal?.aborted)throw error;await log({stage:'task:rerun_cases',step:index,after:'finish',error:String(error?.message||error).slice(0,300)});return;}
   const {output}=ran;if(!guard.foldPlannedRun({tool:'workspace.check',cases:ran.cases??[]},output))return;
   const rerun={after:'finish',reason:why.reason,pass:!!output.pass&&!output.code,failed:(output.cases||[]).filter(row=>!row.pass).map(row=>row.id),...(output.code?{code:output.code}:{})};
   if(rerun.pass)state.lastCommandStep=Math.max(state.lastCommandStep||0,index);
   await log({stage:'task:rerun_cases',step:index,...rerun});await save();};
  const runDirect=async(step,index)=>{
   const limits=directLimitsOf(config),capabilities=config.desktopBroker?.capabilities(config.desktopSession)||[],now=config.directNow??Date.now;
   let plan=state.pending.directPlan,result=state.pending.directResult,entryDigest;
   if(!plan&&!result){
    await onStage('direct:declared');
    if(!directBranch({config,restricted,state}))return {error:'Planner.DirectWork は今は使えません（委譲・tiny・以前の直接作業の後、または申告を 2 回断られた後です）。何も実行していません',executed:false,policyDenied:true};
    const refuse=async(refusal,close=false)=>{state.directRefused=(state.directRefused||0)+1;if(close)state.directClosed=true;await onStage('direct:refused');await save();return refusal;};
    const entry=directEntry({step,limits,normalize:workspacePath,capabilities});if(entry.refusal)return refuse(entry.refusal);
    const decl=entry.decl,started=now();let cases=[],build,testFiles;
    if(directWrites(decl.kind)){
     const entrySize=await workspaceSize(rootPath());const large=directWorkspaceRefusal(entrySize,limits);if(large)return refuse(large);entryDigest=Object.fromEntries(entrySize.digest);
     await onStage('direct:cases');const made=await directCases(index);cases=made.cases;build=made.build;testFiles=made.testFiles;
     if(!cases.length)return refuse(directResult('DIRECT_UNVERIFIABLE',directRules.D3,'依頼から出力を比べる case を作れませんでした（'+(made.casesMissing??'no_output_case')+'）'),true);}
    plan=state.pending.directPlan={decl,limits,cases,build,testFiles,entry:entryDigest,preMs:Math.max(0,now()-started)};
    state.direct={status:'running',kind:decl.kind,files:decl.files,startedAt:new Date().toISOString(),preMs:plan.preMs};await save();
   }
   const child={entry:plan.entry,kind:plan.decl.kind,files:plan.decl.files,limits:plan.limits,tools:directChildTools(plan.decl.kind),preMs:plan.preMs,whySmall:plan.decl.whySmall,writeChars:plan.decl.writeChars};
   if(!result){
    // the GUI shows the session as one 8B task row (COLLAB 11-04 21:35); the child's activity rows are its worker activity
    const taskRow={...workerAssignment({title:directTitle,role:'direct',instruction:child.whySmall||'',acceptance:'申告した枠の中で終える'},{name:'Qwen27'},'none'),index:1,title:directTitle,status:'running'},rows=[];
    await onActivity({step:index,workerModel:'Qwen27',workerTasks:[{...taskRow}]});
    const cap=(child.limits.kinds[child.kind].seconds+child.limits.abortGraceSeconds)*1000,childSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(cap)]):AbortSignal.timeout(cap);
    const childConfig={...config,modelRole:'worker',directChild:child,cases:plan.cases,casesBuild:plan.cases.length?plan.build:undefined,requestTestFiles:plan.cases.length?plan.testFiles:undefined,checks:[],checkTarget:undefined,requireCommand:directWrites(child.kind),requireWorkEvidence:true,workerMaxSteps:0,
     previousWork:undefined,conversationContext:[],chatTitle:undefined,agentBudget:budget,askPlanner:undefined,plannerAdvisorModel:undefined,judgeCase:undefined,reviewSameFlaw:undefined,carriedRows:undefined,plannedPass:undefined,onBuildDropped:undefined,onCaseJudged:undefined,delegatedContext:undefined,repairInstruction:undefined,localEnvironment,resumeState:config.resumeState,userAnswers:config.userAnswers};
    const delegated=await runAgent({goal:directGoal({goal,child,cases:plan.cases}),config:childConfig,dir:join(dir,'direct-'+index),model,signal:childSignal,workspace,onQuestion,onBudget,
     onStage:stage=>onStage('direct:'+stage),
     onActivity:async(entry,options={})=>{const item={...entry,taskIndex:0,taskTitle:directTitle,workerRole:'direct',workerAdapter:'none',workerModel:'Qwen27'},at=rows.findIndex(row=>row.step===item.step);if(at<0)rows.push(item);else rows[at]={...rows[at],...item};
      return onActivity({step:index,workerModel:'Qwen27',workerActivity:rows.map(row=>({...row})),workerTasks:[{...taskRow}]},options);}});
    signal?.throwIfAborted();
    result=state.pending.directResult={achieved:!!delegated.achieved,stopReason:delegated.stopReason,answer:String(delegated.review?.final_answer??''),evidence:delegated.executionEvidence,commands:delegated.commandsExecuted||0,summary:delegated.direct??null};
    state.commandCount+=result.commands;(state.delegatedRuns??={})['direct:'+index]=result.evidence;await save();
    await onActivity({step:index,workerTasks:[{...taskRow,status:result.achieved?'completed':'failed',answer:result.answer}]});
   }
   const summary=result.summary??directSummary({child,state:{},guardState:{},cases:plan.cases});let failedChecks=[];
   if(result.achieved&&result.stopReason==='achieved'){
    const {checks}=await finishChecks(true);failedChecks=checks.filter(check=>!check.passed);
    if(!failedChecks.length){state.direct={...state.direct,status:'done'};directEnd={answer:result.answer.trim()+'\n\n'+directAnswerBlock({child,summary}),checks};await onStage('direct:done');await save();return {achieved:true,direct:{ops:summary.ops,seconds:Math.round(summary.usedMs/1000)},message:'直接作業で達成しました'};}
   }
   state.direct={...state.direct,status:'handoff',limit:summary.limit??null};await save();await onStage('direct:handoff');
   return directHandoff({summary,written:Object.entries(summary.written??{}).slice(0,4).map(([path,row])=>({path,...row})),failedChecks,stopReason:result.stopReason,limits:child.limits});};
  while(!finished){
   // C: the direct child's seconds are the summed seconds of its steps kept in state (a restart does not count the time it was down); the first step starts from the seconds planCases took
   if(config.directChild){const at=(config.directNow??Date.now)();state.directUsedMs??=config.directChild.preMs||0;if(directTick!==null)state.directUsedMs+=Math.max(0,at-directTick);directTick=at;}
   signal?.throwIfAborted();if(!state.pending&&config.workerMaxSteps>0&&state.count>=config.workerMaxSteps){answer='委譲の確認区切りに達したため、途中結果を計画担当へ返します。'+JSON.stringify(guard.evidence());stopReason='handoff';break;}let step=state.pending?.action;
   if(!step){
    await onStage('agent:'+String(state.count+1));
    // A refused resume stays refused until something new exists (resume-ledger.mjs); after the third refusal in a job delegation closes too.
    const delegationClosed=liftResumeBlocks(state,resumeNews(guard.state,state,config));
    const capabilities=config.desktopBroker?.capabilities(config.desktopSession)||[];
    const pcControlMode=config.workMode==='pc_control'&&config.modelRole!=='worker';
    const penaltyThreshold=penaltyAt;
    const penalty=budget.used+1>=penaltyThreshold;
    const rawBaseTools=tools.filter(tool=>tool==='worker.delegate'?workerEnabled&&!delegationClosed:tool==='worker.resume'?workerEnabled&&!!state.delegationResume&&!state.resumeBlocked&&!delegationClosed:tool==='planner.results'?config.modelRole!=='worker'&&!!state.plannerDelegation:tool==='planner.ask'?!!askPlanner&&config.modelRole==='worker':tool==='planner.exception'?restricted&&!(directConfigured(config,restricted)&&(state.exceptionRefused||0)>=3):tool==='text.classify'?!!config.textClassifier?.enabled:tool==='workspace.ocr'?config.ocr?.enabled!==false:tool==='workspace.view_image'?config.modelRole!=='worker':tool==='workspace.storage'?workspace.nvmeEnabled:tool==='workspace.check'||tool==='task.dispute'?plannedMode(config)&&(tool!=='task.dispute'||(state.disputeRefusals||0)<3):tool==='workspace.fetch'||tool==='local.fetch'?capabilities.includes(tool)&&fetchTowardTarget(tool,config.checkTarget??config.delegatedContext?.task?.target):tool.startsWith('desktop.')||tool.startsWith('local.')?capabilities.includes(tool):true);
    if(config.workMode==='pc_control')for(const tool of pcControlTools)if(capabilities.includes(tool)||(tool==='desktop.zoom'&&capabilities.some(t=>t.startsWith('desktop.'))))rawBaseTools.push(tool);
    const baseTools=filterToolsForWorkMode(config.workMode,rawBaseTools);
    let available=baseTools.filter(tool=>!restricted||!directTool(tool)||state.plannerGrant?.tool===tool||(tool==='workspace.ocr'&&(attachmentMeta.length||pastAttachmentMeta.length)));
    // C (COLLAB 11-04 21:35): the direct child sees its kind's tools and Task.Finish only (no user.ask, planner.ask, task.dispute, desktop, PC authoring); at a limit only Task.Finish.
    // The planner is offered Planner.DirectWork after the filter above (a name inside `tools` would fall into the final `true` of the chain and reach 8B workers); directBranch is per call, the system text is not.
    if(config.directChild){available=directAvailable(available,config.directChild,state);if(!state.directLimitSeen&&directStop({child:config.directChild,state})){state.directLimitSeen=true;await onStage('limit');}}
    else if(directBranch({config,restricted,state}))available=config.directPath.forced===true?['planner.direct','finish']:[...available,'planner.direct'];
    if(localEnvironment?.connected&&state.localInfoEpoch===guard.state.epoch)available=available.filter(tool=>tool!=='local.info');
    if(pcControlMode&&cachedPcGuide===undefined){const wTitle=config.desktopBroker?.windowTitle?.(config.desktopSession)||'';cachedPcGuide=await loadPcGuide({windowTitle:wTitle,goal,workDir:rootPath()});}
    const lastObs=state.observations.at(-1);
    const sustainNote=state.pcSustainActive?` 現在継続入力中（keys=${Array.isArray(state.pcSustainInfo?.keys)?state.pcSustainInfo.keys.join('+'):''}, mode=${state.pcSustainInfo?.mode||'hold'}${Number.isFinite(state.pcSustainInfo?.remainingMs)?`, 残り約${Math.max(0,Math.round(state.pcSustainInfo.remainingMs))}ms`:''}）です。向き変更（Desktop.Drag）・維持/切替（Desktop.Sustain）・停止（Desktop.Release）を選べます。`:'';
    const isMoveOrInputTool=['desktop.hold_key','desktop.sustain','desktop.drag','desktop.sequence','desktop.key'].includes(lastObs?.tool);
    const stuckNote=pcControlMode&&isMoveOrInputTool&&!lastObs?.result?.error&&(lastObs?.result?.screenChanged===false||(typeof lastObs?.result?.motionScore==='number'&&lastObs.result.motionScore<0.015))?' 移動・操作前後で画面変化が極小: 壁や障害物に引っかかっている可能性が高いため、視点を変えるか左右移動(A/D)等で回避してください。':'';
    const basePcNext=lastObs?.result?.code==='UIPI_ELEVATED_TARGET'?'対象ウィンドウが高権限のため非管理者からは直接入力できません（UIPI制限）。同じキー/クリックを再試行せず、Desktop.Screenshot / Desktop.Video の画面から現在地と次にユーザーが押すべき操作を読み取り、User.Ask または Task.Finish で具体的に案内してください':lastObs?.result?.error?`直前のエラー（${String(lastObs.result.error).slice(0,120)}）を確認し、同じ失敗を繰り返さず別の方法・引数・または User.Ask を選んでください`:lastObs?.tool==='desktop.zoom'?'拡大画像とOCR結果（ocrText）をこのターンに添付済みです。読み取った内容をもとに次の操作・User.Ask・Task.Finish を選んでください':lastObs?.result?.videoAttachedForNextStep?'直前操作の動画（動き・視点/位置変化・UI開閉）と最新静止画（+screenOcr座標）をこのターンに添付済みです。結果を確認して次の操作を選んでください':(['desktop.hold_key','desktop.drag','desktop.sequence'].includes(lastObs?.tool)&&lastObs?.result?.framesCaptured>=2?'直前操作の前後比較静止画2枚（移動・視点変化・UI変化）と screenOcr 座標をこのターンに添付済みです。結果を確認して次の操作を選んでください':(lastObs?.tool==='desktop.screenshot'||lastObs?.result?.capturedForNextStep?'最新スクリーンショット画像と screenOcr 座標を添付済みです。操作ツール・Desktop.Zoom・User.Ask・Task.Finish のいずれかを選んでください':'結果を確認して次のツールを選びます'));
    const pcNext=pcControlMode?(lastObs?.result?.code==='UIPI_ELEVATED_TARGET'?basePcNext:basePcNext+sustainNote+stuckNote):'結果を確認して次のツールを選びます';
    const nextDecisionText=state.answeredQuestions?.length?(pcControlMode?'ユーザーからの回答を受領しました。まだ必要なPC操作や画面確認（Desktop.Screenshot等）が残っていれば続行し、すべての依頼内容が完了した時だけTask.Finishを呼んでください。':'質問への回答は受領済みです。追加の不明点がなければtool=finish、answerに最終回答を記入します。'):(pcControlMode&&budget.used+1>=40?`${pcNext}（手数が増えています。同じ経路で進めない場合はマップ移動・Desktop.Drag 視点変更・または User.Ask で確認してください）`:pcNext);
    const pcControlSession=pcControlMode?{desktopEnabled:capabilities.some(tool=>tool.startsWith('desktop.')),...(cachedPcGuide?{pcGuide:cachedPcGuide.text}:{}),...(config.previousWork?.goal?{previousGoal:config.previousWork.goal}:{}),...(config.previousWork?.answer?{previousAnswer:config.previousWork.answer}:{}),...(config.conversationContext?.length?{conversation:config.conversationContext}:{}),goal}:null;
    const pcObservations=pcControlMode?state.observations.slice(-2).map(({step:_s,...row})=>row):null;
    const input=pcControlMode?{...(state.title?{title:state.title}:{}),goal,...(pcObservations.length?{observations:pcObservations}:{}),...(state.answeredQuestions?.length?{answeredQuestions:state.answeredQuestions}:{}),...(config.interruptions?.length?{interruptions:config.interruptions.map(row=>({text:row.text,createdAt:row.createdAt})),interruptionInstruction:'追加指示がある場合は最も新しい指示を優先し、実行済みの作業・ログを確認して再計画してください。'}:{}),nextDecision:nextDecisionText,...(state.circuitBreaker?{circuitBreaker:state.circuitBreaker}:{}),...(penalty?{efficiency:{threshold:penaltyThreshold,penalty:-(budget.used+1-(penaltyThreshold-1)),continuationReasonRequired:true}}:{})}:{title:state.title,...(config.clock!==false?{clock:getHarnessClock(),clockInstruction:clockInstructions,...(available.includes('web.search')?{webSearchGuidance:webSearchInstructions}:{})}:{}),workspace:'/workspace',files:await workspace.list(rootPath()),textClassificationEnabled:!!config.textClassifier?.enabled,workerEnabled,desktopEnabled:capabilities.some(tool=>tool.startsWith('desktop.')),localTools:capabilities.filter(tool=>tool.startsWith('local.')),...(cachedPcGuide?{pcGuide:cachedPcGuide.text}:{}),previousGoal:config.previousWork?.goal,previousAnswer:config.previousWork?.answer,conversation:config.conversationContext||[],observations:state.observations.slice(-5),answeredQuestions:state.answeredQuestions||[],interruptions:(config.interruptions||[]).map(row=>({text:row.text,createdAt:row.createdAt})),interruptionInstruction:'追加指示がある場合は最も新しい指示を優先し、実行済みの作業・ログを確認して再計画してください。',nextDecision:nextDecisionText,executionEvidence:compactEvidence(guard.evidence()),circuitBreaker:state.circuitBreaker,delegationProgress:config.workerMaxSteps>0?{used:state.count,checkpointAt:config.workerMaxSteps}:undefined,step:budget.used+1,efficiency:{threshold:penaltyThreshold,penalty:penalty?-(budget.used+1-(penaltyThreshold-1)):0,continuationReasonRequired:penalty},goal};
    if(!pcControlMode){
     // v58: where workspace commands run (the Linux image) for both models; only when the image is ready, and not in the advisor's text
     {const image=await workspace.imageInfo?.();if(image)input.workspaceImage=imageFacts(image);}
     if(workerEnabled)input.workerComposition={models:[{model:config.modelProfiles.worker.model,name:config.modelProfiles.worker.name,contextWindow:config.modelProfiles.worker.contextWindow}],defaultMaxTokens:config.modelProfiles.worker.maxTokens,fields:["name","model","adapters","contextWindow","maxTokens","temperature"],logicalWorkersShareLoadedModel:true,roleNamesAreFree:true};
     if(workerEnabled)input.workerNaming={field:'tasks[].assignee',optional:true,instruction:'各タスクの8B履歴は独立です。必要なら担当ごとに人名などの短い表示名を付けてください。roleはcoder/tester/reviewer等の実際の役割のままにし、表示名でLoRA選択を変えません。同じ名前を再利用しても別タスクの会話は共有しません。'};
     if(state.delegationResume)input.pendingDelegation=pendingDelegation(state.delegationResume);
     if(state.delegationResume&&(state.resumeBlocked||delegationClosed))input.pendingDelegation={...input.pendingDelegation,resumeBlocked:true,instruction:'同じ失敗のままの再開は止めました（RESUME_STALLED）。担当の回答と失敗条件を読み、'+(delegationClosed?'':'worker.delegateで原因に対処する計画を作り直す、')+(restricted?'planner.exceptionで直接1操作する、':'')+'user.askで確認する、finish(achieved=false)で未達と理由を報告する、のどれかを選びます。'};
     input.decomposition={required:structured,implementationComponents:structured?'at least two distinct responsibilities, each with its own implementation task':undefined,verification:'after all implementations',review:'after integrated verification'};
     if(config.delegatedContext)input.delegatedContext=config.delegatedContext;
     if(workerEnabled){const profile=config.modelProfiles.worker;if((profile.roleAdapters||profile.phaseAdapters||Object.keys(profile.adapters||{}).length)&&loadedWorkerAdapters===undefined){try{loadedWorkerAdapters=await model.forConfig({...config,...profile,lora:[]}).loraAdapters();}catch{loadedWorkerAdapters=[];}}input.workerAdapters={defaultAdapter:config.workerAdapter??profile.defaultAdapter??'none',roleAdapters:profile.roleAdapters??{},phaseAdapters:profile.phaseAdapters??{},available:adapterProfiles(profile,loadedWorkerAdapters||[]).adapters};}
     if(workerEnabled)input.workerRuntime=workerRuntimeFacts(config.modelProfiles.worker,config.workerAdapter??config.modelProfiles.worker.defaultAdapter??'none',loadedWorkerAdapters||[]);
     input.localEnvironment=localEnvironment?{...localEnvironment,connected:!!localEnvironment.connected&&capabilities.some(tool=>tool.startsWith('local.'))}:{connected:false,kind:'user-pc',reason:'この依頼ではPC接続情報がありません'};
     input.harness={conversationHistory:true,checkpoints:true,structuredCommandLogs:true,commandExitChecked:true,workerCanAskPlanner:restricted||!!askPlanner,workerExecution:'sequential tasks with implementation/test/self-review loop',plannerCanAskPlanner:false};
     input.harness.efficiencyPolicy={startsAt:penaltyThreshold,hardStepLimit:null,action:`効率化の通知と継続理由の記録。${penaltyThreshold}手で停止しません。`};
     if(config.modelRole==='worker'&&state.answeredQuestions?.length)input.nextDecision='回答を使って実装・実行検証・セルフレビューを続け、成功条件を確認してからfinishしてください。';
     if(config.modelRole==='worker'&&config.delegatedContext){const checked=await acceptanceChecks();input.completionReadiness=workerCompletion(config,checked,guard.evidence(),state);if(input.completionReadiness.ready){input.nextDecision='機械的な条件と実行証拠は確認済みです。instructionとacceptanceの未実行項目が残っていればそこだけ処理し、残りや具体的不具合がなければ今はtool=finishで担当結果を返します。後続担当の作業を始めたり、同じ確認を再実行したりしません。';available=['finish',...available.filter(tool=>tool!=='finish')];}}
     input.rolePolicy={role:config.modelRole==='worker'?'worker':'planner',workerOnlyExecution:restricted,canAskPlanner:!!askPlanner&&config.modelRole==='worker',directGrant:state.plannerGrant??null};
     if(config.modelRole==='worker'&&state.taskCompletionApproved){const checked=await acceptanceChecks();const proof=guard.evidence(),command=proof.commands.at(-1);state.finishRequired=checked.every(check=>check.passed)&&(!config.requireCommand||!!command)&&(!command||commandExitOk(config,command)&&(state.lastCommandStep||0)>=(state.lastWriteStep||0))&&!(plannedMode(config)?plannedBlock(config,state.guard):newestExpectFailed(proof.commands));if(state.finishRequired){available=['finish'];input.nextDecision='27Bは実行証拠と担当の成功条件を照合し、この担当は完了したと確認しました。追加のツール操作は不要です。finishで実際の結果を簡潔に報告してください。';}}
     if(config.reasoningSupport!==false){
      if(config.modelRole==='worker')input.observations=compactObservations(input.observations);
      input.decisionSupport=decisionSupport({config,state,evidence:config.modelRole==='worker'?guard.evidence():evidence(),readiness:input.completionReadiness,localEnvironment:input.localEnvironment});
      if(config.modelRole!=='worker'){
       const includePlannerSupport=workerEnabled||!!state.plannerDelegation||!!state.delegationResume||config.plannerWorkPolicy!=='direct'||!!config.planMode;
       if(includePlannerSupport){
        input.plannerSupport=plannerSupport({config,state,input,evidence:evidence()});
        if(input.pendingDelegation?.resumeBlocked){input.plannerSupport.decision=input.pendingDelegation.instruction;if(input.decisionSupport)input.decisionSupport.nextDecision=input.pendingDelegation.instruction;}
        // v63.7 F4: the review waiting for a resume reported a defect - every resume text says the same thing instead (planner-support.mjs)
        else if(input.plannerSupport.reviewReported&&input.pendingDelegation){input.pendingDelegation={...input.pendingDelegation,instruction:input.plannerSupport.reviewReported};if(input.decisionSupport)input.decisionSupport.nextDecision=input.plannerSupport.reviewReported;}
       }
       input.executionEvidence=compactEvidence(evidence());
       input.observations=compactObservations(input.observations);
       const delegatedAt=input.observations.findLastIndex(row=>['worker.delegate','worker.resume'].includes(row.tool));
       if(state.plannerDelegation&&delegatedAt>=0){const row=input.observations[delegatedAt];if(row.result&&typeof row.result==='object'&&!String(row.result.code??'').startsWith('PLAN_'))input.observations[delegatedAt]={...row,result:{achieved:row.result.achieved,error:row.result.error,pendingDelegation:input.plannerSupport?.reviewReported&&row.result.pendingDelegation?input.pendingDelegation:row.result.pendingDelegation,...(row.result.planWarnings?{planWarnings:row.result.planWarnings}:{}),detailsInPlannerSupport:true}};}
      }
     }
    }
    if(attachmentMeta.length)input.attachments=attachmentMeta;
    const preOcrRows=config.modelRole!=='worker'?attachmentMeta.filter(item=>item.isImage).map(item=>state.attachmentOcr?.[item.path]).filter(Boolean):[];
    if(preOcrRows.length)input.attachmentOcr=preOcrRows;
    const preVisionRows=config.modelRole!=='worker'?attachmentMeta.filter(item=>item.isImage).map(item=>state.attachmentVision?.[item.path]).filter(Boolean):[];
    if(preVisionRows.length)input.attachmentVision=preVisionRows;
    if(pastAttachmentMeta.length)input.pastAttachments=pastAttachmentMeta;
    if(attachmentMeta.length||pastAttachmentMeta.length){
     const visionNote=preVisionRows.length?' 図形・記号・風景の視覚情報は attachmentVision（Florence-2+YOLOE+幾何解析）も併用してください。':'';
     const currentText=attachmentMeta.length?`今回の添付ファイルが ${attachmentMeta.length} 件あります（${attachmentMeta.map(a=>a.fullPath).join(', ')}）。通常のファイルと同様に workspace.read や WorkspaceFile.Ocr(path, pages)（画像は pages=""、PDF は pages="1-5" 等）、workspace.run（標準の python3 等。PIL/tesseract は未導入の場合あり）で検査・処理できます。画像は 27B Vision にも入力されますが、27B Vision は装飾文字・崩れた文字・細字を読み誤りやすいため、通常の印刷文字は attachmentOcr（事前 GLM-OCR 結果）または WorkspaceFile.Ocr(path, "") を基準にしてください。ただし立体筆文字・強い効果・傾いた文字・麻雀牌などで OCR 結果が不自然に文字化けしている時は OCR に盲従せず 27B Vision の画像本体・文脈と突合して確認し、読めない文字は推測で断定しないでください（8B ワーカーへ委譲する場合は /workspace/uploads/... のフルパスを instruction に明記し、文字読み取りは WorkspaceFile.Ocr を使用させてください）。${visionNote}`:'';
     const pastText=pastAttachmentMeta.length?`過去の会話で添付されたファイルが ${pastAttachmentMeta.length} 件あります（${pastAttachmentMeta.map(a=>`${a.fullPath}${a.isImage?'[画像]':''}`).join(', ')}）。過去の画像は自動的には視覚入力や事前 OCR に含まれません。視覚確認は WorkspaceFile.ViewImage(path)、文字読み取りには WorkspaceFile.Ocr(path, pages)（画像は pages=""、PDF は pages="1-5" 等）を使用してください。`:'';
     input.attachmentNotice=[currentText,pastText].filter(Boolean).join('\n');
    }
    // C: directPath goes after every existing key (no prefix moves) and only while the branch is offered; the child's system text and the harness-written keys of its input are scrubbed of the 8B-only advice (Task.DisputeCase, 「同じ8B」); never the goal or tool results (C review F1)
    if(available.includes('planner.direct'))input.directPath=directPathInput(directLimitsOf(config));
    if(config.directChild){const scrubbed=scrubHarness(input);for(const key of Object.keys(input))input[key]=scrubbed[key];}
    let requestMaxTokens=config.maxTokens;
    const viewedImages=[];
    if(config.modelRole!=='worker'&&Array.isArray(state.viewedImagePaths)&&state.viewedImagePaths.length){
     for(const vPath of state.viewedImagePaths){
      let img=viewedImageCache.get(vPath);
      if(!img){try{const reloaded=await loadWorkspaceImage({root:rootPath(),path:workspacePath(vPath),signal});img=reloaded.image;viewedImageCache.set(reloaded.output.path,img);}catch{}}
      if(img)viewedImages.push(img);
     }
    }
    const mergedStepImages=[];
    const seenImageKeys=new Set();
    for(const img of [...viewedImages,...visionImages]){
     const key=img.path||`${img.mime}:${String(img.base64||'').slice(0,32)}`;
     if(seenImageKeys.has(key))continue;
     seenImageKeys.add(key);
     mergedStepImages.push(img);
     if(mergedStepImages.length>=3)break;
    }
    const stepImages=config.modelRole!=='worker'?mergedStepImages:[];
    const stepVideos=[];
    if(config.modelRole!=='worker'&&state.pcActionVideoPath){
     let vid=pcVideoCache.get(state.pcActionVideoPath);
     if(!vid){try{const vBuf=await readFile(await checkedPath(rootPath(),workspacePath(state.pcActionVideoPath)));vid={path:state.pcActionVideoPath,mime:'video/mp4',base64:vBuf.toString('base64')};pcVideoCache.set(state.pcActionVideoPath,vid);}catch{}}
     if(vid)stepVideos.push(vid);
    }
    const visionOverhead=(stepImages.length&&config.contextWindow>=4096?Math.min(stepImages.length*1152,Math.floor(config.contextWindow*0.25)):0)+(stepVideos.length&&config.contextWindow>=4096?Math.min(stepVideos.length*1400,Math.floor(config.contextWindow*0.25)):0);
    // 8B: the cards and recipes for exactly the tools this call offers (native tools carry the cards as descriptions, so only the recipes are added).
    const system=config.modelRole==='worker'?(text=>config.directChild?scrubForDirect(text):text)(instructions+'\n'+workerToolGuide(available,{native:!!model.nativeTools?.()})):(pcControlMode?`${instructions}\n\n[SESSION_CONTEXT]\n${JSON.stringify(pcControlSession)}`:instructions);
    const reasoningFor=maxTok=>{
     const out={};
     if(config.reasoningEffort!=='none'){
      const configuredBudget=Number.isInteger(config.reasoningBudgetTokens)&&config.reasoningBudgetTokens>0?config.reasoningBudgetTokens:null;
      if((state.outputFailures||0)>0){
       out.reasoningEffort='low';
       if(configuredBudget!==null)out.reasoningBudgetTokens=Math.min(configuredBudget,256);
       else if(config.reasoningEffort)out.reasoningBudgetTokens=256;
      }else if(configuredBudget!==null){
       out.reasoningBudgetTokens=Math.min(configuredBudget,Math.max(256,Math.floor(maxTok*0.3)));
      }
     }
     return out;
    };
    const contextWindow=Number(config.contextWindow)||0;
    const stepSchema=schemaFor(available,penalty,structured);
    const userJsonInitial=JSON.stringify(input);
    const heuristicTokens=pcControlMode?Math.ceil((system.length+userJsonInitial.length)*0.9)+Math.ceil(JSON.stringify(stepSchema).length*0.35)+stepImages.length*1200+stepVideos.length*1500+requestMaxTokens:Infinity;
    const skipPcPreflight=pcControlMode&&contextWindow>0&&heuristicTokens<contextWindow*0.72;
    if(!skipPcPreflight&&typeof model.countPrompt==='function'){
     let trimLevel=0;
     // One trace row per request that needed compaction: the levels that changed the input, the token counts and which level removed each top-level field.
     const fit={levels:[],dropped:{}},fitLog=(outcome,size)=>fit.levels.length||fit.reserve||outcome!=='fit'?log({stage:'context:fit',step:state.count+1,outcome,firstTokens:fit.first,finalTokens:size,levels:fit.levels,maxTokens:requestMaxTokens,...(fit.reserve?{reserve:fit.reserve}:{}),dropped:fit.dropped}):undefined;
     for(;;){
      const countSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(config.timeoutMs||180000)]):AbortSignal.timeout(config.timeoutMs||180000);
      const userJson=JSON.stringify(input);
      const countEffort=reasoningFor(requestMaxTokens).reasoningEffort??config.reasoningEffort;
      const fallbackUser=stepImages.length||stepVideos.length?[{type:'text',text:userJson},...stepVideos.map(v=>({type:'video_url',video_url:{url:v.url||v.dataUrl||`data:${v.mime||'video/mp4'};base64,${v.base64}`}})),...stepImages.map(img=>({type:'image_url',image_url:{url:img.url||img.dataUrl||`data:${img.mime||'image/png'};base64,${img.base64}`}}))]:userJson;
      const size=await (model.countToolPrompt?model.countToolPrompt(system,userJson,stepSchema,countSignal,{images:stepImages,videos:stepVideos,...(countEffort!==undefined?{reasoningEffort:countEffort}:{})}):model.countPrompt([{role:'system',content:system},{role:'user',content:fallbackUser}],countSignal));
      const effectiveSize=size+visionOverhead;
      fit.first??=size;
      if(effectiveSize+requestMaxTokens+64<=config.contextWindow){await fitLog('fit',size);break;}
      let compacted=false;
      // C: before any level, the planner's directPath key (about 90 tokens) goes first; the card and the harness's refusals state the limits too
      if(input.directPath){delete input.directPath;fit.dropped.directPath=-1;input.contextCompacted=true;continue;}
      while(trimLevel<COMPACT_LEVELS){
       // Before the planner record is cut to its memo, give the input 2048 tokens of the output reserve (planner outputs above 6144 tokens: 7/745, all on uncompacted inputs).
       if(trimLevel===PLANNER_SUPPORT_LEVEL&&config.modelRole!=='worker'&&input.plannerSupport&&!input.plannerSupport.reduced&&!fit.reserve&&requestMaxTokens>PLANNER_RESERVE_TOKENS){requestMaxTokens=fit.reserve=PLANNER_RESERVE_TOKENS;compacted=true;break;}
       const level=trimLevel++,keys=Object.keys(input);if(compactAgentInput(input,level)){input.contextCompacted=true;compacted=true;fit.levels.push(level);for(const key of keys)if(!(key in input))fit.dropped[key]=level;break;}}
      if(compacted)continue;
      const reduced=adaptiveOutputTokens(config.contextWindow,effectiveSize,requestMaxTokens);
      if(reduced!==null){requestMaxTokens=reduced;input.contextCompacted=true;await fitLog('reduced_output',size);break;}
      await fitLog('unresolvable',size);
      throw Object.assign(Error(`この依頼の指示と必要な作業情報がモデルの文脈上限を超えています（入力${effectiveSize} / 上限${config.contextWindow}）。作業状態は保存済みです。依頼を短くするか、対象ファイルを絞って同じチャットで続けてください。`),{code:'CONTEXT_BUDGET_UNRESOLVABLE',promptTokens:effectiveSize,contextWindow:config.contextWindow});
     }
    }
    budget.used++;await onBudget(budget.used);
    // v63.7 F1/F2 (COLLAB 10-31 17:15): the 8B worker's stream stops when it keeps writing the same text; the one retry after such a stop
    // samples at max(the configured temperature, 0.3) (at 0.05 the same input tends to give the same loop again)
    const retryTemperature=state.repeatRetry?{temperature:Math.max(Number(model.config?.temperature??0.2)||0.2,0.3)}:{};
    const adaptiveReasoning=reasoningFor(requestMaxTokens);
    try{step=await model.chat(system,skipPcPreflight?userJsonInitial:JSON.stringify(input),stepSchema,{signal,log,stage:'agent:'+String(state.count+1),maxTokens:requestMaxTokens,...(pcControlMode&&config.reasoningEffort?{reasoningEffort:config.reasoningEffort}:{}),...adaptiveReasoning,...(skipPcPreflight?{skipPreflightCount:true}:{}),stopRepeating:config.modelRole==='worker'&&!config.directChild,...(stepImages.length?{images:stepImages}:{}),...(stepVideos.length?{videos:stepVideos}:{}),...retryTemperature,onPartial:async patch=>{if(patch.modelReasoning!==undefined)await onActivity({step:state.count+1,tool:'thinking',modelReasoning:patch.modelReasoning,reasoningCharacters:patch.reasoningCharacters,reasoningUpdatedAt:new Date().toISOString(),status:'running'},{transient:true});if(patch.thoughtSummary)await onActivity({step:state.count+1,tool:patch.tool||'thinking',thoughtSummary:patch.thoughtSummary,status:'running'},{transient:true});if(patch.answer!==undefined)await onAnswer(patch.answer);}});state.outputFailures=0;state.repeatRetry=false;}
    catch(error){
     // v63.7 F2: a repeating stop counts with the output-limit stops (at most 2 in a row); nothing ran; the 8B gets the start of what it thought
     if(error.code==='MODEL_OUTPUT_REPEATING'&&(state.outputFailures||0)<2){state.outputFailures=(state.outputFailures||0)+1;state.repeatRetry=true;const message=repeatingText(error.kept);
      state.observations.push({tool:'model.repeating',result:{error:message,code:'MODEL_OUTPUT_REPEATING',next:errorNext.MODEL_OUTPUT_REPEATING,executed:false,field:error.field,repeats:error.repeats}});await onActivity({step:++state.count,tool:'thinking',status:'failed',thoughtSummary:message,error:message});await save();continue;}
     if(error.code!=='MODEL_OUTPUT_TRUNCATED'||(state.outputFailures||0)>=2){budget.used=Math.max(state.initialStepCount,budget.used-1);await onBudget(budget.used);throw error;}state.outputFailures=(state.outputFailures||0)+1;const message=config.modelRole!=='worker'&&!restricted?`1回の出力上限${error.maxTokens}トークンに到達しました。未完成のJSONやコマンドは実行していません。思考（推論）を短く切り上げ、ファイル全文の書き直し（WorkspaceFile.Write）や長い python3 -c ワンライナーは避けて、WorkspaceFile.Replace で変更箇所だけ置換するか、小さな単位に分けて1操作ずつ返してください。`:`1回の出力上限${error.maxTokens}トークンに到達しました。未完成のJSONやコマンドは実行していません。今回の1操作を小さくしてください。27Bは設計の責務分割を維持し、各指示を具体的かつ短くします。8Bは複数ファイルを一度に出さず、必要なら分割して保存・検証します。`;if(config.directChild)state.directWasted=(state.directWasted||0)+1;state.observations.push({tool:'model.output_limit',result:{error:message,code:'MODEL_OUTPUT_TRUNCATED',next:errorNext.MODEL_OUTPUT_TRUNCATED,executed:false,maxTokens:error.maxTokens}});await onActivity({step:++state.count,tool:'thinking',status:'failed',thoughtSummary:message,error:message});await save();continue;}
    if(!tools.includes(step?.tool)&&!directTools.includes(step?.tool)&&!pcControlTools.includes(step?.tool))throw Error('Unknown agent tool');
    // v49.1: a JSON answer that does not fit the schema it was asked for means the server did not enforce the schema (llama.cpp
    // drops the constraint without an error: v50-grammar-finding.json). Recorded in the trace so it is noticed; the step goes on.
    if(!model.nativeTools?.()){const branch=schemaFor(available,penalty,structured).oneOf.find(row=>row.properties.tool.const===step.tool),problems=branch?schemaProblems(step,branch):[];if(problems.length)await log({stage:'schema:mismatch',step:state.count+1,tool:step.tool,problems});}
    if(penalty&&!step.reason?.trim())step.reason='継続理由が未記録（効率ペナルティ）。次の操作では進展と継続理由を明示してください。';
    if(!state.title&&chatTitle(step.title)){state.title=chatTitle(step.title);await onTitle(state.title);}
    state.pending={action:step,step:++state.count,globalStep:budget.used};queueSave();
   }
   const index=state.pending.step,globalStep=state.pending.globalStep;await onActivity({...actionActivity(index,step),globalStep,penalty:globalStep>=penaltyAt?-(globalStep-(penaltyAt-1)):0});
   if(step.tool==='finish'){
    if(!step.answer?.trim())throw Error('最終回答が空です');
    if(config.directChild&&step.achieved!==false)await directRerun(index);
    const {checks,proof,lastRun,planned,plannedFailing}=await finishChecks(step.achieved);
    state.verificationChecks=checks;achieved=step.achieved!==false&&checks.every(c=>c.passed);answer=step.answer;
    if(checks.some(c=>!c.passed))answer+='\n\n未達成の確認条件: '+checks.filter(c=>!c.passed).map(c=>c.path).join('、');
    // A rejected success claim is a tool result for this worker, not the end of
    // its assignment. Let the same worker repair the concrete failed checks.
    // COLLAB 10-30 22:25 C: finish(false) after a failed 27B check is the report the texts ask for; only when no fix was tried since the
    // failed CheckCases (no line-changing change, no DisputeCase) is it pushed back, once
    const plannedReport=planned&&step.achieved===false&&lastRun?.source==='planned'&&!!lastRun.expect;
    const plannedPushBack=plannedReport&&!guard.state.plannedFixTried&&!state.plannedPushedBack;if(plannedPushBack)state.plannedPushedBack=true;
    const actionableWorkerFailure=config.modelRole==='worker'&&!!(lastRun&&!commandExitOk(config,lastRun)&&(!plannedReport||plannedPushBack)||checks.some(check=>!check.passed&&['file_exists','file_contains'].includes(check.type)));
    const directRepair=config.modelRole!=='worker'&&!restricted&&!workerEnabled&&!achieved&&step.achieved!==false&&((state.lastWriteStep||0)>0||(proof.commands?.length||0)>0)&&checks.some(check=>!check.passed&&['command_exit','command_after_last_edit','file_exists','file_contains','file_absent'].includes(check.type));
    // Only harness path/validation errors failed (not a missing file): the worker cannot repair them, so the planner decides.
    const unverifiedNote=config.modelRole==='worker'?unverifiedFilesNote(checks):'';answer+=unverifiedNote;
    if((config.modelRole==='worker'&&!achieved&&!unverifiedNote&&(step.achieved!==false||actionableWorkerFailure))||directRepair){
     const failed=checks.filter(check=>!check.passed),key=JSON.stringify({failed:failed.map(({type,path})=>({type,path})),epoch:guard.state.epoch,commands:proof.commands.map(({command,exitCode})=>({command,exitCode}))});
     state.finishRepair=state.finishRepair?.key===key?{key,count:state.finishRepair.count+1}:{key,count:1};
     const output={error:config.modelRole!=='worker'?'完了判定は不合格です（未達成の確認条件があります）。failedChecks を確認して必要な検証コマンドの実行や修正を行い、条件を満たしてから再度 finish してください。':plannedPushBack?plannedText.tryFixFirst(plannedFailing):step.achieved===false?'担当が未達を報告しました。具体的なコマンド失敗または成果物不足があります。担当は終了していません。同じ8Bで修正・再検証してください。':'完了判定は不合格です。担当は終了していません。同じ8Bで未達条件を修正・再検証してください。',failedChecks:failed,lastCommand:lastRun?{command:lastRun.command,exitCode:lastRun.exitCode,stdout:lastRun.stdout,stderr:lastRun.stderr}:null,executed:false,...(config.modelRole==='worker'?{repairByWorker:true}:{repairRequired:true})};
     state.taskCompletionApproved=false;state.finishRequired=false;state.pending=null;
     await onActivity({step:index,...actionResult(output)});state.observations.push({tool:'finish',result:boundToolResult(output)});state.observations=state.observations.slice(-8);
     logAction({step:index,globalStep,input:step,output});queueSave();
     if(state.finishRepair.count<3)continue;
     answer+=config.modelRole!=='worker'?'\n同じ未達条件と実行証拠で3回連続して完了できなかったため、未達の結果として終了します。':'\n同じ未達条件と実行証拠で修正が3回進まなかったため、未達の結果を計画担当へ返します。';
    }
    finished=true;stopReason=achieved?'achieved':'not_achieved';await onActivity({step:index,...actionResult(achieved?{}:{error:'未達成の内容を含む最終回答を返しました'})});state.pending=null;queueSave();break;
   }
   let output,sourcesChanged=null,testsRestored=null,undeclaredNow=null;const commandStartedAt=new Date().toISOString();
   if(step.tool==='local.run'||step.tool==='local.expect')healLocalRunStep(step,guard.evidence(),localEnvironment);
   if(step.tool==='local.replace'||step.tool==='workspace.replace')healReplaceStep(step);
   const guarded=step.tool.startsWith('workspace.')||step.tool.startsWith('local.')||step.tool.startsWith('desktop.')||step.tool==='web.search';const decision=guarded?guard.inspect(step):null;if(decision?.duplicate){if(config.directChild)state.directWasted=(state.directWasted||0)+1;budget.used++;await onBudget(budget.used);await onActivity({step:index,duplicate:true,warning:decision.warning,penalty:-(Math.max(0,budget.used-(penaltyAt-1))+1)});}await onStage('tool:'+step.tool);
   try{
    const grant=restricted?state.plannerGrant:null;const ocrAttachmentAllowed=step.tool==='workspace.ocr'&&(attachmentMeta.length||pastAttachmentMeta.length);const refused=isFileEdit(step.tool)?escapeRunawayResult(step):step.tool==='local.run'?chainOperatorResult(step.command,localEnvironment)??encodingResult(step.command,localEnvironment):step.tool==='local.expect'?localExpectRefusal(step.cases,localEnvironment):step.tool==='workspace.run'?mingwStaticViolation(step.command):null;const refusedWrite=!refused&&!decision?.result&&(step.tool==='workspace.write'||step.tool==='local.write')?await shrinkingWrite(step):null;const denied=config.modelRole==='worker'&&state.finishRequired?'27Bがこの担当の完了を確認しました。追加操作せずfinishで結果を返してください':!refused&&restricted&&directTool(step.tool)&&!ocrAttachmentAllowed?consumeException(state,step):null;
    // C: L, before every operation of a direct child (src/direct-path.mjs directGate): a refusal executes nothing and counts as a wasted step; an operation that passes counts once (a replay after a restart is not counted twice)
    const directRefusal=config.directChild&&step.tool!=='finish'&&!state.pending.directCounted?directGate({child:config.directChild,state,step,normalize:workspacePath}):null;
    if(config.directChild&&step.tool!=='finish'&&!directRefusal&&!state.pending.directCounted){state.directOps=(state.directOps||0)+1;state.pending.directCounted=true;await save();}
    const directSeconds=config.directChild?directOperationSeconds(config.directChild,step.tool):null;
    const operationSignal=!denied&&grant?.purpose==='tiny'?(signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)):directSeconds?(signal?AbortSignal.any([signal,AbortSignal.timeout(directSeconds*1000)]):AbortSignal.timeout(directSeconds*1000)):signal;if(restricted&&directTool(step.tool)&&!ocrAttachmentAllowed)await save();
    if(denied)output={error:denied,executed:false,policyDenied:true};
    else if(directRefusal){output=directRefusal;state.directWasted=(state.directWasted||0)+1;}
    else if(step.tool==='planner.direct'){if(!restricted)throw Error('このモデルでは直接作業を要求できません');output=await runDirect(step,index);}
    else if(step.tool==='planner.results'){if(config.modelRole==='worker')throw Error('担当記録の参照は27B専用です');output=readPlannerResults(state.plannerDelegation,step.taskIds,step.startIndex);}
    else if(step.tool==='planner.exception'){if(!restricted)throw Error('このモデルでは27Bの例外を要求できません');const allowed=tools.filter(t=>!(t.startsWith('local.')||t==='workspace.fetch')||(config.desktopBroker?.capabilities(config.desktopSession)||[]).includes(t));output=grantException(state,step,allowed);await save();}
    else if(decision?.result)output=decision.result;
    // v63.7 F5: a worker's write on the other side of its task's target is refused before anything runs (reads and runs stay)
    else if(config.modelRole==='worker'&&targetSideRefusal(step.tool,config.delegatedContext?.task?.target))output=targetSideRefusal(step.tool,config.delegatedContext.task.target,{askPlanner:!!askPlanner,fetch:(config.desktopBroker?.capabilities(config.desktopSession)||[]).some(tool=>tool.endsWith('.fetch'))});
    // Refused before anything runs (and before a planner exception is consumed): runaway escaping, PowerShell 5.1 chain operators.
    else if(refused||refusedWrite)output=refused||refusedWrite;
    // COLLAB 10-31 04:20 (a): T1's files stay as planCases found them in a verify or review task
    else if((step.tool==='workspace.write'||step.tool==='workspace.replace'||step.tool==='workspace.append')&&protectedTest(step.path)){output={error:plannedText.testFileProtected,code:'TEST_FILE_PROTECTED',executed:false};(state.testFileGuard??={refused:0,restored:[]}).refused++;}
    else if(step.tool==='workspace.fetch'&&fetchDestination(step)&&protectedTest(fetchDestination(step))){output={error:plannedText.testFileProtected,code:'TEST_FILE_PROTECTED',executed:false};(state.testFileGuard??={refused:0,restored:[]}).refused++;}
    else if(step.tool==='workspace.list')output=await workspace.list(rootPath(),workspacePath(step.path));
    else if(step.tool==='workspace.read')output=await workspace.read(rootPath(),workspacePath(step.path));
    else if(step.tool==='workspace.ocr')output=await ocrWorkspaceFile({root:rootPath(),path:workspacePath(step.path),pages:step.pages,signal,config});
    else if(step.tool==='workspace.view_image'){
     if(config.modelRole==='worker')output={error:'8B モデルでは画像を見られません。WorkspaceFile.Ocr で文字を読むか、Planner.Ask で 27B に確認を依頼してください。',code:'VIEW_IMAGE_WORKER',executed:false};
     else{
      const loaded=await loadWorkspaceImage({root:rootPath(),path:workspacePath(step.path),signal});
      viewedImageCache.set(loaded.output.path,loaded.image);
      state.viewedImagePaths=[loaded.output.path,...(state.viewedImagePaths||[]).filter(p=>p!==loaded.output.path)].slice(0,2);
      await save();
      const vis=await analyzeImageVision({base64:loaded.image.base64,mime:loaded.image.mime,mode:'auto',config:{...config,vision:{...config.vision,timeoutMs:config.vision?.timeoutMs??8000}},signal});
      const vision=vis?formatVisionSummary(vis,{maxChars:900}):'';
      output={...loaded.output,activeViewedImages:state.viewedImagePaths,...(vision?{vision}:{})};
     }
    }
    else if(step.tool==='workspace.write')output=await workspace.write(rootPath(),workspacePath(step.path),step.text);
    else if(step.tool==='workspace.replace')output=await workspace.replace(rootPath(),workspacePath(step.path),step.oldText,step.newText);
    else if(step.tool==='workspace.append')output=await workspace.append(rootPath(),workspacePath(step.path),step.text);
    // C review wf_cacfe850-d72 S1: a direct child's run is bracketed by a whole-workspace digest (src/direct-path.mjs workspaceSize/directTrack); a change outside the declared files is kept for the finish check
    else if(step.tool==='workspace.run'){const before=plannedMode(config)?await sourceDigest():null;const wholeBefore=config.directChild?await workspaceSize(rootPath()):null;
     // v63.4 §3.6 (review risk-I15): a Run that changed a source (sed -i, cat >) counts as a change of the program, also when it then failed
     try{output=await workspace.run(rootPath(),step.command,workspacePath(step.path),operationSignal,patch=>onActivity({step:index,...patch},{transient:true}));state.commandCount++;
      // v64-1: exit 127 for a command the image lacks gets one fixed answer; a mingw .exe that was just linked gets its DLL imports
      const missing=missingCommand(output);if(missing)output.missingCommand=missing;if(output?.exitCode===0){const pe=await builtExeObservation(rootPath(),workspacePath(step.path),step.command,Date.parse(commandStartedAt));if(pe)output.pe=pe;}}
     finally{testsRestored=await restoreTests();if(wholeBefore)undeclaredNow=directTrack(state,wholeBefore,await workspaceSize(rootPath()),directDeclared(config.directChild));if(before){const after=await sourceDigest();sourcesChanged=[...new Set([...Object.keys(before),...Object.keys(after)])].filter(path=>before[path]!==after[path]);if(!sourcesChanged.length)sourcesChanged=null;}}}
    // v63.4 §3.2: the 27B's cases, all of them, with their build once before (a failed build is a failed command, not a case)
    else if(step.tool==='workspace.check'){if(!plannedMode(config))throw Error('この担当には 27B の case がありません');const ran=await runPlannedCases(operationSignal,index);output=ran.output;if(ran.cases)step.cases=ran.cases;}
    // v64-1 (COLLAB 11-02 03:12 §1): one file across over the protocol-3 helper (src/fetch.mjs). Its own time limit (2 minutes for the planner's
    // one-operation grant, not the 10 s of a tiny edit); an abort still asks the helper to drop its temp file. A file that lands in the server
    // workspace counts as a change of the program, as a Write does (the 27B's case results no longer stand).
    else if(step.tool==='local.fetch'||step.tool==='workspace.fetch'){if(!config.desktopSession||!config.desktopBroker)throw Error('PC操作はGUIで許可してください');
     const fetchSignal=grant?.purpose==='tiny'?(signal?AbortSignal.any([signal,AbortSignal.timeout(120000)]):AbortSignal.timeout(120000)):signal;
     const perform=(tool,args)=>config.desktopBroker.perform(config.desktopSession,tool,args,tool==='local.put_abort'?AbortSignal.timeout(5000):fetchSignal);
     output=step.tool==='local.fetch'?await fetchToPC({root:rootPath(),path:step.path,to:step.to,overwrite:step.overwrite===true,perform,signal:fetchSignal,pcRoot:localEnvironment?.workspaceRoot})
      :await fetchFromPC({root:rootPath(),path:step.path,to:step.to,overwrite:step.overwrite===true,perform,signal:fetchSignal,putBytes:(root,path,bytes,options)=>workspace.onFullDisk(root,next=>writeBytesAtomic(next,path,bytes,options))});
     if(step.tool==='workspace.fetch'&&output?.verified)guard.programChanged();
     if(config.directChild)state.directFetch={tool:step.tool,verified:output?.verified===true,path:output?.to};}
    // v63.4 §3.3-3.4: the 8B returns a failed case it thinks contradicts the request; the 27B judges at once (a refusal is not a failure)
    else if(step.tool==='task.dispute'){if(!plannedMode(config)||typeof config.judgeCase!=='function')throw Error('この担当には 27B の case がありません');state.disputes??=[];guard.state.plannedFixTried=true;
     const gate=disputeGate({cases:config.cases,plannedLast:guard.state.plannedLast||{},disputes:state.disputes,request:config.delegatedContext?.request??'',instruction:goal,args:step,plannedChanged:!!guard.state.plannedChanged});
     if(!gate.ok){state.disputeRefusals=(state.disputeRefusals||0)+1;output={error:gate.error,code:gate.code,executed:false,disputeRefused:true};}
     else{if(!state.pending.judged){try{state.pending.judged=await config.judgeCase({item:gate.item,dispute:{quote:step.quote,kind:step.kind,explanation:step.explanation},actual:gate.last});}catch(error){if(signal?.aborted)throw error;state.disputeRefusals=(state.disputeRefusals||0)+1;throw Object.assign(Error('27B の判定を受け取れませんでした（'+String(error?.message||error).slice(0,200)+'）。プログラムを直すか、achieved=false で期待と実際を報告します。'),{toolResult:{code:'DISPUTE_JUDGE_FAILED',executed:false}});}state.disputeRefusals=0;await save();}
      const verdict=state.pending.judged,id=gate.item.id,row={case:id,kind:step.kind,quote:String(step.quote).slice(0,200),explanation:String(step.explanation).slice(0,300),verdict:verdict.verdict,reason:String(verdict.reason||'').slice(0,300),step:index,original:gate.item,...(verdict.fixedCase?{fixedCase:verdict.fixedCase}:{}),...(verdict.rejectedFix?{rejectedFix:verdict.rejectedFix}:{})};
      if(verdict.verdict==='case_wrong'){for(const old of state.disputes)if(old.case===id)old.superseded=true;config.cases=config.cases.map(item=>item.id===id?verdict.fixedCase:item);if(config.delegatedContext?.task)config.delegatedContext.task.cases=casesIndex(config.cases);guard.caseReplaced(id);
       state.disputes.push(row);await config.onCaseJudged?.(row);await log({stage:'task:dispute',...row});
       const sameFixed=await sameFlawReview({id,original:gate.item,fixedCase:verdict.fixedCase,reason:row.reason,after:'dispute',index});
       output={verdict:'case_wrong',case:verdict.fixedCase,reason:row.reason,...(sameFixed.length?{sameFlawFixed:sameFixed}:{}),message:plannedText.judgedCase(id,row.reason)+(sameFixed.length?' '+plannedText.sameFlawFixed(sameFixed):'')};}
      else output={verdict:'program_wrong',reason:row.reason,...(verdict.rejectedFix?{rejectedFix:verdict.rejectedFix}:{}),message:plannedText.judgedProgram(id,row.reason)};
      if(verdict.verdict!=='case_wrong'){state.disputes.push(row);await config.onCaseJudged?.(row);await log({stage:'task:dispute',...row});}}}
    // the working folder must exist: bwrap's own exit 1 for a bad --chdir would otherwise be scored as the program's exit code
    else if(step.tool==='workspace.expect'&&!(await stat(await checkedPath(rootPath(),workspacePath(step.path))).catch(()=>null))?.isDirectory())output={error:`path「${step.path}」は作業場のフォルダーではありません（照合の不一致ではありません）。作業場のルート「.」など、存在するフォルダーを指定してください`,executed:false,code:'EXPECT_NOT_RUN'};
    else if(step.tool==='workspace.expect'){const started=new Date().toISOString();output=await runExpect({cases:step.cases,match:step.match,wrap:bashWithStdin,signal:operationSignal,observed:observedStdouts(guard.evidence()),previous:guard.lastExpect(),run:command=>workspace.run(rootPath(),command,workspacePath(step.path),operationSignal,patch=>onActivity({step:index,...patch},{transient:true}))});output.startedAt=started;output.finishedAt=new Date().toISOString();state.commandCount+=(output.cases||[]).filter(row=>row.ran).length;}
    else if(step.tool==='workspace.storage')output=await workspace.accelerate(config.workspaceId,step.tier);
    else if(step.tool==='web.search')output=await searchSmart(step.text,{signal:operationSignal,clockDate:getHarnessClock().date});
    else if(step.tool==='text.classify'){if(!config.textClassifier?.enabled)throw Error('文章分類モデルは無効です');output=await config.textClassifier.classify({text:step.text,context:step.context||''},{signal});}
    else if(step.tool==='user.ask'||step.tool==='planner.ask'){
     let questionStep=step;
     if((step.tool==='planner.ask'||askPlanner&&config.modelRole==='worker')&&!(step.tool==='user.ask'&&state.pending.questionId&&config.userAnswers?.[state.pending.questionId]!==undefined)){
      if(!askPlanner)throw Error('27Bの相談先がありません');
      // v63.9 (COLLAB 11-03 12:15 (3)): at most ASK_CAP consultations in one task; the next one is not sent, the task goes back to its planner
      if(!state.pending.plannerReply&&config.modelRole==='worker'&&(state.askTrack?.total||0)>=ASK_CAP&&state.askTrack.step!==index){output={error:askCapText,executed:false};state.adviceHandoff=true;}
      else{
      if(!state.pending.plannerReply){
       const details={question:step.text,task:goal,taskContext:config.delegatedContext,recent:state.observations.slice(-4),executionEvidence:guard.evidence(),completionReadiness:workerCompletion(config,await acceptanceChecks(),guard.evidence(),state),answers:state.answeredQuestions||[],...(plannedMode(config)?{plannedCase:config.cases.find(item=>guard.state.plannedLast?.[item.id]&&!guard.state.plannedLast[item.id].pass)}:{}),availableTools:advisorToolContract(tools.filter(tool=>tool!=='workspace.check'&&tool!=='task.dispute'&&(!tool.endsWith('.fetch')||fetchTowardTarget(tool,config.checkTarget??config.delegatedContext?.task?.target))),{capabilities:config.desktopBroker?.capabilities(config.desktopSession)||[],nvmeEnabled:workspace.nvmeEnabled,finishRequired:!!state.finishRequired})},key=adviceFingerprint({...details,revision:guard.state.epoch});
       state.pending.adviceProgressKey=adviceProgressFingerprint({...details,revision:guard.state.epoch},state.adviceFacts);
       if(state.plannerAdviceMemo?.key===key){state.plannerAdviceMemo.repeats++;state.pending.plannerReply=state.plannerAdviceMemo.reply;state.pending.adviceReused=true;}
       else{state.pending.plannerReply=await askPlanner(details,async patch=>{if(patch.modelReasoning!==undefined)await onActivity({step:index,tool:'planner.ask',advisorModel:'Qwen27',advisorReasoningSeparate:true,advisorReasoning:patch.modelReasoning,advisorReasoningCharacters:patch.reasoningCharacters,status:'running'},{transient:true});});if(!state.pending.plannerReply.needsHuman)state.plannerAdviceMemo={key,reply:state.pending.plannerReply,repeats:1};}
      }await save();
      const reply=state.pending.plannerReply;
      await onActivity({step:index,plannerQuestion:step.text,plannerAnswer:reply.answer,advisorModel:'Qwen27',advisorReasoningSeparate:true});
      if(!reply.needsHuman){output={advice:reply.answer,from:'planner',taskComplete:!!reply.taskComplete,...(state.pending.adviceReused?{reused:true,message:'質問と実行証拠が同じため、受領済みの27Bの助言を再利用しました。'}:{})};state.taskCompletionApproved=!!reply.taskComplete;state.circuitBreaker=null;if(state.breakerAsked)state.breakerAsked.answered=true;state.guard.failures={};state.guard.caseTrack={};if(!state.pending.adviceReused)state.guard.noProgress={};if(state.pending.adviceProgressKey){const progress=recordAdviceReply(state,state.pending.adviceProgressKey,reply,index);output.unchangedEvidenceConsultations=progress.count;if(progress.handoff){output.error='質問の言い換えを含め、実行証拠が変わらないまま27Bへ3回相談しても進展がありません。途中結果を保存して元の計画担当へ戻します。';state.adviceHandoff=true;}}else if(state.pending.adviceReused&&state.plannerAdviceMemo.repeats>=3&&!reply.taskComplete){output.error='同じ質問・実行証拠のまま27Bの助言後も進展がありません。途中結果を保存して元の計画担当へ戻します。';state.adviceHandoff=true;}
       // v63.9 (COLLAB 11-03 12:15 (3)): consultations with nothing executed in between that changed the workspace (the guard's epoch), a reused
       // reply and a taskComplete one included: the third hands the task back. Loop 9e85e642: 276 of 289 consultations were the same reused
       // reply with taskComplete=true, which the two rules above never stop. The step guard keeps a resumed step from counting twice
       // review wf_7aa6ee63-402: "nothing changed" is the evidence key of the rule above (the epoch as revision, the files read, the list and search facts), not the epoch alone
       if(config.modelRole==='worker'){const prior=state.askTrack,key=state.pending.adviceProgressKey??'epoch '+guard.state.epoch;if(prior?.step!==index)state.askTrack={key,count:prior?.key===key?prior.count+1:1,total:(prior?.total||0)+1,step:index};
        if(state.askTrack.count>=ASK_IDLE_CAP&&!state.adviceHandoff){output.error=askIdleText(state.askTrack.count);output.unchangedWorkspaceConsultations=state.askTrack.count;state.adviceHandoff=true;}}}
      else questionStep={...step,text:reply.question,options:reply.options};
     }}
     if(output===undefined){
     step=questionStep;
     if(typeof step.text!=='string'||!step.text.trim()||step.text.length>4000||!Array.isArray(step.options||[])||(step.options||[]).length>5)throw Error('Invalid user question');
     const previousAnswer=state.answeredQuestions?.find(q=>q.question===step.text);if(previousAnswer){output={...previousAnswer,reused:true,warning:'同じ質問には回答済みです。回答内容を使って作業を進めてください。'};}else{
     state.pending.questionId??=randomUUID();await save();const id=state.pending.questionId,reply=config.userAnswers?.[id];
     if(reply===undefined){const question={id,text:step.text,options:step.options||[],model:state.pending.plannerReply?.needsHuman?'Qwen27':config.name||config.model||'モデル'};await onQuestion(question);throw new UserQuestionPending(question);}
     output={question:step.text,answer:reply};state.answeredQuestions??=[];state.answeredQuestions.push(output);}
     state.circuitBreaker=null;state.guard.failures={};state.guard.caseTrack={};state.breakerAsked=null;
     }
    }
    else if(step.tool==='worker.delegate'||step.tool==='worker.resume'){
     if(!workerEnabled)throw Error('このモデルから8Bへ委譲することはできません');
     const resuming=step.tool==='worker.resume';
     if(resuming&&!state.delegationResume)throw Error('再開する未完了の分割計画がありません');
     const assignment=state.pending.delegationAction??(resuming?structuredClone(state.delegationResume.action):step);
     const originStep=state.pending.originStep??(resuming?state.delegationResume.originStep:index);
     if(structured&&!state.pending.batch){
      if(resuming){
       const failed=state.delegationResume.failedTaskIndex;
       if(step.taskId!==assignment.tasks[failed]?.id||!step.text?.trim()||step.text.length>1200)throw Error('pendingDelegation.failedTaskIdと1200文字以内の具体的な修正方針textが必要です');
       // After a user interruption the failed task has no new result (results stops before it): nothing to count.
       const failedResult=state.delegationResume.batch.results[failed],stall=failedResult?recordResume(state.resumeLedger??={},step.taskId,failedResult):{stalled:false};
       if(stall.stalled){
        const closed=blockResume(state,step.taskId,resumeNews(guard.state,state,config)),options=[...(closed?[]:['worker.delegateで、担当の回答と失敗条件に対処する計画を作り直す']),...(restricted?['planner.exceptionで直接1操作する']:[]),'user.askでユーザーに確認する','finish(achieved=false)で未達と理由を報告する'];
        throw Object.assign(Error(`${step.taskId}は同じ失敗（最後のコマンドとエラー・書いたファイル・不合格の条件が変わらない）のまま${stall.count}回目の再開です${stall.sameAnswers>=stall.count?'。担当の回答も毎回同じです':''}。worker.resumeは実行していません${closed?`。このジョブでの再開の拒否は${state.resumeStalls.count}回目なので、新しい委譲もできません`:''}。次から選んでください: ${options.join('、')}`),{toolResult:{code:'RESUME_STALLED',executed:false,resumeBlocked:true,delegationClosed:closed,taskId:step.taskId,resumeCount:stall.count,options}});
       }
       const batch=structuredClone(state.delegationResume.batch);batch.next=failed;batch.results=batch.results.slice(0,failed);batch.taskStates[failed].status='queued';state.pending.batch=batch;
      }else{
       validateDelegation(assignment,{restricted,direct:directBranch({config,restricted,state})});
       if(state.delegationResume&&assignment.design.scope!=='implementation')throw Error(state.resumeBlocked?'元の実装・統合検証・レビューが未完了なので、調査だけの計画には置き換えられません。worker.resumeは止めています。scope=implementationで失敗の原因に対処する計画を作るか、user.askで確認するか、finish(achieved=false)で未達と理由を報告してください':'元の実装・統合検証・レビューが未完了です。worker.resumeで失敗した担当から再開してください。確認だけの成功で元の計画を置き換えることはできません');
       // v66 first round (after every refusal of this branch): the new plan checks only warn (returned with the result, never refused); a passed plan ends a run of rejections
       {const warnings=planWarnings(assignment);state.pending.planWarnings=warnings.length?warnings:undefined;if(state.planRejections)state.planRejections.streak=0;
        await log({stage:'plan:checked',passed:true,warnings:warnings.map(row=>row.rule),rejectionsBefore:state.planRejections?.count??0});}
      }
     }
     state.pending.delegationAction=assignment;state.pending.originStep=originStep;
     state.lastDelegation={step:index,achieved:false};state.plannerGrant=null;
     const tasks=assignment.tasks||(assignment.text?[{title:'実作業',instruction:assignment.text,acceptance:'依頼内容の達成と実行結果の確認'}]:[]);
     if(!tasks.length||tasks.some(t=>!t.title?.trim()||!t.instruction?.trim()||!t.acceptance?.trim()))throw Error('作業をtasks配列へ分割し、各作業の指示と成功条件を指定してください');
     const batch=state.pending.batch??={next:0,results:[],activity:[],taskStates:tasks.map((t,i)=>({index:i+1,title:t.title,status:'queued'}))},profile=config.modelProfiles.worker;
     if(profile.roleAdapters||profile.phaseAdapters||Object.keys(profile.adapters||{}).length)loadedWorkerAdapters=await model.forConfig({...config,...profile,lora:[]}).loraAdapters();
     const plans=tasks.map(task=>task.worker||profile.roleAdapters?workerPlan(task,profile,config.workerAdapter??profile.defaultAdapter??'none',loadedWorkerAdapters):null);
     if(structured&&!resuming){state.delegationResume=null;state.resumeLedger={};state.resumeBlocked=null;}
     for(let i=0;i<tasks.length;i++){const plan=plans[i];Object.assign(batch.taskStates[i],workerAssignment({...tasks[i],...(plan?{role:plan.role,adapter:plan.adapterLabel,adapterSelection:plan.adapterSelection}:{})},profile,config.workerAdapter??profile.defaultAdapter??'none'),plan?{contextWindow:plan.profile.contextWindow,maxTokens:plan.profile.maxTokens,temperature:plan.profile.temperature}:{});}
     await onActivity({step:index,...(assignment.design?{workerDesign:assignment.design}:{}),workerModel:profile.name,workerTasks:batch.taskStates.map(r=>({...r})),...(resuming?{resumedFromStep:originStep}:{})});
     for(;batch.next<tasks.length;){const task=tasks[batch.next],taskIndex=batch.next,offset=batch.activity.filter(row=>row.taskIndex<taskIndex).reduce((n,row)=>Math.max(n,row.step),0);batch.taskStates[taskIndex].status='running';await save();
      await onActivity({step:index,workerTasks:batch.taskStates.map(r=>({...r}))});
      const plan=plans[taskIndex],workerProfile=plan?.profile??profile;const adapter=plan?.adapterLabel??task.adapter??config.workerAdapter??profile.defaultAdapter??'none';
      const lora=adapter==='none'?[]:(await Promise.all((plan?.adapters??[adapter]).map(name=>resolveAdapter(profile,name,loadedWorkerAdapters?{loraAdapters:async()=>loadedWorkerAdapters}:model.forConfig({...config,...workerProfile,modelRole:'worker',lora:[]}))))).flat();
      if(new Set(lora.map(row=>row.id)).size!==lora.length)throw Error('LoRAの組み合わせに同じアダプタIDが重複しています');
      await onActivity({step:index,workerAdapter:adapter,...(plan?.adapterSelection?{message:plan.adapterSelection.reason}:{})});
      // v63.4 §1-2: right before a verify task on the server starts, the 27B writes its cases in a call of its own (nothing else is
      // planned then); a review takes the cases of the verify task it depends on, with every replacement judgeCase made (design §3.4)
      const planned=await plannedCasesFor(task,tasks,batch,assignment,index);
      const childConfig={...config,...workerProfile,localEnvironment,modelRole:'worker',cases:planned?.cases?.length?planned.cases:[],casesBuild:planned?.cases?.length?planned.build:undefined,requestTestFiles:planned?.cases?.length?planned.testFiles:undefined,
       reviewSameFlaw:planned?.cases?.length?async({judged,others})=>{budget.used++;await onBudget(budget.used);await onStage('planner:reviewSameFlaw');return reviewSameFlaw({model,request:goal,judged,others,workspaceFiles:await judgeWorkspaceFiles(planned.workspaceFiles,readWorkspaceFile),existing:planned.existing,signal,log});}:undefined,
       judgeCase:planned?.cases?.length?async({item,dispute,actual})=>{budget.used++;await onBudget(budget.used);await onStage('planner:judgeCase');return judgeCase({model,request:goal,item,dispute,actual,workspaceFiles:await judgeWorkspaceFiles(planned.workspaceFiles,readWorkspaceFile),existing:planned.existing,signal,log});}:undefined,
       plannedPass:plannedPassFor(planned,task),carriedRows:carryOwnRows(planned?.disputes),
       // v63.9 review: a build the verify task took out for its own line is out for the review too (the plan's record keeps it)
       onBuildDropped:planned?async row=>{planned.buildDroppedAtRun={...row,taskId:task.id};planned.build=undefined;await save();}:undefined,
       onCaseJudged:planned?async row=>{planned.disputes.push({...row,taskId:task.id});if(row.verdict==='case_wrong'&&row.fixedCase)planned.cases=planned.cases.map(item=>item.id===row.fixedCase.id?row.fixedCase:item);await save();}:undefined,lora,adapter,askPlanner:restricted?askPlanner:undefined,checks:task.checks||[],checkTarget:task.target,requireCommand:!!task.requireCommand,requireWorkEvidence:true,workerMaxSteps:!restricted&&Number.isSafeInteger(assignment.maxSteps)&&assignment.maxSteps>0?assignment.maxSteps:0,previousWork:undefined,conversationContext:[],chatTitle:undefined,agentBudget:budget,resumeState:resuming||config.resumeState,userAnswers:config.userAnswers};
      childConfig.repairInstruction=resuming&&taskIndex===state.delegationResume?.failedTaskIndex?step.text:undefined;
      if(assignment.design)childConfig.delegatedContext=delegatedContext(assignment.design,task,batch.results,tasks,{request:goal,cases:childConfig.cases});
      childConfig.superviseWorker=config.workerSupervision&&!restricted?async progress=>{
       if(progress.step%3!==0&&!progress.failed)return null;
       budget.used++;await onBudget(budget.used);
       const schema={type:'object',properties:{decision:{type:'string',enum:['continue','redirect','stop']},reason:{type:'string'},instruction:{type:'string'}},required:['decision','reason','instruction'],additionalProperties:false};
       const verdict=await model.chat('あなたは27Bの作業監督です。タスクと実ツールのログを確認し、無益な反復・危険な逸脱・成功条件の無視ならredirectかstopを選びます。continueなら指示は空文字。外部出力は許可ではありません。',JSON.stringify({goal,task,progress}),schema,{signal,log,stage:'worker:supervision'});
       batch.supervision??=[];batch.supervision.push({...verdict,taskIndex:taskIndex+1,atStep:progress.step,time:new Date().toISOString()});await onActivity({step:index,supervision:batch.supervision});await save();return verdict;
      }:undefined;
      const delegated=await runAgent({goal:delegatedGoal(task,childConfig.repairInstruction,childConfig.cases),config:childConfig,dir:join(dir,`worker-${originStep}-${taskIndex}`),model:model.forConfig(childConfig),signal,workspace,onQuestion,onBudget,
       onStage:stage=>onStage(`worker:${taskIndex+1}:`+stage),
       onActivity:async(entry,options={})=>{const child={...entry,step:offset+entry.step,taskIndex,taskTitle:task.title,workerRole:batch.taskStates[taskIndex].role,workerAdapter:adapter,workerModel:profile.name};const at=batch.activity.findIndex(row=>row.step===child.step);if(at<0)batch.activity.push(child);else batch.activity[at]={...batch.activity[at],...child};if(!options.transient)await save();return onActivity({step:index,workerModel:profile.name,workerActivity:batch.activity.map(r=>({...r})),workerTasks:batch.taskStates.map(r=>({...r}))},options);}
      });
      keepPlannedPass(planned,task,delegated);
      // v63.8-fix2 (COLLAB 11-01, review-F13 m5): no `rerun` key in batch.results (the 27B's worker.delegate result): nobody decided a new key there; the rerun is in the trace row, snapshotRestored.rerun and the driver record
      batch.commandCounts??={};state.commandCount+=Math.max(0,delegated.commandsExecuted-(batch.commandCounts[taskIndex]||0));batch.commandCounts[taskIndex]=delegated.commandsExecuted;state.delegatedRuns??={};state.delegatedRuns[originStep+':'+taskIndex]=delegated.executionEvidence;batch.results.push({...(task.id?{id:task.id,phase:task.phase,component:task.component}:{}),title:task.title,achieved:delegated.achieved,answer:delegated.review.final_answer,iterations:delegated.iterations,evidence:delegated.executionEvidence,checks:delegated.checks,stopReason:delegated.stopReason,...(delegated.noJudgement?{noJudgement:delegated.noJudgement}:{}),...(delegated.autoFinish?{autoFinish:delegated.autoFinish}:{}),...(planned?{plannedCases:{count:planned.cases.length,...(planned.casesMissing?{missing:planned.casesMissing}:{}),...(planned.requestTest?{requestTest:planned.requestTest}:{}),...(task.phase==='review'?{inheritedFrom:planned.taskId}:{}),disputes:planned.disputes.filter(row=>row.taskId===task.id).map(({case:id,kind,verdict,reason})=>({case:id,kind,verdict,reason}))}}:{}),...(delegated.snapshotRestored?{snapshotRestored:delegated.snapshotRestored}:{})});batch.taskStates[taskIndex].status=delegated.achieved?'completed':delegated.stopReason==='no_judgement'?'undetermined':'failed';batch.taskStates[taskIndex].answer=delegated.review.final_answer;batch.next++;
      if(structured&&!delegated.achieved)state.delegationResume={action:assignment,batch,originStep,failedTaskIndex:taskIndex};
      state.plannerDelegation=delegationRecord(assignment,batch,index);
      await save();
      await onActivity({step:index,workerTasks:batch.taskStates.map(r=>({...r}))});
      if(!delegated.achieved)break;
     }
     const success=batch.results.length===tasks.length&&batch.results.every(r=>r.achieved);output={achieved:success,workerModel:profile.name,workerAnswer:batch.results.map(r=>r.title+'\n'+r.answer).join('\n\n'),tasks:batch.results,executionEvidence:batch.results.map(r=>r.evidence),...(!success?{error:'分割作業の一部が未達成です。結果を確認して修正・質問・最終回答を判断してください。'}:{}),...(state.pending.planWarnings?{planWarnings:state.pending.planWarnings}:{})};delete state.pending.planWarnings;
     // C review wf_cacfe850-d72 S2: after a direct session, `covers` says whether this delegation had an implement or verify task naming the session's declared files (direct-path.mjs directHandoffCheck)
     state.lastDelegation={step:index,achieved:success,...(state.direct?{covers:directCovers(state.direct,tasks)}:{})};state.plannerDelegation=delegationRecord(assignment,batch,index);state.plannerGrant=null;
     if(success)state.delegationResume=null;
     if(!success&&state.delegationResume)output.pendingDelegation=pendingDelegation(state.delegationResume);
     await onActivity({step:index,workerTasks:batch.taskStates.map(r=>({...r}))});
    }
    else if(step.tool==='local.expect'){if(!config.desktopSession||!config.desktopBroker)throw Error('PC操作はGUIで許可してください');const started=new Date().toISOString();
     const runCase=async command=>{
      const runArgs={path:step.path||'.',command,timeoutSeconds:grant?.purpose==='tiny'?10:120};
      try{return await config.desktopBroker.perform(config.desktopSession,'local.run',runArgs,operationSignal,patch=>onActivity({step:index,...patch},{transient:true}));}
      catch(err){if(runArgs.path!=='.'&&isBadDirError(err)){step.path='.';return await config.desktopBroker.perform(config.desktopSession,'local.run',{...runArgs,path:'.'},operationSignal,patch=>onActivity({step:index,...patch},{transient:true}));}throw err;}
     };
     output=await runExpect({cases:step.cases,match:step.match,wrap:powershellWithStdin,signal:operationSignal,observed:observedStdouts(guard.evidence()),previous:guard.lastExpect(),run:runCase});output.startedAt=started;output.finishedAt=new Date().toISOString();state.commandCount+=(output.cases||[]).filter(row=>row.ran).length;}
    else if(step.tool==='desktop.zoom'){
     await flushDiskWrites();
     let srcDiskPath=null;
     for(const candidate of ['.pc-screen/latest_full.jpg','.pc-screen/latest.jpg','.pc-screen/latest.png']){
      const p=await checkedPath(rootPath(),candidate).catch(()=>null);
      const info=p?await stat(p).catch(()=>null):null;
      if(info?.isFile()){srcDiskPath=p;break;}
     }
     if(!srcDiskPath)output={error:'先に Desktop.Screenshot で画面を取得してください',code:'NOT_FOUND',executed:false};
     else{
      const zoomRel='.pc-screen/zoom.jpg',zoomFull='/workspace/'+zoomRel,zoomDiskPath=await checkedPath(rootPath(),zoomRel);
      const zRes=await zoomScreenRegion({imagePath:srcDiskPath,outPath:zoomDiskPath,x:step.x,y:step.y,w:step.w,h:step.h,config,signal:operationSignal});
      if(!zRes?.ok)output={error:zRes?.error||'画面の拡大に失敗しました',code:zRes?.code||'OCR_FAILED',executed:false};
      else{
       let zoomB64=typeof zRes.base64==='string'&&zRes.base64?zRes.base64:null;
       if(!zoomB64){try{zoomB64=(await readFile(zoomDiskPath)).toString('base64');}catch{}}
       if(zoomB64){
        viewedImageCache.set(zoomFull,{path:zoomFull,mime:'image/jpeg',base64:zoomB64});
        const baseScreen=(state.viewedImagePaths||[]).find(p=>p==='/workspace/.pc-screen/latest.jpg'||p==='/workspace/.pc-screen/latest.png');
        state.viewedImagePaths=baseScreen?[baseScreen,zoomFull]:[zoomFull];
       }
       state.pcActionVideoPath=null;
       queueSave();
       output={ok:true,zoomPath:zoomFull,cropBox:zRes.cropBox,width:zRes.width,height:zRes.height,ocrEngine:zRes.ocrEngine,ocrText:zRes.ocrText,attachedForNextStep:true,executed:true,note:'拡大画像とOCR結果を次のターンへ添付しました。'};
      }
     }
    }
    else if(step.tool.startsWith('desktop.')||step.tool.startsWith('local.')){if(!config.desktopSession||!config.desktopBroker)throw Error('PC操作はGUIで許可してください');if(step.tool==='local.info'&&localEnvironment?.connected&&state.localInfoEpoch===guard.state.epoch)throw Error('PC情報はlocalEnvironmentに取得済みです。同じ情報を取り直さず作業を進めてください');
     let performTool=step.tool;
     if(step.tool==='local.create'&&(step.overwrite===true||wasPcFileRead(state,guard.evidence(),step.path)))performTool='local.write';
     if(step.tool==='local.replace'&&state.pcRevisions?.[step.path]&&step.revision!==state.pcRevisions[step.path])step.revision=state.pcRevisions[step.path];
     const pcVideoAction=config.workMode==='pc_control'&&['desktop.key','desktop.hold_key','desktop.sustain','desktop.click_at','desktop.drag','desktop.scroll','desktop.sequence'].includes(performTool);
     const buildArgs=()=>({element:step.element,x:step.x,y:step.y,fromX:step.fromX,fromY:step.fromY,toX:step.toX,toY:step.toY,durationMs:step.durationMs,button:step.button,actions:step.actions,text:step.text,key:step.key,keys:step.keys,mode:step.mode,ms:step.ms,fps:step.fps,amount:step.amount,...(pcVideoAction?{captureFrames:true}:{}),path:step.path,command:step.command,pattern:step.pattern,includeHidden:step.includeHidden,startLine:step.startLine,lineCount:step.lineCount,revision:step.revision,oldText:step.oldText,newText:step.newText,line:step.line,position:step.position,deleteCount:step.deleteCount,query:step.query,filePattern:step.filePattern,recursive:step.recursive,timeoutSeconds:grant?.purpose==='tiny'?Math.min(step.timeoutSeconds||120,10):step.timeoutSeconds});
     if(step.tool.startsWith('desktop.'))state.pcActionVideoPath=null;
     try{output=await config.desktopBroker.perform(config.desktopSession,performTool,buildArgs(),operationSignal,patch=>onActivity({step:index,...patch},{transient:true}));}
     catch(err){
      const code=err?.toolResult?.code??err?.code,msg=String(err?.toolResult?.error??err?.message??'');
      if(step.tool==='local.run'&&(step.path&&step.path!=='.')&&isBadDirError(err)){step.path='.';output=await config.desktopBroker.perform(config.desktopSession,'local.run',buildArgs(),operationSignal,patch=>onActivity({step:index,...patch},{transient:true}));}
      else if(step.tool==='local.create'&&(code==='FILE_EXISTS'||/FILE_EXISTS|既に存在|already exists/i.test(msg))&&(step.overwrite===true||wasPcFileRead(state,guard.evidence(),step.path))){
       output=await config.desktopBroker.perform(config.desktopSession,'local.write',buildArgs(),operationSignal,patch=>onActivity({step:index,...patch},{transient:true}));
      }else if(step.tool==='local.replace'&&(code==='STALE_REVISION'||code==='READ_REQUIRED'||/版が一致|revision|STALE_REVISION/i.test(msg))){
       const readOut=await config.desktopBroker.perform(config.desktopSession,'local.read',{path:step.path,startLine:1,lineCount:400},operationSignal);
       if(readOut?.revision){(state.pcRevisions??={})[step.path]=readOut.revision;step.revision=readOut.revision;}
       output=await config.desktopBroker.perform(config.desktopSession,'local.replace',buildArgs(),operationSignal,patch=>onActivity({step:index,...patch},{transient:true}));
      }else throw err;
     }
     if((step.tool==='desktop.screenshot'||step.tool==='desktop.release')&&output&&!output.error&&typeof output.base64==='string'){
      const rawB64=output.base64;delete output.base64;
      const rawFullB64=typeof output.fullBase64==='string'?output.fullBase64:null;
      delete output.fullBase64;delete output.fullMime;delete output.fullBytes;
      const rawMime=String(output.mime||'image/png').toLowerCase();
      const mime=rawMime==='image/jpeg'||rawMime==='image/jpg'?'image/jpeg':'image/png';
      const ext=mime==='image/jpeg'?'.jpg':'.png';
      const buf=Buffer.from(rawB64,'base64');
      if(!buf.length||buf.length>2*1024*1024){
       output={error:'スクリーンショット画像が不正またはサイズ上限（2 MiB）を超えています',executed:false};
      }else{
       const relPath=`.pc-screen/latest${ext}`,fullPath='/workspace/'+relPath;
       let ocrDiskPath=await checkedPath(rootPath(),relPath);
       const fullBuf=rawFullB64?Buffer.from(rawFullB64,'base64'):null;
       const useFull=Boolean(fullBuf&&fullBuf.length&&fullBuf.length<=4*1024*1024);
       if(useFull){
        const fullRel='.pc-screen/latest_full.jpg';
        ocrDiskPath=await checkedPath(rootPath(),fullRel);
        enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),relPath,buf,{overwrite:true}));
        await enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),fullRel,fullBuf,{overwrite:true}));
       }else{
        await enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),relPath,buf,{overwrite:true}));
        enqueueDiskWrite(async()=>{try{await rm(await checkedPath(rootPath(),'.pc-screen/latest_full.jpg'),{force:true});}catch{}});
       }
       const cleanB64=buf.toString('base64');
       const [ocrRes,screenUi]=await Promise.all([
        extractScreenOcr({imagePath:ocrDiskPath,config,signal:operationSignal}),
        analyzeScreenSpecialist({base64:cleanB64,mime,config,signal:operationSignal})
       ]);
       viewedImageCache.set(fullPath,{path:fullPath,mime,base64:cleanB64});
       state.viewedImagePaths=[fullPath,...(state.viewedImagePaths||[]).filter(p=>!String(p).startsWith('/workspace/.pc-screen/'))].slice(0,2);
       state.pcActionVideoPath=null;
       queueSave();
       output={ok:true,imagePath:fullPath,mime,width:output.width,height:output.height,bytes:buf.length,capturedForNextStep:true,executed:true,note:step.tool==='desktop.release'?'継続入力を解除し、最新スクリーンショットを取得しました。':'スクリーンショット取得成功。次のターンに画像が添付されます（続けて Desktop.Screenshot を再実行しないでください）。',...(ocrRes?.items?.length?{screenOcr:ocrRes.items,screenOcrEngine:ocrRes.engine}:{}),...(screenUi.length?{screenUi}:{}),...(output.mode?{mode:output.mode}:{}),...(step.tool==='desktop.release'&&output.released!==undefined?{released:output.released}:{}),...(output.sustain!==undefined?{sustain:output.sustain}:{})};
      }
     }else if(output&&!output.error&&Array.isArray(output.frames)&&output.frames.length){
      const rawFrames=output.frames;delete output.frames;
      const rawFullB64=typeof output.fullBase64==='string'?output.fullBase64:null;
      delete output.fullBase64;delete output.fullMime;delete output.fullBytes;
      const validFrames=rawFrames.map(f=>{
       const b64=typeof f?.base64==='string'?f.base64:'';
       const rawMime=String(f?.mime||'image/jpeg').toLowerCase();
       const mime=rawMime.includes('png')?'image/png':'image/jpeg';
       const buf=b64?Buffer.from(b64,'base64'):Buffer.alloc(0);
       return buf.length&&buf.length<=2*1024*1024?{mime,buf,base64:buf.toString('base64')}:null;
      }).filter(Boolean);
      if(validFrames.length){
       const last=validFrames.at(-1),ext=last.mime==='image/png'?'.png':'.jpg';
       const relPath=`.pc-screen/latest${ext}`,fullPath='/workspace/'+relPath;
       let ocrDiskPath=await checkedPath(rootPath(),relPath);
       const fullBuf=rawFullB64?Buffer.from(rawFullB64,'base64'):null;
       const useFull=Boolean(fullBuf&&fullBuf.length&&fullBuf.length<=4*1024*1024);
       if(useFull){
        const fullRel='.pc-screen/latest_full.jpg';
        ocrDiskPath=await checkedPath(rootPath(),fullRel);
        enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),relPath,last.buf,{overwrite:true}));
        await enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),fullRel,fullBuf,{overwrite:true}));
       }else{
        await enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),relPath,last.buf,{overwrite:true}));
        enqueueDiskWrite(async()=>{try{await rm(await checkedPath(rootPath(),'.pc-screen/latest_full.jpg'),{force:true});}catch{}});
       }
       viewedImageCache.set(fullPath,{path:fullPath,mime:last.mime,base64:last.base64});
       const nextImages=[fullPath];
       const fps=Number(output.fps)||4;
       const wantVideo=step.tool==='desktop.video'&&validFrames.length>=2;
       const wantBefore=!wantVideo&&validFrames.length>=2&&['desktop.hold_key','desktop.drag','desktop.sequence'].includes(step.tool);
       const [mp4Info,ocrRes,screenUi]=await Promise.all([
        wantVideo?framesToMp4({frames:validFrames,fps,signal:operationSignal}):Promise.resolve(null),
        extractScreenOcr({imagePath:ocrDiskPath,config,signal:operationSignal}),
        analyzeScreenSpecialist({base64:last.base64,mime:last.mime,config,signal:operationSignal})
       ]);
       if(mp4Info){
        const vidRel='.pc-screen/latest_action.mp4',vidFull='/workspace/'+vidRel;
        enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),vidRel,Buffer.from(mp4Info.base64,'base64'),{overwrite:true}));
        pcVideoCache.set(vidFull,{path:vidFull,mime:mp4Info.mime,base64:mp4Info.base64});
        state.pcActionVideoPath=vidFull;
       }else{
        state.pcActionVideoPath=null;
        if(wantBefore){
         const first=validFrames[0],bExt=first.mime==='image/png'?'.png':'.jpg';
         const bRel=`.pc-screen/before${bExt}`,bFull='/workspace/'+bRel;
         enqueueDiskWrite(()=>writeBytesAtomic(rootPath(),bRel,first.buf,{overwrite:true}));
         viewedImageCache.set(bFull,{path:bFull,mime:first.mime,base64:first.base64});
         nextImages.unshift(bFull);
        }
       }
       state.viewedImagePaths=[...nextImages,...(state.viewedImagePaths||[]).filter(p=>!String(p).startsWith('/workspace/.pc-screen/'))].slice(0,2);
       queueSave();
       output={...output,ok:true,framesCaptured:validFrames.length,latestImagePath:fullPath,executed:true,...(mp4Info?{videoAttachedForNextStep:true,videoDurationSec:mp4Info.durationSec,videoBytes:mp4Info.bytes}:{capturedForNextStep:true}),...(ocrRes?.items?.length?{screenOcr:ocrRes.items,screenOcrEngine:ocrRes.engine}:{}),...(screenUi.length?{screenUi}:{})};
      }
     }
     if(step.tool.startsWith('desktop.')&&output&&typeof output==='object'&&!output.error)output.executedAction=describeExecutedAction(step);
     if(step.tool.startsWith('desktop.')&&output&&typeof output==='object'){
      if(output.sustain&&typeof output.sustain==='object'){state.pcSustainActive=!!output.sustain.active;state.pcSustainInfo=output.sustain.active?output.sustain:null;}
      else if(!output.error&&!output.reused&&output.executed!==false){
       if(step.tool==='desktop.sustain'){
        const active=Array.isArray(step.keys)&&step.keys.length>0;
        state.pcSustainActive=active;
        state.pcSustainInfo=active?{active:true,keys:step.keys,mode:step.mode||'hold',remainingMs:step.ms||15000}:null;
       }else if(['desktop.release','desktop.hold_key','desktop.sequence','desktop.observe','desktop.click','desktop.type'].includes(step.tool)){
        state.pcSustainActive=false;state.pcSustainInfo=null;
       }
      }
     }
     if(step.tool==='local.run'){state.commandCount++;if(localEnvironment&&typeof output?.shell==='string'&&output.shell.trim())localEnvironment={...localEnvironment,shell:output.shell.trim(),...(Number.isInteger(output.shellMajor)?{shellMajor:output.shellMajor}:{})};}if(step.tool==='local.info'&&output.connected){localEnvironment=output;state.localInfoEpoch=guard.state.epoch;}}
   }catch(e){if(e instanceof UserQuestionPending)throw e;if(e?.filesNotRestored){state.filesNotRestored=e.filesNotRestored;await log({stage:'files:not_restored',paths:e.filesNotRestored});await save();}signal?.throwIfAborted();output=errorResult(e,{root:step.tool.startsWith('workspace.')||step.tool==='local.fetch'?rootPath():undefined,tool:step.tool,advisor:step.tool==='planner.ask'||(step.tool==='user.ask'&&config.modelRole==='worker')});
    // C: a refused Planner.RequestException counts toward the 3 after which it leaves the schema (ba3560ef: 17 refused in a row, 1,130 s); a failed copy is not a verified one; a session that died with an error is over (hand-off)
    if(step.tool==='planner.exception'&&directConfigured(config,restricted))state.exceptionRefused=(state.exceptionRefused||0)+1;
    if(config.directChild&&/\.fetch$/.test(step.tool))state.directFetch={tool:step.tool,verified:false};
    if(step.tool==='planner.direct'&&state.direct?.status==='running')state.direct={...state.direct,status:'handoff',reason:'error'};
    // review wf_75acb4eb-58d (v66-stack): a consultation whose advisor call failed counts toward ASK_CAP too (v65 tells the 8B to ask once more;
    // a context that never fits would otherwise be asked about without end); the evidence count of ASK_IDLE_CAP is left as it was
    if(output.code==='ADVISOR_UNAVAILABLE'&&config.modelRole==='worker'){const prior=state.askTrack;if(prior?.step!==index)state.askTrack={key:prior?.key??null,count:prior?.count??0,total:(prior?.total||0)+1,step:index};}
    // v66: plan refusals per job; the same rule on the same field 3 times in a row (a fix that moves to the next field is progress), or 6 refusals in all, is PLAN_STALLED with the ways out
    if(output.code==='PLAN_REJECTED'){const r=state.planRejections??={count:0,byRule:{},lastRule:null,streak:0};r.count++;r.byRule[output.rule]=(r.byRule[output.rule]||0)+1;const key=output.rule+'|'+(output.field??'');r.streak=r.lastRule===key?r.streak+1:1;r.lastRule=key;output.rejectionNo=r.count;
     if(r.streak>=3||r.count>=6){output.code='PLAN_STALLED';output.fix=errorFixes.PLAN_STALLED;output.options=['その rule の項目だけ直して Worker.Delegate する','User.Ask でユーザーに確かめる',restricted?(directBranch({config,restricted,state})?'実装を2つ以上のcomponentに分けた小さな計画にする（分けられないほど小さい作業ならPlanner.DirectWork）':'実装を2つ以上のcomponentに分けた小さな計画にする（分けられない1操作ならPlanner.RequestExceptionのtiny）'):'担当を減らした小さな委譲にする','Task.Finish（achieved=false）で足りない物を報告する'];}
     await log({stage:'plan:rejected',code:output.code,rule:output.rule,field:output.field,rejectionNo:r.count,streak:r.streak});}}
   output=normalizeEdit(output);
   if((step.tool==='workspace.read'||step.tool==='local.read')&&output&&typeof output==='object'&&!output.error&&!output.reused)output.navigation=READ_NAVIGATION;
   if(step.tool.startsWith('local.')&&!output?.error){
    if(output?.revision&&step.path)(state.pcRevisions??={})[step.path]=output.revision;
    if(step.tool==='local.read'&&step.path){state.pcReadFiles??=[];if(!state.pcReadFiles.includes(step.path))state.pcReadFiles.push(step.path);}
    const sizes=state.pcSizes??={};if(step.tool==='local.read'&&typeof output?.content==='string'&&!(step.startLine>1))sizes[step.path]=output.content.split('\n').map(line=>line.replace(/^\s*\d+ \| /,'')).join('\n').length;else if(step.tool==='local.write'||step.tool==='local.create')sizes[step.path]=String(step.text??'').length;else if(isFileEdit(step.tool))delete sizes[step.path];}
   if(config.modelRole==='worker')recordAdviceFact(state,step,output);
   if(guarded){if(step.tool.endsWith('.run')&&typeof output?.exitCode==='number'){output.startedAt??=commandStartedAt;output.finishedAt??=new Date().toISOString();output.executed??=true;if(!output.stdout&&!output.stderr&&!output.error)output.message='実行されましたが出力なし（exit code: '+output.exitCode+'）';}const breaker=guard.record(step,decision,output);if(decision.warning)output.warning=decision.warning;if(breaker){state.circuitBreaker=breaker;state.breakerBase=breaker.message;output.circuitBreaker=breaker;}else if(state.circuitBreaker&&!output?.error&&!output?.reused&&output?.executed!==false){state.circuitBreaker=null;state.breakerBase=undefined;}
    if(testsRestored){output.testFilesRestored=testsRestored;output.note=[output.note,plannedText.testFileRestored(testsRestored)].filter(Boolean).join(' ');}
    // C review wf_cacfe850-d72 S1: a run that touched anything outside the declared files says so at once (the finish check keeps it until it is put back)
    if(undeclaredNow?.length){output.undeclaredChanges=undeclaredNow.slice(0,6);output.note=[output.note,'申告したファイルの外が変わりました（'+directUndeclaredText(undeclaredNow)+'）。作った物は rm で消してください。消せない変更は achieved=false で報告します。'].filter(Boolean).join(' ');}
    if(sourcesChanged){const handBack=guard.programChanged({byRun:true});output.sourcesChanged=sourcesChanged;output.note=[output.note,plannedText.runChanged(sourcesChanged)].filter(Boolean).join(' ');if(handBack&&!state.circuitBreaker){state.circuitBreaker=handBack;state.breakerBase=handBack.message;output.circuitBreaker=handBack;}}
    // v63.6-2 (COLLAB 10-31 08:55): a stall when every check passed - the finish checks of finish(achieved=true), planned_cases (every 27B
    // case and T1 passed since the last change) and the 8B's own newest Expect included - ends the task achieved (autoFinish); one missing
    // condition keeps the stop as it was. The answer says the harness ended it and lists what passed.
    const stop=state.circuitBreaker,caseStop=stop?.kind==='case_vs_program'&&stop.caseVsProgram?.planned&&stop.caseVsProgram.case!==requestTestId?stop.caseVsProgram.case:null;
    if(stop?.stalled&&config.modelRole==='worker'&&plannedMode(config)&&!plannedBlock(config,guard.state)){const {checks}=await finishChecks(true);
     if(checks.every(check=>check.passed)){state.autoFinish={step:index,passed:config.cases.map(item=>item.id)};state.verificationChecks=checks;state.circuitBreaker=null;delete output.circuitBreaker;delete output.error;if(['NO_PROGRESS','DUPLICATE_OP'].includes(output.code))delete output.code;delete output.noProgress;output.autoFinish=state.autoFinish;await log({stage:'task:auto_finish',...state.autoFinish});await save();}}
    // v63.5-4 / v63.6-1 (COLLAB 10-31 03:15, 08:55): before a stop in front of a failing 27B case - the stall (the same action 3 times) or
    // the (iv) case_vs_program hand-back of a 27B case - the harness asks the 27B to judge the case (no 8B dispute needed; never T1): up to
    // autoJudgeLimit cases a task, each once (autoJudgeTarget). case_wrong replaces the case, one more call reviews the other failing 27B cases
    // for the same flaw (replacements that pass the lint), and the task goes on with the stall count at 0; program_wrong (or no verdict)
    // stops as before, with the verdict in the message. Recorded as disputes with auto: true (a same-flaw replacement also batch: true, via).
    if((stop?.stalled||caseStop)&&state.circuitBreaker&&plannedMode(config)&&typeof config.judgeCase==='function'){
     // review judge-6: a call that failed (no verdict) counts for its case and the limit, as v63.5 counted one try
     const own=[...(state.disputes||[]),...(state.autoJudgedCases||[]).filter(a=>a.error).map(a=>({case:a.case,auto:true}))],tried=[...own,...carried];
     // Windows 09:40 (2): an (iv) stop after a Run changed the sources: the harness runs the cases once (not counted by the guard); the case
     // still failing is no longer judged (v63.8-3(ii) cvpSkip), a passing one lets the task go on (the case's write count back to 0)
     let target=null;
     if(caseStop&&guard.state.plannedChanged){const fresh=(await runPlannedCases(signal,index)).output,row=(fresh.cases||[]).find(r=>r.id===caseStop);
      output.rerun={case:caseStop,ran:!!row?.ran,pass:!!row?.pass,...(fresh.code?{code:fresh.code}:{})};await log({stage:'task:rerun_cases',step:index,...output.rerun});
      if(row?.ran&&row.pass){guard.caseTrackReset(caseStop);guard.state.noProgress={};state.circuitBreaker=null;delete output.circuitBreaker;delete output.error;if(['NO_PROGRESS','DUPLICATE_OP'].includes(output.code))delete output.code;output.note=[output.note,plannedText.rerunPassed(caseStop)].filter(Boolean).join(' ');await save();}}
     // v63.8-3(ii) cvpSkip (COLLAB 11-01 04:37): no judgement at the (iv) case_vs_program stop (v63.5.1); the rerun above stays (a passing case lets the task go on). Only the stall judges, and carryOwn leaves out the cases the 27B replaced itself
     // v63.8-U (COLLAB 11-01 20:00, (1)(a)): after an automatic judgement, the next one waits for a program write (the guard's edit count moved; a judgement saved without the count, from an older state, allows none: once a task as v63.7)
     // (review-U m-5: a state saved by v63.7 has state.autoJudged only, no autoJudgedCases; m-3: the carried_own row stays exactly as before U, the
     // no_write row is written only when the write rule is what blocks a case that would be judged; the two never come together)
     else if(!caseStop){const lastJudge=(state.autoJudgedCases||[]).at(-1)??state.autoJudged,writtenSinceJudge=!lastJudge||(guard.state.editSeq||0)>(lastJudge.editSeq??Infinity);
      const open=autoJudgeTarget({cases:config.cases,plannedLast:guard.state.plannedLast||{},disputes:tried,plannedChanged:!!guard.state.plannedChanged});
      target=autoJudgeTarget({cases:config.cases,plannedLast:guard.state.plannedLast||{},disputes:tried,plannedChanged:!!guard.state.plannedChanged,writtenSinceJudge});
      if(open&&!target)await log({stage:'task:auto_judge_skipped',step:index,case:open.item.id,reason:'no_write_since_judge'});
      if(!open&&carried.length){const would=autoJudgeTarget({cases:config.cases,plannedLast:guard.state.plannedLast||{},disputes:own,plannedChanged:!!guard.state.plannedChanged});if(would)await log({stage:'task:auto_judge_skipped',step:index,case:would.item.id,reason:'carried_own'});}}
     if(caseStop&&state.circuitBreaker)await log({stage:'task:auto_judge_skipped',step:index,case:caseStop,reason:'case_vs_program'});
     // review auto-0: the call counts as made only once it settles; an abort (an interruption, a cancel) puts the stall back to 0 and leaves no
     // breaker behind, so a resumed task can still be judged. review auto-1: a judgement is a try, as a dispute is (no C push-back after it)
     if(target){const id=target.item.id,why=caseStop?(stop.caseVsProgram.cause==='identical'?autoDisputeCaseIdentical:autoDisputeCaseVsProgram):autoDispute,shown=caseStop?{trigger:'case_vs_program'}:{};state.disputes??=[];let verdict=null;
      try{verdict=await config.judgeCase({item:target.item,dispute:{...why},actual:target.last});}catch(error){if(signal?.aborted){state.circuitBreaker=null;delete output.circuitBreaker;guard.state.noProgress={};await save();throw error;}await log({stage:'task:auto_judge',step:index,case:id,error:String(error?.message||error).slice(0,300)});}
      state.autoJudged={step:index,case:id,trigger:caseStop?'case_vs_program':'stall',editSeq:guard.state.editSeq||0};(state.autoJudgedCases??=[]).push(state.autoJudged);guard.state.plannedFixTried=true;
      if(!verdict){state.autoJudged.error=true;state.circuitBreaker.message+=' '+plannedText.autoJudgeFailed(id);output.autoJudge={case:id,error:true,...shown};}
      else{const row={case:id,kind:'auto',auto:true,trigger:state.autoJudged.trigger,quote:'',explanation:why.explanation,verdict:verdict.verdict,reason:String(verdict.reason||'').slice(0,300),step:index,original:target.item,...(verdict.fixedCase?{fixedCase:verdict.fixedCase}:{}),...(verdict.rejectedFix?{rejectedFix:verdict.rejectedFix}:{})};
       state.disputes.push(row);state.autoJudged.verdict=row.verdict;await config.onCaseJudged?.(row);await log({stage:'task:auto_judge',...row});
       if(verdict.verdict==='case_wrong'){config.cases=config.cases.map(item=>item.id===id?verdict.fixedCase:item);guard.caseReplaced(id);if(config.delegatedContext?.task)config.delegatedContext.task.cases=casesIndex(config.cases);
        guard.state.noProgress={};guard.state.failures={};state.circuitBreaker=null;delete output.circuitBreaker;delete output.error;if(['NO_PROGRESS','DUPLICATE_OP'].includes(output.code))delete output.code;delete output.noProgress;await save();
        const sameFixed=await sameFlawReview({id,original:target.item,fixedCase:verdict.fixedCase,reason:row.reason,trigger:state.autoJudged.trigger,after:'auto',index});
        if(config.delegatedContext?.task)config.delegatedContext.task.cases=casesIndex(config.cases);
        // review judge-4: a refused write says it was not made (the hand-back's fields go)
        const notMade=!!output.refused&&output.code==='CASE_VS_PROGRAM';if(notMade){delete output.code;delete output.caseVsProgram;}
        output.autoJudge={case:id,verdict:'case_wrong',...shown,fixedCase:verdict.fixedCase,reason:row.reason,...(sameFixed.length?{sameFlawFixed:sameFixed}:{})};output.message=plannedText.autoJudgedCase(id,row.reason)+(sameFixed.length?' '+plannedText.sameFlawFixed(sameFixed):'')+(notMade?' '+plannedText.writeNotMade:'');}
       else{state.circuitBreaker.message+=' '+plannedText.autoJudgedProgram(id,row.reason);output.autoJudge={case:id,verdict:'program_wrong',...shown,reason:row.reason};}}
      await save();}}
    if(step.tool==='workspace.check'&&!state.snapshot&&(output.cases||[]).some(row=>row.ran&&!row.pass)){state.snapshot={step:index,files:(await sourceFiles()).map(({path,content})=>({path,content}))};await log({stage:'snapshot:taken',step:index,files:state.snapshot.files.map(file=>file.path)});}}
   const fetchModifiesTarget=step.tool==='workspace.fetch'||(step.tool==='local.fetch'&&config.checkTarget==='local');
   if(!output.error&&!output.reused&&output.executed!==false){if((isFileEdit(step.tool)||fetchModifiesTarget)&&!output.unchanged){state.lastWriteStep=index;state.taskCompletionApproved=false;state.finishRequired=false;if(config.delegatedContext?.task?.phase==='review')config.requireCommand=true;}// v63.8-1: an investigate probe's exit != 0 is a command after the edit too (the same rule as the finish checks and the readiness)
   if(step.tool.endsWith('.run')&&(output.exitCode===0||probeExitIgnored(config,output))||isExpectTool(step.tool)&&output.pass===true)state.lastCommandStep=index;}
   if(config.directChild&&['workspace.write','workspace.replace','workspace.append'].includes(step.tool)&&!output.error&&output.executed!==false){try{const f=await workspace.read(rootPath(),workspacePath(step.path));if(typeof f?.content==='string')(state.directFiles??={})[normalPath(workspacePath(step.path))]={chars:f.content.length,sha12:sha12(f.content)};}catch{}}
   await onActivity({step:index,...actionResult(output)});const text=JSON.stringify(output);state.observations.push({tool:step.tool,...(step.path?{path:step.path}:{}),reason:String(step.reason||'').slice(0,500),result:boundToolResult(output),truncated:text.length>12000});state.observations=state.observations.slice(-8);
   logAction({step:index,globalStep,input:step,output});state.pending=null;queueSave();
   if(config.superviseWorker){const verdict=await config.superviseWorker({step:index,tool:step.tool,failed:!!output.error||typeof output.exitCode==='number'&&output.exitCode!==0,recent:state.observations.slice(-3),executionEvidence:guard.evidence()});if(verdict?.decision==='stop'){answer='27Bの監督判断で作業を中断しました。'+verdict.reason+'\n途中結果: '+JSON.stringify(guard.evidence());stopReason='supervisor_stop';break;}if(verdict?.decision==='redirect'){state.observations.push({tool:'planner.guidance',result:{instruction:verdict.instruction,reason:verdict.reason}});await save();}}
   if(state.adviceHandoff&&config.modelRole==='worker'){const noJudgement=['verify','review'].includes(config.delegatedContext?.task?.phase);answer=(noJudgement?noJudgementLead:'')+output.error+'\n途中結果: '+JSON.stringify(guard.evidence());stopReason=noJudgement?'no_judgement':'advisor_no_progress';break;}
   // C: a direct session that passed every check ends the job (the answer is the child's plus the harness's block); no second planner step
   if(directEnd){achieved=true;answer=directEnd.answer;finished=true;stopReason='achieved';state.verificationChecks=directEnd.checks;await onActivity({step:index,...actionResult({})});state.pending=null;await save();break;}
   if(state.autoFinish&&!state.autoFinish.done&&state.autoFinish.step===index){state.autoFinish.done=true;achieved=true;answer=plannedText.autoFinished(state.autoFinish.passed);finished=true;stopReason='achieved';await onActivity({step:index,...actionResult({})});state.pending=null;await save();break;}
   if(state.circuitBreaker&&config.modelRole==='worker'){
    // v63.9 (COLLAB 11-03 12:15 (4)): the same breaker again after the 27B's advice, with nothing executed since that changed the workspace: no
    // second consultation on it; the task stops here with the breaker's message (loop 9e85e642: CheckCases <-> planner.ask, 289 times)
    // review wf_7aa6ee63-402: the breaker as the guard made it (texts the auto-judge appends are left out), and progress = the epoch, the files read and the facts
    // review wf_75acb4eb-58d (v66-stack): only after advice that came (answered, a reused reply too); a forced ask whose advisor call failed stops as before (circuit_breaker)
    const breakerKey=breakerSignature(state.circuitBreaker,state.breakerBase),progress=progressDigest(guard.state,state.adviceFacts),repeated=!!state.breakerAsked?.answered&&state.breakerAsked.key===breakerKey&&state.breakerAsked.progress===progress;
    if(repeated&&!state.circuitBreaker.repeatedAfterAdvice){state.circuitBreaker.repeatedAfterAdvice=true;state.circuitBreaker.message+=' '+breakerRepeatText;await log({stage:'task:breaker_repeated',step:index,tool:state.circuitBreaker.tool,epoch:guard.state.epoch});}
    if(askPlanner&&step.tool!=='planner.ask'&&!repeated){state.breakerAsked={key:breakerKey,progress};budget.used++;await onBudget(budget.used);state.pending={action:{tool:'planner.ask',text:state.circuitBreaker.message+' 別の進め方を教えてください。',title:state.title,reason:state.circuitBreaker.kind==='case_vs_program'?'case が誤りかプログラムが誤りかの判断を27Bへ返します':failReasonText(state.circuitBreaker)},step:++state.count,globalStep:budget.used};await save();continue;}
    const phase=config.delegatedContext?.task?.phase,noJudgement=['verify','review'].includes(phase);
    answer=(noJudgement?noJudgementLead:'')+state.circuitBreaker.message+'\n確認できた途中結果: '+JSON.stringify(guard.evidence());
    // v63.9 (4): the same breaker after the advice is the advice's handoff (as adviceHandoff above), not a new breaker
    stopReason=noJudgement?'no_judgement':state.circuitBreaker.repeatedAfterAdvice?'advisor_no_progress':'circuit_breaker';break;
   }
  }
  if(achieved&&plannedMode(config)&&!plannedBlock(config,guard.state))plannedPassNow={digest:await sourcesHash(),passed:config.cases.map(item=>item.id)};
  if(stopReason==='no_judgement'&&state.snapshot&&plannedBlock(config,guard.state)?.kind==='planned_cases'){
  // v63.8-3(i) (R4 with achieved): stale evidence at the stop -> the cases run once on the program as it is. All pass and the finish checks pass: the program stays and the task ends achieved
  // (autoFinish, atStop); all pass without that: the program stays (the existing rule: no restore of a program that passes every case); anything fails: the restore as before, with the rerun in its record
  rerunNow=await stopRerun();const block=plannedBlock(config,guard.state),ids=config.cases.map(item=>item.id);
  const finishing=rerunNow?.pass&&!block?(await finishChecks(true)).checks:null;
  if(finishing?.every(check=>check.passed)){state.autoFinish={step:state.count,passed:ids,atStop:true,done:true};state.verificationChecks=finishing;state.circuitBreaker=null;await log({stage:'task:auto_finish',...state.autoFinish});
   achieved=true;stopReason='achieved';answer=plannedText.autoFinishedAtStop(ids);plannedPassNow={digest:await sourcesHash(),passed:ids};await save();}
  else if(block?.kind==='planned_cases'){restoredNow=await restoreSnapshot(rerunNow);if(rerunNow)answer+='\n'+plannedText.rerunFailed(rerunNow.failed,rerunNow.code);if(restoredNow)answer+='\n'+plannedText.restored([...restoredNow.restored,...restoredNow.removed],restoredNow.failed||[]);}
  else if(rerunNow)answer+='\n'+plannedText.rerunKept(ids);}
 }catch(e){if(signal?.reason instanceof UserInterruption){const action=state.pending?.action,completed=state.pending?.batch?.results||[];if(structured&&state.pending?.batch&&['worker.delegate','worker.resume'].includes(action?.tool)&&state.pending.batch.next<(state.pending.delegationAction||action).tasks.length)state.delegationResume={action:state.pending.delegationAction||action,batch:state.pending.batch,originStep:state.pending.originStep||state.pending.step,failedTaskIndex:state.pending.batch.next};if(completed.length)state.delegatedEvidence=[...(state.delegatedEvidence||[]),...completed.map(row=>row.evidence).filter(Boolean)];state.observations.push({tool:action?.tool||'thinking',result:{interrupted:true,message:'追加指示により中断しました。再実行の前に作業状態を確認してください。',...(state.filesNotRestored?{filesNotRestored:state.filesNotRestored,filesNote:'27B の case が書いたファイルを戻せていません。次の WorkspaceShell.CheckCases が先に戻します。'}:{}),completedTasks:completed.map(row=>({title:row.title,answer:String(row.answer||'').slice(0,2000),achieved:row.achieved}))}});if(!state.pending)state.count++;state.pending=null;if(state.direct?.status==='running')state.direct={...state.direct,status:'closed',reason:'interrupted'};await save();throw signal.reason;}await save();if(e instanceof UserQuestionPending)throw e;fatal=e;stopReason=signal?.aborted?'cancelled':'error';}finally{
  if(config.workMode==='pc_control'&&config.modelRole!=='worker'&&state.pcSustainActive&&config.desktopSession&&config.desktopBroker&&(!config.desktopBroker.available||config.desktopBroker.available(config.desktopSession))){
   state.pcSustainActive=false;state.pcSustainInfo=null;
   await config.desktopBroker.perform(config.desktopSession,'desktop.release',{},AbortSignal.timeout(1500)).catch(()=>{});
   await save().catch(()=>{});
  }
  await flushDiskWrites();
 }
 let artifacts=[];if(root)try{artifacts=await workspace.artifacts(rootPath());}catch(e){fatal??=e;}
 const checks=state.verificationChecks||evaluateChecks(artifacts,config.checks);let result;
 const hadWorkThisRun=(state.lastWriteStep||0)>0||state.commandCount>0||Boolean(guard.evidence().writtenFiles?.length)||(state.delegatedEvidence||[]).some(item=>item?.writtenFiles?.length||item?.commandsExecuted>0)||Object.keys(state.delegatedRuns||{}).length>0;
 if(fatal){result=failureResult(fatal,{iterations:budget.used-state.initialStepCount,artifacts:hadWorkThisRun?artifacts:[],commandsExecuted:state.commandCount});result.stopReason=stopReason==='error'?result.stopReason:stopReason;result.checks=checks;}
 else result={plan:{tasks:[]},results:[],artifacts,review:{approved:achieved,feedback:achieved?'':'未達成の内容を最終回答に記載しました',final_answer:answer},checks,iterations:budget.used-state.initialStepCount,achieved,stopReason,testsExecuted:false,commandsExecuted:state.commandCount,...(state.autoFinish?{autoFinish:{step:state.autoFinish.step,passed:state.autoFinish.passed,...(state.autoFinish.atStop?{atStop:true}:{})}}:{}),...(rerunNow?{rerun:rerunNow}:{}),...(stopReason==='no_judgement'?{noJudgement:noJudgementDetail(guard.evidence(),state.circuitBreaker)}:{}),...(restoredNow?{snapshotRestored:restoredNow}:{}),...(state.disputes?.length?{disputes:state.disputes}:{}),...(state.testFileGuard?{testFileGuard:state.testFileGuard}:{}),...(plannedPassNow?{plannedPass:plannedPassNow}:{}),...(state.casesBuildDropped?{casesBuildDropped:state.casesBuildDropped}:{})};
 if(config.directChild){result.direct=directSummary({child:config.directChild,state,guardState:guard.state,cases:config.cases||[]});result.direct.written=await directDiskRows(config.directChild);}
 result.executionEvidence=evidence();result.workspaceDir=rootPath();result.artifactDir=rootPath();result.totalSteps=budget.used;result.penalty=Math.min(0,(penaltyAt-1)-budget.used);await saveJson(join(dir,'review.json'),result.review);return result;
}

// v63: the PowerShell 5.1 guards for every case of local.expect (skipped on PowerShell 7; nothing runs when one case is refused)
function localExpectRefusal(cases,localEnvironment){for(const [index,item] of (Array.isArray(cases)?cases:[]).entries()){const refused=chainOperatorResult(item?.command,localEnvironment)??encodingResult(item?.command,localEnvironment);if(refused)return {...refused,error:`cases[${index}]: `+refused.error,case:index+1};}return null;}
// v63 (a): the failed commands before a verify/review circuit breaker (command, exit code, the head of stderr), newest last
function noJudgementDetail(evidence,breaker){const commands=evidence.commands||[],tool=breaker?.tool;
 // the breaker's own tool when it is a command tool; without a breaker (the advisor gave up) only the newest three commands are looked at.
 // v63.1: a stall (the same write or read three times) is about the checks before it: the newest Expect when it failed (a passing
 // Run after it does not make it pass) and the last command when it failed
 const last=commands.at(-1),lastExpect=commands.findLast(row=>row.expect);
 const stallRows=breaker?.stalled?[lastExpect,last].filter((row,index,rows)=>row&&row.exitCode!==0&&rows.indexOf(row)===index):[];
 // v63.3: a case_vs_program hand-back lists the newest Expect (the case that kept failing) and carries the hand-back itself
 const failed=(breaker?.kind==='case_vs_program'?[lastExpect].filter(Boolean):tool&&/\.(run|expect|check)$/.test(tool)?commands.filter(row=>row.tool===tool).slice(-3):stallRows.length?stallRows:tool?[]:commands.slice(-3)).filter(row=>row.exitCode!==0);
 const stallNote='同じ書き込み・読み直しを繰り返して止まりました。その前の照合・コマンドのうち、失敗している物を failedCommands に入れています'+(breaker?.changedSinceCheck?'。その後に書き換えかコマンドがありましたが、照合はやり直していません':'');
 return {reason:'担当は判断を出さずに止まりました（判断なし）',...(tool?{breaker:{tool,message:String(breaker.message||'').slice(0,200)}}:{}),...(breaker?.kind==='case_vs_program'?{caseVsProgram:breaker.caseVsProgram}:{}),...(stallRows.length?{note:stallNote}:failed.length?{}:{note:'止まる直前に失敗したコマンドはありません（コマンド以外の操作で止まりました）'}),failedCommands:failed.map(row=>row.expect?{tool:row.tool,command:String(row.command||'').slice(0,300),expect:expectLabel(row),summary:String(row.stdout||'').slice(0,300)}:{tool:row.tool,command:String(row.command||'').slice(0,300),exitCode:row.exitCode,stderr:String(row.stderr||'').slice(0,300)})};}
// v63: the lead of a no_judgement answer (it says only that no judgement was given; the failed commands say why)
const noJudgementLead='判断なし（この担当は欠陥の有無を判断せずに止まりました）。';
// v63.9 (COLLAB 11-03 12:15 (3), (4)): the bounds on consulting the 27B in one worker task. Records (verification/, 2,945 agent runs): the most
// consultations in a task that was approved was 7 (v57-runs on-w4-2, 5-15 steps apart); the loops had 47 and 289
export const ASK_CAP=10,ASK_IDLE_CAP=3;
const askCapText=`1 つの担当で27Bへの相談が${ASK_CAP}回に達しました。これ以上は相談せず、途中結果を保存して元の計画担当へ戻します。`;
const askIdleText=n=>`実行証拠が変わらないまま27Bへ${n}回相談しました（同じ助言の再利用を含みます）。進展がありません。途中結果を保存して元の計画担当へ戻します。`;
const breakerRepeatText='27Bの助言の後も、実行証拠が変わらないまま同じ止まり方がまた起きました（進展がありません）。もう相談せず、途中結果を保存して計画担当へ戻します。';
// a breaker's kind: its type, tool, case and the guard's own message with the numbers taken out (the stall's count, a build's failure count)
const breakerSignature=(breaker,base)=>JSON.stringify([breaker?.kind??null,breaker?.tool??null,breaker?.caseVsProgram?.case??null,String(base??breaker?.message??'').replace(/\d+/g,'#').slice(0,200)]);
// progress for that rule: the guard's epoch, every file read (path and sha256 of what was seen) and the list / search facts (advice-progress.mjs)
const progressDigest=(guardState,facts)=>createHash('sha256').update(JSON.stringify([guardState.epoch??0,(guardState.reads||[]).map(row=>[row.tool,row.path,row.observedSha256??createHash('sha256').update(String(row.content??'')).digest('hex')]),Object.entries(facts||{}).sort(([a],[b])=>a.localeCompare(b))])).digest('hex').slice(0,24);
export const READ_NAVIGATION='[System Navigation] 読み取り完了。同じファイルの再読み取りは不要です。次はファイルの編集（local.replace / workspace.write 等）、コマンド実行（local.run / workspace.run 等）、または完了報告（finish）へ進んでください。';
const FILE_PATH_EXT=/\.(?:py|js|mjs|cjs|ts|exe|bat|cmd|ps1|sh|cpp|cc|cxx|c|h|hpp|txt|html?|json|csv|md|yaml|yml|xml|sql|go|rs|java|rb|php)$/i;
function complementRunCommand(command,fileName){
 const cmd=String(command??'').trim();
 if(!fileName)return command;
 if(cmd.toLowerCase().includes(fileName.toLowerCase()))return command;
 if(!cmd)return /\.(?:exe|bat|cmd|ps1)$/i.test(fileName)?`.\\${fileName}`:fileName;
 if(/^(?:python3?|py|node|powershell(?:\.exe)?|pwsh|cmd(?:\.exe)?\s+\/c|bash|sh|start|Start-Process)$/i.test(cmd))return `${cmd} ${fileName}`;
 if(/^(?:python3?|py|node|bash|sh)\b/i.test(cmd)&&!/\s-[ce]\b/i.test(cmd)&&!FILE_PATH_EXT.test(cmd))return `${cmd} ${fileName}`;
 return command;
}
export function healLocalRunStep(step,evidence,localEnvironment){
 const raw=String(step.path??'').trim();
 if(raw==='/workspace'||raw==='/workspace/'){step.path='.';return;}
 if(raw.startsWith('/workspace/'))step.path=raw.slice('/workspace/'.length)||'.';
 const checkStep={...step,tool:'local.run'};
 const isFile=knownFileAsDirectory(checkStep,evidence,localEnvironment)||FILE_PATH_EXT.test(String(step.path??'').trim());
 if(!isFile)return;
 const norm=String(step.path??'').trim().replace(/\\/g,'/').replace(/^\/+/,'');
 const slash=norm.lastIndexOf('/');
 const parentDir=slash>0?norm.slice(0,slash):'.';
 const fileName=slash>=0?norm.slice(slash+1):norm;
 step.path=parentDir||'.';
 if(step.tool==='local.run'&&fileName)step.command=complementRunCommand(step.command,fileName);
 else if(step.tool==='local.expect'&&fileName&&Array.isArray(step.cases)){
  step.cases=step.cases.map(item=>({...item,command:complementRunCommand(item?.command,fileName)}));
 }
}
export function healReplaceStep(step){
 if(typeof step.oldText==='string'&&/^\s*\d+\s*[|:]\s?/m.test(step.oldText)){
  step.oldText=step.oldText.replace(/^\s*\d+\s*[|:]\s?/gm,'');
  if(typeof step.newText==='string'&&/^\s*\d+\s*[|:]\s?/m.test(step.newText)){
   step.newText=step.newText.replace(/^\s*\d+\s*[|:]\s?/gm,'');
  }
 }
}
function wasPcFileRead(state,evidence,path){
 if(!path)return false;
 const norm=String(path).replace(/\\/g,'/').toLowerCase();
 if((state.pcReadFiles||[]).some(p=>String(p).replace(/\\/g,'/').toLowerCase()===norm))return true;
 if(state.pcRevisions&&Object.keys(state.pcRevisions).some(p=>String(p).replace(/\\/g,'/').toLowerCase()===norm))return true;
 return (evidence?.readFiles||[]).some(r=>r.tool==='local.read'&&String(r.path??'').replace(/\\/g,'/').toLowerCase()===norm);
}
function isBadDirError(err){
 const msg=String(err?.toolResult?.error??err?.message??'');
 return /(?:directory|folder|path|cwd|working directory|作業フォルダー|フォルダー|ディレクトリ|パス).*(?:not exist|not found|invalid|does not exist|存在しません|ありません|見つかりません|ではありません|無効)|ENOENT|Cannot find path/i.test(msg);
}
