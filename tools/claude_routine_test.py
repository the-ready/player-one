#!/usr/bin/env python3
"""`.claude/scripts/claude-routine.sh` の通しの検証（ネットワーク不要）。

    python3 tools/claude_routine_test.py

## なぜ通しで走らせるか

このスクリプトは深夜に無人で走り、失敗すればその週の更新が抜ける。関数を切り出して
読むだけでは、`if 文の後の $?` のような「動かして初めて分かる」壊れ方が見つからない
（fetch の失敗が成功として返り、古いコードのまま収集へ進んでいた）。そこで一時
リポジトリに origin を用意し、`git` と `claude` を偽物に差し替えて、最後まで走らせる。
本物の Claude・GitHub には触れない。
"""

import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT_REL = os.path.join(".claude", "scripts", "claude-routine.sh")
REAL_GIT = shutil.which("git")
REAL_SLEEP = shutil.which("sleep")

# 一時リポジトリに写すもの（起動時の存在の確認、検証、巻き戻しが使う）
COPIED = (".claude/scripts", ".claude/routines", ".claude/skills", ".gitignore",
          "tools", "data", "assets", "docs")

FAKE_GIT = """#!/bin/sh
# FAKE_GIT_FAIL で指定した操作（fetch / push）だけを FAKE_GIT_FAIL_TIMES 回失敗させる
sub=""
skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in
    -C|-c) skip=1 ;;
    -*) ;;
    *) sub="$a"; break ;;
  esac
done
if [ -n "$FAKE_GIT_FAIL" ] && [ "$sub" = "$FAKE_GIT_FAIL" ]; then
  n=$(cat "$FAKE_DIR/git-count" 2>/dev/null || echo 0)
  n=$((n + 1))
  echo "$n" > "$FAKE_DIR/git-count"
  if [ "$n" -le "$FAKE_GIT_FAIL_TIMES" ]; then
    echo "fatal: unable to access the remote (simulated)" >&2
    exit 128
  fi
fi
exec "$REAL_GIT" "$@"
"""

FAKE_SLEEP = """#!/bin/sh
echo "$1" >> "$FAKE_DIR/sleeps"
"""

# `--version` と、収集の呼び出し（-p "/weekly-routine …"）だけに応える。
# それ以外（利用率の測定）は何も出さず、記録もしない。
FAKE_CLAUDE = """#!/bin/sh
if [ "$1" = "--version" ]; then echo "0.0.0 (fake)"; exit 0; fi
case "$2" in
  /weekly-routine*) ;;
  *) exit 0 ;;
esac
echo "$2" >> "$FAKE_DIR/claude-calls"
if [ -f "$FAKE_DIR/claude-body.sh" ]; then . "$FAKE_DIR/claude-body.sh"; fi
"""


def _git(cwd, *args):
    return subprocess.run([REAL_GIT, "-C", cwd] + list(args),
                          capture_output=True, text=True, check=True)


def _exe(path, body):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(body)
    os.chmod(path, 0o755)


class Sandbox:
    """origin 付きの一時リポジトリと、偽の git・claude。"""

    def __init__(self):
        self.base = tempfile.mkdtemp(prefix="claude_routine_test_")
        self.repo = os.path.join(self.base, "repo")
        self.origin = os.path.join(self.base, "origin.git")
        self.fake = os.path.join(self.base, "fake")
        self.bin = os.path.join(self.fake, "bin")
        self.home = os.path.join(self.base, "home")
        for d in (self.repo, self.origin, self.bin, self.home):
            os.makedirs(d)
        skip = shutil.ignore_patterns("__pycache__", "logs", ".run", ".robots", "worktrees")
        for rel in COPIED:
            src = os.path.join(ROOT, rel)
            dst = os.path.join(self.repo, rel)
            if os.path.isdir(src):
                shutil.copytree(src, dst, ignore=skip)
            else:
                os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
                shutil.copy(src, dst)
        os.chmod(os.path.join(self.repo, SCRIPT_REL), 0o755)
        _git(self.repo, "init", "-q", "-b", "main")
        _git(self.repo, "config", "user.email", "t@example.com")
        _git(self.repo, "config", "user.name", "t")
        _git(self.repo, "config", "commit.gpgsign", "false")
        _git(self.repo, "config", "core.autocrlf", "false")
        _git(self.repo, "add", "-A")
        _git(self.repo, "commit", "-q", "-m", "init")
        _git(self.origin, "init", "-q", "--bare", "-b", "main")
        _git(self.repo, "remote", "add", "origin", self.origin)
        _git(self.repo, "push", "-q", "-u", "origin", "main")
        _exe(os.path.join(self.bin, "git"), FAKE_GIT)
        _exe(os.path.join(self.fake, "claude"), FAKE_CLAUDE)

    def env(self, **extra):
        # 呼び出し元（無人ルーチンの中でも回る）の設定を持ち込まない
        drop = ("ROUTINE_", "GITHUB_", "CLAUDE", "RESULT_", "GIT_")
        env = {k: v for k, v in os.environ.items() if not k.startswith(drop)}
        env.update({
            "PATH": self.bin + os.pathsep + env.get("PATH", ""),
            "HOME": self.home,
            "NVM_DIR": os.path.join(self.home, ".nvm"),
            "FAKE_DIR": self.fake,
            "REAL_GIT": REAL_GIT,
            "FAKE_GIT_FAIL": "",
            "FAKE_GIT_FAIL_TIMES": "0",
            "ROUTINE_CLAUDE_BIN": os.path.join(self.fake, "claude"),
            # 定期実行でない曜日は起動時に止まるため、スキルを名指しする
            "ROUTINE_SKILL": "kanto-event-collector",
            "ROUTINE_GIT_RETRY_DELAY": "0",
        })
        for k, v in extra.items():
            if v is None:
                env.pop(k, None)
            else:
                env[k] = v
        return env

    def run(self, args=(), **extra):
        p = subprocess.run([os.path.join(self.repo, SCRIPT_REL)] + list(args),
                           cwd=self.repo, env=self.env(**extra),
                           capture_output=True, text=True, timeout=100, check=False)
        return p.returncode

    def _lines(self, name):
        try:
            with open(os.path.join(self.fake, name), encoding="utf-8") as f:
                return f.read().splitlines()
        except FileNotFoundError:
            return []

    def claude_calls(self):
        return self._lines("claude-calls")

    def sleeps(self):
        return self._lines("sleeps")

    def git_count(self):
        got = self._lines("git-count")
        return int(got[0]) if got else 0

    def log(self):
        d = os.path.join(self.repo, ".claude", "logs")
        out = ""
        for name in sorted(os.listdir(d) if os.path.isdir(d) else []):
            if name.startswith("routine_"):
                with open(os.path.join(d, name), encoding="utf-8", errors="replace") as f:
                    out += f.read()
        return out

    def close(self):
        shutil.rmtree(self.base, ignore_errors=True)


