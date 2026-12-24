import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  directoriesOf,
  LINEAGE_AT,
  library,
  operationToken,
  pdfOf,
  removeHomes,
  serve,
  unfinishedReplacement,
} from "./store";

setDefaultTimeout(30_000);
afterAll(removeHomes);

test.each(["before", "after"])(
  "the import settles a source replacement that the JSON version left %s its exchange",
  async (moment) => {
    const { home, old, replacement, sourceUrl, hide } = await unfinishedReplacement();
    const exchanged = moment === "after";
    hide(
      `.replacement-${operationToken("problem-set")}`,
      "problem-set.pdf",
      exchanged ? old : replacement,
    );
    if (exchanged) {
      writeFileSync(pdfOf(home.root, "problem-set"), replacement);
    }

    const app = await serve(home);

    const { items } = await library(app);
    expect(items.map((item) => [item.id, item.tags, item.provenance.pdf_url])).toEqual([
      ["problem-set", ["E8"], exchanged ? sourceUrl : "https://example.org/problem-set.pdf"],
    ]);
    expect(items[0]?.sourceLineage?.promotedAt).toBe(exchanged ? LINEAGE_AT : undefined);
    expect(readFileSync(pdfOf(home.root, "problem-set"))).toEqual(exchanged ? replacement : old);
    expect(directoriesOf(home.root)).toEqual(["legacy-records", "problem-set"]);
  },
);

test.each([
  ["key", "# Previous\n"],
  ["restored", "# Current\n"],
])(
  "the import settles an extraction whose rollback directory has the file %s",
  async (marker, expected) => {
    const { home, hide } = await unfinishedReplacement();
    const markdown = join(home.root, "problem-set", "problem-set.md");
    writeFileSync(markdown, "# Current\n");
    writeFileSync(join(home.root, "problem-set", "my-notes.txt"), "independent paper data");
    hide(".extraction-rollback", marker, "problem-set");
    if (marker === "key") {
      hide(".extraction-rollback", "markdown", "# Previous\n");
      hide(".extraction-rollback", "no-artifacts", "");
    }

    const app = await serve(home);

    expect((await library(app)).items.map((item) => item.id)).toEqual(["problem-set"]);
    expect(readFileSync(markdown, "utf8")).toBe(expected);
    expect(readFileSync(join(home.root, "problem-set", "my-notes.txt"), "utf8")).toBe(
      "independent paper data",
    );
    expect(directoriesOf(home.root)).toEqual(["legacy-records", "problem-set"]);
  },
);
