import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { spaces, panes, focused, exec, hc, watchFolder, theme, run, terminals, agents, notify, checking, nextCommand, props, openOverlay, closeOverlay, shared, setShared } from "herdr";
import { script } from "./script.js";

/** @typedef {import("gpui-kit").Context} Context */
/** @typedef {import("gpui-kit").AsyncContext} AsyncContext */
/** @typedef {import("herdr").AgentInfo} AgentInfo */
/** @typedef {{ id: string, file: string, line: number | null, body: string }} Note */
/** @typedef {{ address: string, tab: string, argv: string[], pids: number[] }} Hunk */
/** @typedef {Hunk & { notes: Note[] }} Review */
/** @typedef {{ tab: string, notes: Note[] }} Ticket */
/** @typedef {{ number: number, branch: string, base?: string, common: string, mine: boolean }} Pull */
/** @typedef {{ sha: string, short: string, subject: string }} Commit */

const BADGE = "hunk-review.badge";
// How often the repo is asked again, for what the watch can't see (ms).
const POLL = 10000;
// Watched changes come in bursts: at most one look this often (ms).
const SETTLE = 1000;
const MOD = "hunk-review";

// Read-only Git commands: a refreshed index or fsmonitor cookie would trigger our own watch.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
// Everything the badge says about a checkout, asked in one process: each launch from here forks the whole app, so a
// dozen Git calls cost far more than the Git work. Arguments: a `common branch base` triple per open PR, the preferred
// ones first; the first that is this checkout's branch is its PR. Answers NUL-ended fields, in the order of `repoFacts`.
const FACTS = `
g() { git ${READ.join(" ")} "$@" 2>/dev/null; }
say() { printf '%s\\0' "$1"; }
files() { g "$@" -z | tr -dc '\\000' | wc -c; }
merge() { [ -n "$head" ] && [ -n "$1" ] && g merge-base HEAD "$1"; }
ahead() { if [ -n "$1" ]; then g rev-list --count "$1..HEAD"; else echo 0; fi; }
changed() { files diff "$1" --no-ext-diff --no-textconv --no-color --no-renames --name-only; }
root=$(g rev-parse --show-toplevel) && [ -n "$root" ] && cd "$root" || exit 1
head=$(g rev-parse --verify --quiet HEAD)
branch=$(g symbolic-ref --quiet --short HEAD)
upstream=$(g rev-parse --abbrev-ref --symbolic-full-name '@{upstream}') || upstream=
common=$(g rev-parse --path-format=absolute --git-common-dir)
base=$(g symbolic-ref --quiet --short refs/remotes/origin/HEAD)
for ref in origin/main origin/master; do
  [ -z "$base" ] && g rev-parse --verify --quiet "refs/remotes/$ref" >/dev/null && base=$ref
done
pull= prBase=$base n=0
while [ $# -gt 0 ]; do
  if [ "$1" = "$common" ] && [ "$2" = "$branch" ]; then pull=$n; [ -n "$3" ] && prBase=origin/$3; break; fi
  shift 3; n=$((n + 1))
done
branchMerge=$(merge "$base")
upMerge=$(merge "$upstream")
pullMerge=
if [ -n "$pull" ]; then if [ "$prBase" = "$base" ]; then pullMerge=$branchMerge; else pullMerge=$(merge "$prBase"); fi; fi
say "$root"; say "$head"; say "$common"; say "$(g rev-parse --absolute-git-dir)"; say "$base"; say "$pull"; say "$prBase"
say "$branchMerge"; say "$upMerge"; say "$pullMerge"
say "$(ahead "$branchMerge")"; say "$(ahead "$upMerge")"
say "$(files status --porcelain=v1 --no-renames --untracked-files=all)"; say "$(changed --cached)"
say "$(if [ -n "$pullMerge" ]; then changed "$pullMerge"; else echo 0; fi)"
`;

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = panes().find((p) => p.pane === f?.pane);
  return {
    space: space?.id ?? null, tab: space?.tabs.find((t) => t.active)?.id ?? f?.tab ?? null,
    cwd: pane?.cwd || f?.cwd || space?.folder || null,
    on: space?.machine ?? (f?.terminal?.includes("/") ? f.terminal.split("/")[0] : null),
  };
}
const key = () => JSON.stringify(location());

