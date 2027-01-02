#!/usr/bin/env python3
"""通知ワークフロー（routine-notify.yml）の検証（ネットワーク不要）。

    python3 tools/routine_notify_test.py

GitHub の API と Slack は呼ばない。`gh` と `curl` は偽物に差し替えて、ステップの中身を回す。
YAML の読み込みには標準ライブラリに道具が無いため、行の字下げで取り出す。
"""

import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import routine_result as rr                                  # noqa: E402

WORKFLOWS = os.path.join(ROOT, ".github", "workflows")
NOTIFY = "routine-notify.yml"

CHECKS = []


def check(name):
    def deco(fn):
        CHECKS.append((name, fn))
        return fn
    return deco


def _read(*parts):
    with open(os.path.join(*parts), encoding="utf-8") as f:
        return f.read()


def _wf():
    return _read(WORKFLOWS, NOTIFY)


def _code():
    """コメントを除いた本文。"""
    return "\n".join(x for x in _wf().splitlines() if not x.strip().startswith("#"))


def _step(name):
    """指定したステップの run: の中身を、字下げを外して返す。"""
    lines = _wf().splitlines()
    at = next(i for i, x in enumerate(lines) if x.strip() == f"- name: {name}")
    run = next(i for i in range(at, len(lines)) if lines[i].strip() == "run: |")
    indent = len(lines[run]) - len(lines[run].lstrip()) + 2
    body = []
    for x in lines[run + 1:]:
        if x.strip() and len(x) - len(x.lstrip()) < indent:
            break
        body.append(x[indent:])
    return "\n".join(body).rstrip() + "\n"


@check("起動は収集と修復の完了だけ。名前が実物と一致する")
def _():
    text = _code()
    want = 'workflows: ["週次データ収集", "週次収集の自動修復"]'
    if want not in text or "types: [completed]" not in text:
        return "起動の条件が違う"
    names = {re.search(r"^name: (.+)$", _read(WORKFLOWS, n), re.M).group(1)
             for n in ("weekly-collect.yml", "routine-repair.yml")}
    return names == {"週次データ収集", "週次収集の自動修復"} or f"{names}"


@check("権限は読むだけの3つ、GitHub の runner、上限5分、concurrency なし")
def _():
    text = _code()
    perms = re.search(r"^permissions:\n((?:  .+\n)+)", text + "\n", re.M).group(1).split("\n")
    got = {x.strip() for x in perms if x.strip()}
    if got != {"actions: read", "contents: read", "checks: read"}:
        return f"権限: {got}"
    if "runs-on: ubuntu-latest" not in text or "timeout-minutes: 5" not in text:
        return "runner か上限が違う"
    return "concurrency" not in text or "concurrency がある"


@check("skipped・pull_request・別のリポジトリの回では動かない")
def _():
    text = _code()
    for cond in ("github.event.workflow_run.conclusion != 'skipped'",
                 "github.event.workflow_run.event != 'pull_request'",
                 "github.event.workflow_run.head_repository.full_name == github.repository"):
        if cond not in text:
            return f"条件が無い: {cond}"
    return True


@check("通知先の secret はこのファイルにしか出ず、Claude の鍵は渡さない")
def _():
    others = [n for n in os.listdir(WORKFLOWS)
              if n != NOTIFY and "SLACK_CI_WEBHOOK_URL" in _read(WORKFLOWS, n)]
    scripts = os.path.join(ROOT, ".claude", "scripts")
    others += [n for n in os.listdir(scripts)
               if os.path.isfile(os.path.join(scripts, n))
               and "SLACK_CI_WEBHOOK_URL" in _read(scripts, n)]
    if others:
        return f"ほかにも出ている: {others}"
    return "CLAUDE_CODE_OAUTH_TOKEN" not in _wf() or "Claude の鍵が書かれている"


@check("run: の中に式（${{ }}）を直接書かない")
def _():
    for name in ("結果の1行を作る", "Slack へ送る"):
        if "${{" in _step(name):
            return f"{name} に式がある"
    return True


