// Fleet view's model (mods/fleet/session.js): the session list's rows, a session replayed to any moment, the folded time
// axis, and the map, timeline and agent tree shapes. Made-up data.
// Run: node modules/home-manager/services/herdr-app/tests/fleet-session.mjs
import assert from "node:assert/strict";
import { agentLine, branchLanes, gist, graph, laneLayout, listSessions, mapLayout, marks, merged, openSession, part, repoOf, shortName, treeLayout } from "../mods/fleet/session.js";

const T = Date.parse("2026-01-01T00:00:00Z"), at = (min) => new Date(T + min * 60000).toISOString(), m = (min) => T + min * 60000;
let n = 0;
const say = (min, text, author = "o-O") => ({ id: `c${++n}`, text, created_at: at(min), author });
const bead = (id, o = {}) => ({ id, title: `Title ${id}`, status: "open", created_at: at(0), metadata: {}, parent: "e1", issue_type: "task", ...o });
const epic = { id: "e1", title: "orch: tidy-keys", issue_type: "epic", status: "open", created_at: at(0), metadata: { session: "O", repo: "/home/me/worktrees/demo/tidy" } };
// a ends merged after two rounds of review; b waits on a and is being worked on; c waits on both.
const a = bead("a", { status: "closed", started_at: at(1), closed_at: at(60), assignee: "w-a" }), b = bead("b", { status: "in_progress", started_at: at(61), assignee: "w-b" }), c = bead("c");
const r1 = bead("r1", { title: "Review a round 1", assignee: "r-a", status: "closed", created_at: at(20), closed_at: at(30), parent: null, metadata: { review_task: "a" } });
const r2 = bead("r2", { title: "Review a round 2", assignee: "r-a", status: "closed", created_at: at(40), closed_at: at(50), parent: null, metadata: { review_task: "a" } });
const session = {
  epic, mode: null, beads: [a, b, c], reviews: { a: [r1, r2] },
  deps: { b: [{ id: "a", type: "blocks", status: "closed" }], c: [{ id: "a", type: "blocks", status: "closed" }, { id: "b", type: "blocks", status: "in_progress" }] },
  comments: {
    a: [say(1, "event=dispatched agent=w-a kind=pi terminal=W1"), say(19, "event=report kind=ready-local", "w-a"), say(31, "event=re-instructed agent=w-a terminal=W1"), say(39, "event=report kind=ready-local", "w-a"),
      say(59, "event=merged pr=https://example.test/o/r/pull/7"), say(60, "event=settled result=succeeded"), say(60, "event=reaped agent=w-a")],
    r1: [say(20, "event=dispatched agent=r-a kind=claude-code terminal=R1"), say(29, "event=report kind=done\n\nVerdict: request_changes", "r-a")],
    r2: [say(40, "event=re-instructed agent=r-a terminal=R1"), say(49, "event=report kind=done\n\nVerdict: approve", "r-a")],
    b: [say(300, "event=dispatched agent=w-b kind=codex terminal=W2")], e1: [],
  },
};
const terms = [{ address: "O", state: "live", status: "idle", labels: {} }, { address: "W2", name: "w-b", state: "live", status: "working", labels: { orch: "O" } }];

