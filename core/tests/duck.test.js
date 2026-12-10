// Tests for core/duck.js: music volume ducks while a voice speaks and comes back after. Run: node core/tests/duck.test.js
const { load, tester } = require("./load");
const { t, done } = tester();
function rig(opts = {}) {
  const calls = [], timers = [];
  const vol = { Spotify: 60, Music: 10 };
  const desktop = { childProcess: { exec: async (cmd) => {
    calls.push(cmd);
    const app = /pgrep -xq '(\w+)'/.exec(cmd)[1];
    if (opts.running && !opts.running.includes(app)) return { code: 1, stdout: "", stderr: "" };
    if (/return sound volume/.test(cmd)) return { code: 0, stdout: String(vol[app]) + "\n", stderr: "" };
    const set = /set sound volume to (\d+)/.exec(cmd); if (set) vol[app] = Number(set[1]);
    return { code: 0, stdout: "", stderr: "" };
  } } };
  const store = opts.off ? { duckMusic: "off" } : {};
  const localStorage = { getItem: (k) => store[k] ?? null };
  const setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  const clearTimeout = () => {};
  const { duck } = load("duck", { desktop, localStorage, setTimeout, clearTimeout });
  return { duck, calls, timers, vol };
}
const flush = () => new Promise((r) => setImmediate(r));
(async () => {
  const r = rig({ running: ["Spotify"] });
  r.duck(true); await flush(); await flush();
  t("volume drops to 40% of 60", r.vol.Spotify, 24);
  t("a closed app is left alone", r.vol.Music, 10);
  t("a safety timer restores after 120 s", r.timers.at(-1).ms, 120000);
  r.duck(false);
  t("stopping schedules the restore after 1.5 s", r.timers.at(-1).ms, 1500);
  r.timers.at(-1).fn(); await flush(); await flush();
  t("volume is put back", r.vol.Spotify, 60);

  const quiet = rig({ running: ["Spotify", "Music"] });
  quiet.duck(true); await flush(); await flush();
  t("an already quiet app (10) is not touched", quiet.vol.Music, 10);

  const off = rig({ running: ["Spotify"], off: true });
  off.duck(true); await flush(); await flush();
  t("the duckMusic=off setting disables it", [off.vol.Spotify, off.calls.length], [60, 0]);
  done("duck");
})();
