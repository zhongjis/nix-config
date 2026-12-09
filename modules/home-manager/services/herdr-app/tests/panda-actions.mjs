// Exercise the popup controls and floating command receiver without launching real terminals.
// Run: nix shell nixpkgs#nodejs --command node --experimental-vm-modules modules/home-manager/services/herdr-app/tests/panda-actions.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

function element(input) {
  const node = { key: null, items: [], click: null, input };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "id") node.key = args[0];
      if (key === "child") node.items.push(args[0]);
      if (key === "children") node.items.push(...args[0]);
      if (key === "when" && args[0]) args[1](proxy);
      if (key === "on_click") node.click = args[0];
      return proxy;
    };
  } });
  return proxy;
}

function walk(el) {
  return el?.items ? [el, ...el.items.flatMap(walk)] : [];
}
const plain = (x) => JSON.parse(JSON.stringify(x));

async function fixture() {
  let active = "lake", popupProps = {}, receive;
  const dirs = { lake: "/projects/lake", hill: "/projects/hill", home: "" };
  const state = new Map(), runs = [], overlays = [], closed = [];
  const herdr = {
    checking: () => false, closeOverlay: (id) => closed.push(id), nextCommand: () => new Promise((resolve) => { receive = resolve; }),
    openOverlay: (spec) => overlays.push(plain(spec)), props: () => popupProps, run: (name, args) => runs.push([name, plain(args)]),
    setShared: (key, data) => state.set(key, plain(data)), shared: (key) => state.get(key) ?? null,
    spaces: () => Object.entries(dirs).map(([id, folder]) => ({ id, folder, active: id === active })), theme: () => ({}),
  };
  const context = vm.createContext({});
  const synth = (exports) => new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
  }, { context });
  const natives = {
    herdr: synth(herdr), "gpui-kit": synth({ View: class {}, div: element, svg: () => element() }),
    "gpui-base": synth({ h_flex: element, v_flex: element, Input: { new: element }, InputState: { new() {
      let value = "";
      return { set_value: (v) => { value = v; }, value: () => value, focus() {}, blur() {} };
    } } }),
  };
  const url = new URL("../mods/panda-actions/main.js", import.meta.url);
  const mod = new vm.SourceTextModule(await readFile(url, "utf8"), { context });
  await mod.link((name) => natives[name]);
  await mod.evaluate();
  const View = mod.namespace.default;
  new View().init({}, { spawn: (task) => task() });
  return { state, runs, overlays, closed,
    select: (id) => { active = id; },
    async command(name) { receive(name); await new Promise(setImmediate); },
    popup() {
      popupProps = { ...overlays.at(-1).props, overlay: "menu" };
      const view = new View();
      view.init(popupProps);
      return {
        click(key) {
          const node = walk(view.render()).find((el) => el.key === key);
          assert.ok(node?.click, `missing control: ${key}`);
          node.click({}, { notify() {} });
        },
        fill(name, command) {
          const inputs = walk(view.render()).map((el) => el.input).filter(Boolean);
          inputs[0].set_value(name);
          inputs[1].set_value(command);
        },
      };
    },
  };
}

test("add, edit and confirm deletion in one space without modifying the other", async () => {
  const f = await fixture();
  await f.command("menu");
  assert.deepEqual(f.overlays[0], { mod: "panda-actions", kind: "popup", width: 340, props: { space: "lake" } });
  const lake = f.popup();
  lake.click("add"); lake.click("save");
  assert.equal(f.state.size, 0, "blank forms cannot save");
  lake.fill("Tests", "make test"); lake.click("save");
  const { id } = f.state.get("panda-actions").lake.list[0];
  f.select("hill"); await f.command("menu");
  const hill = f.popup(); hill.click("add"); hill.fill("Doc", "make docs"); hill.click("save");
  const other = f.state.get("panda-actions").hill;
  f.select("lake"); await f.command("menu");
  const edit = f.popup();
  edit.click(`edit-${id}`); edit.fill("Checks", "make check"); edit.click("where-split"); edit.click("save");
  assert.deepEqual(f.state.get("panda-actions").lake.list, [{ id, name: "Checks", command: "make check", where: "split" }]);
  edit.click(`run-${id}`);
  edit.click(`edit-${id}`); edit.click("delete");
  assert.equal(f.state.get("panda-actions").lake.list.length, 1);
  edit.click("delete");
  assert.deepEqual(f.state.get("panda-actions"), { lake: { list: [], last: null }, hill: other });
});

test("row and run-last dispatch argv and the active space's folder", async () => {
  const f = await fixture();
  f.state.set("panda-actions", {
    lake: { list: [{ id: "3", name: "Test", command: "make test && echo 'ok'", where: "tab" }], last: null },
    hill: { list: [{ id: "8", name: "Logs", command: "tail logs", where: "split" }], last: "8" },
    home: { list: [{ id: "6", name: "List", command: "ls", where: "tab" }], last: "6" },
  });
  await f.command("run-last");
  assert.equal(f.runs.length, 0);
  await f.command("menu"); f.popup().click("run-3");
  await f.command("run-last");
  f.select("hill"); await f.command("run-last");
  f.select("home"); await f.command("run-last");
  const tab = ["tab.new", { space: "lake", folder: "/projects/lake", argv: ["sh", "-lc", "make test && echo 'ok'"] }];
  assert.deepEqual(f.runs, [tab, tab,
    ["terminal.open", { place: "right", folder: "/projects/hill", argv: ["sh", "-lc", "tail logs"] }],
    ["tab.new", { space: "home", folder: "~", argv: ["sh", "-lc", "ls"] }],
  ]);
  assert.deepEqual(f.closed, ["menu"]);
});
