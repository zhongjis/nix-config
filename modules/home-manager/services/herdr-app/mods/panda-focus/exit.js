// Exiting an agent, one path for Settle, Snooze and Hibernate: which keys end each program, which session it was on,
// and proof that it ended. It shows nothing, labels nothing, saves nothing and closes no pane: callers act on the
// outcome.
//
// API
//   closable(a)                  A local agent that can be exited and resumed.
//   inspect(address)             The core's full view of a terminal; { state: "gone" } once removed; null when the core
//                                couldn't be asked.
//   resumeLineOf(k)              The line that resumes the agent running in `k` (an `hc get`), or undefined.
//   sessionOf(line)              The session a resume line names, or null.
//   jobsOf(k)                    Background jobs a terminal reports (Pi's `bg` label). 0 also means "unknown".
//   exitAgent(address, { turn, approved, cancelled })
//     turn: the turn the caller decided on, when it knows it. approved: { turn, jobs } the person agreed to stop.
//     cancelled(): asked before every key and while waiting.
//     -> { outcome: "exited", line, k }          ended, and `line` resumes the session it was on; k: as it was before.
//        { outcome: "approval", jobs, turn }     background jobs nobody agreed to stop.
//        { outcome: "work" }                     it, or a sub-agent, has work or needs the person.
//        { outcome: "cancelled" }                called off, and it is still running.
//        { outcome: "unconfirmed", ended }       no proof it ended, or (ended) no certain session.

import { agents, terminals, hc, exec, home, readTextFile } from "herdr";
import { descendants, kidStatus } from "./tree.js";

// How each agent exits from its prompt (checked by hand). Ctrl+D, unlike Ctrl+C, leaves an agent with an unsent draft
// running, its text untouched. Copilot is unchecked, so it keeps Ctrl+C.
export const EXIT = { "claude-code": ["ctrl+d", "ctrl+d"], pi: ["ctrl+d"], codex: ["ctrl+d"], copilot: ["ctrl+c", "ctrl+c"] };
// The resume line each prints then: Claude Code "Resume this session with: claude --resume <uuid>", Pi "To resume this
// session: pi --session <id>", Codex "To continue this session, run: codex resume <uuid>" (none before its first
// message), Copilot "Resume     copilot --resume=<uuid>".
const PRINTED = /claude --resume [0-9a-f-]{36}|pi --session [0-9a-zA-Z-]+|codex resume [0-9a-f-]{36}|copilot --resume=[0-9a-f-]{36}/g;
// A shell at its prompt, by the foreground process's name (a login shell's starts with "-").
export const SHELL = /^-?(zsh|bash|fish|sh|dash|nu)$/;
// How many times it looks for the end after the last key, a pause (0.3s) apart.
const LOOKS = 30;

export const pause = () => exec("sleep", ["0.3"]).catch(() => null);
export const closable = (a) => Boolean(EXIT[a.app]) && !a.address.includes("/");
export const jobsOf = (k) => Math.max(0, Number(k?.labels?.bg) || 0);
export const sessionOf = (line) => /(?:--resume[ =]|--session |\bresume )([0-9a-zA-Z-]+)/.exec(line ?? "")?.[1] ?? null;
// Codex must run with --no-daemon inside herdr-core, or its commands run outside it: its printed line gets the flag.
const resumeLine = (line) => line.replace(/^codex resume /, "codex --no-daemon resume ");

export async function inspect(address) {
  const r = await hc(["get", address, "--json"]).catch(() => null);
  // 3: the core's not_found.
  if (r?.code === 3) return { address, state: "gone", labels: {} };
  try {
    return r?.code === 0 ? JSON.parse(r.stdout) : null;
  } catch {
    return null;
  }
}

// Claude Code's session id is in ~/.claude/sessions/<its pid>.json, read again every time. Pi, Codex and Copilot label
// themselves (integrations/); a Pi or Codex started without its shim is read from its own arguments.
export async function resumeLineOf(k) {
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

export async function exitAgent(address, { turn, approved = null, cancelled = () => false } = {}) {
  const printed = async () => ((await hc(["read", address, "--lines", "80"]).catch(() => null))?.stdout ?? "").match(PRINTED) ?? [];
  const ended = (k) => k != null && (k.state !== "live" || SHELL.test(k.foreground?.name ?? ""));
  const first = await inspect(address);
  if (!first || ended(first) || !EXIT[first.status?.app]) return { outcome: "unconfirmed", ended: false };
  const { app } = first.status, since = turn ?? first.turn, known = await resumeLineOf(first);
  const old = new Set((await printed()).map(sessionOf));
  // Why the next key must not be sent, or null.
  const refusal = (k) => {
    if (k.foreground?.pid !== first.foreground?.pid || k.status?.app !== app) return { outcome: "unconfirmed", ended: false };
    const all = terminals(), listed = new Map(agents().map((a) => [a.address, a.status]));
    const under = descendants(all, address).map((x) => kidStatus(x, listed));
    if ((k.turn ?? since) !== since || !["idle", "done"].includes(k.status?.state)
      || under.some((s) => s === "working" || s === "blocked")) return { outcome: "work" };
    const jobs = jobsOf(k);
    if (jobs && !(approved?.turn === since && approved?.jobs === jobs)) return { outcome: "approval", jobs, turn: since };
    return cancelled() ? { outcome: "cancelled" } : null;
  };
  let sent = false, stopped = null;
  for (const [i, key] of EXIT[app].entries()) {
    if (i) await pause();
    const k = await inspect(address);
    if (sent && ended(k)) break;
    stopped = k ? refusal(k) : { outcome: "unconfirmed", ended: false };
    if (stopped) break;
    sent = true;
    const r = await hc(["keys", address, key]).catch(() => null);
    if (r?.code !== 0) { stopped = { outcome: "unconfirmed", ended: false }; break; }
  }
  if (!sent) return stopped;
  // A key went out, so it may end whatever stopped the rest: only the terminal says.
  let over = false;
  for (let i = 0; i < LOOKS && !over; i++) {
    await pause();
    over = ended(await inspect(address));
  }
  if (!over) return stopped ?? (cancelled() ? { outcome: "cancelled" } : { outcome: "unconfirmed", ended: false });
  // The session known before the keys. What it printed since only fills in for a missing one, or contradicts it.
  const fresh = (await printed()).filter((line) => !old.has(sessionOf(line))).at(-1);
  if (known && fresh && sessionOf(known) !== sessionOf(fresh)) return { outcome: "unconfirmed", ended: true };
  const line = known ?? (fresh && resumeLine(fresh));
  return line ? { outcome: "exited", line, k: first } : { outcome: "unconfirmed", ended: true };
}
