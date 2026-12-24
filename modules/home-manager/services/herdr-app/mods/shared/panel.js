// The Agents panel over the whole work area: Fleet view. Expanded means the layout hides `main` (the tab's terminals)
// and gives the right panel its room; that is the only state, so a restart or another mod's click can't disagree.
//
// API
//   findNode(node, id)     A layout node by id, in layout()'s tree (clicks included: a stack's child is its `active`).
//   panelShows(root, id)   Whether the right panel shows, with this block picked.
//   isExpanded(root)       Whether Fleet view has the work area.
//   expand() / collapse()  Go there and back; collapse gives the panel the width it had.
import { layout, run, shared, setShared } from "herdr";

const MAIN = "main", PANEL = "panel", BODY = "panel-body", SELF = "fleet", WIDTH = "fleet.width";

export function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of Array.isArray(node.children) ? node.children : []) { const f = findNode(c, id); if (f) return f; }
  return null;
}

export function panelShows(root, id) {
  const body = findNode(root, BODY);
  const active = body?.active ?? (Array.isArray(body?.children) ? body.children[0]?.id : null);
  return findNode(root, PANEL)?.hidden !== true && active === id;
}

export const isExpanded = (root) => findNode(root, MAIN)?.hidden === true;

export function expand() {
  const root = layout();
  if (!findNode(root, MAIN)) return;
  run("layout.select", { stack: BODY, child: SELF });
  run("layout.show", { id: PANEL });
  if (isExpanded(root)) return;
  const px = Number(findNode(root, PANEL)?.size?.px);
  if (px > 0) setShared(WIDTH, px);
  run("layout.hide", { id: MAIN });
  run("layout.resize", { id: PANEL, weight: 1 });
}

export function collapse() {
  if (!isExpanded(layout())) return;
  run("layout.show", { id: MAIN });
  run("layout.resize", { id: PANEL, px: Number(shared(WIDTH)) || 368 });
}
