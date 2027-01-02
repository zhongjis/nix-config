// panda-focus checks: settled agents retire on every settle, "closing" shows only while exiting, snooze, reboot resumes,
// hibernated workers keep their identity, orchestrator summaries, the ticker and the keys.
// Run: nix shell nixpkgs#nodejs --command node --test modules/home-manager/services/herdr-app/tests/panda-focus.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const dir = path.join(__dirname, "../mods/panda-focus");

// A stand-in for gpui elements: records ids, children, handlers.
function element() {
  const node = { key: null, items: [], handlers: {} };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "when") { if (args[0]) args[1](proxy); }
      else if (key === "child") node.items.push(args[0]);
      else if (key === "children") node.items.push(...args[0]);
      else if (key === "id") node.key = args[0];
      else if (key.startsWith("on_")) node.handlers[key === "on_mouse_down" ? `${key}:${args[0]}` : key] = args.at(-1);
      return proxy;
    };
  } });
  return proxy;
}
const find = (node, id) => {
  if (!node || typeof node !== "object") return null;
  if (node.key === id) return node;
  for (const c of node.items) { const hit = find(c, id); if (hit) return hit; }
  return null;
};
const texts = (node) => typeof node === "string" ? [node] : node && typeof node === "object" ? node.items.flatMap(texts) : [];

function fixture(props = {}, shared = {}) {
  const f = { pressed: {}, now: 1000, shared, rows: [], terms: [], panes: [], jobs: [], hc: [], notes: [], overlays: [], calls: [], timers: [], every: [], data: new Map(), win: { visible: true, active: true } };
  const cx = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }), spawn: (fn) => f.jobs.push(fn), sleep: async () => {},
    timer: { every: (ms, fn) => { f.every.push([ms, fn]); return {}; }, after: (ms, fn) => { f.timers.push([ms, fn]); return { cancel() {} }; } } };
  const RealDate = Date;
  const FakeDate = class extends RealDate { constructor(...a) { super(...(a.length ? a : [f.now])); } static now() { return f.now; } };
  const env = {
    View: class {}, div: element, image: element, svg: element, v_flex: element, h_flex: element,
    Scrollbar: { vertical: element }, ScrollHandle: { new: () => ({ scroll_to_item() {} }) }, Date: FakeDate, checking: () => false,
    Input: { new: element }, InputState: { new: () => {
      let value = "";
      const events = {};
      return { value: () => value, set_value: (v) => { value = v; events.change?.({}, cx); },
        on: (name, handler) => { events[name] = handler; },
        focus: () => { f.searchFocused = true; events.focus({}, cx); }, blur: () => events.blur({}, cx),
        submit: () => events.submit({}, cx) };
    } },
    spaces: () => [{ id: "s1", tabs: [] }],
    localStorage: { getItem: (k) => f.data.get(k) ?? null, setItem: (k, v) => f.data.set(k, v) },
    agents: () => f.rows, terminals: () => [...f.terms], panes: () => f.panes, window: () => f.win,
    focused: () => f.focus ?? null, theme: () => ({}), settings: () => ({}), props: () => props, layout: () => ({}),
    shared: (k) => f.shared[k] ?? null, setShared: (k, v) => { f.shared[k] = v; }, setAgentOrder() {}, run: (...a) => f.calls.push(a), notify: (n) => f.notes.push(n),
    openOverlay: (o) => f.overlays.push(o), closeOverlay() {},
    beadsDir: async () => "/beads", fleetMark: async () => f.mark ?? null, loadSummaries: async (orchs, dir) => { f.asked = [orchs, dir]; if (f.failRead) throw new Error("locked"); return f.sessions ?? new Map(); },
    statusMs: async (a) => f.liveMs?.[a] ?? null, home: () => "/h", appHome: () => "/a",
    exec: async (command) => ({ code: command === "test" && f.hasFolder ? 0 : 1 }), readTextFile: async () => null, writeTextFile: async () => {},
    nextCommand: () => new Promise((resolve) => { f.deliverCommand = resolve; }),
    hc: async (args) => {
      f.hc.push(args);
      await f.onHc?.(args);
      const t = f.get?.[args[1]] ?? f.terms.find((t) => t.address === args[1]);
      // As the core: the terminal, or its not_found. A terminal's status there is the report terminals() has apart.
      if (args[0] === "get") return t ? { code: 0, stdout: JSON.stringify(f.get?.[args[1]] ?? { ...t, status: t.report ?? null }) } : { code: 3, stdout: "" };
      // `afterKeys`: the agent exits on its last exit key, and says this.
      if (args[0] === "keys" && f.afterKeys) {
        const n = (f.pressed[args[1]] = (f.pressed[args[1]] ?? 0) + 1);
        if (n >= (["claude-code", "copilot"].includes((t.report ?? t.status)?.app) ? 2 : 1)) { t.state = "finished"; f.screen = f.afterKeys; }
      }
      return args[0] === "read" ? { code: 0, stdout: f.screen ?? "" } : { code: 0, stdout: "" };
    },
  };
  const strip = (s) => s.replace(/^import .*;\r?\n/gm, "").replace(/export ((?:async )?function|const|class) /g, "$1 ");
  const src = ["tree", "terminal", "events", "words", "tasks", "name", "clock", "exit", "closed"].map((m) => strip(fs.readFileSync(path.join(dir, `${m}.js`), "utf8"))).join("")
    + strip(fs.readFileSync(path.join(dir, "main.js"), "utf8")).replace("export default class", "globalThis.Mod = class");
  f.env = env;
  vm.runInContext(src, vm.createContext(env));
  f.chrome = () => {
    env.updates = () => ({ app: {} });
    const src = strip(fs.readFileSync(path.join(dir, "../panda-chrome/main.js"), "utf8")).replace("export default class", "return class");
    const Chrome = vm.runInContext(`(() => { ${src} })()`, env);
    return new Chrome();
  };
  f.mod = new env.Mod(); f.mod.init({}, cx);
  f.jobs.pop()?.(cx); // command loop parks at nextCommand(); it is not a drainable job
  f.command = async (command) => { f.deliverCommand(command); await new Promise(setImmediate); };
  f.jobs.length = 0; // the start-up passes (installs, sessions) aren't under test
  f.click = (tree, id) => find(tree, id).handlers.on_click({}, cx);
  f.popup = () => {
    const popup = fixture({ ...f.overlays.at(-1).props, overlay: "popup" }, f.shared);
    popup.render();
    return popup;
  };
  f.add = (address, status = "idle", app = "claude-code") => {
    const row = { address, status, app, space: "s1", pane: `p-${address}`, program: {}, focused: false };
    f.rows.push(row);
    f.terms.push({ address, state: "live", status, report: { app, state: status }, foreground: { name: app, pid: f.terms.length + 1 }, status_ms: 100, turn: 0, labels: {} });
    return row;
  };
  f.render = (now = f.now) => { f.now = now; return (f.tree = f.mod.render(cx)); };
  f.drain = async () => { while (f.jobs.length) await f.jobs.shift()(cx); };
  // The core answers labels as `hc label` would.
  f.land = async () => { await f.drain(); for (const [cmd, addr, ...kv] of f.hc) if (cmd === "label") for (const s of kv) { const [k, v] = s.split("="); f.terms.find((t) => t.address === addr).labels[k] = v; } };
  f.cx = cx;
  // The sidebar's 2s timers; a terminal whose agent came up on `line`'s session.
  f.tick = (now = f.now) => { f.now = now; for (const [ms, fn] of f.every) if (ms === 2000 && !/STARTUP/.test(fn)) fn(cx); };
  f.up = (address, line) => f.terms.push({ address, state: "live", status: "idle", foreground: { name: "pi" }, labels: { resume: line } });
  f.keys = () => f.hc.filter((x) => x[0] === "keys").length;
  f.closed = () => f.shared["panda-focus.closed"] ?? [];
  f.ran = (name) => f.calls.filter(([c]) => c === name);
  f.pickSnooze = (address, until = 5000, more = {}) => { f.shared["panda-focus.snooze"] = { address, until, at: f.now, ...more }; f.render(); };
  return f;
}

