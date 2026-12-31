# Spec: putting Herdr agents away (settle, snooze, hibernate)

Status: built. The code is `exit.js`, `closed.js` and `main.js` in the `panda-focus` mod.

Terms used here:

- **Settled**: the person is done with an agent. It exits at once and leaves a closed conversation.
- **Snoozed**: the person wants an agent back at a chosen time.
- **Hibernated**: an orchestrator's idle worker exited by itself to free memory.
- **Closed conversation**: a saved row that can resume an exited agent.
- **Worker**: an agent that an orchestrator started, including reviewers.

## Problem Statement

Snoozing an agent only hides it. The agent keeps running and keeps its memory until it wakes.

Settling and hibernating do exit an agent, but each has its own copy of the exit steps, and the copies protect different things. These failures were reproduced against the test fixture before the change:

- Settle keeps sending exit keys after the agent starts working. Hibernate stops.
- Settle and hibernate both ignore a background job that Pi has reported.
- Claude Code and Codex exit even with an unsent draft, and the draft is lost.
- A second Settle press clears the label but the agent still closes.
- Double-clicking a closed conversation starts it twice.
- A closed conversation is deleted before its launch is known to work.
- If screen reads and exit keys fail, Settle can save an older session's resume command and close the pane.
- A worker is listed as hibernated even when its resume command could not be saved.
- After a reboot, a resume command that cannot be sent leaves no row to retry from.
- Settling a worker from the sidebar saves its resume command without its task identity.

## Solution

Snooze closes the agent, as Settle does, and shows its card again at the chosen time. One click resumes the conversation, including an orchestrator with its tasks and waiting reports.

If a background job is known to be running, Settle and Snooze show a warning and let the person decide. Hibernation has nobody to ask, so it leaves that worker running.

Settle, Snooze and Hibernate keep their own rules. They share one way to exit an agent. Settle, Snooze and reboot recovery share one owner for closed conversations.

## User Stories

### Settle and Snooze

1. As the user, I want Snooze to close the agent, so that a conversation I am not using holds no memory.
2. As the user, I want a snoozed conversation to come back at the time I chose, so that I do not have to remember it.
3. As the user, I want to wake a snoozed conversation early, so that I can continue sooner than planned.
4. As the user, I want a conversation that came due while Herdr was closed to appear when I open Herdr, so that a missed time does not lose it.
5. As the user, I want snoozed conversations to survive a reboot, so that they are as safe as settled ones.
6. As the user, I want a due conversation to appear as a card at the top of Active, so that I notice it without losing keyboard focus.
7. As the user, I want to settle a snoozed conversation, so that I can stop its reminder and still keep it.
8. As the user, I want the Snoozed shelf to show when each conversation returns, so that I can plan around it.
9. As the user, I want Clean up to leave snoozed conversations alone, so that clearing Settled never removes a reminder.
10. As the user, I want Settle to stay immediate, so that closing an agent does not wait on a timer.

### Warnings and refusals

11. As the user, I want a warning before I close an agent with a background job, so that I do not stop work by accident.
12. As the user, I want the warning to give the number of jobs and say they will not restart, so that I can make an informed choice.
13. As the user, I want Cancel to leave everything unchanged, so that opening the warning has no cost.
14. As the user, I want my approval to cover only the jobs I was shown, so that new work is not stopped on old permission.
15. As the user, I want Settle and Snooze refused while the agent or a sub-agent is working or needs me, so that live work is never interrupted.
16. As the user, I want a refusal to say why, so that I know what to do next.
17. As the user, I want one warning when Clean up includes agents with background jobs, so that I do not answer a dialog for each one.

### Exit

18. As the user, I want an exit to stop when new work arrives, so that the agent can continue.
19. As the user, I want a second Settle press or Undo to cancel an exit in progress, so that a mistake is easy to reverse.
20. As the user, I want an agent that already exited before I cancelled to reopen once, so that cancelling always gives me the conversation back.
21. As the user, I want a pane to close only after the agent has exited, so that an unfinished exit never costs me the conversation.
22. As the user, I want the saved command to match the session that was running, so that I never resume an older conversation.
23. As the user, I want an agent with an unsent draft to stay open, so that my text is not lost.
24. As the user, I want to be told when an agent could not be closed, so that I know it is still using memory.

