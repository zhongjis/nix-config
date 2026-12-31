// panda-focus session integrations: after a compaction, an orchestrator terminal (label `orch-context=<script>`)
// gets the script's output back in context; Claude's /clear and Pi's /new end orchestrator mode (`orch epic stop`);
// gets the script's output back in context; every other session start only sets the resume label (Claude and Pi also
// label the model, Pi again on every model switch). Codex sets it
// only from the terminal's own foreground Codex; agy does too. Copilot skips sub-agents, as Claude does.
// Run: nix shell nixpkgs#nodejs nixpkgs#jq --command node --test modules/home-manager/services/herdr-app/tests/session-integrations.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = join(fileURLToPath(new URL(".", import.meta.url)), "../mods/panda-focus/integrations");

// A fake `hc` that records calls and answers `get` with labels; `orchestrator` labels the fake context script.
function fixture(orchestrator, stubOrch = true) {
  const root = mkdtempSync(join(tmpdir(), "panda-session-"));
  const labels = orchestrator ? { "orch-context": join(root, "context.sh") } : { "orch-context": "/nonexistent" };
  writeFileSync(join(root, "labels.json"), JSON.stringify({ labels }));
  writeFileSync(join(root, "hc"), `#!/bin/sh\necho "$*" >> "${root}/calls"\n[ "$1" = get ] && cat "${root}/labels.json"\nexit 0\n`);
  writeFileSync(join(root, "context.sh"), `#!/bin/sh\necho "state for $HC_TERMINAL_ID"\n`);
  chmodSync(join(root, "hc"), 0o755);
  chmodSync(join(root, "context.sh"), 0o755);
  if (stubOrch) writeFileSync(join(root, "orch"), `#!/bin/sh\nexit 0\n`, { mode: 0o755 });
  const env = { ...process.env, HC_TERMINAL_ID: "t1", HOME: root, PATH: `${root}:${process.env.PATH}` };
  return { root, env, calls: () => readFileSync(join(root, "calls"), "utf8") };
}

test("Claude registers the same async wake for SessionStart and Stop", () => {
  const { hooks } = JSON.parse(readFileSync(join(dir, "claude-plugin/hooks/hooks.json")));
  const wake = event => hooks[event].flatMap(group => group.hooks).find(h => h.asyncRewake);
  assert.ok(wake("Stop"));
  assert.deepEqual(wake("SessionStart"), wake("Stop"));
});

const pointer = "task=t agent=a report=r kind=done";