CHECKS = []


def check(name):
    def deco(fn):
        CHECKS.append((name, fn))
        return fn
    return deco


@check("偽の git が本物より先に使われる（/usr/local/bin に git が無い）")
def _():
    # スクリプトは PATH の先頭に /usr/local/bin を足すので、そこに git があると偽物が効かない
    return not os.path.exists("/usr/local/bin/git") or "/usr/local/bin/git がある"


@check("fetch が失敗し続けると、6回試して終了コード1。収集は始めない")
def _():
    sb = Sandbox()
    try:
        rc = sb.run(FAKE_GIT_FAIL="fetch", FAKE_GIT_FAIL_TIMES="99")
        if rc != 1:
            return f"終了コード {rc}\n{sb.log()[-1500:]}"
        if sb.claude_calls():
            return f"収集を呼んでいる: {sb.claude_calls()}"
        return sb.git_count() == 6 or f"試行回数が {sb.git_count()} 回"
    finally:
        sb.close()


@check("待ち時間の既定は 10・20・40・80・160 秒")
def _():
    sb = Sandbox()
    try:
        _exe(os.path.join(sb.bin, "sleep"), FAKE_SLEEP)
        sb.run(FAKE_GIT_FAIL="fetch", FAKE_GIT_FAIL_TIMES="99", ROUTINE_GIT_RETRY_DELAY=None)
        got = sb.sleeps()
        return got == ["10", "20", "40", "80", "160"] or f"待ちが違う: {got}"
    finally:
        sb.close()


@check("fetch が2回目で成功すれば、先へ進む")
def _():
    sb = Sandbox()
    try:
        sb.run(FAKE_GIT_FAIL="fetch", FAKE_GIT_FAIL_TIMES="1")
        if sb.claude_calls() != ["/weekly-routine kanto-event-collector"]:
            return f"収集を呼んでいない: {sb.claude_calls()}\n{sb.log()[-1500:]}"
        return sb.git_count() >= 2 or f"再試行していない: {sb.git_count()}"
    finally:
        sb.close()


@check("push の事前確認が失敗し続けると、収集を始めない")
def _():
    sb = Sandbox()
    try:
        rc = sb.run(FAKE_GIT_FAIL="push", FAKE_GIT_FAIL_TIMES="99")
        if rc != 1 or sb.claude_calls():
            return f"rc={rc} calls={sb.claude_calls()}"
        return sb.git_count() == 6 or f"試行回数が {sb.git_count()} 回"
    finally:
        sb.close()


@check("repair-routine.sh の push も 6回・10秒始まり")
def _():
    with open(os.path.join(ROOT, ".claude", "scripts", "repair-routine.sh"), encoding="utf-8") as f:
        s = f.read()
    return ('retry="${ROUTINE_GIT_RETRY:-6}"' in s and 'delay="${ROUTINE_GIT_RETRY_DELAY:-10}"' in s) \
        or "回数か待ちの既定が違う"


@check("ワークフローは、収集・修復・調査のスクリプトを exec で呼ぶ")
def _():
    # 取り消しや時間切れのシグナルがステップの先頭のプロセスにだけ届いても、
    # スクリプトの後始末（結果ファイルの上書き）が動くようにする
    for wf, script in (("weekly-collect", "claude-routine.sh"), ("routine-repair", "repair-routine.sh"),
                       ("routine-investigate", "investigate-routine.sh")):
        with open(os.path.join(ROOT, ".github", "workflows", wf + ".yml"), encoding="utf-8") as f:
            text = f.read()
        if f"run: exec .claude/scripts/{script}" not in text:
            return f"{wf}.yml に exec が無い"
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
