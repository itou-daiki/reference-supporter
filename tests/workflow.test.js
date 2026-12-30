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

function addPracticeBook({input,el}, title, edition='', authors='練習 花子') {
    input('book-authors',authors);
    input('book-year','2022');
    input('book-title',title);
    input('book-publisher','架空学舎');
    input('book-edition',edition);
    el('add-btn').click();
}

test('同じ番号が揃っても、原稿と今の一覧の対応が違えば入れ替わった書誌を示す', async t=>{
    const ui=app(t);
    const {input,el,window}=ui;
    await tick();
    addPracticeBook(ui,'山地の測量');
    addPracticeBook(ui,'地形図の記号');
    addPracticeBook(ui,'方角の調べ方');
    const rows=el('ref-list').children;
    rows[2].querySelector('[data-act=up]').click();
    rows[1].querySelector('[data-act=up]').click();
    input('body-text','北を確かめる[3]。標高を求める[1]（p. 71）。記号を読む［２］（第4節）。');
    assert.match(el('body-result').textContent,/番号.*一致.*原稿.*未照合/);
    const list=window.numberedList().split('\n');
    input('draft-list',list.map((line,i)=>line.replace(/^\[\d+\]/,'['+(i+1)+']')).join('\n'));
    assert.doesNotMatch(el('body-result').textContent,/一致しました/);
    assert.match(el('body-result').textContent,/原稿.*\[1\].*今.*\[3\].*方角の調べ方/);
    assert.match(el('body-trace').textContent,/標高を求める.*71.*山地の測量/);
    assert.match(el('body-trace').children[2].textContent,/標高を求める.*71.*原稿.*方角の調べ方.*今の一覧.*山地の測量/);
    input('draft-list','[1] <img src=x>作品\n[1] もう一つ');
    assert.match(el('body-trace').children[2].textContent,/重複/);
    input('draft-list','[1] <img src=x>作品');
    assert.equal(el('body-trace').querySelector('img'),null);
    assert.match(el('body-trace').children[2].textContent,/<img src=x>作品/);
    input('draft-list',list.reverse().join('\n'));
    assert.match(el('body-result').textContent,/番号と書誌.*一致/);
    input('draft-list',list.join('\n')+'\n'+list[0]);
    assert.match(el('body-result').textContent,/重複/);
    input('draft-list','題名だけ');
    assert.match(el('body-result').textContent,/1行目/);
    input('draft-list',list.join('\n'));
    rows[1].querySelector('[data-act=delete]').click();
    assert.match(el('body-result').textContent,/一覧にない.*\[1\]/);
    assert.match(el('body-result').textContent,/\[1\].*山地の測量/);
    el('clear-body').click();
    assert.equal(el('draft-list').value,'');
    assert.equal(el('body-trace').textContent,'');
});

test('どの順序で並べても連番の各引用から元の資料に戻れる',async t=>{
    const ui=app(t);
    const {window,el,input}=ui;
    await tick();
    const titles=['海岸','砂浜','潮だまり','満潮'];
    titles.forEach(title=>addPracticeBook(ui,title));
    const rows=el('ref-list').children;
    input('body-text',titles.map((title,i)=>title+'['+(i+1)+']').join('。'));
    const orders=new Set();
    // 隣接要素の移動を使い、4件の順列をすべて試す。
    function visit(n) {
        if (n===1) {
            const [body,list]=window.sequentialCopy().split('\n\n参考文献\n');
            const entries=list.split('\n');
            orders.add(list);
            const marks=[...body.matchAll(/([^。]+)\[(\d+)\]/g)];
            assert.deepEqual(marks.map(m=>m[1]),titles);
            for(const [,name,num] of marks) {
                assert.ok(entries[Number(num)-1].includes(', '+name+', '));
            }
            return;
        }
        for(let i=0;i<n;i++) {
            visit(n-1);
            for(let j=1;j<n;j++)rows[j].querySelector('[data-act=up]').click();
        }
    }
    visit(titles.length);
    assert.equal(orders.size,24);
});

