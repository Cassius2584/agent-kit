/* ---------- dbport: move an app's store from one artifact to another (the old Crew Room / Maths Tutor -> the new Crew Room / Tutor) ---------- */
// An artifact's store can't be read by another artifact, so the old app writes everything to one JSON file and the new app reads it back.
// File: { format: "agent-kit-export", version: 1, app: "crew" | "tutor", exportedAt, docs: [{ path, data }], assets: [{ ref, name, type, base64 | file }] }.
// Everything here is pure or takes the store (`db`), a fetch and an upload as arguments: no DOM, no desktop. Names carry the dbport prefix because the module is inlined as plain declarations.
const DBPORT_FORMAT = "agent-kit-export", DBPORT_VERSION = 1;
const DBPORT_EMBED_LIMIT = 24e6; // bytes of assets that still go inside the JSON as base64; more than that and they are written beside it
const DBPORT_ID_RE = /^[\w-]{4,64}$/;
const DBPORT_SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// every store path each app uses. `unit` is what one history entry is; `subs` are the subcollections under <base>/<id>; `drop` are docs that never move (see dbportMigrate).
const DBPORT_APPS = {
  crew: {
    label: "Crew Room", unit: "mission", units: "missions", base: "missions", subs: ["feed", "tasks", "stage", "asks"], tops: ["state", "kept", "crew"], live: "state/mission",
    states: ["history", "mission", "settings", "projects", "engine", "voice", "hold", "preview"],
    drop: { "state/voice": "voice window status", "state/preview": "voice sample request", "state/hold": "speaker floor (two apps taking turns)", "state/engine": "heartbeat of the old app", "state/projects": "folder list, rebuilt by the app", "state/mission": "the open mission becomes a kept session" },
    dropRoots: { requests: "one-off commands to the engine", crew: "live agent docs: their saved conversations travel inside kept/<id>" },
  },
  tutor: {
    label: "Tutor", unit: "session", units: "tutor sessions", base: "sessions", subs: ["chat", "cards"], tops: ["state", "kept"], live: "state/session",
    states: ["history", "session", "settings", "pack", "modules", "blocks", "engine", "voice", "hold", "preview"],
    drop: { "state/voice": "voice window status", "state/preview": "voice sample request", "state/hold": "speaker floor (two apps taking turns)", "state/engine": "heartbeat of the old app", "state/pack": "subject pack info, rebuilt by the app", "state/modules": "module list, rebuilt by the app", "state/blocks": "study blocks, rebuilt from the calendar", "state/session": "the open session becomes a kept session" },
    dropRoots: { requests: "one-off commands to the engine" },
  },
};
// never written by an import unless the user chooses it: settings (per key) and anything that looks like policy or a ledger
const DBPORT_SETTINGS = "state/settings";
const DBPORT_PROTECTED = [/^policy(\/|$)/, /^ledger(\/|$)/, /^state\/(policy|ledger)/];
const dbportApp = (app) => DBPORT_APPS[app] || null;
const dbportIdOk = (id) => DBPORT_ID_RE.test(String(id || ""));
const dbportIsObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function dbportPathOk(p) {
  if (typeof p !== "string" || !p || p.length > 400 || p.startsWith("/") || p.endsWith("/")) return false;
  const seg = p.split("/");
  return seg.length % 2 === 0 && seg.every((s) => s && s !== "." && s !== ".." && !/[\\\u0000-\u001f]/.test(s));
}
const dbportDays = (ms) => { const d = new Date(ms); return isNaN(d) ? "" : d.toISOString().slice(0, 10); };

