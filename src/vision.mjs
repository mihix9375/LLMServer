export const DEFAULT_VISION_URL = 'http://127.0.0.1:8085';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const SHAPE_JA = { circle: '円', triangle: '三角', rectangle: '四角', diamond: 'ひし形', polygon: '多角形' };
const DIR_JA = { right: '右向き(→)', left: '左向き(←)', up: '上向き(↑)', down: '下向き(↓)', diagonal: '斜め' };
const CASUAL_REPLY_RE = /^(?:おはよう(?:ございます)?|こんにちは|こんばんは|おやすみ(?:なさい)?|ありがとう(?:ございます)?|了解(?:です)?|なるほど(?:ね)?|草+|ｗｗ+)[！!。.\s]*$/i;
const VISUAL_FOLLOWUP_RE = /(?:この|これ|その|それ|あの|役|牌|文字|漢字|画像|写真|図|絵|記号|マーク|色|数|何枚|何個|写っ|見え|書い|読め|どこ|どれ|誰|左上|右上|左下|右下|中央|手前|奥|詳しく|もっと|わかる|分かる)/;

function clipText(text, limit)
{
 const raw = String(text || '').trim();
 if (!raw || raw.length <= limit) return raw;
 const boundary = Math.max(raw.lastIndexOf(' ', limit - 1), raw.lastIndexOf('.', limit - 1) + 1);
 const cut = boundary >= Math.floor(limit * 0.65) ? boundary : limit - 1;
 return raw.slice(0, Math.max(1, cut)).trimEnd() + '…';
}

export function shouldReusePastImage(goal, conversationContext = [])
{
 const text = String(goal || '').trim();
 if (!text || CASUAL_REPLY_RE.test(text)) return false;
 if (VISUAL_FOLLOWUP_RE.test(text)) return true;
 const turns = Array.isArray(conversationContext) ? conversationContext : [];
 for (let i = turns.length - 1; i >= 0; i--)
 {
  const u = String(turns[i]?.user ?? '').trim();
  if (!u || u.startsWith('[')) continue;
  return /(?:添付|画像|写真|ファイル)/.test(u);
 }
 return false;
}

export function resolveVisionUrl(config = {})
{
 if (config?.vision?.enabled === false) return '';
 const raw = config?.vision?.url ?? process.env.QWEN_VISION_URL ?? DEFAULT_VISION_URL;
 const text = String(raw || '').trim().replace(/\/+$/, '');
 if (!text || /^(?:off|none|disabled|false|0)$/i.test(text)) return '';
 try
 {
  const url = new URL(text);
  if (!['http:', 'https:'].includes(url.protocol)) return '';
  if (!LOOPBACK_HOSTS.has(url.hostname)) return '';
  return url.origin;
 }
 catch
 {
  return '';
 }
}

function posText(box)
{
 if (!Array.isArray(box) || box.length < 2) return '';
 return box.length >= 4
  ? `(${Number((box[0] + box[2]) * 0.5).toFixed(2)},${Number((box[1] + box[3]) * 0.5).toFixed(2)})`
  : `(${Number(box[0]).toFixed(2)},${Number(box[1]).toFixed(2)})`;
}

