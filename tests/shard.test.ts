import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CASES = ["first", "second", "third", "fourth", "fifth"];

function casesOf(shard: string | undefined): string[] {
  const directory = mkdtempSync(join(tmpdir(), "pdf-bucket-shard-"));
  const file = join(directory, "sharded.test.ts");
  const { QC_TEST_SHARD: _, ...env } = process.env;
  cpSync(join(import.meta.dir, "shard.ts"), join(directory, "shard.ts"));
  writeFileSync(
    file,
    `import { test } from "./shard";\n${CASES.map((name) => `test("${name}", () => console.log("ran ${name}"));`).join("\n")}\n`,
  );
  const run = Bun.spawnSync([process.execPath, "test", file], {
    cwd: directory,
    env: shard === undefined ? env : { ...env, QC_TEST_SHARD: shard },
  });
  rmSync(directory, { recursive: true });
  expect(run.exitCode).toBe(0);
  return [...run.stdout.toString().matchAll(/^ran (\w+)$/gm)].map(([, name]) => name ?? "");
}

test("the shards of a file run each of its cases once, and a run without a shard runs them all", () => {
  expect(casesOf(undefined)).toEqual(CASES);
  expect(casesOf("1/2")).toEqual(["first", "third", "fifth"]);
  expect(casesOf("2/2")).toEqual(["second", "fourth"]);
});
