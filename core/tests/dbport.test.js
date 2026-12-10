// Tests for core/dbport.js with synthetic fixtures (no real data). Run: node core/tests/dbport.test.js
const { load, tester } = require("./load");
const { t, done } = tester();
const P = load("dbport");

// ---- a small in-memory store with the db surface the walk and the import use
class Store {
  constructor(seed = {}) { this.docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])); this.sets = []; this.failOn = null; }
  snap(p) { const d = this.docs.get(p); return { id: p.split("/").pop(), exists: !!d, data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined) }; }
  doc(p) { const s = this; return { get: async () => s.snap(p), set: async (d) => { if (s.failOn && s.failOn.test(p)) throw Object.assign(new Error("boom"), { code: "unavailable" }); s.sets.push(p); s.docs.set(p, d); } }; }
  collection(c) { const s = this; return { get: async () => ({ docs: [...s.docs.keys()].filter((p) => p.startsWith(c + "/") && !p.slice(c.length + 1).includes("/")).map((p) => s.snap(p)) }) }; }
}
const SID = "0b6f3c8e-1d2a-4f5b-9c7d-112233445566";
const crewOld = () => ({
  "state/history": { at: 1, list: [
    { id: "m-live-001", title: "Live one", live: true, kept: true, startedAt: 300 },
    { id: "m-old-0001", title: "Closed one", kept: true, startedAt: 100, endedAt: 200, savedTo: "/x/log.md", crew: ["Atlas"], live: false },
    { id: "m-gone-001", title: "Entry with nothing behind it", kept: true, startedAt: 50 },
    { title: "no id" }] },
  "state/mission": { active: true, id: "m-live-001", title: "Live one", board: [{ id: "N1", text: "note" }], startedAt: 300, status: "running", folder: "/Users/x/projects/p" },
  "state/settings": { speakers: "lead", rate: 1.1, trust: "night", approvals: "lead", interview: true },
  "state/projects": { list: [{ name: "p" }] }, "state/engine": { beat: 1 }, "state/voice": { available: true }, "state/hold": { held: false }, "state/preview": { text: "hi" },
  "crew/Atlas": { name: "Atlas", mission: "m-live-001", sid: SID, sids: [SID, "not-a-sid"], use: { inp: 1, out: 2, ms: 3, turns: 4 }, files: ["a.md"], model: "opus", voice: "buttery" },
  "crew/Forge": { name: "Forge", mission: "m-other-01", sid: "" },
  "kept/m-old-0001": { mission: { id: "m-old-0001", active: false, title: "Closed one", folder: "/Users/x/projects/p" }, agents: { Atlas: { sid: SID, sids: [SID] } }, at: 200 },
  "missions/m-live-001/feed/f1": { at: 310, from: "Atlas", kind: "say", text: "hello", say: "Hello there.", img: "/_blob/AAAA1111" },
  "missions/m-live-001/feed/f2": { at: 320, from: "you", kind: "you", text: "ok", handled: true, assetId: "BBBB2222", photoPath: "/Users/x/inbox/s.jpg" },
  "missions/m-live-001/tasks/t1": { owner: "Forge", status: "done", title: "T", updatedAt: 330 },
  "missions/m-live-001/stage/s1": { at: 340, from: "Atlas", items: [{ assetId: "AAAA1111", image: "~/a.png" }, { text: "x" }, { stats: [{ label: "a", value: "1" }] }] },
  "missions/m-live-001/asks/a1": { kind: "permission", status: "open", from: "Forge", tool: "Bash", at: 350 },
  "missions/m-live-001/asks/a2": { kind: "question", status: "open", from: "Atlas", question: "Go?", at: 351 },
  "missions/m-old-0001/feed/g1": { at: 120, from: "Atlas", kind: "say", text: "done", say: "Done.", spokenAt: 121 },
  "requests/r1": { kind: "start" },
});
const tutorOld = () => ({
  "state/history": { at: 1, list: [{ id: "s-live-001", live: true, kept: true, topic: "Live topic", startedAt: 500 }, { id: "s-old-0001", kept: true, topic: "Old topic", startedAt: 100, endedAt: 200, savedTo: "/x/n.md" }] },
  "state/session": { active: true, id: "s-live-001", status: "ready", mode: "learn", code: "MA1", folder: "MA1-x", sids: [SID], tutorSid: SID, startedAt: 500 },
  "state/settings": { rate: 1.2, voice: "buttery", at: 5 },
  "state/pack": { name: "p" }, "state/modules": { list: [] }, "state/blocks": { days: {} }, "state/engine": { beat: 1 }, "state/voice": { x: 1 }, "state/hold": { held: false }, "state/preview": { text: "t" },
  "kept/s-old-0001": { session: { id: "s-old-0001", active: false, folder: "MA1-x", sids: [SID], tutorSid: SID, endedAt: 200 }, at: 200 },
  "sessions/s-live-001/chat/c1": { at: 510, from: "tutor", text: "hi", say: "Hi.", cardId: "k1" },
  "sessions/s-live-001/chat/c2": { at: 520, from: "you", via: "photo", assetId: "CCCC3333", text: "working" },
  "sessions/s-live-001/cards/k1": { at: 511, title: "Card", items: [{ text: "x" }] },
  "sessions/s-old-0001/chat/d1": { at: 110, from: "tutor", text: "old", say: "Old.", spokenAt: 111 },
  "requests/r9": { kind: "start" },
});
const bytes = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + seed) & 255);
const ASSETS = { AAAA1111: { name: "a.png", type: "image/png", bytes: bytes(300, 1) }, BBBB2222: { name: "b.jpg", type: "image/jpeg", bytes: bytes(200, 2) }, CCCC3333: { name: "c.jpg", type: "image/jpeg", bytes: bytes(150, 3) } };
const fetchAsset = async (ref) => ASSETS[ref] || null;

