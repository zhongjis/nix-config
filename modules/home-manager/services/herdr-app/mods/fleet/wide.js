// Fleet view: the Agents panel over the whole work area. One zoom, `Z`: 0 the session list, 1 a session (its map or
// its timeline), 2 a bead's card, 3 that card with its agents large. The wheel (up is in; one gesture is one stop),
// a click or a key sends it to the next stop, Esc walks back out. session.js holds the model and the
// layouts; this file draws them and keeps the state.
//
// Boxes sit where the depth puts them and slide there natively (.transition), so nothing here runs per frame. Lines
// (paint_path) can't slide: they fade out when the boxes move and back in where they came to rest.
// A redraw costs several frames, a slide none. So a move draws before it starts and after it ends, never in between.
// Herdr stops a draw after about 50 ms of script and shows an error in its place. So a draw reads no data: jobs work the
// list and the opened session out beforehand (job), and lines with many points are built once per session (shape).
// Every element is laid out again in each frame of a slide, wherever it is in the window. So few elements matter more than
// anything else: a cell is one box with its text centered by line_height, and a mark is a box and its picture.
// It is a view of its own (WideView): Herdr redraws a mod for every change of any agent, but not a view inside it. main.js
// hands over what changed (take) and everything here asks for a redraw with draw().
// Data: bd.js loadFleet (every bead, brief) for the list and loadEpic (one session whole) for the opened one. Every 10 s
// while shown, fleetMark says whether anything changed in the database; only then the list and a live session are read
// again, and only beads that changed are parsed. An ended session is read once.

import { View, div, svg, image, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView } from "gpui-base";
import { settings, exec } from "herdr";
import { META, BODY, ME, mono, tint, button, turnColor } from "./ui.js";
import { agentWord, turnWord, took, ago, agoText } from "./words.js";
import { beadsDir, bdConfig, closeEpic, epicState, fleetMark, loadEpic, loadFleet } from "./bd.js";
import { hostOf } from "./tree.js";
import { Remote } from "./remote.js";
import { collapse } from "./panel.js";
import {
  AXIS, HARNESS, PREVIEW, agentLine, clamp, day, dayName, evFact, evTone, evWord, gist, hm, laneLayout, length, listSessions, mapLayout, marks, merged,
  miniLayout, mix, openSession, orchWord, part, plural, prN, shortName, treeLayout, verdict,
} from "./session.js";

const HEAD = 46, STRIP = 52, FEED = 252, LANE = 32, PADT = 6, GAP = 2, ROOM = 96, GCOL = 37, LANEH = 18;
const SLIDE = 260, FRESH = 1000, SETTLE = 170, NOTCH = 40, BEAT = 16, TICK = 250;
// Icons that carry their own colors; the others are tinted. Codex is ours: the shipped one brings a white tile.
const LOGO = { claude: ["icons/claude", "#d97757"], pi: ["icons/pi"], codex: [`${ME}/codex`], agy: ["icons/antigravity"], copilot: ["icons/copilot", ""], gemini: ["icons/gemini", "#8ab4f8"], opencode: ["icons/opencode", ""] };
const COLUMNS = (w) => (w >= 1100 ? { gap: 14, day: 104, repo: 104, state: 130, beads: 48, agents: 150, length: 70 }
  : w >= 760 ? { gap: 10, day: 104, repo: 78, state: 108, beads: 40, agents: 84, length: 58 } : { gap: 8, day: 104, beads: 40 });

