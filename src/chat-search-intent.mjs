import { parseGoogleMapsUrl } from './search-maps.mjs';
import { parseXTarget } from './search-x.mjs';

const CASUAL_ONLY_RE = /^(?:おはよう(?:ございます)?|こんにちは|こんばんは|おやすみ(?:なさい)?|ありがとう(?:ございます)?|了解(?:です)?|なるほど(?:ね)?|元気[？?]?|調子どう[？?]?|ただいま|おかえり|お疲れ(?:様|さま)?(?:です)?|草+|ｗｗ+|やあ|ハロー|続けて|長めに続けて)[！!。.\s]*$/i;
const PERSONAL_NO_LOOKUP_RE = /(?:寝不足|だるい|疲れ(?:て|た)|眠い|悩み|愚痴|雑談|励まし|しりとり|冗談)/i;
const TIMELESS_TECH_RE = /\b(?:tcp|udp|http\/?[123]|quic|dns|tls|ssl|sql|regex|正規表現|アルゴリズム|計算量|ポインタ|参照渡し|所有権|ライフタイム|再帰)\b/i;

const EXPLICIT_SEARCH_RE = /(?:検索(?:して|しよ|する|を)?|調べて|ググって|ググっ|web\s*検索|ネット(?:で|上)|ソース(?:を|は)|出典(?:を|は)|公式(?:ドキュメント|サイト|発表|ページ)|裏付け|ファクトチェック)/i;
const X_INTENT_RE = /(?:(?:^|[\s、。「])(?:x|twitter)(?:で|の|上|を|に|から)|ツイッター|ツイート|リポスト|バズ|炎上|トレンド|リアルタイム検索|投稿(?:がある|を|は|を見))/i;
const MAPS_EXPLICIT_RE = /(?:google\s*マップ|google\s*map|グーグルマップ|地図(?:で|上|を)|マップ(?:で|上|を)|営業時間|定休日|電話番号|住所(?:は|を)?|行き方|アクセス(?:は|を)?|最寄り(?:駅)?|口コミ|クチコミ|評価付き|評価(?:は|を|高))/i;
const PLACE_CAT_RE = /(?:ラーメン|カフェ|喫茶|レストラン|居酒屋|ランチ|ディナー|焼肉|寿司|鮨|パスタ|パン屋|スイーツ|ホテル|旅館|温泉|駐車場|パーキング|病院|クリニック|薬局|タワー|美術館|博物館|動物園|水族館|公園|遊園地|神社|お寺|ショッピング|お店|店舗|本店|支店)/i;
const LOCAL_QUALIFIER_RE = /(?:おすすめ|オススメ|人気|有名|おいしい|美味しい|美味い|近く|周辺|付近|駅|東京|新宿|渋谷|池袋|品川|上野|秋葉原|銀座|六本木|横浜|大宮|千葉|大阪|梅田|難波|京都|神戸|名古屋|福岡|博多|札幌|仙台|広島|どこ|教えて|探して|ある[？?]?|[0-9]+軒)/i;
const LIVE_FACT_RE = /(?:天気|気温|降水|台風|地震|運行情報|遅延|ニュース|速報|話題|流行|ランキング|株価|為替|ドル円|円安|円高|ビットコイン|仮想通貨|価格|値段|料金|いくら|相場|発売日|リリース|公開日|開催|日程|スケジュール|試合|結果|スコア|順位|選挙|総理|大統領|新機能|アプデ|アップデート|バージョン|version|lts|今(?:日|週|週末|月|年|いくつ)|明日|明後日|昨日|202[5-9]年|203\d年)/i;
const ENTITY_QUESTION_RE = /(?:おすすめ|オススメ|評判|口コミ|レビュー|スペック|性能|特徴|違い|比較|いつ(?:出る|発売|公開|から)|どこ(?:にある|で買える|から|へ)|誰(?:が|だ)|どうなった|売ってる|買える|対応して(?:る|いる)|って何|って今|知ってる|教えて)/i;
const FOLLOWUP_RE = /(?:そこ|その店|それ|さっきの|詳しく|xで|xの|twitter|マップで|googleマップ|口コミ|評価|営業時間|住所|アクセス|値段|最新)/i;

function extractTopicFromHistory(conversationContext)
{
  if (!Array.isArray(conversationContext)) return '';
  for (let i = conversationContext.length - 1; i >= 0; i--)
  {
    const u = String(conversationContext[i]?.user ?? '').trim();
    if (!u || u.startsWith('[')) continue;
    return u.slice(0, 80);
  }
  return '';
}