def _sh(body, tmp, stubs, **env):
    script = os.path.join(tmp, "step.sh")
    with open(script, "w", encoding="utf-8") as f:
        f.write(stubs + body)
    base = {"PATH": os.environ.get("PATH", ""), "HOME": tmp, "RUNNER_TEMP": tmp,
            "GITHUB_OUTPUT": os.path.join(tmp, "output"), "GITHUB_REPOSITORY": "o/r"}
    base.update(env)
    return subprocess.run(["bash", "-e", script], cwd=ROOT, env=base, capture_output=True,
                          text=True, timeout=60, check=False)


@check("結果ファイルが取れない回も、outcome=unknown の1行を作る")
def _():
    with tempfile.TemporaryDirectory() as tmp:
        stubs = "gh() { return 1; }\n"
        p = _sh(_step("結果の1行を作る"), tmp, stubs, WF_NAME="週次データ収集", RUN_ID="123",
                RUN_ATTEMPT="1", CREATED_AT="2027-01-05T17:30:00Z",
                GITHUB_API_URL="http://127.0.0.1:1")
        if p.returncode != 0:
            return f"rc={p.returncode} {p.stderr[-800:]}"
        got = _read(tmp, "output").strip()
        want = ("line=[player-one] v=1 workflow=weekly-collect outcome=unknown reason=unknown "
                "dataset=events slot=2027-01-06 missed=- carried=- run=123 attempt=1")
        return got == want or got


def _send(codes, webhook="https://hooks.invalid/x"):
    tmp = tempfile.mkdtemp(prefix="routine_notify_test_")
    with open(os.path.join(tmp, "codes"), "w") as f:
        f.write("".join(c + "\n" for c in codes))
    stubs = (
        f"sleep() {{ echo \"$1\" >> '{tmp}/sleeps'; }}\n"
        f"curl() {{ echo x >> '{tmp}/calls'; n=$(wc -l < '{tmp}/calls'); "
        f"c=$(sed -n \"$((n))p\" '{tmp}/codes'); printf '%s' \"$c\"; [ \"$c\" != 000 ]; }}\n")
    line = ("[player-one] v=1 workflow=weekly-collect outcome=ok reason=none dataset=events "
            "slot=2027-01-06 missed=0/10 carried=1/20 run=123 attempt=1")
    p = _sh(_step("Slack へ送る"), tmp, stubs, SLACK_CI_WEBHOOK_URL=webhook, LINE=line,
            RUN_URL="https://github.com/o/r/actions/runs/123")

    def count(name):
        path = os.path.join(tmp, name)
        return _read(path).split() if os.path.exists(path) else []

    return p, len(count("calls")), count("sleeps")


@check("送信: 成功は1回。失敗は待ちを10・30秒にして3回まで試し、全部失敗したら失敗にする")
def _():
    p, calls, sleeps = _send(["200"])
    if (p.returncode, calls, sleeps) != (0, 1, []):
        return f"成功: rc={p.returncode} calls={calls} sleeps={sleeps} {p.stderr[-500:]}"
    p, calls, sleeps = _send(["000", "500", "200"])
    if (p.returncode, calls, sleeps) != (0, 3, ["10", "30"]):
        return f"3回目で成功: rc={p.returncode} calls={calls} sleeps={sleeps}"
    p, calls, _ = _send(["500", "500", "500"])
    if "hooks.invalid" in p.stdout + p.stderr:
        return "通知先が出力に出た"
    return (p.returncode, calls) == (1, 3) or f"全部失敗: rc={p.returncode} calls={calls}"


@check("通知先が未登録なら、警告を出して成功で終わる")
def _():
    p, calls, _ = _send([], webhook="")
    return (p.returncode == 0 and calls == 0 and "::warning::" in p.stdout) \
        or f"rc={p.returncode} calls={calls} {p.stdout}"


@check("本文: text は1行そのまま、blocks に結果・種類・日付・実行へのリンク")
def _():
    line = ("[player-one] v=1 workflow=weekly-collect outcome=partial reason=quota_5h "
            "dataset=movies slot=2026-12-10 missed=41/120 carried=336/383 run=1 attempt=1")
    body = rr.build_payload(line, "https://github.com/o/r/actions/runs/1")
    if body["text"] != line or [b["type"] for b in body["blocks"]] != ["rich_text"]:
        return f"{body}"
    flat = json.dumps(body["blocks"], ensure_ascii=False)
    for want in ("一部だけ", "映画", "2026-12-10", "https://github.com/o/r/actions/runs/1"):
        if want not in flat:
            return f"{want} が無い: {flat}"
    return True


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
