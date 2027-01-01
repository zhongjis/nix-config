// A click's terminal and folder, the worktree list read from the git common dir, and the wide sidebar.
// Run: nix shell nixpkgs#nodejs --command node --experimental-vm-modules --test modules/home-manager/services/herdr-app/tests/panda-spaces.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

let execs = [], onExec = () => ({ code: 0, stdout: "", stderr: "" });
const published = new Map();
const context = vm.createContext({ console, Date, JSON, localStorage: new Map() });
context.localStorage.setItem = (key, value) => context.localStorage.set(key, value);
const herdr = new vm.SyntheticModule(["exec", "shared", "setShared"], function () {
  this.setExport("exec", async (cmd, args, opts) => { execs.push([cmd, args, opts]); return onExec(cmd, args, opts); });
  this.setExport("shared", (key) => published.get(key));
  this.setExport("setShared", (key, value) => published.set(key, value));
}, { context });
const cache = new Map();
async function load(url) {
  if (!cache.has(url.href)) cache.set(url.href, new vm.SourceTextModule(await readFile(url, "utf8"), { context, identifier: url.href }));
  return cache.get(url.href);
}
async function module(path) {
  const m = await load(new URL(path, import.meta.url));
  await m.link((name, parent) => name === "herdr" ? herdr : load(new URL(name, parent.identifier)));
  await m.evaluate();
  return m.namespace;
}
const { firstTerminal, firstFolder } = await module("../mods/panda-spaces/terminal.js");
const { Repositories } = await module("../mods/panda-spaces/repos.js");
// main.js against stand-ins: each native module exports whatever main.js imports from it.
let liveSpaces = [], livePanes = [], liveFocus, runs = [];
// Record the element tree and interaction handlers at the native GPUI boundary.
function element() {
  const node = { attrs: {}, children: [] };
  const el = new Proxy(node, { get: (target, key) => key in target ? target[key] : (...args) => {
    if (key === "child") target.children.push(args[0]);
    else if (key === "when") { if (args[0]) args[1](el); }
    else target.attrs[key] = args.length === 1 ? args[0] : args;
    return el;
  } });
  return el;
}
const stand = { div: element, h_flex: element, v_flex: element, svg: element,
  spaces: () => liveSpaces, panes: () => livePanes, focused: () => liveFocus, window: () => ({ active: true }), run: (name, args) => runs.push([name, args]), home: () => "/home/me",
  shared: (key) => published.get(key), setShared: (key, value) => published.set(key, value) };
const mainSrc = await readFile(new URL("../mods/panda-spaces/main.js", import.meta.url), "utf8");
const natives = {};
for (const [, names, from] of mainSrc.matchAll(/^import \{([^}]+)\} from "([^.][^"]*)";/gm)) {
  const list = names.split(",").map((n) => n.trim()).filter(Boolean);
  natives[from] = new vm.SyntheticModule(list, function () {
    for (const n of list) this.setExport(n, n in stand ? stand[n] : from === "herdr" && n === "exec" ? (...a) => (execs.push(a), onExec(...a)) : class {});
  }, { context });
}
const main = await load(new URL("../mods/panda-spaces/main.js", import.meta.url));
await main.link((name, parent) => natives[name] ?? (name === "herdr" ? herdr : load(new URL(name, parent.identifier))));
await main.evaluate();
const main_ns = main.namespace, Spaces = main_ns.default;

// The shown tab first; agents (a status, or an agent program) are skipped; a busy shell counts.
const space = { tabs: [{ id: "a", active: false }, { id: "b", active: true }] };
const pane = (pane, tab, extra = {}) => ({ pane, tab, terminal: `t-${pane}`, status: null, program: { agent: false }, ...extra });
assert.equal(firstTerminal(space, [pane("p1", "a"), pane("p2", "b", { status: "idle" }), pane("p3", "b", { program: { agent: false, shell: false } })]).pane, "p3");
assert.equal(firstTerminal(space, [pane("p1", "a"), pane("p2", "b", { program: { agent: true } })]).pane, "p1");
assert.equal(firstTerminal(space, [pane("p1", "a", { status: "working" }), pane("p2", "b", { terminal: null, mod: "files" })]), null);

