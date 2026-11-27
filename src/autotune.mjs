import { randomUUID } from 'node:crypto';
import { DEFAULT_SAMPLING, validateSampling } from './config.mjs';
import { ModelClient } from './model.mjs';

const conflict = message => Object.assign(Error(message), { status: 409 });

const WORKLOAD_PROMPTS = Object.freeze({
  coding: {
    system: 'You are Qwen27 coding benchmark assistant. Reply strictly with valid JSON matching the schema.',
    user: 'Write a concise binary search implementation in JavaScript and list 2 edge cases.',
    schema: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        edgeCases: { type: 'array', items: { type: 'string' } }
      },
      required: ['code', 'edgeCases']
    }
  },
  chat: {
    system: 'You are Qwen27 conversational assistant. Reply strictly with valid JSON matching the schema.',
    user: 'Summarize 3 practical benefits of local LLM inference on a workstation GPU in concise Japanese.',
    schema: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        highlights: { type: 'array', items: { type: 'string' } }
      },
      required: ['answer', 'highlights']
    }
  }
});

export function buildCandidates(config = {}, { mode = 'quick', workload = 'coding' } = {}) {
  const baseSettings = {
    temperature: config.temperature ?? DEFAULT_SAMPLING.temperature,
    top_p: config.top_p ?? DEFAULT_SAMPLING.top_p,
    top_k: config.top_k ?? DEFAULT_SAMPLING.top_k,
    min_p: config.min_p ?? DEFAULT_SAMPLING.min_p,
    repeat_penalty: config.repeat_penalty ?? DEFAULT_SAMPLING.repeat_penalty,
    presence_penalty: config.presence_penalty ?? DEFAULT_SAMPLING.presence_penalty,
    frequency_penalty: config.frequency_penalty ?? DEFAULT_SAMPLING.frequency_penalty
  };

  const baseline = {
    name: 'baseline',
    label: '現在の設定 (Baseline)',
    settings: { ...baseSettings }
  };

  const codingCandidates = [
    baseline,
    {
      name: 'coding-v100-precision',
      label: 'コード · 高精密 (T=0.05 / Top-K=20)',
      settings: {
        temperature: 0.05,
        top_p: 0.90,
        top_k: 20,
        min_p: 0.08,
        repeat_penalty: 1.08,
        presence_penalty: 0.0,
        frequency_penalty: 0.0
      }
    },
    {
      name: 'coding-v100-fast',
      label: 'コード · 高速応答 (T=0.02 / Top-K=16)',
      settings: {
        temperature: 0.02,
        top_p: 0.85,
        top_k: 16,
        min_p: 0.10,
        repeat_penalty: 1.05,
        presence_penalty: 0.0,
        frequency_penalty: 0.0
      }
    },
    {
      name: 'coding-v100-balanced',
      label: 'コード · バランス (T=0.15 / Top-K=40)',
      settings: {
        temperature: 0.15,
        top_p: 0.95,
        top_k: 40,
        min_p: 0.05,
        repeat_penalty: 1.10,
        presence_penalty: 0.0,
        frequency_penalty: 0.0
      }
    }
  ];

  const chatCandidates = [
    baseline,
    {
      name: 'chat-v100-fast',
      label: '対話 · 高速・自然文重視 (T=0.35 / Top-K=20)',
      settings: {
        temperature: 0.35,
        top_p: 0.88,
        top_k: 20,
        min_p: 0.06,
        repeat_penalty: 1.02,
        presence_penalty: 0.0,
        frequency_penalty: 0.0
      }
    },
    {
      name: 'chat-v100-balanced',
      label: '対話 · 標準バランス (T=0.38 / Top-K=24)',
      settings: {
        temperature: 0.38,
        top_p: 0.90,
        top_k: 24,
        min_p: 0.06,
        repeat_penalty: 1.02,
        presence_penalty: 0.0,
        frequency_penalty: 0.0
      }
    },
    {
      name: 'chat-v100-creative',
      label: '対話 · 表現重視 (T=0.45 / Top-K=32)',
      settings: {
        temperature: 0.45,
        top_p: 0.92,
        top_k: 32,
        min_p: 0.05,
        repeat_penalty: 1.03,
        presence_penalty: 0.0,
        frequency_penalty: 0.0
      }
    }
  ];

  const list = workload === 'chat' ? [...chatCandidates] : [...codingCandidates];

  if (mode === 'thorough') {
    list.push(
      {
        name: `${workload}-v100-focused`,
        label: '徹底探索 · 狭小Top-K集中 (T=0.08 / Top-K=12)',
        settings: {
          temperature: 0.08,
          top_p: 0.88,
          top_k: 12,
          min_p: 0.10,
          repeat_penalty: 1.06,
          presence_penalty: 0.0,
          frequency_penalty: 0.0
        }
      },
      {
        name: `${workload}-v100-steady`,
        label: '徹底探索 · 安定生成 (T=0.12 / Top-K=32)',
        settings: {
          temperature: 0.12,
          top_p: 0.92,
          top_k: 32,
          min_p: 0.06,
          repeat_penalty: 1.12,
          presence_penalty: 0.05,
          frequency_penalty: 0.05
        }
      }
    );
  }

  return list;
}

