#!/usr/bin/env python3
"""`claude-routine.sh` のどの終わり方でも、期待した結果ファイルが残ることの通し検証
（ネットワーク不要）。

    python3 tools/claude_routine_result_test.py

一時リポジトリ・偽の git・偽の claude は `claude_routine_test.py` のものを使う。
1本のテストの制限時間（`run_all_tests.py`）に収まるよう、別のファイルにしてある。

あわせて、**結果ファイルの道具が壊れていても収集と公開が今までどおり進む**ことを見る。
"""

import json
import os
import subprocess
import sys

from claude_routine_test import Sandbox, _exe, _git

CHECKS = []


def check(name):
    def deco(fn):
        CHECKS.append((name, fn))
        return fn
    return deco


# 成功する回: 検索を1回数え、--init を記録し、1行の料金を書き換える
# （run_gate と diff_data の「収穫がある」検査を通すため）
SUCCESS = r"""
python3 tools/budget.py --bump search
python3 - <<'PY'
import csv, sys
sys.path.insert(0, "tools")
import budget
budget.mark_init("events.csv")
with open("data/events.csv", newline="", encoding="utf-8") as f:
    text = f.read()
rows = list(csv.DictReader(text.splitlines()))
priced = [r["price_official"] for r in rows if r.get("price_official")]
with open("data/events.csv", newline="", encoding="utf-8") as f:
    reader = csv.reader(f)
    table = list(reader)
col = table[0].index("price_official")
for line in table[1:]:
    if line[col] == priced[0]:
        line[col] = next(p for p in priced if p != priced[0])
        break
with open("data/events.csv", "w", newline="", encoding="utf-8") as f:
    csv.writer(f, quoting=csv.QUOTE_ALL, lineterminator="\n").writerows(table)
PY
"""

DONE = """printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"result":"done"}'\n"""


def _body(sb, text):
    _exe(os.path.join(sb.fake, "claude-body.sh"), text)


def _results(sb):
    d = os.path.join(sb.repo, ".claude", "logs", "result")
    out = []
    for name in sorted(os.listdir(d) if os.path.isdir(d) else []):
        if name.endswith(".json") and not name.endswith(".usage.json"):
            with open(os.path.join(d, name), encoding="utf-8") as f:
                out.append(json.load(f))
    return out


def _one(sb, **want):
    got = _results(sb)
    if len(got) != 1:
        return f"結果ファイルが {len(got)} 件\n{sb.log()[-2500:]}"
    bad = {k: got[0].get(k) for k, v in want.items() if got[0].get(k) != v}
    return True if not bad else f"値が違う: {bad}（期待 {want}）\n{sb.log()[-2500:]}"


def _run(body, want_rc, want, before=None, **env):
    sb = Sandbox()
    try:
        if body:
            _body(sb, body)
        if before:
            before(sb)
        rc = sb.run(**env)
        if rc != want_rc:
            return f"終了コード {rc}（期待 {want_rc}）\n{sb.log()[-2500:]}"
        return _one(sb, **want)
    finally:
        sb.close()


@check("成功: 検証を通って push できた回は ok・none")
def _():
    sb = Sandbox()
    try:
        _body(sb, SUCCESS + DONE)
        rc = sb.run(GITHUB_RUN_ID="123", GITHUB_RUN_ATTEMPT="2")
        if rc != 0:
            return f"終了コード {rc}\n{sb.log()[-2500:]}"
        got = _one(sb, state="finished", outcome="ok", reason="none", run_id="123", attempt=2,
                   dataset="events", missed=0, carried=0, test=False, repo="player-one",
                   workflow="weekly-collect")
        if got is not True:
            return got
        res = _results(sb)[0]
        if not os.path.exists(os.path.join(sb.repo, ".claude", "logs", "result", "123-2.json")):
            return "ファイル名が <run_id>-<attempt>.json でない"
        if not (res["planned"] > 0 and res["rows"] > res["planned"]):
            return f"planned / rows がおかしい: {res['planned']} / {res['rows']}"
        if sum(v["rows"] for v in res["by_pref"].values()) != res["rows"]:
            return "by_pref の合計が rows と違う"
        log = _git(sb.origin, "log", "--oneline", "-1", "main").stdout
        return "週次データ更新" in log or f"push されていない: {log}"
    finally:
        sb.close()


