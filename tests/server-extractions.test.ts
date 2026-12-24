import { expect, test } from "bun:test";
import { fakeAssistant } from "./assistant-fixture";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  type AppConfig,
  CONFIG_PATH,
  loadAppConfig,
  REPO_ROOT,
} from "../src/contract/config";
import { CaptureResponseSchema } from "../src/contract/capture";
import {
  ExtractionManifestSchema,
  ExtractionOutcomeSchema,
  ExtractionPluginsResponseSchema,
} from "../src/contract/extraction";
import { ApiErrorSchema, ArxivSearchResponseSchema, LibraryPayloadSchema } from "../src/contract/library";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket, SHIPPED_EXTRACTIONS_MANIFEST } from "./bucket";
import { captureBytes, documentsIn } from "./store";
import { SCRATCH_DATA_HOME } from "./preload";

const config = loadAppConfig(CONFIG_PATH);
const fixture = join(import.meta.dir, "fixtures/ten-page-notes.pdf");
const extractor = join(import.meta.dir, "fixtures/plugins/extractor.sh");

test("capture and promotion publish the current paper's extraction automatically", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-enrichment-"));
  const archive = gzipSync(Buffer.from("\\documentclass{article}\\begin{document}Versioned source.\\end{document}"));
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/query") {
        return new Response('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2301.01235v1</id><title>Promotion Notes</title><author><name>An Author</name></author></entry></feed>');
      }
      if (path === "/pdf/2301.01235v1") return new Response(Bun.file(join(import.meta.dir, "fixtures/problem-set.pdf")));
      if (["/e-print/2301.01234v1", "/e-print/2301.01235v1"].includes(path)) return new Response(new Uint8Array(archive));
      return new Response("missing", { status: 404 });
    },
  });
  const origin = publisher.url.origin;
  const manifest = join(mkdtempSync(join(tmpdir(), "automatic-providers-")), "extractions.json");
  const pdf = { kind: "pdf", id: "pdf", label: "PDF" };
  writeFileSync(manifest, JSON.stringify({ plugins: [
    { id: "source", name: "arXiv source", source_kind: "arxiv_latex", authoritative: true, command: ["pdfbucket-arxiv-source", "$pdf", "$output", origin], accepted_inputs: [{ ...pdf, limits: [{ kind: "source", value: "arxiv" }] }] },
    { id: "structure", name: "Structured document", source_kind: "document_structure", authoritative: true, command: ["sh", extractor, "markdown", "$pdf", "$output"], accepted_inputs: [{ ...pdf, limits: [] }] },
  ] }));
  const app = await serveBucket({ root, zoteroUrl: closedPortUrl(), extractionsManifest: manifest, config: {
    ...config, plugins: { ...config.plugins, send_extraction_chain: ["source", "structure"] },
    arxiv: { api_url: origin + "/api/query", abs_url: origin + "/abs/", pdf_url: origin + "/pdf/", e_print_url: origin + "/e-print/", request_interval_seconds: 0 },
  } });
  try {
    for (const [key, file, url] of [
      ["source", fixture, "https://arxiv.org/pdf/2301.01234v1"],
      ["ordinary", join(import.meta.dir, "fixtures/lecture-notes.pdf"), origin + "/notes.pdf"],
    ]) {
      const form = new FormData();
      form.set("pdf", new File([readFileSync(file)], key + ".pdf", { type: "application/pdf" }));
      form.set("title_hint", "Promotion Notes");
      form.set("pdf_url", url);
      expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
    }
    const waitForFile = async (path: string) => {
      const deadline = Date.now() + 8000;
      while (!existsSync(path) && Date.now() < deadline) await Bun.sleep(50);
      expect(existsSync(path), path).toBe(true);
    };
    const checkSource = async (key: string) => {
      const dir = join(root, key, key + ".extraction");
      await waitForFile(join(dir, "source.eprint"));
      expect(readFileSync(join(dir, "source.eprint"))).toEqual(archive);
      expect(readFileSync(join(dir, "source/main.tex"), "utf8")).toContain("Versioned source.");
      expect(existsSync(join(root, key, key + ".md"))).toBe(false);
    };
    await checkSource("source");
    const markdown = join(root, "ordinary", "ordinary.md");
    await waitForFile(markdown);
    expect(readFileSync(markdown, "utf8")).toContain("Extracted by the markdown mode");
    const search = await app.request("/api/items/ordinary/arxiv", { method: "POST" });
    const { matches } = ArxivSearchResponseSchema.parse(await search.json());
    const promoted = await app.request("/api/items/ordinary/arxiv/promote", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(matches[0]),
    });
    expect(promoted.status, await promoted.clone().text()).toBe(200);
    await checkSource("ordinary");
  } finally {
    await app.stop();
    publisher.stop(true);
  }
}, 40_000);

