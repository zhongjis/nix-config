// Closed conversations: agents that were exited (Settle, Snooze) or lost in a reboot, kept so a click resumes them.
// This owns the list (shared "panda-focus.closed", newest first) from saving a row to forgetting it.
//
// Row: { key, title, space, cwd, program, argv, at, from?, wake?, starting? }
//   from      the terminal it ran in. wake: when a snoozed one is due (ms); without it the row is a settled one.
//   starting  when a launch reserved it (ms). It is forgotten only once a live terminal is on its session, and free
//             again when none is after RESUMING.
//
// API
//   closedRows()                 Every row. isNapping(r, now), isDue(r, now), isStarting(r, now): what one is.
//   saveClosed(row)              Puts it on top, replacing a row of the same session.
//   forgetClosed(keys)           Drops rows by key.
//   settleClosed(r, now)         A snoozed row without its reminder: a settled one.
//   launchClosed(r)              Resumes it, or focuses the terminal already on its session. Twice does nothing.
//   confirmLaunches(now)         Forgets the rows whose session is up, and frees (and reports) those that never came.

import { terminals, spaces, run, exec, notify, shared, setShared } from "herdr";
import { SHELL, sessionOf } from "./exit.js";

const CLOSED = "panda-focus.closed";
// How long a resumed agent gets to come up before it counts as failed (ms).
export const RESUMING = 90000;
// A terminal that was just exited may still look alive in terminals() for this long (ms).
const LEAVING = 10000;

export const closedRows = () => shared(CLOSED) ?? [];
export const isStarting = (r, now) => r.starting != null && now - r.starting < RESUMING;
export const isNapping = (r, now) => r.wake > now;
export const isDue = (r, now) => r.wake != null && r.wake <= now;
const write = (next) => setShared(CLOSED, next);
const session = (r) => sessionOf((r.argv ?? []).join(" "));

export function saveClosed(row) {
  const id = session(row);
  write([row, ...closedRows().filter((x) => x.key !== row.key && !(id && session(x) === id))]);
}

export function forgetClosed(keys) {
  const gone = new Set(keys);
  write(closedRows().filter((x) => !gone.has(x.key)));
}

const change = (key, set) => write(closedRows().map((x) => (x.key === key ? { ...x, ...set } : x)));

export const settleClosed = (r, now) => change(r.key, { wake: undefined, at: now });

// The live terminal whose agent is on the row's session: its label says so, or, before an agent labels itself (Codex
// waits for its first message), its arguments once it reports a status.
function hostOfRow(r, now) {
  const id = session(r);
  if (!id) return null;
  return terminals().find((t) => {
    if (t.state !== "live" || t.address.includes("/") || SHELL.test(t.foreground?.name ?? "")) return false;
    if (t.address === r.from && now - r.at < LEAVING) return false;
    const labelled = sessionOf(t.labels?.resume);
    return labelled ? labelled === id : Boolean(t.status) && sessionOf((t.foreground?.argv ?? t.argv ?? []).join(" ")) === id;
  }) ?? null;
}

export async function launchClosed(r) {
  const now = Date.now(), saved = closedRows().find((x) => x.key === r.key);
  if (saved && isStarting(saved, now)) return;
  const host = hostOfRow(r, now);
  if (host) {
    forgetClosed([r.key]);
    run("agent.focus", { terminal: host.address });
    return;
  }
  // Reserved before anything is awaited. An Undo may bring a row that was never saved, or was cleaned up: it is kept too.
  if (saved) change(r.key, { starting: now });
  else saveClosed({ ...r, starting: now });
  const there = r.cwd && (await exec("test", ["-d", r.cwd]).catch(() => ({ code: 1 }))).code === 0;
  if (!there) {
    change(r.key, { starting: undefined });
    notify({ title: "Can't resume", body: `${r.title}: its folder is gone (${r.cwd ?? "unknown"}).`, level: "error" });
    return;
  }
  // Pi resumes only in its own folder; the space may be gone since.
  if (spaces().some((s) => s.id === r.space)) run("tab.new", { space: r.space, folder: r.cwd, argv: r.argv });
  else run("space.new", { folder: r.cwd, argv: r.argv });
}

export function confirmLaunches(now) {
  for (const r of closedRows()) {
    if (r.starting == null) continue;
    if (hostOfRow(r, now)) forgetClosed([r.key]);
    else if (!isStarting(r, now)) {
      change(r.key, { starting: undefined });
      notify({ title: "Couldn't resume the agent", body: `${r.title}: it didn't start, so it's kept. Click it to try again.`, level: "error" });
    }
  }
}
