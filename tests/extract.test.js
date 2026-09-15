const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const REPO = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const indexHtml = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
const scriptSrc = fs.readFileSync(path.join(REPO, 'script.js'), 'utf8');

const dom = new JSDOM(indexHtml, { runScripts: 'outside-only', url: 'https://itou-daiki.github.io/reference-supporter/' });
const w = dom.window;
w.TextDecoder = TextDecoder;
w.eval(scriptSrc);

let pass = 0, fail = 0;
function check(name, got, expected) {
    const ok = JSON.stringify(got) === JSON.stringify(expected);
    if (ok) pass++; else fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}` + (ok ? '' : `\n   got:      ${JSON.stringify(got)}\n   expected: ${JSON.stringify(expected)}`));
}
const A = (html, url) => w.analyzeWebsiteHtml(html, url);

// 1. og:title + og:site_name, title に site 名を含む
check('og basic', A(`<html><head><title>日田高校の概要 | 大分県立日田高等学校</title>
<meta property="og:title" content="日田高校の概要 | 大分県立日田高等学校"><meta property="og:site_name" content="大分県立日田高等学校"></head></html>`, 'https://kou.oita-ed.jp/hita/gaiyou.html'),
  { pageTitle: '日田高校の概要', siteName: '大分県立日田高等学校' });

// 2. title のみ（セパレータ | ）
check('title only pipe', A(`<html><head><title>入試情報 | 大分県立日田高等学校</title></head></html>`, 'https://kou.oita-ed.jp/hita/nyushi.html'),
  { pageTitle: '入試情報', siteName: '大分県立日田高等学校' });

// 3. 全角パイプ・スペースなし
check('fullwidth pipe', A(`<html><head><title>入試情報｜大分県立日田高等学校</title></head></html>`, 'https://kou.oita-ed.jp/hita/'),
  { pageTitle: '入試情報', siteName: '大分県立日田高等学校' });

// 4. ハイフン区切り、サイト名が先頭でドメインに一致
check('site first, domain match', A(`<html><head><title>Vector - ソフトウェアライブラリ - ダウンロード方法</title></head></html>`, 'https://www.vector.co.jp/help/download.html'),
  { pageTitle: 'ダウンロード方法', siteName: 'Vector' });

// 5. 3分割で「ページ | カテゴリ | サイト」
check('3 parts page first', A(`<html><head><title>令和8年度入学者選抜について | お知らせ | 日田市教育委員会</title></head></html>`, 'https://www.city.hita.oita.jp/kyoiku/1.html'),
  { pageTitle: '令和8年度入学者選抜について', siteName: '日田市教育委員会' });

// 6. サイト名既知で「サイト | カテゴリ | ページ」
check('3 parts site first known', A(`<html><head><title>NHK | ニュース | 台風の影響で休校</title><meta property="og:site_name" content="NHK"></head></html>`, 'https://www.nhk.or.jp/news/1.html'),
  { pageTitle: '台風の影響で休校', siteName: 'NHK' });

// 7. og:title がサイト名だけ（設定ミス）→ <title> から取り出す
check('og:title is site name', A(`<html><head><title>アクセス - 大分大学</title><meta property="og:title" content="大分大学"><meta property="og:site_name" content="大分大学"></head></html>`, 'https://www.oita-u.ac.jp/access/'),
  { pageTitle: 'アクセス', siteName: '大分大学' });

// 8. トップページ（title = サイト名）
check('top page', A(`<html><head><title>大分県立日田高等学校</title><meta property="og:site_name" content="大分県立日田高等学校"></head><body><h1><img alt="logo"></h1></body></html>`, 'https://kou.oita-ed.jp/hita/'),
  { pageTitle: '大分県立日田高等学校', siteName: '大分県立日田高等学校' });

// 9. サイト名情報なし・セパレータなし → copyright から推測
check('copyright site', A(`<html><head><title>校長挨拶</title><meta name="copyright" content="Copyright © 2024 大分県立日田高等学校 All Rights Reserved."></head></html>`, 'https://kou.oita-ed.jp/hita/aisatsu.html'),
  { pageTitle: '校長挨拶', siteName: '大分県立日田高等学校' });

// 10. 何もなければホスト名
check('hostname fallback', A(`<html><head><title>校長挨拶</title></head></html>`, 'https://www.kou.oita-ed.jp/hita/aisatsu.html'),
  { pageTitle: '校長挨拶', siteName: 'kou.oita-ed.jp' });

// 11. h1 に改行・全角スペースが混じる、title 無し
check('whitespace normalize', A(`<html><head></head><body><h1>\n   生徒会　活動\n  報告\n</h1></body></html>`, 'https://example.jp/a'),
  { pageTitle: '生徒会 活動 報告', siteName: 'example.jp' });

// 12. JSON-LD @graph (WordPress/Yoast 形式)
check('json-ld graph', A(`<html><head><title>記事タイトル - サイト名</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"日田市観光協会","url":"https://x.jp/"},{"@type":"Article","headline":"豆田町の歴史散策","publisher":{"@type":"Organization","name":"日田市観光協会"}},{"@type":"BreadcrumbList","name":"パンくず"}]}</script></head></html>`, 'https://x.jp/history/'),
  { pageTitle: '豆田町の歴史散策', siteName: '日田市観光協会' });

// 13. article:publisher が Facebook URL → サイト名に使わない
check('article:publisher url ignored', A(`<html><head><title>記事A | ニュースサイトB</title><meta property="article:publisher" content="https://www.facebook.com/newsB"></head></html>`, 'https://news-b.jp/1'),
  { pageTitle: '記事A', siteName: 'ニュースサイトB' });

// 14. Cookie バナーの h1 を避ける
check('cookie h1 rejected', A(`<html><head></head><body><h1>Cookieの使用について</h1><h2>お知らせ一覧</h2></body></html>`, 'https://example.jp/news'),
  { pageTitle: 'お知らせ一覧', siteName: 'example.jp' });

// 15. HTML エンティティ
check('entities', A(`<html><head><title>Q&amp;A &lt;よくある質問&gt; | サイト</title></head></html>`, 'https://example.jp/faq'),
  { pageTitle: 'Q&A <よくある質問>', siteName: 'サイト' });

// 16. サイト名が「日田高校」で title は「概要 | 大分県立日田高校 公式サイト」（包含）
check('site name containment', A(`<html><head><title>概要 | 日田高校 公式サイト</title><meta property="og:site_name" content="日田高校"></head></html>`, 'https://kou.oita-ed.jp/hita/'),
  { pageTitle: '概要', siteName: '日田高校' });

// ---- 文字コード判定 ----
const D = (buf, ct) => w.decodeHtmlBytes(buf, ct);
const sjis = fs.readFileSync(path.join(FIX, 'vector_sjis.html'));
const decodedSjis = D(sjis.buffer.slice(sjis.byteOffset, sjis.byteOffset + sjis.byteLength), 'text/html');
check('shift_jis decode (no header charset)', /<title>Vector[^<]*/.exec(decodedSjis)[0].includes('�'), false);
console.log('   sjis title:', /<title>([^<]*)/.exec(decodedSjis)[1].slice(0, 60));
const sjisResult = A(decodedSjis, 'https://www.vector.co.jp/');
console.log('   vector.co.jp =>', JSON.stringify(sjisResult));
check('vector title has no replacement chars', sjisResult.pageTitle.includes('�') || sjisResult.siteName.includes('�'), false);

const utf8Text = '<html><head><meta charset="utf-8"><title>日本語 テスト</title></head></html>';
check('utf-8 passthrough', D(new TextEncoder().encode(utf8Text).buffer, 'text/html'), utf8Text);
const eucBytes = require('child_process').execFileSync('iconv', ['-f', 'UTF-8', '-t', 'EUC-JP'], { input: '<html><head><meta http-equiv="Content-Type" content="text/html; charset=EUC-JP"><title>ゆーしーテスト</title></head></html>' });
check('euc-jp via meta', /<title>([^<]*)/.exec(D(eucBytes.buffer.slice(eucBytes.byteOffset, eucBytes.byteOffset + eucBytes.byteLength), 'text/html'))[1], 'ゆーしーテスト');
const sjisNoMeta = require('child_process').execFileSync('iconv', ['-f', 'UTF-8', '-t', 'SHIFT_JIS'], { input: '<html><head><title>宣言なしシフトJIS</title></head></html>' });
check('shift_jis without any declaration', /<title>([^<]*)/.exec(D(sjisNoMeta.buffer.slice(sjisNoMeta.byteOffset, sjisNoMeta.byteOffset + sjisNoMeta.byteLength), null))[1], '宣言なしシフトJIS');

// ---- 実サイト HTML (jina 経由で取得した日田高校) ----
const hita = fs.readFileSync(path.join(FIX, 'hita_school.html'), 'utf8');
const hitaRes = A(hita, 'https://kou.oita-ed.jp/hita/');
console.log('   kou.oita-ed.jp/hita =>', JSON.stringify(hitaRes));
check('hita top page', hitaRes, { pageTitle: '大分県立日田高等学校', siteName: '大分県立日田高等学校' });

const hitaCity = fs.readFileSync(path.join(FIX, 'hita_city.html'), 'utf8');
console.log('   city.hita =>', JSON.stringify(A(hitaCity, 'https://www.city.hita.oita.jp/')));

// ---- 論文ページ範囲バグ ----
const paper = w.parsePaperInfoFromHtml(`<html><head><meta name="citation_title" content="T"><meta name="citation_author" content="A"><meta name="citation_firstpage" content="45"><meta name="citation_lastpage" content="50"><meta name="citation_publication_date" content="2016/10/01"></head></html>`, 'https://doi.org/x');
check('paper pages from citation_* tags', paper.pages, '45-50');
check('paper year', paper.year, '2016');

// 追加: 全角コロン区切り（文部科学省形式）
check('fullwidth colon with known site', A(`<html><head><title>学習指導要領「生きる力」：文部科学省</title><meta property="og:site_name" content="文部科学省ホームページ"></head></html>`, 'https://www.mext.go.jp/a_menu/shotou/new-cs/index.htm'),
  { pageTitle: '学習指導要領「生きる力」', siteName: '文部科学省ホームページ' });
check('fullwidth colon domain match', A(`<html><head><title>Vector：ダウンロード方法</title></head></html>`, 'https://www.vector.co.jp/help/'),
  { pageTitle: 'ダウンロード方法', siteName: 'Vector' });
check('colon inside title kept', A(`<html><head><title>特集：地域と学校</title></head></html>`, 'https://example.jp/'),
  { pageTitle: '特集：地域と学校', siteName: 'example.jp' });
check('hyphen no spaces kept when not site', A(`<html><head><title>令和8-9年度計画</title></head></html>`, 'https://example.jp/'),
  { pageTitle: '令和8-9年度計画', siteName: 'example.jp' });

check('top page with generic suffix', A(`<html><head><title>日田市 トップページ</title><meta property="og:site_name" content="日田市"></head><body><h2>注目ワード</h2></body></html>`, 'https://www.city.hita.oita.jp/'),
  { pageTitle: '日田市 トップページ', siteName: '日田市' });
check('title equals site, h1 is section heading', A(`<html><head><title>大分大学</title><meta property="og:site_name" content="大分大学"></head><body><h1>お知らせ</h1></body></html>`, 'https://www.oita-u.ac.jp/'),
  { pageTitle: '大分大学', siteName: '大分大学' });

// 実サイト: Wikipedia（JSON-LD の headline が説明文、publisher が財団名）
const wiki = fs.readFileSync(path.join(FIX, 'wikipedia_hita.html'), 'utf8');
check('wikipedia', A(wiki, 'https://ja.wikipedia.org/wiki/%E6%97%A5%E7%94%B0%E5%B8%82'), { pageTitle: '日田市', siteName: 'Wikipedia' });
// 404 ページ（日本語）→ タイトル空、サイト名は著作権表記から
check('japanese 404', A(`<html><head><title>お探しのページを見つけることができませんでした。- 日田市</title></head><body><footer><p class="copyright">Copyright © 日田市 All Rights Reserved.</p></footer></body></html>`, 'https://www.city.hita.oita.jp/x/'),
  { pageTitle: '', siteName: '日田市' });
// "。- サイト名"（ハイフン前に空白なし）をヒントで分離
check('no-space hyphen with copyright hint', A(`<html><head><title>教育委員会の紹介- 日田市</title></head><body><footer><p class="copyright">Copyright © 日田市 All Rights Reserved.</p></footer></body></html>`, 'https://www.city.hita.oita.jp/x/'),
  { pageTitle: '教育委員会の紹介', siteName: '日田市' });
// JSON-LD name が {"@value": ...} 形式
check('json-ld @value publisher', A(`<html><head><title>記事 | ニュース</title><script type="application/ld+json">{"@type":"NewsArticle","headline":"記事","publisher":{"@type":"Organization","name":{"@language":"ja","@value":"NHK"}}}</script><meta property="og:site_name" content="NHK NEWS WEB"></head></html>`, 'https://www3.nhk.or.jp/news/1.html'),
  { pageTitle: '記事', siteName: 'NHK NEWS WEB' });
// エラーページ判定
check('error page detect', w.looksLikeErrorPage('<html><head><title>J-STAGE(500 Internal Server Error)</title></head></html>'), true);
check('error page detect negative', w.looksLikeErrorPage('<html><head><title>500円で始める学習法 | サイト</title></head></html>'), false);


// ---- 論文: J-STAGE 記事ページ（実HTML） ----
const jstageHtml = fs.readFileSync(path.join(FIX, 'jstage_article.html'), 'utf8');
const jp = w.parsePaperInfoFromHtml(jstageHtml, 'https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_article/-char/ja/');
check('jstage parse', { a: jp.authors, t: jp.title, j: jp.journal, v: jp.volume, i: jp.issue, p: jp.pages, y: jp.year, d: jp.doi },
  { a: '満下健太・酒井郷平・西尾勇気・半田剛一・塩田真吾', t: '子どもの情報機器活用に関わるトラブルのリスクアセスメント', j: '日本教育工学会論文誌', v: '44', i: '1', p: '75-84', y: '2020', d: '10.15077/jjet.43041' });
check('paper citation format', w.formatPaperCitation(jp), '満下健太・酒井郷平・西尾勇気・半田剛一・塩田真吾：子どもの情報機器活用に関わるトラブルのリスクアセスメント, 日本教育工学会論文誌, 44(1), pp.75-84 (2020)');
check('paper citation no volume', w.formatPaperCitation({ authors: 'A', title: 'T', journal: 'J', volume: '', issue: '', pages: '', year: '2001' }), 'A：T, J (2001)');
check('paper citation pages with pp', w.formatPaperCitation({ authors: 'A', title: 'T', journal: 'J', volume: '3', issue: '', pages: 'pp. 1 – 9', year: '2001' }), 'A：T, J, 3, pp.1-9 (2001)');
check('book citation', w.formatBookCitation({ authors: 'めじろん太郎', title: '大分県の鳥類', publisher: '日田出版', year: '2014' }), 'めじろん太郎(2014), 大分県の鳥類, 日田出版');
check('web citation', w.formatWebsiteCitation({ title: '日田高校の概要', site: '大分県立日田高等学校', url: 'http://kou.oita-ed.jp/hita/', date: '2020.07.27' }), '日田高校の概要, 大分県立日田高等学校, http://kou.oita-ed.jp/hita/ (2020.07.27)');

// ---- DOI / URL 判定 ----
check('findDoi plain', w.findDoi('10.15077/jjet.43041'), '10.15077/jjet.43041');
check('findDoi doi.org url', w.findDoi('https://doi.org/10.1038/nature12373'), '10.1038/nature12373');
check('findDoi encoded', w.findDoi('https://doi.org/10.1000%2Fabc.123'), '10.1000/abc.123');
check('findDoi in text with trailing period', w.findDoi('DOI: 10.1234/abcd.5678.'), '10.1234/abcd.5678');
check('findDoi publisher url', w.findDoi('https://www.tandfonline.com/doi/full/10.1080/01234567.2020.1234567?src=recsys'), '10.1080/01234567.2020.1234567');
check('findDoi none', w.findDoi('https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_article/-char/ja/'), null);
check('parseJstageUrl', w.parseJstageUrl('https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_pdf'), { journalCode: 'jjet', volume: '44', issue: '1', articleId: '44_43041' });
check('normalizeJstageUrl pdf', w.normalizeJstageUrl('https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_pdf/-char/ja'), 'https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_article/-char/ja/');
check('person name cjk', w.normalizePersonName('満下 健太'), '満下健太');
check('person name latin', w.normalizePersonName('Kucsko G.'), 'Kucsko G.');
check('person name fullwidth space', w.normalizePersonName('山田　太郎'), '山田太郎');
check('isbn normalize', w.normalizeIsbn('978-4-297-10033-9'), '9784297100339');
check('isbn 10', w.normalizeIsbn('4297100339'), '4297100339');
check('isbn invalid', w.normalizeIsbn('Docker入門'), null);
check('book authors openbd', w.normalizeBookAuthors('山田,明憲／著'), ['山田明憲']);
check('book authors ndl', w.normalizeBookAuthors(['山田 明憲 著', '鈴木 花子 訳']), ['山田明憲', '鈴木花子']);

// ---- UI: フィールド→プレビュー（script.js の init は DOMContentLoaded 後に走る） ----
function runUiTests() {
    w.document.querySelector('[data-source="website"]').click();
    w.document.getElementById('web-title').value = '日田高校の概要';
    w.document.getElementById('web-site').value = '大分県立日田高等学校';
    w.document.getElementById('web-url').value = 'https://kou.oita-ed.jp/hita/';
    w.document.getElementById('web-date').value = '2020.07.27';
    w.document.getElementById('web-date').dispatchEvent(new w.Event('input'));
    check('ui preview', w.document.getElementById('citation-preview').textContent, '日田高校の概要, 大分県立日田高等学校, https://kou.oita-ed.jp/hita/ (2020.07.27)');
    check('ui copy enabled', w.document.getElementById('copy-btn').disabled, false);
    w.document.getElementById('add-btn').click();
    check('ui list count', w.document.getElementById('ref-count').textContent, '1 件');
    w.document.getElementById('web-site').value = '';
    w.document.getElementById('web-site').dispatchEvent(new w.Event('input'));
    check('ui missing marker', w.document.querySelector('#citation-preview .missing').textContent, 'サイト名');
    check('ui copy disabled when missing', w.document.getElementById('copy-btn').disabled, true);



    // ---- まとめて取り込み: 種類判定 ----
    check('detect isbn', w.detectSourceType('978-4-297-10033-9'), 'book');
    check('detect doi', w.detectSourceType('10.15077/jjet.43041'), 'paper');
    check('detect jstage', w.detectSourceType('https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_pdf'), 'paper');
    check('detect nature article', w.detectSourceType('https://www.nature.com/articles/nature12373'), 'paper');
    check('detect website', w.detectSourceType('https://kou.oita-ed.jp/hita/'), 'website');
    check('detect garbage', w.detectSourceType('こんにちは'), null);
    // ---- リスト: 追加・並べ替え ----
    w.localStorage.clear(); w.state && (w.state.list = []);
    check('list add', w.addCitationToList('A(2001), a, p', 'book'), true);
    check('list add dup', w.addCitationToList('A(2001), a, p', 'book'), false);
    w.addCitationToList('B(2002), b, p', 'book');
    const n = w.document.querySelectorAll('#ref-list .ref-item').length;
    w.moveListItem(n - 1, -1);
    check('list move', w.document.querySelectorAll('#ref-list .ref-text')[n - 2].textContent, 'B(2002), b, p');


    // ---- 論文: meta が英語・本文が日本語の J-STAGE ページ（両言語を保持） ----
    const jsser = w.parsePaperInfoFromHtml(fs.readFileSync(path.join(FIX, 'jstage_article_en_meta.html'), 'utf8'), 'https://www.jstage.jst.go.jp/article/jsser/39/3/39_No_3_240301/_article/-char/ja/');
    check('jsser en meta', { t: jsser.title.slice(0, 20), a: jsser.authors, d: jsser.doi }, { t: 'Practical Approaches', a: 'Daiki ITO・Hisashi NAKAHARA・Shotarou SUGIYAMA', d: '10.14935/jsser.39.3_1' });
    check('jsser ja alternate', { t: jsser.alternate && jsser.alternate.title, a: jsser.alternate && jsser.alternate.authors }, { t: '情報系探究活動の先導的改革に向けた実践', a: '伊藤大貴・中原久志・杉山昇太郎' });
    const variants = w.buildLanguageVariants([{ authors: '伊藤大貴', title: '情報系探究活動の先導的改革に向けた実践', journal: '日本科学教育学会研究会研究報告', volume: '39', issue: '3', pages: '1-4', year: '2025', doi: '10.14935/jsser.39.3_1', source: 'CiNii' }, jsser]);
    check('variants ja', variants.ja && variants.ja.journal, '日本科学教育学会研究会研究報告');
    check('variants en', variants.en && { t: variants.en.title.slice(0, 20), j: variants.en.journal, p: variants.en.pages }, { t: 'Practical Approaches', j: 'JSSE Research Report', p: '1-4' });
    check('variants only ja when no english', w.buildLanguageVariants([{ authors: 'A', title: '日本語題', journal: 'J', year: '2020' }]).en, null);
    check('normalizeJstageUrl en', w.normalizeJstageUrl('https://www.jstage.jst.go.jp/article/jsser/39/3/39_No_3_240301/_pdf/-char/en', 'en'), 'https://www.jstage.jst.go.jp/article/jsser/39/3/39_No_3_240301/_article/-char/en/');

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}

if (w.document.readyState === 'loading') {
    w.document.addEventListener('DOMContentLoaded', runUiTests);
} else {
    runUiTests();
}