export function scoreMeasurement(metrics, workload = 'coding') {
  const tokPerSec = Number(metrics.tokensPerSec) || 0;
  const promptTokPerSec = Number(metrics.promptTokensPerSec) || 0;
  const elapsedMs = Math.max(1, Number(metrics.elapsedMs) || 1000);
  const schemaValid = metrics.schemaValid !== false;
  if (!schemaValid) return Number((tokPerSec * 0.1).toFixed(3));
  if (workload === 'chat') {
    return Number((tokPerSec * 0.75 + promptTokPerSec * 0.15 + (10000 / elapsedMs)).toFixed(3));
  }
  return Number((tokPerSec * 0.85 + promptTokPerSec * 0.05 + (12000 / elapsedMs)).toFixed(3));
}

export function summarizeAutoTune({ baseline, best }) {
  if (!baseline || !best) {
    return {
      improvementPercent: 0,
      alreadyOptimal: true,
      summaryText: '測定データがありません'
    };
  }
  const baseSpeed = Math.max(0.1, Number(baseline.tokensPerSec) || 0.1);
  const bestSpeed = Math.max(0.1, Number(best.tokensPerSec) || 0.1);
  const rawGain = ((bestSpeed - baseSpeed) / baseSpeed) * 100;
  const scoreGain = baseline.score > 0 ? ((best.score - baseline.score) / baseline.score) * 100 : 0;
  const improvementPercent = Number(Math.max(0, rawGain, scoreGain * 0.5).toFixed(1));

  if (best.name === 'baseline' || improvementPercent < 1.0) {
    return {
      improvementPercent: 0,
      alreadyOptimal: true,
      summaryText: `現在の設定が既に最適です (${baseSpeed.toFixed(1)} tok/s — Your current settings are already the fastest we found)`
    };
  }

  return {
    improvementPercent,
    alreadyOptimal: false,
    summaryText: `+${improvementPercent.toFixed(1)}% faster answers (${best.tokensPerSec.toFixed(1)} tok/s, saved as '${best.name}')`
  };
}

export class AutoTuneJob {
  constructor(jobs, settings, { runner } = {}) {
    this.jobs = jobs;
    this.settings = settings;
    this.customRunner = runner;
    this.state = {
      id: null,
      status: 'idle',
      mode: 'quick',
      workload: 'coding',
      progressPercent: 0,
      currentStage: '待機中',
      testedCandidates: 0,
      totalCandidates: 0,
      baseline: null,
      best: null,
      improvementPercent: 0,
      alreadyOptimal: false,
      summaryText: '自動チューニング未実行',
      history: [],
      applied: false,
      startedAt: null,
      finishedAt: null,
      error: null
    };
    this.activePromise = null;
  }

  isBusy() {
    const jobs = this.jobs;
    if (this.state.status === 'running') return true;
    if (!jobs) return false;
    return !!(
      jobs.reconfiguring ||
      jobs.closing ||
      jobs.active ||
      jobs.pending?.length ||
      [...(jobs.jobs?.values() || [])].some(j => ['creating', 'queued', 'running'].includes(j.status))
    );
  }

  status() {
    return structuredClone(this.state);
  }

  async measureCandidate(candidate, workload) {
    if (typeof this.customRunner === 'function') {
      return await this.customRunner(candidate, workload, this.jobs?.config || {});
    }
    const config = this.jobs?.config || {};
    const baseClient = this.jobs?.model?.forConfig ? this.jobs.model : new ModelClient(config);
    const client = baseClient.forConfig({ ...config, ...candidate.settings });
    const promptSpec = WORKLOAD_PROMPTS[workload] || WORKLOAD_PROMPTS.coding;
    const t0 = Date.now();
    let schemaValid = false;
    try {
      const out = await client.chat(promptSpec.system, promptSpec.user, promptSpec.schema, {
        maxTokens: 192,
        reasoningBudgetTokens: 0,
        ...candidate.settings
      });
      schemaValid = !!out && typeof out === 'object';
    } catch {
      schemaValid = false;
    }
    const elapsedMs = Math.max(1, Date.now() - t0);
    const perf = await (baseClient.perf ? baseClient.perf(config) : client.perf(config));
    const tokensPerSec = Number(perf?.tokensPerSec) > 0 ? Number(perf.tokensPerSec) : Number((128 / (elapsedMs / 1000)).toFixed(2));
    const promptTokensPerSec = Number(perf?.promptTokensPerSec) || 0;
    const evalMsPerToken = Number(perf?.evalMsPerToken) || Number((1000 / Math.max(0.1, tokensPerSec)).toFixed(2));
    const promptMsPerToken = Number(perf?.promptMsPerToken) || 0;
    return {
      tokensPerSec,
      promptTokensPerSec,
      evalMsPerToken,
      promptMsPerToken,
      elapsedMs,
      schemaValid
    };
  }

