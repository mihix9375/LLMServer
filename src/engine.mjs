import { mkdir, writeFile, rename, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { native } from './native.mjs';
import { evaluateChecks } from './options.mjs';
import { chatTitle } from './chat-title.mjs';
import {resolveAdapter} from './adapters.mjs';
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const text = { type: 'string' };
const taskId = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,24}$' };
const roles = ['implementer', 'tester', 'researcher'];
export const planSchema = (maxTasks, includeTitle = true) => object({ ...(includeTitle ? { title: { type: 'string', minLength: 1, maxLength: 40 } } : {}), tasks: { type: 'array', minItems: 1, maxItems: maxTasks, items: object({
  id: taskId, role: { type: 'string', enum: roles }, instruction: text, acceptance: text,
  depends_on: { type: 'array', items: taskId },
}) } });
const outputSchema = object({ summary: text, files: { type: 'array', maxItems: 4, items: object({ path: text, content: text }) } });
const reviewSchema = object({ approved: { type: 'boolean' }, stop: {type:'boolean'}, feedback: text, final_answer: text });
export function validatePlan(plan, maxTasks) {
  if (!Array.isArray(plan?.tasks) || plan.tasks.length < 1 || plan.tasks.length > maxTasks) throw Error('Invalid task count');
  const seen = new Set();
  for (const task of plan.tasks) {
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(task.id) || seen.has(task.id) || !roles.includes(task.role)) throw Error('Invalid task id/role');
    if (typeof task.instruction !== 'string' || !task.instruction.trim() || typeof task.acceptance !== 'string' || !task.acceptance.trim()) throw Error('Missing task instruction/acceptance');
    if (!Array.isArray(task.depends_on) || task.depends_on.some(id => !seen.has(id))) throw Error('Dependencies must precede task');
    seen.add(task.id);
  }
  return plan;
}
export function validateOutput(output) {
  if (typeof output?.summary !== 'string' || !Array.isArray(output.files) || output.files.length > 4) throw Error('Invalid worker output');
  const seen = new Set();
  for (const f of output.files) {
    if (typeof f.path !== 'string' || !/^[A-Za-z0-9_./-]{1,160}$/.test(f.path) ||
      f.path.split('/').some(x => !x || x === '.' || x === '..' || x.startsWith('.')) || seen.has(f.path.toLowerCase())) throw Error('Unsafe/duplicate artifact path');
    if (typeof f.content !== 'string' || Buffer.byteLength(f.content) > 65536) throw Error('Invalid artifact content');
    seen.add(f.path.toLowerCase());
  }
  return output;
}
function validateReview(r) {
  if (typeof r?.approved !== 'boolean' || typeof r.feedback !== 'string' || typeof r.final_answer !== 'string') throw Error('Invalid review');
  return r;
}
export function collectArtifacts(results) {
  const files = new Map(), ancestors = new Map();
  for (const { task, output } of results) {
    const dependencies = new Set(task.depends_on);
    for (const id of task.depends_on) for (const parent of ancestors.get(id) || []) dependencies.add(parent);
    ancestors.set(task.id, dependencies);
    for (const file of output.files) {
      const key = file.path.toLowerCase();
      const previous = files.get(key);
      if (previous && !dependencies.has(previous.taskId)) throw Error(`Independent tasks wrote the same file: ${file.path}`);
      files.set(key, { ...file, taskId: task.id });
    }
  }
  return [...files.values()];
}
export async function saveJson(path, data) {
  const tmp = path + '.tmp';
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await rename(tmp, path);
}
const shared = '回答は指定JSON形式。外部ツール、シェル、Web検索、コード実行は提供されません。未実行のテストを合格と主張しないでください。成果物は短く完結させてください。filesのpathは英数字・_・-・.・/のみの相対パスを使い、ドットで始まる要素は禁止です。';
const rolePrompt = {
  implementer: '実装担当です。目標を満たす完成したコードや文書をfilesへ出力してください。説明だけで済ませず、各ファイルの全文を返してください。',
  tester: '検証担当です。依存成果物の問題を調べ、テストコードや具体的な検証手順をfilesへ出力してください。実装ファイルを上書きせずtests/等へ保存してください。',
  researcher: '分析担当です。提供情報から分析し、根拠と未確認事項を区別した文書をfilesへ出力してください。',
};
export async function runEngine({ goal, config, dir, model, signal, onStage = async () => {}, onTitle = async () => {},onBudget=async()=>{},onAnswer }) {
  const artifactRoot = join(dir, 'artifacts');
  await mkdir(artifactRoot, { recursive: true });
  const log = row => appendFile(join(dir, 'trace.jsonl'), JSON.stringify({ ...row, time: new Date().toISOString() }) + '\n', { mode: 0o600 });
  let steps=0;
  let workerModel;
  const taskModel=async()=>{
    const profile=config.modelProfiles?.worker;
    if(config.modelRole==='worker'||!profile?.enabled||['legacy','direct','unified'].includes(config.plannerWorkPolicy))return model;
    if(typeof model.forConfig!=='function')throw Error('8Bの接続がありません。27Bへ実装を代行させることはできません');
    if(!workerModel){const child={...config,...profile,modelRole:'worker'};const name=config.workerAdapter??profile.defaultAdapter??'none';child.lora=name==='none'?[]:await resolveAdapter(profile,name,model.forConfig({...child,lora:[]}));workerModel=model.forConfig(child);}
    return workerModel;
  };
  async function call(stage, system, input, schema) {
    signal?.throwIfAborted();
    await onStage(stage);
    steps++;await onBudget(steps);const efficiency={step:steps,penalty:steps>=20?-(steps-19):0,notice:steps>=20?'20手目以降です。継続が必要な理由と進展をfeedbackやsummaryへ記録し、解決不能ならstop=trueで最終回答を返してください。':''};
    const selected=stage.startsWith('working:')||stage.startsWith('repair:')?await taskModel():model;
    const chatHint = config.workMode === 'chat' ? ' チャット専用モードのため、翻訳調や定型前置きを省き、結論から筋を通して自然な日本語で短くテンポよく（共感や率直な別視点も交えつつ事実は正確に）返答してください。' : '';
    return selected.chat(shared + system+' 実装・検証方針・セルフレビューまで自分で確認してください。達成不能時も最終回答を出し、レビューではstop=trueを指定して終了できます。' + chatHint, JSON.stringify({...input,efficiency}), schema, { signal, log, stage,...(typeof onAnswer==='function'&&stage.startsWith('review:')?{onPartial:async patch=>{if(patch.answer!==undefined)await onAnswer(patch.answer);}}:{}) });
  }
  const previousWork = config.previousWork;
  if (previousWork) await saveJson(join(dir, 'context.json'), previousWork);
  const needsTitle = !chatTitle(config.chatTitle);
  const titlePrompt = needsTitle ? 'titleにはチャットの題名を日本語20字程度、最大40文字で考えてください。依頼の内容が一目で分かる具体的な題名にし、引用符・改行・「タイトル:」等の前置きは含めません。' : '';
  const plan = validatePlan(await call('planning', `計画担当です。目標を最大${config.maxTasks}個の小作業に分解します。各idにはT1、T2、T3のような重複しない英数字を必ず設定します。依存は先行タスクのみ。簡単な依頼は1作業にします。previousWorkがあれば直前の会話と成果物です。続きの依頼として解釈してください。filesに保存できる具体的成果物を計画してください。${titlePrompt}`, { goal, previousWork }, planSchema(config.maxTasks, needsTitle)), config.maxTasks);
  await saveJson(join(dir, 'plan.json'), plan);
  if (needsTitle && chatTitle(plan.title)) await onTitle(chatTitle(plan.title));
  const results = [];
  const currentArtifacts = () => {
    const files = new Map((previousWork?.artifacts || []).map(file => [file.path.toLowerCase(), file]));
    for (const file of collectArtifacts(results)) files.set(file.path.toLowerCase(), file);
    return [...files.values()];
  };
  let snapshot = 0;
  async function store(output) {
    validateOutput(output);
    const snapshotRoot = join(dir, 'snapshots', String(snapshot++));
    await mkdir(snapshotRoot, { recursive: true });
    for (const f of output.files) {
      signal?.throwIfAborted();
      await native(config, 'write', snapshotRoot, f.path, f.content, signal);
    }
  }
  for (const task of plan.tasks) {
    const dependencies = results.filter(r => task.depends_on.includes(r.task.id));
    const output = await call(`working:${task.id}:${task.role}`, rolePrompt[task.role], { goal, task, dependencies, previousWork }, outputSchema);
    await store(output);
    results.push({ task, output });
    await saveJson(join(dir, 'results.json'), results);
  }
  const review = round => call(`review:${round}`, 'レビュー担当です。ユーザーの最終目標とchecksを優先してartifacts内の最終成果物を評価してください。planは作業用の補助計画です。初回・初稿だけの指示を、修正後の最終成果物へ再び要求しないでください。依存する後続担当による更新を反映済みです。approvedはモデルの目視評価であり実テスト合格ではありません。最終回答は日本語で、未検証箇所も示します。', {
    goal, previousGoal: previousWork?.goal, plan, work: results.map(({ task, output }) => ({ id: task.id, summary: output.summary })),
    artifacts: currentArtifacts(), checks: evaluateChecks(currentArtifacts(), config.checks), testsExecuted: false,
  }, reviewSchema).then(validateReview);
  let assessment = await review(0);
  let checks = evaluateChecks(currentArtifacts(), config.checks);
  const achieved = () => assessment.approved && checks.every(check => check.passed);
  const history = [];
  const record = async iteration => {
    const row = { iteration, approved: assessment.approved, checks, achieved: achieved(), feedback: assessment.feedback };
    history.push(row);
    await saveJson(join(dir, 'loop.json'), history);
    await appendFile(join(dir, 'events.jsonl'), JSON.stringify({ ...row, time: new Date().toISOString() }) + '\n');
  };
  await record(1);
  await saveJson(join(dir, 'review-0.json'), assessment);
  for (let round = 1; !achieved() && !assessment.stop; round++) {
    for (const row of results) {
      const repairTask = { ...row.task,
        instruction: '前回の成果物を修正し、feedbackとfailedChecksの未達理由を解消してください。元の計画が不適切なら、その作業指示も修正して構いません。初回だけの指示を再実行せず、ユーザーの最終目標を達成する成果物を返してください。',
        acceptance: 'ユーザーの最終目標、レビューで指摘された問題の解消、指定されたchecksの達成',
      };
      const output = await call(`repair:${round}:${row.task.id}`, rolePrompt[row.task.role] + '今回は修正ラウンドです。taskが今回の指示、originalTaskは経緯です。未達理由の解消を優先し、未達のままの成果物を繰り返さないでください。', {
        goal, task: repairTask, originalTask: row.task, previous: row.output, previousWork, feedback: assessment.feedback,
        failedChecks: checks.filter(check => !check.passed), iteration: round + 1,
        dependencies: results.filter(r => row.task.depends_on.includes(r.task.id)),
      }, outputSchema);
      await store(output);
      row.output = output;
    }
    await saveJson(join(dir, 'results.json'), results);
    assessment = await review(round);
    checks = evaluateChecks(currentArtifacts(), config.checks);
    await record(round + 1);
    await saveJson(join(dir, `review-${round}.json`), assessment);
  }
  signal?.throwIfAborted();
  const artifacts = currentArtifacts();
  for (const f of artifacts) {
    await native(config, 'write', artifactRoot, f.path, f.content, signal);
  }
  await saveJson(join(dir, 'artifact-manifest.json'), artifacts.map(({ path, taskId }) => ({ path, taskId })));
  await saveJson(join(dir, 'review.json'), assessment);
  await writeFile(join(dir, 'final.md'), assessment.final_answer);
  return { plan, results, artifacts, review: assessment, checks, iterations: history.length,
    achieved: achieved(), stopReason: achieved() ? 'achieved' : 'not_achieved', testsExecuted: false, artifactDir: artifactRoot };
}
