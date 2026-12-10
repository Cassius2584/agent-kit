// Tests for core/sleep.js and core/cap.js. Run: node core/tests/host.test.js
const { load, tester } = require("./load");
const { t, done } = tester();
(async () => {
  const { sleep, reduced } = load("sleep", { matchMedia: (q) => ({ matches: /reduce/.test(q) }) });
  const t0 = Date.now(); await sleep(30);
  t("sleep waits", Date.now() - t0 >= 25, true);
  t("reduced motion flag", reduced, true);

  const win = { claude: { use: async (n) => ({ n }) } };
  const { cap } = load("cap", { window: win, sleep });
  t("cap returns the capability", await cap("fs"), { n: "fs" });
  const bad = { claude: { use: async () => { throw new Error("no"); } } };
  t("a throwing host gives null", await load("cap", { window: bad, sleep }).cap("fs"), null);
  const late = { claude: null };
  setTimeout(() => { late.claude = { use: async () => 7 }; }, 150);
  t("cap waits for the host to appear", await load("cap", { window: late, sleep }).cap("x"), 7);
  done("host");
})();