/** @param {ReturnType<typeof location>} loc */
async function repoFacts(loc) {
  const { cwd, on } = loc;
  if (!cwd) return null;
  /** @type {Record<string, Pull[]>} */
  const prs = /** @type {Record<string, Pull[]>} */ (on ? {} : shared("panda-spaces.prs") ?? {});
  const pulls = Object.entries(prs).flatMap(([repo, entries]) => entries.map((pr) => ({ ...pr, repo })))
    .sort((a, b) => Number(b.mine) - Number(a.mine));
  const r = await script(FACTS, pulls.flatMap((pr) => [pr.common, pr.branch, pr.base ?? ""]), { cwd, on });
  if (r.code !== 0) return null;
  const said = r.stdout.split("\0"), text = () => said.shift() || null, count = () => Number(text() ?? 0);
  const root = text(), head = text(), common = text(), gitDir = text(), base = text(), at = text(), prBase = text();
  const branchMerge = text(), upMerge = text(), pullMerge = text();
  const ahead = count(), unpushed = count(), files = count(), staged = count(), pr = count();
  if (!root) return null;
  const pull = at === null ? undefined : pulls[Number(at)];
  const host = pull?.repo.split("/").length === 3 ? pull.repo.split("/")[0] : "github.com";
  const prArgs = pull && (host === "github.com" || host.endsWith(".ghe.com"))
    ? ["gh", "pr", String(pull.number), "--repo", `${host === "github.com" && pull.repo.split("/").length === 2 ? "github.com/" : ""}${pull.repo}`]
    : pullMerge ? ["diff", pullMerge, "--watch"] : null;
  return { root, common, gitDir, head, base, ahead, files, branchMerge, upMerge, prArgs, prNumber: pull?.number, prBase: pull ? prBase : null,
    scopes: { working: files, staged, unpushed, branch: ahead, pr } };
}

/** Whether a changed path in a repo's common Git folder says something about this checkout: other worktrees' own files
 * don't, nor, for a linked worktree, the main checkout's. @param {string} path @param {string} common @param {string} gitDir */
export function concerns(path, common, gitDir) {
  if (path === gitDir || path.startsWith(`${gitDir}/`) && !path.startsWith(`${gitDir}/worktrees/`)) return true;
  if (path !== common && !path.startsWith(`${common}/`)) return true;
  return /^(|refs(\/.*)?|packed-refs|config)$/.test(path.slice(common.length + 1));
}

// Every live hunk in a Herdr tab, whoever started it: run directly, or in a shell.
// ponytail: local-only. The hunk CLI runs on this computer, so remote spaces show counts
// without review; upgrade by running `hunk session list` through exec(..., { on }).
/** @returns {Hunk[]} */
function liveHunks() {
  return terminals()
    .filter((t) => t.state === "live" && t.labels?.["herdr.tab"] && !String(t.address).includes("/")
      && (/(^|\/)hunk$/.test(t.argv?.[0] ?? "") || t.foreground?.name === "hunk"))
    .map((t) => ({ address: String(t.address), tab: String(t.labels["herdr.tab"]), argv: Array.isArray(t.argv) ? t.argv.map(String) : [],
      pids: [t.pid, t.foreground?.pid].filter((p) => typeof p === "number") }));
}

/** @param {string} stdout `hunk session list --json` @returns {Map<number, Note[]>} */
function sessionNotes(stdout) {
  /** @type {Map<number, Note[]>} */
  const byPid = new Map();
  const sessions = JSON.parse(stdout).sessions;
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const notes = session.snapshot?.state?.reviewNotes;
    if (typeof session.pid === "number") byPid.set(session.pid, (Array.isArray(notes) ? notes : []).flatMap(userNote));
  }
  return byPid;
}

