import { access, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkedPath } from './workspace.mjs';

const DEFAULT_OCR_PYTHON = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'ocr-venv', 'bin', 'python3');
const DEFAULT_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ocr_extract.py');
const PDF_EXT = '.pdf';
const SUPPORTED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.gif', PDF_EXT]);
const DEFAULT_MAX_CHARS = 10000;
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

function ocrError(code, message)
{
 return Object.assign(Error(message), { toolResult: { code, executed: false } });
}

function normalizePath(path)
{
 const raw = String(path ?? '').trim();
 const stripped = raw.startsWith('/workspace/') ? raw.slice('/workspace/'.length) : raw === '/workspace' ? '.' : raw;
 return stripped.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '') || '.';
}

function normalizePagesSpec(pages, isPdf)
{
 let raw;
 if (pages === undefined || pages === null || typeof pages === 'boolean') raw = '';
 else if (typeof pages === 'number') raw = Number.isInteger(pages) && pages >= 1 ? String(pages) : '';
 else if (Array.isArray(pages)) raw = pages.join(',');
 else raw = String(pages);

 const normalized = raw
  .trim()
  .replace(/^(?:pages?|p\.?)\s*[:=]?\s*/i, '')
  .replace(/\s*(?:ページ|頁|pages?)$/i, '')
  .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
  .replace(/[－—–−〜～~]|(?<=\d)ー(?=\d)/g, '-')
  .replace(/[、，；;]/g, ',')
  .trim();

 if (!normalized || /^(?:all|auto|default|none|null|undefined|full|entire)$/i.test(normalized) || /^[\s{}\[\](),.:;"'`~!?-]+$/.test(normalized))
 {
  return '';
 }
 const compact = normalized.replace(/\s+/g, '');
 if (/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(compact))
 {
  const validBounds = compact.split(',').every(part =>
  {
   const [a, b] = part.split('-').map(Number);
   return a >= 1 && (b === undefined || b >= a);
  });
  if (validBounds) return compact;
 }
 if (!isPdf) return '';
 throw ocrError('OCR_INVALID_PAGES', 'pages は "" または "1"、"1-3"、"1,3,5" の形式で指定してください');
}

function parseJsonResult(stdout)
{
 const text = String(stdout ?? '').trim();
 if (!text) return null;
 try { return JSON.parse(text); }
 catch {}
 const lines = text.split(/\r?\n/);
 for (let i = lines.length - 1; i >= 0; i--)
 {
  const line = lines[i].trim();
  if (!line.startsWith('{') || !line.endsWith('}')) continue;
  try
  {
   const obj = JSON.parse(line);
   if (obj && typeof obj === 'object' && typeof obj.ok === 'boolean') return obj;
  }
  catch {}
 }
 return null;
}

function execPython(pythonPath, args, { signal, timeoutMs })
{
 return new Promise((resolvePromise, rejectPromise) =>
 {
  execFile(pythonPath, args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: timeoutMs, signal }, (error, stdout, stderr) =>
  {
   resolvePromise({ error, stdout, stderr });
  });
 });
}

function clipOutput(payload, maxChars)
{
 const text = typeof payload.text === 'string' ? payload.text : '';
 const truncated = text.length > maxChars;
 const out = {
  ...payload,
  text: truncated ? text.slice(0, maxChars) + '\n...(出力上限のため省略)' : text,
  truncated
 };
 if (Array.isArray(out.lines) && truncated)
 {
  out.lines = out.lines.slice(0, 60);
  out.linesTruncated = true;
 }
 if (Array.isArray(out.views))
 {
  const viewCap = Math.min(maxChars, 2000);
  out.views = out.views.slice(0, 6).map(v => ({
   view: String(v?.view ?? ''),
   text: String(v?.text ?? '').slice(0, viewCap)
  }));
 }
 return out;
}

/**
 * Run OCR on an image or PDF inside the Linux workspace via GLM-OCR (with RapidOCR fallback) + Poppler.
 */
export async function ocrWorkspaceFile({ root, path, pages = '', multiView = false, returnUpright = false, signal, config = {} } = {})
{
 if (config.ocr?.enabled === false) throw ocrError('OCR_UNAVAILABLE', 'OCR 機能は無効に設定されています');
 const cleanPath = normalizePath(path);
 const file = await checkedPath(root, cleanPath);
 const info = await lstat(file);
 if (!info.isFile()) throw ocrError('IS_FOLDER', 'OCR 対象は通常のファイルのみ指定できます');

 const ext = extname(cleanPath).toLowerCase();
 if (!SUPPORTED_EXTS.has(ext))
 {
  throw ocrError('OCR_UNSUPPORTED_FILE', `未対応のファイル形式です (${ext || '拡張子なし'})。画像または PDF を指定してください`);
 }
 const pageSpec = normalizePagesSpec(pages, ext === PDF_EXT);

 if (typeof config.ocr?.runner === 'function')
 {
  const mocked = await config.ocr.runner({ root, path: cleanPath, file, pages: pageSpec, multiView: !!multiView, returnUpright: !!returnUpright, signal });
  return clipOutput({ path: cleanPath, ...mocked }, config.ocr?.maxChars ?? DEFAULT_MAX_CHARS);
 }

 const pythonPath = config.ocr?.pythonPath || process.env.QWEN_OCR_PYTHON || DEFAULT_OCR_PYTHON;
 const scriptPath = config.ocr?.scriptPath || process.env.QWEN_OCR_SCRIPT || DEFAULT_SCRIPT;
 try
 {
  await access(pythonPath, constants.X_OK);
  await access(scriptPath, constants.R_OK);
 }
 catch
 {
  throw ocrError('OCR_UNAVAILABLE', 'OCR 実行環境（Python venv またはスクリプト）が見つかりません');
 }

 const timeoutMs = config.ocr?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
 const args = [scriptPath, file, '--pages', pageSpec];
 if (config.ocr?.engine) args.push('--engine', String(config.ocr.engine));
 if (config.ocr?.vlmUrl !== undefined) args.push('--vlm-url', String(config.ocr.vlmUrl));
 if (multiView) args.push('--multi-view');
 if (returnUpright) args.push('--return-upright');
 const { error, stdout, stderr } = await execPython(pythonPath, args, { signal, timeoutMs });
 signal?.throwIfAborted();

 const parsed = parseJsonResult(stdout);
 if (parsed && parsed.ok === false) throw ocrError(parsed.code || 'OCR_FAILED', parsed.error || 'OCR 処理に失敗しました');
 if (error)
 {
  if (error.code === 'ENOENT') throw ocrError('OCR_UNAVAILABLE', 'OCR 実行環境（Python venv またはスクリプト）が見つかりません');
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw ocrError('OUTPUT_LIMIT', 'OCR 出力が上限サイズを超えました');
  if (error.code === 'ETIMEDOUT' || error.killed || error.signal === 'SIGTERM') throw ocrError('TIME_LIMIT', 'OCR 処理がタイムアウトしました');
  throw ocrError('OCR_FAILED', String(stderr || error.message || 'OCR 実行に失敗しました').slice(0, 400));
 }
 if (!parsed || parsed.ok !== true) throw ocrError('OCR_FAILED', 'OCR スクリプトから有効な JSON 応答を取得できませんでした');

 const { ok: _ok, ...rest } = parsed;
 return clipOutput({ path: cleanPath, ...rest }, config.ocr?.maxChars ?? DEFAULT_MAX_CHARS);
}

export { buildChatOcrBlock, runChatImageOcr } from './chat-ocr.mjs';
