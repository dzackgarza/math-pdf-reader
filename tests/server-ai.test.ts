import { expect, test } from "bun:test";
import { fakeAssistant } from "./assistant-fixture";
import { askAssistant, assistantClient, freePort } from "./assistant-turn";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AiSessionRequestSchema, AiSessionSchema } from "../src/contract/ai";
import { ProvenanceSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ExtractionManifestSchema, ExtractionOutcomeSchema } from "../src/contract/extraction";
import {
  ApiErrorSchema,
  ArxivPromotionResponseSchema,
  ArxivSearchResponseSchema,
  LibraryPayloadSchema,
} from "../src/contract/library";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket, SHIPPED_EXTRACTIONS_MANIFEST } from "./bucket";
import { recordMetadata } from "./store";

const longNotes = join(import.meta.dir, "fixtures/long-notes.pdf");

type PageLines = { page: number; first_line: number; last_line: number };

function extraction(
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
    writeFileSync(
      join(artifactDirectory, "pages.json"),
      JSON.stringify(pages),
    );
  }
  if (sourceKind === "arxiv_latex") {
    writeFileSync(join(artifactDirectory, "source.tex"), "\\section{Notes}\n");
    writeFileSync(
      join(artifactDirectory, "source.eprint"),
      "arXiv source archive\n",
    );
  }
}

async function storedBucket(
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
  expect(
    (await app.request("/capture-bytes", { method: "POST", body: form }))
      .status,
  ).toBe(200);
  return app;
}

function fixtureExtractionManifest(): string {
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
          accepted_inputs: [
            { kind: "pdf", id: "pdf", label: "PDF", limits: [] },
          ],
        },
      ],
    }),
  );
  return manifest;
}

test("the extraction-text endpoint is gone; enrichment lives in the paper directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root);
  extraction(root, "# Extracted notes\n");

  const response = await app.request("/api/ai/text/long-notes");

  expect(response.status).toBe(404);
  expect(readFileSync(join(root, "long-notes", "long-notes.md"), "utf8")).toBe(
    "# Extracted notes\n",
  );
  await app.stop();
});

test("page context exposes a bounded search hint and leaves paper reading to the assistant", async () => {
  const app = await storedBucket("true");
  try {
    expect((await readPage(app, 2)).status).toBe(200);
    const context = await view(app);
    expect(context).toContain("page 2");
    expect(context).not.toContain("/pdf-text/");
    const hint = context.split(
      "search hint only (not authoritative source text): ",
    )[1];
    expect(hint?.trim()).toContain("Lecture 2");
    expect([...hint!.trim()].length).toBeLessThanOrEqual(500);
    expect(
      (await app.request("/api/ai/pdf-text/long-notes?page=2")).status,
    ).toBe(404);
  } finally {
    await app.stop();
  }
});

test("an assistant that cannot start is reported as unavailable, with its own output", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("false", root);
  extraction(root, "# Extracted notes\n");

  const response = await app.request("/api/ai/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(AiSessionRequestSchema.parse({ key: "long-notes" })),
  });

  expect(response.status).toBe(502);
  expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe(
    "ai_unavailable",
  );
  await app.stop();
});

test("an assistant binary missing from the PATH of the app's commands is reported with the PATH that was searched", async () => {
  const searched = process.env.PATH;
  if (searched === undefined) throw new Error("the test process has no PATH");
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("opencode-not-installed", root);
  extraction(root, "# Extracted notes\n");

  const response = await app.request("/api/ai/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(AiSessionRequestSchema.parse({ key: "long-notes" })),
  });

  expect(response.status).toBe(502);
  const { error } = ApiErrorSchema.parse(await response.json());
  expect(error.kind).toBe("ai_unavailable");
  expect(error.message).toContain("opencode-not-installed");
  expect(error.message).toContain(searched);
  await app.stop();
});

test("the assistant can discover paper artifacts with file and shell tools", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("false", root);
  const response = await app.request("/api/ai/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "long-notes" }),
  });

  expect(response.status).toBe(502);
  const config = JSON.parse(
    readFileSync(join(dirname(app.indexExport), "ai/reader.json"), "utf8"),
  ) as {
    agents: {
      reader: {
        system: string;
        permissions: Array<{
          action: string;
          resource: string;
          effect: string;
        }>;
      };
    };
  };
  expect(config.agents.reader.system).toContain(
    "The line <!-- page N --> begins the extraction of PDF page N.",
  );
  expect(config.agents.reader.system).toContain(
    "<!-- page N continues the last text paragraph before this anchor -->",
  );
  expect(config.agents.reader.system).toContain(
    "the reader-view entry names the lines of the displayed page",
  );
  expect(config.agents.reader.permissions).toContainEqual({
    action: "external_directory",
    resource: `${root}/*`,
    effect: "allow",
  });
  expect(config.agents.reader.permissions).toContainEqual({
    action: "read",
    resource: "*",
    effect: "allow",
  });
  expect(config.agents.reader.permissions).toContainEqual({
    action: "shell",
    resource: "*",
    effect: "allow",
  });
  expect(config.agents.reader.permissions).toContainEqual({
    action: "glob",
    resource: "*",
    effect: "allow",
  });
  expect(config.agents.reader.permissions).toContainEqual({
    action: "grep",
    resource: "*",
    effect: "allow",
  });
  await app.stop();
});