function cleanQueryForSource(raw, source)
{
  const quoted = raw.match(/[「『]([^」』]{2,60})[」』]/);
  if (quoted && (source === 'x' || source === 'maps'))
  {
    const rest = raw.replace(quoted[0], ' ').replace(/[、。?？!！]/g, ' ').trim();
    const loc = rest.match(/(東京|新宿|渋谷|池袋|品川|横浜|大阪|梅田|京都|名古屋|福岡|札幌|仙台|\S+駅|\S+周辺)/);
    return loc && !quoted[1].includes(loc[1]) ? `${loc[1]} ${quoted[1]}`.slice(0, 120) : quoted[1].slice(0, 120);
  }
  let s = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/(?:google\s*マップ|google\s*map|グーグルマップ|x|twitter|ツイッター)(?:で|の|上|に|から)?/gi, ' ')
    .replace(/(?:現在|今|いま|最近)(?:の|で)?(?:どんな)?(?:投稿|ポスト|ツイート|つぶやき|評価|口コミ)?(?:がある|を|は|って)?/g, ' ')
    .replace(/(?:について|の評価付き|のおすすめ|を?(?:\d+軒|\d+件)ほど|って(?:今|いま)?(?:いくつ|何|誰|どこ|いつ))[?？。！!]*/g, ' ')
    .replace(/(?:を|について)?(?:調べて|検索して|ググって|教えて|見つけて|探して)(?:ください|くれ|ほしい|みる|みて)?[?？。！!]*$/g, '')
    .replace(/[「」『』、。?？!！]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:の|が|を|に|へ|で|と|から|より|も|は)+\s*/, '')
    .trim();
  if (source === 'maps')
    s = s.replace(/\b(?:おすすめ|評価付き|口コミ|営業時間|定休日|住所|電話番号|アクセス)\b/g, ' ').replace(/\s+/g, ' ').trim();
  return (s || raw).slice(0, 160);
}

export function detectChatSearchPlan(goal, conversationContext = [], { hasImages = false } = {})
{
  const raw = typeof goal === 'string' ? goal.trim() : '';
  if (!raw || raw.length > 500 || CASUAL_ONLY_RE.test(raw)) return null;

  const prefix = raw.match(/^(x|twitter|maps?|gmaps|news|url|fetch|web)\s*:\s*([\s\S]+)$/i);
  if (prefix)
  {
    const k = prefix[1].toLowerCase(), body = prefix[2].trim();
    const src = (k === 'x' || k === 'twitter') ? ['x'] : (k === 'map' || k === 'maps' || k === 'gmaps') ? ['maps', 'web'] : k === 'news' ? ['news', 'web'] : k === 'url' || k === 'fetch' ? ['url'] : ['web'];
    return { query: body.slice(0, 300), sources: src, operation: src[0] === 'x' ? 'X検索' : src[0] === 'maps' ? 'Googleマップ検索' : 'Web検索' };
  }

  const mapsUrl = parseGoogleMapsUrl(raw);
  if (mapsUrl) return { query: mapsUrl.url, sources: ['maps'], operation: 'Googleマップ検索' };

  const xTarget = parseXTarget(raw);
  if (xTarget && /https?:\/\//i.test(raw)) return { query: xTarget.url, sources: ['x'], operation: 'X投稿取得' };

  const anyUrl = raw.match(/https?:\/\/[^\s<>()]+/i);
  if (anyUrl) return { query: anyUrl[0], sources: ['url'], operation: 'Webページ読取' };

  if (xTarget || X_INTENT_RE.test(raw))
  {
    let q = xTarget ? `@${xTarget.user}` : cleanQueryForSource(raw, 'x');
    if ((q.length < 4 || FOLLOWUP_RE.test(raw)) && !xTarget)
    {
      const prev = extractTopicFromHistory(conversationContext);
      if (prev) q = `${cleanQueryForSource(prev, 'x')} ${q}`.trim().slice(0, 160);
    }
    return { query: q || raw.slice(0, 160), sources: ['x'], operation: 'X(Twitter)検索' };
  }

  if (MAPS_EXPLICIT_RE.test(raw) || (PLACE_CAT_RE.test(raw) && LOCAL_QUALIFIER_RE.test(raw)))
  {
    let q = cleanQueryForSource(raw, 'maps');
    if (q.length < 4 && FOLLOWUP_RE.test(raw))
    {
      const prev = extractTopicFromHistory(conversationContext);
      if (prev) q = `${cleanQueryForSource(prev, 'maps')} ${q}`.trim().slice(0, 160);
    }
    return { query: q || raw.slice(0, 160), sources: ['maps', 'web'], operation: 'Googleマップ検索' };
  }

  if (EXPLICIT_SEARCH_RE.test(raw))
  {
    const cleaned = raw
      .replace(/って?(?:どうなった|何|いくつ|教えて|調べて|検索して|ググって)[？?。！!]*$/g, '')
      .replace(/(?:を|について)?(?:調べて|検索して|ググって|教えて)(?:ください|くれ|ほしい)?[？?。！!]*$/g, '')
      .trim() || raw;
    return { query: cleaned.slice(0, 160), sources: ['web', 'news'], operation: 'Web検索' };
  }

  if (hasImages) return null;

  if (PERSONAL_NO_LOOKUP_RE.test(raw) && !LIVE_FACT_RE.test(raw)) return null;
  if (LIVE_FACT_RE.test(raw))
    return { query: cleanQueryForSource(raw, 'web'), sources: ['web', 'news'], operation: 'Web・ニュース検索' };

  if (!TIMELESS_TECH_RE.test(raw) && ENTITY_QUESTION_RE.test(raw) && raw.length >= 6)
  {
    const q = cleanQueryForSource(raw, 'web');
    if (q.length >= 3) return { query: q, sources: ['web'], operation: 'Web検索' };
  }

  return null;
}

export function detectChatSearchQuery(goal, conversationContext = [])
{
  return detectChatSearchPlan(goal, conversationContext)?.query ?? null;
}