test("settling again retires again; 'closing' only while it runs", async () => {
  const f = fixture(), a = f.add("A"); a.focused = true;
  f.render(); f.mod.open = true;
  f.mod.settleKey(f.cx); f.render(); // the label is pending; retire() is under way
  assert.ok(texts(find(f.tree, "slim-A")).includes("closing"));
  await f.land(); f.render(); // no resume line appeared: left open
  assert.equal(f.notes.at(-1).title, "Settled, still running");
  assert.ok(!texts(find(f.tree, "slim-A")).includes("closing"), "a failed exit doesn't read closing forever");
  // New work brings it back (unsettled), then it's settled once more.
  f.terms[0].turn = 1; f.render(); await f.land(); f.render();
  assert.equal(f.terms[0].labels.settled, "");
  const keys = () => f.hc.filter((x) => x[0] === "keys").length, before = keys();
  f.mod.settleKey(f.cx);
  assert.ok(f.mod.exits.has("A"), "the second settle exits it again");
  await f.land();
  assert.equal(keys(), before + 2);
});

const COPILOT = "copilot --resume=04bce0cf-eb35-4fc0-b272-dc318df6d423";

test("settling Copilot exits it and keeps its resume line as a closed row", async () => {
  const f = fixture(), a = f.add("A", "done", "copilot"); a.focused = true;
  f.panes.push({ pane: "p-A", terminal: "A", tab: "tb1" });
  f.env.spaces = () => [{ id: "s1", tabs: [{ id: "tb0", panes: 1 }, { id: "tb1", panes: 1 }] }];
  f.afterKeys = `Resume     ${COPILOT}`;
  f.render(); f.mod.settleKey(f.cx); await f.land();
  assert.deepEqual(f.hc.filter((x) => x[0] === "keys").map((x) => x[2]), ["ctrl+c", "ctrl+c"]);
  assert.equal(f.shared["panda-focus.closed"][0].argv.join(" "), COPILOT);
  assert.ok(f.calls.some(([c, o]) => c === "pane.close" && o.pane === "p-A"));
});

test("Clean up > Close all empties the Settled shelf: agents freed without a row, closed rows forgotten, leftover shells closed", async () => {
  const f = fixture({}, { "panda-focus.closed": [{ key: "old", title: "old", argv: ["pi"], at: 1 }] });
  f.env.spaces = () => [{ id: "s1", active: true, tabs: [{ id: "now", active: true, panes: 1 }, { id: "tb1", panes: 1 }, { id: "tb2", panes: 1 }] }];
  const a = f.add("A", "done", "copilot"); a.tab = "tb1"; f.terms[0].labels.settled = "500:0";
  // A shell whose settled agent is gone: no agent row, only the label.
  f.terms.push({ address: "S", state: "live", status: null, turn: 0, labels: { settled: "400:0" } });
  f.panes.push({ pane: "p-A", terminal: "A", tab: "tb1" }, { pane: "p-S", terminal: "S", tab: "tb2" });
  f.afterKeys = `Resume     ${COPILOT}`;
  f.get = { S: { state: "live", foreground: { name: "zsh" } } };
  f.render(); f.mod.open = true; f.render();
  assert.ok(texts(find(f.tree, "settled-cleanup")).includes("Clean up 3 ⌄"));
  f.click(f.tree, "settled-cleanup");
  const menu = f.popup();
  menu.click(menu.tree, "cleanup-settled"); menu.render();
  menu.click(menu.tree, "cleanup-all"); f.render(); await f.land();
  assert.deepEqual(f.shared["panda-focus.closed"], []);
  const closed = f.calls.filter(([c]) => c === "pane.close").map(([, o]) => o.pane).sort();
  assert.deepEqual(closed, ["p-A", "p-S"]);
});

test("a snoozed agent waits on the Snoozed shelf until its time", async () => {
  const f = fixture(); f.add("A"); f.add("B");
  f.terms[0].labels.snoozed = "5000:900"; f.mod.napOpen = true;
  f.render();
  assert.ok(find(f.tree, "nap-A") && !find(f.tree, "card-A"));
  assert.ok(find(f.tree, "card-B"));
  f.render(5000); await f.land(); f.render();
  assert.equal(f.terms[0].labels.snoozed, "");
  assert.ok(find(f.tree, "card-A") && !find(f.tree, "nap-A"));
});

test("needing the person wakes it early", async () => {
  const f = fixture(), a = f.add("A", "working"); f.terms[0].labels.snoozed = "99999:900";
  f.render(); assert.ok(!find(f.tree, "card-A"));
  a.status = "blocked"; f.render(); await f.land(); f.render();
  assert.ok(find(f.tree, "card-A"));
});

test("the menu snoozes the agent it was opened for", async () => {
  // The menu is its own copy and ends as it closes: the sidebar copy writes the label.
  const shared = {}, menu = fixture({ snooze: "A", overlay: 7 }, shared), f = fixture({}, shared); menu.add("A"); f.add("A");
  menu.render(1000);
  find(menu.tree, "snooze-1h").handlers.on_click({}, menu.cx);
  assert.deepEqual(menu.hc, [], "the closing menu sends nothing itself");
  f.render(1000);
  assert.ok(find(f.tree, "nap-A") || !find(f.tree, "card-A"), "hidden at once");
  await f.drain();
  assert.ok(f.hc.some((x) => x.join(" ") === "label A snoozed=3601000:1000"));
  assert.equal(shared["panda-focus.snooze"], null);
});

test("pins are the core's, in this window's order; old shared pins move onto their terminals once", () => {
  const f = fixture({}, { "agents.pins": ["C", "A", "gone"] }); f.add("A"); f.add("B").pinned = true; f.add("C").pinned = true;
  f.render();
  const ids = (n) => !n || typeof n !== "object" ? [] : [...(/^card-/.test(n.key ?? "") ? [n.key] : []), ...n.items.flatMap(ids)];
  assert.deepEqual(ids(find(f.tree, "focus-list")), ["card-C", "card-B", "card-A"], "A isn't core-pinned yet; B was pinned elsewhere (the phone): it goes last");
  f.terms[2].labels["herdr.pinned"] = "true";
  f.mod.movePins(); f.mod.movePins();
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls.filter((c) => c[0] === "terminal.pin"))), [["terminal.pin", { terminal: "A", pinned: true }]],
    "only A moves: C is pinned already, `gone` isn't live, and the move runs once");
});

test("a shell the core is resuming its program in (OSC 7577) gets nothing typed and keeps its labels", async () => {
  const f = fixture(), line = "pi --session 01a23de7-488c-773e-a446-ce6d424f4c1f";
  const k = { address: "A", pid: 2, labels: { resume: line, "resume.pid": "1" },
    foreground: { name: "zsh", argv: ["/bin/zsh", "-lic", '"$1" __resume "$2"; exec "$0" -li', "/bin/zsh", "/bin/hc", "/s/resume-1.json"] } };
  await f.mod.restore(k);
  assert.deepEqual(f.hc, []);
  // Its fallback, a plain login shell, is resumed as before.
  await f.mod.restore({ ...k, foreground: { name: "zsh", argv: ["/bin/zsh", "-li"] } });
  assert.deepEqual(Array.from(f.hc.find((x) => x[0] === "send")), ["send", "A", line]);
});

test("a resume line that doesn't bring its agent back is kept as a closed row", async () => {
  const f = fixture(), line = "claude --resume 049f0907-574a-46f6-9784-68a7ceea3505";
  const k = { address: "A", pid: 2, cwd: "/w", labels: { resume: line, "resume.pid": "1", where: "x / ci", "herdr.space": "s1" } };
  // Claude refused and exited: the shell is back at its prompt, no agent status.
  f.get = { A: { address: "A", state: "live", foreground: { name: "zsh" }, status: null } };
  await f.mod.restore(k);
  assert.deepEqual(Array.from(f.hc.find((x) => x[0] === "send")), ["send", "A", line]);
  await f.mod.confirmResume(k, line);
  assert.equal(f.shared["panda-focus.closed"][0].argv.join(" "), line);
  assert.equal(f.notes.at(-1).title, "Couldn't resume the agent");
  // Came up (or still starting behind a dialog): nothing kept.
  for (const now of [{ foreground: { name: ".claude-wrapped" }, status: { app: "claude-code" } }, { foreground: { name: ".claude-wrapped" }, status: null }]) {
    const g = fixture(); g.get = { A: { address: "A", state: "live", ...now } };
    await g.mod.confirmResume(k, line);
    assert.equal(g.shared["panda-focus.closed"], undefined);
  }
});

