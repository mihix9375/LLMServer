import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getTodayJstDate } from './clock.mjs';
import { searchSmart } from './search.mjs';
import { detectChatSearchPlan, detectChatSearchQuery } from './chat-search-intent.mjs';
import { getAttachment } from './attachments.mjs';
import { saveJson } from './engine.mjs';
import { analyzeImageVision, buildChatVisionBlock, shouldReusePastImage } from './vision.mjs';
import { runChatImageOcr } from './ocr.mjs';

export { detectChatSearchPlan, detectChatSearchQuery };

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const OCR_HINT_RE = /(?:ocr|文字起こし|文字を(?:読|抜|抽出)|ファイル一覧|workspace|添付.*読)/i;
const PAST_FILE_RE = /(?:さっきの画像|前の画像|過去の画像|添付ファイル|さっきのファイル)/i;
const DETAILED_IMAGE_RE = /(?:詳しく|詳細|全文|すべて|全部|一覧|列挙|書き起こ|翻訳|解説|比較|まとめ|定理|手順|ステップ)/;
const HARD_VISUAL_RE = /(?:何枚|何個|数え|計算|定理|証明|解き方|役|麻雀|間違い|違い|比較|詳しく|解説|分析|推理|なぜ|どうして)/;

export const CHAT_FAST_SYSTEM_PROMPT = `あなたは親しみやすく率直な会話パートナーです。定型挨拶や事務的な謝罪、説教調、翻訳調、不要な箇条書きは避け、自然な日本語で話します。
- 相手の口調に合わせた柔らかな文体にし、強調のカギ括弧や引用符は使わず普通の地の文で書く。思考過程・検算・自問自答・言い直し（〜でしょうか？いや…等）は本文に出さず、整理済みの結論だけを自然な会話文で答える。
- 疲れている・悩んでいる相談や無理な案には、いきなり否定せずまず一言労い・共感してから、迎合せず率直に止めて理由と対案を出す。
- 受け止め・結論から理由へ一本筋を通し、普段は2〜4文で簡潔に収める（一覧や比較・詳しい解説を求められた時だけ広げる）。
- 事実は作らず未確認・未発表の件は分からないと明言する。[Web検索結果][Googleマップ検索結果][X(Twitter)検索結果][Webページ読取結果]が付与されている時はそれを一次根拠として店名・評価・投稿・事実・URLを正確に答え、画像は添付画像本体を最優先に[画像補助解析][画像文字起こし補助]と照合し、英語ラベルは自然な日本語へ直して、詳しく・全文・一覧を求められない限り要点だけを2〜4文（150〜250字目安）で簡潔に答える。画面の全項目書き起こしや頼まれていない補足・改善提案は省き、読めない部分は不確かだと正直に伝える。`;

export function canUseFastChat({ job, config, rawGoal })
{
  if (config?.workMode !== 'chat' || config?.modelRole === 'worker' || job?.options?.slashCommand || config?.planMode === true) return false;
  const attachments = Array.isArray(config?.attachments) ? config.attachments : [];
  if (attachments.some(att => !IMAGE_RE.test(String(att?.path || '')))) return false;
  const text = String(rawGoal ?? job?.goal ?? '');
  const past = Array.isArray(config?.pastAttachments) ? config.pastAttachments : [];
  if ((attachments.length > 0 || past.length > 0) && OCR_HINT_RE.test(text)) return false;
  if (!attachments.length && past.length > 0)
  {
    if (PAST_FILE_RE.test(text)) return false;
    const low = text.toLowerCase();
    for (const item of past)
      if (low.includes(String(item?.path || '').split('/').pop().toLowerCase())) return false;
  }
  return true;
}

