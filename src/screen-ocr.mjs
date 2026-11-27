import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_OCR_PYTHON = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'ocr-venv', 'bin', 'python3');
const DEFAULT_DAEMON_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ocr_daemon.py');

class ScreenOcrDaemon
{
  constructor()
  {
    this.proc = null;
    this.key = '';
    this.buffer = '';
    this.waiter = null;
    this.idleTimer = null;
    this.queue = Promise.resolve();
    this.exitHooked = false;
  }

  touchIdle()
  {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.shutdown(), 120000);
    this.idleTimer.unref?.();
  }

  shutdown()
  {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const p = this.proc;
    this.proc = null; this.key = ''; this.buffer = '';
    if (this.waiter) { const reject = this.waiter.reject; this.waiter = null; reject(Error('OCR daemon stopped')); }
    if (p && !p.killed) { try { p.kill(); } catch {} }
  }

  isAlive()
  {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
  }

  async ensureStarted(pythonPath, scriptPath)
  {
    const nextKey = `${pythonPath}\n${scriptPath}`;
    if (this.proc && this.key === nextKey && !this.proc.killed && this.proc.exitCode === null)
    {
      this.touchIdle();
      return this.proc;
    }
    this.shutdown();
    await access(pythonPath, constants.X_OK);
    await access(scriptPath, constants.R_OK);
    const proc = spawn(pythonPath, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    proc.unref(); proc.stdin?.unref?.(); proc.stdout?.unref?.(); proc.stderr?.unref?.();
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk =>
    {
      if (this.proc !== proc) return;
      this.buffer += chunk;
      const nl = this.buffer.indexOf('\n');
      if (nl < 0) return;
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line || !this.waiter) return;
      const current = this.waiter; this.waiter = null;
      try { current.resolve(JSON.parse(line)); }
      catch (err) { current.reject(err); }
    });
    const onClose = () => { if (this.proc === proc) this.shutdown(); };
    proc.once('exit', onClose);
    proc.once('error', onClose);
    if (!this.exitHooked) { this.exitHooked = true; process.once('exit', () => this.shutdown()); }
    this.proc = proc; this.key = nextKey; this.touchIdle();
    return proc;
  }

  run(payload, { pythonPath, scriptPath, timeoutMs, signal })
  {
    const job = async () =>
    {
      signal?.throwIfAborted();
      const proc = await this.ensureStarted(pythonPath, scriptPath);
      this.touchIdle();
      return await new Promise((resolvePromise, rejectPromise) =>
      {
        let settled = false;
        const finish = (fn, val) =>
        {
          if (settled) return;
          settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(val);
        };
        const onAbort = () => { this.shutdown(); finish(rejectPromise, signal.reason || Error('Aborted')); };
        const timer = setTimeout(() => { this.shutdown(); finish(rejectPromise, Error('Screen OCR daemon timeout')); }, timeoutMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        this.waiter = { resolve: data => finish(resolvePromise, data), reject: err => finish(rejectPromise, err) };
        try { proc.stdin.write(JSON.stringify(payload) + '\n'); }
        catch (err) { this.shutdown(); finish(rejectPromise, err); }
      });
    };
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => {});
    return next;
  }
}

const sharedDaemon = new ScreenOcrDaemon();

export function closeScreenOcrDaemon() { sharedDaemon.shutdown(); }

export async function extractScreenOcr({ imagePath, config = {}, signal } = {})
{
  if (!imagePath || config.ocr?.enabled === false || config.screenOcr?.enabled === false) return null;
  const mock = config.screenOcr?.runner || config.ocr?.screenRunner;
  if (typeof mock === 'function')
  {
    try { const res = await mock({ cmd: 'screen_ocr', imagePath, signal }); return res?.ok ? res : null; }
    catch { return null; }
  }
  const pythonPath = config.screenOcr?.pythonPath || config.ocr?.pythonPath || process.env.QWEN_OCR_PYTHON || DEFAULT_OCR_PYTHON;
  const scriptPath = config.screenOcr?.scriptPath || process.env.QWEN_SCREEN_OCR_SCRIPT || DEFAULT_DAEMON_SCRIPT;
  const timeoutMs = sharedDaemon.isAlive() ? (config.screenOcr?.timeoutMs ?? 2800) : (config.screenOcr?.startupTimeoutMs ?? 6000);
  const vlmUrl = config.screenOcr?.vlmUrl ?? config.ocr?.vlmUrl;
  const engine = config?.screenOcr?.engine || config?.ocr?.engine;
  try
  {
    const res = await sharedDaemon.run(
      {
        cmd: 'screen_ocr',
        image: imagePath,
        max_dim: config?.screenOcr?.maxDim ?? 960,
        vlm_timeout: Math.max(0.8, (timeoutMs - 300) / 1000),
        ...(engine ? { engine } : {}),
        ...(vlmUrl !== undefined ? { vlm_url: vlmUrl } : {}),
      },
      { pythonPath, scriptPath, timeoutMs, signal }
    );
    return res?.ok ? res : null;
  }
  catch { return null; }
}

export async function zoomScreenRegion({ imagePath, outPath, x, y, w, h, config = {}, signal } = {})
{
  const mock = config.screenOcr?.runner || config.ocr?.screenRunner;
  if (typeof mock === 'function') return mock({ cmd: 'zoom', imagePath, outPath, x, y, w, h, signal });
  const pythonPath = config.screenOcr?.pythonPath || config.ocr?.pythonPath || process.env.QWEN_OCR_PYTHON || DEFAULT_OCR_PYTHON;
  const scriptPath = config.screenOcr?.scriptPath || process.env.QWEN_SCREEN_OCR_SCRIPT || DEFAULT_DAEMON_SCRIPT;
  const timeoutMs = sharedDaemon.isAlive() ? (config.screenOcr?.zoomTimeoutMs ?? 5000) : Math.max(config.screenOcr?.zoomTimeoutMs ?? 5000, config.screenOcr?.startupTimeoutMs ?? 6000);
  const vlmUrl = config.ocr?.vlmUrl;
  return sharedDaemon.run(
    { cmd: 'zoom', image: imagePath, out: outPath, x, y, w, h, ...(vlmUrl !== undefined ? { vlm_url: vlmUrl } : {}) },
    { pythonPath, scriptPath, timeoutMs, signal }
  );
}
