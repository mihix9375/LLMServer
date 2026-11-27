export const WORK_MODES = Object.freeze(['standard', 'chat', 'coding', 'pc_control']);

const CHAT_TOOLS = new Set([
  'workspace.list',
  'workspace.read',
  'workspace.ocr',
  'workspace.view_image',
  'web.search',
  'text.classify',
  'user.ask',
  'finish',
]);

const PC_CONTROL_TOOLS = new Set([
  'desktop.observe',
  'desktop.screenshot',
  'desktop.zoom',
  'desktop.video',
  'desktop.click',
  'desktop.click_at',
  'desktop.drag',
  'desktop.type',
  'desktop.key',
  'desktop.hold_key',
  'desktop.sustain',
  'desktop.release',
  'desktop.scroll',
  'desktop.sequence',
  'workspace.view_image',
  'user.ask',
  'finish',
]);

export function isValidWorkMode(mode)
{
  return typeof mode === 'string' && WORK_MODES.includes(mode);
}

function capMaxTokens(target, contextWindow)
{
  const upper = Math.min(8192, Math.max(128, contextWindow - 512));
  return Math.max(128, Math.min(target, upper));
}

export function workModeDefaults(mode, config = {})
{
  if (!isValidWorkMode(mode) || mode === 'standard') return {};
  const ctx = Number.isInteger(config.contextWindow) ? config.contextWindow : 8192;
  if (mode === 'chat')
  {
    return {
      contextWindow: ctx,
      maxTokens: capMaxTokens(640, ctx),
      reasoningEffort: 'none',
      reasoningBudgetTokens: 0,
      temperature: 0.35,
      top_p: 0.88,
      top_k: 20,
      min_p: 0.06,
      repeat_penalty: 1.02,
      presence_penalty: 0.0,
      frequency_penalty: 0.0,
      planMode: false,
    };
  }
  if (mode === 'coding')
  {
    const effort = config.reasoningEffort && config.reasoningEffort !== 'none' ? config.reasoningEffort : 'medium';
    const budget = Number.isInteger(config.reasoningBudgetTokens) && config.reasoningBudgetTokens >= 0 ? config.reasoningBudgetTokens : 1024;
    return {
      contextWindow: ctx,
      maxTokens: capMaxTokens(6144, ctx),
      reasoningEffort: effort,
      reasoningBudgetTokens: budget,
      temperature: 0.05,
    };
  }
  return {
    contextWindow: ctx,
    maxTokens: capMaxTokens(1536, ctx),
    reasoningEffort: 'none',
    reasoningBudgetTokens: 0,
    temperature: 0.1,
    top_k: 20,
    execution: 'workspace',
    planMode: false,
  };
}

export function filterToolsForWorkMode(mode, available)
{
  if (mode === 'chat') return available.filter(tool => CHAT_TOOLS.has(tool));
  if (mode === 'pc_control') return available.filter(tool => PC_CONTROL_TOOLS.has(tool));
  return available;
}

export function workModeCatalog()
{
  return [
    {
      id: 'standard',
      label: '標準',
      description: '通常のバランス設定・全ツール利用',
    },
    {
      id: 'chat',
      label: 'チャット専用',
      description: '思考なし・ネイティブ会話ストリーミングで、短くテンポよく共感や反論も交えて正確に応答',
    },
    {
      id: 'coding',
      label: 'コーディング用',
      description: '大きいコンテキストと大きい出力枠で実装・検証を実行',
    },
    {
      id: 'pc_control',
      label: 'ゲーム・PC操作用',
      description: '思考ターン無し(none)＋CNN/OCRハイブリッドで、連続思考と高速PC操作を両立',
    },
  ];
}
