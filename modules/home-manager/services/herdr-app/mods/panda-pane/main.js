// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "panda-pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, panes, props, run, theme, home, layout, terminals, shared, openOverlay } from "herdr";
import { descendants, kidStatus } from "./tree.js";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

/** The popup includes sleeping workers, but the header counts only live descendants. */
function subagents(parent, t) {
  const kids = descendants(terminals(), parent);
  if (!kids.length) return null;
  const listed = new Map(agents().map((a) => [a.address, a.status]));
  const statuses = kids.map((k) => kidStatus(k, listed));
  const blocked = statuses.includes("blocked"), working = statuses.includes("working");
  const color = blocked ? t.blocked : working ? t.working : t.dim;
  const label = `${kids.length} live sub-agent${kids.length === 1 ? "" : "s"}${blocked ? " · Needs you" : ""}${working ? " · Working" : ""}`;
  return h_flex().id(`ph-subs-${parent}`).flex_none().gap(4).px(5).rounded(4).items_center()
    .text_color(color).cursor_pointer().role("button").accessibility_label(label).tooltip(label).hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      const under = new Set([parent, ...kids.map((k) => k.address)]);
      const asleep = (shared("panda-focus.hibernated") ?? []).filter((r) => under.has(r.parent)).length;
      // panda-subagents: 12px padding + live and sleeping rows + the key footer.
      const height = Math.min(360, 12 + 50 * kids.length + 32 * asleep + 24);
      openOverlay({ mod: "panda-subagents", kind: "popup", width: 300, height, props: { parent } });
    })
    .when(working, (el) => el.child(svg("mods/panda-pane/ring-working.svg").size(11).flex_none().text_color(color)))
    .child(`${kids.length} ⌄`);
}

export default class Pane extends View {
  init() { this.hovered = false; }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/panda-pane/${icon}.svg`).size(14));
  }

  render() {
    const t = theme();
    const all = panes();
    const p = all.find((item) => item.pane === props()?.pane);
    if (!p) return div();
    // Only the identity recedes; the pane and sub-agent status marks stay legible.
    const opacity = !p.focused && !this.hovered && all.some((other) => other.tab === p.tab && other.pane !== p.pane) ? 0.5 : 1;
    const subs = p.terminal && subagents(p.terminal, t);
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(opacity).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().opacity(opacity).text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().opacity(opacity).text_color(t.dim).child(folder(p.cwd)))
      .when(Boolean(subs), (el) => el.child(subs))
      .when(st === "working", el => el.child(div().id("ph-working").flex_none().tooltip("Working").accessibility_label("Working")
        .child(svg("mods/panda-pane/ring-working.svg").size(12).text_color(t.working))))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
