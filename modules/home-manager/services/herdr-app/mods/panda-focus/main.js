// The focus sidebar: no spaces, only the agents still asking for attention, as cards, latest news first.
// Below, as in T3: Working (busy agents, folded) and Settled (put away by hand until new work brings them back).
// Settled lives on the agent's own terminal as `settled=<ms>:<turn>`: it ends with the terminal, every mod
// sees it, and a turn ended since says there was new work even while no window watched. Looking doesn't count.
// Settled Claude Code, Pi, Codex or Copilot is freed at once: the agent exits, its resume command is kept
// (shared "panda-focus.closed"), and its pane closes. Click the closed row to resume it. Clean up can close
// settled agents without keeping rows, forget closed rows, and close shells a settled agent left behind.
// A short-lived Undo batch keeps the resume information even for rows removed during cleanup.
// Snoozed, as T3's threads: `snoozed=<wake ms>:<ms snoozed>` on the terminal hides the agent on a Snoozed shelf (still
// running) until its wake time, until it needs the person (blocked), or until Wake. Pinning or settling ends it.
// Reboots: each local Claude Code, Pi or Codex terminal is kept by the core and labelled with the line that resumes
// its session (`resume=`) and its terminal's pid (`resume.pid=`). The line comes from integrations/claude.sh,
// integrations/pi.ts and integrations/codex.sh, which the `claude`/`pi`/`codex` shims (Home Manager, first on PATH
// only in Herdr shells) pass to each launch; nothing is installed into Claude Code, Pi or Codex. A kept terminal comes back from a reboot as a shell
// with a new pid in the same pane: the line is typed into it, or, for a settled one, kept as a closed row.
// The same integrations re-inject an orchestrator's or worker's state after a context compaction: on a terminal labelled
// `orch-context=<script>` they run that script and add its output to the agent's context.
// Hibernating: an orchestrator worker (a sub-agent labelled `hibernate=ok`, never Codex) idle past HIBERNATE is exited
// the same way. Its terminal finishes with `hibernated=<ms>` and `resume=<line>` on it, so it can be revived (shared
// revive.js: the launch contract comes back from that finished terminal); shared "panda-focus.hibernated" lists them
// for the cards and the sub-agents popup. Its resume line is `env K=V... <agent line>` (ENV_KEPT, for the skill's
// restart), the browser namespace and bead identity in front.
// Orchestrators (an `[o] ` pane, tab or title, an `orch-context` label, or live children labelled `orch=<address>`):
// every ORCH_EVERY while the window shows, the tasks of each one's session (its newest open epic, the one the Agents
// panel draws) are summed (bd.js loadSummaries, tasks.js) into shared "orch.summary" ({ [address]: { epic, total,
// merged, inPr, you, waiting, working, text, at, youBead, youKey } }, written only when it changed, `at` then being when
// it last changed). A read that fails drops that orchestrator's summary, so a stale one never lingers. Their card's
// workers chip says that text, red when a task waits on the person. A sub-agent's status flip or a fresh
// `orch.in=<ms>:<kind>` label shows as a ticker on its card. Card times count from the clock (clock.js): what the rail
// saw change, else the core's live status time (`hc get`), never terminals()' stale status_ms; shared
// "panda-focus.since" publishes them for the Agents panel.
// Keys, as mod commands (`panda-focus.<command>`): settle, next-needs (the next agent, in rail order, that is stuck or
// has a task waiting on the person; for such an orchestrator also the Agents panel at that task), snooze (the snooze
// menu, or wake when the agent in view is snoozed), wake, undo (the last Settle batch), next / prev (the rail's cards
// in order), search (the card filter) and cleanup (the Clean up popup).

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, Input, InputState } from "gpui-base";
import { agents, terminals, panes, spaces, focused, run, openOverlay, closeOverlay, checking, hc, exec, notify, theme, shared, setShared, setAgentOrder, props, nextCommand, settings, layout, home, readTextFile, window } from "herdr";
import { namer, termName } from "./name.js";
import { ownerOf, hostOf, kidStatus, descendants, treeStatus, isOrchName } from "./tree.js";
import { firstFolder } from "./terminal.js";
import { agentWord, ago, took } from "./words.js";
import { buildTasks, summary } from "./tasks.js";
import { Clock } from "./clock.js";
import { beadsDir, fleetMark, loadSummaries, statusMs } from "./bd.js";

const BUSY = new Set(["working", "blocked"]);
// A theme color at some opacity (#rgb or #rrggbb); any other color gives `solid` instead.
function tint(color, alpha, solid) {
  const hex = /^#[0-9a-f]{3}$/i.test(color ?? "") ? "#" + [...color.slice(1)].map((x) => x + x).join("") : color;
  return /^#[0-9a-f]{6}$/i.test(hex ?? "") ? hex + Math.round(alpha * 255).toString(16).padStart(2, "0") : solid;
}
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
// panda-subagents' rows (live 50px, hibernated 32px), padding and, under any rows, its key footer (24px): its popup's
// height for what it will list.
const subsHeight = (live, asleep) => Math.min(360, Math.max(46, 12 + 50 * live + 32 * asleep + (live + asleep ? 24 : 0)));
// The list's header row (px): the lifted row's copy stays below it and the Pinned label.
const HEAD = 41;
// The settled tail opens on this many, then grows by MORE.
const FIRST = 10, MORE = 25;
// The Settled shelf shows this many rows at most; the rest scroll.
const SETTLED_ROWS = 5;
// A run that stops stays on the Working shelf this long (ms), as in T3: a quick continuation doesn't move it twice.
const GRACE = 2000;
// The last word when times tie, so the order doesn't follow the order the data came in.
const byAddress = (x, y) => x.address.localeCompare(y.address);
// Closed settled agents: [{key, title, space, cwd, program, argv, at}], newest first.
const CLOSED = "panda-focus.closed";
const UNDO = "panda-focus.undo", UNDO_MS = 10000;
const ACTION = "panda-focus.action";
const UNREAD = "panda.unread";
// Hibernated workers: [{address, name, parent, space, cwd, line, at, title, program}], newest first.
const HIBERNATED = "panda-focus.hibernated";
// A snooze picked in the menu, for the sidebar to write: {address, until, at}. The menu closes as it's picked,
// which ends that copy before an `hc label` of its own would run.
const SNOOZE = "panda-focus.snooze";
// How each agent exits from its prompt, and the resume line it prints then (both checked by hand: Claude Code
// "Resume this session with: claude --resume <uuid>", Pi "To resume this session: pi --session <id>", Codex
// "To continue this session, run: codex resume <uuid>"; a Codex quit before its first message prints none; Copilot
// "Resume     copilot --resume=<uuid>" in its exit summary).
const EXIT = { "claude-code": ["ctrl+c", "ctrl+c"], pi: ["ctrl+d"], codex: ["ctrl+c", "ctrl+c"], copilot: ["ctrl+c", "ctrl+c"] };
const RESUME = /claude --resume [0-9a-f-]{36}|pi --session [0-9a-zA-Z-]+|codex resume [0-9a-f-]{36}|copilot --resume=[0-9a-f-]{36}/g;
// Codex must run with --no-daemon inside herdr-core, or its commands run outside it: its printed line gets the flag.
const resumeLine = (line) => line.replace(/^codex resume /, "codex --no-daemon resume ");
const pause = () => exec("sleep", ["0.3"]).catch(() => null);
// How long an orchestrator worker sits idle before it's hibernated (ms).
const HIBERNATE = 5 * 60000;
// Arriving in Active needing the person (blocked, done), a card glows in its status color, fading natively over
// GLOW (ms): a cue for the corner of the eye, beside Herdr's own sound and toast. A section change reorders at once.
const GLOW = 1200;
// Orchestrator summaries for the cards, and how often they are read while the window shows (ms).
const ORCH = "orch.summary";
// What each agent card's corner counts from ({ [address]: ms }), for the Agents panel's header.
const SINCE = "panda-focus.since";
const ORCH_EVERY = 30000;
// A card's ticker: shown for TICK (ms), faded out over FADE, gone after TICK + FADE + 200. An `orch.in` label counts as
// news for FRESH (ms).
const TICK = 3000, FADE = 1200, FRESH = 5000;
// What a worker keeps when hibernated (read from its argv's `env` prefix), in the order written to its resume line.
const ENV_KEPT = ["AGENT_BROWSER_NAMESPACE", "AGENT_BROWSER_IDLE_TIMEOUT_MS", "BEADS_ACTOR", "ORCH_BEAD", "BEADS_DIR", "BEADS_DOLT_SHARED_SERVER"];
// Can be closed and resumed: a local agent that prints a resume line.
const closable = (a) => Boolean(EXIT[a.app]) && !a.address.includes("/");
// How often the resume labels are brought up to date (ms): a reboot loses at most this much of a session switch.
const REMEMBER = 15000;
// How long a typed resume line gets to bring its agent up before it counts as failed (ms).
const RESUMING = 90000;
// How often the sidebar looks whether a time it shows has moved on (ms).
const AGES = 5000;
// How long after the mod starts it looks for recovered shells more often (ms).
const STARTUP = 60000;
// A shell at its prompt, by the foreground process's name (a login shell's starts with "-").
const SHELL = /^-?(zsh|bash|fish|sh|dash|nu)$/;

// The sidebar's rail goes by its width, not a flag (as workspace-chrome reads it): dragging its edge narrows it too.
const sidebar = (n) => (n?.id === "sidebar" ? n : (n?.children ?? []).map(sidebar).find(Boolean));
const narrow = () => (sidebar(layout())?.size?.px ?? Infinity) < 160;
// Out of the rail, back to the width it had: workspace-chrome's toggle. Mods edited before the rail went by width
// still read the flag.
function expandSidebar() {
  setShared("sidebar.collapsed", false);
  run("layout.resize", { id: "sidebar", px: shared("sidebar.width") ?? 268 });
}

// T3's default snooze menu: one and three hours on, 6 PM today (gone once past), 9 AM tomorrow and next Monday
// (on a Sunday that's tomorrow, so it shows once).
function snoozes(now) {
  const at = (days, h) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime(); };
  return [
    { id: "1h", label: "In 1 hour", until: now + 3600000 },
    { id: "3h", label: "In 3 hours", until: now + 3 * 3600000 },
    { id: "evening", label: "This evening", until: at(0, 18) },
    { id: "tomorrow", label: "Tomorrow", until: at(1, 9) },
    { id: "monday", label: "Monday", until: at((8 - new Date(now).getDay()) % 7 || 7, 9) },
  ].filter((p, i, xs) => p.until > now && !xs.slice(0, i).some((q) => q.until === p.until));
}