function claudeInbox(t, pid = process.pid) {
  const f = fixture(false);
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const stub = (name, script) => writeFileSync(join(f.root, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  writeFileSync(join(f.root, "labels.json"), JSON.stringify({ foreground: { pid } }));
  Object.assign(f.env, {
    ORCH_INBOX_VERIFIED: "1", PI_SESSION_ID: "parent", HERDR_INBOX_TIMEOUT: join(f.root, "inbox-timeout"),
    XDG_CACHE_HOME: join(f.root, "cache"), XDG_STATE_HOME: join(f.root, "state"),
  });
  delete f.env.OSC7577_TOKEN;
  stub("inbox-timeout", '[ "$1" = --foreground ] && [ "$2" -gt 0 ] || exit 2; shift 2; exec "$@"');
  stub("sleep", `printf 'sleep %s\\n' "$1" >> "$HOME/trace"`);
  stub("orch", `
printf '%s\\n' "$*" >> "$HOME/trace"
[ "$ORCH_INBOX_PID:$CLAUDE_CODE_SESSION_ID:$PI_SESSION_ID" = "${process.pid}:abc-123:" ] || exit 4
[ "$STATUS" != empty ] || exit 0
printf '%s\\n' '${pointer}'
exit "$STATUS"
`);
  const wake = (extra = {}) => spawnSync("bash", [join(dir, "claude-inbox.sh")], {
    env: f.env, encoding: "utf8", timeout: 2000,
    input: JSON.stringify({ session_id: "abc-123", ...extra }),
  });
  return {
    ...f, stub, wake, logDir: join(f.env.XDG_STATE_HOME, "orch/inbox"),
    trace: () => readFileSync(join(f.root, "trace"), "utf8").trim().split("\n"),
  };
}

function claudeWake(t, status, { input, pid } = {}) {
  const f = claudeInbox(t, pid);
  f.env.STATUS = status;
  const result = f.wake(input);
  return { ...result, invoked: existsSync(join(f.root, "trace")) };
}

test("Claude wakes with a pointer from the foreground session", (t) => {
  const result = claudeWake(t, 0);
  assert.equal(result.status, 2);
  assert.equal(result.stderr.trim(), pointer);
});
for (const status of [2, 4, 5, "empty"]) {
  test(`Claude does not wake on waiter result ${status}`, (t) => assert.equal(claudeWake(t, status).status, 0));
}
test("Claude skips nested sessions", (t) => assert.equal(claudeWake(t, 0, { input: { agent_id: "nested" } }).status, 0));
test("Claude skips malformed sessions", (t) => assert.equal(claudeWake(t, 0, { input: { session_id: [123] } }).invoked, false));
test("Claude skips background sessions", (t) => assert.equal(claudeWake(t, 0, { pid: process.pid + 1 }).status, 0));

const claude = (f, source) =>
  execFileSync("sh", [join(dir, "claude.sh")], { env: f.env, input: JSON.stringify({ session_id: "abc-123", source }) }).toString();

for (const status of [1, 129, 130, 131, 137, 139, 143]) {
  test(`Claude retries waiter exit ${status} after a delay and wakes with only the pointer`, (t) => {
    const f = claudeInbox(t);
    f.stub("orch", `
printf '%s\\n' "$*" >> "$HOME/trace"
if [ ! -f "$HOME/attempted" ]; then
  touch "$HOME/attempted"
  echo 'wait failed' >&2
  exit ${status}
fi
printf '%s\\n' '${pointer}'
`);
    const result = f.wake();
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `${pointer}\n`);
    assert.deepEqual(f.trace(), ["inbox wait", "sleep 5", "inbox wait"]);
  });
}

test("Claude logs a stable event, status and correlation fields on every failure line", (t) => {
  const f = claudeInbox(t);
  f.stub("orch", `
if [ ! -f "$HOME/attempted" ]; then
  touch "$HOME/attempted"
  printf 'wait interrupted\\n' >&2
  exit 137
fi
printf 'usage error\\n\\n  detail with \\134 and no final newline' >&2
exit 2
`);
  assert.equal(f.wake().status, 0);
  const [log] = readdirSync(f.logDir);
  const lines = readFileSync(join(f.logDir, log), "utf8").trimEnd().split("\n");
  const records = lines.map((line) => {
    const record = line.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z terminal=t1 thread=abc-123 event=inbox_wait_failed status=(\d+)(?: detail=(.*))?$/);
    assert.ok(record, `Missing failure fields: ${line}`);
    return [Number(record[1]), record[2]];
  });
  assert.deepEqual(records, [
    [137, undefined], [137, "wait interrupted"],
    [2, undefined], [2, "usage error"], [2, ""], [2, "  detail with \\ and no final newline"],
  ]);
});

test("Claude prunes its 14-day inbox logs at startup, leaving recent and other adapters' logs alone", (t) => {
  const f = claudeInbox(t);
  f.env.STATUS = "empty";
  mkdirSync(f.logDir, { recursive: true });
  for (const [name, hours] of [["claude.old", 14 * 24 + 1], ["claude.recent", 14 * 24 - 1], ["waiter.other", 30 * 24]]) {
    const path = join(f.logDir, name);
    writeFileSync(path, "diagnostic");
    const time = new Date(Date.now() - hours * 60 * 60 * 1000);
    utimesSync(path, time, time);
  }
  assert.equal(f.wake().status, 0);
  assert.deepEqual(readdirSync(f.logDir).sort(), ["claude.recent", "waiter.other"]);
});

