# 原典の照合と引用番号

2026年12月29日調査。目標は、引用した資料を読み手が特定でき、生徒が候補の間違いを自分で直せること。整った書式や出典URLだけで資料の実在を保証することはできない。

## 操作と達成条件

| 使う人 | 試すこと | 確認できる結果 |
|---|---|---|
| 初めて本を引用する生徒 | 裏表紙のISBNで検索し、巻末の奥付と照合。検索失敗時は手入力する | 別版の著者で空欄を埋めず、欠けた必須項目を表示する。本文の [1] と末尾の [1] が対応する |
| 和英の論文を使う生徒 | 共著者の順番を比較し、和文のページを修正して英文に切り替え、和文に戻す | 修正が残る。同じDOIは1件のまま表記を選び直せる。違うDOIの候補は補完に使わない |
| 出典を確認する教員 | 同名の著者・同じ題名・巻号やページの空欄を確認し、掲載元を開く。並べ替え後に本文と一覧を点検する | 同名でも同一人物と断定しない。変更した行の照合済みの印が外れる。片方にだけある番号が分かる |
| 相談したい生徒 | 渡す範囲を調整し、依頼文を確認。架空と説明された回答、出典と異なるDOI、未確認の共著者がある回答を貼る | URLに依頼文を含めず、送信操作を本人に残す。矛盾がある候補を反映しない |

## 比較した一次資料

| 参照先 | 採用した考え方と見送った範囲 |
|---|---|
| [Zoteroの重複判定実装](https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/duplicates.js)・[判定の説明](https://www.zotero.org/support/duplicate_detection) | ISBNの10桁・13桁とDOIの大小文字をそろえると、同一資料の表記ゆれを区別できる。題名や著者だけでの統合は別版や同姓同名を混ぜるため見送った。 |
| [JabRefの実装リポジトリ](https://github.com/JabRef/jabref)・[候補の比較](https://docs.jabref.org/finding-sorting-and-cleaning-entries/findduplicates) | 判定理由を示して利用者が比較する。短い題名の誤判定を避けるため、編集距離による自動選択は用いない。 |
| [Zoteroの文書連携](https://www.zotero.org/support/word_processor_plugin_usage)・[CSLの番号式スタイル](https://github.com/citation-style-language/styles/blob/master/ieee.csl) | 本文と一覧で同じ番号を使う。外部文書を自動更新できないため、貼り付け済みの番号を固定し、貼った本文との照合を用意した。従来の書誌書式を保ち、特定の学会規定への完全準拠はうたわない。 |
| [Crossrefの文献単位の照会](https://www.crossref.org/documentation/retrieve-metadata/rest-api/)・[CiNii Researchの応答例](https://cir.nii.ac.jp/opensearch/articles?doi=10.15077%2Fjjet.43041&format=json) | 問い合わせた番号と、返されたDOIを別々に扱う。返答にないDOIを検索語から補って一致と見なすことはしない。 |
| [国際ISBN機関の番号の構成](https://www.isbn-international.org/content/what-isbn/10)・[版ごとの割当](https://www.isbn-international.org/content/isbn-assignment) | 検査数字を点検し、ISBNの異なる版は分ける。同じ書名・出版社を理由に異なる版の著者を補完しない。 |
| [ORCIDの識別子収集指針](https://info.orcid.org/documentation/collecting-and-sharing-orcid-ids/) | 名前だけでは人物を特定できない。同名は共著者や所属を見比べる手掛かりにとどめ、自動で人物IDを割り当てない。 |

参照したのは仕組みと公開書誌の事実。各プロジェクトのソースやスタイル定義は移植していない。

## 再現用の資料と限界

- [技術評論社の書籍ページ](https://gihyo.jp/book/2018/978-4-297-10033-9)で、山田明憲著、2018年、紙版のISBN末尾033-9と電子版の034-6を区別する。公開書誌との照合であり、現物の奥付は別途確認する。
- [J-STAGE日本語](https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_article/-char/ja/)と[英語](https://www.jstage.jst.go.jp/article/jjet/44/1/44_43041/_article/-char/en/)で、DOI 10.15077/jjet.43041、著者5人、2020年、44巻1号、75–84ページを照合する。
- 自動試験は固定した応答を使い、外部AIには送信しない。公開APIへの接続試験は別に行う。授業での学習効果や作業時間の短縮は測定していない。
