# CLAUDE.md

関東のイベント・映画・ライブを1画面で探す静的ダッシュボード（GitHub Pages）。
**ビルドなし。** `index.html` + ESモジュール（`assets/js/`）+ 素のCSS。依存はLeafletのみで、これも同梱。

データは毎週、`.claude/skills/` の収集スキル（＝生成AI）が `data/*.csv` を丸ごと書き直す。
コードは人が触り、データは機械が書く。この非対称が設計のほぼすべての理由になっている。

## ドキュメントの役割

| ファイル                                     | 何が書いてあるか                                                      | いつ読む・書く                |
| -------------------------------------------- | --------------------------------------------------------------------- | ----------------------------- |
| `docs/DESIGN.md`                             | **なぜそうなっているか**（節番号つき）                                | 設計判断を変える／したとき    |
| `README.md`                                  | 構成とCSVスキーマの一覧                                               | 列や構成を変えたとき          |
| `docs/COLLECTION-PROTOCOL.md`                | 収集の仕組み（uid・持ち越し・予算）                                   | `tools/` を変えたとき         |
| `.claude/skills/*/SKILL.md`                  | 収集タスクの指示（**正本はここ**）                                    | CSVの列・収集規則を変えたとき |
| `.claude/skills/source-optout/`              | 調査対象外・掲載停止の申請への対応手順                                | 申請が来たとき                |
| `docs/skill-feedback.md`                     | 収集を実行して分かったこと                                            | スキルの改善を提案するとき    |
| `.claude/routines/invariants.md`             | 無人実行で**最後まで緩まない規則**（システムプロンプトに載る）        | 規則そのものを変えるとき      |
| `.claude/skills/weekly-routine/`             | 無人実行の手順（曜日→スキルの対応表・終了工程）                       | ルーチンの流れを変えたとき    |
| `.claude/routines/investigate-invariants.md` | 失敗の自動調査で**最後まで緩まない規則**（main へ直接 push する前提） | 関門や上限を変えるとき        |
| `.claude/skills/routine-investigate/`        | 失敗の自動調査の手順（原因の分類・再現・報告の書式）                  | 調査の進め方を変えたとき      |
| `docs/routine-postmortems.md`                | 無人実行で実際に起きた事故と、その塞ぎ方                              | 規則を緩めたくなったとき      |

コードのコメントは**「なぜ」を書く**。この方針は既存コードを読めば分かる密度で徹底されている。合わせること。

## 変更したときに最低限やること

### 共通（毎回）

```bash
python3 tools/validate_data.py     # ERROR 0 であること。週次ルーチンと Stop フックのゲートでもある
```

`tools/` を変えた回は、その道具の検証も回す（どれもネットワーク不要・1秒未満）。

