// panda-focus session integrations: after a compaction, an orchestrator terminal (label `orch-context=<script>`)
// gets the script's output back in context; Claude's /clear and Pi's /new end orchestrator mode (`orch epic stop`);
// gets the script's output back in context; every other session start only sets the resume label (Claude and Pi also
// label the model, Pi again on every model switch). Codex sets it
// only from the terminal's own foreground Codex; agy does too. Copilot skips sub-agents, as Claude does.
// Run: nix shell nixpkgs#nodejs nixpkgs#jq --command node --test modules/home-manager/services/herdr-app/tests/session-integrations.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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

const claude = (f, source) =>
  execFileSync("sh", [join(dir, "claude.sh")], { env: f.env, input: JSON.stringify({ session_id: "abc-123", source }) }).toString();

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
          [command, command]);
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
