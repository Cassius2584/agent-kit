// Tests for core/voiceclient.js with a fake child process (and, at the end, a fake helper script). No audio, no network, no Google. Run: node core/tests/voiceclient.test.js
const { load, tester } = require("./load"), path = require("path"), cp = require("child_process");
const { t, done } = tester();
const V = load("voiceclient", {});
const tick = () => new Promise((r) => setImmediate(r));

// a child process that records what is written to it and lets the test play the helper's side
function fakeChild() {
  const handlers = {}, c = { written: [], killed: false, handlers };
  const emitter = () => { const h = {}; return { on: (e, fn) => { (h[e] = h[e] || []).push(fn); }, emit: (e, ...a) => (h[e] || []).forEach((fn) => fn(...a)) }; };
  c.stdout = emitter(); c.stderr = emitter(); const ev = emitter();
  c.on = ev.on; c.exit = (code) => ev.emit("exit", code);
  c.stdin = { write: async (s) => { c.written.push(...String(s).split("\n").filter(Boolean).map((l) => JSON.parse(l))); } };
  c.kill = async () => { c.killed = true; };
  c.say = (o) => c.stdout.emit("data", JSON.stringify(o) + "\n");
  return c;
}
function fakeTimers() {
  let id = 0; const q = new Map();
  return { setTimeout: (fn, ms) => { q.set(++id, { fn, ms }); return id; }, clearTimeout: (i) => q.delete(i), now: () => 0, delays: () => [...q.values()].map((x) => x.ms),
    fire: (ms) => { for (const [i, x] of q) if (x.ms === ms) { q.delete(i); x.fn(); return true; } return false; } };
}
function rig(voice, extra = {}) {
  const spawns = [], children = [], logs = [], timers = fakeTimers();
  const desktop = extra.noDesktop ? null : { fs: { exists: async () => extra.exists !== false }, childProcess: { spawn: (cmd, args, o) => { const c = fakeChild(); spawns.push({ cmd, args }); children.push(c); return c; } } };
  const client = V.createVoiceClient({ desktop, voice, home: "/Users/x", app: extra.app || "crew", log: (m) => logs.push(m), timers });
  return { client, spawns, children, logs, timers };
}

// the push-to-talk toggle
const run = (evs) => { let s = { phase: "idle" }; const acts = []; for (const e of evs) { const r = V.talkStep(s, e); s = r.s; acts.push(r.do); } return { phase: s.phase, acts }; };
t("press starts", run(["press"]), { phase: "starting", acts: ["start"] });
t("started means listening", run(["press", "started"]), { phase: "listening", acts: ["start", null] });
t("second press stops", run(["press", "started", "press"]), { phase: "stopping", acts: ["start", null, "stop"] });
t("finished returns to idle", run(["press", "started", "press", "finished"]).phase, "idle");
t("a press while stopping does nothing", run(["press", "started", "press", "press"]).acts, ["start", null, "stop", null]);
t("a press while starting stops as soon as it has started", run(["press", "press", "started"]), { phase: "stopping", acts: ["start", null, "stop"] });
t("a failed start frees the toggle", run(["press", "failed", "press"]).acts, ["start", null, "start"]);
t("a lost helper frees the toggle", run(["press", "started", "lost"]).phase, "idle");
t("stray events are ignored", run(["started", "finished", "heard"]), { phase: "idle", acts: [null, null, null] });
t("the whole cycle twice", run(["press", "started", "press", "finished", "press", "started", "press", "finished"]).acts.filter(Boolean), ["start", "stop", "start", "stop"]);

