import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProvenanceSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";

const longNotes = join(import.meta.dir, "fixtures/long-notes.pdf");

export type PageLines = { page: number; first_line: number; last_line: number };

export function extraction(
  root: string,
  markdown: string,
  sourceKind: "document_structure" | "arxiv_latex" = "document_structure",
  pages?: PageLines[],
) {
  const artifactDirectory = join(root, "long-notes", "long-notes.extraction");
  mkdirSync(artifactDirectory, { recursive: true });
  writeFileSync(
    join(artifactDirectory, "metadata.json"),
    JSON.stringify({ sourceKind, authoritative: true }),
  );
  writeFileSync(join(root, "long-notes", "long-notes.md"), markdown);
  if (pages !== undefined) {
    writeFileSync(join(artifactDirectory, "pages.json"), JSON.stringify(pages));
  }
  if (sourceKind === "arxiv_latex") {
    writeFileSync(join(artifactDirectory, "source.tex"), "\\section{Notes}\n");
    writeFileSync(join(artifactDirectory, "source.eprint"), "arXiv source archive\n");
  }
}

export async function storedBucket(
  binary: string,
  root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-")),
  aiPort?: number,
  extractionsManifest = EXTRACTIONS_MANIFEST,
  env?: Record<string, string>,
  config = loadAppConfig(CONFIG_PATH),
) {
  config.ai.binary = binary;
  if (aiPort !== undefined) {
    config.ai.port = aiPort;
  }
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest,
    env,
    config,
  });
  const form = new FormData();
  form.set(
    "pdf",
    new File([readFileSync(longNotes)], "long-notes.pdf", {
      type: "application/pdf",
    }),
  );
  form.set("pdf_url", "https://www.math.example.edu/~author/long-notes.pdf");
  form.set("title_hint", "Long Notes");
  expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
  return app;
}

export function fixtureExtractionManifest(): string {
  const directory = mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-"));
  const manifest = join(directory, "extractions.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      plugins: [
        {
          id: "markdown",
          name: "Markdown extraction fixture",
          source_kind: "document_structure",
          authoritative: true,
          command: [
            join(import.meta.dir, "fixtures/plugins/extractor.sh"),
            "markdown",
            "$pdf",
            "$output",
          ],
          accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
        },
      ],
    }),
  );
  return manifest;
}

export const editionOf = async (app: Awaited<ReturnType<typeof storedBucket>>) => {
  const response = await app.request("/pdf/long-notes.pdf");
  expect(response.status).toBe(200);
  const header = response.headers.get("X-Pdf-Edition");
  if (header === null) {
    throw new Error("the PDF response has no edition");
  }
  return ProvenanceSchema.parse(JSON.parse(Buffer.from(header, "base64url").toString("utf8")));
};

export const readPage = async (
  app: Awaited<ReturnType<typeof storedBucket>>,
  page: number,
  edition?: Awaited<ReturnType<typeof editionOf>>,
) => {
  const displayed = edition ?? (await editionOf(app));
  return app.request("/api/items/long-notes/reading", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      page,
      pages: 200,
      zoom: "automatic",
      edition: displayed,
    }),
  });
};