const LINE = "claude --resume 049f0907-574a-46f6-9784-68a7ceea3505";

test("the resume line carries the worker's identity from its env prefix", () => {
  const { envPrefix, resumeWithEnv } = fixture().env;
  const argv = ["env", "BEADS_ACTOR=w-abc-12-keys", "AGENT_BROWSER_NAMESPACE=ns1", "ORCH_BEAD=bd-1", "BEADS_DIR=/data/beads",
    "BEADS_DOLT_SHARED_SERVER=1", "OTHER=x", "claude", "--flag", "ORCH_BEAD=late"];
  assert.equal(envPrefix(argv), "AGENT_BROWSER_NAMESPACE=ns1 BEADS_ACTOR=w-abc-12-keys ORCH_BEAD=bd-1 BEADS_DIR=/data/beads BEADS_DOLT_SHARED_SERVER=1",
    "kept keys only, in a fixed order, and nothing after the command");
  assert.equal(envPrefix(["env", "BEADS_DIR=/with space/db", "BEADS_ACTOR=", "ORCH_BEAD=ok", "pi"]), "ORCH_BEAD=ok", "no value with whitespace or empty");
  assert.equal(envPrefix(["/usr/bin/env", "-i", "BEADS_ACTOR=w-1", "pi"]), "BEADS_ACTOR=w-1");
  assert.equal(envPrefix(["claude"]), "");
  assert.equal(envPrefix(undefined), "");
  assert.equal(resumeWithEnv(["env", "ORCH_BEAD=bd-1", "pi"], "pi --session s1"), "env ORCH_BEAD=bd-1 pi --session s1");
  assert.equal(resumeWithEnv(["env", "AGENT_BROWSER_NAMESPACE=ns1", "AGENT_BROWSER_IDLE_TIMEOUT_MS=300000", "pi"], "pi --session s1"),
    "env AGENT_BROWSER_NAMESPACE=ns1 AGENT_BROWSER_IDLE_TIMEOUT_MS=300000 pi --session s1");
  assert.equal(resumeWithEnv(["pi"], "pi --session s1"), "pi --session s1");
});

test("hibernating a worker labels its resume line with its identity", async () => {
  const f = fixture(), live = { address: "W", state: "live", name: "w-abc-12-keys", parent: "O", cwd: "/w", labels: { hibernate: "ok" },
    status: { app: "claude-code", state: "idle" }, status_ms: 1, foreground: { name: "claude" }, argv: ["env", "BEADS_ACTOR=w-abc-12-keys", "ORCH_BEAD=bd-1", "claude"] };
  f.get = { W: live }; f.screen = ""; f.afterKeys = LINE;
  await f.mod.hibernate(live, { address: "W", program: { name: "Claude Code" } });
  const set = f.hc.find((x) => x[0] === "label" && String(x[2]).startsWith("resume="));
  assert.equal(set[2], `resume=env BEADS_ACTOR=w-abc-12-keys ORCH_BEAD=bd-1 ${LINE}`);
  assert.equal(f.shared["panda-focus.hibernated"][0].line, `env BEADS_ACTOR=w-abc-12-keys ORCH_BEAD=bd-1 ${LINE}`);
});

// An orchestrator O with two tasks: ABC-12 waits on the person, ABC-13 is merged.
const session = () => ({
  epic: { id: "e1" },
  beads: [
    { id: "b1", title: "Keys", status: "in_progress", assignee: "w-abc-12-keys", external_ref: "https://example.test/browse/ABC-12", metadata: { blocked_reason: "needs-user" } },
    { id: "b2", title: "Docs", status: "closed", external_ref: "https://example.test/browse/ABC-13", metadata: { merged_sha: "abc" } },
  ],
  deps: {}, reviews: {}, comments: { b2: [{ text: "event=settled result=succeeded" }] },
});
// Working agents sit on the Working shelf, folded by default: open it so their cards draw.
const orchestrator = (f) => { f.mod.workOpen = true; const a = f.add("O", "working"); f.terms[0].labels["orch-context"] = "/s/status.sh"; return a; };

test("orchestrator summaries are read while the window shows, published when they change, and say so on the card", async () => {
  const f = fixture(); orchestrator(f); f.sessions = new Map([["O", { session: session(), extra: 0 }]]);
  f.render();
  f.win = { visible: false };
  f.mod.summarize(f.cx); await f.drain();
  assert.equal(f.asked, undefined, "nothing is read while the window is hidden");
  f.win = { visible: true };
  f.mod.summarize(f.cx); await f.drain();
  assert.deepEqual(JSON.parse(JSON.stringify(f.asked)), [["O"], "/beads"]);
  const got = f.shared["orch.summary"].O;
  assert.equal(got.text, "your turn on ABC-12 · 1/2 done");
  assert.deepEqual([got.epic, got.total, got.merged, got.you, got.youBead, got.youKey], ["e1", 2, 1, 1, "b1", "ABC-12"]);
  f.render();
  assert.deepEqual(texts(find(f.tree, "subs-O")), ["!", "your turn on ABC-12", "1/2 done"], "the workers chip preserves the alarm and separates progress");
  // The same answer again writes nothing; a changed one does.
  got.at = 7; f.mod.summarize(f.cx); await f.drain();
  assert.equal(f.shared["orch.summary"].O.at, 7);
  f.sessions = new Map([["O", { session: { ...session(), beads: session().beads.slice(1) }, extra: 0 }]]);
  f.mod.summarize(f.cx); await f.drain();
  assert.equal(f.shared["orch.summary"].O.text, "all done", "its one task is closed");
  // A failed read drops the summaries: an old "your turn" never lingers on the card or for next-needs.
  f.failRead = true; f.mod.summarize(f.cx); await f.drain();
  assert.deepEqual(JSON.parse(JSON.stringify(f.shared["orch.summary"])), {});
  // An orchestrator whose read failed is missing from the Map: no summary for it.
  f.failRead = false; f.sessions = new Map(); f.mod.summarize(f.cx); await f.drain();
  assert.equal(f.shared["orch.summary"].O, undefined);
});

test("Working stays in the bottom shelves whether folded or expanded", () => {
  const f = fixture();
  f.add("W", "working");
  for (const open of [false, true]) {
    f.mod.workOpen = open;
    f.render();
    const list = find(f.tree, "focus-list").items;
    assert.deepEqual(list.slice(-2).map((item) => item.key), ["active-rest", "shelves"]);
    const shelves = list.at(-1);
    assert.equal(shelves.items[0]?.key, "working-header");
    assert.equal(Boolean(find(shelves, "card-W")), open);
  }
});

test("Working cards show branch, activity and completion in order", () => {
  const f = fixture({}, { "orch.summary": { O: { text: "2 PRs ready · 3/8 done", activity: "2 PRs ready", progress: "3/8 done" } } });
  orchestrator(f);
  f.panes.push({ pane: "p-O", branch: "feature/long-branch-name" });
  for (const px of [238, 268]) {
    f.env.layout = () => ({ id: "sidebar", size: { px } });
    f.render();
    assert.deepEqual(texts(find(f.tree, "sub-O")), ["feature/long-branch-name", "2 PRs ready", "3/8 done"]);
    f.click(f.tree, "subs-O");
    assert.equal(f.overlays.at(-1).props.parent, "O");
  }
});

test("one success and ten replacements on the sidebar", async () => {
  const f = fixture(); orchestrator(f);
  const s = session();
  s.beads = s.beads.slice(1);
  for (let i = 0; i < 10; i++) {
    const id = `old${i}`;
    s.beads.push({ id, status: "closed", metadata: { ending: "replaced" } });
    if (i < 4) s.comments[id] = [{ text: "event=settled result=failed" }];
  }
  f.sessions = new Map([["O", { session: s, extra: 0 }]]);
  f.render(); f.mod.summarize(f.cx); await f.drain(); f.render();
  assert.deepEqual(texts(find(f.tree, "subs-O")), ["all done · 10 replaced"]);
});