test("capture uses OCR only when arXiv source is absent", async () => {
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.endsWith("2301.01234v1")) {
        return new Response("upstream unavailable", { status: 503 });
      }
      return new Response("%PDF-1.4 source unavailable");
    },
  });
  const root = mkdtempSync(join(tmpdir(), "pdf-source-selection-"));
  const manifestPath = join(mkdtempSync(join(tmpdir(), "pdf-source-manifest-")), "extractions.json");
  const pdf = { kind: "pdf", id: "pdf", label: "PDF", limits: [] };
  writeFileSync(manifestPath, JSON.stringify({ plugins: [
    { id: "source", name: "arXiv source", source_kind: "arxiv_latex", authoritative: true, command: ["pdfbucket-arxiv-source", "$pdf", "$output", publisher.url.origin], accepted_inputs: [{ ...pdf, limits: [{ kind: "source", value: "arxiv" }] }] },
    { id: "ocr", name: "OCR", source_kind: "document_structure", authoritative: true, command: ["sh", extractor, "markdown", "$pdf", "$output"], accepted_inputs: [pdf] },
  ] }));
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
    config: { ...config, plugins: { ...config.plugins, send_extraction_chain: ["source", "ocr"] } },
  });
  try {
    for (const [key, version, file] of [
      ["upstream", "2301.01234v1", fixture],
      ["pdf-only", "2301.01235v1", join(import.meta.dir, "fixtures/lecture-notes.pdf")],
    ] as const) {
      const form = new FormData();
      form.set("pdf", new File([readFileSync(file)], `${key}.pdf`, { type: "application/pdf" }));
      form.set("pdf_url", `https://arxiv.org/pdf/${version}`);
      form.set("title_hint", "Source selection fixture");
      const response = await app.request("/capture-bytes", { method: "POST", body: form });
      expect(response.status).toBe(200);
      expect(CaptureResponseSchema.parse(await response.json())).toMatchObject({ key, existing: false });
    }
    const deadline = Date.now() + 8000;
    let upstream = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json()).items.find((item) => item.id === "upstream");
    while (!upstream?.enrichmentFailure && Date.now() < deadline) {
      await Bun.sleep(50);
      upstream = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json()).items.find((item) => item.id === "upstream");
    }
    expect(upstream?.enrichmentFailure).toContain("503");
    expect(upstream?.extraction.status).toBe("none");
    expect(existsSync(join(root, "upstream", "upstream.md"))).toBe(false);
    const markdown = join(root, "pdf-only", "pdf-only.md");
    const secondDeadline = Date.now() + 8000;
    while (!existsSync(markdown) && Date.now() < secondDeadline) await Bun.sleep(50);
    const papers = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json()).items;
    if (!existsSync(markdown)) {
      throw new Error(JSON.stringify(papers.find((item) => item.id === "pdf-only")));
    }
    expect(readFileSync(markdown, "utf8")).toContain("Extracted by the markdown mode");
  } finally {
    await app.stop();
    publisher.stop(true);
  }
}, 30_000);

test("a malformed arXiv source is a visible failure that starts no OCR and keeps the last complete source", async () => {
  const complete = gzipSync(Buffer.from("\\documentclass{article}\\begin{document}Complete source.\\end{document}"));
  const webPage = gzipSync(Buffer.from("<html><body>Try again later.</body></html>"));
  let published = webPage;
  const publisher = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(new Uint8Array(published)) });
  const root = mkdtempSync(join(tmpdir(), "pdf-malformed-source-"));
  const manifestPath = join(mkdtempSync(join(tmpdir(), "pdf-malformed-manifest-")), "extractions.json");
  const pdf = { kind: "pdf", id: "pdf", label: "PDF", limits: [] };
  writeFileSync(manifestPath, JSON.stringify({ plugins: [
    { id: "source", name: "arXiv source", source_kind: "arxiv_latex", authoritative: true, command: ["pdfbucket-arxiv-source", "$pdf", "$output", publisher.url.origin], accepted_inputs: [{ ...pdf, limits: [{ kind: "source", value: "arxiv" }] }] },
    { id: "ocr", name: "OCR", source_kind: "document_structure", authoritative: true, command: ["sh", extractor, "markdown", "$pdf", "$output"], accepted_inputs: [pdf] },
  ] }));
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
    config: { ...config, plugins: { ...config.plugins, send_extraction_chain: ["source", "ocr"] } },
  });
  const paper = async () => {
    const { items } = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json());
    const found = items.find((item) => item.id === "paper");
    if (found === undefined) throw new Error("the library lists no captured paper");
    return found;
  };
  const extract = () => app.request("/api/items/paper/extractions/source", { method: "POST" });
  try {
    const form = new FormData();
    form.set("pdf", new File([readFileSync(fixture)], "paper.pdf", { type: "application/pdf" }));
    form.set("pdf_url", "https://arxiv.org/pdf/2301.01234v1");
    form.set("title_hint", "Malformed source fixture");
    expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
    const deadline = Date.now() + 8000;
    while (!(await paper()).enrichmentFailure && Date.now() < deadline) await Bun.sleep(50);
    const refused = await paper();
    expect(refused.extraction.status).toBe("none");
    expect(refused.enrichmentFailure).toContain("arXiv");
    expect(readdirSync(join(root, "paper")).sort()).toEqual([".enrichment-error", "paper.pdf"]);

    published = complete;
    expect((await extract()).status).toBe(200);
    published = webPage;
    expect((await extract()).status).toBe(502);
    expect(readFileSync(join(root, "paper", "paper.extraction/source.eprint"))).toEqual(complete);
    expect(readFileSync(join(root, "paper", "paper.extraction/source/main.tex"), "utf8")).toContain("Complete source.");
    expect(existsSync(join(root, "paper", "paper.md"))).toBe(false);
    const served = await app.request("/pdf/paper.pdf");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(readFileSync(join(root, "paper", "paper.pdf"))));
  } finally {
    await app.stop();
    publisher.stop(true);
  }
}, 30_000);

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function bucketWithExtractors(
  plugins: { mode: string; maxPages: number; source?: "arxiv" }[],
  appConfig: AppConfig = config,
) {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-extract-"));
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-")),
    "extractions.json",
  );
  const manifest = {
    plugins: plugins.map(({ mode, maxPages, source }) => ({
      id: mode,
      name: `Fixture extractor (${mode})`,
      source_kind: "document_structure",
      authoritative: true,
      command: ["sh", extractor, mode, "$pdf", "$output"],
      accepted_inputs: [
        {
          kind: "pdf",
          id: "pdf",
          label: "PDF",
          limits: [
            { kind: "max_pages", value: maxPages },
            ...(source === undefined
              ? []
              : [{ kind: "source", value: source }]),
          ],
        },
      ],
    })),
  };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
    config: appConfig,
  });
  const form = new FormData();
  form.set(
    "pdf",
    new File([readFileSync(fixture)], "lattices.pdf", {
      type: "application/pdf",
    }),
  );
  form.set("pdf_url", "https://www.math.example.edu/~author/lattices.pdf");
  form.set("title_hint", "Ten Lectures on Integral Lattices");
  const captured = await app.request("/capture-bytes", {
    method: "POST",
    body: form,
  });
  expect(captured.status).toBe(200);
  return { root, app, manifestPath };
}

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

