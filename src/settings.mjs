import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { projectRoot, DEFAULT_SAMPLING, validateSampling } from './config.mjs';
import { saveJson } from './engine.mjs';
import { jobOptions } from './options.mjs';
const execute = promisify(execFile);
const conflict = message => Object.assign(Error(message), { status: 409 });
export class Settings {
  constructor(jobs, { root = projectRoot, restart = () => execute('systemctl', ['--user', 'restart', 'qwen27-model.service'], { timeout: 60000 }), readyTimeoutMs = 180000, pollMs = 1000 } = {}) {
    this.jobs = jobs; this.root = root; this.restart = restart; this.readyTimeoutMs = readyTimeoutMs; this.pollMs = pollMs;
  }
  async get() {
    const c = this.jobs.config;
    let actual = c.contextWindow;
    if (!this.jobs.reconfiguring) {
      try {
        const props = await this.jobs.model.props();
        actual = props.default_generation_settings?.n_ctx;
        if (!Number.isInteger(actual)) actual = c.contextWindow;
      } catch {
        actual = c.contextWindow;
      }
    }
    return {
      contextWindow: actual, maxIterations: c.maxIterations, maxTokens: c.maxTokens,
      reasoningEffort: c.reasoningEffort || 'none', reasoningBudgetTokens: c.reasoningBudgetTokens ?? -1,
      temperature: c.temperature ?? DEFAULT_SAMPLING.temperature,
      top_p: c.top_p ?? DEFAULT_SAMPLING.top_p,
      top_k: c.top_k ?? DEFAULT_SAMPLING.top_k,
      min_p: c.min_p ?? DEFAULT_SAMPLING.min_p,
      repeat_penalty: c.repeat_penalty ?? DEFAULT_SAMPLING.repeat_penalty,
      presence_penalty: c.presence_penalty ?? DEFAULT_SAMPLING.presence_penalty,
      frequency_penalty: c.frequency_penalty ?? DEFAULT_SAMPLING.frequency_penalty,
      reconfiguring: !!this.jobs.reconfiguring, maxContextWindow: 32768, maxAllowedIterations: null, penaltyStep: 20
    };
  }
  async writeContext(size) {
    const file = join(this.root, 'model-context.txt');
    await writeFile(file + '.tmp', String(size) + '\n', { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  async ready(size) {
    const until = Date.now() + this.readyTimeoutMs;
    do {
      try {
        const props = await this.jobs.model.props();
        if (props.default_generation_settings?.n_ctx === size) return;
      } catch {}
      await sleep(this.pollMs);
    } while (Date.now() < until);
    throw Error(`Model did not become ready with contextWindow=${size}`);
  }
  async update(input) {
    const jobs = this.jobs;
    if (jobs.reconfiguring || jobs.closing || jobs.active || jobs.pending?.length || [...jobs.jobs.values()].some(j => ['creating', 'queued', 'running'].includes(j.status))) throw conflict('Wait for all jobs to finish before changing settings');
    if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length ||
      Object.keys(input).some(key => !['contextWindow', 'maxIterations', 'maxTokens','reasoningEffort','reasoningBudgetTokens', ...Object.keys(DEFAULT_SAMPLING)].includes(key))) throw Error('Invalid settings fields');
    const next = {
      contextWindow: jobs.config.contextWindow, maxTokens: jobs.config.maxTokens,
      reasoningEffort: jobs.config.reasoningEffort || 'none', reasoningBudgetTokens: jobs.config.reasoningBudgetTokens ?? -1,
      temperature: jobs.config.temperature ?? DEFAULT_SAMPLING.temperature,
      top_p: jobs.config.top_p ?? DEFAULT_SAMPLING.top_p,
      top_k: jobs.config.top_k ?? DEFAULT_SAMPLING.top_k,
      min_p: jobs.config.min_p ?? DEFAULT_SAMPLING.min_p,
      repeat_penalty: jobs.config.repeat_penalty ?? DEFAULT_SAMPLING.repeat_penalty,
      presence_penalty: jobs.config.presence_penalty ?? DEFAULT_SAMPLING.presence_penalty,
      frequency_penalty: jobs.config.frequency_penalty ?? DEFAULT_SAMPLING.frequency_penalty,
      ...input, maxIterations: 0
    };
    if(!['none','low','medium','xhigh'].includes(next.reasoningEffort))throw Error('Invalid reasoningEffort');
    if(!Number.isInteger(next.reasoningBudgetTokens)||next.reasoningBudgetTokens< -1||next.reasoningBudgetTokens>8192)throw Error('Invalid reasoningBudgetTokens');
    validateSampling(next);
    if (!Number.isInteger(next.contextWindow) || next.contextWindow < 2048 || next.contextWindow > 32768) throw Error('contextWindow must be 2048–32768');
    jobOptions({contextWindow:next.contextWindow,maxTokens:next.maxTokens,maxIterations:0}, { ...jobs.config, contextWindow: next.contextWindow });
    jobs.reconfiguring = true;
    const previous = { contextWindow: jobs.config.contextWindow, maxIterations: jobs.config.maxIterations, maxTokens: jobs.config.maxTokens };
    const contextChanged = next.contextWindow !== previous.contextWindow;
    let previousContextFile;
    let contextWritten = false;
    try {
      if (contextChanged) {
        try { previousContextFile = await readFile(join(this.root, 'model-context.txt'), 'utf8'); }
        catch (e) { if (e.code !== 'ENOENT') throw e; }
        await this.writeContext(next.contextWindow);
        contextWritten = true;
        await this.restart();
        await this.ready(next.contextWindow);
      }
      await saveJson(join(this.root, 'runtime-settings.json'), next);
      Object.assign(jobs.config, next);
      return { ...next, reconfiguring: false, restarted: contextChanged };
    } catch (error) {
      if (contextChanged && contextWritten) {
        try {
          if (previousContextFile === undefined) await unlink(join(this.root, 'model-context.txt')).catch(e => { if (e.code !== 'ENOENT') throw e; });
          else await this.writeContext(Number(previousContextFile.trim()));
          await this.restart();
          await this.ready(previous.contextWindow);
        } catch (rollback) { throw Object.assign(Error(`Settings update failed: ${error.message}; model rollback also failed: ${rollback.message}`), { status: 503 }); }
      }
      throw Object.assign(Error(`Settings update failed and reverted: ${error.message}`), { status: 503 });
    } finally { jobs.reconfiguring = false; }
  }
}
