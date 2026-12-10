/* ---------- kept sessions: the past-sessions list, what a discard removes, the recap for an agent that lost its memory ---------- */
const KEEP_MAX = 30;
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keepHow = (v) => (v === "discard" ? "discard" : "save");
// put one session at the top of the list. Only one is live at a time. Kept sessions are never dropped to make room; older plain history entries are.
function keepEntry(list, entry, max = KEEP_MAX) {
  const l = (Array.isArray(list) ? list : []).filter((h) => h && h.id);
  if (!entry?.id) return l;
  const merged = { ...(l.find((h) => h.id === entry.id) || {}), ...entry };
  let rest = l.filter((h) => h.id !== entry.id);
  if (merged.live) rest = rest.map((h) => (h.live ? { ...h, live: false } : h));
  let spare = max - [merged, ...rest].filter((h) => h.kept).length;
  return [merged, ...rest].filter((h) => h.kept || spare-- > 0);
}
function dropEntry(list, id) { return (Array.isArray(list) ? list : []).filter((h) => h && h.id && h.id !== id); }
// only well-formed Claude Code session ids, once each
const sessionIds = (sids) => [...new Set((Array.isArray(sids) ? sids : []).map((s) => String(s || "").trim()).filter((s) => SID_RE.test(s)))];
// every session id a kept session's agents ever had (a resume can start a new one)
function sidsOf(agentsInfo) { const out = []; for (const a of Object.values(agentsInfo || {})) { if (a?.sid) out.push(a.sid); if (Array.isArray(a?.sids)) out.push(...a.sids); } return sessionIds(out); }
// the transcript files Claude Code keeps for those ids: <id>.jsonl and a folder named <id>, in any project folder under ~/.claude/projects
function transcriptPaths(sids, dirs, root) {
  const ids = sessionIds(sids), out = [];
  for (const d of dirs || []) { if (!d || /[\/\\]/.test(d) || d === "." || d === "..") continue; for (const id of ids) out.push(`${root}/${d}/${id}.jsonl`, `${root}/${d}/${id}`); }
  return out;
}
// the store paths a discard deletes: every doc in these collections, then these docs
function discardTargets(app, id) {
  if (!/^[\w-]{4,64}$/.test(String(id || ""))) return { collections: [], docs: [] };
  const base = app === "tutor" ? "sessions" : "missions", cols = app === "tutor" ? ["cards", "chat"] : ["feed", "tasks", "stage", "asks"];
  return { collections: cols.map((c) => `${base}/${id}/${c}`), docs: [`kept/${id}`] };
}
// uploaded images, and the app's own inbox copies, that a session's docs point to
function mediaIn(docs, inbox) {
  const assets = new Set(), files = new Set(), root = inbox ? String(inbox).replace(/\/$/, "") + "/" : null;
  const take = (o) => {
    if (!o || typeof o !== "object") return;
    if (typeof o.assetId === "string" && o.assetId) assets.add(o.assetId);
    if (root && typeof o.photoPath === "string" && o.photoPath.startsWith(root) && !o.photoPath.includes("..")) files.add(o.photoPath);
  };
  for (const d of docs || []) { take(d); for (const it of Array.isArray(d?.items) ? d.items : []) take(it); }
  return { assets: [...assets], files: [...files] };
}
// the words of the discard confirmation: what goes, and what stays
function discardLines(app, nSids) {
  const tutor = app === "tutor";
  return {
    goes: [
      tutor ? "its board, chat, plan and quiz score" : "its stage, plan, tasks, feed, notes and questions",
      "its entry in Past sessions",
      "photos and screenshots shared in it",
      nSids ? `the Claude Code transcripts saved under its agents' ${nSids} session id${nSids === 1 ? "" : "s"} (only files named by those ids, in ~/.claude/projects)` : "the Claude Code transcripts of its agents, if any (only files named by their session ids, in ~/.claude/projects)",
    ],
    stays: tutor ? "Your notes are not touched, including a session note already saved there." : "Files the crew created or changed in your projects or in the mission folder are not touched, and nor are saved mission logs.",
  };
}
// an agent brought back with --resume that died before saying hello: its saved conversation couldn't be loaded
function resumeFailed({ resumed, gotInit, code, ms, err }) {
  if (!resumed || gotInit) return false;
  return /no conversation found|session.*not found|could not (find|resume)/i.test(String(err || "")) || (code !== 0 && (ms || 0) < 60000);
}
// what an agent that starts fresh in a reopened session is told: the brief and the latest messages, oldest first
function recapText(items, info = {}, max = 5000) {
  const lines = [];
  for (const f of items || []) {
    const t = String(f?.text || "").replace(/\s+/g, " ").trim(); if (!t || f.filler) continue;
    const who = f.from === "you" ? (info.user || "You") : f.from === "system" ? "Note" : String(f.from || "?").replace(/^./, (c) => c.toUpperCase());
    lines.push(`- ${who}: ${t.slice(0, 400)}`);
  }
  let body = "";
  for (let i = lines.length - 1; i >= 0; i--) { if (body.length + lines[i].length + 1 > max) break; body = lines[i] + "\n" + body; }
  const head = `[System] This session was kept and has been reopened, but your earlier conversation couldn't be restored, so you are starting fresh.${info.title ? ` Session: ${info.title}.` : ""}${info.brief ? ` Brief: ${String(info.brief).slice(0, 600)}` : ""}`;
  return body ? `${head}\nRecap of the latest messages (oldest first):\n${body.trimEnd()}` : head;
}
