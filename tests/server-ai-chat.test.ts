import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AiSessionRequestSchema } from "../src/contract/ai";
import { ExtractionOutcomeSchema } from "../src/contract/extraction";
import { ApiErrorSchema, LibraryPayloadSchema } from "../src/contract/library";
import { extraction, fixtureExtractionManifest, readPage, storedBucket } from "./assistant-bucket";
import { fakeAssistant } from "./assistant-fixture";
import { closedPortUrl } from "./bucket";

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
  expect(ApiErrorSchema.parse(await response.json()).error.kind).toBe("ai_unavailable");
  await app.stop();
});

test("an assistant binary missing from the PATH of the app's commands is reported with the PATH that was searched", async () => {
  const searched = process.env.PATH;
  if (searched === undefined) {
    throw new Error("the test process has no PATH");
  }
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
    const firstSession = ((await first.json()) as { sessionUrl: string }).sessionUrl;
    expect((await app.request("/api/items/long-notes", { method: "DELETE" })).status).toBe(200);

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
    const secondSession = ((await second.json()) as { sessionUrl: string }).sessionUrl;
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
    expect((await app.request("/api/items/long-notes", { method: "DELETE" })).status).toBe(200);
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
    expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    expect(((await opened.json()) as { sessionUrl: string }).sessionUrl).toContain(
      "/session/ses_fake",
    );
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
    expect(((await opened.json()) as { sessionUrl: string }).sessionUrl).toContain(
      "/session/ses_fake",
    );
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
    expect((await app.request("/api/items/long-notes", { method: "DELETE" })).status).toBe(200);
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
    expect((await app.request("/capture-bytes", { method: "POST", body: form })).status).toBe(200);
    writeFileSync(chatFile, oldRecord);
    expect((await readPage(app, 2)).status).toBe(200);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(oldView);
  } finally {
    await app.stop();
    assistant.stop();
  }
});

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

  const extracted = await app.request("/api/items/long-notes/extractions/markdown", {
    method: "POST",
  });

  expect(extracted.status).toBe(200);
  expect(ExtractionOutcomeSchema.parse(await extracted.json()).status).toBe("succeeded");
  expect(assistant.entries).toEqual(entriesBefore);
  expect(existsSync(join(document, "AGENTS.md"))).toBe(false);
  writeFileSync(join(document, "unregistered-artifact.txt"), "a new source\n");
  expect(readFileSync(join(document, "unregistered-artifact.txt"), "utf8")).toBe("a new source\n");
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

  const extracted = await app.request("/api/items/long-notes/extractions/markdown", {
    method: "POST",
  });

  expect(extracted.status).toBe(200);
  expect(ExtractionOutcomeSchema.parse(await extracted.json()).status).toBe("succeeded");
  await app.stop();
});

test("a provenance-bound assistant chat moves to the paper directory without changing its id", async () => {
  const assistant = fakeAssistant();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-"));
  const oldWorkspace = join(root, "legacy-workspace");
  assistant.locations.ses_fake = oldWorkspace;
  const app = await storedBucket("true", root, assistant.port);
  const library = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json());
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