/* ---- values: store values that JSON can't carry round-trip as tagged objects ---- */
const DBPORT_TAGS = ["$date", "$ts", "$bytes", "$num", "$big", "$obj"];
function dbportB64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }
function dbportUnB64(b64) { const s = atob(String(b64 || "")), out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
// store value -> JSON-safe value. Numbers, strings, booleans, null, arrays and plain objects pass through; undefined is dropped; Dates, Firestore-style Timestamps, bytes, BigInts and NaN/Infinity are tagged.
function dbportEncode(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : { $num: Number.isNaN(v) ? "NaN" : v > 0 ? "Infinity" : "-Infinity" };
  if (typeof v === "bigint") return { $big: String(v) };
  if (v === undefined || typeof v === "function" || typeof v === "symbol") return undefined;
  if (v instanceof Date) return isNaN(v) ? null : { $date: v.getTime() };
  if (v instanceof Uint8Array) return { $bytes: dbportB64(v) };
  if (typeof ArrayBuffer !== "undefined" && v instanceof ArrayBuffer) return { $bytes: dbportB64(new Uint8Array(v)) };
  if (Array.isArray(v)) return v.map((x) => { const e = dbportEncode(x); return e === undefined ? null : e; });
  if (typeof v.toMillis === "function" && typeof v.seconds === "number") return { $ts: v.toMillis() }; // a Firestore Timestamp: comes back as a Date
  const out = {}; let tagged = false;
  for (const k of Object.keys(v)) { const e = dbportEncode(v[k]); if (e !== undefined) out[k] = e; if (k[0] === "$") tagged = true; }
  return tagged ? { $obj: out } : out;
}
function dbportDecode(v) {
  if (Array.isArray(v)) return v.map(dbportDecode);
  if (!dbportIsObj(v)) return v;
  const ks = Object.keys(v);
  if (ks.length === 1) {
    const k = ks[0];
    if (k === "$date" || k === "$ts") return new Date(Number(v[k]));
    if (k === "$bytes") return dbportUnB64(v[k]);
    if (k === "$num") return v[k] === "NaN" ? NaN : v[k] === "-Infinity" ? -Infinity : Infinity;
    if (k === "$big") return BigInt(v[k]);
    if (k === "$obj" && dbportIsObj(v[k])) { const o = {}; for (const x of Object.keys(v[k])) o[x] = dbportDecode(v[k][x]); return o; }
  }
  const o = {}; for (const k of ks) o[k] = dbportDecode(v[k]); return o;
}

/* ---- uploads: which assets the docs point at, and rewriting those pointers ---- */
const DBPORT_BLOB_RE = /\/_blob\/([A-Za-z0-9_-]{4,200})/g;
function dbportAssetRefs(docs) {
  const refs = new Set();
  const walk = (v, key) => {
    if (typeof v === "string") { if (key === "assetId" && v && v.length <= 200 && !/[\/\s]/.test(v)) refs.add(v); for (const m of v.matchAll(DBPORT_BLOB_RE)) refs.add(m[1]); }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (dbportIsObj(v)) for (const k of Object.keys(v)) walk(v[k], k);
  };
  for (const d of docs || []) walk(d && d.data, "");
  return [...refs].sort();
}
function dbportRewrite(v, map, key) {
  if (typeof v === "string") {
    if (key === "assetId" && map.has(v)) return map.get(v);
    return v.includes("/_blob/") ? v.replace(DBPORT_BLOB_RE, (m, id) => (map.has(id) ? "/_blob/" + encodeURIComponent(map.get(id)) : m)) : v;
  }
  if (Array.isArray(v)) return v.map((x) => dbportRewrite(x, map, key));
  if (dbportIsObj(v)) { const o = {}; for (const k of Object.keys(v)) o[k] = dbportRewrite(v[k], map, k); return o; }
  return v;
}

/* ---- export: the walk ---- */
// Firestore-style stores can't list subcollections, so the walk starts from the top-level collections (state, kept, crew), reads the ids they hold, and goes to <base>/<id>/<sub> for each.
function dbportExportPlan(app, ids = []) {
  const a = dbportApp(app); if (!a) return { docs: [], collections: [] };
  const good = [...new Set((ids || []).map(String).filter(dbportIdOk))].sort();
  const docs = a.states.map((n) => "state/" + n).concat(good.map((id) => "kept/" + id));
  const collections = a.tops.slice();
  for (const id of good) for (const s of a.subs) collections.push(`${a.base}/${id}/${s}`);
  return { docs, collections };
}
// every id the docs lead to: history entries, kept docs, the open mission or session, crew docs and anything already under <base>/<id>/
function dbportIdsFrom(app, docs) {
  const a = dbportApp(app), ids = new Set(); if (!a) return [];
  const add = (x) => { if (dbportIdOk(x)) ids.add(String(x)); };
  for (const d of docs || []) {
    const p = String(d.path || ""), seg = p.split("/"), data = dbportIsObj(d.data) ? d.data : {};
    if (p === "state/history") for (const e of Array.isArray(data.list) ? data.list : []) add(e && e.id);
    else if (p === a.live) add(data.id);
    else if (seg[0] === "kept" && seg.length === 2) add(seg[1]);
    else if (seg[0] === "crew" && app === "crew") add(data.mission);
    else if (seg[0] === a.base && seg.length >= 2) add(seg[1]);
  }
  return [...ids].sort();
}
// Reads the whole store through `db` ({doc(p).get(), collection(p).get()}). fetchAsset(ref) -> {name, type, bytes} or null. Returns the export object (assets without bytes), the asset bytes, and what failed.
async function dbportBuildExport({ app, db, fetchAsset, now = Date.now(), onProgress = () => {} }) {
  if (!dbportApp(app)) throw new Error("unknown app " + app);
  const docs = new Map(), failed = [], dataOf = (s) => { try { const d = typeof s.data === "function" ? s.data() : s.data; return dbportIsObj(d) ? d : null; } catch { return null; } };
  const take = (path, snap) => { const d = dataOf(snap); if (d) docs.set(path, d); };
  const seen = new Set(), readPlan = async (plan) => {
    for (const p of plan.docs) if (!seen.has("d:" + p)) { seen.add("d:" + p); try { take(p, await db.doc(p).get()); } catch (e) { failed.push({ path: p, error: String(e && (e.code || e.message) || e) }); } }
    for (const c of plan.collections) if (!seen.has("c:" + c)) {
      seen.add("c:" + c);
      try { const s = await db.collection(c).get(); for (const d of s.docs || []) take(`${c}/${d.id}`, d); } catch (e) { failed.push({ path: c, error: String(e && (e.code || e.message) || e) }); }
    }
  };
  const list = () => [...docs].map(([path, data]) => ({ path, data }));
  let ids = [];
  for (let pass = 0; pass < 4; pass++) {
    onProgress({ phase: "walk", pass, docs: docs.size });
    await readPlan(dbportExportPlan(app, ids));
    const next = dbportIdsFrom(app, list());
    if (next.length === ids.length && next.every((x, i) => x === ids[i])) break;
    ids = next;
  }
  const out = { format: DBPORT_FORMAT, version: DBPORT_VERSION, app, exportedAt: now, docs: list().map((d) => ({ path: d.path, data: dbportEncode(d.data) })), assets: [] };
  const refs = dbportAssetRefs(out.docs), got = [], lost = [];
  for (let i = 0; i < refs.length; i++) {
    onProgress({ phase: "assets", done: i, total: refs.length });
    let r = null; try { r = fetchAsset ? await fetchAsset(refs[i]) : null; } catch {}
    if (r && r.bytes && r.bytes.length != null) got.push({ ref: refs[i], name: String(r.name || refs[i]), type: String(r.type || "application/octet-stream"), bytes: r.bytes }); else lost.push(refs[i]);
  }
  return { out, assets: got, lostAssets: lost, failed, ids };
}
const DBPORT_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "application/pdf": "pdf" };
// Embed the assets as base64 when they are modest, else leave them as files for the caller to write beside the JSON (dir is the folder's name, relative to the JSON file).
function dbportFinishExport(built, { embedLimit = DBPORT_EMBED_LIMIT, dir = "assets" } = {}) {
  const total = built.assets.reduce((n, a) => n + a.bytes.length, 0), embed = total <= embedLimit, files = [], out = { ...built.out };
  out.assets = built.assets.map((a) => {
    const e = { ref: a.ref, name: a.name, type: a.type, size: a.bytes.length };
    if (embed) e.base64 = dbportB64(a.bytes);
    else { const fname = a.ref.replace(/[^\w-]/g, "_") + "." + (DBPORT_EXT[a.type] || "bin"); e.file = dir + "/" + fname; files.push({ name: fname, bytes: a.bytes }); }
    return e;
  });
  out.counts = dbportExportCounts(out);
  return { json: JSON.stringify(out), mode: embed ? "embedded" : "folder", dir: embed ? "" : dir, files, assetBytes: total, lostAssets: built.lostAssets, failed: built.failed, counts: out.counts };
}
function dbportKind(app, path) {
  const a = dbportApp(app), seg = String(path).split("/");
  if (!a) return "other";
  if (seg[0] === "kept") return "kept";
  if (seg[0] === "state") return seg[1] === "history" ? "history" : seg[1] === "settings" ? "settings" : "state";
  if (seg[0] === a.base && seg.length === 4 && a.subs.includes(seg[2])) return seg[2];
  if (seg[0] === "crew") return "crew";
  return "other";
}
function dbportExportCounts(x) {
  const a = dbportApp(x.app), byKind = {}, units = new Set(); let entries = 0;
  for (const d of x.docs || []) {
    const k = dbportKind(x.app, d.path); byKind[k] = (byKind[k] || 0) + 1;
    const seg = d.path.split("/"); if (a && (seg[0] === a.base || seg[0] === "kept")) units.add(seg[1]);
    if (d.path === "state/history" && d.data && Array.isArray(d.data.list)) entries = d.data.list.length;
  }
  return { docs: (x.docs || []).length, byKind, units: units.size, historyEntries: entries, assets: (x.assets || []).length };
}

