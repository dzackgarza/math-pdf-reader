import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ExtractionManifestSchema } from "../src/contract/extraction";
import {
  ArxivPromotionResponseSchema,
  ArxivSearchResponseSchema,
  LibraryPayloadSchema,
} from "../src/contract/library";
import { editionOf, readPage, storedBucket } from "./assistant-bucket";
import { fakeAssistant } from "./assistant-fixture";
import {
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  SHIPPED_EXTRACTIONS_MANIFEST,
  serveBucket,
} from "./bucket";
import { recordMetadata } from "./store";
import { cases } from "./weekly";

test("arXiv replacement routes each reader page to the current edition's chat", async () => {
  const assistant = fakeAssistant();
  let servePreferred = false;
  const preferredBytes = readFileSync(join(import.meta.dir, "fixtures/problem-set.pdf"));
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
  const manifest = ExtractionManifestSchema.parse(
    JSON.parse(readFileSync(SHIPPED_EXTRACTIONS_MANIFEST, "utf8")),
  );
  const arxivSource = manifest.plugins.find((plugin) => plugin.id === "arxiv-source");
  if (arxivSource === undefined) {
    throw new Error("the arXiv source plugin is missing");
  }
  const manifestPath = join(root, "extractions.json");
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: [
        { ...arxivSource, command: [...arxivSource.command.slice(0, -1), publisher.url.origin] },
      ],
    }),
  );
  config.plugins.send_extraction_chain = ["arxiv-source"];
  const app = await storedBucket("true", root, assistant.port, manifestPath, undefined, config);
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
      await (await app.request("/api/items/long-notes/arxiv", { method: "POST" })).json(),
    );
    const candidate = search.matches[0];
    if (candidate === undefined) {
      throw new Error("the arXiv edition was not discovered");
    }

    const first = await open();
    expect(first.status).toBe(200);
    const firstUrl = ((await first.json()) as { sessionUrl: string }).sessionUrl;
    expect(firstUrl).toContain("/session/ses_fake");
    expect((await readPage(app, 1)).status).toBe(200);
    const capturedFirstPageView = String(assistant.entries["ses_fake/reader-view"]);
    expect((await readPage(app, 2)).status).toBe(200);
    const capturedView = String(assistant.entries["ses_fake/reader-view"]);
    expect(capturedView).toContain("page 2 of 200");
    const capturedEdition = await editionOf(app);

    const failed = await promote(candidate);
    expect(failed.status).toBe(422);
    expect(await editionOf(app)).toEqual(capturedEdition);
    expect(((await (await open()).json()) as { sessionUrl: string }).sessionUrl).toBe(firstUrl);
    expect((await readPage(app, 3)).status).toBe(200);
    const failedView = String(assistant.entries["ses_fake/reader-view"]);
    expect(failedView).toContain("page 3 of 200");
    expect(failedView).not.toBe(capturedView);
    const delayedCapturedPage = () => readPage(app, 4, capturedEdition);

    servePreferred = true;
    const replaced = await promote(candidate);
    expect(replaced.status).toBe(200);
    expect(ArxivPromotionResponseSchema.parse(await replaced.json()).key).toBe("long-notes");
    expect((await readPage(app, 1)).status).toBe(200);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);
    expect(assistant.entries["ses_fake_2/reader-view"]).toBeUndefined();

    const fresh = await open();
    expect(fresh.status).toBe(200);
    const freshUrl = ((await fresh.json()) as { sessionUrl: string }).sessionUrl;
    expect(freshUrl).not.toBe(firstUrl);
    expect(freshUrl).toContain("/session/ses_fake_2");
    const firstPreferredView = String(assistant.entries["ses_fake_2/reader-view"]);
    expect(firstPreferredView).toContain("page 1 of 200");
    expect(firstPreferredView).not.toBe(failedView);
    const readingBeforeDelay = LibraryPayloadSchema.parse(
      await (await app.request("/api/library")).json(),
    ).items.find((item) => item.id === "long-notes")?.reading;
    const delayed = await delayedCapturedPage();
    expect(delayed.status).toBe(409);
    expect(
      LibraryPayloadSchema.parse(await (await app.request("/api/library")).json()).items.find(
        (item) => item.id === "long-notes",
      )?.reading,
    ).toEqual(readingBeforeDelay);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);
    expect(assistant.entries["ses_fake_2/reader-view"]).toBe(firstPreferredView);
    const hint = (entry: string) =>
      entry.split("search hint only (not authoritative source text): ")[1]?.trim();
    expect(hint(capturedFirstPageView)).toBeTruthy();
    expect(hint(firstPreferredView)).toBeTruthy();
    expect(hint(firstPreferredView)).not.toBe(hint(capturedFirstPageView));
    expect((await readPage(app, 2)).status).toBe(200);
    expect(String(assistant.entries["ses_fake_2/reader-view"])).toContain("page 2 of 200");
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);

    const preferredEdition = await editionOf(app);
    const repeated = ArxivPromotionResponseSchema.parse(await (await promote(candidate)).json());
    expect(repeated).toMatchObject({ key: "long-notes", existing: true });
    expect(await editionOf(app)).toEqual(preferredEdition);
    expect((await readPage(app, 3, preferredEdition)).status).toBe(200);
    expect(String(assistant.entries["ses_fake_2/reader-view"])).toContain("page 3 of 200");
    expect(((await (await open()).json()) as { sessionUrl: string }).sessionUrl).toBe(freshUrl);
    expect(assistant.entries["ses_fake/reader-view"]).toBe(failedView);
  } finally {
    await app.stop();
    assistant.stop();
    publisher.stop(true);
  }
}, 60_000);

const overlaps = cases<["session" | "page", "same" | "other"]>(
  [
    ["session", "same"],
    ["page", "other"],
  ],
  [
    ["page", "same"],
    ["session", "other"],
  ],
);
test.each(overlaps)(
  "an overlapping %s request cannot deliver the new arXiv edition to the captured chat from the %s server process",
  async (action, process) => {
    const assistant = fakeAssistant();
    const preferredBytes = readFileSync(join(import.meta.dir, "fixtures/problem-set.pdf"));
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
    const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-ai-gate-")), action);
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
      entry.split("search hint only (not authoritative source text): ")[1]?.trim();
    try {
      await recordMetadata(root, "long-notes", "resolver", {
        title: "Promotion Notes",
        authors: ["An Author"],
        year: 2024,
      });
      const search = ArxivSearchResponseSchema.parse(
        await (await app.request("/api/items/long-notes/arxiv", { method: "POST" })).json(),
      );
      const candidate = search.matches[0];
      if (candidate === undefined) {
        throw new Error("the arXiv edition was not discovered");
      }
      const first = await open();
      expect(first.status).toBe(200);
      const firstUrl = ((await first.json()) as { sessionUrl: string }).sessionUrl;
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
      const replaced = await (other ?? app).request("/api/items/long-notes/arxiv/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(candidate),
      });
      expect(replaced.status).toBe(200);
      expect(ArxivPromotionResponseSchema.parse(await replaced.json()).key).toBe("long-notes");
      writeFileSync(`${gate}.release`, "release");
      const resumed = await pending;
      expect(resumed.status).toBe(200);
      if (action === "session") {
        expect(((await resumed.json()) as { sessionUrl: string }).sessionUrl).not.toBe(firstUrl);
      }
      expect(assistant.entries["ses_fake/reader-view"]).toBe(capturedView);

      const fresh = await open();
      expect(fresh.status).toBe(200);
      const freshUrl = ((await fresh.json()) as { sessionUrl: string }).sessionUrl;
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