/** Only the person's notes, not an agent's. @param {any} n JSON from hunk @returns {Note[]} */
function userNote(n) {
  const body = n?.source === "user" && typeof n.body === "string" ? n.body.trim() : "";
  if (!body) return [];
  return [{ id: String(n.noteId), file: String(n.filePath ?? ""), line: typeof n.newRange?.[0] === "number" ? n.newRange[0] : null, body }];
}

/** @param {Note[]} notes */
const message = (notes) => "Address the following code comments in the code:\n\n"
  + notes.map((n) => "- " + n.file + (n.line ? ":" + n.line : "") + " — " + n.body).join("\n");
const plural = (/** @type {number} */ n, /** @type {string} */ word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const STATUS_WORD = { working: "working", blocked: "needs you", done: "done", idle: "idle" };

export default class HunkReview extends View {
  /** @param {import("gpui-shell").Props | undefined} _props @param {AsyncContext} cx */
  init(_props, cx) {
    /** @type {string | null} */ this.target = null;
    this.choosing = false;
    this.popup = props()?.popup;
    if (this.popup === "draft") { this.handle = cx.focus_handle(); this.handle.focus(); }
    if (this.popup || checking()) return;
    /** @type {Record<string, Review>} */ this.reviews = {};
    /** @type {Record<string, Note[]>} */ this.drafts = {};
    /** @type {Record<string, string>} */ this.lastAgent = {};
    /** @type {Record<string, Ticket>} */ this.tickets = {};
    /** The command each tab's hunk was opened for. @type {Record<string, string>} */ this.opened = {};
    /** @type {Set<string>} */ this.sending = new Set();
    /** @type {Awaited<ReturnType<typeof repoFacts>>} */ this.repo = null;
    /** @type {string | null} */ this.context = null;
    /** The folders watched now. @type {Set<string>} */ this.watching = new Set();
    /** @type {string | null} */ this.overlay = null;
    this.sequence = 0;
    this.loading = false;
    this.dirty = false;
    this.polling = false;
    this.live = false;
    this.askedAt = 0;
    this.refresh(cx);
    cx.timer.every(POLL, (cx) => this.refresh(cx));
    // hunk drops its notes the instant it quits, so poll fast while one is live. The rest of tick() follows the panes,
    // agents and terminals, whose changes rerun render.
    cx.timer.every(250, (cx) => { if (this.live) this.tick(cx); });
    cx.spawn(async (cx) => { for (;;) await this.command(await nextCommand(), cx); });
  }

  /** @param {AsyncContext} cx */
  refresh(cx) {
    if (this.loading) { this.dirty = true; return; }
    const loc = location(), context = JSON.stringify(loc);
    if (context !== this.context) { this.context = context; this.repo = null; this.publish(); }
    this.loading = true; this.dirty = false;
    this.askedAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const repo = await repoFacts(loc);
        if (key() !== context) return;
        this.repo = repo;
        this.publish();
        this.watch(loc.on ? null : repo, cx);
      } catch {
        // A machine can disconnect during its Git reads. Retry on the timer.
      } finally {
        this.loading = false;
        if (this.dirty || key() !== context) this.refresh(cx);
      }
    });
  }

  /** Watches the checkout and, for a linked worktree, the repo's Git folder outside it. A folder that can't be watched
   * leaves the set empty, and the next look tries again. @param {Awaited<ReturnType<typeof repoFacts>>} repo @param {AsyncContext} cx */
  watch(repo, cx) {
    const { root = null, common = "", gitDir = "" } = repo ?? {};
    if (this.watched === root) { if (!root || this.watching.size) return; }
    this.watched = root;
    if (!root) { this.watching = new Set(); return; }
    const watching = this.watching = new Set([root, ...(common.startsWith(`${root}/`) ? [] : [common])]);
    for (const folder of watching) cx.spawn(async (cx) => {
      try {
        while (this.watching === watching && watching.size) {
          const paths = await watchFolder(folder);
          if (this.watching === watching && paths.some((p) => concerns(p, common, gitDir))) this.changed(cx);
        }
      } catch { if (this.watching === watching) watching.clear(); }
    });
  }

  /** The first change of a burst shows at once, the rest together. @param {AsyncContext} cx */
  changed(cx) {
    if (this.waiting) return;
    const wait = Math.max(0, this.askedAt + SETTLE - Date.now());
    if (!wait) { this.refresh(cx); return; }
    this.waiting = true;
    cx.timer.after(wait, (cx) => { this.waiting = false; this.refresh(cx); });
  }

  badge() {
    const { tab, space, on } = location(), repo = key() === this.context ? this.repo : null;
    return { tab, space, remote: Boolean(on), drafts: tab ? this.drafts[tab]?.length ?? 0 : 0,
      ahead: repo?.ahead ?? 0, files: repo?.files ?? 0, base: repo?.base ?? null,
      scopes: repo?.scopes ?? { working: 0, staged: 0, unpushed: 0, branch: 0, pr: 0 },
      prNumber: repo?.prNumber ?? null, prBase: repo?.prBase ?? null,
      available: { repo: Boolean(repo), branch: Boolean(repo?.branchMerge), unpushed: Boolean(repo?.upMerge), pr: Boolean(repo?.prArgs), commits: Boolean(repo?.head) } };
  }

  publish() {
    const badge = this.badge();
    if (JSON.stringify(shared(BADGE)) !== JSON.stringify(badge)) setShared(BADGE, badge);
  }

  /** @param {string} command @param {NonNullable<Awaited<ReturnType<typeof repoFacts>>>} repo */
  hunkArgs(command, repo) {
    switch (command) {
      case "working": return ["diff", "--watch"];
      case "staged": return ["diff", "--staged", "--watch"];
      case "unpushed": return repo.upMerge ? ["diff", repo.upMerge, "--watch"] : null;
      case "branch": return repo.branchMerge ? ["diff", repo.branchMerge, "--watch"] : null;
      case "pr": return repo.prArgs;
      case "history": return ["log"];
      default: return /^commit:[0-9a-f]{40,64}$/.test(command) ? ["show", command.slice(7)] : null;
    }
  }

  /** A badge count or menu row toggles its diff: one hunk per tab. Clicked again, the open one quits (`q`, as the person
   * would, so its notes reach the confirm sheet); another scope quits it and opens that one.
   * @param {string} command @param {NonNullable<Awaited<ReturnType<typeof repoFacts>>>} repo @param {string | null} tab */
  openHunk(command, repo, tab) {
    const args = this.hunkArgs(command, repo);
    if (!args) return;
    const here = this.hunksIn(tab);
    const same = here.some((h) => h.argv.length === args.length + 1 && h.argv.slice(1).every((a, i) => a === args[i]));
    for (const h of here) hc(["keys", h.address, "q"]).catch(() => null);
    if (same) return;
    run("terminal.open", { argv: ["hunk", ...args], folder: repo.root, place: "right" });
    if (tab) this.opened[tab] = command;
  }

  /** This tab's live hunks. @param {string | null} tab */
  hunksIn(tab) {
    return tab ? liveHunks().filter((h) => h.tab === tab.split("/").pop()) : [];
  }

  /** The fast way out: the tab's hunk was opened for this very command, so it quits now, before any git (hunk has the
   * focus by then, which makes the location new and the repo facts uncached). True when it did.
   * @param {string} command @param {string | null} tab */
  closeSame(command, tab) {
    const here = this.hunksIn(tab);
    if (!tab || !here.length || this.opened[tab] !== command) return false;
    for (const h of here) hc(["keys", h.address, "q"]).catch(() => null);
    delete this.opened[tab];
    return true;
  }

  /** @param {import("herdr").OverlaySpec} spec */
  showPopup(spec) {
    if (this.overlay) closeOverlay(this.overlay);
    this.overlay = openOverlay({ mod: MOD, kind: "popup", ...spec });
  }

  /** @param {string} command @param {AsyncContext} cx */
  async command(command, cx) {
    const [verb, ticket, address] = command.split(":");
    if (verb === "send" || verb === "discard" || verb === "copied") {
      const snapshot = this.tickets[ticket];
      if (!snapshot) return;
      delete this.tickets[ticket];
      if (verb === "send") this.send(snapshot, address, cx);
      else this.consume(snapshot);
      return;
    }
    const loc = location(), context = JSON.stringify(loc);
    if (verb === "menu") {
      const badge = this.badge();
      this.showPopup({ width: 252,
        height: 12 + 30 * (6 + Number(Boolean(badge.prNumber)) + Number(Boolean(badge.drafts))) + (badge.remote ? 24 : 0),
        props: { popup: "menu", badge, context } });
      return;
    }
    if (loc.on) return;
    if (verb === "draft") { if (loc.tab) this.openDraft(loc.tab); return; }
    if (verb !== "commits" && this.closeSame(command, loc.tab)) return;
    try {
      const repo = (context === this.context ? this.repo : null) ?? await repoFacts(loc);
      if (!repo || key() !== context) return;
      if (verb !== "commits") { this.openHunk(command, repo, loc.tab); return; }
      // ponytail: the picker lists the last 20 commits only. Upgrade: a ref input or paging.
      const log = await exec("git", [...READ, "log", "-20", "--format=%H%x1f%h%x1f%s"], { cwd: repo.root });
      if (key() !== context) return;
      const commits = log.code === 0 ? log.stdout.trimEnd().split("\n").filter(Boolean).map((line) => {
        const [sha, short, subject] = line.split("\x1f"); return { sha, short, subject };
      }) : [];
      this.showPopup({ width: 360, height: Math.min(342, 12 + 30 * Math.max(1, commits.length)), props: { popup: "commits", commits, context } });
    } catch (e) {
      notify({ title: "Review unavailable", body: e instanceof Error ? e.message : String(e), level: "error" });
    }
  }

  /** Follows every live hunk; keeps its last notes, since hunk forgets them as it quits. @param {import("gpui-kit").AsyncContext} cx */
  tick(cx) {
    const f = focused(), seen = f?.terminal && agents().find((a) => a.address === f.terminal);
    if (seen) this.lastAgent[seen.tab] = seen.address;
    // The place only moves with the focus (a cd in the pane included): the rest is read when that did.
    const at = JSON.stringify(f);
    if (at !== this.focus || at === "null") {
      this.focus = at;
      if (key() !== this.context) this.refresh(cx);
    }
    const live = liveHunks();
    this.live = live.length > 0;
    const ids = new Set(live.map((h) => h.address));
    for (const review of Object.values(this.reviews)) {
      if (ids.has(review.address)) continue;
      delete this.reviews[review.address];
      this.finish(review);
    }
    for (const h of live) this.reviews[h.address] ??= { ...h, notes: [] };
    if (!live.length || this.polling) return;
    this.polling = true;
    cx.spawn(async () => {
      try {
        const r = await exec("hunk", ["session", "list", "--json"]);
        if (r.code !== 0) return;
        const byPid = sessionNotes(r.stdout);
        for (const review of Object.values(this.reviews)) {
          const pid = review.pids.find((p) => byPid.has(p));
          const notes = pid === undefined ? null : byPid.get(pid);
          if (!notes || JSON.stringify(notes) === JSON.stringify(review.notes)) continue;
          review.notes = notes;
        }
      } catch {
        // hunk missing or mid-exit: keep the last notes we had.
      } finally { this.polling = false; }
    });
  }


  /** @param {Review} review */
  finish(review) {
    if (!review.notes.length) return;
    const kept = this.drafts[review.tab] ?? [];
    this.drafts[review.tab] = [...kept, ...review.notes.filter((n) => !kept.some((k) => k.id === n.id))];
    this.publish();
    if (location().tab === review.tab && !this.sending.has(review.tab)) this.openDraft(review.tab);
  }

  /** @param {string} tab */
  openDraft(tab) {
    const notes = this.drafts[tab];
    if (!notes?.length || this.sending.has(tab)) return;
    // Props cross view instances. Keep one ticket per tab, so actions consume
    // exactly the notes the sheet showed, not any new notes added meanwhile.
    for (const [id, ticket] of Object.entries(this.tickets)) if (ticket.tab === tab) delete this.tickets[id];
    const ticket = String(++this.sequence);
    this.tickets[ticket] = { tab, notes };
    this.showPopup({ width: 400, height: 290, props: { popup: "draft", tab, notes, ticket, target: this.lastAgent[tab] ?? null } });
  }

  /** @param {Ticket} snapshot */
  consume({ tab, notes }) {
    const rest = (this.drafts[tab] ?? []).filter((n) => !notes.some((sent) => sent.id === n.id));
    if (rest.length) this.drafts[tab] = rest;
    else delete this.drafts[tab];
    this.publish();
  }

  /** @param {Ticket} snapshot @param {string} address @param {AsyncContext} cx */
  send(snapshot, address, cx) {
    const { tab, notes } = snapshot;
    if (this.sending.has(tab)) return;
    const agent = agents().find((a) => a.tab === tab && a.address === address);
    if (!agent) { notify({ title: "Agent left this tab; notes kept", level: "warning" }); return; }
    this.sending.add(tab);
    cx.spawn(async () => {
      try {
        const r = await hc(["send", agent.address, message(notes)]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc send exited ${r.code}`);
        this.lastAgent[tab] = agent.address;
        this.consume(snapshot);
        notify({ title: `Sent ${plural(notes.length, "comment")} to ${agent.program.name}`, level: "success" });
      } catch (e) {
        notify({ title: "Not sent; notes kept", body: e instanceof Error ? e.message : String(e), level: "error" });
      } finally { this.sending.delete(tab); }
    });
  }

  /** @param {string} tab */
  targets(tab) {
    const list = agents().filter((a) => a.tab === tab);
    const agent = list.find((a) => a.address === this.target) ?? list.find((a) => a.address === props().target) ?? list[0] ?? null;
    return { list, agent };
  }

  /** @param {Context} cx */
  render(cx) {
    if (this.popup === "menu" || this.popup === "commits") return this.menu();
    if (this.popup === "draft") return this.sheet();
    if (!checking()) this.tick(cx);
    return div();
  }

  menu() {
    const t = theme(), { badge, commits, overlay, context } = props();
    const row = (/** @type {string} */ command, /** @type {string} */ label, enabled = true, hint = "") =>
      h_flex().id(`review-${command}`).h(30).flex_none().px(8).gap(8).items_center().rounded(5)
        .text_color(enabled ? t.foreground : t.dim).role("button").accessibility_label(label)
        .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => {
          closeOverlay(overlay);
          if (key() === context) run(`${MOD}.${command}`);
        }))
        .child(div().flex_1().min_w(0).truncate().child(label))
        .when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(hint)));
    const box = v_flex().id("review-menu").size_full().min_h(0).p(6).text_size(12).text_color(t.foreground).overflow_y_scrollbar();
    if (this.popup === "commits") {
      return box.children(/** @type {Commit[]} */ (commits).map((c) => row(`commit:${c.sha}`, `${c.short}  ${c.subject}`)))
        .when(!commits.length, (el) => el.child(div().p(8).text_color(t.dim).child("No commits")));
    }
    const { available: a, remote, scopes: s } = badge, local = !remote;
    return box
      .when(badge.drafts > 0, (el) => el.child(row("draft", `Unsent notes (${badge.drafts})`, local)))
      .child(row("working", "Uncommitted", local && a.repo, plural(s.working, "file")))
      .child(row("staged", "Staged", local && a.repo, plural(s.staged, "file")))
      .child(row("unpushed", "Unpushed", local && a.unpushed, plural(s.unpushed, "commit")))
      .child(row("branch", "Branch", local && a.branch, plural(s.branch, "commit")))
      .when(Boolean(badge.prNumber), (el) => el.child(row("pr", `PR #${badge.prNumber}`, local && a.pr, badge.prBase ?? "")))
      .child(row("commits", "Commits ›", local && a.commits))
      .child(row("history", "History", local && a.commits))
      .when(remote, (el) => el.child(div().h(24).px(8).text_color(t.dim).child("hunk runs locally")));
  }

  sheet() {
    const { tab, notes, ticket, overlay } = props();
    const { list, agent } = this.targets(tab), t = theme();
    const name = agent?.program.name ?? "agent";
    const close = () => closeOverlay(overlay);
    const action = (/** @type {string} */ verb) => { run(`${MOD}.${verb}`); close(); };
    const submit = (/** @type {Context} */ cx) => {
      if (agent) action(`send:${ticket}:${agent.address}`);
      else { cx.write_to_clipboard(message(notes)); action(`copied:${ticket}`); }
    };
    const agentRow = (/** @type {AgentInfo} */ a) => h_flex().flex_1().min_w(0).gap(7).items_center()
      .when(Boolean(a.program.icon), (el) => el.child(a.program.tint ? svg(a.program.icon ?? "").size(14).flex_none().text_color(t.muted) : image(a.program.icon ?? "").size(14).flex_none()))
      .child(div().flex_none().child(a.program.name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(a.title))
      .child(h_flex().id(`hr-status-${a.address}`).flex_none().gap(5).items_center().text_size(11).text_color(t[a.status] ?? t.dim)
        .tooltip(STATUS_WORD[a.status])
        .child(a.status === "working" ? svg("mods/hunk-review/working.svg").size(10) : div().size(6).rounded(3).bg(t[a.status] ?? t.dim))
        .child(STATUS_WORD[a.status]));
    const target = h_flex().id("hr-target").h(32).flex_none().px(8).gap(7).items_center().rounded(7).border_1().border_color(t.border)
      .when(Boolean(agent), (el) => el.child("Send to").child(agent ? agentRow(agent) : ""))
      .when(!agent, (el) => el.text_color(t.dim).child("No agent in this tab"))
      .when(list.length > 1, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).child(svg("mods/hunk-review/chevron-down.svg").size(12)));
    const picker = list.length > 1
      ? Popover.new("hr-agent-picker").anchor("top_left").open(this.choosing)
        .on_open_change((open, cx) => { this.choosing = open; cx.notify(); })
        .trigger(target)
        .content(v_flex().id("hr-agent-list").w(320).p(4).gap(1).rounded(8).bg(t.popover).border_1().border_color(t.border).shadow_lg().text_color(t.foreground).text_size(12)
          .children(list.map((a) => h_flex().id(`hr-agent-${a.address}`).h(30).px(8).items_center().rounded(5).cursor_pointer()
            .when(a.address === agent?.address, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.target = a.address; this.choosing = false; cx.notify(); })
            .child(agentRow(a)))))
      : target;
    const button = (/** @type {string} */ id, /** @type {string} */ label, /** @type {(cx: Context) => void} */ click) =>
      h_flex().id(id).flex_1().h(30).items_center().justify_center().rounded(6).border_1().border_color(t.border)
        .role("button").accessibility_label(label).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => click(cx)).child(label);
    return v_flex().id("hr-sheet").size_full().min_h(0).p(12).gap(8).text_size(12).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (e.key === "enter" && !this.choosing) { cx.stop_propagation(); submit(cx); }
      })
      .child(div().font_semibold().child(`hunk closed · ${plural(notes.length, "note")}`))
      .child(v_flex().id("hr-preview").flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(6).rounded(7).bg(t.chrome).border_1().border_color(t.border)
        .children(/** @type {Note[]} */ (notes).map((n) => v_flex().flex_none()
          .child(div().truncate().text_color(t.muted).child(n.file + (n.line ? `:${n.line}` : "")))
          .child(div().child(n.body)))))
      .child(picker)
      .when(agent?.status === "working", (el) => el.child(div().text_color(t.working).child(`${name} is working: sending steers the current run.`)))
      .child(h_flex().flex_none().gap(6)
        .child(button("hr-discard", "Discard", () => action(`discard:${ticket}`)))
        .child(button("hr-keep", "Keep draft", close))
        .child(button("hr-send", agent ? "Send" : "Copy", submit).bg(t.selected)));
  }
}
