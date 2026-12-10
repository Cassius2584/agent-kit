// Tests for core/libs.js (vendored Chart.js for exhibits). Run: node core/tests/libs.test.js
const fs = require("fs"), path = require("path"), zlib = require("zlib"), { spawnSync } = require("child_process");
const { load, tester } = require("./load");
const { t, done } = tester();
const root = path.join(__dirname, "..", "..");
const L = load("libs", { atob, Blob, Response, DecompressionStream });
const all = JSON.parse(fs.readFileSync(path.join(root, "libs", "libs.json"), "utf8"));
// exhibits may load only the entries with no other target; Rough.js is for the sketch module (core/roughlib.js, tested in sketch.test.js)
const meta = Object.fromEntries(Object.entries(all).filter(([, m]) => !m.target));

t("the whitelist is exactly what libs.json lists", L.kitLibNames(), Object.keys(meta));
t("chart is in it", L.kitLibNames().includes("chart"), true);
t("every library has a licence file", Object.values(all).every((m) => fs.existsSync(path.join(root, "libs", m.licenceFile))), true);
t("rough is not offered to exhibits", L.kitLibNames().includes("rough"), false);
t("every licence is MIT", Object.values(all).every((m) => /MIT License/.test(fs.readFileSync(path.join(root, "libs", m.licenceFile), "utf8"))), true);
t("pinned versions agree with the file banner", Object.entries(all).every(([, m]) => new RegExp("v" + m.version.replace(/\./g, "\\.")).test(fs.readFileSync(path.join(root, "libs", m.file), "utf8").slice(0, 200))), true);

(async () => {
  for (const name of L.kitLibNames()) {
    const text = await L.kitLibText(name), src = fs.readFileSync(path.join(root, "libs", meta[name].file), "utf8");
    t(name + " unpacks to the vendored file (less its source-map comment)", text === src.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n"), true);
    t(name + " reports its byte length", Buffer.byteLength(text), L.KIT_LIBS[name].bytes);
    t(name + " has no closing script tag (safe to inline)", /<\/script/i.test(text), false);
    t(name + " has no source-map comment", /sourceMappingURL/.test(text), false);
    t(name + " second call is cached", (await L.kitLibText(name)) === text, true);
    t(name + " stays small as base64", L.KIT_LIBS[name].gz.length < 150000, true);
    t(name + " base64 is a real gzip", zlib.gunzipSync(Buffer.from(L.KIT_LIBS[name].gz, "base64")).length, L.KIT_LIBS[name].bytes);
    t(name + " defines its global", new Function(text + `\nreturn typeof ${meta[name].global};`).call({}) === "undefined" ? "no" : "yes", "yes");
  }
  for (const bad of ["nope", "__proto__", "constructor", "toString", "", undefined, null, 5, ["chart"]]) {
    let err = null; try { await L.kitLibText(bad); } catch (e) { err = e.message; }
    t("rejects " + JSON.stringify(bad), /unknown library/.test(String(err)), true);
  }
  t("build-libs --check passes", spawnSync(process.execPath, [path.join(root, "scripts", "build-libs.js"), "--check"], { encoding: "utf8" }).status, 0);
  done("libs");
})();