// The first folder that exists there; null when none does or the machine can't be asked.
onExec = (_cmd, args) => ({ code: args[1] === "/main" ? 0 : 1 });
execs = [];
assert.equal(await firstFolder(["/gone", null, "/main", "/space"], "vps"), "/main");
assert.deepEqual(execs.map(([c, a, o]) => [c, a[1], o.on]), [["test", "/gone", "vps"], ["test", "/main", "vps"]]);
onExec = () => { throw new Error("unreachable"); };
assert.equal(await firstFolder(["/a"], null), null);

// The list is asked in the common dir, never in the space's (removed) folder.
const repos = new Repositories();
const jobs = [];
execs = [];
onExec = (_cmd, args) => args.includes("worktree") ? { code: 0, stdout: "worktree /r\nHEAD 1\nbranch refs/heads/main\n" } : { code: 1, stdout: "" };
repos.refresh({ repo: JSON.stringify(["vps", "/r/.git"]), folder: "/removed-worktree" }, { spawn: (fn) => jobs.push(fn({ notify() {} })) });
await Promise.all(jobs);
assert.equal(execs[0][2].cwd, "/r/.git");
assert.equal(JSON.stringify(repos.groups[JSON.stringify(["vps", "/r/.git"])].worktrees), JSON.stringify([{ folder: "/r", branch: "main" }]));

// GitHub sends the base only when requested; the shared PR entry keeps it separate from the head.
{
  const repo = JSON.stringify([null, "/r/.git"]);
  onExec = (cmd, args) => {
    if (args.includes("worktree")) return { code: 0, stdout: "worktree /r\nHEAD 1\nbranch refs/heads/topic\n" };
    if (cmd === "git") return { code: 0, stdout: "git@github.com:example/repo.git" };
    if (args[0] === "api") return { code: 0, stdout: "me" };
    const fields = args[args.indexOf("--json") + 1].split(",");
    const response = { number: 88, headRefName: "topic", baseRefName: "release/next" };
    return { code: 0, stdout: JSON.stringify([Object.fromEntries(fields.map(field => [field, response[field]]))]) };
  };
  await new Promise(resolve => repos.refresh({ repo }, { spawn: (fn) => resolve(fn({ notify() {} })) }));
  const [pr] = published.get("panda-spaces.prs")["example/repo"];
  assert.equal(pr.base, "release/next");
  assert.equal(pr.branch, "topic");
}

