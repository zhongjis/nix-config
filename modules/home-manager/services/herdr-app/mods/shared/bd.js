// Beads for the agent surfaces, read-only except closeEpic. The app's own environment can hold a stale BEADS_DIR,
// so bd runs with the login shell's (beadsDir()). The only shared module that talks to herdr (exec, hc).
//
// An orchestrator's session is its newest open epic (by created_at, then id): the rail, the panel, next-needs and
// fleet.open all read that one. Older open epics show only in Fleet view.
//
// API (all async; bd failures reject with BeadsError, exec's own errors pass through)
//   BeadsError                       Error subclass; message is bd's first non-warning stderr line.
//   beadsDir()                       The login shell's BEADS_DIR ("" when it sets none), asked once.
//   bdJson(dir, args)                `bd <args> --json` as a list (an object becomes [object], null []). `dir` "" runs
//                                    bd with the app's env.
//   bdConfig(dir, key)               `bd config get <key>`'s value, "" when unset.
//   statusMs(address)                `hc get <address> --json`'s status_ms (number | null): the fetch for Clock.
//   newestEpic(epics)                The session epic of a list of open epics: newest created_at, then highest id.
//   loadEpic(epic, dir, rows?, again?)  -> Session: one epic. Given loadFleet's `rows`, the reviews of every task (its
//                                    whole history); without them, those of the tasks still open. `again`: see Again.
//   loadSession(orch, dir, again?, full?)  -> { session: Session | null, extra }: orchestrator terminal `orch`'s newest
//                                    open epic; extra: how many older open epics it has. Its closed tasks come short
//                                    (Session.short), except the ids in `full`.
//   loadTask(dir, id)                -> { comments, deps }: one bead's whole history, for a short task that is opened.
//   loadSummaries(orchs, dir, again?)  -> Map<orch, { session, extra }> for every asked orch (session null without an
//                                    open epic): the same read as loadSession, so the rail and the panel agree. One
//                                    epic list for all of them; an orch whose read failed is left out of the Map.
//   fleetMark(dir)                   A mark of everything in the database: the same mark means nothing changed. null when
//                                    bd can't say (no `bd sql`).
//   loadFleet(dir, again?)           -> { rows: Bead[], acts }: every bead without its text (closed ones too), and what
//                                    its comments say in short: acts: { [beadId]: { last, harness, lastTaskEvent } }.
//                                    The last assignment or settlement distinguishes success from a bare close.
//   epicState(dir, id)               -> { epic: Bead, children: Bead[] } read now (Fleet view's Close check).
//   liveHold(dir, id)                -> { hold, question }: bead `id` read now: hold its metadata blocked_reason
//                                    | null; question the newest `blocked reason=needs-user` event by an `o-` author
//                                    { id, text } | null.
//   closeEpic(dir, id)               `bd close <id>`; for Fleet view's confirmed click only.
//
//   Again    { was: Map, now: Map, pause? }: makes a repeated read cheap. A bead whose text is in `was` keeps the object
//            made from it (so what was worked out from it still holds); `now` receives this read's texts, to pass as `was`
//            next time. pause(): awaited now and then, so a first read doesn't hold up drawing. With `again`, a
//            session's comments are parsed here too (tasks.js eventsFor), so no render has to.
//   Bead     { id, title, status, assignee, external_ref, labels, metadata, created_at, updated_at, started_at,
//              closed_at, close_reason, supersedes, parent, issue_type, description, acceptance_criteria, notes, design } (text: loadEpic's tasks only)
//   Comment  { id, text, created_at, author }
//   Session  { epic: Bead, mode: { flags, max, at } | null, beads: Bead[], deps, reviews, comments, short: Set<id> }
//     mode:     the epic's newest `event=mode` (flags: string | null, max: number | null, at: ms | null)
//     beads:    the epic's tasks; deps: { [id]: [{ id, type, status }] }; reviews: { [taskId]: Bead[] } review beads
//               (metadata review_task names the task; older ones are its children); comments: { [beadId]: Comment[] }
//               of the epic, the tasks and the review beads.
//     short:    closed tasks whose comments are only the ones their row and the summary are built from, each cut to its
//               first line (see shortComments). loadTask reads the rest. Empty when loadFleet's `rows` were given.
//   Feed a Session to tasks.js buildTasks({ ...session, terms, listed, hibernated, now }).
//
// Cost of one session read: `bd list` of the epic's children, one of the review beads (none when `rows` are given), and
// a batched `bd show --include-comments` of the epic, its tasks and their review beads (dependencies and comments
// together), SHOW ids at a time so one answer stays under exec's 8 MiB. Short tasks are left out of it: one `bd sql`
// reads their comments, and the children's list has their dependencies.

