// panda-tabs: the side panel remembered per space, as the focus moves between spaces (syncPanel), and a tab nobody named
// called after its agent as the rail calls it (name.js) with the rail's status words (words.js). Stand-ins for gpui
// and herdr; made-up data. Fleet view ends whenever a terminal or another panel is asked for (syncFleetView).
// Run: node --experimental-vm-modules modules/home-manager/services/herdr-app/tests/panda-tabs.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

function element() {
  const node = { key: null, items: [], tip: null, handlers: {} };
  const proxy = new Proxy(node, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === "when") { if (args[0]) args[1](proxy); } else if (key === "child") node.items.push(args[0]);
        else if (key === "children") node.items.push(...args[0]);
        else if (key === "id") node.key = args[0];
        else if (key === "tooltip") node.tip = args[0];
        else if (key === "accessibility_label") node.a11y = args[0];
        else if (key === "ml") node.left = args[0];
        else if (key.startsWith("on_")) node.handlers[key] = args.at(-1);
        return proxy;
      };
    },
  });
  return proxy;
}
const find = (node, id) => {
  if (!node || typeof node !== "object") return null;
  if (node.key === id) return node;
  for (const c of node.items ?? []) { const hit = find(c, id); if (hit) return hit; }
  return null;
};
const texts = (node) => (typeof node === "string" ? [node] : node && typeof node === "object" ? (node.items ?? []).flatMap(texts) : []);

const w = { spaces: [], panes: [], agents: [], runs: [], store: new Map(), panel: { hidden: true, active: null }, main: { hidden: false }, shared: {}, focused: { tab: "A-t", pane: "p1" } };
const herdr = {
  spaces: () => w.spaces, panes: () => w.panes, agents: () => w.agents, theme: () => ({}), window: () => ({ platform: "linux" }),
  // herdr-panda offers these panels (shared "workspace.panels").
  shared: (k) => (k === "workspace.panels" ? ["fleet", "files"] : k === "panda-actions" ? w.actions : k in w.shared ? w.shared[k] : w.badge), setShared: (k, v) => { w.shared[k] = v; }, focused: () => w.focused, settings: () => ({ zoom: 1 }), checking: () => false, nextCommand: () => new Promise((r) => { w.command = r; }),
  openOverlay() {},
  layout: () => ({ id: "root", children: [{ id: "main", hidden: w.main.hidden, children: [] }, { id: "panel", hidden: w.panel.hidden, children: [] }, { id: "panel-body", active: w.panel.active, children: [] }] }),
  // layout.select / show / hide act on the stand-in panel, as the app would.
  run: (name, args) => {
    w.runs.push([name, args]);
    if (name === "layout.select") w.panel.active = args.child;
    const node = args?.id === "main" ? w.main : w.panel;
    if (name === "layout.show") node.hidden = false;
    if (name === "layout.hide") node.hidden = true;
    return null;
  },
};
const context = vm.createContext({
  console, Date, JSON, Math, Map, Set, Object, Array, String, Number, Promise, RegExp,
  localStorage: { getItem: (k) => w.store.get(k) ?? null, setItem: (k, v) => w.store.set(k, v) },
});
const synth = (exports) => new vm.SyntheticModule(Object.keys(exports), function () { for (const [k, v] of Object.entries(exports)) this.setExport(k, v); }, { context });
const natives = { herdr: synth(herdr), "gpui-kit": synth({ View: class {}, div: element, svg: element, image: element }), "gpui-base": synth({ h_flex: element }) };
const cache = new Map();
async function load(url) {
  if (!cache.has(url.href)) cache.set(url.href, new vm.SourceTextModule(await readFile(url, "utf8"), { context, identifier: url.href }));
  return cache.get(url.href);
}
const main = await load(new URL("../mods/panda-tabs/main.js", import.meta.url));
await main.link((name, parent) => natives[name] ?? load(new URL(name, parent.identifier)));
await main.evaluate();
const Tabs = main.namespace.default;