```bash
python3 tools/robots_test.py       # robots.txt の判定規則
python3 tools/purge_ended_test.py  # 終了日の判定と書き換え
python3 tools/fetch_page_test.py   # JSON-LD / sitemap / ICS / 日程行の抽出規則
python3 tools/prev_rows_test.py    # 打ち切られた回の後始末（--carry-rest）と棚卸し
python3 tools/wave_gate_test.py    # 波の結果がCSVに入ったかの判定（止めすぎ・止めなさすぎ）
python3 tools/budget_test.py       # 利用率・残量の線を越えた波・取得の拒否（判定できないときは通す）と、記録の重複を除いた数え方
python3 tools/close_run_test.py    # 終了工程の一括実行（写しの上で回す。落ちたものを落ちたと返すか）
python3 tools/run_gate_test.py     # 調べていない回（検索0・取得0／`--init` 未実行）の判定
python3 tools/append_lineup_test.py # 日割りと公演行の合成書き込み（片方だけ書けた状態を作らない）
python3 tools/skill_brief_test.py  # サブエージェント向け抜粋が規則を落としていないか
python3 tools/added_rows_test.py   # 公開時の新着の判定（id の振り直し・表記ゆれを新着と言わない）
python3 tools/report_stats_test.py # 網羅性と「今週あらたに書いた行」の下限の判定
python3 tools/read_gate_test.py    # 安い代替のある大物の全文 Read（抜粋・worklist は必ず通すこと）
python3 tools/reply_gate_test.py   # 子の返答が「パスと件数だけ」か
python3 tools/bash_gate_test.py    # 検証の出力の切り詰めと curl/wget（report_stats・localhost は見ないこと）
python3 tools/fetch_mix_test.py    # WebFetch 偏重の催促が「1度だけ」であること
python3 tools/validate_data_test.py # 裸の数字の price と、同一CSV内の重複候補の判定
python3 tools/carry_audit_test.py  # 波が「前回CSVの言い換え」になっていないかの判定
python3 tools/run_all_tests_test.py # 一括ランナーが「0件」や実行不能を成功と答えないこと
python3 tools/investigate_routine_test.py # 自動調査の5つの関門（通しの検証を含む）
python3 tools/append_rows_test.py   # upsert（既存uidは増やさず更新）と持ち越し
python3 tools/claude_routine_test.py # claude-routine.sh の通し（fetch・push の再試行と、失敗したら収集を始めないこと。写しの上で回す）
python3 tools/routine_result_test.py # 回の結果ファイル（outcome・reason の決め方、予定の行の数え方、書き込まないこと）
python3 tools/claude_routine_result_test.py # claude-routine.sh の終わり方ごとに結果ファイルが残ること（通し）
python3 tools/routine_notify_test.py # 通知ワークフロー（権限・起動の条件・送信の再試行。gh と curl は偽物）
python3 tools/roster_test.py        # 行の会場表記から名簿へ収穫を紐づける規則（横取り・取りこぼし）
python3 tools/clean_workdirs_test.py # temp/・ログ・robots キャッシュの掃除（消してはいけないもの・ロック・routine への結線）
python3 tools/backfill_parking_test.py # 駐車場の列の追加と、名簿の parking を文から埋める規則（確実なものだけ・上書きしない）
python3 tools/shell_list_test.py   # sw.js の SHELL と index.html の modulepreload が assets/js の中身と一致するか
python3 tools/overlay_width_test.py # 中央寄せの浮かせ部品（toast・地図の読み込み表示）が width を持つか（短い文が半分で折り返さない）
python3 tools/lineup_carry_test.py # フェスの日割りが週をまたいで消えないこと（持ち越し・差し替え・失ったら diff_data が止める）
python3 tools/pane_hide_test.py    # 表示していないタブのパネルの隠し方（描画だけ止める）が、CSS の宣言・HTML の形・JS の見分け（isShown / inHiddenPane）でそろっているか
```

上の一覧は手で並べているため漏れる（実際 `diff_data_test.py` と `festival_gate_test.py` が漏れていた）。
**まとめて回すときは一覧ではなく自動検出のランナーを使うこと。**

```bash
python3 tools/run_all_tests.py     # tools/*_test.py と *_test.mjs を全部（smoke_test.mjs は除く）
python3 tools/run_all_tests.py --with-data  # validate_data.py も併せて
```

収集の起動の仕組み（`.claude/scripts/dispatch-routine.sh`・`install-dispatch-timer.sh`・`.claude/systemd/`・
`weekly-collect.yml` の `on:`）を変えた回はこちらも回す。`.claude/scripts/claude-routine.sh` を変えた回は
`python3 tools/claude_routine_test.py` と `python3 tools/claude_routine_result_test.py` を回す。
**起動時刻を持つのは Pi のタイマー1か所だけである**（予備起動を廃止し、3か所に散っていた定義を畳んだ。`docs/DESIGN.md` 第13.3節）。

```bash
python3 tools/dispatch_routine_test.py # Pi 側の起動（再試行・二重起動の防止・トークンを漏らさない）と導入スクリプト
```

Prettier は保存時にフックで自動実行される（`.claude/hooks/format-file.sh`）。手で整形しない。
CSV・Python・シェルは対象外（prettier に parser が無い）。

`data/` に手を入れた回は、**ターンを終える前に `Stop` フックが `purge_ended.py`・`validate_data.py`・`diff_data.py` を自動で回す**（`.claude/hooks/verify-data.sh`）。
落ちていると終われないので、コマンドを打ち忘れて終わることは無い。理由は `docs/DESIGN.md` 第9.1.5節。

**読み取り・返答・取得手段の門（`read_gate.py` / `reply_gate.py` / `bash_gate.py` / `fetch_mix.py`）は、週次ルーチンの中でしか発火しない**
（`CLAUDE_ROUTINE=1` のときだけ。`claude-routine.sh` が export する）。対話セッションでは今までどおり何でも読める。
これらが何を見ているかは `docs/DESIGN.md` 第9.1.5節。

**失敗の自動調査（`investigate-routine.sh`）は `CLAUDE_INVESTIGATE=1` を立てる。** 上の4つの門は収集向けの調整なので
調査では発火させず、`block-git.sh`（git の禁止）だけが両方で効く。理由は `docs/DESIGN.md` 第13.9.5節。

### CSVの列を足す・変える・消す

**次の13か所を必ず揃える。** 1つ漏れると「収集は成功したのに画面に出ない」という最も気づきにくい壊れ方をする。

