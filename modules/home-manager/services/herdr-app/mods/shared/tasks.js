// Tasks of an orchestrator session: beads, their events and the terminals behind them, assembled into rows with a
// lifecycle stop and whose turn it is. Pure: imports events.js only, so node tests load it.
//
// Inputs (plain data, as bd.js loadSession returns it)
//   Bead     { id, title?, status?, assignee?, external_ref?, metadata? }
//   Comment  { text, created_at?, author? }
//   Term     a terminals() entry: { address, name?, state?, status?, ... }
//   Hibernated row   an entry of shared "panda-focus.hibernated": { address?, name, line?, ... }
//
// API
//   sourceLabel(source)          A session source for a header: "ABC-12" from an issue URL, "Linear project", a URL's
//                                host, else the text as given.
//   taskKey(bead)                "ABC-12": the ticket key in external_ref (`.../issue/ABC-12/...` or
//                                `.../browse/ABC-12`, else any `/ABC-12` path segment), else metadata.key
//                                upper-cased, else the bead id.
//   lifecycle(bead, events, reviews)
//                                -> { stop, round, report, pr, head, ready, merged, settled, result, hold, holdQuestion }
//                                stop: 0 queued, 1 started (assigned, instructed or reported), 2 review
//                                  (metadata review_round > 0 or a review bead), 3 PR (the newest pr= of a report or
//                                  ready event, else metadata pr_url), 4 ready (a ready event newer than the latest
//                                  instruction and report), 5 merged (merged_sha or a current merge event), 6 settled
//                                  (closed in Beads).
//                                round: number; report: current report kind or null; pr, head: string | null; ready, merged, settled, batch: boolean;
//                                result: succeeded, canceled, replaced, handed-off, abandoned or closed | null;
//                                hold: metadata blocked_reason (or "blocked" for a blocked bead) | null;
//                                holdQuestion: what the newest `blocked reason=needs-user` event by the
//                                  orchestrator (an `o-` author) asks (events.js
//                                  questionOf, whole) | null; holdQuestionId: that comment's id | null.
//   buildTasks({ epic, beads, deps, reviews, comments, terms, listed, hibernated, now })
//                                -> task rows, in `beads` order:
//                                { id, key, title, reason, url, status, life, worker, reviewers, waitsOn, blocks, slotWait,
//                                  turn, events, since }
//                                  epic       the epic bead (skipped if it is among `beads`)
//                                  beads      Bead[] the epic's tasks
//                                  deps       { [beadId]: [{ id, type?, status? }] } what each bead depends on; only
//                                             type "blocks" (or none) counts
//                                  reviews    { [taskId]: Bead[] } review beads of a task
//                                  comments   { [beadId]: Comment[] } for tasks and review beads
//                                  terms      terminals()
//                                  listed     Map address -> status of agents() (its word wins over the terminal's)
//                                  hibernated rows of "panda-focus.hibernated"
//                                  now        epoch ms (unused by the assembly; kept for callers' symmetry)
//                                url: http(s) external_ref | null; events: eventsOf(comments), oldest first;
//                                since: time of the newest event | null (when the current turn began);
//                                worker: Worker | null; reviewers: [{ bead, round, open, worker: Worker | null,
//                                  events }] by round: the review bead's `round N` title, else its review_round
//                                  metadata, else its place; an open round's worker may be found by name, a closed
//                                  one's only by the terminal its own events name (the skill reuses r-<stem> names).
//                                Worker = { name, address | null, status, term | null, hibernated | null }
//                                  status: the agents() word, else the terminal's (error -> "blocked"), else
//                                  "hibernated" / "ended" / "failed" (a finished terminal);
//                                met: satisfies a blocks edge; waitsOn: [{ id, key, status }] unresolved prerequisites
//                                  (for a closed batch, the children or replacement endpoints holding it);
//                                blocks: [{ id, key }] tasks that wait on this one; slotWait: boolean;
//                                turn: turnOf(task).
//   eventsFor(comments)          eventsOf(comments), parsed once per list object; knownEvents(comments, events) stores the
//                                answer for a list whose events the caller already has, and returns the list.
//   turnOf(task)                 "done" (settled) | "you" (hold needs-user) | "orch" (any other hold) | "worker"
//                                (worker working) | "reviewer" (active review) | "orch" (blocked prompt, interrupted agent or merge) | "waiting"
//                                (waitsOn) | "slot" (slotWait)
//                                | "queued" (not dispatched) | "orch" (newest report newer than the newest
//                                dispatched or re-instructed) | "worker".
//   summary(tasks)               { total, counted, done, ready, merged, inPr, you, waiting, working, text }:
//                                batch targets count instead of the batch. Only successful settlements are done;
//                                counted includes them and open tasks, total includes other endings too;
//                                ready = a PR ready (ready event newer than instructions and reports) and not merged; merged = tasks
//                                merged, inPr = PR open and not merged, you/waiting = tasks whose turn is that, working = a live worker or reviewer working.
//                                text, what needs you first, then what moves, then progress: "your turn on ABC-12"
//                                (or "on N tasks"), "N working", "N PR ready", "D/T done"; "all done" when
//                                every counted task is done, followed by the counts of other endings.

