#!/usr/bin/env python3
"""表示していないタブのパネルの隠し方（描画だけを止める）が、3か所でそろっていることの静的な検査。

表示していないタブのパネルは、`display:none` ではなく `content-visibility:hidden` で隠している
（`assets/app.css` の `#mainContent > [hidden]`。レイアウトを捨てず、タブを戻すたびの数秒の
やり直しを無くすため。設計書 第10.5節）。この隠し方は、次の3つがそろって初めて
「`display:none` と同じ見え方・使われ方」になる。1つ欠けても画面は動くので、欠けたことに気づけない。

  1. CSS の宣言   高さ0・はみ出しを切る・visibility:hidden・content-visibility:hidden が全部あり、
                  `@supports (content-visibility: hidden)` の中にある
                  （外に出すと、使えないブラウザで3つのタブが縦に全部見える。visibility を落とすと、
                    空のタブパネルが読み上げに残る。高さを落とすと、ページの高さが変わる）
  2. HTML の形    タブのパネルが `#mainContent` の直下にある（セレクタが当たる形のまま）
  3. JS の見分け  隠れたパネルの中の要素は offsetParent を持ち、幅も 0 にならない。「表示されているか」を
                  offsetParent や幅だけで見ると、見えていないカードへフォーカスを戻したり、
                  見えていない一覧を詰め直したりする。フォーカスの戻し先は `isShown`、
                  一覧の詰め直しは `inHiddenPane` を通す

見え方そのもの（高さ・読み上げ・フォーカス）は `tools/smoke_test.mjs` がブラウザで見る。
ここでは、ブラウザ無しで分かる「書き方の崩れ」だけを止める。

使い方（リポジトリのルートから）:
    python3 tools/pane_hide_test.py
"""

import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SELECTOR = "#mainContent > [hidden]"
NEED = {
    "display": "block",
    "height": "0",
    "overflow": "hidden",
    "visibility": "hidden",
    "content-visibility": "hidden",
}


def read(*parts):
    return open(os.path.join(ROOT, *parts), encoding="utf-8").read()


def strip_comments(css):
    return re.sub(r"/\*.*?\*/", "", css, flags=re.S)


def supports_blocks(css):
    """`@supports (content-visibility: hidden) { ... }` の中身を、波かっこの対応を数えて取り出す。"""
    out = []
    for m in re.finditer(r"@supports\s*\(\s*content-visibility\s*:\s*hidden\s*\)\s*\{", css):
        depth, i = 1, m.end()
        while i < len(css) and depth:
            depth += {"{": 1, "}": -1}.get(css[i], 0)
            i += 1
        out.append(css[m.end() : i - 1])
    return out


def rule_bodies(css, selector):
    want = " ".join(selector.split())
    return [
        body
        for sel, body in re.findall(r"([^{}]+)\{([^{}]*)\}", css)
        if " ".join(sel.split()) == want
    ]


def check_css(css):
    """CSS の本文を受け取り、問題の一覧を返す（自己診断でも使う）。"""
    bad = []
    css = strip_comments(css)
    inside = [b for blk in supports_blocks(css) for b in rule_bodies(blk, SELECTOR)]
    everywhere = rule_bodies(css, SELECTOR)
    outside = len(everywhere) - len(inside)
    if not inside:
        bad.append(f"`{SELECTOR}` の規則が `@supports (content-visibility: hidden)` の中に無い")
        return bad
    if outside > 0:
        bad.append(
            f"`{SELECTOR}` の規則が @supports の外にもある"
            "（content-visibility を使えないブラウザで、隠したはずのパネルが見える）"
        )
    decls = {}
    for body in inside:
        for name, value in re.findall(r"([a-z-]+)\s*:\s*([^;]+);", body):
            decls[name] = value.strip()
    for name, value in NEED.items():
        if decls.get(name) != value:
            bad.append(f"`{SELECTOR}` に `{name}: {value}` が無い（いまの値: {decls.get(name)!r}）")
    return bad


