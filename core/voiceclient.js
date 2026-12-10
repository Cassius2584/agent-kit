// The voice client: starts the voice helper (voice/helper) with desktop.childProcess.spawn and talks to it in newline-delimited JSON. Pure enough to test in Node with a fake child process.
// createVoiceClient({ desktop, voice, app, home, log, launch, timers }) -> client. `voice` is the profile's voice section: { provider, helper, config }. Nothing here touches the DOM, the store or the network.
// Every method returns a promise. When voice is off (provider none, no helper, no desktop, or the helper can't start) each one resolves { available: false, reason } in plain words and does nothing else.
const VOICE_HELPER = "~/Library/Application Support/agent-kit/voice/helper";
const VOICE_CONFIG = "~/Library/Application Support/agent-kit/voice/config.json";
const VOICE_BACKOFF = { first: 1000, max: 30000, reset: 60000, ready: 20000 };
// the wait before restart number n (0 is the first): 1 s, 2 s, 4 s … capped at 30 s
function voiceBackoff(n) { return Math.min(VOICE_BACKOFF.max, VOICE_BACKOFF.first * Math.pow(2, Math.max(0, n | 0))); }
function voiceExpand(p, home) { return String(p || "").replace(/^~(?=\/|$)/, home || "~"); }
// the helper's own start-up errors that a restart can't fix
const VOICE_FATAL = /^(no_venv|config_missing|config_invalid)$/;

// Push-to-talk is a toggle (a global shortcut fires on press only): press starts, the next press stops. A press while the helper is still starting, or while it is turning speech into text, never double-starts.
// talkStep(state, event) -> { s: the new state, do: "start" | "stop" | null }. Events: press, started (listening began), failed, finished (the text came back), lost (the helper went away).
function talkStep(st, ev) {
  const s = st && st.phase ? st : { phase: "idle" };
  if (ev === "press") {
    if (s.phase === "idle") return { s: { phase: "starting" }, do: "start" };
    if (s.phase === "starting") return { s: { phase: "starting", stopAfter: true }, do: null };
    if (s.phase === "listening") return { s: { phase: "stopping" }, do: "stop" };
    return { s, do: null };
  }
  if (ev === "started") return s.phase !== "starting" ? { s, do: null } : s.stopAfter ? { s: { phase: "stopping" }, do: "stop" } : { s: { phase: "listening" }, do: null };
  if (ev === "failed" || ev === "finished" || ev === "lost") return { s: { phase: "idle" }, do: null };
  return { s, do: null };
}

