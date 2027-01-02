// Fleet view's model: an orchestrator session as it stood at any moment (who worked on which bead, when, and what the
// session was doing), the shapes its map and timeline take, and the session list's rows. Pure: it imports tasks.js,
// events.js and words.js only, so node tests load it. wide.js draws it.
//
// API
//   listSessions({ rows, acts, terms, listed, now })
//       -> SessionRow[], newest first. rows: every bead without its text (bd.js loadFleet), acts: { [beadId]: { last,
//       harness, lastTaskEvent } } from its comments.
//       SessionRow { id, title, orch, live, epic, repo, from, to, beads: [{ id, key, title, state: "ok"|"closed"|"run"|"no",
//         from, to, at, hold }], done, counted, progress, kinds: [{ role, harness }], state: { tone, text, say }, about: { lines: [{ text,
//         state }], more } }
//   openSession({ session, terms, listed, hibernated, live, now }) -> Model (bd.js loadEpic's Session, read in full)
//       Model.at(t)          { tasks, by, sum, k }: the Agents panel's own rows (tasks.js), as they stood at t
//       Model.state(a, t)    "working" | "idle" | "blocked" | "ended" | null (not started) of an agent at t
//       Model.gaps(id)       [{ who: "orch" | "you", from, to }]: when no agent worked on a begun bead, and who had it
//       Model.ax(t) / un(x)  time <-> 0..1; a quiet stretch over 20 min folds to 6, so the axis goes to activity
//       and ids, bead, key, deps, outs, edges, cols, depth, order, lanes, events, agents, agentsOf, T0, T1 (see below)
//   mapLayout, laneLayout, part, treeLayout   where things go, in px

import { held } from "./events.js";
import { buildTasks, eventsFor, isBatch, knownEvents, lifecycle, summary, taskKey } from "./tasks.js";
import { hostOf } from "./tree.js";
import { agentWord, eventWord, reportWord, took, ago } from "./words.js";

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const mix = (a, b, t) => a + (b - a) * t;
const ms = (s) => { const t = Date.parse(s ?? ""); return Number.isNaN(t) ? 0 : t; };
const MIN = 60000;

// ----- harnesses ---------------------------------------------------------------------------------------------------
export const HARNESS = { pi: "Pi", claude: "Claude Code", codex: "Codex", grok: "Grok Build", agy: "Antigravity", copilot: "Copilot", gemini: "Gemini", opencode: "OpenCode" };
const ALIAS = { "claude-code": "claude", antigravity: "agy" };
// A harness key, or null for one nobody recorded.
export const harnessOf = (k) => { const v = ALIAS[k] ?? k; return Object.hasOwn(HARNESS, v ?? "") ? v : null; };

// ----- the graph ---------------------------------------------------------------------------------------------------
// Who waits on whom, and the map's columns: a bead sits right of everything it waits on.
export function graph(ids, waits) {
  const deps = {}, outs = {}, depth = {}, cols = [], pos = {};
  for (const id of ids) deps[id] = (waits[id] ?? []).filter((d) => d !== id && ids.includes(d));
  for (const id of ids) outs[id] = ids.filter((o) => deps[o].includes(id));
  // A cycle (bd refuses them, a hand edit may not) counts from where it is met first.
  const dep = (id) => { if (depth[id] === undefined) { depth[id] = 0; depth[id] = deps[id].reduce((m, d) => Math.max(m, dep(d) + 1), 0); } return depth[id]; };
  ids.forEach(dep);
  // A link another path already implies is left out.
  const reach = (a, b) => { const seen = new Set(), go = (x, first) => outs[x].some((o) => (o === b ? !first : !seen.has(o) && (seen.add(o), go(o, false)))); return go(a, true); };
  const edges = ids.flatMap((b) => deps[b].filter((a) => !reach(a, b)).map((a) => [a, b]));
  for (const id of ids) (cols[depth[id]] ??= []).push(id);
  const columns = cols.filter(Boolean);
  const avg = (id) => deps[id].reduce((s, d) => s + (pos[d] ?? 0.5), 0) / Math.max(1, deps[id].length);
  columns.forEach((c, i) => { if (i) c.sort((a, b) => avg(a) - avg(b)); c.forEach((id, j) => { pos[id] = (j + 0.5) / c.length; }); });
  return { deps, outs, edges, cols: columns, depth };
}