// When a snooze ends: 6:00 PM, Tomorrow 9:00 AM, Mon 9:00 AM, 3/14 9:00 AM.
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function wakes(ms, now) {
  const d = new Date(ms), h = d.getHours(), time = `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  const days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  return days <= 0 ? time : days === 1 ? `Tomorrow ${time}` : days < 7 ? `${DAYS[d.getDay()]} ${time}` : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

// The program's icon from the app's table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// `K=V` for each ENV_KEPT key in the `env` prefix of an argv (`env K=V ... agent`, or bare assignments), values with no
// whitespace only: the words of an `env <K=V...> ` that go before an agent's resume line. "" when there are none.
function envPrefix(argv) {
  const found = new Map();
  let at = /(^|\/)env$/.test(argv?.[0] ?? "") ? 1 : 0;
  for (; at < (argv?.length ?? 0); at++) {
    const x = String(argv[at]), eq = x.indexOf("=");
    if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(x.slice(0, eq))) {
      const v = x.slice(eq + 1);
      if (ENV_KEPT.includes(x.slice(0, eq)) && v && !/\s/.test(v)) found.set(x.slice(0, eq), v);
    } else if (!x.startsWith("-")) break;
  }
  return ENV_KEPT.filter((k) => found.has(k)).map((k) => `${k}=${found.get(k)}`).join(" ");
}

// The line that revives a hibernated worker: its agent line with the identity of its argv in front.
function resumeWithEnv(argv, line) {
  const env = envPrefix(argv);
  return env ? `env ${env} ${line}` : line;
}

// The live orchestrators' addresses on this machine: a pane, tab or title marked `[o] ...` (tree.js isOrchName, as the
// Agents panel reads it), a terminal labelled `orch-context`, or a live terminal a child names in its `orch` label.
function orchestrators(all, ps, tabName) {
  const live = new Set(all.filter((k) => k.state === "live").map((k) => k.address));
  const out = new Set();
  const add = (address) => { if (address && !address.includes("/") && live.has(address)) out.add(address); };
  for (const k of all) {
    if (k.state !== "live") continue;
    // Workers carry `orch-context` too (their own context script), with an `orch` label naming their parent.
    if (k.labels?.["orch-context"] && !k.labels?.orch) add(k.address);
    if (k.labels?.orch) add(hostOf(all, k.labels.orch));
  }
  for (const p of ps) if ([p.name, p.title, tabName(p.tab)].some(isOrchName)) add(p.terminal);
  return out;
}

// What a card's ticker says about a sub-agent: the label's news (fresh `orch.in=<ms>:<kind>`, not shown yet), else its
// status flip (`was` to `now`: working again is down, a stop or a stuck prompt is up). null when there is none.
// `color` names the theme color.
function tickText(address, name, label, was, now, at, seen) {
  const [ms, kind] = String(label ?? "").split(":"), sent = Number(ms);
  if (kind && Number.isFinite(sent) && at - sent < FRESH && !seen.has(`${address}:${ms}`)) {
    seen.set(`${address}:${ms}`, at);
    return { text: `↓ ${kind === "command" ? "command sent to" : kind} ${name}`, color: "accent" };
  }
  if (!was || was === now) return null;
  // A flip alone doesn't say who sent the work; the label above does. A sub-agent at a prompt is its parent's to
  // answer, so it doesn't say "needs you".
  return now === "working" ? { text: `↓ ${name} working`, color: "accent" }
    : now === "blocked" ? { text: `↑ ${name} at a prompt`, color: "blocked" } : { text: `↑ ${name} reported`, color: "done" };
}

// An orchestrator's tasks in its session (its newest open epic), as the summary the cards show (`found`:
// loadSummaries' Map). The same rows the Agents panel builds, so both say the same.
export function summaries(found, ctx) {
  const out = {};
  for (const [orch, { session }] of found) {
    if (!session) continue;
    const tasks = buildTasks({ ...session, ...ctx });
    if (!tasks.length) continue;
    const you = tasks.find((t) => t.turn === "you");
    out[orch] = { epic: session.epic.id, ...summary(tasks), youBead: you?.id ?? null, youKey: you?.key ?? null, at: ctx.now };
  }
  return out;
}

// Same summaries, whatever their times.
const sameSummaries = (x, y) => {
  const flat = (o) => JSON.stringify(Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, { ...v, at: 0 }]));
  return flat(x) === flat(y);
};

export default class Focus extends View {
  init(_props, cx) {
    // Popup copies send their picks back to the sidebar; they do not run its background passes.
    if (props()?.snooze || props()?.cardMenu || props()?.cleanup) return;
    this.search = InputState.new({ placeholder: "Search agents" });
    this.searchAt = 0;
    this.searchKeys = cx.focus_handle();
    this.searchScroll = ScrollHandle.new();
    this.search.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
    this.search.on("change", (_e, cx) => {
      this.searchAt = 0;
      this.searchScroll.scroll_to_item(0);
      cx.notify();
    });
    this.search.on("submit", (_e, cx) => this.submitSearch?.(cx));
    this.exits = new Map();
    // Each agent's last state, when we saw it set going or come back (ms; 0: before we were watching), the turns
    // it had ended then, and for one that just stopped, when its run started.
    this.changed = JSON.parse(localStorage.getItem("changes") ?? "{}");
    this.open = localStorage.getItem("open") === "true";
    this.workOpen = localStorage.getItem("working-open") === "true";
    this.napOpen = localStorage.getItem("snoozed-open") === "true";
    this.limit = FIRST;
    // Labels written but not back from the core yet: label → address → value ("" = removed).
    this.pending = { settled: {}, snoozed: {}, [UNREAD]: {} };
    this.labelWrites = new Map();
    // Agents being exited by retire() right now: only these read "closing".
    this.closing = new Set();
    this.hovered = null;
    // When the first of the drawn times reads differently (ms).
    this.agesAt = Infinity;
    // Takes the keyboard while a row is lifted, so Esc can put it back.
    this.keys = cx.focus_handle();
    // When each card's agent last changed, as the core says it on first sight (terminals() status_ms is stale).
    this.clock = new Clock((address) => (checking() || address.includes("/") ? Promise.resolve(null) : statusMs(address).catch(() => null)));
    // Sub-agents' last status and the `orch.in` labels already shown (key -> ms), for the cards' ticker; each card's
    // ticker ({text, color, at}); the live orchestrators (set by render).
    this.kidSeen = new Map();
    this.inSeen = new Map();
    this.ticks = {};
    this.orchs = new Set();
    // Nothing below may start in `herdr-app check`: passes, labels, timers and tasks.
    if (checking()) return;
    // "Working 9s" counts by the second only while such a card shows under a minute, the window in front; past
    // that it reads in minutes, and the minute tick below moves it on.
    cx.timer.every(1000, (cx) => { if (this.ticking && window()?.active) cx.notify(); });
    // The cards' times (5m, 2h) move on by the minute, as T3's do: redrawn once one has moved on (render sets
    // `agesAt`), and every minute whatever shows, for snoozes.
    cx.timer.every(AGES, (cx) => { if (Date.now() >= this.agesAt && window()?.visible) cx.notify(); });
    cx.timer.every(60000, (cx) => cx.notify());
    // One hibernate per idle spell (`hibernate:${address}:${status_ms}`), so a failure doesn't repeat.
    this.tried = new Set();
    // Idle workers already asked about: address -> { status, turn, until } (see sessions).
    this.resting = new Map();
    // Reboots: label agents and resume recovered shells, now and every REMEMBER.
    cx.spawn(async (cx) => this.sessions(cx));
    cx.timer.every(REMEMBER, (cx) => this.sessions(cx));
    // The first pass usually runs before the core has given lost terminals their shells (a reboot), so for the
    // first STARTUP the passes come every 2s: resumes land in seconds instead of on the next REMEMBER.
    const started = Date.now();
    cx.timer.every(2000, (cx) => { if (Date.now() - started < STARTUP) this.sessions(cx); });
    // Pins used to live only in shared "agents.pins", unseen by the phone: move each onto its terminal once.
    if (localStorage.getItem("pins-moved") !== "true") {
      this.pinsToMove = [...(shared("agents.pins") ?? [])];
      localStorage.setItem("pins-moved", "true");
    }
    cx.timer.every(2000, () => this.movePins());
    // Orchestrators' task summaries: soon after start, then every ORCH_EVERY while the window shows.
    cx.timer.every(ORCH_EVERY, (cx) => this.summarize(cx));
    cx.timer.after(2000, (cx) => this.summarize(cx));
    // `panda-focus.<command>` (keys.json): settle, next-needs, snooze, wake, undo, next, prev, search, cleanup; see the
    // *Key handlers in render.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "settle") this.settleKey?.(cx);
        else if (c === "next-needs") this.needsKey?.(cx);
        else if (c === "snooze") this.snoozeKey?.(cx);
        else if (c === "wake") this.wakeKey?.(cx);
        else if (c === "undo") this.undo(cx);
        else if (c === "next" || c === "prev") this.walk?.(c === "next" ? 1 : -1, cx);
        else if (c === "search") {
          this.clearUndo();
          if (narrow()) {
            expandSidebar();
            this.searchAfterExpand = true;
          } else this.search.focus();
        } else if (c === "cleanup") this.cleanupKey?.();
        cx.notify();
      }
    });
  }

  // Reads the live orchestrators' sessions and publishes their task summaries (shared "orch.summary"), only when they
  // changed. One pass at a time. A failed read (bd missing, a locked database) drops the summaries it couldn't read:
  // the cards fall back to their workers, and next-needs never acts on an old "your turn".
  summarize(cx) {
    if (this.summing || !this.orchs.size || !window()?.visible) return;
    this.summing = true;
    cx.spawn(async (cx) => {
      try {
        this.dir ??= await beadsDir();
        const hosts = terminals();
        const owners = [...this.orchs].map(address => ownerOf(hosts, address));
        // The beads are read again only when the database or the orchestrators changed; the summaries are always built
        // anew, since they also follow the terminals. No mark (an older bd), or an owner missing after a failed read:
        // always read.
        const mark = await fleetMark(this.dir), key = mark && JSON.stringify([mark, [...owners].sort()]);
        if (!key || this.beads?.key !== key) {
          const texts = new Map(), read = await loadSummaries(owners, this.dir, { was: this.texts ?? new Map(), now: texts, pause: () => cx.sleep(0) });
          this.texts = texts;
          this.beads = { key: owners.every((o) => read.has(o)) ? key : null, read };
        }
        const sessions = this.beads.read;
        const found = new Map();
        const current = terminals();
        for (const [owner, value] of sessions) {
          const address = hostOf(current, owner);
          if (address && ownerOf(current, address) === owner) found.set(address, value);
        }
        const listed = new Map(agents().map((a) => [a.address, a.status]));
        const next = summaries(found, { terms: terminals(), listed, hibernated: shared(HIBERNATED) ?? [], now: Date.now() });
        if (!sameSummaries(next, shared(ORCH))) setShared(ORCH, next);
      } catch {
        this.beads = null;
        if (Object.keys(shared(ORCH) ?? {}).length) setShared(ORCH, {});
      } finally {
        this.summing = false;
      }
    });
  }

  // Takes each agent's state as working, blocked or idle (done counts as idle: looking at it isn't news).
  // A run's place in Working is when it started, as T3's is the person's message: a pause for them, or a stop
  // that goes on within the grace, is the same run. Pinned and settled ones skip the grace, as in T3: their
  // place doesn't hang on it. A turn ended while we weren't watching is news too.
  track(list, all, now, cx) {
    let dirty = false;
    for (const { address, s, turn, excluded } of list) {
      let was = this.changed[address];
      // The grace ran out: back with the person as of then, so it lands on top, and the run is over.
      if (was?.s === "idle" && was.start != null && (excluded || now - was.at >= GRACE)) {
        was = this.changed[address] = { s: "idle", at: excluded ? now : was.at + GRACE, turn: was.turn };
        dirty = true;
      }
      if (was?.s === s && (s !== "idle" || turn <= (was.turn ?? turn))) continue;
      const grace = was?.s === "working" && s === "idle" && !excluded;
      if (grace) cx.timer.after(GRACE, (cx) => cx.notify());
      this.changed[address] = !was ? { s, at: 0, turn } // First sight says nothing about when it changed.
        : s === "working" ? { s, at: was.start ?? now, turn }
        // A pause for the person, stuck: the run keeps its start.
        : s === "blocked" ? { s, at: now, turn, start: was.s === "working" ? was.at : was.start }
        : grace ? { s, at: now, turn, start: was.at } // Stopped: the grace begins.
        : was.start != null && was.s === "idle" ? { ...was, turn } // The turn's end arriving within it.
        : { s, at: now, turn };
      dirty = true;
    }
    if (!dirty) return;
    // Only ended agents lose their record: one missing from the list for a moment comes back to its place.
    const listed = new Set(list.map((a) => a.address));
    const ended = new Set(all.filter((k) => k.state !== "live").map((k) => k.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && (ended.has(k) || now - c.at > 30 * 86400000)) delete this.changed[k];
    localStorage.setItem("changes", JSON.stringify(this.changed));
  }

  // Shown at once; the label comes back from the core a moment later.
  setSettled(addr, value, cx) {
    this.setLabel("settled", addr, value, cx);
  }

  setLabel(key, addr, value, cx) {
    this.pending[key][addr] = value;
    cx.spawn(async (cx) => {
      // Settle and Undo may overlap. The final write must not be overtaken by the first CLI call.
      const id = `${key}:${addr}`;
      const previous = this.labelWrites.get(id);
      const write = (async () => {
        await previous;
        return hc(["label", addr, `${key}=${value}`]).catch((e) => ({ code: 1, stderr: String(e) }));
      })();
      this.labelWrites.set(id, write);
      const r = await write;
      if (this.labelWrites.get(id) === write) this.labelWrites.delete(id);
      if (r.code === 0) return;
      if (this.pending[key][addr] === value) delete this.pending[key][addr];
      notify({ title: "Couldn't update the agent", body: r.stderr.trim(), level: "error" });
      cx.notify();
    });
  }

  // Each batch owns the exit records even after the async task ends. Clearing the notice does not interrupt an exit.
  recordUndo(entries, cx) {
    if (!entries.length) return;
    const at = Date.now();
    const batch = new Map(at - (this.undoAt ?? 0) < UNDO_MS ? this.undoBatch : []);
    for (const entry of entries) {
      if (!entry.address && [...batch.values()].some((x) => x.row?.key === entry.row.key)) continue;
      batch.set(entry.address ?? entry.row.key, entry);
    }
    this.undoBatch = batch;
    this.undoAt = at;
    setShared(UNDO, { n: batch.size, at });
    this.undoTimer?.cancel();
    this.undoTimer = cx.timer.after(UNDO_MS, () => this.clearUndo());
  }

  clearUndo() {
    if (!this.undoBatch) return;
    this.undoBatch = null;
    this.undoTimer?.cancel();
    setShared(UNDO, null);
  }

  undo(cx) {
    const batch = this.undoBatch;
    if (!batch) return;
    this.clearUndo();
    if (Date.now() - this.undoAt >= UNDO_MS) return;
    for (const entry of batch.values()) {
      entry.undone = true;
      if (entry.address && terminals().some((k) => k.address === entry.address && k.state === "live")) {
        this.setSettled(entry.address, "", cx);
      }
      if (entry.row && !this.exits.has(entry.address)) this.resume(entry.row, cx);
    }
  }

  forget(r) {
    setShared(CLOSED, (shared(CLOSED) ?? []).filter((x) => x.key !== r.key));
  }

  resume(r, cx) {
    cx.spawn(async () => {
      const there = r.cwd && (await exec("test", ["-d", r.cwd]).catch(() => ({ code: 1 }))).code === 0;
      if (!there) {
        // A cleanup row may not be saved on the shelf; retain it when undo cannot launch it.
        const closed = shared(CLOSED) ?? [];
        if (!closed.some((x) => x.key === r.key)) setShared(CLOSED, [r, ...closed]);
        notify({ title: "Can't resume", body: `${r.title}: its folder is gone (${r.cwd ?? "unknown"}).`, level: "error" });
        return;
      }
      this.forget(r);
      // Pi resumes only in its own folder; the space may be gone since.
      if (spaces().some((s) => s.id === r.space)) run("tab.new", { space: r.space, folder: r.cwd, argv: r.argv });
      else run("space.new", { folder: r.cwd, argv: r.argv });
    });
  }

  // Frees a settled agent: exits it, keeps the resume line that appears (as a closed row unless `keep` is false),
  // closes its pane. When no new resume line shows (a draft in the prompt, a slow exit), it stays settled by label
  // only, and the next Settle or Clear tries again. One run per agent at a time; only while it runs does its row say
  // "closing".
  retire(a, cx, keep = true) {
    const existing = this.exits.get(a.address);
    if (existing) return existing;
    const entry = { address: a.address, row: null, undone: false };
    if (!closable(a)) return entry;
    this.exits.set(a.address, entry);
    this.closing.add(a.address);
    const k = terminals().find((k) => k.address === a.address);
    const rec = { key: `${a.address}-${Date.now()}`, title: namer()(a), space: a.space, cwd: k?.cwd,
      program: a.program && { name: a.program.name, icon: a.program.icon, tint: a.program.tint } };
    const keys = EXIT[a.app];
    cx.spawn(async (cx) => {
      try {
        const read = async () => ((await hc(["read", a.address, "--lines", "80"]).catch(() => null))?.stdout ?? "").match(RESUME) ?? [];
        const before = (await read()).length;
        if (entry.undone) return;
        for (const [i, k] of keys.entries()) {
          if (i) await pause();
          await hc(["keys", a.address, k]).catch(() => null);
        }
        let line = null;
        for (let i = 0; i < 20 && !line; i++) {
          await pause();
          const found = await read();
          if (found.length > before) line = resumeLine(found.at(-1));
        }
        if (!line) {
          if (!entry.undone) notify({ title: "Settled, still running", body: `${rec.title}: no resume command appeared, so it was left open.`, level: "warning" });
          return;
        }
        entry.row = { ...rec, argv: line.split(" "), at: Date.now() };
        if (keep) setShared(CLOSED, [entry.row, ...(shared(CLOSED) ?? [])]);
        await this.closePane(a.pane);
        if (entry.undone) this.resume(entry.row, cx);
      } finally {
        this.exits.delete(a.address);
        this.closing.delete(a.address);
        cx.notify();
      }
    });
    return entry;
  }

  // Check at closure, not before the agent exits: other tabs may have gone meanwhile.
  /** @param {string} pane */
  async closePane(pane) {
    const p = panes().find((p) => p.pane === pane);
    if (!p) return;
    const s = spaces().find((s) => s.tabs.some((t) => t.id === p.tab));
    if (!s) return;
    // Leave the pane open unless its replacement was created.
    if (s.tabs.length === 1 && s.tabs[0].panes === 1 && !(await this.keepSpace(s, p.cwd || s.folder))) return;
    run("pane.close", { pane });
  }

  // A fresh shell tab for a space about to lose its last pane, out of sight: tab.new would select it. A core
  // terminal labelled with a tab id Herdr doesn't know becomes that tab, unselected; no argv runs that machine's
  // shell. True once Herdr lists the tab, so the pane close after it can't take the space.
  async keepSpace(s, want) {
    const on = s.machine ?? null, local = (id) => id.split("/").pop();
    // A removed worktree can't hold the shell: then the space's own folder, else that machine's home (no --cwd).
    const folder = await firstFolder([want, s.folder], on);
    const tab = `tb${Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("")}`;
    const args = ["run", "--bg", "--keep", "--no-parent", "--json", "--label", `herdr.space=${local(s.id)}`, "--label", `herdr.tab=${tab}`];
    if (folder) args.push("--cwd", folder);
    if (on) args.push("--on", on);
    const r = await hc(args).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code === 0) {
      for (let i = 0; i < 20; i++) {
        if (spaces().find((x) => x.id === s.id)?.tabs.some((t) => local(t.id) === tab)) return true;
        await pause();
      }
    }
    notify({ title: "Couldn't preserve the space", body: r.code === 0 ? "Its new tab didn't appear, so the pane was left open." : r.stderr.trim(), level: "error" });
    return false;
  }

  // One pass at a time over every local terminal, sub-agents (no pane of their own) included: a running agent's
  // terminal is labelled, a recovered shell is resumed.
  // One-time move of old shared pins onto their terminals (`herdr.pinned`). An address not live now is
  // dropped: pins ended with their terminal anyway.
  movePins() {
    if (!this.pinsToMove?.length) return;
    const live = new Map(terminals().filter((t) => t.state === "live").map((t) => [t.address, t]));
    for (const address of this.pinsToMove) {
      const t = live.get(address);
      if (t && !t.labels?.["herdr.pinned"]) run("terminal.pin", { terminal: address, pinned: true });
    }
    this.pinsToMove = [];
  }

  // Only agents and terminals with a resume line are looked at: a plain shell or tool has nothing to label or resume.
  // terminals() is live for everything but status_ms, so the core is asked (`hc get`, a process each) only about a
  // terminal this pass is about to act on.
  sessions(cx) {
    if (this.syncing) return;
    this.syncing = true;
    cx.spawn(async (cx) => {
      try {
        for (const t of terminals()) {
          if (t.state !== "live" || t.address.includes("/")) continue;
          if (!t.program?.agent && !t.status && !t.report && !t.labels?.resume) continue;
          const seen = { ...t, status: t.report }, prompt = SHELL.test(t.foreground?.name ?? "");
          const idle = !prompt && this.canSleep(seen) && !this.rests(t);
          const act = prompt ? t.labels?.resume && !t.labels.hibernated
            : EXIT[seen.status?.app] && (idle || this.unlabelled(seen, await this.lineFor(seen)));
          if (!act) continue;
          const k = await this.inspect(t.address);
          if (!k || k.state !== "live") continue;
          if (SHELL.test(k.foreground?.name ?? "")) {
            if (k.labels?.resume && !k.labels.hibernated) await this.restore(k);
          } else if (EXIT[k.status?.app]) {
            await this.remember(k);
            if (this.sleepy(k)) await this.hibernate(k, t);
            else if (idle && k.status_ms > 0) this.resting.set(t.address, { status: t.status, turn: t.turn, until: k.status_ms + HIBERNATE });
          }
        }
        // A hibernated worker revived (a new terminal) or removed (reaped) drops its row.
        const kept = [];
        for (const r of shared(HIBERNATED) ?? []) if ((await this.inspect(r.address))?.labels?.hibernated) kept.push(r.address);
        const rows = shared(HIBERNATED) ?? [];
        if (kept.length !== rows.length) setShared(HIBERNATED, rows.filter((r) => kept.includes(r.address)));
      } finally {
        this.syncing = false;
      }
    });
  }

  // An orchestrator worker idle (not stuck) past HIBERNATE, once per idle spell. Only its parent works with it, so
  // focus doesn't hold it back as it does a settled agent. Never Codex, even labelled: the orchestration skill can't
  // resume a Codex session, so its worker would be lost.
  sleepy(k) {
    return this.canSleep(k)
      && k.status_ms > 0 && Date.now() - k.status_ms >= HIBERNATE && !this.tried.has(`hibernate:${k.address}:${k.status_ms}`);
  }

  // sleepy() without the time.
  canSleep(k) {
    return Boolean(k.parent) && k.labels?.hibernate === "ok" && !k.labels?.hibernated && k.status?.app !== "codex"
      && ["idle", "done"].includes(k.status?.state);
  }

  // Known to be idle for less than HIBERNATE, with no change since the core said so.
  rests(t) {
    const r = this.resting.get(t.address);
    return Boolean(r) && r.status === t.status && r.turn === t.turn && Date.now() < r.until;
  }

  // Exits it as retire() does and keeps its resume line on the finished terminal. Labelled first, so neither
  // this pass nor another window resumes or exits it again meanwhile. Work arriving before a key (its parent
  // sent some) calls it off; no resume line (a draft in its prompt) too, and it keeps running.
  async hibernate(k, t) {
    this.tried.add(`hibernate:${k.address}:${k.status_ms}`);
    const at = Date.now(), wake = () => hc(["label", k.address, "hibernated="]).catch(() => null);
    if ((await hc(["label", k.address, `hibernated=${at}`]).catch(() => null))?.code !== 0) return;
    const read = async () => ((await hc(["read", k.address, "--lines", "80"]).catch(() => null))?.stdout ?? "").match(RESUME) ?? [];
    const before = (await read()).length;
    for (const [i, key] of EXIT[k.status.app].entries()) {
      if (i) await pause();
      const now = await this.inspect(k.address);
      if (now?.state !== "live") break;
      if (!["idle", "done"].includes(now.status?.state)) return void await wake();
      await hc(["keys", k.address, key]).catch(() => null);
    }
    let line = null;
    for (let i = 0; i < 20 && !line; i++) {
      await pause();
      const found = await read();
      if (found.length > before) line = resumeLine(found.at(-1));
    }
    const title = namer()(t);
    if (!line) {
      await wake();
      notify({ title: "Couldn't hibernate", body: `${title}: no resume command appeared, so it was left running.`, level: "warning" });
      return;
    }
    // The worker's identity (browser namespace, bead actor and epic, beads database) comes back with it.
    const resume = resumeWithEnv(k.argv, line);
    await hc(["label", k.address, `resume=${resume}`, "resume.pid="]).catch(() => null);
    // A worker resumed in a recovered shell (a reboot) is back at that shell's prompt, still live: ended here, keep
    // off first (keep recovers a killed program too), so it finishes like any other and revive's `hc rm` works.
    if (SHELL.test((await this.inspect(k.address))?.foreground?.name ?? "")) {
      await hc(["keep", k.address, "--off"]).catch(() => null);
      await hc(["kill", k.address]).catch(() => null);
    }
    const program = t.program && { name: t.program.name, icon: t.program.icon, tint: t.program.tint };
    setShared(HIBERNATED, [{ address: k.address, name: k.name, parent: k.parent, space: k.labels?.space, cwd: k.cwd, line: resume, at, title, program },
      ...(shared(HIBERNATED) ?? []).filter((r) => r.address !== k.address)]);
  }

  // The core's full view of a terminal (pid, foreground, labels, keep, status), or null.
  async inspect(address) {
    const r = await hc(["get", address, "--json"]).catch(() => null);
    try {
      return r?.code === 0 ? JSON.parse(r.stdout) : null;
    } catch {
      return null;
    }
  }

  // While an agent runs: its terminal is kept, and labelled with its resume line and its terminal's pid.
  // Claude Code's session id is in ~/.claude/sessions/<its pid>.json, read again every pass. Pi labels
  // itself (integrations/pi.ts); one started without it (outside the shim) is read from its own `--session <id>`.
  // Codex labels itself too (integrations/codex.sh); one started without it is read from its own `resume <id>`.
  async remember(k) {
    const labels = k.labels ?? {}, line = await this.lineFor(k);
    if (!this.unlabelled(k, line)) return;
    if (!k.keep) await hc(["keep", k.address]).catch(() => null);
    const set = [];
    if (line !== labels.resume) set.push(`resume=${line}`);
    if (String(k.pid) !== labels["resume.pid"]) set.push(`resume.pid=${k.pid}`);
    if (set.length) await hc(["label", k.address, ...set]).catch(() => null);
  }

  // Not kept yet, or its labels don't say `line` and its pid.
  unlabelled(k, line) {
    return Boolean(line) && (!k.keep || line !== k.labels?.resume || String(k.pid) !== k.labels?.["resume.pid"]);
  }

  // The line that resumes the agent running in `k`, or undefined.
  async lineFor(k) {
    let line = k.labels?.resume;
    if (k.status.app === "claude-code") {
      const text = await readTextFile(`${home()}/.claude/sessions/${k.foreground?.pid}.json`).catch(() => null);
      let id = null;
      try {
        id = text && JSON.parse(text).sessionId;
      } catch {}
      if (id) line = `claude --resume ${id}`;
    } else if (!line) {
      // The foreground's argv: Pi typed at a shell prompt runs under the terminal's shell argv.
      const argv = k.foreground?.argv ?? k.argv ?? [];
      const at = argv.indexOf(k.status.app === "codex" ? "resume" : "--session"), id = at >= 0 && !argv[at + 1]?.startsWith("-") ? argv[at + 1] : null;
      if (id && k.status.app === "codex") line = `codex --no-daemon resume ${id}`;
      else if (id) line = `pi --session ${id}`;
    }
    return line;
  }

  // A labelled terminal whose shell is at its prompt: the same pid means the agent was quit (forget it); a new
  // pid means the core recovered it after a loss (a reboot). Recovered: the line is typed into its shell, or a
  // settled one becomes a closed row and its pane closes. Labels go first, so no second window sends it again.
  async restore(k) {
    // The core is bringing the program back itself (OSC 7577): leave it, labels and all. If that fails, the core
    // falls back to a plain shell, which the next pass resumes.
    if (k.foreground?.argv?.some((a) => a.includes("__resume"))) return;
    const line = k.labels.resume, was = k.labels["resume.pid"];
    if ((await hc(["label", k.address, "resume=", "resume.pid="]).catch(() => null))?.code !== 0) return;
    // No pid yet (quit before a pass labelled it) or the same pid: quit by hand, not lost.
    if (!was || String(k.pid) === was) return;
    if (k.labels.settled) {
      this.shelve(k, line);
      const p = panes().find((p) => p.terminal === k.address);
      if (p) await this.closePane(p.pane);
      else await hc(["kill", k.address]).catch(() => null);
      return;
    }
    // ponytail: the line is sent as soon as the shell owns the terminal; zsh keeps typed input until its prompt
    // (direnv included). A shell that drops early input would need a prompt check (`hc read --lines 3`) first.
    const r = await hc(["send", k.address, line]).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) notify({ title: "Couldn't resume the agent", body: `${k.address}: ${line}\n${r.stderr.trim()}`, level: "error" });
    // Not awaited: one slow start mustn't hold up the pass for the other recovered terminals.
    else this.confirmResume(k, line);
  }

  // The labels are gone once the line is typed, so an agent that refuses it (Claude Code won't resume a Code Mode
  // session through ANTHROPIC_BASE_URL or an apiKeyHelper) would leave the thread only in scrollback. After
  // RESUMING, no agent status and the shell back at its prompt means it didn't come up: the line becomes a closed
  // row, said in a toast. A program still in front (a dialog, a slow direnv) counts as up.
  async confirmResume(k, line) {
    await exec("sleep", [String(RESUMING / 1000)]).catch(() => null);
    const now = await this.inspect(k.address);
    if (!now || now.state !== "live" || EXIT[now.status?.app] || !SHELL.test(now.foreground?.name ?? "")) return;
    this.shelve(k, line);
    notify({ title: "Couldn't resume the agent", body: `${k.labels.where ?? k.address}: \`${line}\` didn't start it; it's kept under Settled. See the pane for why.`, level: "error" });
  }

  // A recovered terminal's resume line as a closed row. The shell's program icon would be wrong here, so the row
  // goes without one.
  shelve(k, line) {
    setShared(CLOSED, [{ key: `${k.address}-${Date.now()}`, title: panes().find((p) => p.terminal === k.address)?.name || k.labels.where || line.split(" ")[0],
      space: k.labels["herdr.space"], cwd: k.cwd, program: null, argv: line.split(" "), at: Date.now() }, ...(shared(CLOSED) ?? [])]);
  }

  // Ends a drag or sweep, and hands the keyboard back to the pane that had it, unless the drop moved on to
  // another agent. Not FocusHandle.release(): that frees the handle, and the next drag would throw.
  // `this.back` is set only once something lifted.
  endDrag(restore = true) {
    const back = restore ? this.back : null;
    this.drag = this.sweep = this.back = null;
    if (back?.pane) run("pane.focus", { pane: back.pane });
    else if (back?.terminal) run("pane.focus", { terminal: back.terminal });
    return null;
  }

  // The snooze menu, opened by a card's Snooze: T3's presets, soonest first, each with when it wakes.
  snoozeMenu(t) {
    const { snooze, overlay } = props(), now = Date.now();
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(12).text_color(t.muted).child("Snooze until"))
      .children(snoozes(now).map((p) => h_flex().id(`snooze-${p.id}`).h(31).px(8).gap(9).rounded(7).items_center()
        .text_color(t.foreground).cursor_pointer().hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared(SNOOZE, { address: snooze, until: p.until, at: Date.now() });
          closeOverlay(overlay);
        })
        .child(div().flex_1().child(p.label))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(wakes(p.until, now)))));
  }

  menuButton(t, id, label, action) {
    return h_flex().id(id).h(30).px(8).gap(8).items_center().rounded(5).flex_none()
      .cursor_pointer().role("button").accessibility_label(label).text_color(t.foreground)
      .hover((el) => el.bg(t.hover)).on_click(action).child(label);
  }

  ask(action) {
    setShared(ACTION, action);
    closeOverlay(props().overlay);
  }

  showSnooze(address) {
    openOverlay({ mod: "panda-focus", kind: "popup", at: "pointer", width: 220,
      height: 42 + 31 * snoozes(Date.now()).length, props: { snooze: address } });
  }

  cardMenu(t, item) {
    const { address, pane, pinned, snooze, settle, unread } = item;
    const button = (id, label, action) => this.menuButton(t, `menu-${id}`, label, action);
    const command = (name, args) => () => { this.ask({ kind: "dismiss" }); run(name, args); };
    return v_flex().size_full().p(5).bg(t.popover).text_size(13)
      .child(button("pin", pinned ? "Unpin" : "Pin", command("terminal.pin", { terminal: address, pinned: !pinned })))
      .when(snooze, (el) => el.child(button("snooze", "Snooze ›", () => {
        this.ask({ kind: "dismiss" });
        this.showSnooze(address);
      })))
      .when(settle, (el) => el.child(button("settle", "Settle", () => this.ask({ kind: "settle", address }))))
      .when(unread, (el) => el.child(button("unread", "Mark unread", () => this.ask({ kind: "unread", address }))))
      .when(Boolean(pane), (el) => el
        .child(button("rename", "Rename pane", command("pane.rename", { pane })))
        .child(button("close", "Close pane", command("pane.close", { pane }))));
  }

  cleanupMenu(t, groups) {
    this.cleanupOpen ??= {};
    const button = (id, label, action) => this.menuButton(t, id, label, action);
    return v_flex().id("cleanup-menu").size_full().p(5).overflow_y_scroll().bg(t.popover).text_size(13)
      .child(div().px(8).py(5).text_color(t.muted).child("Clean up"))
      .children(groups.map(({ kind, label, items }) => v_flex().flex_none()
        .child(button(`cleanup-${kind}`, `${this.cleanupOpen[kind] ? "⌄" : "›"} ${label} (${items.length})`, (_e, cx) => {
          this.cleanupOpen[kind] = !this.cleanupOpen[kind];
          this.confirmStop = null;
          cx.notify();
        }))
        .when(this.cleanupOpen[kind], (el) => el
          .when(kind === "settled" && items.length > 0, (box) => box.child(button("cleanup-all", "Close all", () =>
            this.ask({ kind: "cleanup", group: kind, keys: items.map((x) => x.key) }))))
          .children(items.map((item) => {
            const confirm = kind === "programs" && this.confirmStop === item.key;
            return h_flex().ml(8).gap(6).items_center()
              .child(div().flex_1().min_w(0).truncate().child(item.title))
              .child(button(`cleanup-item-${item.key}`, confirm ? "Confirm stop" : kind === "programs" ? "Stop" : "Close", (_e, cx) => {
                if (kind === "programs" && !confirm) {
                  this.confirmStop = item.key;
                  cx.notify();
                } else this.ask({ kind: "cleanup", group: kind, keys: [item.key], foreground: item.foreground });
              }));
          })))));
  }

  render(cx) {
    const t = theme(), now = Date.now();
    if (props()?.snooze) return this.snoozeMenu(t);
    if (props()?.cardMenu) return this.cardMenu(t, props().cardMenu);
    if (props()?.cleanup) return this.cleanupMenu(t, props().cleanup);
    const every = agents(), all = terminals(), ps = panes(), sp = spaces();
    const title = namer(sp, ps);
    // ago() and took() up to now, for every time drawn: `agesAt` notes when the first of them reads differently (a
    // running time under a minute has its own second tick).
    this.agesAt = Infinity;
    const drawn = (say, ms, minutes) => {
      const age = Math.max(0, now - ms), step = age < minutes ? 60000 : 3600000;
      if (Number.isFinite(age)) this.agesAt = Math.min(this.agesAt, now + step - (age % step));
      return say(ms, now);
    };
    // The minutes drop out of ago() after an hour, out of took() after a day.
    const agoNow = (ms) => drawn(ago, ms, 3600000), tookNow = (ms) => drawn(took, ms, 86400000);
    const root = layout();
    const query = this.search.value().trim().toLowerCase();
    const searching = Boolean(query) || this.searchFocused;
    const matches = (name) => name.toLowerCase().includes(query);
    const list = every;
    const action = shared(ACTION);
    if (action) {
      setShared(ACTION, null);
      if (action.kind !== "settle" && action.kind !== "cleanup") this.clearUndo();
    }
    const listed = new Map(every.map((a) => [a.address, a.status]));
    const term = new Map(all.map((k) => [k.address, k]));
    // Live orchestrators, and the task summary of each (shared "orch.summary", written by summarize()).
    const tabNames = new Map(sp.flatMap((s) => s.tabs.map((c) => [c.id, c.name])));
    this.orchs = orchestrators(all, ps, (id) => tabNames.get(id));
    const sums = shared(ORCH) ?? {};
    const sumOf = (a) => (this.orchs.has(a.address) ? sums[a.address] : undefined);
    for (const [key, m] of Object.entries(this.pending)) {
      for (const [k, v] of Object.entries(m)) if (!term.has(k) || (!this.labelWrites.has(`${key}:${k}`) && (term.get(k).labels?.[key] ?? "") === v)) delete m[k];
    }
    // A `<ms>:<n>` label (settled, snoozed) as numbers, the one just written first; null when unset.
    const label = (key, a) => {
      const v = this.pending[key][a.address] ?? term.get(a.address)?.labels?.[key];
      return v ? v.split(":").map(Number) : null;
    };
    const settledAt = (a) => label("settled", a);
    // The menu's pick (snoozeMenu), written here, shown at once.
    const ask = shared(SNOOZE);
    if (ask) {
      setShared(SNOOZE, null);
      this.setLabel("snoozed", ask.address, `${ask.until}:${ask.at}`, cx);
    }
    const kids = new Map(every.map((a) => [a.address, descendants(all, a.address).map((k) => kidStatus(k, listed))]));
    // It, or anything under it, is working or needs the person.
    const busy = (a) => BUSY.has(a.status) || kids.get(a.address).some((s) => BUSY.has(s));
    // New work brings a settled agent back: busy now, or a turn ended since it was settled. Hidden ones too.
    for (const a of every) {
      const s = settledAt(a);
      if (s && (busy(a) || (term.get(a.address)?.turn ?? 0) > s[1])) this.setSettled(a.address, "", cx);
    }
    // The core changes done → idle when seen. Our unread label keeps that completed turn done until
    // a sidebar visit or new activity; it never changes the core's state or outranks working/blocked.
    const unreadAt = (a) => label(UNREAD, a)?.[0];
    const canUnread = (a) => ["idle", "done"].includes(a.status) && (term.get(a.address)?.turn ?? 0) > 0 && !busy(a);
    for (const a of every) {
      if (unreadAt(a) != null && (BUSY.has(a.status) || unreadAt(a) !== term.get(a.address)?.turn)) this.setLabel(UNREAD, a.address, "", cx);
    }
    // It with what's under it (tree.js).
    const state = (a) => treeStatus(a.status === "idle" && unreadAt(a) != null ? "done" : a.status, kids.get(a.address));
    const running = (a) => state(a) === "working";
    // Pins are the core's (`herdr.pinned`), so the phone and every window share them: pinned agents stay up top,
    // whatever their state. Shared "agents.pins" only keeps this window's hand-made order; new pins go last.
    const order = shared("agents.pins") ?? [];
    const pins = every.filter((a) => a.pinned).map((a) => a.address)
      .sort((x, y) => (order.indexOf(x) + 1 || Infinity) - (order.indexOf(y) + 1 || Infinity) || (x < y ? -1 : x > y ? 1 : 0));
    // A snooze ends at its time, or early when it needs the person (it can't be snoozed while it does): back on top
    // of the list, as T3 wakes a thread. Pinning or settling ends one quietly. Checked on the minute tick.
    for (const a of every) {
      const z = label("snoozed", a);
      if (!z) continue;
      if (pins.includes(a.address) || settledAt(a)) { this.setLabel("snoozed", a.address, "", cx); continue; }
      if (z[0] > now && state(a) !== "blocked") continue;
      this.setLabel("snoozed", a.address, "", cx);
      this.changed[a.address] = { ...this.changed[a.address], at: now, start: null };
      localStorage.setItem("changes", JSON.stringify(this.changed));
    }
    const snoozedAt = (a) => label("snoozed", a);
    this.track(every.map((a) => ({
      address: a.address, s: state(a) === "blocked" ? "blocked" : running(a) ? "working" : "idle",
      turn: term.get(a.address)?.turn ?? 0, excluded: pins.includes(a.address) || Boolean(settledAt(a) || snoozedAt(a)),
    })), all, now, cx);
    const mark = (a) => this.changed[a.address];
    // The core's live time of each card's last change (clock.js): asked once per agent, redrawn when it answers.
    for (const a of every) this.clock.observe(a.address, state(a), Number(term.get(a.address)?.status_ms) || 0, now);
    // Working sub-agents too: a parent waiting on them counts from the longest-working one's live time.
    // (a listed one is observed above with its own word: observing it twice would flip it every render).
    const subs = new Map();
    for (const a of every) for (const k of descendants(all, a.address)) if (!listed.has(k.address)) subs.set(k.address, k);
    for (const k of subs.values()) this.clock.observe(k.address, kidStatus(k, listed), Number(k.status_ms) || 0, now);
    this.clock.prune([...every.map((a) => a.address), ...subs.keys()]);
    // The sleep takes the first of them out of this render too.
    if (this.clock.waiting()) cx.spawn(async (cx) => { await cx.sleep(0); await this.clock.ask(); cx.notify(); });
    const coreAt = (a) => this.clock.since(a.address);
    // Seen changing, then; before that, the core's time of its last change (the clock's, not terminals()' status_ms,
    // which is only right as of the app's start).
    const since = (a) => mark(a)?.at || coreAt(a) || 0;
    // Just stopped: it shows its state now but keeps its Working place until the grace is out.
    const lingering = (a) => mark(a)?.s === "idle" && mark(a).start != null;
    // T3's Working shelf.
    const working = (a) => running(a) || lingering(a);
    // Active by when each came back to the person; Working by when its run started.
    const newest = (x, y) => since(y) - since(x) || byAddress(x, y);
    const begun = (a) => (lingering(a) ? mark(a).start || coreAt(a) || 0 : since(a));
    // Working since: seen set going; before that, its own live time, or for a parent waiting on sub-agents the
    // longest-working one's.
    const started = (a) => mark(a)?.at || (a.status === "working" ? coreAt(a)
      : Math.min(Infinity, ...descendants(all, a.address).filter((k) => kidStatus(k, listed) === "working").map((k) => this.clock.since(k.address) || k.status_ms).filter(Boolean)));
    // The time each card's corner counts from (its run's start while working, else its last change), published so
    // the Agents panel's header says the same (shared SINCE); written only when it changed.
    const shownAt = {};
    for (const a of every) {
      const at = running(a) ? started(a) : since(a);
      if (at > 0 && at < Infinity) shownAt[a.address] = at;
    }
    const was = shared(SINCE) ?? {};
    if (Object.keys(was).length !== Object.keys(shownAt).length || Object.entries(shownAt).some(([k, v]) => was[k] !== v)) setShared(SINCE, shownAt);
    const pinned = pins.map((p) => list.find((a) => a.address === p)).filter(Boolean);
    const rest = list.filter((a) => !pins.includes(a.address));
    const awake = rest.filter((a) => !settledAt(a) && !snoozedAt(a));
    const out = awake.filter((a) => !working(a)).sort(newest);
    const work = awake.filter(working).sort((x, y) => begun(y) - begun(x) || byAddress(x, y));
    // Snoozed, soonest to wake first; working or not, it stays here until it wakes.
    const nap = rest.filter((a) => !settledAt(a) && snoozedAt(a)).sort((x, y) => snoozedAt(x)[0] - snoozedAt(y)[0] || byAddress(x, y));
    const put = rest.filter(settledAt).sort((x, y) => settledAt(y)[0] - settledAt(x)[0] || byAddress(x, y));
    // Shelves fold by default on this screen; the one in view stays out even folded or past the page, so it's never lost.
    const busyRows = this.workOpen ? work : work.filter((a) => a.focused);
    const napRows = this.napOpen ? nap : nap.filter((a) => a.focused);
    // Section changes reorder at once. A card arriving in Active needing the person glows: drawn full on the render
    // that sees it arrive, then one render ~50ms later sets its fade's target, and the fade runs natively (shine).
    const sectionNow = new Map([...pinned.map((a) => [a.address, "pinned"]), ...out.map((a) => [a.address, "active"]),
      ...work.map((a) => [a.address, "working"]), ...nap.map((a) => [a.address, "snoozed"]), ...put.map((a) => [a.address, "settled"])]);
    for (const [k, s] of sectionNow) {
      const was = this.sections?.get(k);
      if (!was || was === s || s !== "active" || this.drag?.moved) continue;
      // Not for the one in view: the person is already looking at it.
      const a = every.find((x) => x.address === k), st = a && state(a);
      if (a.focused || (st !== "blocked" && st !== "done")) continue;
      const glow = { at: now, color: st === "blocked" ? t.blocked : t.done, armed: false };
      (this.glows ??= {})[k] = glow;
      cx.timer.after(50, (cx) => { glow.armed = true; cx.notify(); });
    }
    for (const [k, g] of Object.entries(this.glows ?? {})) if (now - g.at > GLOW + 60 || !sectionNow.has(k)) delete this.glows[k];
    this.sections = sectionNow;
    // agent.next goes as the list reads. Only while this list shows: the agents list (t3-agents) sets its own.
    const find = (n) => n?.id === "sidebar-lists" ? n : (n?.children ?? []).map(find).find(Boolean);
    if (find(root)?.active !== "lists") setAgentOrder([...pinned, ...out, ...work, ...nap, ...put].map((a) => a.address));

    // The ticker: a sub-agent's status flip or fresh `orch.in` label is news for the cards above it, shown for TICK. One
    // timer per tick wakes the render that fades it; the render after FADE drops it.
    const news = new Map(), alive = new Set();
    for (const a of every) {
      for (const k of descendants(all, a.address)) {
        alive.add(k.address);
        if (!news.has(k.address)) {
          const now_ = kidStatus(k, listed);
          news.set(k.address, tickText(k.address, termName(k, title, listed), k.labels?.["orch.in"], this.kidSeen.get(k.address), now_, now, this.inSeen));
          this.kidSeen.set(k.address, now_);
        }
        const n = news.get(k.address);
        if (n && this.ticks[a.address]?.at !== now) {
          this.ticks[a.address] = { ...n, at: now };
          // One render starts the fade, one after it drops the ticker: no per-second redraw.
          cx.timer.after(TICK, (cx) => cx.notify());
          cx.timer.after(TICK + FADE + 250, (cx) => cx.notify());
        }
      }
    }
    for (const k of this.kidSeen.keys()) if (!alive.has(k)) this.kidSeen.delete(k);
    for (const [k, at] of this.inSeen) if (now - at > FRESH * 2) this.inSeen.delete(k);
    for (const [k, tk] of Object.entries(this.ticks)) if (now - tk.at > TICK + FADE + 200) delete this.ticks[k];
    const hover = (a) => (on, cx) => {
      if (on) this.hovered = a.address;
      else if (this.hovered === a.address) this.hovered = null;
      cx.notify();
    };
    // A button's icon and text brighten together: a hover style reaches the text but not the svg, so it's state.
    const glow = (id) => (on, cx) => {
      if (on) this.hot = id;
      else if (this.hot === id) this.hot = null;
      cx.notify();
    };
    const lit = (id, color) => (this.hot === id ? t.foreground : color);
    // A space's avatar, as panda-spaces draws it: the theme's color of that name, the letter in whichever theme
    // text color reads best on it.
    const avatar = (id, name, size) => {
      const color = (shared("space.colors") ?? {})[id] ?? "ansi6", fill = color.startsWith("#") ? color : t[color] ?? t.accent;
      // Never under 12 px: the letter may fill the small avatar, it stays readable.
      return h_flex().size(size).flex_none().rounded(4).bg(fill)
        .items_center().justify_center().text_size(Math.max(12, size * 0.64)).font_bold().text_color(ink(t, fill))
        .child([...(name ?? "")][0]?.toUpperCase() ?? "?");
    };
    // Brought back, it's news again: the top of the list. Brought back by the person (`look`), it's also what
    // they look at next; new work bringing it back on its own never moves their focus.
    const unsettle = (a, cx, look = false, key = "settled") => {
      this.clearUndo();
      if (look) run("agent.focus", { terminal: a.address });
      this.setLabel(key, a.address, "", cx);
      this.changed[a.address] = { ...this.changed[a.address], at: Date.now(), start: null };
      localStorage.setItem("changes", JSON.stringify(this.changed));
    };
    // Settling the agent in view moves on to the next card down the list, from the top past the end, as T3 does;
    // one in the background moves nothing.
    const settle = (xs, cx) => {
      // Settling is the person's call: Claude Code, Pi and Codex are freed at once, no countdown.
      const entries = xs.map((a) => {
        this.setSettled(a.address, `${Date.now()}:${term.get(a.address)?.turn ?? 0}`, cx);
        return this.retire(a, cx);
      });
      this.recordUndo(entries, cx);
      const cards = [...pinned, ...out, ...busyRows], i = cards.findIndex((a) => a.focused);
      if (i < 0 || !xs.includes(cards[i])) return false;
      const next = [...cards.slice(i + 1), ...cards.slice(0, i)].find((a) => !xs.includes(a));
      if (next) run("agent.focus", { terminal: next.address });
      return Boolean(next);
    };
    // The settle key: the agent in view, as its card's Settle (finished, unpinned) or its settled row's undo.
    this.settleKey = (cx) => {
      const a = every.find((a) => a.focused);
      if (!a) return;
      if (settledAt(a)) unsettle(a, cx);
      else if (!busy(a) && !pins.includes(a.address)) settle([a], cx);
    };
    // The snooze menu, for a card's Snooze button and the snooze key.
    const openSnooze = (a) => { this.clearUndo(); this.showSnooze(a.address); };
    const canSettle = (a) => !a.pinned && !busy(a) && !settledAt(a);
    const visit = (a, cx) => {
      this.clearUndo();
      if (unreadAt(a) != null) this.setLabel(UNREAD, a.address, "", cx);
      run("agent.focus", { terminal: a.address });
    };
    const menu = (a) => (_e, cx) => {
      cx.stop_propagation();
      openOverlay({ mod: "panda-focus", kind: "popup", width: 204, height: 192, props: { cardMenu: {
        address: a.address, pane: a.pane, pinned: Boolean(a.pinned),
        snooze: !a.pinned && !settledAt(a) && state(a) !== "blocked", settle: canSettle(a), unread: canUnread(a),
      } } });
    };
    const chosen = every.find((a) => a.address === action?.address);
    if (chosen && action.kind === "settle" && canSettle(chosen)) cx.spawn(async (cx) => { settle([chosen], cx); cx.notify(); });
    if (chosen && action.kind === "unread" && canUnread(chosen)) {
      this.setLabel(UNREAD, chosen.address, String(term.get(chosen.address).turn), cx);
    }

    const closed = shared(CLOSED) ?? [];
    const spaceNow = sp.find((s) => s.active), tabNow = spaceNow?.tabs.find((c) => c.active)?.id;
    const current = focused();
    const doomed = put.filter((a) => a.pane && !a.focused && (!tabNow || a.tab !== tabNow) && !busy(a));
    // Foreground is authoritative from the core, not a pane title or a stale launch argv.
    const leftover = [], shells = [], programs = [];
    for (const p of ps) {
      const k = term.get(p.terminal), front = k?.foreground;
      if (k?.state !== "live" || k.status || k.program?.agent || listed.has(k.address) || this.closing.has(k.address)) continue;
      const item = { key: k.address, pane: p.pane, title: title(p), foreground: front && { pid: front.pid, name: front.name } };
      const inView = p.pane === current?.pane || k.address === current?.terminal;
      if (k.labels?.settled && !k.address.includes("/") && !inView && (!tabNow || p.tab !== tabNow) && (!front || SHELL.test(front.name))) leftover.push(item);
      else if (front?.name) {
        if (SHELL.test(front.name)) {
          if (!inView && !k.labels?.resume) shells.push(item);
        } else if (!k.agent && !["claude", "pi", "codex", "copilot"].includes(front.name)) {
          programs.push({ ...item, title: `${item.title} · ${front.name}` });
        }
      }
    }
    const groups = [
      { kind: "settled", label: "Settled agents", items: [...doomed.map((a) => ({ key: a.address, title: title(a) })), ...leftover,
        ...closed.map((r) => ({ key: r.key, title: r.title }))] },
      { kind: "shells", label: "Idle shells", items: shells },
      { kind: "programs", label: "Programs left running", items: programs },
    ];
    const clearable = groups.reduce((n, g) => n + g.items.length, 0);
    this.cleanupKey = () => {
      openOverlay({ mod: "panda-focus", kind: "popup", width: 310, height: Math.min(360, 132 + 30 * clearable), props: { cleanup: groups } });
    };
    if (action?.kind === "cleanup") {
      const picked = new Set(action.keys);
      if (action.group === "settled") {
        const forgotten = closed.filter((r) => picked.has(r.key));
        if (forgotten.length) setShared(CLOSED, closed.filter((r) => !picked.has(r.key)));
        const entries = forgotten.map((row) => ({ row }));
        const retiring = doomed.filter((a) => picked.has(a.address));
        for (const a of retiring.filter(closable)) entries.push(this.retire(a, cx, false));
        this.recordUndo(entries, cx);
        cx.spawn(async () => {
          for (const a of retiring.filter((a) => !closable(a))) await this.closePane(a.pane);
          for (const { key, pane } of leftover) if (picked.has(key)) {
            const info = await this.inspect(key);
            if (info?.state === "live" && !info.status && SHELL.test(info.foreground?.name ?? "")) await this.closePane(pane);
          }
        });
      } else {
        this.clearUndo();
        const group = groups.find((g) => g.kind === action.group);
        const item = group?.items.find((x) => picked.has(x.key));
        if (item && item.foreground?.pid === action.foreground?.pid && item.foreground?.name === action.foreground?.name) {
          cx.spawn(async () => {
            const { key, pane, foreground } = item, info = await this.inspect(key);
            if (info?.state !== "live" || info.status || info.foreground?.pid !== foreground.pid || info.foreground?.name !== foreground.name) return;
            if (group.kind === "programs") {
              const stopped = await hc(["keys", key, "ctrl+c"]).catch(() => null);
              if (stopped?.code !== 0) notify({ title: "Couldn't stop the program", level: "error" });
            } else if (focused()?.pane !== pane && focused()?.terminal !== key) await this.closePane(pane);
          });
        }
      }
    }
    // The snooze key: the agent in view, as its card's Snooze (not while it needs the person, nor pinned or settled);
    // on an agent already snoozed it wakes it, as the settle key unsettles.
    this.snoozeKey = (cx) => {
      const a = every.find((a) => a.focused);
      if (!a) return;
      if (snoozedAt(a)) return void unsettle(a, cx, true, "snoozed");
      const why = state(a) === "blocked" ? "it needs you" : pins.includes(a.address) ? "it is pinned" : settledAt(a) ? "it is settled" : null;
      if (why) notify({ title: "Can't snooze", body: `${title(a)}: ${why}.`, level: "info" });
      else openSnooze(a);
    };
    // The wake key: the agent in view, as its snoozed row's Wake.
    this.wakeKey = (cx) => {
      const a = every.find((a) => a.focused);
      if (a && snoozedAt(a)) unsettle(a, cx, true, "snoozed");
    };
    // Walking and searching both use the drawn section order, including agents on folded shelves.
    const rail = [...pinned, ...out, ...work, ...nap, ...put];
    this.walk = (step, cx) => {
      if (!rail.length) return;
      const current = rail.findIndex((a) => a.focused);
      const at = current < 0 ? (step > 0 ? 0 : rail.length - 1) : (current + step + rail.length) % rail.length;
      visit(rail[at], cx);
    };
    // The next-needs key: the next agent in rail order after the one in view (wrapping) that is stuck or has a task
    // waiting on the person. An orchestrator with such a task also opens it in the Agents panel (shared "fleet.open").
    this.needsKey = (cx) => {
      const rail = [...pinned, ...out, ...work, ...nap, ...put], at = rail.findIndex((a) => a.focused);
      const next = [...rail.slice(at + 1), ...rail.slice(0, at + 1)].find((a) => state(a) === "blocked" || (sumOf(a)?.you ?? 0) > 0);
      if (!next) {
        notify({ title: "Nothing needs you", level: "info" });
        return;
      }
      visit(next, cx);
      const asked = sumOf(next);
      if (asked?.you > 0 && asked.youBead) {
        setShared("fleet.open", { orch: next.address, epic: asked.epic, bead: asked.youBead, at: Date.now() });
        run("layout.select", { stack: "panel-body", child: "fleet" });
        run("layout.show", { id: "panel" });
      }
    };

    // The rail (the sidebar under 160px): one 28px row per agent in the list's order, its groups (Pinned, Active,
    // Working as its shelf folds, Settled) told apart by 12px of space alone, Working and Settled at the bottom as
    // the wide list's shelves are. An agent is its space's avatar as a
    // circle, and the ring around it is its state: working is dashed, needing the person has a steady dot,
    // done is outlined, idle has none. Settled is one outlined
    // check that unfolds the sidebar with its shelf open. No drag, hover buttons, glows or sub-agents here.
    if (narrow()) {
      this.ticking = false;
      const ring = (a) => {
        const st = state(a), round = (el) => el.absolute().top(0).left(0).size(24).rounded_full();
        return st === "working" ? [svg("mods/panda-focus/ring-working.svg").absolute().top(0).left(0).size(24).text_color(t.working)]
          : st === "blocked" ? [round(div()).border(2).border_color(t.blocked),
            // At 45° on the ring, 6px of red in a 1px ring of the rail's color.
            div().absolute().top(0).left(16).size(8).rounded_full().border(1).border_color(t.surface).bg(t.blocked)]
          : st === "done" ? [round(div()).border(1.5).border_color(t.done)]
          : [];
      };
      // Its name, space and state with how long, as the card's corner says it.
      const said = (a) => {
        const st = state(a), age = since(a) > 0 ? agoNow(since(a)) : "", s = started(a);
        const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
        const word = running(a) ? `${agentWord("working")} ${s > 0 && s < Infinity ? tookNow(s) : ""}`
          : `${agentWord(st === "blocked" || st === "done" ? st : "idle")} ${age}`;
        return [title(a), machine ? `${a.space_name} · ${machine}` : a.space_name, word.trim()].filter(Boolean).join(" · ");
      };
      const tile = (a) => h_flex().id(`rail-${a.address}`).h(28).flex_none().items_center().justify_center().cursor_pointer()
        .when(a.focused, (el) => el.bg(t.raised)).when(!a.focused, (el) => el.hover((s) => s.bg(t.hover)))
        .role("button").accessibility_label(title(a)).tooltip(said(a))
        // agent.focus, as a card's click.
        .on_click((_e, cx) => visit(a, cx)).on_mouse_down("right", menu(a))
        .child(h_flex().relative().size(24).flex_none().items_center().justify_center()
          .child(avatar(a.space, a.space_name, 18).rounded_full()).children(ring(a)));
      const shelved = put.length + closed.length;
      // Snoozed and Settled are one outlined tile each that unfolds the sidebar with that shelf open.
      const shelfTile = (id, word, count, xs, glyph, unfold) => {
        const inView = xs.some((a) => a.focused);
        return h_flex().id(`rail-${id}`).h(28).flex_none().items_center().justify_center().cursor_pointer()
          // The one in view shelved: its row is folded in here, so the band marks this.
          .when(inView, (el) => el.bg(t.raised)).when(!inView, (el) => el.hover((s) => s.bg(t.hover)))
          .role("button").accessibility_label(`Show ${word} agents`).tooltip(`${count} ${word}`)
          .on_click(() => {
            unfold();
            expandSidebar();
          })
          .child(h_flex().size(18).flex_none().items_center().justify_center().rounded(5).border(1).border_color(t.dim)
            .child(svg(glyph).size(10).text_color(t.dim)));
      };
      const napTile = nap.length > 0 && shelfTile("snoozed", "snoozed", nap.length, nap, "mods/workspace-chrome/clock.svg", () => {
        this.napOpen = true;
        localStorage.setItem("snoozed-open", "true");
      });
      const putTile = (shelved > 0 || clearable > 0) && shelfTile("settled", "settled", shelved, put, "mods/workspace-chrome/check.svg", () => {
        this.open = true;
        this.limit = FIRST;
        localStorage.setItem("open", "true");
      });
      const spaced = (groups) => groups.filter(Boolean).flatMap((xs, i) => (i ? [div().h(12).flex_none(), ...xs] : xs));
      const top = spaced([
        pinned.length > 0 && [div().h(28).flex_none().flex().items_center().justify_center().child(svg("mods/workspace-chrome/pin.svg").size(16).text_color(t.dim)), ...pinned.map(tile)],
        out.length > 0 && out.map(tile),
      ]);
      const bottom = spaced([busyRows.length > 0 && busyRows.map(tile), napTile && [napTile], putTile && [putTile]]);
      // As the wide list: the top groups scroll, the shelves below them keep to the bottom.
      return v_flex().id("focus-rail").size_full().min_h(0).py(8).bg(t.chrome)
        .child(v_flex().id("focus-rail-list").flex_1().min_h(0).overflow_y_scroll().children(top))
        .when(bottom.length > 0, (el) => el.child(v_flex().flex_none().pt(12).children(bottom)));
    }

    // Dragging, as T3's sidebar does it (Sidebar.drag.ts, Sidebar.pointer.ts). Press a row and move 6px to lift it;
    // it follows the pointer up and down inside the list and says what letting go will do. While it's lifted, the
    // Pinned and Active labels open, and the list opens a gap the size of the destination's row where it will
    // land. Pinned keeps a hand-made order; Active and Settled keep their own, so the gap opens where that puts it.
    let d = this.drag;
    // A row that leaves the list (its agent ended, a filter) can't be dropped. Render can't run commands, so
    // `this.back` stays and the release (or Esc, or leaving) hands the keyboard back.
    if (d && !list.some((a) => a.address === d.from)) d = this.drag = null;
    const dragging = Boolean(d?.moved);
    const lifted = dragging ? list.find((a) => a.address === d.from) : null;
    const sectionOf = (a) => pins.includes(a.address) ? "pinned" : settledAt(a) ? "settled" : snoozedAt(a) ? "snoozed" : working(a) ? "working" : "active";
    const from = lifted ? sectionOf(lifted) : null;
    const others = (xs) => xs.filter((x) => x.address !== d?.from);
    const pinTo = (before) => ({ section: "pinned", before: before ?? null });
    const pinOrder = (before) => {
      const kept = pins.filter((p) => p !== d.from), at = before ? kept.indexOf(before) : -1;
      kept.splice(at < 0 ? kept.length : at, 0, d.from);
      return kept;
    };
    // What letting go would do, and the gap that shows it: above a row (its address), after a section's last row
    // (`end-…`), right under an empty section's label (`head-…`), or none (a folded or busy destination).
    const plan = (() => {
      const to = lifted && d.target;
      if (!to || (to.section === from && from !== "pinned")) return null;
      if (to.section === "pinned") {
        const order = pinOrder(to.before);
        if (from === "pinned" && order.join("\n") === pins.join("\n")) return null;
        return { section: "pinned", order, gap: to.before ?? (others(pinned).length ? "end-pinned" : "head-pinned") };
      }
      // Busy work can't be settled (new work brings it straight back); out of Pinned it joins the Working shelf.
      if (busy(lifted)) return to.section === "settled" ? null : { section: "active", gap: null };
      if (to.section === "settled") return { section: "settled", gap: !this.open ? null : others(put)[0]?.address ?? "head-settled" };
      const rest = others(out), at = from === "settled" ? 0 : rest.filter((x) => newest(x, lifted) < 0).length;
      return { section: "active", gap: !rest.length ? "head-active" : rest[at]?.address ?? "end-active" };
    })();
    const target = dragging ? d.target?.section ?? null : null;
    // A section lights up as the target, as T3's labels and shelf header do.
    const hot = (s) => target === s && (Boolean(plan) || s === from);
    const verb = !plan ? null : plan.section === "pinned" ? (from === "pinned" ? null : "pin")
      : plan.section === "settled" ? "settle" : from === "pinned" ? "unpin" : from === "settled" ? "unsettle" : null;
    const BADGE = { pin: ["mods/workspace-chrome/pin.svg", "Pin"], unpin: ["mods/workspace-chrome/pin-off.svg", "Unpin"],
      settle: ["mods/workspace-chrome/circle-check.svg", "Settle"], unsettle: ["mods/panda-focus/undo.svg", "Unsettle"] };
    const badge = (v) => h_flex().id(`badge-${v}`).h(20).px(6).gap(4).flex_none().items_center().rounded(4)
      .border(1).border_color(tint(t.accent, 0.4, t.accent)).bg(tint(t.accent, 0.1, t.selected)).text_size(12).font_medium().text_color(t.accent)
      .child(svg(BADGE[v][0]).size(12).flex_none().text_color(t.accent)).child(BADGE[v][1]);

    // Settled shows one page; while a drag moves a row out of it the next row fills in, and one settled into
    // it pushes the page's last row out of sight.
    const fromPage = from === "settled" && put.indexOf(lifted) < this.limit;
    const size = this.limit + (fromPage && plan ? 1 : 0) - (plan?.section === "settled" && from !== "settled" ? 1 : 0);
    const page = this.open ? put.slice(0, size) : [];
    const rows = [...page, ...put.filter((a) => a.focused && !page.includes(a))];

    const aim = (to, cx) => {
      if (!this.drag?.moved || JSON.stringify(this.drag.target ?? null) === JSON.stringify(to)) return;
      this.drag.target = to;
      cx.notify();
    };
    // Over a pin, the upper half drops above it and the lower half below.
    const pinNear = (a, upper) => {
      const xs = pinned.map((x) => x.address), i = xs.indexOf(a.address);
      return pinTo(xs.slice(upper && a.address !== d?.from ? i : i + 1).find((x) => x !== d?.from));
    };
    // The gap: a card and the list's 2px in Pinned and Active, a 30px slim row in Settled (stacked without gaps).
    const MOTION = { duration: 150, easing: "ease-out" };
    const cardH = lifted && from !== "settled" ? d.height : this.cardH ?? 72;
    const gap = (key) => div().id(`gap-${key}`).flex_none().h(plan?.gap !== key ? 0 : plan.section === "settled" ? 30 : cardH + 2)
      .when(dragging, (el) => el.transition("height", MOTION));
    // Each droppable row sits in a lane: the gap that opens above it, the row (folding away once the lifted one is
    // headed elsewhere, holding its place until then) with the list's spacing, and after the last, the end gap.
    const lane = (section, xs, draw, spacing) => xs.map((a, i, ys) => v_flex().id(`lane-${a.address}`).flex_none()
      .child(gap(a.address))
      .child(v_flex().id(`hold-${a.address}`).flex_none()
        .when(dragging && d.from === a.address, (el) => el.overflow_hidden().opacity(0).h(plan ? 0 : d.height + spacing).transition("height", MOTION))
        .child(draw(a)).when(spacing > 0, (el) => el.child(div().h(spacing).flex_none())))
      .when(i === ys.length - 1, (el) => el.child(gap(`end-${section}`))));
    // T3's boundaries: Pinned and Active labels, shown only while dragging; the list opens room for them.
    const boundary = (id, text, section, to) => h_flex().id(id).flex_none().overflow_hidden().h(dragging ? 24 : 0)
      .transition("height", MOTION).px(10).gap(8).items_center().text_size(12).font_medium()
      .on_mouse_move((_e, cx) => aim(to, cx))
      .when(dragging, (el) => el.child(div().text_color(hot(section) ? t.accent : t.muted).child(text))
        .child(div().flex_1().h(1).bg(hot(section) ? tint(t.accent, 0.5, t.accent) : t.border)));
    // An empty section still takes a drop: T3's dashed placeholder, accent while it's the target.
    const placeholder = (section, text) => div().id(`${section}-placeholder`).h(36).mb(2).flex_none().flex().items_center().justify_center()
      .rounded(6).border(1).border_dashed().text_size(12)
      .border_color(hot(section) ? tint(t.accent, 0.4, t.accent) : t.border).text_color(hot(section) ? t.accent : t.muted)
      .when(hot(section), (el) => el.bg(tint(t.accent, 0.05, t.hover)))
      .on_mouse_move((_e, cx) => aim({ section }, cx))
      .child(text);
    // Picked up anywhere on a row that can move (not Working or Snoozed, not one whose Settle is still on its way).
    const row = (el, a) => el.on_mouse_down("right", menu(a))
      .on_mouse_down("left", (e) => {
        if (["working", "snoozed"].includes(sectionOf(a)) || this.pending.settled[a.address] !== undefined) return;
        this.drag = { from: a.address, at: e.position, grab: e.local_position?.y ?? 0, height: e.bounds?.height ?? 0, moved: false, target: null };
      })
      .on_mouse_move((e, cx) => {
        if (this.sweep?.moved) return sweepTo(a, cx);
        const s = sectionOf(a);
        aim(s === "pinned" ? pinNear(a, (e.local_position?.y ?? 0) < (e.bounds?.height ?? 0) / 2) : s === "working" || s === "snoozed" ? null : { section: s }, cx);
      });
    // A drag's or sweep's release doesn't also click the row or button it ends on.
    const justDropped = () => this.drag?.moved || this.sweep?.moved || Date.now() - (this.dropped ?? 0) < 250;
    const open = (a) => (_e, cx) => {
      if (!justDropped()) visit(a, cx);
    };
    // Says whether it moved on to another agent.
    const drop = (cx) => {
      if (!plan) return false;
      const a = lifted;
      if (plan.section === "pinned") {
        if (!a.pinned) run("terminal.pin", { terminal: a.address, pinned: true });
        setShared("agents.pins", plan.order);
      } else if (pins.includes(a.address)) {
        run("terminal.pin", { terminal: a.address, pinned: false });
        setShared("agents.pins", pins.filter((p) => p !== a.address));
      }
      if (plan.section === "settled") return settle([a], cx);
      if (!settledAt(a)) return false;
      unsettle(a, cx, true);
      return true;
    };

    // Sweep, T3's other drag: press a card's Settle (or a settled row's undo) and move across rows to take the
    // whole run along; letting go settles (or brings back) every row it marked.
    const sweepFrom = (action, a) => (e, cx) => {
      cx.stop_propagation();
      this.sweep = { action, origin: a.address, at: e.position, moved: false, keys: [a.address] };
    };
    const sweepList = () => this.sweep.action === "settle" ? out.filter((x) => !busy(x)) : rows;
    const sweepTo = (a, cx) => {
      const xs = sweepList().map((x) => x.address), i = xs.indexOf(this.sweep.origin), j = xs.indexOf(a.address);
      if (i < 0 || j < 0) return;
      const keys = xs.slice(Math.min(i, j), Math.max(i, j) + 1);
      if (keys.join("\n") === this.sweep.keys.join("\n")) return;
      this.sweep.keys = keys;
      cx.notify();
    };
    const swept = (a) => Boolean(this.sweep?.moved && this.sweep.keys.includes(a.address));
    const finish = (cx) => {
      if (!this.drag && !this.sweep && !this.back) return;
      const moved = (dragging && drop(cx)) || (Boolean(this.sweep?.moved) && applySweep(cx));
      if (dragging || this.sweep?.moved) this.dropped = Date.now();
      this.endDrag(!moved);
    };
    const applySweep = (cx) => {
      const xs = sweepList().filter((x) => this.sweep.keys.includes(x.address));
      if (this.sweep.action === "settle") return settle(xs, cx);
      // A sweep brings back several: the row it started on is the one to look at.
      for (const a of xs) unsettle(a, cx, a.address === this.sweep.origin);
      return xs.some((a) => a.address === this.sweep.origin);
    };

    const compact = (sidebar(root)?.size?.px ?? 268) < 250;
    const asleep = shared(HIBERNATED) ?? [], mono = settings().font_family ?? "JetBrains Mono";
    // `ghost`: the copy that follows the pointer, drawn without handlers or ids the list already uses.
    const card = (a, ghost) => {
      const st = state(a), on = a.focused;
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const branch = ps.find((p) => p.pane === a.pane)?.branch;
      const going = kids.get(a.address).filter((s) => s === "working").length;
      // Stuck sub-agents leave the parent at work (tree.js), so the chip says so: one without a pane has no card.
      const stuck = kids.get(a.address).filter((s) => s === "blocked").length;
      // Live sub-agents, finished ones too: with none working, the line still opens the list.
      const live = kids.get(a.address).length + asleep.filter((r) => r.parent === a.address).length;
      const pic = icon(a.program, 16, t.muted);
      // Hovered, the corner offers Settle, but only for what's finished: a working or stuck tree stays in sight.
      const offer = !dragging && !this.sweep?.moved && this.hovered === a.address && !busy(a) && !pins.includes(a.address);
      const id = `settle-${a.address}`;
      // Hovered, Snooze sits beside it, as T3's: working too (it keeps going, out of sight), not while it needs the
      // person (that would wake it at once), not pinned (pinning ends a snooze).
      const nid = `snooze-${a.address}`;
      const doze = !ghost && !swept(a) && !dragging && !this.sweep?.moved && this.hovered === a.address && st !== "blocked" && !pins.includes(a.address)
        && h_flex().id(nid).size(24).flex_none().items_center().justify_center().rounded(5)
          .on_hover(glow(nid)).cursor_pointer().hover((s) => s.bg(t.hover))
          .role("button").accessibility_label("Snooze").tooltip("Snooze")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            if (justDropped()) return;
            this.hovered = null;
            openSnooze(a);
          })
          .child(svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(lit(nid, t.muted)));
      // As in T3, the corner says the state when there's one worth saying (Working, Needs you, Done: finished
      // and not yet seen), else how long ago it last changed. Sized as T3's: 16px mark, 4px gaps, and the
      // time a separate monospace child, so spacing and width don't hang on the interface font.
      const pill = (color, mark, label, time) => h_flex().id(`state-${a.address}`).h(20).gap(4).flex_none().items_center().font_medium().text_color(color)
        .child(mark).child(div().child(label))
        .when(Boolean(time), (el) => el.child(div().font_family(mono).child(time)));
      // Lifted, or marked by a sweep, the corner says what letting go will do instead.
      const corner = ghost ? (verb ? badge(verb) : div())
        : swept(a) ? badge("settle")
        : offer
        ? h_flex().id(id).h(24).px(6).gap(4).flex_none().items_center().rounded(5)
          .text_size(12).text_color(lit(id, t.muted)).on_hover(glow(id)).cursor_pointer().hover((s) => s.bg(t.hover))
          .role("button").accessibility_label("Settle").tooltip(`Settle  ${window()?.platform === "macos" ? "⌘⇧S" : "Ctrl+Shift+S"}`)
          .on_mouse_down("left", sweepFrom("settle", a))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            if (justDropped()) return;
            // A click is no sweep. Its release stops here, so the sidebar's mouse-up won't end the one the press began.
            this.sweep = null;
            // The card moves away without a pointer-leave event.
            this.hovered = null;
            settle([a], cx);
            cx.notify();
          })
          .child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(lit(id, t.muted)))
          .child("Settle")
        : running(a)
          ? pill(t.working, svg("mods/panda-focus/ring-working.svg").size(16).flex_none().text_color(t.working),
            agentWord("working"), started(a) > 0 && started(a) < Infinity ? tookNow(started(a)) : null)
            // Waiting on sub-agents with a reply not yet seen: a dot, so the reply isn't lost while it stays here.
            .when(a.status === "done", (el) => el.child(div().id(`reply-${a.address}`).size(6).flex_none().rounded_full().bg(t.done).tooltip("Reply not yet seen")))
          : st === "blocked"
            ? pill(t.blocked, div().size(14).flex_none().rounded(4).bg(tint(t.blocked, 0.15, t.hover)).text_size(12).font_bold().flex().items_center().justify_center().child("!"), agentWord("blocked"))
            : st === "done"
              ? pill(t.done, svg("mods/workspace-chrome/circle-check.svg").size(16).flex_none().text_color(t.done), agentWord("done"))
              : div().id(`state-${a.address}`).flex_none().child(since(a) > 0 ? agoNow(since(a)) : "");
      // An orchestrator's tasks, as its workers chip says them: red when one waits on the person (summary text), or a worker is
      // stuck; else the workers going. Without a summary yet, the workers alone.
      const sum = sumOf(a), wait = (sum?.you ?? 0) > 0;
      const chip = wait && sum.text ? sum.text : stuck ? `${stuck} worker${stuck > 1 ? "s" : ""} stuck` : sum?.text ? sum.text
        : going ? `${going} worker${going > 1 ? "s" : ""} working` : "View finished workers";
      const alarm = wait || stuck > 0;
      // summary() ends with the completion count or "all done". Give it the same right edge on every card.
      const progress = chip === sum?.text ? sum.progress : "";
      const activity = progress ? sum.activity : chip;
      const workers = `${live} worker${live === 1 ? "" : "s"}`;
      // The ticker (see its tracking above): live for TICK, then faded out until it is dropped.
      const tick = !ghost && this.ticks[a.address], ticking = Boolean(tick) && now - tick.at < TICK;
      // Relative only while it glows: its glow is laid over the card's box.
      const base = v_flex().id(`${ghost ? "ghost-" : ""}card-${a.address}`).px(10).py(5).gap(2).flex_none().rounded(8);
      // The arrival glow, drawn under the content: full on the render that sees it arrive, then faded out over GLOW
      // natively once a render sets its target (see sectionNow).
      const g = !ghost && this.glows?.[a.address];
      const shine = g && div().id(`glow-${a.address}`).absolute().top(0).left(0).right(0).bottom(0).rounded(8)
        .bg(tint(g.color, 0.24, t.hover)).opacity(g.armed ? 0 : 1).transition("opacity", { duration: GLOW, easing: "ease-out" });
      return (ghost ? base : row(base, a).role("button").accessibility_label(title(a)).on_hover(hover(a)).cursor_pointer()
        // agent.focus, not pane.focus: in tabs it focuses the pane, and it picks what the agent view shows.
        .on_click(open(a)).on_size_change((size) => { this.cardH = size.height; }))
        .when(on, (el) => el.bg(t.selected))
        .when(!on && !ghost && !dragging && !this.sweep?.moved, (el) => el.hover((s) => s.bg(t.hover)))
        .when(Boolean(shine), (el) => el.relative().child(shine))
        .child(h_flex().h(20).gap(6).items_center().text_size(compact ? 11 : 12).text_color(t.muted)
          .child(avatar(a.space, a.space_name, 15))
          // Lifted, a pin keeps its glyph only while it stays among the pins.
          .when(pins.includes(a.address) && (!ghost || plan?.section === "pinned" || !plan), (el) => el.child(svg("mods/workspace-chrome/pin.svg").size(12).flex_none().text_color(t.dim)))
          .child(div().flex_1().min_w(0).truncate().child(machine ? `${a.space_name} · ${machine}` : a.space_name ?? ""))
          .when(Boolean(doze), (el) => el.child(doze))
          .child(corner))
        .child(h_flex().gap(8).items_center()
          // Only the one in view is bright, as in T3.
          .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(on ? t.foreground : t.muted).when(on, (el) => el.font_semibold()).child(title(a)))
          .when(Boolean(pic), (el) => el.child(pic)))
        // The sub-agents part opens a list of them (panda-subagents); a click there peeks at one.
        .when(Boolean(branch || live || sum?.text), (el) => el.child(div().relative().min_w(0)
          .child(h_flex().id(`sub-${a.address}`).min_w(0).h(20).gap(compact ? 6 : 7).items_center().text_size(compact ? 11 : 11.5).text_color(t.muted)
            // The ticker takes the line over for TICK: this fades out fast, and back in slowly, under it.
            .when(Boolean(tick), (el) => el.opacity(ticking ? 0 : 1).transition("opacity", { duration: ticking ? 150 : FADE, easing: "ease-out" }))
            .child(h_flex().flex_1().min_w(0).overflow_hidden().gap(5).items_center()
              .when(Boolean(branch), (el) => el
                .when(!compact, (e) => e.child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none()))
                .child(div().min_w(0).truncate().text_ellipsis_start().child(branch)))
              .when(Boolean(branch) && !ghost, (el) => el.id(`branch-${a.address}`).tooltip(branch)))
            .when((Boolean(live) || Boolean(sum?.text)) && !ghost, (el) => el.child(h_flex().id(`subs-${a.address}`).min_w(0).h(20).gap(compact ? 6 : 7).items_center().rounded(5)
              .text_color(t.accent).cursor_pointer().role("button").accessibility_label(`Show workers: ${chip}`).tooltip(`${chip} · ${workers}`)
              .hover((s) => s.text_color(t.foreground).bg(t.hover))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                // Sized for what it will list: the live ones under it and the hibernated ones they or it left.
                const subs = descendants(terminals(), a.address), under = new Set([a.address, ...subs.map((k) => k.address)]);
                const asleep = (shared(HIBERNATED) ?? []).filter((r) => under.has(r.parent)).length;
                openOverlay({ mod: "panda-subagents", kind: "popup", width: 300, height: subsHeight(subs.length, asleep), props: { parent: a.address } });
              })
              // A task waiting on the person, or a stuck worker: red, with a mark that reads without the color.
              .when(alarm, (el) => el.text_color(t.blocked)
                .child(div().size(14).flex_none().rounded(4).bg(tint(t.blocked, 0.15, t.hover)).text_size(12).font_bold().flex().items_center().justify_center().child("!")))
              .when(Boolean(activity), (el) => el.child(div().min_w(0).truncate().child(activity)))
              .when(Boolean(progress), (el) => el.child(div().min_w(compact ? 55 : 60).flex_none().text_right().text_color(t.muted).child(progress))))))
          .when(Boolean(tick), (el) => el.child(h_flex().id(`tick-${a.address}`).absolute().top(0).left(0).right(0).bottom(0).items_center().px(6).text_size(12)
            .text_color(t[tick.color] ?? t.accent).opacity(ticking ? 1 : 0).transition("opacity", { duration: FADE, easing: "ease-out" })
            .child(div().min_w(0).truncate().child(tick.text))))));
    };

    // A settled row: one dim line; viewing it leaves it settled. Hovered it brightens and its time
    // becomes a bare undo arrow, as in T3.
    const slim = (a, ghost) => {
      const on = a.focused, over = !dragging && !this.sweep?.moved && this.hovered === a.address, bright = on || over || ghost || swept(a);
      const pic = icon(a.program, 14, t.dim);
      const undo = h_flex().id(`unsettle-${a.address}`).size(24).flex_none().items_center().justify_center().rounded(6)
        .on_hover(glow(`unsettle-${a.address}`)).cursor_pointer().hover((s) => s.bg(t.hover))
        .role("button").accessibility_label("Unsettle").tooltip("Unsettle")
        .on_mouse_down("left", sweepFrom("unsettle", a))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (justDropped()) return;
          this.sweep = null;
          this.hovered = null;
          unsettle(a, cx, true);
          cx.notify();
        })
        .child(svg("mods/panda-focus/undo.svg").size(14).flex_none().text_color(lit(`unsettle-${a.address}`, t.muted)));
      const base = h_flex().id(`${ghost ? "ghost-" : ""}slim-${a.address}`).h(30).px(10).gap(8).flex_none().items_center().rounded(8);
      return (ghost ? base : row(base, a).role("button").accessibility_label(title(a)).on_hover(hover(a)).on_click(open(a)).cursor_pointer())
        .when(on, (el) => el.bg(t.selected))
        .when(!on && !ghost && !dragging && !this.sweep?.moved, (el) => el.hover((s) => s.bg(t.hover)))
        .child(h_flex().size(16).flex_none().items_center().justify_center().opacity(bright ? 1 : 0.5).when(Boolean(pic), (el) => el.child(pic)))
        .child(div().flex_1().min_w(0).truncate().text_color(bright ? t.foreground : t.muted).child(title(a)))
        .child(ghost ? (verb ? badge(verb) : div()) : swept(a) ? badge("unsettle")
          // No settle time (its label is on its way back from the core): no time on it. "closing" only while
          // retire() runs: a failed or never-started exit reads its settle time.
          : over ? undo : div().flex_none().text_size(12).text_color(t.muted).child(!settledAt(a) ? "" : this.closing.has(a.address)
            ? "closing" : agoNow(settledAt(a)[0])));
    };

    // A snoozed row: the slim row's look with when it wakes; a click looks at it (it stays snoozed), hovered its
    // time becomes Wake, which brings it back on top of the list.
    const napRow = (a) => {
      const on = a.focused, over = !dragging && this.hovered === a.address, bright = on || over, id = `wake-${a.address}`;
      const pic = icon(a.program, 14, t.dim), z = snoozedAt(a);
      return h_flex().id(`nap-${a.address}`).h(30).px(10).gap(8).flex_none().items_center().rounded(8)
        .role("button").accessibility_label(title(a)).cursor_pointer().on_hover(hover(a)).on_click(open(a)).on_mouse_down("right", menu(a))
        .when(on, (el) => el.bg(t.selected)).when(!on && !dragging, (el) => el.hover((s) => s.bg(t.hover)))
        .child(h_flex().size(16).flex_none().items_center().justify_center().opacity(bright ? 1 : 0.5).when(Boolean(pic), (el) => el.child(pic)))
        .child(div().flex_1().min_w(0).truncate().text_color(bright ? t.foreground : t.muted).child(title(a)))
        .child(over
          ? h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_hover(glow(id)).role("button").accessibility_label("Wake").tooltip("Wake")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.hovered = null;
              unsettle(a, cx, true, "snoozed");
              cx.notify();
            })
            .child(svg("mods/panda-focus/undo.svg").size(14).flex_none().text_color(lit(id, t.muted)))
          : h_flex().flex_none().gap(4).items_center().text_size(12).text_color(t.muted)
            .child(svg("mods/workspace-chrome/clock.svg").size(12).flex_none().text_color(t.dim)).child(z ? wakes(z[0], now) : ""));
    };

    // A closed settled agent: the slim row's look; a click resumes it where it was, hovered its time becomes forget.
    const closedRow = (r) => {
      const over = !dragging && this.hovered === r.key, id = `forget-${r.key}`;
      return h_flex().id(`closed-${r.key}`).h(30).px(10).gap(8).flex_none().items_center().rounded(8)
        .role("button").accessibility_label(`Resume ${r.title}`).cursor_pointer()
        .when(!dragging, (el) => el.hover((s) => s.bg(t.hover)))
        .on_hover(hover({ address: r.key }))
        .on_click((_e, cx) => { if (!justDropped()) { this.clearUndo(); this.resume(r, cx); } })
        .child(h_flex().size(16).flex_none().items_center().justify_center().opacity(over ? 1 : 0.5)
          .when(Boolean(r.program?.icon), (el) => el.child(icon(r.program, 14, t.dim))))
        .child(div().flex_1().min_w(0).truncate().text_color(over ? t.foreground : t.muted).child(r.title))
        .child(over
          ? h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_hover(glow(id)).role("button").accessibility_label("Forget").tooltip("Forget")
            .on_click((_e, cx) => { cx.stop_propagation(); this.hovered = null; this.clearUndo(); this.forget(r); cx.notify(); })
            .child(svg("mods/workspace-chrome/x.svg").size(14).flex_none().text_color(lit(id, t.muted)))
          : h_flex().flex_none().gap(4).items_center().text_size(12).text_color(t.muted)
            .child(svg("mods/panda-focus/moon.svg").size(12).flex_none().text_color(t.dim)).child(agoNow(r.at)));
    };

    // A shelf's header, folding it: label, then count and chevron at the far edge.
    const shelf = (id, label, count, open, toggle, extra) => h_flex().id(id).h(30).px(10).gap(6).flex_none().items_center().rounded(8)
      .text_size(12).font_medium().text_color(t.muted).cursor_pointer().when(!dragging, (el) => el.hover((s) => s.bg(t.hover)))
      .role("button").accessibility_label(`${open ? "Hide" : "Show"} ${label.toLowerCase()} agents`)
      .on_click((_e, cx) => {
        toggle();
        cx.notify();
      })
      .child(div().flex_1().child(label))
      .when(Boolean(extra), (el) => el.child(extra))
      .child(div().child(String(count)))
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none());

    // Ticks by the second only while a shown working time is still in seconds (took); tickers have their own timers.
    this.ticking = [...pinned, ...busyRows].some((a) => {
      const s = started(a);
      return running(a) && s > 0 && s < Infinity && now - s < 60000;
    });
    // Folded, the Working shelf still says how much under it needs attention: workers stuck on a prompt and tasks
    // waiting on the person (an orchestrator's summary), a red count with a mark.
    const stuckWork = work.reduce((n, a) => n + kids.get(a.address).filter((x) => x === "blocked").length + (sumOf(a)?.you ?? 0), 0);
    const stuckChip = !this.workOpen && stuckWork > 0 && h_flex().id("working-stuck").h(24).gap(4).flex_none().items_center().text_color(t.blocked)
      .tooltip(`${stuckWork} need${stuckWork > 1 ? "" : "s"} attention`).accessibility_label(`${stuckWork} need attention`)
      .child(div().size(14).flex_none().rounded(4).bg(tint(t.blocked, 0.15, t.hover)).text_size(12).font_bold().flex().items_center().justify_center().child("!"))
      .child(String(stuckWork));
    // The first shelf takes the free space above it, so both sit at the bottom.
    const shelves = v_flex().id("shelves").pt(12).flex_none()
      .when(work.length > 0, (el) => el
        .child(shelf("working-header", "Working", work.length, this.workOpen, () => {
          this.workOpen = !this.workOpen;
          localStorage.setItem("working-open", String(this.workOpen));
        }, stuckChip).on_mouse_move((_e, cx) => aim(null, cx)))
        .child(v_flex().children(lane("working", busyRows, (a) => card(a), 2))))
      // T3's Snoozed shelf, between Working and Settled; nothing drops into it (a snooze needs a wake time).
      .when(nap.length > 0, (el) => el
        .child(shelf("snoozed-header", "Snoozed", nap.length, this.napOpen, () => {
          this.napOpen = !this.napOpen;
          localStorage.setItem("snoozed-open", String(this.napOpen));
        }).on_mouse_move((_e, cx) => aim(null, cx)))
        .children(napRows.map(napRow)));
    const clearButton = clearable > 0 && h_flex().id("settled-cleanup").h(24).px(6).flex_none().items_center().rounded(5)
      .cursor_pointer().hover((s) => s.bg(t.hover)).text_color(t.muted)
      .role("button").accessibility_label("Clean up").tooltip(window()?.platform === "macos" ? "Clean up  ⌘⇧R" : "Clean up  Ctrl+Shift+R")
      .on_click((_e, cx) => { cx.stop_propagation(); this.cleanupKey(); })
      .child(`Clean up ${clearable} ⌄`);
    const tail = v_flex().id("settled").flex_none().border_t(1).border_color(t.border)
      .child(shelf("settled-header", "Settled", put.length + closed.length, this.open, () => {
        this.open = !this.open;
        this.limit = FIRST;
        localStorage.setItem("open", String(this.open));
      }, clearButton).on_mouse_move((_e, cx) => aim({ section: "settled" }, cx))
        // As T3's shelf header: brighter while anything is lifted, accent as the target.
        .when(dragging, (el) => el.text_color(hot("settled") ? t.accent : t.foreground)))
      .when(dragging && others(rows).length === 0 && !(rows.length > 0 && !plan), (el) => el
        .child(plan?.gap === "head-settled" ? gap("head-settled") : placeholder("settled", "Settled")))
      // At most SETTLED_ROWS 30px rows show; the rest scroll, with a bar paired by name (as the shipped worktree list).
      .child(v_flex().relative().flex_none()
      .child(v_flex().id("settled-rows").flex_none().max_h(SETTLED_ROWS * 30).min_h(0).overflow_y_scroll()
      .children(lane("settled", rows, (a) => slim(a), 0))
      .when(this.open, (el) => el.children(closed.map(closedRow)))
      .when(this.open && put.length > this.limit, (el) => el.child(h_flex().id("settled-more").h(30).px(10).gap(8).flex_none().items_center().rounded(8)
        .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .role("button").accessibility_label("Show more settled agents")
        .on_click((_e, cx) => {
          this.limit += MORE;
          cx.notify();
        })
        .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none())
        .child(`Show ${Math.min(MORE, put.length - this.limit)} more`))))
      .child(Scrollbar.vertical("settled-rows").absolute().inset_0()));

    // A query temporarily unfolds the matching rows without changing anyone's shelf preferences.
    const results = [
      ...rail.filter((a) => matches(title(a))).map((a) => ({
        key: a.address, draw: () => settledAt(a) && !a.pinned ? slim(a) : snoozedAt(a) && !a.pinned ? napRow(a) : card(a),
        open: (cx) => visit(a, cx),
      })),
      ...closed.filter((r) => matches(r.title)).map((r) => ({ key: r.key, draw: () => closedRow(r), open: (cx) => {
        this.clearUndo();
        this.resume(r, cx);
      } })),
    ];
    this.searchAt = Math.min(this.searchAt, Math.max(0, results.length - 1));
    this.submitSearch = (cx) => results[this.searchAt]?.open(cx);
    if (this.searchAfterExpand) {
      this.searchAfterExpand = false;
      cx.timer.after(0, () => this.search.focus());
    }
    const top = h_flex().id("focus-top").mx(8).my(5).h(HEAD - 10).px(8).gap(6).flex_none().items_center()
      .track_focus(this.searchKeys).rounded(7).border(1).border_color(this.searchFocused ? t.accent : t.input).bg(tint(t.canvas, 0.45, t.input))
      .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.muted))
      .on_key_down((e, cx) => {
        if (e.keystroke === "escape") {
          this.search.set_value("");
          this.searchAt = 0;
          this.search.blur();
        } else if ((e.keystroke === "up" || e.keystroke === "down") && results.length) {
          this.searchAt = (this.searchAt + (e.keystroke === "up" ? -1 : 1) + results.length) % results.length;
          this.searchScroll.scroll_to_item(this.searchAt);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(Input.new(this.search).id("focus-search").flex_1().min_w(0).h_full().text_size(12).accessibility_label("Search agents"))
      .when(!query, (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child(window()?.platform === "macos" ? "⌘P" : "Ctrl+Alt+P")))
      .when(Boolean(query), (el) => el.child(h_flex().id("clear-search").size(24).flex_none().items_center().justify_center().rounded(5)
        .cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .role("button").accessibility_label("Clear search").tooltip("Clear search")
        .on_click(() => { this.search.set_value(""); this.search.focus(); })
        .child(svg("mods/workspace-chrome/x.svg").size(13))));

    return v_flex().id("t3-focus-root").relative().size_full().min_h(0).bg(t.chrome).text_size(13)
      .on_size_change((size) => { this.height = size.height; this.width = size.width; })
      // Esc puts a lifted row back (the sidebar holds the keyboard only while something is lifted).
      .track_focus(this.keys).on_key_down((e, cx) => {
        if (e.keystroke !== "escape" || !(this.drag || this.sweep || this.back)) return;
        this.endDrag();
        cx.notify();
      })
      .on_mouse_move((e, cx) => {
        const g = this.drag ?? this.sweep;
        if (!g || (!g.moved && Math.hypot(e.position.x - g.at.x, e.position.y - g.at.y) <= 6)) return;
        if (!g.moved) { this.back = focused(); this.keys.focus(); }
        g.moved = true;
        g.last = e.local_position ?? g.last;
        if (this.drag) this.drag.y = e.local_position?.y ?? this.drag.y;
        cx.notify();
      })
      // Released anywhere in the sidebar, it lands where the gap shows.
      .on_mouse_up("left", (_e, cx) => { finish(cx); cx.notify(); })
      // Herdr reports no release outside the sidebar, so leaving decides. Off the top or bottom edge (the Pinned
      // label or the Settled shelf sit there) it lands where the badge says, as T3 keeps the last target past the
      // list's ends; off a side it goes back.
      .on_hover((on, cx) => {
        if (on || !(this.drag || this.sweep || this.back)) return;
        const p = (this.drag ?? this.sweep)?.last, w = this.width ?? Infinity, h = this.height ?? Infinity;
        const side = !p || Math.min(p.x, w - p.x) < Math.min(p.y, h - p.y);
        if (side) this.endDrag(); else finish(cx);
        cx.notify();
      })
      .child(top)
      .when(searching, (el) => el.child(v_flex().id("focus-search-results").flex_1().min_h(0).px(8).gap(2).overflow_y_scroll().track_scroll(this.searchScroll)
        .children(results.map((r, i) => div().id(`result-${r.key}`).flex_none().rounded(8)
          .when(this.searchAt === i, (row) => row.bg(t.raised)).child(r.draw())))
        .when(results.length === 0, (box) => box.child(div().px(8).py(6).text_color(t.muted).child("No matching agents.")))))
      .when(!searching, (box) => box.child(v_flex().id("focus-list").flex_1().min_h(0).px(8).py(8).overflow_y_scroll()
        .child(boundary("pinned", "Pinned", "pinned", pinTo(others(pinned)[0]?.address)))
        .child(gap("head-pinned"))
        .children(lane("pinned", pinned, (a) => card(a), 2))
        .child(boundary("active", "Active", "active", { section: "active" }))
        .when(dragging && others(out).length === 0 && !(out.length > 0 && !plan), (el) => el
          .child(plan?.gap === "head-active" ? gap("head-active") : placeholder("active", "Active")))
        .children(lane("active", out, (a) => card(a), 2))
        .when(out.length === 0 && !dragging, (el) => el.child(div().px(10).py(8).text_size(12).text_color(t.muted)
          .child(every.length ? "Nothing needs you." : "No agent status yet. Agents show up here when they report their status.")))
        // While dragging, Settled shows even empty: it's where a drop settles.
        // The free space above the shelves pushes them to the bottom; a drag over it lands in Active, as T3's
        // nearest-row drop does.
        .child(div().id("active-rest").flex_1().min_h(0).on_mouse_move((_e, cx) => aim({ section: "active" }, cx)))
        .child(shelves.when(clearable > 0 || put.length > 0 || (dragging && !busy(lifted)), (el) => el.child(tail)))))
      // The lifted row moves only up and down, inside the list and below the Pinned label (T3's clamps): the
      // header, the list's 8px top padding, the label's 24px.
      .when(Boolean(lifted) && d.y != null, (el) => el.child(div().id("drag-ghost").absolute().left(8).right(8)
        .top(Math.max(HEAD + 8 + 24, Math.min(d.y - d.grab, (this.height ?? Infinity) - d.height - 8)))
        .rounded(10).bg(t.selected).border(1).border_color(t.accent).shadow_lg()
        .child(from === "settled" ? slim(lifted, true) : card(lifted, true))));
  }
}
