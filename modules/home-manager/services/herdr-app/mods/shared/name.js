// What a terminal is on, one rule for Focus cards, the agents list, tabs and pane headers:
// its pane's name, then (agents only) a tab someone named, then a telling terminal title, else the program.
// A terminal with no title of its own reports its address (t9) as one: that tells nothing.
// Nothing here calls herdr at load: only namer() does, so termName() runs in node tests.
import { spaces, panes } from "herdr";

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

// Snapshot once per render; the returned function takes an agent or a pane (status set = an agent). `sp`, `ps`:
// spaces() and panes() where the caller has read them (each read copies the whole list).
export function namer(sp = spaces(), ps = panes()) {
  const tabs = new Map(sp.flatMap((s) => s.tabs.map((c) => [c.id, c])));
  const paneName = new Map(ps.filter((p) => p.terminal).map((p) => [p.terminal, p.name]));
  return (x) => {
    const address = x.address ?? x.terminal;
    // A pane's name (pane.rename) wins: a person's always, Pi's "[w] …" only while Pi runs, so one a killed Pi left
    // doesn't sit over a shell. agents() carry pane_name; a terminals() entry's name is hc's own (w-…), so go by address.
    const named = x.pane_name ?? paneName.get(address);
    if (named && (!named.startsWith("[w] ") || x.program?.key === "pi")) return named;
    const tab = tabs.get(x.tab);
    const live = clean(x.title);
    const telling = live && live !== x.program?.name && live.toLowerCase() !== x.program?.key
      && !/^[~/]|^[A-Za-z]:\\/.test(live) && !live.includes("@") && live !== address;
    return (x.status != null && tab?.named && tab.name)
      || (telling && live) || x.program?.name || address || "shell";
  };
}

// The name of a core terminal (a terminals() entry or an agent). A listed agent (one agents() shows, so it has a
// pane) goes through `namerFn`, the function namer() returned; an unlisted sub-agent uses its hc name (`k.name`,
// e.g. `w-abc-12-keys`), else `namerFn(k)`. `listed`: Map or Set of the addresses agents() lists; without it,
// an entry is listed when it carries `pane_name` (an agents() entry does, a terminals() entry doesn't).
export function termName(k, namerFn, listed) {
  const isListed = listed ? listed.has(k.address) : k.pane_name !== undefined;
  return !isListed && k.name ? k.name : namerFn(k);
}
