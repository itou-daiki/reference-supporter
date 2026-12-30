// 実サービスへの接続なし。検索の失敗と、内容の違う2候補を固定する。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const base = process.env.LESSON_URL || 'http://127.0.0.1:19103/';
const engine = process.env.ENGINE || 'chromium';
const output = process.env.SCREEN_DIR;
let browser;
before(async()=>{browser=await ({chromium,webkit})[engine].launch({timeout:90000});});
after(async()=>{await browser?.close();});

for (const width of [1280,390,320]) {
    test(engine+' '+width+'px　検索から修正、別書式の原稿と発表用の出典、再開まで',async t=>{
        const page=await browser.newPage({viewport:{width,height:880},serviceWorkers:'block'});
        const errors=[];
        t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
        page.setDefaultTimeout(45000);
        page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',r=>{
            const u=new URL(r.request().url());
            if (u.origin===new URL(base).origin) return r.continue();
            if (u.hostname==='www.googleapis.com') {
                const book=(title,isbn)=>({volumeInfo:{title,publisher:'練習書房',authors:['森の研究班'],
                    publishedDate:'2021',industryIdentifiers:[{type:'ISBN_13',identifier:isbn}]}});
                return r.fulfill({json:{items:[book('観察図譜','9784297100339'),book('観察図譜','9784297100346')]},
                    headers:{'Access-Control-Allow-Origin':'*'}});
            }
            if (u.hostname==='chatgpt.com') errors.push('unexpected navigation');
            return r.abort();
        });
        await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
            writeText:async text=>{window.copied=text;}}}));
        const fill=(name,text)=>page.fill('#'+name,text);
        const press=selector=>page.press(selector,'Enter');
        const copied=async selector=>{await press(selector);return page.evaluate(()=>window.copied);};
        const at=i=>'#ref-list li:nth-child('+i+') ';
        const inspect=async name=>{
            for(const selector of ['html','#ref-list','#body-check','dialog[open]']) {
                const block=page.locator(selector);
                if (await block.isVisible()) assert.ok(await block.evaluate(e=>e.scrollWidth<=e.clientWidth+1),selector);
            }
            if (output) await page.screenshot({path:output+'/'+engine+'-'+width+'-'+name+'.png',fullPage:true,timeout:60000});
        };
        await page.goto(base);
        await fill('book-query','観察図譜');
        await press('#book-query');
        await page.waitForSelector('#book-results li:nth-child(2)');
        await press('#book-results li:nth-child(2)');
        assert.equal(await page.getAttribute('#book-results li:nth-child(2)','aria-pressed'),'true');
        assert.equal(await page.getAttribute('#book-results li:first-child','aria-pressed'),'false');
        assert.equal(await page.inputValue('#book-isbn'),'9784297100346');
        await fill('book-edition','第3版');
        assert.equal(await page.locator('#book-results [aria-pressed=true]').count(),0);
        assert.equal(await page.inputValue('#book-isbn'),'9784297100346');
        await press('#add-btn');
        await press('#book-results li:first-child');
        await fill('book-edition','初版');
        await press('#add-btn');
        await press('[data-source=website]');
        const url='https://example.org/forest?area=1';
        await fill('web-query',url);await press('#web-query');
        await page.waitForSelector('#web-notice:not(.is-loading):visible');
        await fill('web-title','森林の季節');await fill('web-site','練習館');
        await fill('web-date','2025.01.14');await press('#add-btn');
        await press('[data-source=paper]');
        for (const [k,v] of Object.entries({authors:'調査班・May J.',title:'樹木の葉',journal:'練習誌',
            year:'2022',volume:'2',issue:'1',pages:'81-95',doi:'https://doi.org/10.5555%2Fleaf'})) await fill('paper-'+k,v);
        await press('#add-btn');
        await fill('paper-doi','10.5555/LEAF');await press('#add-btn');
        assert.equal(await page.innerText('#ref-count'),'4 件');
        await page.reload();
        await press(at(4)+'summary');await page.check(at(4)+'input[type=checkbox]');
        await press(at(4)+'[data-act=edit]');
        assert.equal(await page.inputValue('#paper-pages'),'81-95');
        await fill('paper-pages','81-99');
        await press('#cancel-edit');
        assert.match(await page.innerText(at(4)+'.ref-text'),/81-95/);
        await press(at(4)+'[data-act=edit]');
        await fill('paper-pages','81-98');await fill('paper-doi','10.5555/leaf-corrected');
        page.once('dialog',d=>d.accept());await press('#replace-entry');
        assert.match(await page.innerText(at(4)+'summary'),/未照合.*leaf-corrected/);
        assert.match(await page.innerText(at(4)+'.ref-text'),/81-98/);
        await press(at(4)+'[data-act=undo-edit]');
        assert.match(await page.innerText(at(4)+'summary'),/leaf$/);
        await press(at(4)+'[data-act=edit]');await fill('paper-doi','10.5555/leaf-new');
        page.once('dialog',d=>d.accept());await press('#replace-entry');
        await page.fill(at(4)+'[data-act=locator]','89');
        const marker=await copied(at(4)+'[data-act=cite]');
        assert.equal(marker,'[4]（p. 89）');
        assert.match(await copied(at(4)+'[data-act=slide]'),/出典 \[4\].*89.*樹木の葉.*leaf-new/);
        const numbered=await copied('#copy-numbered');
        const body='分布[1]（図3）。旧版[2]。季節[3]。葉の断面'+marker+'。';
        await press('#body-check summary');await fill('body-text',body);await fill('draft-list',numbered);
        assert.equal((await page.innerText('#body-trace')).split('10.5555/leaf-new').length,2);
        const combined=await copied('#copy-other-style');
        const [authorBody,authorList]=combined.split('\n\n参考文献\n');
        assert.match(authorBody,/2021a）.*図3.*2021b）.*「森林の季節」，年不明.*2022）.*89/);
        assert.match(authorList,/2021a）.*第3版.*0346\n.*2021b）.*初版.*0339/);
        assert.match(authorList,/leaf-new/);
        await page.selectOption('#citation-style','author');
        assert.doesNotMatch(await page.innerText('#body-result'),/一致しました/);
        await press('#clear-body');
        await fill('body-text',combined);
        assert.equal(await page.locator('#body-trace > div').count(),4);
        assert.match(await page.innerText('#body-result'),/書誌が一致/);
        assert.equal(await copied('#copy-other-style'),body+'\n\n参考文献\n'+numbered);
        await press('#split-draft');
        assert.equal(await page.inputValue('#body-text'),authorBody);
        assert.equal(await page.inputValue('#draft-list'),authorList);
        assert.match(await page.innerText('#body-result'),/書誌が一致/);
        assert.equal(await copied('#copy-numbered'),authorList);
        assert.equal(await copied('#copy-other-style'),body+'\n\n参考文献\n'+numbered);
        assert.match(await copied(at(4)+'[data-act=slide]'),/調査班・May J.，2022.*89.*leaf-new/);
        await inspect('author');
        const saved=page.waitForEvent('download');await page.click('#download-btn');
        assert.equal(fs.readFileSync(await (await saved).path(),'utf8'),'\ufeff'+authorList+'\n');
        await press('#ai-list');
        assert.doesNotMatch(await page.inputValue('#ai-prompt'),/森林の季節|葉の断面|leaf-new|0339/);
        await page.check('#ai-selection label:nth-child(4) input');
        await page.uncheck('#ai-selection label:first-child input');
        assert.match(await page.inputValue('#ai-prompt'),/leaf-new/);
        assert.doesNotMatch(await page.inputValue('#ai-prompt'),/観察図譜|葉の断面|p\. 89/);
        await inspect('selection');
        await fill('ai-source','https://example.org/a?owner=fake%40example.org');
        assert.equal(await page.inputValue('#ai-prompt'),'');
        assert.ok(await page.isDisabled('#ai-open'));
        await page.keyboard.press('Escape');
        await page.reload();
        assert.equal(await page.inputValue('#citation-style'),'author');
        assert.equal(await copied('#copy-numbered'),authorList);
        assert.equal(await page.inputValue('#body-text'),'');
        await page.selectOption('#citation-style','number');
        await press('#body-check summary');
        await fill('body-text',numbered);
        assert.ok(await page.isHidden('#copy-other-style'));
        await press('#split-draft');
        assert.equal(await page.inputValue('#draft-list'),numbered);
        assert.ok(await page.locator('#body-text').evaluate(e=>e===document.activeElement));
        await press('#clear-body');
        await fill('body-text',body+'\n\n参考文献\n'+numbered);
        await press(at(3)+'[data-act=edit]');
        await fill('web-published','2024.02.29');await fill('web-authors','練習館 調査室');
        page.once('dialog',d=>d.accept());await press('#replace-entry');
        assert.match(await page.innerText('#body-result'),/原稿 \[3\]/);
        assert.ok(await page.isHidden('#copy-other-style'));
        await inspect('correction');
        await press('#split-draft');
        assert.equal(await page.inputValue('#body-text'),body);
        await fill('draft-list',await copied('#copy-numbered'));
        assert.match(await copied('#copy-other-style'),/練習館 調査室，2024/);
    });
}

