// A stand-in for voice/helper that speaks the same newline-delimited JSON, with no audio, no network and no Google. Used by voiceclient.test.js.
// Argument 1 is the config path (ignored); env FAKE_PROVIDER sets the provider it reports.
const rl = require("readline").createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
out({ event: "ready", version: "fake", provider: process.env.FAKE_PROVIDER || "google-chirp", pid: process.pid });
let listening = false;
rl.on("line", (line) => {
  const r = JSON.parse(line);
  if (r.op === "speak") { out({ event: "queued", id: r.id, app: r.app, position: 0 }); setTimeout(() => { out({ event: "started", id: r.id, app: r.app }); out({ event: "first_audio", id: r.id, ms: 12 }); out({ event: "done", id: r.id, app: r.app }); }, 5); }
  else if (r.op === "listen.start") { listening = true; out({ event: "listening" }); }
  else if (r.op === "listen.stop") { listening = false; setTimeout(() => out({ event: "heard", id: r.id, text: "forge, run the tests", model: "fake" }), 5); }
  else if (r.op === "status") out({ event: "status", id: r.id, provider: "google-chirp", voices_ok: true, stt_enabled: true });
  else if (r.op === "focus") out({ event: "focus", app: r.app });
  else if (r.op === "quit") process.exit(0);
});
rl.on("close", () => process.exit(0));
