// The shared bd.js loaders against a fake `bd` (exec is stubbed; no database is touched): an orchestrator's session is
// its newest open epic, the rail's summary read and the panel's full read give the same task rows for closed, idle and
// hibernated tasks, a read costs one batched `bd show` and one query for the closed tasks, unchanged beads are not parsed
// again, and liveHold reads the bead's current question. Made-up data.
// Run: node modules/home-manager/services/herdr-app/tests/agents-bd.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { openSession } from "../mods/fleet/session.js";
import { buildTasks, eventsFor, summary } from "../mods/shared/tasks.js";

// bd.js imports exec and hc from "herdr": load it with those taken from globalThis, its own imports made absolute.
const shared = new URL("../mods/shared/", import.meta.url);
const src = readFileSync(new URL("bd.js", shared), "utf8")
  .replace('import { exec, hc } from "herdr";', "const { exec, hc } = globalThis.__herdr;")
  .replace(/from "\.\/([^"]+)"/g, (_m, f) => `from "${new URL(f, shared).href}"`);
const calls = [];
let db;
// bd.js keeps the functions it imported, so the stub forwards to `answer`, which a check may swap.
let answer = (argv) => {
  const out = bd(argv);
  return out === undefined ? { code: 1, stdout: "", stderr: `unknown: ${argv.join(" ")}` } : { code: 0, stdout: JSON.stringify(out), stderr: "" };
};
globalThis.__herdr = {
  hc: async () => ({ code: 1, stdout: "", stderr: "" }),
  exec: async (cmd, args) => {
    const argv = cmd === "/usr/bin/env" ? args.slice(2) : args;
    calls.push(argv);
    return answer(argv);
  },
};
const bdjs = await import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);
const { loadSession, loadSummaries, loadFleet, loadEpic, loadTask, liveHold, newestEpic, bdConfig } = bdjs;

const at = (min) => new Date(Date.parse("2026-01-01T00:00:00Z") + min * 60000).toISOString();
const comment = (id, text, min, author = "o-O") => ({ id, text, created_at: at(min), author });