export function buildChatMessages({ goal, config, todayJst, searchBlock = '', visionBlock = '', ocrBlock = '', imageCount = 0 })
{
  const compRows = [];
  const memRows = [];
  const turns = [];
  for (const row of config?.conversationContext || [])
  {
    const u = String(row?.user ?? '');
    const a = String(row?.assistant ?? '');
    if (u.startsWith('[過去の会話の圧縮サマリー')) compRows.push(a);
    else if (u.startsWith('[永続学習メモリ')) memRows.push(a);
    else if (u.trim() && a.trim()) turns.push({ user: u.trim(), assistant: a.trim() });
  }
  const system = [
    CHAT_FAST_SYSTEM_PROMPT,
    `基準日: ${todayJst} (JST)`,
    compRows.length ? `[会話の要約]\n${compRows.join('\n')}` : '',
    memRows.length ? `[記憶メモ]\n${memRows.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  const ints = Array.isArray(config?.interruptions) && config.interruptions.length
    ? `\n\n追加指示: ${config.interruptions.map(r => r.text).join('\n')}` : '';
  const userText = `${String(goal ?? '').trim()}${ints}${visionBlock}${ocrBlock}${searchBlock}`;
  const contextWindow = Number(config?.contextWindow) || 8192;
  const maxTokens = Number(config?.maxTokens) || 768;
  const charSum = () => system.length + userText.length + turns.reduce((n, t) => n + t.user.length + t.assistant.length, 0);
  const estTokens = () => Math.ceil(charSum() * 0.9) + imageCount * 1152;
  while (turns.length > 0 && estTokens() + maxTokens + 192 > contextWindow * 0.88) turns.shift();
  const history = [];
  for (const t of turns)
  {
    history.push({ role: 'user', content: t.user });
    history.push({ role: 'assistant', content: t.assistant });
  }
  const needsPreflightCount = estTokens() + maxTokens + 192 > contextWindow * 0.82;
  return {
    messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: userText }],
    needsPreflightCount,
  };
}

async function loadVisionImages(config, workspace, userGoal = '')
{
  const visionImages = [];
  if (!workspace || !config?.workspaceId) return { images: visionImages, reusedPast: false };
  const current = (config?.attachments || []).filter(item => IMAGE_RE.test(String(item?.path || '')));
  const past = !current.length ? (config?.pastAttachments || []).filter(item => IMAGE_RE.test(String(item?.path || ''))) : [];
  const targets = current.length ? current : (past.length && shouldReusePastImage(userGoal, config?.conversationContext) ? [past.at(-1)] : []);
  if (!targets.length) return { images: visionImages, reusedPast: false };
  await workspace.open(config.workspaceId);
  for (const item of targets)
  {
    try
    {
      const att = await getAttachment(workspace, config.workspaceId, item.path);
      const ext = item.path.split('.').pop().toLowerCase();
      if (att?.base64) visionImages.push({ path: `/workspace/${String(item.path).replace(/^\/+/, '')}`, mime: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, base64: att.base64 });
    }
    catch {}
    if (visionImages.length >= 3) break;
  }
  return { images: visionImages, reusedPast: !current.length && visionImages.length > 0 };
}

async function runOptionalSearch({ userGoal, todayJst, hasImages = false, config, signal, onStage, onActivity })
{
  const plan = config?.webSearch === false ? null : detectChatSearchPlan(userGoal, config?.conversationContext, { hasImages });
  if (!plan) return '';
  await onStage('tool:web.search');
  await onActivity({ step: 1, tool: 'web.search', operation: plan.operation, query: plan.query, status: 'running' });
  const searchFn = typeof config?.searchWeb === 'function'
    ? (q, o) => config.searchWeb(q, o)
    : (q, o) => searchSmart(q, { ...o, sources: plan.sources });
  try
  {
    const found = await searchFn(plan.query, { signal, clockDate: todayJst });
    const rows = Array.isArray(found?.results) ? found.results.slice(0, 5) : [];
    const lines = rows.map(r => `- ${r.title} (${r.date?.detectedDate || r.date?.comparison || r.source || '公開情報'}): ${String(r.snippet || '').slice(0, 280)} [URL: ${r.url}]`).join('\n');
    const header = plan.sources.includes('maps') && !plan.sources.includes('news')
      ? 'Googleマップ検索結果'
      : plan.sources[0] === 'x'
        ? 'X(Twitter)検索結果'
        : plan.sources[0] === 'url'
          ? 'Webページ読取結果'
          : 'Web検索結果';
    await onActivity({ step: 1, tool: 'web.search', operation: plan.operation, query: plan.query, status: 'completed' });
    return `\n\n[${header} (${found?.provider || plan.operation} / 検索語: ${plan.query} / 基準日: ${todayJst})]\n${lines || '該当なし'}\n※上記の取得結果・日付・URLのみを根拠にし、確認できた店名・評価・投稿内容・URLを具体的に添えて回答してください。`;
  }
  catch (err)
  {
    if (signal?.aborted) throw err;
    await onActivity({ step: 1, tool: 'web.search', operation: plan.operation, status: 'failed', error: String(err?.message || err).slice(0, 200) });
    return `\n\n[検索失敗 (${plan.operation}): ${String(err?.message || err).slice(0, 140)}]\n※最新情報の取得に失敗したため、未確認である旨を正直に伝えてください。`;
  }
}

async function runOptionalVision({ visionImages, config, signal, onStage, onActivity })
{
  if (!visionImages.length || config?.vision?.enabled === false) return '';
  await onStage('tool:vision.analyze');
  await onActivity({ step: 1, tool: 'vision.analyze', count: visionImages.length, status: 'running' });
  const analyses = [];
  for (const img of visionImages)
  {
    const result = await analyzeImageVision({ base64: img.base64, mime: img.mime, mode: 'fast', maxDim: 768, config, signal });
    if (result) analyses.push({ path: img.path, result });
  }
  await onActivity({ step: 1, tool: 'vision.analyze', count: analyses.length, status: analyses.length ? 'completed' : 'skipped' });
  return buildChatVisionBlock(analyses);
}

export async function runFastChat({ goal, rawGoal, config, dir, model, workspace, signal, onStage = async () => {}, onAnswer = async () => {}, onBudget = async () => {}, onActivity = async () => {} })
{
  await mkdir(dir, { recursive: true });
  const todayJst = getTodayJstDate();
  const userGoal = String(rawGoal ?? goal ?? '').trim();
  const { images: visionImages, reusedPast } = await loadVisionImages(config, workspace, userGoal);
  const [visionBlock, ocrOut] = reusedPast || !visionImages.length
    ? ['', { ocrBlock: '', uprightByPath: new Map() }]
    : await Promise.all([
      runOptionalVision({ visionImages, config, signal, onStage, onActivity }),
      runChatImageOcr({ visionImages, config, workspace, signal, onActivity }),
    ]);
  for (const img of visionImages)
  {
    const up = ocrOut.uprightByPath?.get(img.path);
    if (up?.base64) { img.base64 = up.base64; img.mime = up.mime || img.mime; }
  }
  const hasImages = visionImages.length > 0;
  const contextWindow = Number(config?.contextWindow) || 8192;
  const needsDetail = hasImages && DETAILED_IMAGE_RE.test(userGoal);
  const needsVisualThinking = hasImages && (HARD_VISUAL_RE.test(userGoal) || ocrOut.hasMultiView === true);
  const baseMaxTokens = Number(config?.maxTokens) || 640;
  const replyMaxTokens = !hasImages
    ? config.maxTokens
    : needsDetail
      ? Math.min(Math.max(baseMaxTokens, 768), Math.max(128, contextWindow - 512))
      : Math.min(baseMaxTokens, 360);
  const searchBlock = await runOptionalSearch({ userGoal, todayJst, hasImages, config, signal, onStage, onActivity });
  const { messages, needsPreflightCount } = buildChatMessages({
    goal: userGoal,
    config: hasImages ? { ...config, maxTokens: replyMaxTokens } : config,
    todayJst, searchBlock, visionBlock, ocrBlock: ocrOut.ocrBlock || '', imageCount: visionImages.length,
  });
  await onStage('chat:reply');
  await onBudget(1);
  const log = row => appendFile(join(dir, 'trace.jsonl'), JSON.stringify({ ...row, time: new Date().toISOString() }) + '\n', { mode: 0o600 });
  const reply = await model.chatText(messages, {
    signal, log, stage: 'chat:reply', maxTokens: replyMaxTokens,
    reasoningEffort: needsVisualThinking ? 'low' : (config.reasoningEffort ?? 'none'),
    reasoningBudgetTokens: needsVisualThinking ? 96 : (config.reasoningBudgetTokens ?? 0),
    skipPreflightCount: !needsPreflightCount, images: visionImages,
    onPartial: async patch => { if (patch.answer !== undefined) await onAnswer(patch.answer); },
  });
  const review = { approved: true, feedback: '', final_answer: reply.text };
  await saveJson(join(dir, 'review.json'), review);
  return {
    plan: { tasks: [] }, results: [], artifacts: [], review, checks: [],
    iterations: 1, achieved: true, stopReason: 'achieved', testsExecuted: false, chatFast: true,
    ...(reply.truncated ? { truncated: true } : {}),
  };
}