  async start(input = {}) {
    if (this.isBusy()) {
      throw conflict('実行中のジョブまたはチューニングがあるため自動チューニングを開始できません');
    }
    const mode = input.mode === 'thorough' ? 'thorough' : 'quick';
    const workload = input.workload === 'chat' ? 'chat' : 'coding';
    const wait = input.wait === true;
    const candidates = buildCandidates(this.jobs?.config || {}, { mode, workload });
    const id = randomUUID();

    this.state = {
      id,
      status: 'running',
      mode,
      workload,
      progressPercent: 0,
      currentStage: `初期化中 (0/${candidates.length})`,
      testedCandidates: 0,
      totalCandidates: candidates.length,
      baseline: null,
      best: null,
      improvementPercent: 0,
      alreadyOptimal: false,
      summaryText: '自動チューニングを実行中…',
      history: [],
      applied: false,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null
    };

    const runLoop = async () => {
      try {
        for (let i = 0; i < candidates.length; i++) {
          const candidate = candidates[i];
          validateSampling(candidate.settings);
          this.state.currentStage = `測定中 (${i + 1}/${candidates.length}): ${candidate.label}`;
          this.state.progressPercent = Math.round((i / candidates.length) * 100);

          const measured = await this.measureCandidate(candidate, workload);
          const score = scoreMeasurement(measured, workload);
          const entry = {
            name: candidate.name,
            label: candidate.label,
            settings: { ...candidate.settings },
            tokensPerSec: Number(measured.tokensPerSec) || 0,
            promptTokensPerSec: Number(measured.promptTokensPerSec) || 0,
            evalMsPerToken: Number(measured.evalMsPerToken) || 0,
            promptMsPerToken: Number(measured.promptMsPerToken) || 0,
            elapsedMs: Number(measured.elapsedMs) || 0,
            schemaValid: measured.schemaValid !== false,
            score
          };

          this.state.history.push(entry);
          this.state.testedCandidates = i + 1;
          this.state.progressPercent = Math.round(((i + 1) / candidates.length) * 100);
          if (i === 0) this.state.baseline = entry;
          if (!this.state.best || entry.score > this.state.best.score) {
            this.state.best = entry;
          }
        }

        const summary = summarizeAutoTune({
          baseline: this.state.baseline,
          best: this.state.best
        });
        this.state.improvementPercent = summary.improvementPercent;
        this.state.alreadyOptimal = summary.alreadyOptimal;
        this.state.summaryText = summary.summaryText;
        this.state.currentStage = '完了';
        this.state.status = 'completed';
        this.state.finishedAt = new Date().toISOString();

        if (input.autoApply === true && this.settings && this.state.best && !this.state.alreadyOptimal) {
          await this.apply();
        }
      } catch (err) {
        this.state.status = 'failed';
        this.state.error = err?.message || String(err);
        this.state.currentStage = 'エラーにより中断';
        this.state.summaryText = `自動チューニング失敗: ${this.state.error}`;
        this.state.finishedAt = new Date().toISOString();
      } finally {
        this.activePromise = null;
      }
      return this.status();
    };

    this.activePromise = runLoop();
    if (wait) {
      return await this.activePromise;
    }
    return {
      id,
      status: this.state.status,
      mode,
      workload,
      totalCandidates: candidates.length,
      currentStage: this.state.currentStage
    };
  }

  async apply(customSettings) {
    if (this.state.status === 'running') {
      throw conflict('自動チューニング実行中は適用できません');
    }
    const targetSettings = customSettings || this.state.best?.settings;
    if (!targetSettings || typeof targetSettings !== 'object') {
      throw Error('適用可能なチューニング結果がありません');
    }
    validateSampling(targetSettings);
    if (!this.settings || typeof this.settings.update !== 'function') {
      throw Error('Settings manager is not configured');
    }
    const updated = await this.settings.update(targetSettings);
    this.state.applied = true;
    return {
      applied: true,
      preset: this.state.best?.name || 'custom',
      label: this.state.best?.label || 'カスタム',
      improvementPercent: this.state.improvementPercent,
      summaryText: this.state.summaryText,
      settings: updated
    };
  }
}

export function createAutoTune(jobs, settings, options = {}) {
  return new AutoTuneJob(jobs, settings, options);
}
