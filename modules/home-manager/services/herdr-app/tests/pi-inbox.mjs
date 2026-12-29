import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import init from "../mods/panda-focus/integrations/pi.ts";

const first = "task=job-1 agent=worker-a report=reply%3A1 kind=done";
const second = "task=job-2 agent=worker-b report=- kind=terminal_error count=4";
const spawning = channel("tracing:child_process.spawn:start");

function useFakeTimers(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.timers.reset();
    syncBuiltinESMExports();
  });
}

function fixture(t, { foreground = { pid: process.pid }, panePid, labels = {}, mode = "tui", holdTerm = false, localHc = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pi-inbox-"));
  const orch = join(root, "orch");
  const snapshotPath = join(root, "snapshot");
  const snapshot = value => {
    writeFileSync(`${snapshotPath}.next`, value === undefined ? "" : `${JSON.stringify(value)}\n`);
    renameSync(`${snapshotPath}.next`, snapshotPath);
  };
  snapshot({ foreground, pid: panePid, labels });
  const hcDir = localHc ? join(root, ".local/bin") : root;
  if (localHc) mkdirSync(hcDir, { recursive: true });
  writeFileSync(join(hcDir, "hc"), `#!/bin/sh\nif [ "$1" = get ]; then\n  IFS= read -r snapshot < "$HC_SNAPSHOT" || exit 1\n  printf '%s\\n' "$snapshot"\nfi\n`, { mode: 0o755 });
  writeFileSync(orch, `#!${process.execPath}
const { writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const command = process.argv.slice(2).join(" ");
if (command === "mode resume") process.exit(0);
if (command !== "inbox wait") process.exit(2);
const input = createInterface({ input: process.stdin, terminal: false });
if (process.env.HOLD_TERM === "1") {
  process.on("SIGTERM", () => writeFileSync(2, "terminating\\n"));
  writeFileSync(2, "ready\\n");
}
input.once("line", line => {
  const { code, stdout, stderr } = JSON.parse(line);
  writeFileSync(1, stdout);
  writeFileSync(2, stderr);
  if (typeof code === "string") process.kill(process.pid, code);
  else process.exit(code);
});
`, { mode: 0o755 });
  const previousEnv = process.env;
  process.env = {
    HOME: root, PATH: root, USER: "pi-inbox-test", HC_TERMINAL_ID: "pane-1",
    PI_SESSION_ID: "stale-pi", CLAUDE_CODE_SESSION_ID: "stale-claude", CODEX_THREAD_ID: "stale-codex",
    ANTIGRAVITY_CONVERSATION_ID: "stale-agy", COPILOT_AGENT_SESSION_ID: "stale-copilot", BEADS_DIR: join(root, "beads"),
    BEADS_ACTOR: "w-sample", ORCH_BEAD: "task-1",
    HOLD_TERM: holdTerm ? "1" : "0", HC_SNAPSHOT: snapshotPath,
  };
  const commands = [], shortCommands = [], waits = [], messages = [], warnings = [];
  const events = new EventEmitter();
  const observe = ({ process: child, options }) => {
    if (child.spawnfile !== orch && child.spawnfile !== "hc") return;
    const args = child.spawnargs.slice(1);
    commands.push([child.spawnfile, ...args]);
    const closed = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
    if (child.spawnfile !== orch || args.join(" ") !== "inbox wait") {
      shortCommands.push(closed);
      return;
    }
    const env = new Map(options.envPairs.map(pair => {
      const split = pair.indexOf("=");
      return [pair.slice(0, split), pair.slice(split + 1)];
    }));
    let stderr = "";
    child.once("spawn", () => child.stderr.on("data", chunk => {
      stderr += chunk;
      events.emit("stderr");
    }));
    waits.push({
      child, closed, env,
      async finish(code, stdout = "", stderr = "") {
        child.stdin.end(`${JSON.stringify({ code, stdout, stderr })}\n`);
        await closed;
        await setImmediate(); // Let execFile deliver the close result and the adapter consume it.
      },
      async marker(text) {
        const signal = AbortSignal.timeout(2_000);
        while (!stderr.includes(`${text}\n`)) await once(events, "stderr", { signal });
      },
    });
    events.emit("wait");
  };
  spawning.subscribe(observe); // Observe the real ChildProcess; do not replace execFile or kill.
  const handlers = new Map();
  init({
    on: (name, fn) => handlers.set(name, fn),
    sendMessage: (message, options) => messages.push([message, options]),
  });
  t.after(async () => {
    handlers.get("session_shutdown")();
    for (const { child } of waits) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await Promise.all(waits.map(wait => wait.closed));
    await setImmediate();
    await Promise.all(shortCommands);
    spawning.unsubscribe(observe);
    process.env = previousEnv;
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root, commands, waits, messages, warnings, snapshot,
    start: (id = "lead-session", reason = "startup") => handlers.get("session_start")({ reason }, {
      mode, sessionManager: { getSessionId: () => id }, ui: { notify: (...args) => warnings.push(args) },
    }),
    emit: (name) => handlers.get(name)(),
    async wait(index) {
      const signal = AbortSignal.timeout(2_000);
      while (!waits[index]) await once(events, "wait", { signal });
      return waits[index];
    },
    async drain() {
      await setImmediate();
      await Promise.all(shortCommands);
      await setImmediate();
    },
  };
}

test("Pi queues consecutive pointers as follow-up turns and rearms one wait at a time", async (t) => {
  const f = fixture(t);
  await f.start();
  const wait = await f.wait(0);
  assert.equal(wait.env.get("ORCH_INBOX_PID"), String(process.pid));
  assert.equal(wait.env.get("HC_TERMINAL_ID"), "pane-1");
  assert.equal(wait.env.get("PI_SESSION_ID"), "lead-session");
  assert.equal(wait.env.get("HOME"), f.root);
  assert.equal(wait.env.get("BEADS_DIR"), join(f.root, "beads"));
  for (const other of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID", "COPILOT_AGENT_SESSION_ID"]) {
    assert.equal(wait.env.has(other), false);
  }
  assert.equal(f.waits.length, 1);
  await wait.finish(0, `${first}\n`);
  const next = await f.wait(1);
  assert.equal(f.waits.length, 2);
  await next.finish(0, `${second}\n`);
  await f.wait(2);
  assert.equal(f.waits.length, 3);
  assert.deepEqual(f.messages.map(([message, options]) => [message.content, options]), [
    [first, { triggerTurn: true, deliverAs: "followUp" }],
    [second, { triggerTurn: true, deliverAs: "followUp" }],
  ]);
});

for (const [label, options] of [
  ["nested TUI", { foreground: { pid: process.pid + 1 }, panePid: process.pid }],
  ["TUI without a matching PID", { foreground: null, panePid: process.pid + 1 }],
  ["headless run", { mode: "rpc" }],
]) {
  test(`Pi does not start a waiter: ${label}`, async (t) => {
    const f = fixture(t, options);
    await f.start();
    assert.equal(f.waits.length, 0);
  });
}

test("Pi leaves worker eligibility to orch and keeps the waiter out of background jobs", async t => {
  const f = fixture(t, { labels: { orch: "assignment", "orch-context": "orch:worker" } });
  await f.start();
  const wait = await f.wait(0);
  assert.equal(wait.env.get("PATH"), f.root);
  assert.equal(wait.env.get("BEADS_ACTOR"), "w-sample");
  assert.equal(wait.env.get("ORCH_BEAD"), "task-1");
  await wait.finish(0, first);
  await f.wait(1);
  assert.equal(f.messages[0][0].content, first);
  assert.ok(!f.commands.some(args => args.includes("mode") || args.includes("bg=1")));
});

test("Pi keeps hc available to the waiter after compaction when only ~/.local/bin supplies it", async t => {
  const f = fixture(t, { localHc: true });
  await f.start();
  const expected = f.root + ":" + join(f.root, ".local/bin");
  assert.equal((await f.wait(0)).env.get("PATH"), expected);
  await f.emit("session_compact");
  assert.equal((await f.wait(1)).env.get("PATH"), expected);
});

test("Pi recognizes a direct start before Herdr detects the foreground process", async (t) => {
  const f = fixture(t, { foreground: null, panePid: process.pid });
  await f.start();
  assert.equal(f.waits.length, 1);
});

for (const [label, code, stdout, stderr, warns] of [
  ["conversation ended", 0, "", "", false],
  ["released CLI without inbox", 2, "", "No command registered for `inbox`.\nrun: orch --help\n", false],
  ["role denied", 1, first, 'error=role_denied message="inbox requires a lead or worker"', false],
  ["usage error", 2, first, 'error=usage message="invalid invocation"', true],
  ["duplicate waiter", 5, first, "", false],
  ["non-pointer stdout", 0, `${first}\n${second}`, "", true],
]) {
  test(`Pi does not wake or rearm on ${label}`, async (t) => {
    useFakeTimers(t);
    const f = fixture(t);
    await f.start();
    await (await f.wait(0)).finish(code, stdout, stderr);
    await f.emit("agent_end");
    await f.emit("session_compact");
    t.mock.timers.tick(60_000);
    await f.drain();
    assert.equal(f.waits.length, 1);
    assert.deepEqual(f.messages, []);
    assert.equal(f.warnings.length, Number(warns));
  });
}

for (const [code, stderr] of [[1, "temporary read failure"], [143, ""], ["SIGINT", ""]]) {
  test(`Pi delays and retries a recoverable waiter exit (${code}) without waking`, async (t) => {
    useFakeTimers(t);
    const f = fixture(t);
    await f.start();
    await (await f.wait(0)).finish(code, first, stderr);
    assert.equal(f.waits.length, 1);
    assert.deepEqual(f.messages, []);
    if (stderr) assert.match(f.warnings[0][0], /temporary read failure/);
    t.mock.timers.tick(60_000);
    await f.wait(1);
    assert.equal(f.waits.length, 2);
  });
}

test("Pi waits 60 seconds after exit 4 when no turn ends", async (t) => {
  useFakeTimers(t);
  const f = fixture(t);
  await f.start();
  await (await f.wait(0)).finish(4, first);
  t.mock.timers.tick(59_999);
  await f.drain();
  assert.equal(f.waits.length, 1);
  assert.deepEqual(f.messages, []);
  assert.deepEqual(f.warnings, []);
  t.mock.timers.tick(1);
  await f.wait(1);
});

test("Pi rearms an exit-4 waiter as soon as the turn ends, without interrupting a live waiter", async (t) => {
  useFakeTimers(t);
  const f = fixture(t);
  await f.start();
  await (await f.wait(0)).finish(4);
  await f.emit("agent_end");
  const next = await f.wait(1);
  await f.emit("agent_end");
  await f.drain();
  assert.equal(f.waits.length, 2);
  assert.equal(next.child.killed, false);
});

test("Pi retries unreadable foreground lookups after an exit-4 delay", async (t) => {
  useFakeTimers(t);
  const f = fixture(t);
  await f.start();
  f.snapshot(undefined);
  await (await f.wait(0)).finish(4);
  t.mock.timers.tick(60_000);
  await f.drain();
  assert.equal(f.waits.length, 1);
  f.snapshot({ foreground: null }); // A readable response with no PID is not a takeover either.
  t.mock.timers.tick(5_000);
  await f.drain();
  assert.equal(f.waits.length, 1);
  f.snapshot({ pid: process.pid });
  t.mock.timers.tick(5_000);
  await f.wait(1);
});

test("Pi restores a stopped waiter on compaction after regaining the foreground", async (t) => {
  useFakeTimers(t);
  const f = fixture(t);
  await f.start();
  f.snapshot({ foreground: { pid: process.pid + 1 } });
  await (await f.wait(0)).finish(4);
  t.mock.timers.tick(60_000);
  await f.drain();
  await f.emit("session_compact");
  assert.equal(f.waits.length, 1);

  f.snapshot({ pid: process.pid });
  t.mock.timers.tick(60_000);
  await f.drain();
  assert.equal(f.waits.length, 1); // The prior waiter stopped; no retry is pending.

  await f.emit("session_compact");
  const next = await f.wait(1);
  assert.equal(next.env.get("PI_SESSION_ID"), "lead-session");
  assert.deepEqual(f.commands.filter(([file]) => file === join(f.root, "orch")).map(([, ...args]) => args), [
    ["mode", "resume"], ["inbox", "wait"], ["mode", "resume"], ["inbox", "wait"],
  ]);
});

test("Pi restores a stopped waiter at turn end after a stale foreground sample", async (t) => {
  useFakeTimers(t);
  const f = fixture(t);
  await f.start();
  f.snapshot({ foreground: { pid: process.pid + 1 } });
  await (await f.wait(0)).finish(4);
  t.mock.timers.tick(60_000);
  await f.drain();

  await f.emit("agent_end");
  t.mock.timers.tick(5_000);
  await f.drain();
  assert.equal(f.waits.length, 1); // Another foreground process still owns the terminal.

  f.snapshot({ pid: process.pid });
  await f.emit("agent_end");
  t.mock.timers.tick(5_000);
  await f.wait(1);
});

test("Pi starts a missing waiter on compaction after an unreadable startup lookup", async (t) => {
  useFakeTimers(t);
  const f = fixture(t);
  f.snapshot(undefined);
  await f.start();
  assert.equal(f.waits.length, 0);
  f.snapshot({ pid: process.pid });
  await f.emit("session_compact");
  await f.wait(0);
  t.mock.timers.tick(60_000);
  await f.drain();
  assert.equal(f.waits.length, 1);
});

for (const event of ["session_shutdown", "session_start", "session_compact"]) {
  test(`Pi retires a live wait on ${event} before processing more pointers`, async (t) => {
    const f = fixture(t, { holdTerm: true });
    await f.start();
    const prior = await f.wait(0);
    await prior.marker("ready");
    const transition = event === "session_start" ? f.start("next-session", "resume") : f.emit(event);
    await prior.marker("terminating"); // The OS delivered SIGTERM, but the waiter is still alive.
    await f.drain();
    assert.equal(f.waits.length, 1);
    await prior.finish(0, `${first}\n`); // A stale pointer can arrive during teardown.
    await transition;
    assert.deepEqual(f.messages, []);
    if (event === "session_shutdown") {
      assert.equal(f.waits.length, 1);
    } else {
      const next = await f.wait(1);
      if (event === "session_start") assert.equal(next.env.get("PI_SESSION_ID"), "next-session");
      else assert.deepEqual(f.commands.filter(([file]) => file === join(f.root, "orch")).map(([, ...args]) => args), [
        ["mode", "resume"], ["inbox", "wait"], ["mode", "resume"], ["inbox", "wait"],
      ]);
    }
  });
}

test("Pi cancels a pending retry on shutdown", async (t) => {
  useFakeTimers(t);
  const f = fixture(t);
  await f.start();
  await (await f.wait(0)).finish(4);
  f.emit("session_shutdown");
  t.mock.timers.tick(60_000);
  await f.drain();
  assert.equal(f.waits.length, 1);
});