test('同年の別版を区別し、同じ資料の複数の引用箇所を本文の順で確認できる',async t=>{
    const ui=app(t);
    const {window,el,input}=ui;
    await tick();
    let copied;
    window.navigator.clipboard={writeText:async text=>{copied=text;}};
    addPracticeBook(ui,'天体の位置','第2版');
    addPracticeBook(ui,'天体の位置','第3版');
    assert.equal(el('ref-count').textContent,'2 件');
    assert.match(window.numberedList(),/第2版.*\n.*第3版/);
    const line=()=>el('ref-list').firstElementChild;
    const locator=()=>line().querySelector('[data-act=locator]');
    locator().value='48';
    line().querySelector('[data-act=cite]').click();
    assert.equal(copied,'[1]（p. 48）');
    const first=copied;
    locator().value='第５節';
    line().querySelector('[data-act=cite]').click();
    assert.equal(copied,'[1]（第５節）');
    const second=copied;
    input('body-text','星の高さ'+first+'。季節の違い'+second+'。別版[2]（pp. 53–54）');
    assert.match(el('body-trace').textContent,/星の高さ.*48.*第2版.*季節の違い.*第５節.*第2版.*53–54.*第3版/);
    assert.doesNotMatch(window.localStorage.getItem('reference-supporter.list.v1'), /第５節|星の高さ|季節の違い/);
    el('reset-btn').click();
    assert.equal(el('book-edition').value,'');
    el('restore-fields').click();
    assert.equal(el('book-edition').value,'第3版');
});

test('重複を統合した後も古い本文番号から統合先を探せる。別版を統合せず、取り消しもできる',async t=>{
    const ui=app(t);
    const {input,el,window}=ui;
    await tick();
    addPracticeBook(ui,'星の地図','初版','観測 一郎');
    addPracticeBook(ui,'星の地図','初版','観測一郎');
    addPracticeBook(ui,'星の地図','第2版','観測一郎');
    const rows=el('ref-list').children;
    const merge=()=>rows[0].querySelector('[data-act=merge]');
    assert.ok(merge());
    assert.equal(rows[2].querySelector('[data-act=merge]'),null);
    input('body-text','空を見上げた[2]（第3節）。');
    window.confirm=()=>false;
    merge().click();
    assert.equal(rows.length,3);
    window.confirm=()=>true;
    merge().click();
    assert.equal(rows.length,2);
    assert.match(el('body-result').textContent,/\[2\].*\[1\].*統合/);
    assert.match(el('body-trace').textContent,/第3節.*統合先.*\[1\].*星の地図/);
    el('undo-removal').click();
    assert.equal(rows.length,3);
    assert.doesNotMatch(el('body-result').textContent,/統合/);
    merge().click();
    window.loadList();
    window.renderList();
    assert.match(el('body-result').textContent,/\[2\].*\[1\].*統合/);
    rows[0].querySelector('[data-act=delete]').click();
    assert.doesNotMatch(el('body-result').textContent,/統合/);
    el('undo-removal').click();
    assert.match(el('body-result').textContent,/統合/);
});

