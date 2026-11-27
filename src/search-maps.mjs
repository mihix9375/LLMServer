import { getTodayJstDate } from './clock.mjs';
import { BROWSER_UA, decodeHtmlEntities, readTextLimited } from './search-web.mjs';

export function parseGoogleMapsUrl(text)
{
  const m = String(text ?? '').match(/https?:\/\/(?:www\.)?(?:google\.[a-z.]+\/maps[^\s<>()]+|maps\.google\.[a-z.]+\/[^\s<>()]+|maps\.app\.goo\.gl\/[A-Za-z0-9_-]+|goo\.gl\/maps\/[A-Za-z0-9_-]+)/i);
  if (!m) return null;
  let url;
  try { url = new URL(m[0]); } catch { return null; }
  const isShort = /^(?:maps\.app\.goo\.gl|goo\.gl)$/i.test(url.hostname);
  const placeMatch = url.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/i);
  let query = placeMatch ? decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')) : (url.searchParams.get('q') || url.searchParams.get('query') || '');
  query = query.replace(/^place_id:/i, '').trim();
  return { url: url.href, isShort, query };
}

function extractHours(rawHours)
{
  if (!Array.isArray(rawHours)) return null;
  const list = rawHours
    .filter(d => Array.isArray(d) && typeof d[0] === 'string')
    .slice(0, 3)
    .map(d => `${d[0]}:${Array.isArray(d[1]) ? d[1].join('/') : ''}`);
  return list.length ? list.join(', ') : null;
}

export function extractGoogleMapsPlaces(data, limit = 6)
{
  const places = [], seen = new Set();
  function walk(node)
  {
    if (places.length >= limit || !Array.isArray(node)) return;
    if (node.length > 80 && typeof node[11] === 'string' && node[11].trim() && typeof node[78] === 'string' && node[78].length >= 10)
    {
      const placeId = node[78].trim();
      const name = node[11].trim();
      if (!seen.has(placeId))
      {
        seen.add(placeId);
        const rating = typeof node[4]?.[7] === 'number' ? node[4][7] : null;
        const reviews = typeof node[4]?.[8] === 'number' ? node[4][8] : null;
        const categories = Array.isArray(node[13]) ? node[13].filter(x => typeof x === 'string').slice(0, 3) : [];
        const address = (typeof node[39] === 'string' && node[39])
          || (typeof node[18] === 'string' && node[18])
          || (Array.isArray(node[2]) ? node[2].filter(x => typeof x === 'string').join(' ') : '');
        const phone = typeof node[178]?.[0]?.[0] === 'string' ? node[178][0][0] : null;
        const website = typeof node[7]?.[0] === 'string' ? node[7][0] : null;
        const summary = (typeof node[32]?.[0]?.[1] === 'string' && node[32][0][1])
          || (typeof node[32]?.[1]?.[1] === 'string' && node[32][1][1]) || null;
        const lat = typeof node[9]?.[2] === 'number' ? node[9][2] : null;
        const lng = typeof node[9]?.[3] === 'number' ? node[9][3] : null;
        const hours = extractHours(node[34]?.[1]);
        const parts = [
          rating != null ? `★${rating}${reviews != null ? ` (${reviews.toLocaleString('en-US')}件)` : ''}` : '',
          categories.length ? categories.join('・') : '',
          address ? `住所: ${address}` : '',
          hours ? `営業時間: ${hours}` : '',
          phone ? `TEL: ${phone}` : '',
          summary ? `概要: ${summary}` : '',
          website ? `公式: ${website}` : '',
          lat != null && lng != null ? `座標: ${lat.toFixed(6)},${lng.toFixed(6)}` : '',
        ].filter(Boolean);
        places.push({
          title: rating != null ? `${name} (★${rating}${reviews != null ? ` / ${reviews}件` : ''})` : name,
          url: `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`,
          snippet: parts.join(' | ').slice(0, 600),
          detectedDate: null,
          rawDate: null,
          place: { name, rating, reviews, categories, address, phone, website, hours, lat, lng, placeId },
        });
      }
      return;
    }
    for (const child of node) walk(child);
  }
  walk(data);
  return places;
}

