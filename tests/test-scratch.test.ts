import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { REPO_ROOT } from "../src/contract/config";

test("a test run leaves nothing in the temporary directory it was given", () => {
  const given = mkdtempSync(join(tmpdir(), "pdf-bucket-given-tmp-"));
  const run = Bun.spawnSync(
    [
      "bun",
      "test",
      "tests/extraction.test.ts",
      "--test-name-pattern",
      "arXiv source matching recognizes supported arXiv URL forms only",
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, TMPDIR: given },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  expect(readdirSync(given)).toEqual([]);
}, 300_000);

test("a test run leaves another run's temporary directory alone", () => {
  const given = mkdtempSync(join(tmpdir(), "pdf-bucket-given-tmp-"));
  const otherRun = mkdtempSync(join(given, "pdf-bucket-test-run-99999999-"));
  writeFileSync(join(otherRun, "paper.txt"), "keep this run's data");

  const run = Bun.spawnSync(
    [
      "bun",
      "test",
      "tests/extraction.test.ts",
      "--test-name-pattern",
      "arXiv source matching recognizes supported arXiv URL forms only",
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, TMPDIR: given },
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  expect(run.exitCode, run.stderr.toString()).toBe(0);
  expect(readdirSync(given)).toEqual([basename(otherRun)]);
  expect(readdirSync(otherRun)).toEqual(["paper.txt"]);
}, 60_000);
