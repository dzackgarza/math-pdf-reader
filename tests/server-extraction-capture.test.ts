import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CaptureResponseSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig, REPO_ROOT } from "../src/contract/config";
import { ArxivSearchResponseSchema, LibraryPayloadSchema } from "../src/contract/library";
import { fakeAssistant } from "./assistant-fixture";
import {
  bucketWithExtractors,
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  EXTRACTOR,
  serveBucket,
  TEN_PAGE_NOTES,
} from "./bucket";

const config = loadAppConfig(CONFIG_PATH);

test("capture and promotion publish the current paper's extraction automatically", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-enrichment-"));
  const archive = gzipSync(
    Buffer.from("\\documentclass{article}\\begin{document}Versioned source.\\end{document}"),
  );
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/query") {
        return new Response(
          '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2301.01235v1</id><title>Promotion Notes</title><author><name>An Author</name></author></entry></feed>',
        );
      }
      if (path === "/pdf/2301.01235v1") {
        return new Response(Bun.file(join(import.meta.dir, "fixtures/problem-set.pdf")));
      }
      if (["/e-print/2301.01234v1", "/e-print/2301.01235v1"].includes(path)) {
        return new Response(new Uint8Array(archive));
      }
      return new Response("missing", { status: 404 });
    },
  });
  const origin = publisher.url.origin;
  const manifest = join(mkdtempSync(join(tmpdir(), "automatic-providers-")), "extractions.json");
  const pdf = { kind: "pdf", id: "pdf", label: "PDF" };
  writeFileSync(
    manifest,
    JSON.stringify({
      plugins: [
        {
          id: "source",
          name: "arXiv source",
          source_kind: "arxiv_latex",
          authoritative: true,
          command: ["pdfbucket-arxiv-source", "$pdf", "$output", origin],
          accepted_inputs: [{ ...pdf, limits: [{ kind: "source", value: "arxiv" }] }],
        },
        {
          id: "structure",
          name: "Structured document",
          source_kind: "document_structure",
          authoritative: true,
          command: ["sh", EXTRACTOR, "markdown", "$pdf", "$output"],
          accepted_inputs: [{ ...pdf, limits: [] }],
        },
      ],
    }),
  );
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifest,
    config: {
      ...config,
      plugins: { ...config.plugins, send_extraction_chain: ["source", "structure"] },
      arxiv: {
        api_url: origin + "/api/query",
        abs_url: origin + "/abs/",
        pdf_url: origin + "/pdf/",
        e_print_url: origin + "/e-print/",
        request_interval_seconds: 0,
      },
    },
  });
  try {
    for (const [key, file, url] of [
      ["source", TEN_PAGE_NOTES, "https://arxiv.org/pdf/2301.01234v1"],
      ["ordinary", join(import.meta.dir, "fixtures/lecture-notes.pdf"), origin + "/notes.pdf"],
    ]) {
      const form = new FormData();
      form.set("pdf", new File([readFileSync(file)], key + ".pdf", { type: "application/pdf" }));
      form.set("title_hint", "Promotion Notes");
      form.set("pdf_url", url);
      expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(
        200,
      );
    }
    const waitForFile = async (path: string) => {
      const deadline = Date.now() + 8000;
      while (!existsSync(path) && Date.now() < deadline) {
        await Bun.sleep(50);
      }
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
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(matches[0]),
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
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-source-manifest-")),
    "extractions.json",
  );
  const pdf = { kind: "pdf", id: "pdf", label: "PDF", limits: [] };
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: [
        {
          id: "source",
          name: "arXiv source",
          source_kind: "arxiv_latex",
          authoritative: true,
          command: ["pdfbucket-arxiv-source", "$pdf", "$output", publisher.url.origin],
          accepted_inputs: [{ ...pdf, limits: [{ kind: "source", value: "arxiv" }] }],
        },
        {
          id: "ocr",
          name: "OCR",
          source_kind: "document_structure",
          authoritative: true,
          command: ["sh", EXTRACTOR, "markdown", "$pdf", "$output"],
          accepted_inputs: [pdf],
        },
      ],
    }),
  );
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
    config: { ...config, plugins: { ...config.plugins, send_extraction_chain: ["source", "ocr"] } },
  });
  try {
    for (const [key, version, file] of [
      ["upstream", "2301.01234v1", TEN_PAGE_NOTES],
      ["pdf-only", "2301.01235v1", join(import.meta.dir, "fixtures/lecture-notes.pdf")],
    ] as const) {
      const form = new FormData();
      form.set("pdf", new File([readFileSync(file)], `${key}.pdf`, { type: "application/pdf" }));
      form.set("pdf_url", `https://arxiv.org/pdf/${version}`);
      form.set("title_hint", "Source selection fixture");
      const response = await app.request("/capture-bytes", { method: "POST", body: form });
      expect(response.status).toBe(200);
      expect(CaptureResponseSchema.parse(await response.json())).toMatchObject({
        key,
        existing: false,
      });
    }
    const deadline = Date.now() + 8000;
    let upstream = LibraryPayloadSchema.parse(
      await (await app.request("/api/library")).json(),
    ).items.find((item) => item.id === "upstream");
    while (upstream?.enrichmentFailure === undefined && Date.now() < deadline) {
      await Bun.sleep(50);
      upstream = LibraryPayloadSchema.parse(
        await (await app.request("/api/library")).json(),
      ).items.find((item) => item.id === "upstream");
    }
    expect(upstream?.enrichmentFailure).toContain("503");
    expect(upstream?.extraction.status).toBe("none");
    expect(existsSync(join(root, "upstream", "upstream.md"))).toBe(false);
    const markdown = join(root, "pdf-only", "pdf-only.md");
    const secondDeadline = Date.now() + 8000;
    while (!existsSync(markdown) && Date.now() < secondDeadline) {
      await Bun.sleep(50);
    }
    const papers = LibraryPayloadSchema.parse(
      await (await app.request("/api/library")).json(),
    ).items;
    if (!existsSync(markdown)) {
      throw new Error(JSON.stringify(papers.find((item) => item.id === "pdf-only")));
    }
    expect(readFileSync(markdown, "utf8")).toContain("Extracted by the markdown mode");
  } finally {
    await app.stop();
    publisher.stop(true);
  }
}, 30_000);

