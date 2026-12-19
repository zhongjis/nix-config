// Adapted from Herdr 0.1.20 (Apache-2.0) to keep recent errors available from the command palette.
// How notifications look. Anything can post one with notify({ title, body,
// level, icon, action }); replace this mod to restyle them all. Click to
// run its action (e.g. go to the agent) and dismiss it.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

// All copies share this module. Keep stderr in memory, out of shared.json.
const recent = [];

export default class Toast extends View {
  init() {
    const p = props();
    // Herdr also marks an agent asking for attention as an error.
    if (p?.level !== "error" || p.action?.name === "agent.focus") return;
    recent.unshift({ title: p.title, body: p.body, time: new Date().toTimeString().slice(0, 8) });
    if (recent.length > 20) recent.pop();
  }

  history(t) {
    return v_flex().w_full().bg(t.popover).text_color(t.foreground).text_size(13)
      .child(div().px(18).py(14).font_semibold().text_size(15).child("Recent errors"))
      .child(v_flex().id("errors").max_h(420).overflow_y_scroll()
        .when(!recent.length, el => el.child(div().px(18).pb(16).text_color(t.muted).child("No errors this session.")))
        .children(recent.map((entry, i) => v_flex().flex_none().px(18).py(12).gap(6).border_t(1).border_color(t.border)
          .child(h_flex().items_center().gap(10)
            .child(div().size(8).rounded_full().bg(t.blocked))
            .child(div().flex_1().min_w(0).font_semibold().child(entry.title))
            .child(div().text_size(12).text_color(t.muted).child(entry.time))
            .child(div().id(`copy-${i}`).px(8).py(4).rounded(4).bg(t.raised).cursor_pointer()
              .role("button").accessibility_label("Copy error").hover(s => s.bg(t.hover))
              .on_click((_e, cx) => {
                cx.write_to_clipboard([entry.title, entry.body].filter(Boolean).join("\n"));
                this.copied = entry;
                cx.notify();
              }).child(this.copied === entry ? "Copied" : "Copy")))
          .when(Boolean(entry.body), el => el.child(div().text_color(t.muted).child(entry.body))))));
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    if (p.history) return this.history(t);
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    return h_flex()
      .id("toast")
      .size_full()
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .min_w(0).max_h(60).id("message").overflow_y_scroll()
          .child(div().flex_none().truncate().child(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(div().flex_none().child(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