test.each([
  "https://www.math.example.edu/~author/lattices.pdf",
  "https://arxiv.org/pdf/2301.01234v1",
])("a capture from %s through the default test harness starts no shipped provider", async (pdfUrl) => {
  const programs = mkdtempSync(join(tmpdir(), "pdf-bucket-programs-"));
  writeFileSync(join(programs, "bunx"), "#!/bin/sh\necho started without a network >&2\nexit 1\n", { mode: 0o755 });
  const app = await serveBucket({
    root: mkdtempSync(join(tmpdir(), "pdf-bucket-harness-")),
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    env: { PATH: `${programs}:${process.env.PATH}`, HTTPS_PROXY: closedPortUrl() },
  });
  try {
    const form = new FormData();
    form.set("pdf", new File([readFileSync(fixture)], "lattices.pdf", { type: "application/pdf" }));
    form.set("pdf_url", pdfUrl);
    form.set("title_hint", "Ten Lectures on Integral Lattices");
    expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
    const paper = async () =>
      LibraryPayloadSchema.parse(await (await app.request("/api/library")).json()).items.find((item) => item.id === "lattices");
    const deadline = Date.now() + 15_000;
    while ((await paper())?.enrichmentFailure === undefined && Date.now() < deadline) {
      await Bun.sleep(50);
    }
    expect((await paper())?.enrichmentFailure).toBe("No configured extraction provider accepts this paper.");
  } finally {
    await app.stop();
  }
}, 30_000);

test("a failed capture extraction leaves its provider error on the readable paper", async () => {
  const assistant = fakeAssistant();
  const { app } = await bucketWithExtractors([{ mode: "fail", maxPages: 20 }], {
    ...config,
    ai: { ...config.ai, binary: "true", port: assistant.port },
    plugins: { ...config.plugins, send_extraction_chain: ["fail"] },
  });
  try {
    const item = async () => {
      const library = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json());
      return library.items.find((paper) => paper.id === "lattices");
    };
    let paper = await item();
    const deadline = Date.now() + 8000;
    while (!paper?.enrichmentFailure && Date.now() < deadline) {
      await Bun.sleep(50);
      paper = await item();
    }
    expect(paper?.enrichmentFailure).toContain("provider quota exhausted");
    expect(paper?.extraction.status).toBe("none");
    expect((await app.request("/read/lattices")).status).toBe(200);
    const session = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "lattices" }),
    });
    expect(session.status, await session.clone().text()).toBe(200);
    expect(assistant.locations.ses_fake).toEndWith("/lattices");
  } finally {
    await app.stop();
    assistant.stop();
  }
});

test("a plugin that a capture starts has no provider key", async () => {
  const { root, app } = await bucketWithExtractors([{ mode: "provider-keys", maxPages: 20 }], {
    ...config,
    plugins: { ...config.plugins, send_extraction_chain: ["provider-keys"] },
  });
  try {
    const markdown = join(root, "lattices", "lattices.md");
    const deadline = Date.now() + 8000;
    while (!existsSync(markdown) && Date.now() < deadline) {
      await Bun.sleep(50);
    }
    expect(readFileSync(markdown, "utf8")).toBe(
      "MISTRAL_API_KEY: unset\nMINERU_API_KEY: unset\nMINERU_API_TOKEN: unset\nGEMINI_API_KEY: unset\n",
    );
  } finally {
    await app.stop();
  }
});

test("a plugin that a capture starts has none of the provider keys of the test process", () => {
  const key = "key-of-the-test-process";
  const run = Bun.spawnSync([
    "bun",
    "test",
    "tests/server-extractions.test.ts",
    "--test-name-pattern",
    "a plugin that a capture starts has no provider key$",
  ], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      MISTRAL_API_KEY: key,
      MINERU_API_KEY: key,
      MINERU_API_TOKEN: key,
      GEMINI_API_KEY: key,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const report = run.stderr.toString();
  expect(run.exitCode, report).toBe(0);
  expect(report).toContain(" 1 pass\n");
}, 30_000);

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

const EXTRACTED = "# Extracted by the markdown mode\n";
const workingDirectories = (root: string) =>
  readdirSync(root).filter((name) => name.startsWith("."));

function trashed(root: string, name: string): string {
  const trash = join(SCRATCH_DATA_HOME, "Trash");
  const matches = readdirSync(join(trash, "info")).filter((info) => {
    const line = readFileSync(join(trash, "info", info), "utf8")
      .split("\n")
      .find((entry) => entry.startsWith("Path="));
    const path = decodeURI(line?.slice("Path=".length) ?? "");
    return path.startsWith(`${root}/`) && basename(path) === name;
  });
  if (matches.length !== 1) {
    throw new Error(`${matches.length} trash entries named ${name} came from ${root}`);
  }
  return join(trash, "files", matches[0]!.slice(0, -".trashinfo".length));
}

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

test("publication failure preserves the complete extraction after restart", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
    { mode: "read-only-output", maxPages: 20 },
  ]);
  const extract = (mode: string) => app.request(`/api/items/lattices/extractions/${mode}`, { method: "POST" });
  expect((await extract("record")).status).toBe(200);
  const document = join(root, "lattices");
  const markdown = join(document, "lattices.md");
  const previous = readFileSync(markdown, "utf8");
  expect((await extract("read-only-output")).status).toBe(500);
  await app.stop();
  const restarted = await serveBucket({ root, zoteroUrl: closedPortUrl(), extractionsManifest: EXTRACTIONS_MANIFEST });
  try {
    expect(readFileSync(markdown, "utf8")).toBe(previous);
    expect(readFileSync(join(document, "lattices.extraction", "source.pdf"))).toEqual(readFileSync(join(document, "lattices.pdf")));
    expect(readdirSync(root).filter((name) => name.startsWith(".extracting-"))).toEqual([]);
  } finally {
    await restarted.stop();
  }
});

