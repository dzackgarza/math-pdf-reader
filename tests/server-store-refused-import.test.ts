import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { failedStart, serveBucket } from "./bucket";
import {
  bytesIn,
  FILING,
  filedPaper,
  LEGACY_FILES,
  legacyHome,
  NO_FILING,
  onRecords,
  readOrganization,
  recordsFile,
  removeHomes,
  serve,
} from "./store";

setDefaultTimeout(30_000);
afterAll(removeHomes);

test.each([
  ["organization.json", "{not json"],
  ["reading-sessions.json", '{"version":1,"sessions":[{}]}'],
  ["removed.json", '{"version":1,"keys":[3]}'],
])(
  "a start stops at an invalid %s and changes nothing until it is corrected",
  async (name, text) => {
    const home = await legacyHome();
    const file = join(home.root, name);
    const correct = readFileSync(file, "utf8");
    writeFileSync(file, text);
    const before = bytesIn(home.root);

    const printed = await failedStart(home);

    expect(printed).toStartWith(`pdf-bucket: legacy records: ${file}: `);
    expect(printed.trimEnd().split("\n")).toHaveLength(1);
    expect(bytesIn(home.root)).toEqual(before);
    expect(readdirSync(home.root).sort()).toEqual([...LEGACY_FILES, "problem-set"].sort());

    writeFileSync(file, correct);
    await serve(home);
    expect(readOrganization(home.root)).toEqual(FILING);
  },
);

test("a JSON record file that differs from the imported one stops the start and stays", async () => {
  const home = await legacyHome();
  await (await serveBucket(home)).stop();
  const file = join(home.root, "organization.json");
  writeFileSync(file, JSON.stringify(NO_FILING));

  expect(await failedStart(home)).toBe(
    `pdf-bucket: legacy records: ${file}: differs from the imported file; move it away to start\n`,
  );
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify(NO_FILING));
  expect(readOrganization(home.root)).toEqual(FILING);
});

test("a database of a later schema version stops the start and does not change", async () => {
  const { home, app } = await filedPaper();
  await app.stop();
  onRecords(home.root, (records) => {
    records.run("PRAGMA user_version = 2");
    records.run("PRAGMA wal_checkpoint(TRUNCATE)");
  });
  const file = recordsFile(home.root);
  const before = readFileSync(file);

  expect(await failedStart(home)).toBe(
    `pdf-bucket: ${file}: schema version 2 is later than version 1 of this program\n`,
  );
  expect(readFileSync(file)).toEqual(before);
});