test('番号を詰める場合は本文と一覧を同時に変換し、元の文、引用箇所、固定番号を保つ',async t=>{
    const ui=app(t);
    const {window,el,input}=ui;
    await tick();
    let copied;
    window.navigator.clipboard={writeText:async text=>{copied=text;}};
    for(const title of ['資料A','資料B','資料C','資料D'])addPracticeBook(ui,title);
    const rows=el('ref-list').children;
    rows[1].querySelector('[data-act=delete]').click();
    rows[2].querySelector('[data-act=up]').click();
    rows[1].querySelector('[data-act=up]').click();
    const fixed=window.numberedList();
    const body='　高さ［４］（第１節）。\n順位[1]（p. 27）、変化[3]（表2）、再び[1]。';
    input('body-text',body);
    input('draft-list',fixed);
    assert.equal(el('copy-sequential').hidden,false);
    el('copy-sequential').click();
    assert.equal(copied,'　高さ［１］（第１節）。\n順位[2]（p. 27）、変化[3]（表2）、再び[2]。\n\n参考文献\n[1] 練習 花子(2022), 資料D, 架空学舎\n[2] 練習 花子(2022), 資料A, 架空学舎\n[3] 練習 花子(2022), 資料C, 架空学舎');
    assert.equal(window.numberedList(),fixed);
    assert.equal(el('body-text').value,body);
    input('draft-list',fixed.replace('資料D','資料E'));
    assert.equal(el('copy-sequential').hidden,true);
    input('draft-list','');
    for(const suffix of ['[2]','[1,3]','[1–4]','[4, p.22]']){
        input('body-text',body+suffix);
        assert.equal(el('copy-sequential').hidden,true);
        assert.doesNotMatch(el('body-result').textContent,/一致しました/);
    }
});

test('表記が同一でも異なる識別子なら統合しない。削除を取り消すと元の番号と識別子に戻る',async t=>{
    const {window,el,input}=app(t);
    await tick();
    const book={authors:'例 太郎',title:'練習書',publisher:'練習社',year:'2024'};
    const paper={authors:'例 太郎',title:'練習論文',journal:'練習誌',year:'2024'};
    for(const isbn of ['9784297100339','9784297100346']) {
        window.addCitationToList(window.formatBookCitation(book),'book',book,{isbn});
    }
    for(const doi of ['10.1234/first','10.1234/second']) {
        window.addCitationToList(window.formatPaperCitation(paper),'paper',paper,{doi});
    }
    const list=el('ref-list');
    assert.equal(list.children.length,4);
    assert.equal(list.querySelector('[data-act=merge]'),null);
    input('body-text','書籍[1][2]、論文[3][4]');
    const distinguished=window.numberedList();
    assert.match(distinguished,/ISBN 9784297100339.*\n.*ISBN 9784297100346.*\n.*DOI 10\.1234\/first.*\n.*DOI 10\.1234\/second/);
    input('draft-list',distinguished.replace(/　(?:DOI|ISBN) .*/g,''));
    assert.doesNotMatch(el('body-result').textContent,/一致しました/);
    input('draft-list',distinguished);
    assert.match(el('body-result').textContent,/書誌が一致/);
    list.children[1].querySelector('[data-act=delete]').click();
    el('undo-removal').click();
    assert.equal(list.children.length,4);
    assert.match(list.children[1].textContent,/9784297100346/);
    assert.equal(el('body-trace').querySelectorAll('a')[1].href,'https://doi.org/10.1234/second');
});

test('Web再取得に失敗しても手直しした日付・サイト名を保持し、別ページの後も元のURLまで戻す',async t=>{
    const {el,input,select,window}=app(t);
    await tick();select('website');
    const url='https://example.org/lake';
    for(const [k,v] of Object.entries({title:'湿原',url,site:'水辺の会',date:'2025.03.08',query:url}))input('web-'+k,v);
    el('web-fetch-btn').click();await tick();
    assert.equal(el('web-site').value,'水辺の会');
    assert.equal(el('web-date').value,'2025.03.08');
    window.fetch=async()=>new Response('<!doctype html><html lang="ja"><head><meta charset="UTF-8"><title>候補の名前 | 例示館</title></head><body>例</body></html>');
    el('web-fetch-btn').click();await tick();
    assert.equal(el('web-title').value,'湿原');
    assert.match(el('web-notice').textContent,/候補の名前/);
    input('web-query',url+'/next');el('web-fetch-btn').click();await tick();
    window.confirm=()=>true;
    el('restore-fields').click();
    assert.equal(el('web-query').value,url);
    assert.equal(el('web-date').value,'2025.03.08');
    assert.equal(el('web-title').value,'湿原');
});

