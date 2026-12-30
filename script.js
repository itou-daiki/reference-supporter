// 引用参考文献作成ツール
// 構成: 1) HTML取得・文字コード判定  2) Webページ解析  3) 論文・書籍の検索  4) 引用形式  5) UI

// ============================================================
// HTML取得（CORSプロキシ経由）と文字コード判定
// ============================================================

// 利用するプロキシ（上から順に試行）
// ・HTMLをそのまま返すもの（バイト列を受け取り、こちらで文字コードを判定）
// ・r.jina.ai はレンダリング済みHTMLをUTF-8で返す（JS描画ページにも対応）
const HTML_PROXY_CONFIGS = [
    {
        name: 'codetabs',
        build: (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
        timeout: 10000
    },
    {
        name: 'allorigins',
        build: (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
        timeout: 10000
    },
    {
        name: 'jina',
        build: (u) => `https://r.jina.ai/${u}`,
        headers: { 'X-Return-Format': 'html' },
        timeout: 20000
    },
    {
        // J-STAGE のようにレンダリング用ブラウザからの取得を拒否するサイト向け（直接取得モード）
        name: 'jina-direct',
        build: (u) => `https://r.jina.ai/${u}`,
        headers: { 'X-Return-Format': 'html', 'X-Engine': 'direct' },
        timeout: 20000
    },
    {
        name: 'cors.lol',
        build: (u) => `https://api.cors.lol/?url=${encodeURIComponent(u)}`,
        timeout: 10000
    },
    {
        name: 'cors.sh',
        build: (u) => `https://proxy.cors.sh/${u}`,
        headers: { 'x-cors-api-key': 'temp_892349872349872' },
        timeout: 10000
    }
];

// Content-Type ヘッダから charset を取り出す
function charsetFromContentType(contentType) {
    if (!contentType) return null;
    const m = /charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(contentType);
    return m ? m[1].toLowerCase() : null;
}

// HTML先頭付近の <meta charset> / <meta http-equiv="Content-Type"> から charset を取り出す
function charsetFromHtmlHead(bytes) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 8192)));
    const m1 = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head);
    if (m1) return m1[1].toLowerCase();
    const m2 = /<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)["']/i.exec(head);
    if (m2) return m2[1].toLowerCase();
    return null;
}

function normalizeCharsetLabel(label) {
    if (!label) return null;
    const l = label.toLowerCase().replace(/_/g, '-');
    if (['shift-jis', 'shiftjis', 'sjis', 'x-sjis', 'ms932', 'windows-31j', 'cp932', 'shift-jis'].includes(l)) return 'shift_jis';
    if (['euc-jp', 'eucjp', 'x-euc-jp'].includes(l)) return 'euc-jp';
    if (['iso-2022-jp', 'jis', 'csiso2022jp'].includes(l)) return 'iso-2022-jp';
    if (['utf8', 'utf-8', 'unicode-1-1-utf-8'].includes(l)) return 'utf-8';
    return l;
}

function countReplacementChars(text) {
    let n = 0;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 0xFFFD) n++;
    }
    return n;
}

function tryDecode(bytes, label, fatal) {
    try {
        return new TextDecoder(label, { fatal }).decode(bytes);
    } catch {
        return null;
    }
}

// バイト列を文字コードを判定してデコードする
// 1. UTF-8として厳密にデコードできればそれを採用（プロキシがUTF-8に変換済みの場合を含む）
// 2. ヘッダ / <meta> で宣言された文字コード
// 3. 日本語でよく使われる文字コードを試し、置換文字(U+FFFD)が最も少ないものを採用
function decodeHtmlBytes(buffer, contentType) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length === 0) return '';

    // BOM
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        return new TextDecoder('utf-8').decode(bytes);
    }

    const strictUtf8 = tryDecode(bytes, 'utf-8', true);
    if (strictUtf8 !== null) return strictUtf8;

    const declared = normalizeCharsetLabel(charsetFromContentType(contentType))
        || normalizeCharsetLabel(charsetFromHtmlHead(bytes));

    const candidates = [];
    if (declared && declared !== 'utf-8') candidates.push(declared);
    ['shift_jis', 'euc-jp', 'iso-2022-jp'].forEach(c => { if (!candidates.includes(c)) candidates.push(c); });

    let best = null;
    let bestScore = Infinity;
    for (const label of candidates) {
        const text = tryDecode(bytes, label, false);
        if (text === null) continue;
        const score = countReplacementChars(text);
        if (score < bestScore) {
            bestScore = score;
            best = text;
            if (score === 0) break;
        }
    }
    if (best !== null) return best;
    return new TextDecoder('utf-8').decode(bytes);
}

// プロキシからの応答がHTMLらしいか判定（エラーメッセージや空応答を除外）
function looksLikeHtml(text) {
    if (!text || text.length < 100) return false;
    const head = text.slice(0, 4000).toLowerCase();
    return head.includes('<html') || head.includes('<head') || head.includes('<title') || head.includes('<meta') || head.includes('<body');
}

// サーバエラー・アクセス拒否・Bot判定ページなど、目的のページではない応答か判定
const ERROR_PAGE_TITLE_PATTERNS = [/\b(500|502|503|504|403|401)\b.*(error|エラー)/i, /(error|エラー).*\b(500|502|503|504|403|401)\b/i, /internal server error/i, /service unavailable/i, /bad gateway/i, /gateway time-?out/i, /forbidden/i, /access denied/i, /just a moment/i, /attention required/i, /are you a robot/i, /captcha/i, /^\s*error\s*$/i, /サーバー?エラー/];

function looksLikeErrorPage(html) {
    const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html.slice(0, 20000));
    const title = m ? m[1].replace(/\s+/g, ' ').trim() : '';
    if (!title) return false;
    return ERROR_PAGE_TITLE_PATTERNS.some(p => p.test(title));
}

// 1つのプロキシからHTMLを取得（HTMLらしい応答が得られなければ reject）
async function fetchHtmlFromProxy(config, url, signal) {
    const response = await fetch(config.build(url), {
        signal,
        headers: config.headers || {}
    });
    if (!response.ok) {
        throw new Error(`${config.name}: HTTP ${response.status}`);
    }
    const buffer = await response.arrayBuffer();
    const html = decodeHtmlBytes(buffer, response.headers.get('content-type'));
    if (!looksLikeHtml(html)) {
        throw new Error(`${config.name}: HTMLではない応答`);
    }
    if (looksLikeErrorPage(html)) {
        throw new Error(`${config.name}: エラーページが返された`);
    }
    return html;
}

// 指定URLのHTMLを取得する
// 応答しないプロキシで待たされないよう、全プロキシへ同時に要求し、最初に有効なHTMLを返したものを採用する
async function fetchHtmlViaProxy(url) {
    const controllers = HTML_PROXY_CONFIGS.map(() => new AbortController());
    const attempts = HTML_PROXY_CONFIGS.map((config, i) => {
        const timeoutId = setTimeout(() => controllers[i].abort(), config.timeout);
        return fetchHtmlFromProxy(config, url, controllers[i].signal)
            .finally(() => clearTimeout(timeoutId));
    });

    try {
        const html = await Promise.any(attempts);
        controllers.forEach(c => c.abort()); // 残りの要求を中断
        return html;
    } catch (aggregateError) {
        const reasons = (aggregateError && aggregateError.errors) || [];
        console.warn('All proxies failed:', reasons.map(e => (e && e.message) || String(e)));
        throw new Error('プロキシでの抽出に失敗しました');
    }
}

function isValidUrl(string) {
    try {
        const url = new URL(string);
        return /^https?:\/\//i.test(string) && !/\s/.test(string) && !url.username && !url.password;
    } catch {
        return false;
    }
}

function decoded(value) {
    try { return decodeURIComponent(value); } catch { return value; }
}

function publicAddress(value) {
    if (!isValidUrl(value)) return false;
    const u = new URL(value);
    const host = u.hostname.replace(/\.$/, '');
    if (!host.includes('.') || /\.(?:localhost|local|internal|lan)$/i.test(host)) return false;
    if (/^(?:127|10|0|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\./.test(host)) return false;
    const params = decoded(decoded(u.search + u.hash));
    if (/[\w.+-]+@[\w.-]+\.\w+/.test(params)) return false;
    return !/[?#&;](?:key|sig|auth|code|[^?#&;=]*(?:token|signature|secret|password|api[-_]?key|credential|session)[^?#&;=]*)=/i.test(params);
}


// ============================================================
// Webサイト情報解析（ページタイトル・サイト名の抽出）
// ============================================================

// 空白（全角スペース・改行・タブ含む）を1つの半角スペースに正規化
function cleanText(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[\s　 ]+/g, ' ').trim();
}

// 比較用に正規化（小文字化・空白除去・全角英数を半角に）
function normalizeForCompare(value) {
    return cleanText(value)
        .toLowerCase()
        .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/[\s　]/g, '')
        .replace(/[「」『』【】\[\]()（）]/g, '');
}

// 「公式サイト」「ホームページ」など、サイト名に付随しがちな一般語
const GENERIC_SITE_WORDS_REGEX = /(公式ホームページ|公式ウェブサイト|公式サイト|オフィシャルサイト|オフィシャル|公式|ホームページ|ウェブサイト|webサイト|website|officialsite|official|homepage|トップページ|top|hp)/g;

function stripGenericSiteWords(normalized) {
    return normalized.replace(GENERIC_SITE_WORDS_REGEX, '');
}

