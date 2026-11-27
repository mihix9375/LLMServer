// Collapse cumulative worker snapshots for transport. The latest snapshot for each
// delegation already contains its full task timeline; sending earlier copies adds
// quadratic JSON without adding any information to the desktop UI.
// The task list (workerTasks) and the design (workerDesign) are per-batch snapshots
// too, repeated on every resume row (7-18 KB each), so they follow the same rule.
const snapshots = [['workerActivity', Array.isArray], ['workerTasks', Array.isArray], ['workerDesign', value => value != null]];
export function projectJobForApi(job, { full = false } = {}) {
  if (!Array.isArray(job?.activity)) return job;
  const activity = job.activity.map(row => ({ ...row }));
  const batch = (row, i) => {
    const origin = row.resumedFromStep ?? row.step;
    // Without a stable batch identity, do not merge snapshots from separate rows.
    return origin == null ? `row:${i}` : `step:${origin}`;
  };
  for (const [field, present] of snapshots) {
    const latest = new Map();
    for (let i = 0; i < activity.length; i++) {
      const row = activity[i];
      if (!present(row[field])) continue;
      if (row.tool !== 'worker.delegate' && row.tool !== 'worker.session') continue;
      latest.set(batch(row, i), i);
    }
    for (let i = 0; i < activity.length; i++) {
      const row = activity[i];
      if (!present(row[field])) continue;
      if (latest.get(batch(row, i)) !== i) delete row[field];
    }
  }
  if (!full) {
    for (const row of activity) {
      if (Array.isArray(row.workerActivity) && row.workerActivity.length > 50) {
        const total = row.workerActivity.length;
        row.workerActivityTrimmed = true;
        row.workerActivityTotalCount = total;
        row.workerActivityOmittedCount = total - 50;
        row.workerActivity = row.workerActivity.slice(-50);
      }
    }
  }
  return { ...job, activity };
}

// Long conversations approached the desktop UI's 8 MiB limit (024b1bb9: 7.69 MB before S0, 4.41 MB with v47's interim step).
// S0b (v53, Windows chose F4): a finished job that is not the last one keeps only the rows that carry its task list
// (workerTasks: the latest delegation row of each batch after projectJobForApi), reduced to what the conversation view shows;
// the job says activityOmitted with the original activityCount. The last job, once finished, drops only the 8B step logs, as
// older jobs did in v47. Rows that lost their 8B log say workerActivityOmitted with the original count, so the GUI fetches
// GET /jobs/:id (always the whole job) when one is opened. Running and waiting jobs are never reduced.
// 024b1bb9: 4.41 MB -> 1.28 MB (v53-s0b-measure.json).
const finished = new Set(['completed', 'failed', 'cancelled']);
const omittedLog = row => Array.isArray(row.workerActivity) ? { workerActivityOmitted: true, workerActivityOmittedCount: row.workerActivityTotalCount ?? row.workerActivity.length } : {};
function omitWorkerActivity(job) {
  if (!Array.isArray(job?.activity)) return job;
  return { ...job, activity: job.activity.map(row => {
    if (!Array.isArray(row.workerActivity)) return row;
    const { workerActivity, workerActivityTrimmed, workerActivityTotalCount, ...rest } = row;
    return { ...rest, ...omittedLog(row) };
  }) };
}
function keepTaskLists(job) {
  if (!Array.isArray(job?.activity) || !job.activity.length) return job;
  // projectJobForApi keeps each batch's latest workerTasks and latest workerActivity separately: a resume cut off before its
  // first 8B step leaves the log on an earlier row (024b1bb9/f72788ed: log on step 191, tasks on 209). The marker comes from
  // the batch's log row, so the kept task row still tells the GUI there is a log to fetch (review of v53, 2026-10-25).
  const batch = row => row.resumedFromStep ?? row.step, logs = new Map();
  for (const row of job.activity) if (Array.isArray(row.workerActivity)) logs.set(batch(row), row);
  const activity = job.activity.filter(row => Array.isArray(row.workerTasks)).map(row => ({
    step: row.step, tool: row.tool, ...(row.operation ? { operation: row.operation } : {}), status: row.status,
    workerTasks: row.workerTasks, ...omittedLog(Array.isArray(row.workerActivity) ? row : logs.get(batch(row)) ?? row) }));
  return { ...job, activity, activityOmitted: true, activityCount: job.activity.length };
}

export function projectConversationForApi(conversation) {
  if (!Array.isArray(conversation?.jobs)) return conversation;
  const last = conversation.jobs.length - 1;
  return { ...conversation, jobs: conversation.jobs.map((job, i) => {
    const projected = projectJobForApi(job);
    if (!finished.has(job?.status)) return projected;
    return i === last ? omitWorkerActivity(projected) : keepTaskLists(projected);
  }) };
}
