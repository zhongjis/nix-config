// Workspace spaces: stable colors, worktrees under their checkout, and groups by machine.
// A row shows ahead/behind and PR status; its agent count and repo fold control appear on hover.
// Keep the fold control visible at rest too, so nested worktrees are discoverable.
// Click to go to the first terminal (or open a shell), right-click for the menu, drag to reorder.
// Vacant worktrees fold into their own summary. Removed folders keep their row if a space is open there.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { Repositories } from "./repos.js";
import { mainIn } from "./space.js";
import { script } from "./script.js";
import { firstTerminal, firstFolder } from "./terminal.js";
import { spaces, machines, panes, terminals, focused, keys, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, home } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const sidebarWidth = () => find(layout(), "sidebar")?.size?.px ?? Infinity;

// Out of the rail, back to the width it had: workspace-chrome's toggle, whose brand row has no room for it on the
// macOS rail. Mods edited before the rail went by width still read the flag.
function expandSidebar() {
  setShared("sidebar.collapsed", false);
  run("layout.resize", { id: "sidebar", px: shared("sidebar.width") ?? 268 });
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
// A removed folder reads "<folder> (deleted)" (Linux /proc): the same place, so what it was (a worktree) is kept.
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return (ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder).replace(/ \(deleted\)$/, "");
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// How often the machine list is asked for (ms): with other machines, and with none known.
const MACHINES = 15000, NO_MACHINES = 60000;
// A repo's Git folder changes in bursts: at most one look this often (ms).
const SETTLE = 1000;

// What the list shows of each folder given, asked in one process: each launch from here forks the whole app. Read-only:
// no optional locks and no fsmonitor cookie, or watch() would wake on it. Answers five NUL-ended fields per folder: how
// it went (ok, `no` repo, gone, or unsure), its top folder, its common Git folder, its branch, and "<ahead> <behind>".
const LOOK = `
g() { git --no-optional-locks -c core.fsmonitor=false "$@"; }
say() { printf '%s\\0' "$1" "$2" "$3" "$4" "$5"; }
for d do
  if [ ! -d "$d" ]; then say gone; continue; fi
  if ! cd "$d" 2>/dev/null; then say unsure; continue; fi
  if ! top=$(g rev-parse --show-toplevel 2>/dev/null); then
    case $(LC_ALL=C g rev-parse --show-toplevel 2>&1) in *"not a git repository"*) say no;; *) say unsure;; esac
    continue
  fi
  say ok "$top" "$(g rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" \
    "$(g symbolic-ref --quiet --short HEAD || echo '(detached)')" \
    "$(g rev-list --left-right --count 'HEAD...@{upstream}' 2>/dev/null)"
done
`;

// Whether a changed path in a repo's Git folder can move a branch, its ahead/behind or the worktree list: a refreshed
// index, a lock or a commit's message can't, and agents running `git status` write those all the time.
export const moves = (path) => !/(^|\/)(index|COMMIT_EDITMSG|[^/]*\.lock)$/.test(path);

// What a stored color name looks like on an avatar (the same in every mod that draws space avatars): the
// theme's own color of that name, or a color picked by hand.
const fill = (t, color) => (color.startsWith("#") ? color : t[color] ?? t.accent);
// Relative luminance of #rgb or #rrggbb, or null for anything else.
function luminance(c) {
  const hex = /^#[0-9a-f]{3}$/i.test(c ?? "") ? [...c.slice(1)].map((x) => x + x).join("") : /^#[0-9a-f]{6}/i.test(c ?? "") ? c.slice(1, 7) : null;
  if (!hex) return null;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// The theme's text color that reads best on a fill: its background or its foreground, whichever contrasts more.
function ink(t, color) {
  const l = luminance(color), contrast = (c) => {
    const m = luminance(c);
    return l == null || m == null ? 0 : (Math.max(l, m) + 0.05) / (Math.min(l, m) + 0.05);
  };
  return contrast(t.surface) > contrast(t.foreground) ? t.surface : t.foreground;
}
// Halfway between two #rrggbb colors: "changes requested" is blocked's red toward working's yellow, an orange no
// theme key carries (Stylix maps ansi3 and working to the same yellow). Anything else: the first color.
function mix(a, b) {
  const rgb = (c) => /^#[0-9a-f]{6}/i.test(c ?? "") ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : null;
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return a;
  return `#${x.map((v, i) => Math.round((v + y[i]) / 2).toString(16).padStart(2, "0")).join("")}`;
}
// panda-subagents' rows (live 50px, hibernated 32px), padding and, under any rows, its key footer (24px): its popup's
// height for what it will list.
const subsHeight = (live, asleep) => Math.min(360, Math.max(46, 12 + 50 * live + 32 * asleep + (live + asleep ? 24 : 0)));

export default class Spaces extends View {
  init(_props, cx) {
    const panels = shared("workspace.panels") ?? ["files"];
    const missing = ["pr", "ci", "fleet"].filter(id => !panels.includes(id));
    if (missing.length) setShared("workspace.panels", [...panels, ...missing]);
    this.repos = new Repositories();
    this.expanded = new Set(JSON.parse(localStorage.getItem("worktrees.expanded") ?? "[]"));
    this.vacantExpanded = new Set();
    this.hovered = null;
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    this.gone = {}; // where() -> { main, worktree } for a space whose folder was removed (main: its repo's main checkout)
    this.opening = {}; // space -> pending shell request from a click
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    // Takes the keyboard while a row is dragged, so Esc can put it back.
    this.keys = cx.focus_handle();
    this.refreshMachines(cx);
    cx.timer.every(MACHINES, cx => {
      if (!window()?.active) return;
      const known = this.machines.length || machines().some((m) => m.name) || Object.keys(this.reconnecting).length;
      if (known || Date.now() - this.machinesAt >= NO_MACHINES - MACHINES / 2) this.refreshMachines(cx);
      // The fallback look in `due`.
      this.checkNew(cx);
    });
  }

  // Called from render, which Herdr reruns whenever spaces, panes or agents change: a new space, a cd or a
  // finished command is seen as it happens. `git status` walks the whole tree, on another machine a process
  // there: only when its answer could have changed (see `due`).
  checkNew(cx, sp = spaces(), ps = panes()) {
    const now = Date.now();
    this.moveOpenedShells(sp, ps, now);
    for (const s of sp) {
      if (this.shown.has(s.id) || this.born[s.id]) continue;
      this.born[s.id] = now;
      // Shown when its git answers (that redraws) or once ordered() stops waiting, whichever is first.
      cx.timer.after(1600, (cx) => cx.notify());
    }
    const due = this.due(now, sp, ps);
    if (due.size) this.refreshGit(due, cx);
    // panda-worktree-menu removed a worktree: its repo's list is looked at again now.
    const stale = shared("panda-spaces.stale");
    if (stale && stale.at !== this.staleAt) {
      this.staleAt = stale.at;
      if (this.repos.groups[stale.repo]) this.repos.groups[stale.repo].at = 0;
    }
    if (window()?.active) {
      const known = new Set(sp.map(s => this.git[where(s, ps)]?.repo));
      for (const g of Object.values(this.git)) if (g && known.has(g.repo)) this.repos.refresh(g, cx);
    }
  }

  // Ends a reorder drag and hands the keyboard back to the pane that had it (taken once the drag left its row).
  endDrag(restore = true) {
    const back = restore ? this.back : null;
    this.pressed = null;
    this.over = null;
    this.back = null;
    if (back?.pane) run("pane.focus", { pane: back.pane });
    else if (back?.terminal) run("pane.focus", { terminal: back.terminal });
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    // Places no space is at now are forgotten: a closed space, an old cd, a removed worktree.
    const live = new Set(Object.values(at));
    for (const k of new Set([...Object.keys(this.git), ...Object.keys(this.gone)])) {
      if (live.has(k)) continue;
      delete this.git[k];
      delete this.checked[k];
      delete this.gone[k];
      this.unsure.delete(k);
    }
    for (const id of Object.keys(this.born)) if (!(id in at)) delete this.born[id];
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window()?.active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    this.machinesAt = Date.now();
    cx.spawn(async cx => {
      const was = JSON.stringify(this.machines);
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      if (JSON.stringify(this.machines) !== was) cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      const was = JSON.stringify([this.git, this.gone]);
      while (this.pending.size) {
        const byMachine = new Map();
        for (const key of this.pending) {
          const [on] = JSON.parse(key);
          byMachine.set(on, [...(byMachine.get(on) ?? []), key]);
        }
        this.pending.clear();
        // Machines side by side: one that is slow or away doesn't hold up the others.
        await Promise.all([...byMachine].map(([on, keys]) => this.check(on, keys, cx)));
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      if (JSON.stringify([this.git, this.gone]) !== was) cx.notify();
    });
  }

  // The git of places on one machine: branch, ahead/behind, their repo.
  async check(on, keys, cx) {
    for (const key of keys) this.checked[key] = Date.now();
    const r = await script(LOOK, keys.map((key) => JSON.parse(key)[1]), { on }).catch(() => null);
    const said = r?.code === 0 ? r.stdout.split("\0") : [];
    for (const [i, key] of keys.entries()) {
      const [state, folder, repo, branch, counts] = said.slice(i * 5, i * 5 + 5);
      this.unsure.delete(key);
      if (state === "gone") {
        // Its folder is gone (a removed worktree; the shells there stay): a plain space now, not asked again. Its repo's
        // main checkout is kept, for the shell a click opens.
        const was = this.git[key];
        this.gone[key] = was ? { main: this.repos.groups[was.repo]?.worktrees[0]?.folder ?? null, worktree: was.linked } : this.gone[key] ?? { main: null, worktree: false };
        this.git[key] = null;
        continue;
      }
      if (!state) {
        // Couldn't ask (the machine is away): keep what it showed, look again later.
        this.git[key] ??= null;
        this.unsure.add(key);
        continue;
      }
      delete this.gone[key];
      if (state !== "ok") {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (state !== "no") this.unsure.add(key);
        this.git[key] = null;
        continue;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const [ahead, behind] = counts.split(/\s+/).map((n) => parseInt(n, 10) || 0);
      const info = { name, folder, branch, ahead, behind: behind ?? 0, repo: JSON.stringify([on, repo]), linked: repo !== `${folder}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
      if (window()?.active || !this.repos.groups[info.repo]) this.repos.refresh(info, cx);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    const mine = JSON.stringify([null, repo]);
    let at = 0, waiting = false;
    const look = (cx) => {
      at = Date.now();
      waiting = false;
      // A worktree added or removed shows at once, not at the list's next minute.
      if (this.repos.groups[mine]) this.repos.groups[mine].at = 0;
      if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
    };
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          const paths = await watchFolder(repo);
          if (waiting || !paths.some(moves)) continue;
          // The first change of a burst shows at once, the rest together.
          const wait = at + SETTLE - Date.now();
          if (wait <= 0) look(cx);
          else {
            waiting = true;
            cx.timer.after(wait, look);
          }
        }
      } catch { this.watching.delete(repo); }
    });
  }

  moveFirst(s, tab) {
    if (s.tabs[0].id !== tab) run("tab.move", { id: tab, index: 1 });
  }

  // tab.new returns no id. Watch only for a new terminal tab in the requested space, once, without refocusing it.
  moveOpenedShells(sp, ps, now) {
    for (const [id, request] of Object.entries(this.opening)) {
      const s = sp.find((x) => x.id === id);
      if (!s || now >= request.until) { delete this.opening[id]; continue; }
      if (!request.before) continue;
      const tabs = s.tabs.filter((tab) => !request.before.has(tab.id));
      const t = firstTerminal({ tabs }, ps);
      if (!t) continue;
      delete this.opening[id];
      this.moveFirst(s, t.tab);
    }
  }

  // A click goes to the space's first terminal (not an agent). Without one it opens a shell tab there, in a folder
  // that still exists; clicks before that tab lists open no second one.
  go(w, cx) {
    run("space.select", { id: w.id });
    const s = spaces().find((x) => x.id === w.id);
    if (!s) return;
    const ps = panes();
    const t = firstTerminal(s, ps);
    if (t) {
      delete this.opening[w.id];
      this.moveFirst(s, t.tab);
      run("pane.focus", { pane: t.pane });
      return;
    }
    if (this.opening[w.id]?.until > Date.now()) return;
    const request = { until: Infinity };
    this.opening[w.id] = request;
    const selected = s.tabs.find((tab) => tab.active)?.id;
    const pane = ps.find((p) => p.tab === selected && p.focused)?.pane;
    const on = s.machine ?? null;
    const folders = [place(s, ps), this.gone[where(s, ps)]?.main, s.folder];
    cx.spawn(async () => {
      // ponytail: on another machine with none of them left, tab.new falls back to the focused terminal's folder.
      const folder = (await firstFolder(folders, on)) ?? (on ? null : home());
      if (this.opening[w.id] !== request) return;
      const current = spaces().find((x) => x.id === w.id);
      if (!current) { delete this.opening[w.id]; return; }
      const target = focused();
      const focus = target?.space === w.id && target.tab === selected && (!pane || target.pane === pane);
      request.before = new Set(current.tabs.map((tab) => tab.id));
      request.until = Date.now() + 3000;
      run("tab.new", { space: w.id, focus, ...(folder ? { folder } : {}) });
    });
  }

  // Any worktree row, with or without a space (panda-worktree-menu); a popup is as tall as its items, height the most.
  worktreeMenu({ w, g, vacant }) {
    const [, common] = JSON.parse(g.repo);
    openOverlay({ mod: "panda-worktree-menu", kind: "popup", width: 260, height: 260,
      props: { folder: g.folder, branch: g.branch ?? null, machine: w.machine ?? null, repo: g.repo, common, space: vacant ? null : w.id } });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(collapsed, sp = spaces(), ps = panes()) {
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null, gone: this.gone[where(w, ps)] ?? null })).filter((r) => this.shown.has(r.w.id));
    const out = [], placed = new Set();
    for (const r of list) {
      if (!r.g) { out.push(r); continue; }
      if (placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const group = list.filter(k => k.g?.repo === r.g.repo);
      // Without a main-checkout space, the first worktree space is the head.
      const head = group.find(k => !k.g.linked) ?? group[0];
      const top = { ...head, tree: null };
      out.push(top);
      group.filter(k => k !== head && !k.g.linked).forEach(k => out.push({ ...k, tree: null }));
      const kids = group.filter(k => k !== head && k.g.linked).map(k => ({ ...k, tree: "└─" }));
      const all = this.repos.groups[r.g.repo]?.worktrees ?? [];
      const vacant = all.filter(wt => !group.some(k => k.g.folder === wt.folder)).map(wt => ({
        w: { id: wt.folder, name: wt.branch ?? base(wt.folder), machine: r.w.machine },
        g: { ...r.g, ...wt, ahead: 0, behind: 0 }, tree: "└─", vacant: true,
      }));
      const open = this.expanded.has(r.g.repo);
      const showVacant = !collapsed && open && this.vacantExpanded.has(r.g.repo);
      const visible = kids.filter(k => open || k.w.active);
      const hidden = [...kids.filter(k => !visible.includes(k)), ...(showVacant ? [] : vacant)];
      Object.assign(top, { count: new Set([...kids, ...vacant].map(k => k.g.folder)).size, failed: hidden.some(k => this.repos.pr(k.g)?.ci === "fail"), open });
      out.push(...visible);
      if (!collapsed && open && vacant.length) {
        out.push({ w: top.w, g: top.g, summary: vacant.length, showVacant });
        if (showVacant) out.push(...vacant);
      }
    }
    return out;
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ps) {
    const rows = this.ordered(collapsed, sp, ps);
    this.subs = this.subFilters(rows);
    const draw = r => r.summary ? this.vacantSummary(r, t) : r.vacant ? this.vacant(r, t) : collapsed ? this.compact(r, t) : this.row(r, t);
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => div().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(8).text_size(12).text_color(t.dim)
      .when(collapsed, el => el.flex().justify_center()).child(collapsed ? "…" : "Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.map(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const folded = this.folded.has(m);
      // The state in words, for the dot's tooltip.
      const said = connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " "), state = said[0].toUpperCase() + said.slice(1);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 2 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.justify_center()).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none())
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt, el => el.child(div().flex_none().child(said)))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).h(22).px(6).flex().items_center().rounded(5).text_color(repair?.error ? t.blocked : t.muted)
              .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).size(24).flex_none().flex().items_center().justify_center().rounded(6)
            .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(`New space on ${m ?? "this computer"}`)
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); })
            .child(svg("mods/workspace-chrome/plus.svg").size(14))))
          .child(div().id(`machine-state-${m ?? "local"}`).size(6).rounded(3).flex_none().bg(connected ? t.done : t.dim).tooltip(state))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(8).gap(7).items_center().rounded(7)
        .when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .child(svg("mods/workspace-chrome/plus.svg").size(12)).when(!collapsed, el => el.child("New space there"));
      if (!collapsed && rebuilt) return [head];
      return [head, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : empty])];
    });
  }

  // Ahead and behind stay visible, independently of PR status.
  gitTail(g, t) {
    return h_flex()
      .flex_none()
      .gap(5)
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  badge(g, t) {
    const pr = this.repos.pr(g);
    if (!pr) return null;
    // CI and review are independent. Passing checks alone do not make a PR ready.
    const [mark, color, ci] = pr.ci === "fail" ? ["x", t.blocked, "CI failing"]
      : pr.ci === "pending" ? ["clock", t.working, "CI running"]
      : pr.ci === "pass" ? ["check", t.done, "CI passed"] : [];
    const changes = pr.review === "CHANGES_REQUESTED", approved = pr.review === "APPROVED";
    const review = changes ? "changes requested" : !approved ? "waiting for review"
      : pr.ci === "pass" || pr.ci === null ? "approved, ready to merge" : "approved";
    const reviewColor = changes ? mix(t.blocked, t.working) : approved ? t.done : t.muted;
    const label = [`#${pr.number}`, ci, review].filter(Boolean).join(" · ");
    return h_flex().id(`pr-${g.repo}-${g.folder}-${pr.number}`).flex_none().h(24).px(4).gap(3).items_center().rounded(5).text_size(11.5).text_color(t.muted)
      .cursor_pointer().hover(s => s.bg(t.hover)).role("button").accessibility_label(label).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => {
        cx.stop_propagation();
        setShared("pr.select", { repo: pr.repo, number: pr.number, at: Date.now() });
        run("layout.select", { stack: "panel-body", child: "pr" });
        run("layout.show", { id: "panel" });
      })
      .child(mark ? svg(`mods/workspace-chrome/${mark}.svg`).size(12).text_color(color)
        : div().size(7).rounded(4).bg(reviewColor))
      .child(div().text_color(changes ? reviewColor : t.muted).child(`#${pr.number}`));
  }

  // A branch with its prefix ("feat/") dimmed, so the part that names the work reads first.
  branchLabel(branch, color, t) {
    const cut = branch.lastIndexOf("/") + 1;
    return h_flex().min_w(0).flex_1().text_color(color)
      .when(cut > 0 && !this.tight, el => el.child(div().max_w(44).truncate().text_color(t.dim).child(branch.slice(0, cut))))
      .child(div().min_w(0).truncate().text_ellipsis_start().child(branch.slice(cut)));
  }

  // On a repo's row: a chevron that folds or unfolds its worktrees.
  worktreeChip(r, t) {
    const label = `${r.open ? "Hide" : "Show"} ${r.count} worktree${r.count > 1 ? "s" : ""}`;
    return h_flex().id(`worktrees-${r.g.repo}`).flex_none().size(24).items_center().justify_center().rounded(5)
      .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .role("button").accessibility_label(label).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => {
        cx.stop_propagation();
        r.open ? this.expanded.delete(r.g.repo) : this.expanded.add(r.g.repo);
        localStorage.setItem("worktrees.expanded", JSON.stringify([...this.expanded]));
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${r.open ? "down" : "right"}.svg`).size(13).flex_none());
  }

  vacantSummary({ g, summary, showVacant }, t) {
    const title = `Unopened worktree${summary === 1 ? "" : "s"}`;
    const label = `${showVacant ? "Hide" : "Show"} ${summary} ${title.toLowerCase()}`;
    return h_flex().id(`vacant-${g.repo}`).relative().h(26).flex_none().pl(23).pr(10).gap(7).items_center().rounded(8).text_size(11.5).text_color(t.muted)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).role("button").accessibility_label(label).tooltip(label)
      .on_click((_e, cx) => {
        showVacant ? this.vacantExpanded.delete(g.repo) : this.vacantExpanded.add(g.repo);
        cx.notify();
      })
      .child(this.guide(t))
      .child(svg(`mods/workspace-chrome/chevron-${showVacant ? "down" : "right"}.svg`).size(13).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(title))
      .child(div().flex_none().child(String(summary)));
  }

  guide(t) {
    return div().absolute().left(14).top(0).bottom(0).w(1).bg(t.border);
  }

  hoverRow(id, on, cx) {
    const hovered = on ? id : this.hovered === id ? null : this.hovered;
    if (hovered === this.hovered) return;
    this.hovered = hovered;
    cx.notify();
  }

  // Each row's main-agent filter (space.js), read once per render: a shown worktree row takes those working in its
  // folder; a space row the rest of that space's. `rows` are the drawn rows.
  subFilters(rows) {
    const all = terminals();
    const trees = rows.filter((r) => r.tree && r.g?.folder).map((r) => r.g.folder);
    const out = new Map();
    for (const r of rows) {
      if (r.summary) continue;
      const f = r.tree && r.g?.folder ? { folder: r.g.folder } : { space: r.w.id, except: trees };
      const live = mainIn(all, f).length;
      if (live) out.set(r, { filter: f, n: live, live, asleep: 0 });
    }
    return out;
  }

  // How many main agents run on a row, in green; a click lists them (panda-subagents), by status, to peek at.
  subChip(w, { filter, n, live, asleep }, t) {
    return h_flex().id(`subs-${w.id}`).flex_none().h(22).gap(3).px(6).items_center().rounded(5).text_size(11).text_color(t.ansi2)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .role("button").accessibility_label("Show agents")
      .tooltip(`${n} agent${n > 1 ? "s" : ""} running`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "panda-subagents", kind: "popup", width: 300, height: subsHeight(live, asleep), props: { filter } });
      })
      .child(svg("icons/agent.svg").size(12).flex_none())
      .child(String(n));
  }

  // A worktree without a space: the same line as an open one, dimmed; a click opens it.
  vacant(r, t) {
    const { w, g } = r;
    const id = `worktree-${g.repo}-${g.folder}`;
    const hovered = this.hovered === id;
    const subs = this.subs?.get(r), badge = this.badge(g, t);
    const branch = g.branch ?? w.name, label = `Open ${branch} as a space`;
    return h_flex().id(id).relative().h(28).flex_none().pr(6).gap(3).items_center().rounded(8).text_size(12)
      .on_hover((on, cx) => this.hoverRow(id, on, cx))
      .on_mouse_down("right", () => this.worktreeMenu(r))
      .child(this.guide(t))
      .child(h_flex().id(`${id}-open`).h_full().flex_1().min_w(0).pl(this.tight ? 37 : 45).gap(7).items_center().rounded(7)
        .cursor_pointer().hover(s => s.bg(t.hover)).role("button").accessibility_label(label).tooltip(label)
        .on_click(() => run("space.new", { folder: g.folder, machine: w.machine ?? "" }))
        .child(svg("mods/workspace-chrome/plus.svg").size(13).flex_none().text_color(t.accent))
        .child(this.branchLabel(branch, hovered ? t.foreground : t.muted, t)))
      .when(hovered && Boolean(subs), el => el.child(this.subChip(w, subs, t)))
      .when(Boolean(badge), el => el.child(badge));
  }

  // A space's avatar: its color, and on it `label` in whichever theme text color reads best there.
  avatar(w, t, label) {
    const color = fill(t, this.colors?.[w.id] ?? "ansi6");
    return h_flex().size(18).flex_none().rounded(5).bg(color).items_center().justify_center().text_size(11).font_bold().text_color(ink(t, color)).child(label);
  }

  row(r, t) {
    const { w, i, g, tree, gone } = r;
    const on = w.active;
    const id = `space-${w.id}`;
    const hovered = this.hovered === id;
    const prefix = w.name.indexOf("_");
    // An owner prefix goes only where the rest is the folder's own name: the sessionizer's `<org>_<repo>` (named for
    // it), or one Herdr made that way. A name the person typed, or a folder with `_` in it (`my_tool`), shows whole.
    const made = prefix > 0 && w.name.slice(prefix + 1) === base(w.folder ?? "").replace(/\./g, "_");
    const label = made ? w.name.slice(prefix + 1) : w.name;
    const detail = gone ? `${gone.worktree ? "worktree" : "folder"} removed — its shells still run there`
      : [w.name, g && `${g.name} · ${g.branch ?? "detached"}`].filter(Boolean).join("\n");
    const subs = this.subs?.get(r), badge = this.badge(g, t);
    const color = fill(t, this.colors?.[w.id] ?? "ansi6");
    return v_flex()
      .relative()
      .id(id)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .cursor_pointer()
      .when(Boolean(tree), el => el.child(this.guide(t)))
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover((over, cx) => this.hoverRow(id, over, cx))
      .when(this.pressed === i && this.over !== i, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === i && this.pressed !== i, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.pressed < i, line => line.bottom(0))
          .when(this.pressed > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = i;
        this.over = i;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = spaces()[this.pressed];
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? i : null;
        // Off its own row it's a drag: the sidebar takes the keyboard, so Esc can put it back.
        if (i !== this.pressed && !this.back) {
          this.back = focused();
          this.keys.focus();
        }
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        if (from !== null && over === i && from !== i) {
          this.endDrag();
          run("space.move", { id: spaces()[from].id, index: i + 1 });
        } else if (from === i) {
          this.endDrag(false);
          this.go(w, cx);
        } else this.endDrag();
        cx.notify();
      })
      // A worktree's space gets the worktree menu; the rest Herdr's.
      .on_mouse_down("right", () => g?.linked ? this.worktreeMenu(r) : this.menu(w))
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .when(Boolean(tree), el => el.pl(24).text_size(12).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.muted)))
          .when(!tree, el => el.child(div().size(8).rounded(2).flex_none().bg(color)))
          // The name gives way first when the row is short of room; what follows it keeps its size.
          .child(div().id(`${id}-name`).flex_1().min_w(0).truncate().tooltip(detail)
            .when(Boolean(tree), el => el.text_ellipsis_start())
            .text_color(gone ? t.dim : tree || on || hovered ? t.foreground : t.muted)
            .when(Boolean(gone), el => el.line_through()).child(label))
          .when(hovered && Boolean(subs), el => el.child(this.subChip(w, subs, t)))
          .when(Boolean(r.failed), el => el.child(div().id(`${id}-worktrees-failing`).size(8).rounded(4).flex_none().bg(t.blocked)
            .tooltip("CI failing on a hidden worktree")))
          .when(Boolean(g?.ahead || g?.behind), el => el.child(this.gitTail(g, t)))
          .when(Boolean(badge), el => el.child(badge))
          .when(Boolean(g && r.count), el => el.child(this.worktreeChip(r, t))),
      );
  }

  // The rail: each space's avatar color and initial, with its full name on hover. The active one is the raised
  // band with the accent bar at its edge (the rail's only bar). There's no separate PR dot here: only a failing check
  // shows, as a mark on the avatar's corner. Agent state stays in the agents list, so no ring.
  compact({ w, g }, t) {
    const failing = this.repos.pr(g)?.ci === "fail";
    return h_flex()
      .id(`space-${w.id}`)
      .relative()
      .h(28)
      .flex_none()
      .justify_center()
      .items_center()
      .cursor_pointer()
      .when(w.active, (el) => el.bg(t.raised).child(div().absolute().left(0).top(6).bottom(6).w(2).rounded(1).bg(t.accent)))
      .hover((s) => s.bg(w.active ? t.raised : t.hover))
      .tooltip(failing ? `${w.name} · CI failing` : w.name)
      .on_click((_e, cx) => this.go(w, cx))
      .child(this.avatar(w, t, [...w.name][0]?.toUpperCase() ?? "?").relative()
        // 8px of red in a 1px ring of the rail's color, so it stands off the avatar.
        .when(failing, (el) => el.child(h_flex().absolute().right(-4).bottom(-4).size(10).rounded(3).border(1).border_color(t.surface).bg(t.blocked)
          .items_center().justify_center().child(svg("mods/panda-spaces/ci-fail.svg").size(6).text_color(t.surface)))));
  }

  // The rail's top: the macOS traffic lights fill the brand row there, so expanding gets its own row under it (the
  // wide toggle's icon), then a new space. Each an icon centered in a 28px target.
  railHead(t, newKey) {
    const button = (id, icon, label, action) => div().id(id).size(28).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.raised).text_color(t.foreground))
      .role("button").accessibility_label(label).tooltip(label).on_click(action).child(svg(icon).size(16));
    return v_flex().flex_none().items_center()
      .when(window()?.platform === "macos", el => el
        .child(button("sidebar-expand", "mods/workspace-chrome/sidebar.svg", "Expand sidebar", expandSidebar))
        .child(div().h(6).flex_none()))
      .child(button("space-new", "mods/workspace-chrome/plus.svg", newKey ? `New space  ${newKey}` : "New space", () => run("space.new")));
  }

  render(cx) {
    const t = theme();
    const width = sidebarWidth(), collapsed = width < 160;
    this.tight = width < 250;
    const sp = spaces(), ps = panes();
    this.checkNew(cx, sp, ps);
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const ids = new Set(sp.map(p => p.id));
    const stored = shared("space.colors") ?? {};
    const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(stored).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    this.colors = kept;
    const newKey = keys().find((b) => b.section === "global" && b.action === "space.new")?.keys;
    return v_flex().id("spaces-root").size_full().min_h(0).bg(t.chrome).text_size(13)
      // Esc puts a dragged row back (the sidebar holds the keyboard only while one is dragged).
      .track_focus(this.keys).on_key_down((e, cx) => {
        if (e.key !== "escape" || this.pressed === null) return;
        this.endDrag();
        cx.notify();
      })
      .child(collapsed ? this.railHead(t, newKey) : h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(12).font_medium().text_color(t.muted)
        .child("Spaces")
        .child(div().id("space-new").role("button").accessibility_label("New space").size(26).flex_none().flex().items_center().justify_center().rounded(6)
          .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(newKey ? `New space  ${newKey}` : "New space")
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().id("spaces-list").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always")
        // Released anywhere in the list, or the pointer leaving it (Herdr reports no release outside), ends a drag.
        .on_mouse_up("left", (_e, cx) => { if (this.pressed === null) return; this.endDrag(); cx.notify(); })
        .on_hover((on, cx) => {
          if (on) return;
          if (this.hovered !== null) this.hoverRow(this.hovered, false, cx);
          if (this.pressed !== null) { this.endDrag(); cx.notify(); }
        })
        .children(this.grouped(t, collapsed, sp, ps)));
  }
}
