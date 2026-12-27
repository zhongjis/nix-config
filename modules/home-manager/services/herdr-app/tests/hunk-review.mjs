// Exercise the controller and popup callbacks with a real diverged Git worktree.
// The desktop boundary is modeled: overlay props, mod commands, clipboard and terminal launch.
// Run: nix shell nixpkgs#nodejs --command node --experimental-vm-modules modules/home-manager/services/herdr-app/tests/hunk-review.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

function element() {
  const node = { key: null, items: [] };
  const el = new Proxy(node, { get(target, k) {
    if (k in target) return target[k];
    return (...args) => {
      if (k === "when" && args[0]) args[1](el);
      if (k === "id") node.key = args[0];
      if (k === "child") node.items.push(args[0]);
      if (k === "children") node.items.push(...args[0]);
      if (k === "on_click") node.click = args[0];
      return el;
    };
  } });
  return el;
}
const text = (node) => typeof node === "string" ? node : node.items.map(text).join(" ");
const find = (node, id) => typeof node === "string" ? null : node.key === id ? node : node.items.map((item) => find(item, id)).find(Boolean);
const plain = (object) => JSON.parse(JSON.stringify(object));

async function fixture(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "hunk-review-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "topic");
  git("commit", "--allow-empty", "-m", "root");
  const base = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", base);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("remote", "add", "origin", "https://example.test/work/app");
  git("commit", "--allow-empty", "-m", "release split");
  const release = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/release", release);
  git("update-ref", "refs/remotes/origin/topic", release);
  git("branch", "--set-upstream-to=origin/topic");
  git("commit", "--allow-empty", "-m", "topic work");
  const head = git("rev-parse", "HEAD");
  git("switch", "--detach", "origin/main");
  git("commit", "--allow-empty", "-m", "upstream moved");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "topic");
  await writeFile(join(cwd, "indexed"), "staged\n");
  await writeFile(join(cwd, "new"), "untracked\n");
  git("add", "indexed");
  return { cwd, base, release, head };
}