test("summaries count closed, idle and hibernated tasks as the panel does", async () => {
  const f = fixture(); orchestrator(f);
  const s = {
    epic: { id: "e1" },
    beads: [
      // Closed with no settle event: settled ("closed"), not queued.
      { id: "b1", title: "One", status: "closed", assignee: "w-one", metadata: {} },
      // Its worker idle after a report: the orchestrator's turn, not "working".
      { id: "b2", title: "Two", status: "in_progress", assignee: "w-two", metadata: { pr_url: "https://example.test/o/r/pull/2" } },
      // Hibernated worker after its report: the orchestrator's turn too.
      { id: "b3", title: "Three", status: "in_progress", assignee: "w-three", metadata: { review_round: "1" } },
    ],
    deps: {}, reviews: {},
    comments: {
      b1: [{ text: "event=dispatched agent=w-one terminal=W1", created_at: "2026-01-01T00:00:00Z", author: "o-O" }],
      b2: [{ text: "event=dispatched agent=w-two terminal=W2", created_at: "2026-01-01T00:00:00Z", author: "o-O" },
        { text: "event=report kind=pr-opened pr=https://example.test/o/r/pull/2", created_at: "2026-01-01T00:10:00Z", author: "w-two" }],
      b3: [{ text: "event=dispatched agent=w-three terminal=W3", created_at: "2026-01-01T00:00:00Z", author: "o-O" },
        { text: "event=report kind=ready-local", created_at: "2026-01-01T00:20:00Z", author: "w-three" }],
    },
  };
  f.terms.push({ address: "W2", name: "w-two", parent: "O", state: "live", status: "idle", labels: { orch: "O" } });
  f.shared["panda-focus.hibernated"] = [{ address: "W3", name: "w-three", parent: "O" }];
  f.sessions = new Map([["O", { session: s, extra: 0 }]]);
  f.render(); f.mod.summarize(f.cx); await f.drain();
  const got = f.shared["orch.summary"].O;
  assert.deepEqual([got.total, got.working, got.you, got.inPr, got.done, got.text], [3, 0, 0, 1, 0, "0/2 done · 1 closed"]);
});

test("a Codex worker never hibernates, even labelled hibernate=ok", () => {
  const f = fixture();
  const k = (app) => ({ address: "W", parent: "O", labels: { hibernate: "ok" }, status: { app, state: "idle" }, status_ms: 1 });
  f.now = 10 * 60000;
  assert.equal(f.mod.sleepy(k("pi")), true);
  assert.equal(f.mod.sleepy(k("claude-code")), true);
  assert.equal(f.mod.sleepy(k("codex")), false);
});

test("card times count from the core's live status time, not terminals()' stale status_ms", async () => {
  const f = fixture(); f.add("A"); f.liveMs = { A: 900 };
  f.render();
  assert.equal(f.shared["panda-focus.since"].A, 100, "the stale value only until the core answers");
  await f.drain(); f.render();
  assert.equal(f.shared["panda-focus.since"].A, 900, "then the live one, published for the Agents panel");
});

test("a parent waiting on a hidden working worker counts from the worker's live time, not its stale status_ms", async () => {
  const f = fixture(); f.mod.workOpen = true; f.add("P", "idle");
  f.terms.push({ address: "K", name: "w-k", parent: "P", state: "live", status: "working", status_ms: 50, labels: {} });
  f.liveMs = { P: 700, K: 650 };
  f.render(); await f.drain(); f.render();
  assert.equal(f.shared["panda-focus.since"].P, 650);
});

test("a summary belongs to a live orchestrator only; without one the card keeps its old words", () => {
  const f = fixture(); f.mod.workOpen = true; f.add("P", "working"); f.add("K", "working"); f.terms[1].parent = "P";
  f.shared["orch.summary"] = { P: { text: "all done", you: 0 } };
  f.render();
  assert.ok(!texts(find(f.tree, "card-P")).includes("all done"), "P is no orchestrator");
  assert.ok(texts(find(f.tree, "card-P")).includes("1 worker working"));
  f.terms[0].labels["orch-context"] = "/s/status.sh"; f.render();
  assert.ok(texts(find(f.tree, "card-P")).includes("all done"));
  const { orchestrators } = f.env;
  const live = (address, labels = {}) => ({ address, state: "live", labels });
  assert.deepEqual([...orchestrators([live("A"), live("B", { orch: "A", "orch-context": "/s/worker-context.sh" }), live("x/C", { "orch-context": "s" }),
    live("D"), live("E"), live("F"), live("G")],
  [{ terminal: "D", name: "[o] D" }, { terminal: "E", name: "other" }, { terminal: "F", name: null, title: "[O] title" }, { terminal: "G", name: null, tab: "tb" }],
  (id) => (id === "tb" ? "[o] tab" : null))].sort(), ["A", "D", "F", "G"], "the mark on a pane, title or tab, any case, as the panel reads it");
  // A dead orchestrator a child still names is not polled.
  assert.deepEqual([...orchestrators([live("K", { orch: "gone" })], [], () => null)], []);
});

test("the ticker names a child's flip or a fresh orch.in label for 3s, then drops", () => {
  const f = fixture(); f.mod.workOpen = true; f.add("O", "working"); f.add("W", "idle"); f.terms[1].parent = "O";
  f.render();
  assert.ok(!find(f.tree, "tick-O"), "first sight is no news");
  f.rows[1].status = "working"; f.terms[1].status = "working"; f.render(2000);
  assert.deepEqual(texts(find(f.tree, "tick-O")), ["↓ W working"]);
  assert.deepEqual(f.timers.map((x) => x[0]).filter((ms) => ms === 3000), [3000], "one timer per tick");
  f.render(4500); assert.ok(find(f.tree, "tick-O"), "still there while it fades");
  f.render(7000); assert.ok(!find(f.tree, "tick-O"), "dropped after the fade");
  f.rows[1].status = "idle"; f.terms[1].status = "idle"; f.render(8000);
  assert.deepEqual(texts(find(f.tree, "tick-O")), ["↑ W reported"]);
  f.terms[1].labels["orch.in"] = `${f.now - 1000}:dispatched`; f.render(8500);
  assert.deepEqual(texts(find(f.tree, "tick-O")), ["↓ dispatched W"]);
  const n = f.timers.length; f.render(8600);
  assert.equal(f.timers.length, n, "a label is news once");
  f.terms[1].labels["orch.in"] = `${f.now - 9000}:command`; f.render(9000);
  assert.deepEqual(texts(find(f.tree, "tick-O")), ["↓ dispatched W"], "a stale label is no news");
});

test("next-needs goes to the next stuck agent or waiting task, wrapping; snooze and wake follow the agent in view", async () => {
  const f = fixture(), [a] = [f.add("A", "idle"), f.add("B", "blocked"), f.add("C", "blocked")];
  a.focused = true; f.render();
  const focus = () => f.calls.splice(0).map((c) => JSON.parse(JSON.stringify(c)));
  f.mod.needsKey(f.cx);
  assert.deepEqual(focus(), [["agent.focus", { terminal: "B" }]]);
  a.focused = false; f.rows[2].focused = true; f.render(); f.mod.needsKey(f.cx);
  assert.deepEqual(focus(), [["agent.focus", { terminal: "B" }]], "wraps past the end");
  // An orchestrator with a task waiting on the person opens it in the Agents panel.
  f.rows[2].focused = false; f.rows[0].focused = true;
  f.rows.length = 1; f.terms.length = 1; f.terms[0].labels["orch-context"] = "/s/status.sh"; f.add("O", "working"); f.terms[1].labels["orch-context"] = "/s/status.sh";
  f.shared["orch.summary"] = { O: { you: 1, youBead: "b1", youKey: "ABC-12" } };
  f.render(); f.mod.needsKey(f.cx);
  assert.deepEqual(focus(), [["agent.focus", { terminal: "O" }], ["layout.select", { stack: "panel-body", child: "fleet" }], ["layout.show", { id: "panel" }]]);
  assert.deepEqual([f.shared["fleet.open"].orch, f.shared["fleet.open"].bead, f.shared["fleet.open"].at], ["O", "b1", f.now]);
  // Nothing needs the person.
  f.shared["orch.summary"] = {}; f.rows[1].focused = true; f.rows[0].focused = false; f.render(); f.mod.needsKey(f.cx);
  assert.equal(f.notes.at(-1).title, "Nothing needs you");
  // Snooze opens the menu for the one in view, but not while it works or needs the person.
  f.mod.snoozeKey(f.cx);
  assert.match(f.notes.at(-1).body, /it is working/);
  f.rows[1].status = "idle"; f.terms[1].status = "idle"; f.terms[1].labels["orch-owner"] = "conv-1"; f.render();
  f.mod.snoozeKey(f.cx);
  assert.equal(f.overlays.at(-1).props.snooze, "O");
  assert.equal(f.overlays.at(-1).mod, "panda-focus");
  f.rows[1].status = "blocked"; f.terms[1].status = "blocked"; f.render(); const n = f.overlays.length; f.mod.snoozeKey(f.cx);
  assert.equal(f.overlays.length, n);
  assert.equal(f.notes.at(-1).title, "Can't snooze");
});