test('一括取得中の追記を消さず、複数DOIを含む行は先頭だけを登録しない',async t=>{
    const {el,input,window}=app(t);await tick();
    let finish;
    window.fetchHtmlViaProxy=()=>new Promise(resolve=>{finish=resolve;});
    input('bulk-input','https://example.org/a');
    el('bulk-run-btn').click();
    const draft='https://example.org/a\nhttps://example.org/b\n未分類';
    input('bulk-input',draft);
    finish('<html><head><title>速報 | 例示館</title></head><body>速報</body></html>');await tick();
    assert.equal(el('bulk-input').value,draft);
    assert.match(el('bulk-notice').textContent,/編集/);
    await assert.rejects(window.resolveLineToCitation('10.5555/abc 10.5555/def'),/1行|複数/);
    assert.equal(window.findDoi('（https://doi.org/10.5555%2FTrial(3)）。'),'10.5555/Trial(3)');
});

test('取得した本を別作品に書き換えたとき、前のISBNで訂正や重複判定をしない',async t=>{
    const {window,input,el}=app(t);await tick();
    window.HTMLElement.prototype.scrollIntoView=()=>{};
    await window.selectBook({authors:['例 一郎'],publisher:'試験社',title:'波',year:'2020',isbn:'9784297100339',source:'試験'});
    el('add-btn').click();input('book-title','音');
    assert.equal(el('replace-entry').hidden,true);
    assert.doesNotMatch(el('output-review').textContent,/9784297100339/);
    el('add-btn').click();
    assert.equal(el('ref-count').textContent,'2 件');
    assert.doesNotMatch(el('ref-list').lastElementChild.textContent,/9784297100339/);
    input('book-isbn','9784297100346');
    assert.match(el('output-review').textContent,/9784297100346/);
});

test('著者年のラベル、一覧と引用箇所は並べ替え・削除・再読込後も対応し、旧表記の原稿を検出する',async t=>{
    const ui=app(t);const {window,input,el}=ui;await tick();
    let copied;window.navigator.clipboard={writeText:async s=>{copied=s;}};
    addPracticeBook(ui,'山と雲','改訂版','練習会・Lane C.');
    addPracticeBook(ui,'雲の形','','練習会・Lane C.');
    const style=el('citation-style');
    style.value='author';style.dispatchEvent(new window.Event('change'));
    const rows=el('ref-list').children;
    rows[1].querySelector('[data-act=up]').click();
    const list=()=>{el('copy-numbered').click();return copied;};
    const draft=list();
    assert.match(draft,/2022b）.*雲の形, 架空学舎\n.*2022a）.*山と雲.*改訂版/);
    const cite=(i,spot)=>{rows[i].querySelector('[data-act=locator]').value=spot;rows[i].querySelector('[data-act=cite]').click();return copied;};
    const body='上昇'+cite(1,'9')+'。凝結'+cite(0,'表4');
    assert.match(body,/2022a）.p\. 9.*2022b）.表4/);
    input('body-text',body);input('draft-list',draft);
    assert.match(el('body-result').textContent,/書誌が一致/);
    input('body-text',body.replace('2022a','2022'));
    assert.doesNotMatch(el('body-result').textContent,/一致しました/);
    rows[1].querySelector('[data-act=delete]').click();window.loadList();window.renderList();
    assert.match(list(),/2022b）.*雲の形/);
});

test('複数行の貼り付けは既存の取込欄に追記し、単独の検索にまとめて送らない',async t=>{
    const {window,el,input,select}=app(t);await tick();
    select('paper');
    input('bulk-input','9784297100339');
    const paste=new window.Event('paste',{bubbles:true,cancelable:true});
    Object.defineProperty(paste,'clipboardData',{value:{getData:()=> '10.5555/a\n10.5555/b\n未分類'}});
    el('paper-query').dispatchEvent(paste);
    assert.ok(paste.defaultPrevented);
    assert.equal(el('bulk-input').value,'9784297100339\n10.5555/a\n10.5555/b\n未分類');
    assert.equal(el('bulk-body').hidden,false);
    assert.equal(el('ref-count').textContent,'0 件');
});

