// Render the actual pane header against a made-up tab and terminal tree.
// Run: nix shell nixpkgs#nodejs --command node --experimental-vm-modules modules/home-manager/services/herdr-app/tests/panda-pane.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

function element(asset) {
  const node = { asset, items: [], style: {}, handlers: {} };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "child") node.items.push(args[0]);
      else if (key === "when") { if (args[0]) args[1](proxy); }
      else if (key.startsWith("on_")) node.handlers[key] = args.at(-1);
      else node.style[key] = args[0];
      return proxy;
    };
  } });
  return proxy;
}

async function fixture() {
  const overlays = [], runs = [];
  const t = { dim: "#333333", working: "#123456", blocked: "#d92131" };
  const pane = { pane: "left", terminal: "root", tab: "main", name: "Build", cwd: "/home/demo/project", status: "blocked", focused: false, program: { icon: "app.svg", tint: true } };
  const data = { kids: [], agents: [], panes: [pane, { pane: "right", tab: "main", focused: true }] };
  const herdr = {
    agents: () => data.agents, panes: () => data.panes, props: () => ({ pane: "left" }),
    run: (name) => runs.push(name), theme: () => t, home: () => "/home/demo", layout: () => null,
    terminals: () => data.kids, shared: () => [{ parent: "worker" }],
    openOverlay: (spec) => overlays.push(JSON.parse(JSON.stringify(spec))),
  };
  const context = vm.createContext({});
  const synth = (exports) => new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
  }, { context });
  const natives = { herdr: synth(herdr), "gpui-kit": synth({ View: class {}, div: element, svg: element, image: element }), "gpui-base": synth({ h_flex: element }) };
  const load = async (url) => new vm.SourceTextModule(await readFile(url, "utf8"), { context, identifier: url.href });
  const mod = await load(new URL("../mods/panda-pane/main.js", import.meta.url));
  await mod.link((name, parent) => natives[name] ?? load(new URL(name, parent.identifier)));
  await mod.evaluate();
  const view = new mod.namespace.default();
  view.init();
  return { data, pane, t, overlays, runs, render: () => view.render() };
}

const child = (address, parent, status, state = "live") => ({ address, parent, status, state });
const chip = (header) => header.items.find((el) => el.style.id?.startsWith("ph-subs-"));

test("live descendant count shows static working mark and blocked takes tint precedence", async () => {
  const f = await fixture();
  assert.equal(chip(f.render()), undefined);
  f.data.kids = [child("worker", "root", "working"), child("helper", "worker", "idle"), child("ended", "root", "blocked", "finished")];
  const working = chip(f.render());
  assert.ok(working.items.includes("2 ⌄"));
  assert.equal(working.style.text_color, f.t.working);
  const [ring] = working.items;
  assert.ok(ring.asset.endsWith("/ring-working.svg"));
  assert.equal(ring.style.spin, undefined);
  f.data.agents = [{ address: "helper", status: "blocked" }];
  const blocked = chip(f.render());
  assert.equal(blocked.style.text_color, f.t.blocked);
  assert.ok(blocked.style.accessibility_label.includes("Needs you"));
  assert.ok(blocked.items.some((el) => el.asset === ring.asset));
  let stopped = false;
  blocked.handlers.on_click({}, { stop_propagation() { stopped = true; } });
  assert.ok(stopped);
  assert.deepEqual(f.overlays, [{ mod: "panda-subagents", kind: "popup", width: 300, height: 168, props: { parent: "root" } }]);
  assert.deepEqual(f.runs, []);
});

test("only unfocused split identity recedes and hover restores it", async () => {
  const f = await fixture();
  const identities = (header) => header.items.filter((el) => el.items.some((item) => item === "Build" || item === "~/project" || item?.asset === "app.svg"));
  const opacity = (header) => identities(header).map((el) => el.style.opacity);
  const dim = f.render();
  assert.deepEqual(opacity(dim), [0.5, 0.5, 0.5]);
  assert.equal(dim.items.find((el) => el.items.includes("Needs you")).style.opacity, undefined);
  dim.handlers.on_hover(true, { notify() {} });
  assert.deepEqual(opacity(f.render()), [1, 1, 1]);
  dim.handlers.on_hover(false, { notify() {} });
  f.pane.focused = true;
  assert.deepEqual(opacity(f.render()), [1, 1, 1]);
  f.pane.focused = false;
  f.data.panes[1].tab = "other";
  assert.deepEqual(opacity(f.render()), [1, 1, 1]);
});
