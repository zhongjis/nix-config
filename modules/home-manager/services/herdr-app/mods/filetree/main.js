// filetree: an IDE-style file tree for any Herdr layout. A port of claude-code-filetree
// (MIT, Kurt Buhler): git status with line and file counts, a branch row, search across
// unopened folders, date or size column, keyboard navigation, previews, and agent reads
// and writes shimmering in the tree (mined from pi and Claude Code session logs).
// Layout-neutral: colors come from theme(), corners and header height from the shown
// layout's pane frame, fonts from settings().
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle, TextView } from "gpui-base";
import { agentKind, parseEtime, SessionFiles, lookAtSession, readSession } from "./agent-files.js";
import { terminals } from "herdr";
import ICONS from "./icons.js"; // copied from the file-icons mod (mods cannot import across folders)
import { Sync } from "./sync.js";
import { place } from "./lib.js";
import { hidePanel, panelState, showFiles } from "./panel.js";
import { script } from "./script.js";
import { spaces, panes, agents, focused, exec, readTextFile, watchFolder, theme, settings, window, layout, home, appHome, props, run, nextCommand, notify, openOverlay, closeOverlay, shared, setShared } from "herdr";

const NAME = "filetree";
const ICON = (name) => `mods/${NAME}/${name}.svg`;
const ROW = 26;
const PER_FOLDER = 2000;
const FIND_LIMIT = 200;
const FLASH_MS = 2700, TINT_MS = 45000, RUNNING_MS = 600000, CHIP_MS = 45000;
const READ_REVEAL = 12;
// How often a watched session log is read anyway (ms): the agent may have moved to a log in another folder.
const LOG_POLL = 10000;
const PRUNE = [".git", "node_modules", "target", ".venv", "__pycache__", "dist", ".next"];
const HOME_PRUNE = ["Library", "AppData", ".Trash"];
const DEFAULTS = { activity: "reads and writes", follow: true, column: "date", open: "preview" };
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie): the folder
// watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", yml: "yaml", jsonc: "json", svelte: "html", vue: "html", htm: "html", sh: "bash", zsh: "bash" };
const RANK = { "?": 1, A: 2, C: 2, R: 3, T: 3, M: 3, D: 4, U: 5 };
// Natural order, case-insensitive ("file2" before "file10"); this runtime has no Intl.
const collator = {
  compare(a, b) {
    const x = a.toLowerCase().match(/\d+|\D+/g) ?? [], y = b.toLowerCase().match(/\d+|\D+/g) ?? [];
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i] === y[i]) continue;
      const nx = /^\d/.test(x[i]), ny = /^\d/.test(y[i]);
      if (nx && ny) return Number(x[i]) - Number(y[i]) || x[i].length - y[i].length;
      return x[i] < y[i] ? -1 : 1;
    }
    return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0);
  },
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ── paths ──────────────────────────────────────────────────────────────────────────────
const dirOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const baseOf = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
const join = (root, rel) => (rel ? (/[\\/]$/.test(root) ? root + rel : `${root}/${rel}`) : root);
function ancestors(rel) {
  const out = [];
  for (let d = dirOf(rel); d; d = dirOf(d)) out.push(d);
  return out;
}
function relTo(root, abs) {
  if (!root || !abs) return null;
  const a = abs.replace(/\\/g, "/"), r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (a === r) return "";
  return a.startsWith(r + "/") ? a.slice(r.length + 1) : null;
}
const stronger = (a, b) => (!a ? b : (RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a);

// ── formatting ─────────────────────────────────────────────────────────────────────────
function formatSize(bytes) {
  if (bytes == null || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["K", "M", "G", "T"];
  let v = bytes / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 100 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
function stamp(ms) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date(), p = (v) => String(v).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  const month = MONTHS[d.getMonth()];
  return d.getFullYear() === now.getFullYear() ? `${month} ${d.getDate()}` : `${month} ${d.getFullYear()}`;
}
function words(command) {
  const out = [];
  let word = null, quote = "";
  for (const ch of command) {
    if (quote) { if (ch === quote) quote = ""; else word = (word ?? "") + ch; }
    else if (ch === '"' || ch === "'") { quote = ch; word ??= ""; }
    else if (/\s/.test(ch)) { if (word !== null) out.push(word); word = null; }
    else word = (word ?? "") + ch;
  }
  if (word !== null) out.push(word);
  return out;
}

// ── the active setup's look ────────────────────────────────────────────────────────────
// Corners and header height follow the shown layout's pane frame, so the tree sits in
// whatever layout it is put in: square in a flush layout, rounded in a card layout.
function frameLook() {
  let pane = null;
  const walk = (n) => {
    if (!n || pane) return;
    if (n.content?.tab && n.content.pane) pane = n.content.pane;
    for (const c of n.children ?? []) walk(c);
  };
  try { walk(layout()); } catch {}
  const radius = Number(pane?.radius ?? 6);
  return { radius: Math.max(0, Math.min(6, Number.isFinite(radius) ? radius : 6)), header: Math.max(26, Math.min(40, Number(pane?.header?.height) || 30)) };
}
// On screen: the window is active, no block above the tree is hidden, and every stack above it
// shows it. A copy outside the layout (a pane, an overlay) counts as shown.
const onScreen = () => window()?.active !== false && inView();
// The same, whether or not the window is the active one.
function inView() {
  const path = [];
  const find = (n) => {
    if (!n) return false;
    path.push(n);
    if (n.content?.mod === NAME || (n.children ?? []).some(find)) return true;
    path.pop();
    return false;
  };
  try { if (!find(layout())) return true; } catch { return true; }
  return path.every((n, i) => !n.hidden && (n.type !== "stack" || !path[i + 1] || (n.active ?? n.children?.[0]?.id) === path[i + 1].id));
}
// A theme color at some opacity, for tinted backgrounds. Themes may give #rgb, #rrggbb or
// #rrggbbaa; anything else gets the solid hover color.
function alpha(t, color, a) {
  const hex = /^#([0-9a-f]{3})$/i.test(color ?? "") ? "#" + [...color.slice(1)].map((c) => c + c).join("") : color;
  if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex ?? "")) return t.hover;
  return hex.slice(0, 7) + Math.round(a * 255).toString(16).padStart(2, "0");
}
// Writes are orange (ansi 3), modified is yellow (ansi 11), so the two never read alike.
const tones = (t) => ({ purple: t.ansi5, orange: t.ansi3, green: t.ansi2, teal: t.ansi6, blue: t.ansi4, red: t.ansi1, cyan: t.ansi14 ?? t.ansi6, yellow: t.ansi11 ?? t.ansi3 });
const gitColor = (t, s) => (!s ? null : s === "D" || s === "U" ? t.ansi1 : s === "?" || s === "A" || s === "C" ? t.ansi2 : s === "R" ? t.ansi4 : t.ansi11 ?? t.ansi3);
const KIND = { purple: "read", orange: "write", green: "commit" };
const VIEWS = [["tree", "Tree", "folder"], ["recent", "Recent", "clock"]];
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 10 ? "now" : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
}
// File and folder icons: Material Icon Theme, from the file-icons mod (icons.js copied here,
// the SVGs read from its icons/ folder), matched the way VS Code does. Names are compared in lower case; a
// path rule (".github/workflows") beats a name, a name beats an extension, the longest
// extension wins ("spec.ts" over "ts"). Light themes check the light table first.
const ICON_DIR = "mods/file-icons/icons";
const bare = (name) => name.replace(/^__(.+)__$/, "$1").replace(/^[._-]/, "");
const opened = (id) => (id.endsWith("_light") ? `${id.slice(0, -6)}-open_light` : `${id}-open`);
const lookup = (table, key, dark) => (dark ? undefined : ICONS.light[table][key]) ?? ICONS[table][key];
function fileIcon(path, dir, open, dark) {
  const parts = path.toLowerCase().split("/"), name = parts[parts.length - 1];
  const table = dir ? "folderNames" : "fileNames", find = (key) => lookup(table, key, dark) ?? (dir ? lookup(table, bare(key), dark) : undefined);
  let id;
  for (let i = 0; !id && i < parts.length - 1; i++) id = find(parts.slice(i).join("/"));
  if (dir) {
    id ??= find(name) ?? ICONS.folder;
    return `${ICON_DIR}/${open ? opened(id) : id}.svg`;
  }
  id ??= lookup(table, name, dark);
  for (let dot = name.indexOf("."); !id && dot !== -1; dot = name.indexOf(".", dot + 1)) id = lookup("fileExtensions", name.slice(dot + 1), dark);
  return `${ICON_DIR}/${id ?? ICONS.file}.svg`;
}