const zoomOf = () => Number(settings()?.zoom) || 1;
const loginVar = async (name) => { const r = await exec("zsh", ["-lc", `printf %s "$${name}"`], { timeout: 10000 }); return r.code === 0 ? r.stdout.trim() : ""; };
const errorText = (e) => (e instanceof Error ? e.message : String(e));
const icon = (name, color, size = 14) => svg(`${ME}/${name}.svg`).size(size).flex_none().text_color(color);
const cut = (text) => div().min_w(0).truncate().child(text);
const box = (el, b) => el.absolute().left(b.x - b.w / 2).top(b.y - b.h / 2).w(b.w).h(b.h);
const slide = (el, ms = SLIDE) => { for (const p of ["left", "top", "width", "height"]) el.transition(p, { duration: ms, easing: "ease-out" }); return el; };
// The shape `build` makes, kept with the model it was made from.
const shape = (m, key, build) => {
  const all = (m.shapes ??= new Map());
  // A window being resized makes new ones at every step.
  if (all.size > 500) all.clear();
  if (!all.has(key)) all.set(key, build());
  return all.get(key);
};
// Upright bars as one shape.
const bars = (list) => { const p = PathBuilder.fill(); for (const [x, y, w, h] of merged(list)) p.add_polygon([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true); return p.build(); };
// A shape runs over the session's whole length; a moment shows it up to `x`.
const until = (x, el) => div().absolute().left(0).top(0).h_full().w(Math.max(0, x)).overflow_hidden().child(el);
// A bead's three lanes in a row `h` high: the orchestrator's, the workers', the reviewers'. y: the middle one's center,
// p: from one lane to the next, bh: an agent's bar. The card's are LANEH apart.
const tracks = (h, card = false) => { const p = card ? LANEH : Math.min(11, h * 0.27); return { y: Math.round(h / 2), p, bh: card ? 12 : p - 2 }; };
// `window` is the shell's global here (it paints), not herdr's window().
const line = (path, color) => window.paint_path(path, color).absolute().inset_0().size_full();

export class WideView extends View {
  init({ wide }) { this.wide = wide; }
  render(cx) { return this.wide.render(cx); }
}

// What the timeline shows of the bead under the pointer, in views of their own: pointing at another draws these again
// and not the rows.
class Layer extends View {
  init({ draw }) { this.draw = draw; }
  render() { return this.draw(); }
}

export class Wide {
  // host: { peek(address), focusTerm(address), reach(address), openPr(ref, cx), answer(orch, epic, bead, cx), revive(row, cx) }
  constructor(host, cx) {
    this.host = host;
    this.size = { w: 1200, h: 800 };
    this.dir = null;
    this.fleet = null;
    this.reading = false;
    // Sessions read whole: epic id -> { session, live, at } | { error }.
    this.whole = new Map();
    this.asking = new Set();
    this.models = new Map();
    this.jobs = new Set();
    this.data = null;
    this.colors = null;
    this.fed = {};
    // The texts of the last reads (bd.js Again): of the list, and of the opened session { id, texts }.
    this.texts = new Map();
    this.epicTexts = null;
    this.Z = 0;
    this.row = null;
    this.view = "map";
    // The moment shown; null follows the present.
    this.T = null;
    this.playing = null;
    this.hover = null;
    this.pin = null;
    this.open = null;
    this.pick = null;
    this.tab = "details";
    this.dep = false;
    this.gesture = null;
    this.armed = true;
    this.moving = null;
    // The depth and the boxes last drawn: a move starts from them.
    this.was = { Z: 0, boxes: null };
    this.rest = null;
    // Keys of what fades in: drawn before, and drawn for the first time in the last render.
    this.here = new Set();
    this.fresh = new Set();
    this.over = null;
    this.note = null;
    this.tall = new Map();
    this.pulses = [];
    this.seenAt = new Map();
    this.confirm = null;
    this.scrolls = { tree: ScrollHandle.new(), text: ScrollHandle.new(), feed: ScrollHandle.new() };
    this.remote = new Remote({ token: loginVar, jiraUrl: async () => bdConfig(await this.beads(), "jira.url"), fetch: (url, options) => fetch(url, options) });
    this.keys = cx.focus_handle();
    this.entity = cx.new(WideView, { wide: this });
    // The timeline as last drawn, for its layers: { t, m, s, at, lanes, wide, SW }.
    this.time = null;
    this.layers = [() => this.branches(), () => this.pointed()].map((draw) => cx.new(Layer, { draw }));
  }

  draw(cx) { cx.notify(this.entity); this.drawLayers(cx); }

  drawLayers(cx) { for (const l of this.layers) cx.notify(l); }

  focus() { return this.Z < 1 ? null : this.open ?? this.hover ?? this.pin; }

  // The pointer is on bead `id`, or on none. The map's cards move for it; the timeline's rows stay.
  hoverOn(id, cx) {
    this.hover = id;
    if (id && id !== this.pin) this.pin = null;
    if (this.view === "time" && this.Z === 1 && !this.moving) this.drawLayers(cx); else this.draw(cx);
  }

  // What the window shows of live agents, from main.js's render, which may not redraw: a changed look or state is drawn
  // next, an agent's changed words within a second and only where they show. look: colors, zoom and font.
  take(cx, colors, data, { look, words }) {
    const old = this.fed;
    this.colors = colors;
    this.data = data;
    this.fed = { look, sig: data.sig, words };
    if (old.look !== look || old.sig !== data.sig) cx.timer.after(0, (cx) => this.draw(cx));
    else if (old.words !== words && this.Z > 0 && this.live?.has(this.row)) this.job("words", cx, FRESH, (_v, cx) => this.draw(cx));
  }

  // ----- data ------------------------------------------------------------------------------------------------------

  async beads() { return (this.dir ??= await beadsDir()); }

  // Reads the list again if anything changed, and the opened session with it while it is live. One read at a time.
  refresh(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      let changed = true;
      try {
        // The mark is taken before the read: a change in between shows as another mark next time.
        const dir = await this.beads(), mark = await fleetMark(dir), old = this.fleet;
        changed = !mark || !old || Boolean(old.error) || mark !== old.mark;
        if (changed) {
          const now = new Map(), got = await loadFleet(dir, { was: this.texts, now, pause: () => cx.sleep(0) });
          this.texts = now;
          this.fleet = { ...got, mark, at: Date.now(), error: null };
        }
      } catch (e) { this.fleet = { rows: [], acts: {}, ...this.fleet, error: errorText(e) }; }
      this.reading = false;
      if (changed) this.sessions(cx, true);
      // Ages in the list are in minutes.
      if (changed || this.drawn !== Math.floor(Date.now() / 60000)) this.draw(cx);
      if (this.Z > 0 && this.row) this.read(this.row, cx, this.live?.has(this.row));
    });
  }

  read(id, cx, again = false) {
    const old = this.whole.get(id);
    if (!id || this.asking.has(id) || !this.fleet) return;
    const epic = this.fleet.rows.find((b) => b.id === id), mark = this.fleet.mark;
    if (!epic) return;
    const cached = old?.session?.epic;
    if (!again && cached && cached.status === epic.status && cached.metadata.session === epic.metadata.session) return;
    // Nothing new in beads: only time has passed.
    if (old?.session && !old.error && mark && old.mark === mark) { this.whole.set(id, { ...old, at: Date.now() }); this.model(id, cx); return; }
    this.asking.add(id);
    cx.spawn(async (cx) => {
      const before = this.whole.get(id), now = new Map(), was = this.epicTexts?.id === id ? this.epicTexts.texts : new Map();
      try {
        const session = await loadEpic(epic, await this.beads(), this.fleet.rows, { was, now, pause: () => cx.sleep(0) });
        this.whole.set(id, { session, mark, at: Date.now() });
        if (this.live?.has(id)) this.epicTexts = { id, texts: now };
      } catch (e) { this.whole.set(id, { ...before, error: errorText(e) }); }
      this.asking.delete(id);
      this.model(id, cx);
      this.draw(cx);
    });
  }

  // Runs `steps` one after another, each in a turn of its own and with the last one's answer; one job per key. A job
  // that may wait `wait` ms also stays out of a slide's way.
  job(key, cx, wait, ...steps) {
    if (this.jobs.has(key)) return;
    this.jobs.add(key);
    const next = (cx, i, value, ms) => cx.timer.after(ms, (cx) => {
      if (wait && this.moving) { next(cx, i, value, SLIDE); return; }
      // Free before it runs: a step that fails must not block the next try.
      this.jobs.delete(key);
      const got = steps[i](value, cx);
      if (i + 1 < steps.length) { this.jobs.add(key); next(cx, i + 1, got, 0); }
    });
    next(cx, 0, null, wait);
  }

  // The list as last worked out. What live terminals change shows up within a second.
  sessions(cx, now = false) {
    const sigOf = () => `${this.data.sig}|${Math.floor(this.data.now / 60000)}`, old = this.listed;
    if (this.fleet && this.data && (now || !old || old.fleet !== this.fleet || old.sig !== sigOf())) this.job("list", cx, old && !now ? FRESH : 0, (_v, cx) => {
      this.listed = { fleet: this.fleet, sig: sigOf(), list: listSessions({ ...this.fleet, ...this.data }) };
      this.live = new Set(this.listed.list.filter((s) => s.live).map((s) => s.id));
      this.draw(cx);
    });
    return old?.list ?? [];
  }

  // A session's model as last built, or null before the first time.
  model(id, cx) {
    const got = this.whole.get(id), old = this.models.get(id), stale = () => { const live = this.live?.has(id) ?? false, m = this.models.get(id), w = this.whole.get(id); return m?.session !== w.session || m.live !== live || (live && m.at !== w.at) || m.sig !== (live ? this.data.sig : ""); };
    if (got?.session && this.data && stale()) this.job(`model ${id}`, cx, old ? FRESH : 0, () => {
      const { session, at } = this.whole.get(id), data = this.data, live = this.live?.has(id) ?? false;
      return { session, at, live, sig: live ? data.sig : "", m: openSession({ session, terms: data.terms, listed: data.listed, hibernated: data.hibernated, live, now: live ? Math.max(at, data.now) : data.now }) };
    }, (made) => { made.m.at(made.m.T1); return made; }, (made) => [made, this.warm(made.m)], ([made, rest]) => { rest(); return made; }, (made, cx) => {
      this.models.set(id, made);
      // The cards come out of the row's place, also when the session arrives after the row has opened.
      if (!old && this.row === id && this.Z > 0) { this.was = { Z: this.Z, boxes: null }; this.arm(cx); }
      this.draw(cx);
    });
    return old?.m ?? null;
  }

  // ----- moving ----------------------------------------------------------------------------------------------------

  // Fleet view opens on `id`'s session, or on the list.
  enter(id, cx) {
    this.Z = 0;
    this.stop();
    this.T = null;
    this.open = this.pin = this.hover = this.pick = null;
    this.note = null;
    if (id) this.row = id;
    this.refresh(cx);
    if (id) this.go(1, cx);
    this.keys.focus();
    cx.timer.after(60, () => this.keys.focus());
    this.draw(cx);
  }

  // Draws what is new clear and every box where it was, then lets them go: a slide needs a start.
  arm(cx) {
    this.armed = false;
    this.arming?.cancel?.();
    this.arming = cx.timer.after(BEAT, (cx) => { this.armed = true; this.fresh.clear(); this.busy(cx); this.draw(cx); });
  }

  // The one redraw at the end of a slide also shows the lines again.
  busy(cx) {
    this.moving?.cancel?.();
    this.moving = cx.timer.after(SLIDE + 20, (cx) => { this.moving = null; this.rest = this.wants; this.draw(cx); });
  }

  // To a stop: 0 the list, 1 the session, 2 the bead `id`, 3 its agents large.
  go(z, cx, id = null) {
    const from = this.Z;
    this.was.Z = from;
    this.listing = z < 1 || from < 1;
    if (z >= 1 && from < 1) { this.read(this.row, cx); this.T = null; this.hover = this.pin = null; this.was.boxes = null; }
    if (this.listing || (z >= 2 && (id ?? this.open) !== this.open)) this.arm(cx);
    if (z >= 2) { const bead = id ?? this.open; if (!bead) return; if (bead !== this.open) { this.pick = null; this.tab = "details"; this.scrollTop("text"); } this.open = this.pin = bead; this.stop(); }
    if (z < 1) { this.stop(); this.T = null; this.pin = this.hover = null; }
    if (z < 2 && this.open) { this.pin = this.open; this.open = this.pick = null; }
    this.Z = z;
    this.busy(cx);
    this.draw(cx);
  }

  scrollTop(which) { this.scrolls[which] = ScrollHandle.new(); }

  back(cx) {
    if (this.confirm) this.confirm = null;
    else if (this.pick) this.pick = null;
    else if (this.Z >= 2) return this.go(Math.ceil(this.Z) - 1, cx);
    else if (this.Z > 0 && this.pin) this.pin = this.hover = null;
    else if (this.Z > 0) return this.go(0, cx);
    else return collapse();
    this.draw(cx);
  }

  // The wheel: up goes in. Text under the pointer scrolls instead; the agent tree hands over at its edge, to a new
  // gesture. One gesture moves one stop, as soon as it is clear where it goes; the rest of it does nothing.
  wheel(e, cx) {
    if (Math.abs(e.delta.x) > Math.abs(e.delta.y)) return;
    const up = e.delta.y > 0, now = Date.now(), area = this.gesture || (this.over !== "feed" && !this.open) ? null : this.over;
    if (area && this.Z >= 1) {
      const s = this.scrolls[area], room = s.content_size().height - s.viewport_size().height, y = s.offset().y;
      if (room > 1) {
        const end = up ? y <= 1 : y >= room - 1;
        if (area !== "tree" || !end || now - (this.scrolledAt ?? 0) < 250) { this.scrolledAt = now; return; }
      } else if (area !== "tree") return;
    }
    const g = (this.gesture ??= { by: 0, done: false }), id = this.open ?? this.hover ?? this.pin;
    g.timer?.cancel?.();
    g.timer = cx.timer.after(SETTLE, () => { this.gesture = null; });
    if (g.done || Math.abs(g.by += e.delta.y) < NOTCH) return;
    g.done = true;
    const to = this.Z + Math.sign(g.by), can = to < 1 ? this.Z > 0 : to === 1 ? this.Z > 1 || this.nav.beads : to === 2 ? Boolean(id) : to === 3 && this.nav.tree;
    if (can) this.go(to, cx, id);
  }

  point(e, cx) {
    const k = zoomOf(), p = { x: e.local_position.x / k, y: e.local_position.y / k - HEAD };
    if (this.scrub) { this.scrubTo(p, cx); return; }
    // A pointer at rest says nothing: the arrow keys may have moved the choice from under it.
    if (this.mouse?.x === p.x && this.mouse.y === p.y) return;
    this.mouse = p;
    if (this.Z === 0) {
      const l = this.lay;
      if (!l?.n || p.y < LANE) return;
      const pan = l.over * clamp((p.y - LANE - 40) / (l.h - LANE - 80), 0, 1), y = p.y + pan - LANE - PADT, pitch = l.base + GAP;
      let i = Math.floor(y / pitch);
      if (i > l.i) i = y < (l.i + 1) * pitch + ROOM ? l.i : Math.floor((y - ROOM) / pitch);
      i = clamp(i, 0, l.n - 1);
      if (l.ids[i] === this.row && Math.abs(pan - (this.pan ?? 0)) < 24) return;
      this.pan = pan;
      this.choose(l.ids[i], cx);
      return;
    }
    if (this.Z !== 1 || this.moving || this.gesture || !this.boxes) return;
    const inside = (b, by) => b && Math.abs(p.x - b.x) < b.w / 2 + by && Math.abs(p.y - b.y) < b.h / 2 + by;
    if (inside(this.boxes.get(this.hover), 5)) return;
    let best = null, near = Infinity;
    for (const [id, b] of this.boxes) if (inside(b, 1)) { const d = Math.hypot(b.x - p.x, b.y - p.y); if (d < near) { near = d; best = id; } }
    if (best === this.hover) return;
    this.hoverOn(best, cx);
  }

  // A row of the list opens. Resting on it reads its session, so opening it is instant.
  choose(id, cx) {
    this.row = id;
    this.ahead?.cancel?.();
    this.ahead = cx.timer.after(250, (cx) => { if (this.row === id) this.read(id, cx); });
    this.draw(cx);
  }

  // ----- time ------------------------------------------------------------------------------------------------------

  stop() { this.playing?.cancel?.(); this.playing = null; }

  play(cx) {
    const m = this.m;
    if (!m) return;
    if (this.playing) { this.stop(); this.draw(cx); return; }
    if (this.T === null || m.isNow(this.T)) this.T = m.un(0);
    // Two minutes a second, and a whole session in 90 seconds at most.
    const step = (cx) => {
      this.playing = cx.timer.after(TICK, (cx) => {
        const from = m.evIndex(this.T ?? m.T1), x = m.ax(this.T ?? m.T1) + (TICK / 1000) * Math.max(120000 / m.U, 1 / 90);
        if (x >= 1) { this.T = null; this.playing = null; } else { this.T = m.un(x); step(cx); }
        const to = m.evIndex(this.T ?? m.T1);
        if (to - from < 8) for (const e of m.events.slice(from, to)) this.fire(e, cx);
        this.draw(cx);
      });
    };
    step(cx);
    this.draw(cx);
  }

  // A press on the time axis or the strip moves the moment until the button is let go.
  scrubTo(p, cx) {
    const { x0, w } = this.scrub, x = clamp((p.x - x0) / w, 0, 1);
    this.stop();
    this.T = x >= 0.999 ? null : this.m.un(x);
    this.draw(cx);
  }

  // An event as it happens: a ring on its bead, its words there, and a dot between the bead and the orchestrator.
  fire(e, cx) {
    if (!e.task || this.pulses.length > 8 || this.Z !== 1) return;
    const p = { key: `${e.at}-${e.name}-${e.task}`, e, armed: false };
    if (this.pulses.some((x) => x.key === p.key)) return;
    this.pulses.push(p);
    cx.timer.after(BEAT, (cx) => { p.armed = true; this.draw(cx); cx.timer.after(1100, (cx) => { this.pulses = this.pulses.filter((x) => x !== p); this.draw(cx); }); });
  }

  // ----- keys ------------------------------------------------------------------------------------------------------

  // Answers whether it was a key of ours.
  key(key, cx) {
    if (key === "escape") { this.back(cx); return true; }
    if (key === "f") { collapse(); return true; }
    if (this.Z < 1) {
      const l = this.lay, by = { down: 1, up: -1, home: -1e4, end: 1e4 }[key];
      if (by && l?.n) { const i = clamp(l.i + by, 0, l.n - 1); this.pan = l.n > 1 ? l.over * i / (l.n - 1) : 0; this.choose(l.ids[i], cx); return true; }
      if (key === "enter" || key === "right") { if (this.nav.beads) this.go(1, cx); return true; }
      return false;
    }
    const m = this.m, at = this.open ?? this.hover ?? this.pin;
    if (!m) return false;
    if (key === "s") this.go(0, cx);
    else if (key === "v") this.setView(this.view === "map" ? "time" : "map", cx);
    else if (key === "d" && this.view === "time" && !this.open) { this.dep = !this.dep; this.draw(cx); }
    else if (key === "e" && this.open && this.nav.tree) this.go(this.Z > 2 ? 2 : 3, cx);
    else if (key === "enter" && at && !this.open) this.go(2, cx, at);
    else if (key === "space") this.play(cx);
    else if (["left", "right", "up", "down"].includes(key)) {
      const i = m.order.indexOf(at);
      const to = !at ? m.order[0] : key === "left" ? m.deps[at][0] : key === "right" ? m.outs[at][0] : m.order[clamp(i + (key === "down" ? 1 : -1), 0, m.order.length - 1)];
      if (to && this.open) this.go(this.Z, cx, to); else if (to) { this.pin = to; this.hover = null; this.draw(cx); }
    } else return false;
    return true;
  }

  setView(v, cx) { if (this.view === v) return; this.view = v; this.hover = this.pin = null; this.listing = false; this.was.Z = this.Z; this.arm(cx); this.busy(cx); this.draw(cx); }

  // ----- small marks -----------------------------------------------------------------------------------------------

  tone(t, k) { return { orch: t.accent, worker: t.working, reviewer: t.ansi5 ?? t.accent, you: t.blocked, done: t.done }[k] ?? t.muted; }

  // An agent is its harness's logo; the outline says what kind of agent it is: color, and shape (round reviewer).
  logo(t, role, harness, state, { id = null, title = "", size = 18 } = {}) {
    const ink = this.tone(t, role), [file, color] = LOGO[harness] ?? ["icons/agent", t.muted], s = Math.round(size * 0.61), past = state === "ended" || state === "hibernated";
    const pic = color === undefined ? image(`${file}.svg`).w(s).h(s) : svg(`${file}.svg`).size(s).text_color(color || t.foreground), el = div();
    if (id) el.id(id).tooltip(title);
    if (past) pic.opacity(0.6);
    return el.size(size).flex_none().flex().items_center().justify_center()
      .rounded(role === "reviewer" ? size / 2 : 5).border(1.5).border_color(past ? tint(ink, "8c") : ink).bg(state === "working" ? tint(ink, "38") : t.background).child(pic);
  }

  mark(t, m, a, st, id = null) {
    return this.logo(t, a.role, a.harness, st, { id, title: `${a.name}, ${HARNESS[a.harness] ?? "harness not recorded"} ${a.role}, ${agentWord(st)}` });
  }

  // One logo per harness and kind, with a count: running if any of them runs.
  stack(t, list, id) {
    const el = h_flex().gap(3).items_center().flex_none().text_size(META).text_color(t.muted);
    list.forEach((g, i) => {
      el.child(this.logo(t, g.role, g.harness, g.state, { id: id && `${id}-${i}`, title: id ? `${g.n > 1 ? `${plural(g.n, g.role)}, ` : ""}${HARNESS[g.harness] ?? "harness not recorded"}${g.state ? `, ${agentWord(g.state)}` : ""}` : "" }));
      if (g.n > 1) el.child(String(g.n));
    });
    return el;
  }

  dot(t, x, ink, on = false) {
    const el = div().relative().size(9).flex_none().rounded_full();
    if (["waiting", "queued", "slot"].includes(x.turn)) el.border(1.5).border_color(ink); else el.bg(ink);
    return !on ? el : el.child(div().absolute().left(-4).top(-4).size(17).rounded_full().border(1.5).border_color(tint(ink, "66")));
  }

  chip(t, m, s, id, cx0, h = 20) {
    if (!s.by[id]) return div().text_size(META).child(id);
    const ink = turnColor(t, s.by[id]);
    return h_flex().id(`go-${cx0}-${id}`).h(h).px(h > 20 ? 8 : 5).gap(5).items_center().flex_none().rounded(5).bg(t.raised).text_size(META).text_color(t.foreground).cursor_pointer()
      .role("button").accessibility_label(`Open ${m.key[id]}`).hover((e) => e.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.go(Math.max(2, Math.round(this.Z)), cx, id); })
      .child(div().size(7).flex_none().rounded_full().bg(ink)).child(m.key[id]);
  }

  iconButton(t, id, name, title, on, onClick) {
    return div().id(id).size(28).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().role("button").accessibility_label(title).tooltip(title)
      .when(on, (el) => el.bg(t.raised)).hover((s) => s.bg(t.raised)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(icon(name, on ? t.foreground : t.muted, 15));
  }

  // New content fades in: drawn clear once, then at full strength, so its transition has a start.
  appear(el, key, cx, full = 1, ms = 180) {
    this.used.add(key);
    if (!this.here.has(key)) { this.here.add(key); this.fresh.add(key); }
    const on = !this.fresh.has(key);
    if (!on && this.armed && !this.waking) this.waking = cx.timer.after(BEAT, (cx) => { this.waking = null; this.fresh.clear(); this.draw(cx); });
    return el.id(key).opacity(on ? full : 0).transition("opacity", ms);
  }

  // Lines show once the boxes rest where they are drawn to.
  settled(key, cx) {
    if (this.rest === key) return true;
    if (this.wants !== key) { this.wants = key; this.resting?.cancel?.(); this.resting = this.moving ? null : cx.timer.after(SLIDE, (cx) => { this.rest = this.wants; this.draw(cx); }); }
    return false;
  }

  // ----- render ----------------------------------------------------------------------------------------------------

  // data (take): { terms, listed, hibernated, sig } (sig changes with anything a live session shows of its terminals but
  // their words)
  render(cx) {
    this.used = new Set();
    const t = this.colors, data = this.data = { ...this.data, now: Date.now() };
    this.drawn = Math.floor(data.now / 60000);
    this.terms = data.terms;
    this.hibernated = data.hibernated;
    if (!this.fleet && !this.reading) cx.timer.after(0, (cx) => this.refresh(cx));
    const { W, H: bodyH } = this.room(), list = this.sessions(cx);
    if (!list.some((s) => s.id === this.row)) this.row = list[0]?.id ?? this.row;
    const i = Math.max(0, list.findIndex((s) => s.id === this.row)), row = list[i] ?? null;
    const Z = this.armed ? this.Z : this.was.Z, z = clamp(Z, 0, 1), m = this.Z > 0 || this.moving ? this.model(this.row, cx) : null, at = m ? this.T ?? m.T1 : 0, s = m?.at(at) ?? null;
    this.m = m;
    if (m && this.open && !m.bead[this.open]) { this.open = null; this.Z = Math.min(this.Z, 1); }
    this.nav = { beads: Boolean(row?.beads.length), tree: Boolean(m && this.open && m.seenBy(this.open, at).length) };
    // A live session's newest acts play as they land.
    if (m?.live && this.T === null) {
      const seen = this.seenAt.get(m.epic.id), last = m.events.at(-1)?.at ?? 0;
      if (seen === undefined || last > seen) { this.seenAt.set(m.epic.id, last); if (seen !== undefined) { const news = m.events.filter((e) => e.at > seen).slice(-4); cx.timer.after(0, (cx) => { for (const e of news) this.fire(e, cx); this.draw(cx); }); } }
    }
    const lay = this.listLayout(list, i, bodyH);
    const both = this.moving && this.listing, from = { x: 8, y: lay.top(i), w: W - 16, h: lay.base + ROOM }, rect = { x: mix(from.x, 0, z), y: mix(from.y, 0, z), w: mix(from.w, W, z), h: mix(from.h, bodyH, z) };
    const body = div().absolute().left(0).top(HEAD).w(W).h(bodyH).overflow_hidden();
    if (z < 1 || both) body.child(this.list(cx, t, data, list, i, lay, W, bodyH, z));
    if (z > 0 || both) {
      body.child(slide(div().id("ground").absolute().left(rect.x).top(rect.y).w(rect.w).h(rect.h)).rounded(9).bg(t.chrome).opacity(z).transition("opacity", SLIDE));
      body.child(m ? this.session(cx, t, m, s, at, { Z, from }) : this.waiting(t, row, z));
    }
    const el = div().id("wide").relative().size_full().min_w(0).overflow_hidden().rounded(9).bg(t.chrome).text_color(t.foreground).text_size(BODY).track_focus(this.keys)
      .on_size_change((sz, cx) => { const k = zoomOf(), w = sz.width / k, h = sz.height / k; if (Math.abs(w - this.size.w) + Math.abs(h - this.size.h) > 1) { this.size = { w, h }; this.draw(cx); } })
      .on_mouse_move((e, cx) => this.point(e, cx))
      .on_hover((on, cx) => { if (!on && this.hover) this.hoverOn(null, cx); })
      .on_scroll_wheel((e, cx) => this.wheel(e, cx))
      .on_window_mouse_up("left", (_e, cx) => { if (this.scrub) { this.scrub = null; this.draw(cx); } })
      .on_key_down((e, cx) => { if (e.modifiers.control || e.modifiers.alt || e.modifiers.platform) return; if (this.key(e.key, cx)) cx.stop_propagation(); })
      .child(body).child(this.header(cx, t, data, list, row, m, s, at, W, z));
    for (const k of [...this.here]) if (!this.used.has(k)) this.here.delete(k);
    return el;
  }

  waiting(t, row, z) {
    const why = this.whole.get(this.row)?.error;
    return div().absolute().inset_0().flex().items_center().justify_center().opacity(z).text_color(why ? t.blocked : t.muted)
      .child(why ? `Couldn't read this session: ${why}` : row ? "Reading beads…" : "This session isn't in beads.");
  }

  header(cx, t, data, list, row, m, s, at, W, z) {
    const el = h_flex().absolute().left(0).top(0).w(W).h(HEAD).px(14).gap(16).items_center().bg(t.chrome).border_b_1().border_color(t.border), deep = z >= 0.5, small = W < 760;
    el.child(h_flex().id("to-list").h(26).px(6).gap(4).flex_none().items_center().rounded(6).text_size(15).font_semibold().text_color(deep ? t.muted : t.foreground)
      .when(deep, (e) => e.cursor_pointer().role("button").accessibility_label("Back to the sessions").hover((h) => h.bg(t.raised)).on_click((_e, cx) => this.go(0, cx)).child(icon("back", t.muted)))
      .child("Sessions"));
    const sum = (text, color = t.muted) => div().flex_none().text_color(color).child(text);
    if (!deep) {
      const live = list.filter((x) => x.live).length, open = list.filter((x) => !x.live && x.state.tone === "done" && x.epic.status !== "closed").length;
      el.child(h_flex().flex_1().min_w(0).overflow_hidden().gap(16).when(Boolean(this.fleet), (e) => e.child(sum(plural(list.length, "session")))
        .when(live > 0, (x) => x.child(sum(`${live} live`, t.working))).when(open > 0 && !small, (x) => x.child(sum(`${open} done, epic still open`)))));
    } else {
      el.child(this.appear(h_flex().min_w(0).gap(6).items_center(), "title", cx)
        .child(div().id("to-session").min_w(0).truncate().text_size(15).font_semibold().when(this.Z >= 2, (e) => e.cursor_pointer().hover((h) => h.text_color(t.accent)).on_click((_e, cx) => this.go(1, cx))).child(row?.title ?? ""))
        .when(Boolean(this.open && m), (e) => e.child(icon("next", t.muted)).child(div().flex_none().font_semibold().child(m?.key[this.open] ?? ""))));
      const facts = h_flex().flex_1().min_w(0).overflow_hidden().gap(16).items_center();
      if (s && !small) {
        const run = m.agents.filter((a) => m.state(a, at) === "working").length, you = s.tasks.filter((x) => x.turn === "you");
        facts.child(sum(s.sum.progress)).when(run > 0, (e) => e.child(sum(`${run} working`, t.working)))
          .when(you.length > 0, (e) => e.child(div().id("needs-you").px(8).h(22).flex().flex_none().items_center().rounded(6).bg(tint(t.blocked, "26")).font_semibold().text_color(t.blocked).cursor_pointer()
            .role("button").on_click((_e, cx) => this.go(2, cx, you[0].id)).child(`${you.length} need${you.length === 1 ? "s" : ""} you`)));
      }
      el.child(facts);
    }
    if (this.fleet?.error) el.child(div().min_w(0).truncate().text_size(META).text_color(t.blocked).child(`Beads: ${this.fleet.error}`));
    if (W > 1280) el.child(h_flex().flex_none().gap(14).text_size(META).text_color(t.muted).children(["orch", "worker", "reviewer"].map((r) => h_flex().gap(6).items_center()
      .child(div().size(12).flex_none().rounded(r === "reviewer" ? 6 : 4).border(1.5).border_color(this.tone(t, r))).child({ orch: "Orchestrator", worker: "Worker", reviewer: "Reviewer" }[r]))));
    if (deep && row && m) el.child(this.closer(cx, t, row));
    if (deep && m) el.child(h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.canvas).children([["map", "map", "Map"], ["time", "lanes", "Timeline"]].map(([v, pic, word]) => h_flex().id(`view-${v}`).h(24).px(10).gap(6).items_center().rounded(6)
      .text_size(META).font_medium().cursor_pointer().role("button").accessibility_label(word).tooltip(`${word} (v switches)`).text_color(this.view === v ? t.foreground : t.muted).when(this.view === v, (e) => e.bg(t.raised))
      .on_click((_e, cx) => this.setView(v, cx)).child(icon(pic, this.view === v ? t.foreground : t.muted)).when(!small, (e) => e.child(word)))));
    return el.child(button(t, "collapse", "Collapse", { h: 26, onClick: () => collapse() }));
  }

  // Close epic: a finished session whose epic is still open. Two clicks; the second reads the epic again first.
  closer(cx, t, row) {
    if (row.orch?.startsWith("conv-") || row.live || row.epic.status === "closed" || row.beads.some((b) => !b.life.settled)) return div();
    const sure = this.confirm === row.id;
    return h_flex().flex_none().gap(8).items_center().when(this.note?.id === row.id, (e) => e.child(div().max_w(260).truncate().text_size(META).text_color(t.blocked).child(this.note?.text ?? "")))
      .child(button(t, "close-epic", this.closing ? "Closing…" : sure ? "Click again to close" : "Close epic", { h: 26, enabled: !this.closing, onClick: (cx) => {
        if (!sure) { this.confirm = row.id; cx.timer.after(5000, (cx) => { if (this.confirm === row.id) { this.confirm = null; this.draw(cx); } }); this.draw(cx); return; }
        this.confirm = null;
        this.closing = true;
        this.draw(cx);
        cx.spawn(async (cx) => {
          try {
            const dir = await this.beads(), now = await epicState(dir, row.id);
            const why = !now.epic || now.epic.status === "closed" ? "the epic is already closed." : now.epic.metadata.session !== row.orch ? "another orchestrator took this session."
              : now.children.some((c) => c.status !== "closed") ? "it has beads that are not closed." : this.live?.has(row.id) ? "its orchestrator is running." : null;
            if (why) this.note = { id: row.id, text: `Not closed: ${why}` }; else await closeEpic(dir, row.id);
          } catch (e) { this.note = { id: row.id, text: errorText(e) }; }
          this.closing = false;
          this.refresh(cx);
          this.draw(cx);
        });
      } }));
  }

  // ----- the session list --------------------------------------------------------------------------------------------

  // Rows share a constant height; the open one takes ROOM more, so rows part without the total changing. When they do
  // not all fit, the pointer's height pans them (the wheel is for zoom).
  listLayout(list, i, h) {
    const n = list.length, base = clamp(Math.floor((h - LANE - PADT - ROOM - 8) / Math.max(1, n)) - GAP, 25, 28), over = Math.max(0, LANE + PADT + n * (base + GAP) + ROOM + 6 - h);
    const pan = clamp(this.pan ?? (n > 1 ? over * i / (n - 1) : 0), 0, over);
    return (this.lay = { n, i, h, base, over, pan, ids: list.map((s) => s.id), top: (k) => LANE + PADT + k * (base + GAP) + (k > i ? ROOM : 0) - pan });
  }

  list(cx, t, data, list, i, lay, W, H, z) {
    const c = COLUMNS(W), el = div().id("list").absolute().inset_0().overflow_hidden().opacity(1 - z).transition("opacity", SLIDE);
    if (!list.length) return el.child(div().absolute().inset_0().flex().items_center().justify_center().text_color(t.muted).child(this.listed ? "No orchestrator sessions in beads yet." : "Reading beads…"));
    // Where the columns start, in a row; the title takes what the others leave.
    const X = { day: 12, dot: 12 + c.day + c.gap }, rw = W - 18;
    X.title = X.dot + 9 + c.gap;
    let right = rw - 16;
    for (const k of ["length", "agents", "beads", "state", "repo"]) if (c[k]) { X[k] = right - c[k]; right = X[k] - c.gap; }
    const titleW = Math.max(0, right - X.title), lh = lay.base - 2;
    const cell = (x, w, text, h = lh) => div().absolute().left(x).top(0).w(w).h(h).line_height(`${h}px`).whitespace_nowrap().child(text);
    const spineX = 8 + X.dot + 4;
    el.child(slide(div().id("spine").absolute().left(spineX).top(lay.top(0) + 6).w(2).h(lay.top(list.length - 1) - lay.top(0) + 8 + (i === list.length - 1 ? ROOM : 0)).bg(t.border), SLIDE));
    const dayOf = (s) => (s.day ??= dayName(s.from, data.now));
    list.forEach((s, k) => {
      const top = lay.top(k), on = k === i;
      if (top > H || top < -lay.base - ROOM) return;
      const ink = { live: t.working, left: t.blocked, done: t.done, closed: t.muted }[s.state.tone], time = (s.time ??= hm(s.from));
      const row = div().id(`row-${s.id}`).absolute().left(8).top(top).w(W - 16).h(on ? lay.base + ROOM : lay.base).overflow_hidden().rounded(9).border_1().border_color(on ? t.input : "#00000000").text_size(META)
        .role("button").accessibility_label(s.label ??= `${s.title}, ${s.repo}, started ${dayOf(s)} ${time}, ${s.state.say}, ${s.progress}`)
        .on_click((_e, cx) => { if (!on) this.choose(s.id, cx); if (s.beads.length) this.go(1, cx); });
      row.transition("top", { duration: 150, easing: "ease-out" }).transition("height", { duration: 150, easing: "ease-out" });
      if (on) { row.bg(tint(t.foreground, "0e")); if (s.beads.length) row.cursor_pointer(); }
      if (k === 0 || dayOf(list[k - 1]) !== dayOf(s)) row.child(cell(X.day, c.day, dayOf(s)).font_medium());
      row.child(cell(X.day, c.day, time).text_right().text_color(t.muted));
      const dot = div().absolute().left(X.dot).top((lh - 9) / 2).size(9).rounded_full();
      if (s.state.tone === "left") dot.border(1.5).border_color(ink).bg(t.canvas); else dot.bg(ink);
      const title = cell(X.title, titleW, s.title).truncate().text_size(BODY);
      if (on) title.font_semibold();
      row.child(dot).child(title);
      if (c.repo) row.child(cell(X.repo, c.repo, s.repo).truncate().text_color(t.muted));
      if (c.state) row.child(cell(X.state, c.state, s.state.text).truncate().text_color(s.state.tone === "done" ? t.muted : ink));
      if (s.counted) row.child(cell(X.beads, c.beads, `${s.done}/${s.counted}`).text_right().text_color(on ? t.foreground : t.muted));
      if (c.agents) {
        // The names of the marks: a pointer on a row opens it, so only the open one can be asked.
        const marks = s.kinds.map((g, j) => this.logo(t, g.role, g.harness, "idle", on ? { id: `k-${s.id}-${j}`, title: `${plural(g.n, g.role)}, ${HARNESS[g.harness] ?? "harness not recorded"}` } : {}).absolute().left(j * 22 + X.agents).top((lh - 18) / 2));
        if (marks.length * 22 - 4 <= c.agents) row.children(marks);
        else row.child(div().absolute().left(0).top(0).w(X.agents + c.agents).h(lh).overflow_hidden().children(marks));
      }
      if (c.length) row.child(cell(X.length, c.length, s.took ??= length(s)).text_right().text_color(t.muted));
      if (on) row.child(this.about(t, s).absolute().left(X.title).top(lh + 4).w(rw - X.title - 16));
      el.child(row);
    });
    // The headings lie over the rows that pan under them.
    const heads = div().absolute().left(8).top(0).w(W - 16).h(LANE).text_size(META).bg(t.canvas).border_b_1().border_color(t.border).text_color(t.muted), head = (k, text, end = false) => { if (c[k]) { const e = cell(X[k] + 1, c[k], text, LANE - 1); if (end) e.text_right(); heads.child(e); } };
    head("day", "Started", true);
    heads.child(cell(X.title + 1, titleW, "Session", LANE - 1));
    head("repo", "Repo"); head("state", "State"); head("beads", "Beads", true); head("agents", "Agents"); head("length", "Length", true);
    return el.child(heads);
  }

  // What the session is about, and nothing the columns already say.
  about(t, s) {
    const el = v_flex().min_w(0).text_size(BODY).line_height("20px"), p = (text, color) => div().min_w(0).max_w(760).truncate().text_color(color).child(text);
    if (!s.beads.length) return el.child(p("Ended before it had beads, so there is nothing to open.", t.muted));
    if (s.about.progress) el.child(p(s.progress, t.muted));
    if (s.beads.length === 1) {
      const say = gist(this.whole.get(s.id)?.session?.beads[0]);
      return el.child(div().max_w(760).max_h(40).overflow_hidden().child(s.beads[0].title)).when(Boolean(say), (e) => e.child(div().max_w(640).max_h(s.about.progress ? 18 : 36).overflow_hidden().mt(2).text_size(META).line_height("18px").text_color(t.muted).child(say)));
    }
    return el.children(s.about.lines.map((l) => p(l.text, { run: t.working, no: t.muted, closed: t.muted }[l.state] ?? t.foreground))).when(s.about.more > 0, (e) => e.child(p(`and ${s.about.more} more`, t.muted)));
  }

  // ----- the opened session ------------------------------------------------------------------------------------------

  session(cx, t, m, s, at, { Z, from }) {
    const { W, feedW, SW, SH } = this.room(), time = this.view === "time", first = !this.armed && !this.was.boxes, z = first ? 0 : clamp(Z, 0, 1);
    const act = m.handling(at), focus = this.focus(), now = m.orchNow(at);
    const lanes = time ? laneLayout(m, SW, SH) : null;
    // The opened card covers the stage; with its agents large it takes all the room there is.
    const d2 = clamp(Z - 1, 0, 1), d3 = clamp(Z - 2, 0, 1), sizeOf = (d) => ({ w: Math.min(mix(900, 1240, d), SW - 24), h: Math.min(mix(770, 940, d), SH - 24) }), big = { x: SW / 2, y: SH / 2, ...sizeOf(d3) };
    const tall = focus ? Math.min(SH - 20, this.tall.get(focus) ?? 220) : 0;
    const dock = this.open ? null : now.at, boxes = time ? lanes.boxes : shape(m, `boxes ${SW} ${SH} ${focus} ${tall} ${dock} ${[...act.keys()]}`, () =>
      part(mapLayout(m, SW, SH, act, focus), { W: SW, H: SH, focus, size: focus && { w: Math.min(PREVIEW, SW - 20), h: tall }, dock }));
    this.boxes = boxes;
    const mini = z < 1 ? miniLayout(m, { x: from.x + 134, y: from.y + 30, w: from.w - 160, h: ROOM - 14 }) : null;
    const placed = !this.armed && this.was.boxes ? this.was.boxes : new Map([...boxes].map(([id, b]) => {
      if (id === focus && d2 > 0) return [id, { x: mix(b.x, big.x, d2), y: mix(b.y, big.y, d2), w: mix(b.w, big.w, d2), h: mix(b.h, big.h, d2) }];
      const a = mini?.get(id);
      return [id, a ?? b];
    }));
    this.was.boxes = placed;
    // The map's cards make room for the focused and the handled ones, so its lines wait for them; the timeline's rows stay.
    const still = this.settled(`${m.epic.id}|${this.view}|${time || this.open ? "" : focus}|${Math.round(SW)}x${Math.round(SH)}|${this.dep}|${time ? "" : [...act.keys()]}|${m.ids.length}|${Z}`, cx);
    const stage = div().id("stage").absolute().left(0).top(0).w(SW).h(SH).overflow_hidden();
    // A click beside the card closes it.
    stage.on_click((_e, cx) => { if (this.open) this.go(1, cx); else if (this.pin) { this.pin = null; this.draw(cx); } });
    if (z >= 1 && !time) stage.child(this.wires(t, m, s, boxes, focus).id("wires").opacity(still ? (this.open ? 0.12 : 1) : 0).transition("opacity", 130));
    const wide = time ? this.columns(m, SW) : null;
    this.time = time ? { t, m, s, at, lanes, wide, SW } : null;
    if (time) stage.child(this.appear(this.axis(cx, t, m, s, at, { SW, SH, lanes, wide, now, still }), "axis", cx, this.open ? 0.12 : z, SLIDE));
    const near = (id) => !focus || id === focus || time || m.deps[focus].includes(id) || m.outs[focus].includes(id);
    // The focused card comes last, over the others. Rows don't overlap: only an opened one does.
    const top = time ? this.open : focus;
    for (const id of [...m.order].sort((a, b) => (a === top) - (b === top))) {
      const b = placed.get(id) ?? boxes.get(id), open = id === this.open, dim = this.open && !open ? 0.1 : near(id) ? 1 : 0.42;
      const el = slide(box(div().id(`card-${id}`), b)).overflow_hidden().opacity(dim * z).transition("opacity", SLIDE);
      if (open) stage.child(this.card(el, cx, t, m, s, at, id, { W: sizeOf(1).w * (this.Z > 2.5 ? 1 : 0) + sizeOf(0).w * (this.Z > 2.5 ? 0 : 1), H: this.Z > 2.5 ? sizeOf(1).h : sizeOf(0).h }));
      else {
        el.cursor_pointer().role("button").accessibility_label(`${m.key[id]}, ${turnWord(s.by[id])}, ${s.by[id].title}${s.by[id].reason ? `, ${s.by[id].reason}` : ""}`).on_click((_e, cx) => { cx.stop_propagation(); this.go(2, cx, id); });
        stage.child(time ? this.lane(el, cx, t, m, s, at, id, { act: act.get(id), wide, SW, lh: lanes.lh }) : this.bead(el, cx, t, m, s, at, id, { act: act.get(id), on: id === focus, b: boxes.get(id) }));
      }
    }
    if (time && z >= 1 && !this.open) stage.child(div().absolute().inset_0().child(this.layers[1]));
    // The label waits for its bead to arrive.
    if (!time && z >= 1 && !this.open && !this.moving) this.orchestrator(stage, cx, t, now, boxes);
    if (z >= 1 && !this.open) for (const p of this.pulses) this.pulse(stage, t, p, boxes, now, time);
    const out = div().absolute().inset_0().child(stage);
    if (feedW) out.child(this.feed(cx, t, m, s, { x: SW, w: feedW, h: SH }).opacity(z).transition("opacity", SLIDE));
    return out.child(this.strip(cx, t, m, at, { W, y: SH }).opacity(z).transition("opacity", SLIDE));
  }

  // Dependencies leave the right side of a card and enter the left. The focused bead's links stand out.
  wires(t, m, s, boxes, focus) {
    const el = div().absolute().inset_0();
    // Links that look the same are one shape.
    const draw = (edges, width, color) => {
      for (const met of [false, true]) {
        const p = PathBuilder.stroke(width), list = edges.filter(([a]) => s.by[a].met === met);
        if (!list.length) continue;
        if (!met) p.dash_array([4, 4]);
        for (const [from, to] of list) {
          const a = boxes.get(from), b = boxes.get(to), x1 = a.x + a.w / 2, x2 = b.x - b.w / 2, k = Math.max(24, Math.abs(x2 - x1) * 0.45);
          p.move_to(x1, a.y).cubic_bezier_to(x2, b.y, x1 + k, a.y, x2 - k, b.y);
        }
        el.child(line(p.build(), color(met)));
      }
    };
    draw(m.edges, 1.25, (met) => tint(met ? t.done : t.muted, focus ? "21" : met ? "80" : "8c"));
    if (focus && !this.open) draw([...m.deps[focus].map((d) => [d, focus]), ...m.outs[focus].map((o) => [focus, o])], 2, (met) => tint(met ? t.done : t.foreground, "f2"));
    return el;
  }

  // The orchestrator stands on the bead it last touched. It fades out and in there: it never crosses the cards between.
  orchestrator(stage, cx, t, now, boxes) {
    const b = boxes.get(now.at);
    if (!b) return;
    const w = 124, h = 24, x = clamp(b.x - w / 2, 2, this.size.w), y = Math.max(0, b.y - b.h / 2 - h - 4);
    stage.child(slide(this.appear(h_flex(), `orch-${now.at}`, cx).absolute().left(x).top(y).w(w).h(h), SLIDE).justify_center().items_center().rounded(6).border_1().text_size(META).font_semibold().tooltip(now.text)
      .border_color(now.you ? t.blocked : t.accent).bg(now.on ? t.accent : t.popover).text_color(now.on ? t.canvas : t.foreground).gap(6).child(div().flex_none().rounded(5).bg(t.canvas).child(this.logo(t, "orch", this.orchHarness(this.m), "working", { size: 16 }))).child("Orchestrator"));
  }

  pulse(stage, t, p, boxes, now, time) {
    const b = boxes.get(p.e.task), ink = this.tone(t, evTone(p.e)), o = boxes.get(now.at);
    if (!b) return;
    const grow = p.armed ? 6 : 1;
    stage.child(slide(div().id(`ring-${p.key}`).absolute().left(b.x - b.w / 2 - grow).top(b.y - b.h / 2 - grow).w(b.w + 2 * grow).h(b.h + 2 * grow), 900).rounded(12).border_2().border_color(ink).opacity(p.armed ? 0 : 1).transition("opacity", 1000));
    const up = p.e.name === "report" || p.e.name === "blocked";
    if (time || !o || now.at === p.e.task || (!up && p.e.actor !== "orch")) return;
    const home = { x: o.x, y: o.y - o.h / 2 - 16 }, far = { x: b.x, y: b.y - b.h / 2 }, [a, z] = up ? [far, home] : [home, far], at = p.armed ? z : a;
    stage.child(div().id(`fly-${p.key}`).absolute().left(at.x - 5).top(at.y - 5).size(10).rounded_full().bg(ink).transition("left", { duration: 900, easing: "ease-in-out" }).transition("top", { duration: 900, easing: "ease-in-out" }));
  }

  // ----- a bead on the map -------------------------------------------------------------------------------------------

  bead(el, cx, t, m, s, at, id, { act, on, b }) {
    const x = s.by[id], ink = turnColor(t, x), hue = act && this.tone(t, act), wait = ["waiting", "queued", "slot"].includes(x.turn), says = this.pulses.find((p) => p.e.task === id);
    el.rounded(9).border_1().border_color(hue ?? (x.turn === "you" ? t.blocked : on ? t.muted : t.input)).bg(t.background).when(wait && !on, (e) => e.border_dashed()).when(on, (e) => e.shadow_lg());
    if (hue && !on) el.child(div().absolute().inset_0().bg(tint(hue, "17")));
    if (on) return el.child(this.preview(t, m, s, at, id, act));
    const pr = prN(x.life.pr), list = marks(m, m.seenBy(id, at), at);
    const inside = v_flex().absolute().left(0).top(0).w(b.w).h(b.h).px(9).py(6).gap(4)
      .child(h_flex().gap(7).h(18).flex_none().items_center().min_w(0).child(this.dot(t, x, hue ?? ink, Boolean(hue))).child(cut((b.w < 100 ? m.key[id].replace(/^[A-Z][A-Z0-9]*-(?=\d+$)/, "") : m.key[id])).font_semibold()));
    if (x.life.settled && b.h > 40) inside.child(cut([turnWord(x), x.reason].filter(Boolean).join(" · ")).text_size(META).text_color(ink));
    else if (says && b.h < 70) inside.child(cut(orchWord(says.e).replace(/:$/, "")).text_size(META).font_semibold().text_color(this.tone(t, evTone(says.e))));
    else if (b.h > 40) inside.child(h_flex().h(18).flex_none().gap(3).items_center().min_w(0).overflow_hidden().child(this.stack(t, list)).when(Boolean(pr) && b.w > 90, (e) => e.child(div().flex_1()).child(div().flex_none().text_size(META).text_color(t.muted).child(`#${pr}`))));
    if (b.h >= 70) inside.child(div().h(34).overflow_hidden().text_size(META).line_height("17px").text_color(says ? this.tone(t, evTone(says.e)) : t.foreground).child(says ? orchWord(says.e) : x.title));
    return el.child(inside);
  }

  // The hovered card: what it is, who is on it, what it is tied to. It takes the height its content measures.
  preview(t, m, s, at, id, act) {
    const x = s.by[id], ink = turnColor(t, x), rank = { working: 0, blocked: 0, idle: 1, hibernated: 2, ended: 3 }, list = m.seenBy(id, at).sort((a, b) => rank[m.state(a, at)] - rank[m.state(b, at)] || b.start - a.start);
    const pr = prN(x.life.pr), say = x.reason || gist(m.bead[id], 200), W = Math.min(PREVIEW, this.size.w - 20);
    const row = (a) => { const st = m.state(a, at); return h_flex().h(20).gap(8).items_center().min_w(0).text_size(META).child(this.mark(t, m, a, st)).child(h_flex().gap(6).flex_none().child(div().font_medium().child(shortName(a))).when(a.role === "reviewer", (e) => e.child(div().text_color(t.muted).child(`Round ${a.round}`))))
      .child(cut(agentLine(m, a, at, this.said(m, a))).flex_1().text_color(st === "working" ? t.foreground : t.muted)).child(div().flex_none().text_color(t.muted).child(took(0, m.worked(a, at)))); };
    const tie = (label, ids) => {
      const left = label === "Waits on" ? x.waitsOn.map((d) => d.id) : ids;
      const met = label === "Waits on" ? ids.filter((d) => s.by[d].met).length : 0;
      return h_flex().gap(12).items_start().text_size(META).text_color(t.muted).child(div().w(56).flex_none().line_height("20px").child(label)).child(h_flex().flex_1().min_w(0).gap(4).flex_wrap().items_center().min_h(20)
        .children(left.slice(0, 3).map((d) => this.chip(t, m, s, d, `pv-${label}`))).when(left.length > 3, (e) => e.child(`${left.length - 3} more`)).when(met > 0, (e) => e.child(left.length ? `${met} closed` : `Nothing now, ${met} closed`)));
    };
    return v_flex().w(W).px(16).pt(14).pb(16)
      .on_size_change((sz, cx) => { const h = Math.ceil(sz.height / zoomOf()) + 2; if (Math.abs((this.tall.get(id) ?? 0) - h) > 1) { this.tall.set(id, h); this.draw(cx); } })
      .child(h_flex().gap(8).items_center().text_size(META).child(this.dot(t, x, act ? this.tone(t, act) : ink, Boolean(act))).child(div().font_semibold().child(m.key[id])).child(cut(turnWord(x)).flex_1().text_color(ink)).when(Boolean(pr), (e) => e.child(div().flex_none().text_color(t.muted).child(`PR #${pr}`))))
      .child(div().mt(8).text_size(15).line_height("20px").font_semibold().child(x.title))
      .when(Boolean(say), (e) => e.child(div().mt(4).max_h(34).overflow_hidden().text_size(META).line_height("17px").text_color(t.muted).child(say)))
      .child(v_flex().mt(14).pt(12).gap(6).border_t_1().border_color(t.border).children(list.slice(0, 3).map(row))
        .when(!list.length, (e) => e.child(div().text_size(META).text_color(t.muted).child(x.turn === "done" ? "No agent worked on it" : "No agent yet"))).when(list.length > 3, (e) => e.child(this.stack(t, marks(m, list.slice(3), at)))))
      .when(m.deps[id].length + m.outs[id].length > 0, (e) => e.child(v_flex().mt(14).gap(8).when(m.deps[id].length > 0, (x) => x.child(tie("Waits on", m.deps[id]))).when(m.outs[id].length > 0, (x) => x.child(tie("Unblocks", m.outs[id])))));
  }

  // What an agent says of itself now (its terminal's own status line).
  said(m, a) { const at = m.live ? m.term(a)?.address : null, k = at ? this.terms.find((x) => x.address === at) : null; return k?.report?.msg ?? (typeof k?.status === "object" ? k.status?.msg : "") ?? ""; }

  // ----- shapes that take long to build ------------------------------------------------------------------------------

  // Everything between the header's bottom and the window's: the stage, the feed right of it, the strip under it.
  room() { const { w: W, h } = this.size, feedW = W >= 1100 ? FEED : 0; return { W, H: h - HEAD, feedW, SW: W - feedW, SH: h - HEAD - STRIP }; }

  stripBox(W) { const x0 = W < 760 ? 166 : 300; return { x0, w: W - x0 - 16 }; }

  // How much happened when.
  stripShape(m, w) {
    return shape(m, `strip ${w}`, () => {
      const n = 140, bins = Array(n).fill(0), step = w / n;
      for (const e of m.events) bins[Math.min(n - 1, Math.floor(m.ax(e.at) * n))]++;
      const most = Math.max(1, ...bins);
      return bars(bins.map((b, i) => { const h = b ? 5 + 31 * b / most : 1; return [i * step, 36 - h, step - 1, h]; }));
    });
  }

  // The time agents of one kind worked on a bead, on that kind's lane.
  workShape(m, id, role, X, h) {
    return shape(m, `${role} ${id} ${h} ${X(m.T0)} ${X(m.T1)}`, () => {
      const { y: mid, p, bh } = tracks(h), y = mid + (role === "worker" ? 0 : p) - bh / 2;
      return bars(m.agentsOf[id].filter((a) => a.role === role).flatMap((a) => a.spans.map(([from, to]) => [X(from), y, Math.max(1.5, X(Math.min(to, m.T1)) - X(from)), bh])));
    });
  }

  // The time between agents that one side had the bead, on the orchestrator's lane.
  gapShape(m, id, who, X, h) {
    return shape(m, `gap ${who} ${id} ${h} ${X(m.T0)} ${X(m.T1)}`, () => { const { y, p, bh } = tracks(h), gh = Math.min(5, bh); return bars(m.gaps(id).filter((g) => g.who === who).map((g) => [X(g.from), y - p - gh / 2, Math.max(1, X(g.to) - X(g.from)), gh])); });
  }

  // Builds them for the window as it is, so the first draw finds them.
  warm(m) {
    const { W, SW, SH } = this.room(), wide = this.columns(m, SW), { lh } = laneLayout(m, SW, SH);
    this.stripShape(m, this.stripBox(W).w);
    return () => { for (const id of m.ids) {
      for (const role of ["worker", "reviewer"]) if (m.agentsOf[id].some((a) => a.role === role && a.spans.length)) this.workShape(m, id, role, wide.X, lh);
      for (const who of ["orch", "you"]) if (m.gaps(id).some((g) => g.who === who)) this.gapShape(m, id, who, wide.X, lh);
    } };
  }

  // ----- the timeline ------------------------------------------------------------------------------------------------

  // Its columns: dots (which open into the branches), key, title, agents, then time. Key and agents are as wide as this
  // session needs, so every row lines up.
  columns(m, SW) {
    return shape(m, `columns ${SW} ${this.dep}`, () => {
      const slim = SW < 760, key = Math.min(132, Math.ceil(Math.max(12, ...m.ids.map((id) => m.key[id].length)) * 7.7) + 2);
      const wideOf = (role) => Math.max(0, ...m.ids.map((id) => marks(m, m.agentsOf[id].filter((a) => a.role === role), m.T1).reduce((w, g) => w + 21 + (g.n > 1 ? 5 + 8 * String(g.n).length : 0), 0)));
      const work = Math.max(21, wideOf("worker")), agents = Math.max(48, work + wideOf("reviewer")), can = m.lanes.n > 0 && !slim, fan = this.dep && can, dots = GCOL + (fan ? (m.lanes.n - 1) * 13 : 0);
      const title = slim ? 0 : clamp(SW * 0.2, 110, 240), x0 = dots + 14 + key + (slim ? 8 : 12 + title + 14 + agents + 12);
      return { slim, key, work, agents, can, fan, dots, title, x0, w: SW - x0 - 16, X: (t) => x0 + (SW - x0 - 16) * m.ax(t) };
    });
  }

  laneX(m, id, wide) { return 14 + (wide.fan ? m.lanes.lane.get(id) * 13 : 0); }

  // The heading, the grid, the orchestrator's row (what it does now; its time shows on the beads) and the playhead: what lies under the beads' lanes.
  axis(cx, t, m, s, at, { SW, SH, lanes, wide, now, still }) {
    const { lh } = lanes, foot = AXIS + lh * (m.order.length + 1), { x0, w, X } = wide, el = div().id("axis").absolute().inset_0(), bar = (x, y, bw, bh, c) => div().absolute().left(x).top(y).w(bw).h(bh).bg(c);
    let lx = -99, ld = "";
    for (let i = 0; i <= 10; i++) {
      const at = m.un(i / 10), x = x0 + (w * i) / 10, d = day(at), text = d === ld ? hm(at) : `${d} ${hm(at)}`;
      el.child(bar(x, i ? 25 : 0, 1, foot - (i ? 25 : 0), t.border));
      if (x - lx > 92 && x < x0 + w - 7 * text.length - 8) { el.child(div().absolute().left(x + 6).top(8).text_size(META).line_height("17px").text_color(t.muted).child(text)); lx = x; ld = d; }
    }
    el.child(bar(0, AXIS - 1, SW, 1, t.border)).child(bar(0, AXIS + lh - 1, SW, 1, t.border)).when(!wide.slim, (e) => e.child(slide(bar(wide.dots, 0, 1, foot, t.border).id("dots-edge"), SLIDE)));
    if (now.on) el.child(bar(0, AXIS, SW, lh - 1, tint(t.accent, "0f")));
    el.child(this.lab(t, m, wide, { y: AXIS, h: lh, id: "orch", dot: this.dot(t, { turn: now.on || now.you ? "orch" : "waiting" }, now.you ? t.blocked : t.accent, Boolean(now.on)), x: 14, key: "Orchestrator", title: now.text, work: this.logo(t, "orch", this.orchHarness(m), now.on ? "working" : "idle"), rest: null }));
    el.child(h_flex().absolute().left(wide.dots + 14).top(0).h(AXIS - 1).items_center().text_size(META).text_color(t.muted).child(div().w(wide.key + 12 + wide.title + (wide.slim ? 0 : 14)).child("Bead")).when(!wide.slim, (e) => e.child("Agents")));
    if (wide.fan) el.child(this.appear(div().absolute().inset_0().child(this.layers[0]), `branches-${m.epic.id}`, cx).opacity(still ? 1 : 0).transition("opacity", 130));
    const px = X(at);
    el.child(slide(bar(px - 0.75, 4, 1.5, foot - 4, t.accent).id("playhead"), this.playing ? TICK : 1)).child(slide(div().id("playhead-top").absolute().left(px - 4).top(2).size(8).rounded_full().bg(t.accent), this.playing ? TICK : 1));
    return el.child(div().id("axis-grab").absolute().left(x0 - 6).top(0).w(w + 22).h(AXIS - 2).cursor_ew_resize().on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.scrub = { x0, w }; this.scrubTo({ x: x0 - 6 + (e.local_position?.x ?? 0) / zoomOf() }, cx); }));
  }

  orchHarness(m) { const host = hostOf(this.terms ?? [], m.epic.metadata.session), k = m.live ? this.terms?.find((x) => x.address === host) : null, a = k?.program?.key ?? k?.status?.app; return a === "claude-code" ? "claude" : a === "antigravity" ? "agy" : a ?? null; }

  // One row's label: dot, key, title and agents, in the columns every row shares.
  lab(t, m, wide, { y, h, id, dot, x, key, title, work, rest }) {
    const el = div().absolute().left(0).top(y).w(wide.x0).h(h), kx = wide.dots + 14, move = (e, name, left) => e.absolute().left(left).id(`${name}-${id}`).transition("left", { duration: SLIDE, easing: "ease-out" });
    const words = (text, w) => div().top(0).w(w).h(h - 1).line_height(`${h - 1}px`).truncate().child(text);
    el.child(move(dot, "d", x).top((h - 10) / 2)).child(move(words(key, wide.key).font_semibold(), "k", kx));
    if (wide.slim) return el;
    el.child(move(words(title, wide.title).text_color(t.muted), "t", kx + wide.key + 12));
    const agents = move(h_flex().top(0).h(h - 1).w(wide.agents).items_center(), "a", kx + wide.key + 12 + wide.title + 14);
    if (work) agents.child(h_flex().w(wide.work).flex_none().child(work));
    if (rest) agents.child(work ? rest : div().ml(wide.work).child(rest));
    return el.child(agents);
  }

  // The links are two shapes, those met and those not, kept while the pointer moves: only the focused bead's are drawn over
  // them.
  branches() {
    const el = div().absolute().inset_0(), focus = this.focus();
    if (!this.time?.wide.fan) return el;
    const { t, m, s, lanes, wide } = this.time, X = (id) => 4.5 + this.laneX(m, id, wide), Y = (id) => lanes.boxes.get(id).y - 0.5, met = ([a]) => s.by[a].met;
    const path = (edges, width) => {
      const p = PathBuilder.stroke(width);
      for (const [a, b] of edges) {
        const x1 = X(a), x2 = X(b), y1 = Y(a), y2 = Y(b), dx = x2 - x1, r = Math.min(7, Math.abs(dx));
        p.move_to(x1, y1);
        if (r > 0.5) p.line_to(x1, y2 - r).curve_to(x1 + Math.sign(dx) * r, y2, x1, y2);
        p.line_to(x2, y2);
      }
      return p.build();
    };
    const mine = focus ? m.edges.filter(([a, b]) => a === focus || b === focus) : [], bits = m.edges.map((e) => Number(met(e))).join("");
    for (const done of [false, true]) {
      const ink = done ? t.done : t.muted, all = m.edges.filter((e) => met(e) === done), over = mine.filter((e) => met(e) === done);
      if (all.length) el.child(line(shape(m, `branches ${done} ${lanes.lh} ${bits}`, () => path(all, 1.5)), tint(ink, focus ? "29" : "99")));
      if (over.length) el.child(line(shape(m, `branches ${done} ${lanes.lh} ${bits} ${focus}`, () => path(over, 2)), ink));
    }
    // Room around every dot, so a line that passes does not touch it.
    return el.child(line(shape(m, `dots ${lanes.lh}`, () => {
      const p = PathBuilder.fill();
      for (const id of m.order) p.add_polygon(Array.from({ length: 16 }, (_, i) => [X(id) + 6.5 * Math.cos(i * Math.PI / 8), Y(id) + 6.5 * Math.sin(i * Math.PI / 8)]), true);
      return p.build();
    }), t.canvas));
  }

  // Over the rows: a light on the focused one, and with the branches open a shade on those it has no link to.
  pointed() {
    const el = div().absolute().inset_0(), focus = this.focus();
    if (!this.time || !focus || this.open) return el;
    const { t, m, at, lanes: { lh, boxes }, wide, SW } = this.time, row = (id, x, to) => div().absolute().left(x).top(boxes.get(id).y - lh / 2).w(to - x).h(lh - 1);
    if (!boxes.has(focus)) return el;
    if (wide.fan) {
      const near = new Set([focus, ...m.edges.filter((e) => e.includes(focus)).flat()]);
      // Up to the playhead, which stays whole.
      el.children(m.order.filter((id) => !near.has(id)).map((id) => row(id, wide.dots + 1, wide.X(at) - 1).bg(tint(t.canvas, "73"))));
    }
    return el.child(row(focus, 0, SW).bg(tint(t.foreground, "12")));
  }

  lane(el, cx, t, m, s, at, id, { act, wide, SW, lh }) {
    const x = s.by[id], ink = turnColor(t, x), hue = act && this.tone(t, act), run = m.running(id, at), list = m.seenBy(id, at), px = wide.X(at), slim = wide.slim;
    const wait = list.length || x.turn === "done" ? [] : x.waitsOn;
    if (hue) el.bg(tint(hue, "0d"));
    const inside = this.appear(div().absolute().left(0).top(0).w(SW).h(lh), `lane-${id}`, cx);
    inside.child(div().absolute().left(0).top(lh - 1).w(SW).h(1).bg(t.border));
    inside.child(this.lab(t, m, wide, { y: 0, h: lh, id, dot: this.dot(t, x, hue ?? ink, Boolean(hue)), x: this.laneX(m, id, wide), key: m.key[id], title: x.title,
      work: list.some((a) => a.role === "worker") ? this.stack(t, marks(m, list.filter((a) => a.role === "worker"), at), `lw-${id}`) : null, rest: list.some((a) => a.role !== "worker") ? this.stack(t, marks(m, list.filter((a) => a.role !== "worker"), at), `lr-${id}`) : null }));
    // The dot opens the branches it is part of.
    if (this.Z === 1 && wide.can) { const says = this.dep ? "Hide dependencies (d)" : "Show dependencies (d)"; inside.child(div().id(`dep-${id}`).absolute().left(0).top(0).w(wide.dots).h(lh - 1).cursor_pointer().role("button").accessibility_label(says).tooltip(says).hover((e) => e.bg(tint(t.foreground, "12")))
      .on_click((_e, cx) => { cx.stop_propagation(); this.dep = !this.dep; this.draw(cx); })); }
    this.trace(inside, t, m, id, at, wide.X, lh);
    if (run.length) inside.child(h_flex().absolute().left(px - 9).top((lh - 1) / 2 - 9).gap(3).children(run.map((a) => this.mark(t, m, a, "working"))));
    else if (wait.length && !slim) {
      const text = `Waits on ${wait.slice(0, 3).map((d) => d.key).join(", ")}${wait.length > 3 ? ` and ${wait.length - 3} more` : ""}`, left = m.ax(at) > 0.4;
      inside.child(h_flex().absolute().top(0).h(lh - 1).items_center().text_size(META).text_color(t.muted).when(left, (e) => e.left(wide.x0).w(Math.max(0, px - wide.x0 - 10)).justify_end()).when(!left, (e) => e.left(px + 10).w(Math.max(0, SW - px - 20))).child(cut(text)));
    }
    return el.child(inside);
  }

  // One bead's work up to `at`: on top the time it was with the orchestrator or waited on you, with a dot where it merged,
  // then the workers, then the reviews. The timeline and the bead card share it; the scale (X) and the row's height
  // differ. `pressed`: the card's bars pick their agent.
  trace(el, t, m, id, at, X, h, pressed = null) {
    const all = m.agentsOf[id], { y, p, bh } = tracks(h, Boolean(pressed)), top0 = y - p, dot = pressed ? 13 : Math.min(13, h * 0.42), done = m.done(id);
    for (const who of ["orch", "you"]) {
      const ink = tint(this.tone(t, who), "99"), mine = m.gaps(id).filter((g) => g.who === who && g.from < at);
      if (!mine.length) continue;
      if (!pressed) { el.child(until(X(at), line(this.gapShape(m, id, who, X, h), ink))); continue; }
      for (const [i, g] of mine.entries()) { const to = Math.min(g.to, at); el.child(div().id(`gap-${who}-${i}`).absolute().left(X(g.from)).top(top0 - bh / 2).w(Math.max(1.5, X(to) - X(g.from))).h(bh).rounded(2).bg(ink).when(Boolean(this.pick), (b) => b.opacity(0.3))
        .tooltip(`${who === "you" ? "Waiting on you" : "With the orchestrator"} ${took(0, to - g.from)}, ${hm(g.from)}${g.to < m.T1 ? ` to ${hm(g.to)}` : ""}`)); }
    }
    for (const role of ["worker", "reviewer"]) {
      const ink = this.tone(t, role), top = y + (role === "worker" ? 0 : p) - bh / 2, mine = all.filter((a) => a.role === role && a.spans.some(([x]) => x <= at));
      if (!mine.length) continue;
      if (!pressed) { el.child(until(X(at), line(this.workShape(m, id, role, X, h), ink))); continue; }
      const spans = mine.flatMap((a) => a.spans.filter(([x]) => x <= at).map(([x, e]) => ({ a, x, e, l: X(x), r: Math.max(X(x) + 1.5, X(Math.min(e, at, m.T1))) })));
      for (const [i, { a, x, e, l, r }] of spans.entries()) el.child(div().id(`bar-${a.id}-${i}`).absolute().left(l).top(top).w(r - l).h(bh).rounded(2).bg(ink).when(Boolean(this.pick) && this.pick !== a.id, (b) => b.opacity(0.3)).cursor_pointer()
        .tooltip(`${shortName(a)}, ${HARNESS[a.harness] ?? "harness not recorded"}, ${hm(x)}${e < m.T1 ? ` to ${hm(e)}` : ""}`).on_click((_e, cx) => { cx.stop_propagation(); pressed(a, cx); }));
    }
    if (done && done.at <= at) el.child(div().id(`merged-${id}`).absolute().left(X(done.at) - dot / 2).top(top0 - dot / 2).size(dot).rounded_full().border_2().border_color(t.canvas).bg(this.tone(t, evTone(done))).tooltip(`${evWord(done)} ${hm(done.at)}`));
  }

  // ----- the bead's card ---------------------------------------------------------------------------------------------

  // The same card on the map and the timeline. Its inside is laid out at its final size and the card opens over it, so
  // nothing reflows on the way.
  card(el, cx, t, m, s, at, id, { W, H }) {
    const x = s.by[id], b = m.bead[id], ink = turnColor(t, x), agents = m.seenBy(id, at).sort((a, b) => a.start - b.start), large = this.Z > 2.5, IW = W - 50;
    if (this.pick && !agents.some((a) => a.id === this.pick)) this.pick = null;
    this.remote.ensure(b.external_ref, cx);
    el.rounded(9).border_1().border_color(t.input).bg(t.background).shadow_lg().on_click((_e, cx) => cx.stop_propagation());
    const inside = this.appear(v_flex(), `open-${id}`, cx).absolute().left(0).top(0).w(W - 2).h(H - 2).px(24).pt(18).pb(16);
    inside.child(h_flex().flex_none().gap(8).items_center().child(this.dot(t, x, ink)).child(div().font_semibold().child(m.key[id])).child(cut(turnWord(x)).flex_1().text_size(META).text_color(ink)).child(this.iconButton(t, "card-close", "close", "Close (scroll down, or Esc)", false, (cx) => this.go(1, cx))));
    inside.child(div().flex_none().mt(4).text_size(20).line_height("26px").font_semibold().child(x.title)).child(this.facts(t, m, s, at, id).mt(8));
    if (x.reason) inside.child(div().mt(6).text_color(t.muted).child(x.reason));
    if (x.turn === "you") inside.child(h_flex().flex_none().mt(16).px(12).py(8).gap(12).items_center().rounded(7).bg(tint(t.blocked, "26")).child(div().flex_1().min_w(0).max_h(56).overflow_hidden().line_height("18px").child((x.life.holdQuestion || "The orchestrator asked for your answer.").replace(/^#+\s*(Question\s+)?/, "")))
      .when(m.live && m.isNow(at), (e) => e.child(button(t, "card-answer", "Answer", { h: 26, primary: true, onClick: (cx) => this.host.answer(m.epic.metadata.session, m.epic.id, id, cx) }))));
    if (agents.length) inside.child(this.cardTrace(t, m, at, id, IW, agents).mt(18));
    const GUT = 32, share = !agents.length ? 0.63 : large ? 0.37 : 0.52, LW = Math.round((IW - GUT) * share), RW = IW - GUT - LW;
    inside.child(h_flex().mt(16).gap(GUT).flex_1().min_h(0).items_start()
      .child(this.told(t, m, s, at, id).w(LW).h_full().flex_none()).child(agents.length ? this.tree(t, m, at, agents, RW, large).w(RW).h_full().flex_none() : this.nobody(t, m, s, id).w(RW).flex_none()));
    const ties = (label, ids) => h_flex().gap(6).flex_wrap().items_center().child(label).children(ids.map((d) => this.chip(t, m, s, d, `foot-${label}`, 24))).when(!ids.length, (e) => e.child("nothing"));
    const met = m.deps[id].filter((d) => s.by[d].met);
    inside.child(h_flex().flex_none().mt(16).pt(14).gap(28).flex_wrap().border_t_1().border_color(t.border).text_size(META).text_color(t.muted)
      .child(ties("Waits on", x.waitsOn.map((d) => d.id))).when(met.length > 0, (e) => e.child(ties("Met", met))).child(ties("Unblocks", m.outs[id])));
    return el.child(inside);
  }

  facts(t, m, s, at, id) {
    const b = m.bead[id], pr = s.by[id].life.pr, el = h_flex().flex_none().gap(16).flex_wrap().items_center().text_size(META).text_color(t.muted), when = (v) => { const x = Date.parse(v ?? ""); return x && x <= at ? `${day(x)}, ${hm(x)}` : ""; };
    const go = (key, text, onClick) => div().id(key).flex_none().text_color(t.accent).underline().cursor_pointer().role("button").on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(text);
    if (/^https?:/.test(b.external_ref ?? "")) {
      const r = this.remote.peek(b.external_ref), v = r.kind === "known" && r.status === "ok" ? r.value : null;
      el.child(go("f-ticket", "Ticket", (cx) => cx.open_url(b.external_ref)));
      if (v) el.child(div().id("f-state").flex_none().tooltip(v.updatedAt ? `The ticket now, updated ${agoText(v.updatedAt, Date.now())}` : "The ticket now").text_color({ done: t.done, active: t.working }[v.kind] ?? t.muted).child(v.state));
      else if (r.kind === "known") el.child(div().id("f-state").flex_none().tooltip(r.status === "no-token" ? `Set ${r.variable} in your login shell to read the ticket's state.` : r.message ?? "").child("State unknown"));
    }
    if (prN(pr)) el.child(go("f-pr", `PR #${prN(pr)}`, (cx) => this.host.openPr(pr, cx)));
    const on = when(b.started_at), off = when(b.closed_at);
    if (on && b.metadata.branch) el.child(div().id("f-branch").max_w(240).truncate().font_family(mono()).tooltip(b.metadata.branch).child(b.metadata.branch));
    el.child(div().flex_none().child(on ? `Started ${on}` : `Created ${when(b.created_at)}`)).when(Boolean(off), (e) => e.child(div().flex_none().child(`Closed ${off}`)));
    return el;
  }

  // The bead's work over time: the orchestrator, workers, reviews, and how long each took. An agent's bar picks it.
  cardTrace(t, m, at, id, IW, agents) {
    const L = 104, R = 72, TH = LANEH * 3, w = IW - L - R, [a, b] = m.reach(id), X = (x) => (w * (m.ax(x) - a)) / (b - a), sum = (role) => agents.filter((x) => x.role === role).reduce((n, x) => n + m.worked(x, at), 0), rv = sum("reviewer"), orch = m.gaps(id).filter((g) => g.who === "orch").reduce((n, g) => n + Math.max(0, Math.min(g.to, at) - g.from), 0);
    const words = (...list) => v_flex().absolute().top(27).line_height(`${LANEH}px`).text_size(META).children(list), track = div().absolute().left(L).top(27).w(w).h(TH), el = div().flex_none().relative().w(IW).h(TH + 37).rounded(10).bg(t.canvas);
    let ld = "";
    for (const f of [0, 0.25, 0.5, 0.75]) { const x = m.un(a + f * (b - a)), d = day(x), text = d === ld ? hm(x) : `${d} ${hm(x)}`; ld = d; el.child(div().absolute().left(L + f * w).top(8).h(TH + 19).pl(7).border_l_1().border_color(t.border).text_size(META).line_height("17px").text_color(t.muted).child(w > 420 || f === 0 || f === 0.5 ? text : "")); }
    this.trace(track, t, m, id, at, X, TH, (x, cx) => { this.pick = this.pick === x.id ? null : x.id; if (this.pick) this.tab = "activity"; this.draw(cx); });
    return el.child(words("Orchestrator", "Worker", "Reviews").left(14)).child(track).child(words(orch ? took(0, orch) : "None", took(0, sum("worker")), rv ? took(0, rv) : "None").right(14).items_end());
  }

  // Details (what the bead asks for) or Activity (what happened on it, of the picked agent if there is one).
  told(t, m, s, at, id) {
    const b = m.bead[id], sel = m.agent(this.pick), body = v_flex().id(`told-${this.tab}`).flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scrolls.text).pr(12)
      .on_hover((on) => { this.over = on ? "text" : this.over === "text" ? null : this.over; });
    if (this.tab === "details") {
      const part = (title, text) => (text ? body.child(v_flex().pb(20).child(div().pb(6).font_semibold().child(title)).child(TextView.markdown(`md-${id}-${title}`, text).raw_html(false).selectable(true))) : null);
      if (!part("Description", b.description)) body.child(div().pb(20).text_color(t.muted).child("This bead has no description."));
      part("Acceptance criteria", b.acceptance_criteria); part("Notes", b.notes); part("Design", b.design);
    } else {
      const list = m.events.slice(0, s.k).filter((e) => e.task === id && (!sel || e.agent === this.pick)).reverse();
      body.children(list.map((e) => h_flex().items_start().gap(8).py(5).text_size(META).line_height("18px").child(div().w(38).flex_none().text_color(t.muted).child(hm(e.at))).child(div().size(7).mt(6).flex_none().rounded_full().bg(this.tone(t, evTone(e))))
        .child(v_flex().flex_1().min_w(0).child(h_flex().gap(6).min_w(0).child(div().flex_none().font_medium().child(evWord(e))).child(cut(evFact(e) ?? "").text_color(t.muted))).when(Boolean(e.body), (x) => x.child(div().max_h(36).overflow_hidden().text_color(t.muted).child(e.body.replace(/\s+/g, " ").slice(0, 400)))))));
      if (!list.length) body.child(div().text_color(t.muted).child("No activity yet."));
    }
    return v_flex().min_h(0).gap(10).child(h_flex().h(28).flex_none().gap(10).items_center().child(h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.canvas).children([["details", "Details"], ["activity", "Activity"]].map(([k, word]) => div().id(`tab-${k}`).h(24).px(12).flex().items_center().rounded(6).text_size(META).font_medium().cursor_pointer().role("tab").accessibility_label(word)
      .text_color(this.tab === k ? t.foreground : t.muted).when(this.tab === k, (e) => e.bg(t.raised)).on_click((_e, cx) => { cx.stop_propagation(); if (this.tab !== k) { this.tab = k; this.scrollTop("text"); this.draw(cx); } }).child(word))))
      .when(Boolean(sel) && this.tab === "activity", (e) => e.child(cut(`Only ${sel?.name}`).flex_1().text_right().text_size(META).text_color(t.muted)).child(button(t, "all", "Show all", { h: 24, onClick: (cx) => { this.pick = null; this.draw(cx); } })))).child(body);
  }

  // Who works on the bead, top down. A chip picks its agent; the line under the tree says who it is and reaches it.
  tree(t, m, at, list, W, large) {
    const run = list.filter((a) => m.state(a, at) === "working").length, gone = list.filter((a) => m.state(a, at) === "ended").length, idle = list.length - run - gone, sel = list.find((a) => a.id === this.pick) ?? null;
    const room = Math.max(200, this.size.h - HEAD - STRIP - 24 - 420), l = treeLayout(list, W, room, large && W > 500), inner = div().relative().w(W).h(l.h);
    for (const { a, x, y, w, h, bus } of l.chips) {
      const st = m.state(a, at), dx = x - l.cx, r = Math.min(8, Math.abs(dx)), p = PathBuilder.stroke(st === "working" ? 2 : 1.25).move_to(l.cx, l.hub.y + l.hub.h);
      if (r > 0.5) { const d = Math.sign(dx); p.line_to(l.cx, bus - r).curve_to(l.cx + d * r, bus, l.cx, bus).line_to(x - d * r, bus).curve_to(x, bus + r, x, bus); }
      inner.child(line(p.line_to(x, y - h / 2).build(), sel && sel !== a ? tint(t.input, "59") : st === "working" ? this.tone(t, a.role) : t.input));
    }
    for (const r of l.rounds) inner.child(div().absolute().left(14).top(r.y - 9).text_size(META).line_height("18px").text_color(t.muted).child(r.text));
    inner.child(h_flex().absolute().left(l.cx - 66).top(l.hub.y).w(132).h(l.hub.h).gap(7).items_center().justify_center().rounded(8).border(1.5).border_color(t.accent).bg(t.popover).text_size(META).font_semibold().child(this.logo(t, "orch", this.orchHarness(m), "idle", { size: 16 })).child("Orchestrator"));
    for (const { a, x, y, w, h } of l.chips) {
      const st = m.state(a, at), on = sel === a, past = st === "ended";
      inner.child(slide(v_flex().id(`chip-${a.id}`).absolute().left(x - w / 2).top(y - h / 2).w(w).h(h), SLIDE).justify_center().gap(2).px(h > 40 ? 11 : 7).overflow_hidden().rounded(8).border_1().text_size(META).cursor_pointer().role("button").accessibility_label(`${a.name}, ${agentWord(st)}`).tooltip(`${shortName(a)}, ${a.name}`)
        .border_color(on ? t.accent : t.input).bg(on ? t.selected : past ? t.canvas : t.background).text_color(past && !on ? t.muted : t.foreground).hover((e) => e.border_color(on ? t.accent : t.muted)).on_click((_e, cx) => { cx.stop_propagation(); this.pick = on ? null : a.id; if (this.pick) this.tab = "activity"; this.scrollTop("text"); this.draw(cx); })
        .child(h_flex().gap(7).items_center().min_w(0).child(this.mark(t, m, a, st)).child(cut(h > 40 ? a.name : w < 100 ? shortName(a).replace(/^Reviewer ?| review$/g, "") || "1" : shortName(a)).font_medium())).when(h > 40, (e) => e.child(cut(agentLine(m, a, at, this.said(m, a))).text_color(t.muted))));
    }
    const buttons = [], k = sel && m.live ? m.term(sel) : null, how = k ? this.host.reach(k.address) : null, asleep = sel && m.epic.status !== "closed" ? this.hibernated?.find((h) => h.address === sel.terms.at(-1)) : null;
    if (how === "peek") buttons.push(button(t, "pick-peek", "Peek", { h: 24, onClick: () => this.host.peek(k.address) }));
    else if (k) buttons.push(button(t, "pick-focus", "Focus", { h: 24, onClick: () => this.host.focusTerm(k.address) }));
    else if (asleep) buttons.push(button(t, "pick-revive", "Revive", { h: 24, onClick: (cx) => this.host.revive(asleep, cx) }));
    const st = sel && m.state(sel, at);
    return v_flex().min_h(0).gap(10)
      .child(h_flex().h(28).flex_none().gap(10).items_center().child(div().font_semibold().child("Agents")).child(div().flex_1().text_size(META).text_color(t.muted).child([run && `${run} working`, idle && `${idle} idle`, gone && `${gone} past`].filter(Boolean).join(", ")))
        .child(this.iconButton(t, "agents-large", large ? "shrink" : "expand", large ? "Shrink agents (scroll down, or e)" : "Expand agents (scroll up, or e)", false, (cx) => this.go(large ? 2 : 3, cx))))
      .child(div().id("tree").min_h(0).max_h(l.h).flex_shrink(1).overflow_y_scrollbar().track_scroll(this.scrolls.tree).rounded(10).bg(t.canvas).on_hover((on) => { this.over = on ? "tree" : this.over === "tree" ? null : this.over; }).child(inner))
      .child(h_flex().h(38).flex_none().gap(9).items_center().text_size(META).when(!sel, (e) => e.child(div().text_color(t.muted).child("Select an agent to see only its activity.")))
        .when(Boolean(sel), (e) => e.child(this.mark(t, m, sel, st)).child(v_flex().flex_1().min_w(0).child(cut(sel.name).font_semibold()).child(cut([agentWord(st), HARNESS[sel.harness] ?? "harness not recorded", `worked ${took(0, m.worked(sel, at))}`, sel.role === "reviewer" ? verdict(sel, at) : ""].filter(Boolean).join(" · ")).text_color(t.muted))).children(buttons)));
  }

  nobody(t, m, s, id) {
    const x = s.by[id], wait = x.waitsOn;
    const [head, text] = x.turn === "done" ? ["No agent worked on this bead", "It was closed without a worker or a reviewer."] : wait.length ? ["No agent yet", "Blocked by:"]
      : ["No agent yet", "Nothing blocks this bead. The orchestrator has not started a worker."];
    return v_flex().items_center().p(18).rounded(10).bg(t.canvas).child(h_flex().h(30).px(12).gap(7).items_center().rounded(8).border(1.5).border_color(t.accent).bg(t.popover).text_size(META).font_semibold().child(this.logo(t, "orch", this.orchHarness(m), "idle", { size: 16 })).child("Orchestrator"))
      .child(div().w(1.5).h(26).bg(t.input)).child(v_flex().max_w(280).px(18).py(16).gap(8).items_center().text_center().rounded(10).border(1.5).border_dashed().border_color(t.input).text_color(t.muted).child(div().font_semibold().text_color(t.foreground).child(head)).child(text)
        .when(wait.length > 0 && x.turn !== "done", (e) => e.child(h_flex().gap(6).flex_wrap().justify_center().children(wait.map((d) => this.chip(t, m, s, d.id, "none", 24))))));
  }

  // ----- the feed and the strip --------------------------------------------------------------------------------------

  feed(cx, t, m, s, { x, w, h }) {
    const list = m.events.slice(Math.max(0, s.k - 40), s.k).filter((e) => e.task).reverse();
    return v_flex().id("feed").absolute().left(x).top(0).w(w).h(h).pt(12).border_l_1().border_color(t.border).child(div().flex_none().px(14).pb(8).font_semibold().child(m.live && this.T === null ? "Live activity" : "Activity"))
      .child(v_flex().id("feed-rows").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scrolls.feed).on_hover((on) => { this.over = on ? "feed" : this.over === "feed" ? null : this.over; })
        .children(list.map((e, i) => h_flex().id(`ev-${i}`).h(28).flex_none().px(14).gap(8).items_center().text_size(META).cursor_pointer().role("button").hover((b) => b.bg(t.raised)).on_click((_e, cx) => this.go(Math.max(2, Math.round(this.Z)), cx, e.task))
          .on_hover((on, cx) => { const to = on ? e.task : this.hover === e.task ? null : this.hover; if (!this.open && this.hover !== to) this.hoverOn(to, cx); })
          .child(div().size(7).flex_none().rounded_full().bg(this.tone(t, evTone(e)))).child(div().w(38).flex_none().text_color(t.muted).child(hm(e.at))).child(cut(m.key[e.task]).max_w(92).flex_none().font_semibold()).child(cut(evWord(e)).flex_1().text_color(t.muted)))));
  }

  // The session's whole length: how much happened when, and the moment shown. Drag it, or replay it.
  strip(cx, t, m, at, { W, y }) {
    const now = this.T === null, small = W < 760, { x0, w } = this.stripBox(W);
    return div().id("strip").absolute().left(0).top(y).w(W).h(STRIP).bg(t.chrome).border_t_1().border_color(t.border)
      .child(h_flex().absolute().left(12).top(0).h(STRIP - 1).gap(8).items_center().child(button(t, "replay", this.playing ? "Pause" : "Replay", { h: 26, onClick: (cx) => this.play(cx) })).child(button(t, "to-now", m.live ? "Now" : "End", { h: 26, enabled: !now, onClick: (cx) => { this.stop(); this.T = null; this.draw(cx); } }))
        .when(!small, (e) => e.child(div().text_size(META).whitespace_nowrap().child(now ? (m.live ? "Now" : `Ended ${day(m.T1)} ${hm(m.T1)}`) : `${day(at)} ${hm(at)}`))))
      .child(div().id("scrub").absolute().left(x0).top(0).w(w).h(STRIP - 1).cursor_ew_resize().on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.scrub = { x0, w }; this.scrubTo({ x: x0 + (e.local_position?.x ?? 0) / zoomOf() }, cx); })
        .child(div().absolute().left(0).top(8).w(w).h(36).child(line(this.stripShape(m, w), t.input))).child(slide(div().id("head").absolute().left(m.ax(at) * w - 1).top(4).w(2).h(STRIP - 9).bg(t.accent), this.playing ? TICK : 1)));
  }
}
