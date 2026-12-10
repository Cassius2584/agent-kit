// Tests for core/sketch.js (pure parts: options, colours, timings, geometry) and core/roughlib.js. Run: node core/tests/sketch.test.js
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const { load, tester } = require("./load");
const { t, done } = tester();
const S = load("sketch", { document: {}, sleep: () => Promise.resolve(), reduced: false, roughLibText: async () => "" });
const R = load("roughlib", { atob, Blob, Response, DecompressionStream });

t("sketchNum clamps", [S.sketchNum(9, 0, 3, 1), S.sketchNum(-1, 0, 3, 1), S.sketchNum("2", 0, 3, 1)], [3, 0, 2]);
t("sketchNum falls back", [S.sketchNum(NaN, 0, 3, 1), S.sketchNum("x", 0, 3, 1), S.sketchNum(null, 0, 3, 1), S.sketchNum(Infinity, 0, 3, 1), S.sketchNum("", 0, 3, 1), S.sketchNum({}, 0, 3, 1)], [1, 1, 1, 1, 1, 1]);
for (const c of ["#fff", "#1f4fbf", "rgb(1, 2, 3)", "rgba(0,0,0,.3)", "hsl(10 20% 30%)", "var(--accent)", "tomato"]) t("colour ok: " + c, S.sketchColour(c), c);
for (const c of ["url(x)", "red; x:y", "#12", "var(--a;b)", "<b>", "expression(1)", "", null, 4, "a".repeat(80), "rgb(1){}"]) t("colour refused: " + String(c).slice(0, 12), S.sketchColour(c), "");
t("hash is stable, positive, never 0", [S.sketchHash("a") === S.sketchHash("a"), S.sketchHash("") > 0, S.sketchHash(undefined) > 0, S.sketchHash("zzz") < 2147483647], [true, true, true, true]);
t("defaults", S.sketchOpts(), { roughness: 0.9, bowing: 0.8, strokeWidth: 2, pad: 6, seed: 0, slow: 1, ink: "ink", colour: "", animate: true, side: "left", len: 44 });
t("options clamp and drop junk", S.sketchOpts({ roughness: 99, bowing: -3, strokeWidth: 100, pad: "x", seed: 5.4, slow: 0, ink: "nope", colour: "url(x)", side: "up", len: 1, animate: false, evil: 1 }),
  { roughness: 3, bowing: 0, strokeWidth: 8, pad: 6, seed: 5, slow: 0.25, ink: "ink", colour: "", animate: false, side: "left", len: 12 });
t("a known ink name and a good colour are kept", [S.sketchOpts({ ink: "red" }).ink, S.sketchOpts({ colour: "#abc" }).colour], ["red", "#abc"]);
t("non-objects give defaults", [S.sketchOpts(null).roughness, S.sketchOpts([1]).roughness, S.sketchOpts("x").pad], [0.9, 0.9, 6]);
t("stroke time is the Tutor's curve", [S.sketchStrokeMs(0), S.sketchStrokeMs(100), S.sketchStrokeMs(10000), S.sketchStrokeMs(100, 2), S.sketchStrokeMs(5, 1, true)], [110, 220, 650, 440, 170]);
t("text time", [S.sketchTextMs(10), S.sketchTextMs(1000), S.sketchTextMs(0), S.sketchTextMs(10, 2.4)], [240, 1500, 240, 576]);
{
  const steps = [{ chars: 50 }, { items: [{ kind: "rect" }, { kind: "path", len: 100 }, { kind: "path", len: 5, fill: true }] }];
  const b = S.sketchBudget(steps);
  t("budget without a limit leaves speed alone", b.scale, 1);
  t("budget total", b.ms, 1200 + 90 + 140 + 220 + 170 + 90);
  const c = S.sketchBudget(steps, 1000);
  t("a budget below the total scales it down", [c.scale < 1, Math.abs(c.scale * c.ms - 1000) < 2], [true, true]);
  t("a roomy budget doesn't speed it up", S.sketchBudget(steps, 20000).scale, 1);
  t("junk steps are ignored", S.sketchBudget([null, 3, {}, { items: [null] }]).ms > 0, true);
  t("not an array", S.sketchBudget(null), { ms: 0, scale: 1 });
}
const box = { x: 10, y: 20, w: 100, h: 30 };
t("box adds padding", S.sketchGeom("box", box, { pad: 4 }), { kind: "rect", x: 6, y: 16, w: 108, h: 38 });
t("circle is wider than the target", (() => { const g = S.sketchGeom("circle", box, { pad: 0 }); return [g.cx, g.cy, g.w > 100, g.h > 30]; })(), [60, 35, true, true]);
t("underline sits under the text", S.sketchGeom("underline", box, { pad: 6 }), { kind: "lines", lines: [[10, 53, 110, 53]] });
{
  const g = S.sketchGeom("arrow", box, { side: "left", pad: 6, len: 40 });
  t("arrow has a shaft and two head lines", g.lines.length, 3);
  t("arrow tip stops a pad short of the target", [g.lines[0][2], g.lines[0][3]], [4, 35]);
  t("head lines start at the tip", [g.lines[1].slice(0, 2), g.lines[2].slice(0, 2)], [[4, 35], [4, 35]]);
  t("arrow from the top comes down", S.sketchGeom("arrow", box, { side: "top", pad: 6, len: 40 }).lines[0][1] < 14, true);
}
t("unknown kind, empty or hostile boxes", [S.sketchGeom("star", box), S.sketchGeom("box", { x: 1, y: 1, w: 0, h: 0 }), S.sketchGeom("box", null), S.sketchGeom("box", { x: "a", y: NaN, w: 50, h: 5 }).w > 0], [null, null, null, true]);
t("huge boxes are clamped", S.sketchGeom("box", { x: 0, y: 0, w: 1e12, h: 5 }, { pad: 0 }).w, 1e5);
t("arrow head angles", (() => { const [a, b] = S.sketchArrowHead(0, 0, 10, 0, 10, Math.PI / 4); return [Math.round(a[2]), Math.round(a[3]), Math.round(b[3])]; })(), [3, 7, -7]);
t("ink names exist", Object.keys(S.SKETCH.inks).sort(), ["blue", "faint", "green", "ink", "red"]);

// the vendored Rough.js: unpacks to the file in libs/ and works
(async () => {
  const root = path.join(__dirname, "..", ".."), txt = await R.roughLibText();
  t("roughlib unpacks to libs/rough.min.js", txt === fs.readFileSync(path.join(root, "libs", "rough.min.js"), "utf8").replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n"), true);
  t("roughlib reports its size", Buffer.byteLength(txt), R.KIT_ROUGH.bytes);
  t("roughlib is a real gzip", zlib.gunzipSync(Buffer.from(R.KIT_ROUGH.gz, "base64")).length, R.KIT_ROUGH.bytes);
  t("roughlib has no closing script tag", /<\/script/i.test(txt), false);
  t("roughlib second call is cached", (await R.roughLibText()) === txt, true);
  const rough = new Function(txt + "\nreturn rough;")();
  t("rough exposes svg/generator", [typeof rough.svg, typeof rough.generator], ["function", "function"]);
  const g = rough.generator(); t("a seeded rough line is repeatable", JSON.stringify(g.line(0, 0, 50, 5, { seed: 3 })) === JSON.stringify(g.line(0, 0, 50, 5, { seed: 3 })), true);
  t("MIT licence shipped", /MIT License/.test(fs.readFileSync(path.join(root, "libs", "LICENSE-roughjs.txt"), "utf8")), true);
  done("sketch");
})();