import { eventsOf, questionOf } from "./events.js";

const KEYED = /(?:issue|browse)\/([A-Za-z][A-Za-z0-9]*-\d+)(?=[/?#]|$)/;
const ANY_KEY = /\/([A-Za-z][A-Za-z0-9]*-\d+)(?=[/?#]|$)/;

// A session's source as a header says it: the ticket key of an issue URL (ABC-12), "Linear project" for a Linear
// project URL, the host of any other URL, else the text as given (a bead id, a key, "").
export function sourceLabel(source) {
  const s = String(source ?? "").trim();
  if (!/^https?:\/\//.test(s)) return s;
  const m = KEYED.exec(s) ?? ANY_KEY.exec(s);
  if (m) return m[1].toUpperCase();
  if (/linear\.app\/[^/]+\/project\//.test(s)) return "Linear project";
  try {
    return new URL(s).host;
  } catch {
    return s;
  }
}

export function taskKey(bead) {
  const ref = bead?.external_ref ?? "";
  const m = KEYED.exec(ref) ?? ANY_KEY.exec(ref);
  if (m) return m[1].toUpperCase();
  const key = bead?.metadata?.key;
  return key ? String(key).toUpperCase() : (bead?.id ?? "");
}

const lastIndex = (events, test) => {
  for (let i = events.length - 1; i >= 0; i--) if (test(events[i])) return i;
  return -1;
};
const named = (...names) => (e) => names.includes(e.name);

export const isBatch = (bead) => String(bead.metadata?.batch) === "true";
const neutralEnding = (ending) => ending === "canceled" || ending === "replaced";

export function lifecycle(bead, events, reviews = []) {
  const md = bead?.metadata ?? {};
  const round = Number(md.review_round) || 0;
  // The newest event naming a PR wins: a replacement PR is reported after the old one was mirrored to pr_url.
  const withPr = lastIndex(events, (e) => (e.name === "report" || e.name === "ready") && Boolean(e.fields.pr));
  const pr = (withPr >= 0 ? events[withPr].fields.pr : null) || md.pr_url;
  const withHead = lastIndex(events, (e) => (e.name === "report" || e.name === "ready") && Boolean(e.fields.head));
  const readyAt = lastIndex(events, named("ready"));
  // Ownership can change without new work. Preserve the worker's evidence across a takeover.
  const instruction = lastIndex(events, named("dispatched", "re-instructed"));
  const assignment = Math.max(instruction, lastIndex(events, named("handed-off", "adopted")));
  const reportAt = lastIndex(events, named("report"));
  const ready = readyAt > Math.max(instruction, reportAt);
  const mergeAt = lastIndex(events, named("merged"));
  const merged = mergeAt >= 0 ? mergeAt > instruction : Boolean(md.merged_sha);
  const settled = bead?.status === "closed";
  let result = null;
  if (settled) {
    const last = events.findLast(named("settled", "handed-off", "adopted", "dispatched", "re-instructed"));
    const outcome = last?.name === "settled" ? last.fields.result : null;
    if (neutralEnding(md.ending)) result = md.ending;
    else if (last?.name === "handed-off") result = "handed-off";
    else result = outcome === "succeeded" || outcome === "abandoned" ? outcome : "closed";
  }
  let stop = 0;
  if (assignment >= 0 || reportAt >= 0) stop = 1;
  if (round > 0 || reviews.length > 0) stop = 2;
  if (pr) stop = 3;
  if (ready) stop = 4;
  if (merged) stop = 5;
  if (settled) stop = 6;
  // Only the orchestrator asks the person: a needs-user comment by anyone else is not the question.
  const asked = events[lastIndex(events, (e) => e.name === "blocked" && e.fields.reason === "needs-user" && e.actor === "orch")];
  return {
    stop,
    round,
    report: reportAt > Math.max(instruction, readyAt) ? events[reportAt].fields.kind : null,
    pr: pr || null,
    head: withHead >= 0 ? events[withHead].fields.head : null,
    ready,
    merged,
    settled,
    batch: isBatch(bead),
    result,
    hold: md.blocked_reason || (bead?.status === "blocked" ? "blocked" : null),
    holdQuestion: asked ? questionOf(asked) || null : null,
    holdQuestionId: asked?.id ?? null,
  };
}

const isLive = (t) => (t.state ?? "live") === "live";

// A terminal's word: the agents() one, else the core's (error needs the person); finished: failed or ended.
function termStatus(t, listed) {
  if (!isLive(t)) return t.exit_code ? "failed" : "ended";
  const own = listed?.get?.(t.address);
  if (own) return own === "error" ? "blocked" : own;
  const s = typeof t.status === "string" ? t.status : t.status?.state ?? t.report?.state;
  return s === "error" ? "blocked" : s || "unknown";
}

// `byName`: a name may find the terminal (a reused reviewer name must not, for a closed round).
function workerOf(name, address, { terms, listed, hibernated }, byName = true) {
  const live = terms.filter(isLive);
  const term = (address && live.find((t) => t.address === address)) || (byName && name && live.find((t) => t.name === name)) || null;
  if (term) return { name: name || term.name, address: term.address, status: termStatus(term, listed), term, hibernated: null };
  const hib = (hibernated ?? []).find((h) => (byName && h.name === name) || (address && h.address === address)) ?? null;
  if (hib) return { name: hib.name, address: hib.address ?? null, status: "hibernated", term: null, hibernated: hib };
  const dead = terms.find((t) => (address && t.address === address) || (byName && name && t.name === name));
  if (dead) return { name: name || dead.name, address: dead.address, status: termStatus(dead, listed), term: dead, hibernated: null };
  return null;
}

const isReview = (b) => /^r-/.test(b.assignee ?? "") || /^review\b/i.test(b.title ?? "");

// A review bead's round: "Review <task> round 2" (the skill's title), else its review_round metadata, else null.
const roundOf = (b) => Number(/\bround (\d+)\b/i.exec(b.title ?? "")?.[1] ?? b.metadata?.review_round) || null;

// Parsed events per comments list, so a render that rebuilds the rows doesn't parse them again. A caller that already has
// a list's events (eventsOf's answer) says so with knownEvents.
const parsed = new WeakMap();
export const knownEvents = (list, events) => { parsed.set(list, events); return list; };
export const eventsFor = (list) => {
  if (!Array.isArray(list)) return eventsOf(list);
  if (!parsed.has(list)) parsed.set(list, eventsOf(list));
  return parsed.get(list);
};

export function buildTasks({ epic, beads, deps = {}, reviews = {}, comments = {}, terms = [], listed, hibernated = [], now }) {
  const ctx = { terms, listed, hibernated };
  const taskBeads = beads.filter((b) => b.id !== epic?.id);
  const byId = new Map(taskBeads.map((b) => [b.id, b]));
  const keyOf = (id) => (byId.has(id) ? taskKey(byId.get(id)) : id);
  const prereqs = (id) => (deps[id] ?? []).filter((d) => !d.type || d.type === "blocks");
  // A direct cancellation or replacement breaks its edge. A batch keeps the edge and follows replacements instead.
  const holds = new Map();
  for (const b of taskBeads) {
    if (b.status !== "closed" || neutralEnding(b.metadata?.ending)) holds.set(b.id, [b.id]);
    else if (isBatch(b)) {
      const pending = new Set(taskBeads.filter((c) => c.parent === b.id).map((c) => c.id)), blocked = [];
      // Set iteration visits newly added links once, even for shared endpoints or cycles.
      for (const id of pending) {
        const child = byId.get(id);
        if (child?.status !== "closed" || child.metadata?.ending === "canceled") blocked.push(id);
        else if (child.metadata?.ending === "replaced") for (const next of child.supersedes ?? []) pending.add(next);
      }
      if (blocked.length) holds.set(b.id, blocked);
    }
  }
  const tasks = taskBeads.map((bead) => {
    const events = eventsFor(comments[bead.id]);
    const time = (b) => Date.parse(b.created_at ?? "") || 0;
    const revBeads = (reviews[bead.id] ?? []).filter(isReview)
      .map((b, i) => ({ b, round: roundOf(b) ?? i + 1 }))
      .sort((x, y) => x.round - y.round || time(x.b) - time(y.b));
    const life = lifecycle(bead, events, revBeads);
    const dispatch = events[lastIndex(events, (e) => e.name === "dispatched" && /^w-/.test(e.fields.agent ?? ""))];
    const worker = (dispatch && workerOf(dispatch.fields.agent, dispatch.fields.terminal, ctx))
      || (bead.assignee && workerOf(bead.assignee, null, ctx))
      || null;
    const reviewers = revBeads.map(({ b: rb, round }) => {
      const revEvents = eventsFor(comments[rb.id]);
      const sent = revEvents[lastIndex(revEvents, (e) => (e.name === "dispatched" || e.name === "re-instructed") && Boolean(e.fields.terminal))]
        ?? revEvents[lastIndex(revEvents, named("dispatched", "re-instructed"))];
      const open = rb.status !== "closed";
      const worker = workerOf(rb.assignee || sent?.fields.agent, sent?.fields.terminal, ctx, open);
      return { bead: rb, round, open, worker, events: revEvents };
    });
    const waiting = new Map();
    for (const dep of prereqs(bead.id)) {
      if (!byId.has(dep.id) && dep.status !== "closed") waiting.set(dep.id, dep.status);
      for (const id of holds.get(dep.id) ?? []) waiting.set(id, byId.get(id)?.status);
    }
    const waitsOn = [...waiting].map(([id, status]) => ({ id, key: keyOf(id), status }));
    const lastDispatch = lastIndex(events, named("dispatched", "handed-off", "adopted"));
    const slotWait = lastIndex(events, (e) => e.name === "queued" && e.fields.needs === "slot") > lastDispatch;
    const newest = events.at(-1);
    const replacements = life.result === "replaced" ? (bead.supersedes ?? []).map((id) => byId.get(id)?.title || id) : [];
    const task = {
      id: bead.id,
      key: taskKey(bead),
      title: bead.title ?? "",
      reason: replacements.length ? `Replaced by: ${replacements.join(", ")}` : neutralEnding(life.result) ? bead.close_reason : null,
      url: /^https?:\/\//.test(bead.external_ref ?? "") ? bead.external_ref : null,
      status: bead.status ?? "",
      life,
      worker,
      reviewers,
      met: !holds.has(bead.id),
      waitsOn,
      blocks: [],
      slotWait,
      turn: "queued",
      events,
      since: newest?.at ?? null,
    };
    task.turn = turnOf(task);
    return task;
  });
  const row = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) for (const d of prereqs(t.id)) row.get(d.id)?.blocks.push({ id: t.id, key: t.key });
  return tasks;
}

// Only open rounds can own the task. Attention takes priority over parallel work.
export function currentReview(reviewers = []) {
  const active = reviewers.filter((r) => r.open);
  return active.findLast((r) => ["blocked", "failed"].includes(r.worker?.status))
    ?? active.findLast((r) => r.worker?.status === "working");
}

export function turnOf(task) {
  const { life, worker } = task;
  if (life.settled) return "done";
  if (life.hold === "needs-user") return "you";
  if (life.hold) return "orch";
  if (worker?.status === "blocked") return "orch";
  const review = currentReview(task.reviewers);
  if (review) return review.worker.status === "working" ? "reviewer" : "orch";
  if (worker?.status === "working") return "worker";
  if (life.merged) return "orch";
  if (task.waitsOn.length) return "waiting";
  if (task.slotWait) return "slot";
  if (life.stop === 0) return "queued";
  return life.report || life.ready || ["failed", "ended", "hibernated"].includes(worker?.status) ? "orch" : "worker";
}

export function summary(rows) {
  // A batch groups its targets; it isn't another unit of work.
  const tasks = rows.filter((t) => !t.life.batch);
  const count = (test) => tasks.filter(test).length;
  const total = tasks.length;
  const settled = (t, ...results) => t.life.settled && results.includes(t.life.result);
  const canceled = count((t) => settled(t, "canceled"));
  const replaced = count((t) => settled(t, "replaced"));
  const handed = count((t) => settled(t, "handed-off"));
  const closed = count((t) => settled(t, "closed"));
  const counted = count((t) => !t.life.settled || t.life.result === "succeeded");
  const done = count((t) => settled(t, "succeeded"));
  const ready = count((t) => t.life.ready && Boolean(t.life.pr) && !t.life.merged && !t.life.settled);
  const merged = count((t) => t.life.merged);
  const inPr = count((t) => t.life.pr && !t.life.merged && !t.life.settled);
  const you = count((t) => t.turn === "you");
  const waiting = count((t) => t.turn === "waiting");
  const working = count((t) => t.turn === "reviewer" || (t.turn === "worker" && t.worker?.status === "working"));
  const asking = tasks.filter((t) => t.turn === "you");
  const parts = [];
  if (you) parts.push(`your turn on ${you === 1 ? asking[0].key : `${you} tasks`}`);
  if (working) parts.push(`${working} working`);
  if (ready) parts.push(`${ready} ${ready === 1 ? "PR" : "PRs"} ready`);
  const activity = done === counted ? "" : parts.join(" · ");
  const progress = [!counted ? "" : done === counted ? "all done" : `${done}/${counted} done`,
    canceled && `${canceled} canceled`, replaced && `${replaced} replaced`, handed && `${handed} handed off`, closed && `${closed} closed`].filter(Boolean).join(" · ");
  const text = [activity, progress].filter(Boolean).join(" · ");
  return { total, counted, done, ready, merged, inPr, you, waiting, working, activity, progress, text };
}
