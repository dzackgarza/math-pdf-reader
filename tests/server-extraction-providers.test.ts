import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CONFIG_PATH, loadAppConfig, REPO_ROOT } from "../src/contract/config";
import { ExtractionManifestSchema, ExtractionOutcomeSchema } from "../src/contract/extraction";
import { ApiErrorSchema, LibraryPayloadSchema } from "../src/contract/library";
import {
  bucketWithExtractors,
  closedPortUrl,
  EXTRACTOR,
  SHIPPED_EXTRACTIONS_MANIFEST,
  serveBucket,
  TEN_PAGE_NOTES,
} from "./bucket";
import { captureBytes, documentsIn } from "./store";

const config = loadAppConfig(CONFIG_PATH);

function mineruAnswer(folder: string, firstPage: number, pages: number): Uint8Array<ArrayBuffer> {
  const answer = mkdtempSync(join(folder, "mineru-answer-"));
  mkdirSync(join(answer, "images"));
  const figure = `images/figure-${firstPage}.jpg`;
  writeFileSync(join(answer, figure), `figure of page ${firstPage}`);
  const numbers = Array.from({ length: pages }, (_, index) => index);
  writeFileSync(
    join(answer, "content_list.json"),
    JSON.stringify([
      ...numbers.map((index) => ({
        type: "text",
        text: `Lecture ${firstPage + index}: $x^2$.`,
        bbox: [1, 2, 3, 4],
        page_idx: index,
      })),
      {
        type: "image",
        img_path: figure,
        content: "",
        image_caption: [],
        image_footnote: [],
        page_idx: pages - 1,
      },
    ]),
  );
  writeFileSync(
    join(answer, "layout.json"),
    JSON.stringify({
      _backend: "vlm",
      pdf_info: numbers.map((index) => ({
        page_idx: index,
        page_size: [612, 792],
        para_blocks:
          index === pages - 1 ? [{ type: "text" }, { type: "image" }] : [{ type: "text" }],
      })),
    }),
  );
  writeFileSync(join(answer, "full.md"), "Lectures.");
  const archive = `${answer}.zip`;
  const zipped = Bun.spawnSync([
    "python3",
    "-m",
    "zipfile",
    "-c",
    archive,
    ...readdirSync(answer).map((name) => join(answer, name)),
  ]);
  if (zipped.exitCode !== 0) {
    throw new Error(zipped.stderr.toString());
  }
  return new Uint8Array(readFileSync(archive));
}

test("a malformed arXiv source is a visible failure that starts no OCR and keeps the last complete source", async () => {
  const complete = gzipSync(
    Buffer.from("\\documentclass{article}\\begin{document}Complete source.\\end{document}"),
  );
  const webPage = gzipSync(Buffer.from("<html><body>Try again later.</body></html>"));
  let published = webPage;
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(new Uint8Array(published)),
  });
  const root = mkdtempSync(join(tmpdir(), "pdf-malformed-source-"));
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-malformed-manifest-")),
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
  const paper = async () => {
    const { items } = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json());
    const found = items.find((item) => item.id === "paper");
    if (found === undefined) {
      throw new Error("the library lists no captured paper");
    }
    return found;
  };
  const extract = () => app.request("/api/items/paper/extractions/source", { method: "POST" });
  try {
    const form = new FormData();
    form.set(
      "pdf",
      new File([readFileSync(TEN_PAGE_NOTES)], "paper.pdf", { type: "application/pdf" }),
    );
    form.set("pdf_url", "https://arxiv.org/pdf/2301.01234v1");
    form.set("title_hint", "Malformed source fixture");
    expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
    const deadline = Date.now() + 8000;
    while ((await paper()).enrichmentFailure === undefined && Date.now() < deadline) {
      await Bun.sleep(50);
    }
    const refused = await paper();
    expect(refused.extraction.status).toBe("none");
    expect(refused.enrichmentFailure).toContain("arXiv");
    expect(readdirSync(join(root, "paper")).sort()).toEqual([".enrichment-error", "paper.pdf"]);

    published = complete;
    expect((await extract()).status).toBe(200);
    published = webPage;
    expect((await extract()).status).toBe(502);
    expect(readFileSync(join(root, "paper", "paper.extraction/source.eprint"))).toEqual(complete);
    expect(readFileSync(join(root, "paper", "paper.extraction/source/main.tex"), "utf8")).toContain(
      "Complete source.",
    );
    expect(existsSync(join(root, "paper", "paper.md"))).toBe(false);
    const served = await app.request("/pdf/paper.pdf");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(
      new Uint8Array(readFileSync(join(root, "paper", "paper.pdf"))),
    );
  } finally {
    await app.stop();
    publisher.stop(true);
  }
}, 30_000);

