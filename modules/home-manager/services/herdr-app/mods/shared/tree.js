// An agent with the sub-agents it started, one reading for Focus cards, the agents list, tabs and pane headers:
// stuck itself needs the person; an agent waiting on sub-agents, working or stuck, is still at work, even with an
// unread reply (they report to it, so the next move isn't the person's); else its own word. A stuck sub-agent
// with a pane asks on its own card.
// One source here, linked into each mod that uses it; Nix copies it into each mod folder (Herdr refuses imports
// from outside a mod's folder).

// A sub-agent's own word: a sub-agent without a pane isn't in agents(), so its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
export const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};

// An orchestrator's mark: a pane, tab or title named "[o] …" (any case), the orchestration skill's convention.
export const isOrchName = (s) => /^\[o\]/i.test(String(s ?? ""));

export function ownerOf(all, address) {
  return all.find((k) => k.address === address)?.labels?.["orch-owner"] || address;
}

// The live terminal of each conversation, null when several claim it; worked out once per list, as `families` below.
const hosts = new WeakMap();
export function hostOf(all, owner) {
  if (!owner?.startsWith("conv-")) return owner;
  let host = hosts.get(all);
  if (!host) {
    hosts.set(all, host = new Map());
    for (const k of all) {
      const own = k.labels?.["orch-owner"];
      if (own && (k.state ?? "live") === "live") host.set(own, host.has(own) ? null : k.address);
    }
  }
  return host.get(owner) ?? null;
}

export function parentOf(all, child) {
  const owner = child.labels?.orch;
  return owner?.startsWith("conv-") ? hostOf(all, owner) ?? owner : child.parent;
}

// Live sub-agents by parent, worked out once per terminals() list: a render asks about every agent it draws. Each
// terminals() call gives a new list, so one already looked at never changes.
const families = new WeakMap();
function childrenIn(all) {
  let family = families.get(all);
  if (!family) {
    families.set(all, family = new Map());
    for (const k of all) {
      if (k.state !== "live") continue;
      const parent = parentOf(all, k);
      if (family.has(parent)) family.get(parent).push(k);
      else family.set(parent, [k]);
    }
  }
  return family;
}

// Live sub-agents of `addr`, all the way down.
export function descendants(all, addr) {
  return (childrenIn(all).get(addr) ?? []).flatMap((k) => [k, ...descendants(all, k.address)]);
}

// Its own word with what's under it: needing the person first, then busy or waiting on sub-agents it will hear
// back from, else its own. No word of its own: no agent, whatever it started.
export function treeStatus(own, kids) {
  if (own == null) return own;
  if (own === "blocked") return "blocked";
  return kids.some((s) => s === "working" || s === "blocked") ? "working" : own;
}

// Snapshot once per render, like namer(): what's under each address, as words.
export function subAgents(agentList, all) {
  const listed = new Map(agentList.map((a) => [a.address, a.status]));
  return (addr) => descendants(all, addr).map((k) => kidStatus(k, listed));
}
