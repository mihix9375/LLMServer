import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_UNITS = ['qwen27-model.service', 'qwen-worker-model.service'];

export class ModelManager
{
  constructor({ units = DEFAULT_UNITS, exec = (cmd, args) => execFileAsync(cmd, args, { timeout: 60000 }) } = {})
  {
    this.units = [...units];
    this.exec = exec;
    this._queue = Promise.resolve();
  }

  _serialize(fn)
  {
    const next = this._queue.catch(() => {}).then(fn);
    this._queue = next.catch(() => {});
    return next;
  }

  async runSystemctl(action, units = this.units)
  {
    const args = ['--user', action, ...units];
    try
    {
      const { stdout, stderr } = await this.exec('/usr/bin/systemctl', args);
      return { ok: true, stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
    }
    catch (e)
    {
      return { ok: false, code: e.code, stdout: (e.stdout || '').trim(), stderr: (e.stderr || '').trim(), message: e.message };
    }
  }

  async status()
  {
    const unitsStatus = {};
    let allActive = true;
    let anyActive = false;

    for (const unit of this.units)
    {
      const res = await this.runSystemctl('is-active', [unit]);
      const state = res.stdout || (res.ok ? 'active' : 'inactive');
      unitsStatus[unit] = state;
      if (state === 'active') anyActive = true;
      else allActive = false;
    }

    return {
      active: allActive,
      partial: anyActive && !allActive,
      units: unitsStatus
    };
  }

  async start()
  {
    return this._serialize(async () =>
    {
      const res = await this.runSystemctl('start', this.units);
      if (!res.ok) throw Error('Failed to start model services: ' + (res.stderr || res.message));
      return this.status();
    });
  }

  async stop()
  {
    return this._serialize(async () =>
    {
      const res = await this.runSystemctl('stop', this.units);
      if (!res.ok) throw Error('Failed to stop model services: ' + (res.stderr || res.message));
      return this.status();
    });
  }

  async restart()
  {
    return this._serialize(async () =>
    {
      const res = await this.runSystemctl('restart', this.units);
      if (!res.ok) throw Error('Failed to restart model services: ' + (res.stderr || res.message));
      return this.status();
    });
  }
}