for (const width of [1280,390,320]) {
    test(engine+' '+width+'px　検索失敗から長い書名を入力し、版の訂正後に本文と一覧をコピー',async t=>{
        const page = await browser.newPage({viewport:{width,height:844},serviceWorkers:'block'});
        const errors = [];
        t.after(async()=>{ await page.close(); assert.deepEqual(errors,[]); });
        page.setDefaultTimeout(45000);
        page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',r=>r.request().url().startsWith(base) ? r.continue() : r.abort());
        await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
            writeText:async text=>{window.copied=text;}}}));
        await page.goto(base);
        const enter = selector=>page.press(selector,'Enter');
        const title = '木かげの観察を続けよう　葉の重なりを通り抜ける光と地面に映る木もれ日の記録';
        assert.equal(await page.locator('.reflist button:disabled:visible').count(),0);
        await page.fill('#book-query','木かげの観察');
        await enter('#book-query');
        await page.waitForSelector('#book-notice.is-warn');
        await page.fill('#book-title',title);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'book-authors');
        await page.fill('#book-authors','光の記録班');
        await page.fill('#book-publisher','空色書房');
        await page.fill('#book-year','20X5');
        assert.ok(await page.isVisible('#book-year-error'));
        await page.fill('#book-year','2025');
        await page.fill('#book-edition','初版');
        assert.ok(await page.locator('#book-title').evaluate(e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1));
        await enter('#add-btn');
        assert.ok(await page.locator('.ref-item').evaluate(e=>e===document.activeElement));
        await page.fill('[data-act=locator]','41');
        await enter('[data-act=edit]');
        await page.fill('#book-edition','第2版');
        page.once('dialog',d=>d.accept());
        await enter('#replace-entry');
        assert.equal(await page.inputValue('[data-act=locator]'),'');
        await enter('#copy-btn');
        assert.match(await page.evaluate(()=>window.copied),/第2版/);
        await page.fill('[data-act=locator]','53');
        await page.keyboard.press('Enter');
        const marker = await page.evaluate(()=>window.copied);
        if (engine === 'chromium') {
            await page.keyboard.press('Tab');
            assert.equal(await page.evaluate(()=>document.activeElement.dataset.act),'cite');
            await page.keyboard.press('Enter');
            assert.equal(await page.evaluate(()=>window.copied),marker);
        }
        assert.equal(marker,'[1]（p. 53）');
        assert.equal(await page.innerText('.marker'),marker);
        await enter('#copy-numbered');
        const list = await page.evaluate(()=>window.copied);
        assert.ok(list.includes(title.replace('　',' ')));
        assert.match(list,/第2版/);
        assert.doesNotMatch(list,/初版|53/);
        if(width===1280) await enter('#jump-check');
        else await enter('#body-check summary');
        await page.fill('#body-text','光の形を比べる'+marker+'。');
        await page.fill('#draft-list',list);
        assert.match(await page.innerText('#body-result'),/書誌が一致/);
        for(const selector of ['html','.work-main','.ref-item .proof','#body-trace']) {
            assert.ok(await page.locator(selector).evaluate(e=>e.scrollWidth<=e.clientWidth+1),selector);
        }
    });
}