test("snooze advances from the card's sidebar position across spaces, before hiding it", async () => {
  const f = fixture();
  f.add("B", "idle", "other").space = "s2";
  f.add("A", "idle", "other").focused = true;
  f.add("P").pinned = true;
  f.focus = { terminal: "A", pane: "p-A", space: "s1" };
  f.render(); f.pickSnooze("A"); await f.drain();
  assert.deepEqual(f.ran("agent.focus").map(([, x]) => x.terminal), ["B"]);
});

test("settle skips the whole batch, including across the wrap, but visits folded Working", async () => {
  const f = fixture();
  f.add("P").pinned = true;
  f.add("A", "idle", "other").focused = true;
  f.add("B", "idle", "other");
  f.add("W", "working");
  f.shared["panda-focus.action"] = { kind: "settle", addresses: ["A", "B"] };
  f.render(); await f.drain();
  assert.equal(f.ran("agent.focus")[0][1].terminal, "W");
  f.rows[1].focused = false; f.rows[3].focused = true; f.rows[3].app = "other";
  f.pickSnooze("W"); await f.drain();
  assert.equal(f.ran("agent.focus")[1][1].terminal, "P");
});

test("parking a background split doesn't move focus, even if the card was focused at render", async () => {
  const f = fixture();
  f.add("A", "idle", "other").focused = true;
  f.add("B"); f.render();
  f.focus = { terminal: "shell", pane: "split", space: "s1" };
  f.mod.settleKey(f.cx); await f.drain();
  f.pickSnooze("B"); await f.drain();
  assert.deepEqual(f.calls, []);
});

test("the last card reuses a terminal split or opens one shell in the current space", async () => {
  for (const split of [true, false]) {
    const f = fixture();
    f.add("A", "idle", "other").focused = true;
    f.env.spaces = () => [{ id: "s1", active: true, tabs: [{ id: "t", active: true, panes: split ? 2 : 1 }] }];
    f.panes.push({ pane: "p-A", tab: "t", terminal: "A", status: "idle" });
    if (split) f.panes.push({ pane: "shell", tab: "t", terminal: "S" });
    f.render(); f.mod.settleKey(f.cx); await f.drain();
    assert.deepEqual(f.calls.map(([cmd, args]) => [cmd, args.pane ?? args.space]), [split ? ["pane.focus", "shell"] : ["tab.new", "s1"]]);
  }
});

test("wake brings the snoozed agent in view back", async () => {
  const f = fixture(), a = f.add("A"); a.focused = true; f.terms[0].labels.snoozed = "99999:900"; f.mod.napOpen = true;
  f.render(); f.mod.wakeKey(f.cx); await f.land();
  assert.deepEqual(Array.from(f.hc.find((x) => x[0] === "label" && x[2].startsWith("snoozed="))), ["label", "A", "snoozed="]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])), ["agent.focus", { terminal: "A" }]);
});

test("Undo batches settles, resumes an exited agent, and cancels an exit before its keys", async () => {
  const f = fixture(), first = f.add("A", "done", "pi"), second = f.add("B", "done", "pi");
  f.hasFolder = true;
  f.terms[0].cwd = "/project";
  f.panes.push({ pane: "p-A", terminal: "A", tab: "tb1" }, { pane: "p-B", terminal: "B", tab: "tb2" });
  f.env.spaces = () => [{ id: "s1", tabs: [{ id: "tb1", panes: 1 }, { id: "tb2", panes: 1 }] }];
  f.afterKeys = "Resume: pi --session first-session";
  first.focused = true; f.render(); await f.command("settle"); await f.land();
  assert.equal(f.shared["panda-focus.closed"].length, 1);
  first.focused = false; second.focused = true; f.render(2000); await f.command("settle");
  assert.equal(f.shared["panda-focus.undo"].n, 2);
  assert.equal(f.shared["panda-focus.undo"].at, 2000);
  await f.command("undo"); await f.land();
  assert.equal(f.shared["panda-focus.undo"], null);
  f.up("N", "pi --session first-session"); f.tick();
  assert.equal(f.shared["panda-focus.closed"].length, 0, "forgotten once its session is up");
  assert.equal(f.terms[1].labels.settled, "");
  assert.ok(!f.hc.some(([c, address]) => c === "keys" && address === "B"));
  assert.equal(f.calls.filter(([c]) => c === "tab.new").length, 1);
  assert.equal(f.calls.find(([c]) => c === "tab.new")[1].argv.join(" "), "pi --session first-session");
});

test("Undo notice is wide-only and its button sends the mod command", async () => {
  const f = fixture(), a = f.add("A", "idle", "other"); a.focused = true;
  const chrome = f.chrome();
  f.render(); await f.command("settle");
  assert.ok(texts(chrome.render()).includes("Settled 1,"));
  f.click(chrome.render(), "settle-undo");
  assert.equal(f.calls.at(-1)[0], "panda-focus.undo");
  f.env.layout = () => ({ id: "sidebar", size: { px: 76 } });
  assert.equal(find(chrome.render(), "settle-undo"), null);
  f.render(); await f.command("undo"); await f.land();
  assert.equal(f.terms[0].labels.settled, "");
  f.render(); await f.command("settle");
  f.now += 10000;
  f.timers.filter(([ms]) => ms === 10000).at(-1)[1](f.cx);
  assert.equal(f.shared["panda-focus.undo"], null);
});

test("Undo during exit waits for the resume line after the keys", async () => {
  const f = fixture(), a = f.add("A", "done", "pi"); a.focused = true;
  f.hasFolder = true; f.terms[0].cwd = "/project";
  f.afterKeys = "Resume: pi --session late-session";
  f.onHc = async ([c]) => {
    if (c !== "keys") return;
    await f.command("undo");
    assert.ok(!f.calls.some(([name]) => name === "tab.new"));
  };
  f.render(); await f.command("settle"); await f.land();
  assert.equal(f.calls.find(([c]) => c === "tab.new")[1].argv.join(" "), "pi --session late-session");
  f.up("N", "pi --session late-session"); f.tick();
  assert.equal(f.shared["panda-focus.closed"].length, 0);
});

test("next and prev walk pinned, active, working and shelved agents in order, wrapping", async () => {
  const f = fixture();
  f.add("z-pin").pinned = true;
  f.add("b-active"); f.add("a-working", "working"); f.add("c-settled");
  f.terms[3].labels.settled = "500:0";
  const step = async (from, command, to) => {
    for (const a of f.rows) a.focused = a.address === from;
    f.render(); await f.command(command);
    assert.equal(f.calls.at(-1)[0], "agent.focus");
    assert.equal(f.calls.at(-1)[1].terminal, to);
  };
  await step("z-pin", "next", "b-active");
  await step("b-active", "next", "a-working");
  await step("c-settled", "next", "z-pin");
  await step("z-pin", "prev", "c-settled");
  await step("a-working", "prev", "b-active");
});

