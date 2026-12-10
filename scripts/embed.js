#!/usr/bin/env node
// Inlines agent-kit's core modules into an app's HTML at build time.
//
//   node <agent-kit>/scripts/embed.js [--app <dir>] [--check] [--html a.html,b.html] [--kit <agent-kit dir>]
//
// Every /*KIT:<name>:BEGIN ...*/ ... /*KIT:<name>:END*/ block in the app's HTML files is replaced with the current text of
// core/<name>.js (see core/manifest.json), and the agent-kit version and commit are written to <app>/kit.lock.
// With --check nothing is written: exit 1 if any embedded block differs from its source or kit.lock is out of step.
//
// Where agent-kit comes from: --kit <dir> if given, else <app>/node_modules/agent-kit if present, else the sibling folder <app>/../agent-kit.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { spawnSync } = require("child_process");

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
const isKit = (d) => fs.existsSync(path.join(d, "core", "manifest.json"));

function findKit(appRoot) {
  for (const d of [path.join(appRoot, "node_modules", "agent-kit"), path.join(appRoot, "..", "agent-kit")]) if (isKit(d)) return path.resolve(d);
  return null;
}

function kitCommit(kit, appRoot) {
  const g = spawnSync("git", ["-C", kit, "rev-parse", "HEAD"], { encoding: "utf8" });
  const top = spawnSync("git", ["-C", kit, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  // only inside the kit's own repo: a copy in node_modules sits inside the app's repo, whose HEAD isn't the kit's
  if (g.status === 0 && top.status === 0 && fs.realpathSync(top.stdout.trim()) === fs.realpathSync(kit)) return g.stdout.trim();
  try { const j = JSON.parse(fs.readFileSync(path.join(kit, "package.json"), "utf8")); if (j.gitHead) return j.gitHead; } catch {}
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(appRoot, "package-lock.json"), "utf8"));
    const m = /#([0-9a-f]{7,40})$/.exec(lock.packages?.["node_modules/agent-kit"]?.resolved || "");
    if (m) return m[1];
  } catch {}
  return "unknown";
}

function loadModules(kit) {
  const manifest = JSON.parse(fs.readFileSync(path.join(kit, "core", "manifest.json"), "utf8")), out = {};
  for (const [name, m] of Object.entries(manifest)) {
    const text = fs.readFileSync(path.join(kit, "core", m.file), "utf8").replace(/\n+$/, "") + "\n";
    if (text.includes(`/*KIT:${name}:END*/`)) throw new Error(`core/${m.file} contains its own END marker`);
    out[name] = text;
  }
  return { manifest, modules: out };
}

// The blocks in one HTML text: html.slice(from, to) is the text between the BEGIN comment's line and the END marker.
function blocks(html, file = "") {
  const out = [], re = /\/\*KIT:([\w-]+):BEGIN/g; let m;
  while ((m = re.exec(html))) {
    const name = m[1], close = html.indexOf("*/", m.index), nl = html.indexOf("\n", close);
    const end = html.indexOf(`/*KIT:${name}:END*/`, m.index);
    if (close < 0 || nl < 0 || end < 0 || end < nl) throw new Error(`${file}: block "${name}" has no END marker`);
    out.push({ name, begin: m.index, from: nl + 1, to: end });
    re.lastIndex = end;
  }
  return out;
}

const beginLine = (name, file) => `/*KIT:${name}:BEGIN from agent-kit core/${file}; run npm run embed, don't edit here*/`;

function embedHtml(html, modules, manifest, file = "") {
  const found = blocks(html, file); let out = "", at = 0;
  for (const b of found) {
    if (!modules[b.name]) throw new Error(`${file}: no module "${b.name}" in agent-kit`);
    out += html.slice(at, b.begin) + beginLine(b.name, manifest[b.name].file) + "\n" + modules[b.name];
    at = b.to;
  }
  return { html: out + html.slice(at), names: found.map((b) => b.name) };
}

function run(appRoot, { check = false, htmlFiles = null, kit = null } = {}) {
  kit = kit || findKit(appRoot);
  if (!kit) return { ok: false, messages: ["agent-kit not found: install it (node_modules/agent-kit) or put it next to this app (../agent-kit)"] };
  const { modules, manifest } = loadModules(kit);
  const files = htmlFiles || fs.readdirSync(appRoot).filter((f) => f.endsWith(".html")).sort();
  const messages = [], used = {}; let ok = true;
  for (const f of files) {
    const p = path.join(appRoot, f), html = fs.readFileSync(p, "utf8");
    if (!html.includes("/*KIT:")) continue;
    let r; try { r = embedHtml(html, modules, manifest, f); } catch (e) { return { ok: false, messages: [e.message] }; }
    for (const n of r.names) used[n] = sha(modules[n]);
    if (r.html !== html) {
      if (check) { ok = false; messages.push(`${f}: embedded agent-kit blocks differ from the source (run npm run embed)`); }
      else { fs.writeFileSync(p, r.html); messages.push(`${f}: embedded ${r.names.join(", ")}`); }
    } else messages.push(`${f}: ${r.names.join(", ")} up to date`);
  }
  const version = JSON.parse(fs.readFileSync(path.join(kit, "package.json"), "utf8")).version;
  const lockPath = path.join(appRoot, "kit.lock"), sorted = Object.fromEntries(Object.entries(used).sort());
  if (check) {
    let lock = null; try { lock = JSON.parse(fs.readFileSync(lockPath, "utf8")); } catch {}
    if (!lock) { ok = false; messages.push("kit.lock is missing or not JSON (run npm run embed)"); }
    else if (JSON.stringify(lock.blocks) !== JSON.stringify(sorted)) { ok = false; messages.push("kit.lock lists different blocks from the HTML (run npm run embed)"); }
    else if (lock.version !== version) { ok = false; messages.push(`kit.lock says agent-kit ${lock.version} but ${version} is installed (run npm run embed)`); }
  } else {
    const lock = { version, commit: kitCommit(kit, appRoot), blocks: sorted };
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
    messages.push(`kit.lock: agent-kit ${version} @ ${lock.commit.slice(0, 12)}`);
  }
  return { ok, messages };
}

if (require.main === module) {
  const a = process.argv.slice(2), val = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
  const check = a.includes("--check");
  const r = run(path.resolve(val("--app") || process.cwd()), { check, htmlFiles: val("--html") ? val("--html").split(",") : null, kit: val("--kit") ? path.resolve(val("--kit")) : null });
  for (const m of r.messages) (r.ok ? console.log : console.error)(m);
  if (r.ok && check) console.log("kit: embedded blocks match agent-kit");
  process.exit(r.ok ? 0 : 1);
}
module.exports = { run, findKit, blocks, embedHtml, loadModules, kitCommit, beginLine };
