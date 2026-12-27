const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

test('文献ごとの入力復元', async t => {
    const base = process.env.LESSON_URL || 'http://127.0.0.1:19103/';
    const browser = await chromium.launch();
    const p = await browser.newPage({viewport:{width:390,height:844}});
    const errors = [];
    p.on('pageerror',error=>errors.push(error.message));
    t.after(async()=>{ await browser.close(); assert.deepEqual(errors,[]); });
    p.setDefaultTimeout(12000);
    await p.goto(base);
    await p.fill('#book-title','雨の日の観察');
    await p.click('#reset-btn');
    assert.equal(await p.inputValue('#book-title'),'');
    await p.click('[data-source=paper]');
    assert.ok(!await p.isVisible('#restore-fields'));
    await p.click('[data-source=book]');
    await p.click('#restore-fields');
    assert.equal(await p.inputValue('#book-title'),'雨の日の観察');
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
});