test("Claude does not retry or wake when the waiter reports role_denied", (t) => {
  const f = claudeInbox(t);
  f.stub("orch", `
printf '%s\\n' "$*" >> "$HOME/trace"
echo 'error=role_denied message=not-assigned' >&2
exit 1
`);
  const result = f.wake();
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(f.trace(), ["inbox wait"]);
});

test("Claude emits a rearm wake on expiry from the supplied timeout executable", (t) => {
  const f = claudeInbox(t);
  f.stub("inbox-timeout", `echo 'timeout' >> "$HOME/trace"; exit 124`);
  const result = f.wake();
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.trim());
  assert.doesNotMatch(result.stderr, /task=\S+ agent=\S+ report=\S+ kind=\S+/);
  assert.deepEqual(f.trace(), ["timeout"]);
});

test("Claude does not look up ownership or wait without the inbox declaration", (t) => {
  const f = claudeInbox(t);
  delete f.env.ORCH_INBOX_VERIFIED;
  assert.equal(f.wake().status, 0);
  assert.equal(existsSync(join(f.root, "calls")), false);
  assert.equal(existsSync(join(f.root, "trace")), false);
});

test("Claude retries a failed foreground lookup before waiting at Stop", (t) => {
  const f = claudeInbox(t);
  f.env.STATUS = "0";
  f.stub("hc", `
if [ ! -f "$HOME/lookup" ]; then
  touch "$HOME/lookup"
  echo 'herdr unavailable' >&2
  exit 1
fi
cat "$HOME/labels.json"
`);
  const result = f.wake({ hook_event_name: "Stop" });
  assert.equal(result.status, 2);
  assert.equal(result.stderr, `${pointer}\n`);
  assert.deepEqual(f.trace(), ["sleep 5", "inbox wait"]);
});

test("Claude consumes the successful synchronous resume marker without repeating resume", (t) => {
  const f = claudeInbox(t);
  const marker = join(f.env.XDG_CACHE_HOME, "orch", `resumed-${process.pid}-abc-123`);
  f.stub("orch", `
printf '%s\\n' "$*" >> "$HOME/trace"
case "$*" in
  'mode resume') echo 'restored context' ;;
  'inbox wait') printf '%s\\n' '${pointer}' ;;
esac
`);
  assert.equal(JSON.parse(claude(f, "resume")).hookSpecificOutput.additionalContext, "restored context");
  assert.equal(existsSync(marker), true);
  const result = f.wake({ source: "resume" });
  assert.equal(result.status, 2);
  assert.equal(result.stderr, `${pointer}\n`);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(f.trace(), ["mode resume", "inbox wait"]);
});

test("Claude retries failed synchronous resume in the async hook before waiting", (t) => {
  const f = claudeInbox(t);
  f.stub("orch", `
printf '%s\\n' "$*" >> "$HOME/trace"
case "$*" in
  'mode resume')
    echo 'resume context, never a wake'
    [ -n "$ORCH_INBOX_PID" ] || exit 1
    if [ ! -f "$HOME/retried" ]; then touch "$HOME/retried"; echo 'resume failed' >&2; exit 1; fi ;;
  'inbox wait') printf '%s\\n' '${pointer}' ;;
esac
`);
  delete f.env.ORCH_INBOX_PID;
  assert.equal(claude(f, "resume"), "");
  const result = f.wake({ source: "resume" });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `${pointer}\n`);
  assert.deepEqual(f.trace(), ["mode resume", "mode resume", "sleep 5", "mode resume", "inbox wait"]);
});

test("Claude stops retrying a resume that another terminal owns", (t) => {
  const f = claudeInbox(t);
  f.stub("orch", `
printf '%s\\n' "$*" >> "$HOME/trace"
echo 'error=conversation_in_use message="conversation already bound to t9"' >&2
exit 1
`);
  mkdirSync(join(f.env.XDG_CACHE_HOME, "orch"), { recursive: true });
  writeFileSync(join(f.env.XDG_CACHE_HOME, "orch", `resumed-${process.pid}-abc-123.failed`), "");
  const result = f.wake({ source: "resume" });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(f.trace(), ["mode resume"]);
});