// The wide list's rendered controls: status and click behavior, display names, and hover-only actions.
{
  const view = Object.create(Spaces.prototype);
  const t = { blocked: "#ff0000", working: "#ffff00", done: "green", dim: "gray", ansi3: "#ffff00", muted: "muted", foreground: "bright", ansi6: "teal" };
  const repo = JSON.stringify([null, "/r/.git"]);
  const g = { repo, name: "repo", folder: "/r", branch: "topic", ahead: 2, behind: 3 };
  let pr = { number: 88, repo: "example/repo" };
  Object.assign(view, { repos: { pr: (git) => git ? pr : null }, pressed: null, hovered: null });
  // In this repo's Stylix theme ansi3 and `working` are the same yellow: changes requested must still differ from it.
  for (const [ci, review, color, state] of [
    ["fail", "CHANGES_REQUESTED", "#ff0000", "CI failing · changes requested"],
    ["pending", "CHANGES_REQUESTED", "#ffff00", "CI running · changes requested"],
    ["pending", "APPROVED", "#ffff00", "CI running · approved"],
    ["pass", "APPROVED", "green", "CI passed · approved, ready to merge"],
    [null, "APPROVED", "green", "approved, ready to merge"],
    ["pass", "REVIEW_REQUIRED", "green", "CI passed · waiting for review"],
  ]) {
    pr = { ...pr, ci, review };
    const badge = view.badge(g, t);
    const [mark, number] = badge.children;
    assert.equal(mark.attrs.text_color ?? mark.attrs.bg, color);
    assert.equal(number.children[0], "#88");
    assert.equal(number.attrs.text_color, review === "CHANGES_REQUESTED" ? "#ff8000" : "muted");
    assert.equal(badge.attrs.tooltip, `#88 · ${state}`);
    assert.equal(badge.attrs.accessibility_label, badge.attrs.tooltip);
  }
  const stop = { stop_propagation() {} };
  runs = [];
  view.badge(g, t).attrs.on_mouse_up[1]({}, stop);
  assert.equal(published.get("pr.select").number, 88);
  assert.deepEqual(runs.map(([name]) => name), ["layout.select", "layout.show"]);

  const r = { w: { id: "s", name: "Owner_topic_with_underscore", named: false, folder: "/w/Owner/topic_with_underscore" }, i: 0, g, count: 2 };
  view.subs = new Map([[r, { n: 1, live: 1, asleep: 0 }]]);
  const cx = { notify() {} };
  const line = row => row.children[0].children;
  const child = (row, id) => line(row).find(el => el?.attrs?.id === id);
  const idle = view.row(r, t);
  assert.equal(idle.attrs.h, 30);
  assert.equal(idle.children.length, 1);
  assert.equal(line(idle)[0].attrs.rounded, 2);
  assert.equal(child(idle, "space-s-name").children[0], "topic_with_underscore");
  // A folder with `_` in its own name (`my_tool`) is no owner prefix: shown whole.
  const plain = view.row({ ...r, w: { ...r.w, name: "my_tool", folder: "/w/my_tool" } }, t);
  assert.equal(child(plain, "space-s-name").children[0], "my_tool");
  assert.equal(child(idle, "space-s-name").attrs.text_color, "muted");
  assert.equal(child(idle, "subs-s"), undefined);
  assert.equal(child(idle, `worktrees-${repo}`).attrs.accessibility_label, "Show 2 worktrees");
  assert.deepEqual(line(idle).at(-3).children.map(el => el.children[0]), ["↑2", "↓3"]);
  idle.attrs.on_hover(true, cx);
  const over = view.row(r, t);
  assert.equal(child(over, "space-s-name").attrs.text_color, "bright");
  assert.ok(child(over, "subs-s"));
  assert.ok(child(over, `worktrees-${repo}`));
  over.attrs.on_hover(false, cx);
  assert.equal(child(view.row(r, t), "subs-s"), undefined);
  const named = view.row({ ...r, w: { ...r.w, named: true, active: true, folder: "/w/elsewhere" } }, t);
  assert.equal(child(named, "space-s-name").children[0], "Owner_topic_with_underscore");
  assert.equal(child(named, "space-s-name").attrs.text_color, "bright");
  // The sessionizer's `<org>_<repo>` is named, but its tail is the folder's own name: the prefix still goes.
  const org = view.row({ ...r, w: { ...r.w, name: "Acme-Widgets_widgets", named: true, folder: "/w/Acme-Widgets/widgets" } }, t);
  assert.equal(child(org, "space-s-name").children[0], "widgets");
  const dotted = view.row({ ...r, w: { ...r.w, name: "acme_site_io", named: true, folder: "/w/acme/site.io" } }, t);
  assert.equal(child(dotted, "space-s-name").children[0], "site_io");
  const removed = view.row({ ...r, g: null, gone: { worktree: true } }, t);
  const name = child(removed, "space-s-name");
  assert.ok(Object.hasOwn(name.attrs, "line_through"));
  assert.equal(name.attrs.text_color, "gray");
  assert.equal(name.attrs.tooltip, "worktree removed — its shells still run there");
}