// The dependency column reads like a git log: every bead is a dot on its row. Its line runs down a lane of its own
// until the last bead that waits on it; that bead may take the lane over.
export function branchLanes(order, edges) {
  const lane = new Map(), busy = [], left = Object.fromEntries(order.map((id) => [id, edges.filter(([a]) => a === id).length]));
  for (const id of order) {
    for (const [a, b] of edges) if (b === id && !--left[a] && lane.has(a)) busy[lane.get(a)] = false;
    let k = busy.findIndex((x) => !x);
    if (k < 0) k = busy.length;
    lane.set(id, k);
    busy[k] = left[id] > 0;
  }
  return { lane, n: edges.length ? busy.length : 0 };
}

// ----- one session -------------------------------------------------------------------------------------------------
const STARTS = ["dispatched", "re-instructed", "rebound", "adopted"], HIDDEN = ["acked", "claims"];
const isLive = (k) => (k.state ?? "live") === "live";
// How many of a list in time order are at or before t.
const before = (list, t, time = (x) => x) => { let a = 0, b = list.length; while (a < b) { const m = (a + b) >> 1; if (time(list[m]) <= t) a = m + 1; else b = m; } return a; };
const roundOf = (b) => Number(/\bround (\d+)\b/i.exec(b.title ?? "")?.[1] ?? b.metadata?.round ?? b.metadata?.review_round) || 1;