(async () => {
  // defaults and back-off
  t("default helper", V.VOICE_HELPER, "~/Library/Application Support/agent-kit/voice/helper");
  t("backoff 1,2,4,8,16,30,30", [0, 1, 2, 3, 4, 5, 6].map(V.voiceBackoff), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);

  // provider none: text-only, nothing spawned, every call says why
  let r = rig({ provider: "none" });
  let s = await r.client.start();
  t("none: unavailable", [s.available, /provider is none/.test(s.reason), /text-only/.test(s.reason)], [false, true, true]);
  t("none: nothing spawned", r.spawns.length, 0);
  for (const [name, p] of [["speak", r.client.speak("hi", { voice: "x" })], ["stop", r.client.stop()], ["clear", r.client.clear()], ["focus", r.client.focus("tutor")], ["listenStart", r.client.listenStart()], ["listenStop", r.client.listenStop()], ["status", r.client.status()]]) {
    const v = await p; t("none: " + name + " is a no-op with a reason", [v.available, typeof v.reason, v.reason.length > 10], [false, "string", true]);
  }
  t("no provider key means none", (await rig({}).client.start()).available, false);

  // no desktop, helper missing
  t("no desktop", (await rig({ provider: "google-chirp" }, { noDesktop: true }).client.start()).reason, "This window can't start programs, so voice is off.");
  r = rig({ provider: "google-chirp" }, { exists: false });
  s = await r.client.start();
  t("missing helper: plain words", [s.available, /isn't installed/.test(s.reason), s.reason.includes("/Users/x/Library/Application Support/agent-kit/voice/helper"), /setup\.sh/.test(s.reason)], [false, true, true, true]);
  t("missing helper: not spawned", r.spawns.length, 0);
  t("missing helper: speak is a no-op", (await r.client.speak("hello")).available, false);

  // start: paths come from the profile, ~ expands, ready makes it available
  r = rig({ provider: "google-chirp", helper: "~/h/helper", config: "/etc/v.json" });
  let started = r.client.start(); await tick();
  t("spawns sh helper config", r.spawns[0], { cmd: "/bin/sh", args: ["/Users/x/h/helper", "/etc/v.json"] });
  let c = r.children[0];
  t("not available before ready", r.client.state().available, false);
  c.say({ event: "ready", version: "1", provider: "google-chirp", pid: 5 });
  t("start resolves when ready", await started, { available: true, reason: "" });
  await tick();
  t("status is asked at start", c.written.some((w) => w.op === "status"), true);
  t("default paths", [rig({ provider: "google-chirp" }).client.config().helper, rig({ provider: "google-chirp" }).client.config().config], ["/Users/x/Library/Application Support/agent-kit/voice/helper", "/Users/x/Library/Application Support/agent-kit/voice/config.json"]);

  // status event is passed on, and status() resolves with the helper's fields
  const evs = []; r.client.on("*", (d, e) => evs.push(e));
  const stReq = c.written.find((w) => w.op === "status");
  c.say({ event: "status", id: stReq.id, provider: "google-chirp", voices_ok: true, stt_enabled: false });
  await tick();
  t("status event emitted", evs.includes("status"), true);
  const sp = r.client.status(); await tick();
  c.say({ event: "status", id: c.written.filter((w) => w.op === "status").pop().id, provider: "google-chirp", voices_ok: true, stt_enabled: true });
  const st = await sp;
  t("status() result", [st.available, st.voices_ok, st.stt_enabled], [true, true, true]);

  // speak: the request carries text, app, voice, rate and priority; the promise settles on done
  const sk = r.client.speak("  The tests pass.  ", { voice: "en-GB-Chirp3-HD-Puck", priority: "high", rate: 1.1 });
  await tick();
  const req = c.written.filter((w) => w.op === "speak").pop();
  t("speak request", [req.text, req.app, req.voice, req.priority, req.rate, typeof req.id], ["The tests pass.", "crew", "en-GB-Chirp3-HD-Puck", "high", 1.1, "string"]);
  c.say({ event: "queued", id: req.id, app: "crew", position: 0 });
  c.say({ event: "started", id: req.id, app: "crew" });
  t("speaking id tracked", r.client.state().speaking, req.id);
  c.say({ event: "first_audio", id: req.id, ms: 190 });
  c.say({ event: "done", id: req.id, app: "crew" });
  t("speak resolves done", await sk, { available: true, id: req.id, status: "done" });
  t("not speaking after done", r.client.state().speaking, null);
  t("events seen", ["queued", "started", "first_audio", "done"].every((e) => evs.includes(e)), true);
  const tutorReq = (r.client.speak("hi", { app: "tutor" }), await tick(), c.written.filter((w) => w.op === "speak").pop());
  t("app can be overridden", tutorReq.app, "tutor");
  const mine = r.client.speak("with my id", { id: "feed-42" }); await tick();
  t("a caller's id is used", c.written.filter((w) => w.op === "speak").pop().id, "feed-42");
  c.say({ event: "done", id: "feed-42" }); t("and comes back", (await mine).id, "feed-42");
  t("empty text is not sent", (await r.client.speak("   ")).status, "empty");
  // a stop settles the line; an error settles it with the code
  const s2 = r.client.speak("one"); await tick(); const id2 = c.written.filter((w) => w.op === "speak").pop().id;
  c.say({ event: "stopped", id: id2, reason: "stopped" });
  t("speak resolves stopped", (await s2).status, "stopped");
  const s3 = r.client.speak("two"); await tick(); const id3 = c.written.filter((w) => w.op === "speak").pop().id;
  c.say({ event: "error", id: id3, code: "auth", message: "gcloud isn't signed in" });
  const e3 = await s3; t("speak resolves error", [e3.status, e3.error.code], ["error", "auth"]);
  // stop, clear, focus
  await r.client.stop("crew"); await r.client.clear(); await r.client.focus("tutor");
  t("light ops", c.written.slice(-3), [{ op: "stop", app: "crew" }, { op: "clear" }, { op: "focus", app: "tutor" }]);

  // listening
  const ls = r.client.listenStart(); await tick();
  const lreq = c.written.filter((w) => w.op === "listen.start").pop();
  c.say({ event: "listening" });
  t("listenStart resolves", await ls, { available: true, listening: true });
  t("state listening", r.client.state().listening, true);
  const lp = r.client.listenStop(); await tick();
  const sreq = c.written.filter((w) => w.op === "listen.stop").pop();
  t("listen.stop has an id", typeof sreq.id, "string");
  c.say({ event: "heard", id: sreq.id, text: "Forge, run the tests", model: "chirp_3", ms: 1500 });
  const heard = await lp; t("listenStop resolves with the text", [heard.available, heard.text, heard.model], [true, "Forge, run the tests", "chirp_3"]);
  t("state not listening", r.client.state().listening, false);
  // a refused listen.start
  const lf = r.client.listenStart(); await tick();
  c.say({ event: "error", id: c.written.filter((w) => w.op === "listen.start").pop().id, code: "mic_denied", message: "Microphone access was refused." });
  const lfr = await lf; t("listenStart error", [lfr.listening, lfr.error.code], [false, "mic_denied"]);
  // a failed transcription
  const lg = r.client.listenStop(); await tick();
  c.say({ event: "error", id: c.written.filter((w) => w.op === "listen.stop").pop().id, code: "no_audio", message: "Nothing was recorded." });
  const lgr = await lg; t("listenStop error", [lgr.text, lgr.error.code], ["", "no_audio"]);
  // junk lines are ignored
  c.stdout.emit("data", "not json\n{\"event\":\"x\"}\n{\"nothing\":1}\n");
  t("still available after junk", r.client.state().available, true);
  // partial lines are joined
  const a1 = []; r.client.on("cleared", (d) => a1.push(d.count));
  c.stdout.emit("data", '{"event":"cleared",'); c.stdout.emit("data", '"count":3}\n');
  t("split chunk", a1, [3]);

  // the helper dies: restart with back-off, focus sent again
  const pend = r.client.speak("lost line"); await tick();
  c.exit(1);
  t("pending line settles as lost", (await pend).status, "lost");
  t("unavailable while restarting", [r.client.state().available, /restarting/.test(r.client.state().reason)], [false, true]);
  t("first restart waits 1 s", r.timers.delays().includes(1000), true);
  t("speak while down is a no-op", (await r.client.speak("x")).available, false);
  r.timers.fire(1000); await tick(); await tick();
  t("restarted", r.spawns.length, 2);
  const c2 = r.children[1]; c2.say({ event: "ready", provider: "google-chirp" }); await tick();
  t("available again", r.client.state().available, true);
  t("focus re-sent", c2.written.filter((w) => w.op === "focus"), [{ op: "focus", app: "tutor" }]);
  c2.exit(1); t("second restart waits 2 s", r.timers.delays().includes(2000), true);
  r.timers.fire(2000); await tick(); await tick();
  const c3 = r.children[2]; c3.exit(1); t("third restart waits 4 s", r.timers.delays().includes(4000), true);
  r.timers.fire(4000); await tick(); await tick();
  r.children[3].say({ event: "ready", provider: "google-chirp" }); await tick();
  r.timers.fire(60000); // alive for 60 s: the back-off resets
  r.children[3].exit(1); t("back-off reset after 60 s alive", r.timers.delays().filter((d) => d <= 30000).includes(1000), true);
  r.client.close();
  t("close stops restarting", r.timers.fire(1000), false);

  // start-up errors that a restart can't fix: stay text-only
  r = rig({ provider: "google-chirp" });
  started = r.client.start(); await tick();
  r.children[0].say({ event: "error", code: "no_venv", message: "Voice helper is not installed. Run voice/setup.sh." });
  s = await started; t("no_venv: text-only with the helper's words", [s.available, s.reason], [false, "Voice helper is not installed. Run voice/setup.sh."]);
  r.children[0].exit(2); await tick();
  t("no_venv: no restart", [r.spawns.length, r.timers.delays().includes(1000)], [1, false]);
  // helper says ready but its own config is provider none
  r = rig({ provider: "google-chirp" });
  started = r.client.start(); await tick(); r.children[0].say({ event: "ready", provider: "none" });
  s = await started; t("helper provider none", [s.available, /provider none/.test(s.reason)], [false, true]);
  // never ready
  r = rig({ provider: "google-chirp" });
  started = r.client.start(); await tick(); r.timers.fire(20000);
  s = await started; t("never ready", [s.available, /ready in time/.test(s.reason), r.children[0].killed], [false, true, true]);
  // exit before ready (a crash): reported, then retried
  r = rig({ provider: "google-chirp" });
  started = r.client.start(); await tick(); r.children[0].exit(3);
  s = await started; t("exit before ready", [s.available, /exit 3/.test(s.reason), r.timers.delays().includes(1000)], [false, true, true]);

  // against a real (fake) helper script: the same protocol over a real pipe
  const adapter = { fs: { exists: async () => true }, childProcess: { spawn: (cmd, args, o) => { const p = cp.spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...(o && o.env) } }); const w = p.stdin.write.bind(p.stdin); p.stdin.write = (s) => Promise.resolve(w(s)); const k = p.kill.bind(p); p.kill = () => Promise.resolve(k()); return p; } } };
  const real = V.createVoiceClient({ desktop: adapter, voice: { provider: "google-chirp", helper: path.join(__dirname, "fake-voice-helper.js"), config: "/none.json" }, launch: (h, cfg) => ({ cmd: process.execPath, args: [h, cfg] }) });
  const rs = await real.start();
  t("real pipe: ready", rs.available, true);
  const rsay = await real.speak("Hello there", { voice: "x" });
  t("real pipe: speak done", [rsay.status, rsay.id.startsWith("c")], ["done", true]);
  await real.listenStart(); const rh = await real.listenStop();
  t("real pipe: heard", rh.text, "forge, run the tests");
  const rst = await real.status(); t("real pipe: status", [rst.voices_ok, rst.stt_enabled], [true, true]);
  real.close();
  await new Promise((r) => setTimeout(r, 700));
  done("voiceclient");
})();
