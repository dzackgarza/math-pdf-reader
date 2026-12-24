import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../src/contract/config";
import { ExtractionManifestSchema } from "../src/contract/extraction";
import { SHIPPED_EXTRACTIONS_MANIFEST } from "./bucket";

const extractions = ExtractionManifestSchema.parse(
  JSON.parse(readFileSync(SHIPPED_EXTRACTIONS_MANIFEST, "utf8")),
);

test("the shipped manifest lists the shipped extraction plugins", () => {
  expect(extractions.plugins.map((plugin) => plugin.id)).toEqual([
    "arxiv-source",
    "mineru-flash",
    "mineru-precise",
    "mistral-ocr",
  ]);
});

test("every extraction command is on the PATH the server gives plugins and takes the PDF and its output", () => {
  const path = `${join(REPO_ROOT, ".venv/bin")}:${process.env.PATH}`;
  for (const plugin of extractions.plugins) {
    const [program, ...rest] = plugin.command;
    if (program === undefined) {
      throw new Error(`plugin ${plugin.id} names no command`);
    }
    const executable = Bun.which(program, { PATH: path });
    if (executable === null) {
      throw new Error(`${plugin.id} command ${program} is not available on the plugin PATH`);
    }
    expect(
      rest.some((argument) => argument.includes("$pdf")),
      plugin.id,
    ).toBe(true);
    expect(
      rest.some((argument) => argument.includes("$output")),
      plugin.id,
    ).toBe(true);
  }
});

test("generic PDF text commands are not accepted as structured providers", () => {
  expect(() =>
    ExtractionManifestSchema.parse({
      plugins: [
        {
          id: "text",
          name: "PDF text",
          source_kind: "document_structure",
          authoritative: true,
          command: ["pdftotext", "$pdf", "$output/extraction.md"],
          accepted_inputs: [
            {
              kind: "pdf",
              id: "pdf",
              label: "PDF",
              limits: [],
            },
          ],
        },
      ],
    }),
  ).toThrow(/generic PDF text commands/);
});
