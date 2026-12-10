// Hand-drawn writing and shapes (the Tutor's whiteboard look), shared by Tutor and Crew Room. The first half is pure (numbers, options, geometry,
// timings: tested in Node); the second half touches the DOM through the few calls it needs. Rough.js comes from core/roughlib.js (vendored, no network).
const SKETCH = {
  speedMin: 0.25, speedMax: 4, budgetMax: 20000, penGapMs: 90, wipeMs: [24, 1500], strokeMs: [110, 1.1, 650], fillMs: 170, rectMs: 140,
  inks: { ink: "#1b2228", blue: "#1f4fbf", red: "#d0362a", green: "#14804a", faint: "rgba(27,34,40,0.32)" },
  kinds: ["box", "underline", "circle", "arrow"], sides: ["left", "right", "top", "bottom"],
};
const sketchNum = (v, lo, hi, d) => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN; return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
// a CSS colour an agent or a theme may give: hex, rgb()/hsl(), a var(--name) or a plain colour word; nothing that could carry a url, a brace or a second declaration
const sketchColour = (c) => (typeof c === "string" && c.length <= 60 && (/^#[0-9a-f]{3,8}$/i.test(c.trim()) || /^(rgb|hsl)a?\(\s*[\d.,%\s\/-]+\)$/i.test(c.trim()) || /^var\(--[a-z][a-z0-9-]{0,30}\)$/i.test(c.trim()) || /^[a-z]{3,20}$/i.test(c.trim())) ? c.trim() : "");
const sketchHash = (s) => { let x = 7; for (const ch of String(s == null ? "" : s)) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return (x % 2147483646) + 1; }; // 1..2^31-2 (Rough.js treats 0 as "random")
// options for a shape: unknown keys are dropped, numbers clamped. `ink` is an ink name from the theme (ink, blue, red, green) or a plain colour.
function sketchOpts(o) {
  o = o && typeof o === "object" && !Array.isArray(o) ? o : {};
  const ink = typeof o.ink === "string" && /^[a-z]{2,12}$/.test(o.ink) && SKETCH.inks[o.ink] ? o.ink : "";
  return {
    roughness: sketchNum(o.roughness, 0, 3, 0.9), bowing: sketchNum(o.bowing, 0, 4, 0.8), strokeWidth: sketchNum(o.strokeWidth, 0.5, 8, 2),
    pad: sketchNum(o.pad, 0, 40, 6), seed: Math.round(sketchNum(o.seed, 1, 2147483646, 0)) || 0, slow: sketchNum(o.slow, SKETCH.speedMin, SKETCH.speedMax, 1),
    ink: ink || "ink", colour: sketchColour(o.colour), animate: o.animate !== false, side: SKETCH.sides.includes(o.side) ? o.side : "left", len: sketchNum(o.len, 12, 400, 44),
  };
}
// how long the pen takes: a stroke by its length (the Tutor's curve), a filled glyph stroke, a line of text by its characters, a wiped rectangle
const sketchStrokeMs = (len, slow = 1, fill = false) => slow * (fill ? SKETCH.fillMs : Math.min(SKETCH.strokeMs[2], SKETCH.strokeMs[0] + (Number(len) || 0) * SKETCH.strokeMs[1]));
const sketchTextMs = (chars, slow = 1) => slow * Math.min(SKETCH.wipeMs[1], SKETCH.wipeMs[0] * (Number(chars) || 10));
// steps: [{ chars }] (text wipes) or [{ items: [{ kind: "rect" } | { kind: "path", len, fill }] }]. The unscaled time of the lot, and the factor that keeps it inside `budget` ms
// (1 when there is no budget or it fits), so a long card writes in a few seconds, not a minute.
function sketchBudget(steps, budget) {
  let ms = 0;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (s && Array.isArray(s.items)) for (const it of s.items) ms += it && it.kind === "rect" ? SKETCH.rectMs : sketchStrokeMs(it && it.len, 1, !!(it && it.fill));
    else ms += sketchTextMs(s && s.chars, 1);
    ms += SKETCH.penGapMs;
  }
  const b = sketchNum(budget, 200, SKETCH.budgetMax, 0);
  return { ms: Math.round(ms), scale: b && ms > b ? b / ms : 1 };
}
// geometry in the target's own pixels. box { x, y, w, h }. Returns { kind: "rect"|"ellipse"|"lines", ... } for the drawing code (and the tests).
function sketchArrowHead(x1, y1, x2, y2, h = 11, spread = 0.45) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  return [[x2, y2, x2 - h * Math.cos(a - spread), y2 - h * Math.sin(a - spread)], [x2, y2, x2 - h * Math.cos(a + spread), y2 - h * Math.sin(a + spread)]];
}
function sketchGeom(kind, box, o) {
  o = sketchOpts(o); const b = box && typeof box === "object" ? box : {};
  const x = sketchNum(b.x, -1e5, 1e5, 0), y = sketchNum(b.y, -1e5, 1e5, 0), w = sketchNum(b.w, 0, 1e5, 0), h = sketchNum(b.h, 0, 1e5, 0), p = o.pad;
  if (!SKETCH.kinds.includes(kind) || (!w && !h)) return null;
  if (kind === "box") return { kind: "rect", x: x - p, y: y - p, w: w + 2 * p, h: h + 2 * p };
  if (kind === "circle") return { kind: "ellipse", cx: x + w / 2, cy: y + h / 2, w: w * 1.12 + 2 * p, h: h * 1.35 + 2 * p };
  if (kind === "underline") { const yy = y + h + Math.max(2, p / 2); return { kind: "lines", lines: [[x, yy, x + w, yy]] }; }
  // an arrow coming in from one side, its tip a pad away from the target
  const L = o.len, cx = x + w / 2, cy = y + h / 2, tip = { left: [x - p, cy], right: [x + w + p, cy], top: [cx, y - p], bottom: [cx, y + h + p] }[o.side];
  const from = { left: [tip[0] - L, tip[1] - L * 0.35], right: [tip[0] + L, tip[1] - L * 0.35], top: [tip[0] - L * 0.35, tip[1] - L], bottom: [tip[0] - L * 0.35, tip[1] + L] }[o.side];
  return { kind: "lines", lines: [[from[0], from[1], tip[0], tip[1]], ...sketchArrowHead(from[0], from[1], tip[0], tip[1])] };
}