const view = (app: Awaited<ReturnType<typeof storedBucket>>) =>
  app.request("/api/ai/view/long-notes").then((response) => response.text());
const editionOf = async (app: Awaited<ReturnType<typeof storedBucket>>) => {
  const response = await app.request("/pdf/long-notes.pdf");
  expect(response.status).toBe(200);
  const header = response.headers.get("X-Pdf-Edition");
  if (header === null) {
    throw new Error("the PDF response has no edition");
  }
  return ProvenanceSchema.parse(
    JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
  );
};
const readPage = async (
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

test("a failed text hint (a page with a multiplication sign, printed by an ASCII-only subprocess) preserves the page report and permits opening the chat", async () => {
  const assistant = fakeAssistant();
  const app = await storedBucket(
    "true",
    undefined,
    assistant.port,
    EXTRACTIONS_MANIFEST,
    {
      PYTHONIOENCODING: "ascii:strict",
    },
  );
  try {
    expect((await readPage(app, 2)).status).toBe(200);
    const context = await view(app);
    expect(context).toContain("page 2 of 200");
    expect(context).toContain("Page search hint unavailable");
    expect(context).toContain("ascii");
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    expect(assistant.entries["ses_fake/reader-view"]).toContain(context.trim());
  } finally {
    await app.stop();
    assistant.stop();
  }
});

test("opening a chat distinguishes a missing original from a damaged original", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-original-"));
  const app = await storedBucket("false", root);
  const pdf = join(root, "long-notes", "long-notes.pdf");
  const open = () =>
    app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
  try {
    renameSync(pdf, join(root, "held-original"));
    const missing = await open();
    expect(missing.status).toBe(404);
    expect(ApiErrorSchema.parse(await missing.json()).error.kind).toBe(
      "unknown_item",
    );
    writeFileSync(pdf, "truncated PDF");
    const damaged = await open();
    expect(damaged.status).toBe(422);
    expect(ApiErrorSchema.parse(await damaged.json()).error.kind).toBe(
      "unreadable_pdf",
    );
  } finally {
    await app.stop();
  }
});

test("the view reports the exact shown page even without structured extraction", async () => {
  const app = await storedBucket("true");

  expect(await view(app)).toContain("no page is recorded");
  expect((await readPage(app, 3)).status).toBe(200);
  const response = await app.request("/api/ai/view/long-notes");

  expect(response.status).toBe(200);
  const shown = await response.text();
  expect(shown).toContain("page 3 of 200");
  expect(shown).toContain("No page-anchored extraction holds page 3.");
  expect(shown).toContain("search hint");
  await app.stop();
});

test("the view gives a raw-page search hint without an extraction catalog", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root);
  extraction(root, "# Notes\n\nA paragraph of an extraction.\n");
  expect((await readPage(app, 3)).status).toBe(200);

  const shown = await view(app);

  expect(shown).toContain("page 3 of 200");
  expect(shown).not.toContain("/api/ai/text/long-notes");
  expect(shown).toContain("No page-anchored extraction holds page 3.");
  expect(shown).toContain("search hint");
  expect(shown).not.toContain("covers about lines");
  expect(shown).not.toContain("--- page 3 of ");
  await app.stop();
});

const anchoredExtraction = [
  "<!-- page 1 -->",
  "",
  "# Notes",
  "",
  "First page.",
  "",
  "<!-- page 2 -->",
  "",
  "<!-- page 2 continues the last text paragraph before this anchor -->",
  "",
  "Second page.",
  "",
  "<!-- page 3 -->",
  "",
  "Third page.",
  "",
  "<!-- page 4 -->",
  "",
  "Fourth page.",
  "",
].join("\n");

const anchoredPages: PageLines[] = [
  { page: 1, first_line: 1, last_line: 6 },
  { page: 2, first_line: 7, last_line: 12 },
  { page: 3, first_line: 13, last_line: 16 },
  { page: 4, first_line: 17, last_line: 19 },
];

