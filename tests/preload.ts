import { afterAll } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const systemTmp = tmpdir();
const runPrefix = "pdf-bucket-test-run-";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

for (const entry of readdirSync(systemTmp)) {
  if (!entry.startsWith(runPrefix)) continue;
  const pid = Number(entry.slice(runPrefix.length).split("-")[0]);
  if (!alive(pid)) rmSync(join(systemTmp, entry), { recursive: true, force: true });
}

const run = mkdtempSync(join(systemTmp, `${runPrefix}${process.pid}-`));
process.env.TMPDIR = run;
export const SCREENSHOT_ROOT = systemTmp;
export const SCRATCH_DATA_HOME = mkdtempSync(join(run, "data-"));
process.env.XDG_DATA_HOME = SCRATCH_DATA_HOME;
process.env.XDG_CACHE_HOME = mkdtempSync(join(run, "cache-"));

afterAll(() => {
  rmSync(run, { recursive: true, force: true });
});
