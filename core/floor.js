// The floor: two apps share workspace/floor/ so their voices take turns. The app defines FLOOR_ME and FLOOR_OTHER ("crew" / "tutor") before this block and provides desktop, WS, db and log.
const FLOOR_FRESH = 15000;
let floorMine = null, floorMineAt = 0, floorHeld = false, floorHeldAt = 0;
function floorPost(speaking) {
  if (speaking === floorMine && (!speaking || Date.now() - floorMineAt < 4000)) return;
  floorMine = speaking; floorMineAt = Date.now();
  desktop.fs.writeFile(`${WS}/floor/${FLOOR_ME}.json`, JSON.stringify({ speaking, at: floorMineAt }), "utf8").catch((e) => { floorMine = null; log("floor file: " + e.message); });
}
function floorWatch() {
  desktop.fs.mkdir(`${WS}/floor`, { recursive: true }).catch(() => {});
  setInterval(async () => {
    let o = null; try { o = JSON.parse(await desktop.fs.readFile(`${WS}/floor/${FLOOR_OTHER}.json`, "utf8")); } catch {}
    const held = !!(o?.speaking && Date.now() - (o.at || 0) < FLOOR_FRESH);
    if (held === floorHeld && (!held || Date.now() - floorHeldAt < 4000)) return;
    floorHeld = held; floorHeldAt = Date.now();
    db.doc("state/hold").set({ held, by: FLOOR_OTHER, at: floorHeldAt }).catch(() => {});
  }, 300);
}