test("search filters cards and folded rows by name and submits the keyboard selection", async () => {
  const f = fixture({}, { "panda-focus.closed": [{ key: "lost", title: "Alpha past", at: 10 }] });
  f.add("a").pane_name = "Alpha current";
  f.add("b").pane_name = "Beta";
  f.add("c").pane_name = "Alpha settled";
  f.terms[2].labels.settled = "500:0";
  f.render(); await f.command("search"); assert.equal(f.searchFocused, true);
  f.mod.search.set_value("ALpHa"); f.render();
  assert.ok(find(f.tree, "card-a")); assert.ok(find(f.tree, "slim-c")); assert.ok(find(f.tree, "closed-lost"));
  assert.equal(find(f.tree, "card-b"), null);
  const key = (keystroke) => find(f.tree, "focus-top").handlers.on_key_down({ keystroke }, f.cx);
  key("down"); f.mod.search.submit(); assert.equal(f.calls.at(-1)[1].terminal, "c");
  key("escape"); f.render(); assert.ok(find(f.tree, "card-b"));
  f.mod.search.set_value("missing"); f.render(); f.mod.search.submit();
  assert.ok(texts(f.tree).includes("No matching agents."));
  f.click(f.tree, "clear-search"); f.render();
  assert.equal(f.mod.search.value(), "");
  assert.ok(find(f.tree, "card-b"));
  assert.equal(f.calls.length, 1);
});

test("Mark unread displays a finished idle turn as done until visited or active again", async () => {
  const f = fixture(), a = f.add("A"); f.terms[0].turn = 2;
  const mark = async () => {
    f.render(); find(f.tree, "card-A").handlers["on_mouse_down:right"]({}, f.cx);
    const menu = f.popup(); menu.click(menu.tree, "menu-unread"); f.render(); await f.land(); f.render();
  };
  await mark();
  assert.equal(f.terms[0].labels["panda.unread"], "2");
  assert.ok(texts(find(f.tree, "state-A")).includes("Done"));
  f.click(f.tree, "card-A"); await f.land(); f.render();
  assert.equal(f.terms[0].labels["panda.unread"], "");
  assert.ok(!texts(find(f.tree, "state-A")).includes("Done"));
  await mark();
  a.status = "working"; f.render(); await f.land();
  assert.equal(f.terms[0].labels["panda.unread"], "");
});

test("cleanup keeps the shelf visible for eligible shells and programs, and only stops on confirmation", async () => {
  const f = fixture();
  f.get = {};
  f.env.spaces = () => [{ id: "s1", tabs: [{ id: "tab", panes: 5 }] }];
  for (const [address, foreground, status] of [["idle", "-zsh"], ["here", "fish"], ["server", "node"], ["agent", "pi", "idle"], ["hidden"]]) {
    const front = foreground && { name: foreground, pid: f.terms.length };
    f.terms.push({ address, state: "live", labels: {}, status, foreground: front });
    f.panes.push({ pane: `p-${address}`, terminal: address, tab: "tab" });
    f.get[address] = { state: "live", status, foreground: front };
  }
  f.focus = { pane: "p-here" };
  f.render();
  assert.deepEqual(f.hc, [], "the terminal list says what runs in front");
  assert.ok(texts(find(f.tree, "settled-cleanup")).includes("Clean up 2 ⌄"));
  await f.command("cleanup");
  let menu = f.popup(); menu.click(menu.tree, "cleanup-programs"); menu.render();
  assert.ok(find(menu.tree, "cleanup-item-server")); assert.equal(find(menu.tree, "cleanup-item-agent"), null);
  menu.click(menu.tree, "cleanup-item-server"); menu.render();
  assert.ok(texts(find(menu.tree, "cleanup-item-server")).includes("Confirm stop"));
  assert.ok(!f.hc.some(([c]) => c === "keys"));
  menu.click(menu.tree, "cleanup-item-server"); f.render(); await f.drain();
  assert.deepEqual(Array.from(f.hc.find(([c]) => c === "keys")), ["keys", "server", "ctrl+c"]);
  await f.command("cleanup"); menu = f.popup(); menu.click(menu.tree, "cleanup-shells"); menu.render();
  assert.equal(find(menu.tree, "cleanup-item-here"), null);
  assert.equal(find(menu.tree, "cleanup-item-hidden"), null);
  menu.click(menu.tree, "cleanup-item-idle"); f.render(); await f.drain();
  assert.equal(f.calls.find(([c]) => c === "pane.close")[1].pane, "p-idle");
});

test("the snooze menu closes through an imported closeOverlay", () => {
  const src = fs.readFileSync(path.join(dir, "main.js"), "utf8");
  assert.match(src, /^import \{[^}]*\bcloseOverlay\b[^}]*\} from "herdr";/m);
});

test("a pass over the terminals asks the core only about those it acts on", async () => {
  const f = fixture(), pass = async () => { f.hc.length = 0; f.mod.sessions(f.cx); await f.drain(); return f.hc.map((x) => [...x]); };
  const worker = { address: "W", state: "live", name: "w", parent: "O", pid: 7, keep: true, turn: 1, status: "idle",
    report: { app: "pi", state: "idle" }, foreground: { name: "pi" }, labels: { resume: "pi --session s1", "resume.pid": "7", hibernate: "ok" } };
  const { hibernate: _, ...plain } = worker.labels;
  f.terms.push({ ...worker, address: "A", parent: null, labels: plain }, { address: "S", state: "live", status: null, foreground: { name: "zsh" }, labels: {} }, worker);
  f.get = { W: { ...worker, status: worker.report, status_ms: 900 } };
  assert.deepEqual(await pass(), [["get", "W", "--json"]], "only the worker that may sleep: its idle time isn't in the list");
  assert.deepEqual(await pass(), [], "and only once while it can't be due yet");
  f.now = 900 + 5 * 60000;
  f.afterKeys = "pi --session s1";
  assert.ok((await pass()).some(([c, a, k]) => c === "keys" && a === "W" && k === "ctrl+d"), "due: it is hibernated");
  // A new pid in a shell with a resume line: a recovered terminal, resumed.
  f.terms.length = 0;
  f.terms.push({ address: "R", state: "live", pid: 9, status: null, foreground: { name: "-zsh" }, labels: { resume: "pi --session s2", "resume.pid": "8" } });
  f.get = { R: { ...f.terms[0] } };
  assert.ok((await pass()).some(([c, a, l]) => c === "send" && a === "R" && l === "pi --session s2"));
});

test("orchestrators' beads are read again only when the database or the orchestrators changed", async () => {
  const f = fixture(); orchestrator(f); f.sessions = new Map([["O", { session: session(), extra: 0 }]]);
  f.render();
  const reads = async () => { f.asked = undefined; f.mod.summarize(f.cx); await f.drain(); return Boolean(f.asked); };
  f.mark = "m1";
  assert.equal(await reads(), true);
  assert.equal(await reads(), false, "same mark");
  assert.equal(f.shared["orch.summary"].O.text, "your turn on ABC-12 · 1/2 done");
  f.mark = "m2"; f.sessions = new Map();
  assert.equal(await reads(), true, "the database changed");
  assert.equal(await reads(), true, "an orchestrator whose read failed is asked again");
  f.mark = null;
  assert.equal(await reads(), true); assert.equal(await reads(), true, "no mark: always read");
});

test("the cards' times are due again when the first of them reads differently", () => {
  const f = fixture(); f.add("A"); f.mod.changed.A = { s: "idle", at: 1000, turn: 0 };
  f.render(1000 + 90000);
  assert.equal(f.mod.agesAt, 1000 + 120000, "1m until 2m");
  f.render(1000 + 90 * 60000);
  assert.equal(f.mod.agesAt, 1000 + 120 * 60000, "1h until 2h");
});

// One idle Pi in view, in its own pane, that exits on ctrl+d.
function one(labels = {}) {
  const f = fixture(), a = f.add("A", "idle", "pi"); a.focused = true;
  f.hasFolder = true; f.terms[0].cwd = "/project"; Object.assign(f.terms[0].labels, labels);
  f.panes.push({ pane: "p-A", terminal: "A", tab: "tb1" });
  f.env.spaces = () => [{ id: "s1", name: "Space", tabs: [{ id: "tb0", panes: 1 }, { id: "tb1", panes: 1 }] }];
  f.afterKeys = "To resume this session: pi --session s1";
  f.render();
  return f;
}
const until = async (f, n = 0) => { await f.land(); f.render(f.now + n); };