export function openSession({ session, terms = [], listed = new Map(), hibernated = [], live = false, now }) {
  // A later epic can reuse the same conversation, worker names and terminal addresses.
  if (session.epic.status === "closed") {
    live = false;
    terms = [];
    listed = new Map();
    hibernated = [];
  }
  const S = session, B = Object.fromEntries(S.beads.map((b) => [b.id, b])), ids = S.beads.map((b) => b.id);
  const key = Object.fromEntries(S.beads.map((b) => [b.id, taskKey(b)]));
  const { deps, outs, edges, cols, depth } = graph(ids, Object.fromEntries(ids.map((id) => [id, (S.deps[id] ?? []).map((d) => d.id)])));
  const found = new Map(), EV = [];
  const add = (id, o) => { if (!found.has(id)) found.set(id, { id, terms: [], spans: [], events: [], start: 0, end: Infinity, rounds: 0, ...o }); return found.get(id); };
  function read(list, task, reviewer) {
    let ag = reviewer ?? null;
    for (const e of eventsFor(list)) {
      const at = e.at ?? 0, f = e.fields;
      if (task && !reviewer && /^w-/.test(f.agent ?? "")) ag = add(`${task}|${f.agent}`, { name: f.agent, role: "worker", task, harness: harnessOf(f.kind) ?? harnessOf(B[task].metadata.agent_harness) });
      if (ag && !ag.harness) ag.harness = harnessOf(f.kind);
      const row = { ...e, at, f, task, agent: ag?.id ?? null, reviewer: Boolean(reviewer) };
      if (!HIDDEN.includes(e.name)) EV.push(row);
      if (!ag) continue;
      ag.events.push(row);
      if (f.terminal && ag.terms.at(-1) !== f.terminal) ag.terms.push(f.terminal);
      const open = ag.spans.at(-1)?.[1] === Infinity;
      if (STARTS.includes(e.name)) { ag.start ||= at; ag.end = Infinity; if (e.name !== "rebound") ag.rounds++; if (!open) ag.spans.push([at, Infinity]); }
      if (["report", "reaped", "settled"].includes(e.name) && open) ag.spans.at(-1)[1] = at;
      if (e.name === "reaped") ag.end = at;
    }
  }
  for (const id of ids) read(S.comments[id] ?? [], id, null);
  for (const id of ids) for (const r of S.reviews[id] ?? []) {
    const ag = add(r.id, { name: r.assignee ?? "reviewer", role: "reviewer", task: id, round: roundOf(r), harness: harnessOf(r.metadata?.agent_harness) });
    read(S.comments[r.id] ?? [], id, ag);
    ag.start ||= ms(r.created_at);
    if (r.status === "closed") { const x = ms(r.closed_at) || ag.events.at(-1)?.at || ag.start; if (ag.end === Infinity) ag.end = x; if (ag.spans.at(-1)?.[1] === Infinity) ag.spans.at(-1)[1] = x; }
  }
  read(S.comments[S.epic.id] ?? [], null, null);
  EV.sort((a, b) => a.at - b.at);
  // A reviewer kept for later rounds is dispatched once; its later beads only name it.
  for (const a of found.values()) a.harness ??= [...found.values()].find((o) => o.name === a.name && o.harness)?.harness ?? null;
  const AG = [...found.values()].filter((a) => a.spans.length || a.start), agentsOf = Object.fromEntries(ids.map((id) => [id, AG.filter((a) => a.task === id)]));
  const T0 = Math.min(EV[0]?.at ?? now, ms(S.epic.created_at) || Infinity) - MIN, T1 = Math.max(T0 + 2 * MIN, live ? now : (EV.at(-1)?.at ?? T0) + MIN);

  // Quiet stretches over 20 min fold to 6 min, so the axis spends its width on activity.
  const knots = [[T0, 0]];
  { let prev = T0, u = 0; for (const e of EV) { const d = e.at - prev; if (d <= 0) continue; u += d > 20 * MIN ? 6 * MIN : d; knots.push([e.at, u]); prev = e.at; } const d = T1 - prev; if (d > 0) knots.push([T1, u + (d > 20 * MIN ? 6 * MIN : d)]); }
  const U = knots.at(-1)[1] || 1;
  const lerpK = (v, i, o) => { let k = 1, hi = knots.length - 1; while (k < hi) { const mid = (k + hi) >> 1; if (knots[mid][i] < v) k = mid + 1; else hi = mid; } const a = knots[k - 1], b = knots[k] ?? a; return a[o] + (b[o] - a[o]) * clamp((v - a[i]) / Math.max(1, b[i] - a[i]), 0, 1); };
  const ax = (t) => lerpK(t, 0, 1) / U, un = (x) => lerpK(x * U, 1, 0);

  // Rows by when work began, but never above what they wait on.
  const by = [...ids].sort((a, b) => (agentsOf[a][0]?.start ?? T1 + depth[a]) - (agentsOf[b][0]?.start ?? T1 + depth[b])), order = [];
  while (by.length) order.push(...by.splice(Math.max(0, by.findIndex((id) => deps[id].every((d) => order.includes(d)))), 1));

  // The terminal an agent runs in now: by the last address its events name, else by its (reused) name.
  // Asked many times in every render, like the answers below, so each is kept.
  const kept = (f) => { const c = new Map(); return (x) => { if (!c.has(x)) c.set(x, f(x)); return c.get(x); }; };
  const alive = terms.filter(isLive);
  const term = kept((a) => alive.find((k) => k.address === a.terms.at(-1)) ?? (a.end === Infinity ? alive.find((k) => k.name === a.name) : null) ?? null);
  const isNow = (t) => t >= T1 - 1;
  const stateNow = kept((a) => {
    const k = term(a);
    if (!k) return hibernated.some((h) => h.address === a.terms.at(-1)) ? "hibernated" : "ended";
    const s = listed.get(k.address) ?? (typeof k.status === "string" ? k.status : k.status?.state ?? k.report?.state);
    return s === "error" || s === "blocked" ? "blocked" : s === "done" || s === "idle" ? "idle" : "working";
  });
  function state(a, t) {
    if (t < a.start) return null;
    if (isNow(t)) return stateNow(a);
    return t >= a.end ? "ended" : a.spans.some(([x, y]) => x <= t && t < y) ? "working" : "idle";
  }
  const evIndex = (t) => before(EV, t, (e) => e.at);
  // A list as it stood at t: its first entries, up to the first with a later time. Kept until its length changes, with
  // its events, so stepping through time parses nothing again.
  const cuts = new Map();
  function upto(key, list, t) {
    let c = cuts.get(key);
    if (!c) { const all = [...(list ?? [])].sort((a, b) => ms(a.created_at) - ms(b.created_at)); cuts.set(key, c = { all, times: all.map((x) => ms(x.created_at)), events: eventsFor(list ?? []), n: -1, got: null }); }
    const n = before(c.times, t);
    if (c.n !== n) { c.n = n; c.got = knownEvents(c.all.slice(0, n), c.events.slice(0, before(c.events, t, (e) => e.at ?? 0))); }
    return c.got;
  }
  // Each bead's own acts (not its reviewers'), in time order.
  const acts = Object.fromEntries(ids.map((id) => [id, []]));
  for (const e of EV) if (e.task && !e.reviewer) acts[e.task].push(e);
  // A close need not leave a comment, but it still changes the replay between two events.
  const closes = S.beads.map((b) => ms(b.closed_at)).filter(Boolean).sort((a, b) => a - b);
  let cached = null;
  function at(t) {
    const k = evIndex(t), id = isNow(t) ? "now" : `${k}:${before(closes, t)}`;
    if (cached?.id === id) return cached;
    let tasks;
    if (id === "now") tasks = buildTasks({ ...S, terms, listed, hibernated, now });
    else {
      const comments = {}, reviews = {}, past = [];
      const beads = S.beads.map((b) => {
        comments[b.id] = upto(b.id, S.comments[b.id], t);
        reviews[b.id] = (S.reviews[b.id] ?? []).filter((r) => ms(r.created_at) <= t).map((r) => { comments[r.id] = upto(r.id, S.comments[r.id], t); return { ...r, status: r.closed_at && ms(r.closed_at) <= t ? "closed" : "in_progress" }; });
        const own = acts[b.id], seen = before(own, t, (e) => e.at), newest = (...n) => { for (let i = seen - 1; i >= 0; i--) if (n.includes(own[i].name)) return own[i]; return null; }, last = (...n) => newest(...n)?.at ?? 0;
        const md = { ending: b.metadata.ending, batch: b.metadata.batch }, hold = newest("blocked");
        if (hold && hold.at > last("decided", "re-instructed", "settled")) md.blocked_reason = hold.f.reason ?? "blocked";
        return { ...b, status: b.closed_at && ms(b.closed_at) <= t ? "closed" : last("dispatched") ? "in_progress" : "open", metadata: { ...(b.metadata.key ? { key: b.metadata.key } : {}), ...md } };
      });
      for (const a of AG) { const s = state(a, t); if (s && s !== "ended" && a.terms[0]) past.push({ address: a.terms.at(-1), name: a.name, state: "live", status: s }); }
      const st = Object.fromEntries(beads.map((b) => [b.id, b.status])), waits = Object.fromEntries(ids.map((x) => [x, deps[x].map((d) => ({ id: d, type: "blocks", status: st[d] }))]));
      tasks = buildTasks({ epic: S.epic, beads, deps: waits, reviews, comments, terms: past, listed: new Map(past.map((x) => [x.address, x.status])), hibernated: [], now: t });
    }
    cached = { id, k, tasks, by: Object.fromEntries(tasks.map((x) => [x.id, x])), sum: summary(tasks) };
    return cached;
  }
  const worked = (a, t) => a.spans.reduce((n, [x, y]) => n + Math.max(0, Math.min(y, t) - x), 0);
  const seenBy = (id, t) => (agentsOf[id] ?? []).filter((a) => state(a, t));
  const running = (id, t) => (agentsOf[id] ?? []).filter((a) => ["working", "blocked"].includes(state(a, t)));
  const done = kept((id) => EV.findLast((e) => e.task === id && e.name === "merged") ?? EV.findLast((e) => e.task === id && e.name === "settled") ?? null);
  // The bead's own last act ends it. A reviewer that left, or a worker that was replaced, does not.
  const workEnd = kept((id) => { const e = acts[id].findLast((x) => STARTS.includes(x.name) || ["merged", "settled", "reaped"].includes(x.name)); return e && !STARTS.includes(e.name) ? e.at : T1; });
  // The time between agents, from the first one to the bead's end, by who had the bead then.
  const gaps = kept((id) => {
    const out = [], end = done(id)?.at ?? workEnd(id), holds = held(acts[id], end).spans;
    const add = (from, to) => { for (const h of holds) {
      const a = Math.max(from, h.from), b = Math.min(to, h.to), last = out.at(-1);
      if (b <= a || !["orch", "you"].includes(h.holder)) continue;
      if (last?.who === h.holder && last.to === a) last.to = b; else out.push({ who: h.holder, from: a, to: b });
    } };
    let free = Infinity;
    for (const [x, y] of agentsOf[id].flatMap((a) => a.spans).sort((a, b) => a[0] - b[0])) { if (x > free) add(free, Math.min(x, end)); free = Math.max(free === Infinity ? 0 : free, y); }
    if (free < end) add(free, end);
    return out;
  });
  // In the card the trace runs from the bead's first agent to its last act, so a short bead still fills the width.
  const reach = kept((id) => { const a = ax(agentsOf[id][0].start), l = agentsOf[id].flatMap((x) => x.spans.map(([, y]) => Math.min(y, T1))); return [a, Math.max(a + 1e-4, ax(Math.max(workEnd(id), done(id)?.at ?? 0, ...l)))]; });
  // Which beads somebody is on at t, and as what: "you" | "reviewer" | "worker" | "orch".
  const last = (f) => { let at = null, got; return (t) => { if (at !== t) { got = f(t); at = t; } return got; }; };
  const handling = last((t) => { const m = new Map(), s = at(t); for (const id of ids) { if (s.by[id].life.settled) continue; const run = running(id, t), turn = s.by[id]?.turn, v = turn === "you" ? "you" : run.some((a) => a.role === "reviewer") ? "reviewer" : run.length ? "worker" : turn === "orch" ? "orch" : null; if (v) m.set(id, v); } return m; });
  const byOrch = (e) => Boolean(e.task) && e.actor === "orch";
  // What the orchestrator does at t: { on, you, text, at: the bead it stands on }.
  const orchNow = last((t) => {
    const s = at(t), newest = (f) => { for (let i = s.k - 1; i >= 0; i--) if (f(EV[i])) return EV[i]; return null; }, e = newest(byOrch), h = handling(t), n = AG.filter((a) => state(a, t) === "working").length;
    const mine = s.tasks.find((x) => x.turn === "orch"), you = s.tasks.find((x) => x.turn === "you");
    if (!live && isNow(t)) return { text: "Ended", at: null };
    if (e && t - e.at < 5 * MIN) return { on: true, text: `${orchWord(e)} ${key[e.task]}`, at: e.task };
    const last = newest((x) => byOrch(x) && h.has(x.task))?.task ?? e?.task ?? null;
    return mine ? { on: true, text: `Handling ${key[mine.id]}`, at: mine.id } : you && !n ? { you: true, text: "Waiting on you", at: you.id }
      : n ? { text: `Waiting on ${n} agent${n > 1 ? "s" : ""}`, at: last } : { text: "Idle", at: last };
  });
  return { epic: S.epic, mode: S.mode, live, bead: B, ids, key, deps, outs, edges, cols, depth, order, lanes: branchLanes(order, edges), events: EV, agents: AG, agentsOf,
    agent: (id) => found.get(id) ?? null, T0, T1, U, ax, un, at, state, term, worked, seenBy, running, done, workEnd, gaps, reach, handling, orchNow, evIndex, isNow };
}

