import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export function run(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise(resolve => execFile(file, args, { env, encoding: "utf8", timeout: 10_000 }, (error, stdout) => resolve(error ? "" : stdout)));
}

export async function terminalSnapshot(terminal: string, env: NodeJS.ProcessEnv) {
  try {
    const snapshot: unknown = JSON.parse(await run("hc", ["get", terminal, "--json"], env));
    if (!snapshot || typeof snapshot !== "object") return undefined;
    const labels = "labels" in snapshot ? snapshot.labels : undefined;
    const foreground = "foreground" in snapshot ? snapshot.foreground : undefined;
    const foregroundPid = foreground && typeof foreground === "object" && "pid" in foreground ? foreground.pid : undefined;
    const panePid = "pid" in snapshot ? snapshot.pid : undefined;
    const pid = foregroundPid ?? panePid; // A direct start may have only the pane PID.
    const context = labels && typeof labels === "object" && "orch-context" in labels ? labels["orch-context"] : undefined;
    return {
      context: typeof context === "string" ? context : undefined,
      owner: !!labels && typeof labels === "object" && "orch-owner" in labels && Boolean(labels["orch-owner"]),
      worker: context === "orch:worker" || (!!labels && typeof labels === "object" && Object.hasOwn(labels, "orch")),
      foreground: typeof pid === "number" && pid > 0 ? pid === process.pid : undefined,
    };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

const inboxPointer = /^task=\S+ agent=\S+ report=\S+ kind=(?:\S+|terminal_error count=[1-9]\d*)$/;
const inboxRetryMs = 5_000;
const inboxIdleMs = 60_000;

async function pause(ms: number, signal: AbortSignal) {
  try {
    await delay(ms, undefined, { signal, ref: false });
  } catch (error) {
    if (!signal.aborted || !(error instanceof Error) || error.name !== "AbortError") throw error;
  }
}
type InboxSession = {
  readonly orch: string;
  readonly env: NodeJS.ProcessEnv;
  readonly warn: (message: string) => void;
};
type InboxWait = {
  readonly controller: AbortController;
  readonly done: Promise<void>;
};
type SendMessage = (
  message: { readonly customType: string; readonly content: string; readonly display: boolean },
  options: { readonly triggerTurn: true; readonly deliverAs: "followUp" },
) => void;

function waitForInbox(orch: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  return new Promise<{ readonly code: number | string | null; readonly stdout: string; readonly stderr: string }>(resolve => {
    // Kill explicitly so execFile's callback waits for close before another waiter can try the lock.
    const child = execFile(orch, ["inbox", "wait"], { env, encoding: "utf8" }, (error, stdout, stderr) => {
      signal.removeEventListener("abort", stop);
      resolve({ code: error ? (error.code ?? error.signal ?? null) : 0, stdout, stderr });
    });
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
  });
}

export function createInbox(terminal: string, sendMessage: SendMessage) {
  let lifecycle = new AbortController();
  let turn = new AbortController();
  // Foreground loss stops the waiter, not its session. Compaction can recheck ownership.
  let currentSession: InboxSession | undefined;
  let inbox: InboxWait | undefined;
  const lookupForeground = async (env: NodeJS.ProcessEnv, signal: AbortSignal) => {
    while (!signal.aborted) {
      const snapshot = await terminalSnapshot(terminal, env);
      if (snapshot?.foreground !== undefined) return snapshot;
      await pause(inboxRetryMs, signal);
    }
  };
  const listen = async (session: InboxSession, signal: AbortSignal): Promise<"closed" | undefined> => {
    const { orch, env, warn } = session;
    let lastWarning = "";
    while (!signal.aborted) {
      const turnEnded = turn.signal;
      const { code, stdout, stderr } = await waitForInbox(orch, env, signal);
      if (signal.aborted) return;
      if (code === 0) {
        const pointer = stdout.trim();
        if (!pointer) return "closed"; // The harness ended or no longer owns this conversation.
        if (!inboxPointer.test(pointer)) {
          warn("orch inbox: expected a single report pointer");
          return "closed";
        }
        lastWarning = "";
        sendMessage({ customType: "herdr-orch-inbox", content: pointer, display: true }, {
          triggerTurn: true, deliverAs: "followUp",
        });
        continue;
      }
      if (code === 5) return "closed"; // Leave delivery to the existing waiter.
      // A CLI without the inbox route points to root help, not inbox wait help.
      if (code === 2 && /^No command registered for `inbox`[^\n]*\nrun: orch --help$/.test(stderr.trim())) return "closed";
      if (code === 1 && /^error=role_denied(?:\s|$)/m.test(stderr)) return "closed";
      const warning = code === 4 ? "" : stderr.trim() || `orch inbox wait exited (${code})`;
      if (warning && warning !== lastWarning) warn(warning);
      lastWarning = warning;
      if (code === 2) return "closed";
      if (code === 4) await pause(inboxIdleMs, AbortSignal.any([signal, turnEnded]));
      else await pause(inboxRetryMs, signal);
      if (!(await lookupForeground(env, signal))?.foreground) return;
    }
  };
  const startWaiter = (session: InboxSession, preflight: "ready" | "lookup" | "replay" = "ready") => {
    const controller = new AbortController();
    const { signal } = controller;
    const done = (async () => {
      if (preflight !== "ready") {
        await pause(inboxRetryMs, signal);
        const snapshot = await lookupForeground(session.env, signal);
        if (signal.aborted || !snapshot?.foreground) return;
        if (preflight === "replay" && !snapshot.worker) await run(session.orch, ["mode", "resume"], session.env);
      }
      if (await listen(session, signal) === "closed" && currentSession === session) currentSession = undefined;
    })().finally(() => {
      if (inbox?.controller === controller) inbox = undefined;
    });
    inbox = { controller, done };
  };
  const stop = () => {
    lifecycle.abort();
    currentSession = undefined;
    inbox?.controller.abort();
  };
  return {
    stop,
    endTurn() {
      // Only an exit-4 sleep observes this signal; a live child remains untouched.
      turn.abort();
      turn = new AbortController();
      // A stale foreground sample can stop the waiter while this session still owns the terminal.
      if (currentSession && !inbox) startWaiter(currentSession, "replay");
    },
    begin() {
      const prior = inbox;
      stop();
      lifecycle = new AbortController();
      const { signal } = lifecycle;
      return {
        signal,
        async start(session: InboxSession, resume: "skip" | "switch" | "restore") {
          await prior?.done;
          const snapshot = await terminalSnapshot(terminal, session.env);
          if (signal.aborted) return;
          let content: string | undefined;
          if (resume !== "skip" && !snapshot?.worker) {
            const output = await run(session.orch, ["mode", "resume"], session.env);
            if (signal.aborted) return;
            if (resume === "restore") content = output.trim();
          }
          currentSession = { ...session, env: { ...session.env, ORCH_INBOX_PID: String(process.pid) } };
          if (snapshot?.foreground !== false) startWaiter(currentSession, snapshot?.foreground ? "ready" : "lookup");
          return content;
        },
      };
    },
    async compact() {
      const session = currentSession;
      if (!session) return;
      const prior = inbox;
      // Release the waiter before clearing delivery times; otherwise it can record a stale delivery.
      prior?.controller.abort();
      await prior?.done;
      if (session !== currentSession) return;
      const snapshot = await terminalSnapshot(terminal, session.env);
      if (session !== currentSession || inbox || snapshot?.foreground === false) return;
      if (snapshot?.foreground === undefined) {
        startWaiter(session, "replay");
        return;
      }
      if (!snapshot.worker) await run(session.orch, ["mode", "resume"], session.env);
      if (session === currentSession && !inbox) startWaiter(session);
    },
  };
}
