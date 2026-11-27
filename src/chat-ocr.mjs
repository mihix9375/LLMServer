import { ocrWorkspaceFile } from './ocr.mjs';

const OCR_NOTE = '※装飾文字や傾きで誤読が出る場合があるため、添付画像本体と文脈を必ず照合して確認できた内容だけを簡潔に使ってください。';

function clipOcrText(text, limit)
{
  const raw = String(text ?? '').trim();
  if (!raw || raw.length <= limit) return raw;
  return raw.slice(0, Math.max(1, limit - 6)).trimEnd() + '...(省略)';
}

function formatSingleEntry(entry, maxCharsPerImage)
{
  const res = entry?.result;
  if (!res || res.ok === false) return '';
  const path = String(entry.path || '').trim();
  const rot = Number(res.rotatedDegrees) ? ` [向きの自動補正: ${res.rotatedDegrees}°]` : '';
  const views = Array.isArray(res.views)
    ? res.views.filter(v => String(v?.text || '').trim())
    : [];
  if (views.length > 1)
  {
    const perView = Math.max(140, Math.floor((maxCharsPerImage - 60) / views.length));
    const lines = views.slice(0, 4).map(v => `- [${String(v.view || '候補').trim()}] ${clipOcrText(v.text, perView).replace(/\s*\n\s*/g, ' / ')}`);
    return `${path ? `${path}${rot}:\n` : ''}${lines.join('\n')}`;
  }
  const body = clipOcrText(views[0]?.text ?? res.text, maxCharsPerImage);
  if (!body) return '';
  return `${path ? `${path}${rot}:\n` : ''}${body}`;
}

export function buildChatOcrBlock(entries = [], { maxCharsPerImage = 650, maxTotalChars = 1400 } = {})
{
  if (!Array.isArray(entries) || !entries.length) return '';
  const rows = [];
  let hasMultiView = false;
  let total = 0;
  for (const entry of entries)
  {
    if (Array.isArray(entry?.result?.views) && entry.result.views.length > 1) hasMultiView = true;
    const room = Math.min(maxCharsPerImage, Math.max(120, maxTotalChars - total));
    const row = formatSingleEntry(entry, room);
    if (!row) continue;
    rows.push(row);
    total += row.length;
    if (total >= maxTotalChars) break;
  }
  if (!rows.length) return '';
  const tag = hasMultiView ? 'GLM-OCR / マルチビュー' : 'GLM-OCR';
  return `\n\n[画像文字起こし補助 (${tag})]\n${rows.join('\n---\n')}\n${OCR_NOTE}`;
}

export async function runChatImageOcr({ visionImages = [], images = [], config = {}, root = '', workspace = null, signal, onActivity = async () => {} } = {})
{
  const targets = Array.isArray(visionImages) && visionImages.length ? visionImages : (Array.isArray(images) ? images : []);
  const uprightByPath = new Map();
  if (!targets.length || config?.ocr?.enabled === false || config?.ocr?.autoAttach === false)
  {
    return { ocrBlock: '', uprightByPath, entries: [] };
  }
  let wsRoot = root;
  if (!wsRoot && workspace && config?.workspaceId)
    wsRoot = workspace.currentRoot?.(config.workspaceId) || await workspace.open(config.workspaceId);
  if (!wsRoot) return { ocrBlock: '', uprightByPath, entries: [] };

  await onActivity({ step: 1, tool: 'ocr.analyze', count: targets.length, status: 'running' });
  const ocrConfig = {
    ...config,
    ocr: {
      ...config.ocr,
      timeoutMs: config.ocr?.chatTimeoutMs ?? config.ocr?.timeoutMs ?? 12000,
    },
  };
  const entries = [];
  for (const img of targets)
  {
    if (!img?.path) continue;
    try
    {
      const result = await ocrWorkspaceFile({
        root: wsRoot,
        path: img.path,
        pages: '',
        multiView: true,
        returnUpright: true,
        signal,
        config: ocrConfig,
      });
      if (result?.uprightBase64)
      {
        uprightByPath.set(img.path, {
          base64: result.uprightBase64,
          mime: result.uprightMime || 'image/jpeg',
          rotatedDegrees: Number(result.rotatedDegrees) || 0,
        });
      }
      if (String(result?.text || '').trim() || (Array.isArray(result?.views) && result.views.length))
        entries.push({ path: img.path, result });
    }
    catch (err)
    {
      if (signal?.aborted) throw err;
    }
  }
  const hasMultiView = entries.some(e => Array.isArray(e?.result?.views) && e.result.views.length > 1);
  await onActivity({ step: 1, tool: 'ocr.analyze', count: entries.length, status: entries.length ? 'completed' : 'skipped' });
  return { ocrBlock: buildChatOcrBlock(entries), uprightByPath, entries, hasMultiView };
}
