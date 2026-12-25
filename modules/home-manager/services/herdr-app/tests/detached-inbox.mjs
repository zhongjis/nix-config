// Run: node --test modules/home-manager/services/herdr-app/tests/detached-inbox.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { watch } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL("../mods/panda-focus/integrations/", import.meta.url));
const pointer = "task=bead-1 agent=worker report=r%3A1 kind=done";
const harnesses = [
  { name: "codex", input: { session_id: "aa-bb", source: "startup" }, ids: "aa-bb||||", args: ["queue", "--thread", "aa-bb", "--message", pointer] },
  { name: "agy", input: { conversationId: "cc-dd", hookEventName: "SessionStart" }, ids: "|cc-dd|||", args: ["agentapi", "send-message", "cc-dd", pointer] },
];

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "detached-inbox-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  const state = join(home, "state");
  await mkdir(bin);
  for (const name of ["cat", "dirname", "jq", "mv", "ps", "python3", "sed", "sh", "tr"]) {
    const path = execFileSync("sh", ["-c", 'command -v "$1"', "sh", name], { encoding: "utf8" }).trim();
    await symlink(path, join(bin, name));
  }
  const fake = (name, script) => writeFile(join(bin, name), `#!/bin/sh\n${name === "orch" ? '[ "$*" != "inbox wait --help" ] || exit 0' : ""}\n${script}\n`, { mode: 0o755 });
  // The Node process plays the foreground harness. Its environment is not used by the hooks.
  const env = {
    PATH: bin, HOME: home, XDG_STATE_HOME: state, HC_TERMINAL_ID: "fixture-terminal", FOREGROUND: String(process.pid), TERMINAL_PID: String(process.pid),
    BEADS_DIR: join(home, "beads"), BEADS_ACTOR: "w-example", ORCH_BEAD: "job-1", PI_SESSION_ID: "inherited-pi", CODEX_THREAD_ID: "inherited-codex",
    CLAUDE_CODE_SESSION_ID: "inherited-claude", ANTIGRAVITY_CONVERSATION_ID: "inherited-agy",
    COPILOT_AGENT_SESSION_ID: "inherited-copilot", ORCH_INBOX_PID: "1",
  };
  await fake("hc", `printf '%s\\n' "$*" >> "$HOME/hc-calls"
if [ "$1" = get ]; then printf '{"foreground":{"pid":%s},"pid":%s}\\n' "$FOREGROUND" "$TERMINAL_PID"; fi`);
  const invoke = (harness, override) => {
    const child = spawnSync(join(bin, "sh"), [join(dir, `${harness.name}.sh`), "--inbox", join(dir, `${harness.name}-inbox-deliver.sh`)], {
      env: { ...env, ORCH_INBOX_VERIFIED: harness.name === "codex" ? "1" : "", ...override }, input: JSON.stringify(harness.input), encoding: "utf8", timeout: 3000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  };
  return { home, bin, state, env, fake, invoke };
}

function written(home, name) {
  // Watch before invoking the hook; no timing assumption about orphan scheduling.
  return new Promise((resolve, reject) => {
    const watcher = watch(home, (_event, filename) => {
      if (filename === name) { clearTimeout(timeout); watcher.close(); resolve(); }
    });
    const timeout = setTimeout(() => { watcher.close(); reject(new Error(`not written: ${name}`)); }, 5000);
  });
}

for (const harness of harnesses) {
  test(`${harness.name}: foreground session starts a detached waiter and delivers one intact pointer`, async (t) => {
    const f = await fixture(t);
    await f.fake(harness.name, `printf '%s\\n' "$@" > "$HOME/delivered"`);
    const sleep = execFileSync("sh", ["-c", 'command -v sleep'], { encoding: "utf8" }).trim();
    await f.fake("orch", `printf '%s\\n' "$1 $2" >> "$HOME/orch-calls"
case "$*" in
  'mode resume') printf 'restored context\\n'; exit 0 ;;
esac
[ "$1 $2 $3" = 'inbox wait --deliver' ] || exit 2
# Block until the hook has exited. An inherited output pipe would hang the hook caller.
while [ ! -f "$HOME/release" ]; do [ -d "$HOME" ] || exit 2; "${sleep}" 0.02; done
printf '%s\\n' "$ORCH_INBOX_PID|$HC_TERMINAL_ID|$HOME|$BEADS_DIR|$BEADS_ACTOR|$ORCH_BEAD|$PATH|\${ORCH_INBOX_VERIFIED:-}" > "$HOME/wait-env"
printf '%s\\n' "$CODEX_THREAD_ID|$ANTIGRAVITY_CONVERSATION_ID|$PI_SESSION_ID|$CLAUDE_CODE_SESSION_ID|$COPILOT_AGENT_SESSION_ID" >> "$HOME/wait-env"
"$4" '${pointer}' && printf done > "$HOME/complete"`);
    const stdout = f.invoke(harness);
    if (harness.name === "codex") assert.equal(JSON.parse(stdout).hookSpecificOutput.additionalContext, "restored context");
    else assert.equal(stdout, "");
    const complete = written(f.home, "complete");
    await writeFile(join(f.home, "release"), "");
    await complete;
    assert.deepEqual((await readFile(join(f.home, "orch-calls"), "utf8")).trimEnd().split("\n"), ["mode resume", "inbox wait"]);
    assert.deepEqual((await readFile(join(f.home, "delivered"), "utf8")).trimEnd().split("\n"), harness.args);
    assert.deepEqual((await readFile(join(f.home, "wait-env"), "utf8")).trimEnd().split("\n"), [
      `${process.pid}|fixture-terminal|${f.home}|${f.env.BEADS_DIR}|w-example|job-1|${f.bin}|${harness.name === "codex" ? "1" : ""}`, harness.ids,
    ]);
  });

  test(`${harness.name}: nested session does not start a waiter or resume mode`, async (t) => {
    const f = await fixture(t);
    await f.fake("orch", 'printf "%s\\n" "$*" >> "$HOME/orch-calls"');
    assert.equal(f.invoke(harness, { FOREGROUND: String(process.pid + 1) }), "");
    assert.deepEqual((await readdir(f.home)).sort(), ["bin", "hc-calls"]);
  });

  test(`${harness.name}: a shell pane without foreground data still gets its resume label`, async t => {
    const f = await fixture(t);
    f.invoke(harness, { FOREGROUND: "null", TERMINAL_PID: String(process.pid + 1) });
    assert.match(await readFile(join(f.home, "hc-calls"), "utf8"), /label fixture-terminal resume=/);
    assert.deepEqual((await readdir(f.home)).sort(), ["bin", "hc-calls"]);
  });

  test(`${harness.name}: direct launch starts a waiter before foreground is populated`, async (t) => {
    const f = await fixture(t);
    await f.fake("orch", `if [ "$1 $2" = 'inbox wait' ]; then printf '%s\\n' "$ORCH_INBOX_PID" > "$HOME/tmp" && mv "$HOME/tmp" "$HOME/owner"; fi`);
    const owner = written(f.home, "owner");
    f.invoke(harness, { FOREGROUND: "null" });
    await owner;
    assert.equal((await readFile(join(f.home, "owner"), "utf8")).trim(), String(process.pid));
  });

  test(`${harness.name}: second SessionStart waits for the previous waiter to stop`, async (t) => {
    const f = await fixture(t);
    const threadField = harness.name === "codex" ? "session_id" : "conversationId";
    const sleep = execFileSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).trim();
    await f.fake("orch", `
[ "$1 $2 $3" = 'inbox wait --deliver' ] || exit 0
case "\${CODEX_THREAD_ID:-$ANTIGRAVITY_CONVERSATION_ID}" in
  ee-ff)
    [ -f "$HOME/stopped" ] || exit 5
    printf second > "$HOME/second"
    ;;
  *)
    trap 'printf stopped > "$HOME/stopped"; exit 143' TERM
    printf first > "$HOME/first"
    while [ -d "$HOME" ]; do "${sleep}" 0.02; done
    ;;
esac`);
    const first = written(f.home, "first");
    f.invoke(harness);
    await first;
    const second = written(f.home, "second");
    f.invoke({ ...harness, input: { ...harness.input, [threadField]: "ee-ff" } });
    await second;
  });

  test(`${harness.name}: delivery returns the provider's failure status`, async (t) => {
    const f = await fixture(t);
    await f.fake(harness.name, "exit 42");
    const result = spawnSync(join(dir, `${harness.name}-inbox-deliver.sh`), [pointer], { env: f.env });
    assert.ifError(result.error);
    assert.equal(result.status, 42);
  });
}