test("a line of the paper that looks like a page anchor does not move the lines of the page", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root);
  const quoted = [
    "<!-- page 1 -->",
    "",
    "The marker is",
    "",
    "<!-- page 2 -->",
    "",
    "on page one.",
    "",
    "<!-- page 2 -->",
    "",
    "Second page.",
    "",
  ].join("\n");
  extraction(root, quoted, "document_structure", [
    { page: 1, first_line: 1, last_line: 8 },
    { page: 2, first_line: 9, last_line: 11 },
  ]);
  try {
    expect((await readPage(app, 1)).status).toBe(200);
    expect(await view(app)).toContain(
      "Lines 1-8 of long-notes.md are the extraction of page 1.",
    );
    expect((await readPage(app, 2)).status).toBe(200);
    expect(await view(app)).toContain(
      "Lines 9-11 of long-notes.md are the extraction of page 2.",
    );
  } finally {
    await app.stop();
  }
});

test("a line that looks like a page anchor names no lines in an extraction without a page index", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root);
  extraction(root, "The marker is\n\n<!-- page 2 -->\n\non page one.\n");
  try {
    expect((await readPage(app, 2)).status).toBe(200);
    const shown = await view(app);
    expect(shown).toContain("No page-anchored extraction holds page 2.");
    expect(shown).toContain("search hint");
  } finally {
    await app.stop();
  }
});

test("the view names the lines of the displayed page, up to the next page anchor, and gives no hint", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root);
  extraction(root, anchoredExtraction, "document_structure", anchoredPages);
  try {
    expect((await readPage(app, 2)).status).toBe(200);
    const shown = await view(app);
    expect(shown).toContain("page 2 of 200");
    expect(shown).toContain(
      "Lines 7-12 of long-notes.md are the extraction of page 2.",
    );
    expect(shown).not.toContain("search hint");
  } finally {
    await app.stop();
  }
});

test("the view names the lines of the last page up to the end of the extraction", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root);
  extraction(root, anchoredExtraction, "document_structure", anchoredPages);
  try {
    expect((await readPage(app, 4)).status).toBe(200);
    const shown = await view(app);
    expect(shown).toContain(
      "Lines 17-19 of long-notes.md are the extraction of page 4.",
    );
    expect(shown).not.toContain("search hint");
  } finally {
    await app.stop();
  }
});

test("a different PDF captured under a deleted key gets a new chat", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-recapture-"));
  const app = await storedBucket("true", root, assistant.port);
  const open = () =>
    app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
  try {
    const first = await open();
    expect(first.status).toBe(200);
    const firstSession = ((await first.json()) as { sessionUrl: string })
      .sessionUrl;
    expect(
      (await app.request("/api/items/long-notes", { method: "DELETE" })).status,
    ).toBe(200);

    const form = new FormData();
    form.set(
      "pdf",
      new File(
        [readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf"))],
        "long-notes.pdf",
        { type: "application/pdf" },
      ),
    );
    form.set("pdf_url", "https://www.math.example.edu/~author/replacement.pdf");
    form.set("title_hint", "Replacement Notes");
    const captured = await app.request("/capture-bytes", {
      method: "POST",
      body: form,
    });
    expect(captured.status).toBe(200);
    expect(((await captured.json()) as { key: string }).key).toBe("long-notes");

    const second = await open();
    expect(second.status).toBe(200);
    const secondSession = ((await second.json()) as { sessionUrl: string })
      .sessionUrl;
    expect(secondSession).not.toBe(firstSession);
    expect(assistant.locations.ses_fake_2).toBe(join(root, "long-notes"));
  } finally {
    await app.stop();
    assistant.stop();
  }
});

test("deleting an unopened legacy chat clears its key before recapture", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-legacy-delete-"));
  const app = await storedBucket("true", root, assistant.port);
  assistant.locations.ses_legacy = join(root, "long-notes");
  mkdirSync(join(dirname(app.indexExport), "ai"), { recursive: true });
  writeFileSync(
    join(dirname(app.indexExport), "ai/chats.json"),
    JSON.stringify({ "long-notes": "ses_legacy" }),
  );
  try {
    expect(
      (await app.request("/api/items/long-notes", { method: "DELETE" })).status,
    ).toBe(200);
    const form = new FormData();
    form.set(
      "pdf",
      new File(
        [readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf"))],
        "long-notes.pdf",
        { type: "application/pdf" },
      ),
    );
    form.set("pdf_url", "https://www.math.example.edu/~author/replacement.pdf");
    form.set("title_hint", "Replacement Notes");
    expect(
      (await app.request("/capture-bytes", { method: "POST", body: form }))
        .status,
    ).toBe(200);
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    expect(
      ((await opened.json()) as { sessionUrl: string }).sessionUrl,
    ).toContain("/session/ses_fake");
    expect(assistant.moves).toEqual([]);
  } finally {
    await app.stop();
    assistant.stop();
  }
});

