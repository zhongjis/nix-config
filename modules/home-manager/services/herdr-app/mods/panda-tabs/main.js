import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, agents, run, openOverlay, theme, window, shared, setShared, focused, layout, settings, nextCommand, checking } from "herdr";
import { namer } from "./name.js";
import { agentWord } from "./words.js";
import { collapse, isExpanded, panelShows } from "./panel.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Shows a side panel, or hides it when it's the one showing.
function togglePanel(id) {
  const root = layout(), panel = find(root, "panel"), on = panel && !panel.hidden && find(root, "panel-body")?.active === id;
  if (on) run("layout.hide", { id: "panel" });
  else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
}

// Fleet view: the Agents panel over the whole work area. The panel's own mod opens it, once it shows.
function toggleFleetView() {
  if (isExpanded(layout())) { collapse(); return; }
  run("layout.select", { stack: "panel-body", child: "fleet" });
  run("layout.show", { id: "panel" });
  setShared("fleet.wide", { at: Date.now() });
}

// A tab's agent status, never by color alone: a dashed ring, a ring with a "!", or a dot, and its word on hover.
const STATUS = {
  working: t => svg("mods/panda-tabs/working.svg").size(12).text_color(t.working),
  blocked: t => svg("mods/panda-tabs/alert.svg").size(12).text_color(t.blocked),
  done: t => div().size(6).rounded(3).bg(t.done),
};

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.over = null;
    this.scroll = 0;
    this.viewport = 0;
    this.strip = 0;
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    // Keys: panda-tabs.<panel> toggles a panel in this layout, panda-tabs.expand Fleet view. Not in `herdr-app check`.
    if (checking()) return;
    cx.spawn(async () => { for (;;) {
      const id = await nextCommand();
      if (["fleet", "files", "pr", "ci"].includes(id)) togglePanel(id);
      else if (id === "expand") toggleFleetView();
    } });
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // Fleet view hides the tab's terminals, so whatever goes to a terminal or another panel ends it: the work area is
  // never blank, and never shows Fleet view when somebody asked for a terminal.
  syncFleetView(root, cx) {
    if (!isExpanded(root)) { this.wideAt = null; return; }
    // No pane while the keyboard is in a mod.
    const f = focused(), at = `${f?.tab?.id ?? f?.tab}|${f?.pane?.id ?? f?.pane ?? this.wideAt?.split("|")[1]}`;
    this.wideAt ??= at;
    if (panelShows(root, "fleet") && this.wideAt === at) return;
    this.wideAt = null;
    cx.timer.after(0, () => collapse());
  }

  /** The badge is always reachable; remote counts are informative, not launchers. */
  reviewBadge(space, t) {
    const current = shared("hunk-review.badge");
    const badge = current?.space === space?.id && current?.tab === space?.tabs.find(tab => tab.active)?.id ? current : null;
    const remote = badge?.remote ?? Boolean(space?.machine);
    const ahead = badge?.ahead ?? 0, files = badge?.files ?? 0, drafts = badge?.drafts ?? 0;
    const segment = (id, label, tip, enabled, separator) => div().id(`review-${id}`).h_full().px(7).flex().items_center()
      .text_color((enabled && id !== "menu") ? t.foreground : t.dim).tooltip(tip).accessibility_label(tip)
      .when(id === "menu", el => el.text_size(14))
      .when(separator, el => el.border_l(1).border_color(t.border))
      .when(enabled, el => el.role("button").cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run(`hunk-review.${id}`)))
      .child(label);
    const note = remote ? " · hunk runs locally" : "";
    const commits = `${ahead} commit${ahead === 1 ? "" : "s"}`, changed = `${files} file${files === 1 ? "" : "s"}`;
    return h_flex().id("review-badge").h(24).flex_none().items_center().rounded(6).overflow_hidden().border_1().border_color(t.border).text_size(11)
      .when(ahead > 0, el => el.child(segment("branch", `↑${commits}`, `${commits} ahead of ${badge?.base ?? "the base"} (merge base)${note}`, !remote, false)))
      .when(files > 0, el => el.child(segment("working", changed, `${changed} with uncommitted changes${note}`, !remote, ahead > 0)))
      .when(drafts > 0, el => el.child(segment("draft", `💬 ${drafts}`, `${drafts} unsent note${drafts === 1 ? "" : "s"}${note}`, !remote, ahead + files > 0)))
      .child(segment("menu", "≡", "Review menu", true, ahead + files + drafts > 0));
  }

  /** panda-actions' split button: the main half runs the space's last action, the chevron opens its menu. */
  actionsButton(space, t) {
    const saved = space ? shared("panda-actions")?.[space.id] : null;
    const last = saved?.list?.find(a => a.id === saved.last) ?? null;
    const half = (id, label, tip, command) => div().id(`actions-${id}`).h_full().px(7).flex().items_center().gap(4)
      .text_color(t.muted).role("button").cursor_pointer().tooltip(tip).accessibility_label(tip)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run(command))
      .child(label);
    return h_flex().id("actions").h(24).flex_none().items_center().rounded(6).overflow_hidden().border_1().border_color(t.border).text_size(11)
      .child(half("run", `⚡ ${last?.name ?? "Actions"}`, last ? `Run ${last.name}` : "Actions", last ? "panda-actions.run-last" : "panda-actions.menu"))
      .child(half("menu", "⌄", "Actions menu", "panda-actions.menu").border_l(1).border_color(t.border));
  }

  clampScroll(offset) {
    this.scroll = Math.max(0, Math.min(offset, this.strip - this.viewport));
  }

  render(cx) {
    const t = theme();
    const sp = spaces(), ps = panes(), space = sp.find(p => p.active);
    const shown = space?.tabs ?? [];
    const stop = (_e, cx) => cx.stop_propagation();
    // A tab nobody named is called after its agent as the rail and the Agents panel call it (name.js).
    const nameOf = namer(sp, ps), agentIn = new Map();
    for (const a of agents()) if (!agentIn.has(a.tab)) agentIn.set(a.tab, a);
    const button = (id, label, tip, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .role("button").accessibility_label(tip).tooltip(tip).on_mouse_down("left", stop).on_click(action).child(label);
    // A drag shows where the tab lands: dimmed where it was, an accent bar on the side of the tab it takes the place of.
    const drop = (on, cx) => { if (this.over !== on) { this.over = on; cx.notify(); } };
    const item = (c, i) => {
      const program = ps.find(p => p.tab === c.id && p.program?.agent)?.program ?? ps.find(p => p.tab === c.id)?.program;
      const agent = agentIn.get(c.id);
      // An unnamed tab's name is its position ("3"): with an agent in it, the agent's name says more.
      const name = !c.named && agent ? nameOf(agent) : c.name;
      const status = STATUS[c.status], target = this.over === i && this.pressed !== null && this.pressed !== i;
      return h_flex().id(`tab-${c.id}`).relative().h(29).pl(10).pr(c.active ? 6 : 10).gap(7).rounded(7).items_center().flex_none().text_size(13)
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(c.active ? t.raised : t.hover)).when(this.over !== null && this.pressed === i, el => el.opacity(0.5))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_move((_e, cx) => { if (this.pressed !== null) drop(this.pressed === i ? null : i, cx); })
        .on_mouse_up("left", (_e, cx) => {
          const from = this.pressed; this.pressed = null; drop(null, cx);
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else { collapse(); run("tab.select", { id: c.id }); }
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(target, el => el.child(div().absolute().top(5).bottom(5).w(2).rounded(1).bg(t.accent).when(this.pressed < i, x => x.right(1)).when(this.pressed > i, x => x.left(1))))
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(name))
        .when(c.zoomed, el => el.child(div().id(`zoom-${c.id}`).flex_none().text_color(t.muted).tooltip("Zoomed").child(svg("mods/pane/zoom.svg").size(12))))
        .when(Boolean(status), el => el.child(div().id(`status-${c.id}`).size(12).flex_none().flex().items_center().justify_center().tooltip(agentWord(c.status)).child(status(t))))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).size(24).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).cursor_pointer().role("button").accessibility_label("Close tab")
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = (shared("workspace.panels") ?? ["files"]).filter(id => id !== "changes");
    this.syncPanel(space, panel, body, enabled);
    this.syncFleetView(root, cx);
    if (this.scrollSpace !== space?.id) { this.scrollSpace = space?.id; this.scroll = 0; }
    // The strip takes vertical wheels too; move the clipped row, never the selection.
    const zoom = settings().zoom;
    const measure = key => (size, cx) => {
      const width = size.width / zoom;
      if (width === this[key]) return;
      this[key] = width;
      this.clampScroll(this.scroll);
      cx.notify();
    };
    // Icon-only panel buttons; the label is the tooltip, with its key when it has one.
    const panelButton = (id, label, icon, key) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
        .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).role("button").accessibility_label(label).tooltip(key ? `${label}  ${key}` : label)
        .hover(s => s.bg(on ? t.selected : t.hover)).on_mouse_down("left", stop)
        .on_click(() => togglePanel(id)).child(svg(icon).size(14));
    };
    // The window buttons: Windows' own caption glyphs, a size down elsewhere.
    const caption = w?.platform === "windows" ? 16 : 14;
    return h_flex().id("tabs-bar").size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome)
      .on_mouse_up("left", (_e, cx) => { this.pressed = null; drop(null, cx); })
      // A drag that leaves the bar is dropped: its release, out there, never reaches here.
      .on_hover((inside, cx) => { if (!inside && this.pressed !== null) { this.pressed = null; drop(null, cx); } })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().overflow_hidden()
        .on_size_change(measure("viewport"))
        .on_scroll_wheel((e, cx) => {
          const { x, y } = e.delta, before = this.scroll;
          this.clampScroll(before - (Math.abs(x) > Math.abs(y) ? x : y) / zoom);
          if (this.scroll !== before) { cx.stop_propagation(); cx.notify(); }
        })
        .child(h_flex().id("tab-strip").flex_none().h_full().items_center().gap(3).ml(-this.scroll)
          .on_size_change(measure("strip")).children(shown.map(item))))
      .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(14), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .child(this.reviewBadge(space, t))
      .child(this.actionsButton(space, t))
      .when(enabled.includes("fleet"), el => el.child(panelButton("fleet", "Agents", "icons/agent.svg", w?.platform === "macos" ? "⌘⇧A" : "Ctrl+Shift+A")))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("pr"), el => el.child(panelButton("pr", "Pull requests", "mods/pr-flow/merge.svg")))
      .when(enabled.includes("ci"), el => el.child(panelButton("ci", "CI runs", "mods/ci-dash/ci.svg")))
      .when(w?.buttons, el => el.child(button("minimize", svg("mods/panda-tabs/win-min.svg").size(caption), "Minimize", () => run("window.minimize")))
        .child(button("maximize", svg(`mods/panda-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(caption), w.maximized ? "Restore" : "Maximize", () => run("window.maximize")))
        .child(button("close-window", svg("mods/panda-tabs/win-close.svg").size(caption), "Close window", () => run("window.close"))));
  }
}