// ----- the list
const empty = { ...epic, id: "e2", title: "orch: gone", status: "closed", metadata: { session: "Q" } }, bare = { ...empty, id: "e3", title: "orch: dropped", status: "open", created_at: at(5) };
const acts = { a: { last: m(60), harness: "pi", lastTaskEvent: "event=settled result=succeeded" }, b: { last: m(300), harness: "codex" }, r1: { last: m(29), harness: "claude-code" }, r2: { last: m(49), harness: null } };
const rows = listSessions({ rows: [epic, a, b, c, r1, r2, empty, bare], acts, terms, now: m(310) });
assert.deepEqual(rows.map((r) => r.id), ["e3", "e1"], "newest first; a closed epic without beads is left out");
const [none, live] = rows;
assert.deepEqual([none.state.text, none.beads.length], ["No beads", 0]);
assert.deepEqual([live.title, live.repo, live.live, live.done, live.beads.length, live.state.text], ["tidy-keys", "demo", true, 1, 3, "1 agent working"]);
assert.deepEqual(live.about.lines[0], { text: "Title b", state: "run" }, "what is being worked on comes first");
assert.deepEqual(live.kinds.map((k) => [k.role, k.harness, k.n]), [["worker", "pi", 1], ["worker", "codex", 1], ["reviewer", "claude", 2]], "a reused reviewer keeps its harness");
assert.equal(listSessions({ rows: [epic, a, b, c], acts, terms: [], now: m(310) })[0].state.text, "2 beads left open");
assert.equal(listSessions({ rows: [epic, a, { ...b, metadata: { blocked_reason: "needs-user" } }], acts, terms, now: m(310) })[0].state.text, "Waiting for you");

const old = bead("old", { status: "closed", closed_at: at(65), metadata: { ending: "replaced" } });
const ended = listSessions({ rows: [epic, a, old], acts, now: m(310) })[0];
assert.deepEqual([ended.done, ended.counted, ended.progress], [1, 1, "all done · 1 replaced"]);
assert.equal(listSessions({ rows: [epic, a], now: m(310) })[0].state.text, "Closed");
const legacy = listSessions({ rows: [epic, a, ...Array.from({ length: 10 }, (_, i) => bead(`closed-${i}`, { status: "closed" }))], acts })[0];
assert.deepEqual([legacy.counted, legacy.progress], [1, "all done · 10 closed"]);
const batch = bead("batch", { status: "closed", metadata: { batch: "true" } });
const canceled = { ending: "canceled" };
const grouped = (metadata) => listSessions({ rows: [epic, batch, { ...a, parent: batch.id, metadata }, { ...old, parent: batch.id, metadata: canceled }], acts })[0];
assert.equal(grouped({}).progress, "all done · 1 canceled");
assert.equal(grouped(canceled).progress, "2 canceled");
const past = openSession({ session: { ...session, beads: [a, b, c, old] }, terms, live: true, now: m(310) });
assert.equal(past.at(m(61)).sum.progress, "1/4 done");
assert.equal(past.at(m(66)).sum.progress, "1/3 done · 1 replaced");

// One conversation can resume on a new terminal with an older epic still visible in replay.
const owned = { ...epic, metadata: { session: "conv-demo" } };
const closed = { ...owned, id: "past", status: "closed" };
const resumed = { address: "new", state: "live", labels: { "orch-owner": "conv-demo" } };
const sessionsFor = (hosts) => listSessions({ rows: [owned, closed, { ...a, parent: "past" }, b], acts, terms: hosts, now: m(310) });
assert.deepEqual(sessionsFor([{ ...resumed, state: "finished", address: "old" }, resumed]).filter(r => r.live).map(r => r.id), ["e1"]);
assert.ok(sessionsFor([]).every(r => !r.live));
assert.ok(sessionsFor([resumed, { ...resumed, address: "other" }]).every(r => !r.live));
const replay = openSession({ session: { ...session, epic: { ...owned, status: "closed" } }, terms, now: m(310) });
assert.equal(replay.state(replay.agentsOf.b[0], replay.T1), "ended", "reused worker addresses cannot change history");

