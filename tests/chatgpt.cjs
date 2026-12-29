// Run with a local HTTP server and Playwright. All ChatGPT navigations are intercepted.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const base = process.env.LESSON_URL || 'http://127.0.0.1:19103/';
let browser;
before(async()=>{ browser = await (process.env.ENGINE === 'webkit' ? webkit : chromium).launch(); });
after(async()=>{ await browser.close(); });
async function setup(t, source='book', width=390) {
    const c = await browser.newContext({viewport:{width,height:810},serviceWorkers:'block'});
    const calls=[], errors=[];
    await c.route('**/*', r=>{
        const u = new URL(r.request().url());
        if (u.origin === new URL(base).origin) return r.continue();
        if (u.origin === 'https://chatgpt.com') {
            calls.push(u);
            return r.fulfill({contentType:'text/html',body:'<title>Mock</title>'});
        }
        return r.abort();
    });
    const p = await c.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror',err=>errors.push(err.message));
    t.after(async()=>{ await c.close(); assert.deepEqual(errors,[]); });
    await p.goto(base);
    if(source!=='book')await p.click('[data-source="'+source+'"]');
    assert.equal(await p.locator('.ask-ai:visible').count(),1);
    return {p,c,calls};
}
async function handoff(p,c,calls) {
    await p.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.lastCopy=text;}}}));
    await p.click('.ask-ai:visible');
    assert.equal(calls.length,0);
    const prompt = await p.inputValue('#ai-prompt');
    const popup = c.waitForEvent('page',{timeout:5000});
    await p.click('#ai-open');
    const tab=await popup;
    await tab.waitForLoadState();
    assert.equal(await tab.evaluate(()=>!!window.opener),false);
    assert.equal(calls.length,1);
    assert.equal(calls[0].href,'https://chatgpt.com/');
    assert.equal(await p.evaluate(()=>window.lastCopy),prompt);
    await tab.close();
    return prompt;
}
const book={type:'book',authors:'架空 太郎',title:'雨と水',publisher:'練習出版',year:'2021',evidence:'https://example.org/book'};
test('検索欄の１件だけ渡す。回答全体から書誌を確認し、手動で追加できる',async t=>{
    const {p,c,calls}=await setup(t);
    await p.fill('#book-query','雨と水 & 空 #2');
    await p.fill('#book-authors','前の著者');
    const q=await handoff(p,c,calls);
    assert.match(q,/雨と水 & 空 #2/);assert.doesNotMatch(q,/前の著者/);
    assert.match(q,/出版社/);
    await p.fill('#ai-reply','書誌の候補です\n```json\n'+JSON.stringify(book)+'\n```\n出典は出版社です');
    assert.match(await p.innerText('#ai-result'),/雨と水/);
    assert.ok(await p.isDisabled('#ai-apply'));
    await p.check('#ai-checked');
    await p.click('#ai-apply');
    assert.equal(await p.inputValue('#book-authors'),book.authors);
    assert.equal(await p.innerText('#citation-preview'),'架空 太郎(2021), 雨と水, 練習出版');
    assert.equal(await p.locator('#ref-list li').count(),0);
    await p.click('#add-btn');
    assert.equal(await p.locator('#ref-list li').count(),1);
    await p.click('#ai-list');
    assert.match(await p.inputValue('#ai-prompt'),/重複/);
    assert.match(await p.inputValue('#ai-prompt'),/練習出版/);
    assert.ok(!await p.isVisible('#ai-reply'));
    assert.equal(calls.length,1);
});
test('論文のDOI、年月、巻号、ページを取り込み、別の種類や不完全な回答は反映しない',async t=>{
    const {p,c,calls}=await setup(t,'paper',1280);
    await p.fill('#paper-query','10.1234/test');
    const q=await handoff(p,c,calls);
    assert.match(q,/10\.1234\/test/);
    const paper={type:'paper',authors:['甲','乙'],title:'雲',journal:'架空誌',volume:3,issue:2,pages:'22–38',year:2020,evidence:'https://doi.org/10.1234/test'};
    for(const value of [book,{...paper,year:'未確認'},{...paper,title:''},[paper],{...paper,evidence:'javascript:alert(1)'}]){
        await p.fill('#ai-reply',JSON.stringify(value));
        assert.ok(await p.isDisabled('#ai-apply'));
        assert.ok(!await p.isVisible('#ai-checked'));
    }
    await p.fill('#ai-reply',JSON.stringify(paper));
    await p.check('#ai-checked');
    await p.fill('#ai-reply','回答に候補がありません');
    assert.ok(await p.isDisabled('#ai-apply'));
    await p.fill('#ai-reply',JSON.stringify(paper));
    await p.check('#ai-checked');await p.click('#ai-apply');
    assert.equal(await p.innerText('#citation-preview'),'甲・乙：雲, 架空誌, 3(2), pp.22-38 (2020)');
});
test('Webは取得失敗から利用でき、アドレスと本人が入力した閲覧日を保持する',async t=>{
    const {p,c,calls}=await setup(t,'website',320);
    const url='https://example.org/page?ref=42';
    await p.fill('#web-query',url);
    await p.click('#web-fetch-btn');await p.waitForSelector('#web-notice:not(.is-loading):visible');
    await p.fill('#web-date','2026.05.07');
    const prompt=await handoff(p,c,calls);
    assert.match(prompt,/example\.org/);
    const item={type:'website',title:'雨量',site:'架空研究所',date:'2000.01.01',url,evidence:url};
    await p.fill('#ai-reply',JSON.stringify({...item,url:'https://example.com/other'}));
    assert.ok(!await p.isVisible('#ai-checked'));
    await p.fill('#ai-reply',JSON.stringify(item));await p.check('#ai-checked');
    assert.ok(await p.evaluate(()=>document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth));
    await p.click('#ai-apply');
    assert.equal(await p.inputValue('#web-date'),'2026.05.07');
    assert.equal(await p.inputValue('#web-url'),url);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
});
test('空欄、メールアドレス、共有用トークンやローカルURLを渡さない',async t=>{
    const {p,calls}=await setup(t);
    await p.click('.ask-ai:visible');
    for(const text of ['','student@example.org','https://abc:123@example.org/','https://example.org/?token=private','http://127.0.0.1/']){
        await p.fill('#ai-source',text);
        assert.ok(await p.isDisabled('#ai-open'));
        assert.equal(await p.inputValue('#ai-prompt'),'');
    }
    assert.equal(calls.length,0);
    await p.keyboard.press('Escape');
    assert.ok(!await p.isVisible('#ai-dialog'));
});
test('ポップアップとコピーが制限されても依頼文を手で選択できる。長文はURLに入れない',async t=>{
    const {p,calls}=await setup(t);
    await p.evaluate(()=>{window.open=()=>null;Object.defineProperty(navigator,'clipboard',{value:undefined}); document.execCommand=()=>false;});
    await p.fill('#book-title','空');await p.click('.ask-ai:visible');
    await p.click('#ai-open');
    assert.match(await p.innerText('#ai-status'),/コピー/);
    await p.click('#ai-copy');
    assert.ok(await p.isVisible('#ai-prompt'));
    assert.equal(await p.evaluate(()=>window.getSelection().toString()||document.querySelector('#ai-prompt').value.slice(0,document.querySelector('#ai-prompt').selectionEnd)),await p.inputValue('#ai-prompt'));
    await p.fill('#ai-source','水'.repeat(9000));
    assert.match(await p.innerText('#ai-open'),/コピー/);
    await p.click('#ai-open');assert.equal(calls.length,0);
});
test('別の資料に変えたら前の候補と照合済みの印が消える',async t=>{
    const {p}=await setup(t);
    await p.fill('#book-query','水');await p.click('.ask-ai:visible');
    await p.fill('#ai-reply',JSON.stringify(book));await p.check('#ai-checked');
    await p.fill('#ai-source','別の本');
    assert.equal(await p.inputValue('#ai-reply'),'');
    assert.ok(await p.isDisabled('#ai-apply'));
    await p.keyboard.press('Escape');
    await p.click('[data-source=paper]');await p.click('.ask-ai:visible');
    assert.equal(await p.inputValue('#ai-source'),'');
});

test('違うDOIの出典や別のISBNは照合できない。回答取り込み前の内容へ戻せる',async t=>{
    const {p}=await setup(t,'paper');
    await p.fill('#paper-query','10.1234/test');
    await p.click('.ask-ai:visible');
    await p.fill('#ai-reply',JSON.stringify({type:'paper',authors:'架空',title:'雨',journal:'練習',year:2020,evidence:'https://doi.org/10.1234/other'}));
    assert.match(await p.innerText('#ai-result'),/DOI/);
    await p.click('#ai-close');await p.click('[data-source=book]');
    await p.fill('#book-query','9784297100339');await p.fill('#book-title','元の書名');
    await p.click('.ask-ai:visible');
    await p.fill('#ai-reply',JSON.stringify({...book,isbn:'9780000000002'}));
    assert.match(await p.innerText('#ai-result'),/ISBN/);
    await p.fill('#ai-reply',JSON.stringify({...book,isbn:'978-4-297-10033-9'}));
    await p.check('#ai-checked');await p.click('#ai-apply');
    assert.match(await p.innerText('#restore-fields'),/反映前/);
    p.once('dialog',dialog=>dialog.accept());
    await p.click('#restore-fields');
    assert.equal(await p.inputValue('#book-title'),'元の書名');
    assert.equal(await p.inputValue('#book-authors'),'');
    assert.ok(!await p.isVisible('#book-notice'));
});
test('入力の間違いで閲覧日欄に入った非公開情報を依頼文に含めない',async t=>{
    const {p}=await setup(t,'website');
    await p.fill('#web-query','https://example.org/');
    await p.fill('#web-date','private@example.org');
    await p.click('.ask-ai:visible');
    assert.doesNotMatch(await p.inputValue('#ai-prompt'),/private@example/);
});
test('長いリストはURLに入れずコピーする。AIに渡す範囲を絞っても元のリストは変わらない',async t=>{
    const {p,c,calls}=await setup(t);
    await p.evaluate(()=>{
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.lastCopy=text;}}});
        addCitationToList('除外する文献','book');
        addCitationToList('引用文献の例'.repeat(1000),'book');
    });
    await p.click('#ai-list');await p.fill('#ai-source','引用文献の例'.repeat(1000));
    const next=c.waitForEvent('page',{timeout:5000});
    await p.click('#ai-open');const tab=await next;await tab.waitForLoadState();
    assert.equal(calls[0].href,'https://chatgpt.com/');
    assert.equal(await p.evaluate(()=>window.lastCopy),await p.inputValue('#ai-prompt'));
    await p.click('#ai-close');
    assert.equal(await p.locator('#ref-list li').count(),2);
    assert.match(await p.innerText('#ref-list'),/除外する文献/);
});