test("first page update does not send a replacement paper to an unverified legacy chat", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-ambiguous-view-"));
  const app = await storedBucket("true", root, assistant.port);
  assistant.locations.ses_legacy = join(root, "long-notes");
  mkdirSync(join(dirname(app.indexExport), "ai"), { recursive: true });
  writeFileSync(
    join(dirname(app.indexExport), "ai/chats.json"),
    JSON.stringify({ "long-notes": "ses_legacy" }),
  );
  try {
    expect((await readPage(app, 2)).status).toBe(200);
    expect(assistant.entries["ses_legacy/reader-view"]).toBeUndefined();
    expect(assistant.locations.ses_legacy).toBe(join(root, "long-notes"));
  } finally {
    await app.stop();
    assistant.stop();
  }
});

test("first open starts a new chat for an unverified legacy mapping", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-ambiguous-open-"));
  const app = await storedBucket("true", root, assistant.port);
  assistant.locations.ses_legacy = join(root, "long-notes");
  mkdirSync(join(dirname(app.indexExport), "ai"), { recursive: true });
  writeFileSync(
    join(dirname(app.indexExport), "ai/chats.json"),
    JSON.stringify({ "long-notes": "ses_legacy" }),
  );
  try {
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    expect(
      ((await opened.json()) as { sessionUrl: string }).sessionUrl,
    ).toContain("/session/ses_fake");
    expect(assistant.locations.ses_legacy).toBe(join(root, "long-notes"));
    expect(assistant.moves).toEqual([]);
  } finally {
    await app.stop();
    assistant.stop();
  }
});

test("a stale chat record cannot receive page context from a replacement paper", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-stale-view-"));
  const app = await storedBucket("true", root, assistant.port);
  const chatFile = join(dirname(app.indexExport), "ai/chats.json");
  try {
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    const oldRecord = readFileSync(chatFile);
    const oldView = assistant.entries["ses_fake/reader-view"];
    expect(
      (await app.request("/api/items/long-notes", { method: "DELETE" })).status,
    ).toBe(200);
    const form = new FormData();
    form.set(
      "pdf",
      new File(
        [readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf"))],
        "long-notes.pdf",
        { type: "application/pdf" },
      ),
    );
    form.set("pdf_url", "https://www.math.example.edu/~author/replacement.pdf");
    form.set("title_hint", "Replacement Notes");
    expect(
      (await app.request("/capture-bytes", { method: "POST", body: form }))
        .status,
    ).toBe(200);
    writeFileSync(chatFile, oldRecord);
    expect((await readPage(app, 2)).status).toBe(200);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(oldView);
  } finally {
    await app.stop();
    assistant.stop();
  }
});

