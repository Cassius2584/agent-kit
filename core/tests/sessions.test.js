// Tests for core/sessions.js (kept-sessions logic: past-sessions list, discard targets, recap). Run: node core/tests/sessions.test.js
const { load, tester } = require("./load");
const { t, done } = tester();
const P = load("sessions");
t("recap has no fixed name", /f\.from === "you" \? "[^"]+"/.test(require("fs").readFileSync(require("path").join(__dirname, "..", "sessions.js"), "utf8")), false);
const U1 = "0b6f3c8e-1d2a-4f5b-9c7d-112233445566", U2 = "aa6f3c8e-1d2a-4f5b-9c7d-112233445566";

// list bookkeeping
let L = [];
L = P.keepEntry(L, { id: "a", title: "A", kept: true, live: true });
L = P.keepEntry(L, { id: "b", title: "B", kept: true, live: true });
t("newest first", L.map((h) => h.id), ["b", "a"]);
t("only one live", L.map((h) => !!h.live), [true, false]);
L = P.keepEntry(L, { id: "a", live: true });
t("reopen moves to top, keeps fields", [L[0].id, L[0].title, L[0].kept], ["a", "A", true]);
t("reopen makes the other not live", L.find((h) => h.id === "b").live, false);
t("upsert keeps one row per id", L.length, 2);
let big = []; for (let i = 0; i < 40; i++) big = P.keepEntry(big, { id: "h" + i, kept: false });
t("plain history trimmed to max", big.length, 30);
t("trim drops the oldest", big[29].id, "h10");
let mix = []; for (let i = 0; i < 35; i++) mix = P.keepEntry(mix, { id: "k" + i, kept: true });
mix = P.keepEntry(mix, { id: "plain", kept: false });
t("kept sessions are never trimmed", mix.filter((h) => h.kept).length, 35);
t("a plain one makes no room over the cap", mix.some((h) => h.id === "plain"), false);
t("keepEntry tolerates junk", P.keepEntry([null, { title: "no id" }, { id: "x" }], null).map((h) => h.id), ["x"]);
t("dropEntry", P.dropEntry([{ id: "a" }, { id: "b" }], "a").map((h) => h.id), ["b"]);
t("dropEntry missing id is a no-op", P.dropEntry([{ id: "a" }], "z").length, 1);
t("keepHow defaults to save", [P.keepHow("discard"), P.keepHow("save"), P.keepHow(undefined), P.keepHow("x")], ["discard", "save", "save", "save"]);

// session ids and transcript files
t("sessionIds keeps only uuids, once", P.sessionIds([U1, U1, "", "../../etc", "*", U2.toUpperCase(), null]), [U1, U2.toUpperCase()]);
t("sidsOf gathers sid and sids", P.sidsOf({ Atlas: { sid: U1, sids: [U1, U2] }, Forge: { sid: "" }, Junk: null }), [U1, U2]);
t("sidsOf empty", P.sidsOf(undefined), []);
const R = "/Users/test/.claude/projects";
t("transcript paths: file and folder named by the id", P.transcriptPaths([U1], ["-Users-test-x"], R), [`${R}/-Users-test-x/${U1}.jsonl`, `${R}/-Users-test-x/${U1}`]);
t("transcript paths skip bad ids", P.transcriptPaths(["*", "../x", ""], ["d"], R), []);
t("transcript paths skip odd folder names", P.transcriptPaths([U1], ["..", ".", "a/b", ""], R), []);
t("transcript paths: every folder", P.transcriptPaths([U1, U2], ["a", "b"], R).length, 8);

// what a discard removes from the store
t("crew discard targets", P.discardTargets("crew", "202612081030-ab12"), { collections: ["missions/202612081030-ab12/feed", "missions/202612081030-ab12/tasks", "missions/202612081030-ab12/stage", "missions/202612081030-ab12/asks"], docs: ["kept/202612081030-ab12"] });
t("tutor discard targets", P.discardTargets("tutor", "202612081030-ab12"), { collections: ["sessions/202612081030-ab12/cards", "sessions/202612081030-ab12/chat"], docs: ["kept/202612081030-ab12"] });
t("discard refuses a bad id", P.discardTargets("crew", "../state"), { collections: [], docs: [] });
t("discard refuses an empty id", P.discardTargets("tutor", ""), { collections: [], docs: [] });
const IN = "/Users/test/crew-room/workspace/tutor/inbox";
t("media: assets and inbox copies", P.mediaIn([{ assetId: "x1", photoPath: IN + "/working-1.jpg" }, { items: [{ assetId: "x2" }, { text: "hi" }] }, { assetId: "x1" }], IN), { assets: ["x1", "x2"], files: [IN + "/working-1.jpg"] });
t("media: files outside the inbox stay", P.mediaIn([{ photoPath: "/Users/test/Notes/projects/a.jpg" }, { photoPath: IN + "/../../x.jpg" }, { photoPath: IN + "x.jpg" }], IN).files, []);
t("media: no inbox means no files", P.mediaIn([{ photoPath: IN + "/a.jpg" }], "").files, []);
const dl = P.discardLines("tutor", 3), dc = P.discardLines("crew", 1);
t("discard text names transcripts", /3 session ids \(only files named by those ids/.test(dl.goes.join(" ")), true);
t("discard text singular", /1 session id \(/.test(dc.goes.join(" ")), true);
t("discard text with no ids", /if any/.test(P.discardLines("crew", 0).goes.join(" ")), true);
t("tutor discard says notes stay", /notes are not touched/.test(dl.stays), true);
t("crew discard says project files stay", /projects .* not touched/.test(dc.stays), true);
t("discard text lists the list entry", dl.goes.includes("its entry in Past sessions"), true);

// resume failures
t("resume ok", P.resumeFailed({ resumed: true, gotInit: true, code: 1, ms: 100 }), false);
t("resume died early", P.resumeFailed({ resumed: true, gotInit: false, code: 1, ms: 2000 }), true);
t("resume error text", P.resumeFailed({ resumed: true, gotInit: false, code: 0, ms: 90000, err: "No conversation found with session ID: x" }), true);
t("no resume, no fallback", P.resumeFailed({ resumed: false, gotInit: false, code: 1, ms: 10 }), false);
t("late clean exit isn't a failure", P.resumeFailed({ resumed: true, gotInit: false, code: 0, ms: 90000 }), false);

// recap
const feed = [{ from: "you", text: "Fix the tests" }, { from: "Atlas", text: "On it.\nForge has it." }, { from: "tutor", text: "", filler: true }, { from: "system", text: "Reopened" }];
const rc = P.recapText(feed, { title: "Fix tests", brief: "Fix the failing tests" });
t("recap head", rc.startsWith("[System] This session was kept and has been reopened"), true);
t("recap lines", rc.split("\n").slice(-3), ["- You: Fix the tests", "- Atlas: On it. Forge has it.", "- Note: Reopened"]);
t("recap uses the profile's name", P.recapText(feed, { user: "Alex" }).includes("- Alex: Fix the tests"), true);
t("recap names the tutor", P.recapText([{ from: "tutor", text: "Hello" }]).endsWith("- Tutor: Hello"), true);
const long = Array.from({ length: 200 }, (_, i) => ({ from: "you", text: "message " + i + " " + "x".repeat(80) }));
const rl = P.recapText(long, {}, 2000);
t("recap keeps the latest within the cap", rl.includes("message 199") && !rl.includes("message 0 "), true);
t("recap stays near the cap", rl.length < 2400, true);
t("recap with nothing", P.recapText([], { title: "T" }).includes("Recap"), false);

done("sessions");