test("the server stores the arXiv provider's source archive as authoritative", async () => {
  const source = gzipSync(
    Buffer.from("\\documentclass{article}\\begin{document}Source fixture.\\end{document}"),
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
          command: ["pdfbucket-arxiv-source", "$pdf", "$output", publisher.url.origin],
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
      new File([readFileSync(TEN_PAGE_NOTES)], "source.pdf", {
        type: "application/pdf",
      }),
    );
    form.set("pdf_url", "https://arxiv.org/pdf/2301.01234");
    form.set("title_hint", "Source fixture");
    expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
    for (const invalid of [
      null,
      Buffer.from("%PDF-1.4 no source"),
      Buffer.from("malformed archive"),
    ]) {
      published = invalid;
      const failed = await app.request("/api/items/source/extractions/arxiv-source", {
        method: "POST",
      });
      expect(failed.status).toBe(502);
      expect(documentsIn(root)).toEqual(["source"]);
      expect((await app.request("/api/ai/text/source")).status).toBe(404);
      expect(existsSync(join(root, "source", "source.md"))).toBe(false);
    }
    published = source;
    const response = await app.request("/api/items/source/extractions/arxiv-source", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    const outcome = ExtractionOutcomeSchema.parse(await response.json());
    expect(outcome).toMatchObject({
      status: "succeeded",
      source_kind: "arxiv_latex",
      authoritative: true,
    });
    published = Buffer.from("%PDF-1.4 source unavailable");
    const incomplete = await app.request("/api/items/source/extractions/arxiv-source", {
      method: "POST",
    });
    expect(incomplete.status).toBe(502);
    expect(await incomplete.text()).toContain("only a PDF");
    expect(existsSync(join(root, "source", "source.md"))).toBe(false);
    expect(readFileSync(join(root, "source", "source.extraction/source.eprint"))).toEqual(source);
    expect(
      readFileSync(join(root, "source", "source.extraction/source/main.tex"), "utf8"),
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
  const { root, app } = await bucketWithExtractors([{ mode: "markdown", maxPages: 20 }]);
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
          command: ["sh", EXTRACTOR, "markdown", "$pdf", "$output"],
          accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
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
    const response = await checked.request("/api/items/lattices/extractions/markdown", {
      method: "POST",
    });
    expect(response.status).toBe(502);
    expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe("plugin_contract_broken");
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
      return Response.json({ error: `unexpected ${request.method} ${path}` }, { status: 404 });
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
          command: ["pdfbucket-mistral-ocr", "$pdf", "$output", service.url.origin],
          accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
        },
      ],
    }),
  );
  await captureBytes(root, {
    bytes: readFileSync(TEN_PAGE_NOTES),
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
    const response = await app.request("/api/items/ocr/extractions/mistral-ocr", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(ExtractionOutcomeSchema.parse(await response.json())).toMatchObject({
      status: "succeeded",
      source_kind: "ocr",
      authoritative: true,
    });
    expect(readFileSync(join(root, "ocr", "ocr.md"), "utf8")).toContain("Structured mathematics.");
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
  if (repeated.exitCode !== 0) {
    throw new Error(repeated.stderr.toString());
  }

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
      const [first, last] = (batches[Number(batch.replace("batch-", ""))] ?? "0-0")
        .split("-")
        .map(Number);
      if (request.method === "POST" && url.pathname === "/api/v4/file-urls/batch") {
        if (request.headers.get("authorization") !== "Bearer fixture-token") {
          return Response.json(
            { msgCode: "A0202", msg: "user authenticate failed" },
            { status: 401 },
          );
        }
        const submitted = (await request.json()) as { files: [{ data_id: string }] };
        const pages = submitted.files[0].data_id.split("-pages-")[1] as string;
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
      if (url.pathname.startsWith("/zip/")) {
        return new Response(mineruAnswer(folder, first, last - first + 1));
      }
      if (request.method === "POST" && url.pathname === "/v1/files") {
        const file = (await request.formData()).get("file");
        if (!(file instanceof File)) {
          return new Response("no file", { status: 400 });
        }
        const id = file.name.replace("pages-", "").replace(".pdf", "");
        return Response.json({
          id,
          object: "file",
          bytes: file.size,
          created_at: 0,
          filename: file.name,
          purpose: "ocr",
          sample_type: "pretrain",
          source: "upload",
        });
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
          pages: Array.from({ length: stop - start + 1 }, (_, index) => ({
            index,
            markdown: `Page ${start + index}: $y^2$.`,
            images: [],
            dimensions: null,
          })),
          usage_info: { pages_processed: stop - start + 1 },
        });
      }
      unexpected.push(`${request.method} ${url.pathname}`);
      return new Response("unexpected", { status: 404 });
    },
  });
  const manifest = ExtractionManifestSchema.parse(
    JSON.parse(readFileSync(SHIPPED_EXTRACTIONS_MANIFEST, "utf8")),
  );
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
        .map((plugin) => ({
          ...plugin,
          command: plugin.command.map((part) => local.get(part) ?? part),
        })),
    }),
  );
  const root = join(folder, "root");
  mkdirSync(root);
  const papers = [
    { key: "long-notes", bytes: readFileSync(longNotes) },
    { key: "book", bytes: readFileSync(book) },
  ];
  for (const { key, bytes } of papers) {
    await captureBytes(root, {
      bytes,
      filename: `${key}.pdf`,
      pdfUrl: `https://example.org/${key}.pdf`,
      titleHint: key,
    });
  }
  const environment = { XDG_CACHE_HOME: join(folder, "cache"), MISTRAL_API_KEY: "fixture-key" };
  const served = (token: string) =>
    serveBucket({
      root,
      zoteroUrl: closedPortUrl(),
      extractionsManifest: manifestPath,
      env: { ...environment, MINERU_API_TOKEN: token },
    });
  const run = async (app: Awaited<ReturnType<typeof served>>, key: string, plugin: string) => {
    const response = await app.request(`/api/items/${key}/extractions/${plugin}`, {
      method: "POST",
    });
    return ExtractionOutcomeSchema.parse(await response.json());
  };
  const published = (key: string) => {
    const lines = readFileSync(join(root, key, `${key}.md`), "utf8").split("\n");
    const index: { page: number; first_line: number; last_line: number }[] = JSON.parse(
      readFileSync(join(root, key, `${key}.extraction`, "pages.json"), "utf8"),
    );
    return index.map(({ page, first_line, last_line }) => ({
      page,
      text: lines
        .slice(first_line - 1, last_line)
        .join("\n")
        .trimEnd(),
    }));
  };

  try {
    const refused = await served("expired-token");
    try {
      const outcome = await run(refused, "long-notes", "mineru-precise");
      expect(outcome).toMatchObject({ status: "failed" });
      if (outcome.status !== "failed") {
        throw new Error(outcome.status);
      }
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
        stderr:
          "1 of 2 chunks failed; a rerun extracts only the rest\npages 201-210: MinerU task failed: file parsing failed\n",
      });
      expect(await run(app, "long-notes", "mineru-precise")).toMatchObject({ status: "succeeded" });
      expect(batches).toEqual(["0001-0200", "0201-0210", "0201-0210"]);
      const notes = published("long-notes");
      expect(notes.map(({ page }) => page)).toEqual(
        Array.from({ length: 210 }, (_, index) => index + 1),
      );
      expect(notes[200]?.text).toBe("<!-- page 201 -->\n\nLecture 201: $x^2$.");
      const artifacts = join(root, "long-notes", "long-notes.extraction");
      const blocks: { page_idx: number; bbox?: number[] }[] = JSON.parse(
        readFileSync(join(artifacts, "content_list.json"), "utf8"),
      );
      expect(new Set(blocks.map((block) => block.page_idx)).size).toBe(210);
      expect(blocks[0]?.bbox).toEqual([1, 2, 3, 4]);
      const layout: { _backend: string; pdf_info: { page_idx: number; page_size: number[] }[] } =
        JSON.parse(readFileSync(join(artifacts, "layout.json"), "utf8"));
      expect(layout._backend).toBe("vlm");
      expect(layout.pdf_info.at(-1)).toMatchObject({ page_idx: 209, page_size: [612, 792] });
      expect(readdirSync(join(artifacts, "images")).sort()).toEqual([
        "figure-1.jpg",
        "figure-201.jpg",
      ]);

      const failed = await run(app, "book", "mistral-ocr");
      expect(failed).toMatchObject({ status: "failed" });
      if (failed.status !== "failed") {
        throw new Error(failed.status);
      }
      expect(failed.stderr).toStartWith(
        "1 of 2 chunks failed; a rerun extracts only the rest\npages 1001-1050: HTTP 400 from 127.0.0.1",
      );
      expect(await run(app, "book", "mistral-ocr")).toMatchObject({ status: "succeeded" });
      expect(ocrRequests).toEqual(["0001-1000", "1001-1050", "1001-1050"]);
      expect(published("book")).toEqual(
        Array.from({ length: 1050 }, (_, index) => ({
          page: index + 1,
          text: `<!-- page ${index + 1} -->\n\nPage ${index + 1}: $y^2$.`,
        })),
      );
      expect(unexpected).toEqual([]);
    } finally {
      await app.stop();
    }
  } finally {
    service.stop(true);
  }
}, 55_000);
