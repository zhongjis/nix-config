// Loaded per launch: inside Herdr terminals the `pi` shim passes this file with `-e`.
// Labels this Pi's herdr-core terminal with the line that resumes its session (`resume=pi --session <id>`),
// so panda-focus can bring it back after a reboot. Runs again on /new and /resume. Does nothing outside herdr-core.
// It also labels the current model (`model=<provider>/<id>`), refreshed on every model switch.
// After a compaction, `orch-context=orch:<role>` runs `orch epic context` (orchestrator) or `orch agent context` (worker); a script path runs that script.
// After /new, an `orch:orchestrator` terminal runs `orch epic stop`: a new session ends orchestrator mode.
// Its output comes back in context on the next turn, since compaction summarizes the session's state away.
// A script that is missing or not executable is named instead.
// The foreground TUI runs the one-shot inbox outside background jobs. Only orch decides who receives reports.
// @ts-nocheck

import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { createInbox, run, terminalSnapshot } from "./pi-inbox.ts";

// Resolve orch with Node filesystem checks; herdr-app mods (revive.js) lack them and probe through exec.
const executable = candidate => {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const findOrch = (env) =>
  [
    ...env.PATH.split(":").map((dir) => `${dir || "."}/orch`),
    `${env.HOME}/.nix-profile/bin/orch`, `/etc/profiles/per-user/${env.USER}/bin/orch`,
  ].find(executable);

const contextLabel = async (terminal, env) => (await terminalSnapshot(terminal, env))?.context;

export default function (pi) {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal) return;
  // `hc` lives in ~/.local/bin, which a terminal's PATH may lack.
  const env = { ...process.env, PATH: process.env.PATH ?? "" };
  if (!env.PATH.split(":").some(dir => executable(`${dir || "."}/hc`))) env.PATH += `:${env.HOME ?? homedir()}/.local/bin`;
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID", "COPILOT_AGENT_SESSION_ID"]) delete env[key];
  let isTui = false;
  const inbox = createInbox(terminal, (message, options) => pi.sendMessage(message, options));
  const runningBg = new Set();
  const terminalBg = new Set();
  let bgWrite = Promise.resolve();
  const labelBg = () => {
    const value = runningBg.size > 0 ? `bg=${runningBg.size}` : "bg=";
    bgWrite = bgWrite.then(() => run("hc", ["label", terminal, value], env));
  };
  let resumed = "";
  let compacted = false;
  pi.on("session_start", async (event, ctx) => {
    const { signal, start } = inbox.begin();
    // Headless runs (RPC, JSON, print) inherit the terminal id from their parent; only the TUI owns the pane.
    isTui = ctx?.mode === "tui";
    if (!isTui) return;
    // A new session ends orchestrator mode, as --off does; worker terminals are left alone.
    resumed = "";
    compacted = false;
    let switchOwner = false;
    if (event?.reason === "new") {
      const snapshot = await terminalSnapshot(terminal, env);
      if (signal.aborted) return;
      if (snapshot?.owner) {
        switchOwner = true;
      } else if (snapshot?.context === "orch:orchestrator") {
        const orch = findOrch(env);
        const legacy = { ...env };
        for (const key of ["PI_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"]) delete legacy[key];
        if (orch) await run(orch, ["epic", "stop"], legacy);
      }
    }
    runningBg.clear();
    terminalBg.clear();
    labelBg();
    let id;
    try {
      id = ctx?.sessionManager?.getSessionId?.();
    } catch {
      return;
    }
    labelModel(ctx?.model);
    if (typeof id !== "string" || !id) return;
    env.PI_SESSION_ID = id;
    const labeled = await new Promise(resolve => execFile("hc", ["label", terminal, `resume=pi --session ${id}`], { env }, error => resolve(!error)));
    if (signal.aborted) return;
    if (!labeled) {
      ctx.ui?.notify?.("Herdr can't resume this session after a reboot: hc label failed", "warning");
      return;
    }
    const orch = findOrch(env);
    if (!orch) return;
    const content = await start({
      orch, env, warn: message => ctx.ui?.notify?.(message, "warning"),
    }, switchOwner ? "switch" : event?.reason === "new" ? "skip" : "restore");
    if (!signal.aborted && content !== undefined) resumed = content;
  });

  // Best effort: `model=<provider>/<id>` lets an orchestrator read this Pi's model family without the screen.
  // Restoring a session fires no model_select, so session_start labels the restored model too.
  const labelModel = (model) => {
    if (model?.provider && model?.id) execFile("hc", ["label", terminal, `model=${model.provider}/${model.id}`], { env }, () => {});
  };
  pi.on("model_select", (event, ctx) => {
    if (ctx?.mode === "tui") labelModel(event?.model);
  });

  // Track pi-simple-background-tasks via its public tool_result + terminal event (zero vendoring).
  pi.events?.on?.("pi-background-tasks:terminal:v1", (data) => {
    const id = data?.task?.id;
    if (!isTui || typeof id !== "string") return;
    terminalBg.add(id);
    if (runningBg.delete(id)) labelBg();
  });
  pi.on("tool_result", (event) => {
    if (!isTui || event?.toolName !== "bg_run" || event?.isError) return;
    const task = event?.details?.task;
    if (typeof task?.id === "string" && task.status === "running" && !terminalBg.has(task.id)) {
      runningBg.add(task.id);
      labelBg();
    }
  });
  pi.on("session_shutdown", () => {
    inbox.stop();
    if (!isTui) return;
    runningBg.clear();
    labelBg();
  });

  pi.on("agent_end", inbox.endTurn);

  // Best effort: a missing label, script or hc only loses the reminder.
  pi.on("session_compact", async () => {
    compacted = true;
    await inbox.compact();
  });
  pi.on("before_agent_start", async () => {
    if (resumed && !compacted) {
      const content = resumed;
      resumed = "";
      return { message: { customType: "herdr-orchestrator-state", content, display: false } };
    }
    resumed = "";
    if (!compacted) return;
    compacted = false;
    const script = await contextLabel(terminal, env);
    if (!script) return;
    if (script === "orch:orchestrator" || script === "orch:worker") {
      const orch = findOrch(env);
      if (!orch) return;
      const content = (await run(orch, script === "orch:worker" ? ["agent", "context"] : ["epic", "context"], env)).trim();
      if (content) return { message: { customType: "herdr-orchestrator-state", content, display: false } };
      return;
    }
    let runnable = true;
    try {
      // A directory passes X_OK too: only a runnable file counts.
      if (!statSync(script).isFile()) throw new Error("not a file");
      accessSync(script, constants.X_OK);
    } catch {
      runnable = false;
    }
    const content = runnable
      ? (await run(script, [], env)).trim()
      : `Orchestrator context script missing: ${script}. Run orch epic status --live before acting.`;
    if (content) return { message: { customType: "herdr-orchestrator-state", content, display: false } };
  });
}