async function instrument(f, behavior = "") {
  // Only instrument the new session leader, not the actual --detach launcher or fake orch.
  await writeFile(join(f.home, "sitecustomize.py"), `
import atexit
import os
from pathlib import Path
import subprocess
import time

home = Path(os.environ["HOME"])
if os.getsid(0) == os.getpid():
    def done():
        (home / "completed").touch()
    atexit.register(done)
${behavior.split("\n").map(line => `    ${line}`).join("\n")}
`);
  return { PYTHONPATH: f.home, PYTHONDONTWRITEBYTECODE: "1" };
}

async function supervise(t, { status, diagnostic = "", retry = false, logFault = "" }) {
  const f = await fixture(t);
  const env = await instrument(f, `
clock = 0
def sleep(seconds):
    global clock
    with (home / "attempts").open("a") as calls:
        calls.write(f"delay {seconds}\\n")
    clock += seconds
time.sleep = sleep
time.monotonic = lambda: clock
${logFault}`);
  await f.fake("orch", `
[ "$1 $2 $3" = 'inbox wait --deliver' ] || exit 2
if [ -f "$HOME/attempts" ]; then
  printf 'wait %s\\n' "$ORCH_INBOX_PID" >> "$HOME/attempts"
  exit 0
fi
printf 'wait %s\\n' "$ORCH_INBOX_PID" > "$HOME/attempts"
${diagnostic ? `printf '%s\\n' '${diagnostic}' >&2` : ""}
exit ${status}`);
  const completed = written(f.home, "completed");
  f.invoke(harnesses[0], env);
  await completed;
  const calls = (await readFile(join(f.home, "attempts"), "utf8")).trimEnd().split("\n");
  const expectedWait = `wait ${process.pid}`;
  if (retry) {
    assert.equal(calls[0], expectedWait);
    assert.equal(calls.at(-1), expectedWait);
    const delays = calls.slice(1, -1).map(call => Number(/^delay (\d+(?:\.\d+)?)$/.exec(call)?.[1]));
    assert.equal(delays.reduce((sum, delay) => sum + delay, 0), 5);
  } else {
    assert.deepEqual(calls, [expectedWait]);
  }
  if (diagnostic && !logFault) {
    const directory = join(f.state, "orch", "inbox");
    const logs = (await readdir(directory)).filter(name => name.startsWith("waiter."));
    assert.equal(logs.length, 1);
    const lines = (await readFile(join(directory, logs[0]), "utf8")).trimEnd().split("\n");
    assert.ok(lines.some(line => line.endsWith(`event=waiter_stderr detail=${diagnostic}`)));
    if (retry) assert.ok(lines.some(line => line.endsWith(`event=waiter_retry status=${status}`)));
    for (const line of lines) assert.match(line, /^\d{4}-\d{2}-\d{2}T\S+ terminal=fixture-terminal thread=aa-bb /);
  }
}

