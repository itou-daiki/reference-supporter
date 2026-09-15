# 引用参考文献作成ツール

書籍・論文・Webサイトの参考文献を、ISBN・DOI・URL から自動で取り込み、統一した形式に整える静的 Web アプリです。
サーバー不要で、GitHub Pages などにそのまま置いて動きます。

## できること

| 種類 | 入力 | 取得元 |
|---|---|---|
| 書籍 | ISBN（ハイフンあり・なし）または書名 | openBD、Google Books、国立国会図書館サーチ |
| 論文 | DOI、DOI を含む URL、J-STAGE の記事 URL（PDF の URL も可）、学術誌の記事ページ URL | CiNii Research、Crossref、OpenAlex、記事ページのメタタグ（citation_* など） |
| Webサイト | ページの URL | ページの HTML（og:title、JSON-LD、title、h1、著作権表記などから判定） |

- 取り込んだ内容は同じ画面でそのまま修正でき、入力に合わせて参考文献の行がその場で更新されます。
- 作った文献は「参考文献リスト」に集めて、まとめてコピーできます（ブラウザに保存されます）。
- ライト／ダークテーマ、スマートフォン表示に対応しています。

## 出力形式

```
書籍:      著者名(発行年), 書名, 出版社
           例: めじろん太郎(2014), 大分県の鳥類, 日田出版

論文:      著者名：タイトル, 雑誌名, 巻(号), pp.ページ (発表年)
           例: 豆田町子：大分川の水質, 水の友, 50(10), pp.45-50 (2016)

Webサイト: ページタイトル, サイト名, URL (閲覧年月日)
           例: 日田高校の概要, 大分県立日田高等学校, https://kou.oita-ed.jp/hita/ (2020.07.27)
```

## ファイル構成

```
.
├── index.html            # 画面
├── styles.css            # スタイル
├── script.js             # 取得・解析・UI（依存ライブラリなし）
├── tests/
│   ├── extract.test.js   # jsdom によるテスト
│   └── fixtures/         # 実サイトの HTML（文字コード判定・タイトル判定の検証用）
└── package.json          # テスト実行用（アプリ本体はビルド不要）
```

## 開発

```bash
npm install     # テスト用に jsdom を入れる
npm test        # 抽出ロジック・引用形式・UI のテスト
npm start       # http://localhost:8765 で表示
```

## 仕組みと注意点

### CORS とプロキシ
ブラウザから他サイトの HTML を直接読むことはできないため、Web ページと論文ページの取得には公開 CORS プロキシ
（`api.codetabs.com`, `api.allorigins.win`, `r.jina.ai`, `api.cors.lol`）を使っています。
すべてに同時に要求し、最初に有効な HTML を返したものを採用するので、止まっているプロキシがあっても待たされません。
J-STAGE のようにヘッドレスブラウザからの取得を拒否するサイトには `r.jina.ai` の直接取得モードを使います。

取得した HTML はバイト列で受け取り、UTF-8 / Shift_JIS / EUC-JP などの文字コードを自動判定してから解析します。

### 書籍・論文の API
openBD、Google Books、国立国会図書館サーチ、CiNii Research、Crossref、OpenAlex は CORS に対応しているため、プロキシを介さず直接呼び出しています。
Google Books は利用量の上限に達すると一時的に使えなくなりますが、他の取得元で補います。

### 自動取得した内容の確認
取得元によって表記が異なることがあります。作成した参考文献は、必ず元の書籍・論文・ページで確認してください。

## GitHub Pages で公開する

1. リポジトリの「Settings」→「Pages」を開く
2. 「Source」で「Deploy from a branch」、「Branch」で `main` と `/ (root)` を選んで保存
3. 数分後に `https://<ユーザー名>.github.io/<リポジトリ名>/` で公開されます

## ライセンス

MIT License