1. `tools/validate_data.py` の `EXPECTED_HEADERS`（ここが唯一の正。他ツールはここから読む）
2. `assets/js/config.js` の `*_COLUMNS`（表示に使う列だけ）
3. `tools/append_rows.py` の `CARRY_ALWAYS` / `CARRY_NEVER`（週をまたいで持ち越してよいか）
4. 該当する `.claude/skills/*/SKILL.md`（ヘッダー行・列の表・品質チェック）
5. `README.md` のスキーマ節
6. `docs/DESIGN.md` 第3.4節の列の表（＋判断を変えたなら理由も）
7. `tools/diff_data.py` の `WATCH` / `QUIET`（**変動する列をここに入れ忘れると、変化が差分報告に一切出ない**）
8. `tools/report_stats.py` の `CORE` / `BALANCE`（充足率と分布の計算対象）
9. `docs/DESIGN.md` 第10章の列数と `docs/COLLECTION-PROTOCOL.md` 第4章の持ち越し表
10. `tools/prev_rows.py` の `CARRY_REST_CLEAR`（確認できなかった行を書き戻すとき空にする列）と `tier_of`（再確認の優先度）
11. `tools/skill_brief_test.py` の `PER_DATASET`（新しい規則が、子に渡す抜粋から黙って落ちないことの固定）
12. 列を手書きで並べているテスト（`tools/diff_data_test.py` の `EVENTS_HEADERS` など）と `tools/validate_data_test.py` の検査
13. 画面に出す列なら、`assets/js/` の `cards.js`（描画）・`filters.js`（絞り込み）・`data.js` の `searchHay`（検索）・`state.js`（URL）と、`sw.js` の `VERSION`（**HEAD の値から**上げる）

**上の一覧は手で書いているので漏れる**（13番は、10〜13番を足した回に類似列を調べ直して初めて見つかった）。
列を足す回は、**似た性質の既存列（`parking` `limited_sale` `artists` など）の名前を、snake_case と camelCase の両方で
リポジトリ全体から grep し、ヒットしたファイルの一覧と、自分が触ったファイルの一覧を突き合わせる**こと。
触らないファイルには、触らない理由が言えなければならない。

```bash
for w in nearest_station nearestStation limited_sale limitedSale artists; do
  echo "== $w"; grep -rIl --exclude-dir={.git,temp,worktrees,logs,__pycache__,node_modules} --exclude='*.csv' -e "$w" . | sort | tr '\n' ' '; echo
done
```

> **`~/.claude/skills/` に収集スキルの複製は無い**（2026-09-22 時点）。ディレクトリ自体は存在するが、
> 中身はアカウント側から同期される別のスキル（`synced/`）と `session-start-hook` だけである。
> 収集スキルはリポジトリ内の `.claude/skills/` からプロジェクトスキルとして直接読まれている。
> 複製を運用に戻すなら、ここに「複製の手動同期」を10番目として足すこと
> ——古い複製が呼ばれると、列の規則だけが先週のままになる。

### 「表示されているか」を JS で見る

表示していないタブのパネルは `display:none` ではなく、レイアウトを持ったまま描画だけを止めて隠している
（`app.css` の `#mainContent > [hidden]`。タブを戻すたびのレイアウトのやり直しを無くすため。`docs/DESIGN.md` 第10.5節）。
**隠れたタブの中の要素は `offsetParent` を持ち、幅も 0 にならない。** `offsetParent !== null` や `offsetWidth` だけで
「見えている」と判断しないこと。フォーカスの戻し先は `isShown`（`ui-popover.js`）、一覧の詰め直しは `inHiddenPane`（`grid-fit.js`）を通す。
`python3 tools/pane_hide_test.py` が、直接 `offsetParent` を見るコードを止める。

### `assets/js/` にモジュールを足す

`sw.js` の `SHELL` 配列と、`index.html` の `<link rel="modulepreload">` に追加し、**`VERSION` を上げる**。
`VERSION` を上げないと、既存の閲覧者に新しいJSが届かない。
2つの一覧の漏れは `python3 tools/shell_list_test.py` が検出する。

読み込み先（フォント・地図タイルなどの外部オリジン）を足すときは、`index.html`・`terms.html`・`privacy.html` の
CSP（`Content-Security-Policy` の meta）も直す。直さないと、ブラウザが黙って読み込みを止める（`docs/DESIGN.md` 第10.5節）。

### 表示を変える