describe("waiter retry", { concurrency: true }, () => {
  for (const status of [1, 4, 129, 130, 131, 137, 139, 143]) {
    test(`status ${status} rearms after a delay`, (t) => supervise(t, {
      status, retry: true, diagnostic: status === 1 ? 'error=failed message="fixture failure"' : "",
    }));
  }
});

for (const [operation, logFault] of [
  ["creation", `import tempfile
def fail(*args, **kwargs):
    raise OSError("fixture: cannot create log")
tempfile.NamedTemporaryFile = fail`],
  ["write", `import tempfile
original = tempfile.NamedTemporaryFile
def fail(line):
    raise OSError("fixture: cannot write log")
def open_file(*args, **kwargs):
    file = original(*args, **kwargs)
    file.write = fail
    return file
tempfile.NamedTemporaryFile = open_file`],
]) {
  test(`log ${operation} failure does not prevent rearming`, t => supervise(t, {
    status: 1, diagnostic: "fixture failure", retry: true, logFault,
  }));
}

test("ownership I/O failure stops and reaps the waiter", async t => {
  const f = await fixture(t);
  const env = await instrument(f, `
original = Path.read_text
def read(path, *args, **kwargs):
    if path.suffix == ".request" and (home / "started").is_file():
        raise PermissionError("fixture: cannot read ownership")
    return original(path, *args, **kwargs)
Path.read_text = read`);
  const sleep = execFileSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).trim();
  await f.fake("orch", `
[ "$1 $2 $3" = 'inbox wait --deliver' ] || exit 2
trap 'printf stopped > "$HOME/stopped"; exit 143' TERM
printf started > "$HOME/started"
while [ -d "$HOME" ]; do "${sleep}" 0.02; done`);
  const completed = written(f.home, "completed");
  f.invoke(harnesses[0], env);
  await completed;
  assert.equal(await readFile(join(f.home, "stopped"), "utf8"), "stopped");
});

test("unsupported orch does not leave a replacement request", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.bin, "orch"), `#!/bin/sh
if [ "$*" = 'inbox wait --help' ]; then
  printf probed > "$HOME/probed"
  exit 2
fi
exit 0
`, { mode: 0o755 });
  const probed = written(f.home, "probed");
  f.invoke(harnesses[0]);
  await probed;
  assert.equal((await readdir(f.home)).includes("state"), false);
});

test("supervisor prunes only expired waiter logs during startup", async (t) => {
  const f = await fixture(t);
  const directory = join(f.state, "orch", "inbox");
  await mkdir(directory, { recursive: true });
  const oldest = new Date(Date.now() - 15 * 86400_000);
  await mkdir(join(directory, "waiter.cannot-unlink"));
  for (const name of ["waiter.old", "keep.old", "waiter.new"]) await writeFile(join(directory, name), "fixture");
  for (const name of ["waiter.cannot-unlink", "waiter.old", "keep.old"]) await utimes(join(directory, name), oldest, oldest);
  await f.fake("orch", 'if [ "$1 $2 $3" = "inbox wait --deliver" ]; then printf started > "$HOME/started"; fi');
  const started = written(f.home, "started");
  f.invoke(harnesses[0]);
  await started;
  const names = await readdir(directory);
  assert.equal(names.includes("waiter.old"), false);
  assert.equal(names.includes("keep.old"), true);
  assert.equal(names.includes("waiter.new"), true);
});

for (const [status, outcome, diagnostic] of [
  [0, "conversation ended"],
  [1, "assignment terminal", 'error=role_denied message="inbox requires a lead"'],
  [2, "usage error", 'error=usage message="fixture usage error"'],
  [5, "duplicate waiter"],
]) {
  test(`waiter stops on ${outcome}`, (t) => supervise(t, { status, diagnostic }));
}