// ----- words -------------------------------------------------------------------------------------------------------
export const prN = (u) => /pull\/(\d+)/.exec(u ?? "")?.[1] ?? null;
export const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
export const evWord = (e) => (e.name === "report" ? (e.reviewer ? "Review reported" : e.f.kind === "done" ? "Reported done" : reportWord(e.f.kind))
  : e.name === "rebound" ? `Moved to ${e.f.terminal ?? "a new terminal"}` : e.name === "dispatched" && e.reviewer ? "Review started" : eventWord(e.name));
export const orchWord = (e) => (e.name === "blocked" ? "Asked you:" : evWord(e)).replace(/^Moved to .*/, "Moved");
export const evFact = (e) => e.f.a ?? (e.name === "queued" ? (e.f.needs ? `needs ${e.f.needs}` : "") : e.name === "blocked" ? (e.f.reason === "needs-user" ? "Waiting on your answer" : e.f.reason ?? "")
  : prN(e.f.pr) ? `PR #${prN(e.f.pr)}` : e.f.detail ?? (e.f.head ?? "").slice(0, 7));
export const evTone = (e) => (e.name === "blocked" ? "you" : e.name === "handed-off" || (e.name === "settled" && e.f.result !== "succeeded") ? "closed" : ["merged", "settled"].includes(e.name) ? "done" : e.reviewer ? "reviewer" : e.name === "report" ? "worker" : "orch");
// "Worker"; a reviewer by its aspect ("Contracts review", from r-abc-12-contracts), else "Reviewer", "Reviewer 2".
export function shortName(a) {
  if (a.role === "worker") return "Worker";
  const tail = a.name.replace(/^r-(?:(?:claude|codex|grok|agy|pi|copilot|gemini|opencode)-)?/, "").replace(/^[a-z0-9]+-\d+-?/, "");
  return /^[a-z]+(-\d+)?$/.test(tail) ? `${tail[0].toUpperCase()}${tail.slice(1).replace("-", " ")} review` : `Reviewer${/^\d+$/.test(tail) ? ` ${tail}` : ""}`;
}
export function verdict(a, t) {
  const b = a.events.findLast((e) => e.name === "report" && e.at <= t)?.body, v = /(?:verdict\W+|\): )(request_changes|approved?)\b/i.exec(b ?? "")?.[1];
  return v ? (/^r/i.test(v) ? "Changes requested" : "Approved") : "";
}
// What an agent's line says at t: its own words while it runs now (`say`), its verdict once it ended, else its last act.
export function agentLine(m, a, t, say = "") {
  const st = m.state(a, t);
  if (say && m.isNow(t) && st !== "ended") return say;
  if (st === "ended") { const w = ago(a.end === Infinity ? m.T1 : a.end, t); return verdict(a, t) || (a.end === Infinity ? "Ended" : m.live && m.isNow(t) ? `Ended ${w}${w === "just now" ? "" : " ago"}` : `Ended ${hm(a.end)}`); }
  const last = a.events.findLast((e) => e.at <= t && !HIDDEN.includes(e.name));
  return st === "working" || !last ? agentWord(st) : evWord(last);
}
// Agents of a list as one mark per harness and role with a count, running if any of them runs.
export function marks(m, list, t) {
  const g = new Map();
  for (const a of list) { const st = m.state(a, t); if (!st) continue; const k = a.role + a.harness; (g.get(k) ?? g.set(k, { role: a.role, harness: a.harness, states: [] }).get(k)).states.push(st); }
  return [...g.values()].map(({ role, harness, states }) => ({ role, harness, n: states.length, state: ["working", "blocked", "idle", "hibernated", "ended"].find((x) => states.includes(x)) }));
}
// The start of a bead's description as one plain line. Paragraphs that only point at the ticket are skipped.
export const gist = (bead, max = 260) => {
  const s = String(bead?.description ?? "").split(/\n\s*\n/).filter((p) => !/^(Linear:|Deliver [A-Z0-9]+-\d+)/.test(p.trim())).join("\n\n")
    .replace(/^Implement Linear \S+ \([^)]*\)[:.,]?\s*/, "").replace(/^#+ .*$/gm, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/^Linear \S+ \(https?:[^)]*\)[:.,]?\s*/, "").replace(/\s*\(?https?:\S+/g, "").replace(/[`*]/g, "").replace(/\s+/g, " ").trim();
  return s && s[0].toUpperCase() + s.slice(1, max);
};
const TWO = (n) => String(n).padStart(2, "0"), MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const hm = (t) => { const d = new Date(t); return `${TWO(d.getHours())}:${TWO(d.getMinutes())}`; };
export const day = (t) => { const d = new Date(t); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
export const dayName = (t, now) => { const n = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5); return n === 0 ? "Today" : n === 1 ? "Yesterday" : day(t); };

