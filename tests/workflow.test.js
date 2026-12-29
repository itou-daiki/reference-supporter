const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');

function app(t) {
    const { window } = new JSDOM(readFileSync('index.html', 'utf8'), {
        url: 'https://example.org/', runScripts: 'outside-only'
    });
    window.TextDecoder = TextDecoder;
    window.fetch = async () => { throw new Error('offline'); };
    window.console.warn = () => {};
    window.eval(readFileSync('script.js', 'utf8'));
    t.after(() => window.close());
    const el = id => window.document.getElementById(id);
    const input = (id, value) => {
        el(id).value = value;
        el(id).dispatchEvent(new window.Event('input'));
    };
    return { window, el, input, select: type => window.document.querySelector('[data-source="' + type + '"]').click() };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('別のページの取得失敗時に前のタイトルを流用しない', async t => {
    const { el, input, select } = app(t);
    await tick();
    select('website');
    input('web-title', '前のページ');
    input('web-site', '資料室');
    input('web-url', 'https://example.org/a');
    input('web-query', 'https://example.org/b');
    el('web-fetch-btn').click();
    await tick();
    assert.equal(el('web-title').value, '');
    assert.equal(el('web-url').value, 'https://example.org/b');
    assert.equal(el('copy-btn').disabled, true);
    assert.match(el('web-notice').textContent, /入力/);
});

for (const action of ['クリア', '手入力']) {
    test('取り込み中の' + action + 'を遅れて届いた応答で上書きしない', async t => {
        const { window, el, input, select } = app(t);
        await tick();
        select('website');
        const pending = Promise.withResolvers();
        window.fetch = () => pending.promise;
        input('web-query', 'https://example.org/a');
        el('web-fetch-btn').click();
        if (action === 'クリア') el('reset-btn').click();
        else input('web-title', '自分で入力');
        pending.resolve(new Response('<!doctype html><html lang="ja"><head><meta charset="UTF-8"><title>オンライン資料</title></head><body>本文です</body></html>'));
        await tick();
        assert.equal(el('web-title').value, action === 'クリア' ? '' : '自分で入力');
        assert.equal(el('web-url').value, action === 'クリア' ? '' : 'https://example.org/a');
        assert.equal(el('web-notice').hidden, true);
        assert.equal(el('web-fetch-btn').disabled, false);
    });
}

test('URLと日付を確認し、実在するうるう日は受け付ける', async t => {
    const { el, input, select } = app(t);
    await tick();
    select('website');
    input('web-title', '資料');
    input('web-site', '研究室');
    input('web-url', 'file:///a');
    assert.equal(el('add-btn').disabled, true);
    input('web-url', 'https://example.org');
    input('web-date', '2025.02.29');
    assert.equal(el('copy-btn').disabled, true);
    input('web-date', '2024.02.29');
    assert.equal(el('copy-btn').disabled, false);
});

test('書籍の検索不成立後に手入力、年の確認、重複防止、複数件のコピー', async t => {
    const { window, el, input } = app(t);
    await tick();
    let copied;
    window.navigator.clipboard = { writeText: async text => { copied = text; } };
    input('book-query', '架空の本');
    el('book-search-btn').click();
    await tick();
    assert.match(el('book-notice').textContent, /直接入力/);
    input('book-title', '資料集');
    input('book-publisher', '架空書房');
    input('book-authors', '例子');
    input('book-year', '202X');
    assert.equal(el('copy-btn').disabled, true);
    input('book-year', '2025');
    el('add-btn').click();
    el('add-btn').click();
    input('book-title', '続編');
    el('add-btn').click();
    el('copy-all-btn').click();
    assert.equal(copied, '例子(2025), 資料集, 架空書房\n例子(2025), 続編, 架空書房');
});

test('一括取り込みは成功分を一度だけ追加し、失敗分を再入力欄に残す', async t => {
    const { window, el, input } = app(t);
    await tick();
    window.fetch = async () => new Response('<!doctype html><html lang="ja"><head><meta charset="UTF-8"><title>河川調査 | 資料室</title></head><body>本文</body></html>');
    el('bulk-toggle').click();
    input('bulk-input', 'https://example.org/river\n不正な入力\nhttps://example.org/river');
    el('bulk-run-btn').click();
    await tick();
    assert.equal(el('ref-count').textContent, '1 件', el('bulk-log').textContent);
    assert.match(el('ref-list').textContent, /河川調査/);
    assert.equal(el('bulk-input').value, '不正な入力');
});

test('依頼と異なるDOIは各取得元で除外し、前の論文を再利用しない', async t => {
    const { window, el, input, select } = app(t);
    await tick();
    select('paper');
    input('paper-title', '前の論文');
    input('paper-authors', '前の著者');
    input('paper-journal', '前の雑誌');
    input('paper-year', '2018');
    window.fetch = async url => {
        if (url.includes('cir.nii')) return Response.json({items:[{
            title:'別の論文', 'dc:creator':['著者'], 'dc:identifier':[{'@type':'cir:DOI','@value':'10.1234/other'}]
        }]});
        if (url.includes('openalex')) return Response.json({title:'Other', publication_year:2022, doi:'https://doi.org/10.1234/other'});
        return Response.json({message:{title:['Other paper'], DOI:'10.1234/other', author:[{family:'A'}]}});
    };
    input('paper-query', '10.1234/work');
    el('paper-fetch-btn').click();
    await tick();
    assert.match(el('paper-notice').textContent, /DOI.*一致/);
    assert.equal(el('paper-title').value, '');
    assert.equal(el('add-btn').disabled, true);
    window.confirm = () => true;
    el('restore-fields').click();
    assert.equal(el('paper-title').value, '前の論文');
    el('bulk-toggle').click();
    input('bulk-input','10.1234/work');
    el('bulk-run-btn').click();
    await tick();
    assert.match(el('bulk-log').textContent, /DOI.*一致/);
    assert.equal(el('ref-count').textContent, '0 件');
});

test('同じ書名・出版社でも異なるISBNを混ぜず、照合できない版で著者を補完しない', async t => {
    const { window, el, input } = app(t);
    await tick();
    window.HTMLElement.prototype.scrollIntoView = () => {};
    const edition = (isbn, authors) => ({volumeInfo:{title:'練習本',publisher:'練習社',publishedDate:'2020',authors,
        industryIdentifiers:[{type:'ISBN_13', identifier:isbn}]}});
    window.fetch = async url => {
        if (!url.includes('googleapis')) throw new Error('offline');
        return Response.json({items:[edition('9784297100339',[]),edition('9784297100346',['別の著者'])]});
    };
    input('book-query','練習本');
    el('book-search-btn').click();
    await tick();
    assert.equal(el('book-results').children.length, 2);
    input('book-query','4-297-10033-9');
    el('book-search-btn').click();
    await tick();
    assert.equal(el('book-results').children.length, 1);
    assert.match(el('book-results').textContent,/9784297100339/);
    assert.equal(el('book-authors').value,'');
    assert.equal(el('add-btn').disabled,true);
    input('book-query','9784297100338');
    el('book-search-btn').click();
    await tick();
    assert.match(el('book-notice').textContent,/ISBN.*正しく/);
});

test('和英の同一DOIを二重に登録せず、著者順・同名・欠落と原典を再読込後にも確認できる', async t => {
    const {window, el, input, select} = app(t);
    await tick();
    select('paper');
    window.fetch = async url => {
        if (url.includes('cir.nii')) return Response.json({items:[{
            title:'水の観察', 'dc:creator':['例 太郎','高橋 花子'], 'prism:doi':'10.1234/one',
            'prism:publicationName':'練習誌', 'prism:publicationDate':'2021'
        }]});
        if (url.includes('crossref')) return Response.json({message:{
            title:['Water'], DOI:'10.1234/ONE', author:[{family:'Rei',given:'T.'},{family:'Takahashi',given:'H.'}],
            'container-title':['Journal'],issued:{'date-parts':[[2021]]}
        }});
        throw new Error('offline');
    };
    input('paper-query','10.1234/one');
    el('paper-fetch-btn').click();
    await tick();
    assert.match(el('citation-preview').textContent,/例太郎・高橋花子/);
    el('add-btn').click();
    el('paper-lang').querySelector('[data-lang=en]').click();
    assert.match(el('citation-preview').textContent,/Rei T\.・Takahashi H\./);
    el('add-btn').click();
    assert.equal(el('ref-count').textContent,'1 件');
    assert.match(el('output-review').textContent,/同じDOI/);
    el('reset-btn').click();
    for (const [key,value] of Object.entries({title:'練習', authors:'青木・例 太郎', year:'2021',journal:'紀要'})) input('paper-'+key,value);
    el('add-btn').click();
    window.loadList();
    window.renderList();
    const list=el('ref-list');
    assert.match(list.textContent,/例太郎.*同名|同名.*例太郎/);
    assert.match(list.textContent,/巻・号・ページ/);
    assert.equal(list.querySelector('a').href,'https://doi.org/10.1234/one');
    assert.match(list.textContent,/未照合/);
});

test('本文番号と一覧は並べ替え・再読込・削除・追加の後も対応し、欠番と未引用を検出する', async t => {
    const {window,el,input} = app(t);
    await tick();
    const copies=[];
    window.navigator.clipboard={writeText:async value => copies.push(value)};
    window.localStorage.setItem('reference-supporter.list.v1', JSON.stringify([{type:'book',text:'旧版の文献'}]));
    window.loadList();
    window.renderList();
    input('book-authors','例子');
    input('book-year','2021');
    input('book-publisher','練習社');
    input('book-title','資料');
    el('add-btn').click();
    const rows=el('ref-list').children;
    rows[1].querySelector('[data-act=cite]').click();
    rows[1].querySelector('[data-act=up]').click();
    window.loadList();
    window.renderList();
    el('copy-numbered').click();
    assert.deepEqual(copies,['[2]', '[2] 例子(2021), 資料, 練習社\n[1] 旧版の文献']);
    rows[0].querySelector('[data-act=delete]').click();
    window.loadList();
    window.renderList();
    input('book-title','別の資料');
    el('add-btn').click();
    input('body-text','文献[1]。再度［１］、削除した[2]。');
    assert.match(el('body-result').textContent,/一覧にない.*\[2\]/);
    assert.match(el('body-result').textContent,/本文にない.*\[3\]/);
    input('body-text','A［１］ B[3] 再び[1]');
    assert.match(el('body-result').textContent,/2件.*一致/);
    assert.doesNotMatch(window.localStorage.getItem('reference-supporter.list.v1'), /再び/);
});

test('ISBNが一致して全項目がある本は、別のサービスが止まっていても選べる', async t => {
    const {window, el, input} = app(t);
    await tick();
    window.HTMLElement.prototype.scrollIntoView = () => {};
    const pending = Promise.withResolvers();
    t.after(() => pending.reject(new Error('offline')));
    window.fetch = url => url.includes('openbd')
        ? Promise.resolve(Response.json([{summary:{isbn:'9784297100339', title:'練習本', author:'例子', publisher:'練習社', pubdate:'2020'}}]))
        : pending.promise;
    input('book-query','9784297100339');
    el('book-search-btn').click();
    await tick();
    assert.equal(el('book-title').value,'練習本');
    assert.equal(el('add-btn').disabled, false);
});

test('ISBNの区切り位置や全角表記で版を変えず、どの1桁の誤りも検出する', async t=>{
    const {window}=app(t);
    await tick();
    for(const [original,expected] of [['4297100339','9784297100339'],['9784297100339','9784297100339'],['080442957X','9780804429573']]) {
        for(let i=0;i<original.length;i++){
            const separated = original.slice(0,i)+'-'+original.slice(i);
            assert.equal(window.isbnKey(separated),expected);
            assert.equal(window.isbnKey(separated.replace(/\d/g, d=>String.fromCharCode(d.charCodeAt(0)+0xfee0))),expected);
            for(const d of '0123456789X'){
                if(d===original[i])continue;
                const changed=original.slice(0,i)+d+original.slice(i+1);
                assert.equal(window.isbnKey(changed),null,changed);
            }
        }
    }
});
