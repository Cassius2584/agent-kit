// Loads a core module the way an app gets it: its text evaluated as plain declarations. `scope` supplies what the module "needs" (see manifest.json).
const fs = require("fs"), path = require("path");
const core = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(core, "manifest.json"), "utf8"));
function load(name, scope = {}, extra = "") {
  const m = manifest[name];
  if (!m) throw new Error("no module " + name);
  const src = fs.readFileSync(path.join(core, m.file), "utf8");
  const keys = Object.keys(scope);
  return new Function(...keys, src + `\nreturn {${m.exports.join(",")}${extra ? "," + extra : ""}};`)(...keys.map((k) => scope[k]));
}
function tester() {
  let fail = 0, n = 0;
  const t = (name, got, want) => { n++; const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) { fail++; console.log("FAIL", name, "got", JSON.stringify(got), "want", JSON.stringify(want)); } };
  const done = (label) => { console.log(`${label}: ${n - fail}/${n} passed`); if (fail) process.exit(1); };
  return { t, done };
}
module.exports = { load, tester, manifest, core };