// ----- one session at any moment
const M = openSession({ session, terms, live: true, now: m(310) });
assert.deepEqual(M.order, ["a", "b", "c"]);
assert.deepEqual(M.edges, [["a", "b"], ["b", "c"]], "a link another path implies is left out");
const [wa] = M.agentsOf.a, [ra, rb] = M.agentsOf.a.filter((x) => x.role === "reviewer");
assert.deepEqual([wa.harness, ra.harness, rb.harness, ra.round, rb.round], ["pi", "claude", "claude", 1, 2]);
assert.deepEqual([0.5, 10, 25, 35, 100].map((t) => M.state(wa, m(t))), [null, "working", "idle", "working", "ended"]);
assert.equal(M.state(M.agentsOf.b[0], M.T1), "working", "now comes from the terminal");
assert.deepEqual([M.at(m(10)).sum.done, M.at(m(100)).sum.done], [0, 1]);
assert.equal(M.at(m(10)).by.a.turn, "worker");
assert.equal(M.at(m(100)).by.a.turn, "done");
assert.equal(M.handling(m(25)).get("a"), "reviewer");
assert.equal(M.orchNow(m(1)).at, "a");
assert.deepEqual(marks(M, M.agentsOf.a, m(100)).map((k) => [k.role, k.harness, k.n, k.state]), [["worker", "pi", 1, "ended"], ["reviewer", "claude", 2, "ended"]]);
assert.equal(agentLine(M, ra, m(100)), "Changes requested");
assert.equal(agentLine(M, rb, m(100)), "Approved");
// The axis folds the four quiet hours, and goes there and back.
assert.ok(M.ax(m(300)) - M.ax(m(60)) < 0.1);
for (const t of [1, 20, 59, 150, 300]) assert.ok(Math.abs(M.un(M.ax(m(t))) - m(t)) < 1000, `axis at ${t}`);
assert.deepEqual([M.ax(M.T0), M.ax(M.T1)], [0, 1]);

// ----- shapes
assert.deepEqual(graph(["x", "y"], { x: ["y"], y: ["x"] }).cols.flat().sort(), ["x", "y"], "a cycle still ends");
assert.deepEqual([...branchLanes(["a", "b", "c"], [["a", "c"], ["b", "c"]]).lane.values()], [0, 1, 0]);
assert.deepEqual(merged([[5, 0, 2, 9], [0, 0, 4, 9], [5, 0, 2, 9], [2, 0, 1, 9], [6, 0, 3, 9]]), [[0, 0, 4, 9], [5, 0, 4, 9]], "bars at one moment stay visible");
// The opened bead keeps its opened width when it also carries the orchestrator's label.
assert.equal(part(mapLayout(M, 900, 500, M.handling(M.T1), "b"), { W: 900, H: 500, focus: "b", size: { w: 372, h: 220 }, dock: "b" }).get("b").w, 372);
const boxes = part(mapLayout(M, 900, 500, M.handling(M.T1), "b"), { W: 900, H: 500, focus: "b", size: { w: 372, h: 220 } }), L = [...boxes.values()];
for (const [i, p] of L.entries()) for (const q of L.slice(i + 1)) assert.ok(Math.abs(p.x - q.x) >= (p.w + q.w) / 2 || Math.abs(p.y - q.y) >= (p.h + q.h) / 2, "cards never overlap");
assert.deepEqual([...laneLayout(M, 900, 500).boxes.keys()], M.order);
const tree = treeLayout(M.agentsOf.a, 400, 300, false);
assert.deepEqual(tree.rounds.map((r) => r.text), ["Round 1", "Round 2"]);
assert.ok(tree.chips[0].y < tree.chips[1].y && tree.chips[1].y < tree.chips[2].y);

// ----- words
assert.deepEqual([shortName({ role: "worker" }), shortName({ role: "reviewer", name: "r-abc-12-contracts" }), shortName({ role: "reviewer", name: "r-codex-abc-12-2" })], ["Worker", "Contracts review", "Reviewer 2"]);
assert.equal(gist({ description: "Linear ABC-1 (https://example.test/ABC-1). On a phone, `text` comes first." }), "On a phone, text comes first.");
assert.deepEqual([repoOf("/x/worktrees/demo/branch"), repoOf("/x/demo/")], ["demo", "demo"]);

console.log("fleet-session: ok");