// Repo folding and the vacant-worktree summary are separate; only hidden failures raise an alarm.
{
  const view = Object.create(Spaces.prototype);
  const repo = JSON.stringify([null, "/r/.git"]);
  const g = { repo, folder: "/r", branch: "main", linked: false };
  const wt = [{ folder: "/r", branch: "main" }, { folder: "/open", branch: "open" }, { folder: "/vacant", branch: "vacant" }];
  liveSpaces = [{ id: "head", folder: "/r" }, { id: "child", folder: "/open" }];
  livePanes = [];
  Object.assign(view, {
    shown: new Set(["head", "child"]), gone: {}, expanded: new Set([repo]), vacantExpanded: new Set(),
    git: { [JSON.stringify([null, "/r"])]: g, [JSON.stringify([null, "/open"])]: { ...g, ...wt[1], linked: true } },
    repos: { groups: { [repo]: { worktrees: wt } }, pr: ({ branch }) => branch === "vacant" ? { number: 88, ci: "fail", repo: "example/repo" } : null },
  });
  const rows = view.ordered(false);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].w.id, "child");
  assert.ok(rows[1].tree);
  assert.equal(rows[2].summary, 1);
  assert.equal(rows[0].failed, true);
  const cx = { notify() {} };
  const disclosure = view.vacantSummary(rows[2], {});
  assert.equal(disclosure.attrs.accessibility_label, "Show 1 unopened worktree");
  disclosure.attrs.on_click({}, cx);
  const expanded = view.ordered(false);
  assert.equal(expanded[3].g.folder, "/vacant");
  assert.equal(expanded[0].failed, false);
  assert.equal(view.vacantSummary(expanded[2], {}).attrs.accessibility_label, "Hide 1 unopened worktree");
  const vacant = expanded[3];
  const [guide, open, pr] = view.vacant(vacant, {}).children;
  assert.equal(guide.attrs.w, 1);
  assert.equal(open.attrs.accessibility_label, "Open vacant as a space");
  runs = [];
  pr.attrs.on_mouse_up[1]({}, { stop_propagation() {} });
  assert.deepEqual(runs.map(([name]) => name), ["layout.select", "layout.show"]);
  open.attrs.on_click();
  assert.equal(JSON.stringify(runs.at(-1)), JSON.stringify(["space.new", { folder: "/vacant", machine: "" }]));
  view.tight = true;
  const short = view.branchLabel("feat/fix-for-reconnect", "ink", {});
  assert.equal(short.children.length, 1);
  assert.equal(short.children[0].children[0], "fix-for-reconnect");
  assert.ok(Object.hasOwn(short.children[0].attrs, "text_ellipsis_start"));
  assert.equal(view.ordered(true).length, 2);
  view.worktreeChip(expanded[0], {}).attrs.on_mouse_up[1]({}, { ...cx, stop_propagation() {} });
  const folded = view.ordered(false);
  assert.equal(folded.length, 1);
  assert.equal(folded[0].failed, true);
}

// A click: the shown tab's terminal; without one a new shell tab in a folder that exists, once per burst.
{
  const view = Object.create(Spaces.prototype);
  Object.assign(view, { opening: {}, gone: {} });
  const spawned = [], cx = { spawn: (fn) => spawned.push(fn(cx)) };
  liveSpaces = [{ id: "s", machine: null, folder: "/made", tabs: [{ id: "a", active: true }, { id: "b", active: false }] }];
  livePanes = [pane("p1", "a", { status: "working", program: { agent: true } }), pane("p2", "b"), { pane: "p3", tab: "b", terminal: null, mod: "files" }];
  runs = [];
  view.go({ id: "s" }, cx);
  assert.deepEqual(structuredClone(runs), [["space.select", { id: "s" }], ["tab.move", { id: "b", index: 1 }], ["pane.focus", { pane: "p2" }]]);

  livePanes = [pane("p1", "a"), pane("p2", "b")];
  runs = [];
  view.go({ id: "s" }, cx);
  assert.deepEqual(structuredClone(runs), [["space.select", { id: "s" }], ["pane.focus", { pane: "p1" }]]);

  // Only an agent: a shell tab in the repo's main checkout (the live folder is a removed worktree).
  liveFocus = { space: "s", tab: "a", pane: "p1" };
  livePanes = [pane("p1", "a", { status: "idle", focused: true, cwd: "/wt (deleted)" })];
  view.gone[JSON.stringify([null, "/wt"])] = { main: "/repo", worktree: true };
  onExec = (_c, args) => ({ code: args[1] === "/repo" ? 0 : 1 });
  runs = [];
  view.go({ id: "s" }, cx);
  view.go({ id: "s" }, cx);
  await Promise.all(spawned);
  assert.equal(JSON.stringify(runs), JSON.stringify([["space.select", { id: "s" }], ["space.select", { id: "s" }], ["tab.new", { space: "s", focus: true, folder: "/repo" }]]));

  // A prior tab now has a terminal, but only the new shell should move, even after switching spaces.
  liveFocus = { space: "other", tab: "elsewhere" };
  livePanes.push(pane("p2", "b"));
  liveSpaces[0].tabs.push({ id: "new" });
  runs = [];
  view.moveOpenedShells(liveSpaces, livePanes, Date.now());
  livePanes.push(pane("p4", "new"));
  view.moveOpenedShells(liveSpaces, livePanes, Date.now());
  view.moveOpenedShells(liveSpaces, livePanes, Date.now());
  assert.deepEqual(structuredClone(runs), [["tab.move", { id: "new", index: 1 }]]);

  // Navigation during the folder check must not be undone when tab.new runs.
  livePanes.length = 1;
  liveFocus = { space: "s", tab: "a", pane: "p1" };
  view.go({ id: "s" }, cx);
  liveFocus = { space: "s", tab: "b" };
  await Promise.all(spawned);
  assert.deepEqual(structuredClone(runs.at(-1)), ["tab.new", { space: "s", focus: false, folder: "/repo" }]);
}

