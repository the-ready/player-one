#!/usr/bin/env python3
"""`tools/robots_rules.py` の判定を検証する（ネットワーク不要）。

    python3 tools/robots_test.py

robots.txt の解釈は「取得してよいか」を決める最後の砦なので、規則を散文で
決めただけにせず、ここで固定する。判定が緩む方向に壊れると、**拒否されている
ページを取りに行っても誰も気づかない**——CSVには「取れた」という結果しか残らない。

あわせて、実行中の Python の標準ライブラリと結果が一致するかも見る。割れた場合は
`urllib.robotparser` が古い（先頭一致・ワイルドカード非対応の）実装だという印で、
`robots_rules.py` を自前で持っている理由がそのまま現れたことになる。
"""

import contextlib
import io
import os
import sys
import tempfile
from urllib.robotparser import RobotFileParser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import robots_rules as rr                                    # noqa: E402
import fetch_gate as fg                                       # noqa: E402

# (説明, robots.txt, UA, URL, 取得してよいか)
CASES = [
    # --- 最長一致（RFC 9309）。順序ではなくパターンの長さで決まる ---
    ("Disallow が先でも、長い Allow が勝つ",
     "User-agent: *\nDisallow: /search\nAllow: /search/help\n",
     "Claude-User", "https://x.jp/search/help", True),
    ("その Allow に外れるパスは Disallow のまま",
     "User-agent: *\nDisallow: /search\nAllow: /search/help\n",
     "Claude-User", "https://x.jp/search/other", False),
    ("全面 Disallow でも、部分 Allow が勝つ",
     "User-agent: *\nDisallow: /\nAllow: /event/\n",
     "Claude-User", "https://x.jp/event/1", True),
    ("順序を入れ替えても結果は同じ",
     "User-agent: *\nAllow: /event/\nDisallow: /\n",
     "Claude-User", "https://x.jp/event/1", True),
    ("長い Disallow は短い Allow に勝つ",
     "User-agent: *\nAllow: /a\nDisallow: /a/b/c\n",
     "Claude-User", "https://x.jp/a/b/c", False),
    ("同じ長さなら Allow を優先する",
     "User-agent: *\nDisallow: /x/\nAllow: /x/\n",
     "Claude-User", "https://x.jp/x/1", True),

    # --- ワイルドカード ---
    ("`*` と `$` で拡張子を閉じる",
     "User-agent: *\nDisallow: /*.pdf$\n",
     "Claude-User", "https://x.jp/doc/a.pdf", False),
    ("`$` は末尾固定なので、クエリが付けば一致しない",
     "User-agent: *\nDisallow: /*.pdf$\n",
     "Claude-User", "https://x.jp/doc/a.pdf?v=1", True),
    ("クエリ文字列も判定の対象に含む",
     "User-agent: *\nDisallow: /*?sort=\n",
     "Claude-User", "https://x.jp/list?sort=asc", False),

    # --- UA 群の選び方 ---
    ("個別指定がある UA は、`*` の群を見ない",
     "User-agent: *\nDisallow: /\n\nUser-agent: Claude-User\nAllow: /\n",
     "Claude-User", "https://x.jp/any", True),
    ("個別指定が無い UA は、`*` の群に落ちる",
     "User-agent: *\nDisallow: /\n\nUser-agent: Claude-User\nAllow: /\n",
     "Claude-SearchBot", "https://x.jp/any", False),
    ("UA 名の大文字小文字は区別しない",
     "User-agent: claude-user\nDisallow: /no/\n",
     "Claude-User", "https://x.jp/no/1", False),
    ("空の Disallow は「何も禁止しない」",
     "User-agent: *\nDisallow:\n",
     "Claude-User", "https://x.jp/any", True),
    ("ルールに一致しなければ許可（既定は許可）",
     "User-agent: *\nDisallow: /admin/\n",
     "Claude-User", "https://x.jp/event/1", True),
    ("ClaudeBot（学習用）への拒否は、この判定に影響しない",
     "User-agent: ClaudeBot\nDisallow: /\n",
     "Claude-User", "https://x.jp/any", True),

    # --- connpass の実例（6.5.8）。全面 Disallow の中に、フィードだけ開けている ---
    ("connpass: イベントの .ics は Disallow:/ の中でも許可される",
     "User-agent: *\nAllow: /*.ics\nAllow: /*/ja.atom\nDisallow: /\nCrawl-delay: 5\n",
     "Claude-User", "https://connpass.com/event/389386.ics", True),
    ("connpass: ルート直下の ja.atom は一致しない（/*/ja.atom はパス階層を1つ要求）",
     "User-agent: *\nAllow: /*.ics\nAllow: /*/ja.atom\nDisallow: /\nCrawl-delay: 5\n",
     "Claude-User", "https://connpass.com/ja.atom", False),
    ("connpass: イベント配下の ja.atom は許可される",
     "User-agent: *\nAllow: /*.ics\nAllow: /*/ja.atom\nDisallow: /\nCrawl-delay: 5\n",
     "Claude-User", "https://connpass.com/event/389386/ja.atom", True),
]

