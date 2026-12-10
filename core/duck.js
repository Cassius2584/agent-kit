/* quieten Spotify and Apple Music while a voice is speaking, then put the volume back.
   macOS has no per-app volume for other apps, so only these two (they take AppleScript) are covered. */
const duck = (() => {
  let ducked = false, saved = {}, timer = 0, chain = Promise.resolve();
  const enabled = () => { try { return localStorage.getItem("duckMusic") !== "off"; } catch { return true; } };
  const run = (app, script) => desktop.childProcess.exec(`pgrep -xq '${app}' && osascript -e '${script}'`, { timeout: 5000 });
  async function down() {
    if (ducked || !enabled()) return; ducked = true;
    for (const app of ["Spotify", "Music"]) {
      try {
        const r = await run(app, `tell application "${app}" to return sound volume`); const v = parseInt(r.stdout, 10);
        if (r.code !== 0 || !(v > 20)) continue;
        saved[app] = v; await run(app, `tell application "${app}" to set sound volume to ${Math.max(8, Math.round(v * 0.4))}`);
      } catch {}
    }
  }
  async function up() {
    if (!ducked) return; ducked = false; const s = saved; saved = {};
    for (const app of Object.keys(s)) { try { await run(app, `tell application "${app}" to set sound volume to ${s[app]}`); } catch {} }
  }
  return (speaking) => {
    clearTimeout(timer);
    if (speaking) { chain = chain.then(down); timer = setTimeout(() => { chain = chain.then(up); }, 120000); } else timer = setTimeout(() => { chain = chain.then(up); }, 1500);
  };
})();
