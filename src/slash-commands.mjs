export const SLASH_COMMANDS = Object.freeze([
  { name: 'plan', usage: '/plan <task>', description: '実装前に調査・変更手順・検証計画を作成 (Direct 27B)', kind: 'task', requiresArg: true },
  { name: 'goal', usage: '/goal <task>', description: '検証完了まで自律ループで徹底遂行', kind: 'task', requiresArg: true },
  { name: 'compact', usage: '/compact [focus]', description: '会話コンテキストを要約・圧縮して引き継ぐ', kind: 'action', requiresArg: false },
  { name: 'grill-me', usage: '/grill-me <topic>', description: '実装前に設計の曖昧さを質問で洗い出す', kind: 'task', requiresArg: true },
  { name: 'boost', usage: '/boost <task>', description: '深い推論・多角検証で高品質に解決', kind: 'task', requiresArg: true },
  { name: 'teamwork', usage: '/teamwork <task>', description: '設計→実装→検証の工程分離で自己完結実行 (Direct 27B)', kind: 'task', requiresArg: true },
  { name: 'learn', usage: '/learn [list|delete <id>|<note>]', description: 'プロジェクト知見・ルールを永続メモリへ保存', kind: 'action', requiresArg: false },
  { name: 'browser', usage: '/browser <task>', description: 'Web検索・URL取得・ブラウザ操作を優先して調査/実行', kind: 'task', requiresArg: true },
  { name: 'schedule', usage: '/schedule [list|cancel <id>|in 10m <task>|every 1h <task>]', description: 'ワンショット/定期実行ジョブの登録・管理', kind: 'action', requiresArg: false },
  { name: 'clear', usage: '/clear', description: '現在の会話をクリアして新規スレッド開始', kind: 'action', requiresArg: false },
  { name: 'status', usage: '/status [id]', description: 'API・モデル・スケジュール・ジョブ状態を表示', kind: 'action', requiresArg: false },
  { name: 'help', usage: '/help', description: '利用可能な agy / ワークスペースコマンド一覧を表示', kind: 'action', requiresArg: false },
  { name: 'mode', usage: '/mode <standard|chat|coding|pc_control>', description: '動作モードを切り替え', kind: 'setting', requiresArg: true },
  { name: 'effort', usage: '/effort <none|low|medium|xhigh>', description: '推論負荷 (reasoningEffort) を変更', kind: 'setting', requiresArg: true },
]);

export const TASK_SLASH_NAMES = Object.freeze(['plan', 'goal', 'grill-me', 'boost', 'teamwork', 'browser']);

const DIRECTIVES = Object.freeze({
  plan: {
    prefix: '【/plan モード (Direct 27B)】\nまず対象ファイル・設定・既存テストを調査し、変更対象ファイル・関数・変更順序・検証コマンド・想定リスクを整理した実行計画を立ててから進めてください。',
  },
  goal: {
    prefix: '【/goal モード (完遂優先)】\n途中妥協せず、ビルド・単体テスト・実動作検証がすべて通るまで自律的に原因調査・修正・再テストをやり抜いてください。',
    efficiencyThreshold: 50,
  },
  'grill-me': {
    prefix: '【/grill-me モード (設計インタビュー)】\nいきなり実装・変更へ進まず、仕様の曖昧さ・選択肢・トレードオフ・リスクを特定し、意思決定が必要な点を選択肢付きで明確に質問してください。',
  },
  boost: {
    prefix: '【/boost モード (高精度推論・徹底検証)】\n根本原因の分析・エッジケース・境界条件・他機能への波及を多角的に点検し、最小差分で破綻のない実装と完全な検証を行ってください。',
    efficiencyThreshold: 40,
    reasoningEffort: 'medium',
  },
  teamwork: {
    prefix: '【/teamwork モード (工程分離 Direct 27B)】\n1) Architect（設計・境界整理）、2) Implementer（最小実装）、3) Verifier（テスト・エッジケース・回帰確認）の順に役割を明確に分けて順次完遂し、最後に自己レビュー結果を報告してください。',
  },
  browser: {
    prefix: '【/browser モード (Web・X・Googleマップ・画面調査優先)】\nWeb.Search(text)（通常Web検索、X検索 "x: 語"、Googleマップ "maps: 場所/店名"、ニュース "news: 語"、URL本文取得）・デスクトップ/ブラウザ確認を積極的に使い、一次事実と出典URLを確認してから回答してください。',
  },
});

export function slashCommandCatalog()
{
  return SLASH_COMMANDS.map(item => ({ ...item }));
}

export function parseSlashPrompt(rawText)
{
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed.startsWith('/')) return null;
  const idx = trimmed.search(/\s/);
  const head = (idx === -1 ? trimmed : trimmed.slice(0, idx)).toLowerCase();
  const cmd = head.slice(1);
  if (!cmd) return null;
  const arg = idx === -1 ? '' : trimmed.slice(idx + 1).trim();
  return { command: cmd, arg };
}

export function applySlashDirective(goal, options = {})
{
  let cmd = typeof options?.slashCommand === 'string' ? options.slashCommand.trim().toLowerCase() : '';
  let body = String(goal ?? '');
  if (!cmd)
  {
    const parsed = parseSlashPrompt(body);
    if (parsed && TASK_SLASH_NAMES.includes(parsed.command))
    {
      cmd = parsed.command;
      body = parsed.arg || body;
    }
  }
  const spec = DIRECTIVES[cmd];
  if (!spec) return { goal: String(goal ?? ''), optionsPatch: {}, slashCommand: null };
  const optionsPatch = { slashCommand: cmd };
  if (spec.efficiencyThreshold) optionsPatch.efficiencyThreshold = options?.efficiencyThreshold ?? spec.efficiencyThreshold;
  if (spec.reasoningEffort && (!options?.reasoningEffort || options.reasoningEffort === 'none'))
    optionsPatch.reasoningEffort = spec.reasoningEffort;
  const nextGoal = body.startsWith(spec.prefix) ? body : `${spec.prefix}\n\n${body}`;
  return { goal: nextGoal, optionsPatch, slashCommand: cmd };
}
