import { getTodayJstDate } from './clock.mjs';
import { fetchWebPageText, searchBingRss, searchGoogleNewsRss } from './search-web.mjs';
import { fetchXPostOrProfile, parseXTarget, searchXRealtime } from './search-x.mjs';
import { parseGoogleMapsUrl, searchGoogleMaps } from './search-maps.mjs';

const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
function decode(text){return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(_m,key)=>{
  if(key[0]!=='#')return entities[key.toLowerCase()]||'';
  const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);return n>0 && n<=0x10ffff?String.fromCodePoint(n):'';
});}
const plain=text=>decode(text.replace(/<[^>]*>/g,' ')).replace(/[\s\u0000-\u001f]+/g,' ').trim();

const monthMap={
  jan:1,january:1,feb:2,february:2,mar:3,march:3,apr:4,april:4,
  may:5,jun:6,june:6,jul:7,july:7,aug:8,august:8,sep:9,september:9,
  oct:10,october:10,nov:11,november:11,dec:12,december:12
};

function parseYmd(ymd){
  const m=String(ymd||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!m)return null;
  return new Date(Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3])));
}

function formatYmd(d){
  const pad=n=>String(n).padStart(2,'0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}`;
}

export function compareSearchDate(detectedDateStr,baseDateStr=getTodayJstDate()){
  const base=parseYmd(baseDateStr);
  const detected=parseYmd(detectedDateStr);
  if(!base||!detected)return {comparison:'日付不明',isRecent:null};
  const diffDays=Math.round((base.getTime()-detected.getTime())/86400000);
  let comparison='';
  let isRecent=false;
  if(diffDays<0){
    comparison=`基準日より未来の日付（または予定・${Math.abs(diffDays)}日後）`;
    isRecent=true;
  }else if(diffDays===0){
    comparison='当日の情報（最新）';
    isRecent=true;
  }else if(diffDays===1){
    comparison='1日前の情報（最新）';
    isRecent=true;
  }else if(diffDays<=7){
    comparison=`${diffDays}日前の情報（最新）`;
    isRecent=true;
  }else if(diffDays<=31){
    comparison=`${Math.round(diffDays/7)}週間前の情報（最近）`;
    isRecent=true;
  }else if(diffDays<=180){
    const months=Math.max(1,Math.round(diffDays/30));
    comparison=`約${months}か月前の情報`;
    isRecent=true;
  }else if(diffDays<=365){
    const months=Math.round(diffDays/30);
    comparison=`約${months}か月前の情報（約半年前〜1年前）`;
    isRecent=false;
  }else{
    const years=Math.floor(diffDays/365);
    comparison=`約${years}年前の情報（過去情報）`;
    isRecent=false;
  }
  return {comparison,isRecent};
}

export function extractSearchDate(text,baseDateStr=getTodayJstDate()){
  if(!text||typeof text!=='string'){
    return {raw:null,detectedDate:null,comparison:'日付表記なし',isRecent:null};
  }
  const base=parseYmd(baseDateStr)||parseYmd(getTodayJstDate());
  const pad=n=>String(n).padStart(2,'0');

  let m=text.match(/(\d+)\s*(?:日前|days?\s+ago)/i);
  if(m){
    const days=parseInt(m[1],10);
    const d=new Date(base.getTime()-days*86400000);
    const detectedDate=formatYmd(d);
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }
  m=text.match(/(\d+)\s*(?:時間前|hours?\s+ago)/i);
  if(m){
    const detectedDate=formatYmd(base);
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }
  m=text.match(/(\d+)\s*(?:週間前|weeks?\s+ago)/i);
  if(m){
    const weeks=parseInt(m[1],10);
    const d=new Date(base.getTime()-weeks*7*86400000);
    const detectedDate=formatYmd(d);
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }
  m=text.match(/(\d+)\s*(?:か月前|ヶ月前|カ月前|箇月前|months?\s+ago)/i);
  if(m){
    const months=parseInt(m[1],10);
    const d=new Date(base.getTime());
    d.setUTCMonth(d.getUTCMonth()-months);
    const detectedDate=formatYmd(d);
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }
  m=text.match(/(\d+)\s*(?:年前|years?\s+ago)/i);
  if(m){
    const years=parseInt(m[1],10);
    const d=new Date(base.getTime());
    d.setUTCFullYear(d.getUTCFullYear()-years);
    const detectedDate=formatYmd(d);
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }
  m=text.match(/(?:昨日|yesterday)/i);
  if(m){
    const d=new Date(base.getTime()-86400000);
    const detectedDate=formatYmd(d);
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }

  m=text.match(/\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/);
  if(m){
    const detectedDate=`${m[1]}-${pad(m[2])}-${pad(m[3])}`;
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }

  m=text.match(/\b(20\d{2})年(0?[1-9]|1[0-2])月(?:(0?[1-9]|[12]\d|3[01])日)?/);
  if(m){
    const day=m[3]?pad(m[3]):'01';
    const detectedDate=`${m[1]}-${pad(m[2])}-${day}`;
    return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
  }

  const enMonth='(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  m=text.match(new RegExp(`\\b(${enMonth})\\s+(0?[1-9]|[12]\\d|3[01]),?\\s+(20\\d{2})\\b`,'i'));
  if(m){
    const month=monthMap[m[1].toLowerCase().slice(0,3)];
    if(month){
      const detectedDate=`${m[3]}-${pad(month)}-${pad(m[2])}`;
      return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
    }
  }
  m=text.match(new RegExp(`\\b(0?[1-9]|[12]\\d|3[01])\\s+(${enMonth}),?\\s+(20\\d{2})\\b`,'i'));
  if(m){
    const month=monthMap[m[2].toLowerCase().slice(0,3)];
    if(month){
      const detectedDate=`${m[3]}-${pad(month)}-${pad(m[1])}`;
      return {raw:m[0],detectedDate,...compareSearchDate(detectedDate,baseDateStr)};
    }
  }

  return {raw:null,detectedDate:null,comparison:'日付表記なし',isRecent:null};
}

export function parseSearch(html,clockDate=getTodayJstDate()){
  if(/challenge-form|anomaly-modal|Unfortunately, bots use DuckDuckGo/i.test(html))throw Error('DuckDuckGoが自動アクセスの確認を要求しています。検索結果は取得できませんでした。');
  const anchors=[...html.matchAll(/<a\b([^>]*\bclass\s*=\s*["'][^"']*\bresult__a\b[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi)];
  const results=[],seen=new Set();
  for(let i=0;i<anchors.length && results.length<5;i++){
    const match=anchors[i],href=match[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i);if(!href)continue;
    let url;try{url=new URL(decode(href[2]),'https://duckduckgo.com');if(url.hostname==='duckduckgo.com' && url.pathname==='/l/')url=new URL(url.searchParams.get('uddg'));}catch{continue;}
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password || seen.has(url.href))continue;
    const section=html.slice(match.index+match[0].length,anchors[i+1]?.index??html.length);
    const snippet=section.match(/<(?:a|div|span)\b[^>]*\bclass\s*=\s*["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
    seen.add(url.href);
    const title=plain(match[2]).slice(0,240);
    const snippetText=plain(snippet?.[1]||'').slice(0,600);
    const date=extractSearchDate(`${snippetText} ${title}`,clockDate);
    results.push({title,url:url.href.slice(0,2000),snippet:snippetText,date});
  }
  if(!results.length && !/no-results|No results found|検索結果が見つかりません/i.test(html))throw Error('DuckDuckGoの検索結果を読み取れませんでした。');
  return results;
}

export async function searchDuckDuckGo(query,{signal,fetchImpl=fetch,clockDate}={}){
  if(typeof query!=='string' || !query.trim() || query.length>300)throw Error('Search query must contain 1–300 characters');
  const baseClockDate=clockDate||getTodayJstDate();
  const url=new URL('https://html.duckduckgo.com/html/');url.searchParams.set('q',query.trim());
  const combined=signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000);
  const response=await fetchImpl(url,{signal:combined,redirect:'error',headers:{'User-Agent':'Qwen27-Framework/0.1','Accept':'text/html'}});
  if(!response.ok)throw Error('DuckDuckGo HTTP '+response.status);
  if(!/text\/html/i.test(response.headers.get('content-type')||''))throw Error('DuckDuckGo returned a non-HTML response');
  let size=0;const chunks=[];
  for await(const chunk of response.body){size+=chunk.length;if(size>524288){await response.body.cancel?.().catch(()=>{});throw Error('Search response is too large');}chunks.push(chunk);}
  return {
    provider:'DuckDuckGo',
    query:query.trim(),
    searchedAt:new Date().toISOString(),
    clockDate:baseClockDate,
    results:parseSearch(Buffer.concat(chunks).toString('utf8'),baseClockDate),
    notice:`検索結果の抜粋です。リンク先本文は取得していません。基準日（${baseClockDate}）と各結果の日付を比較して情報の新旧・鮮度を判断してください。`
  };
}

function enrichResultDates(results, clockDate, sourceLabel)
{
  return (results || []).map(row =>
  {
    const date = row.date || (row.detectedDate
      ? { raw: row.rawDate || row.detectedDate, detectedDate: row.detectedDate, ...compareSearchDate(row.detectedDate, clockDate) }
      : extractSearchDate(`${row.snippet || ''} ${row.title || ''}`, clockDate));
    const { detectedDate: _d, rawDate: _r, ...rest } = row;
    return { ...rest, date, ...(row.source || !sourceLabel ? {} : { source: sourceLabel }) };
  });
}

export function detectSearchRoute(rawQuery)
{
  const trimmed = String(rawQuery ?? '').trim();
  const prefix = trimmed.match(/^(x|twitter|maps?|gmaps|news|url|fetch|web)\s*:\s*([\s\S]+)$/i);
  if (prefix)
  {
    const kind = prefix[1].toLowerCase(), body = prefix[2].trim();
    if (kind === 'x' || kind === 'twitter') return { sources: ['x'], query: body };
    if (kind === 'map' || kind === 'maps' || kind === 'gmaps') return { sources: ['maps'], query: body };
    if (kind === 'news') return { sources: ['news', 'web'], query: body };
    if (kind === 'url' || kind === 'fetch') return { sources: ['url'], query: body };
    return { sources: ['web'], query: body };
  }
  const urlMatch = trimmed.match(/^https?:\/\/\S+$/i);
  if (urlMatch)
  {
    if (parseGoogleMapsUrl(trimmed)) return { sources: ['maps'], query: trimmed };
    if (parseXTarget(trimmed)) return { sources: ['x'], query: trimmed };
    return { sources: ['url'], query: trimmed };
  }
  if (/site:(?:x|twitter)\.com/i.test(trimmed) || /(?:Xで|Twitterで|ツイッター|ツイート|ポスト検索)/i.test(trimmed) || parseXTarget(trimmed))
  {
    const clean = trimmed.replace(/site:(?:x|twitter)\.com\s*/gi, '').trim() || trimmed;
    return { sources: ['x'], query: clean };
  }
  if (/site:google\.com\/maps/i.test(trimmed) || /(?:Googleマップ|グーグルマップ|営業時間|定休日|電話番号|住所|行き方|最寄り|周辺|口コミ|ラーメン|カフェ|レストラン|居酒屋|ホテル|病院|駐車場)/i.test(trimmed))
  {
    const clean = trimmed.replace(/site:google\.com\/maps\s*/gi, '').trim() || trimmed;
    return { sources: ['maps', 'web'], query: clean };
  }
  if (/(?:ニュース|速報|最新|発表|発売|天気|株価|為替|選挙|試合)/i.test(trimmed))
    return { sources: ['web', 'news'], query: trimmed };
  return { sources: ['web'], query: trimmed };
}

async function runWebWithFallback(query, opts)
{
  try
  {
    const ddg = await searchDuckDuckGo(query, opts);
    if (ddg.results.length > 0) return ddg;
  }
  catch (err)
  {
    if (opts.signal?.aborted) throw err;
  }
  return searchBingRss(query, opts);
}

export async function searchSmart(rawQuery, { signal, fetchImpl = fetch, lookupImpl, clockDate, sources, limit = 6 } = {})
{
  const text = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  const isDirectUrl = /^https?:\/\/\S+$/i.test(text);
  if (!text || text.length > (isDirectUrl ? 500 : 300))
    throw Error('Search query must contain 1–300 characters');

  const baseClock = clockDate || getTodayJstDate();
  const route = detectSearchRoute(text);
  const useSources = Array.isArray(sources) && sources.length ? sources : route.sources;
  const q = Array.isArray(sources) && sources.length && !/^(?:x|twitter|maps?|gmaps|news|url|fetch|web)\s*:/i.test(text) ? text : route.query;

  const opts = { signal, fetchImpl, lookupImpl, clockDate: baseClock, limit };
  const tasks = useSources.map(async src =>
  {
    if (src === 'x')
    {
      const xTarget = parseXTarget(q);
      if (xTarget && (/https?:\/\//i.test(q) || /^@[A-Za-z0-9_]+$/i.test(q)))
        return fetchXPostOrProfile(xTarget, opts);
      return searchXRealtime(q, opts);
    }
    if (src === 'maps') return searchGoogleMaps(q, opts);
    if (src === 'news') return searchGoogleNewsRss(q, opts);
    if (src === 'url') return fetchWebPageText(q, opts);
    return runWebWithFallback(q, opts);
  });

  const settled = await Promise.allSettled(tasks);
  const merged = [], seenUrls = new Set(), providers = [], errors = [];
  for (const s of settled)
  {
    if (s.status !== 'fulfilled') { errors.push(s.reason?.message || String(s.reason)); continue; }
    providers.push(s.value.provider);
    for (const r of enrichResultDates(s.value.results, baseClock, s.value.provider))
    {
      if (!r?.url || seenUrls.has(r.url)) continue;
      seenUrls.add(r.url);
      merged.push(r);
      if (merged.length >= Math.max(limit, 8)) break;
    }
  }
  if (!providers.length)
    throw Error(`DuckDuckGo/検索に失敗しました: ${errors.join(' / ')}`);

  return {
    provider: providers.join(' + '),
    providers,
    query: q,
    searchedAt: new Date().toISOString(),
    clockDate: baseClock,
    results: merged.slice(0, Math.max(limit, 6)),
    notice: `取得元: ${providers.join(', ')}（基準日: ${baseClock}）。情報の日付と出典URLを明示して回答してください。`,
  };
}