test("Claude's hook ends with its harness while Herdr is unavailable", (t) => {
  const f = claudeInbox(t);
  // The first lookup outlives the harness. The cap ends a leaked hook so the test fails instead of hanging.
  f.stub("hc", `
touch "$HOME/started"
while kill -0 "$ORCH_INBOX_PID" 2>/dev/null; do /bin/sh -c :; done
echo lookup >> "$HOME/trace"
[ "$(wc -l < "$HOME/trace")" -lt 20 ] || { echo '{"pid":1}'; exit 0; }
exit 1
`);
  const harness = `
const child = require("node:child_process").spawn("bash", [process.argv[1]], { stdio: ["pipe", "inherit", "inherit"] });
child.stdin.end('{"session_id":"abc-123"}');
setInterval(() => { if (require("node:fs").existsSync(process.env.HOME + "/started")) process.exit(); }, 10);
`;
  // The hook holds the output pipes, so this returns once both have ended.
  spawnSync(process.execPath, ["-e", harness, join(dir, "claude-inbox.sh")], { env: f.env, encoding: "utf8", timeout: 5000 });
  assert.deepEqual(f.trace(), ["lookup", "sleep 5"]);
});

test("claude: compaction on an orchestrator terminal injects the script output", () => {
  const f = fixture(true);
  const out = JSON.parse(claude(f, "compact"));
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(out.hookSpecificOutput.additionalContext, "state for t1");
  assert.match(f.calls(), /label t1 resume=claude --resume abc-123/);
});

test("claude: a session start labels the model it reports", () => {
  const f = fixture(false);
  execFileSync("sh", [join(dir, "claude.sh")], { env: f.env, input: JSON.stringify({ session_id: "abc-123", source: "startup", model: "claude-opus-5-5" }) });
  assert.match(f.calls(), /label t1 model=claude-opus-5-5/);
  const g = fixture(false);
  claude(g, "startup");
  assert.doesNotMatch(g.calls(), /model=/);
});

test("claude: startup prints nothing, a compaction without the label too", () => {
  const f = fixture(false);
  assert.equal(claude(f, "startup"), "");
  writeFileSync(join(f.root, "labels.json"), JSON.stringify({ labels: {} }));
  assert.equal(claude(f, "compact"), "");
  assert.match(f.calls(), /resume=claude --resume abc-123/);
});

for (const role of ["orchestrator", "worker"]) for (const mode of ["path", "profile", "missing"]) {
  test(`claude and pi: orch:${role} context (${mode})`, async () => {
    const f = fixture(false, false);
    f.env.USER = "herdr-test-nobody";
    writeFileSync(join(f.root, "labels.json"), JSON.stringify({ labels: { "orch-context": `orch:${role}` } }));
    // Keep hc and jq available while excluding any installed orch. Nix also supplies cat and sed through PATH.
    for (const tool of ["jq", "cat", "sed"]) {
      const path = execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", tool]).toString().trim();
      symlinkSync(path, join(f.root, tool));
    }
    f.env.PATH = `${f.root}:/bin`;
    if (mode !== "missing") {
      const bin = mode === "profile" ? join(f.root, ".nix-profile/bin") : f.root;
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "orch"), `#!/bin/sh\necho "$*" >> "${f.root}/orch-calls"\necho 'restored CLI context'\n`);
      chmodSync(join(bin, "orch"), 0o755);
    }
    const output = claude(f, "compact");
    if (mode === "missing") assert.equal(output, "");
    else assert.equal(JSON.parse(output).hookSpecificOutput.additionalContext, "restored CLI context");
    const saved = { ...process.env };
    Object.assign(process.env, f.env);
    const handlers = {};
    try {
      const { default: init } = await import(`${pathToFileURL(join(dir, "pi.ts")).href}?${role}-${mode}`);
      init({ on: (event, fn) => { handlers[event] = fn; } });
      handlers.session_compact();
      const result = await handlers.before_agent_start();
      if (mode === "missing") assert.equal(result, undefined);
      else {
        assert.equal(result.message.content, "restored CLI context");
        const command = role === "worker" ? "agent context" : "epic context";
        assert.deepEqual(readFileSync(join(f.root, "orch-calls"), "utf8").trim().split("\n"),
          role === "worker" ? [command, command] : ["mode resume", command, command]);
      }
    } finally {
      process.env = saved;
    }
  });
}