@check("費用・ターン数・親子の内訳が .usage.json と detail に入る")
def _():
    sb = Sandbox()
    try:
        home = os.path.join(sb.fake, "config")
        proj = os.path.join(home, "projects", "p")
        os.makedirs(os.path.join(proj, "sess-1", "subagents"))
        rec = ('{"type":"assistant","message":{"id":"%s","usage":'
               '{"cache_read_input_tokens":100,"output_tokens":7}}}\n')
        for path, mid in ((os.path.join(proj, "sess-1.jsonl"), "a"),
                          (os.path.join(proj, "sess-1", "subagents", "agent-1.jsonl"), "b")):
            with open(path, "w", encoding="utf-8") as f:
                f.write(rec % mid)
        init = '{"type":"system","subtype":"init","session_id":"sess-1"}'
        done = ('{"type":"result","subtype":"success","is_error":false,"result":"done",'
                '"total_cost_usd":12.5,"num_turns":33}')
        _body(sb, f"printf '%s\\n' '{init}'\n" + SUCCESS + f"printf '%s\\n' '{done}'\n")
        rc = sb.run(GITHUB_RUN_ID="55", CLAUDE_CONFIG_DIR=home)
        got = _one(sb, outcome="ok", cost_usd=12.5, turns=33)
        if rc != 0 or got is not True:
            return f"rc={rc} {got}"
        detail = _results(sb)[0]["detail"]
        if set(detail) != {"model", "subagent_model", "effort"} or detail["effort"] != "unknown":
            return f"detail: {detail}"
        use = os.path.join(sb.repo, ".claude", "logs", "result", "55-1.usage.json")
        with open(use, encoding="utf-8") as f:
            u = json.load(f)
        want = (u["cost_usd"], u["turns"], u["search"], u["sub_turns"],
                (u["tokens"] or {}).get("count"))
        if want != (12.5, 33, 1, 1, 1):
            return f"usage: {u}"
        return "[RUN] run=55 attempt=1 outcome=ok reason=none" in sb.log() or sb.log()[-2000:]
    finally:
        sb.close()


@check("5時間枠が82%で終わり、予定の行が残った回は partial・quota_5h")
def _():
    event = ('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":'
             '{"five_hour":{"utilization":0.82,"resetsAt":4000000000},'
             '"seven_day":{"utilization":0.10,"resetsAt":4000000000}}}}')
    pend = r"""
python3 - <<'PY'
import json, os
uid = json.load(open("data/.run/result-planned.json", encoding="utf-8"))["uids"][0]
os.makedirs("data/.prev", exist_ok=True)
with open("data/.prev/events.unverified.pending.jsonl", "w", encoding="utf-8") as f:
    f.write(json.dumps({"uid": uid, "title": "x"}) + "\n")
PY
"""
    return _run(SUCCESS + pend + f"printf '%s\\n' '{event}'\n" + DONE, 0,
                {"outcome": "partial", "reason": "quota_5h", "missed": 1, "carried": 1})


@check("ROUTINE_PUSH=0 の回は test が true で、コミットできれば ok")
def _():
    return _run(SUCCESS + DONE, 0, {"outcome": "ok", "test": True}, ROUTINE_PUSH="0")


@check("検証の失敗（調べていない回）は failed・no_research で、終了コードは今までどおり 1")
def _():
    sb = Sandbox()
    try:
        _body(sb, DONE)
        # 今日 --init した記録だけを置き、検索も取得もしない
        _body(sb, "python3 -c \"import sys; sys.path.insert(0,'tools'); import budget; "
                  "budget.mark_init('events.csv')\"\n" + DONE)
        rc = sb.run()
        got = _one(sb, state="finished", outcome="failed", reason="no_research")
        if got is not True:
            return got
        res = _results(sb)[0]
        return (rc == 1 and res["missed"] == res["planned"] and res["carried"] == res["rows"]) \
            or f"rc={rc} {res['missed']}/{res['planned']} {res['carried']}/{res['rows']}"
    finally:
        sb.close()


@check("セッションが最後まで走らない回は failed・session_error")
def _():
    return _run("exit 3\n", 1, {"outcome": "failed", "reason": "session_error"})


@check("認証の失敗は failed・auth")
def _():
    body = ("""printf '%s\\n' '{"type":"result","subtype":"success","is_error":true,"""
            """"result":"Failed to authenticate"}'\n""")
    return _run(body, 1, {"outcome": "failed", "reason": "auth"})


@check("fetch の失敗は failed・git_unreachable")
def _():
    return _run(None, 1, {"state": "finished", "outcome": "failed", "reason": "git_unreachable",
                          "dataset": "events"},
                FAKE_GIT_FAIL="fetch", FAKE_GIT_FAIL_TIMES="99")


