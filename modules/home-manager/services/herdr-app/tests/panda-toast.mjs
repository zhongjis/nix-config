// Run: node modules/home-manager/services/herdr-app/tests/panda-toast.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync(new URL(`../mods/panda-toast/${name}`, import.meta.url), "utf8");
const { overlay } = JSON.parse(read("mod.json"));
let props;
const text = [];
const element = () => new Proxy({}, {
  get: (el, key, self) => (...args) => {
    if (key === "when" && args[0]) args[1](self);
    if (key === "child" && typeof args[0] === "string") text.push(args[0]);
    return self;
  },
});
const Toast = vm.runInNewContext(read("main.js").replace(/^import .*;$/gm, "").replace("export default class", "class") + "\nToast", {
  View: class { init() {} }, props: () => props, theme: () => ({}), div: element, h_flex: element, v_flex: element,
});

// Each notification closes before the palette opens a fresh copy of the mod.
for (let i = 0; i <= 20; i++) {
  props = { title: `Error ${i}`, body: "First line\nDetails", level: "error", timeout: 4000 };
  new Toast().init();
}
props = { title: "Needs you", level: "error", action: { name: "agent.focus" } };
new Toast().init();
props = { title: "Done", level: "info" };
new Toast().init();
props = overlay.props;
new Toast().render();
assert.deepEqual(text.filter(s => s.startsWith("Error ")), Array.from({ length: 20 }, (_, i) => `Error ${20 - i}`));
assert.ok(text.includes("First line\nDetails"));
assert.ok(!text.includes("Needs you") && !text.includes("Done"));