/* ---- the file ---- */
function dbportValidate(x) {
  const errors = [], warnings = [];
  if (!dbportIsObj(x)) return { ok: false, errors: ["not a JSON object"], warnings };
  if (x.format !== DBPORT_FORMAT) errors.push(`format is ${JSON.stringify(x.format)}, not ${DBPORT_FORMAT}`);
  if (x.version !== DBPORT_VERSION) errors.push(Number(x.version) > DBPORT_VERSION ? `file version ${x.version} is newer than this app understands (${DBPORT_VERSION})` : `unknown file version ${JSON.stringify(x.version)}`);
  if (!dbportApp(x.app)) errors.push(`app is ${JSON.stringify(x.app)}, expected "crew" or "tutor"`);
  if (!(Number.isFinite(x.exportedAt) || (typeof x.exportedAt === "string" && !isNaN(Date.parse(x.exportedAt))))) warnings.push("no usable exportedAt");
  if (!Array.isArray(x.docs)) errors.push("docs is not a list");
  if (x.assets !== undefined && !Array.isArray(x.assets)) errors.push("assets is not a list");
  if (errors.length) return { ok: false, errors, warnings };
  const paths = new Set(); let bad = 0, dup = 0;
  for (const d of x.docs) {
    if (!dbportIsObj(d) || !dbportPathOk(d.path) || !dbportIsObj(d.data)) { bad++; if (bad <= 3) errors.push(`doc ${bad > 3 ? "…" : JSON.stringify(dbportIsObj(d) ? d.path : d)} is malformed (needs a document path and an object)`); continue; }
    if (paths.has(d.path)) dup++; paths.add(d.path);
  }
  if (bad > 3) errors.push(`${bad} malformed docs in all`);
  if (dup) warnings.push(`${dup} paths appear twice; the last one wins`);
  const refs = new Set();
  for (const a of x.assets || []) {
    if (!dbportIsObj(a) || typeof a.ref !== "string" || !a.ref) { errors.push("an asset has no ref"); break; }
    if (typeof a.base64 !== "string" && typeof a.file !== "string") { errors.push(`asset ${a.ref} has neither base64 nor file`); break; }
    if (typeof a.file === "string" && (a.file.startsWith("/") || a.file.split("/").includes(".."))) { errors.push(`asset ${a.ref} points outside the export folder`); break; }
    refs.add(a.ref);
  }
  return { ok: !errors.length, errors, warnings, app: x.app, paths: paths.size };
}

