#!/usr/bin/env node
// Runs every core/tests/*.test.js in its own process; exits non-zero if any fails. (The voice helper's tests are Python: see voice/README.md.)
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const dir = path.join(__dirname, "..", "core", "tests");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".test.js")).sort();
const failed = [];
for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(dir, f)], { stdio: "inherit" });
  const ok = r.status === 0;
  console.log(`${ok ? "PASS" : "FAIL"}  ${f}`);
  if (!ok) failed.push(f);
}
console.log(`\n${files.length - failed.length}/${files.length} suites passed`);
if (failed.length) { console.log("Failed: " + failed.join(", ")); process.exit(1); }