test.each(["PUBLISH", "RECORDED"] as const)("an extraction publication killed at %s leaves one complete extraction", async (phase) => {
  const { app, root, manifestPath } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
    { mode: "markdown", maxPages: 20 },
  ]);
  const record = await app.request("/api/items/lattices/extractions/record", { method: "POST" });
  expect(record.status).toBe(200);
  const document = join(root, "lattices");
  const markdown = join(document, "lattices.md");
  const original = readFileSync(markdown, "utf8");
  writeFileSync(join(document, "my-notes.txt"), "independent paper data");
  await app.stop();
  const options = { root, zoteroUrl: closedPortUrl(), extractionsManifest: manifestPath };
  const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-publication-")), "gate");
  const publishing = await serveBucket({ ...options, env: { [`PDF_BUCKET_TEST_EXTRACTION_${phase}`]: gate } });
  const request = publishing.request("/api/items/lattices/extractions/markdown", { method: "POST" })
    .catch(() => undefined);
  try {
    const deadline = performance.now() + 15000;
    while (!existsSync(`${gate}.ready`) && performance.now() < deadline) await Bun.sleep(20);
    expect(existsSync(`${gate}.ready`)).toBe(true);
    expect(readFileSync(markdown, "utf8")).toBe(phase === "PUBLISH" ? original : EXTRACTED);
    expect(readdirSync(join(document, "lattices.extraction"))).toEqual(["metadata.json"]);
  } finally {
    await publishing.stop();
    await request;
  }
  const restarted = await serveBucket(options);
  try {
    if (phase === "PUBLISH") {
      expect(readFileSync(markdown, "utf8")).toBe(original);
      expect(readFileSync(join(document, "lattices.extraction", "source.pdf"))).toEqual(
        readFileSync(join(document, "lattices.pdf")),
      );
    } else {
      expect(readFileSync(markdown, "utf8")).toBe(EXTRACTED);
      expect(readdirSync(join(document, "lattices.extraction"))).toEqual(["metadata.json"]);
    }
    expect(readFileSync(join(document, "my-notes.txt"), "utf8")).toBe("independent paper data");
    expect(workingDirectories(root)).toEqual([]);
  } finally {
    await restarted.stop();
  }
}, 30000);

test.each(["keep", "delete", "replace"] as const)("a replaced extraction that cannot go to the trash, followed by %s before restart", async (action) => {
  const { app, root, manifestPath } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
    { mode: "markdown", maxPages: 20 },
  ]);
  if (action !== "replace") {
    expect((await app.request("/api/items/lattices/extractions/record", { method: "POST" })).status).toBe(200);
  }
  const document = join(root, "lattices");
  const markdown = join(document, "lattices.md");
  const artifact = join(document, "lattices.extraction", "source.pdf");
  await app.stop();

  const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-retire-gate-")), "publication");
  const options = { root, indexExport: app.indexExport, zoteroUrl: closedPortUrl(), extractionsManifest: manifestPath };
  const publishing = await serveBucket({ ...options, env: { PDF_BUCKET_TEST_EXTRACTION_PUBLISH: gate } });
  const originalMode = statSync(root).mode & 0o777;
  const request = publishing.request("/api/items/lattices/extractions/markdown", { method: "POST" });
  try {
    const deadline = performance.now() + 15000;
    while (!existsSync(`${gate}.ready`) && performance.now() < deadline) await Bun.sleep(20);
    expect(existsSync(`${gate}.ready`)).toBe(true);
    chmodSync(root, 0o500);
    writeFileSync(`${gate}.release`, "go");
    expect((await request).status).toBe(200);
    expect(readFileSync(markdown, "utf8")).toBe(EXTRACTED);
    expect(readdirSync(dirname(artifact))).toEqual(["metadata.json"]);
    chmodSync(root, originalMode);
    if (action !== "keep") {
      expect((await publishing.request("/api/items/lattices", { method: "DELETE" })).status).toBe(200);
    }
    if (action === "replace") {
      const form = new FormData();
      const replacement = readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf"));
      form.set("pdf", new File([replacement], "lattices.pdf", { type: "application/pdf" }));
      form.set("pdf_url", "https://example.org/replacement.pdf");
      form.set("title_hint", "Replacement");
      const capture = await publishing.request("/capture-bytes", { method: "POST", body: form });
      expect(capture.status).toBe(200);
      expect((await capture.json()).key).toBe("lattices");
      writeFileSync(markdown, "# Replacement");
      mkdirSync(dirname(artifact));
      writeFileSync(artifact, replacement);
    }
  } finally {
    chmodSync(root, originalMode);
    await publishing.stop();
  }

  const restarted = await serveBucket(options);
  try {
    const response = await restarted.request("/api/library");
    expect(response.status).toBe(200);
    const library = LibraryPayloadSchema.parse(await response.json());
    expect(library.items.map(item => item.id)).toEqual(action === "delete" ? [] : ["lattices"]);
    expect(workingDirectories(root)).toEqual([]);
    if (action === "keep") {
      expect(readFileSync(markdown, "utf8")).toBe(EXTRACTED);
      expect(readdirSync(dirname(artifact))).toEqual(["metadata.json"]);
    } else if (action === "replace") {
      expect(readFileSync(markdown, "utf8")).toBe("# Replacement");
      expect(readFileSync(artifact)).toEqual(readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf")));
    }
  } finally {
    await restarted.stop();
  }
}, 30000);