```bash
node tools/lineup_test.mjs                  # データの繋ぎ・検索・シート（DOM不要）
node tools/csv_parse_test.mjs               # CSVパーサが、1文字ずつ読む素直な実装と同じ結果になるか（規則を突く入力・実データ・乱数。DOM不要）
node tools/fold_test.mjs                    # 検索の畳み込み：索引用（fold）とハイライト用（foldWithMap）がずれないこと・highlight の包み方（DOM不要）
node tools/tab_carry_test.mjs               # タブ切替での絞り込みの持ち越し（DOM不要）
node tools/query_state_test.mjs             # URL（?f= ?cats= ?from= ?map=）の改ざんに耐えるか：継承プロパティ・実在しない日付・範囲外の地図（DOM不要）
node tools/sw_test.mjs                      # sw.js が本体を HTTP キャッシュ越しに取らないこと（install は reload・裏の再取得は no-cache。ブラウザ不要）
node tools/free_filter_test.mjs             # 「無料のものだけ」の判定規則と配線（DOM不要）
node tools/guest_filter_test.mjs            # 「出演あり」チップ：判定・日程連動・時間経過・カード（DOM不要）
node tools/caladd_test.mjs                  # カレンダー追加の初期日付の分岐（DOM不要）
node tools/fav_spots_test.mjs               # お気に入りスポット（★）の名寄せ・保存・先頭セクション・管理シートの名前入力（名簿からの候補とEnterの動き）（DOM不要）
node tools/fav_artists_test.mjs             # お気に入りアーティスト（人のボタン）の照合・保存・先頭セクションの順序・出演行の登録した人のかたまり・「前回から追加」・手入力の候補とEnterの動き・使い方の案内（DOM不要）
node tools/fav_wants_test.mjs               # 行きたい（♡）を3タブとも一覧の先頭にまとめる：順序（♡→人→場所）・上限・設定・まとめたカードの♡（DOM不要）
node tools/parking_badge_test.mjs           # 駐車場（P）バッジの組み合わせ表と絞り込み（DOM不要）
node tools/route_btn_test.mjs               # 道案内ボタン：行き先が1か所に決まるときだけ出る・URLが関東の座標のGoogleマップ経路（DOM不要）
node tools/title_fav_test.mjs               # ♡はタイトルの行頭に1つ・Pは会場名の右（DOM不要）。折り返しの隙間はブラウザで320/375/430pxを見ること
node tools/grid_fit_test.mjs               # 「くわしく」を開いたカードだけ伸ばす位置計算（開いた列以外は動かない・重ならない・閉じると戻る。DOM不要）
node tools/page_sky_test.mjs               # 空モードのページ背景色（地の上の文字が読める明るさ・夜への切り替え高度。DOM不要）
node tools/sale_group_test.mjs              # バーゲンの同時開催カードと言い回し（DOM不要）
node tools/onboard_test.mjs                 # ようこそカード・今週のボード：いつ出すか／件数が一覧と一致／3枚目に♡★を強調しない／書けない端末で出し続けない（DOM不要）
python3 -m http.server 8000 &
node tools/smoke_test.mjs                   # 画面全体（要 playwright）
node tools/wcag_audit.mjs <iso時刻> <名前> [幅] [高さ] # 色・フォーカス・押しどころの WCAG 2.2 点検。配色（app.css の夜・昼・薄明）やフォーカス表示を変えた回は、夜と昼を回すこと。★・現在地など特定の使い方でだけ出る部品を足した回は、その状態を点検の中でも作ること（開いていない画面は測られない。要 playwright。詳細は先頭のコメント）
```

## 破ってはいけない規則

理由はすべて `docs/DESIGN.md` にある。◎は検証が機械的に落とすので、破ると週次ルーチンがコミットせず、ターンも終われない
（`.github/workflows/pages.yml` はデプロイだけで、検証は回していない）。

- ◎ **画像を持たない。** `poster_url` 等の列を復活させない（第7.1節）
- ◎ **CSVは `data/` 配下だけ。** ルート直下に書いても画面は更新されない
- ◎ **受付・日付・料金を前回値から持ち越さない**（`append_rows.py` が拒否する。第9.3節）
- **二次流通・転売サイトへリンクしない**（第12.8節）
- **推測で日付・時刻・料金を書かない。** 確認できないものは空欄（第7.2.3節）
- **欠損に耐える。** 空欄や未知の値で表示が壊れてはいけない（第3.5節）
- `docs/DESIGN.md` に追記・修正する際は、「以前〜だったから、〜した」と言う書き方ではなく、「[判断理由]のため[判断結果]としている（する）」といった記載の仕方を採用する。

## 一時ファイル

検証用のスクリプトをリポジトリのルートに置かない。残す価値があるものは `tools/`（`*_test.py` / `*_test.mjs`）へ、
使い捨ては `temp/` フォルダへ（無ければ作成すること）。