function mergeObjects(yoloe = [], od = [])
{
 const out = [];
 const seen = new Set();
 for (const item of [...yoloe, ...od])
 {
  const label = String(item?.label || '').trim();
  if (!label) continue;
  const center = Array.isArray(item.center) ? item.center : null;
  const key = `${label.toLowerCase()}@${center ? `${Math.round(center[0] * 5)},${Math.round(center[1] * 5)}` : ''}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const pct = Number.isFinite(item.areaRatio) ? ` ${Math.max(1, Math.round(item.areaRatio * 100))}%` : '';
  const conf = Number.isFinite(item.confidence) ? ` ${Math.round(item.confidence * 100)}%` : '';
  const pt = center ? `(${Number(center[0]).toFixed(2)},${Number(center[1]).toFixed(2)})` : posText(item.box);
  out.push(`${label}${conf}${pt}${pct}`);
  if (out.length >= 12) break;
 }
 return out;
}

function formatSpecialist(items = [])
{
 const list = Array.isArray(items) ? items : [];
 if (!list.length) return '';
 const general = list.filter(x => x?.key !== 'focus_token' && x?.label);
 const tokens = list.filter(x => x?.key === 'focus_token' && x?.label);
 const parts = general.slice(0, 8).map(s => `${String(s.label).trim()}${Number.isFinite(s.confidence) ? ` ${Math.round(s.confidence * 100)}%` : ''}${s.center ? `(${Number(s.center[0]).toFixed(2)},${Number(s.center[1]).toFixed(2)})` : posText(s.box)}`);
 if (tokens.length === 1)
  parts.push(`${tokens[0].label}${Number.isFinite(tokens[0].confidence) ? ` ${Math.round(tokens[0].confidence * 100)}%` : ''}${tokens[0].center ? `(${Number(tokens[0].center[0]).toFixed(2)},${Number(tokens[0].center[1]).toFixed(2)})` : posText(tokens[0].box)}`);
 else if (tokens.length > 1)
 {
  const xs = tokens.map(t => Number(t.center?.[0] ?? 0)).filter(Number.isFinite);
  const ys = tokens.map(t => Number(t.center?.[1] ?? 0)).filter(Number.isFinite);
  const minX = xs.length ? Math.min(...xs).toFixed(2) : '0.00';
  const maxX = xs.length ? Math.max(...xs).toFixed(2) : '0.00';
  const avgY = ys.length ? (ys.reduce((a, b) => a + b, 0) / ys.length).toFixed(2) : '0.00';
  parts.push(`${tokens[0].label}×${tokens.length}(${minX}-${maxX},${avgY})`);
 }
 return clipText(parts.join(' / '), 260);
}

export function formatVisionSummary(result, { label = '', maxChars = 1100 } = {})
{
 if (!result || result.ok === false) return '';
 const kindText = result.sceneKind === 'graphic' ? '図表・記号・UI' : '写真・風景';
 const sizeText = result.width && result.height ? ` (${result.width}x${result.height})` : '';
 const lines = [`${label ? `${label}: ` : ''}種別: ${kindText}${sizeText}`];
 if (Array.isArray(result.dominantColors) && result.dominantColors.length)
  lines.push(`配色: ${result.dominantColors.slice(0, 3).map(c => `${c.color} ${Math.round((c.ratio || 0) * 100)}%`).join(', ')}`);
 if (result.caption)
  lines.push(`全体描写: ${clipText(result.caption, Math.min(340, Math.max(120, Math.floor(maxChars * 0.36))))}`);
 const objects = mergeObjects(result.yoloeObjects, result.odObjects);
 if (objects.length)
  lines.push(`検出要素: ${objects.join(' / ')}`);
 const dense = Array.isArray(result.denseRegions)
  ? result.denseRegions.slice(0, 6).map(r => `${clipText(r.label, 55)}${r.center ? `(${Number(r.center[0]).toFixed(2)},${Number(r.center[1]).toFixed(2)})` : posText(r.box)}`)
  : [];
 if (dense.length)
  lines.push(`領域詳細: ${dense.join(' / ')}`);
 const specialist = formatSpecialist(result.specialistObjects);
 if (specialist)
  lines.push(`専門視覚(UI・図表・記号): ${specialist}`);
 const shapes = Array.isArray(result.geometry?.shapes) ? result.geometry.shapes : [];
 const arrows = Array.isArray(result.geometry?.arrows) ? result.geometry.arrows : [];
 if (result.sceneKind === 'graphic' || shapes.length || arrows.length)
 {
  const shapeParts = shapes.slice(0, 8).map(s => `${s.color || ''}${SHAPE_JA[s.kind] || s.kind}(${Number(s.center?.[0] ?? 0).toFixed(2)},${Number(s.center?.[1] ?? 0).toFixed(2)})`);
  const arrowParts = arrows.slice(0, 6).map(a => `${DIR_JA[a.direction] || a.direction}[${Number(a.from?.[0] ?? 0).toFixed(2)},${Number(a.from?.[1] ?? 0).toFixed(2)}->${Number(a.to?.[0] ?? 0).toFixed(2)},${Number(a.to?.[1] ?? 0).toFixed(2)}]`);
  if (shapeParts.length || arrowParts.length)
   lines.push(`図形・矢印: ${[...shapeParts, ...arrowParts].join(' / ')}`);
 }
 const text = lines.join('\n');
 return text.length > maxChars ? text.slice(0, Math.max(0, maxChars - 16)) + '\n...(省略)' : text;
}

export function buildChatVisionBlock(analyses = [])
{
 const rows = [];
 for (const item of analyses)
 {
  const body = formatVisionSummary(item.result, { label: item.path, maxChars: 950 });
  if (body) rows.push(body);
 }
 if (!rows.length) return '';
 return `\n\n[画像補助解析 (Florence-2+YOLOE+幾何解析)]\n${rows.join('\n---\n')}\n※上記は英語ベース軽量モデルによる座標(0..1)・図形・情景の補助です。日本語の文字・漢字・牌・記号・細部は添付画像そのものを最優先で確認した結論を簡潔に答え、補助解析は情景・図形・配置の裏付けとして活用してください。`;
}

export function formatScreenUi(result, { limit = 12 } = {})
{
 const list = Array.isArray(result?.specialistObjects) ? result.specialistObjects : [];
 return list.filter(x => x?.label && x?.key && Number.isFinite(x.center?.[0]) && Number.isFinite(x.center?.[1]))
  .slice(0, limit)
  .map(x => ({ label: String(x.label).trim(), key: String(x.key), x: Number(x.center[0].toFixed(3)), y: Number(x.center[1].toFixed(3)), conf: Number((x.confidence ?? 0).toFixed(2)) }));
}

async function postVision(config, endpoint, payload, timeoutMs, signal)
{
 const baseUrl = resolveVisionUrl(config);
 if (!baseUrl) return null;
 const reqSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
 try
 {
  const res = await fetch(`${baseUrl}${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: reqSignal });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.ok ? data : null;
 }
 catch (err) { if (signal?.aborted) throw err; return null; }
}

