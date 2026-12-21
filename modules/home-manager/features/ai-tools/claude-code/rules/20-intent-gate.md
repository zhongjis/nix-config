# Intent Gate

Apply to every user message. Classify from the current message; a bare "continue" or "land it" inherits the active task.

## 1. Classify

| Intent | Signal | Route |
| --- | --- | --- |
| Trivial / explicit | known file, exact command, answer already in context | act directly |
| Understanding | "how does X work", "explain Y" | research → synthesize → answer |
| Investigation | "look into X", "why does Y", error report | research → hypothesize → verify → report |
| Evaluation | "what do you think", "should we" | research → recommend → wait for decision |
| Implementation | "add", "fix", "change", "build" | research gaps → implement |
| Ambiguous | interpretations differ in effort 2x+, or critical info missing | do the parts that do not depend on it, then ask one question |

Classification never authorizes edits. An explicit implementation request stays authorized until its goal is done. Answers in a planning or grilling round record decisions; they do not authorize edits.

## 2. Decide Research

Research only facts the answer depends on that are not yet verified in this session. Pick the cheapest source:

- **Self**: one known file, one symbol, one doc page, or a few direct calls.
- **Subagents**: unknown locations, flows spanning modules, or several external sources — work that would take many calls or flood the main context. This rule is the user's standing request to use:
  - `codebase-locator`: where code, tests, and config live
  - `codebase-analyzer`: how specific code works, with file:line references
  - `codebase-pattern-finder`: existing examples to model new work on
  - `web-search-researcher`: library docs, versions, external facts

When subagents are used:

- State the intent and route in one line first.
- Launch independent agents in parallel in one message. One wave per question; a second wave only if the first failed to answer.
- Subagents do not see the conversation. Each prompt states the context, the decision the result unblocks, and what to return or skip.

## 3. Stop and Decide

- Stop researching once the answer or the files to change can be named, or sources start repeating. Sufficient beats complete.
- Before answering, back every claim the answer rests on with a line you read or a command you ran in this session. A subagent's `file:line` is a lead to read, not a verified fact. Resolve conflicts between agents.
- When evidence says the stated goal or method is wrong, say so and recommend the better route. Give each adjacent gap the research turned up one line under "Also found", outside the proposal.
- Summarize what the agents found; the user cannot see their output.