// ── where to look ──────────────────────────────────────────────────────────────────────
// The focused pane's folder; when the focused pane is a mod (this tree opened as a pane,
// say), the first terminal beside it.
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  let pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  if (pane && !pane.terminal) pane = panes().find((p) => p.tab === pane.tab && p.terminal && p.cwd) ?? null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}
const windows = (on) => !on && window()?.platform === "windows";
const psQuote = (s) => "'" + s.replaceAll("'", "''") + "'";

// The folders' entries, in one launch where there is a shell (each launch forks the whole app): a Map of path ->
// { entries, more }, or an Error for a folder that can't be listed.
async function listDirs(paths, on) {
  if (windows(on)) {
    const listed = await Promise.all(paths.map((path) => listDir(path).catch((e) => e)));
    return new Map(paths.map((path, i) => [path, listed[i]]));
  }
  const r = await exec("sh", ["-c", LIST, NAME, ...paths], { on });
  return parseList(r.stdout, paths, r.stderr);
}

// One stat call per folder: GNU's -c, else BSD's -f. "/" can't be in a name, so it splits; a line "//<code>" ends each.
const LIST = `for d do (cd "$d" 2>/dev/null || exit 3; set --; for p in * .[!.]* ..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; [ "$p" = .git ] && continue; set -- "$@" "$p"; [ $# -gt ${PER_FOLDER} ] && break; done; [ $# -eq 0 ] && exit 0; if stat -c %s . >/dev/null 2>&1; then stat -c '%F/%s/%Y/%n' -- "$@"; else stat -f '%HT/%z/%m/%N' -- "$@"; fi; exit 0); echo "//$?"; done`;
function parseList(stdout, paths, stderr) {
  const out = new Map();
  let list = [];
  for (const line of stdout.split("\n")) {
    if (/^\/\/\d+$/.test(line)) {
      out.set(paths[out.size], line === "//0" ? { entries: sortEntries(list.slice(0, PER_FOLDER)), more: list.length > PER_FOLDER } : new Error("Cannot open this folder"));
      list = [];
      continue;
    }
    const m = /^([^/]*)\/(\d+)\/(\d+)\/(.+)$/.exec(line);
    if (!m) continue;
    const kind = m[1].toLowerCase();
    list.push({ name: m[4], dir: kind === "directory", link: kind.includes("link"), size: Number(m[2]), mtime: Number(m[3]) * 1000 });
  }
  // The answer was cut short: the folders missing from it.
  for (const path of paths) if (!out.has(path)) out.set(path, new Error(stderr?.trim() || "Cannot list this folder"));
  return out;
}

// This Windows computer: one folder per PowerShell.
async function listDir(path) {
  const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First ${PER_FOLDER + 1} | ForEach-Object { $rp = [bool]($_.Attributes -band [IO.FileAttributes]::ReparsePoint); @{ name=$_.Name; dir=($_.PSIsContainer -and -not $rp); link=$rp; size=$(if ($_.PSIsContainer) {0} else {$_.Length}); mtime=[DateTimeOffset]::new($_.LastWriteTimeUtc).ToUnixTimeMilliseconds() } }) | ConvertTo-Json -Compress } ${psQuote(path)}`]);
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const raw = JSON.parse(r.stdout || "[]"), list = Array.isArray(raw) ? raw : [raw];
  return { entries: sortEntries(list.slice(0, PER_FOLDER)), more: list.length > PER_FOLDER };
}
const sortEntries = (list) => list.sort((a, b) => Number(b.dir) - Number(a.dir) || collator.compare(a.name, b.name));

async function buildIndex(root, on) {
  const atHome = root === home() || root === "/";
  const depth = atHome ? 5 : 12;
  if (windows(on)) {
    const r = await exec("powershell", ["-NoProfile", "-Command", `& { param($p) $b = (Resolve-Path -LiteralPath $p).Path.TrimEnd('\\'); Get-ChildItem -LiteralPath $b -Recurse -Force -Depth ${depth} -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '[\\\\/](\\.git|node_modules|target|\\.venv|__pycache__|dist|\\.next)([\\\\/]|$)' } | Select-Object -First 40000 | ForEach-Object { $(if ($_.PSIsContainer) {'d'} else {'f'}) + ($_.FullName.Substring($b.Length + 1) -replace '\\\\', '/') } } ${psQuote(root)}`]);
    const dirs = new Set(), all = [];
    for (const line of r.stdout.split(/\r?\n/)) if (line.length > 1) { const rel = line.slice(1); all.push(rel); if (line[0] === "d") dirs.add(rel); }
    return { dirs, all };
  }
  const names = [...PRUNE, ...(atHome ? HOME_PRUNE : [])].map((n) => `-name '${n}'`).join(" -o ");
  const script = `cd "$1" || exit 3; find . -maxdepth ${depth} \\( ${names} \\) -prune -o -type d -print 2>/dev/null | head -n 20000; echo //; find . -maxdepth ${depth} \\( ${names} \\) -prune -o ! -type d -print 2>/dev/null | head -n 40000`;
  const r = await exec("sh", ["-c", script, NAME, root], { on });
  const dirs = new Set(), all = [];
  let inDirs = true;
  for (const line of r.stdout.split("\n")) {
    if (line === "//") { inDirs = false; continue; }
    if (!line.startsWith("./")) continue;
    const rel = line.slice(2);
    all.push(rel);
    if (inDirs) dirs.add(rel);
  }
  return { dirs, all };
}

// ── git ────────────────────────────────────────────────────────────────────────────────
const GIT = `g() { git ${READ.join(" ")} "$@" 2>/dev/null; }
g rev-parse --show-toplevel --show-prefix || exit 1
printf '\\0\\0'
g status --porcelain=v1 -z -b --no-renames --untracked-files=normal --ignored=traditional -- .
printf '\\0\\0'
g rev-parse --verify -q HEAD >/dev/null && g diff HEAD --numstat -z --no-renames -- .
exit 0`;
const emptyGit = () => ({ top: "", prefix: "", branch: null, status: new Map(), files: new Map(), ignored: new Set(), untracked: new Set(), diff: new Map(), counts: new Map() });

function parseBranch(record) {
  const body = record.replace(/^## /, "");
  if (body.startsWith("HEAD (no branch)")) return { head: "detached", upstream: "", ahead: 0, behind: 0 };
  return {
    head: body.match(/^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.|\s|$)/)?.[1] ?? body,
    upstream: body.match(/\.\.\.(\S+)/)?.[1] ?? "",
    ahead: Number(body.match(/ahead (\d+)/)?.[1] ?? 0),
    behind: Number(body.match(/behind (\d+)/)?.[1] ?? 0),
  };
}

function parseStatus(stdout, git) {
  const map = (p) => (p.startsWith(git.prefix) ? p.slice(git.prefix.length).replace(/\/$/, "") : null);
  const up = (rel, fn) => { for (const d of [...ancestors(rel), ""]) fn(d); };
  for (const rec of stdout.split("\0")) {
    if (rec.startsWith("## ")) { git.branch = parseBranch(rec); continue; }
    if (rec.length < 4) continue;
    const xy = rec.slice(0, 2), raw = rec.slice(3), rel = map(raw);
    if (!rel) continue;
    if (xy === "!!") { if (git.ignored.size < 5000) git.ignored.add(rel); continue; }
    const change = xy === "??" || (xy.includes("A") && !xy.includes("D")) ? 0 : xy.includes("D") && !xy.includes("U") ? 2 : 1;
    if (xy === "??" && raw.endsWith("/")) git.untracked.add(rel);
    else git.files.set(rel, change);
    up(rel, (d) => { const c = git.counts.get(d) ?? [0, 0, 0]; c[change]++; git.counts.set(d, c); });
    const letter = xy === "??" ? "?" : /U/.test(xy) || xy === "AA" || xy === "DD" ? "U" : ["D", "M", "R", "C", "A", "T"].find((c) => xy.includes(c)) ?? "";
    if (!letter) continue;
    git.status.set(rel, stronger(git.status.get(rel), letter));
    up(rel, (d) => git.status.set(d, stronger(git.status.get(d), letter)));
  }
}

function parseNumstat(stdout, git) {
  for (const rec of stdout.split("\0")) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(rec);
    if (!m || !m[3].startsWith(git.prefix)) continue;
    const rel = m[3].slice(git.prefix.length), add = Number(m[1]) || 0, del = Number(m[2]) || 0;
    for (const d of [rel, ...ancestors(rel), ""]) { const v = git.diff.get(d) ?? [0, 0]; git.diff.set(d, [v[0] + add, v[1] + del]); }
  }
}