const MISSING = (path) => `Orchestrator context script missing: ${path}. Run orch epic status --live before acting.`;

for (const role of ["orchestrator", "worker"]) {
  test(`claude /clear and pi /new: orch:${role} ${role === "orchestrator" ? "stops orchestrator mode" : "is left alone"}`, async () => {
    const f = fixture(false);
    writeFileSync(join(f.root, "labels.json"), JSON.stringify({ labels: { "orch-context": `orch:${role}` } }));
    writeFileSync(join(f.root, "orch"), `#!/bin/sh\necho "$*" >> "${f.root}/orch-calls"\necho 'unexpected output'\n`);
    chmodSync(join(f.root, "orch"), 0o755);
    const orchCalls = () => { try { return readFileSync(join(f.root, "orch-calls"), "utf8").trim().split("\n"); } catch { return []; } };
    assert.equal(claude(f, "clear"), "");
    assert.match(f.calls(), /label t1 resume=claude --resume abc-123/);
    const saved = { ...process.env };
    Object.assign(process.env, f.env);
    const handlers = {};
    try {
      const { default: init } = await import(`${pathToFileURL(join(dir, "pi.ts")).href}?new-${role}`);
      init({ on: (event, fn) => { handlers[event] = fn; } });
      await handlers.session_start({ reason: "new" }, { mode: "tui", sessionManager: { getSessionId: () => "s-2" } });
      await handlers.session_start({ reason: "startup" }, { mode: "tui", sessionManager: { getSessionId: () => "s-3" } });
    } finally {
      process.env = saved;
    }
    assert.deepEqual(orchCalls(), role === "orchestrator" ? ["epic stop", "epic stop", "mode resume"] : []);
    // The resume label is written in the background; a new session still gets it.
    for (let i = 0; i < 50 && !/resume=pi --session s-2/.test(f.calls()); i++) await new Promise((r) => setTimeout(r, 40));
    assert.match(f.calls(), /label t1 resume=pi --session s-2/);
  });
}

test("claude: compaction with a missing or non-executable script says so", () => {
  const f = fixture(false);
  assert.equal(JSON.parse(claude(f, "compact")).hookSpecificOutput.additionalContext, MISSING("/nonexistent"));
  const g = fixture(true);
  chmodSync(join(g.root, "context.sh"), 0o644);
  assert.equal(JSON.parse(claude(g, "compact")).hookSpecificOutput.additionalContext, MISSING(join(g.root, "context.sh")));
  // A directory has the x bit too, but runs nothing.
  const h = fixture(false), folder = join(h.root, "a-folder");
  mkdirSync(folder);
  writeFileSync(join(h.root, "labels.json"), JSON.stringify({ labels: { "orch-context": folder } }));
  assert.equal(JSON.parse(claude(h, "compact")).hookSpecificOutput.additionalContext, MISSING(folder));
});

// codex.sh's parent is this test process: it plays the terminal's foreground Codex, or a nested one.
const codex = (f, fg) => {
  writeFileSync(join(f.root, "labels.json"), JSON.stringify({ foreground: { pid: fg } }));
  execFileSync("sh", [join(dir, "codex.sh")], { env: f.env, input: JSON.stringify({ session_id: "01a1-ec05", source: "startup" }) });
  try {
    return f.calls();
  } catch {
    return "";
  }
};

test("codex: the terminal's own Codex labels its resume line", () => {
  assert.match(codex(fixture(false), process.pid), /label t1 resume=codex --no-daemon resume 01a1-ec05/);
});

test("codex: a nested codex exec leaves the label alone", () => {
  assert.doesNotMatch(codex(fixture(false), process.pid + 1), /label/);
});