// The fake database: O has two open epics (e-new is newest); its tasks are closed without a settle, idle after a
// report, and hibernated after a report.
function fakeDb() {
  const epics = [
    { id: "e-old", title: "old", issue_type: "epic", status: "open", created_at: at(0), metadata: { session: "O" } },
    { id: "e-new", title: "new", issue_type: "epic", status: "open", created_at: at(100), metadata: { session: "O" } },
    { id: "e-other", title: "other", issue_type: "epic", status: "open", created_at: at(200), metadata: { session: "P" } },
  ];
  const tasks = {
    "e-new": [
      { id: "b1", title: "One", status: "closed", assignee: "w-one", metadata: {} },
      { id: "b2", title: "Two", status: "in_progress", assignee: "w-two", metadata: JSON.stringify({ pr_url: "https://example.test/o/r/pull/2" }) },
      { id: "b3", title: "Three", status: "in_progress", assignee: "w-three", metadata: { review_round: "1" } },
      { id: "b4", title: "Four", status: "in_progress", assignee: "w-four", metadata: { blocked_reason: "needs-user" } },
    ],
    "e-old": [{ id: "x1", title: "Old", status: "open", metadata: {} }],
    b3: [{ id: "rv1", title: "Review b3 round 1", assignee: "r-three", status: "in_progress", metadata: { review_task: "b3" } }],
  };
  const comments = {
    "e-new": [comment("m1", "event=mode flags=--auto max=2", 100)],
    b1: [comment("c1", "event=dispatched agent=w-one terminal=W1", 101)],
    b2: [comment("c2", "event=dispatched agent=w-two terminal=W2", 101), comment("c3", "event=report kind=pr-opened pr=https://example.test/o/r/pull/2", 110, "w-two")],
    b3: [comment("c4", "event=dispatched agent=w-three terminal=W3", 101), comment("c5", "event=report kind=ready-local", 120, "w-three")],
    b4: [comment("c6", "event=dispatched agent=w-four terminal=W4", 101), comment("c7", "event=blocked reason=needs-user\n\nOld question?", 130),
      comment("c8", 'event=blocked reason=needs-user q="Keep 30 or 90 days?\\nIt doubles the size."', 140)],
    rv1: [comment("c9", "event=dispatched agent=r-three terminal=R3", 121)],
  };
  const deps = { b2: [{ id: "b1", dependency_type: "blocks", status: "closed" }, { id: "e-new", dependency_type: "parent-child" }] };
  return { epics, tasks, comments, deps, config: { "jira.url": "https://tracker.example" },
    sql: [{ id: "b1", last: at(101), sent: "event=dispatched agent=w-one kind=pi terminal=W1", last_task_event: "event=settled result=succeeded" }, { id: "b2", last: at(110), sent: null }] };
}
const all = () => [...db.epics, ...Object.values(db.tasks).flat()];
function bd(argv) {
  const [cmd, ...rest] = argv;
  const opt = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  assert.equal(argv.at(-1), "--json");
  if (cmd === "list" && opt("--type") === "epic") {
    const field = opt("--metadata-field");
    return db.epics.filter((e) => !field || `session=${e.metadata.session}` === field);
  }
  if (cmd === "list" && opt("--parent")) return db.tasks[opt("--parent")] ?? [];
  if (cmd === "list" && opt("--has-metadata-key")) return all().filter((b) => b.metadata[opt("--has-metadata-key")]);
  if (cmd === "list" && rest.includes("--flat")) return all();
  // The closed tasks' query: the newest first line of each kind of event.
  if (cmd === "sql" && rest[1].includes("ROW_NUMBER")) {
    if (db.noShort) return undefined;
    return Object.entries(db.comments).filter(([id]) => rest[1].includes(`'${id}'`)).flatMap(([id, list]) => {
      const lines = list.map((c) => ({ ...c, issue_id: id, text: c.text.split("\n")[0] })), kind = (c) => c.text.split(" ")[0];
      return lines.filter((c, i) => !lines.slice(i + 1).some((d) => kind(d) === kind(c)));
    });
  }
  // Execute the review query against just the fixture rows, not a live Beads database.
  if (cmd === "sql" && rest[1].includes("review_task")) {
    if (db.noShort) return undefined;
    using sql = new DatabaseSync(":memory:");
    // SQLite already returns string values unquoted from JSON_EXTRACT.
    sql.function("JSON_UNQUOTE", (value) => value);
    sql.exec("CREATE TABLE issues (id, title, status, assignee, metadata, created_at); CREATE TABLE dependencies (issue_id, depends_on_issue_id, type)");
    const issue = sql.prepare("INSERT INTO issues VALUES (?, ?, ?, ?, ?, ?)"), edge = sql.prepare("INSERT INTO dependencies VALUES (?, ?, 'parent-child')");
    for (const b of all()) issue.run(b.id, b.title ?? null, b.status, b.assignee ?? null, typeof b.metadata === "string" ? b.metadata : JSON.stringify(b.metadata), b.created_at ?? null);
    for (const [parent, kids] of Object.entries(db.tasks)) for (const b of kids) edge.run(b.id, parent);
    return sql.prepare(rest[1]).all();
  }
  if (cmd === "sql") return db.sql;
  if (cmd === "show") {
    const ids = rest.filter((x) => !x.startsWith("--"));
    return ids.map((id) => ({ ...all().find((b) => b.id === id), dependencies: db.deps[id] ?? [],
      ...(rest.includes("--include-comments") ? { comments: db.comments[id] ?? [] } : {}) }));
  }
  if (cmd === "config" && rest[0] === "get") return { key: rest[1], value: db.config[rest[1]] ?? "" };
  return undefined;
}

db = fakeDb();
// The session is the newest open epic; older ones are only counted.
calls.length = 0;
const { session, extra } = await loadSession("O", "/beads");
assert.deepEqual([session.epic.id, extra], ["e-new", 1]);
assert.deepEqual(session.mode, { flags: "--auto", max: 2, at: Date.parse(at(100)) });
assert.deepEqual(session.beads.map((b) => b.id), ["b1", "b2", "b3", "b4"]);
assert.equal(session.beads[1].metadata.pr_url, "https://example.test/o/r/pull/2", "metadata given as a JSON string reads as an object");
assert.deepEqual(session.deps.b2, [{ id: "b1", type: "blocks", status: "closed" }]);
assert.deepEqual(session.reviews.b3.map((r) => r.id), ["rv1"]);
assert.equal(session.comments.b4[2].id, "c8", "comments keep their ids");
// Cost: the epic list, the review beads, the children, the closed tasks' query, one batched show (deps and comments
// together) of the others.
assert.deepEqual(calls.map((c) => c.slice(0, 2).join(" ")), ["list --type", "sql --readonly", "list --parent", "sql --readonly", "show e-new"]);
assert.ok(calls.at(-1).includes("--include-comments") && calls.at(-1).includes("rv1"));
assert.ok(!calls.at(-1).includes("b1"), "a closed task's history isn't read");
assert.deepEqual([...session.short], ["b1"]);

