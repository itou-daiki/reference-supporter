// Public book metadata and simulated articles. No requests leave the test browser.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const base = process.env.LESSON_URL || 'http://127.0.0.1:19103/';
const engine = process.env.ENGINE || 'chromium';
const output = process.env.SCREEN_DIR;
let b;
before(async () => { b = await ({chromium, webkit})[engine].launch(); });
after(async () => { await b?.close(); });

for (const width of [1280, 390, 320]) {
    test(engine + ' ' + width + 'px　奥付から本文の番号、和英表記の修正、教員の照合まで', async t => {
        const errors = [];
        const p = await b.newPage({viewport:{width,height:800},colorScheme:'dark'});
        t.after(async () => { await p.close(); assert.deepEqual(errors, []); });
        p.setDefaultTimeout(45000);
        p.on('pageerror',e=>errors.push(e.message));
        await p.addInitScript(()=>{
            Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{ window.copied = text; }}});
        });
        await p.route('**/*', r => {
            const u = new URL(r.request().url());
            if (u.origin === new URL(base).origin) return r.continue();
            const send = json => r.fulfill({json,headers:{'Access-Control-Allow-Origin':'*'}});
            if (u.hostname === 'api.openbd.jp') return send([{summary:{
                title:'Docker/Kubernetes実践コンテナ開発入門', author:'山田,明憲', pubdate:'201809', publisher:'技術評論社', isbn:'9784297100339'
            }}]);
            if (u.hostname === 'cir.nii.ac.jp') return send({items:[{
                title:'雨の観察','prism:publicationName':'練習誌','dc:creator':['例 太郎','高橋 花子'],
                'prism:publicationDate':'2021','dc:identifier':[{'@type':'cir:DOI','@value':'10.1234/rain'}]
            }]});
            if (u.hostname === 'api.crossref.org') return send({message:{
                DOI:'10.1234/RAIN',title:['Observing Rain'],author:[{family:'Rei',given:'T.'},{family:'Takahashi',given:'H.'}],
                'container-title':['Practice Journal'],issued:{'date-parts':[[2021]]}
            }});
            return r.abort();
        });
        const inspect = async name => {
            assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
            assert.ok(await p.locator('#ref-list').evaluate(el=>el.scrollWidth<=el.clientWidth));
            if(output) await p.screenshot({path:output+'/'+engine+'-'+width+'-'+name+'.png',fullPage:true});
        };
        const copy=async selector=>{
            await p.click(selector);
            return p.evaluate(()=>window.copied);
        };
        await p.goto(base);
        assert.equal(await p.getAttribute('html','data-theme'),'dark');
        assert.notEqual(await p.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(255, 255, 255)');
        await p.fill('#book-query','4-297-10033-9');
        await p.press('#book-query','Enter');
        await p.waitForSelector('#add-btn:enabled');
        await p.press('#add-btn','Enter');
        assert.equal(await p.innerText('#ref-count'),'1 件');
        const first='#ref-list li:first-child';
        assert.equal(await copy(first+' [data-act=cite]'),'[1]');
        await inspect('book');
        await p.click('[data-source=paper]');
        await p.fill('#paper-query','10.1234/rain');
        await p.press('#paper-query','Enter');
        await p.waitForSelector('#paper-lang:visible');
        assert.equal(await p.getAttribute('[data-lang=ja]','aria-pressed'),'true');
        await p.fill('#paper-pages','4-9');
        await p.click('#add-btn');
        await p.click('[data-lang=en]');
        assert.equal(await p.getAttribute('[data-lang=en]','aria-pressed'),'true');
        assert.equal(await p.getAttribute('[data-lang=ja]','aria-pressed'),'false');
        await p.click('#add-btn');
        assert.equal(await p.innerText('#ref-count'),'2 件');
        await p.click('[data-lang=ja]');
        assert.equal(await p.inputValue('#paper-pages'),'4-9');
        await p.click('[data-lang=en]');
        await p.fill('#paper-pages','4-9');
        assert.ok(await p.isVisible('#replace-entry'));
        p.once('dialog',d=>d.accept());
        await p.click('#replace-entry');
        await p.reload();
        const second='#ref-list li:nth-child(2)';
        assert.match(await p.innerText(second),/Rei T\.・Takahashi H\./);
        await p.press(second+' summary','Enter');
        assert.equal(await p.getAttribute(second+' a','href'),'https://doi.org/10.1234/rain');
        await p.press(second+' input[type=checkbox]','Space');
        await p.reload();
        assert.match(await p.innerText(second+' summary'),/照合済み/);
        await p.click(second+' [data-act=up]');
        const n=await copy(first+' [data-act=cite]');
        assert.equal(n,'[2]');
        await p.click('#body-check summary');
        await p.fill('#body-text','観察した'+n+'。前の資料[9]');
        assert.match(await p.innerText('#body-result'),/一覧にない.*\[9\].*\n本文にない.*\[1\]/);
        await p.fill('#body-text','観察した'+n+'。前の資料［１］');
        assert.match(await p.innerText('#body-result'),/一致/);
        const result=await copy('#copy-numbered');
        assert.equal(result,'[2] Rei T.・Takahashi H.：Observing Rain, Practice Journal, pp.4-9 (2021)　DOI 10.1234/rain\n[1] 山田明憲(2018), Docker/Kubernetes実践コンテナ開発入門, 技術評論社　ISBN 9784297100339');
        const save = p.waitForEvent('download');
        await p.click('#download-btn');
        const file=await save;
        assert.equal(fs.readFileSync(await file.path(),'utf8'),'\ufeff'+result+'\n');
        await inspect('review');
        await p.click('#ai-list');
        assert.doesNotMatch(await p.inputValue('#ai-prompt'),/観察した/);
        assert.match(await p.inputValue('#ai-source'),/^\[2\].*10\.1234\/rain/);
        await p.keyboard.press('Escape');
        await p.click(first+' .ref-text');
        await p.locator(first+' .ref-text').fill('原典を見て直した文献');
        await p.keyboard.press('Enter');
        await p.reload();
        assert.match(await p.innerText(first+' summary'),/未照合/);
        assert.equal(await p.inputValue('#body-text'),'');
        await inspect('edited');
    });

    test(engine + ' ' + width + 'px　挿入・統合・削除後の番号から同じ版とページに戻る', async t => {
        const p = await b.newPage({viewport:{width,height:800}});
        const errors = [];
        t.after(async () => { await p.close(); assert.deepEqual(errors, []); });
        p.setDefaultTimeout(30000);
        p.on('pageerror',e=>errors.push(e.message));
        await p.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
        await p.addInitScript(()=>{
            Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{ window.copied = text; }}});
        });
        await p.goto(base);
        const copy = async selector => {
            await p.press(selector,'Enter');
            return p.evaluate(()=>window.copied);
        };
        const book = async (title, edition, authors='例 花子') => {
            for (const [key, value] of Object.entries({authors,title,edition,year:'2023',publisher:'練習社'})) {
                await p.fill('#book-'+key,value);
            }
            await p.click('#add-btn');
        };
        const row = i => '#ref-list li:nth-child('+i+') ';
        const checkWidth = async name => {
            assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
            for (const selector of ['#body-check','#ref-list']) {
                assert.ok(await p.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth));
            }
            if (output) await p.screenshot({path:output+'/'+engine+'-'+width+'-'+name+'.png',fullPage:true});
        };
        await book('水辺の植物図鑑','改訂版');
        await p.fill(row(1)+'[data-act=locator]','71');
        const marker = await copy(row(1)+'[data-act=cite]');
        assert.equal(marker,'[1]（p. 71）');
        await book('水辺の植物図鑑','初版');
        await book('採集の手引き','');
        await p.click(row(3)+'[data-act=up]');
        await p.click(row(2)+'[data-act=up]');
        assert.equal(await p.inputValue(row(2)+'[data-act=locator]'),'71');
        await book('水辺の植物図鑑','改訂版','例花子');
        assert.equal(await p.locator(row(3)+'[data-act=merge]').count(),0);
        await p.press('#body-check summary','Enter');
        const body='方法［３］（第８節）。葉の形'+marker+'。旧版と比べた[2]。花の形[4]（p. 93）。';
        await p.fill('#body-text',body);
        p.once('dialog',d=>d.accept());
        await p.click(row(2)+'[data-act=merge]');
        assert.match(await p.innerText('#body-result'),/\[4\].*\[1\].*統合/);
        assert.match(await p.innerText('#body-trace'),/花の形\[4\]（p. 93）\s*統合先 \[1\].*改訂版/);
        const fixed=await copy('#copy-numbered');
        const changed=fixed.split('\n').map((line,i)=>line.replace(/^\[\d+\]/,'['+(i+1)+']')).join('\n');
        const corrected=body.replace('[4]','[1]');
        await p.fill('#body-text',corrected);
        await p.fill('#draft-list',changed);
        assert.match(await p.innerText('#body-result'),/原稿 \[2\].*今の一覧 \[1\].*改訂版/);
        assert.match(await p.innerText('#body-trace > div:nth-of-type(2)'),/葉の形\[1\]（p. 71）\s*原稿.*採集の手引き\s*,.*\s*今の一覧.*改訂版/);
        assert.equal(await p.isVisible('#copy-sequential'),false);
        await checkWidth('mismatch');
        await p.fill('#draft-list',fixed);
        await p.click(row(1)+'[data-act=delete]');
        assert.match(await p.innerText('#body-result'),/一覧にない番号.*\[3\]/);
        await p.click('#undo-removal');
        assert.match(await p.innerText('#body-result'),/番号と書誌が一致/);
        const paired=await copy('#copy-sequential');
        assert.equal(paired,'方法［１］（第８節）。葉の形[2]（p. 71）。旧版と比べた[3]。花の形[2]（p. 93）。\n\n参考文献\n'+changed);
        assert.equal(await p.inputValue('#body-text'),corrected);
        assert.equal(await copy('#copy-numbered'),fixed);
        await checkWidth('paired');
        await p.click('#ai-list');
        assert.doesNotMatch(await p.inputValue('#ai-prompt')+await p.inputValue('#ai-source'),/葉の形|第８節|p\. 71|花の形/);
        await p.keyboard.press('Escape');
        await p.reload();
        assert.equal(await p.inputValue('#draft-list'),'');
        assert.equal(await p.inputValue('#body-text'),'');
        assert.equal(await p.inputValue(row(2)+'[data-act=locator]'),'');
        assert.match(await p.innerText(row(2)+'.review'),/\[4\].*\[1\]/);
    });
}
