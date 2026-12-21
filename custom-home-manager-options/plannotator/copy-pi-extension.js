// Copy apps/pi-extension and the part of Bun's isolated node_modules store its
// runtime dependencies reach to the output directory given as the argument.
const fs = require("fs");
const path = require("path");

const out = process.argv[2];
const extDir = "apps/pi-extension";
const store = path.resolve("node_modules/.bun");
const { dependencies } = JSON.parse(fs.readFileSync(path.join(process.env.src, extDir, "package.json")));

const entries = new Set();
// A link in the isolated layout points at node_modules/.bun/<entry>/node_modules/<name>;
// the entry's own node_modules holds links to that package's dependencies.
const visit = (link) => {
  const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
  const entry = path.relative(store, target).split(path.sep)[0];
  if (entries.has(entry)) return;
  entries.add(entry);
  const modules = path.join(store, entry, "node_modules");
  for (const name of fs.readdirSync(modules)) {
    const names = name.startsWith("@") ? fs.readdirSync(path.join(modules, name)).map((n) => `${name}/${n}`) : [name];
    for (const n of names) {
      const sibling = path.join(modules, n);
      if (fs.lstatSync(sibling).isSymbolicLink()) visit(sibling);
    }
  }
};

const copyLink = (link) => {
  const dest = path.join(out, link);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(fs.readlinkSync(link), dest);
};

// Workspace-local links first; llm-agents hoists the rest to the root workspace.
for (const name of Object.keys(dependencies)) {
  const link = [path.join(extDir, "node_modules", name), path.join("node_modules", name)].find((p) => fs.existsSync(p));
  if (!link) throw new Error(`no installed copy of ${name}`);
  visit(link);
  copyLink(link);
}

fs.cpSync(extDir, path.join(out, extDir), {
  recursive: true,
  filter: (src) => !src.startsWith(path.join(extDir, "node_modules")) && !src.endsWith(".test.ts"),
});
for (const entry of entries) {
  fs.cpSync(path.join(store, entry), path.join(out, "node_modules/.bun", entry), { recursive: true, verbatimSymlinks: true });
}
console.log(`copied ${entries.size} store entries`);