def check_html(html):
    bad = []
    m = re.search(r'<main id="mainContent">(.*?)</main>', html, flags=re.S)
    if not m:
        return ['index.html に <main id="mainContent"> が無い']
    # main の直下の開始タグだけを数える（入れ子の深さを追う）
    depth, direct = 0, []
    for tag in re.finditer(r"<(/?)([a-zA-Z0-9]+)([^>]*?)(/?)>", re.sub(r"<!--.*?-->", "", m.group(1), flags=re.S)):
        closing, name, attrs, selfclose = tag.groups()
        if name.lower() in {"br", "img", "input", "meta", "link", "hr", "path", "circle", "rect", "line", "polygon"} or selfclose:
            if not closing and depth == 0:
                direct.append(attrs)
            continue
        if closing:
            depth -= 1
        else:
            if depth == 0:
                direct.append(attrs)
            depth += 1
    panes = [a for a in direct if 'role="tabpanel"' in a]
    if len(panes) != len(direct):
        bad.append("#mainContent の直下に、タブのパネル以外の要素がある（hidden を付けると同じ規則で隠れる）")
    if len(panes) < 3:
        bad.append(f"#mainContent の直下のタブのパネルが {len(panes)} 個しかない（セレクタが当たらない形になった）")
    js = read("assets", "js", "config.js")
    for pane_id in re.findall(r'paneId:\s*"([^"]+)"', js):
        if not any(f'id="{pane_id}"' in a for a in panes):
            bad.append(f"{pane_id} が #mainContent の直下に無い")
    return bad


def check_js():
    bad = []
    jsdir = os.path.join(ROOT, "assets", "js")
    for name in sorted(os.listdir(jsdir)):
        if not name.endswith(".js"):
            continue
        src = re.sub(r"/\*.*?\*/", "", read("assets", "js", name), flags=re.S)
        src = re.sub(r"^\s*//.*$", "", src, flags=re.M)
        for m in re.finditer(r"\.offsetParent\b", src):
            line = src[: m.start()].count("\n") + 1
            ctx = src[max(0, m.start() - 400) : m.end() + 80]
            # 許しているのは2か所だけ：isShown の定義と、シートの中だけを見る focusableIn
            if name == "ui-popover.js" and ("export const isShown" in ctx or "function focusableIn" in ctx):
                continue
            bad.append(
                f"{name}: offsetParent を直接見ている（コメントを除いた {line} 行目あたり）。"
                "隠れたタブの中の要素は offsetParent を持つので、isShown（ui-popover.js）を通す"
            )
    popover = read("assets", "js", "ui-popover.js")
    if not re.search(
        r"export const isShown = \(el\) =>\s*el\.offsetParent !== null && !el\.closest\(\"#mainContent > \[hidden\]\"\)",
        popover,
    ):
        bad.append("ui-popover.js の isShown が、パネルの hidden 属性を見ていない")

    grid = read("assets", "js", "grid-fit.js")
    if f'grid.closest("{SELECTOR}")' not in grid:
        bad.append("grid-fit.js の inHiddenPane が、CSS と同じセレクタで見分けていない")
    for fn in ("fitGrid", "refitIfResized"):
        m = re.search(rf"export function {fn}\(grid\) \{{(.*?)\n\}}", grid, flags=re.S)
        if not m:
            bad.append(f"grid-fit.js に {fn} が無い")
            continue
        body = re.sub(r"//.*", "", m.group(1))
        guard, width = body.find("inHiddenPane(grid)"), body.find("offsetWidth")
        if guard < 0 or (width >= 0 and guard > width):
            bad.append(
                f"grid-fit.js の {fn} が、幅を読む前に inHiddenPane を見ていない"
                "（隠れた一覧の幅を読むと、止めてあるレイアウトがその場で走る）"
            )
    return bad


def selftest():
    """検査そのものが、崩れた書き方を見逃さないこと。"""
    good = "@supports (content-visibility: hidden) { #mainContent > [hidden] { display: block; height: 0; overflow: hidden; visibility: hidden; content-visibility: hidden; } }"
    cases = [
        ("正しい書き方は通る", good, False),
        ("@supports の外にある", good.replace("@supports (content-visibility: hidden) {", "", 1)[:-2], True),
        ("visibility が無い", good.replace("visibility: hidden; content", "content"), True),
        ("高さが無い", good.replace("height: 0;", ""), True),
        ("content-visibility が auto", good.replace("content-visibility: hidden; }", "content-visibility: auto; }"), True),
        ("外にも同じ規則がある", good + " #mainContent > [hidden] { display: block; }", True),
    ]
    bad = []
    for name, css, want_bad in cases:
        got = bool(check_css(css))
        if got != want_bad:
            bad.append(f"自己診断: 「{name}」を{'見逃した' if want_bad else '誤って落とした'}")
    return bad


def main():
    bad = selftest()
    bad += check_css(read("assets", "app.css"))
    bad += check_html(read("index.html"))
    bad += check_js()
    if bad:
        print("NG: タブのパネルの隠し方がそろっていません")
        for b in bad:
            print("  - " + b)
        return 1
    print("OK: タブのパネルの隠し方（CSS の宣言・HTML の形・JS の見分け）はそろっています")
    return 0


if __name__ == "__main__":
    sys.exit(main())
