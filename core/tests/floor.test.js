// Tests for core/floor.js: the apps' shared floor files, so two voices take turns. Run: node core/tests/floor.test.js
const { load, tester } = require("./load");
const { t, done } = tester();
function rig(me, other, files = {}) {
  const writes = [], logs = [], holds = [], timers = [];
  const desktop = { fs: {
    writeFile: async (p, d) => { if (files.failWrite) throw new Error("disk full"); writes.push([p, JSON.parse(d)]); },
    mkdir: async () => {},
    readFile: async (p) => { if (!(p in files)) throw new Error("ENOENT"); return files[p]; },
  } };
  const db = { doc: (p) => ({ set: async (v) => { holds.push([p, v]); } }) };
  const setInterval = (fn) => { timers.push(fn); return timers.length; };
  const api = load("floor", { desktop, WS: "/ws", db, log: (m) => logs.push(m), FLOOR_ME: me, FLOOR_OTHER: other, setInterval });
  return { api, writes, logs, holds, timers };
}
const wait = () => new Promise((r) => setImmediate(r));

const r = rig("crew", "tutor");
t("fresh window is 15 s", r.api.FLOOR_FRESH, 15000);
r.api.floorPost(true);
t("posts to the app's own file", r.writes[0][0], "/ws/floor/crew.json");
t("says it is speaking", r.writes[0][1].speaking, true);
r.api.floorPost(true);
t("repeats within 4 s are skipped", r.writes.length, 1);
r.api.floorPost(false);
t("a change is posted", [r.writes.length, r.writes[1][1].speaking], [2, false]);

const f = rig("tutor", "crew", { failWrite: true });
f.api.floorPost(true);

(async () => {
  await wait();
  t("a failed write is logged", f.logs.some((l) => /floor file: disk full/.test(l)), true);

  const now = Date.now();
  const w = rig("crew", "tutor", { "/ws/floor/tutor.json": JSON.stringify({ speaking: true, at: now }) });
  w.api.floorWatch();
  t("watcher starts one interval", w.timers.length, 1);
  await w.timers[0](); await wait();
  t("the other app speaking holds this one", [w.holds[0][0], w.holds[0][1].held, w.holds[0][1].by], ["state/hold", true, "tutor"]);
  await w.timers[0](); await wait();
  t("no change, no new write", w.holds.length, 1);

  const stale = rig("crew", "tutor", { "/ws/floor/tutor.json": JSON.stringify({ speaking: true, at: now - 20000 }) });
  stale.api.floorWatch(); await stale.timers[0](); await wait();
  t("a file older than 15 s counts as silent", stale.holds.length, 0);

  const gone = rig("tutor", "crew");
  gone.api.floorWatch(); await gone.timers[0](); await wait();
  t("a missing file counts as silent", gone.holds.length, 0);
  done("floor");
})();
