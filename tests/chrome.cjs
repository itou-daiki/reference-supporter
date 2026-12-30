// 通信とクリップボードはこのテストのページ内に限定する。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const engine = process.env.ENGINE || 'chromium';
const base = process.env.LESSON_URL || 'http://127.0.0.1:19103/';
const screens = process.env.SCREEN_DIR;
const toggle = '[data-dit-theme-toggle]';
let browser;
before(async () => { browser = await ({ chromium, webkit })[engine].launch({timeout:90000}); });
after(async () => { await browser?.close(); });

async function open(t, width, rejectStorage = false) {
    const p = await browser.newPage({viewport:{width,height:844}, colorScheme:'dark', serviceWorkers:'block'});
    const errors = [];
    t.after(async () => { await p.close(); assert.deepEqual(errors,[]); });
    p.on('pageerror',e => errors.push(e.message));
    await p.route('**/*',r => {
        if (r.request().url().startsWith(base)) return r.continue();
        errors.push('unexpected request');
        return r.abort();
    });
    await p.addInitScript(reject => {
        if (reject) Object.defineProperty(window,'localStorage',{ get(){ throw new Error('storage blocked'); } });
        Object.defineProperty(navigator,'clipboard',{ value:{ writeText:async text => {window.copied=text;} } });
        window.changes = [];
        addEventListener('dit-theme-change',e => window.changes.push(e.detail.theme));
    },rejectStorage);
    await p.goto(base);
    return p;
}

async function checkTheme(p, theme) {
    assert.equal(await p.getAttribute('html','data-theme'),theme);
    assert.equal(await p.getAttribute(toggle,'aria-pressed'),String(theme==='dark'));
    assert.equal(await p.getAttribute(toggle,'aria-label'),'ダークモード');
    const colors = await p.evaluate(()=>[document.body,document.querySelector('#book-title')].map(
        el=>getComputedStyle(el).backgroundColor));
    for (const color of colors) assert.equal(color==='rgb(255, 255, 255)',theme==='light');
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
}

for (const width of [1280,390,320]) {
    test(engine+' '+width+'px　共通ヘッダー、引用の維持、明暗の復元、印刷',async t=>{
        const p=await open(t,width);
        const snap=async name=>{
            if(screens) await p.screenshot({path:screens+'/'+engine+'-'+width+'-'+name+'.png',animations:'disabled'});
        };
        const press=selector=>p.press(selector,'Enter');
        const copy=async selector=>{
            await p.evaluate(()=>{window.copied=null;});
            await press(selector);
            return p.evaluate(()=>window.copied);
        };
        await checkTheme(p,'dark');
        assert.equal(await p.locator('[data-dit-credit]').count(),2);
        for (const part of ['header','footer']) {
            const link=p.locator(part+' [data-dit-credit="'+part+'"]');
            assert.ok(await link.isVisible());
            assert.equal(await link.getAttribute('href'),'https://dit-lab.jp/profile/');
            assert.equal(await link.innerText(),'Created by Dit-Lab,(Daiki ITO)');
        }
        assert.equal(await p.locator('[data-dit-logo]').count(),1);
        assert.equal(await p.locator(toggle).count(),1);
        assert.ok(await p.locator('header [data-dit-logo][href="https://dit-lab.jp/"] img[alt="Dit-Lab."]').evaluate(img=>img.naturalWidth>0));
        const [logo,title,credit,button,jump] = await Promise.all(
            ['[data-dit-logo]','h1','[data-dit-credit=header]',toggle,'#jump-check'].map(s=>p.locator(s).boundingBox()));
        assert.ok(logo.x+logo.width<=title.x && title.y+title.height<=credit.y+1);
        assert.ok(credit.x+credit.width<=button.x && title.x+title.width<=button.x);
        assert.equal(button.width,44);
        assert.equal(button.height,44);
        const header = await p.locator('.topbar-inner').boundingBox();
        assert.equal(logo.x,header.x);
        assert.equal(button.x+button.width,header.x+header.width);
        assert.ok(button.y<36 && Math.abs(button.y-logo.y)<1);
        assert.ok(jump && (jump.y>=button.y+button.height || jump.x+jump.width<=button.x));
        if (width<960) {
            await press('#jump-list');
            await p.waitForFunction(()=>document.querySelector('#references').getBoundingClientRect().top<100);
        }

        for(const [key,value] of Object.entries({title:'水辺の観察日誌',authors:'水辺観察班',year:'2024',edition:'第2版',publisher:'草の実書房'})){
            await p.fill('#book-'+key,value);
        }
        const text='水辺観察班(2024), 水辺の観察日誌, 第2版, 草の実書房';
        assert.equal(await p.innerText('#citation-preview'),text);
        await press('#add-btn');
        await p.fill('[data-act=locator]','32');
        await press('#ref-list summary');
        await p.check('#ref-list input[type=checkbox]');
        const body='水位を記録した[1]（p. 32）。';
        const list='[1] '+text;
        await press('#jump-check');
        assert.ok(await p.locator('#body-text').evaluate(el=>el===document.activeElement));
        await p.fill('#body-text',body);
        await p.fill('#draft-list',list);
        for(const theme of ['dark','light']){
            await checkTheme(p,theme);
            assert.equal(await p.inputValue('#book-title'),'水辺の観察日誌');
            assert.equal(await p.innerText('#citation-preview'),text);
            assert.ok(await p.isChecked('#ref-list input[type=checkbox]'));
            assert.equal(await p.inputValue('#body-text'),body);
            assert.equal(await p.inputValue('#draft-list'),list);
            assert.match(await p.innerText('#body-result'),/書誌が一致/);
            assert.equal(await copy('[data-act=cite]'),'[1]（p. 32）');
            assert.equal(await copy('#copy-numbered'),list);
            if (screens) {
                await p.waitForSelector('#toast',{state:'hidden'});
                await p.evaluate(()=>window.scrollTo(0,0));
                await snap(theme);
            }
            if(theme==='dark'){
                await p.press(toggle,'Space');
                assert.deepEqual(await p.evaluate(()=>window.changes),['dark','light']);
                assert.ok(await p.locator(toggle).evaluate(el=>el.matches(':focus-visible') && getComputedStyle(el).outlineWidth==='3px'));
            }
        }
        await p.reload();
        await checkTheme(p,'light');
        await press(toggle);
        await p.emulateMedia({colorScheme:'light'});
        await p.reload();
        await checkTheme(p,'dark');
        assert.equal(await p.evaluate(()=>localStorage.getItem('dit-lab-theme')),'dark');
        assert.equal(await p.inputValue('#body-text'),'');
        assert.ok(await p.isChecked('#ref-list input[type=checkbox]'));
        await p.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
        await snap('footer');
        await p.emulateMedia({media:'print'});
        assert.ok(await p.isHidden('.topbar') && await p.isHidden('footer'));
        assert.ok(await p.isVisible('#ref-list'));
    });
}

test(engine+'　保存拒否時もOSに追従し、キー操作1回で1回だけ切り替わる',async t=>{
    const p=await open(t,390,true);
    await checkTheme(p,'dark');
    await p.emulateMedia({colorScheme:'light'});
    await p.waitForSelector('html[data-theme=light]');
    await p.press(toggle,'Enter');
    await checkTheme(p,'dark');
    assert.deepEqual(await p.evaluate(()=>window.changes),['dark','light','dark']);
    await p.reload();
    await checkTheme(p,'light');
});