/* ---- migration: what changed between the old apps and the new ones ---- */
// docs: [{path, data}] (JSON-safe). Returns { docs, dropped: [{path, why}], notes: [text], changed: n }. Pure; the input is not modified.
function dbportMigrate(app, docsIn, { exportedAt = Date.now() } = {}) {
  const a = dbportApp(app), dropped = [], notes = []; let changed = 0;
  const map = new Map(); for (const d of docsIn || []) if (d && dbportPathOk(d.path)) map.set(d.path, JSON.parse(JSON.stringify(d.data)));
  if (!a) return { docs: [], dropped, notes, changed };
  const at = Number.isFinite(exportedAt) ? exportedAt : Date.now();
  // 1. the open mission or session was never kept (it is only in state/mission or state/session): make it a kept one, so it can be reopened with its whiteboard, plan and conversations
  const live = map.get(a.live);
  if (live && live.active === true && dbportIdOk(live.id)) {
    const id = live.id;
    if (app === "crew") {
      const agents = {};
      for (const [p, d] of map) if (p.startsWith("crew/") && d.mission === id) {
        const name = d.name || p.slice(5), sids = [...new Set([...(Array.isArray(d.sids) ? d.sids : []), d.sid].map((s) => String(s || "").trim()).filter((s) => DBPORT_SID_RE.test(s)))];
        agents[name] = { sid: d.sid || "", sids, use: d.use || null, files: Array.isArray(d.files) ? d.files : [], model: d.model || "", helper: !!d.helper };
      }
      map.set("kept/" + id, { mission: { ...live, active: false, endedAt: live.endedAt || at, savedTo: live.savedTo || "" }, agents, at });
    } else map.set("kept/" + id, { session: { ...live, active: false, status: "none", endedAt: live.endedAt || at }, at });
    notes.push(`the ${a.unit} that was open when exported (${id}) is kept so it can be reopened`); changed++;
  }
  // 2. docs that belong to the old app's running state, the Chrome voice window or the old two-app speaker floor
  for (const p of [...map.keys()]) {
    const root = p.split("/")[0], why = a.drop[p] || a.dropRoots[root];
    if (why) { map.delete(p); dropped.push({ path: p, why }); }
  }
  // 3. the past-sessions list: nothing imported is live (the new app has its own), and every entry needs an id
  const h = map.get("state/history");
  if (h) {
    const liveId = live && live.active === true ? live.id : "";
    h.list = (Array.isArray(h.list) ? h.list : []).filter((e) => dbportIsObj(e) && dbportIdOk(e.id)).map((e) => {
      const o = { ...e, kept: true }; if (o.live) { o.live = false; changed++; }
      if (e.id === liveId && !o.endedAt) o.endedAt = at;
      return o;
    });
  }
  // 4. settings: the Tutor's old copy carried the Chrome voice's name, which the helper doesn't use
  const s = map.get(DBPORT_SETTINGS);
  if (s && app === "tutor" && "voice" in s) { delete s.voice; notes.push("tutor settings: the old voice name is dropped (the voice helper has its own)"); changed++; }
  // 5. permission cards still open belonged to agents that no longer exist (the old app expired them at start-up too)
  for (const [p, d] of map) {
    const seg = p.split("/");
    if (app === "crew" && seg[0] === "missions" && seg[2] === "asks" && d.kind === "permission" && d.status === "open") { d.status = "expired"; d.reason = "from the old app; the agent that asked is gone"; d.processed = true; changed++; }
    // 6. lines already said, or too old to say, are marked spoken so reopening doesn't read the backlog aloud
    if (seg[0] === a.base && (seg[2] === "feed" || seg[2] === "chat") && d.say && !d.spokenAt) { d.spokenAt = Number(d.at) || at; changed++; }
  }
  return { docs: [...map].map(([path, data]) => ({ path, data })), dropped, notes, changed };
}

