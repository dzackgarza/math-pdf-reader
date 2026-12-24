import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import {
  ExtractionOutcomeSchema,
  ExtractionPluginsResponseSchema,
} from "../src/contract/extraction";
import { ApiErrorSchema } from "../src/contract/library";
import {
  bucketWithExtractors,
  closedPortUrl,
  SHIPPED_EXTRACTIONS_MANIFEST,
  serveBucket,
  sha256,
} from "./bucket";
import { documentsIn } from "./store";

const config = loadAppConfig(CONFIG_PATH);

test("the shipped extraction plugins are listed with their accepted inputs", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-plugins-"));
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: SHIPPED_EXTRACTIONS_MANIFEST,
  });

  const response = await app.request(`/api/plugins/extractions`);

  expect(response.status).toBe(200);
  const { plugins } = ExtractionPluginsResponseSchema.parse(
    await response.json(),
  );
  expect(plugins.map((plugin) => plugin.id)).toEqual([
    "arxiv-source",
    "mineru-flash",
    "mineru-precise",
    "mistral-ocr",
  ]);
  expect(plugins[1]?.accepted_inputs).toEqual([
    {
      kind: "pdf",
      id: "pdf",
      label: "PDF up to 20 pages and 10 MB",
      limits: [
        { kind: "max_pages", value: 20 },
        { kind: "max_bytes", value: 10000000 },
      ],
    },
  ]);
});

test("a successful run answers with the placed artifacts and their hashes", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
  ]);

  const response = await app.request(`/api/items/lattices/extractions/record`, {
    method: "POST",
  });

  expect(response.status).toBe(200);
  const outcome = ExtractionOutcomeSchema.parse(await response.json());
  expect(documentsIn(root)).toEqual(["lattices"]);
  const markdown = readFileSync(join(root, "lattices", "lattices.md"));
  const pdf = readFileSync(join(root, "lattices", "lattices.pdf"));
  expect(outcome).toEqual({
    status: "succeeded",
    key: "lattices",
    plugin_id: "record",
    source_kind: "document_structure",
    authoritative: true,
    markdown: {
      path: "lattices.md",
      sha256: sha256(markdown),
      size: markdown.length,
    },
    artifacts: [
      {
        path: "lattices.extraction/source.pdf",
        sha256: sha256(pdf),
        size: pdf.length,
      },
    ],
  });
});

test("a failing plugin answers 502 with its stderr and a rejected PDF answers 422, placing nothing", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "fail", maxPages: 20 },
    { mode: "markdown", maxPages: 5 },
  ]);

  const failed = await app.request(`/api/items/lattices/extractions/fail`, {
    method: "POST",
  });
  expect(failed.status).toBe(502);
  expect(ExtractionOutcomeSchema.parse(await failed.json())).toEqual({
    status: "failed",
    key: "lattices",
    plugin_id: "fail",
    exit_code: 3,
    stderr: "provider quota exhausted for this token\n",
  });

  const rejected = await app.request(
    `/api/items/lattices/extractions/markdown`,
    {
      method: "POST",
    },
  );
  expect(rejected.status).toBe(422);
  expect(ExtractionOutcomeSchema.parse(await rejected.json())).toEqual({
    status: "rejected",
    key: "lattices",
    plugin_id: "markdown",
    violations: [{ limit: { kind: "max_pages", value: 5 }, observed: 10 }],
  });

  expect(documentsIn(root)).toEqual(["lattices"]);
});

test("a plugin restricted to arXiv is rejected before its command runs for another source", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "record", maxPages: 20, source: "arxiv" },
  ]);

  const response = await app.request(`/api/items/lattices/extractions/record`, {
    method: "POST",
  });

  expect(response.status).toBe(422);
  expect(ExtractionOutcomeSchema.parse(await response.json())).toEqual({
    status: "rejected",
    key: "lattices",
    plugin_id: "record",
    violations: [
      {
        limit: { kind: "source", value: "arxiv" },
        observed: "https://www.math.example.edu/~author/lattices.pdf",
      },
    ],
  });
  expect(documentsIn(root)).toEqual(["lattices"]);
});

test("a plugin past its time limit is killed with its children and answers 504 timed_out, placing nothing", async () => {
  const { root, app } = await bucketWithExtractors(
    [{ mode: "hang", maxPages: 20 }],
    {
      ...config,
      plugins: { ...config.plugins, extraction_timeout_seconds: 1 },
    },
  );
  const started = performance.now();

  const response = await app.request(`/api/items/lattices/extractions/hang`, {
    method: "POST",
  });
  const answeredAfter = performance.now() - started;

  expect(response.status).toBe(504);
  expect(ExtractionOutcomeSchema.parse(await response.json())).toEqual({
    status: "timed_out",
    key: "lattices",
    plugin_id: "hang",
    seconds: 1,
  });
  expect(answeredAfter).toBeLessThan(3000);
  await Bun.sleep(3500 - answeredAfter);
  expect(documentsIn(root)).toEqual(["lattices"]);
}, 15_000);

test("unknown items and unknown plugins are not found", async () => {
  const { app } = await bucketWithExtractors([
    { mode: "markdown", maxPages: 20 },
  ]);

  const missingItem = await app.request(
    `/api/items/missing/extractions/markdown`,
    {
      method: "POST",
    },
  );
  const missingPlugin = await app.request(
    `/api/items/lattices/extractions/mistral`,
    {
      method: "POST",
    },
  );

  expect([missingItem.status, missingPlugin.status]).toEqual([404, 404]);
  const kinds = await Promise.all(
    [missingItem, missingPlugin].map(
      async (response) =>
        ApiErrorSchema.parse(await response.json()).error.kind,
    ),
  );
  expect(kinds).toEqual(["unknown_item", "unknown_plugin"]);
});

test("a run gets the stored PDF and an empty output directory staged in the root, removed after", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
  ]);

  await app.request(`/api/items/lattices/extractions/record`, {
    method: "POST",
  });

  const [mode, pdf, output] = readFileSync(
    join(root, "lattices", "lattices.md"),
    "utf8",
  )
    .trim()
    .split("\n");
  if (output === undefined) {
    throw new Error("the plugin recorded no output directory");
  }
  expect([mode, pdf]).toEqual([
    "record",
    join(root, "lattices", "lattices.pdf"),
  ]);
  expect(dirname(dirname(output))).toBe(root);
  expect(basename(dirname(output))).toStartWith(".extracting-");
  expect(existsSync(dirname(output))).toBe(false);
});

test("a plugin that exits 0 without writing extraction.md answers 502 plugin_contract_broken", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "misnamed", maxPages: 20 },
  ]);

  const response = await app.request(
    `/api/items/lattices/extractions/misnamed`,
    {
      method: "POST",
    },
  );

  expect(response.status).toBe(502);
  expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe(
    "plugin_contract_broken",
  );
  expect(documentsIn(root)).toEqual(["lattices"]);
});

test("a stored extraction is a paper-directory file, not an extraction endpoint", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "markdown", maxPages: 20 },
  ]);
  expect((await app.request("/api/ai/text/lattices")).status).toBe(404);

  const run = await app.request("/api/items/lattices/extractions/markdown", {
    method: "POST",
  });
  expect(run.status).toBe(200);

  expect((await app.request("/api/ai/text/lattices")).status).toBe(404);
  expect(readFileSync(join(root, "lattices", "lattices.md"), "utf8")).toBe(
    "# Extracted by the markdown mode\n",
  );
  await app.stop();
});
