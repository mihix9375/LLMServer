// Resume ledger (H1): the planner may not keep resuming a delegated task whose failure has not changed.
// A failure's fingerprint is what the failure says, not when it happened: the stop reason, the last command with its
// exit code and the start of its stderr, the set of files written and the checks that failed. Reads, advice, refused
// edits and re-running the same command into the same error leave it unchanged, so such resumes count as no progress
// (9 jobs had 345 resumes; f72788ed made 207 in 177 minutes). Replay of 548 resumes: 429 refused, 7 (1.6 %) of them
// would have changed the failure; v48-h1-replay.json.
export const RESUME_STALL_COUNT=4,RESUME_STALL_STEPS=30,RESUME_STALLS_PER_JOB=3;
const head=text=>String(text??'').replace(/\s+/g,' ').trim().slice(0,200);
export function resumeFingerprint(result){
 const last=(result?.evidence?.commands||[]).at(-1);
 return JSON.stringify([result?.stopReason??null,last?[last.command,last.exitCode,head(last.expect?last.stdout:last.stderr)]:null,[...new Set((result?.evidence?.writtenFiles||[]).map(row=>row.path))].sort(),(result?.checks||[]).filter(row=>row.passed===false).map(row=>[row.type,row.path]).sort()]);
}
// Reviewers that give the same verdict each time vary only in punctuation ("修正が必要です。" / "修正が必要。").
const answerKey=answer=>String(answer??'').replace(/\s+/g,'').slice(0,100);
/**
 * Records that the planner wants to resume taskId, whose latest failed result is `result`, and returns the streak.
 * The resume is refused (stalled) on the 4th consecutive resume of the same unchanged failure when the 8B spent
 * at least 30 steps on it, or gave the same answer each time (a reviewer that stops after one step).
 * `iterations` in a task result is cumulative over its resumed runs, so only the difference counts.
 */
export function recordResume(ledger,taskId,result){
 const fingerprint=resumeFingerprint(result),iterations=Number(result?.iterations)||0,answer=answerKey(result?.answer),previous=ledger[taskId];
 const steps=previous&&iterations>=previous.iterations?iterations-previous.iterations:iterations,same=previous?.fingerprint===fingerprint;
 const entry=ledger[taskId]={fingerprint,iterations,answer,count:same?previous.count+1:1,steps:(same?previous.steps:0)+steps,sameAnswers:same&&previous.answer===answer?previous.sameAnswers+1:1};
 return {...entry,stalled:entry.count>=RESUME_STALL_COUNT&&(entry.steps>=RESUME_STALL_STEPS||entry.sameAnswers>=RESUME_STALL_COUNT)};
}
/** What counts as something new after a refusal: a successful edit (guard.state.writes only grows on a successful write, so a read-only command does not count), a user answer, or a new user instruction (interruption). */
export const resumeNews=(guardState,state,config)=>({edits:guardState.writes.length,answered:(state.answeredQuestions||[]).length,interruptions:(config.interruptions||[]).length});
/** Records a refused resume; true when this job has now refused RESUME_STALLS_PER_JOB times, which closes delegation too. Mutates state. */
export function blockResume(state,taskId,news){
 state.resumeBlocked={taskId,...news};state.resumeStalls={count:(state.resumeStalls?.count||0)+1,answered:news.answered,interruptions:news.interruptions};
 return state.resumeStalls.count>=RESUME_STALLS_PER_JOB;
}
/**
 * Lifts what something new has made obsolete and returns whether delegation is still closed. Mutates state.
 * A refused resume lifts on a new plan (no pending delegation), a successful edit, a user answer or a new instruction;
 * the lifted task starts a new streak but keeps its iteration baseline, so only new 8B steps count.
 * The per-job close lifts only on a user answer or a new instruction.
 */
export function liftResumeBlocks(state,news){
 const changed=mark=>mark.edits!==news.edits||mark.answered!==news.answered||mark.interruptions!==news.interruptions;
 if(state.resumeBlocked&&(!state.delegationResume||changed(state.resumeBlocked))){const entry=state.resumeLedger?.[state.resumeBlocked.taskId];if(entry)state.resumeLedger[state.resumeBlocked.taskId]={iterations:entry.iterations};state.resumeBlocked=null;}
 if(state.resumeStalls&&(state.resumeStalls.answered!==news.answered||state.resumeStalls.interruptions!==news.interruptions))state.resumeStalls=null;
 return (state.resumeStalls?.count||0)>=RESUME_STALLS_PER_JOB;
}