export async function searchNominatim(query, { signal, fetchImpl = fetch, clockDate, limit = 5 } = {})
{
  const baseClock = clockDate || getTodayJstDate();
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query.trim())}&format=jsonv2&addressdetails=1&extratags=1&limit=${limit}&accept-language=ja`;
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
  const res = await fetchImpl(url, { signal: sig, headers: { 'User-Agent': 'Qwen27-Framework/0.2 (personal local assistant)' } });
  if (!res.ok) throw Error('Nominatim HTTP ' + res.status);
  const items = JSON.parse(await readTextLimited(res, 524288));
  const results = (Array.isArray(items) ? items : []).slice(0, limit).map(it =>
  {
    const name = String(it.name || it.display_name || '').split(',')[0].trim();
    const tags = it.extratags || {};
    const parts = [
      it.type ? `種別: ${it.type}` : '',
      it.display_name ? `住所: ${it.display_name}` : '',
      tags.opening_hours ? `営業時間: ${tags.opening_hours}` : '',
      tags.phone || tags['contact:phone'] ? `TEL: ${tags.phone || tags['contact:phone']}` : '',
      tags.website || tags['contact:website'] ? `公式: ${tags.website || tags['contact:website']}` : '',
      it.lat && it.lon ? `座標: ${Number(it.lat).toFixed(6)},${Number(it.lon).toFixed(6)}` : '',
    ].filter(Boolean);
    return {
      title: name || query.trim(),
      url: it.lat && it.lon ? `https://www.google.com/maps/search/?api=1&query=${it.lat},${it.lon}` : `https://www.openstreetmap.org/${it.osm_type}/${it.osm_id}`,
      snippet: parts.join(' | ').slice(0, 600),
      detectedDate: null,
      rawDate: null,
      place: { name, address: it.display_name, lat: Number(it.lat), lng: Number(it.lon), phone: tags.phone || null, website: tags.website || null },
    };
  });
  return { provider: 'OpenStreetMap (Nominatim)', query: query.trim(), searchedAt: new Date().toISOString(), clockDate: baseClock, results, notice: `OpenStreetMap 地図検索結果です（基準日: ${baseClock}）。` };
}

async function resolveMapsQuery(queryOrUrl, { signal, fetchImpl })
{
  const parsed = parseGoogleMapsUrl(queryOrUrl);
  if (!parsed) return String(queryOrUrl ?? '').trim();
  if (parsed.query) return parsed.query;
  if (!parsed.isShort) return String(queryOrUrl ?? '').trim();
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
  const res = await fetchImpl(parsed.url, { signal: sig, redirect: 'manual', headers: { 'User-Agent': BROWSER_UA } });
  const loc = res.headers.get('location') || '';
  await res.body?.cancel?.().catch(() => {});
  const resolved = parseGoogleMapsUrl(loc);
  return resolved?.query || loc || parsed.url;
}

export async function searchGoogleMaps(queryOrUrl, { signal, fetchImpl = fetch, clockDate, limit = 6 } = {})
{
  const baseClock = clockDate || getTodayJstDate();
  const cleanQ = await resolveMapsQuery(queryOrUrl, { signal, fetchImpl });
  try
  {
    const sig1 = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
    const pageUrl = `https://www.google.com/maps/search/${encodeURIComponent(cleanQ)}?hl=ja`;
    const res1 = await fetchImpl(pageUrl, { signal: sig1, headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ja,en;q=0.8' } });
    if (res1.ok)
    {
      const html = await readTextLimited(res1, 1_048_576);
      const linkMatch = html.match(/href="(\/search\?tbm=map[^"]+)"/i);
      if (linkMatch)
      {
        const tbmUrl = 'https://www.google.com' + decodeHtmlEntities(linkMatch[1]);
        const sig2 = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
        const res2 = await fetchImpl(tbmUrl, { signal: sig2, headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'ja,en;q=0.8' } });
        if (res2.ok)
        {
          const raw = await readTextLimited(res2, 1_572_864);
          const json = JSON.parse(raw.replace(/^\)\]\}'\s*/, ''));
          const results = extractGoogleMapsPlaces(json, limit);
          if (results.length > 0)
            return { provider: 'Google Maps', query: cleanQ, searchedAt: new Date().toISOString(), clockDate: baseClock, results, notice: `Googleマップの公開店舗・施設データです（基準日: ${baseClock}）。` };
        }
      }
    }
  }
  catch (err)
  {
    if (signal?.aborted) throw err;
  }
  return searchNominatim(cleanQ, { signal, fetchImpl, clockDate: baseClock, limit: Math.min(limit, 5) });
}