// A closed task is short: the same row as from its whole history, which loadTask or `full` gives.
db.comments.b1 = [comment("h1", "event=dispatched agent=w-one terminal=W1", 101), comment("h2", "event=report kind=question", 102, "w-one"),
  comment("h3", "event=report kind=pr-opened pr=https://example.test/o/r/pull/1\n\nLong words", 103, "w-one"), comment("h4", "event=settled result=succeeded", 104)];
db.tasks["e-new"][0].dependencies = [{ issue_id: "b1", depends_on_id: "b2", type: "blocks" }, { issue_id: "b1", depends_on_id: "e-new", type: "parent-child" }];
db.deps.b1 = [{ id: "b2", dependency_type: "blocks", status: "in_progress" }];
{
  const bare = { terms: [], listed: new Map(), hibernated: [], now: 0 };
  const row = ({ session: s }) => { const { events, ...rest } = buildTasks({ ...s, ...bare })[0]; return rest; };
  const cut = await loadSession("O", "/beads"), full = await loadSession("O", "/beads", null, ["b1"]);
  assert.deepEqual([cut.session.comments.b1.length, full.session.comments.b1.length, full.session.short.size], [3, 4, 0]);
  assert.deepEqual(row(cut), row(full));
  assert.equal(row(cut).life.result, "succeeded");
  assert.deepEqual(await loadTask("/beads", "b1"), { comments: full.session.comments.b1, deps: full.session.deps.b1 });
  // Without that query (an older bd) every task is read whole.
  db.noShort = true;
  const old = await loadSession("O", "/beads");
  assert.deepEqual([old.session.comments.b1.length, old.session.short.size], [4, 0]);
  assert.deepEqual(row(old), row(full));
  db.noShort = false;
}

function siblingDb() {
  const db = fakeDb();
  db.tasks["e-new"] = [
    { id: "a", parent: "e-new", status: "closed", closed_at: at(103), metadata: {} },
    { id: "b", parent: "e-new", status: "open", metadata: {} },
  ];
  db.comments.a = [comment("settled-a", "event=settled result=succeeded", 103)];
  db.tasks.a = [{ id: "historical", title: "Review a", status: "closed", parent: "a", metadata: {} }];
  db.tasks.b = [
    { id: "modern", title: "Review b", status: "open", parent: "b", metadata: { review_task: "previous-id" } },
    { id: "note", title: "Planning note", status: "open", parent: "b", metadata: {} },
  ];
  db.tasks["e-old"].push({ id: "other", title: "Review note", status: "open", metadata: { review_task: "note" } });
  return db;
}

const original = db;
{
  db = siblingDb();
  calls.length = 0;
  await loadSummaries(["O"], "/beads");
  assert.deepEqual(calls.filter((c) => c.includes("--parent")).map((c) => c[2]), ["e-new"]);
  const reviewQuery = calls.find((c) => c[0] === "sql" && c[2].includes("review_task"));
  assert.deepEqual(bd(reviewQuery).map((r) => r.id), ["modern"], "reviews of grandchildren aren't candidates");
}

// The rail, panel and full replay count the same sibling tasks. Neither kind of review is a task.
{
  db = siblingDb();
  const rail = (await loadSummaries(["O"], "/beads")).get("O").session;
  const panel = (await loadSession("O", "/beads")).session;
  const whole = await loadEpic(session.epic, "/beads", (await loadFleet("/beads")).rows);
  const replay = openSession({ session: whole, live: true, now: Date.parse(at(200)) });
  const totals = (rows) => { const { total, counted, done, progress } = summary(rows); return [total, counted, done, progress]; };
  for (const rows of [buildTasks(rail), buildTasks(panel), replay.at(replay.T1).tasks]) {
    assert.deepEqual(rows.map((r) => r.id), ["a", "b"]);
    assert.deepEqual(totals(rows), [2, 2, 1, "1/2 done"]);
  }
  assert.deepEqual(whole.reviews.a.map((r) => r.id), ["historical"]);
}