/* ---------- the DOM half ---------- */
let sketchLoad = null, sketchInkFn = null, sketchQueue = Promise.resolve();
// Rough.js is unpacked from core/roughlib.js and run as an inline script the first time it is needed (or taken from window.rough when a page already has it). Resolves true/false.
function sketchReady() {
  return (sketchLoad ||= (async () => {
    if (globalThis.rough) return true;
    try { const s = document.createElement("script"); s.textContent = await roughLibText(); document.head.append(s); s.remove(); return !!globalThis.rough; } catch { return false; }
  })());
}
const sketchRC = (svg) => (globalThis.rough ? globalThis.rough.svg(svg) : null);
// the theme hook: fn(name) -> a CSS colour for "ink", "blue", "red" or "green" (called each time a shape is drawn, so a theme change shows up on the next one)
function sketchTheme(fn) { sketchInkFn = typeof fn === "function" ? fn : null; }
function sketchInk(name, colour = "") {
  if (colour) return colour;
  let v = ""; try { v = sketchInkFn ? sketchColour(sketchInkFn(name)) : ""; } catch {}
  return v || SKETCH.inks[name] || SKETCH.inks.ink;
}
const sketchRough = (o, extra) => ({ stroke: sketchInk(o.ink, o.colour), strokeWidth: o.strokeWidth, roughness: o.roughness, bowing: o.bowing, ...(o.seed ? { seed: o.seed } : {}), ...(extra || {}) });
const SKETCH_NS = "http://www.w3.org/2000/svg";
// the pen items of an svg: paths (drawn by length) and rects (wiped in). `filled`: glyph outlines from MathJax, drawn with a thick round stroke. defs are skipped.
function sketchStrokeItems(svg, filled) {
  const out = [];
  svg.querySelectorAll("path, rect, line, ellipse, circle").forEach((el) => {
    if (el.closest && el.closest("defs, marker")) return;
    if (el.tagName === "rect") { out.push({ el, kind: "rect" }); return; }
    let len = 0; try { len = el.getTotalLength(); } catch {}
    if (!len) return;
    if (filled) { el.setAttribute("stroke", "currentColor"); el.setAttribute("stroke-width", "26"); el.setAttribute("stroke-linecap", "round"); el.setAttribute("stroke-linejoin", "round"); }
    out.push({ el, kind: "path", len, fill: filled });
  });
  return out;
}
function sketchHide(step) {
  if (!step.items) { step.el.style.clipPath = "inset(0 100% 0 0)"; return; }
  for (const it of step.items) {
    if (it.kind === "rect") { it.el.style.transformBox = "fill-box"; it.el.style.transformOrigin = "left center"; it.el.style.transform = "scaleX(0)"; }
    else { it.el.style.strokeDasharray = it.len; it.el.style.strokeDashoffset = it.len; if (it.fill) it.el.style.fillOpacity = 0; }
  }
}
function sketchReveal(step) {
  const clear = (el) => { try { el.getAnimations().forEach((a) => a.cancel()); } catch {} };
  if (!step.items) { clear(step.el); step.el.style.clipPath = ""; return; }
  for (const it of step.items) { clear(it.el); if (it.kind === "rect") it.el.style.transform = ""; else { it.el.style.strokeDashoffset = 0; it.el.style.fillOpacity = ""; } }
}
// Writes steps in order, one after the other, behind any write already running: [{ el }] wipes in left to right, [{ el, items }] draws each stroke. Hides everything first.
// o: { slow (1 = normal), budget (ms: scale the whole thing to fit), reduced (default: the user's setting; reduced = no animation, nothing hidden) }.
// Returns { done: Promise, skip() }: skip() shows everything at once (a click on the card does this).
function sketchWrite(steps, o = {}) {
  steps = (Array.isArray(steps) ? steps : []).filter((s) => s && s.el);
  const slow = sketchNum(o.slow, SKETCH.speedMin, SKETCH.speedMax, 1), rd = o.reduced == null ? reduced : !!o.reduced;
  if (rd || !steps.length) return { done: Promise.resolve(), skip() {} };
  const run = { skipped: false };
  for (const s of steps) sketchHide(s);
  const k = slow * sketchBudget(steps, o.budget).scale;
  const skip = () => { run.skipped = true; for (const s of steps) sketchReveal(s); };
  const done = (sketchQueue = sketchQueue.then(async () => {
    for (const s of steps) {
      if (run.skipped) return;
      if (!s.items) {
        const dur = sketchTextMs(s.el.textContent.length, k);
        await s.el.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)" }], { duration: dur, easing: "linear", fill: "forwards" }).finished.catch(() => {});
        if (!run.skipped) s.el.style.clipPath = ""; continue;
      }
      for (const it of s.items) {
        if (run.skipped) return;
        if (it.kind === "rect") { await it.el.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: SKETCH.rectMs * k, fill: "forwards" }).finished.catch(() => {}); if (!run.skipped) it.el.style.transform = ""; continue; }
        const dur = sketchStrokeMs(it.len, k, !!it.fill);
        const a = it.el.animate([{ strokeDashoffset: it.len }, { strokeDashoffset: 0 }], { duration: dur, easing: "ease-in-out", fill: "forwards" });
        if (it.fill) it.el.animate([{ fillOpacity: 0 }, { fillOpacity: 1 }], { duration: 140 * k, delay: dur * 0.6, fill: "forwards" });
        await a.finished.catch(() => {});
        if (!run.skipped) it.el.style.strokeDashoffset = 0;
      }
      if (!run.skipped) await sleep(SKETCH.penGapMs * k);
    }
  }).catch(() => {}));
  return { done, skip };
}
// A rough box, underline, circle or arrow around/at an element, drawn into an svg laid over its offset parent (so it scrolls with it). Resolves with { el, remove(), done, skip() }.
// o.animate === false puts it there already drawn. Needs Rough.js (sketchReady()); without it nothing is drawn and the handle is inert.
async function sketchDraw(kind, target, o = {}) {
  const inert = { el: null, remove() {}, done: Promise.resolve(), skip() {} };
  o = sketchOpts(o); if (!target || !target.offsetParent || !(await sketchReady())) return inert;
  const g = sketchGeom(kind, { x: target.offsetLeft, y: target.offsetTop, w: target.offsetWidth, h: target.offsetHeight }, o); if (!g) return inert;
  const svg = document.createElementNS(SKETCH_NS, "svg"), rc = sketchRC(svg), opt = sketchRough(o, { seed: o.seed || sketchHash(kind + ":" + (target.textContent || "").slice(0, 40)) });
  svg.setAttribute("aria-hidden", "true"); svg.setAttribute("class", "sketch-overlay"); svg.style.cssText = "position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none";
  if (g.kind === "rect") svg.append(rc.rectangle(g.x, g.y, g.w, g.h, opt));
  else if (g.kind === "ellipse") svg.append(rc.ellipse(g.cx, g.cy, g.w, g.h, opt));
  else for (const l of g.lines) svg.append(rc.line(l[0], l[1], l[2], l[3], opt));
  target.offsetParent.append(svg);
  const w = o.animate ? sketchWrite([{ el: svg, items: sketchStrokeItems(svg, false) }], { slow: o.slow }) : { done: Promise.resolve(), skip() {} };
  return { el: svg, remove: () => svg.remove(), done: w.done, skip: w.skip };
}
// a self-contained rough underline (an svg that stretches to its container's width), for a heading: nothing to measure, so it survives a redraw
function sketchUnderlineSvg(o = {}) {
  o = sketchOpts(o); const rc0 = globalThis.rough, svg = document.createElementNS(SKETCH_NS, "svg");
  svg.setAttribute("viewBox", "0 0 300 10"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("class", "sketch-underline");
  if (!rc0) return svg;
  const rc = rc0.svg(svg), opt = sketchRough(o, { seed: o.seed || sketchHash("underline")});
  const a = rc.line(3, 5, 297, 5, opt); a.querySelectorAll("path").forEach((p) => p.setAttribute("vector-effect", "non-scaling-stroke")); svg.append(a);
  return svg;
}
