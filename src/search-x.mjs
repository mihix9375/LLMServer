import { getTodayJstDate } from './clock.mjs';
import { BROWSER_UA, readTextLimited, searchBingRss, stripHtml } from './search-web.mjs';

const RESERVED_X_PATHS = new Set(['home', 'search', 'explore', 'i', 'intent', 'hashtag', 'settings', 'notifications', 'messages', 'compose']);

export function parseXTarget(text)
{
  const s = String(text ?? '').trim();
  const statusMatch = s.match(/https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,20})\/status\/(\d+)/i);
  if (statusMatch)
    return { kind: 'status', user: statusMatch[1], id: statusMatch[2], url: `https://x.com/${statusMatch[1]}/status/${statusMatch[2]}` };

  const profileUrlMatch = s.match(/https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,20})(?:[/?#\s]|$)/i);
  if (profileUrlMatch && !RESERVED_X_PATHS.has(profileUrlMatch[1].toLowerCase()))
    return { kind: 'profile', user: profileUrlMatch[1], url: `https://x.com/${profileUrlMatch[1]}` };

  const handleMatch = s.match(/(?:^|[\s「『(（:])@([A-Za-z0-9_]{2,20})(?:$|[\s」』)）,。?!？])/);
  if (handleMatch)
    return { kind: 'profile', user: handleMatch[1], url: `https://x.com/${handleMatch[1]}` };

  return null;
}

function unixToJstStrings(epochSec)
{
  const n = Number(epochSec);
  if (!Number.isFinite(n) || n <= 0) return { ymd: null, jstLabel: '' };
  const jst = new Date(n * 1000 + 9 * 3_600_000);
  const pad = v => String(v).padStart(2, '0');
  const ymd = `${jst.getUTCFullYear()}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())}`;
  return { ymd, jstLabel: `${ymd} ${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())} JST` };
}

export function parseYahooRealtimeHtml(html, { limit = 6 } = {})
{
  const nextMatch = String(html ?? '').match(/<script\s+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!nextMatch) return [];
  let data;
  try { data = JSON.parse(nextMatch[1]); } catch { return []; }
  const entries = data?.props?.pageProps?.pageData?.timeline?.entry;
  if (!Array.isArray(entries)) return [];

  const results = [], seen = new Set();
  for (const e of entries)
  {
    if (results.length >= limit) break;
    const screenName = String(e?.screenName || '').trim();
    const id = String(e?.id || '').trim();
    const canonicalUrl = screenName && id ? `https://x.com/${screenName}/status/${id}` : String(e?.url || '').split('?')[0];
    if (!canonicalUrl || seen.has(canonicalUrl)) continue;
    seen.add(canonicalUrl);

    const name = stripHtml(e?.name || screenName || 'X User').slice(0, 80);
    const body = String(e?.displayTextBody ?? e?.displayText ?? '')
      .replace(/\t?(?:START|END)\t?/g, '')
      .replace(/[\r\n\s]+/g, ' ')
      .trim();
    const { ymd, jstLabel } = unixToJstStrings(e?.createdAt);
    const stats = [];
    if (Number(e?.likesCount) > 0) stats.push(`いいね:${e.likesCount}`);
    if (Number(e?.rtCount) > 0) stats.push(`RT:${e.rtCount}`);
    if (Number(e?.replyCount) > 0) stats.push(`返信:${e.replyCount}`);
    const meta = [jstLabel, stats.join(' ')].filter(Boolean).join(' / ');
    const snippet = [body.slice(0, 420), meta ? `[${meta}]` : ''].filter(Boolean).join(' ').slice(0, 600);

    results.push({
      title: screenName ? `${name} (@${screenName})` : name,
      url: canonicalUrl,
      snippet,
      detectedDate: ymd,
      rawDate: jstLabel || ymd,
      author: { name, screenName },
      metrics: { likes: Number(e?.likesCount) || 0, retweets: Number(e?.rtCount) || 0, replies: Number(e?.replyCount) || 0 },
    });
  }
  return results;
}

function formatFxTweet(tweet)
{
  if (!tweet) return null;
  const user = tweet.author?.screen_name || '';
  const name = tweet.author?.name || user;
  const createdMs = Date.parse(tweet.created_at || '');
  const { ymd, jstLabel } = Number.isFinite(createdMs) ? unixToJstStrings(createdMs / 1000) : { ymd: null, jstLabel: '' };
  const stats = [
    tweet.likes != null ? `いいね:${tweet.likes}` : '',
    tweet.retweets != null ? `RT:${tweet.retweets}` : '',
    tweet.replies != null ? `返信:${tweet.replies}` : '',
    tweet.views != null ? `閲覧:${tweet.views}` : '',
  ].filter(Boolean).join(' ');
  const quote = tweet.quote?.text ? ` [引用 @${tweet.quote.author?.screen_name || ''}: ${tweet.quote.text.slice(0, 140)}]` : '';
  const snippet = `${String(tweet.text || '').replace(/\s+/g, ' ').trim()}${quote} [${[jstLabel, stats].filter(Boolean).join(' / ')}]`.slice(0, 600);
  return {
    title: user ? `${name} (@${user})` : name,
    url: tweet.url || `https://x.com/${user}/status/${tweet.id}`,
    snippet,
    detectedDate: ymd,
    rawDate: jstLabel || tweet.created_at || null,
    author: { name, screenName: user },
  };
}

export async function fetchXPostOrProfile(target, { signal, fetchImpl = fetch, clockDate, limit = 5 } = {})
{
  const baseClock = clockDate || getTodayJstDate();
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
  if (target.kind === 'status')
  {
    const res = await fetchImpl(`https://api.fxtwitter.com/${target.user}/status/${target.id}`, { signal: sig, headers: { 'User-Agent': BROWSER_UA } });
    if (!res.ok) throw Error(`X投稿の取得に失敗しました (HTTP ${res.status})`);
    const data = JSON.parse(await readTextLimited(res, 262144));
    const item = formatFxTweet(data?.tweet);
    if (!item) throw Error('X投稿データを読み取れませんでした');
    return { provider: 'X (FxTwitter)', query: target.url, searchedAt: new Date().toISOString(), clockDate: baseClock, results: [item], notice: `X投稿の直接取得結果です（基準日: ${baseClock}）。` };
  }

  const [profileRes, postsRes] = await Promise.allSettled([
    fetchImpl(`https://api.fxtwitter.com/${target.user}`, { signal: sig, headers: { 'User-Agent': BROWSER_UA } }).then(async r => r.ok ? JSON.parse(await readTextLimited(r, 262144)) : null),
    searchXRealtime(`@${target.user}`, { signal, fetchImpl, clockDate: baseClock, limit }),
  ]);
  const results = [];
  const u = profileRes.status === 'fulfilled' ? profileRes.value?.user : null;
  if (u?.screen_name)
  {
    const bio = String(u.description || '').replace(/\s+/g, ' ').trim();
    results.push({
      title: `${u.name || u.screen_name} (@${u.screen_name}) - プロフィール`,
      url: u.url || `https://x.com/${u.screen_name}`,
      snippet: `${bio} [フォロワー:${u.followers ?? 0} フォロー:${u.following ?? 0} 投稿:${u.tweets ?? 0}${u.location ? ' 場所:' + u.location : ''}]`.trim().slice(0, 600),
      detectedDate: null,
      rawDate: u.joined || null,
    });
  }
  if (postsRes.status === 'fulfilled' && Array.isArray(postsRes.value?.results))
    results.push(...postsRes.value.results);
  if (!results.length) throw Error(`Xアカウント @${target.user} の情報を取得できませんでした`);
  return { provider: 'X (プロフィール+最新投稿)', query: `@${target.user}`, searchedAt: new Date().toISOString(), clockDate: baseClock, results: results.slice(0, limit + 1), notice: `Xの公開プロフィールとリアルタイム投稿です（基準日: ${baseClock}）。` };
}

export async function searchXRealtime(query, { signal, fetchImpl = fetch, clockDate, limit = 6 } = {})
{
  const baseClock = clockDate || getTodayJstDate();
  const cleanQ = String(query ?? '').trim();
  try
  {
    const url = `https://search.yahoo.co.jp/realtime/search?p=${encodeURIComponent(cleanQ)}`;
    const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
    const res = await fetchImpl(url, { signal: sig, headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ja,en;q=0.8' } });
    if (res.ok)
    {
      const html = await readTextLimited(res, 1_572_864);
      const parsed = parseYahooRealtimeHtml(html, { limit });
      if (parsed.length > 0)
        return { provider: 'X (リアルタイム検索)', query: cleanQ, searchedAt: new Date().toISOString(), clockDate: baseClock, results: parsed, notice: `Yahoo!リアルタイム検索から取得した公開Xポストです（基準日: ${baseClock}）。` };
    }
  }
  catch (err)
  {
    if (signal?.aborted) throw err;
  }
  const fallback = await searchBingRss(`site:x.com ${cleanQ}`, { signal, fetchImpl, clockDate: baseClock, limit });
  return { ...fallback, provider: 'X (Bing検索フォールバック)', notice: `Bing経由で取得したX関連結果です（基準日: ${baseClock}）。` };
}