for (const noShort of [false, true]) {
  db = siblingDb();
  db.noShort = noShort;
  const rail = (await loadSummaries(["O"], "/beads")).get("O").session;
  const panel = (await loadSession("O", "/beads")).session;
  for (const s of [rail, panel]) {
    assert.deepEqual(Object.keys(s.reviews), ["b"]);
    assert.deepEqual(s.reviews.b.map((r) => r.id), ["modern"]);
  }
}
db = original;

// A replacement link names the new task without becoming a prerequisite.
{
  const task = db.tasks["e-new"][0];
  task.metadata.ending = "replaced";
  task.close_reason = "Replaced by b2";
  task.dependencies = [{ issue_id: "b1", depends_on_id: "b2", type: "supersedes" }];
  const [row] = buildTasks((await loadSession("O", "/beads")).session);
  assert.deepEqual([row.reason, row.waitsOn], ["Replaced by: Two", []]);
  task.metadata.ending = "canceled";
  task.close_reason = "Skip this change";
  assert.equal(buildTasks((await loadSession("O", "/beads")).session)[0].reason, "Skip this change");
}

// Read again after one bead changed: only its comments are parsed, short tasks included.
{
  const plain = answer;
  answer = (argv) => { const out = bd(argv); return out === undefined ? { code: 1, stdout: "", stderr: "unknown" } : { code: 0, stdout: JSON.stringify(out, null, 2), stderr: "" }; };
  const again = { was: new Map(), now: new Map() }, before = (await loadSession("O", "/beads", again)).session;
  db.comments.b2.push(comment("c10", "event=ready pr=https://example.test/o/r/pull/2", 150));
  const after = (await loadSession("O", "/beads", { was: again.now, now: new Map() })).session;
  for (const id of ["b1", "b3", "b4", "rv1"]) assert.equal(eventsFor(after.comments[id]), eventsFor(before.comments[id]), `${id} is not parsed again`);
  assert.equal(eventsFor(after.comments.b2).length, 3);
  // The sidebar's read reuses them the same way.
  const one = { was: new Map(), now: new Map() }, x = await loadSummaries(["O"], "/beads", one);
  const y = await loadSummaries(["O"], "/beads", { was: one.now, now: new Map() });
  assert.equal(y.get("O").session.comments.b1, x.get("O").session.comments.b1);
  answer = plain;
}
db = fakeDb();

// Fleet view's reads: every bead with its comments' last act and harness, then one epic whole (a closed task's reviews too).
const fleet = await loadFleet("/beads");
assert.equal(fleet.rows.length, all().length);
assert.deepEqual(fleet.acts, { b1: { last: Date.parse(at(101)), harness: "pi", lastTaskEvent: "event=settled result=succeeded" }, b2: { last: Date.parse(at(110)), harness: null, lastTaskEvent: null } });
db.tasks.b1 = [{ id: "rv0", title: "Review b1", status: "closed", parent: "b1", metadata: { review_task: "b1" } }];
const { rows: rv } = await loadFleet("/beads");
assert.deepEqual((await loadEpic(session.epic, "/beads", rv)).reviews.b1.map((r) => r.id), ["rv0"]);
assert.equal((await loadEpic(session.epic, "/beads")).reviews.b1, undefined, "the panel leaves a closed task's reviews out");
// Read again, a bead whose text didn't change keeps its object; the answer is the same as a read from nothing.
const flat = answer;
answer = (argv) => ({ code: 0, stdout: JSON.stringify(bd(argv), null, 2), stderr: "" });
const first = { was: new Map(), now: new Map() }, one = await loadFleet("/beads", first);
db.tasks["e-new"][1].title = "Two, renamed";
const next = { was: first.now, now: new Map() }, two = await loadFleet("/beads", next), ix = (id) => two.rows.findIndex((r) => r.id === id);
assert.deepEqual(two, await loadFleet("/beads"));
assert.equal(two.rows[ix("b1")], one.rows[ix("b1")]);
assert.equal(two.rows[ix("b2")].title, "Two, renamed");
assert.equal(next.now.size, two.rows.length, "texts of beads that changed are let go");
assert.deepEqual(await loadEpic(session.epic, "/beads", rv, { was: new Map(), now: new Map() }), await loadEpic(session.epic, "/beads", rv));
answer = flat;
db.sql = undefined;
assert.deepEqual((await loadFleet("/beads")).acts, {}, "without bd sql the list still loads");
db = fakeDb();