import { exec, hc } from "herdr";
import { eventsOf, questionOf } from "./events.js";
import { eventsFor, isBatch } from "./tasks.js";

export class BeadsError extends Error {}

const OPEN = "open,in_progress,blocked,deferred";
const obj = (x) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x)) : {});
const str = (x) => (typeof x === "string" ? x : undefined);

// bd's metadata: an object, or the same as a JSON string. Values read as text.
function metadata(x) {
  let md = x;
  if (typeof x === "string") {
    try { md = JSON.parse(x); } catch (e) { if (e instanceof SyntaxError) md = {}; else throw e; }
  }
  return Object.fromEntries(Object.entries(obj(md)).map(([k, v]) => [k, String(v)]));
}

const toBead = (x) => {
  const o = obj(x);
  return {
    id: str(o.id) ?? "",
    title: str(o.title),
    status: str(o.status),
    assignee: str(o.assignee),
    external_ref: str(o.external_ref),
    labels: Array.isArray(o.labels) ? o.labels.map(String) : [],
    metadata: metadata(o.metadata),
    created_at: str(o.created_at),
    updated_at: str(o.updated_at),
    started_at: str(o.started_at),
    closed_at: str(o.closed_at),
    close_reason: str(o.close_reason),
    supersedes: toDeps(o.dependencies).filter((d) => d.type === "supersedes").map((d) => d.id),
    parent: str(o.parent),
    issue_type: str(o.issue_type),
    description: str(o.description),
    acceptance_criteria: str(o.acceptance_criteria),
    notes: str(o.notes),
    design: str(o.design),
  };
};
const toComment = (x) => { const o = obj(x); return { id: str(o.id), text: str(o.text), created_at: str(o.created_at), author: str(o.author) }; };

// `bd show --json` entries give { id, status, dependency_type }; `bd list --json` entries { depends_on_id, type }.
const toDeps = (list) => (Array.isArray(list) ? list : []).map((d) => {
  const o = obj(d);
  return { id: str(o.depends_on_id) ?? str(o.id) ?? "", type: str(o.dependency_type) ?? str(o.type) ?? "blocks", status: str(o.status) };
});

export async function beadsDir() {
  const r = await exec("zsh", ["-lc", 'printf %s "$BEADS_DIR"'], { timeout: 10000 });
  return r.code === 0 ? r.stdout.trim() : "";
}

const run = (dir, argv) => (dir
  ? exec("/usr/bin/env", [`BEADS_DIR=${dir}`, "bd", ...argv], { timeout: 15000 })
  : exec("bd", argv, { timeout: 15000 }));

const fail = (r) => {
  const why = r.stderr.split("\n").map((l) => l.trim()).find((l) => l && !/^(warning:|Fix:|Or:|Hint:)/.test(l));
  return new BeadsError(why ?? `bd exited ${r.code}`);
};

async function bdText(dir, args) {
  const r = await run(dir, [...args, "--json"]);
  if (r.code !== 0) throw fail(r);
  return r.stdout.trim() || "[]";
}

const listOf = (text) => {
  const out = JSON.parse(text);
  if (out == null) return [];
  return Array.isArray(out) ? out : [out];
};

export const bdJson = async (dir, args) => listOf(await bdText(dir, args));

// A long answer entry by entry, each through `make`; with `again`, an entry whose text was read before isn't parsed.
// bd indents its lists by two and JSON has no raw line breaks inside strings, so the split falls between entries only.
const STEP = 60;
async function bdEach(dir, args, make, again) {
  const text = await bdText(dir, args);
  if (!again || !text.startsWith("[\n  {\n") || !text.endsWith("\n  }\n]")) return listOf(text).map(make);
  const out = [];
  let made = 0;
  for (const entry of text.slice(5, -6).split("\n  },\n  {")) {
    let v = again.was.get(entry);
    if (v === undefined) {
      v = make(JSON.parse(`{${entry}}`));
      if (++made % STEP === 0) await again.pause?.();
    }
    again.now.set(entry, v);
    out.push(v);
  }
  return out;
}