test("a later run moves the whole previous extraction to the trash; a failed run keeps it", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "record", maxPages: 20 },
    { mode: "markdown", maxPages: 20 },
    { mode: "fail", maxPages: 20 },
  ]);
  await app.request(`/api/items/lattices/extractions/record`, {
    method: "POST",
  });
  const recorded = readFileSync(join(root, "lattices", "lattices.md"), "utf8");

  const later = await app.request(`/api/items/lattices/extractions/markdown`, {
    method: "POST",
  });

  expect(later.status).toBe(200);
  expect(documentsIn(root)).toEqual(["lattices"]);
  expect(readFileSync(join(root, "lattices", "lattices.md"), "utf8")).toBe(
    "# Extracted by the markdown mode\n",
  );
  expect(
    readFileSync(trashed(root, "lattices.md"), "utf8"),
  ).toBe(recorded);
  expect(
    sha256(
      readFileSync(
        join(
          trashed(root, "lattices.extraction"),
          "source.pdf",
        ),
      ),
    ),
  ).toBe(sha256(readFileSync(join(root, "lattices", "lattices.pdf"))));

  const failed = await app.request(`/api/items/lattices/extractions/fail`, {
    method: "POST",
  });
  expect(failed.status).toBe(502);
  expect(readFileSync(join(root, "lattices", "lattices.md"), "utf8")).toBe(
    "# Extracted by the markdown mode\n",
  );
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

test("an extraction finishing after key reuse cannot publish into the replacement paper", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-stale-extraction-"));
  const manifestPath = join(mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-")), "extractions.json");
  writeFileSync(manifestPath, JSON.stringify({ plugins: [{
    id: "await-recapture",
    name: "Wait for recapture",
    source_kind: "document_structure",
    authoritative: true,
    command: ["sh", join(import.meta.dir, "fixtures/plugins/await-recapture.sh"), "$pdf", "$output"],
    accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [{ kind: "max_pages", value: 20 }] }],
  }] }));
  const app = await serveBucket({ root, zoteroUrl: closedPortUrl(), extractionsManifest: manifestPath });

  async function capture(path: string) {
    const form = new FormData();
    form.set("pdf", new File([readFileSync(path)], "lattices.pdf", { type: "application/pdf" }));
    form.set("pdf_url", `https://example.org/${basename(path)}`);
    form.set("title_hint", "Test paper");
    const response = await app.request("/capture-bytes", { method: "POST", body: form });
    expect(response.status).toBe(200);
    expect((await response.json()).key).toBe("lattices");
  }

  await capture(fixture);
  const running = app.request("/api/items/lattices/extractions/await-recapture", { method: "POST" });
  const deadline = Date.now() + 5000;
  while (!existsSync(join(root, "extraction-started")) && Date.now() < deadline)
    await Bun.sleep(25);
  expect(existsSync(join(root, "extraction-started"))).toBe(true);

  const removed = await app.request("/api/items/lattices", { method: "DELETE" });
  expect(removed.status).toBe(200);
  const replacement = join(import.meta.dir, "fixtures/lecture-notes.pdf");
  await capture(replacement);
  const replacementPdf = join(root, "lattices", "lattices.pdf");
  const storedReplacement = readFileSync(replacementPdf);
  writeFileSync(join(root, "extraction-release"), "release");

  const late = await running;
  expect(late.status).toBe(409);
  expect(ApiErrorSchema.parse(await late.json()).error.kind).toBe("store_failed");
  expect(readFileSync(replacementPdf)).toEqual(storedReplacement);
  expect(existsSync(join(root, "lattices", "lattices.md"))).toBe(false);
  await app.stop();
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

