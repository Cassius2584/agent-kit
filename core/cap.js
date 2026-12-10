async function cap(name) {
  for (let i = 0; i < 60 && !window.claude?.use; i++) await sleep(100);
  if (!window.claude?.use) return null;
  try { return await window.claude.use(name); } catch { return null; }
}