# decide() は2つのUAの厳しいほうを採る。ここはその合成の検証。
DECIDE_CASES = [
    ("片方だけ拒否でも、全体として取得しない",
     "User-agent: Claude-User\nAllow: /\n\nUser-agent: Claude-SearchBot\nDisallow: /\n",
     "https://x.jp/a", False),
    ("両方が許可していれば取得してよい",
     "User-agent: Claude-User\nAllow: /\n\nUser-agent: Claude-SearchBot\nAllow: /\n",
     "https://x.jp/a", True),
    ("crawl-delay は長いほうを採る",
     "User-agent: Claude-User\nCrawl-delay: 2\nDisallow:\n\n"
     "User-agent: Claude-SearchBot\nCrawl-delay: 9\nDisallow:\n",
     "https://x.jp/a", True),
]


# `fetch_gate.py` の API_EXCEPTIONS（6.5.7）。パス単位の一致であること、
# 似た別パスまで巻き込まないことを見る（実際にここでバグを1つ見つけている）。
API_CASES = [
    ("登録したパスは通る",
     "https://itunes.apple.com/search?term=x", True),
    ("パスの前方一致だけで別パスを巻き込まない",
     "https://itunes.apple.com/searchanything", False),
    ("同じホストでも登録外のパスは対象外",
     "https://itunes.apple.com/jp/album/x/1", False),
    ("登録外のホストは対象外",
     "https://music.apple.com/search?term=x", False),
]

# `fetch_gate.api_exception_applies()` の検証。API例外がオプトアウト・5xxを
# 覆さないことは、この仕組みで最も安全性が重要な性質なので独立して固定する
# （`d` は `rr.decide()` と同じ形の辞書を合成して渡す。ネットワーク不要）。
API_EXCEPTION_GUARD_CASES = [
    ("通常の Disallow なら例外が効く",
     {"allowed": False, "robots_state": "ok"},
     "https://itunes.apple.com/search?term=x", True),
    ("オプトアウト申請（no-crawl.json）には例外を適用しない",
     {"allowed": False, "robots_state": "optout"},
     "https://itunes.apple.com/search?term=x", False),
    ("5xxで読めない robots.txt にも例外を適用しない",
     {"allowed": False, "robots_state": "forbidden"},
     "https://itunes.apple.com/search?term=x", False),
    ("そもそも許可されている行には何もしない",
     {"allowed": True, "robots_state": "ok"},
     "https://itunes.apple.com/search?term=x", False),
]


def roster_leaves_fetch_log_alone():
    orig = (fg.gate, fg.roster_urls, fg.budget.STATE_DIR, sys.argv)
    fg.gate = lambda url, **kw: {"url": url, "ok": True, "reason": "", "waited": 0.0}
    fg.roster_urls = lambda name: ["https://a.example/", "https://b.example/"]
    fg.budget.STATE_DIR = tempfile.mkdtemp()
    sys.argv = ["fetch_gate.py", "--roster", sorted(fg.ROSTERS)[0], "--json"]
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            fg.main()
        return not os.path.exists(fg.budget.fetch_urls_path())
    finally:
        fg.gate, fg.roster_urls, fg.budget.STATE_DIR, sys.argv = orig


def run():
    fails, stdlib_diff = 0, 0

    for name, txt, agent, url, want in CASES:
        got = rr.match(rr.parse(txt), agent, url)["allowed"]
        if got != want:
            print(f"✗ {name}\n    {url}  期待 {want} / 実際 {got}")
            fails += 1
        rp = RobotFileParser()
        rp.parse(txt.splitlines())
        if rp.can_fetch(agent, url) != want:
            stdlib_diff += 1

    for name, txt, url, want in DECIDE_CASES:
        groups = rr.parse(txt)
        allowed = all(rr.match(groups, a, url)["allowed"] for a in rr.AGENTS)
        if allowed != want:
            print(f"✗ {name}\n    {url}  期待 {want} / 実際 {allowed}")
            fails += 1

    # crawl-delay の合成（decide() が長いほうを採ること）
    groups = rr.parse(DECIDE_CASES[2][1])
    delays = [rr.match(groups, a, "https://x.jp/a")["crawl_delay"] for a in rr.AGENTS]
    if max(d for d in delays if d) != 9:
        print(f"✗ crawl-delay の合成が 9 にならない: {delays}")
        fails += 1

    for name, url, want in API_CASES:
        got = fg.documented_api(url)
        if got != want:
            print(f"✗ {name}\n    {url}  期待 {want} / 実際 {got}")
            fails += 1

    for name, d, url, want in API_EXCEPTION_GUARD_CASES:
        got = fg.api_exception_applies(dict(d), url)
        if got != want:
            print(f"✗ {name}\n    {url}  期待 {want} / 実際 {got}")
            fails += 1

    # 事前の一括判定（--roster）はページを取らないので、取得の記録を増やさない
    if not roster_leaves_fetch_log_alone():
        print("✗ --roster で fetch-urls.log が増えた")
        fails += 1

    total = len(CASES) + len(DECIDE_CASES) + len(API_CASES) + len(API_EXCEPTION_GUARD_CASES) + 2
    print(f"\n{total - fails}/{total} 件が期待どおり")
    if stdlib_diff:
        print(f"※ この環境の urllib.robotparser は {stdlib_diff} 件で結果が異なる"
              f"（Python {sys.version.split()[0]}）。自前実装を持っている理由がこれ。")
    else:
        print(f"※ この環境の urllib.robotparser とは全件一致（Python {sys.version.split()[0]}）")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(run())
