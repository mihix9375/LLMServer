export const MCP_TOOLS = [
  {
    name: 'qwen_health',
    description: 'Qwen27サーバーの稼働状態・機能一覧・共有PC待機状態（および任意でモデル性能）を取得する。',
    inputSchema: {
      type: 'object',
      properties: { includePerf: { type: 'boolean', description: 'true の場合は /models/perf も取得する' } },
    },
  },
  {
    name: 'qwen_windows',
    description: 'Windows デスクトップ上のウィンドウ一覧を取得する（query で部分一致絞り込み可）。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'タイトル部分一致または HWND 数値' } },
    },
  },
  {
    name: 'qwen_get_settings',
    description: '現在の gui-settings.json と（接続可能なら）サーバー側の /settings を取得する。',
    inputSchema: {
      type: 'object',
      properties: { includeServer: { type: 'boolean', description: '既定 true' } },
    },
  },
  {
    name: 'qwen_configure',
    description: 'GUI設定（gui-settings.json）およびサーバー設定（/settings）を変更する。',
    inputSchema: {
      type: 'object',
      properties: {
        workMode: { type: 'string', enum: ['standard', 'chat', 'coding', 'pc_control'] },
        modelRole: { type: 'string', enum: ['planner', 'worker'] },
        planMode: { type: 'boolean' },
        preset: { type: 'string', enum: ['code', 'balanced', 'creative'] },
        contextWindow: { type: 'integer' },
        maxTokens: { type: 'integer' },
        reasoningEffort: { type: 'string', enum: ['none', 'low', 'medium', 'xhigh'] },
        reasoningBudgetTokens: { type: 'integer' },
        temperature: { type: 'number' },
        pcEnabled: { type: 'boolean' },
        pcWindowTitle: { type: 'string' },
        localCliEnabled: { type: 'boolean' },
        localWorkdir: { type: 'string' },
        workspaceEnabled: { type: 'boolean' },
        runOnPc: { type: 'boolean' },
        syncGui: { type: 'boolean', description: '既定 true' },
        localOnly: { type: 'boolean', description: 'true の場合はサーバーへ送らずローカル設定のみ保存' },
      },
    },
  },
  {
    name: 'qwen_run_job',
    description: 'Qwen27 にジョブを依頼する。wait=false なら即座に job ID を返し、wait=true なら完了または waiting_user まで待つ。',
    inputSchema: {
      type: 'object',
      required: ['goal'],
      properties: {
        goal: { type: 'string', description: 'Qwen への依頼内容' },
        workMode: { type: 'string', enum: ['standard', 'chat', 'coding', 'pc_control'] },
        modelRole: { type: 'string', enum: ['planner', 'worker'] },
        planMode: { type: 'boolean' },
        pc: { type: 'boolean', description: 'PC画面操作を許可するか' },
        window: { type: 'string', description: '操作対象ウィンドウタイトルまたは HWND' },
        sharedDesktop: { type: 'boolean', description: 'GUI側の共有PC待機セッションを使う' },
        localCli: { type: 'boolean', description: 'ローカルPCのCLI/ファイル操作を許可するか' },
        conversationId: { type: 'string', description: '継続する会話 ID' },
        parentJobId: { type: 'string', description: '親ジョブ ID' },
        wait: { type: 'boolean', description: 'true なら完了または waiting_user まで待機（既定 true）' },
        timeoutSec: { type: 'number', description: 'wait=true 時の待機上限秒（既定 120）' },
        saveOutput: { type: 'boolean', description: '完了時に downloads/<id> へ保存するか' },
      },
    },
  },
  {
    name: 'qwen_job_status',
    description: '指定ジョブの詳細（質問 waiting_user・進捗・最終回答）を取得する。id 省略時は一覧を返す。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ジョブ UUID（省略で一覧）' },
        full: { type: 'boolean', description: 'true の場合は全 activity を取得' },
      },
    },
  },
  {
    name: 'qwen_answer_job',
    description: 'waiting_user 状態のジョブ（User.Ask）に回答を送る。questionId 省略時は自動取得する。',
    inputSchema: {
      type: 'object',
      required: ['id', 'answer'],
      properties: {
        id: { type: 'string' },
        answer: { type: 'string' },
        questionId: { type: 'string', description: '省略時は現在の job.question.id を自動参照' },
      },
    },
  },
  {
    name: 'qwen_interrupt_job',
    description: '実行中ジョブへ追加指示（割り込みメッセージ）を送る。',
    inputSchema: {
      type: 'object',
      required: ['id', 'text'],
      properties: { id: { type: 'string' }, text: { type: 'string' } },
    },
  },
  {
    name: 'qwen_cancel_job',
    description: '実行中・待機中ジョブをキャンセルする。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
    },
  },
  {
    name: 'qwen_conversations',
    description: '会話一覧、または指定 conversationId の履歴（Qwen の発言・結果）を取得する。',
    inputSchema: {
      type: 'object',
      properties: { conversationId: { type: 'string' } },
    },
  },
];