test("arXiv replacement routes each reader page to the current edition's chat", async () => {
  const assistant = fakeAssistant();
  let servePreferred = false;
  const preferredBytes = readFileSync(
    join(import.meta.dir, "fixtures/problem-set.pdf"),
  );
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/query") {
        return new Response(
          `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/1234.5678v1</id><title>Promotion Notes</title><published>2024-01-01T00:00:00Z</published><author><name>An Author</name></author></entry></feed>`,
          {
            headers: { "Content-Type": "application/atom+xml" },
          },
        );
      }
      if (path === "/pdf/1234.5678v1" && servePreferred) {
        return new Response(preferredBytes, {
          headers: { "Content-Type": "application/pdf" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-edition-"));
  const config = loadAppConfig(CONFIG_PATH);
  const at = (path: string) => new URL(path, publisher.url).href;
  config.arxiv = {
    api_url: at("/api/query"),
    abs_url: at("/abs/"),
    pdf_url: at("/pdf/"),
    e_print_url: at("/e-print/"),
    request_interval_seconds: 0,
  };
  const manifest = ExtractionManifestSchema.parse(JSON.parse(readFileSync(SHIPPED_EXTRACTIONS_MANIFEST, "utf8")));
  const arxivSource = manifest.plugins.find((plugin) => plugin.id === "arxiv-source");
  if (arxivSource === undefined) {
    throw new Error("the arXiv source plugin is missing");
  }
  const manifestPath = join(root, "extractions.json");
  writeFileSync(manifestPath, JSON.stringify({
    plugins: [{ ...arxivSource, command: [...arxivSource.command.slice(0, -1), publisher.url.origin] }],
  }));
  config.plugins.send_extraction_chain = ["arxiv-source"];
  const app = await storedBucket(
    "true",
    root,
    assistant.port,
    manifestPath,
    undefined,
    config,
  );
  const open = () =>
    app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
  const promote = (candidate: object) =>
    app.request("/api/items/long-notes/arxiv/promote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(candidate),
    });
  try {
    await recordMetadata(root, "long-notes", "resolver", {
      title: "Promotion Notes",
      authors: ["An Author"],
      year: 2024,
    });
    const search = ArxivSearchResponseSchema.parse(
      await (
        await app.request("/api/items/long-notes/arxiv", { method: "POST" })
      ).json(),
    );
    const candidate = search.matches[0];
    if (candidate === undefined) {
      throw new Error("the arXiv edition was not discovered");
    }

    const first = await open();
    expect(first.status).toBe(200);
    const firstUrl = ((await first.json()) as { sessionUrl: string })
      .sessionUrl;
    expect(firstUrl).toContain("/session/ses_fake");
    expect((await readPage(app, 1)).status).toBe(200);
    const capturedFirstPageView = String(
      assistant.entries["ses_fake/reader-view"],
    );
    expect((await readPage(app, 2)).status).toBe(200);
    const capturedView = String(assistant.entries["ses_fake/reader-view"]);
    expect(capturedView).toContain("page 2 of 200");
    const capturedEdition = await editionOf(app);

    const failed = await promote(candidate);
    expect(failed.status).toBe(422);
    expect(await editionOf(app)).toEqual(capturedEdition);
    expect(
      ((await (await open()).json()) as { sessionUrl: string }).sessionUrl,
    ).toBe(firstUrl);
    expect((await readPage(app, 3)).status).toBe(200);
    const failedView = String(assistant.entries["ses_fake/reader-view"]);
    expect(failedView).toContain("page 3 of 200");
    expect(failedView).not.toBe(capturedView);
    const delayedCapturedPage = () => readPage(app, 4, capturedEdition);

    servePreferred = true;
    const replaced = await promote(candidate);
    expect(replaced.status).toBe(200);
    expect(ArxivPromotionResponseSchema.parse(await replaced.json()).key).toBe(
      "long-notes",
    );
    expect((await readPage(app, 1)).status).toBe(200);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);
    expect(assistant.entries["ses_fake_2/reader-view"]).toBeUndefined();

    const fresh = await open();
    expect(fresh.status).toBe(200);
    const freshUrl = ((await fresh.json()) as { sessionUrl: string })
      .sessionUrl;
    expect(freshUrl).not.toBe(firstUrl);
    expect(freshUrl).toContain("/session/ses_fake_2");
    const firstPreferredView = String(
      assistant.entries["ses_fake_2/reader-view"],
    );
    expect(firstPreferredView).toContain("page 1 of 200");
    expect(firstPreferredView).not.toBe(failedView);
    const readingBeforeDelay = LibraryPayloadSchema.parse(
      await (await app.request("/api/library")).json(),
    ).items.find((item) => item.id === "long-notes")?.reading;
    const delayed = await delayedCapturedPage();
    expect(delayed.status).toBe(409);
    expect(
      LibraryPayloadSchema.parse(
        await (await app.request("/api/library")).json(),
      ).items.find((item) => item.id === "long-notes")?.reading,
    ).toEqual(readingBeforeDelay);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);
    expect(assistant.entries["ses_fake_2/reader-view"]).toBe(
      firstPreferredView,
    );
    const hint = (entry: string) =>
      entry
        .split("search hint only (not authoritative source text): ")[1]
        ?.trim();
    expect(hint(capturedFirstPageView)).toBeTruthy();
    expect(hint(firstPreferredView)).toBeTruthy();
    expect(hint(firstPreferredView)).not.toBe(hint(capturedFirstPageView));
    expect((await readPage(app, 2)).status).toBe(200);
    expect(String(assistant.entries["ses_fake_2/reader-view"])).toContain(
      "page 2 of 200",
    );
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);

    const preferredEdition = await editionOf(app);
    const repeated = ArxivPromotionResponseSchema.parse(
      await (await promote(candidate)).json(),
    );
    expect(repeated).toMatchObject({ key: "long-notes", existing: true });
    expect(await editionOf(app)).toEqual(preferredEdition);
    expect((await readPage(app, 3, preferredEdition)).status).toBe(200);
    expect(String(assistant.entries["ses_fake_2/reader-view"])).toContain(
      "page 3 of 200",
    );
    expect(
      ((await (await open()).json()) as { sessionUrl: string }).sessionUrl,
    ).toBe(freshUrl);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);
  } finally {
    await app.stop();
    assistant.stop();
    publisher.stop(true);
  }
}, 60_000);