test("the server stores the arXiv provider's source archive as authoritative", async () => {
  const source = gzipSync(
    Buffer.from(
      "\\documentclass{article}\\begin{document}Source fixture.\\end{document}",
    ),
  );
  let published: Buffer | null = null;
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return new URL(request.url).pathname === "/e-print/2301.01234"
        ? published === null
          ? new Response("not found", { status: 404 })
          : new Response(new Uint8Array(published))
        : new Response("not found", { status: 404 });
    },
  });
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-source-extract-"));
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-source-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: [
        {
          id: "arxiv-source",
          name: "arXiv LaTeX source",
          source_kind: "arxiv_latex",
          authoritative: true,
          command: [
            "pdfbucket-arxiv-source",
            "$pdf",
            "$output",
            publisher.url.origin,
          ],
          accepted_inputs: [
            {
              kind: "pdf",
              id: "pdf",
              label: "arXiv PDF",
              limits: [{ kind: "source", value: "arxiv" }],
            },
          ],
        },
      ],
    }),
  );
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
  });
  try {
    const form = new FormData();
    form.set(
      "pdf",
      new File([readFileSync(fixture)], "source.pdf", {
        type: "application/pdf",
      }),
    );
    form.set("pdf_url", "https://arxiv.org/pdf/2301.01234");
    form.set("title_hint", "Source fixture");
    expect(
      (await app.request("/capture-bytes", { method: "POST", body: form }))
        .status,
    ).toBe(200);
    for (const invalid of [
      null,
      Buffer.from("%PDF-1.4 no source"),
      Buffer.from("malformed archive"),
    ]) {
      published = invalid;
      const failed = await app.request(
        "/api/items/source/extractions/arxiv-source",
        { method: "POST" },
      );
      expect(failed.status).toBe(502);
      expect(documentsIn(root)).toEqual(["source"]);
      expect((await app.request("/api/ai/text/source")).status).toBe(404);
      expect(existsSync(join(root, "source", "source.md"))).toBe(false);
    }
    published = source;
    const response = await app.request(
      "/api/items/source/extractions/arxiv-source",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    const outcome = ExtractionOutcomeSchema.parse(await response.json());
    expect(outcome).toMatchObject({
      status: "succeeded",
      source_kind: "arxiv_latex",
      authoritative: true,
    });
    published = Buffer.from("%PDF-1.4 source unavailable");
    const incomplete = await app.request("/api/items/source/extractions/arxiv-source", { method: "POST" });
    expect(incomplete.status).toBe(502);
    expect(await incomplete.text()).toContain("only a PDF");
    expect(existsSync(join(root, "source", "source.md"))).toBe(false);
    expect(
      readFileSync(join(root, "source", "source.extraction/source.eprint")),
    ).toEqual(source);
    expect(
      readFileSync(
        join(root, "source", "source.extraction/source/main.tex"),
        "utf8",
      ),
    ).toContain("Source fixture.");
    expect((await app.request("/api/ai/text/source")).status).toBe(404);
    const library = await (await app.request("/api/library")).json();
    expect(library.items[0].extraction).toMatchObject({
      status: "extracted",
      sourceKind: "arxiv_latex",
      authoritative: true,
    });
  } finally {
    await app.stop();
    publisher.stop(true);
  }
}, 30_000);

test("an arXiv provider without source artifacts cannot create an authoritative result", async () => {
  const { root, app } = await bucketWithExtractors([
    { mode: "markdown", maxPages: 20 },
  ]);
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-contract-")),
    "extractions.json",
  );
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: [
        {
          id: "markdown",
          name: "Missing source",
          source_kind: "arxiv_latex",
          authoritative: true,
          command: ["sh", extractor, "markdown", "$pdf", "$output"],
          accepted_inputs: [
            { kind: "pdf", id: "pdf", label: "PDF", limits: [] },
          ],
        },
      ],
    }),
  );
  const checked = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
  });
  try {
    const response = await checked.request(
      "/api/items/lattices/extractions/markdown",
      { method: "POST" },
    );
    expect(response.status).toBe(502);
    expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe(
      "plugin_contract_broken",
    );
    expect(documentsIn(root)).toEqual(["lattices"]);
  } finally {
    await checked.stop();
    await app.stop();
  }
}, 30_000);

test("the server runs the Mistral OCR provider against a local OCR service", async () => {
  const calls: string[] = [];
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      calls.push(`${request.method} ${path}`);
      if (request.headers.get("authorization") !== "Bearer fixture-key") {
        return Response.json({ error: "bad credentials" }, { status: 401 });
      }
      if (request.method === "POST" && path === "/v1/files") {
        const body = await request.arrayBuffer();
        return Response.json({
          id: "file-1",
          object: "file",
          bytes: body.byteLength,
          created_at: 0,
          filename: "fixture.pdf",
          purpose: "ocr",
          sample_type: "pretrain",
          source: "upload",
        });
      }
      if (request.method === "GET" && path === "/v1/files/file-1/url") {
        return Response.json({
          url: new URL("/signed/file-1", request.url).href,
        });
      }
      if (request.method === "POST" && path === "/v1/ocr") {
        return Response.json({
          model: "mistral-ocr-latest",
          pages: Array.from({ length: 10 }, (_, index) => ({
            index,
            markdown: `# OCR page ${index + 1}\n\nStructured mathematics.`,
            images: [],
            dimensions: null,
          })),
          usage_info: { pages_processed: 10 },
        });
      }
      if (request.method === "DELETE" && path === "/v1/files/file-1") {
        return Response.json({ id: "file-1", object: "file", deleted: true });
      }
      return Response.json(
        { error: `unexpected ${request.method} ${path}` },
        { status: 404 },
      );
    },
  });
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ocr-"));
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-ocr-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: [
        {
          id: "mistral-ocr",
          name: "Mistral OCR",
          source_kind: "ocr",
          authoritative: true,
          command: [
            "pdfbucket-mistral-ocr",
            "$pdf",
            "$output",
            service.url.origin,
          ],
          accepted_inputs: [
            { kind: "pdf", id: "pdf", label: "PDF", limits: [] },
          ],
        },
      ],
    }),
  );
  await captureBytes(root, {
    bytes: readFileSync(fixture),
    filename: "ocr.pdf",
    pdfUrl: "https://example.org/ocr.pdf",
    titleHint: "OCR fixture",
  });
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
    env: { MISTRAL_API_KEY: "fixture-key" },
  });
  try {
    const response = await app.request(
      "/api/items/ocr/extractions/mistral-ocr",
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(ExtractionOutcomeSchema.parse(await response.json())).toMatchObject({
      status: "succeeded",
      source_kind: "ocr",
      authoritative: true,
    });
    expect(readFileSync(join(root, "ocr", "ocr.md"), "utf8")).toContain(
      "Structured mathematics.",
    );
    expect(calls).toEqual([
      "POST /v1/files",
      "GET /v1/files/file-1/url",
      "POST /v1/ocr",
      "DELETE /v1/files/file-1",
    ]);
  } finally {
    await app.stop();
    service.stop(true);
  }
}, 30_000);