test('出典だけが変わっても番号方式で古いDOIを見逃さない。項目修正を取り消せる',async t=>{
    const {window,el,input,select}=app(t);await tick();
    select('paper');
    for (const [k,v] of Object.entries({authors:'実習室・Ray A.',title:'仮の論文',journal:'練習誌',year:'2025',doi:'10.5555/old'}))input('paper-'+k,v);
    el('add-btn').click();
    input('body-text','樹木[1]（図2）');input('draft-list',window.numberedList());
    const row=()=>el('ref-list').firstElementChild;
    row().querySelector('[data-act=edit]').click();
    input('paper-doi','https://doi.org/10.5555%2Fnew?utm_source=test');
    window.confirm=()=>true;el('replace-entry').click();
    assert.match(window.numberedList(),/DOI 10.5555\/new$/);
    assert.match(el('body-result').textContent,/原稿 .*old\n今の一覧 .*new/);
    row().querySelector('[data-act=undo-edit]').click();
    assert.match(el('body-result').textContent,/書誌が一致/);
    assert.match(row().querySelector('summary').textContent,/old/);
});

test('URLのホスト・既定ポートは正規化し、資料を選ぶクエリや節は捨てない',async t=>{
    const {window,input,el,select}=app(t);await tick();select('website');
    input('web-title','特集');input('web-site','資料館');
    for(const suffix of ['EXAMPLE.org:443/a?part=2','example.org/a?part=2','example.org/a?part=3','example.org/a?part=3#chapter']) {
        input('web-url','https://'+suffix);el('add-btn').click();
    }
    assert.equal(el('ref-count').textContent,'3 件');
    assert.equal(el('ref-list').querySelector('[data-act=merge]'),null);
    assert.match(window.numberedList(),/part=3#chapter/);
    input('web-published','2023.02.29');
    assert.equal(el('add-btn').disabled,true);
});

test('枝番を使った作品を除いて別作品を加えても、消した作品の枝番を引き継がない',async t=>{
    const ui=app(t);const {window,input,el}=ui;await tick();
    addPracticeBook(ui,'河口');addPracticeBook(ui,'中流');
    const style=el('citation-style');
    style.value='author';style.dispatchEvent(new window.Event('change'));
    const old=window.numberedList();
    el('ref-list').lastElementChild.querySelector('[data-act=delete]').click();
    addPracticeBook(ui,'上流');
    assert.match(window.numberedList(),/2022a）.*河口.*\n.*2022c）.*上流/);
    input('body-text','海に近い（練習 花子，2022a）。川幅（練習 花子，2022b）。');
    input('draft-list',old);
    assert.match(el('body-result').textContent,/一覧にない著者・年.*2022b/);
    assert.ok(el('copy-other-style').hidden);
});

test('年度だけ記されたWeb資料と正しい英字入りDOIを受け付ける。共有キーは一括取込に渡さない',async t=>{
    const {window}=app(t);await tick();
    assert.equal(window.validationError({published:'2020'}),'');
    assert.equal(window.validationError({doi:'doi: 10.5555/forest(study)'}),'');
    assert.equal(window.publicAddress('https://example.org/page?keyword=book'),true);
    assert.equal(window.publicAddress('https://example.org/doc#access_token=sample'),false);
    await assert.rejects(window.resolveLineToCitation('https://example.org/share?key=sample'),/公開URL/);
});

test('版の訂正と取り消しは、同じ文献の入力・コピーにも反映し、別の下書きは守る', async t => {
    const ui = app(t);
    const { window, input, el } = ui;
    await tick();
    window.confirm = () => true;
    let copied;
    window.navigator.clipboard = { writeText: async text => { copied = text; } };
    addPracticeBook(ui, '月の観察', '第2版');
    const press = act => el('ref-list').querySelector('[data-act='+act+']').click();
    press('edit');
    input('book-edition','第3版');
    el('replace-entry').click();
    el('copy-btn').click();
    assert.match(copied,/第3版/);
    assert.equal(copied,el('ref-list').querySelector('.ref-text').textContent);
    press('undo-edit');
    assert.equal(el('book-edition').value,'第2版');
    input('book-title','未登録の別作品');
    press('edit');
    input('book-edition','初版');
    el('replace-entry').click();
    assert.equal(el('book-title').value,'未登録の別作品');
    assert.equal(el('book-edition').value,'第2版');
    assert.match(window.numberedList(),/初版/);
});

test('書誌の形式エラーは該当欄に表示し、訂正と資料切替に追随する', async t => {
    const { el,input,select } = app(t);
    await tick();
    input('book-year','2O12');
    assert.equal(el('book-year').getAttribute('aria-invalid'),'true');
    assert.match(el(el('book-year').getAttribute('aria-errormessage')).textContent,/西暦/);
    select('website');
    input('web-date','2025.02.29');
    assert.equal(el('web-date').getAttribute('aria-invalid'),'true');
    input('web-date','2024.02.29');
    assert.notEqual(el('web-date').getAttribute('aria-invalid'),'true');
    select('book');
    assert.equal(el('book-year').getAttribute('aria-invalid'),'true');
    input('book-year','2012');
    assert.notEqual(el('book-year').getAttribute('aria-invalid'),'true');
});

test('引用箇所を含む本文用の表示はコピーと一致し、例示を文献に混ぜない', async t => {
    const ui = app(t);
    const {window,el,select} = ui;
    await tick();
    const bookExample = el('ref-empty').textContent;
    select('paper');
    assert.notEqual(el('ref-empty').textContent,bookExample);
    assert.equal(window.numberedList(),'');
    select('book');
    let copied;
    window.navigator.clipboard = {writeText: async text => {copied = text;}};
    addPracticeBook(ui,'新しい資料');
    const first = selector => el('ref-list').querySelector(selector);
    const locator=first('[data-act=locator]');
    locator.value='１２–１４';
    locator.dispatchEvent(new window.Event('input'));
    for (const style of ['number','author']) {
        el('citation-style').value=style;
        el('citation-style').dispatchEvent(new window.Event('change'));
        first('[data-act=cite]').click();
        assert.match(copied,/pp. 12–14/);
        assert.equal(first('.marker').textContent,copied);
        assert.doesNotMatch(window.numberedList(),/12–14/);
    }
});

test('引用箇所のEnterで本文用にコピーし、変換確定とキーの長押しではコピーしない', async t => {
    const ui = app(t);
    const {window,el} = ui;
    await tick();
    const copies = [];
    window.navigator.clipboard = {writeText:async text=>{copies.push(text);}};
    addPracticeBook(ui,'光の記録');
    const input = el('ref-list').querySelector('[data-act=locator]');
    input.value = '第2節';
    const press = options=>input.dispatchEvent(new window.KeyboardEvent('keydown',{
        key:'Enter',bubbles:true,cancelable:true,...options
    }));
    press({isComposing:true});
    press({repeat:true});
    assert.deepEqual(copies,[]);
    press({});
    assert.deepEqual(copies,['[1]（第2節）']);
});

test('全文の再貼付で同じ本の2か所と同著者の別作品を保ち、形式を往復しても一覧は1つ',async t=>{
    const ui=app(t);const {window,input,el}=ui;await tick();
    let copied;window.navigator.clipboard={writeText:async text=>{copied=text;}};
    addPracticeBook(ui,'音の反射','初版','音響部');
    addPracticeBook(ui,'音の強さ','','音響部');
    const body='　壁の材質[1]（p. 8）。\n距離[1]（p. 36）。強さ[2]（図5）。\n';
    const original=body+'\n\n参考文献\n'+window.numberedList();
    input('body-text',original);
    assert.equal(el('body-trace').querySelectorAll(':scope > div').length,3);
    assert.match(el('body-result').textContent,/書誌が一致/);
    el('copy-other-style').click();
    assert.match(copied,/2022a）.*p\. 36.*2022b）.*図5/);
    el('citation-style').value='author';
    el('citation-style').dispatchEvent(new window.Event('change'));
    input('body-text',copied);
    assert.match(el('body-result').textContent,/書誌が一致/);
    el('copy-other-style').click();
    assert.equal(copied,original);
});

test('全文の旧版・二重貼付・後書きは上書きや切り捨てをせず、訂正後のみ連番でコピー',async t=>{
    const ui=app(t);const {window,input,el}=ui;await tick();
    let copied;window.navigator.clipboard={writeText:async text=>{copied=text;}};
    addPracticeBook(ui,'砂の色','第2版');
    addPracticeBook(ui,'砂の粒径');
    el('ref-list').lastElementChild.querySelector('[data-act=up]').click();
    const body='色[1]（p. 5）。粒径［２］（表1）。';
    const list=window.numberedList();
    const original=body+'\n\n参考文献\n'+list;
    const stale=original.replace('第2版','初版');
    input('body-text',stale);
    assert.match(el('body-result').textContent,/初版[\s\S]*第2版/);
    assert.match(el('body-trace').textContent,/p\. 5.*初版.*第2版/);
    for (const id of ['copy-sequential','copy-other-style']) {
        assert.ok(el(id).hidden);
        el(id).click();
        assert.equal(copied,undefined);
    }
    input('draft-list',list);
    assert.match(el('body-result').textContent,/両方/);
    assert.equal(el('body-trace').textContent,'');
    assert.ok(el('split-draft').hidden);
    el('split-draft').click();
    assert.equal(el('body-text').value,stale);
    assert.equal(el('draft-list').value,list);
    input('draft-list','');
    for (const gap of ['\n','\n\n']) {
        input('body-text',stale.replace('\n\n参考文献\n',gap));
        assert.ok(el('copy-other-style').hidden);
        assert.match(el('body-result').textContent,/初版[\s\S]*第2版/);
    }
    input('body-text',original+'\n補足はここに残す。');
    assert.ok(el('copy-other-style').hidden);
    assert.ok(el('copy-sequential').hidden);
    input('body-text',original);
    el('copy-sequential').click();
    assert.equal(copied,'色[2]（p. 5）。粒径［１］（表1）。\n\n参考文献\n'+list.replace('[2]','[1]').replace('\n[1]','\n[2]'));
    el('split-draft').click();
    assert.equal(el('body-text').value,body);
    assert.equal(el('draft-list').value,list);
});

test('一覧だけの貼り違いは本文に数えず移動できる。行頭に番号がある文と見出しの言及は残す',async t=>{
    const ui=app(t);const {window,input,el}=ui;await tick();
    addPracticeBook(ui,'色見本','改訂版');
    const list=window.numberedList();
    input('body-text',list);
    assert.equal(el('body-trace').textContent,'');
    assert.ok(el('copy-other-style').hidden);
    assert.ok(!el('split-draft').hidden);
    el('split-draft').click();
    assert.equal(el('body-text').value,'');
    assert.equal(el('draft-list').value,list);
    assert.equal(window.document.activeElement,el('body-text'));
    input('body-text','[1]（p. 21）の参考文献をたどった。');
    assert.match(el('body-result').textContent,/書誌が一致/);
    el('clear-body').click();
    assert.ok(el('split-draft').hidden);
    input('body-text','[1] によると、色の見え方は変わる。');
    assert.match(el('body-result').textContent,/一覧は未照合/);
    input('draft-list','参考文献\n'+list);
    assert.match(el('body-result').textContent,/書誌が一致/);
    el('clear-body').click();
    el('citation-style').value='author';
    el('citation-style').dispatchEvent(new window.Event('change'));
    const authorList=window.numberedList();
    input('body-text',authorList);
    assert.ok(!el('split-draft').hidden);
    input('body-text',authorList.split('）')[0]+'） Under different lighting, colors change.');
    assert.match(el('body-result').textContent,/一覧は未照合/);
});