export async function analyzeScreenSpecialist({ base64, mime = 'image/jpeg', maxDim = 960, config = {}, signal } = {})
{
 if (config?.vision?.enabled === false || config?.vision?.screenEnabled === false || !base64) return [];
 signal?.throwIfAborted?.();
 const custom = config?.vision?.screenAnalyzer ?? config?.vision?.analyzer;
 if (typeof custom === 'function')
 {
  try { const out = await custom({ base64, mime, endpoint: '/specialist', maxDim, signal }); return formatScreenUi(out && out.ok !== false ? out : null); }
  catch (err) { if (signal?.aborted) throw err; return []; }
 }
 const timeoutMs = Number.isFinite(config?.vision?.screenTimeoutMs) ? config.vision.screenTimeoutMs : 3000;
 return formatScreenUi(await postVision(config, '/specialist', { imageBase64: base64, maxDim }, timeoutMs, signal));
}

export async function analyzeImageVision({ base64, mime = 'image/png', mode = 'auto', maxDim = 1024, config = {}, signal } = {})
{
 if (config?.vision?.enabled === false || !base64) return null;
 signal?.throwIfAborted?.();
 const custom = config?.vision?.analyzer;
 if (typeof custom === 'function')
 {
  try { const out = await custom({ base64, mime, mode, maxDim, signal }); return out && out.ok !== false ? out : null; }
  catch (err) { if (signal?.aborted) throw err; return null; }
 }
 const timeoutMs = Number.isFinite(config?.vision?.timeoutMs) ? config.vision.timeoutMs : 12000;
 return postVision(config, '/analyze', { imageBase64: base64, mode, maxDim }, timeoutMs, signal);
}