function mineruAnswer(folder: string, firstPage: number, pages: number): Uint8Array<ArrayBuffer> {
  const answer = mkdtempSync(join(folder, "mineru-answer-"));
  mkdirSync(join(answer, "images"));
  const figure = `images/figure-${firstPage}.jpg`;
  writeFileSync(join(answer, figure), `figure of page ${firstPage}`);
  const numbers = Array.from({ length: pages }, (_, index) => index);
  writeFileSync(
    join(answer, "content_list.json"),
    JSON.stringify([
      ...numbers.map((index) => ({ type: "text", text: `Lecture ${firstPage + index}: $x^2$.`, bbox: [1, 2, 3, 4], page_idx: index })),
      { type: "image", img_path: figure, content: "", image_caption: [], image_footnote: [], page_idx: pages - 1 },
    ]),
  );
  writeFileSync(
    join(answer, "layout.json"),
    JSON.stringify({
      _backend: "vlm",
      pdf_info: numbers.map((index) => ({
        page_idx: index,
        page_size: [612, 792],
        para_blocks: index === pages - 1 ? [{ type: "text" }, { type: "image" }] : [{ type: "text" }],
      })),
    }),
  );
  writeFileSync(join(answer, "full.md"), "Lectures.");
  const archive = `${answer}.zip`;
  const zipped = Bun.spawnSync(["python3", "-m", "zipfile", "-c", archive, ...readdirSync(answer).map((name) => join(answer, name))]);
  if (zipped.exitCode !== 0) throw new Error(zipped.stderr.toString());
  return new Uint8Array(readFileSync(archive));
}

