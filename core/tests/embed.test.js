// Tests for scripts/embed.js on a scratch app next to a copy of this kit. Run: node core/tests/embed.test.js
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { tester } = require("./load");
const { t, done } = tester();
const kitSrc = path.join(__dirname, "..", "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kit-embed-"));
const kit = path.join(tmp, "agent-kit"), app = path.join(tmp, "app");
fs.mkdirSync(path.join(kit, "scripts"), { recursive: true }); fs.mkdirSync(path.join(kit, "core"), { recursive: true }); fs.mkdirSync(app);
for (const f of ["package.json", "scripts/embed.js", "core/manifest.json", "core/sleep.js", "core/sessions.js", "core/cap.js", "core/floor.js", "core/duck.js", "core/voiceclient.js", "core/dbport.js", "core/libs.js", "core/roughlib.js", "core/fonts.js", "core/sketch.js"]) fs.copyFileSync(path.join(kitSrc, f), path.join(kit, f));
const embed = (...args) => spawnSync(process.execPath, [path.join(kit, "scripts", "embed.js"), "--app", app, ...args], { encoding: "utf8" });
const page = '<script>\nconst a = 1;\n/*KIT:sleep:BEGIN stale*/\nOLD TEXT\n/*KIT:sleep:END*/\nconst b = 2;\n</script>\n';
fs.writeFileSync(path.join(app, "x.html"), page);

let r = embed("--check");
t("check fails on a stale block", r.status, 1);
t("check names the file", /x\.html/.test(r.stderr), true);
t("check writes nothing", fs.readFileSync(path.join(app, "x.html"), "utf8"), page);
r = embed();
t("embed succeeds", r.status, 0);
const out = fs.readFileSync(path.join(app, "x.html"), "utf8"), src = fs.readFileSync(path.join(kit, "core", "sleep.js"), "utf8");
t("block replaced with the module text", out.includes("\n" + src.trimEnd() + "\n/*KIT:sleep:END*/"), true);
t("text outside the block untouched", out.startsWith("<script>\nconst a = 1;\n") && out.endsWith("const b = 2;\n</script>\n"), true);
t("begin marker rewritten", /\/\*KIT:sleep:BEGIN from agent-kit core\/sleep\.js/.test(out), true);
const lock = JSON.parse(fs.readFileSync(path.join(app, "kit.lock"), "utf8"));
t("kit.lock has the version", lock.version, JSON.parse(fs.readFileSync(path.join(kit, "package.json"), "utf8")).version);
t("kit.lock lists the block", Object.keys(lock.blocks), ["sleep"]);
t("kit.lock has a commit field", typeof lock.commit, "string");
t("check passes afterwards", embed("--check").status, 0);
t("embed is idempotent", (embed(), fs.readFileSync(path.join(app, "x.html"), "utf8")), out);

fs.writeFileSync(path.join(app, "x.html"), out.replace("setTimeout(r, ms)", "setTimeout(r, ms + 1)"));
t("check catches a hand edit inside a block", embed("--check").status, 1);
embed();
fs.writeFileSync(path.join(kit, "core", "sleep.js"), src + "const extra = 1;\n");
t("check catches a changed kit module", embed("--check").status, 1);
fs.writeFileSync(path.join(kit, "core", "sleep.js"), src);
fs.unlinkSync(path.join(app, "kit.lock"));
t("check fails without kit.lock", embed("--check").status, 1);
embed();
fs.writeFileSync(path.join(app, "x.html"), page.replace("/*KIT:sleep:END*/", ""));
t("a block with no END is an error", embed().status, 1);
fs.writeFileSync(path.join(app, "x.html"), page.replace(/sleep/g, "nope"));
t("an unknown module is an error", embed().status, 1);

// node_modules/agent-kit wins over the sibling folder
fs.writeFileSync(path.join(app, "x.html"), page);
const nm = path.join(app, "node_modules", "agent-kit");
fs.mkdirSync(path.join(nm, "core"), { recursive: true });
for (const f of ["package.json", "core/manifest.json", "core/sleep.js", "core/sessions.js", "core/cap.js", "core/floor.js", "core/duck.js", "core/voiceclient.js", "core/dbport.js", "core/libs.js", "core/roughlib.js", "core/fonts.js", "core/sketch.js"]) fs.copyFileSync(path.join(kitSrc, f), path.join(nm, f));
fs.appendFileSync(path.join(nm, "core", "sleep.js"), "const fromNodeModules = 1;\n");
embed();
t("node_modules copy preferred", fs.readFileSync(path.join(app, "x.html"), "utf8").includes("fromNodeModules"), true);
fs.rmSync(path.join(app, "node_modules"), { recursive: true });
t("no kit anywhere is an error", (fs.renameSync(kit, kit + "-gone"), embed().status), 1);
fs.rmSync(tmp, { recursive: true, force: true });
done("embed");