const late = [], cx = { notify() {}, stop_propagation() {}, timer: { after: (_ms, fn) => { late.push(fn); return { cancel() {} }; } }, spawn: (fn) => { fn(); } };
const tabs = new Tabs();
tabs.init({}, cx);
const space = (id, active, tabList = [{ id: `${id}-t`, name: "1", named: false, active: true, status: null }]) => ({ id, name: id, active, tabs: tabList });
const show = (a) => { w.spaces = [space("A", a === "A"), space("B", a === "B")]; return tabs.render(cx); };
// A space switch: the render that restores the space's panel, then the one that sees the restore land.
const go = (a) => { show(a); return show(a); };

// Space A: the person opens the Agents panel; it is recorded for A.
show("A");
herdr.run("layout.select", { stack: "panel-body", child: "fleet" }); herdr.run("layout.show", { id: "panel" });
show("A");
assert.equal(JSON.parse(w.store.get("panels")).A, "fleet");
// To B, which never had a panel choice of its own: the panel closes there.
w.runs.length = 0;
go("B");
assert.equal(w.panel.hidden, true);
// Back to A: its Agents panel comes back.
go("A");
assert.deepEqual([w.panel.hidden, w.panel.active], [false, "fleet"]);
// Closing it in A is A's choice; B opening Files is B's.
herdr.run("layout.hide", { id: "panel" }); show("A");
assert.equal(JSON.parse(w.store.get("panels")).A, null);
go("B"); herdr.run("layout.select", { stack: "panel-body", child: "files" }); herdr.run("layout.show", { id: "panel" }); show("B");
go("A");
assert.equal(w.panel.hidden, true, "A stays closed");
go("B");
assert.deepEqual([w.panel.hidden, w.panel.active], [false, "files"], "B gets Files back");
// A restore not yet landed isn't taken for the person's choice (the pending window).
const stored = w.store.get("panels");
w.run = herdr.run; herdr.run = (name, args) => { w.runs.push([name, args]); return null; }; // the app hasn't acted yet
show("A"); show("A");
assert.equal(w.store.get("panels"), stored, "nothing recorded while the restore is pending");
herdr.run = w.run;

// A tab nobody named is called after its agent, as name.js calls it; its status word is the rail's.
// An unnamed tab's name is its position ("1", named: false), as herdr.d.ts TabInfo gives it.
w.spaces = [space("A", true, [{ id: "t1", name: "1", named: false, active: true, status: "blocked" }, { id: "t2", name: "Mine", named: true, active: false, status: "working" },
  { id: "t3", name: "3", named: false, active: false, status: null }])];
w.panes = [{ pane: "p1", terminal: "a1", tab: "t1", name: "fix the keys", program: { agent: true, name: "Claude Code" } }];
w.agents = [{ address: "a1", tab: "t1", status: "blocked", pane_name: "fix the keys", program: { name: "Claude Code" } }];
const tree = tabs.render(cx);
assert.equal(find(tree, "panel-fleet").a11y, "Agents");
assert.equal(find(tree, "panel-files").a11y, "Files");
assert.ok(texts(find(tree, "tab-t1")).includes("fix the keys"), "the agent's name, not the program's");
assert.ok(texts(find(tree, "tab-t2")).includes("Mine"), "a tab someone named keeps its name");
assert.ok(texts(find(tree, "tab-t3")).includes("3"), "an unnamed tab with no agent keeps its number");
assert.equal(find(tree, "status-t1").tip, "Needs you");
assert.equal(find(tree, "status-t2").tip, "Working");