test.each([
  ["session", "same"],
  ["page", "same"],
  ["session", "other"],
  ["page", "other"],
] as const)(
  "an overlapping %s request cannot deliver the new arXiv edition to the captured chat from the %s server process",
  async (action, process) => {
    const assistant = fakeAssistant();
    const preferredBytes = readFileSync(
      join(import.meta.dir, "fixtures/problem-set.pdf"),
    );
    const publisher = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/api/query") {
          return new Response(
            `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/1234.5678v1</id><title>Promotion Notes</title><published>2024-01-01T00:00:00Z</published><author><name>An Author</name></author></entry></feed>`,
            {
              headers: { "Content-Type": "application/atom+xml" },
            },
          );
        }
        return path === "/pdf/1234.5678v1"
          ? new Response(preferredBytes, {
              headers: { "Content-Type": "application/pdf" },
            })
          : new Response("not found", { status: 404 });
      },
    });
    const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-overlap-"));
    const gate = join(
      mkdtempSync(join(tmpdir(), "pdf-bucket-ai-gate-")),
      action,
    );
    const config = loadAppConfig(CONFIG_PATH);
    const at = (path: string) => new URL(path, publisher.url).href;
    config.arxiv = {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    };
    const gateName =
      action === "session"
        ? "PDF_BUCKET_TEST_AI_SESSION_SELECTED"
        : "PDF_BUCKET_TEST_AI_PAGE_SELECTED";
    const app = await storedBucket(
      "true",
      root,
      assistant.port,
      EXTRACTIONS_MANIFEST,
      {
        [gateName]: gate,
      },
      config,
    );
    const other =
      process === "other"
        ? await serveBucket({
            root,
            zoteroUrl: closedPortUrl(),
            extractionsManifest: EXTRACTIONS_MANIFEST,
            config,
          })
        : undefined;
    const open = () =>
      app.request("/api/ai/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "long-notes" }),
      });
    const hint = (entry: string) =>
      entry
        .split("search hint only (not authoritative source text): ")[1]
        ?.trim();
    try {
      await recordMetadata(root, "long-notes", "resolver", {
        title: "Promotion Notes",
        authors: ["An Author"],
        year: 2024,
      });
      const search = ArxivSearchResponseSchema.parse(
        await (
          await app.request("/api/items/long-notes/arxiv", { method: "POST" })
        ).json(),
      );
      const candidate = search.matches[0];
      if (candidate === undefined) {
        throw new Error("the arXiv edition was not discovered");
      }
      const first = await open();
      expect(first.status).toBe(200);
      const firstUrl = ((await first.json()) as { sessionUrl: string })
        .sessionUrl;
      expect((await readPage(app, 1)).status).toBe(200);
      const capturedView = String(assistant.entries["ses_fake/reader-view"]);
      expect(hint(capturedView)).toBeTruthy();

      writeFileSync(`${gate}.arm`, "armed");
      const pending = action === "session" ? open() : readPage(app, 2);
      const deadline = Date.now() + 20_000;
      while (!existsSync(`${gate}.ready`)) {
        if (Date.now() > deadline) {
          throw new Error("the edition request did not reach its gate");
        }
        await Bun.sleep(10);
      }
      const replaced = await (other ?? app).request(
        "/api/items/long-notes/arxiv/promote",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(candidate),
        },
      );
      expect(replaced.status).toBe(200);
      expect(
        ArxivPromotionResponseSchema.parse(await replaced.json()).key,
      ).toBe("long-notes");
      writeFileSync(`${gate}.release`, "release");
      const resumed = await pending;
      expect(resumed.status).toBe(200);
      if (action === "session") {
        expect(
          ((await resumed.json()) as { sessionUrl: string }).sessionUrl,
        ).not.toBe(firstUrl);
      }
      expect(assistant.entries["ses_fake/reader-view"]).toBe(capturedView);

      const fresh = await open();
      expect(fresh.status).toBe(200);
      const freshUrl = ((await fresh.json()) as { sessionUrl: string })
        .sessionUrl;
      expect(freshUrl).toContain("/session/ses_fake_2");
      expect(freshUrl).not.toBe(firstUrl);
      expect((await readPage(app, 1)).status).toBe(200);
      const preferredView = String(assistant.entries["ses_fake_2/reader-view"]);
      expect(hint(preferredView)).toBeTruthy();
      expect(hint(preferredView)).not.toBe(hint(capturedView));
      expect(assistant.entries["ses_fake/reader-view"]).toBe(capturedView);
    } finally {
      await other?.stop();
      await app.stop();
      assistant.stop();
      publisher.stop(true);
    }
  },
  60_000,
);

