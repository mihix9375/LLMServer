import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { getTodayJstDate } from './clock.mjs';

export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function decodeHtmlEntities(text)
{
  const unwrapped = String(text ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return unwrapped.replace(/&(#x[0-9a-f]+|#\d+|#39|amp|lt|gt|quot|apos|nbsp);/gi, (_m, key) =>
  {
    const low = key.toLowerCase();
    if (!low.startsWith('#')) return ENTITIES[low] || '';
    const n = low.startsWith('#x') ? parseInt(low.slice(2), 16) : parseInt(low.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });
}

export const stripHtml = text => decodeHtmlEntities(String(text ?? '').replace(/<[^>]*>/g, ' ')).replace(/[\s\u0000-\u001f]+/g, ' ').trim();

export async function readTextLimited(response, maxBytes = 524288)
{
  if (!response?.body)
  {
    const text = typeof response?.text === 'function' ? await response.text() : '';
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw Error('Search response is too large');
    return text;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body)
  {
    size += chunk.length;
    if (size > maxBytes)
    {
      await response.body.cancel?.().catch(() => {});
      throw Error('Search response is too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isBlockedIpv4(ip)
{
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  return a === 198 && (b === 18 || b === 19);
}

export function isBlockedHostOrIp(host)
{
  const clean = String(host ?? '').trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!clean || clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local') || clean.endsWith('.internal') || clean.endsWith('.home.arpa'))
    return true;
  const ver = isIP(clean);
  if (ver === 4) return isBlockedIpv4(clean);
  if (ver === 6)
  {
    if (clean === '::' || clean === '::1') return true;
    if (/^f[cd][0-9a-f]{0,2}:/.test(clean) || /^fe[89ab][0-9a-f]:/.test(clean)) return true;
    const mappedHex = clean.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex)
    {
      const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
      return isBlockedIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const mappedDot = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDot) return isBlockedIpv4(mappedDot[1]);
  }
  return false;
}

export async function assertSafePublicUrl(rawUrl, { lookupImpl = lookup, skipDns = false } = {})
{
  let url;
  try { url = new URL(String(rawUrl ?? '').trim()); }
  catch { throw Error('URLの形式が不正です。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw Error('公開 http/https URL のみ取得できます。');
  if (isBlockedHostOrIp(url.hostname))
    throw Error(`非公開またはローカルアドレスにはアクセスできません: ${url.hostname}`);
  if (!skipDns && isIP(url.hostname.replace(/^\[|\]$/g, '')) === 0)
  {
    const addrs = await lookupImpl(url.hostname, { all: true }).catch(() => []);
    if (!addrs.length) throw Error(`ホスト名を解決できませんでした: ${url.hostname}`);
    if (addrs.some(a => isBlockedHostOrIp(a.address)))
      throw Error(`非公開ネットワーク宛てのURLは拒否されました: ${url.hostname}`);
  }
  return url;
}

function parsePubDateYmd(rawDate)
{
  const s = String(rawDate ?? '').trim();
  const iso = s.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const jp = s.match(/(\d{1,2})\s+(\d{1,2})月\s+(20\d{2})/);
  if (jp) return `${jp[3]}-${String(jp[2]).padStart(2, '0')}-${String(jp[1]).padStart(2, '0')}`;
  const en = s.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(20\d{2})/);
  const mo = en ? MONTHS[en[2].toLowerCase()] : null;
  if (en && mo) return `${en[3]}-${String(mo).padStart(2, '0')}-${String(en[1]).padStart(2, '0')}`;
  return null;
}

export function parseRssItems(xml, { limit = 6 } = {})
{
  const results = [], seen = new Set();
  for (const m of String(xml ?? '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi))
  {
    if (results.length >= limit) break;
    const block = m[1];
    const tag = name => stripHtml(block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1] || '');
    const title = tag('title').slice(0, 240);
    const linkRaw = decodeHtmlEntities(block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] || '').trim();
    let url;
    try { url = new URL(linkRaw); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) continue;
    seen.add(url.href);
    const source = tag('source');
    const desc = tag('description').slice(0, 560);
    const snippet = source && !desc.startsWith(source) ? `[${source}] ${desc}`.slice(0, 600) : desc;
    const pubDate = tag('pubDate');
    const detectedDate = parsePubDateYmd(pubDate);
    results.push({ title, url: url.href.slice(0, 2000), snippet, detectedDate, rawDate: pubDate || detectedDate });
  }
  return results;
}

export async function searchBingRss(query, { signal, fetchImpl = fetch, clockDate, limit = 6 } = {})
{
  const baseClock = clockDate || getTodayJstDate();
  const url = `https://www.bing.com/search?q=${encodeURIComponent(query.trim())}&format=rss&mkt=ja-JP`;
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
  const res = await fetchImpl(url, { signal: sig, headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ja,en;q=0.8' } });
  if (!res.ok) throw Error('Bing HTTP ' + res.status);
  const xml = await readTextLimited(res, 524288);
  const results = parseRssItems(xml, { limit });
  return { provider: 'Bing', query: query.trim(), searchedAt: new Date().toISOString(), clockDate: baseClock, results, notice: `Bing 検索結果の抜粋です（基準日: ${baseClock}）。` };
}

export async function searchGoogleNewsRss(query, { signal, fetchImpl = fetch, clockDate, limit = 5 } = {})
{
  const baseClock = clockDate || getTodayJstDate();
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query.trim())}&hl=ja&gl=JP&ceid=JP:ja`;
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
  const res = await fetchImpl(url, { signal: sig, headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ja,en;q=0.8' } });
  if (!res.ok) throw Error('Google News HTTP ' + res.status);
  const xml = await readTextLimited(res, 524288);
  const results = parseRssItems(xml, { limit });
  return { provider: 'Google News', query: query.trim(), searchedAt: new Date().toISOString(), clockDate: baseClock, results, notice: `Google News 検索結果です（基準日: ${baseClock}）。` };
}

export async function fetchWebPageText(rawUrl, { signal, fetchImpl = fetch, lookupImpl, clockDate, maxChars = 3500 } = {})
{
  const baseClock = clockDate || getTodayJstDate();
  const skipDns = fetchImpl !== fetch && !lookupImpl;
  let cur = await assertSafePublicUrl(rawUrl, { lookupImpl, skipDns });
  let res = null;
  for (let hop = 0; hop <= 3; hop++)
  {
    const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
    res = await fetchImpl(cur.href, { signal: sig, redirect: 'manual', headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ja,en;q=0.8' } });
    if (res.status >= 300 && res.status < 400)
    {
      const loc = res.headers.get('location');
      await res.body?.cancel?.().catch(() => {});
      if (!loc || hop === 3) throw Error('リダイレクト上限を超えました。');
      cur = await assertSafePublicUrl(new URL(loc, cur), { lookupImpl, skipDns });
      continue;
    }
    break;
  }
  if (!res?.ok) throw Error(`ページ取得に失敗しました (HTTP ${res?.status ?? 0})`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!/(text\/|application\/json|application\/xml|\+xml)/.test(ct)) throw Error(`非テキスト形式のため読み取れません (${ct || 'unknown'})`);
  const body = await readTextLimited(res, 524288);
  const title = stripHtml(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || cur.hostname).slice(0, 240);
  const desc = stripHtml(body.match(/<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["']/i)?.[1] || '');
  const cleanHtml = /html/.test(ct)
    ? body.replace(/<(script|style|noscript|svg|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ')
    : body;
  const text = stripHtml(cleanHtml).slice(0, maxChars);
  const snippet = desc ? `${desc}\n${text}`.slice(0, maxChars) : text;
  return {
    provider: 'WebPage',
    query: rawUrl,
    searchedAt: new Date().toISOString(),
    clockDate: baseClock,
    results: [{ title, url: cur.href, snippet, detectedDate: null, rawDate: null }],
    notice: `公開ページの本文抜粋です（基準日: ${baseClock}）。`,
  };
}