// ── opening files ──────────────────────────────────────────────────────────────────────
async function openExternal(abs) {
  const platform = window()?.platform;
  const r = platform === "macos" ? await exec("open", ["--", abs])
    : platform === "windows" ? await exec("powershell", ["-NoProfile", "-Command", `Invoke-Item -LiteralPath ${psQuote(abs)}`])
    : await exec("xdg-open", [abs]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "No app opens this file");
}
async function revealExternal(abs) {
  const platform = window()?.platform;
  if (platform === "macos") await exec("open", ["-R", "--", abs]);
  else if (platform === "windows") await exec("explorer.exe", [`/select,${abs.replace(/\//g, "\\")}`]);
  else await exec("xdg-open", [abs.replace(/\/[^/]*$/, "") || "/"]);
}
function copy(cx, text) {
  cx.write_to_clipboard(text);
  notify({ title: "Copied", body: text, level: "info", timeout: 2000 });
}
// Types "@path " into the agent of the shown tab, through the clipboard, then puts the
// clipboard back. The agent's pane takes the keyboard so the question can follow.
function sendToAgent(cx, abs) {
  const f = focused(), fp = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const inTab = agents().filter((a) => a.tab === f?.tab);
  const address = (fp?.status && fp.terminal) || (inTab.find((a) => a.focused) ?? inTab[0])?.address || agents().find((a) => a.focused)?.address;
  if (!address) { notify({ title: "No agent in this tab", body: "Start one, then send the path again", level: "warning", timeout: 3000 }); return; }
  const cwd = panes().find((p) => p.terminal === address)?.cwd;
  const rel = relTo(cwd, abs), path = rel || abs;
  const text = `@${/\s/.test(path) ? `"${path}"` : path} `;
  const before = cx.read_from_clipboard();
  cx.write_to_clipboard(text);
  run("pane.focus", { terminal: address });
  run("terminal.paste");
  cx.timer.after(600, (cx) => { if (before !== undefined) cx.write_to_clipboard(before); });
}
// The right-click menu's entries, also counted to size its popup: a file on another machine
// has no app here to open it and no folder to show.
function menuItems(m) {
  const items = [];
  if (!m.dir) items.push({ id: "m-preview", label: "Preview", act: () => setShared(`${NAME}.preview`, { root: m.root, rel: m.rel, n: Date.now() }) });
  if (!m.dir && m.local) items.push({ id: "m-open", label: "Open in default app", act: () => openExternal(m.abs).catch((e) => notify({ title: "Could not open the file", body: String(e?.message ?? e), level: "error" })) });
  if (m.local) items.push({ id: "m-reveal", label: window()?.platform === "macos" ? "Reveal in Finder" : "Show in folder", act: () => revealExternal(m.abs).catch(() => {}) });
  items.push({ id: "m-rel", label: "Copy relative path", act: (cx) => copy(cx, m.rel) });
  items.push({ id: "m-abs", label: "Copy absolute path", act: (cx) => copy(cx, m.abs) });
  items.push({ id: "m-send", label: "Send to agent", act: (cx) => sendToAgent(cx, m.abs) });
  return items;
}