test("an extraction placed after a chat opens changes no workspace or source instruction", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const manifest = fixtureExtractionManifest();
  const app = await storedBucket("true", root, assistant.port, manifest);
  expect(
    (
      await app.request("/api/ai/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "long-notes" }),
      })
    ).status,
  ).toBe(200);
  expect((await readPage(app, 2)).status).toBe(200);
  const entriesBefore = structuredClone(assistant.entries);
  const document = join(root, "long-notes");
  expect(assistant.locations.ses_fake).toBe(document);
  expect(existsSync(join(document, "AGENTS.md"))).toBe(false);

  const extracted = await app.request(
    "/api/items/long-notes/extractions/markdown",
    { method: "POST" },
  );

  expect(extracted.status).toBe(200);
  expect(ExtractionOutcomeSchema.parse(await extracted.json()).status).toBe(
    "succeeded",
  );
  expect(assistant.entries).toEqual(entriesBefore);
  expect(existsSync(join(document, "AGENTS.md"))).toBe(false);
  writeFileSync(join(document, "unregistered-artifact.txt"), "a new source\n");
  expect(
    readFileSync(join(document, "unregistered-artifact.txt"), "utf8"),
  ).toBe("a new source\n");
  expect(assistant.entries).toEqual(entriesBefore);
  await app.stop();
  assistant.stop();
});

test("an extraction without an open chat leaves the assistant dormant", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const aiPort = Number(new URL(closedPortUrl()).port);
  const app = await storedBucket(
    join(root, "assistant-must-not-start"),
    root,
    aiPort,
    fixtureExtractionManifest(),
  );

  const extracted = await app.request(
    "/api/items/long-notes/extractions/markdown",
    { method: "POST" },
  );

  expect(extracted.status).toBe(200);
  expect(ExtractionOutcomeSchema.parse(await extracted.json()).status).toBe(
    "succeeded",
  );
  await app.stop();
});

test("a provenance-bound assistant chat moves to the paper directory without changing its id", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const oldWorkspace = join(root, "legacy-workspace");
  assistant.locations.ses_fake = oldWorkspace;
  const app = await storedBucket("true", root, assistant.port);
  const library = LibraryPayloadSchema.parse(
    await (await app.request("/api/library")).json(),
  );
  const paper = library.items.find((item) => item.id === "long-notes");
  expect(paper).toBeDefined();
  mkdirSync(join(dirname(app.indexExport), "ai"), { recursive: true });
  writeFileSync(
    join(dirname(app.indexExport), "ai/chats.json"),
    JSON.stringify({
      "long-notes": { id: "ses_fake", provenance: paper!.provenance },
    }),
  );

  const response = await app.request("/api/ai/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "long-notes" }),
  });

  expect(response.status).toBe(200);
  expect(assistant.moves).toEqual([`ses_fake:${join(root, "long-notes")}`]);
  expect(assistant.locations.ses_fake).toBe(join(root, "long-notes"));
  expect(existsSync(join(oldWorkspace, "AGENTS.md"))).toBe(false);
  await app.stop();
  assistant.stop();
});

test("an assistant session starts in the document directory without a source catalog", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root, assistant.port);
  const response = await app.request("/api/ai/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "long-notes" }),
  });

  expect(response.status).toBe(200);
  const document = join(root, "long-notes");
  expect(assistant.locations.ses_fake).toBe(document);
  expect(existsSync(join(document, "AGENTS.md"))).toBe(false);
  const entry = String(assistant.entries["ses_fake/reader-view"]);
  expect(existsSync(join(document, "long-notes.pdf"))).toBe(true);
  expect(entry).not.toContain("/pdf-text/");
  await app.stop();
  assistant.stop();
});

test("the assistant's chat is told the reader's page as soon as the reader reports it", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const app = await storedBucket("true", root, assistant.port);
  extraction(root, "# Extracted notes\n");
  const opened = await app.request("/api/ai/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "long-notes" }),
  });
  expect(opened.status).toBe(200);
  expect(assistant.entries["ses_fake/reader-view"]).toContain(
    "has not recorded a page",
  );

  expect((await readPage(app, 7)).status).toBe(200);

  const entry = String(assistant.entries["ses_fake/reader-view"]);
  expect(entry).toContain("The reader shows page 7 of 200");
  expect(entry).toContain("search hint");
  expect(entry).toContain("/api/ai/view/long-notes");
  expect(entry).not.toContain("--- page 7 of ");
  await app.stop();
  assistant.stop();
});