test("the server extracts long PDFs in chunks with the shipped providers", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pdf-bucket-long-"));
  const longNotes = join(import.meta.dir, "fixtures/long-notes.pdf");
  const book = join(folder, "book.pdf");
  const repeated = Bun.spawnSync([
    join(REPO_ROOT, ".venv/bin/python"),
    "-c",
    "import sys, pikepdf\nsource, book = pikepdf.open(sys.argv[1]), pikepdf.new()\nfor _ in range(5): book.pages.extend(source.pages)\nbook.save(sys.argv[2])",
    longNotes,
    book,
  ]);
  if (repeated.exitCode !== 0) throw new Error(repeated.stderr.toString());

  const batches: string[] = [];
  const ocrRequests: string[] = [];
  let failNextBatchOf: string | null = "0201-0210";
  let failNextOcrOf: string | null = "1001-1050";
  const failedBatches = new Set<string>();
  const unexpected: string[] = [];
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const envelope = (data: object) => Response.json({ code: 0, msg: "ok", data });
      const batch = url.pathname.split("/").at(-1) ?? "";
      const [first, last] = (batches[Number(batch.replace("batch-", ""))] ?? "0-0").split("-").map(Number);
      if (request.method === "POST" && url.pathname === "/api/v4/file-urls/batch") {
        if (request.headers.get("authorization") !== "Bearer fixture-token") {
          return Response.json({ msgCode: "A0202", msg: "user authenticate failed" }, { status: 401 });
        }
        const pages = (await request.json()).files[0].data_id.split("-pages-")[1];
        const id = `batch-${batches.push(pages) - 1}`;
        if (failNextBatchOf === pages) {
          failNextBatchOf = null;
          failedBatches.add(id);
        }
        return envelope({ batch_id: id, file_urls: [`${url.origin}/upload/${id}`] });
      }
      if (request.method === "PUT" && url.pathname.startsWith("/upload/")) {
        await request.arrayBuffer();
        return new Response();
      }
      if (url.pathname.startsWith("/api/v4/extract-results/batch/")) {
        const result = failedBatches.has(batch)
          ? { state: "failed", err_msg: "file parsing failed" }
          : { state: "done", full_zip_url: `${url.origin}/zip/${batch}` };
        return envelope({ batch_id: batch, extract_result: [result] });
      }
      if (url.pathname.startsWith("/zip/")) return new Response(mineruAnswer(folder, first, last - first + 1));
      if (request.method === "POST" && url.pathname === "/v1/files") {
        const file = (await request.formData()).get("file");
        if (!(file instanceof File)) return new Response("no file", { status: 400 });
        const id = file.name.replace("pages-", "").replace(".pdf", "");
        return Response.json({ id, object: "file", bytes: file.size, created_at: 0, filename: file.name, purpose: "ocr", sample_type: "pretrain", source: "upload" });
      }
      if (request.method === "GET" && url.pathname.startsWith("/v1/files/")) {
        return Response.json({ url: `${url.origin}/signed/${url.pathname.split("/")[3]}` });
      }
      if (request.method === "DELETE" && url.pathname.startsWith("/v1/files/")) {
        return Response.json({ id: batch, object: "file", deleted: true });
      }
      if (request.method === "POST" && url.pathname === "/v1/ocr") {
        const pages: string = (await request.json()).document.document_url.split("/signed/")[1];
        ocrRequests.push(pages);
        if (failNextOcrOf === pages) {
          failNextOcrOf = null;
          return Response.json({ detail: "document rejected" }, { status: 400 });
        }
        const [start, stop] = pages.split("-").map(Number);
        return Response.json({
          model: "mistral-ocr-latest",
          pages: Array.from({ length: stop - start + 1 }, (_, index) => ({ index, markdown: `Page ${start + index}: $y^2$.`, images: [], dimensions: null })),
          usage_info: { pages_processed: stop - start + 1 },
        });
      }
      unexpected.push(`${request.method} ${url.pathname}`);
      return new Response("unexpected", { status: 404 });
    },
  });
  const manifest = ExtractionManifestSchema.parse(JSON.parse(readFileSync(SHIPPED_EXTRACTIONS_MANIFEST, "utf8")));
  const local = new Map([
    ["https://mineru.net/api/v4", `${service.url.origin}/api/v4`],
    ["https://api.mistral.ai", service.url.origin],
  ]);
  const manifestPath = join(folder, "extractions.json");
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: manifest.plugins
        .filter((plugin) => ["mineru-precise", "mistral-ocr"].includes(plugin.id))
        .map((plugin) => ({ ...plugin, command: plugin.command.map((part) => local.get(part) ?? part) })),
    }),
  );
  const root = join(folder, "root");
  mkdirSync(root);
  const papers = [
    { key: "long-notes", bytes: readFileSync(longNotes) },
    { key: "book", bytes: readFileSync(book) },
  ];
  for (const { key, bytes } of papers) {
    await captureBytes(root, { bytes, filename: `${key}.pdf`, pdfUrl: `https://example.org/${key}.pdf`, titleHint: key });
  }
  const environment = { XDG_CACHE_HOME: join(folder, "cache"), MISTRAL_API_KEY: "fixture-key" };
  const served = (token: string) =>
    serveBucket({ root, zoteroUrl: closedPortUrl(), extractionsManifest: manifestPath, env: { ...environment, MINERU_API_TOKEN: token } });
  const run = async (app: Awaited<ReturnType<typeof served>>, key: string, plugin: string) => {
    const response = await app.request(`/api/items/${key}/extractions/${plugin}`, { method: "POST" });
    return ExtractionOutcomeSchema.parse(await response.json());
  };
  const published = (key: string) => {
    const lines = readFileSync(join(root, key, `${key}.md`), "utf8").split("\n");
    const index: { page: number; first_line: number; last_line: number }[] = JSON.parse(
      readFileSync(join(root, key, `${key}.extraction`, "pages.json"), "utf8"),
    );
    return index.map(({ page, first_line, last_line }) => ({ page, text: lines.slice(first_line - 1, last_line).join("\n").trimEnd() }));
  };

  try {
    const refused = await served("expired-token");
    try {
      const outcome = await run(refused, "long-notes", "mineru-precise");
      expect(outcome).toMatchObject({ status: "failed" });
      if (outcome.status !== "failed") throw new Error(outcome.status);
      expect(outcome.stderr).toContain("pages 1-200: HTTP 401 from 127.0.0.1");
      expect(outcome.stderr).toContain("(authentication failure)");
      expect(outcome.stderr).not.toContain("Traceback");
      expect(outcome.stderr).not.toContain("pages 201-210");
      expect(existsSync(join(root, "long-notes", "long-notes.md"))).toBe(false);
    } finally {
      await refused.stop();
    }

    const app = await served("fixture-token");
    try {
      expect(await run(app, "long-notes", "mineru-precise")).toMatchObject({
        status: "failed",
        stderr: "1 of 2 chunks failed; a rerun extracts only the rest\npages 201-210: MinerU task failed: file parsing failed\n",
      });
      expect(await run(app, "long-notes", "mineru-precise")).toMatchObject({ status: "succeeded" });
      expect(batches).toEqual(["0001-0200", "0201-0210", "0201-0210"]);
      const notes = published("long-notes");
      expect(notes.map(({ page }) => page)).toEqual(Array.from({ length: 210 }, (_, index) => index + 1));
      expect(notes[200]?.text).toBe("<!-- page 201 -->\n\nLecture 201: $x^2$.");
      const artifacts = join(root, "long-notes", "long-notes.extraction");
      const blocks: { page_idx: number; bbox?: number[] }[] = JSON.parse(readFileSync(join(artifacts, "content_list.json"), "utf8"));
      expect(new Set(blocks.map((block) => block.page_idx)).size).toBe(210);
      expect(blocks[0]?.bbox).toEqual([1, 2, 3, 4]);
      const layout: { _backend: string; pdf_info: { page_idx: number; page_size: number[] }[] } = JSON.parse(
        readFileSync(join(artifacts, "layout.json"), "utf8"),
      );
      expect(layout._backend).toBe("vlm");
      expect(layout.pdf_info.at(-1)).toMatchObject({ page_idx: 209, page_size: [612, 792] });
      expect(readdirSync(join(artifacts, "images")).sort()).toEqual(["figure-1.jpg", "figure-201.jpg"]);

      const failed = await run(app, "book", "mistral-ocr");
      expect(failed).toMatchObject({ status: "failed" });
      if (failed.status !== "failed") throw new Error(failed.status);
      expect(failed.stderr).toStartWith("1 of 2 chunks failed; a rerun extracts only the rest\npages 1001-1050: HTTP 400 from 127.0.0.1");
      expect(await run(app, "book", "mistral-ocr")).toMatchObject({ status: "succeeded" });
      expect(ocrRequests).toEqual(["0001-1000", "1001-1050", "1001-1050"]);
      expect(published("book")).toEqual(
        Array.from({ length: 1050 }, (_, index) => ({ page: index + 1, text: `<!-- page ${index + 1} -->\n\nPage ${index + 1}: $y^2$.` })),
      );
      expect(unexpected).toEqual([]);
    } finally {
      await app.stop();
    }
  } finally {
    service.stop(true);
  }
}, 55_000);