function createVoiceClient(opts = {}) {
  const desktop = opts.desktop || null, v = opts.voice || {}, home = opts.home || "", appId = opts.app || "crew", log = opts.log || (() => {});
  const T = opts.timers || {}, setT = T.setTimeout || setTimeout, clearT = T.clearTimeout || clearTimeout, now = T.now || Date.now;
  const provider = String(v.provider || "none");
  const helperPath = voiceExpand(v.helper || VOICE_HELPER, home), configPath = voiceExpand(v.config || VOICE_CONFIG, home);
  const launch = opts.launch || ((h, c) => ({ cmd: "/bin/sh", args: [h, c] }));
  const listeners = new Map(), pending = new Map();
  let state = { available: false, reason: "Voice hasn't been started yet.", ready: false, listening: false, speaking: null, provider };
  let child = null, buf = "", seq = 0, tries = 0, focusApp = null, stopped = false, restartTimer = null, aliveTimer = null, readyTimer = null, startWaiters = [], gotReady = false;

  const emit = (ev, data) => { for (const fn of [...(listeners.get(ev) || []), ...(listeners.get("*") || [])]) { try { fn(data, ev); } catch (e) { log("voice listener: " + (e.message || e)); } } };
  const on = (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return () => listeners.get(ev)?.delete(fn); };
  const off = (reason) => ({ available: false, reason });
  const setOff = (reason, fatal) => {
    const was = state.available;
    state = { ...state, available: false, ready: false, listening: false, speaking: null, reason };
    if (was || fatal) emit("unavailable", { reason });
    for (const w of startWaiters.splice(0)) w(off(reason));
  };
  const settle = (id, value) => { const p = pending.get(id); if (!p) return false; pending.delete(id); clearT(p.timer); p.resolve(value); return true; };
  const failAll = (reason) => { for (const id of [...pending.keys()]) settle(id, pending.get(id).kind === "listen.stop" ? { available: true, text: "", error: { code: "lost", message: reason } } : { available: true, status: "lost", reason }); };

  function send(req) {
    if (!child || !state.ready) return false;
    try { Promise.resolve(child.stdin.write(JSON.stringify(req) + "\n")).catch((e) => log("voice: write failed: " + (e.message || e))); return true; }
    catch (e) { log("voice: write failed: " + (e.message || e)); return false; }
  }
  // a request whose answer is one event carrying its id (or, for listen.start, the next "listening" or an error)
  function ask(kind, fields, timeoutMs, onTimeout, wantId) {
    if (!state.available) return Promise.resolve(off(state.reason));
    const id = wantId && !pending.has(String(wantId)) ? String(wantId) : "c" + (++seq);
    return new Promise((resolve) => {
      const timer = setT(() => { if (pending.delete(id)) resolve(onTimeout()); }, timeoutMs);
      pending.set(id, { kind, resolve, timer });
      if (!send({ op: kind, id, ...fields })) { settle(id, off("The voice helper isn't running.")); }
    });
  }

  function onEvent(m) {
    const ev = m.event, id = m.id == null ? null : String(m.id);
    if (ev === "ready") {
      gotReady = true; clearT(readyTimer);
      if (m.provider === "none") { setOff("Voice is off: the helper's config says provider none, so this app stays text-only.", true); return; }
      state = { ...state, available: true, ready: true, reason: "", provider: m.provider || provider };
      clearT(aliveTimer); aliveTimer = setT(() => { tries = 0; }, VOICE_BACKOFF.reset);
      if (focusApp) send({ op: "focus", app: focusApp });
      for (const w of startWaiters.splice(0)) w({ available: true, reason: "" });
      emit("ready", m);
      status().then((s) => emit("status", s));
      return;
    }
    if (ev === "started") state = { ...state, speaking: id };
    if (ev === "done" || (ev === "stopped" && id)) { if (state.speaking === id) state = { ...state, speaking: null }; }
    if (ev === "listening") { state = { ...state, listening: true }; for (const [pid, p] of pending) if (p.kind === "listen.start") { settle(pid, { available: true, listening: true }); break; } }
    if (ev === "heard") { state = { ...state, listening: false }; if (!settle(id, { available: true, text: String(m.text || ""), model: m.model || null, ms: m.ms })) { /* nobody waiting (a stale request): still tell listeners */ } }
    if ((ev === "done" || ev === "stopped") && id && pending.get(id)?.kind === "speak") settle(id, { available: true, id, status: ev, ...(m.reason ? { reason: m.reason } : {}), ...(m.ms != null ? { ms: m.ms } : {}) });
    if (ev === "status" && id) settle(id, { available: true, ...m, event: undefined, id: undefined });
    if (ev === "error") {
      const p = id && pending.get(id), err = { code: m.code, message: m.message };
      if (!gotReady && VOICE_FATAL.test(String(m.code))) { stopped = true; setOff(String(m.message || "The voice helper couldn't start.")); }
      else if (p) {
        if (p.kind === "listen.start") { state = { ...state, listening: false }; settle(id, { available: true, listening: false, error: err }); }
        else if (p.kind === "listen.stop") { state = { ...state, listening: false }; settle(id, { available: true, text: "", error: err }); }
        else if (p.kind === "status") settle(id, { available: true, error: err });
        else settle(id, { available: true, id, status: "error", error: err });
      }
      if (id && state.speaking === id) state = { ...state, speaking: null };
    }
    emit(ev, m);
  }

  function feed(chunk) {
    buf += String(chunk);
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m && typeof m === "object" && typeof m.event === "string") { try { onEvent(m); } catch (e) { log("voice: " + (e.message || e)); } }
    }
  }

  function onExit(code, proc) {
    if (proc !== child) return;
    child = null; buf = ""; clearT(aliveTimer); clearT(readyTimer);
    failAll("The voice helper stopped.");
    if (stopped) { setOff(state.reason || "The voice helper has stopped."); return; }
    if (!gotReady) { setOff(`The voice helper stopped before it was ready (exit ${code}). Check docs/INSTALL.md.`); }
    else state = { ...state, ready: false, available: false, listening: false, speaking: null, reason: "The voice helper stopped; restarting." };
    const wait = voiceBackoff(tries++);
    emit("exit", { code, restartInMs: wait });
    log(`voice helper stopped (exit ${code}); restarting in ${Math.round(wait / 1000)} s`);
    restartTimer = setT(() => { restartTimer = null; spawnChild(); }, wait);
  }

  async function spawnChild() {
    if (stopped) return;
    if (typeof desktop?.fs?.exists === "function") {
      let there = true; try { there = await desktop.fs.exists(helperPath); } catch {}
      if (!there) { stopped = true; setOff(`The voice helper isn't installed (nothing at ${helperPath}). Run agent-kit/voice/setup.sh, or set the profile's voice.provider to "none".`, true); return; }
    }
    let proc;
    try { const l = launch(helperPath, configPath); proc = desktop.childProcess.spawn(l.cmd, l.args, {}); }
    catch (e) { stopped = true; setOff("The voice helper couldn't be started: " + (e.message || e)); return; }
    child = proc; buf = ""; gotReady = false;
    proc.stdout.on("data", (c) => { if (proc === child) feed(c); });
    proc.stderr?.on?.("data", (c) => { const t = String(c).trim(); if (t) log("voice helper: " + t.slice(0, 200)); });
    proc.on("error", (e) => { log("voice helper: " + (e.message || e)); });
    proc.on("exit", (code) => onExit(code, proc));
    clearT(readyTimer);
    readyTimer = setT(() => { if (!gotReady && proc === child) { stopped = true; setOff("The voice helper didn't say it was ready in time, so voice is off."); try { proc.kill(); } catch {} } }, VOICE_BACKOFF.ready);
  }

  // start() resolves { available, reason } once the helper says ready (or it's clear that it won't)
  function start() {
    if (state.available) return Promise.resolve({ available: true, reason: "" });
    if (provider === "none") { setOff("Voice is off: the profile's voice provider is none, so this app stays text-only. See docs/INSTALL.md to turn it on."); return Promise.resolve(off(state.reason)); }
    if (!desktop?.childProcess?.spawn) { setOff("This window can't start programs, so voice is off."); return Promise.resolve(off(state.reason)); }
    return new Promise((resolve) => { startWaiters.push(resolve); if (!child && !restartTimer) { stopped = false; spawnChild(); } });
  }

  const speak = (text, o = {}) => {
    const t = String(text == null ? "" : text).trim();
    if (!t) return Promise.resolve({ available: state.available, status: "empty", ...(state.available ? {} : { reason: state.reason }) });
    const fields = { text: t.slice(0, 4900), app: o.app || appId };
    if (o.voice) fields.voice = String(o.voice);
    if (o.rate != null) fields.rate = Math.min(2, Math.max(0.25, Number(o.rate) || 1));
    if (o.priority != null) fields.priority = o.priority;
    return ask("speak", fields, 10 * 60000, () => ({ available: true, status: "timeout" }), o.id);
  };
  const light = (op, fields) => { if (!state.available) return Promise.resolve(off(state.reason)); send({ op, ...fields }); return Promise.resolve({ available: true }); };
  const stop = (app) => light("stop", app ? { app } : {});
  const clear = (app) => light("clear", app ? { app } : {});
  const focus = (app) => { focusApp = app; return light("focus", { app }); };
  const listenStart = () => ask("listen.start", {}, 8000, () => ({ available: true, listening: false, error: { code: "timeout", message: "The helper didn't start listening." } }));
  const listenStop = () => ask("listen.stop", {}, 70000, () => ({ available: true, text: "", error: { code: "timeout", message: "The helper didn't send back what it heard." } }));
  function status() { return ask("status", {}, 20000, () => ({ available: true, error: { code: "timeout", message: "The helper didn't answer the status check." } })); }

  // quits the helper and stops restarting it
  function close() {
    stopped = true; clearT(restartTimer); clearT(aliveTimer); clearT(readyTimer); restartTimer = null;
    const c = child; child = null;
    failAll("Voice was shut down.");
    if (c) { try { Promise.resolve(c.stdin.write(JSON.stringify({ op: "quit" }) + "\n")).catch(() => {}); } catch {} setT(() => { try { Promise.resolve(c.kill()).catch(() => {}); } catch {} }, 500); }
    state = { ...state, available: false, ready: false, listening: false, speaking: null, reason: "Voice was shut down." };
  }

  return { start, speak, stop, clear, focus, listenStart, listenStop, status, on, close, state: () => ({ ...state }), config: () => ({ provider, helper: helperPath, config: configPath }) };
}