// ----- the session list --------------------------------------------------------------------------------------------
export const repoOf = (p) => /\/worktrees\/([^/]+)/.exec(p ?? "")?.[1] ?? /([^/]+)\/?$/.exec(p ?? "")?.[1] ?? "";
const isReview = (b) => Boolean(b.metadata.review_task || b.metadata.scoped_epic) || /^r-/.test(b.assignee ?? "") || /^review\b/i.test(b.title ?? "");
const SHOW = 3;
const put = (map, k, v) => { const l = map.get(k); if (l) l.push(v); else map.set(k, [v]); };

export function listSessions({ rows, acts = {}, terms = [], listed = new Map(), now }) {
  const kids = new Map(), alive = new Map(terms.filter(isLive).map((k) => [k.address, k])), byId = new Map(rows.map((b) => [b.id, b])), reviewed = new Map();
  for (const b of rows) {
    if (b.parent) put(kids, b.parent, b);
    if (isReview(b)) { const task = byId.has(b.metadata.review_task) ? b.metadata.review_task : b.parent; if (task) put(reviewed, task, b); }
  }
  // A reviewer kept for later rounds is dispatched once; its later beads only name it.
  const byName = new Map(rows.filter((b) => b.assignee && harnessOf(acts[b.id]?.harness)).map((b) => [b.assignee, harnessOf(acts[b.id].harness)]));
  // A closed epic without beads was a one-off (a review, a dropped plan): nothing to see in it.
  return rows.filter((e) => e.issue_type === "epic" && e.metadata.session && (e.status !== "closed" || (kids.get(e.id) ?? []).some((b) => !isReview(b)))).map((e) => {
    const direct = (kids.get(e.id) ?? []).filter((b) => !isReview(b));
    const list = [...direct, ...direct.filter(isBatch).flatMap((b) => kids.get(b.id) ?? []).filter((b) => !isReview(b))];
    const orch = e.metadata.session, live = e.status !== "closed" && alive.has(hostOf(terms, orch));
    const beads = list.map((b) => {
      const text = acts[b.id]?.lastTaskEvent, life = lifecycle(b, text ? eventsFor([{ text }]) : []);
      const state = life.settled ? (life.result === "succeeded" ? "ok" : "closed") : b.started_at || b.status === "in_progress" || b.status === "blocked" ? "run" : "no";
      return { id: b.id, key: taskKey(b), title: b.title ?? b.id, at: ms(b.created_at), from: ms(b.started_at) || null, to: life.settled ? ms(b.closed_at) || ms(b.updated_at) : null,
        hold: !life.settled && life.hold === "needs-user", state, life };
    });
    const from = ms(e.created_at), ids = [e.id, ...list.flatMap((b) => [b.id, ...(reviewed.get(b.id) ?? []).map((r) => r.id)])];
    const to = live ? now : Math.max(from + MIN, ...ids.map((id) => acts[id]?.last ?? 0), ...beads.map((b) => b.to ?? 0));
    const kinds = new Map(), count = (role, h) => { const k = `${role}|${h}`; kinds.set(k, (kinds.get(k) ?? 0) + 1); };
    for (const b of list) { if (acts[b.id]?.harness || /^w-/.test(b.assignee ?? "")) count("worker", harnessOf(acts[b.id]?.harness) ?? harnessOf(b.metadata.agent_harness)); for (const r of reviewed.get(b.id) ?? []) count("reviewer", harnessOf(acts[r.id]?.harness) ?? byName.get(r.assignee) ?? null); }
    const { done, counted, total, progress } = summary(beads);
    const showProgress = total > counted && Boolean(progress), limit = showProgress ? SHOW - 1 : SHOW;
    const n = beads.length, left = counted - done, hold = live ? beads.filter((b) => b.hold).length : 0;
    const run = live ? terms.filter((k) => isLive(k) && k.labels?.orch === orch && (listed.get(k.address) ?? k.status?.state ?? k.status) === "working").length : 0;
    const st = hold ? ["left", "Waiting for you", `${plural(hold, "bead")} waiting for your answer`] : live ? ["live", run ? `${plural(run, "agent")} working` : "Live", run ? `${plural(run, "agent")} working` : "The orchestrator is live"]
      : !n ? ["left", "No beads", "Ended before it had beads"] : left ? ["left", `${plural(left, "bead")} left open`, `Ended with ${plural(left, "bead")} open`]
        : done && done === counted ? ["done", "Done", e.status === "closed" ? "All counted beads done" : "All counted beads done, epic still open"] : ["closed", "Closed", "All beads closed"];
    // The open row says what the session is about: an epic has no description, so its bead titles say it, the ones
    // being worked on first, then in the order they began.
    const told = [...beads].sort((a, b) => (live ? (b.state === "run") - (a.state === "run") : 0) || (a.from ?? Infinity) - (b.from ?? Infinity) || a.at - b.at), top = told.length === limit + 1 ? told : told.slice(0, limit);
    return { id: e.id, title: (e.title ?? e.id).replace(/^orch:\s*/i, ""), orch, live, epic: e, repo: repoOf(e.metadata.repo), from, to, beads, done, counted, progress, hold,
      kinds: [...kinds].map(([k, c]) => ({ role: k.split("|")[0], harness: harnessOf(k.split("|")[1]), n: c })).sort((a, b) => (a.role === b.role ? b.n - a.n : a.role === "worker" ? -1 : 1)),
      state: { tone: st[0], text: st[1], say: st[2] }, about: { progress: showProgress, lines: top.map((b) => ({ text: b.title, state: live || b.state === "closed" ? b.state : "" })), more: told.length - top.length } };
  }).sort((a, b) => b.from - a.from);
}
export const length = (s) => took(s.from, s.to);