export async function statusMs(address) {
  const r = await hc(["get", address, "--json"]);
  if (r.code !== 0) return null;
  const ms = Number(JSON.parse(r.stdout || "{}")?.status_ms);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export async function bdConfig(dir, key) {
  const [o] = await bdJson(dir, ["config", "get", key]);
  return str(obj(o).value) ?? "";
}

export async function closeEpic(dir, id) {
  const r = await run(dir, ["close", id, "--reason", "Closed from herdr-app's Fleet view"]);
  if (r.code !== 0) throw fail(r);
}

const childRows = (dir, id) => bdJson(dir, ["list", "--parent", id, "--all", "--limit", "0"]);
const children = async (dir, id) => (await childRows(dir, id)).map(toBead);
const openEpics = async (dir, filter = []) => (await bdJson(dir, ["list", "--type", "epic", ...filter, "--status", OPEN, "--limit", "0"])).map(toBead);
const isReview = (b) => /^r-/.test(b.assignee ?? "") || /^review\b/i.test(b.title ?? "");

function modeOf(epicComments) {
  const e = eventsFor(epicComments).filter((x) => x.name === "mode").at(-1);
  if (!e) return null;
  const max = Number(e.fields.max);
  return { flags: e.fields.flags ?? null, max: e.fields.max !== undefined && Number.isFinite(max) ? max : null, at: e.at };
}

export function newestEpic(epics) {
  const t = (e) => { const ms = Date.parse(e.created_at ?? ""); return Number.isNaN(ms) ? 0 : ms; };
  return [...epics].sort((a, b) => t(b) - t(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))[0] ?? null;
}

const SHOW = 40;
const SAFE_ID = /^[\w.-]+$/;
const inList = (ids) => ids.map((id) => `'${id}'`).join(",");
// The review beads of these epics' open tasks. All of them (megabytes, nearly all of other epics) only when bd can't answer
// the query (no `bd sql`).
async function reviewBeads(dir, epics) {
  if (epics.length && epics.every((id) => SAFE_ID.test(id))) {
    const under = (ids) => `SELECT issue_id FROM dependencies WHERE type = 'parent-child' AND depends_on_issue_id IN (${ids})`;
    const direct = under(inList(epics));
    const tasks = `SELECT id FROM issues WHERE status <> 'closed' AND (id IN (${direct}) OR id IN (${under(direct)}))`, parent = "SELECT MIN(depends_on_issue_id) FROM dependencies d WHERE d.issue_id = i.id AND d.type = 'parent-child'";
    try {
      return (await bdJson(dir, ["sql", "--readonly", `SELECT id, title, status, assignee, metadata, created_at, (${parent}) AS parent FROM issues i WHERE JSON_EXTRACT(metadata, '$.review_task') IS NOT NULL AND (JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.review_task')) IN (${tasks}) OR id IN (${under(tasks)})) ORDER BY created_at, id`])).map(toBead);
    } catch (e) { if (!(e instanceof BeadsError) && !(e instanceof SyntaxError)) throw e; }
  }
  return (await bdJson(dir, ["list", "--has-metadata-key", "review_task", "--all", "--limit", "0", "--brief"])).map(toBead);
}

const blockers = (list) => toDeps(list).filter((d) => d.type === "blocks");
const toShown = (s) => {
  const o = obj(s);
  return { id: str(o.id) ?? "", deps: blockers(o.dependencies), comments: (Array.isArray(o.comments) ? o.comments : []).map(toComment) };
};

// The comments a closed task's row is built from (tasks.js lifecycle and buildTasks), first lines only: the newest event
// of each kind, the newest dispatch of a worker, and the newest events naming a PR. A quoted value can hold " pr=" too,
// and only parsing tells, so PR_TRIES of them are read.
// -> Map<id, Comment[]>, oldest first; null when bd can't answer (no `bd sql`): the caller then reads them whole.
const PR_TRIES = 3;
async function shortComments(dir, ids, again) {
  if (!ids.length) return new Map();
  if (!ids.every((id) => SAFE_ID.test(id))) return null;
  const newest = (by) => `ROW_NUMBER() OVER (PARTITION BY issue_id, ${by} ORDER BY created_at DESC, id DESC)`;
  const worker = "line LIKE 'event=dispatched %' AND line LIKE '% agent=w-%'";
  const pr = "(line LIKE 'event=report %' OR line LIKE 'event=ready %') AND line LIKE '% pr=%'";
  const lines = `SELECT id, issue_id, author, created_at, SUBSTRING_INDEX(text, '\n', 1) AS line FROM comments WHERE issue_id IN (${inList(ids)}) AND text LIKE 'event=%'`;
  const ranked = `SELECT l.*, ${worker} AS sent, ${pr} AS named, ${newest("SUBSTRING_INDEX(line, ' ', 1)")} AS n, ${newest(worker)} AS n_sent, ${newest(pr)} AS n_named FROM (${lines}) l`;
  let rows;
  try {
    rows = await bdJson(dir, ["sql", "--readonly", `SELECT id, issue_id, author, created_at, line AS text FROM (${ranked}) r WHERE n = 1 OR (sent AND n_sent = 1) OR (named AND n_named <= ${PR_TRIES}) ORDER BY created_at, id`]);
  } catch (e) {
    if (e instanceof BeadsError || e instanceof SyntaxError) return null;
    throw e;
  }
  const byId = new Map(ids.map((id) => [id, []]));
  for (const r of rows) byId.get(obj(r).issue_id)?.push(toComment(r));
  // As in bdEach: a task with the same comments keeps its list, so its events aren't parsed again.
  if (again) {
    for (const [id, list] of byId) {
      const text = `short ${id} ${JSON.stringify(list)}`, kept = again.was.get(text) ?? list;
      again.now.set(text, kept);
      byId.set(id, kept);
    }
  }
  return byId;
}

// Parses comments ahead of the render that needs their events, SLICE ms at a time.
const SLICE = 4;
async function parseAhead(lists, again) {
  let from = Date.now();
  for (const list of lists) {
    eventsFor(list);
    if (again.pause && Date.now() - from >= SLICE) {
      await again.pause();
      from = Date.now();
    }
  }
}

// `reviewRows`: beads to look for reviews in; `whole`: those of closed tasks too, and no task short. `full`: closed tasks
// to read whole all the same.
async function readEpic(epic, dir, reviewRows, whole, again, full = []) {
  const [kids, rows] = await Promise.all([childRows(dir, epic.id), reviewRows]);
  const beads = kids.map(toBead);
  const targets = await Promise.all(beads.filter(isBatch).map((b) => childRows(dir, b.id)));
  for (const target of targets.flat()) {
    const bead = toBead(target);
    if (bead.metadata.review_task || isReview(bead)) continue;
    kids.push(target);
    beads.push(bead);
  }
  const reviews = {}, tasks = new Set(beads.filter((b) => whole || b.status !== "closed").map((b) => b.id));
  for (const r of rows.filter(isReview)) {
    const task = [r.metadata.review_task, r.parent].find((id) => tasks.has(id));
    if (task) (reviews[task] ??= []).push(r);
  }
  const deps = {};
  const byId = {};
  // The epic, every task and review bead: prerequisites with their status, and the comments.
  const show = async (ids) => {
    const parts = [];
    for (let i = 0; i < ids.length; i += SHOW) parts.push(bdEach(dir, ["show", ...ids.slice(i, i + SHOW), "--include-comments", "--brief-deps"], toShown, again));
    for (const s of (await Promise.all(parts)).flat()) {
      deps[s.id] = s.deps;
      byId[s.id] = s.comments;
    }
  };
  let short = whole ? [] : beads.filter((b) => b.status === "closed" && !full.includes(b.id)).map((b) => b.id);
  const cut = new Set(short);
  const [lists] = await Promise.all([
    shortComments(dir, short, again),
    show([epic.id, ...beads.map((b) => b.id).filter((id) => !cut.has(id)), ...Object.values(reviews).flat().map((b) => b.id)]),
  ]);
  if (lists) {
    for (const k of kids) if (cut.has(k.id)) deps[k.id] = blockers(k.dependencies);
    for (const [id, list] of lists) byId[id] = list;
  } else {
    await show(short);
    short = [];
  }
  if (again) await parseAhead(Object.values(byId), again);
  return { epic, mode: modeOf(byId[epic.id] ?? []), beads, deps, reviews, comments: byId, short: new Set(short) };
}

export const loadEpic = (epic, dir, rows = null, again = null) => readEpic(epic, dir, rows ?? reviewBeads(dir, [epic.id]), Boolean(rows), again);

export async function loadSession(orch, dir, again = null, full = []) {
  const epics = await openEpics(dir, ["--metadata-field", `session=${orch}`]);
  const epic = newestEpic(epics);
  return { session: epic ? await readEpic(epic, dir, reviewBeads(dir, [epic.id]), false, again, full) : null, extra: Math.max(0, epics.length - 1) };
}

export async function loadTask(dir, id) {
  const [o] = await bdJson(dir, ["show", id, "--include-comments", "--brief-deps"]);
  if (!o) throw new BeadsError(`no bead ${id}`);
  const { comments, deps } = toShown(o);
  return { comments, deps };
}

export async function loadSummaries(orchs, dir, again = null) {
  const out = new Map();
  const epics = await openEpics(dir);
  // One read of the review beads for all of them.
  const read = [...orchs].flatMap((orch) => newestEpic(epics.filter((e) => e.metadata.session === orch))?.id ?? []);
  const reviews = read.length ? await reviewBeads(dir, read) : [];
  await Promise.all([...orchs].map(async (orch) => {
    const mine = epics.filter((e) => e.metadata.session === orch);
    const epic = newestEpic(mine);
    try {
      out.set(orch, { session: epic ? await readEpic(epic, dir, reviews, false, again) : null, extra: Math.max(0, mine.length - 1) });
    } catch (e) {
      if (!(e instanceof BeadsError) && !(e instanceof SyntaxError)) throw e;
    }
  }));
  return out;
}

export async function fleetMark(dir) {
  try {
    const [o] = await bdJson(dir, ["sql", "--readonly", "SELECT DOLT_HASHOF_DB('WORKING') AS mark"]);
    return str(obj(o).mark) || null;
  } catch (e) {
    if (e instanceof BeadsError || e instanceof SyntaxError) return null;
    throw e;
  }
}

// ponytail: every bead in one answer (2.5 MB at 1000 beads; exec cuts at 8 MiB). Past ~3000, add --created-after.
export async function loadFleet(dir, again = null) {
  const [rows, acts] = await Promise.all([
    bdEach(dir, ["list", "--all", "--limit", "0", "--brief", "--flat"], toBead, again),
    // Reading every comment to know when a session ended and which harness ran would be 10 MB; without `bd sql` the list
    // shows bead dates and unknown harnesses.
    bdJson(dir, ["sql", "--readonly", `SELECT issue_id AS id, MAX(created_at) AS last,
      MAX(CASE WHEN text LIKE 'event=dispatched%' THEN SUBSTRING_INDEX(text, '\n', 1) END) AS sent,
      (SELECT SUBSTRING_INDEX(c.text, '\n', 1) FROM comments c WHERE c.issue_id = log.issue_id
        AND SUBSTRING_INDEX(c.text, ' ', 1) IN ('event=settled', 'event=handed-off', 'event=adopted', 'event=dispatched', 'event=re-instructed')
        ORDER BY c.created_at DESC, c.id DESC LIMIT 1) AS last_task_event
      FROM comments log GROUP BY issue_id`])
      .catch((e) => { if (e instanceof BeadsError || e instanceof SyntaxError) return []; throw e; }),
  ]);
  return { rows, acts: Object.fromEntries(acts.map((a) => [a.id, { last: Date.parse(a.last ?? "") || 0, harness: / kind=(\S+)/.exec(a.sent ?? "")?.[1] ?? null, lastTaskEvent: a.last_task_event ?? null }])) };
}

export async function epicState(dir, id) {
  const [epic] = (await bdJson(dir, ["show", id])).map(toBead);
  return { epic: epic ?? null, children: await children(dir, id) };
}

export async function liveHold(dir, id) {
  const [o] = await bdJson(dir, ["show", id, "--include-comments"]);
  const bead = toBead(o);
  const comments = (Array.isArray(obj(o).comments) ? obj(o).comments : []).map(toComment);
  const asked = eventsOf(comments).filter((e) => e.name === "blocked" && e.fields.reason === "needs-user" && e.actor === "orch").at(-1);
  return { hold: bead.metadata.blocked_reason || null, question: asked ? { id: asked.id, text: questionOf(asked) } : null };
}
