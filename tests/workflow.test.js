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