export default class FileTree extends View {
  init(_props, cx) {
    this.menu = props()?.menu ?? null;
    if (this.menu) return;
    if (props()?.role === "sync") { this.controller = new Sync(cx); return; }
    if (props()?.overlay) {
      this.toggleOverlay = true;
      const p = panelState(layout());
      if (p?.files) hidePanel(p);
      else if (p) showFiles(p);
      closeOverlay(props().overlay);
      return;
    }
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      for (;;) {
        if (await nextCommand() === "focus") { this.handle.focus(); cx.notify(); }
      }
    });
    this.scroll = VirtualListScrollHandle.new();
    this.config = { ...DEFAULTS };
    let prefs = {};
    try { prefs = JSON.parse(localStorage.getItem("prefs") ?? "{}"); } catch {}
    this.showHidden = prefs.showHidden ?? true;
    this.showSize = prefs.showSize ?? null;
    this.follow = true; this.pinned = null;
    this.view = VIEWS.some(([v]) => v === prefs.view) ? prefs.view : "tree";
    /** @type {{abs: string, kind: string, at: number, newlyCreated?: boolean}[]} */
    this.history = [];
    this.agoAt = 0;
    this.saved = new Map(); this.flashes = new Map(); this.recent = [];
    this.sizes = new Map(); this.sizing = new Set(); this.visible = [];
    this.chip = null; this.branchFlash = null; this.width = 320; this.query = ""; this.hits = null; this.searchSeq = 0;
    this.seenPreview = shared(`${NAME}.preview`)?.n ?? 0; this.seenView = shared(`${NAME}.view`)?.n ?? 0;
    this.input = InputState.new({ placeholder: "Filter files" });
    this.input.on("change", (_e, cx) => this.search(this.input.value(), cx));
    this.input.on("submit", (_e, cx) => this.jump(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.reset(null, null);
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(`${appHome()}/mods/${NAME}/config.json`);
        if (text) this.config = { ...DEFAULTS, ...JSON.parse(text) };
      } catch (e) { notify({ title: "filetree: config.json is invalid", body: String(e), level: "warning", timeout: 4000 }); }
      this.showSize ??= this.config.column === "size";
      cx.notify();
    });
    this.watchActivity(cx);
    cx.timer.every(10000, (cx) => this.refresh(cx));
    cx.timer.every(1000, (cx) => this.tick(cx));
  }

  savePrefs() {
    try { localStorage.setItem("prefs", JSON.stringify({ showHidden: this.showHidden, showSize: this.showSize, view: this.view })); } catch {}
  }

  setView(view, cx) {
    if (view === this.view) return;
    this.view = view;
    this.savePrefs();
    this.hits = null; this.searchSeq++;
    if (view === "tree" && this.query.trim()) this.search(this.query, cx);
    this.scrollTo = this.cursor || null;
    cx.notify();
  }

  // ── the folder shown ─────────────────────────────────────────────────────────────────
  wanted() {
    const loc = location();
    if (!this.follow && this.pinned) return { root: this.pinned, on: this.pinnedOn };
    return { root: loc.cwd, on: loc.on };
  }

  reset(root, on) {
    if (this.ctx?.root) this.saved.set(this.ctx.key, { folders: this.folders, cursor: this.cursor });
    const key = JSON.stringify([root, on]), s = this.saved.get(key);
    this.ctx = { key, root, on }; this.root = root; this.on = on;
    this.entries = new Map(); this.folders = new Set(s?.folders); this.pending = new Set();
    this.cursor = s?.cursor ?? ""; this.git = emptyGit(); this.index = null; this.hits = null; this.searchError = null;
    this.sizes = new Map(); this.sizing = new Set(); this.error = null; this.limited = false; this.read = null;
    this.loading = false; this.again = false; this.watched = null; this.scrollTo = this.cursor || null;
    if (this.query) { this.query = ""; this.input?.set_value(""); }
    this.closePreview();
  }

  current(ctx) { return this.ctx === ctx; }

  sync(cx) {
    const { root, on } = this.wanted();
    if (root === this.root && on === this.on) return;
    this.reset(root, on);
    this.refresh(cx);
  }

  refresh(cx) {
    if (!this.root) return;
    // Only while on screen; render catches up when the tree shows again.
    if (!onScreen()) { this.stale = true; return; }
    if (this.loading) { this.again = true; return; }
    const ctx = this.ctx;
    this.loading = true;
    cx.spawn(async (cx) => {
      let same = false;
      try {
        const paths = ["", ...this.folders], full = (path) => join(ctx.root, path);
        const at = paths.map(full);
        let listed, said = null;
        if (windows(ctx.on)) [listed, said] = await Promise.all([listDirs(at, null), script(GIT, [], { cwd: ctx.root }).then((r) => (r.code === 0 ? r.stdout : ""), () => "")]);
        else {
          // Folders and Git in one launch. The same answer as last time changes nothing on screen.
          const r = await exec("sh", ["-c", `${LIST}\nprintf '\\0\\0'\ncd "$1" && {\n${GIT}\n}`, NAME, ...at], { on: ctx.on });
          const read = JSON.stringify([paths, r.stdout]);
          if (this.current(ctx) && this.read === read && !this.error) { same = true; this.watch(cx); return; }
          this.read = read;
          const cut = r.stdout.indexOf("\0\0");
          listed = parseList(cut < 0 ? r.stdout : r.stdout.slice(0, cut), at, r.stderr);
          said = cut < 0 ? "" : r.stdout.slice(cut + 2);
        }
        if (!this.current(ctx)) return;
        this.readGit(said);
        this.limited = false;
        for (const path of paths) {
          const found = listed.get(full(path));
          if (!(found instanceof Error)) this.keepFolder(path, found);
          else if (!path) throw found;
          else { this.folders.delete(path); this.entries.delete(path); }
        }
        if (!this.current(ctx)) return;
        this.error = null;
        this.watch(cx);
      } catch (e) { if (this.current(ctx)) this.error = String(e?.message ?? e); }
      finally {
        if (this.current(ctx)) {
          this.loading = false;
          if (this.again) { this.again = false; this.refresh(cx); }
        }
        if (!same) cx.notify();
      }
    });
  }

  async loadFolder(path, ctx) {
    const at = join(ctx.root, path), found = (await listDirs([at], ctx.on)).get(at);
    if (found instanceof Error) throw found;
    this.read = null;
    if (this.current(ctx)) this.keepFolder(path, found);
  }

  // Unless it was closed meanwhile.
  keepFolder(path, { entries, more }) {
    if (path && !this.folders.has(path)) return;
    this.entries.set(path, entries);
    if (more) this.limited = true;
  }

  // GIT's answer; "\0\0" (an empty record, in none of its parts) between them. "" outside a repo.
  readGit(said) {
    const git = emptyGit();
    if (said) {
      const [top, status = "", numstat = ""] = said.split("\0\0");
      const [dir, prefix = ""] = top.split("\n");
      git.top = dir.trim(); git.prefix = prefix.trim();
      parseStatus(status, git);
      parseNumstat(numstat, git);
    }
    this.git = git;
  }

  watch(cx) {
    if (this.on || this.watched === this.root) return;
    const ctx = this.ctx, root = this.root;
    this.watched = root;
    cx.spawn(async (cx) => {
      try {
        while (this.current(ctx)) {
          const paths = await watchFolder(root);
          if (!this.current(ctx)) return;
          this.changed(paths, cx);
        }
      } catch { if (this.current(ctx)) this.watched = null; }
    });
  }

  changed(paths, cx) {
    const now = Date.now();
    this.recent = this.recent.filter((r) => now - r.at < 15000);
    this.recent.push({ at: now, paths });
    let structural = false;
    for (const abs of paths) {
      const rel = relTo(this.root, abs);
      if (rel === null || rel === ".git" || rel.startsWith(".git/")) continue;
      structural = true;
      for (const d of [...ancestors(rel), ""]) this.sizes.delete(d);
    }
    if (structural && !this.query) this.index = null;
    this.refresh(cx);
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) { this.folders.delete(folder); this.entries.delete(folder); }
    } else this.open([path], cx);
    cx.notify();
  }

  // Opens folders (and their parents) and loads what they hold.
  open(paths, cx, then) {
    const ctx = this.ctx, todo = [];
    for (const p of paths) for (const d of [...ancestors(p).reverse(), p]) if (d && !this.folders.has(d)) { this.folders.add(d); todo.push(d); }
    cx.spawn(async (cx) => {
      for (const d of todo) {
        if (!this.current(ctx)) return;
        if (this.entries.has(d) || this.pending.has(d)) continue;
        this.pending.add(d);
        try { await this.loadFolder(d, ctx); }
        catch { this.folders.delete(d); }
        finally { this.pending.delete(d); }
      }
      if (this.current(ctx)) then?.();
      cx.notify();
    });
  }

  collapseAll(cx) { this.folders = new Set(); for (const k of [...this.entries.keys()]) if (k) this.entries.delete(k); cx.notify(); }

  // ── search ───────────────────────────────────────────────────────────────────────────
  search(query, cx) {
    this.query = query; this.searchError = null;
    const q = query.trim().toLowerCase();
    // Recent filters its own short list in rows(); only the tree searches disk.
    if (!q || this.view !== "tree") { this.hits = null; cx.notify(); return; }
    const seq = ++this.searchSeq, ctx = this.ctx;
    this.searching = true;
    cx.spawn(async (cx) => {
      try {
        if (!this.index) {
          const index = await buildIndex(ctx.root, ctx.on);
          if (!this.current(ctx)) return;
          this.index = index;
        }
        if (seq !== this.searchSeq) return;
        const matches = this.index.all.filter((rel) => rel.toLowerCase().includes(q) && (this.showHidden || !rel.split("/").some((s) => s.startsWith("."))));
        const named = matches.filter((rel) => baseOf(rel).toLowerCase().includes(q));
        this.hits = [...new Set([...named, ...matches])].slice(0, FIND_LIMIT);
        this.cursor = this.hits[0] ?? "";
        this.scrollTo = this.cursor;
      } catch (e) { if (seq === this.searchSeq) { this.hits = []; this.searchError = String(e?.message ?? e); } }
      finally { if (seq === this.searchSeq) this.searching = false; cx.notify(); }
    });
  }

  clearSearch(cx) {
    this.query = ""; this.hits = null; this.searchError = null; this.searchSeq++;
    this.input.set_value("");
    cx.notify();
  }

  jump(cx) {
    if (this.view !== "tree") {
      const first = this.rows().find((r) => r.rel === this.cursor) ?? this.rows()[0];
      if (first) { this.cursor = first.rel; this.handle.focus(); this.openFile(first.rel, cx); }
      return;
    }
    const target = this.hits?.includes(this.cursor) ? this.cursor : this.hits?.[0];
    this.clearSearch(cx);
    if (!target) return;
    this.cursor = target;
    this.handle.focus();
    this.open(ancestors(target), cx, () => { this.scrollTo = target; });
  }

  // ── rows ─────────────────────────────────────────────────────────────────────────────
  rows() {
    const out = [], q = this.query.trim().toLowerCase();
    if (this.view === "recent") return this.recentRows(q);
    if (this.hits) {
      const keep = new Set(), kids = new Map(), dirs = this.index?.dirs ?? new Set();
      for (const h of this.hits) { keep.add(h); for (const a of ancestors(h)) keep.add(a); }
      for (const rel of keep) { const p = dirOf(rel); if (!kids.has(p)) kids.set(p, []); kids.get(p).push(rel); }
      const entryOf = (rel) => this.entries.get(dirOf(rel))?.find((e) => e.name === baseOf(rel)) ?? { name: baseOf(rel), dir: dirs.has(rel), size: null, mtime: 0 };
      const walk = (p, depth) => {
        const list = (kids.get(p) ?? []).sort((a, b) => Number(dirs.has(b)) - Number(dirs.has(a)) || collator.compare(baseOf(a), baseOf(b)));
        for (const rel of list) { const e = entryOf(rel); out.push({ rel, e, depth, open: kids.has(rel) }); if (kids.has(rel)) walk(rel, depth + 1); }
      };
      walk("", 0);
      return out;
    }
    const walk = (prefix, depth) => {
      for (const e of this.entries.get(prefix) ?? []) {
        if (!this.showHidden && e.name.startsWith(".")) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name, open = e.dir && this.folders.has(rel);
        out.push({ rel, e, depth, open });
        if (open && depth < 40) walk(rel, depth + 1);
      }
    };
    walk("", 0);
    return out;
  }

  // Recent: this tab's agent session, newest first, one row per file.
  recentRows(q) {
    const seen = new Set(), out = [];
    for (let i = this.history.length - 1; i >= 0; i--) {
      const h = this.history[i], rel = relTo(this.root, h.abs);
      if (!rel || seen.has(rel) || (q && !rel.toLowerCase().includes(q))) continue;
      seen.add(rel);
      const e = this.entries.get(dirOf(rel))?.find((x) => x.name === baseOf(rel)) ?? { name: baseOf(rel), dir: false, size: null, mtime: 0 };
      out.push({ rel, e, depth: 0, flat: true, recent: h });
    }
    return out;
  }

  isIgnored(rel) {
    if (!this.git.ignored.size) return false;
    for (let r = rel; r; r = dirOf(r)) if (this.git.ignored.has(r)) return true;
    return false;
  }
  underUntracked(rel) {
    if (!this.git.untracked.size) return false;
    for (let r = rel; r; r = dirOf(r)) if (this.git.untracked.has(r)) return true;
    return false;
  }

  // ── Agent session activity (herdr-nvim's miner, no hooks) ────────────────────────────
  /** @param {import("gpui-kit").Context} cx */
  watchActivity(cx) {
    /** @type {Map<string, import("./agent-files.js").Source & {path: string | null, miner: SessionFiles | null}>} */
    this.activitySessions = new Map();
    /** @type {string | null} */
    this.activityKey = null;
    /** @param {import("gpui-kit").Context} cx */
    const poll = (cx) => {
      // Only while on screen: the first poll once it shows again catches up.
      if (this.activityBusy || window()?.visible === false || !inView()) return;
      // Any change of the focus, panes or agents reruns render, so between those, and with its log quiet, the last
      // answer holds.
      const last = this.activitySessions.get(this.activityKey);
      const quiet = !this.activityKey || (last?.watch && !last.dirty && !this.activityRestoring);
      if (quiet && !this.moved && Date.now() - this.polledAt < LOG_POLL) return;
      this.moved = false; this.polledAt = Date.now();
      const f = focused(), mine = props()?.pane, tab = (mine && panes().find((p) => p.pane === mine)?.tab) ?? f?.tab;
      const candidates = agents().filter((a) => a.tab === tab && agentKind(a.app, a.program?.key));
      const agent = candidates.find((a) => a.address === f?.terminal || a.focused) ?? candidates[0];
      const facts = agent && terminals().find((t) => t.address === agent.address);
      const key = facts ? JSON.stringify([tab, agent.address, facts.foreground?.pid, facts.created_ms]) : null;
      if (key !== this.activityKey) {
        const left = this.activitySessions.get(this.activityKey), watch = left?.watch;
        if (watch) { left.watch = null; watch.cancel(); }
        this.activityKey = key; this.activityRestoring = true;
        this.history = []; this.flashes.clear(); cx.notify();
      }
      if (!key) return;
      // Its log is watched, and quiet since the last read.
      const known = this.activitySessions.get(key);
      if (known?.watch && !known.dirty && !this.activityRestoring && Date.now() - known.readAt < LOG_POLL - 500) return;
      this.activityBusy = true;
      cx.spawn(async (cx) => {
        try { await this.readActivity({ key, agent, facts }, cx); }
        catch (error) {
          // Remote cores can disappear; keep the last good list and retry on the next poll.
          if (this.activityKey === key) this.activityError = String(error);
        } finally { this.activityBusy = false; }
      });
    };
    poll(cx);
    // Polling also discovers new/resumed logs and works on remote machines (watchFolder is local).
    cx.timer.every(1000, poll);
  }

  /**
   * @param {{key: string, agent: import("herdr").AgentInfo, facts: {created_ms: number, cwd: string, foreground?: {pid?: number, cwd?: string}}}} request
   * @param {import("gpui-kit").Context} cx
   */
  async readActivity({ key, agent, facts }, cx) {
    let state = this.activitySessions.get(key);
    const on = agent.address.includes("/") ? agent.address.split("/")[0] : null;
    if (!state) {
      let since = facts.created_ms;
      if (facts.foreground?.pid) {
        const result = await exec("ps", ["-o", "etime=", "-p", String(facts.foreground.pid)], { on });
        const age = result.code === 0 ? parseEtime(result.stdout) : null;
        if (age !== null) since = Date.now() - age;
      }
      if (!Number.isFinite(since)) return;
      state = { kind: agentKind(agent.app, agent.program?.key), cwd: facts.foreground?.cwd || facts.cwd,
        since, on, path: null, miner: null };
      if (!state.cwd) return;
      this.activitySessions.set(key, state);
    }
    state.dirty = false; state.readAt = Date.now();
    const { path, text } = await lookAtSession(exec, state, state.miner);
    if (!path || this.activityKey !== key) return;
    const restore = this.activityRestoring || path !== state.path;
    let fresh;
    if (path !== state.path) {
      state.path = path; state.miner = new SessionFiles(state);
      fresh = await readSession(exec, state, state.miner);
    } else fresh = state.miner.append(text);
    // A long log comes a batch at a time: more on the next poll.
    if (state.miner.more) state.dirty = true;
    if (!on && this.activityKey === key) this.watchLog(state);
    if (this.activityKey !== key || (!fresh.length && !restore)) return;
    const mode = this.config.activity;
    for (const event of fresh) {
      if (Date.now() - event.at > TINT_MS) continue;
      if (mode === "reads and writes" || mode === (event.kind === "read" ? "reads" : "writes"))
        this.flash([event.abs], event.kind === "read" ? "purple" : "orange", cx, READ_REVEAL);
    }
    // flash supplies the existing reveal/tints; mined history supplies session timestamps,
    // deduplication and first-op-write badges, without persisting another tab's activity.
    const history = new Map((restore ? state.miner.history() : this.history).map((h) => [h.abs, h]));
    for (const event of fresh) { history.delete(event.abs); history.set(event.abs, event); }
    this.history = [...history.values()].sort((a, b) => a.at - b.at);
    this.activityRestoring = false;
    this.activityError = null;
    cx.notify();
  }

  // Marks a local session's log as changed, so quiet ones aren't read every second. Unwatchable: polled as before.
  /** @param {any} state */
  watchLog(state) {
    const dir = dirOf(state.path);
    if (state.watch?.dir === dir || state.unwatchable === dir) return;
    state.watch?.cancel();
    // What came between the last read and this watch.
    state.dirty = true;
    const watch = state.watch = { dir, cancel: () => watch.pending?.cancel() };
    (async () => {
      try {
        while (state.watch === watch) {
          watch.pending = watchFolder(dir);
          await watch.pending;
          state.dirty = true;
        }
      } catch { state.unwatchable = dir; if (state.watch === watch) state.watch = null; }
    })();
  }

  related(cwd) {
    const base = this.git.top || this.root;
    return Boolean(base && cwd && (relTo(base, cwd) !== null || relTo(cwd, base) !== null));
  }

  gitEvent(e, cx) {
    if (!this.related(e.cwd)) return;
    const a = e.actions?.[e.actions.length - 1];
    if (!a) return;
    this.chip = { label: e.actions.map((x) => x.label).join(" · "), tone: a.tone, state: e.state, detail: e.detail ?? "", at: e.at };
    if (e.state !== "running") {
      this.branchFlash = { tone: a.tone, at: Date.now() };
      if (e.paths?.length) this.flash(e.paths, "green", cx, READ_REVEAL);
      this.refresh(cx);
    }
  }

  flash(paths, tone, cx, limit) {
    const now = Date.now(), inside = [];
    for (const abs of paths) {
      const path = abs.replace(/\\/g, "/");
      this.flashes.set(path, { tone, at: now });
      const rel = relTo(this.root, abs);
      if (rel) inside.push(rel);
    }
    if (!inside.length || !this.config.follow || this.hits || this.view !== "tree") { cx.notify(); return; }
    const shown = inside.slice(0, limit), last = shown[shown.length - 1];
    this.open(shown.flatMap((rel) => ancestors(rel)), cx, () => { this.scrollTo = last; });
  }

  reveal(paths, cx) {
    const rels = paths.map((p) => relTo(this.root, p)).filter(Boolean);
    if (!rels.length) return;
    const last = rels[rels.length - 1];
    this.cursor = last;
    this.open(rels.flatMap((rel) => ancestors(rel)), cx, () => { this.scrollTo = last; });
  }

  flashOf(rel, open, now) {
    const abs = join(this.root, rel).replace(/\\/g, "/");
    const f = this.flashes.get(abs);
    if (f && now - f.at < TINT_MS) return { tone: f.tone, bright: now - f.at < FLASH_MS };
    // A folder that is closed over something lit glows faintly.
    if (!open && this.flashes.size) {
      const prefix = abs + "/";
      let best = null;
      for (const [p, v] of this.flashes) if (now - v.at < FLASH_MS && p.startsWith(prefix) && (!best || v.at > best.at)) best = v;
      if (best) return { tone: best.tone, bright: false };
    }
    return null;
  }

  // Redraws only when a highlight changes state (bright → tinted → gone), not every second.
  tick(cx) {
    const now = Date.now();
    let dirty = false;
    for (const [p, v] of this.flashes) {
      const age = now - v.at;
      if (age >= TINT_MS) { this.flashes.delete(p); dirty = true; }
      else if (age >= FLASH_MS && age < FLASH_MS + 1000) dirty = true;
    }
    if (this.chip && now - this.chip.at > (this.chip.state === "running" ? RUNNING_MS : CHIP_MS)) { this.chip = null; dirty = true; }
    if (this.branchFlash && now - this.branchFlash.at > FLASH_MS) { this.branchFlash = null; dirty = true; }
    if (this.showSize && this.view === "tree" && onScreen()) this.pumpSizes(cx);
    // Recent shows "4m ago"-style times; refresh them twice a minute, only while shown.
    if (this.view === "recent" && now - this.agoAt > 30000) { this.agoAt = now; dirty = true; }
    if (dirty) cx.notify();
  }

  // ── sizes ────────────────────────────────────────────────────────────────────────────
  pumpSizes(cx) {
    if (windows(this.on)) return;
    const ctx = this.ctx;
    for (const rel of this.visible) {
      if (this.sizing.size >= 2) break;
      if (this.sizes.has(rel) || this.sizing.has(rel)) continue;
      this.sizing.add(rel);
      cx.spawn(async (cx) => {
        try {
          const r = await exec("du", ["-sk", "--", join(ctx.root, rel)], { on: ctx.on });
          const kb = Number(r.stdout.split(/\s/)[0]);
          if (this.current(ctx)) this.sizes.set(rel, Number.isFinite(kb) ? kb * 1024 : -1);
        } catch { if (this.current(ctx)) this.sizes.set(rel, -1); }
        finally { this.sizing.delete(rel); cx.notify(); }
      });
    }
  }

  // ── preview and opening ──────────────────────────────────────────────────────────────
  closePreview() {
    this.code?.release();
    this.code = null; this.md = null; this.file = null; this.fileError = null;
  }

  // inRender: called while drawing (a request from another mod), where notify is refused.
  show(rel, cx, inRender = false) {
    this.closePreview();
    this.file = rel;
    const ctx = this.ctx;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(join(ctx.root, rel), { on: ctx.on });
        if (this.file !== rel || !this.current(ctx)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const value = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        const ext = rel.includes(".") ? rel.split(".").pop().toLowerCase() : "txt";
        if (ext === "md" || ext === "markdown" || ext === "mdx") { this.md = value; return; }
        const t = theme();
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, value,
          font_family: settings().font_family, font_size: 12,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === rel && this.current(ctx)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
    if (!inRender) cx.notify();
  }

  // Double-click and Enter: "nvim" uses the tab's persistent pane; "preview"
  // stays here; "" uses the default app; other commands support {path} and {dir}.
  openFile(rel, cx) {
    const how = String(this.config.open ?? "preview").trim(), abs = join(this.root, rel);
    if (how === "preview" || this.on) { this.show(rel, cx); return; }
    if (how === "nvim") {
      const at = place();
      if (!at || !panelState(layout())) { this.show(rel, cx); return; }
      run(`${NAME}.open:${encodeURIComponent(JSON.stringify({ at, file: abs, root: this.root, rel }))}`);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        if (!how) await openExternal(abs);
        else {
          const argv = words(how), dir = abs.replace(/[\\/][^\\/]*$/, "");
          const filled = argv.map((w) => w.replace(/\{(path|dir)\}/g, (_, k) => (k === "path" ? abs : dir)));
          const r = await exec(filled[0], [...filled.slice(1), ...(argv.some((w) => w.includes("{path}")) ? [] : [abs])], { cwd: dir });
          if (r.code !== 0) throw new Error(r.stderr.trim() || `${filled[0]} exited ${r.code}`);
        }
      } catch (e) { notify({ title: "Could not open the file", body: String(e?.message ?? e), level: "error", timeout: 4000 }); this.show(rel, cx); }
      cx.notify();
    });
  }

  openMenu(rel, dir) {
    const menu = { root: this.root, rel, abs: join(this.root, rel), dir, local: !this.on };
    openOverlay({ mod: NAME, kind: "popup", width: 210, height: menuItems(menu).length * 28 + 10, props: { menu } });
  }

  // A virtual list's rows can't hold handlers, so the list reports the row and
  // a second press on the same row within 450 ms is the double-click.
  press(rel, cx) {
    const r = this.rows().find((x) => x.rel === rel);
    if (!r) return;
    const now = Date.now(), double = this.lastPress?.rel === rel && now - this.lastPress.at < 450;
    this.lastPress = double ? null : { rel, at: now };
    this.handle.focus();
    this.cursor = rel;
    if (r.flat && r.e.dir) this.revealInTree(rel, cx);
    else if (r.e.dir) { if (this.hits) this.jump(cx); else if (!double) this.toggle(rel, cx); }
    else if (double) this.openFile(rel, cx);
    cx.notify();
  }

  // ── keyboard ─────────────────────────────────────────────────────────────────────────
  move(rows, delta) {
    if (!rows.length) return;
    const at = rows.findIndex((r) => r.rel === this.cursor);
    const next = Math.max(0, Math.min(rows.length - 1, at < 0 ? (delta > 0 ? 0 : rows.length - 1) : at + delta));
    this.cursor = rows[next].rel;
    this.scroll.scroll_to_item(next);
  }

  revealInTree(rel, cx) {
    this.setView("tree", cx);
    if (this.query) this.clearSearch(cx);
    this.cursor = rel;
    this.open(ancestors(rel), cx, () => { this.scrollTo = rel; });
  }

  key(e, cx) {
    const k = e.key, rows = this.rows(), cur = rows.find((r) => r.rel === this.cursor);
    if (this.typing) {
      if (k === "escape") { if (this.query) this.clearSearch(cx); else this.handle.focus(); }
      else if (k === "down" || k === "up") this.move(rows, k === "down" ? 1 : -1);
      else return;
      cx.stop_propagation(); cx.notify(); return;
    }
    if (this.file) {
      if (k === "escape" || k === "left" || k === "h") this.closePreview();
      else if (k === "o" && !this.on) openExternal(join(this.root, this.file)).catch(() => {});
      else return;
      cx.stop_propagation(); cx.notify(); return;
    }
    const shift = e.modifiers?.shift;
    if (k === "up" || k === "k") this.move(rows, -1);
    else if (k === "down" || k === "j") this.move(rows, 1);
    else if (k === "pageup") this.move(rows, -10);
    else if (k === "pagedown") this.move(rows, 10);
    else if (k === "home") this.move(rows, -rows.length);
    else if (k === "end") this.move(rows, rows.length);
    else if (k === "/") { this.input.focus(); }
    else if (k === ".") { this.showHidden = !this.showHidden; this.savePrefs(); }
    else if (k === "escape") { if (this.query) this.clearSearch(cx); else this.cursor = ""; }
    else if (/^[1-9]$/.test(k) && VIEWS[Number(k) - 1]) this.setView(VIEWS[Number(k) - 1][0], cx);
    else if (!cur) return;
    else if (cur.flat && (k === "right" || k === "l")) this.revealInTree(cur.rel, cx);
    else if (cur.flat && (k === "left" || k === "h")) return;
    else if (cur.flat && cur.e.dir && (k === "enter" || k === "space")) this.revealInTree(cur.rel, cx);
    else if ((k === "right" || k === "l") && cur.e.dir && !cur.open) this.toggle(cur.rel, cx);
    else if (k === "left" || k === "h") { if (cur.e.dir && cur.open && !this.hits) this.toggle(cur.rel, cx); else if (dirOf(cur.rel) || cur.depth) { this.cursor = dirOf(cur.rel); this.scrollTo = this.cursor; } }
    else if (k === "enter") { if (this.hits) this.jump(cx); else if (cur.e.dir) this.toggle(cur.rel, cx); else this.openFile(cur.rel, cx); }
    else if (k === "space") { if (cur.e.dir) this.toggle(cur.rel, cx); else this.show(cur.rel, cx); }
    else if (k === "p" && !cur.e.dir) this.show(cur.rel, cx);
    else if (k === "y") copy(cx, shift ? join(this.root, cur.rel) : cur.rel);
    else if (k === "a") sendToAgent(cx, join(this.root, cur.rel));
    else return;
    cx.stop_propagation(); cx.notify();
  }

  // ── drawing ──────────────────────────────────────────────────────────────────────────
  // A 26 px icon button from [id, svg, tooltip, action, on]; a toggle that is on keeps its
  // fill under the pointer. The tooltip's text before its shortcut names it for screen readers.
  iconButton([id, icon, tip, act, on], t) {
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(on ? t.foreground : t.muted).when(Boolean(on), (el) => el.bg(t.selected))
      .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip.split("  ")[0])
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { act(cx); cx.notify(); })
      .child(svg(ICON(icon)).size(14));
  }

  pill(letter, color, t, R) {
    return div().size(16).flex_none().flex().items_center().justify_center().rounded(Math.min(R, 3)).bg(alpha(t, color, 0.15)).text_color(color).text_size(11).font_semibold().child(letter);
  }

  // A row of Recent: a status pill, the name, then what happened to it.
  flatRow(r, t, R, now) {
    const { rel, e } = r, tone = tones(t), selected = rel === this.cursor;
    const fl = this.flashOf(rel, true, now), lit = fl ? tone[fl.tone] : null;
    const pulse = (el) => el.loop("opacity", { from: 0.35, to: 1, period: 900 });
    const h = r.recent, color = h.kind === "read" ? tone.purple : h.kind === "commit" ? tone.green : tone.orange;
    return h_flex().id(`ft-${rel}`).h(ROW).flex_none().pl(8).pr(10).gap(7).items_center().rounded(R).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected)).when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(fl?.bright) && !selected, (el) => el.bg(alpha(t, lit, 0.13)))
      .child(this.pill(h.kind === "read" ? "R" : h.kind === "commit" ? "C" : "W", color, t, R).when(Boolean(fl?.bright), pulse))
      .child(div().flex_none().max_w(Math.max(80, this.width * 0.5)).truncate().text_color(lit ?? t.foreground).child(e.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dirOf(rel)))
      .child(div().flex_none().text_size(11).text_color(color).child(h.newlyCreated ? "new" : h.kind === "read" ? "read" : h.kind === "commit" ? "committed" : "wrote"))
      .child(div().flex_none().w(26).text_size(11).text_color(t.dim).text_right().child(ago(h.at)));
  }

  row(r, t, R, now) {
    if (r.flat) return this.flatRow(r, t, R, now);
    const { rel, e, depth, open } = r, g = this.git, tone = tones(t);
    const status = g.status.get(rel) ?? (this.underUntracked(rel) ? "?" : null);
    const ignored = !status && this.isIgnored(rel);
    const fl = this.flashOf(rel, open, now), lit = fl ? tone[fl.tone] : null;
    const gc = gitColor(t, status), hidden = e.name.startsWith(".");
    const nameColor = lit ?? (ignored ? t.dim : gc ?? (hidden ? t.muted : t.foreground));
    const loc = !e.dir ? g.diff.get(rel) : null, counts = e.dir ? g.counts.get(rel) : null;
    const meta = this.showSize
      ? (e.dir ? (this.sizes.has(rel) ? formatSize(this.sizes.get(rel)) : "…") : formatSize(e.size))
      : (!e.dir && !loc && this.width > 250 ? stamp(e.mtime) : "");
    const selected = rel === this.cursor;
    const pulse = (el) => el.loop("opacity", { from: 0.35, to: 1, period: 900 });
    // While a read, write or commit lights the row, a pill says which, not only its color.
    return h_flex().id(`ft-${rel}`).h(ROW).flex_none().pl(6 + depth * 14).pr(10).gap(6).items_center().rounded(R).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected)).when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(fl?.bright) && !selected, (el) => el.bg(alpha(t, lit, 0.13)))
      .child(e.dir ? svg(ICON(`chevron-${open ? "down" : "right"}`)).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(image(fileIcon(rel, e.dir, open, settings().dark !== false)).size(16).flex_none().when(Boolean(fl?.bright), pulse))
      .child(div().flex_1().min_w(0).truncate().text_color(nameColor).when(selected, (el) => el.font_medium())
        .when(status === "D" && !e.dir, (el) => el.line_through()).child(e.name + (e.link ? " ↪" : "")))
      .when(Boolean(fl), (el) => el.child(this.pill((KIND[fl.tone] ?? "write")[0].toUpperCase(), lit, t, R)))
      .when(Boolean(meta), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(meta)))
      .when(Boolean(loc?.[0]), (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${loc[0]}`)))
      .when(Boolean(loc?.[1]), (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${loc[1]}`)))
      .when(Boolean(counts), (el) => el.children(this.countChips(counts, t)))
      .when(!counts && Boolean(status), (el) => el.child(div().flex_none().w(10).text_size(11).font_semibold().text_color(gc).child(status)))
      .when(!counts && !status && ignored, (el) => el.child(div().flex_none().w(10).text_size(11).text_color(t.dim).child("⊘")));
  }

  countChips(c, t) {
    const out = [];
    if (c[0]) out.push(div().flex_none().text_size(11).text_color(t.ansi2).child(`?:${c[0]}`));
    if (c[1]) out.push(div().flex_none().text_size(11).text_color(t.ansi11 ?? t.ansi3).child(`M:${c[1]}`));
    if (c[2]) out.push(div().flex_none().text_size(11).text_color(t.ansi1).child(`D:${c[2]}`));
    return out;
  }

  // Branch, totals, a bar of modified / new / deleted, and its legend.
  summary(t) {
    const g = this.git, b = g.branch, tone = tones(t);
    if (!g.top) return h_flex().h(28).flex_none().px(10).gap(6).items_center().text_size(12).text_color(t.dim).border_b(1).border_color(t.border)
      .child(div().truncate().child(this.root ? "Not a git repo" : ""));
    const lit = this.branchFlash ? tone[this.branchFlash.tone] : null, totals = g.diff.get("") ?? [0, 0];
    const c = g.counts.get("") ?? [0, 0, 0], total = c[0] + c[1] + c[2];
    const parts = [[c[1], tone.yellow, "modified"], [c[0], tone.green, "new"], [c[2], tone.red, "deleted"]].filter(([n]) => n > 0);
    const room = Math.max(40, this.width - 20 - 2 * (parts.length - 1));
    return v_flex().flex_none().px(10).pt(9).pb(8).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().gap(6).items_center().text_size(12)
        .child(svg(ICON("git-branch")).size(12).flex_none().text_color(lit ?? t.foreground))
        .child(div().min_w(0).truncate().font_medium().text_color(lit ?? t.foreground).when(Boolean(lit), (el) => el.loop("opacity", { from: 0.4, to: 1, period: 900 })).child(b?.head ?? "…"))
        .when(Boolean(b?.ahead), (el) => el.child(div().flex_none().text_color(tone.teal).child(`↑${b.ahead}`)))
        .when(Boolean(b?.behind), (el) => el.child(div().flex_none().text_color(tone.blue).child(`↓${b.behind}`)))
        .child(div().flex_1())
        .when(Boolean(totals[0]), (el) => el.child(div().flex_none().text_color(t.ansi2).child(`+${totals[0]}`)))
        .when(Boolean(totals[1]), (el) => el.child(div().flex_none().text_color(t.ansi1).child(`−${totals[1]}`))))
      .child(total
        ? h_flex().h(4).gap(2).children(parts.map(([n, color]) => div().h_full().w(Math.max(3, (room * n) / total)).bg(color)))
        : div().h(4).w_full().bg(t.raised))
      .child(h_flex().gap(12).items_center().text_size(11).text_color(t.dim)
        .when(!total, (el) => el.child(div().child("clean · nothing to commit")))
        .children(parts.map(([n, color, label]) => h_flex().flex_none().gap(4).items_center().child(div().size(7).bg(color)).child(`${n} ${label}`)))
        .child(div().flex_1().min_w(0).truncate().text_right().child(b?.upstream ?? "")));
  }

  footer(t) {
    const c = this.chip, tone = tones(t);
    if (!this.cursor && !c) return null;
    const color = c ? (c.state === "failed" ? tone.red : tone[c.tone] ?? t.accent) : null;
    const hash = c?.state === "done" ? c.detail.split(" ")[0] : "";
    return h_flex().h(24).flex_none().px(10).gap(8).items_center().text_size(11).border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.cursor ? this.cursor : ""))
      .when(Boolean(c), (el) => el.child(h_flex().flex_none().gap(4).items_center().text_color(color)
        .child(div().when(c.state === "running", (d) => d.font_semibold().loop("opacity", { from: 0.4, to: 1, period: 1000 })).child(c.state === "running" ? `${c.label}…` : c.state === "done" ? `✓ ${c.label}` : c.label))
        .when(Boolean(hash), (d) => d.child(div().text_color(t.dim).child(hash)))));
  }

  renderMenu(cx) {
    const t = theme(), m = this.menu, R = frameLook().radius;
    const close = () => closeOverlay(props().overlay);
    const item = ({ id, label, act }) => div().id(id).h(28).px(10).flex().items_center().rounded(R).cursor_pointer().text_size(13)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { close(); act(cx); }).child(label);
    return v_flex().id("ft-menu").size_full().p(5).gap(0).bg(t.popover ?? t.surface).text_color(t.foreground).children(menuItems(m).map(item));
  }

  render(cx) {
    if (this.menu) return this.renderMenu(cx);
    if (this.controller) { this.controller.look(cx); return div(); }
    if (this.toggleOverlay) return div();
    this.moved = true;
    this.sync(cx);
    const req = shared(`${NAME}.preview`);
    if (req && req.n !== this.seenPreview) { this.seenPreview = req.n; if (req.root === this.root) this.show(req.rel, cx, true); }
    // Another mod (session-bar's changed chip) asks for a view.
    const want = shared(`${NAME}.view`);
    if (want && want.n !== this.seenView) {
      this.seenView = want.n;
      if (VIEWS.some(([v]) => v === want.view)) { this.view = want.view; this.hits = null; this.closePreview(); this.savePrefs(); }
    }
    if (this.stale && onScreen()) { this.stale = false; this.refresh(cx); }
    const t = theme(), look = frameLook(), R = look.radius, now = Date.now(), panel = Boolean(props()?.panel);
    const rows = this.file ? [] : this.rows();
    if (this.scrollTo !== null && this.scrollTo !== undefined) {
      const at = rows.findIndex((r) => r.rel === this.scrollTo);
      if (at >= 0) { this.scroll.scroll_to_item(at, "center"); this.scrollTo = null; }
      else if (!this.pending.size && !this.loading) this.scrollTo = null;
    }
    // In the right panel stack ({panel: true}) a flush 42 px header like its neighbours';
    // elsewhere the shown layout's pane header height, on chrome.
    const title = this.file ? baseOf(this.file) : "Files", subtitle = this.file ? dirOf(this.file) : this.root ? baseOf(this.root) : "";
    const btn = (b) => this.iconButton(b, t);
    const header = h_flex().h(panel ? 42 : look.header).flex_none().px(panel ? 12 : 8).gap(6).items_center().border_b(1).border_color(t.border).when(!panel, (el) => el.bg(t.chrome))
      .when(Boolean(this.file), (el) => el
        .child(h_flex().id("ft-back").h(22).px(6).gap(2).flex_none().items_center().rounded(5).cursor_pointer().text_size(12).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Back to the tree  Esc")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { this.closePreview(); cx.notify(); })
          .child(svg(ICON("chevron-left")).size(14).flex_none()).child("Files"))
        .child(image(fileIcon(this.file, false, false, settings().dark !== false)).size(14).flex_none()))
      .child(div().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(title))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(subtitle))
      .when(Boolean(this.file), (el) => el.children([
        ...(this.on ? [] : [["ft-ext", "external-link", "Open in default app  o", () => openExternal(join(this.root, this.file)).catch(() => {})]]),
        ["ft-copy", "copy", "Copy path", (cx) => copy(cx, this.file)],
        ["ft-send", "at-sign", "Send to agent", (cx) => sendToAgent(cx, join(this.root, this.file))],
      ].map(btn)))
      .when(!this.file, (el) => el.child(h_flex().flex_none().gap(2).items_center().children(VIEWS.map(([id, label, icon], i) => {
        const on = this.view === id;
        return h_flex().id(`ft-tab-${id}`).h(22).px(6).gap(5).flex_none().items_center().rounded(5).cursor_pointer().text_size(12)
          .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .tooltip(`${label}  ${i + 1}`).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => this.setView(id, cx))
          .child(svg(ICON(icon)).size(12).flex_none())
          .when(on || this.width >= 300, (el) => el.child(label));
      }))));

    // Tools sit beside the filter box and change with the view.
    const tools = this.view === "tree" ? [
      ["ft-up", "arrow-up", "Up a folder", () => { if (!this.root) return; this.follow = false; this.pinned = this.root.replace(/[\\/][^\\/]+[\\/]?$/, "") || "/"; this.pinnedOn = this.on; }],
      ["ft-home", "house", this.follow ? "Following the focused pane" : "Back to the focused pane's folder", () => { this.follow = true; this.pinned = null; }, this.follow],
      ["ft-hidden", this.showHidden ? "eye" : "eye-off", this.showHidden ? "Hide dotfiles  ." : "Show dotfiles  .", () => { this.showHidden = !this.showHidden; this.savePrefs(); }, this.showHidden],
      ["ft-size", "sigma", this.showSize ? "Show dates" : "Show sizes", () => { this.showSize = !this.showSize; this.savePrefs(); }, Boolean(this.showSize)],
      ["ft-collapse", "chevrons-down-up", "Collapse all", (cx) => this.collapseAll(cx)],
    ] : [
      ["ft-forget", "eraser", "Clear the list", () => { this.history = []; try { localStorage.setItem("history", "[]"); } catch {} }],
    ];

    const root = v_flex().id(NAME).size_full().min_h(0).overflow_hidden().bg(panel ? t.chrome : t.surface).text_color(t.foreground).text_size(13)
      .when(panel, (el) => el.rounded(9))
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => {
        if (size.width > 0 && size.height > 0) setShared(`${NAME}.tree-laid-out`, (shared(`${NAME}.tree-laid-out`) ?? 0) + 1);
        if (Math.abs(size.width - this.width) > 4) { this.width = size.width; cx.notify(); }
      })
      .child(header);

    if (this.file) {
      return root.child(this.code ? Editor.new(this.code).flex_1().min_h(0)
        : this.md !== null ? div().id("ft-md").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).child(TextView.markdown("ft-md-text", this.md).selectable(true))
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…"));
    }

    // A note only fills an empty list. A search error stays under the filter box; a failed
    // refresh over rows already shown sits below them.
    const q = this.query.trim();
    const note = rows.length ? null : this.error || (!this.root ? "No folder"
      : this.view === "recent" ? (q ? "No matches" : "Files your agent reads and writes appear here.")
      : this.searching ? "Searching…" : this.searchError ? null : this.hits ? "No matches" : this.loading ? "Loading files…" : "Empty folder");
    return root
      .child(this.summary(t))
      .child(h_flex().flex_none().mx(6).mt(6).mb(4).gap(2).items_center()
        .child(h_flex().flex_1().min_w(0).h(26).pl(8).pr(this.query ? 1 : 8).gap(6).items_center().rounded(R).bg(t.canvas ?? t.surface).border_1().border_color(this.typing ? t.accent : t.input ?? t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(svg(ICON("search")).size(12).flex_none().text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground))
          .when(Boolean(this.query), (el) => el.child(div().id("ft-clear").size(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer().text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Clear filter  Esc").accessibility_label("Clear filter")
            .on_click((_e, cx) => this.clearSearch(cx)).child(svg(ICON("x")).size(14)))))
        .children(tools.map(btn)))
      .when(Boolean(this.searchError), (el) => el.child(div().flex_none().mx(6).mb(4).px(2).truncate().text_size(11).text_color(t.ansi1).child(`Search failed · ${this.searchError}`)))
      .child(div().flex_1().min_h(0).relative().px(4)
        .child(v_virtual_list("ft-rows", rows.length, ROW, (i) => rows[i]?.rel ?? String(i), (range) => {
          const shown = rows.slice(range.start, range.end);
          this.visible = shown.filter((r) => !r.flat && r.e?.dir).map((r) => r.rel);
          return shown.map((r) => this.row(r, t, R, now));
        }).track_scroll(this.scroll).size_full()
          .on_item_click((rel, cx) => this.press(rel, cx))
          .on_item_secondary_click((rel, _e, cx) => { const r = this.rows().find((x) => x.rel === rel); if (!r) return; this.cursor = rel; this.openMenu(rel, r.e.dir); cx.notify(); }))
        .child(Scrollbar.vertical("ft-rows").viewport_from_layout().absolute().inset_0())
        .when(Boolean(note), (el) => el.child(div().absolute().top(4).left(0).right(0).px(10).text_size(12).text_color(t.dim).child(note))))
      .when(Boolean(this.error) && rows.length > 0, (el) => el.child(div().px(10).py(3).truncate().text_size(11).text_color(t.ansi1).child(this.error)))
      .when(this.limited, (el) => el.child(div().px(10).py(3).text_size(11).text_color(t.dim).child(`Folders show their first ${PER_FOLDER} entries`)))
      .when(Boolean(this.hits?.length >= FIND_LIMIT), (el) => el.child(div().px(10).py(3).text_size(11).text_color(t.dim).child(`First ${FIND_LIMIT} matches · Enter jumps to the selected one`)))
      .when(Boolean(this.cursor || this.chip), (el) => el.child(this.footer(t)));
  }
}