async function loopbackChat(
  reply: () => Promise<Response> | Response,
  env: Record<string, string> = {},
) {
  const model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: reply,
  });
  const home = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-home-"));
  mkdirSync(join(home, ".config/opencode"), { recursive: true });
  writeFileSync(
    join(home, ".config/opencode/opencode.json"),
    JSON.stringify({
      providers: {
        opencode: { settings: { baseURL: new URL("/v1", model.url).href } },
      },
    }),
  );
  const config = loadAppConfig(CONFIG_PATH);
  const app = await storedBucket(
    config.ai.binary,
    undefined,
    freePort(),
    fixtureExtractionManifest(),
    {
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local/share"),
      HTTP_PROXY: closedPortUrl(),
      HTTPS_PROXY: closedPortUrl(),
      NO_PROXY: "127.0.0.1,localhost",
      ...env,
    },
    config,
  );
  const stop = async () => {
    await app.stop();
    model.stop(true);
  };
  try {
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    const { pairUrl, sessionUrl } = AiSessionSchema.parse(await opened.json());
    const assistantRequest = assistantClient(app.indexExport, pairUrl);
    const chat = sessionUrl.split("/session/").at(-1)!;
    const turn = () =>
      askAssistant(assistantRequest, chat, "What is on the cover?").then(
        (parts) => parts.map((part) => part.text).join(""),
        (error: Error) => error.message,
      );
    return { app, assistantRequest, chat, turn, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function completion(answer: string): Response {
  const event = (delta: { content?: string }, finish: "stop" | null) =>
    `data: ${JSON.stringify({
      id: "completion",
      object: "chat.completion.chunk",
      created: 1,
      model: "fixture",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return new Response(
    `${event({ content: answer }, null)}${event({}, "stop")}data: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

test("a turn that gives no answer is reported with the result that the assistant recorded", async () => {
  let answer = "The answer.";
  let refused = false;
  const { assistantRequest, chat, turn, stop } = await loopbackChat(() =>
    refused
      ? Response.json(
          {
            type: "error",
            error: {
              type: "FreeUsageLimitError",
              message: "Rate limit exceeded. Please try again later.",
            },
          },
          { status: 429 },
        )
      : completion(answer),
  );
  try {
    const answered = await turn();
    refused = true;
    const refusal = await turn();
    refused = false;
    answer = "";
    const silence = await turn();
    const selected = await assistantRequest(`/api/session/${chat}/model`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: { id: "absent-model", providerID: "opencode" },
      }),
    });
    expect(selected.status).toBe(204);
    const unavailable = await turn();

    expect({ answered, refusal, silence, unavailable }).toEqual({
      answered: "The answer.",
      refusal: expect.stringMatching(/failed: provider\.free-limit \(429\)/),
      silence: expect.stringMatching(/without text.*stop/),
      unavailable: expect.stringMatching(/failed: .*opencode\/absent-model/),
    });
  } finally {
    await stop();
  }
}, 30_000);

test("the assistant ends when the app ends", async () => {
  const { assistantRequest, stop } = await loopbackChat(() => completion("The answer."));
  const status = () =>
    assistantRequest("/api/info").then(
      (response) => response.status,
      () => "no response",
    );
  try {
    expect(await status()).toBe(200);
  } finally {
    await stop();
  }
  while ((await status()) !== "no response") await Bun.sleep(50);
}, 30_000);

test("the assistant finishes a turn that continues for longer than 10 seconds after the app published an extraction", async () => {
  const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-gate-")), "gate");
  const { app, turn, stop } = await loopbackChat(
    async () => {
      await Bun.sleep(18_000);
      return completion("The answer.");
    },
    { TOKIO_WORKER_THREADS: "1", PDF_BUCKET_TEST_EXTRACTION_RECORDED: gate },
  );
  try {
    const answer = turn();
    const copies = await Promise.all(
      Array.from({ length: 40 }, () => app.request("/pdf/long-notes.pdf")),
    );
    expect(copies.map(({ status }) => status)).toEqual(copies.map(() => 200));
    await Promise.all(copies.map((copy) => copy.arrayBuffer()));
    const extracted = app.request("/api/items/long-notes/extractions/markdown", {
      method: "POST",
    });
    while (!existsSync(`${gate}.ready`)) await Bun.sleep(10);
    await Bun.sleep(100);
    writeFileSync(`${gate}.release`, "");
    expect((await extracted).status).toBe(200);
    expect(await answer).toBe("The answer.");
  } finally {
    await stop();
  }
}, 45_000);