### Resume

25. As the user, I want a double-click to start one conversation, so that two copies never run.
26. As the user, I want clicking a conversation that is already running to take me to it, so that I do not get a duplicate.
27. As the user, I want a failed launch to keep its row, so that I can try again.
28. As the user, I want a conversation whose folder is gone to keep its row and say so, so that I can restore the folder.
29. As the user, I want a failed resume after a reboot to leave a row, so that the conversation is not left only in scrollback.

### Orchestrators and workers

30. As the user, I want to snooze an orchestrator whose workers are idle, so that a waiting project holds less memory.
31. As the user, I want a resumed orchestrator to keep its settings and tasks, so that it continues the same work.
32. As the user, I want reports that arrived while an orchestrator was closed to be delivered when it resumes, so that no result is missed.
33. As the user, I want Snooze refused for an orchestrator that cannot be recovered, so that I do not lose its session.
34. As the user, I want the sidebar to refuse Settle and Snooze for workers, so that a worker never returns without its task identity.
35. As an orchestrator, I want hibernated workers revived through my own checks, so that a reassigned task is not resumed by the wrong agent.
36. As an orchestrator, I want a worker with a known background job to stay running, so that its job can finish.
37. As an orchestrator, I want a worker listed as hibernated only when it can be revived, so that I do not wait on an unusable one.

## Implementation Decisions

### Agent exit module

- One module owns the exit keys, recognition of resume commands, the Codex command change, and the sequence of reading, sending keys and waiting. Settle, Snooze and Hibernate call it.
- The caller supplies the agent, a way to cancel, and any approval to stop background jobs. The module returns one outcome: exited with a verified resume command, needs approval with the job count, stopped because work started, cancelled, or could not confirm.
- Claude Code, Pi and Codex are exited with Ctrl+D. It ends them only from an empty prompt, so a draft keeps the agent open. Ctrl+C clears or discards the draft. Copilot was not available to check and keeps Ctrl+C.
- The module does not show messages, write labels, save rows or close panes. Callers do that according to the outcome.
- Immediately before every key, it checks that the same agent is in front, its turn has not changed, neither it nor a sub-agent is working or needs the person, the background jobs are covered by the approval, and nothing cancelled the exit. A failed check of the terminal stops the exit.
- An exit is proven by the terminal finishing or returning to its original shell. Text on the screen never proves an exit.
- The saved session comes from the resume label recorded before the first key. New printed text is used when there is no label. A match count is not evidence. If the evidence conflicts or is missing, the outcome is "could not confirm".
- After a key has been sent, the module keeps observing even if the person cancels, so that an agent that exits anyway can be reopened once.

### Closed conversation module

- One module owns every closed conversation: saving, listing, reserving for launch, launching, confirming and forgetting. Settle, Snooze, Undo, search, Clean up and reboot recovery all use it.
- Launching reserves the row before any waiting, so repeated clicks do nothing. The row shows that it is starting.
- If a live terminal already has the same session, launching focuses it.
- A row is forgotten only when a live terminal reports the same session. After 90 seconds without that, the row is available again and the person is told. This matches the wait that reboot recovery uses today.
- Reboot recovery saves a row as soon as sending the resume command fails.
- A row can hold a wake time. Rows without one behave as they do today, so existing saved rows need no migration.

### Snooze

- Snooze exits the agent and saves a closed conversation with the wake time. The Snoozed shelf lists these rows, and Settled Clean up excludes them.
- Checking for due rows does not depend on live agents. It runs when Herdr opens and on the existing minute check.
- A due conversation returns as a card and starts when clicked. It does not start by itself. This uses no memory, takes no focus and cannot launch twice from two windows. An orchestrator reads its waiting reports only after the click.
- Snooze has no grace period before the exit.
- Agents that are already snoozed when this ships keep today's behavior until they wake.
- An agent that the sidebar cannot exit, such as Agy, Grok or an agent on another machine, is hidden while running, as today. The same happens when an exit could not be confirmed, with a message that the agent is still running.
- Pinned agents still cannot be snoozed.

### Background jobs