// Every place of a machine is asked about in one process, and reads as `git status` would say it.
{
  const root = mkdtempSync(join(tmpdir(), "panda-spaces-"));
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const main = join(root, "it's a repo"), tree = join(root, "tree"), plain = join(root, "plain");
  execFileSync("mkdir", [main, plain]);
  git(main, "init", "-b", "main");
  git(main, "commit", "--allow-empty", "-m", "one");
  git(main, "worktree", "add", "-b", "topic", tree);
  git(tree, "branch", "--set-upstream-to=main");
  git(tree, "commit", "--allow-empty", "-m", "two");
  git(tree, "commit", "--allow-empty", "-m", "three");
  git(main, "commit", "--allow-empty", "-m", "four");
  const view = Object.create(Spaces.prototype), looked = [];
  Object.assign(view, { git: {}, gone: {}, checked: {}, unsure: new Set(), repos: { groups: {}, refresh: () => {} }, watch: (repo) => looked.push(repo) });
  onExec = async (cmd, args) => ({ code: 0, stdout: execFileSync(cmd, args, { encoding: "utf8" }), stderr: "" });
  execs = [];
  const key = (dir) => JSON.stringify([null, dir]), repo = JSON.stringify([null, join(main, ".git")]);
  const all = [main, tree, plain, join(root, "gone")].map(key);
  await view.check(null, all, {});
  assert.equal(execs.length, 1, "one process for all of them");
  const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
  same(view.git[key(main)], { name: "it's a repo", folder: main, branch: "main", ahead: 0, behind: 0, repo, linked: false });
  same(view.git[key(tree)], { name: "it's a repo", folder: tree, branch: "topic", ahead: 2, behind: 1, repo, linked: true });
  assert.equal(view.git[key(plain)], null);
  same(view.gone, { [key(join(root, "gone"))]: { main: null, worktree: false } });
  assert.equal(view.unsure.size, 0);
  git(main, "checkout", "--detach");
  await view.check(null, [key(main)], {});
  assert.equal(view.git[key(main)].branch, "(detached)");
  // The machine is away: what it showed stays, and it is asked again.
  onExec = async () => { throw new Error("unreachable"); };
  await view.check(null, all.slice(0, 2), {});
  assert.equal(view.git[key(tree)].branch, "topic");
  assert.deepEqual([...view.unsure], all.slice(0, 2));
  rmSync(root, { recursive: true });
  const { moves } = main_ns;
  for (const path of ["/r/.git", "/r/.git/HEAD", "/r/.git/refs/heads/x", "/r/.git/worktrees/w/HEAD", "/r/.git/packed-refs"]) assert.ok(moves(path), path);
  for (const path of ["/r/.git/index", "/r/.git/worktrees/w/index.lock", "/r/.git/COMMIT_EDITMSG", "/r/.git/refs/heads/x.lock"]) assert.ok(!moves(path), path);
}