// The rail's read and the panel's read agree, through the same rows.
const ctx = {
  terms: [
    { address: "O", state: "live", status: "working" },
    { address: "W2", name: "w-two", parent: "O", state: "live", status: "idle", labels: { orch: "O" } },
    { address: "W4", name: "w-four", parent: "O", state: "live", status: "idle", labels: { orch: "O" } },
    { address: "R3", name: "r-three", parent: "O", state: "live", status: "working", labels: { orch: "O" } },
  ],
  listed: new Map(), hibernated: [{ address: "W3", name: "w-three", parent: "O" }], now: Date.parse(at(200)),
};
calls.length = 0;
const found = await loadSummaries(["O", "P", "Q"], "/beads");
assert.equal(calls.filter((c) => c[0] === "list" && c.includes("epic")).length, 1, "one epic list for every orchestrator");
assert.deepEqual([...found.keys()].sort(), ["O", "P", "Q"]);
assert.equal(found.get("Q").session, null);
assert.equal(found.get("P").session.epic.id, "e-other");
const rail = buildTasks({ ...found.get("O").session, ...ctx });
const panel = buildTasks({ ...session, ...ctx });
const facts = (rows) => rows.map((t) => [t.key, t.turn, t.life.settled, t.life.result, t.worker?.status ?? null]);
assert.deepEqual(facts(rail), facts(panel));
assert.deepEqual(facts(panel), [
  ["b1", "done", true, "closed", null], // closed without a settle: settled, not queued
  ["b2", "orch", false, null, "idle"], // idle after its report: the orchestrator's turn, not working
  ["b3", "reviewer", false, null, "hibernated"], // The worker hibernated after its report, but the reviewer is still working.
  ["b4", "you", false, null, "idle"],
]);
assert.deepEqual(summary(rail), summary(panel));
assert.equal(summary(rail).working, 1, "only the live review counts as working");
const idle = buildTasks({ ...session, ...ctx, listed: new Map([["R3", "idle"]]) });
assert.equal(idle.find((t) => t.id === "b3").turn, "orch");
assert.equal(summary(idle).working, 0, "nothing reads working when no worker or reviewer works");
assert.equal(panel.find((t) => t.id === "b4").life.holdQuestionId, "c8");
assert.equal(panel.find((t) => t.id === "b4").life.holdQuestion, "Keep 30 or 90 days?\nIt doubles the size.");
// A failed read leaves that orchestrator out; the others still come back.
const plain = answer;
answer = (argv) => (argv[0] === "list" && argv.includes("e-other") ? { code: 1, stdout: "", stderr: "database is locked" } : plain(argv));
const partial = await loadSummaries(["O", "P"], "/beads");
assert.deepEqual([...partial.keys()], ["O"]);
answer = plain;

// liveHold: the bead as it is now, and its newest question.
assert.deepEqual(await liveHold("/beads", "b4"), { hold: "needs-user", question: { id: "c8", text: "Keep 30 or 90 days?\nIt doubles the size." } });
assert.deepEqual(await liveHold("/beads", "b2"), { hold: null, question: null });
assert.equal(await bdConfig("/beads", "jira.url"), "https://tracker.example");
assert.equal(await bdConfig("/beads", "unset.key"), "");

// newestEpic: created_at, then the id.
assert.equal(newestEpic([{ id: "a", created_at: at(1) }, { id: "b", created_at: at(2) }]).id, "b");
assert.equal(newestEpic([{ id: "a", created_at: at(1) }, { id: "b", created_at: at(1) }]).id, "b");
assert.equal(newestEpic([]), null);

console.log("agents-bd: ok");
