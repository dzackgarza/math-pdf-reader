import { expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { STORE_COMMAND } from "../src/contract/config";
import { ReadOutcomeListSchema, ReadSchema, StoreFailureSchema } from "../src/contract/store";
import { requireTestRuntime } from "./bucket";

const FIXTURES = join(import.meta.dir, "fixtures");
const STORED = join(FIXTURES, "stored-by-cli");
const SCAN = join(FIXTURES, "image-only.pdf");
const PROVENANCE = {
  pdf_url: "https://example.org/notes.pdf",
  captured_at: "2026-09-25T10:00:00.123Z",
  original_sha256: "0".repeat(64),
  title_hint: "Notes",
};

function pdfbucket(args: string[]): { exitCode: number; stdout: string } {
  requireTestRuntime("python");
  const run = Bun.spawnSync([...STORE_COMMAND, ...args], { stdin: "ignore" });
  return { exitCode: run.exitCode, stdout: run.stdout.toString() };
}

function embedProvenance(output: string, provenance: typeof PROVENANCE) {
  return pdfbucket([
    "embed-provenance",
    `--pdf-url=${provenance.pdf_url}`,
    `--captured-at=${provenance.captured_at}`,
    `--original-sha256=${provenance.original_sha256}`,
    `--title-hint=${provenance.title_hint}`,
    "--",
    SCAN,
    output,
  ]);
}

function expectInvalidMetadata(run: { exitCode: number; stdout: string }, output: string): void {
  expect(run.exitCode).toBe(3);
  expect(StoreFailureSchema.parse(JSON.parse(run.stdout)).kind).toBe("invalid_metadata");
  expect(existsSync(output)).toBe(false);
}

test("a capture time that the wire schema refuses is not embedded", () => {
  const output = join(mkdtempSync(join(tmpdir(), "wire-")), "basic-offset.pdf");

  const run = embedProvenance(output, { ...PROVENANCE, captured_at: "2026-09-25T10:00:00+0000" });

  expectInvalidMetadata(run, output);
});

test("a lineage URL that the wire schema refuses is not embedded", () => {
  const output = join(mkdtempSync(join(tmpdir(), "wire-")), "ftp-lineage.pdf");

  const run = pdfbucket([
    "embed-lineage",
    "--original-key=captured",
    `--original-provenance=${JSON.stringify(PROVENANCE)}`,
    "--preferred-key=preferred",
    "--discovered-source-url=ftp://example.org/source.pdf",
    "--promoted-at=2026-09-26T08:30:00Z",
    "--",
    join(STORED, "canonical.pdf"),
    output,
  ]);

  expectInvalidMetadata(run, output);
});

test("a stored PDF whose embedded values the wire schema refuses is reported beside the readable ones", async () => {
  const names = ["canonical", "basic-offset", "colon-offset", "ftp-lineage", "https-lineage"];

  const run = pdfbucket(["read", "--", ...names.map((name) => join(STORED, `${name}.pdf`))]);

  const outcomes = ReadOutcomeListSchema.parse(JSON.parse(run.stdout));
  expect(outcomes.map((outcome) => outcome.status)).toEqual([
    "read",
    "unreadable",
    "read",
    "unreadable",
    "read",
  ]);
  expect(outcomes.flatMap((outcome) => (outcome.status === "read" ? [outcome] : []))).toEqual(
    z.array(ReadSchema).parse(await Bun.file(join(STORED, "records.json")).json()),
  );
});