function isSameName(a, b) {
    const na = normalizeForCompare(a);
    const nb = normalizeForCompare(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    const sa = stripGenericSiteWords(na);
    const sb = stripGenericSiteWords(nb);
    if (sa && sb && sa === sb) return true; // 「文部科学省」と「文部科学省ホームページ」
    // 「日田高校」と「大分県立日田高校」のような包含関係（短い方が4文字以上で、極端な長さ差がない）
    const shorter = na.length <= nb.length ? na : nb;
    const longer = na.length <= nb.length ? nb : na;
    return shorter.length >= 4 && longer.includes(shorter) && shorter.length * 3 >= longer.length;
}

// タイトルをセパレータで分割（「ページ | サイト」「ページ - サイト」「ページ｜サイト」など）
const TITLE_SEPARATOR_REGEX = /\s*[|｜│‖]\s*|\s+[-–—−－―]\s+|\s*[»«›‹]\s*|\s*::\s*|\s+[>＞]\s+|\s+\/\s+/;

function splitTitle(title) {
    return cleanText(title).split(TITLE_SEPARATOR_REGEX).map(cleanText).filter(Boolean);
}

// ドメイン名（www. を除いたホスト名）
function getHostName(url) {
    try {
        return new URL(url).hostname.replace(/^www\./i, '');
    } catch {
        return '';
    }
}

// ホスト名からサイトを識別しそうなラベルを取り出す（例: kou.oita-ed.jp -> ["kou", "oita-ed", "oita", "ed"]）
const GENERIC_DOMAIN_LABELS = new Set(['www', 'co', 'ne', 'or', 'ac', 'go', 'lg', 'ed', 'gr', 'ad', 'jp', 'com', 'net', 'org', 'info', 'biz', 'edu', 'gov', 'io', 'app', 'dev', 'pref', 'city', 'town', 'vill', 'blog', 'web', 'home', 'main', 'html', 'php']);

function domainKeywords(url) {
    const host = getHostName(url).toLowerCase();
    if (!host) return [];
    const words = [];
    host.split('.').forEach(label => {
        if (!label || GENERIC_DOMAIN_LABELS.has(label)) return;
        words.push(label);
        label.split(/[-_]/).forEach(part => { if (part.length >= 3 && !GENERIC_DOMAIN_LABELS.has(part)) words.push(part); });
    });
    return [...new Set(words)].filter(w => w.length >= 3);
}

// セグメントがドメイン名に由来しそうか（例: "Vector" と vector.co.jp）
function matchesDomain(segment, url) {
    const seg = normalizeForCompare(segment).replace(/[^a-z0-9]/g, '');
    if (seg.length < 3) return false;
    return domainKeywords(url).some(word => {
        const w = word.replace(/[^a-z0-9]/g, '');
        return w.length >= 3 && (seg === w || (seg.length >= 4 && w.includes(seg)) || (w.length >= 4 && seg.includes(w)));
    });
}

// Cookie同意バナーやエラーページなど、ページタイトルとして不適切なもの
const TITLE_REJECT_PATTERNS = [/見つかりません/, /見つけることができません/, /存在しません/, /ページが(ありません|削除)/, /アクセスできません/, /cookie/i, /クッキー/, /欧州経済領域/, /\bEEA\b/, /プライバシーポリシー/, /privacy policy/i, /^404\b/, /page not found/i, /not found/i, /^error\b/i, /エラー/, /javascript.*(有効|enable)/i, /^(menu|メニュー|ナビゲーション|navigation)$/i, /^(skip to|本文へ|コンテンツへ)/i, /^(ページタイトル|タイトル|title|untitled|無題)$/i];

function isRejectedTitle(title) {
    return TITLE_REJECT_PATTERNS.some(p => p.test(title));
}

// 著作権表記からサイト名を推測（"Copyright © 2024 日田高校 All Rights Reserved." -> "日田高校"）
function siteNameFromCopyright(text) {
    let s = cleanText(text);
    if (!s) return '';
    s = s.replace(/copyright/ig, ' ')
        .replace(/©|\(c\)|（c）|&copy;/ig, ' ')
        .replace(/all\s+rights?\s+reserved\.?/ig, ' ')
        .replace(/\b(19|20)\d{2}\b(\s*[-–—~〜]\s*(19|20)?\d{2})?/g, ' ')
        .replace(/[,.。、]+$/g, ' ')
        .replace(/^[\s,.\-–—:：]+|[\s,.\-–—:：]+$/g, '')
        .trim();
    s = cleanText(s);
    if (!s || s.length < 2 || s.length > 60) return '';
    return s;
}

// JSON-LD を平坦化（@graph・配列を展開）
function flattenJsonLd(data, out = []) {
    if (!data) return out;
    if (Array.isArray(data)) {
        data.forEach(d => flattenJsonLd(d, out));
        return out;
    }
    if (typeof data === 'object') {
        out.push(data);
        if (data['@graph']) flattenJsonLd(data['@graph'], out);
    }
    return out;
}

function jsonLdTypes(obj) {
    const t = obj['@type'];
    if (!t) return [];
    return (Array.isArray(t) ? t : [t]).map(v => String(v).toLowerCase());
}

function jsonLdName(value, depth = 0) {
    if (!value || depth > 3) return '';
    if (typeof value === 'string') return cleanText(value);
    if (typeof value === 'number') return String(value);
    if (Array.isArray(value)) {
        for (const v of value) {
            const s = jsonLdName(v, depth + 1);
            if (s) return s;
        }
        return '';
    }
    if (typeof value === 'object') {
        if (value['@value'] !== undefined) return jsonLdName(value['@value'], depth + 1);
        return jsonLdName(value.name, depth + 1) || jsonLdName(value.headline, depth + 1) || jsonLdName(value.alternateName, depth + 1);
    }
    return '';
}

const JSONLD_PAGE_TYPES = ['article', 'newsarticle', 'blogposting', 'webpage', 'itempage', 'aboutpage', 'contactpage', 'faqpage', 'collectionpage', 'profilepage', 'qapage', 'techarticle', 'scholarlyarticle', 'report', 'creativework', 'product', 'event', 'recipe', 'videoobject'];

function collectJsonLdHints(doc) {
    const hints = { titles: [], siteNames: [] };
    doc.querySelectorAll('script[type="application/ld+json"]').forEach(element => {
        let parsed;
        try {
            parsed = JSON.parse(element.textContent);
        } catch {
            return;
        }
        flattenJsonLd(parsed).forEach(obj => {
            const types = jsonLdTypes(obj);
            if (types.includes('website') && obj.name) {
                hints.siteNames.push({ value: jsonLdName(obj.name), priority: 8, source: 'JSON-LD WebSite', strong: true });
            }
            if (obj.publisher) {
                const name = jsonLdName(obj.publisher);
                if (name) hints.siteNames.push({ value: name, priority: 4, source: 'JSON-LD publisher', strong: false });
            }
            if (types.includes('organization') && obj.name && !obj.publisher) {
                hints.siteNames.push({ value: jsonLdName(obj.name), priority: 3, source: 'JSON-LD Organization', strong: false });
            }
            if (types.some(t => JSONLD_PAGE_TYPES.includes(t))) {
                // Wikipedia のように name がタイトルで headline が説明文の場合があるため name を優先
                const name = jsonLdName(obj.name);
                const headline = jsonLdName(obj.headline);
                if (name) hints.titles.push({ value: name, priority: 7, source: 'JSON-LD name' });
                if (headline && headline !== name) hints.titles.push({ value: headline, priority: 7, source: 'JSON-LD headline' });
            }
        });
    });
    return hints;
}

function metaContent(doc, selector) {
    const el = doc.querySelector(selector);
    return el ? cleanText(el.getAttribute('content')) : '';
}

function elementText(doc, selector) {
    const el = doc.querySelector(selector);
    return el ? cleanText(el.textContent) : '';
}

function logoText(doc) {
    const selectors = ['header .logo img[alt]', '.site-logo img[alt]', '#logo img[alt]', '.logo img[alt]', 'header a[rel="home"] img[alt]', 'a.navbar-brand img[alt]', 'header h1 img[alt]', 'header h1 a', 'header .site-title', 'header .site-name', '.site-title', '.site-name', '#site-title', 'a[rel="home"]', 'a.navbar-brand', '.brand', 'header .logo', '#logo'];
    for (const selector of selectors) {
        const el = doc.querySelector(selector);
        if (!el) continue;
        const text = cleanText(el.tagName === 'IMG' ? el.getAttribute('alt') : el.textContent);
        if (text && text.length >= 2 && text.length <= 40 && !/^(logo|ロゴ|home|ホーム|top)$/i.test(text)) return text;
    }
    return '';
}

function pickBest(candidates, isValid) {
    let best = null;
    for (const c of candidates) {
        const value = cleanText(c.value);
        if (!value || !isValid(value)) continue;
        if (!best || c.priority > best.priority) best = { ...c, value };
    }
    return best ? best.value : '';
}

// 通常のセパレータで分割できないタイトルについて、末尾/先頭にサイト名（既知のもの、またはドメイン由来）が
// 「：」「:」「／」「/」「-」などで付いていれば取り除く（例: "学習指導要領：文部科学省"）
const LOOSE_SEPARATOR_REGEX = /\s*[：:／/\-－–—・]\s*/g;

function stripSiteNameAtEnds(title, knownSiteName, url, siteHints = []) {
    const matchesSite = (seg) => (knownSiteName && isSameName(seg, knownSiteName)) || matchesDomain(seg, url) || siteHints.some(h => isSameName(seg, h));
    const positions = [];
    let m;
    LOOSE_SEPARATOR_REGEX.lastIndex = 0;
    while ((m = LOOSE_SEPARATOR_REGEX.exec(title)) !== null) {
        if (m[0].length === 0) { LOOSE_SEPARATOR_REGEX.lastIndex++; continue; }
        positions.push({ start: m.index, end: m.index + m[0].length });
    }
    // 末尾側: 最後のセパレータ以降がサイト名なら除去
    for (let i = positions.length - 1; i >= 0; i--) {
        const tail = cleanText(title.slice(positions[i].end));
        const head = cleanText(title.slice(0, positions[i].start));
        if (head && tail && matchesSite(tail)) return { pageTitle: head, siteName: knownSiteName || tail, kind: knownSiteName ? 'known' : 'domain' };
    }
    // 先頭側: 最初のセパレータ以前がサイト名なら除去
    for (let i = 0; i < positions.length; i++) {
        const head = cleanText(title.slice(0, positions[i].start));
        const tail = cleanText(title.slice(positions[i].end));
        if (head && tail && matchesSite(head)) return { pageTitle: tail, siteName: knownSiteName || head, kind: knownSiteName ? 'known' : 'domain' };
    }
    return { pageTitle: title, siteName: '', kind: 'none' };
}

// タイトル文字列からサイト名を取り除き、ページタイトルを得る
// 戻り値: { pageTitle, siteName }  siteName は既知でなければタイトルから推測したもの（なければ ''）
// kind: 'known'(既知のサイト名と一致) / 'domain'(ドメイン名やその他のヒントと一致) / 'positional'(位置から推定) / 'none'
function separateTitleAndSite(rawTitle, knownSiteName, url, siteHints = []) {
    const segments = splitTitle(rawTitle);
    if (segments.length === 0) return { pageTitle: '', siteName: '', kind: 'none' };
    if (segments.length === 1) {
        const only = segments[0];
        if (knownSiteName && isSameName(only, knownSiteName)) return { pageTitle: '', siteName: knownSiteName, kind: 'known' };
        return stripSiteNameAtEnds(only, knownSiteName, url, siteHints);
    }

    const removeAt = (idx) => {
        const rest = segments.filter((_, i) => i !== idx);
        // サイト名が先頭なら「サイト | カテゴリ | ページ」形式とみなし最後を、そうでなければ先頭をページ名とする
        return rest.length === 0 ? '' : (idx === 0 ? rest[rest.length - 1] : rest[0]);
    };

    // 既知のサイト名と一致するセグメントを除去
    if (knownSiteName) {
        const idx = segments.findIndex(seg => isSameName(seg, knownSiteName));
        if (idx !== -1) return { pageTitle: removeAt(idx), siteName: knownSiteName, kind: 'known' };
    }

    // ドメイン名に由来するセグメント、または他のヒント（著作権表記・ロゴ等）と一致するセグメントをサイト名とみなす
    const domainIdx = segments.findIndex(seg => matchesDomain(seg, url) || siteHints.some(h => isSameName(seg, h)));
    if (domainIdx !== -1) {
        return { pageTitle: removeAt(domainIdx), siteName: segments[domainIdx], kind: 'domain' };
    }

    // 一般的な「ページタイトル | (カテゴリ |) サイト名」形式とみなす
    return { pageTitle: segments[0], siteName: segments[segments.length - 1], kind: 'positional' };
}

// HTMLからページタイトルとサイト名を抽出する（純粋関数・テスト可能）
function analyzeWebsiteHtml(html, url) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const jsonLd = collectJsonLdHints(doc);
    const hostName = getHostName(url);

    // ---- サイト名候補 ----
    const siteNameCandidates = [
        ...jsonLd.siteNames,
        { value: metaContent(doc, 'meta[property="og:site_name"]'), priority: 9, source: 'og:site_name' },
        { value: metaContent(doc, 'meta[name="og:site_name"]'), priority: 9, source: 'og:site_name' },
        { value: metaContent(doc, 'meta[name="application-name"]'), priority: 7, source: 'application-name' },
        { value: metaContent(doc, 'meta[name="DC.publisher"]'), priority: 6, source: 'DC.publisher' },
        { value: metaContent(doc, 'meta[name="dc.publisher"]'), priority: 6, source: 'DC.publisher' },
        { value: metaContent(doc, 'meta[name="site_name"]'), priority: 5, source: 'site_name' },
        { value: metaContent(doc, 'meta[name="apple-mobile-web-app-title"]'), priority: 4, source: 'apple-mobile-web-app-title' }
    ];
    const isValidSiteName = (v) => v.length >= 2 && v.length <= 60 && !/^https?:\/\//i.test(v) && !/^\d+$/.test(v);
    // strong: og:site_name など明示的にサイト名を示すもの / weak: 発行者名など、サイト名と一致しないこともあるもの
    const strongSiteName = pickBest(siteNameCandidates.filter(c => c.strong !== false && c.priority >= 7), isValidSiteName);
    const weakSiteName = pickBest(siteNameCandidates.filter(c => c.strong === false || c.priority < 7), isValidSiteName);
    const copyrightSiteName = siteNameFromCopyright(metaContent(doc, 'meta[name="copyright"]'))
        || siteNameFromCopyright(elementText(doc, 'footer .copyright, footer .copy, .copyright, #copyright, footer small, footer address'));
    const logoSiteName = logoText(doc);
    const siteHints = [weakSiteName, copyrightSiteName, logoSiteName].filter(v => v && isValidSiteName(v));
    let siteName = strongSiteName;

    // ---- タイトル候補 ----
    const documentTitle = elementText(doc, 'title');
    const h1Text = elementText(doc, 'h1');
    const titleCandidates = [
        ...jsonLd.titles,
        { value: metaContent(doc, 'meta[property="og:title"]'), priority: 9, source: 'og:title' },
        { value: metaContent(doc, 'meta[name="og:title"]'), priority: 9, source: 'og:title' },
        { value: metaContent(doc, 'meta[name="twitter:title"]'), priority: 8, source: 'twitter:title' },
        { value: metaContent(doc, 'meta[property="twitter:title"]'), priority: 8, source: 'twitter:title' },
        { value: metaContent(doc, 'meta[name="DC.title"]'), priority: 6, source: 'DC.title' },
        { value: metaContent(doc, 'meta[name="dc.title"]'), priority: 6, source: 'DC.title' },
        { value: metaContent(doc, 'meta[name="title"]'), priority: 6, source: 'meta title' },
        { value: documentTitle, priority: 5, source: 'title' },
        { value: elementText(doc, '.entry-title'), priority: 4, source: '.entry-title', fromDom: true },
        { value: elementText(doc, '.article-title'), priority: 4, source: '.article-title', fromDom: true },
        { value: elementText(doc, 'article h1'), priority: 4, source: 'article h1', fromDom: true },
        { value: elementText(doc, 'main h1'), priority: 4, source: 'main h1', fromDom: true },
        { value: h1Text, priority: 3, source: 'h1', fromDom: true },
        { value: elementText(doc, '.page-title'), priority: 3, source: '.page-title', fromDom: true },
        { value: elementText(doc, 'h2'), priority: 1, source: 'h2', fromDom: true }
    ]
        .filter(c => cleanText(c.value))
        .sort((a, b) => b.priority - a.priority);

    // 候補を優先順に評価し、サイト名を取り除いた後に意味のあるタイトルが残る最初のものを採用
    // メタ情報・<title> を優先し、本文の見出し(h1 など)はそれらが全く無い場合にのみ使う
    const metaCandidates = titleCandidates.filter(c => !c.fromDom);
    const domCandidates = titleCandidates.filter(c => c.fromDom);
    const isExactSiteName = (title) => siteName && normalizeForCompare(title) === normalizeForCompare(siteName);

    let pageTitle = '';
    let inferredSiteName = '';
    let inferredKind = 'none';
    const evaluate = (candidates) => {
        for (const candidate of candidates) {
            const value = cleanText(candidate.value);
            if (candidate.fromDom && value.length > 150) continue; // 本文が混じった見出しは除外
            const separated = separateTitleAndSite(value, siteName || weakSiteName, url, siteHints);
            const title = separated.pageTitle;
            if (!title) continue;
            if (isRejectedTitle(title)) continue;
            if (isExactSiteName(title)) continue; // og:title がサイト名だけ、などの場合は別候補を探す
            pageTitle = title;
            if (!siteName && separated.siteName) {
                inferredSiteName = separated.siteName;
                inferredKind = separated.kind;
            }
            return true;
        }
        return false;
    };

    if (!evaluate(metaCandidates) && metaCandidates.length === 0) {
        evaluate(domCandidates);
    }

    // どの候補もサイト名と同一だった場合（トップページなど）は、そのままページタイトルとして扱う
    if (!pageTitle) {
        for (const candidate of titleCandidates) {
            const value = cleanText(candidate.value);
            if (!value || isRejectedTitle(value)) continue;
            const segments = splitTitle(value);
            pageTitle = segments[0] || value;
            break;
        }
    }

    // ---- サイト名の決定 ----
    // 優先順: 明示的なサイト名 > タイトル中でドメイン/ヒントと一致した部分 > 発行者名などの弱い情報 > タイトルの位置から推定 > 著作権表記 > ロゴ > ホスト名
    if (!siteName && inferredSiteName && (inferredKind === 'known' || inferredKind === 'domain')) siteName = inferredSiteName;
    if (!siteName && weakSiteName) siteName = weakSiteName;
    if (!siteName && inferredSiteName) siteName = inferredSiteName;
    if (!siteName && documentTitle) {
        const segments = splitTitle(documentTitle);
        if (segments.length >= 2) {
            const last = segments[segments.length - 1];
            const first = segments[0];
            siteName = matchesDomain(first, url) ? first : last;
            if (isSameName(siteName, pageTitle)) siteName = '';
        }
    }
    if (!siteName && copyrightSiteName && isValidSiteName(copyrightSiteName)) siteName = copyrightSiteName;
    if (!siteName && logoSiteName && isValidSiteName(logoSiteName)) siteName = logoSiteName;
    if (!siteName) siteName = hostName;

    // 404 などのエラーページはタイトルを採用しない（手入力を促す）
    if (pageTitle && isRejectedTitle(pageTitle)) pageTitle = '';

    return { pageTitle: pageTitle || '', siteName: siteName || '' };
}