test("an exit stops between keys when work arrives, in the agent or a sub-agent, and the agent comes back", async () => {
  for (const arrive of [(f) => { f.terms[0].report.state = "working"; }, (f) => { f.terms[0].turn = 1; },
    (f) => f.terms.push({ address: "K", parent: "A", state: "live", status: "blocked", labels: {} })]) {
    const f = fixture(), a = f.add("A"); a.focused = true; f.afterKeys = LINE;
    f.onHc = async ([c]) => { if (c === "keys") arrive(f); };
    f.render(); f.mod.settleKey(f.cx); await until(f); await until(f);
    assert.equal(f.keys(), 1);
    assert.equal(f.terms[0].labels.settled, "");
    assert.deepEqual([f.closed().length, f.ran("pane.close").length], [0, 0]);
    assert.equal(f.notes.at(-1).title, "Not settled");
  }
});

test("background jobs: the warning names them, Cancel changes nothing, and going ahead covers only those shown", async () => {
  const f = one({ bg: "2", resume: "pi --session s1" });
  f.mod.settleKey(f.cx); await f.drain();
  assert.deepEqual([f.keys(), f.terms[0].labels.settled, f.shared["panda-focus.undo"]], [0, undefined, undefined]);
  let ask = f.popup();
  assert.ok(texts(ask.tree).includes("2 background jobs are running. Closing this agent may stop them."));
  ask.click(ask.tree, "warn-cancel"); f.render(); await f.drain();
  assert.ok(!f.hc.some(([c]) => c === "keys" || c === "label"));
  // A third job started after the warning opened: asked again, nothing sent.
  f.terms[0].labels.bg = "3";
  ask.click(ask.tree, "warn-close"); f.render(); await f.drain();
  assert.equal(f.keys(), 0);
  ask = f.popup(); assert.ok(texts(ask.tree)[0].startsWith("3 background jobs"));
  ask.click(ask.tree, "warn-close"); f.render(); await f.land();
  assert.equal(f.keys(), 1); assert.equal(f.closed().length, 1);
});

test("a job that starts as the exit does is asked about too, and one job on a snooze reads right", async () => {
  const f = one({ resume: "pi --session s1" });
  f.onHc = async ([c]) => { if (c === "read") f.terms[0].labels.bg = "1"; };
  f.pickSnooze("A"); await until(f);
  assert.equal(f.keys(), 0); assert.equal(f.terms[0].labels.snoozed, "");
  const ask = f.popup();
  assert.equal(texts(ask.tree)[0], "1 background job is running. Closing this agent may stop it, and it won't restart when it wakes.");
  ask.click(ask.tree, "warn-close"); f.render(); await until(f);
  assert.equal(f.closed()[0].wake, 5000);
});

test("Clean up asks once for all its agents with background jobs", async () => {
  const f = fixture();
  for (const x of ["A", "B", "C"]) { f.add(x, "idle", "pi"); f.terms.at(-1).labels = { settled: "500:0", resume: `pi --session s${x}`, ...(x !== "C" && { bg: "1" }) }; f.panes.push({ pane: `p-${x}`, terminal: x, tab: x }); }
  f.env.spaces = () => [{ id: "s1", tabs: ["A", "B", "C", "D"].map((id) => ({ id, panes: 1 })) }];
  f.afterKeys = "bye"; f.render();
  f.shared["panda-focus.action"] = { kind: "cleanup", group: "settled", keys: ["A", "B", "C"] }; f.render(); await f.drain();
  assert.deepEqual([f.keys(), f.overlays.length], [0, 1]);
  const ask = f.popup(); assert.equal(texts(ask.tree)[0], "2 background jobs are running. Closing these agents may stop them.");
  ask.click(ask.tree, "warn-close"); f.render(); await f.drain();
  assert.deepEqual([f.keys(), f.ran("pane.close").length, f.closed().length], [3, 3, 0]);
});

test("a second Settle press calls the exit off before its keys, and reopens it once when the agent exited anyway", async () => {
  const early = one({ resume: "pi --session s1" });
  early.mod.settleKey(early.cx); early.render(); early.mod.settleKey(early.cx); await until(early);
  assert.deepEqual([early.keys(), early.closed().length, early.terms[0].labels.settled, early.notes.length], [0, 0, "", 0]);
  const late = one({ resume: "pi --session s1" });
  late.onHc = async ([c]) => { if (c === "keys") { late.render(); late.mod.settleKey(late.cx); } };
  late.mod.settleKey(late.cx); await until(late);
  assert.equal(late.ran("tab.new").length, 1);
  assert.equal(late.ran("pane.close").length, 1);
});

test("the pane closes only on proof of the exit, with the session known before it", async () => {
  // Reads and keys fail; an old session's line is on screen.
  const f = one({ resume: "pi --session s1" }), hc = f.env.hc; f.screen = "pi --session old"; f.afterKeys = null;
  f.env.hc = async (args) => { const r = await hc(args); return args[0] === "read" || args[0] === "keys" ? { code: 1, stdout: "", stderr: "" } : r; };
  f.mod.settleKey(f.cx); await until(f);
  assert.deepEqual([f.closed().length, f.ran("pane.close").length, f.notes.at(-1).title], [0, 0, "Settled, still running"]);
  // It exited, and nothing legible is left on screen but the old line: the label still says which session.
  const g = one({ resume: "pi --session s1" }); g.screen = "pi --session old"; g.afterKeys = "pi --session old";
  g.mod.settleKey(g.cx); await until(g);
  assert.equal(g.closed()[0].argv.join(" "), "pi --session s1");
  // Its own words contradict the label: nothing is saved, and the pane stays.
  const h = one({ resume: "pi --session s1" }); h.afterKeys = "pi --session s2";
  h.mod.settleKey(h.cx); await until(h);
  assert.deepEqual([h.closed().length, h.ran("pane.close").length, h.notes.at(-1).title], [0, 0, "Couldn't keep the conversation"]);
  // No label, and only a line that was there before.
  const i = one(); i.screen = i.afterKeys = "pi --session old";
  i.mod.settleKey(i.cx); await until(i);
  assert.deepEqual([i.closed().length, i.ran("pane.close").length], [0, 0]);
});

test("an agent with a draft in its prompt stays open: Claude Code, Pi and Codex get ctrl+d, never ctrl+c", async () => {
  for (const app of ["claude-code", "pi", "codex"]) {
    const f = fixture(), a = f.add("A", "idle", app); a.focused = true;
    f.render(); f.mod.settleKey(f.cx); await until(f);
    assert.ok(f.keys() > 0 && f.hc.filter(([c]) => c === "keys").every((x) => x[2] === "ctrl+d"));
    assert.equal(f.notes.at(-1).title, "Settled, still running");
  }
});

test("the reboot pass leaves an agent being exited alone", async () => {
  const f = one({ resume: "pi --session s1", "resume.pid": "1" });
  f.mod.settleKey(f.cx);
  f.terms[0].pid = 2; f.terms[0].foreground = { name: "zsh" };
  f.mod.sessions(f.cx); await f.jobs.pop()(f.cx);
  assert.ok(!f.hc.some(([c]) => c === "send"));
});

const kept = (over = {}) => ({ key: "k1", title: "Past", space: "s1", cwd: "/project", argv: ["pi", "--session", "s1"], at: 10, ...over });

test("a closed conversation starts once, and its row goes only when its session is up", async () => {
  const f = fixture({}, { "panda-focus.closed": [kept()] }); f.hasFolder = true; f.mod.open = true; f.render();
  f.click(f.tree, "closed-k1"); f.click(f.tree, "closed-k1"); await f.drain(); f.render();
  f.click(f.tree, "closed-k1"); await f.drain();
  assert.equal(f.ran("tab.new").length, 1);
  assert.ok(texts(find(f.tree, "closed-k1")).includes("starting"));
  f.up("X", "pi --session other"); f.tick(5000);
  assert.equal(f.closed().length, 1, "another launch isn't this one");
  f.up("N", "pi --session s1"); f.tick(6000);
  assert.equal(f.closed().length, 0);
});

test("a launch that never comes up frees its row after 90 seconds and says so", async () => {
  const f = fixture({}, { "panda-focus.closed": [kept()] }); f.hasFolder = true; f.mod.open = true; f.render();
  f.click(f.tree, "closed-k1"); await f.drain(); f.tick(1000 + 89000); assert.equal(f.notes.length, 0);
  f.tick(1000 + 90000); f.render();
  assert.equal(f.notes.at(-1).title, "Couldn't resume the agent");
  f.click(f.tree, "closed-k1"); await f.drain();
  assert.equal(f.ran("tab.new").length, 2, "it can be tried again");
});