test('論文名だけで相談しても回答と出典のDOIが異なれば反映できない',async t=>{
    const {p}=await setup(t,'paper');
    await p.fill('#paper-title','水路の観察');
    await p.fill('#paper-pages','12-19');
    await p.click('.ask-ai:visible');
    const paper={type:'paper',authors:'架空研究班',title:'水路の観察',journal:'架空通信',year:2025,
        doi:'10.1234/abc',evidence:'https://doi.org/10.1234/other'};
    await p.fill('#ai-reply',JSON.stringify(paper));
    assert.match(await p.innerText('#ai-result'),/DOI/);
    assert.ok(!await p.isVisible('#ai-checked'));
    await p.fill('#ai-reply',JSON.stringify({...paper,evidence:'https://doi.org/10.1234/ABC'}));
    assert.ok(await p.isVisible('#ai-checked'));
    assert.match(await p.innerText('#ai-changes'),/12-19/);
    assert.match(await p.innerText('#ai-changes'),/空欄になります/);
    await p.check('#ai-checked');
    await p.fill('#ai-reply','');
    assert.ok(await p.isDisabled('#ai-apply'));
    assert.equal(await p.innerText('#ai-changes'),'');
    assert.equal(await p.inputValue('#paper-pages'),'12-19');
});

test('本人が依頼文を読んでからコピーし、未確認の共著者や実在を否定する回答は反映できない', async t=>{
    const {p,c,calls}=await setup(t,'paper',390);
    await p.fill('#paper-query','10.1234/one');
    await p.click('.ask-ai:visible');
    assert.ok(await p.isVisible('#ai-prompt'));
    assert.match(await p.inputValue('#ai-prompt'),/未確認/);
    assert.equal(calls.length,0);
    const data={type:'paper',authors:['甲','乙'],journal:'練習誌',title:'雨',year:'2025',doi:'10.1234/one',evidence:'https://doi.org/10.1234/one'};
    for(const reply of [JSON.stringify({...data,authors:['甲','未確認']}),JSON.stringify({...data,verified:false}),
        JSON.stringify({...data,doi:'不正な形式'}),JSON.stringify({...data,unverified:['title']}),
        'この文献は架空です。\n'+JSON.stringify(data)]){
        await p.fill('#ai-reply',reply);
        assert.ok(await p.isDisabled('#ai-apply'));
        assert.ok(!await p.isVisible('#ai-checked'),reply);
    }
    await p.fill('#ai-reply',JSON.stringify(data));
    assert.match(await p.innerText('#ai-result'),/未確認.*巻・号・ページ/);
    await p.check('#ai-checked');
    await p.click('#ai-apply');
    await p.click('#add-btn');
    assert.match(await p.innerText('#ref-list'),/10.1234\/one/);
    assert.equal(calls.length,0);
});