// A /btw or /side chat fires SessionStart in the main conversation's process. `header` is its rollout's first line.
for (const [name, source, header, claims] of [
  ["new main without a transcript", "startup", null, true],
  ["cleared main without a transcript", "clear", null, true],
  ["resumed main", "resume", { thread_source: "user" }, true],
  ["compacted main", "compact", { thread_source: "user" }, true],
  ["main from before thread_source", "resume", {}, true],
  ["ordinary fork", "fork", { thread_source: "user" }, true],
  ["saved side chat", "fork", { thread_source: "tui_side_chat", attached_thread: true }, false],
  ["resumed side chat", "resume", { thread_source: "tui_side_chat", attached_thread: true }, false],
  ["compacted side chat", "compact", { thread_source: "tui_side_chat", attached_thread: true }, false],
  ["temporary side chat", "fork", null, false],
  ["compacted temporary side chat", "compact", null, false],
  ["another session's transcript", "fork", { id: "other", thread_source: "user" }, false],
  ["unreadable transcript", "fork", "missing", false],
]) {
  test(`codex: ${name} ${claims ? "claims the terminal" : "leaves the terminal alone"}`, () => {
    const f = fixture(false), id = "01a1-ec05", transcript = join(f.root, "a rollout.jsonl");
    writeFileSync(join(f.root, "labels.json"), JSON.stringify({ foreground: { pid: process.pid } }));
    // Later lines can carry a parent's history, so only the first one counts.
    if (header && header !== "missing") {
      const lines = [{ type: "session_meta", payload: { id, ...header } }, { type: "session_meta", payload: { id, thread_source: claims ? "tui_side_chat" : "user" } }];
      writeFileSync(transcript, lines.map((line) => JSON.stringify(line) + "\n").join(""));
    }
    const input = JSON.stringify({ session_id: id, source, transcript_path: header && transcript });
    const out = execFileSync("sh", [join(dir, "codex.sh")], { env: f.env, input }).toString();
    if (claims) assert.match(f.calls(), /label t1 resume=codex --no-daemon resume 01a1-ec05/);
    else {
      assert.equal(out, "");
      assert.equal(existsSync(join(f.root, "calls")), false);
    }
  });
}

// agy.sh's parent is this test process: it plays the terminal's foreground agy, or a nested one.
const agy = (f, fg) => {
  writeFileSync(join(f.root, "labels.json"), JSON.stringify({ foreground: { pid: fg } }));
  execFileSync("sh", [join(dir, "agy.sh")], { env: f.env, input: JSON.stringify({ conversationId: "ff97-8260", hookEventName: "SessionStart" }) });
  try {
    return f.calls();
  } catch {
    return "";
  }
};

test("agy: the terminal's own agy labels its resume line", () => {
  assert.match(agy(fixture(false), process.pid), /label t1 resume=agy --conversation=ff97-8260/);
});

test("agy: a nested agy leaves the label alone", () => {
  assert.doesNotMatch(agy(fixture(false), process.pid + 1), /label/);
});

const copilot = (f, input) => {
  execFileSync("sh", [join(dir, "copilot.sh")], { env: f.env, input: JSON.stringify(input) });
  try {
    return f.calls();
  } catch {
    return "";
  }
};

test("copilot: a session start labels its resume line", () => {
  assert.match(copilot(fixture(false), { session_id: "c0f1-0e", source: "startup" }), /label t1 resume=copilot --resume=c0f1-0e/);
});

test("copilot: a sub-agent leaves the label alone", () => {
  assert.doesNotMatch(copilot(fixture(false), { session_id: "c0f1-0e", agent_id: "a1" }), /label/);
});

test("agy and copilot: outside herdr they do nothing", () => {
  const f = fixture(false);
  const env = { ...f.env, HC_TERMINAL_ID: "" };
  execFileSync("sh", [join(dir, "agy.sh")], { env, input: JSON.stringify({ conversationId: "ff97-8260" }) });
  execFileSync("sh", [join(dir, "copilot.sh")], { env, input: JSON.stringify({ session_id: "c0f1-0e" }) });
  assert.throws(() => f.calls());
});