async function harness(cwd) {
  const states = new Map(), tasks = [], commands = [], runs = [], overlays = [], sends = [], calls = [];
  const w = { cwd, tab: "t1", space: "s1", on: null, terminals: [], sessions: [], agents: [], props: {}, clipboard: null };
  const cx = {
    notify() {}, stop_propagation() {}, timer: { every() {} }, focus_handle: () => ({ focus() {} }),
    write_to_clipboard(value) { w.clipboard = value; },
    spawn(fn) { tasks.push(fn(cx)); },
  };
  const flush = async () => { for (const task of tasks.splice(0)) await task; };
  const herdr = {
    theme: () => ({}), terminals: () => w.terminals, agents: () => w.agents, panes: () => [],
    spaces: () => [{ id: w.space, folder: w.cwd, machine: w.on, active: true, tabs: [{ id: w.tab, active: true }] }],
    focused: () => ({ tab: w.tab, cwd: w.cwd, terminal: w.agents[0]?.address }),
    checking: () => false, props: () => w.props, shared: (key) => states.get(key), setShared: (key, v) => states.set(key, v),
    watchFolder: (dir) => { (w.watched ??= []).push(dir); return new Promise(() => {}); }, nextCommand: () => new Promise(() => {}),
    openOverlay(spec) { overlays.push(spec); }, closeOverlay() {}, notify() {},
    run(name, args) {
      runs.push([name, args]);
      if (name.startsWith("hunk-review.")) commands.push(name.slice("hunk-review.".length));
    },
    async exec(name, args, options) {
      calls.push([name, [...args], options?.on]);
      if (name === "sh" && w.noShell) throw new Error("no such program");
      if (name === "hunk") return { code: 0, stdout: JSON.stringify({ sessions: w.sessions }) };
      // Git is real; a remote machine uses this same fixture instead of a live connection.
      try { return { code: 0, stdout: execFileSync(name, args, { cwd: options.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
      catch (e) { return { code: e.status, stdout: e.stdout, stderr: e.stderr }; }
    },
    async hc(args) { sends.push([...args]); return { code: 0 }; },
  };
  const context = vm.createContext({ console });
  const synth = (exports) => new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context });
  const modules = { herdr: synth(herdr), "gpui-kit": synth({ View: class {}, div: element, svg: element, image: element }),
    "gpui-base": synth({ h_flex: element, v_flex: element, Popover: { new: element } }) };
  const main = new vm.SourceTextModule(await readFile(new URL("../mods/hunk-review/main.js", import.meta.url), "utf8"), { context });
  modules["./script.js"] = new vm.SourceTextModule(await readFile(new URL("../mods/shared/script.js", import.meta.url), "utf8"), { context });
  await main.link((name) => modules[name]);
  await main.evaluate();
  const Review = main.namespace.default;
  const service = new Review();
  // Only wait for bounded actions below, not the initial watchers.
  service.init({}, cx);
  await tasks.shift();
  tasks.length = 0;
  return { w, cx, states, service, runs, calls, sends,
    drain: async () => { for (const command of commands.splice(0)) await service.command(command, cx); await flush(); },
    refresh: async () => { service.refresh(cx); await tasks.shift(); tasks.length = 0; },
    command: (command) => service.command(command, cx),
    popup: () => {
      assert.ok(overlays.length, "expected an overlay to open");
      w.props = { ...plain(overlays.pop().props), overlay: "test-overlay" };
      const popup = new Review();
      popup.init({}, cx);
      return popup.render(cx);
    },
    concerns: main.namespace.concerns,
    launch: () => [...runs.filter(([n]) => n === "terminal.open").at(-1)[1].argv],
  };
}

test("review menu launches hunk with scope-specific refs and keeps remote counts read-only", async (t) => {
  const { cwd, base, release, head } = await fixture(t), app = await harness(cwd);
  const prs = (repo, base) => ({ [repo]: [{ number: 42, branch: "topic", common: join(cwd, ".git"), base }] });
  app.states.set("panda-spaces.prs", prs("example.test/work/app", "release"));
  await app.refresh();
  const badge = plain(app.states.get("hunk-review.badge"));
  assert.equal(badge.base, "origin/main");
  assert.equal(badge.prBase, "origin/release");
  assert.deepEqual(badge.scopes, { working: 2, staged: 1, unpushed: 1, branch: 2, pr: 1 });
  await app.command("menu");
  const menu = app.popup();
  for (const [id, argv] of Object.entries({
    working: ["diff", "--watch"], staged: ["diff", "--staged", "--watch"], unpushed: ["diff", release, "--watch"],
    branch: ["diff", base, "--watch"], pr: ["diff", release, "--watch"], history: ["log"],
  })) {
    find(menu, `review-${id}`).click();
    await app.drain();
    assert.deepEqual(app.launch(), ["hunk", ...argv]);
    assert.equal(app.runs.at(-1)[1].place, "right");
  }
  find(menu, "review-commits").click();
  await app.drain();
  const commits = app.popup();
  find(commits, `review-commit:${head}`).click();
  await app.drain();
  assert.deepEqual(app.launch(), ["hunk", "show", head]);
  for (const [repo, argv] of [
    ["example.test/work/app", ["hunk", "diff", base, "--watch"]],
    ["work/app", ["hunk", "gh", "pr", "42", "--repo", "github.com/work/app"]],
    ["tenant.ghe.com/work/app", ["hunk", "gh", "pr", "42", "--repo", "tenant.ghe.com/work/app"]],
  ]) {
    app.states.set("panda-spaces.prs", prs(repo));
    await app.refresh();
    await app.command("pr");
    assert.deepEqual(app.launch(), argv);
  }
  app.w.on = "worker";
  await app.refresh();
  assert.equal(app.states.get("hunk-review.badge").remote, true);
  assert.equal(app.states.get("hunk-review.badge").files, 2);
  assert.equal(app.calls.at(-1)[2], "worker");
  await app.command("menu");
  const remote = app.popup();
  assert.match(text(remote), /hunk runs locally/);
  for (const row of remote.items.filter((row) => row.key?.startsWith("review-"))) assert.equal(Object.hasOwn(row, "click"), false);
  const before = app.runs.length;
  await app.command("branch");
  assert.equal(app.runs.length, before);
});

test("hunk exit opens a per-tab draft; Keep draft, menu reopen, send and copy work", async (t) => {
  const { cwd } = await fixture(t), app = await harness(cwd);
  app.w.terminals = [{ state: "live", address: "local", pid: 12, argv: ["hunk"], labels: { "herdr.tab": "t1" } }];
  app.w.sessions = [{ pid: 12, snapshot: { state: { reviewNotes: [
    { source: "agent", noteId: "hidden", body: "agent note" },
    { source: "user", noteId: "n1", filePath: "indexed", newRange: [3], body: "Check this" },
  ] } } }];
  app.service.tick(app.cx);
  await app.drain();
  app.w.terminals = [];
  app.service.tick(app.cx);
  const sheet = app.popup();
  assert.match(text(sheet), /indexed:3 Check this/);
  assert.doesNotMatch(text(sheet), /agent note/);
  find(sheet, "hr-keep").click(null, app.cx);
  assert.equal(app.states.get("hunk-review.badge").drafts, 1);
  app.w.tab = "t2";
  await app.refresh();
  assert.equal(app.states.get("hunk-review.badge").drafts, 0);
  app.w.tab = "t1";
  await app.refresh();
  await app.command("menu");
  const menu = app.popup();
  assert.equal(menu.items[0].key, "review-draft");
  find(menu, "review-draft").click();
  await app.drain();
  const reopened = app.popup();
  assert.equal(text(find(reopened, "hr-send")), "Copy");
  const note = "indexed:3 — Check this";
  find(reopened, "hr-send").click(null, app.cx);
  await app.drain();
  assert.ok(app.w.clipboard.includes(note));
  assert.equal(app.states.get("hunk-review.badge").drafts, 0);

  app.w.agents = [{ tab: "t1", address: "assistant", title: "Fixture work", program: { name: "Fixture agent" }, status: "working" }];
  app.service.finish({ tab: "t1", notes: [{ id: "n2", file: "indexed", line: 3, body: "Check this" }] });
  find(app.popup(), "hr-send").click(null, app.cx);
  await app.drain();
  assert.equal(app.sends[0][1], "assistant");
  assert.ok(app.sends[0][2].includes(note));
  assert.equal(app.states.get("hunk-review.badge").drafts, 0);
});

test("a count toggles its hunk: clicked again it quits; another scope swaps; other tabs are left alone", async (t) => {
  const { cwd } = await fixture(t), app = await harness(cwd);
  await app.refresh();
  const opens = () => app.runs.filter(([n]) => n === "terminal.open").length;
  const quits = () => app.sends.filter(([cmd]) => cmd === "keys").map(([, address, key]) => `${address}:${key}`);
  await app.command("working");
  assert.equal(opens(), 1);
  // It's up: the core lists it in this tab. Another tab's hunk is someone else's.
  app.w.terminals = [
    { state: "live", address: "h1", pid: 1, argv: ["hunk", "diff", "--watch"], labels: { "herdr.tab": "t1" } },
    { state: "live", address: "h2", pid: 2, argv: ["hunk", "diff", "--watch"], labels: { "herdr.tab": "t2" } },
  ];
  // Hunk holds the focus now: a new place, so the cached repo facts don't apply.
  app.w.cwd = `${cwd}/`;
  const before = app.calls.length;
  await app.command("working");
  assert.equal(opens(), 1, "clicked again: no second hunk");
  assert.deepEqual(quits(), ["h1:q"], "the open one quits as the person would");
  assert.equal(app.calls.length, before, "closing waits on no process");
  await app.command("staged");
  assert.equal(opens(), 2, "another scope opens");
  assert.deepEqual(quits(), ["h1:q", "h1:q"], "after the open one quits");
  assert.deepEqual(app.launch(), ["hunk", "diff", "--staged", "--watch"]);
});

test("a look at the repo is one process, and a linked worktree's Git folder is watched too", async (t) => {
  const { cwd } = await fixture(t), app = await harness(cwd), linked = join(cwd, "linked");
  execFileSync("git", ["worktree", "add", "--detach", linked], { cwd, stdio: "ignore" });
  app.calls.length = 0; app.w.watched = [];
  app.w.cwd = linked;
  await app.refresh();
  assert.equal(app.calls.length, 1);
  const badge = plain(app.states.get("hunk-review.badge"));
  app.w.noShell = true;
  app.states.delete("hunk-review.badge");
  await app.refresh();
  assert.deepEqual(plain(app.states.get("hunk-review.badge")), badge, "Git's own shell answers the same where there is no sh");
  app.w.noShell = false;
  assert.deepEqual(app.w.watched, [linked, join(cwd, ".git")]);
  assert.equal(app.states.get("hunk-review.badge").scopes.working, 0);
  const git = join(cwd, ".git"), own = join(git, "worktrees/linked");
  for (const path of [git, join(own, "index"), join(git, "refs/heads/topic"), join(git, "packed-refs"), join(linked, "file")]) assert.ok(app.concerns(path, git, own), path);
  for (const path of [join(git, "index"), join(git, "HEAD"), join(git, "worktrees/other/index")]) assert.ok(!app.concerns(path, git, own), path);
  assert.ok(app.concerns(join(git, "index"), git, git));
  assert.ok(!app.concerns(join(git, "worktrees/other/HEAD"), git, git));
});