// ----- where things go ---------------------------------------------------------------------------------------------
export const TOP = 12, SLOT = 34, AXIS = 32, PREVIEW = 372;

// The map: a column per dependency depth. Active beads are taller. Boxes are centers and sizes.
export function mapLayout(m, W, H, act, focus) {
  const out = new Map(), left = 14, mid = (TOP + H) / 2, p = (W - left - 14) / Math.max(1, m.cols.length), w = Math.min(168, p - 16);
  m.cols.forEach((c, i) => c.forEach((id, j) => {
    const pitch = Math.min((H - TOP - 16) / c.length, 150), nudge = m.cols.length === 1 ? 0 : c.length < 3 ? (i % 2 ? 46 : -46) : 0;
    out.set(id, { x: left + p * (i + 0.5), y: mid + (j - (c.length - 1) / 2) * pitch + nudge, w, h: act.has(id) && !(focus && c.length > 4) ? Math.min(98, pitch - 6) : Math.min(54, pitch - 4) });
  }));
  return out;
}
// The timeline: one lane per bead, in the order work began, under a lane for the orchestrator.
export function laneLayout(m, W, H) {
  const lh = clamp((H - AXIS - 6) / (m.order.length + 1), 20, 44);
  return { lh, boxes: new Map(m.order.map((id, i) => [id, { x: W / 2, y: AXIS + lh * (i + 1.5), w: W, h: lh }])) };
}
// Where a bead's card starts from when its row in the list opens: its place on the map, scaled to the row's box.
export function miniLayout(m, box) {
  const out = new Map(), n = m.cols.length, w = Math.max(10, (Math.min(9, 62 / n) / 100) * box.w);
  m.cols.forEach((c, i) => c.forEach((id, j) => out.set(id, { x: box.x + ((i + 0.5) / n) * box.w, y: box.y + clamp(0.5 + (j - (c.length - 1) / 2) * Math.min(0.94 / c.length, 0.24), 0.04, 0.96) * box.h, w, h: 10 })));
  return out;
}
// Bars [left, top, width, height] with those that overlap on one level joined: in one shape, two overlapping bars
// would cut each other out.
export function merged(list) {
  const out = [];
  for (const [x, y, w, h] of [...list].sort((a, b) => a[0] - b[0])) {
    const o = out.at(-1);
    if (o && o[1] === y && o[3] === h && x <= o[0] + o[2]) o[2] = Math.max(o[2], x + w - o[0]); else out.push([x, y, w, h]);
  }
  return out;
}
// Neighbours part around the focus: overlapping boxes push each other apart, the focus itself only stays inside the
// stage. `dock`: the bead under the orchestrator's label, whose box holds the label too.
export function part(boxes, { W, H, focus = null, size = null, dock = null }) {
  const m = new Map([...boxes].map(([id, b]) => [id, { ...b }])), p = focus && m.get(focus), slot = m.get(dock);
  let sw = 0;
  if (p && size) { Object.assign(p, size); for (const [id, b] of m) if (id !== focus) { const k = clamp(1 - Math.hypot(b.x - p.x, b.y - p.y) / 260, 0, 1); if (k > 0.25) b.w += 26 * k; } }
  // The width to give back is the opened one when the bead with the orchestrator's label is also the opened one.
  if (slot) { sw = slot.w; slot.w = Math.max(slot.w, 120); slot.h += SLOT; slot.y -= SLOT / 2; }
  const L = [...m].map(([id, b]) => ({ b, fix: id === focus }));
  if (p) {
    p.x = clamp(p.x, p.w / 2 + 8, Math.max(p.w / 2 + 8, W - p.w / 2 - 8)); p.y = clamp(p.y, p.h / 2 + TOP, Math.max(p.h / 2 + TOP, H - p.h / 2 - 8));
    // The focused card steps aside for the labelled bead when that bead has no room left to move.
    if (slot && focus !== dock) { const need = (p.w + slot.w) / 2 + 10, left = slot.x < p.x; if (left && slot.x - slot.w / 2 < 60) p.x = Math.max(p.x, slot.x + need); if (!left && slot.x + slot.w / 2 > W - 60) p.x = Math.min(p.x, slot.x - need); }
  }
  for (let it = 0; it < 80; it++) {
    let moved = false;
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const a = L[i], b = L[j], gap = 10, dx = b.b.x - a.b.x, dy = b.b.y - a.b.y, ox = (a.b.w + b.b.w) / 2 + gap - Math.abs(dx), oy = (a.b.h + b.b.h) / 2 + gap - Math.abs(dy);
      if (ox <= 0.01 || oy <= 0.01) continue;
      moved = true;
      const X = ox < oy, s = (X ? dx : dy) < 0 ? -1 : 1, v = X ? ox : oy, ka = a.fix ? 0 : b.fix ? 1 : 0.5;
      a.b[X ? "x" : "y"] -= s * v * ka; b.b[X ? "x" : "y"] += s * v * (1 - ka);
      for (const e of [a, b]) if (!e.fix) { e.b.x = clamp(e.b.x, e.b.w / 2 + 4, W - e.b.w / 2 - 4); e.b.y = clamp(e.b.y, e.b.h / 2 + TOP, H - e.b.h / 2 - 4); }
    }
    if (!moved) break;
  }
  if (slot) { slot.w = sw; slot.h -= SLOT; slot.y += SLOT / 2; }
  return m;
}
// Top down: the orchestrator, then the worker, then one level for each review round. Everyone hangs off the
// orchestrator's trunk. -> { h, cx, hub, chips: [{ a, x, y, w, h, bus }], rounds: [{ text, y }] }, chips by center.
export function treeLayout(list, w, h, big) {
  const lv = (a) => (a.role === "worker" ? 0 : a.round), keys = [...new Set(list.map(lv))].sort((a, b) => a - b), rows = keys.map((k) => list.filter((a) => lv(a) === k));
  const ch = big ? 54 : 32, hub = 30, pad = 18, left = keys.some((k) => k) ? 70 : 12, avail = w - left - 12, cx = left + avail / 2, gap = big ? 28 : w < 340 ? 10 : 16;
  const step = clamp((h - pad * 2 - hub) / Math.max(1, rows.length), ch + 26, ch + 38), chips = [], rounds = [];
  rows.forEach((row, i) => {
    const cw = Math.min(big ? 224 : 132, (avail - gap * (row.length - 1)) / row.length), y = pad + hub + step * (i + 1) - ch / 2;
    if (keys[i]) rounds.push({ text: `Round ${keys[i]}`, y });
    row.forEach((a, j) => chips.push({ a, x: cx + (j - (row.length - 1) / 2) * (cw + gap), y, w: cw, h: ch, bus: y - ch / 2 - 13 }));
  });
  return { h: pad * 2 + hub + step * rows.length, cx, hub: { y: pad, h: hub }, chips, rounds };
}