test("a conversation already running is shown, not started; one whose folder is gone is kept", async () => {
  const f = fixture({}, { "panda-focus.closed": [kept()] }); f.hasFolder = true; f.mod.open = true;
  f.up("N", "pi --session s1"); f.render(); f.click(f.tree, "closed-k1"); await f.drain();
  assert.deepEqual([f.ran("tab.new").length, f.ran("agent.focus")[0][1].terminal, f.closed().length], [0, "N", 0]);
  const g = fixture({}, { "panda-focus.closed": [kept()] }); g.mod.open = true; g.render();
  g.click(g.tree, "closed-k1"); await g.drain();
  assert.equal(g.notes.at(-1).title, "Can't resume");
  assert.deepEqual([g.closed().length, g.closed()[0].starting], [1, undefined]);
});

test("a resume line that can't be sent after a reboot leaves a row at once", async () => {
  const f = fixture(), hc = f.env.hc; f.terms.push({ address: "A", state: "live", labels: {} });
  f.env.hc = async (args) => (args[0] === "send" ? { code: 1, stderr: "no", stdout: "" } : hc(args));
  await f.mod.restore({ address: "A", pid: 2, cwd: "/w", labels: { resume: "pi --session s1", "resume.pid": "1" }, foreground: { name: "zsh" } });
  assert.equal(f.closed()[0].argv.join(" "), "pi --session s1");
});

test("Snooze closes the agent and shows its card again when due; a click resumes it", async () => {
  const f = one({ resume: "pi --session s1" }); f.mod.napOpen = f.mod.open = true;
  f.pickSnooze("A", 5000); assert.ok(!find(f.tree, "card-A"), "hidden at once");
  await f.land(); f.rows.length = 0; f.render(2000);
  assert.equal(f.ran("pane.close").length, 1);
  const { key, wake } = f.closed()[0]; assert.equal(wake, 5000);
  assert.ok(find(f.tree, "snoozed-header") && find(f.tree, `closed-${key}`) && !find(f.tree, `due-${key}`));
  // Herdr closed and opened again past the time: the row alone brings it back.
  const g = fixture({}, f.shared); g.hasFolder = true; g.render(9000);
  assert.ok(find(g.tree, `due-${key}`) && !find(g.tree, "snoozed-header"));
  assert.ok(!texts(g.tree).includes("Nothing needs you."));
  assert.equal(g.ran("tab.new").length, 0, "it never starts by itself");
  g.click(g.tree, `due-${key}`); await g.drain();
  assert.equal(g.ran("tab.new").length, 1);
  g.env.layout = () => ({ id: "sidebar", size: { px: 76 } }); g.render();
  assert.ok(find(g.tree, `rail-${key}`), "the rail shows it too");
});

test("a snoozed conversation can be resumed early or settled, and Clean up leaves it alone", async () => {
  const f = fixture({}, { "panda-focus.closed": [kept({ wake: 5000 })] }); f.hasFolder = true; f.mod.napOpen = f.mod.open = true; f.render();
  f.shared["panda-focus.action"] = { kind: "cleanup", group: "settled", keys: ["k1"] }; f.render(); await f.drain();
  assert.equal(f.closed().length, 1);
  assert.equal(find(f.tree, "settled-cleanup"), null);
  f.mod.hovered = "k1"; f.render(); f.click(f.tree, "settle-k1"); f.render(9000);
  assert.ok(!find(f.tree, "due-k1") && !find(f.tree, "snoozed-header") && find(f.tree, "closed-k1"));
  const g = fixture({}, { "panda-focus.closed": [kept({ wake: 5000 })] }); g.hasFolder = true; g.mod.napOpen = true; g.render();
  g.click(g.tree, "closed-k1"); await g.drain();
  assert.equal(g.ran("tab.new").length, 1);
});

test("Wake during a snooze's exit brings the conversation back once", async () => {
  const f = one({ resume: "pi --session s1" });
  f.onHc = async ([c]) => { if (c === "keys") { f.render(); f.mod.wakeKey(f.cx); } };
  f.pickSnooze("A", 5000); await until(f);
  assert.equal(f.ran("tab.new").length, 1);
});

test("a snooze that can't close the agent hides it while it runs, and says so", async () => {
  const f = one(); f.afterKeys = null; f.pickSnooze("A", 5000); await until(f);
  assert.equal(f.terms[0].labels.snoozed, "5000:1000");
  assert.equal(f.notes.at(-1).title, "Snoozed, still running");
  // Another program is only hidden, even while it works, as before.
  const g = fixture(); g.add("G", "working", "agy"); g.pickSnooze("G"); await until(g);
  assert.deepEqual([g.keys(), g.terms[0].labels.snoozed, g.notes.length], [0, "5000:1000", 0]);
});

test("workers are refused Settle, Snooze and Clean up; an orchestrator is snoozed only when its conversation can come back", async () => {
  const f = one({ orch: "O", "orch-context": "orch:worker", resume: "pi --session s1" });
  f.mod.settleKey(f.cx); f.mod.snoozeKey(f.cx); f.pickSnooze("A"); await f.land();
  f.terms[0].labels.settled = "500:0"; f.rows[0].focused = false;
  f.shared["panda-focus.action"] = { kind: "cleanup", group: "settled", keys: ["A"] }; f.render(); await f.land();
  assert.deepEqual([f.keys(), f.overlays.length, f.ran("pane.close").length], [0, 0, 0]);
  assert.deepEqual(f.notes.map((n) => n.title), ["Can't settle", "Can't snooze", "Can't snooze"]);
  assert.ok(f.notes.every((n) => /its orchestrator closes it/.test(n.body)));
  const g = one({ "orch-context": "orch:orchestrator", resume: "pi --session s1" });
  g.mod.snoozeKey(g.cx); assert.match(g.notes.at(-1).body, /can't be resumed/);
  g.terms[0].labels["orch-owner"] = "conv-1"; g.render(); g.mod.snoozeKey(g.cx);
  assert.equal(g.overlays.at(-1).props.snooze, "A");
});

const sleeper = () => ({ address: "W", state: "live", name: "w", parent: "O", cwd: "/w", turn: 1, labels: { hibernate: "ok", resume: LINE },
  status: { app: "claude-code", state: "idle" }, status_ms: 1, foreground: { name: "claude" }, argv: ["env", "ORCH_BEAD=bd-1", "claude"] });

test("a worker is listed as hibernated only once its line is saved and its terminal finished", async () => {
  const f = fixture(), W = sleeper(), hc = f.env.hc; f.get = { W }; f.afterKeys = LINE;
  f.env.hc = async (args) => (args[0] === "label" && /^resume=/.test(args[2]) ? { code: 1, stdout: "", stderr: "" } : hc(args));
  await f.mod.hibernate(W, { address: "W" });
  assert.equal(f.shared["panda-focus.hibernated"], undefined);
  assert.match(f.notes.at(-1).body, /couldn't be saved: env ORCH_BEAD=bd-1 claude --resume/);
  // One with a background job is left running, silently.
  const g = fixture(), busy = sleeper(); busy.labels.bg = "1"; g.get = { W: busy }; g.now = 10 * 60000;
  assert.equal(g.mod.sleepy(busy), false);
  await g.mod.hibernate(busy, { address: "W" });
  assert.deepEqual([g.keys(), g.notes.length], [0, 0]);
});

test("a hibernated worker's row survives a failed read, and goes when the worker is gone or revived", async () => {
  const f = fixture({}, { "panda-focus.hibernated": [{ address: "W" }, { address: "G" }, { address: "R" }] }), hc = f.env.hc;
  f.get = { R: { address: "R", state: "live", labels: {} } };
  f.env.hc = async (args) => (args[1] === "W" ? { code: 1, stdout: "", stderr: "busy" } : hc(args));
  f.mod.sessions(f.cx); await f.drain();
  assert.deepEqual(f.shared["panda-focus.hibernated"].map((r) => r.address), ["W"]);
});