function extractDoiFromUrl(url) {
    const doiPatterns = [
        /doi\.org\/(.*)$/,
        /dx\.doi\.org\/(.*)$/,
        /doi:(.*)$/,
        /DOI:(.*)$/,
        /\/doi\/(.*)$/,
        /doi=(.*)$/,
        /doi\/full\/(.*)$/,
        /doi\/abs\/(.*)$/
    ];
    
    for (const pattern of doiPatterns) {
        const match = url.match(pattern);
        if (match) {
            let doi = match[1];
            doi = decodeURIComponent(doi);
            doi = doi.replace(/[?&#].*$/, '');
            if (isValidDoi(doi)) {
                return doi;
            }
        }
    }
    
    return null;
}

// DOI抽出の内部処理

// ============================================================
// 論文情報の解析・検索（HTMLメタタグ / DOI / CiNii / Crossref / OpenAlex）
// ============================================================

function isValidDoi(doi) {
    return /^10\.\d{4,9}\/\S+$/i.test(doi || '');
}

// 文字列（URL・DOI・貼り付けたテキスト）から DOI を取り出す
function findDoi(text) {
    if (!text) return null;
    let s = String(text).trim();
    try { s = decodeURIComponent(s); } catch { /* そのまま */ }
    const patterns = [
        /(?:doi\.org|dx\.doi\.org)\/(10\.\d{4,9}\/[^\s"'<>]+)/i,
        /doi\s*[:：=]\s*(10\.\d{4,9}\/[^\s"'<>]+)/i,
        /\/doi\/(?:full\/|abs\/|pdf\/)?(10\.\d{4,9}\/[^\s"'<>?#]+)/i,
        /(10\.\d{4,9}\/[^\s"'<>]+)/i
    ];
    for (const pattern of patterns) {
        const m = pattern.exec(s);
        if (!m) continue;
        let doi = m[1].replace(/[?#].*$/, '').replace(/[.,;:\]。，、）」』】]+$/, '');
        // DOIの一部である対の括弧は残し、引用を囲む閉じ括弧だけを外す。
        while (doi.endsWith(')') && doi.split(')').length > doi.split('(').length) doi = doi.slice(0, -1);
        if (isValidDoi(doi)) return doi;
    }
    return null;
}

function multipleSources(text) {
    const value = decoded(text);
    return (value.match(/10\.\d{4,9}\//g) || []).length > 1 ||
        (text.match(/https?:\/\//ig) || []).length > 1;
}

// J-STAGE の記事URLから雑誌コード・巻・号・記事IDを取り出す
function parseJstageUrl(url) {
    try {
        const u = new URL(url);
        if (!/jstage\.jst\.go\.jp$/i.test(u.hostname)) return null;
        const m = /\/article\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)/.exec(u.pathname);
        if (!m) return null;
        return { journalCode: m[1], volume: m[2], issue: m[3], articleId: m[4] };
    } catch {
        return null;
    }
}

// J-STAGE の PDF URL などを記事ページのURLに正規化
function normalizeJstageUrl(url, lang = 'ja') {
    const info = parseJstageUrl(url);
    if (!info) return url;
    return `https://www.jstage.jst.go.jp/article/${info.journalCode}/${info.volume}/${info.issue}/${info.articleId}/_article/-char/${lang}/`;
}

// 著者名の正規化（「満下 健太」→「満下健太」、欧文はそのまま）
function normalizePersonName(name) {
    const s = cleanText(name);
    if (!s) return '';
    const cjk = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆〤]+$/u;
    const parts = s.split(/[\s　]+/);
    if (parts.length >= 2 && parts.every(p => cjk.test(p))) return parts.join('');
    return s;
}

function joinAuthors(names) {
    return (names || []).map(normalizePersonName).filter(Boolean).join('・');
}

function yearFrom(value) {
    const m = /(\d{4})/.exec(String(value || ''));
    return m ? m[1] : '';
}

function pagesFrom(first, last) {
    const f = cleanText(first);
    const l = cleanText(last);
    if (f && l && f !== l) return `${f}-${l}`;
    return f || l || '';
}

// HTMLのメタタグ（citation_* / DC / J-STAGE独自）から論文情報を解析
function parsePaperInfoFromHtml(html, url) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const all = (selector) => Array.from(doc.querySelectorAll(selector)).map(el => cleanText(el.getAttribute('content'))).filter(Boolean);
    const first = (...selectors) => {
        for (const sel of selectors) {
            const v = all(sel);
            if (v.length) return v[0];
        }
        return '';
    };
    const many = (...selectors) => {
        for (const sel of selectors) {
            const v = all(sel);
            if (v.length) return v;
        }
        return [];
    };

    const title = first('meta[name="citation_title"]', 'meta[name="title"]', 'meta[name="DC.title"]', 'meta[name="dc.title"]', 'meta[property="og:title"]')
        || cleanText(doc.querySelector('title')?.textContent);
    const authors = many('meta[name="citation_author"]', 'meta[name="authors"]', 'meta[name="DC.creator"]', 'meta[name="dc.creator"]', 'meta[name="author"]');
    const journal = first('meta[name="citation_journal_title"]', 'meta[name="journal_title"]', 'meta[name="prism.publicationName"]', 'meta[name="DC.source"]', 'meta[name="citation_conference_title"]');
    const year = yearFrom(first('meta[name="citation_publication_date"]', 'meta[name="publication_date"]', 'meta[name="citation_date"]', 'meta[name="citation_online_date"]', 'meta[name="DC.date"]', 'meta[name="dc.date"]', 'meta[name="prism.publicationDate"]'));
    const volume = first('meta[name="citation_volume"]', 'meta[name="volume"]', 'meta[name="prism.volume"]');
    const issue = first('meta[name="citation_issue"]', 'meta[name="issue"]', 'meta[name="prism.number"]');
    const pages = pagesFrom(first('meta[name="citation_firstpage"]', 'meta[name="firstpage"]', 'meta[name="prism.startingPage"]'), first('meta[name="citation_lastpage"]', 'meta[name="lastpage"]', 'meta[name="prism.endingPage"]'));
    const doi = findDoi(first('meta[name="citation_doi"]', 'meta[name="doi"]', 'meta[name="DC.identifier"]', 'meta[name="dc.identifier"]', 'meta[name="prism.doi"]')) || '';
    const source = `記事ページ（${getHostName(url) || url}）`;

    const info = { authors: joinAuthors(authors), title, journal, volume, issue, pages, year, doi, source };

    // J-STAGE は表示言語（/-char/ja/ か /-char/en/）と citation_* タグの言語が異なることがあるため、
    // ページ本文側の題名・著者・誌名も別の候補として持つ
    // J-STAGE 独自タグ（title / authors / journal_title）は表示言語側の書誌を持つ
    const bodyTitle = first('meta[name="title"]') || cleanText(doc.querySelector('.global-article-title')?.textContent) || cleanText(doc.querySelector('title')?.textContent);
    let bodyAuthors = all('meta[name="authors"]');
    if (bodyAuthors.length === 0) {
        const bodyAuthorsText = cleanText(doc.querySelector('.global-authors')?.textContent).replace(/著者情報.*$/, '');
        bodyAuthors = bodyAuthorsText ? bodyAuthorsText.split(/[,，、]/).map(cleanText).filter(Boolean) : [];
    }
    const bodyJournal = first('meta[name="journal_title"]') || cleanText(doc.querySelector('.global-journal-title, .journal-title')?.textContent);
    if (bodyTitle && !isSameName(bodyTitle, title)) {
        info.alternate = {
            authors: bodyAuthors.length ? joinAuthors(bodyAuthors) : '',
            title: bodyTitle,
            journal: bodyJournal && !isSameName(bodyJournal, journal) ? bodyJournal : '',
            volume, issue, pages, year, doi, source
        };
    }
    return info;
}

// 文字列の言語（日本語を含むか）
function isJapaneseText(text) {
    return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text || '');
}

function infoLanguage(info) {
    return isJapaneseText(info.title) ? 'ja' : 'en';
}

// 複数の取得結果を言語ごとに統合する（先頭の結果を基本に、欠けている項目だけ補完）
function mergeInfos(infos) {
    if (infos.length === 0) return null;
    const merged = { ...infos[0] };
    delete merged.alternate;
    for (const info of infos.slice(1)) {
        for (const key of ['authors', 'title', 'journal', 'volume', 'issue', 'pages', 'year', 'doi']) {
            if (!merged[key] && info[key]) merged[key] = info[key];
        }
    }
    return merged;
}

// 取得結果（優先順）を日本語版・英語版に分ける。両方あれば両方返す
function buildLanguageVariants(infos) {
    const flat = [];
    infos.filter(Boolean).forEach(info => {
        flat.push(info);
        if (info.alternate && info.alternate.title) flat.push({ ...info.alternate, source: info.source });
    });
    const ja = mergeInfos(flat.filter(i => infoLanguage(i) === 'ja'));
    const en = mergeInfos(flat.filter(i => infoLanguage(i) === 'en'));
    // 片方の言語にしかない数値項目（巻・号・ページ・年）は相互に補完
    for (const [a, b] of [[ja, en], [en, ja]]) {
        if (!a || !b) continue;
        for (const key of ['volume', 'issue', 'pages', 'year', 'doi']) if (!a[key] && b[key]) a[key] = b[key];
    }
    return { ja: hasUsefulPaperInfo(ja) ? ja : null, en: hasUsefulPaperInfo(en) ? en : null };
}

function hasUsefulPaperInfo(info) {
    return Boolean(info && info.title && (info.authors || info.journal || info.year));
}

// ---- 各種APIによる DOI 検索 ----

async function fetchJson(url, headers = {}, timeout = 12000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetch(url, { signal: controller.signal, headers });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } finally {
        clearTimeout(timeoutId);
    }
}

// CiNii Research（日本語の書誌が得られる。J-STAGE 論文に強い）
async function lookupDoiCinii(doi) {
    const data = await fetchJson(`https://cir.nii.ac.jp/opensearch/articles?doi=${encodeURIComponent(doi)}&format=json`);
    const items = data.items || [];
    const identifier = item => item['prism:doi'] || item.doi || [item['dc:identifier']].flat()
        .find(id => id?.['@type'] === 'cir:DOI')?.['@value'];
    const item = items.find(i => findDoi(identifier(i))?.toLowerCase() === doi.toLowerCase()) || items[0];
    if (!item) return null;
    const creators = Array.isArray(item['dc:creator']) ? item['dc:creator'] : (item['dc:creator'] ? [item['dc:creator']] : []);
    return {
        authors: joinAuthors(creators),
        title: cleanText(item.title),
        journal: cleanText(item['prism:publicationName']),
        volume: cleanText(item['prism:volume']),
        issue: cleanText(item['prism:number']),
        pages: pagesFrom(item['prism:startingPage'], item['prism:endingPage']),
        year: yearFrom(item['prism:publicationDate']),
        doi: identifier(item) || '',
        source: 'CiNii Research'
    };
}

function cslAuthorName(author) {
    if (!author) return '';
    if (author.literal) return author.literal;
    if (author.name) return author.name;
    const family = cleanText(author.family);
    const given = cleanText(author.given);
    if (!family) return given;
    if (!given) return family;
    return `${family} ${given}`;
}

function fromCsl(work, sourceName) {
    const titleValue = Array.isArray(work.title) ? work.title[0] : work.title;
    const containerValue = Array.isArray(work['container-title']) ? work['container-title'][0] : work['container-title'];
    const dateParts = (work.issued || work['published-print'] || work['published-online'] || work.created || {})['date-parts'];
    return {
        authors: joinAuthors((work.author || []).map(cslAuthorName)),
        title: cleanText(titleValue),
        journal: cleanText(containerValue),
        volume: cleanText(work.volume),
        issue: cleanText(work.issue),
        pages: cleanText(work.page),
        year: dateParts && dateParts[0] ? String(dateParts[0][0]) : '',
        doi: work.DOI || work.doi || '',
        source: sourceName
    };
}

// Crossref
async function lookupDoiCrossref(doi) {
    const data = await fetchJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
    if (!data || !data.message) return null;
    return fromCsl(data.message, 'Crossref');
}

// OpenAlex
async function lookupDoiOpenAlex(doi) {
    const data = await fetchJson(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`);
    if (!data || !data.title) return null;
    const biblio = data.biblio || {};
    return {
        authors: joinAuthors((data.authorships || []).map(a => a.author && a.author.display_name)),
        title: cleanText(data.title),
        journal: cleanText(data.primary_location && data.primary_location.source && data.primary_location.source.display_name),
        volume: cleanText(biblio.volume),
        issue: cleanText(biblio.issue),
        pages: pagesFrom(biblio.first_page, biblio.last_page),
        year: data.publication_year ? String(data.publication_year) : '',
        doi: data.doi || data.ids?.doi || '',
        source: 'OpenAlex'
    };
}

// DOI から論文情報を取得（複数サービスを同時に照会し、日本語書誌のある CiNii を優先）
async function lookupDoi(doi) {
    const results = await Promise.allSettled([lookupDoiCinii(doi), lookupDoiCrossref(doi), lookupDoiOpenAlex(doi)]);
    return results.filter(r => r.status === 'fulfilled' && hasUsefulPaperInfo(r.value)).map(r => r.value);
}

// 論文の入力（DOI / DOIを含むURL / J-STAGE URL / 論文ページURL）から情報を取得
// 戻り値: { info: 優先する版, variants: { ja, en }, doi, notes }
async function resolvePaper(input) {
    const text = cleanText(input);
    const isUrl = isValidUrl(text);
    const jstage = isUrl ? parseJstageUrl(text) : null;
    const notes = [];
    const collected = []; // 優先順に並べた取得結果

    // 1. 記事ページ（J-STAGE は日本語・英語の両方）
    if (isUrl) {
        const pageUrls = jstage
            ? [normalizeJstageUrl(text, 'ja'), normalizeJstageUrl(text, 'en')]
            : [text];
        const settled = await Promise.allSettled(pageUrls.map(async (u) => parsePaperInfoFromHtml(await fetchHtmlViaProxy(u), u)));
        settled.forEach((r, i) => {
            if (r.status === 'fulfilled' && (hasUsefulPaperInfo(r.value) || r.value.doi)) collected.push(r.value);
            else notes.push(`ページ取得に失敗 (${pageUrls[i]})`);
        });
    }

    // 2. DOI（入力に含まれるもの、または記事ページから見つかったもの）
    const requested = findDoi(text);
    const pageIds = new Set(collected.map(i => i.doi?.toLowerCase()).filter(Boolean));
    if (!requested && pageIds.size > 1) {
        return { info:null, conflict:'記事ページのDOIが一致しません。原論文のDOIを入力してください。' };
    }
    const doi = requested || collected.map(i => i.doi).find(Boolean) || null;
    if (doi) {
        try {
            collected.unshift(...await lookupDoi(doi));
        } catch (error) {
            notes.push(`DOI検索に失敗: ${error.message}`);
        }
    }

    const excluded = [];
    const matches = collected.filter(item => {
        if (!item.doi) return !doi;
        if (findDoi(item.doi)?.toLowerCase() !== doi?.toLowerCase()) {
            excluded.push(item.source);
            return false;
        }
        item.doi = doi;
        return true;
    });
    const conflict = excluded.length ? excluded.join('・') + ' のDOIが ' + doi + ' と一致しないため除外しました。' : '';
    const variants = buildLanguageVariants(matches);
    let info = variants.ja || variants.en || null;

    // 3. どれも取れない J-STAGE URL は、URL から分かる巻・号だけを事前入力
    if (!info && jstage && !conflict) {
        info = { authors: '', title: '', journal: '', volume: jstage.volume, issue: jstage.issue, pages: '', year: '', doi: '', source: 'URL', partial: true };
    }

    return { info, variants, doi, notes, conflict };
}

// ============================================================
// 書籍検索（openBD / Google Books / 国立国会図書館サーチ）
// ============================================================

function normalizeIsbn(text) {
    const digits = String(text || '').normalize('NFKC').replace(/^ISBN(?:-1[03])?\s*:?\s*/i, '').replace(/[-\s]/g, '').toUpperCase();
    return /^(?:97[89]\d{10}|\d{9}[\dX])$/.test(digits) ? digits : null;
}

// 検査数字を確認し、同じ版のISBN-10とISBN-13に共通のキーを返す。
function isbnKey(text) {
    const isbn = normalizeIsbn(text);
    if (!isbn) return null;
    if (isbn.length === 10) {
        const sum = [...isbn].reduce((n, d, i) => n + (d === 'X' ? 10 : Number(d)) * (10 - i), 0);
        if (sum % 11) return null;
    }
    const prefix = isbn.length === 10 ? '978' + isbn.slice(0, 9) : isbn.slice(0, 12);
    const sum = [...prefix].reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0);
    const full = prefix + ((10 - sum % 10) % 10);
    return isbn.length === 10 || isbn === full ? full : null;
}

function normalizeBookAuthors(raw) {
    const list = Array.isArray(raw) ? raw : [raw];
    return list
        .filter(Boolean)
        .flatMap(a => String(a).split(/[\/／;；]/))
        .map(a => a.replace(/\s*\/?\s*(著|訳|編著|編集|監修|編|訳者|著者)\s*$/g, '').replace(/,/g, '').trim())
        .map(normalizePersonName)
        .filter(Boolean);
}

async function searchBooksOpenBd(isbn) {
    const data = await fetchJson(`https://api.openbd.jp/v1/get?isbn=${encodeURIComponent(isbn)}`);
    const entry = Array.isArray(data) ? data[0] : null;
    if (!entry || !entry.summary) return [];
    const s = entry.summary;
    return [{
        title: cleanText(s.title + (s.volume ? ` ${s.volume}` : '')),
        authors: normalizeBookAuthors(s.author),
        publisher: cleanText(s.publisher),
        year: yearFrom(s.pubdate),
        isbn: s.isbn || '',
        source: 'openBD'
    }];
}

async function searchBooksGoogle(query, isbn) {
    const q = isbn ? `isbn:${isbn}` : query;
    const data = await fetchJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=8&printType=books`);
    return (data.items || []).map(item => {
        const v = item.volumeInfo || {};
        const ids = v.industryIdentifiers || [];
        const id13 = ids.find(i => i.type === 'ISBN_13') || ids.find(i => i.type === 'ISBN_10');
        return {
            title: cleanText(v.title + (v.subtitle ? ` ${v.subtitle}` : '')),
            authors: normalizeBookAuthors(v.authors || []),
            publisher: cleanText(v.publisher),
            year: yearFrom(v.publishedDate),
            isbn: id13 ? id13.identifier : '',
            source: 'Google Books'
        };
    });
}

async function searchBooksNdl(query, isbn) {
    const param = isbn ? `isbn=${encodeURIComponent(isbn)}` : `title=${encodeURIComponent(query)}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);
    let xmlText;
    try {
        const response = await fetch(`https://ndlsearch.ndl.go.jp/api/opensearch?${param}&cnt=8&mediatype=books`, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        xmlText = await response.text();
    } finally {
        clearTimeout(timeoutId);
    }
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const items = Array.from(doc.getElementsByTagName('item'));
    const text = (el, tag) => Array.from(el.getElementsByTagName(tag)).map(n => cleanText(n.textContent)).filter(Boolean);
    const seen = new Set();
    const results = [];
    for (const item of items) {
        const title = text(item, 'title')[0] || text(item, 'dc:title')[0] || '';
        const creators = text(item, 'dc:creator');
        const publisher = text(item, 'dc:publisher')[0] || '';
        const issued = text(item, 'dcterms:issued')[0] || text(item, 'dc:date')[0] || '';
        const isbnValue = (text(item, 'dc:identifier').map(v => v.replace(/-/g, '')).find(v => /^(97[89]\d{10}|\d{9}[\dX])$/.test(v)) || '');
        const key = isbnValue || JSON.stringify([title, publisher, issued, creators]);
        if (!title || seen.has(key)) continue;
        seen.add(key);
        results.push({ title, authors: normalizeBookAuthors(creators), publisher, year: yearFrom(issued), isbn: isbnValue, source: '国立国会図書館サーチ' });
    }
    return results;
}

// ISBNが一致し全項目のある候補なら、他のサービスのタイムアウトを待たない。
async function searchBooks(query) {
    const isbn = isbnKey(query);
    if (normalizeIsbn(query) && !isbn) throw new Error('ISBNを正しく入力してください。末尾の数字も奥付と照合してください。');
    const tasks = isbn
        ? [searchBooksOpenBd(isbn), searchBooksGoogle(query, isbn), searchBooksNdl(query, isbn)]
        : [searchBooksGoogle(query, null), searchBooksNdl(query, null)];
    if (isbn) {
        const complete = await Promise.any(tasks.map(async task => {
            const book = (await task).find(b => isbnKey(b.isbn) === isbn && b.title && completeness(b) === 3);
            if (!book) throw new Error('該当する版の必須項目が不足');
            return book;
        })).catch(() => null);
        if (complete) return { results:[complete], failures:[], allFailed:false };
    }
    const settled = await Promise.allSettled(tasks);
    const found = settled.filter(r => r.status === 'fulfilled').flatMap(r => r.value);
    const results = mergeBookResults(found.filter(book => !isbn || isbnKey(book.isbn) === isbn));
    if (isbn && found.length && !results.length) throw new Error('ISBNが一致する候補がありません。版を確かめ、奥付から直接入力してください。');
    const failures = settled.filter(r => r.status === 'rejected').map(r => r.reason && r.reason.message);
    return { results, failures, allFailed: failures.length === tasks.length };
}

// 版を特定できる場合だけ取得元をまたいで補完する。
function mergeBookResults(books) {
    const merged = [];
    for (const book of books) {
        const key = isbnKey(book.isbn);
        const existing = key && merged.find(m => m.key === key);
        if (!existing) {
            merged.push({ key, book: { ...book, sources: [book.source] } });
            continue;
        }
        const target = existing.book;
        if (target.authors.length === 0 && book.authors.length) target.authors = book.authors;
        if (!target.publisher && book.publisher) target.publisher = book.publisher;
        if (!target.year && book.year) target.year = book.year;
        if (!target.isbn && book.isbn) target.isbn = book.isbn;
        if (!target.sources.includes(book.source)) target.sources.push(book.source);
    }
    // 著者・出版社・発行年がそろっているものを先に
    return merged.map(m => ({ ...m.book, source: m.book.sources.join(' / ') }))
        .sort((a, b) => completeness(b) - completeness(a));
}

function completeness(book) {
    return (book.authors.length ? 1 : 0) + (book.publisher ? 1 : 0) + (book.year ? 1 : 0);
}

// 著者などが欠けている本を ISBN で他の取得元から補完
async function enrichBook(book) {
    const key = isbnKey(book.isbn);
    if (!key || completeness(book) === 3) return book;
    const settled = await Promise.allSettled([searchBooksOpenBd(book.isbn), searchBooksNdl('', book.isbn), searchBooksGoogle('', book.isbn)]);
    const extra = settled.filter(r => r.status === 'fulfilled').flatMap(r => r.value);
    const [merged] = mergeBookResults([book, ...extra.filter(b => isbnKey(b.isbn) === key)]);
    return merged || book;
}

// ============================================================
// 引用形式
// ============================================================

function formatBookCitation(f) {
    const edition = f.edition ? ', ' + f.edition : '';
    return `${f.authors}(${f.year}), ${f.title}${edition}, ${f.publisher}`;
}

function formatPaperCitation(f) {
    let s = `${f.authors}：${f.title}, ${f.journal}`;
    if (f.volume) {
        s += `, ${f.volume}`;
        if (f.issue) s += `(${f.issue})`;
    } else if (f.issue) {
        s += `, (${f.issue})`;
    }
    if (f.pages) {
        const p = f.pages.replace(/^p+\.?\s*/i, '').replace(/\s*[-–—〜~]\s*/g, '-');
        s += `, pp.${p}`;
    }
    s += ` (${f.year})`;
    return s;
}

function formatWebsiteCitation(f) {
    const credit = f.authors ? f.authors + '：' : '';
    const published = f.published ? ' (' + f.published + ')' : '';
    return credit + f.title + ', ' + f.site + published + ', ' + f.url + ' (' + f.date + ')';
}

function getCurrentDateString() {
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}.${mm}.${dd}`;
}

// ============================================================
// UI
// ============================================================

const SOURCES = {
    book: {
        fields: { authors: 'book-authors', title: 'book-title', publisher: 'book-publisher', year: 'book-year', edition:'book-edition', isbn:'book-isbn' },
        required: ['authors', 'title', 'publisher', 'year'],
        labels: { authors: '著者名', title: '書名', publisher: '出版社', year: '発行年', edition:'版表示', isbn:'ISBN' },
        format: formatBookCitation
    },
    paper: {
        fields: { authors: 'paper-authors', title: 'paper-title', journal: 'paper-journal', volume: 'paper-volume', issue: 'paper-issue', pages: 'paper-pages', year: 'paper-year', doi:'paper-doi' },
        required: ['authors', 'title', 'journal', 'year'],
        labels: { authors: '著者名', title: '論文タイトル', journal: '雑誌名', volume: '巻', issue: '号', pages: 'ページ', year: '発表年', doi:'DOI' },
        format: formatPaperCitation
    },
    website: {
        fields: { title: 'web-title', site: 'web-site', url: 'web-url', date: 'web-date', authors:'web-authors', published:'web-published' },
        required: ['title', 'site', 'url', 'date'],
        labels: { title: 'ページタイトル', site: 'サイト名', url: 'URL', date: '閲覧年月日', authors:'著者・団体名', published:'公開日・更新日' },
        format: formatWebsiteCitation
    }
};

const STORAGE_KEY = 'reference-supporter.list.v1';
const state = { source: 'book', list: [], paperVariants: null, origins: {}, queries:{}, editors:{}, nextNumber:1 };

// 手入力の識別子は検索語から推測しない。取得後に別の資料に変わったら紐付けを外す。
function formOrigin(source, values) {
    const origin = state.origins[source];
    if (source === 'book' && values.isbn) return {...origin, isbn:isbnKey(values.isbn)};
    if (source === 'paper' && values.doi) return {...origin, doi:findDoi(values.doi)};
    return origin;
}

function fieldChanged(source,key) {
    invalidateRequest(source);
    const id = source === 'book' ? 'isbn' : source === 'paper' ? 'doi' : null;
    const fields = SOURCES[source].fields;
    $(fields[key]).classList.remove('is-filled-auto');
    const changedWork = key === 'title' || key === 'year' || key === 'edition';
    if (id && changedWork && $(fields[id]).value && $(fields[key]).dataset.bound) {
        $(fields[id]).value = '';
        $(fields[id]).classList.remove('is-filled-auto');
        setNotice(source+'-notice','warn','資料が変わる可能性があるため、前の' + id.toUpperCase() + 'を外しました。原典で確認して入力できます。');
    }
    if (key === id || key === 'url' || (changedWork && source !== 'website')) {
        const query = $('panel-'+source).querySelector('.fetch-row input');
        if (query.value === state.queries[source] && (state.origins[source] || key === id || key === 'url')) {
            query.value = '';
            delete state.queries[source];
        }
        if (source === 'book') document.querySelectorAll('#book-results .is-selected').forEach(el=>el.classList.remove('is-selected'));
        delete state.origins[source];
        if (source === 'paper') setPaperVariants(null);
    }
    if (key === id) bindWorkFields(source);
    updatePreview();
}

function bindWorkFields(source) {
    for (const key of ['title','edition','year']) {
        const id = SOURCES[source].fields[key];
        if (id) $(id).dataset.bound = $(id).value.trim();
    }
}

const $ = (id) => document.getElementById(id);

function readFields(source) {
    const def = SOURCES[source];
    const values = {};
    for (const [key, id] of Object.entries(def.fields)) values[key] = cleanText($(id).value);
    return values;
}

function writeFields(source, values, markAuto = true) {
    const def = SOURCES[source];
    for (const [key, id] of Object.entries(def.fields)) {
        const el = $(id);
        if (!(key in values)) continue;
        el.value = values[key] || '';
        el.classList.toggle('is-filled-auto', markAuto && Boolean(values[key]));
    }
    bindWorkFields(source);
    updatePreview();
}

function clearFields(source) {
    delete state.origins[source];
    const def = SOURCES[source];
    for (const id of Object.values(def.fields)) {
        $(id).value = '';
        delete $(id).dataset.bound;
        $(id).classList.remove('is-filled-auto');
    }
    if (source === 'website') $('web-date').value = getCurrentDateString();
    updatePreview();
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function validationError(values) {
    if (values.isbn && !isbnKey(values.isbn)) return 'ISBNを奥付で確認してください。';
    if (values.doi && (!findDoi(values.doi) || multipleSources(values.doi) || /\s/.test(values.doi.replace(/^doi\s*[:：]\s*/i,'')))) return 'DOIを1件だけ入力してください。';
    if (values.published && !/^\d{4}$/.test(values.published)) {
        const issue = dateError(values.published, '公開日・更新日');
        if (issue) return issue;
    }
    if (values.year && !/^[0-9]{4}$/.test(values.year)) return '年を西暦4桁で入力してください。';
    if (values.url && !isValidUrl(values.url)) return 'http:// または https:// で始まる公開URLを入力してください。';
    return values.date ? dateError(values.date,'閲覧日') : '';
}

function dateError(value,label) {
    if (!/^\d{4}\.\d{2}\.\d{2}$/.test(value)) {
        const year = label === '閲覧日' ? '' : '西暦4桁、または ';
        return label + 'は ' + year + '2026.04.01 の形式で入力してください。';
    }
    const iso = value.replaceAll('.', '-');
    const day = new Date(iso);
    return isNaN(day.getTime()) || day.toISOString().slice(0,10) !== iso
        ? label + 'に存在しない日付が入っています。' : '';
}

function currentCitation() {
    const def = SOURCES[state.source];
    const values = readFields(state.source);
    const missing = def.required.filter(k => !values[k]);
    const filled = Object.entries(values).some(([key,value]) => key !== 'date' && value);
    const error = validationError(values);
    return { values, missing, filled, error, text: error || missing.length ? '' : def.format(values) };
}

// 長い題名でも末尾と版を同時に読めるよう、表示幅に合わせて行数を決める。
function fitTitle() {
    const field = $(SOURCES[state.source].fields.title);
    if (!field.clientWidth) return;
    field.style.height = 'auto';
    field.style.height = (field.scrollHeight + 2) + 'px';
}

function markErrors(def,values) {
    for (const [key,id] of Object.entries(def.fields)) {
        const field = $(id);
        const message = values[key] && validationError({[key]:values[key]});
        const errorId = id + '-error';
        let error = $(errorId);
        if (message) {
            if (!error) {
                error = document.createElement('small');
                error.id = errorId;
                error.className = 'field-error';
                field.after(error);
            }
            error.textContent = message;
            field.setAttribute('aria-invalid','true');
            field.setAttribute('aria-errormessage',errorId);
        } else if (error) {
            field.removeAttribute('aria-invalid');
            field.removeAttribute('aria-errormessage');
            error.remove();
        }
    }
}

function updatePreview() {
    const def = SOURCES[state.source];
    const { values, missing, filled, error, text } = currentCitation();
    const preview = $('citation-preview');
    const note = $('output-note');
    markErrors(def,values);
    fitTitle();

    if (!filled) {
        preview.innerHTML = '<span class="placeholder">検索するか、上の欄に直接入力してください。</span>';
        note.textContent = '';
    } else {
        // 未入力の必須項目はラベル名で仮表示
        const display = {};
        for (const key of Object.keys(def.fields)) {
            display[key] = values[key] ? escapeHtml(values[key]) : (def.required.includes(key) ? `<span class="missing">${def.labels[key]}</span>` : '');
        }
        preview.innerHTML = def.format(display);
        note.textContent = missing.length ? `未入力　${missing.map(k => def.labels[k]).join('、')}` : '原典と見比べてください';
    }
    if (error) note.textContent = '入力形式を確認してください';
    note.classList.toggle('invalid', Boolean(error));
    const ready = filled && !error && missing.length === 0;
    $('copy-btn').disabled = !ready;
    $('add-btn').disabled = !ready;
    const review = $('output-review');
    review.replaceChildren();
    const item = {type:state.source, values, text, origin:formOrigin(state.source,values)};
    const editing = state.editors[state.source]?.item;
    const existing = editing || (ready && listedItem(item));
    const registered = existing && !editing;
    $('add-btn').querySelector('span').textContent = registered ? '[' + existing.number + '] の引用へ' : 'リストに追加';
    $('add-btn').querySelector('use').setAttribute('href',registered ? '#i-arrow' : '#i-plus');
    $('add-btn').classList.toggle('btn-primary', !registered);
    $('add-btn').classList.toggle('btn-secondary', Boolean(registered));
    $('cancel-edit').hidden = !editing;
    $('add-btn').hidden = Boolean(editing);
    $('replace-entry').hidden = !editing && (!existing || existing.text === text);
    $('replace-entry').disabled = !ready;
    if (editing && ready) note.textContent = '[' + editing.number + '] を修正中';
    if (existing) $('replace-entry').textContent = '[' + existing.number + '] をこの表記に変更';
    if (filled) {
        showSource(review, item);
        if (ready && !editing && !state.list.some(entry => entry.text === text && matchIdentifier(item,entry) !== 'different')) {
            reviewNotes(item).forEach(message => addReviewNote(review, message));
        }
    }
}

const clearedFields = new Map();
function switchSource(source) {
    updateRestoreButton(source);
    state.source = source;
    document.querySelectorAll('.source-btn').forEach(btn => {
        const active = btn.dataset.source === source;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
    if (!state.list.length) renderExample();
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('is-active', p.dataset.panel === source));
    updatePreview();
}

// ---- 通知 ----
function setNotice(id, kind, message) {
    const el = $(id);
    if (!message) {
        el.hidden = true;
        el.className = 'notice';
        el.innerHTML = '';
        return;
    }
    el.hidden = false;
    el.className = `notice is-${kind}`;
    const icon = kind === 'loading' ? '<span class="spinner" aria-hidden="true"></span>'
        : kind === 'ok' ? '<svg class="icon"><use href="#i-check"/></svg>'
        : '<svg class="icon"><use href="#i-info"/></svg>';
    el.innerHTML = `${icon}<span>${escapeHtml(message)}</span>`;
}

function setBusy(btn, busy) {
    btn.classList.toggle('is-busy', busy);
    btn.disabled = busy;
}

let toastTimer = null;
function showToast(message) {
    const t = $('toast');
    t.innerHTML = `<svg class="icon"><use href="#i-check"/></svg><span>${escapeHtml(message)}</span>`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        ta.remove();
        if (!ok) showToast('コピーできません。文献の文字を選択してコピーしてください。');
        return ok;
    }
}

// 取得後の入力・クリア・別の候補選択を、古い応答で上書きしない。
const revisions = { book: 0, paper: 0, website: 0 };
function invalidateRequest(source) {
    revisions[source]++;
    const panel = $('panel-' + source);
    const busy = panel.querySelector('.is-busy');
    if (busy) setBusy(busy, false);
    const loading = panel.querySelector('.notice.is-loading');
    if (loading) setNotice(loading.id, '', '');
}

// ---- 書籍 ----
async function handleBookSearch(event) {
    event.preventDefault();
    const query = cleanText($('book-query').value);
    if (!query) {
        setNotice('book-notice', 'error', 'ISBN または書名を入力してください。');
        return;
    }
    if (multipleSources(query) || (isValidUrl(query) && !publicAddress(query))) {
        setNotice('book-notice','error','ISBNまたは書名を1件だけ入力してください。');
        return;
    }
    prepareLookup('book');
    const request = ++revisions.book;
    const btn = $('book-search-btn');
    setBusy(btn, true);
    setNotice('book-notice', 'loading', '書籍を検索しています…');
    $('book-results').hidden = true;
    try {
        const { results, failures, allFailed } = await searchBooks(query);
        if (request !== revisions.book) return;
        if (results.length === 0) {
            if (failures.length) console.warn('Book search failures:', failures);
            setNotice('book-notice', 'warn', allFailed
                ? '検索サービスに接続できませんでした。時間をおいて再度お試しいただくか、下の欄に直接入力してください。'
                : '該当する書籍が見つかりませんでした。書名を変えるか、下の欄に直接入力してください。');
            return;
        }
        renderBookResults(results);
        if (results.length === 1) {
            setNotice('book-notice', 'ok', '候補を入力しました。著者・書名・出版社・発行年を奥付で確かめてください。');
            selectBook(results[0], $('book-results').firstElementChild);
        } else {
            setNotice('book-notice', 'ok', `${results.length} 件見つかりました。奥付と同じ版を選んでください。`);
        }
    } catch (error) {
        if (request !== revisions.book) return;
        setNotice('book-notice', 'error', error.message.startsWith('ISBN') ? error.message : '検索中にエラーが発生しました。');
    } finally {
        if (request === revisions.book) setBusy(btn, false);
    }
}

function renderBookResults(results) {
    const list = $('book-results');
    list.innerHTML = '';
    results.forEach(book => {
        const li = document.createElement('li');
        li.className = 'result-item';
        li.tabIndex = 0;
        li.setAttribute('role', 'button');
        const meta = [book.authors.join('・') || '著者不明', book.publisher || '出版社不明', book.year || '発行年不明', book.isbn ? `ISBN ${book.isbn}` : ''].filter(Boolean);
        li.innerHTML = `<span class="result-title">${escapeHtml(book.title)}</span><span class="result-source">${escapeHtml(book.source)}</span><span class="result-meta">${meta.map(m => `<span>${escapeHtml(m)}</span>`).join('')}</span>`;
        const pick = () => selectBook(book, li);
        li.addEventListener('click', pick);
        li.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        list.appendChild(li);
    });
    list.hidden = false;
}

async function selectBook(book, element) {
    if (readFields('book').title) rememberInput();
    invalidateRequest('book');
    const request = revisions.book;
    document.querySelectorAll('#book-results .result-item').forEach(el => el.classList.remove('is-selected'));
    if (element) element.classList.add('is-selected');
    state.origins.book = bookOrigin(book);
    writeFields('book', { authors: book.authors.join('・'), title: book.title, publisher: book.publisher, year: book.year, edition:'', isbn:isbnKey(book.isbn) || '' });
    $('book-fields').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (completeness(book) < 3 && book.isbn) {
        // 足りない項目を ISBN で補完（ユーザーが編集した欄は上書きしない）
        setNotice('book-notice', 'loading', '不足している項目を他の取得元で探しています…');
        const before = readFields('book');
        const enriched = await enrichBook(book);
        if (request !== revisions.book) return;
        const now = readFields('book');
        const patch = {};
        if (!now.authors && before.authors === now.authors && enriched.authors.length) patch.authors = enriched.authors.join('・');
        if (!now.publisher && before.publisher === now.publisher && enriched.publisher) patch.publisher = enriched.publisher;
        if (!now.year && before.year === now.year && enriched.year) patch.year = enriched.year;
        if (Object.keys(patch).length) writeFields('book', patch);
        const missing = SOURCES.book.required.filter(k => !readFields('book')[k]);
        setNotice('book-notice', missing.length ? 'warn' : 'ok', missing.length
            ? `${missing.map(k => SOURCES.book.labels[k]).join('・')} が見つかりませんでした。奥付などを確認して入力してください。`
            : '不足していた項目を補完しました。内容を確認してください。');
    }
}

// ---- 論文 ----
async function handlePaperFetch(event) {
    event.preventDefault();
    const query = cleanText($('paper-query').value);
    if (!query) {
        setNotice('paper-notice', 'error', 'DOI または URL を入力してください。');
        return;
    }
    if (multipleSources(query) || (isValidUrl(query) && !publicAddress(query))) {
        setNotice('paper-notice','error','公開URLまたはDOIを1件ずつ入力してください。複数の資料には一括取込を使えます。');
        return;
    }
    if (!findDoi(query) && !isValidUrl(query)) {
        setNotice('paper-notice', 'error', 'DOI（10. で始まる文字列）か、http(s):// で始まる URL を入力してください。');
        return;
    }
    prepareLookup('paper');
    const request = ++revisions.paper;
    const btn = $('paper-fetch-btn');
    setBusy(btn, true);
    setNotice('paper-notice', 'loading', '論文情報を取得しています…');
    setPaperVariants(null);
    try {
        const { info, variants, doi, conflict } = await resolvePaper(query);
        if (request !== revisions.paper) return;
        if (info && !info.partial) {
            clearFields('paper');
            state.origins.paper = paperOrigin(info, query);
            writeFields('paper', info);
            setPaperVariants(variants);
            const missing = SOURCES.paper.required.filter(k => !info[k]);
            const both = variants.ja && variants.en ? ' 日本語と英語の両方が見つかったので、切り替えて使えます。' : '';
            setNotice('paper-notice', missing.length || conflict ? 'warn' : 'ok',
                `${info.source} の候補です。` + (missing.length ? ` ${missing.map(k => SOURCES.paper.labels[k]).join('・')} を入力してください。` : '') + both + conflict);
        } else if (conflict) {
            setNotice('paper-notice', 'error', conflict + ' 原論文のDOIを確かめてください。');
        } else if (info && info.partial) {
            clearFields('paper');
            writeFields('paper', info);
            setNotice('paper-notice', 'warn', 'ページを取得できませんでした。URL から分かる巻・号だけ入れました。J-STAGE の記事ページに表示されている DOI を貼り付けると取得できることがあります。');
        } else {
            setNotice('paper-notice', 'warn', doi
                ? `DOI ${doi} の情報が見つかりませんでした。下の欄に直接入力してください。`
                : 'このページから論文情報を取得できませんでした。DOI がある場合は DOI を入力するか、下の欄に直接入力してください。');
        }
    } catch (error) {
        if (request !== revisions.paper) return;
        console.error(error);
        setNotice('paper-notice', 'error', '取得中にエラーが発生しました。');
    } finally {
        if (request === revisions.paper) setBusy(btn, false);
    }
}

// 論文の言語切り替え（日本語・英語の両方が取れたときだけ表示）
function setPaperVariants(variants) {
    state.paperVariants = variants;
    const box = $('paper-lang');
    if (!variants || !(variants.ja && variants.en)) {
        box.hidden = true;
        return;
    }
    box.hidden = false;
    const current = infoLanguage({ title: $('paper-title').value });
    box.querySelectorAll('button').forEach(btn => btn.classList.toggle('is-active', btn.dataset.lang === current));
}

function applyPaperLanguage(lang) {
    const v = state.paperVariants && state.paperVariants[lang];
    if (!v) return;
    const previous = $('paper-lang').querySelector('.is-active')?.dataset.lang;
    if (previous === lang) return;
    if (previous) Object.assign(state.paperVariants[previous], readFields('paper'));
    state.origins.paper = { ...state.origins.paper, source:v.source };
    writeFields('paper', v);
    $('paper-lang').querySelectorAll('button').forEach(btn => btn.classList.toggle('is-active', btn.dataset.lang === lang));
}

// ---- Webサイト ----
async function handleWebFetch(event) {
    event.preventDefault();
    const url = cleanText($('web-query').value);
    if (!publicAddress(url) || multipleSources(url)) {
        setNotice('web-notice', 'error', '個人情報や共有キーを含まない公開URLを1件入力してください。');
        return;
    }
    if (parseJstageUrl(url)) {
        setNotice('web-notice', 'warn', 'J-STAGE の URL は「論文」で取り込んでください。');
        return;
    }
    const request = ++revisions.website;
    const btn = $('web-fetch-btn');
    setBusy(btn, true);
    setNotice('web-notice', 'loading', 'ページを取得しています…');
    const before = readFields('website');
    const same = isValidUrl(before.url) && new URL(before.url).href === new URL(url).href;
    if (!same) {
        prepareLookup('website');
        writeFields('website', {url, date:getCurrentDateString()}, false);
    }
    try {
        const html = await fetchHtmlViaProxy(url);
        if (request !== revisions.website) return;
        const { pageTitle, siteName } = analyzeWebsiteHtml(html, url);
        const changes = [];
        const patch = {};
        for (const [key,value] of Object.entries({title:pageTitle, site:siteName})) {
            if (!same || !before[key]) patch[key] = value;
            else if (value && value !== before[key]) changes.push(SOURCES.website.labels[key] + 'の候補「' + value + '」');
        }
        writeFields('website',patch);
        if (changes.length) {
            setNotice('web-notice','warn','入力済みの内容を残しました。' + changes.join('、') + 'と原典を見比べてください。');
            return;
        }
        if (pageTitle) {
            setNotice('web-notice', 'ok', 'ページ情報を取得しました。内容を確認してください。');
        } else {
            setNotice('web-notice', 'warn', 'ページタイトルを判定できませんでした（ページが見つからない可能性があります）。タイトルを入力してください。');
        }
    } catch (error) {
        if (request !== revisions.website) return;
        console.warn(error);
        setNotice('web-notice', 'warn', '取得できませんでした。入力済みの内容はそのままです。ページを開いて不足分を入力してください。');
    } finally {
        if (request === revisions.website) setBusy(btn, false);
    }
}

// 書誌と、その照合に使った識別子を分けて保持する。検索欄には次の検索語が入ることもある。
function bookOrigin(book) {
    return { source:book.source, isbn:isbnKey(book.isbn) };
}

function paperOrigin(info, query) {
    return { source:info.source, doi:findDoi(info.doi), evidence:isValidUrl(query) ? query : '' };
}

function showSource(container, item) {
    const { source, isbn, doi, evidence } = item.origin || {};
    const links = [];
    if (source) links.push(source);
    if (isbn) links.push('ISBN ' + isbn + '（奥付と照合）');
    if (doi && isValidDoi(doi)) {
        links.push(['DOI ' + doi, 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/')]);
    }
    if (evidence && isValidUrl(evidence)) links.push(['出典を開く', evidence]);
    else if (item.type === 'website' && isValidUrl(item.values?.url)) links.push(['ページを開く',item.values.url]);
    if (!links.length) return;
    const line = document.createElement('div');
    line.className = 'source-line';
    for (const entry of links) {
        if (line.childNodes.length) line.append('　');
        if (typeof entry === 'string') line.append(entry);
        else {
            const a = document.createElement('a');
            a.href = entry[1];
            a.textContent = entry[0] + ' ↗';
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            line.append(a);
        }
    }
    container.append(line);
}

function matchIdentifier(a, b) {
    if (a.type !== b.type) return '';
    if (a.type === 'website' && isValidUrl(a.values?.url) && isValidUrl(b.values?.url)) {
        return new URL(a.values.url).href === new URL(b.values.url).href ? 'URL' : 'different';
    }
    if (a.origin?.doi && b.origin?.doi) return a.origin.doi.toLowerCase() === b.origin.doi.toLowerCase() ? 'DOI' : 'different';
    if (a.origin?.isbn && b.origin?.isbn) return a.origin.isbn === b.origin.isbn ? 'ISBN' : 'different';
    return '';
}

function sameEdition(item) {
    return state.list.find(other => {
        const id = matchIdentifier(item,other);
        return id && id !== 'different';
    });
}

// 追加と削除の取り消しで同じ基準を使う。書誌の表記だけでは別のISBNやDOIを区別できない。
function alreadyListed(candidate, except) {
    return Boolean(listedItem(candidate,except));
}

function listedItem(candidate,except) {
    return state.list.find(item => {
        if (item === except) return false;
        const id = matchIdentifier(item, candidate);
        return id ? id !== 'different' : item.text === candidate.text;
    });
}

function openEditor(item) {
    const type = item.type;
    if (state.editors[type]) {
        switchSource(type);
        showToast('先に修正中の文献を保存するか、修正をやめてください');
        return;
    }
    invalidateRequest(type);
    switchSource(type);
    state.editors[type] = {item, fields:captureFields(type), origin:state.origins[type],
        variants:state.paperVariants, query:state.queries[type], restore:clearedFields.get(type)};
    if (type === 'paper') setPaperVariants(null);
    if (type === 'book') $('book-results').hidden = true;
    const query = item.origin?.isbn || item.origin?.doi || item.values.url || '';
    $('panel-'+type).querySelector('.fetch-row input').value = query;
    state.queries[type] = query;
    state.origins[type] = item.origin;
    clearedFields.delete(type);
    updateRestoreButton(type);
    fillEditor(type,item);
    setNotice((type==='website'?'web':type)+'-notice','ok','['+item.number+'] を修正中です。番号は変わりません。');
    $(SOURCES[type].fields.title).focus();
}

function fillEditor(type,item) {
    const values = {};
    for (const key of Object.keys(SOURCES[type].fields)) values[key] = item.values[key] || '';
    if (type === 'book') values.isbn = item.origin?.isbn || values.isbn;
    if (type === 'paper') values.doi = item.origin?.doi || values.doi;
    writeFields(type,values,false);
}

function leaveEditor(type) {
    const editor = state.editors[type];
    if (!editor) return;
    invalidateRequest(type);
    delete state.editors[type];
    for (const [el,value,auto] of editor.fields) {
        el.value = value;
        el.classList.toggle('is-filled-auto',auto);
    }
    bindWorkFields(type);
    state.origins[type] = editor.origin;
    state.queries[type] = editor.query;
    if (type==='paper') setPaperVariants(editor.variants);
    if (type==='book') $('book-results').hidden = true;
    if (editor.restore) clearedFields.set(type,editor.restore);
    else clearedFields.delete(type);
    updateRestoreButton(state.source);
    setNotice((type==='website'?'web':type)+'-notice','','');
    updatePreview();
}

// 直前の修正をその資料に限って戻す。原稿・引用箇所・元の入力はブラウザ保存に含めない。
const previousEntries = new WeakMap();
// 修正開始時の入力が同じ資料なら、訂正後もプレビューと登録内容をそろえる。
// 別の下書きや、次の資料を探すために書きかけた検索語は書き換えない。
function syncDraft(before,after) {
    const type = before.type;
    if (!before.values || !after.values || state.editors[type]) return;
    const values = readFields(type);
    if (Object.keys(values).some(k => values[k] !== (before.values[k] || ''))) return;
    const query = $('panel-'+type).querySelector('.fetch-row input');
    if (query.value === state.queries[type]) {
        query.value = after.origin?.isbn || after.origin?.doi || after.values.url || '';
        state.queries[type] = query.value;
    }
    if (type === 'paper' && matchIdentifier(before,after) !== 'DOI') setPaperVariants(null);
    state.origins[type] = after.origin;
    fillEditor(type,after);
}

function undoEntry(item) {
    const previous = previousEntries.get(item);
    if (!previous || alreadyListed(previous,item)) return showToast('同じ文献がすでにあります');
    if (state.editors[item.type]?.item === item) leaveEditor(item.type);
    syncDraft(item,previous);
    Object.assign(item,previous,{mergedNumbers:item.mergedNumbers, checked:false,previousOrigin:previous.previousOrigin});
    previousEntries.delete(item);
    locatorDrafts.delete(item);
    saveList();
    renderList();
    focusReference(item);
}

function replaceEntry() {
    const { text, values } = currentCitation();
    const item = {type:state.source, origin:formOrigin(state.source,values), values, text};
    const old = state.editors[state.source]?.item || sameEdition(item);
    if (!old || !text || !state.list.includes(old)) return;
    if (alreadyListed(item,old)) return showToast('別の番号で登録済みです。出典を確認してください');
    const describe = entry => [entry.text,entry.origin?.doi,entry.origin?.isbn].filter(Boolean).join('　');
    if (!confirm(`本文の番号 [${old.number}] を保って変更しますか？\n\n変更前\n${describe(old)}\n\n変更後\n${describe(item)}`)) return;
    if (old.values?.title !== values.title || old.values?.edition !== values.edition || matchIdentifier(old,item)==='different') locatorDrafts.delete(old);
    previousEntries.set(old,{...old});
    Object.assign(old, item, { checked:false, previousOrigin:undefined });
    leaveEditor(item.type);
    syncDraft(previousEntries.get(old),old);
    saveList();
    renderList();
    focusReference(old);
    showToast('[' + old.number + '] の表記を変更しました');
}

function authorNames(item) {
    return (item.values?.authors || '').split('・').map(normalizePersonName).filter(Boolean);
}

function reviewNotes(item) {
    const notes = [];
    const f = item.values;
    if (!f) return ['文字だけの文献です。原典で記載漏れを確認してください。'];
    if (item.type === 'website' && f.site === getHostName(f.url)) notes.push('サイト名はドメイン名です。運営元の表示を確認してください。');
    if (item.type === 'paper') {
        const missing = ['volume','issue','pages'].filter(k => !f[k]).map(k => SOURCES.paper.labels[k]);
        if (missing.length) notes.push(missing.join('・') + 'が空欄です。原論文にあれば追記してください。');
    }
    const authors = authorNames(item);
    const repeated = authors.find((name,i) => authors.indexOf(name) !== i);
    if (repeated) notes.push(repeated + ' が複数回あります。原典の著者欄と順番を確認してください。');
    const sharedNames = new Map();
    for (const other of state.list) {
        if (other === item || !other.values) continue;
        const id = matchIdentifier(item,other);
        const label = '[' + other.number + ']';
        if (id && id !== 'different') {
            notes.push(label + ' と同じ' + id + 'です。');
            continue;
        }
        const sameTitle = item.type === other.type && normalizeForCompare(f.title) === normalizeForCompare(other.values.title);
        if (sameTitle && f.edition && other.values.edition && normalizeForCompare(f.edition) !== normalizeForCompare(other.values.edition)) {
            notes.push(label + ' とは別の版です。引用ページは手元の版で確認してください。');
        } else if (sameTitle && id === 'different') {
            notes.push(label + ' と同じ題名ですが' + ({paper:'DOI',website:'URL',book:'ISBN'})[item.type] + 'が異なります。原典を確認してください。');
        } else if (sameTitle || (f.url && f.url === other.values.url)) {
            notes.push(label + ' と重複の可能性があります。年・版・出典を見比べてください。');
        } else {
            const names = authorNames(other).map(normalizeForCompare);
            for (const name of new Set(authors)) {
                if (!names.includes(normalizeForCompare(name))) continue;
                if (!sharedNames.has(name)) sharedNames.set(name, []);
                sharedNames.get(name).push(label);
            }
        }
    }
    if (sharedNames.size) {
        const matches = [...sharedNames].map(([name,labels]) => name + ' ' + labels.join('')).join('、');
        notes.push('同名の著者　' + matches + '。所属・共著者を確認してください。');
    }
    return notes;
}

function addReviewNote(container,message) {
    const p = document.createElement('p');
    p.textContent = message;
    container.append(p);
}

// 著者名の空白など、表記差だけの候補を本人が選ぶ。異なる版・識別子はまとめない。
function canMerge(keep, other) {
    if (keep === other || !keep.values || !other.values || keep.type !== other.type) return false;
    if (matchIdentifier(keep,other) === 'different') return false;
    if (other.origin && !keep.origin) return false;
    if (['isbn','doi','evidence'].some(k => other.origin?.[k] && !keep.origin?.[k])) return false;
    const fields = SOURCES[keep.type].fields;
    return Object.keys(fields).every(key => {
        const a = keep.values[key] || '';
        const b = other.values[key] || '';
        if (key === 'url') return a === b;
        if (key === 'authors') return normalizeForCompare(a) === normalizeForCompare(b);
        return cleanText(a).normalize('NFKC') === cleanText(b).normalize('NFKC');
    });
}

let lastRemoval;
function removeReference(item, keep) {
    const index = state.list.indexOf(item);
    if (index < 0) return;
    if (keep) {
        if (!canMerge(keep,item)) return;
        if (!confirm(`同じ資料・版であることを確認しましたか？\n\n残す [${keep.number}] ${keep.text}\nまとめる [${item.number}] ${item.text}\n\n原稿の [${item.number}] は [${keep.number}] に直し、ページや節を確認してください。`)) return;
    }
    if (state.editors[item.type]?.item === item) leaveEditor(item.type);
    lastRemoval = { index, item, keep, previous:keep?.mergedNumbers };
    if (keep) keep.mergedNumbers = [...(keep.mergedNumbers || []), item.number, ...(item.mergedNumbers || [])];
    state.list.splice(index,1);
    saveList();
    renderList();
}

function undoRemoval() {
    if (!lastRemoval) return;
    const {index,item,keep,previous} = lastRemoval;
    if (alreadyListed(item)) {
        showToast('同じ資料がすでにあります。番号と書誌を確認してください。');
        return;
    }
    if (keep) keep.mergedNumbers = previous;
    state.list.splice(index,0,item);
    lastRemoval = null;
    saveList();
    renderList();
}

function updateReviews() {
    document.querySelectorAll('#ref-list .review').forEach((box,index) => {
        const item = state.list[index];
        box.replaceChildren();
        if (previousEntries.has(item)) {
            const undo = document.createElement('button');
            undo.type = 'button';
            undo.dataset.act = 'undo-edit';
            undo.textContent = '修正前に戻す';
            undo.addEventListener('click',()=>undoEntry(item));
            box.append(undo);
        }
        reviewNotes(item).forEach(message => addReviewNote(box, message));
        if (item.mergedNumbers?.length) {
            const old = item.mergedNumbers.map(n => '[' + n + ']').join(' ');
            addReviewNote(box, '原稿の ' + old + ' を [' + item.number + '] に変更してください。');
        }
        const other = state.list.find(candidate => canMerge(item,candidate));
        if (other) {
            const merge = document.createElement('button');
            merge.type = 'button';
            merge.dataset.act = 'merge';
            merge.textContent = '[' + other.number + '] をこの [' + item.number + '] に統合';
            merge.addEventListener('click', () => removeReference(other,item));
            box.append(merge);
        }
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        const label = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = Boolean(item.checked);
        function status() {
            summary.textContent = (state.list.length > 1 ? '[' + item.number + '] ' : '') + (item.checked ? '照合済み' : '未照合') + '　' +
                (item.origin?.doi ? 'DOI ' + item.origin.doi : item.origin?.isbn ? 'ISBN ' + item.origin.isbn : '原典の確認');
            box.classList.toggle('checked', Boolean(item.checked));
        }
        check.addEventListener('change', () => {
            item.checked = check.checked;
            saveList();
            status();
        });
        status();
        details.append(summary);
        if (item.previousOrigin) {
            details.append('編集前の出典');
            showSource(details,{origin:item.previousOrigin});
        } else showSource(details,item);
        label.append(check, '原典と照合した');
        details.append(label);
        box.append(details);
    });
    updatePreview();
}

// ---- 参考文献リスト ----
function loadList() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        state.list = Array.isArray(parsed) ? parsed.filter(x => x && typeof x.text === 'string') : [];
        const saved = Number(localStorage.getItem(STORAGE_KEY + '.next'));
        state.nextNumber = Number.isSafeInteger(saved) && saved > 0 ? saved : 1;
        const used = new Set();
        for (const item of state.list) {
            if (!Number.isSafeInteger(item.number) || item.number < 1 || used.has(item.number)) item.number = state.nextNumber;
            used.add(item.number);
            state.nextNumber = Math.max(state.nextNumber, item.number + 1);
        }
    } catch {
        state.list = [];
    }
}

function saveList() {
    assignSuffixes();
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.list));
        localStorage.setItem(STORAGE_KEY + '.next', String(state.nextNumber));
    } catch {
        document.querySelector('.reflist-help').textContent = 'ブラウザに保存できません。画面を閉じる前にコピーかテキスト保存をしてください。';
    }
}

// 引用箇所は文献の掲載範囲とは別。並べ替え時も行に追随し、保存・相談の対象にはしない。
const locatorDrafts = new WeakMap();
// 番号は資料ごとに固定。著者年が重なった時の枝番も、削除や並べ替えで詰めない。
function byAuthor() {
    return $('citation-style').value === 'author';
}

function authorYear(item) {
    const f = item.values;
    if (!f) return null;
    const name = f.authors || ('「' + f.title + '」');
    const year = f.year || f.published?.slice(0,4) || '年不明';
    return name.replaceAll('（','(').replaceAll('）',')') + '，' + year;
}

function assignSuffixes() {
    const groups = new Map();
    for (const item of state.list) {
        const label = authorYear(item);
        if (!label) continue;
        const key = label.normalize('NFKC').toLowerCase().replace(/\s/g,'');
        if (item.yearKey !== key) {
            delete item.yearKey;
            delete item.suffix;
            delete item.lastSuffix;
        }
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    for (const [key,group] of groups) {
        if (group.length < 2) continue;
        let next = group.reduce((max,item)=>Math.max(max,item.lastSuffix || 0,item.suffix || 0),0);
        const used = new Set();
        for (const item of group.sort((a,b)=>a.number-b.number)) {
            if (!item.suffix || used.has(item.suffix)) item.suffix = ++next;
            item.yearKey = key;
            used.add(item.suffix);
        }
        for (const item of group) item.lastSuffix = next;
    }
}

function markerLabel(item, author = byAuthor()) {
    if (!author || !item.values) return '[' + item.number + ']';
    let suffix = '';
    for (let n=item.suffix; n>0; n=Math.floor((n-1)/26)) {
        suffix = String.fromCharCode(97+(n-1)%26) + suffix;
    }
    return '（' + authorYear(item) + suffix + '）';
}

function identifierText(item) {
    if (item.origin?.doi) return 'DOI ' + item.origin.doi;
    if (item.origin?.isbn) return 'ISBN ' + item.origin.isbn;
    return '';
}

// 出力と照合で同じ書誌を使う。識別子だけを訂正した場合も原稿で追跡できるようにする。
function entryText(item, author = byAuthor(), includeId = true) {
    let text = item.text;
    const f = item.values;
    if (author && f) {
        if (item.type === 'book') text = [f.title,f.edition,f.publisher].filter(Boolean).join(', ');
        if (item.type === 'paper') text = formatPaperCitation(f).slice(f.authors.length+1).replace(/ \(\d{4}\)$/,'');
        if (item.type === 'website') {
            text = formatWebsiteCitation({...f,authors:''});
            if (!f.authors) text = text.slice(f.title.length + 2);
        }
    }
    const id = identifierText(item);
    return text + (includeId && id ? '　' + id : '');
}

function listLine(item, author = byAuthor()) {
    return markerLabel(item,author) + ' ' + entryText(item,author);
}

function slideCredit(item, value) {
    const f = item.values;
    const work = f ? [byAuthor() && !f.authors ? '' : f.title,f.edition].filter(Boolean).join(' ') : item.text;
    const details = f ? [byAuthor() ? '' : f.authors, byAuthor() ? '' : f.year || f.published,
        f.publisher || f.journal || f.site, identifierText(item) || f.url || item.origin?.evidence].filter(Boolean) : [];
    const citation = citationMarker(item,value);
    return '出典 ' + citation + ' ' + [work,...details].filter(Boolean).join(' / ');
}

function citationMarker(item, value) {
    const spot = cleanText(value);
    const digits = spot.normalize('NFKC');
    let locator = spot;
    if (/^\d+$/.test(digits)) locator = 'p. ' + digits;
    if (/^\d+\s*[-–—〜~]\s*\d+$/.test(digits)) locator = 'pp. ' + digits;
    return markerLabel(item) + (locator ? '（' + locator + '）' : '');
}

const sourceLabels = { book:'書籍', paper:'論文', website:'Webサイト' };

// 仕上がり見本は保存・出力しない。実際のコピーと同じ整形処理を使う。
function renderExample() {
    const examples = {
        book: {
            phrase:'月の形を毎晩スケッチした', spot:'42',
            values:{authors:'星あかり観察班', year:'2025', title:'月と星の観察ノート', edition:'第2版', publisher:'星空出版'}
        },
        paper: {
            phrase:'空の明るさを同じ条件で比べた', spot:'26',
            values:{authors:'夜空研究会', year:'2025', title:'星空の明るさと観測条件', journal:'観測研究', volume:'12', issue:'3', pages:'21-34'}
        },
        website: {
            phrase:'星図の向きを確かめた', spot:'第2節',
            values:{title:'星図の読み方', site:'星空資料室', url:'https://example.org/', date:'2026.03.15'}
        }
    };
    const type = state.source;
    const {values,phrase,spot} = examples[type];
    const item = { type, values, text:SOURCES[type].format(values), number:1 };
    $('example-kind').textContent = '記入例　架空の' + sourceLabels[type];
    const marker = document.createElement('b');
    marker.textContent = citationMarker(item,spot);
    $('example-body').replaceChildren(phrase,marker,'。');
    const label = document.createElement('b');
    label.textContent = markerLabel(item);
    $('example-list').replaceChildren(label,' ' + entryText(item));
}

// 行を再生成した後は同じ資料に戻す。タッチ操作でソフトキーボードを開かない。
function focusReference(item) {
    const row = $('ref-list').children[state.list.indexOf(item)];
    if (!row) return;
    row.focus({preventScroll:true});
    row.scrollIntoView?.({block:'nearest'});
}

function renderList() {
    assignSuffixes();
    const author = byAuthor();
    const mixed = author && state.list.some(item=>!item.values);
    if (!state.list.length) renderExample();
    $('number-help').textContent = mixed
        ? '項目のない文献があります。修正を戻すか、番号に切り替えてください。'
        : author
        ? '同じ著者・年は a、b で区別します。追加や訂正後は原稿の表記を点検してください。'
        : '番号は固定です。引用するページや節を添えられます。';
    $('copy-numbered').textContent = author ? '著者・年で一覧をコピー' : '番号付きで一覧をコピー';
    $('copy-all-btn').hidden = author || state.list.length < 2;
    $('body-text').placeholder = author ? '引用した文（著者，2024）（p. 24）。' : '引用した文[1]（p. 24）。';
    const ol = $('ref-list');
    ol.innerHTML = '';
    state.list.forEach((item, index) => {
        const li = document.createElement('li');
        li.className = 'ref-item';
        const label = markerLabel(item);
        const kind = sourceLabels[item.type] || '文献';
        li.tabIndex = -1;
        li.setAttribute('aria-label',kind + ' ' + label + ' ' + (item.values?.title || item.text));
        li.innerHTML = `
            <div class="ref-header">
                <strong class="ref-kind"></strong>
                <button type="button" data-act="edit">項目を修正</button>
                <span class="ref-tools">
                    <button type="button" title="上へ" data-act="up" ${index === 0 ? 'disabled' : ''}><svg class="icon" style="transform:rotate(-90deg)"><use href="#i-arrow"/></svg></button>
                    <button type="button" title="下へ" data-act="down" ${index === state.list.length - 1 ? 'disabled' : ''}><svg class="icon" style="transform:rotate(90deg)"><use href="#i-arrow"/></svg></button>
                    <button type="button" class="danger" title="削除" data-act="delete"><svg class="icon"><use href="#i-trash"/></svg></button>
                </span>
            </div>
            <div class="proof">
                <div>
                    <h4>本文中の引用</h4>
                    <label class="locator">引用箇所<input type="text" data-act="locator" placeholder="例: 42、第2節" maxlength="64" autocomplete="off"></label>
                    <div class="cite-line">
                        <span class="marker"></span>
                        <button type="button" data-act="cite"><svg class="icon"><use href="#i-copy"/></svg>本文用にコピー</button>
                    </div>
                </div>
                <div>
                    <h4>参考文献一覧</h4>
                    <div class="printed"><span class="ref-num"></span><span class="ref-text" tabindex="0" title="クリックまたは Enter で編集"></span></div>
                </div>
            </div>
            <div class="item-actions">
                <button type="button" data-act="copy">この書誌をコピー</button>
                <button type="button" data-act="slide">スライド用にコピー</button>
            </div><div class="review"></div>`;
        li.querySelector('.ref-kind').textContent = kind + (author ? '　['+item.number+']' : '');
        li.querySelector('.ref-num').textContent = label;
        li.querySelector('.printed').classList.toggle('author',author);
        li.querySelector('.ref-text').textContent = entryText(item,author,false);
        if (author && item.values) li.querySelector('.ref-text').title = 'クリックまたは Enter で項目を修正';
        li.querySelector('[data-act=copy]').textContent = author ? 'この文献をコピー' : '番号なしでコピー';
        const edit = li.querySelector('[data-act=edit]');
        edit.hidden = !item.values;
        edit.addEventListener('click',()=>openEditor(item));
        li.querySelector('[data-act=slide]').addEventListener('click',async()=>{
            if (await copyText(slideCredit(item,locator.value))) showToast('スライド用の出典をコピーしました');
        });
        for (const button of li.querySelectorAll('button')) {
            button.setAttribute('aria-label', label + ' ' + (button.title || button.textContent));
        }
        const locator = li.querySelector('[data-act="locator"]');
        locator.value = locatorDrafts.get(item) || '';
        locator.setAttribute('aria-label',label + ' の引用箇所（ページ・節、任意）');
        const showMarker = () => {
            const marker = citationMarker(item,locator.value);
            li.querySelector('.marker').textContent = marker;
            li.querySelector('[data-act=cite]').setAttribute('aria-label','本文用 ' + marker + ' をコピー');
        };
        showMarker();
        locator.addEventListener('input', () => {
            locatorDrafts.set(item,locator.value);
            showMarker();
        });
        // Tab がボタンを通らない環境でも入力欄からコピーできるようにする。
        locator.title = 'Enter で本文用にコピー';
        locator.setAttribute('aria-description',locator.title);
        locator.addEventListener('keydown', event => {
            if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 ||
                event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            li.querySelector('[data-act=cite]').click();
        });
        li.querySelector('[data-act="cite"]').addEventListener('click', async () => {
            const marker = citationMarker(item, locator.value);
            if (await copyText(marker)) showToast(marker + ' をコピーしました');
        });
        li.querySelector('[data-act="copy"]').addEventListener('click', async () => { if (await copyText(author ? listLine(item) : entryText(item))) showToast('コピーしました'); });
        li.querySelector('[data-act="delete"]').addEventListener('click', () => removeReference(item));
        li.querySelector('[data-act="up"]').addEventListener('click', () => moveListItem(index, -1));
        li.querySelector('[data-act="down"]').addEventListener('click', () => moveListItem(index, 1));
        // その場で編集（クリックで編集開始、Enter または欄外クリックで確定、Esc で取り消し）
        const textEl = li.querySelector('.ref-text');
        textEl.addEventListener('click', () => {
            if (textEl.isContentEditable) return;
            if (author && item.values) return openEditor(item);
            if (state.editors[item.type]?.item === item) return;
            textEl.textContent = item.text;
            textEl.contentEditable = 'true';
            li.classList.add('is-editing');
            textEl.focus();
        });
        const finish = (commit) => {
            if (!textEl.isContentEditable) return;
            textEl.contentEditable = 'false';
            li.classList.remove('is-editing');
            const next = cleanText(textEl.textContent);
            if (commit && next && next !== item.text) {
                if (state.list.some(other => other !== item && other.text === next)) {
                    textEl.textContent = item.text;
                    showToast('同じ文献があるため変更を取り消しました');
                    return;
                }
                if (item.values || !previousEntries.has(item)) previousEntries.set(item,{...item});
                item.text = next;
                locator.value = '';
                locatorDrafts.delete(item);
                if (item.origin) item.previousOrigin = item.origin;
                delete item.values;
                delete item.origin;
                item.checked = false;
                saveList();
                renderList();
                showToast('変更を保存しました');
            }
            textEl.textContent = item.text;
        };
        textEl.addEventListener('blur', () => finish(true));
        textEl.addEventListener('keydown', e => {
            if (e.isComposing) return;
            if (e.key === 'Enter') {
                e.preventDefault();
                if (textEl.isContentEditable) finish(true);
                else textEl.click();
            }
            if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        });
        ol.appendChild(li);
    });
    $('ref-count').textContent = `${state.list.length} 件`;
    const undo = $('undo-removal');
    undo.hidden = !lastRemoval;
    if (lastRemoval) undo.textContent = '[' + lastRemoval.item.number + '] の' + (lastRemoval.keep ? '統合' : '削除') + 'を取り消す';
    $('ref-empty').hidden = state.list.length > 0;
    $('number-help').hidden = !state.list.length || (!author && state.list.every((item,i)=>item.number === i+1));
    $('copy-numbered').disabled = mixed || state.list.length === 0;
    $('copy-all-btn').disabled = state.list.length === 0;
    $('download-btn').disabled = mixed || state.list.length === 0;
    $('clear-list-btn').disabled = state.list.length === 0;
    $('ai-list').disabled = state.list.length === 0;
    updateReviews();
    checkBody();
}

function moveListItem(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= state.list.length) return;
    const [item] = state.list.splice(index, 1);
    state.list.splice(target, 0, item);
    saveList();
    renderList();
    focusReference(item);
}

// リストへ追加（重複は追加しない）
function addCitationToList(text, type, values, origin) {
    if (!text) return false;
    const candidate = {text, type, values, origin};
    if (alreadyListed(candidate)) return false;
    state.list.push({ ...candidate, number:state.nextNumber++, addedAt: Date.now() });
    saveList();
    renderList();
    return true;
}

function numberedList() {
    return state.list.map(item => listLine(item)).join('\n');
}

const bibliographyHeading = /^(?:参考文献(?:一覧|リスト)?|引用文献|文献一覧)$/;

function draftRow(line, author) {
    return line.trim().match(author
        ? /^(（[^（）\n]+，(?:\d{4}|年不明)[a-z]*）)\s*(.+)$/u
        : /^[\[［]\s*([0-9０-９]+)\s*[\]］]\s*(.+)$/u);
}

// 見出しのない一覧は、行頭の番号だけで本文と区別しない。
function looksLikeEntry(line) {
    const author = byAuthor();
    const row = draftRow(line,author);
    if (!row) return false;
    const text = row[2];
    if (state.list.some(item=>entryText(item) === text)) return true;
    if (author) return text.includes(', ') && !/[。！？.!?]$/.test(text);
    return /\(\d{4}\), |, https?:\/\/\S+ \(/.test(text)
        || (text.includes('：') && text.includes(', ') && / \(\d{4}\)/.test(text));
}

// 点検・コピーとも同じ範囲を使う。入力欄を書き換えるのは明示的に分けたときだけ。
function readManuscript() {
    const raw = $('body-text').value;
    const separate = $('draft-list').value;
    const lines = raw.split('\n');
    const heading = lines.findIndex(line => bibliographyHeading.test(line.trim()));
    // 一覧を本文の次の行に貼るときは、空行や見出しがないこともある。
    const start = heading >= 0 ? heading : lines.findIndex(looksLikeEntry);
    const body = start < 0 ? raw : lines.slice(0,start).join('\n').replace(/\n$/,'');
    if (start >= 0 && separate.trim()) {
        return {body,draft:'',issue:'両方の欄に文献一覧があります。原稿の一覧を片方だけに残してください。'};
    }
    const rows = start < 0 ? separate.trim().split('\n') : lines.slice(start);
    if (bibliographyHeading.test(rows[0].trim())) rows.shift();
    const draft = rows.join('\n');
    if (!draft.trim() && (start >= 0 || separate.trim())) {
        return {body,draft,issue:'文献一覧の見出しの下に書誌を貼ってください。'};
    }
    return {body,draft,canSplit:start >= 0};
}

// 原稿とブラウザの一覧を番号と書誌の両方で照合。行の順序は問わない。
function compareDraft(draft, refs) {
    const issues = [];
    const differences = new Map();
    const seen = new Set();
    const byText = new Map();
    const key = text => cleanText(text).normalize('NFC');
    for (const item of refs.values()) {
        const k = key(item.text);
        byText.set(k, byText.has(k) ? null : item);
    }
    draft.split(/\r?\n/).forEach((line,i) => {
        if (!line.trim()) return;
        const match = draftRow(line,byAuthor());
        if (!match) {
            issues.push((i+1) + '行目は ' + (byAuthor() ? '（著者，年）' : '[番号]') + ' と書誌を1行で貼ってください。');
            return;
        }
        const n = byAuthor() ? match[1] : '[' + match[1].normalize('NFKC') + ']';
        if (seen.has(n)) {
            issues.push('原稿の ' + n + ' が重複しています。');
            differences.set(n, {text:'番号が重複しています。'});
            return;
        }
        seen.add(n);
        const current = refs.get(n);
        const citation = key(match[2]);
        const same = byText.get(citation);
        if (current && key(current.text) === citation) {
            if (!same) issues.push(n + ' と同じ表記の資料があります。版や出典を確認してください。');
            return;
        }
        differences.set(n, {text:citation, same});
        if (same) {
            issues.push('原稿 ' + n + ' → 今の一覧 ' + markerLabel(same) + '　' + citation);
        } else {
            issues.push('原稿 ' + n + '　' + citation + (current ? '\n今の一覧 ' + n + '　' + current.text : '（今の一覧にありません）'));
        }
    });
    for (const [n,item] of refs) {
        if (!seen.has(n)) {
            issues.push('原稿の一覧にない文献　' + n + ' ' + item.text);
            differences.set(n, {text:'この番号がありません。'});
        }
    }
    return {issues, differences};
}

// 同じ本の別ページも1回ずつ、本文の出現順に原典と見比べる。
function showTrace(body, occurrences, refs, merged, differences) {
    const trace = $('body-trace');
    trace.replaceChildren();
    if (!occurrences.length) return;
    const heading = document.createElement('strong');
    heading.textContent = '本文の引用箇所と書誌';
    trace.append(heading);
    for (const match of occurrences) {
        const row = document.createElement('div');
        const context = document.createElement('span');
        const source = document.createElement('div');
        const before = body.slice(Math.max(0,match.index-40),match.index).split(/[。！？\n]/).pop();
        const n = match.key;
        const target = merged.get(n);
        const item = refs.get(n) || target;
        const spot = body.slice(match.index + match[0].length).match(/^[ \t　]*[(（][^()（）\n]{1,80}[)）]/);
        const citation = document.createElement('b');
        citation.textContent = match[0] + (spot?.[0] || '');
        context.append(before,citation);
        const original = differences?.get(n);
        if (original) {
            const line = document.createElement('div');
            line.className = 'draft-difference';
            line.textContent = '原稿　' + original.text;
            if (original.same) showSource(line, original.same);
            source.append(line);
        }
        const prefix = target ? '統合先 [' + target.number + ']　' : original ? '今の一覧　' : '';
        if (item && !prefix) {
            const label = document.createElement('b');
            label.textContent = n;
            source.append(label,' ');
        }
        source.append(item ? prefix + (item.traceText || item.text) : '今の一覧にこの引用はありません。');
        if (item) showSource(source, item);
        row.append(context,source);
        trace.append(row);
    }
}

const authorPattern = /（[^（）\n]+，(?:\d{4}|年不明)[a-z]*）/g;
const citationPattern = /([\[［][ \t　]*)([0-9０-９]+)([ \t　]*[\]］])/g;

// 元の文を1回だけ走査する。[1]→[2] と [2]→[1] が同時にあっても二重置換しない。
function sequentialCopy(source = readManuscript().body) {
    const order = new Map(state.list.map((item,i) => [String(item.number), String(i+1)]));
    const body = source.replace(citationPattern,
        (_,left,digits,right) => {
            let n = order.get(digits.normalize('NFKC'));
            if (/^[０-９]+$/.test(digits)) n = n.replace(/\d/g, d => String.fromCharCode(d.charCodeAt(0)+0xfee0));
            return left + n + right;
        });
    const entries = state.list.map((item,i) => '[' + (i+1) + '] ' + entryText(item,false));
    return body + '\n\n参考文献\n' + entries.join('\n');
}

// 本文・原稿の一覧はDOM内だけで読み、保存データやAI用の依頼文には含めない。
function checkBody() {
    const manuscript = readManuscript();
    const {draft,issue,canSplit} = manuscript;
    const body = manuscript.body.trim();
    const result = $('body-result');
    const author = byAuthor();
    $('split-draft').hidden = !canSplit;
    $('split-draft').textContent = body ? '本文と一覧を分ける' : '一覧欄に移す';
    $('draft-list').placeholder = canSplit ? '本文欄の一覧を使用中です。'
        : author ? '（著者，年）で始まる文献を1行に1件' : '[1] で始まる文献を1行に1件';
    const occurrences = [...body.matchAll(author ? authorPattern : citationPattern)];
    for (const m of occurrences) m.key = author ? m[0] : '[' + m[2].normalize('NFKC') + ']';
    const cited = new Set(occurrences.map(m => m.key));
    const refs = new Map(state.list.map(item => [markerLabel(item),{
        ...item, text:entryText(item), traceText:entryText(item,author,false)
    }]));
    const merged = new Map();
    if (!author) {
        for (const item of state.list) {
            for (const n of item.mergedNumbers || []) merged.set('['+n+']',item);
        }
    }
    const difference = (a,b) => [...a].filter(n => !b.has(n)).join(' ');
    const missing = difference([...cited].filter(n => !merged.has(n)), refs);
    const unused = difference(refs.keys(), cited);
    const issues = issue ? [issue] : [];
    const unit = author ? '著者・年' : '番号';
    if (author && state.list.some(item=>!item.values)) issues.push('項目のない文献があります。番号方式を使うか、原典から登録し直してください。');
    if (body) {
        if (author && body.match(citationPattern) || !author && body.match(authorPattern)) {
            issues.push('別の引用形式があります。一覧の「引用形式」と原稿をそろえてください。');
        }
        if (!author && /[\[［][ \t　]*[0-9０-９]/.test(body.replace(citationPattern,''))) {
            issues.push('角括弧には番号を1つずつ入れ、ページは [1]（p. 24） のように続けてください。');
        }
        if (!cited.size) issues.push(author ? '（著者，年）の形式が見つかりません。' : '[1] のような引用番号が見つかりません。');
        if (missing) issues.push('一覧にない' + unit + '　' + missing);
        for (const n of cited) {
            const target = merged.get(n);
            if (target) issues.push(n + ' は [' + target.number + '] に統合済みです。本文の番号と引用箇所を確認してください。');
        }
        if (unused) issues.push('本文にない' + unit + '　' + unused);
    }
    const comparison = draft.trim() ? compareDraft(draft, refs) : null;
    if (comparison?.issues.length) {
        issues.push(...comparison.issues,body
            ? '本文がどの資料を指すか、原稿と今の一覧を見比べてください。'
            : '本文は未照合です。');
    }
    let summary = '';
    if (draft.trim()) {
        summary = refs.size + '件の' + unit + 'と書誌が一致しました。' + (body ? '引用箇所も原典で確認してください。' : '本文は未照合です。');
    } else if (body) {
        summary = refs.size + '件の' + unit + 'が一致しました。原稿の一覧は未照合です。';
    }
    result.textContent = issues.join('\n') || summary;
    result.classList.toggle('invalid',issues.length > 0);
    result.classList.toggle('partial',!draft.trim() || !body);
    // 一覧を特定できない間は、今の書誌を原稿の出典として並べない。
    showTrace(body, issue ? [] : occurrences, refs, merged, comparison?.differences);
    const changes = state.list.flatMap((item,i) => item.number === i+1 ? [] : ['[' + item.number + '] → [' + (i+1) + ']']);
    const offer = !author && body && !issues.length && changes.length > 0;
    $('copy-other-style').hidden = !body || issues.length > 0 || state.list.some(item=>!item.values);
    $('copy-other-style').textContent = '本文と一覧を' + (author ? '番号' : '著者・年') + 'でコピー';
    $('copy-sequential').hidden = !offer;
    $('sequence-map').textContent = offer
        ? 'コピーする文だけを一覧の順に振り直します。' + changes.join('、') + '。原稿では本文と一覧の両方を貼り替えてください。'
        : '';
    return manuscript;
}

function downloadList() {
    const text = numberedList() + '\n';
    const blob = new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `参考文献リスト_${getCurrentDateString()}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================
// まとめて取り込み（1行に1つの URL / DOI / ISBN）
// ============================================================

// 入力行から文献の種類を判定
function detectSourceType(line) {
    const text = cleanText(line);
    if (!text) return null;
    if (normalizeIsbn(text)) return 'book';
    if (findDoi(text) || parseJstageUrl(text)) return 'paper';
    if (isValidUrl(text)) {
        // 学術誌の記事ページらしい URL は論文として扱う
        if (/\/(article|articles|doi|abs|full|content)\//i.test(text) && /(jstage|doi|springer|wiley|elsevier|sciencedirect|nature|tandfonline|sagepub|acm|ieee|oup|cambridge|jst\.go\.jp|nii\.ac\.jp|ipsj|jsae|jsme)/i.test(text)) return 'paper';
        return 'website';
    }
    return null;
}

// 1行を引用文献の文字列に変換
async function resolveLineToCitation(line) {
    const text = cleanText(line);
    if (multipleSources(text)) throw new Error('複数の資料を検出しました。1行に1件ずつ分けてください');
    if (isValidUrl(text) && !publicAddress(text)) throw new Error('共有用のキーなどを含まない公開URLを指定してください');
    const type = detectSourceType(text);
    if (!type) throw new Error('URL・DOI・ISBN として読み取れません');

    if (type === 'book') {
        const { results } = await searchBooks(text);
        const book = results[0];
        if (!book) throw new Error('書籍が見つかりません');
        const f = { authors: book.authors.join('・'), title: book.title, publisher: book.publisher, year: book.year };
        const missing = SOURCES.book.required.filter(k => !f[k]);
        if (missing.length) throw new Error(`${missing.map(k => SOURCES.book.labels[k]).join('・')}が不明`);
        return { type, text: formatBookCitation(f), values:f, origin:bookOrigin(book) };
    }

    if (type === 'paper') {
        const { info, conflict } = await resolvePaper(text);
        if (conflict) throw new Error(conflict + ' 個別に照合してください。');
        if (!info || info.partial) throw new Error('論文情報を取得できません');
        const missing = SOURCES.paper.required.filter(k => !info[k]);
        if (missing.length) throw new Error(`${missing.map(k => SOURCES.paper.labels[k]).join('・')}が不明`);
        const values = Object.fromEntries(Object.keys(SOURCES.paper.fields).map(k => [k, info[k] || '']));
        return { type, text: formatPaperCitation(values), values, origin:paperOrigin(info, text) };
    }

    const html = await fetchHtmlViaProxy(text);
    const { pageTitle, siteName } = analyzeWebsiteHtml(html, text);
    if (!pageTitle) throw new Error('ページタイトルを判定できません');
    const values = { title:pageTitle, site:siteName || getHostName(text), url:text, date:getCurrentDateString() };
    return { type, text: formatWebsiteCitation(values), values };
}

async function handleBulkRun() {
    const draft = $('bulk-input').value;
    const lines = draft.split(/\r?\n/).filter(line => line.trim());
    const log = $('bulk-log');
    log.innerHTML = '';
    if (lines.length === 0) {
        setNotice('bulk-notice', 'error', '1行に1つずつ、URL・DOI・ISBN を入力してください。');
        return;
    }
    const btn = $('bulk-run-btn');
    setBusy(btn, true);
    let added = 0;
    let failed = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        setNotice('bulk-notice', 'loading', `${i + 1} / ${lines.length} 件目を取得しています…`);
        const li = document.createElement('li');
        li.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(line)}</span>`;
        log.appendChild(li);
        try {
            const { text, type, values, origin } = await resolveLineToCitation(line);
            const error = validationError(values);
            if (error) throw new Error(error);
            const isNew = addCitationToList(text, type, values, origin);
            li.className = 'is-ok';
            li.innerHTML = `<svg class="icon"><use href="#i-check"/></svg><span>${escapeHtml(text)}${isNew ? '' : '（すでにリストにあります）'}</span>`;
            if (isNew) added++;
        } catch (error) {
            failed++;
            li.className = 'is-fail';
            li.innerHTML = `<svg class="icon"><use href="#i-info"/></svg><span>${escapeHtml(line)} — ${escapeHtml(error.message || '取得できません')}</span>`;
        }
    }
    setBusy(btn, false);
    setNotice('bulk-notice', failed ? 'warn' : 'ok', `${added} 件を追加しました。` + (failed ? ` ${failed} 件は取得できなかったので、上の欄から個別に入力してください。` : ''));
    if ($('bulk-input').value !== draft) {
        setNotice('bulk-notice','warn',$('bulk-notice').textContent + ' 途中で編集されたため、入力欄はそのまま残しました。');
    } else if (added) $('bulk-input').value = lines.filter((_, i) => log.children[i].classList.contains('is-fail')).join('\n');
}

// ============================================================
// URL パラメータ / ブックマークレット
// ============================================================

function applyQueryParams() {
    const params = new URLSearchParams(location.search);
    const isbn = params.get('isbn');
    const doi = params.get('doi');
    const url = params.get('url');
    if (isbn) {
        switchSource('book');
        $('book-query').value = isbn;
        $('book-form').requestSubmit();
    } else if (doi) {
        switchSource('paper');
        $('paper-query').value = doi;
        $('paper-form').requestSubmit();
    } else if (url) {
        const type = detectSourceType(url) === 'paper' ? 'paper' : 'website';
        switchSource(type);
        $(type === 'paper' ? 'paper-query' : 'web-query').value = url;
        $(type === 'paper' ? 'paper-form' : 'web-form').requestSubmit();
    }
}

function setupBookmarklet() {
    const base = location.origin + location.pathname;
    const code = `javascript:void(window.open(${JSON.stringify(base)}+'?url='+encodeURIComponent(location.href),'_blank'))`;
    const link = $('bookmarklet');
    if (link) {
        link.href = code;
        link.addEventListener('click', e => { e.preventDefault(); showToast('このリンクをブックマークバーにドラッグしてください'); });
    }
    const example = $('param-example');
    if (example) example.textContent = `${base}?url=https://kou.oita-ed.jp/hita/`;
}

function addToList() {
    const { text, values } = currentCitation();
    if (!text) return;
    bindWorkFields(state.source);
    const origin = formOrigin(state.source,values);
    const existing = listedItem({text, type:state.source, values, origin});
    if (existing) return focusReference(existing);
    if (addCitationToList(text, state.source, values, origin)) {
        focusReference(state.list.at(-1));
        showToast('リストに追加しました');
    }
}

// ---- 初期化 ----
function captureFields(source) {
    const query = $('panel-' + source).querySelector('.fetch-row input');
    return [query, ...Object.values(SOURCES[source].fields).map($)].map(el=>[el,el.value,el.classList.contains('is-filled-auto')]);
}

function updateRestoreButton(source) {
    const previous = clearedFields.get(source);
    $('restore-fields').hidden = !previous;
    $('restore-fields').textContent = previous?.fromAI ? '反映前に戻す' : '消した入力を戻す';
}

function prepareLookup(source) {
    if (Object.entries(readFields(source)).some(([key,value]) => key !== 'date' && value)) {
        rememberInput();
        clearFields(source);
    }
    state.queries[source] = $('panel-' + source).querySelector('.fetch-row input').value;
}

function rememberInput(fromAI = false) {
    const values = captureFields(state.source);
    if (!fromAI && state.source === 'website' && $('web-url').value) values[0][1] = $('web-url').value;
    else if (!fromAI && state.queries[state.source]) values[0][1] = state.queries[state.source];
    if (fromAI || values.some(([el,value])=>value && (el.id!=='web-date'||value!==getCurrentDateString()))) {
        clearedFields.set(state.source, {values, variants: state.paperVariants, origin:state.origins[state.source], fromAI});
        updateRestoreButton(state.source);
    }
}

function init() {
    window.addEventListener('resize',fitTitle);
    $('jump-check').addEventListener('click', event=>{
        event.preventDefault();
        $('body-check').open = true;
        $('body-text').focus({preventScroll:true});
        $('body-check').scrollIntoView?.({block:'start'});
    });
    document.querySelectorAll('.source-btn').forEach(btn => btn.addEventListener('click', () => switchSource(btn.dataset.source)));
    $('book-form').addEventListener('submit', handleBookSearch);
    $('paper-form').addEventListener('submit', handlePaperFetch);
    $('web-form').addEventListener('submit', handleWebFetch);

    for (const [source, def] of Object.entries(SOURCES)) {
        const query = $('panel-' + source).querySelector('.fetch-row input');
        // 一行入力で改行が消える前に、貼り付けた資料をすべて退避する。
        query.addEventListener('paste', event=>{
            const value = event.clipboardData?.getData('text/plain');
            if (!value || value.split(/\r?\n/).filter(v=>v.trim()).length < 2) return;
            event.preventDefault();
            const input = $('bulk-input');
            input.value += (input.value && !input.value.endsWith('\n') ? '\n' : '') + value;
            if ($('bulk-body').hidden) $('bulk-toggle').click();
            input.focus();
            setNotice('bulk-notice','warn','複数行をここに移しました。1行に1件ずつ確認して取り込んでください。');
        });
        query.addEventListener('input', () => {
            invalidateRequest(source);
            if (source === 'book') $('book-results').hidden = true;
        });
        for (const [key,id] of Object.entries(def.fields)) {
            $(id).addEventListener('input', () => fieldChanged(source,key));
        }
    }

    $('copy-btn').addEventListener('click', async () => {
        const { text } = currentCitation();
        if (text && await copyText(text)) showToast('コピーしました');
    });
    $('add-btn').addEventListener('click', addToList);
    $('replace-entry').addEventListener('click', replaceEntry);
    $('cancel-edit').addEventListener('click',()=>leaveEditor(state.source));
    $('restore-fields').addEventListener('click', () => {
        const source = state.source;
        const previous = clearedFields.get(source);
        if (!previous) return;
        if (captureFields(source).some(([el,value]) => value && el.id !== 'web-date')
            && !confirm('現在の入力を、直前の内容に戻しますか？')) return;
        invalidateRequest(source);
        for(const [el,value,auto] of previous.values) {
            el.value = value;
            el.classList.toggle('is-filled-auto', auto);
        }
        state.origins[source] = previous.origin;
        state.queries[source] = previous.values[0][1];
        bindWorkFields(source);
        if (source==='book') $('book-results').hidden = true;
        if (source==='paper') setPaperVariants(previous.variants);
        setNotice((source === 'website' ? 'web' : source) + '-notice', '', '');
        clearedFields.delete(source);
        $('restore-fields').hidden = true;
        updatePreview();
    });
    $('reset-btn').addEventListener('click', () => {
        rememberInput();
        delete state.queries[state.source];
        invalidateRequest(state.source);
        clearFields(state.source);
        const notice = { book: 'book-notice', paper: 'paper-notice', website: 'web-notice' }[state.source];
        setNotice(notice, '', '');
        if (state.source === 'book') { $('book-results').hidden = true; $('book-query').value = ''; }
        if (state.source === 'paper') { $('paper-query').value = ''; setPaperVariants(null); }
        if (state.source === 'website') $('web-query').value = '';
    });
    $('citation-style').addEventListener('change', () => {
        // 書式で行の高さが変わっても、表示中の資料を見失わない。
        const list = $('ref-list');
        const top = list.getBoundingClientRect().top;
        const visible = [...list.children].findIndex(row => row.getBoundingClientRect().bottom > top + 80);
        try { localStorage.setItem(STORAGE_KEY+'.style',$('citation-style').value); } catch { /* この画面だけで使う */ }
        renderList();
        const row = list.children[visible];
        if (row) list.scrollTop += row.getBoundingClientRect().top - top;
    });
    $('body-text').addEventListener('input', checkBody);
    $('undo-removal').addEventListener('click', undoRemoval);
    $('draft-list').addEventListener('input', checkBody);
    $('split-draft').addEventListener('click',()=>{
        const {body,draft,canSplit} = readManuscript();
        if (!canSplit) return;
        $('body-text').value = body;
        $('draft-list').value = draft;
        checkBody();
        $(body.trim() ? 'draft-list' : 'body-text').focus();
    });
    $('copy-other-style').addEventListener('click',async()=>{
        const source = checkBody().body;
        if ($('copy-other-style').hidden) return;
        const author = byAuthor();
        const labels = new Map(state.list.map(item=>[markerLabel(item),markerLabel(item,!author)]));
        const body = source.replace(author ? authorPattern : citationPattern,
            (mark,left,digits)=>labels.get(author ? mark : '['+digits.normalize('NFKC')+']'));
        const list = state.list.map(item=>listLine(item,!author)).join('\n');
        if (await copyText(body + '\n\n参考文献\n' + list)) showToast('本文と文献一覧を一緒にコピーしました');
    });
    $('copy-sequential').addEventListener('click', async () => {
        const source = checkBody().body;
        if (!$('copy-sequential').hidden && await copyText(sequentialCopy(source))) showToast('本文と文献一覧を連番でコピーしました');
    });
    $('clear-body').addEventListener('click', () => {
        $('body-text').value = '';
        $('draft-list').value = '';
        checkBody();
    });
    $('copy-numbered').addEventListener('click', async () => {
        if (await copyText(numberedList())) showToast('文献一覧をコピーしました');
    });
    $('copy-all-btn').addEventListener('click', async () => {
        const text = state.list.map(item => entryText(item,false)).join('\n');
        if (text && await copyText(text)) showToast(`${state.list.length} 件をコピーしました`);
    });
    $('clear-list-btn').addEventListener('click', () => {
        if (state.list.length === 0) return;
        if (!confirm('参考文献リストをすべて削除し、引用番号を [1] に戻しますか？')) return;
        for (const type of Object.keys(state.editors)) leaveEditor(type);
        state.list = [];
        lastRemoval = null;
        state.nextNumber = 1;
        saveList();
        renderList();
    });

    $('download-btn').addEventListener('click', downloadList);
    $('paper-lang').querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => applyPaperLanguage(btn.dataset.lang)));
    $('bulk-toggle').addEventListener('click', () => {
        const body = $('bulk-body');
        body.hidden = !body.hidden;
        $('bulk-toggle').setAttribute('aria-expanded', String(!body.hidden));
        if (!body.hidden) $('bulk-input').focus();
    });
    $('bulk-run-btn').addEventListener('click', handleBulkRun);

    $('web-date').value = getCurrentDateString();
    loadList();
    try {
        if (localStorage.getItem(STORAGE_KEY+'.style') === 'author') $('citation-style').value = 'author';
    } catch { /* 番号を使う */ }
    renderList();
    updatePreview();
    setupBookmarklet();
    applyQueryParams();
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
}