test("pi: the first turn after a compaction carries the script output, once", async () => {
  const f = fixture(true);
  const saved = { ...process.env };
  Object.assign(process.env, f.env);
  const handlers = {};
  try {
    const { default: init } = await import(`${pathToFileURL(join(dir, "pi.ts")).href}?${Date.now()}`);
    init({ on: (event, fn) => { handlers[event] = fn; } });
    assert.equal(await handlers.before_agent_start(), undefined);
    handlers.session_compact();
    const result = await handlers.before_agent_start();
    assert.deepEqual(result, { message: { customType: "herdr-orchestrator-state", content: "state for t1", display: false } });
    assert.equal(await handlers.before_agent_start(), undefined);
  } finally {
    process.env = saved;
  }
});

test("pi: a missing script is named in the message after a compaction", async () => {
  const f = fixture(false);
  const saved = { ...process.env };
  Object.assign(process.env, f.env);
  const handlers = {};
  try {
    const { default: init } = await import(`${pathToFileURL(join(dir, "pi.ts")).href}?${Date.now()}b`);
    init({ on: (event, fn) => { handlers[event] = fn; } });
    handlers.session_compact();
    assert.deepEqual(await handlers.before_agent_start(), { message: { customType: "herdr-orchestrator-state", content: MISSING("/nonexistent"), display: false } });
    // A directory has the x bit too, but runs nothing.
    const folder = join(f.root, "a-folder");
    mkdirSync(folder);
    writeFileSync(join(f.root, "labels.json"), JSON.stringify({ labels: { "orch-context": folder } }));
    handlers.session_compact();
    assert.deepEqual(await handlers.before_agent_start(), { message: { customType: "herdr-orchestrator-state", content: MISSING(folder), display: false } });
  } finally {
    process.env = saved;
  }
});