(async () => {
  // ---- plan
  t("plan: tops with no ids", P.dbportExportPlan("crew").collections, ["state", "kept", "crew"]);
  t("plan: tutor tops", P.dbportExportPlan("tutor").collections, ["state", "kept"]);
  t("plan: crew subcollections per id", P.dbportExportPlan("crew", ["m-live-001"]).collections.slice(3), ["missions/m-live-001/feed", "missions/m-live-001/tasks", "missions/m-live-001/stage", "missions/m-live-001/asks"]);
  t("plan: tutor subcollections per id", P.dbportExportPlan("tutor", ["s-1abc"]).collections.slice(2), ["sessions/s-1abc/chat", "sessions/s-1abc/cards"]);
  t("plan: kept doc paths per id", P.dbportExportPlan("crew", ["m-live-001"]).docs.includes("kept/m-live-001"), true);
  t("plan: unsafe ids are left out", P.dbportExportPlan("crew", ["../x", "a/b", "ok-id-1"]).collections.filter((c) => c.startsWith("missions/")).length, 4);
  t("plan: unknown app", P.dbportExportPlan("nope"), { docs: [], collections: [] });
  t("ids from history, kept, mission, crew and paths", P.dbportIdsFrom("crew", [
    { path: "state/history", data: { list: [{ id: "h-aaaa" }, { id: "x" }, null] } }, { path: "kept/k-bbbb", data: {} }, { path: "state/mission", data: { id: "m-cccc" } },
    { path: "crew/Atlas", data: { mission: "c-dddd" } }, { path: "missions/p-eeee/feed/f", data: {} }]), ["c-dddd", "h-aaaa", "k-bbbb", "m-cccc", "p-eeee"]);

  // ---- values
  const tricky = { n: 1.5, s: "é \"", b: true, z: null, nan: NaN, inf: -Infinity, d: new Date(1796000000000), ts: { seconds: 1, toMillis: () => 1796000000123 }, big: 12345678901234567890n, u: undefined, arr: [1, undefined, { a: 1 }], by: Uint8Array.from([0, 1, 255]), "$date": 5, nested: { "$obj": 1, deep: [new Date(3)] } };
  const enc = P.dbportEncode(tricky), back = P.dbportDecode(JSON.parse(JSON.stringify(enc)));
  t("values: JSON-safe", JSON.stringify(enc).includes("undefined"), false);
  t("values: numbers and strings round-trip", [back.n, back.s, back.b, back.z], [1.5, "é \"", true, null]);
  t("values: NaN and Infinity", [Number.isNaN(back.nan), back.inf], [true, -Infinity]);
  t("values: Date and Timestamp come back as Dates", [back.d instanceof Date && back.d.getTime(), back.ts instanceof Date && back.ts.getTime()], [1796000000000, 1796000000123]);
  t("values: BigInt", String(back.big) + typeof back.big, "12345678901234567890bigint");
  t("values: undefined dropped from objects, null in arrays", ["u" in back, back.arr], [false, [1, null, { a: 1 }]]);
  t("values: bytes", Array.from(back.by), [0, 1, 255]);
  t("values: keys that look like tags survive", [back["$date"], back.nested["$obj"], back.nested.deep[0].getTime()], [5, 1, 3]);
  t("values: plain data is unchanged by encoding", P.dbportEncode({ a: [1, { b: "c" }], at: 1796000000000 }), { a: [1, { b: "c" }], at: 1796000000000 });
  t("base64 round trip over a big buffer", Array.from(P.dbportUnB64(P.dbportB64(bytes(70000, 9)))).length, 70000);

  // ---- asset refs
  t("asset refs: assetId fields at any depth and /_blob/ urls, once each", P.dbportAssetRefs([{ data: { assetId: "A1B2C3", items: [{ assetId: "A1B2C3" }, { assetId: "D4E5F6" }], t: "see /_blob/ZZZZ9999 and /_blob/ZZZZ9999." } }, { data: { assetId: "has/slash" } }]), ["A1B2C3", "D4E5F6", "ZZZZ9999"]);
  const mp = new Map([["A1B2C3", "NEW1"], ["ZZZZ9999", "NEW2"]]);
  t("asset refs: rewritten in fields and urls, others kept", P.dbportRewrite({ assetId: "A1B2C3", items: [{ assetId: "D4E5F6" }], t: "x /_blob/ZZZZ9999 y /_blob/OTHER123", photoPath: "A1B2C3" }, mp), { assetId: "NEW1", items: [{ assetId: "D4E5F6" }], t: "x /_blob/NEW2 y /_blob/OTHER123", photoPath: "A1B2C3" });

  // ---- export walk: crew
  const cs = new Store(crewOld()); let progress = 0;
  const bc = await P.dbportBuildExport({ app: "crew", db: cs, fetchAsset, now: 1796900000000, onProgress: () => progress++ });
  const paths = bc.out.docs.map((d) => d.path);
  t("export: every doc under known paths is found", paths.length, Object.keys(crewOld()).length - 1); // requests/r1 is not exported
  t("export: subcollections of the open mission, found through the history", paths.filter((p) => p.startsWith("missions/m-live-001/")).length, 6);
  t("export: subcollections of a closed mission", paths.includes("missions/m-old-0001/feed/g1"), true);
  t("export: requests are not walked", paths.some((p) => p.startsWith("requests/")), false);
  t("export: ids reached", bc.ids, ["m-gone-001", "m-live-001", "m-old-0001", "m-other-01"]);
  t("export: assets fetched by ref", bc.assets.map((a) => a.ref).sort(), ["AAAA1111", "BBBB2222"]);
  t("export: nothing lost", [bc.lostAssets, bc.failed], [[], []]);
  t("export: progress was reported", progress > 0, true);
  const fin = P.dbportFinishExport(bc);
  const file = JSON.parse(fin.json);
  t("export: header", [file.format, file.version, file.app, file.exportedAt], ["agent-kit-export", 1, "crew", 1796900000000]);
  t("export: small assets are embedded", [fin.mode, file.assets.every((a) => typeof a.base64 === "string"), fin.files.length], ["embedded", true, 0]);
  t("export: the file validates", P.dbportValidate(file).ok, true);
  t("export: counts", [file.counts.byKind.feed, file.counts.byKind.asks, file.counts.assets, file.counts.historyEntries], [3, 2, 2, 4]);
  const big = P.dbportFinishExport(bc, { embedLimit: 100, dir: "x-assets" });
  t("export: large assets go beside the file", [big.mode, big.files.length, JSON.parse(big.json).assets[0].file, JSON.parse(big.json).assets[0].base64], ["folder", 2, "x-assets/AAAA1111.png", undefined]);
  t("export: the folder form validates too", P.dbportValidate(JSON.parse(big.json)).ok, true);
  const flaky = new Store(crewOld()); flaky.collection = (c) => ({ get: async () => { if (c === "crew") throw new Error("nope"); return new Store(crewOld()).collection(c).get(); } });
  t("export: a collection that can't be read is reported, the rest still exported", (await P.dbportBuildExport({ app: "crew", db: flaky, fetchAsset })).failed.map((f) => f.path), ["crew"]);

  // ---- validator
  const ok = JSON.parse(fin.json);
  t("validate: bad format", P.dbportValidate({ ...ok, format: "x" }).ok, false);
  t("validate: newer version says so", /newer/.test(P.dbportValidate({ ...ok, version: 2 }).errors.join()), true);
  t("validate: unknown app", P.dbportValidate({ ...ok, app: "x" }).ok, false);
  t("validate: odd path", P.dbportValidate({ ...ok, docs: [{ path: "state", data: {} }] }).ok, false);
  t("validate: path escape", P.dbportValidate({ ...ok, docs: [{ path: "state/../x", data: {} }] }).ok, false);
  t("validate: array data", P.dbportValidate({ ...ok, docs: [{ path: "state/x", data: [] }] }).ok, false);
  t("validate: asset with no bytes", P.dbportValidate({ ...ok, assets: [{ ref: "a" }] }).ok, false);
  t("validate: asset file escaping the folder", P.dbportValidate({ ...ok, assets: [{ ref: "a", file: "../x" }] }).ok, false);
  t("validate: duplicate paths warn", P.dbportValidate({ ...ok, docs: [...ok.docs, ok.docs[0]] }).warnings.length, 1);
  t("validate: not an object", P.dbportValidate("x").ok, false);

  // ---- migration
  const mig = P.dbportMigrate("crew", ok.docs, { exportedAt: 1796900000000 }), md = new Map(mig.docs.map((d) => [d.path, d.data]));
  t("migrate: voice window, floor, heartbeat, previews, crew docs and requests are dropped", mig.dropped.map((d) => d.path).sort(), ["crew/Atlas", "crew/Forge", "state/engine", "state/hold", "state/mission", "state/preview", "state/projects", "state/voice"]);
  t("migrate: the open mission becomes a kept one with its board", [md.get("kept/m-live-001").mission.active, md.get("kept/m-live-001").mission.board[0].id, md.get("kept/m-live-001").mission.endedAt], [false, "N1", 1796900000000]);
  t("migrate: its agents come from the crew docs, with only real session ids", [Object.keys(md.get("kept/m-live-001").agents), md.get("kept/m-live-001").agents.Atlas.sids, md.get("kept/m-live-001").agents.Atlas.model], [["Atlas"], [SID], "opus"]);
  t("migrate: nothing is live in the list, and entries without an id go", [md.get("state/history").list.map((e) => e.id), md.get("state/history").list.some((e) => e.live)], [["m-live-001", "m-old-0001", "m-gone-001"], false]);
  t("migrate: an open permission card is expired, a question is left", [md.get("missions/m-live-001/asks/a1").status, md.get("missions/m-live-001/asks/a2").status], ["expired", "open"]);
  t("migrate: unspoken lines are marked spoken, spoken ones keep their time", [md.get("missions/m-live-001/feed/f1").spokenAt, md.get("missions/m-old-0001/feed/g1").spokenAt], [310, 121]);
  t("migrate: input is not modified", ok.docs.find((d) => d.path === "missions/m-live-001/asks/a1").data.status, "open");
  t("migrate: settings pass through for the choice", md.get("state/settings").trust, "night");
  const tm = new Map(P.dbportMigrate("tutor", JSON.parse(JSON.stringify(P.dbportEncode(Object.entries(tutorOld()).map(([path, data]) => ({ path, data }))))), { exportedAt: 9 }).docs.map((d) => [d.path, d.data]));
  t("migrate tutor: open session kept", [tm.get("kept/s-live-001").session.active, tm.get("kept/s-live-001").session.sids, tm.get("kept/s-live-001").session.tutorSid], [false, [SID], SID]);
  t("migrate tutor: caches and voice docs dropped", ["state/pack", "state/modules", "state/blocks", "state/session", "state/voice", "state/engine", "requests/r9"].some((p) => tm.has(p)), false);
  t("migrate tutor: Chrome voice name dropped from settings", tm.get("state/settings"), { rate: 1.2, at: 5 });
  t("migrate tutor: chat lines marked spoken", tm.get("sessions/s-live-001/chat/c1").spokenAt, 510);

  // ---- import plan: crew into an empty new app
  const empty = { paths: new Set(), docs: {} };
  const plan = P.dbportImportPlan(ok, empty, { app: "crew", now: 5 });
  t("plan: ok", plan.ok, true);
  t("plan: counts by kind", [plan.counts.units, plan.counts.kept, plan.counts.byKind.feed, plan.counts.byKind.tasks, plan.counts.byKind.stage, plan.counts.byKind.asks, plan.counts.historyAdded], [2, 2, 3, 1, 1, 2, 3]);
  t("plan: settings are kept by default, so nothing is written to them", plan.writes.some((w) => w.path === "state/settings"), false);
  t("plan: the settings choice is offered", [plan.settings.choice, plan.settings.differs.map((x) => x.key)], ["keep", ["approvals", "interview", "rate", "speakers", "trust"]]);
  t("plan: lists written last", plan.writes.slice(-1)[0].path, "state/history");
  t("plan: assets needed and none missing", [plan.assets.needed, plan.assets.missing], [["AAAA1111", "BBBB2222"], []]);
  t("plan: dropped docs are reported", plan.counts.dropped, 8);
  t("plan: refuses the other app's file", /Tutor/.test(P.dbportImportPlan(ok, empty, { app: "tutor" }).errors[0]), true);
  t("plan: refuses junk", P.dbportImportPlan({ format: "x" }, empty).ok, false);

  // ---- import plan: existing docs are skipped unless asked
  const mine = { paths: new Set(["kept/m-old-0001", "missions/m-old-0001/feed/g1", "state/history", "state/settings"]), docs: { "state/history": { list: [{ id: "n-mine-001", kept: true, startedAt: 900 }, { id: "m-old-0001", title: "Mine", kept: true }] }, "state/settings": { speakers: "everyone", rate: 1.1, trust: "trusted", approvals: "lead", interview: true, plan: "max5", theme: "neutral" } } };
  const p2 = P.dbportImportPlan(ok, mine, { app: "crew", now: 5 });
  t("skip: existing docs are skipped with a reason", [p2.counts.skippedByReason["already in this app"], p2.writes.some((w) => w.path === "kept/m-old-0001")], [2, false]);
  const h2 = p2.writes.find((w) => w.path === "state/history").data.list;
  t("skip: history keeps its entries in order and adds the others", h2.map((x) => x.id), ["n-mine-001", "m-old-0001", "m-live-001", "m-gone-001"]);
  t("skip: the existing entry is untouched", h2.find((x) => x.id === "m-old-0001").title, "Mine");
  t("skip: counts say what was already there", [p2.counts.historyAdded, p2.counts.historyHad], [2, 1]);
  t("skip: settings differences only list changed keys", p2.settings.differs.map((x) => x.key), ["speakers", "trust"]);
  const p3 = P.dbportImportPlan(ok, mine, { app: "crew", now: 5, overwrite: true });
  t("overwrite: replaces docs at the same path", [p3.writes.find((w) => w.path === "kept/m-old-0001").why, p3.counts.skipped], ["overwrite", 0]);
  t("overwrite: replaces the list entry", p3.writes.find((w) => w.path === "state/history").data.list.find((x) => x.id === "m-old-0001").title, "Closed one");
  const p4 = P.dbportImportPlan(ok, mine, { app: "crew", now: 5, settings: { trust: "import" } });
  const sw = p4.writes.find((w) => w.path === "state/settings");
  t("settings: one key chosen changes only that key, keeping the app's other fields", [sw.data.trust, sw.data.speakers, sw.data.plan, sw.data.theme], ["night", "everyone", "max5", "neutral"]);
  t("settings: import all", P.dbportImportPlan(ok, mine, { app: "crew", now: 5, settings: "import" }).writes.find((w) => w.path === "state/settings").data.speakers, "lead");
  t("settings: nothing differs, nothing written", P.dbportImportPlan(ok, { paths: new Set(), docs: { "state/settings": { speakers: "lead", rate: 1.1, trust: "night", approvals: "lead", interview: true } } }, { app: "crew", settings: "import" }).writes.some((w) => w.path === "state/settings"), false);
  // protected paths, unknown roots, unsafe ids
  const sneaky = { ...ok, docs: [...ok.docs, { path: "policy/rules", data: { a: 1 } }, { path: "ledger/x", data: {} }, { path: "state/policy", data: {} }, { path: "zzz/doc", data: {} }, { path: "missions/..%2f/feed/x", data: {} }, { path: "missions/ab/feed/x", data: {} }, { path: "missions/m-live-001/other/x", data: {} }] };
  const p5 = P.dbportImportPlan(sneaky, empty, { app: "crew" });
  t("protected: policy and ledger docs are never written", p5.writes.some((w) => /^(policy|ledger)\/|state\/policy/.test(w.path)), false);
  t("protected: reported as skipped", p5.counts.skippedByReason["policy and ledger docs are never imported"], 3);
  t("unknown roots, short ids and unknown subcollections are skipped", [p5.counts.skippedByReason["not a path this app uses"], p5.counts.skippedByReason["unsafe id"]], [2, 2]);
  const miss = JSON.parse(JSON.stringify(ok)); miss.assets = miss.assets.slice(1);
  t("missing assets are named", P.dbportImportPlan(miss, empty, { app: "crew" }).assets.missing.length, 1);

  // ---- apply into a fresh store, then probe and re-import
  const target = new Store(); const ups = []; let upN = 0;
  const upload = async ({ bytes, type, name, ref }) => { ups.push({ n: bytes.length, type, name, ref }); return { id: "NEWASSET" + ++upN }; };
  const prog = [];
  const res = await P.dbportApply({ db: target, plan, json: ok, upload, readExternal: async () => { throw new Error("none"); }, onProgress: (p) => prog.push(p.phase), batch: 4 });
  t("apply: everything written", [res.written, res.failed.length, target.sets.length], [plan.writes.length, 0, plan.writes.length]);
  t("apply: both assets re-uploaded with their bytes", ups.map((u) => [u.ref, u.n, u.type]), [["AAAA1111", 300, "image/png"], ["BBBB2222", 200, "image/jpeg"]]);
  t("apply: assetId rewritten in docs, including nested items", [target.docs.get("missions/m-live-001/feed/f2").assetId, target.docs.get("missions/m-live-001/stage/s1").items[0].assetId, target.docs.get("missions/m-live-001/feed/f1").img], ["NEWASSET2", "NEWASSET1", "/_blob/NEWASSET1"]);
  t("apply: disk paths are untouched", target.docs.get("missions/m-live-001/feed/f2").photoPath, "/Users/x/inbox/s.jpg");
  t("apply: original ids kept", target.docs.has("missions/m-live-001/tasks/t1") && target.docs.has("kept/m-live-001"), true);
  t("apply: history written after the data", target.sets.indexOf("state/history"), target.sets.length - 1);
  t("apply: progress phases", [...new Set(prog)], ["assets", "docs"]);
  t("apply: the kept doc can be reopened (a mission with the board and the agent's session)", [target.docs.get("kept/m-live-001").mission.board.length, target.docs.get("kept/m-live-001").agents.Atlas.sid], [1, SID]);
  const probe = await P.dbportExistingProbe({ app: "crew", db: target, json: ok });
  t("probe: finds the docs now in the store", [probe.paths.has("missions/m-live-001/feed/f1"), probe.paths.has("kept/m-old-0001"), probe.docs["state/history"].list.length], [true, true, 3]);
  const again = P.dbportImportPlan(ok, probe, { app: "crew", now: 6 });
  t("re-import: nothing new is written (history changes nothing)", [again.counts.docs, again.counts.historyAdded, again.writes.length], [0, 0, 0]);
  // failures are recorded and the rest carries on
  const bad = new Store(); bad.failOn = /\/tasks\//;
  const r2 = await P.dbportApply({ db: bad, plan, json: ok, upload });
  t("apply: a failed doc is recorded, the others go in", [r2.failed.map((f) => f.path), r2.written], [["missions/m-live-001/tasks/t1"], plan.writes.length - 1]);
  const r3 = await P.dbportApply({ db: new Store(), plan, json: ok, upload: async () => { throw new Error("no uploads"); } });
  t("apply: failed uploads are named and the docs still go in", [r3.assetsFailed.map((f) => f.ref), r3.written], [["AAAA1111", "BBBB2222"], plan.writes.length]);
  // external assets
  const ext = JSON.parse(big.json), pe = P.dbportImportPlan(ext, empty, { app: "crew" }), got = [];
  await P.dbportApply({ db: new Store(), plan: pe, json: ext, upload, readExternal: async (e) => { got.push(e.file); return bytes(3, 0); } });
  t("apply: assets kept as files are read through readExternal", got, ["x-assets/AAAA1111.png", "x-assets/BBBB2222.jpg"]);

  // ---- tutor end to end
  const ts = new Store(tutorOld()), tb = await P.dbportBuildExport({ app: "tutor", db: ts, fetchAsset }), tf = JSON.parse(P.dbportFinishExport(tb).json);
  t("tutor export: sessions walked through the history, chat and cards found", [tf.docs.filter((d) => d.path.startsWith("sessions/")).length, tf.assets.length], [4, 1]);
  const tp = P.dbportImportPlan(tf, empty, { app: "tutor", now: 5 });
  t("tutor plan: counts", [tp.counts.units, tp.counts.kept, tp.counts.byKind.chat, tp.counts.byKind.cards, tp.counts.historyAdded, tp.settings.differs.map((x) => x.key)], [2, 2, 3, 1, 2, ["rate"]]);
  const tt = new Store(); await P.dbportApply({ db: tt, plan: tp, json: tf, upload });
  t("tutor apply: chat photo re-uploaded, session reopenable", [tt.docs.get("sessions/s-live-001/chat/c2").assetId, tt.docs.get("kept/s-live-001").session.id, tt.docs.has("state/settings")], ["NEWASSET" + upN, "s-live-001", false]);
  t("tutor: a crew file into the tutor is refused", P.dbportImportPlan(ok, empty, { app: "tutor" }).ok, false);

  // ---- dates inside docs survive the file
  const dated = { format: "agent-kit-export", version: 1, app: "crew", exportedAt: 1, docs: [{ path: "kept/d-aaaa", data: P.dbportEncode({ mission: { id: "d-aaaa", at: new Date(777) } }) }], assets: [] };
  const dst = new Store(); await P.dbportApply({ db: dst, plan: P.dbportImportPlan(JSON.parse(JSON.stringify(dated)), empty, { app: "crew" }), json: dated, upload });
  t("dates: tagged in the file, Dates in the store", dst.docs.get("kept/d-aaaa").mission.at instanceof Date && dst.docs.get("kept/d-aaaa").mission.at.getTime(), 777);
  done("dbport");
})().catch((e) => { console.log("ERROR", e); process.exit(1); });