/* ---- import ---- */
const dbportKey = (v) => JSON.stringify(v === undefined ? null : v);
// the keys in the imported settings whose value differs from what this app has now (ignoring the timestamp)
function dbportSettingsDiff(imported, current) {
  const out = [], cur = dbportIsObj(current) ? current : {};
  for (const k of Object.keys(imported || {}).sort()) if (k !== "at" && dbportKey(imported[k]) !== dbportKey(cur[k])) out.push({ key: k, imported: imported[k], current: cur[k] });
  return out;
}
const dbportSet = (x) => (x instanceof Set ? x : new Set(Array.isArray(x) ? x : []));
// json: the parsed file. existing: { paths: Set|[], docs: { "state/history": …, "state/settings": … } } as this app's store has them now.
// opts: { app (this app: refuse a file from the other one), overwrite: false, settings: "keep" | "import" | { key: "import" | "keep" }, now }
// Returns { ok, errors, writes: [{path, data, why}], skipped: [{path, reason}], dropped, notes, settings: {differs, choice}, assets: {needed, missing, orphans}, counts }. Nothing is written here.
function dbportImportPlan(json, existing = {}, opts = {}) {
  const v = dbportValidate(json);
  if (!v.ok) return { ok: false, errors: v.errors, warnings: v.warnings };
  const app = json.app, a = dbportApp(app);
  if (opts.app && opts.app !== app) return { ok: false, errors: [`this file is from ${a.label}, but this is ${dbportApp(opts.app).label}: open it in the matching app`], warnings: v.warnings };
  const now = Number.isFinite(opts.now) ? opts.now : Date.now(), overwrite = !!opts.overwrite;
  const have = dbportSet(existing.paths), cur = existing.docs || {};
  const exportedAt = Number.isFinite(json.exportedAt) ? json.exportedAt : Date.parse(json.exportedAt) || now;
  const mig = dbportMigrate(app, json.docs.map((d) => ({ path: d.path, data: d.data })), { exportedAt });
  const writes = [], skipped = [], sk = {}, skip = (path, reason) => { skipped.push({ path, reason }); sk[reason] = (sk[reason] || 0) + 1; };
  let historyDoc = null, settingsDoc = null;
  for (const d of mig.docs) {
    const p = d.path, seg = p.split("/");
    if (DBPORT_PROTECTED.some((re) => re.test(p))) { skip(p, "policy and ledger docs are never imported"); continue; }
    if (p === "state/history") { historyDoc = d.data; continue; }
    if (p === DBPORT_SETTINGS) { settingsDoc = d.data; continue; }
    const known = (seg[0] === "kept" && seg.length === 2) || (seg[0] === a.base && seg.length === 4 && a.subs.includes(seg[2]));
    if (!known) { skip(p, "not a path this app uses"); continue; }
    if (!dbportIdOk(seg[1])) { skip(p, "unsafe id"); continue; }
    if (have.has(p) && !overwrite) { skip(p, "already in this app"); continue; }
    writes.push({ path: p, data: d.data, why: have.has(p) ? "overwrite" : "new" });
  }
  // history: a merge by id; entries this app already lists stay as they are unless overwrite is on
  let historyAdded = 0, historyHad = 0, history = null;
  if (historyDoc) {
    const now0 = Array.isArray(cur["state/history"] && cur["state/history"].list) ? cur["state/history"].list.filter((e) => e && e.id) : [];
    const ids = new Set(now0.map((e) => e.id)), mine = [], keep = overwrite ? now0.filter((e) => !historyDoc.list.some((x) => x.id === e.id)) : now0;
    for (const e of historyDoc.list) { if (ids.has(e.id) && !overwrite) historyHad++; else { mine.push(e); historyAdded++; } }
    mine.sort((x, y) => (y.endedAt || y.startedAt || 0) - (x.endedAt || x.startedAt || 0));
    history = [...keep, ...mine];
    if (historyAdded) writes.push({ path: "state/history", data: { list: history, at: now }, why: "merge" });
  }
  // settings: shown as a choice, and this app's own are kept unless the user picks the imported ones
  const differs = settingsDoc ? dbportSettingsDiff(settingsDoc, cur[DBPORT_SETTINGS]) : [];
  const pick = opts.settings, choice = pick === "import" ? "import" : dbportIsObj(pick) ? "mixed" : "keep";
  if (settingsDoc && differs.length && choice !== "keep") {
    const chosen = differs.filter((x) => (choice === "import" ? true : pick[x.key] === "import"));
    if (chosen.length) { const m = { ...(dbportIsObj(cur[DBPORT_SETTINGS]) ? cur[DBPORT_SETTINGS] : {}) }; for (const x of chosen) m[x.key] = x.imported; m.at = now; writes.push({ path: DBPORT_SETTINGS, data: m, why: "settings" }); }
  }
  const order = (w) => (w.path === "state/history" ? 3 : w.path === DBPORT_SETTINGS ? 4 : w.path.startsWith("kept/") ? 2 : 1);
  writes.sort((x, y) => order(x) - order(y) || (x.path < y.path ? -1 : 1));
  // assets: only the ones the written docs point at
  const needed = dbportAssetRefs(writes), have2 = new Map((json.assets || []).map((x) => [x.ref, x]));
  const missing = needed.filter((r) => !have2.has(r)), orphans = (json.assets || []).filter((x) => !needed.includes(x.ref)).length;
  const byKind = {}, units = new Set(); let kept = 0;
  for (const w of writes) {
    const k = dbportKind(app, w.path); if (k === "history" || k === "settings") continue;
    byKind[k] = (byKind[k] || 0) + 1; if (k === "kept") kept++;
    if (w.path.split("/")[0] === a.base || w.path.startsWith("kept/")) units.add(w.path.split("/")[1]);
  }
  return {
    ok: true, errors: [], warnings: v.warnings, app, sourceApp: a.label, unit: a.unit, units: a.units, exportedAt,
    writes, skipped, dropped: mig.dropped, notes: mig.notes,
    settings: { differs, choice },
    assets: { needed, missing, orphans, inFile: (json.assets || []).length },
    counts: { units: units.size, kept, historyAdded, historyHad, byKind, docs: writes.filter((w) => !["history", "settings"].includes(dbportKind(app, w.path))).length, skipped: skipped.length, skippedByReason: sk, dropped: mig.dropped.length, assets: needed.length - missing.length },
  };
}
// What the new app's store holds at the paths an import would touch: its history and settings docs, and the ids under every <base>/<id> the file mentions.
async function dbportExistingProbe({ app, db, json }) {
  const a = dbportApp(app), paths = new Set(), docs = {};
  const ids = dbportIdsFrom(app, (json.docs || []).map((d) => ({ path: d.path, data: d.data })));
  const plan = dbportExportPlan(app, ids);
  for (const p of ["state/history", DBPORT_SETTINGS]) { try { const s = await db.doc(p).get(); const d = typeof s.data === "function" ? s.data() : s.data; if (dbportIsObj(d)) { docs[p] = d; paths.add(p); } } catch {} }
  for (const c of plan.collections.filter((x) => x === "kept" || x.startsWith(a.base + "/"))) { try { const s = await db.collection(c).get(); for (const d of s.docs || []) paths.add(`${c}/${d.id}`); } catch {} }
  return { paths, docs };
}
// Writes a plan. upload({bytes, type, name, ref}) -> new asset id (string or {id}); readExternal(entry) -> bytes for assets kept as files beside the JSON.
// Assets go first and their ids are rewritten inside the docs; docs are written in batches (history last); a failure is recorded and the rest carries on.
async function dbportApply({ db, plan, json, upload, readExternal, onProgress = () => {}, batch = 25 }) {
  const map = new Map(), failed = [], lost = [], entries = new Map((json.assets || []).map((x) => [x.ref, x]));
  const refs = plan.assets.needed.filter((r) => entries.has(r));
  for (let i = 0; i < refs.length; i++) {
    onProgress({ phase: "assets", done: i, total: refs.length });
    const e = entries.get(refs[i]);
    try {
      const bytes = typeof e.base64 === "string" ? dbportUnB64(e.base64) : await readExternal(e);
      if (!upload) throw new Error("uploads aren't available");
      const r = await upload({ bytes, type: e.type, name: e.name, ref: e.ref }), id = typeof r === "string" ? r : r && r.id;
      if (!id) throw new Error("no id returned"); map.set(e.ref, id);
    } catch (err) { lost.push({ ref: e.ref, error: String(err && err.message || err) }); }
  }
  const isTail = (w) => w.path === "state/history" || w.path === DBPORT_SETTINGS, total = plan.writes.length;
  const body = plan.writes.filter((w) => !isTail(w)), tail = plan.writes.filter(isTail); let done = 0;
  const put = async (w) => { try { await db.doc(w.path).set(dbportDecode(dbportRewrite(w.data, map))); } catch (err) { failed.push({ path: w.path, error: String(err && (err.code || err.message) || err) }); } };
  for (let i = 0; i < body.length; i += batch) { onProgress({ phase: "docs", done, total }); const chunk = body.slice(i, i + batch); await Promise.all(chunk.map(put)); done += chunk.length; }
  for (const w of tail) { onProgress({ phase: "docs", done, total }); await put(w); done++; } // the lists last, so they never point at nothing
  onProgress({ phase: "docs", done: total, total });
  return { written: total - failed.length, failed, assetsUploaded: map.size, assetsFailed: lost, idMap: map };
}
