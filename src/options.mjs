import {checkAdapter} from './adapters.mjs';
import {DEFAULT_SAMPLING, validateSampling} from './config.mjs';
import {isValidWorkMode, workModeDefaults} from './work-modes.mjs';
import {TASK_SLASH_NAMES} from './slash-commands.mjs';
export function jobOptions(input = {}, config) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('options must be an object');
  const allowed = ['maxIterations', 'contextWindow', 'maxTokens', 'checks', 'parentJobId', 'conversationId', 'execution', 'desktopSession','useSharedDesktop','modelRole','lora','adapter','workerAdapter','selfMaintenance','planMode','workMode','reasoningEffort','reasoningBudgetTokens','slashCommand','efficiencyThreshold', ...Object.keys(DEFAULT_SAMPLING)];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw Error('Unknown job option');
  if (input.workMode !== undefined && !isValidWorkMode(input.workMode)) throw Error('Unknown workMode');
  const mode = input.workMode ?? 'standard';
  const modeDefaults = workModeDefaults(mode, config);
  const merged = { ...modeDefaults, ...input };
  if (mode === 'chat' && !input.slashCommand)
  {
    merged.reasoningEffort = 'none';
    merged.reasoningBudgetTokens = 0;
  }
  if (mode === 'pc_control')
  {
    merged.execution = 'workspace';
    merged.planMode = false;
    merged.reasoningEffort = 'none';
    merged.reasoningBudgetTokens = 0;
  }
  validateSampling(merged);
  const out = {
    maxIterations: 0,
    contextWindow: merged.contextWindow ?? config.contextWindow ?? 8192,
    maxTokens: merged.maxTokens ?? config.maxTokens,
    checks: merged.checks ?? [],
  };
  if (input.workMode !== undefined) out.workMode = mode;
  for (const key of Object.keys(DEFAULT_SAMPLING)) {
    if (merged[key] !== undefined) out[key] = merged[key];
  }
  if (merged.reasoningEffort !== undefined) {
    if (!['none', 'low', 'medium', 'xhigh'].includes(merged.reasoningEffort)) throw Error('Invalid reasoningEffort');
    out.reasoningEffort = merged.reasoningEffort;
  }
  if (merged.reasoningBudgetTokens !== undefined) {
    if (!Number.isInteger(merged.reasoningBudgetTokens) || merged.reasoningBudgetTokens < -1 || merged.reasoningBudgetTokens > 8192) throw Error('Invalid reasoningBudgetTokens');
    out.reasoningBudgetTokens = merged.reasoningBudgetTokens;
  }
  if(merged.modelRole!==undefined){if(!['planner','worker'].includes(merged.modelRole))throw Error('Invalid modelRole');out.modelRole=merged.modelRole;}
  const worker=config.modelProfiles?.worker;
  if(merged.adapter!==undefined){if(merged.modelRole!=='worker'||merged.lora!==undefined)throw Error('Named LoRA requires worker role and cannot mix with lora IDs');out.adapter=checkAdapter(worker,merged.adapter);}
  if(merged.workerAdapter!==undefined){if(merged.modelRole==='worker'||!worker?.enabled)throw Error('workerAdapter requires a planner with an enabled worker');out.workerAdapter=checkAdapter(worker,merged.workerAdapter);}
  if(merged.modelRole==='worker'&&merged.lora===undefined)out.adapter??=checkAdapter(worker,worker?.defaultAdapter??'none');
  if(merged.modelRole!=='worker'&&worker?.enabled)out.workerAdapter??=checkAdapter(worker,worker.defaultAdapter??'none');
  if(merged.lora!==undefined){
    if(merged.modelRole!=='worker' || !Array.isArray(merged.lora) || merged.lora.length>8 || merged.lora.some(row=>!row || Object.keys(row).some(key=>!['id','scale'].includes(key)) || !Number.isInteger(row.id) || row.id<0 || !Number.isFinite(row.scale) || row.scale<0 || row.scale>2) || new Set(merged.lora.map(row=>row.id)).size!==merged.lora.length)throw Error('Invalid worker LoRA selection');
    out.lora=merged.lora.map(({id,scale})=>({id,scale}));
  }
  if(merged.execution!==undefined){if(!['artifacts','workspace'].includes(merged.execution))throw Error('Unknown execution mode');out.execution=merged.execution;}
  if(merged.selfMaintenance!==undefined)out.selfMaintenance=!!merged.selfMaintenance;
  if(input.slashCommand!==undefined){if(typeof input.slashCommand!=='string'||!TASK_SLASH_NAMES.includes(input.slashCommand))throw Error('Invalid slashCommand');out.slashCommand=input.slashCommand;}
  if(input.efficiencyThreshold!==undefined){if(!Number.isInteger(input.efficiencyThreshold)||input.efficiencyThreshold<5||input.efficiencyThreshold>200)throw Error('Invalid efficiencyThreshold');out.efficiencyThreshold=input.efficiencyThreshold;}
  if(merged.planMode!==undefined){out.planMode=!!merged.planMode;if(out.planMode)out.requireTaskDecomposition=true;}
  if(merged.desktopSession!==undefined){if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(merged.desktopSession) || out.execution!=='workspace')throw Error('Invalid desktop session');out.desktopSession=merged.desktopSession;}
  if(merged.useSharedDesktop!==undefined)out.useSharedDesktop=!!merged.useSharedDesktop;
  if (input.parentJobId !== undefined) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.parentJobId)) throw Error('Invalid parentJobId');
    out.parentJobId = input.parentJobId;
  }
  if(input.conversationId!==undefined){if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.conversationId))throw Error('Invalid conversationId');out.conversationId=input.conversationId;}
  if(input.maxIterations!==undefined&&(!Number.isSafeInteger(input.maxIterations)||input.maxIterations<0))throw Error('maxIterations must be a non-negative legacy value; step limits are disabled');
  if (!Number.isInteger(out.contextWindow) || out.contextWindow < 2048 || out.contextWindow > (config.contextWindow ?? 8192)) throw Error('contextWindow exceeds loaded model capacity; change /settings first');
  if (!Number.isInteger(out.maxTokens) || out.maxTokens < 128 || out.maxTokens > 8192 || out.maxTokens + 256 >= out.contextWindow) throw Error('Invalid maxTokens for contextWindow');
  if (!Array.isArray(out.checks) || out.checks.length > 16) throw Error('checks must have at most 16 items');
  for (const check of out.checks) {
    if (!['file_exists', 'file_contains', 'file_absent'].includes(check?.type) || typeof check.path !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,160}$/.test(check.path) || check.path.split('/').some(x => !x || x.startsWith('.'))) throw Error('Invalid acceptance check');
    if (check.type === 'file_contains' && (typeof check.text !== 'string' || !check.text || check.text.length > 2000)) throw Error('file_contains requires text of 1–2000 characters');
  }
  return out;
}
export function evaluateChecks(artifacts, checks = []) {
  return checks.map(check => {
    const file = artifacts.find(x => x.path === check.path);
    if(check.type==='file_absent')return {...check,passed:false,error:'Absence requires a live filesystem check'};
    return { ...check, passed: !!file && (check.type === 'file_exists' || file.content.includes(check.text)) };
  });
}
