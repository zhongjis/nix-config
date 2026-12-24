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
//   loadSession(orch, dir)           -> { session: Session | null, extra }: orchestrator terminal `orch`'s newest open
//                                    epic in full; extra: how many older open epics it has.
//   loadSummaries(orchs, dir)        -> Map<orch, { session, extra }> for every asked orch (session null without an
//                                    open epic): the same read as loadSession, so the rail and the panel agree. One
//                                    epic list for all of them; an orch whose read failed is left out of the Map.
//   fleetMark(dir)                   A mark of everything in the database: the same mark means nothing changed. null when
//                                    bd can't say (no `bd sql`).
//   loadFleet(dir, again?)           -> { rows: Bead[], acts }: every bead without its text (closed ones too), and what
//                                    its comments say in short: acts: { [beadId]: { last: ms, harness: string | null } },
//                                    the newest comment's time and the harness of its dispatch. For session.js listSessions.
//   epicState(dir, id)               -> { epic: Bead, children: Bead[] } read now (Fleet view's Close check).
//   liveHold(dir, id)                -> { hold, question }: bead `id` read now: hold its metadata blocked_reason
//                                    | null; question the newest `blocked reason=needs-user` event by an `o-` author
//                                    { id, text } | null.
//   closeEpic(dir, id)               `bd close <id>`; for Fleet view's confirmed click only.
//
//   Again    { was: Map, now: Map, pause? }: makes a repeated read cheap. A bead whose text is in `was` keeps the object
//            made from it (so what was worked out from it still holds); `now` receives this read's texts, to pass as `was`
//            next time. pause(): awaited now and then, so a first read doesn't hold up drawing.
//   Bead     { id, title, status, assignee, external_ref, labels, metadata, created_at, updated_at, started_at,
//              closed_at, parent, issue_type, description, acceptance_criteria, notes, design } (text: loadEpic's tasks only)
//   Comment  { id, text, created_at, author }
//   Session  { epic: Bead, mode: { flags, max, at } | null, beads: Bead[], deps, reviews, comments }
//     mode:     the epic's newest `event=mode` (flags: string | null, max: number | null, at: ms | null)
//     beads:    the epic's tasks; deps: { [id]: [{ id, type, status }] }; reviews: { [taskId]: Bead[] } review beads
//               (metadata review_task names the task; older ones are its children); comments: { [beadId]: Comment[] }
//               of the epic, the tasks and the review beads.
//   Feed a Session to tasks.js buildTasks({ ...session, terms, listed, hibernated, now }).
//
// Cost of one session read: `bd list` of the epic's children, one of the review beads (none when `rows` are given), and
// a batched `bd show --include-comments` of the epic, its tasks and their review beads (dependencies and comments
// together), SHOW ids at a time so one answer stays under exec's 8 MiB.

import { exec, hc } from "herdr";
import { eventsOf, questionOf } from "./events.js";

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

const children = async (dir, id) => (await bdJson(dir, ["list", "--parent", id, "--all", "--limit", "0"])).map(toBead);
const openEpics = async (dir, filter = []) => (await bdJson(dir, ["list", "--type", "epic", ...filter, "--status", OPEN, "--limit", "0"])).map(toBead);
const isReview = (b) => /^r-/.test(b.assignee ?? "") || /^review\b/i.test(b.title ?? "");

function modeOf(epicComments) {
  const e = eventsOf(epicComments).filter((x) => x.name === "mode").at(-1);
  if (!e) return null;
  const max = Number(e.fields.max);
  return { flags: e.fields.flags ?? null, max: e.fields.max !== undefined && Number.isFinite(max) ? max : null, at: e.at };
}

export function newestEpic(epics) {
  const t = (e) => { const ms = Date.parse(e.created_at ?? ""); return Number.isNaN(ms) ? 0 : ms; };
  return [...epics].sort((a, b) => t(b) - t(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))[0] ?? null;
}

const SHOW = 40;
const reviewBeads = async (dir) => (await bdJson(dir, ["list", "--has-metadata-key", "review_task", "--all", "--limit", "0", "--brief"])).map(toBead);

const toShown = (s) => {
  const o = obj(s);
  return { id: str(o.id) ?? "", deps: toDeps(o.dependencies).filter((d) => d.type === "blocks"), comments: (Array.isArray(o.comments) ? o.comments : []).map(toComment) };
};

// `reviewRows`: beads to look for reviews in; `whole`: those of closed tasks too.
async function readEpic(epic, dir, reviewRows, whole, again) {
  const [beads, rows] = await Promise.all([children(dir, epic.id), reviewRows]);
  const reviews = {}, tasks = new Set(beads.filter((b) => whole || b.status !== "closed").map((b) => b.id));
  for (const r of rows.filter(isReview)) {
    const task = [r.metadata.review_task, r.parent].find((id) => tasks.has(id));
    if (task) (reviews[task] ??= []).push(r);
  }
  const deps = {};
  const byId = {};
  // The epic, every task and review bead: prerequisites with their status, and the comments.
  const ids = [epic.id, ...beads.map((b) => b.id), ...Object.values(reviews).flat().map((b) => b.id)];
  const parts = [];
  for (let i = 0; i < ids.length; i += SHOW) parts.push(bdEach(dir, ["show", ...ids.slice(i, i + SHOW), "--include-comments", "--brief-deps"], toShown, again));
  for (const s of (await Promise.all(parts)).flat()) {
    deps[s.id] = s.deps;
    byId[s.id] = s.comments;
  }
  return { epic, mode: modeOf(byId[epic.id] ?? []), beads, deps, reviews, comments: byId };
}

export const loadEpic = (epic, dir, rows = null, again = null) => readEpic(epic, dir, rows ?? reviewBeads(dir), Boolean(rows), again);

export async function loadSession(orch, dir) {
  const epics = await openEpics(dir, ["--metadata-field", `session=${orch}`]);
  const epic = newestEpic(epics);
  return { session: epic ? await loadEpic(epic, dir) : null, extra: Math.max(0, epics.length - 1) };
}

export async function loadSummaries(orchs, dir) {
  const out = new Map();
  const epics = await openEpics(dir);
  // One read of the review beads for all of them.
  const reviews = epics.some((e) => [...orchs].includes(e.metadata.session)) ? await reviewBeads(dir) : [];
  await Promise.all([...orchs].map(async (orch) => {
    const mine = epics.filter((e) => e.metadata.session === orch);
    const epic = newestEpic(mine);
    try {
      out.set(orch, { session: epic ? await readEpic(epic, dir, reviews, false) : null, extra: Math.max(0, mine.length - 1) });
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
    bdJson(dir, ["sql", "--readonly", "SELECT issue_id AS id, MAX(created_at) AS last, MAX(CASE WHEN text LIKE 'event=dispatched%' THEN SUBSTRING_INDEX(text, '\n', 1) END) AS sent FROM comments GROUP BY issue_id"])
      .catch((e) => { if (e instanceof BeadsError || e instanceof SyntaxError) return []; throw e; }),
  ]);
  return { rows, acts: Object.fromEntries(acts.map((a) => [a.id, { last: Date.parse(a.last ?? "") || 0, harness: / kind=(\S+)/.exec(a.sent ?? "")?.[1] ?? null }])) };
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