test.each([
  "https://www.math.example.edu/~author/lattices.pdf",
  "https://arxiv.org/pdf/2301.01234v1",
])(
  "a capture from %s through the default test harness starts no shipped provider",
  async (pdfUrl) => {
    const programs = mkdtempSync(join(tmpdir(), "pdf-bucket-programs-"));
    writeFileSync(
      join(programs, "bunx"),
      "#!/bin/sh\necho started without a network >&2\nexit 1\n",
      { mode: 0o755 },
    );
    const app = await serveBucket({
      root: mkdtempSync(join(tmpdir(), "pdf-bucket-harness-")),
      zoteroUrl: closedPortUrl(),
      extractionsManifest: EXTRACTIONS_MANIFEST,
      env: { PATH: `${programs}:${process.env.PATH}`, HTTPS_PROXY: closedPortUrl() },
    });
    try {
      const form = new FormData();
      form.set(
        "pdf",
        new File([readFileSync(TEN_PAGE_NOTES)], "lattices.pdf", { type: "application/pdf" }),
      );
      form.set("pdf_url", pdfUrl);
      form.set("title_hint", "Ten Lectures on Integral Lattices");
      expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(
        200,
      );
      const paper = async () =>
        LibraryPayloadSchema.parse(await (await app.request("/api/library")).json()).items.find(
          (item) => item.id === "lattices",
        );
      const deadline = Date.now() + 15_000;
      while ((await paper())?.enrichmentFailure === undefined && Date.now() < deadline) {
        await Bun.sleep(50);
      }
      expect((await paper())?.enrichmentFailure).toBe(
        "No configured extraction provider accepts this paper.",
      );
    } finally {
      await app.stop();
    }
  },
  30_000,
);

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
    while (paper?.enrichmentFailure === undefined && Date.now() < deadline) {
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
  const run = Bun.spawnSync(
    [
      "bun",
      "test",
      "tests/server-extraction-capture.test.ts",
      "--test-name-pattern",
      "a plugin that a capture starts has no provider key$",
    ],
    {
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
    },
  );
  const report = run.stderr.toString();
  expect(run.exitCode, report).toBe(0);
  expect(report).toContain(" 1 pass\n");
}, 30_000);
