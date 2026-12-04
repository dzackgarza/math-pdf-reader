import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const systemTmp = tmpdir();
const run = mkdtempSync(join(systemTmp, `pdf-bucket-test-run-${process.pid}-`));
process.env.TMPDIR = run;
export const SCREENSHOT_ROOT = systemTmp;
export const SCRATCH_DATA_HOME = mkdtempSync(join(run, "data-"));
process.env.XDG_DATA_HOME = SCRATCH_DATA_HOME;
process.env.XDG_CACHE_HOME = mkdtempSync(join(run, "cache-"));

afterAll(() => {
  rmSync(run, { recursive: true, force: true });
});
