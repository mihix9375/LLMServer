import { QwenClient, saveJob } from './client.mjs';
import { projectRoot } from './config.mjs';
import { applyCliSettings, buildRunOptions, findWindowMatch, loadGuiSettings, presetFromName, SAMPLING_PRESETS } from './cli-settings.mjs';
import { createDesktopBridge, listWindows, resolveTargetWindow } from './cli-desktop.mjs';

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

function buildPatches(args = {})
{
  const guiPatch = {};
  const serverPatch = {};
  const guiMap = ['workMode', 'modelRole', 'planMode', 'pcEnabled', 'pcWindowTitle', 'localCliEnabled', 'localWorkdir', 'workspaceEnabled', 'runOnPc'];
  for (const k of guiMap) if (args[k] !== undefined) guiPatch[k] = args[k];
  if (args.preset !== undefined)
  {
    const name = presetFromName(args.preset);
    guiPatch.samplingPreset = name;
    for (const [k, v] of Object.entries(SAMPLING_PRESETS[name])) { guiPatch[k] = v; serverPatch[k] = v; }
  }
  const srvMap = ['contextWindow', 'maxTokens', 'reasoningEffort', 'reasoningBudgetTokens', 'temperature'];
  for (const k of srvMap) if (args[k] !== undefined) { guiPatch[k] = args[k]; serverPatch[k] = args[k]; }
  return { guiPatch, serverPatch };
}

export function createMcpHandler({ root = projectRoot, connectClient = opts => QwenClient.connect(opts), desktopApi = { listWindows, resolveTargetWindow, createDesktopBridge }, saveJobImpl = saveJob } = {})
{
  let cachedClient = null;
  const bridges = new Map();

  async function client()
  {
    if (cachedClient)
    {
      try { await cachedClient.health(); return cachedClient; }
      catch { await cachedClient.close().catch(() => {}); cachedClient = null; }
    }
    cachedClient = await connectClient({});
    return cachedClient;
  }

  async function dropBridge(id)
  {
    const b = bridges.get(id);
    if (!b) return;
    bridges.delete(id);
    await b.stop().catch(() => {});
  }

  async function runJob(args)
  {
    const goal = String(args.goal || '').trim();
    if (!goal) throw Error('goal is required');
    const c = await client();
    const health = await c.health();
    const gui = { ...loadGuiSettings(root) };
    if (args.workMode !== undefined) gui.workMode = args.workMode;
    if (args.modelRole !== undefined) gui.modelRole = args.modelRole;
    if (args.planMode !== undefined) gui.planMode = args.planMode;
    let srv = null;
    try { srv = await c.settings(); } catch {}
    const useShared = args.sharedDesktop ?? (!args.window && !!health?.capabilities?.sharedDesktop?.available && (gui.workMode === 'pc_control' || !!args.pc || !!gui.pcEnabled));
    const values = { pc: args.pc, 'no-pc': args.pc === false, window: args.window, 'shared-desktop': useShared, 'local-cli': args.localCli, 'no-local-cli': args.localCli === false };
    const built = buildRunOptions({ gui, srv, health, values, convId: args.conversationId, parentId: args.parentJobId });
    let bridge = null;
    if (!built.sharedDesktop && (built.desktopAllowed || built.useLocal))
    {
      const win = built.desktopAllowed ? await desktopApi.resolveTargetWindow(args.window || gui.pcWindowTitle, { root }) : null;
      bridge = desktopApi.createDesktopBridge({ client: c, hwnd: win?.id || 0, winTitle: win?.title || '', allowDesktop: built.desktopAllowed, allowLocal: built.useLocal, workdir: gui.localWorkdir || '', readRoots: gui.readOnlyFolders || [], root });
      built.options.desktopSession = (await bridge.open()).id;
    }
    const submitted = await c.request('/jobs', { goal, options: built.options });
    if (bridge) { bridges.set(submitted.id, bridge); bridge.start(submitted.workspaceId || submitted.id); }
    if (args.wait === false) return { submitted, sharedDesktop: built.sharedDesktop, desktopBridge: !!bridge };
    const timeoutMs = Math.max(1000, Math.min(3600000, Number(args.timeoutSec ?? 120) * 1000));
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(Object.assign(Error('Timed out'), { isTimeout: true })), timeoutMs);
    try
    {
      const job = await c.wait(submitted.id, { signal: ac.signal });
      if (TERMINAL.has(job.status)) await dropBridge(submitted.id);
      const savedDir = args.saveOutput && TERMINAL.has(job.status) ? await saveJobImpl(job) : undefined;
      return { timedOut: false, job, ...(savedDir ? { savedDir } : {}) };
    }
    catch (e)
    {
      if (!e?.isTimeout) { await dropBridge(submitted.id); throw e; }
      const latest = await c.job(submitted.id).catch(() => submitted);
      return { timedOut: true, job: latest };
    }
    finally { clearTimeout(timer); }
  }

  async function callTool(name, args = {})
  {
    if (name === 'qwen_windows')
    {
      const wins = await desktopApi.listWindows({ root });
      return args.query ? { matched: findWindowMatch(wins, args.query), windows: wins } : { windows: wins };
    }
    if (name === 'qwen_get_settings')
    {
      const gui = loadGuiSettings(root);
      let server = null;
      if (args.includeServer !== false) { try { server = await (await client()).settings(); } catch (e) { server = { error: e.message }; } }
      return { gui, ...(server ? { server } : {}) };
    }
    if (name === 'qwen_configure')
    {
      const { guiPatch, serverPatch } = buildPatches(args);
      const c = args.localOnly ? null : await client();
      return applyCliSettings({ client: c, guiPatch, serverPatch, syncGui: args.syncGui !== false, localOnly: !!args.localOnly, root });
    }
    const c = await client();
    if (name === 'qwen_health')
    {
      const health = await c.health();
      if (!args.includePerf) return { health };
      return { health, perf: await c.perf() };
    }
    if (name === 'qwen_run_job') return runJob(args);
    if (name === 'qwen_job_status')
    {
      if (!args.id) return { jobs: await c.list() };
      const job = await c.request(`/jobs/${c.validId(args.id)}${args.full ? '?full=1' : ''}`);
      if (TERMINAL.has(job.status)) await dropBridge(args.id);
      return { job };
    }
    if (name === 'qwen_answer_job')
    {
      let qid = args.questionId;
      if (!qid) qid = (await c.job(args.id))?.question?.id;
      if (!qid) throw Error('No pending questionId on job');
      return { job: await c.answer(args.id, qid, String(args.answer ?? '')) };
    }
    if (name === 'qwen_interrupt_job') return { job: await c.interrupt(args.id, String(args.text || '')) };
    if (name === 'qwen_cancel_job') { const res = await c.cancel(args.id); await dropBridge(args.id); return { job: res }; }
    if (name === 'qwen_conversations') return args.conversationId ? { conversation: await c.conversation(args.conversationId) } : { conversations: await c.conversations() };
    throw Error(`Unknown tool: ${name}`);
  }

  async function close()
  {
    for (const id of [...bridges.keys()]) await dropBridge(id);
    if (cachedClient) { await cachedClient.close().catch(() => {}); cachedClient = null; }
  }

  return { callTool, close };
}