// The worktree menu: uncommitted changes are counted first; with some, removal goes with --force.
{
  const src = await readFile(new URL("../mods/panda-worktree-menu/main.js", import.meta.url), "utf8");
  const shared = [], ran = [];
  let menuProps = { folder: "/wt", common: "/r/.git", machine: null, repo: "k", overlay: 1, space: null };
  const names = { props: () => menuProps, setShared: (k, v) => shared.push([k, v]), closeOverlay() {}, notify() {}, run: (n, a) => ran.push([n, a]), theme: () => ({}),
    spaces: () => [{ id: "s9", tabs: [{ id: "t" }] }], panes: () => [{ tab: "t", terminal: "a" }, { tab: "t", terminal: "b" }], agents: () => [{ space: "s9", status: "working" }] };
  const mk = (list, from) => new vm.SyntheticModule(list, function () {
    for (const n of list) this.setExport(n, n in names ? names[n] : n === "exec" ? async (...a) => (execs.push(a), onExec(...a)) : class {});
  }, { context });
  const mods = {};
  for (const [, l, from] of src.matchAll(/^import \{([^}]+)\} from "([^"]+)";/gm)) mods[from] = mk(l.split(",").map((n) => n.trim()), from);
  const m = new vm.SourceTextModule(src, { context });
  await m.link((name) => mods[name]);
  await m.evaluate();
  const Menu = m.namespace.default;
  const jobs = [], cx = { notify() {}, spawn: (fn) => jobs.push(fn(cx)), focus_handle: () => ({ focus() {} }) };
  const menu = new Menu();
  menu.init({}, cx);
  assert.equal(menu.at, -1); // nothing looks selected on open
  execs = [];
  onExec = (_c, args) => args[0] === "status" ? { code: 0, stdout: " M a\n?? b\n" } : { code: 0, stdout: "" };
  menu.remove(cx); // not counted yet: nothing runs
  menu.choose(2, cx);
  await Promise.all(jobs.splice(0));
  assert.equal(menu.dirty, 2);
  menu.remove(cx);
  await Promise.all(jobs.splice(0));
  assert.equal(JSON.stringify(execs.map(([, a]) => a)), JSON.stringify([["status", "--porcelain"], ["worktree", "remove", "--force", "/wt"]]));
  assert.equal(shared[0][0], "panda-spaces.stale");
  assert.equal(ran.length, 0);

  // A space open there: its own items; the worktree goes first, then the space closes.
  menuProps = { ...menuProps, space: "s9" };
  const open = new Menu();
  open.init({}, cx);
  execs = [];
  onExec = (_c, args) => args[0] === "status" ? { code: 0, stdout: "" } : { code: 0, stdout: "" };
  open.choose(3, cx);
  await Promise.all(jobs.splice(0));
  open.remove(cx);
  await Promise.all(jobs.splice(0));
  assert.equal(JSON.stringify(execs.map(([, a]) => a)), JSON.stringify([["status", "--porcelain"], ["worktree", "remove", "/wt"]]));
  assert.equal(JSON.stringify(ran), JSON.stringify([["space.close", { id: "s9", confirmed: true }]]));

  // A refusal leaves the space open.
  ran.length = 0;
  onExec = (_c, args) => args[0] === "status" ? { code: 0, stdout: "" } : { code: 128, stderr: "fatal: working trees containing submodules cannot be moved or removed" };
  const refused = new Menu();
  refused.init({}, cx);
  refused.choose(3, cx);
  await Promise.all(jobs.splice(0));
  refused.remove(cx);
  await Promise.all(jobs.splice(0));
  assert.equal(ran.length, 0);
  assert.match(refused.error, /submodules/);
}

// Real git: from the common dir, a removed worktree is gone from the list.
const dir = mkdtempSync(join(tmpdir(), "panda-spaces-"));
try {
  const git = (...a) => execFileSync("git", a, { cwd: join(dir, "repo"), encoding: "utf8" });
  execFileSync("git", ["init", "-q", "repo"], { cwd: dir });
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i");
  git("worktree", "add", "-q", "../wt", "-b", "feat");
  git("worktree", "remove", "../wt");
  assert.ok(!existsSync(join(dir, "wt")));
  const list = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: join(dir, "repo/.git"), encoding: "utf8" });
  assert.ok(list.includes(`worktree ${join(dir, "repo")}`) && !list.includes("/wt"));
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log("panda-spaces: ok");