// A clean tab has only the menu. Counts from the last tab cannot bleed into this one.
assert.deepEqual(texts(find(tree, "review-badge")), ["≡"]);
w.badge = { space: "A", tab: "t1", ahead: 2, files: 1, drafts: 3, base: "origin/default", remote: false };
const withCounts = tabs.render(cx);
assert.deepEqual(texts(find(withCounts, "review-badge")), ["↑2 commits", "1 file", "💬 3", "≡"]);
assert.match(find(withCounts, "review-branch").a11y, /origin\/default/);
w.runs.length = 0;
for (const id of ["branch", "working", "draft", "menu"]) find(withCounts, `review-${id}`).handlers.on_click();
assert.deepEqual(w.runs.map(([name]) => name), ["hunk-review.branch", "hunk-review.working", "hunk-review.draft", "hunk-review.menu"]);
w.badge.remote = true;
const remote = tabs.render(cx);
assert.deepEqual(texts(find(remote, "review-badge")), ["↑2 commits", "1 file", "💬 3", "≡"]);
for (const id of ["branch", "working", "draft"]) {
  assert.equal(find(remote, `review-${id}`).handlers.on_click, undefined);
  assert.match(find(remote, `review-${id}`).tip, /runs locally/);
}
assert.ok(find(remote, "review-menu").handlers.on_click);
w.badge.tab = "t2";
assert.deepEqual(texts(find(tabs.render(cx), "review-badge")), ["≡"]);

// Actions: with nothing run yet both halves open the menu; after a run the main half reruns the space's last one.
w.actions = null;
const noActions = tabs.render(cx);
assert.deepEqual(texts(find(noActions, "actions")), ["⚡ Actions", "⌄"]);
w.runs.length = 0;
for (const id of ["run", "menu"]) find(noActions, `actions-${id}`).handlers.on_click();
assert.deepEqual(w.runs.map(([name]) => name), ["panda-actions.menu", "panda-actions.menu"]);
w.actions = { A: { list: [{ id: "x", name: "Test", command: "nix flake check", where: "split" }], last: "x" }, B: { list: [], last: null } };
const withLast = tabs.render(cx);
assert.deepEqual(texts(find(withLast, "actions")), ["⚡ Test", "⌄"]);
w.runs.length = 0;
find(withLast, "actions-run").handlers.on_click();
assert.deepEqual(w.runs.map(([name]) => name), ["panda-actions.run-last"]);

// Drive the measured viewport as GPUI does when laid out and then with wheel input.
find(tree, "tab-scroll").handlers.on_size_change({ width: 100 }, cx);
find(tree, "tab-strip").handlers.on_size_change({ width: 240 }, cx);
w.runs.length = 0;
find(tree, "tab-scroll").handlers.on_scroll_wheel({ delta: { x: 0, y: -90 } }, cx);
assert.equal(find(tabs.render(cx), "tab-strip").left, -90);
find(tree, "tab-scroll").handlers.on_scroll_wheel({ delta: { x: -230, y: 0 } }, cx);
assert.equal(find(tabs.render(cx), "tab-strip").left, -140, "clamped to the overflow");
assert.deepEqual(w.runs, [], "scrolling never switches tabs");

// Fleet view: the command shows the Agents panel and asks its mod to expand.
const settle = () => { tabs.render(cx); while (late.length) late.shift()(); };
herdr.run("layout.hide", { id: "panel" });
w.command("expand"); await new Promise((r) => setTimeout(r));
assert.deepEqual([w.panel.hidden, w.panel.active], [false, "fleet"]);
assert.ok(w.shared["fleet.wide"].at > 0);
const expand = () => { herdr.run("layout.select", { stack: "panel-body", child: "fleet" }); herdr.run("layout.show", { id: "panel" }); herdr.run("layout.hide", { id: "main" }); w.focused = { tab: "A-t", pane: "p1" }; settle(); };
expand();
w.focused = { tab: "A-t", pane: null }; settle();
assert.equal(w.main.hidden, true, "the keyboard moving into Fleet view keeps it");
w.focused = { tab: "A-t", pane: "p2" }; settle();
assert.equal(w.main.hidden, false, "going to another pane ends it");
expand(); w.focused = { tab: "t2", pane: "p1" }; settle();
assert.equal(w.main.hidden, false, "going to another tab ends it");
expand(); herdr.run("layout.select", { stack: "panel-body", child: "files" }); settle();
assert.equal(w.main.hidden, false, "another panel ends it");
expand(); herdr.run("layout.hide", { id: "panel" }); settle();
assert.equal(w.main.hidden, false, "closing the panel ends it, so the work area is never blank");
expand(); w.command("expand"); await new Promise((r) => setTimeout(r));
assert.equal(w.main.hidden, false, "the command also goes back");

console.log("panda-tabs: ok");