test("pi: session start and every model switch label the model", async () => {
  const f = fixture(false);
  const saved = { ...process.env };
  Object.assign(process.env, f.env);
  const handlers = {};
  try {
    const { default: init } = await import(`${pathToFileURL(join(dir, "pi.ts")).href}?${Date.now()}c`);
    init({ on: (event, fn) => { handlers[event] = fn; } });
    const ctx = { mode: "tui", sessionManager: { getSessionId: () => "s-1" }, model: { provider: "openai", id: "gpt-6" } };
    handlers.session_start({}, ctx);
    handlers.model_select({ model: { provider: "google", id: "gemini-3" } }, ctx);
    handlers.model_select({ model: { provider: "google", id: "gemini-4" } }, { mode: "rpc" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const calls = f.calls();
    assert.match(calls, /label t1 resume=pi --session s-1/);
    assert.match(calls, /label t1 model=openai\/gpt-6/);
    assert.match(calls, /label t1 model=google\/gemini-3/);
    assert.doesNotMatch(calls, /gemini-4/);
  } finally {
    process.env = saved;
  }
});

test("pi: tracks running bg_run tasks in the bg label and clears on completion or shutdown", async () => {
  const f = fixture(false);
  const saved = { ...process.env };
  Object.assign(process.env, f.env);
  const handlers = {};
  const bus = {};
  try {
    const { default: init } = await import(`${pathToFileURL(join(dir, "pi.ts")).href}?${Date.now()}bg`);
    init({
      on: (event, fn) => { handlers[event] = fn; },
      events: { on: (event, fn) => { bus[event] = fn; } },
    });
    const ctx = { mode: "tui", sessionManager: { getSessionId: () => "s-bg" } };
    handlers.session_start({}, ctx);
    // Out-of-order terminal event before tool_result must not leak a count.
    bus["pi-background-tasks:terminal:v1"]({ task: { id: "early" } });
    handlers.tool_result({ toolName: "bg_run", isError: false, details: { task: { id: "early", status: "running" } } });
    handlers.tool_result({ toolName: "bg_run", isError: false, details: { task: { id: "t-1", status: "running" } } });
    handlers.tool_result({ toolName: "bg_run", isError: false, details: { task: { id: "t-2", status: "running" } } });
    bus["pi-background-tasks:terminal:v1"]({ task: { id: "t-1" } });
    handlers.session_shutdown();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const bgCalls = f.calls().trim().split("\n").filter((line) => /label t1 bg=/.test(line));
    assert.deepEqual(bgCalls, [
      "label t1 bg=",
      "label t1 bg=1",
      "label t1 bg=2",
      "label t1 bg=1",
      "label t1 bg=",
    ]);
  } finally {
    process.env = saved;
  }
});

test("osc7577: reports are signed as herdr-core checks them (its published test vector)", () => {
  const out = execFileSync("sh", ["-c", `. "${join(dir, "osc7577.sh")}"; osc7577_report 74877 1795543200 "argv=$(osc7577_argv nvim -S /home/user/.local/state/nvim/sessions/8f2c1d.vim)"`],
    { env: { ...process.env, OSC7577_TOKEN: "dummy-token-replace-me" } }).toString();
  assert.equal(out, "\x1b]7577;pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt"
    + ":mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b\x1b\\");
});

test("a new conversation detaches the old owner and resume restores settings without dispatch", async () => {
  const f = fixture(false);
  writeFileSync(join(f.root, "labels.json"), JSON.stringify({ labels: { "orch-context": "orch:orchestrator", "orch-owner": "conv-old" } }));
  writeFileSync(join(f.root, "orch"), `#!/bin/sh
echo "$*" >> "${f.root}/orch-calls"
echo "saved settings"
`, { mode: 0o755 });
  assert.equal(claude(f, "clear"), "");
  assert.equal(readFileSync(join(f.root, "orch-calls"), "utf8").trim(), "mode resume");
  assert.equal(JSON.parse(claude(f, "resume")).hookSpecificOutput.additionalContext, "saved settings");
  const saved = { ...process.env };
  Object.assign(process.env, f.env);
  const handlers = {};
  try {
    const { default: init } = await import(`${pathToFileURL(join(dir, "pi.ts")).href}?conversation`);
    init({ on: (name, fn) => { handlers[name] = fn; } });
    const ctx = { mode: "tui", sessionManager: { getSessionId: () => "s-new" } };
    await handlers.session_start({ reason: "new" }, ctx);
    await handlers.session_start({ reason: "resume" }, ctx);
    assert.equal((await handlers.before_agent_start()).message.content, "saved settings");
    assert.equal(await handlers.before_agent_start(), undefined);
  } finally {
    process.env = saved;
  }
  codex(f, process.pid);
  assert.deepEqual(readFileSync(join(f.root, "orch-calls"), "utf8").trim().split("\n"), Array(5).fill("mode resume"));
});

test("Agy and Copilot resume with only the initiating harness ID and ignore nested launches", () => {
  const f = fixture(false);
  f.env.CODEX_THREAD_ID = "inherited";
  writeFileSync(join(f.root, "orch"), `#!/bin/sh
echo "$*|$ANTIGRAVITY_CONVERSATION_ID|$COPILOT_AGENT_SESSION_ID|$CODEX_THREAD_ID" >> "${f.root}/ids"
`, { mode: 0o755 });
  agy(f, process.pid);
  agy(f, process.pid + 1);
  copilot(f, { session_id: "a0b1-0e" });
  writeFileSync(join(f.root, "labels.json"), JSON.stringify({ foreground: { pid: process.pid } }));
  copilot(f, { session_id: "c0f1-0e" });
  assert.deepEqual(readFileSync(join(f.root, "ids"), "utf8").trim().split("\n"), [
    "mode resume|ff97-8260||", "mode resume||c0f1-0e|",
  ]);
});

test("Claude clear always saves the new resume command even when orch cannot release the old route", () => {
  const f = fixture(false);
  writeFileSync(join(f.root, "labels.json"), JSON.stringify({ labels: { "orch-owner": "conv-old" } }));
  writeFileSync(join(f.root, "orch"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assert.throws(() => claude(f, "clear"), { status: 1 });
  assert.match(f.calls(), /label t1 resume=claude --resume abc-123/);
  assert.doesNotMatch(f.calls(), /orch-owner=/);
});