@check("push の失敗は failed・push_failed")
def _():
    def break_push(sb):
        hook = os.path.join(sb.origin, "hooks", "pre-receive")
        _exe(hook, "#!/bin/sh\nexit 1\n")
    # 事前確認（--dry-run）は受け口の規則を通らないので、最後の push だけが失敗する
    return _run(SUCCESS + DONE, 1, {"outcome": "failed", "reason": "push_failed"},
                before=break_push)


@check("シグナルで中断した回は failed・interrupted")
def _():
    body = 'kill -TERM "$(cat .claude/logs/.routine.lock/pid)"\n' + DONE
    return _run(body, 130, {"state": "finished", "outcome": "failed", "reason": "interrupted"})


@check("ロック中は skipped・lock_busy で、終了コードは 0。数は null")
def _():
    sb = Sandbox()
    try:
        lock = os.path.join(sb.repo, ".claude", "logs", ".routine.lock")
        os.makedirs(lock)
        with open(os.path.join(lock, "pid"), "w", encoding="utf-8") as f:
            f.write(str(os.getpid()))
        rc = sb.run()
        if rc != 0 or not os.path.isdir(lock):
            return f"rc={rc} ロックが残っている={os.path.isdir(lock)}"
        return _one(sb, outcome="skipped", reason="lock_busy", dataset="events",
                    planned=None, missed=None, rows=None, carried=None, started_at=None)
    finally:
        sb.close()


@check("--check-env では結果ファイルを作らない")
def _():
    sb = Sandbox()
    try:
        rc = sb.run(["--check-env"])
        return (rc == 0 and not _results(sb)) or f"rc={rc} files={_results(sb)}"
    finally:
        sb.close()


@check("結果の道具が壊れていても、収集と公開は今までどおり進む")
def _():
    sb = Sandbox()
    try:
        with open(os.path.join(sb.repo, "tools", "routine_result.py"), "w", encoding="utf-8") as f:
            f.write("raise SystemExit('broken')\n")
        _git(sb.repo, "commit", "-qam", "break")
        _git(sb.repo, "push", "-q", "origin", "main")
        _body(sb, SUCCESS + DONE)
        rc = sb.run()
        log = _git(sb.origin, "log", "--oneline", "-1", "main").stdout
        if rc != 0 or "週次データ更新" not in log:
            return f"rc={rc} log={log}\n{sb.log()[-2500:]}"
        return "結果ファイルを書けませんでした" in sb.log() or "警告が出ていない"
    finally:
        sb.close()


@check("結果の道具が無くても、収集と公開は今までどおり進む")
def _():
    sb = Sandbox()
    try:
        _git(sb.repo, "rm", "-q", "tools/routine_result.py")
        _git(sb.repo, "commit", "-qm", "remove")
        _git(sb.repo, "push", "-q", "origin", "main")
        _body(sb, SUCCESS + DONE)
        rc = sb.run()
        log = _git(sb.origin, "log", "--oneline", "-1", "main").stdout
        return (rc == 0 and "週次データ更新" in log and not _results(sb)) \
            or f"rc={rc} log={log}\n{sb.log()[-2500:]}"
    finally:
        sb.close()


def _repair(sb, **extra):
    env = dict(sb.env(), **extra)
    return subprocess.run(["bash", os.path.join(sb.repo, ".claude", "scripts", "repair-routine.sh")],
                          cwd=sb.repo, env=env, capture_output=True, text=True, timeout=120)


@check("修復: 直すものが無い回は noop、検証を通らない回は failed・verify_failed")
def _():
    sb = Sandbox()
    try:
        rc = _repair(sb, GITHUB_RUN_ID="70").returncode
        got = _one(sb, workflow="routine-repair", outcome="noop", reason="none", dataset=None)
        if rc != 0 or got is not True:
            return f"rc={rc} {got}"
        with open(os.path.join(sb.repo, "data", "events.csv"), "a", encoding="utf-8") as f:
            f.write("壊れた行\n")
        rc = _repair(sb, GITHUB_RUN_ID="71").returncode
        res = [r for r in _results(sb) if r["run_id"] == "71"]
        if rc != 1 or not res:
            return f"rc={rc} {res}"
        return (res[0]["outcome"], res[0]["reason"]) == ("failed", "verify_failed") or f"{res[0]}"
    finally:
        sb.close()


def main():
    fails = 0
    for name, fn in CHECKS:
        try:
            got = fn()
        except Exception as e:                                # noqa: BLE001
            got = f"{type(e).__name__}: {e}"
        if got is True:
            print(f"✓ {name}")
        else:
            print(f"✗ {name}\n    {got}")
            fails += 1
    print(f"\n{len(CHECKS) - fails}/{len(CHECKS)} 件が期待どおり")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
