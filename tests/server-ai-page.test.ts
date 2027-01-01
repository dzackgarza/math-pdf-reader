import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiErrorSchema } from "../src/contract/library";
import { extraction, type PageLines, readPage, storedBucket } from "./assistant-bucket";
import { fakeAssistant } from "./assistant-fixture";
import { EXTRACTIONS_MANIFEST } from "./bucket";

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
    const hint = context.split("search hint only (not authoritative source text): ")[1];
    expect(hint?.trim()).toContain("Lecture 2");
    expect([...hint!.trim()].length).toBeLessThanOrEqual(500);
    expect((await app.request("/api/ai/pdf-text/long-notes?page=2")).status).toBe(404);
  } finally {
    await app.stop();
  }
});

const view = (app: Awaited<ReturnType<typeof storedBucket>>) =>
  app.request("/api/ai/view/long-notes").then((response) => response.text());

test("a failed text hint (a page with a multiplication sign, printed by an ASCII-only subprocess) preserves the page report and permits opening the chat", async () => {
  const assistant = fakeAssistant();
  const app = await storedBucket("true", undefined, assistant.port, EXTRACTIONS_MANIFEST, {
    PYTHONIOENCODING: "ascii:strict",
  });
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
    expect(ApiErrorSchema.parse(await missing.json()).error.kind).toBe("unknown_item");
    writeFileSync(pdf, "truncated PDF");
    const damaged = await open();
    expect(damaged.status).toBe(422);
    expect(ApiErrorSchema.parse(await damaged.json()).error.kind).toBe("unreadable_pdf");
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
    expect(await view(app)).toContain("Lines 1-8 of long-notes.md are the extraction of page 1.");
    expect((await readPage(app, 2)).status).toBe(200);
    expect(await view(app)).toContain("Lines 9-11 of long-notes.md are the extraction of page 2.");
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
    expect(shown).toContain("Lines 7-12 of long-notes.md are the extraction of page 2.");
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
    expect(shown).toContain("Lines 17-19 of long-notes.md are the extraction of page 4.");
    expect(shown).not.toContain("search hint");
  } finally {
    await app.stop();
  }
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
  expect(assistant.entries["ses_fake/reader-view"]).toContain("has not recorded a page");

  expect((await readPage(app, 7)).status).toBe(200);

  const entry = String(assistant.entries["ses_fake/reader-view"]);
  expect(entry).toContain("The reader shows page 7 of 200");
  expect(entry).toContain("search hint");
  expect(entry).toContain("/api/ai/view/long-notes");
  expect(entry).not.toContain("--- page 7 of ");
  await app.stop();
  assistant.stop();
});
