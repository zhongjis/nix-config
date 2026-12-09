// The floating copy receives commands; the popup copy edits a single space's saved actions.
// Tab bar: read shared("panda-actions")?.[space.id], resolve `last` against `list`, and render
// “⚡ <name>” (run("panda-actions.run-last")) beside “⌄” (run("panda-actions.menu")).
// With no last action, use “⚡ Actions” and open the menu from either half.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { checking, closeOverlay, nextCommand, openOverlay, props, run, setShared, shared, spaces, theme } from "herdr";

/** @typedef {{id: string, name: string, command: string, where: "tab" | "split"}} Action */
/** @typedef {{list: Action[], last: string | null}} Actions */
const KEY = "panda-actions";
const PLACES = /** @type {const} */ (["tab", "split"]);
const activeSpace = () => spaces().find((s) => s.active);
const saved = () => /** @type {Record<string, Actions> | null} */ (shared(KEY) ?? null) ?? {};
const actions = (space) => saved()[space] ?? { list: [], last: null };
const store = (space, value) => setShared(KEY, { ...saved(), [space]: value });

/** @param {import("herdr").SpaceInfo} space @param {Action} action */
function launch(space, action) {
  // An empty space folder means home, not the currently focused terminal's directory.
  const args = { argv: ["sh", "-lc", action.command], folder: space.folder || "~" };
  if (action.where === "tab") run("tab.new", { ...args, space: space.id });
  else run("terminal.open", { ...args, place: "right" });
  store(space.id, { ...actions(space.id), last: action.id });
}

function button(t, id, label) {
  return div().id(id).px(8).py(4).rounded(5).cursor_pointer().role("button")
    .accessibility_label(label).hover((s) => s.bg(t.hover));
}

export default class ActionsMenu extends View {
  init(p, cx) {
    /** @type {Action | null} */
    this.editing = null;
    this.confirming = false;
    this.error = "";
    if (p?.space) {
      this.nameInput = InputState.new({ placeholder: "Name" });
      this.commandInput = InputState.new({ placeholder: "Shell command" });
    } else if (!checking()) {
      cx.spawn(async () => {
        for (;;) {
          const command = await nextCommand();
          const space = activeSpace();
          if (!space) continue;
          if (command === "run-last") {
            const { list, last } = actions(space.id);
            const action = list.find((x) => x.id === last);
            if (action) launch(space, action);
          } else if (command === "menu") {
            openOverlay({ mod: KEY, kind: "popup", width: 340, props: { space: space.id } });
          }
        }
      });
    }
  }

  edit(action, cx) {
    this.editing = action;
    this.confirming = false;
    this.error = "";
    this.nameInput.set_value(action.name);
    this.commandInput.set_value(action.command);
    cx.notify();
    this.nameInput.focus();
  }

  finish(cx) {
    this.editing = null;
    this.confirming = false;
    this.nameInput.blur();
    this.commandInput.blur();
    cx.notify();
  }

  render() {
    const { space, overlay } = props() ?? {};
    if (!space) return div().size(0);
    const t = theme(), { list, last } = actions(space), draft = this.editing;
    const edit = draft && v_flex().gap(5).p(6).rounded(5).bg(t.raised)
      .child(Input.new(this.nameInput).w_full().px(6).py(4).bg(t.background).text_color(t.foreground))
      .child(Input.new(this.commandInput).w_full().px(6).py(4).bg(t.background).text_color(t.foreground))
      .child(h_flex().gap(4).items_center().child("Open in:").children(PLACES.map((where) =>
        button(t, `where-${where}`, where).when(where === draft.where, (el) => el.bg(t.selected))
          .on_click((_e, cx) => { draft.where = where; cx.notify(); }).child(where === "tab" ? "Tab" : "Right split"))))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(4)
        .child(button(t, "save", "Save action").on_click((_e, cx) => {
          const name = this.nameInput.value().trim(), command = this.commandInput.value();
          if (!name || !command.trim()) {
            this.error = "Enter a name and a command.";
            cx.notify();
            return;
          }
          const current = actions(space);
          const action = { ...draft, name, command };
          if (!action.id) action.id = String(1 + Math.max(0, ...current.list.map((x) => Number(x.id))));
          store(space, { ...current, list: draft.id ? current.list.map((x) => x.id === draft.id ? action : x) : [...current.list, action] });
          this.finish(cx);
        }).child("Save"))
        .child(button(t, "cancel", "Cancel edit").on_click((_e, cx) => this.finish(cx)).child("Cancel"))
        .when(Boolean(draft.id), (el) => el.child(button(t, "delete", this.confirming ? "Confirm deletion" : "Delete action")
          .text_color(t.blocked).on_click((_e, cx) => {
            if (!this.confirming) {
              this.confirming = true;
              cx.notify();
              return;
            }
            const current = actions(space);
            store(space, { list: current.list.filter((x) => x.id !== draft.id), last: current.last === draft.id ? null : current.last });
            this.finish(cx);
          }).child(this.confirming ? "Confirm delete" : "Delete"))));

    return v_flex().id("actions-menu").w_full().max_h(420).p(6).gap(3).overflow_y_scroll().bg(t.popover).text_size(13).text_color(t.foreground)
      .children(list.map((action) => v_flex().flex_none().gap(3)
        .child(h_flex().items_center().gap(3)
          .child(button(t, `run-${action.id}`, `Run ${action.name}`).flex_1().min_w(0).tooltip(action.command)
            .on_click(() => {
              // terminal.open acts on the focused tab, so a stale popup must never launch in another space.
              const current = activeSpace();
              if (current?.id === space) launch(current, action);
              closeOverlay(overlay);
            }).child(div().truncate().font_medium().child(`▶ ${action.name}`))
            .child(div().truncate().text_size(11).text_color(t.muted).child(action.command)))
          .child(button(t, `edit-${action.id}`, `Edit ${action.name}`).flex_none().tooltip(`Edit ${action.name}`)
            .on_click((_e, cx) => this.edit({ ...action }, cx))
            .child(svg("mods/panda-actions/gear.svg").size(14).text_color(t.muted)))
          .when(action.id === last, (el) => el.child(div().flex_none().size(5).rounded(3).bg(t.accent).tooltip("Last run"))))
        .when(draft?.id === action.id, (el) => el.child(edit))))
      .child(button(t, "add", "Add action").flex_none().on_click((_e, cx) => this.edit({ id: "", name: "", command: "", where: "tab" }, cx)).child("+ Add action"))
      .when(draft?.id === "", (el) => el.child(edit));
  }
}
