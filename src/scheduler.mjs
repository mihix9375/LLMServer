import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_SCHEDULES = 50;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000 };

export function parseScheduleSpec(rawSpec, nowMs = Date.now())
{
  const spec = String(rawSpec ?? '').trim().toLowerCase();
  const onceMatch = spec.match(/^in\s+(\d+)\s*([smh])$/);
  if (onceMatch)
  {
    const amount = Number(onceMatch[1]);
    if (!Number.isFinite(amount) || amount < 1) throw Error('Schedule delay must be >= 1');
    const intervalMs = amount * UNIT_MS[onceMatch[2]];
    if (intervalMs < 5000 || intervalMs > 7 * 86_400_000) throw Error('One-shot delay must be between 5s and 7d');
    return { kind: 'once', intervalMs, spec: `in ${amount}${onceMatch[2]}`, nextRunAt: new Date(nowMs + intervalMs).toISOString() };
  }
  const recurMatch = spec.match(/^every\s+(\d+)\s*([mh])$/);
  if (recurMatch)
  {
    const amount = Number(recurMatch[1]);
    const intervalMs = amount * UNIT_MS[recurMatch[2]];
    if (!Number.isFinite(intervalMs) || intervalMs < 60_000 || intervalMs > 7 * 86_400_000)
      throw Error('Recurring interval must be between 1m and 7d');
    return { kind: 'interval', intervalMs, spec: `every ${amount}${recurMatch[2]}`, nextRunAt: new Date(nowMs + intervalMs).toISOString() };
  }
  throw Error('Schedule spec must be "in <N><s|m|h>" or "every <N><m|h>"');
}

export class JobScheduler
{
  constructor(dataDir, { onTrigger, tickMs = 1000 } = {})
  {
    this.dataDir = dataDir;
    this.filePath = dataDir ? join(dataDir, 'schedules.json') : null;
    this.onTrigger = onTrigger;
    this.tickMs = tickMs;
    this.items = [];
    this._queue = Promise.resolve();
    this._timer = null;
    this._ticking = false;
  }

  _enqueue(fn)
  {
    const next = this._queue.catch(() => {}).then(fn);
    this._queue = next.catch(() => {});
    return next;
  }

  async init()
  {
    if (this.filePath)
    {
      await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      try
      {
        const parsed = JSON.parse(await readFile(this.filePath, 'utf8'));
        if (Array.isArray(parsed?.items)) this.items = parsed.items.filter(x => x && typeof x.id === 'string' && typeof x.goal === 'string');
      }
      catch (e)
      {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    this.start();
    return this;
  }

  start()
  {
    if (this._timer || !this.onTrigger) return;
    this._timer = setInterval(() => { this.tick().catch(() => {}); }, this.tickMs);
    this._timer.unref?.();
  }

  close()
  {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }

  async _save()
  {
    if (!this.filePath) return;
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.tmp`;
    await writeFile(tmp, JSON.stringify({ items: this.items }, null, 2), { mode: 0o600 });
    await rename(tmp, this.filePath);
  }

  list()
  {
    return this.items.map(item => ({ ...item }));
  }

  async create({ spec, goal, options = {}, conversationId } = {})
  {
    const cleanGoal = String(goal ?? '').trim();
    if (!cleanGoal || cleanGoal.length > 6000) throw Error('Schedule goal must contain 1-6000 characters');
    const parsed = parseScheduleSpec(spec);
    return this._enqueue(async () =>
    {
      const activeCount = this.items.filter(x => x.status === 'active').length;
      if (activeCount >= MAX_SCHEDULES) throw Error('Maximum active schedules reached');
      const item = {
        id: randomUUID().slice(0, 8),
        spec: parsed.spec,
        kind: parsed.kind,
        intervalMs: parsed.intervalMs,
        goal: cleanGoal,
        options: options && typeof options === 'object' ? { ...options } : {},
        ...(conversationId ? { conversationId } : {}),
        status: 'active',
        runCount: 0,
        nextRunAt: parsed.nextRunAt,
        lastRunAt: null,
        lastJobId: null,
        createdAt: new Date().toISOString(),
      };
      this.items.push(item);
      await this._save();
      return { ...item };
    });
  }

  async remove(id)
  {
    const key = String(id ?? '').trim();
    if (!key) return false;
    return this._enqueue(async () =>
    {
      const before = this.items.length;
      this.items = this.items.filter(x => x.id !== key);
      if (this.items.length === before) return false;
      await this._save();
      return true;
    });
  }

  async tick(nowMs = Date.now())
  {
    if (this._ticking || !this.onTrigger) return;
    this._ticking = true;
    try
    {
      const due = this.items.filter(x => x.status === 'active' && Date.parse(x.nextRunAt) <= nowMs);
      for (const item of due)
      {
        await this._enqueue(async () =>
        {
          const live = this.items.find(x => x.id === item.id);
          if (!live || live.status !== 'active' || Date.parse(live.nextRunAt) > nowMs) return;
          live.runCount = (live.runCount || 0) + 1;
          live.lastRunAt = new Date(nowMs).toISOString();
          if (live.kind === 'once') live.status = 'completed';
          else live.nextRunAt = new Date(nowMs + live.intervalMs).toISOString();
          try
          {
            const job = await this.onTrigger({ ...live });
            if (job?.id) live.lastJobId = job.id;
          }
          catch (e)
          {
            live.lastError = e.message;
          }
          await this._save();
        });
      }
    }
    finally
    {
      this._ticking = false;
    }
  }
}