- A positive job count that Pi reports requires approval. A missing count means "unknown", not "safe".
- The warning reads: "2 background jobs are running. Closing this agent may stop them, and they won't restart when it wakes." Its buttons are Cancel and Close anyway. Settle's version ends at "may stop them."
- If the turn or the job count changes after the warning opens, the approval no longer applies and the exit stops.
- The first version warns for Pi only. Claude Code and Codex report no jobs, so they close without a warning. For Settle this is unchanged. For Snooze it is a new risk, because Snooze leaves agents running today.

### Orchestrators and workers

- An orchestrator bound to its conversation can be snoozed. Its identity comes from the session, its settings are stored outside the terminal, and the existing session hooks reconnect it on resume.
- An orchestrator bound only to its terminal cannot be snoozed.
- The sidebar refuses Settle, Snooze and the closing part of Clean up for workers. Copying a worker's environment into a closed conversation is not a substitute, because it skips the ownership and assignment checks.
- Hibernation keeps its rules: five idle minutes, workers marked for it, never Codex. It gains the background job check.
- A worker is published as hibernated only after its resume command is saved and its terminal has finished. A published worker is removed only when it is confirmed to be gone, not after one failed read.
- Reviving a worker stays in its own module and goes through the orchestrator's checks. The older launch checks stay.

## Testing Decisions

- There is one test seam: the existing sidebar fixture, which loads the real mod with a stand-in for Herdr and `hc`. Both new modules are tested through it. No new seam is added.
- A good test performs what the person does (press Settle, choose a snooze time, click a row, let time pass) and checks what is visible: keys sent, panes closed, rows kept, launches made, messages shown. New tests do not call private methods.
- The first tests reproduce each failure in the Problem Statement and fail on today's code.
- Exit tests cover: work starting between keys, a sub-agent becoming blocked, a job starting after approval, failed reads, failed keys, old resume text on screen, text scrolling away, an unsent draft, and cancelling before and after a key.
- Closed conversation tests cover: double-click, an already running session, a missing folder, a launch that never appears, an unrelated launch at the same moment, and a failed send after a reboot.
- Snooze tests cover: waking on time, waking early, a time that passed while Herdr was closed, settling a snoozed row, Clean up leaving it alone, and each refusal.
- Prior art: the current sidebar tests for settling, snoozing, Undo, reboot recovery and hibernation. Existing revive tests must keep passing unchanged.
- One live check is required before Snooze ships: snooze and resume a throwaway orchestrator with one live worker. The session is the same, exactly one agent process runs, and a report sent while it was closed is delivered.

## Out of Scope

- Detecting background jobs in Claude Code and Codex. Child processes are a possible signal, but helpers such as MCP servers could cause false warnings. Test this on throwaway agents first.
- Starting a due conversation without a click.
- Exiting Agy or Grok from the sidebar.
- Removing the older launch checks for workers.
- Sharing the few repeated lines that report a revive's result in the Agents panel and the sub-agents popup.
- Merging the three rules, or merging closed conversations with hibernated workers.
- Changes to Herdr itself or to the `orch` CLI.

## Plan

1. **Exit.** Add failing tests, build the exit module, and move Settle and Hibernate onto it. Add the job warning, cancellation and the worker refusal.
2. **Closed conversations.** Add failing tests, build the module, and move Settle, Undo, search, Clean up and reboot recovery onto it.
3. **Hibernation records.** Publish and remove workers only on confirmed facts.
4. **Snooze.** Add the wake time, the due card and the refusals. Run the live check.

Steps 1 to 3 are useful without step 4.

## Further Notes

- Memory measured on 30 December 2026: four snoozed agents used about 150 MB together, while one working Codex agent used about 2.9 GB. The main benefit of steps 1 to 3 is safety, not memory.
- Live check on 30 December 2026: a throwaway Pi orchestrator with one live worker was refused a snooze while the worker worked, exited, and resumed after its wake time through the app. It kept its session and orchestrator identity, ran as one process, and received a report sent while it was closed.
- Known limit: `orch` does not move a conversation while its old terminal still exists. If a pane cannot be closed after the exit, the orchestrator resumes without its identity until that pane is closed.
- Known limit: Herdr's shared state keeps the latest write, so two windows that click the same row at the same moment could still launch it twice.
- The design was reviewed independently by a Codex model, which moved process-based exit proof into the first step and rejected removing the older launch checks.
