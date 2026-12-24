import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetadataEventSchema } from "../src/contract/capture";
import { ApiErrorSchema, type ZoteroRecord } from "../src/contract/library";
import { EXTRACTIONS_MANIFEST, serveBucket, subscribeEvents } from "./bucket";
import { recordZotero } from "./store";
import {
  capture,
  emptyBucket,
  entityTag,
  errorKind,
  expectPaperKept,
  filePaper,
  libraryItem,
  localPaper,
  problemSetPath,
  send,
  sendJson,
  stubbedBucket,
} from "./zotero-stub";

const SENT: ZoteroRecord = {
  itemKey: "ABCD2345",
  sentAt: "2026-09-23T18:00:00.000Z",
  method: "page_metadata",
  steps: [{ step: "fields" }, { step: "pdf", attachmentKey: "EFGH6789" }],
};

function zoteroWithoutWriteApi(): string {
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      new Response("No endpoint found\n", {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      }),
  });
  return server.url.origin;
}

test("a send while Zotero is not running says to start Zotero and records no Zotero item", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  await filePaper(bucket, "lattices");
  const before = await localPaper(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(ApiErrorSchema.parse(await response.json()).error).toMatchObject({
    kind: "zotero_unavailable",
    message: "Zotero is not running: start Zotero",
  });
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
  await expectPaperKept(bucket, "lattices", before);
});

test("a second send of an item already in Zotero is refused without contacting Zotero", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  recordZotero(bucket.root, "lattices", SENT);
  const before = await localPaper(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("already_sent");
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: [],
  });
  await expectPaperKept(bucket, "lattices", before);
});

test("an extraction made after the send is owed to Zotero, and a later send goes to attach it", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  recordZotero(bucket.root, "lattices", SENT);
  writeFileSync(
    join(bucket.root, "lattices", "lattices.md"),
    "# Lattices and Quadratic Forms\n",
  );

  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: ["markdown"],
  });
  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_unavailable");
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: ["markdown"],
  });
});

test("a note added after the send is owed to Zotero, and a later send goes to add it", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  recordZotero(bucket.root, "lattices", SENT);

  await bucket.request("/api/items/lattices/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      note: "Lemma 2 needs the sign convention of section 1.",
    }),
  });
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: ["notes"],
  });
  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_unavailable");
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: ["notes"],
  });
});

test("a send to a Zotero without the write API says the addon is missing", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-send-"));
  const app = await serveBucket({
    root,
    zoteroUrl: zoteroWithoutWriteApi(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
  });
  const bucket = { root, origin: app.origin, request: app.request };
  await capture(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(ApiErrorSchema.parse(await response.json()).error).toMatchObject({
    kind: "zotero_unavailable",
    message: "Zotero lacks the local write API addon",
  });
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
});

test("capture, reading, annotation, extraction, filing, Retrieve Metadata and delete write nothing to Zotero", async () => {
  const { bucket, zotero } = await stubbedBucket();
  await capture(bucket, "lattices");
  await capture(bucket, "problems", problemSetPath);

  expect((await bucket.request("/read/lattices")).status).toBe(200);
  const served = await bucket.request("/pdf/lattices.pdf");
  const bytes = new Uint8Array(await served.arrayBuffer());
  const annotated = new Uint8Array([
    ...bytes,
    ...new TextEncoder().encode("\n% an incremental update\n"),
  ]);
  const saved = await bucket.request("/api/items/lattices/pdf", {
    method: "PUT",
    headers: {
      "Content-Type": "application/pdf",
      "If-Match": entityTag(served),
    },
    body: annotated,
  });
  expect(saved.status).toBe(200);
  const extracted = await bucket.request(
    "/api/items/lattices/extractions/markdown",
    { method: "POST" },
  );
  expect(extracted.status).toBe(200);
  await filePaper(bucket, "lattices");
  expect(
    (
      await sendJson(bucket, "PUT", "/api/items/lattices/reading", {
        page: 1,
        pages: 2,
        zoom: "automatic",
        edition: (await libraryItem(bucket, "lattices"))?.provenance,
      })
    ).status,
  ).toBe(200);
  const retrieved = await bucket.request("/api/items/lattices/metadata", {
    method: "POST",
  });
  expect(retrieved.status).toBe(200);
  const deleted = await bucket.request("/api/items/problems", {
    method: "DELETE",
  });
  expect(deleted.status).toBe(200);

  expect((await libraryItem(bucket, "lattices"))?.extraction.status).not.toBe("none");
  expect(zotero.writes()).toEqual([
    "resolve_url",
    "resolve_url",
    "resolve_url",
  ]);
  expect(zotero.items.size).toBe(0);
  expect(zotero.standalone).toEqual([]);
}, 30_000);

test("a paper without identifiers opens and is filed while Zotero holds its metadata answer, and an unidentified answer writes nothing", async () => {
  const { app, bucket, zotero } = await stubbedBucket();
  const events = await subscribeEvents(app);
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const unidentified = readFileSync(
    join(import.meta.dir, "fixtures/zotero/resolve-unidentified.json"),
    "utf8",
  );
  zotero.refuse = (request) => {
    if (request.body?.operation !== "resolve_url") {
      return null;
    }
    asked.resolve();
    return release.promise.then(
      () =>
        new Response(unidentified, {
          status: 422,
          headers: { "Content-Type": "application/json" },
        }),
    );
  };

  await capture(bucket, "problems", problemSetPath);
  await asked.promise;
  expect((await bucket.request("/read/problems")).status).toBe(200);
  await filePaper(bucket, "problems");
  const waiting = await localPaper(bucket, "problems");
  expect(waiting).toEqual({
    served: waiting.stored,
    stored: waiting.stored,
    collections: [expect.any(String)],
    tags: ["topic:Lattices"],
    notes: ["Section 3 proves the bound."],
  });
  expect(zotero.writes()).toEqual(["resolve_url"]);

  release.resolve();
  const answer = await events.next("metadata", MetadataEventSchema);

  expect(answer).toMatchObject({ key: "problems", outcome: { status: "unidentified" } });
  await expectPaperKept(bucket, "problems", waiting);
  expect(zotero.writes()).toEqual(["resolve_url"]);
  expect(zotero.items.size).toBe(0);
  expect(zotero.standalone).toEqual([]);
}, 30_000);

test("a send of a source Zotero cannot identify gives Zotero's reason and records no Zotero item", async () => {
  const { bucket, zotero } = await stubbedBucket();
  await capture(bucket, "lattices");
  const unidentified = readFileSync(
    join(import.meta.dir, "fixtures/zotero/resolve-unidentified.json"),
    "utf8",
  );
  zotero.refuse = (request) =>
    request.body?.operation === "import_from_url"
      ? new Response(unidentified.replaceAll("resolve_url", "import_from_url"), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        })
      : null;
  const before = await localPaper(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(502);
  const error = ApiErrorSchema.parse(await response.json()).error;
  expect(error.kind).toBe("zotero_failed");
  expect(error.message).toStartWith(
    `Zotero refused import_from_url (422 Unprocessable Entity): ${JSON.parse(unidentified).error}`,
  );
  expect((await libraryItem(bucket, "lattices"))?.zotero).toEqual({ status: "unsent" });
  expect(zotero.items.size).toBe(0);
  await expectPaperKept(bucket, "lattices", before);
}, 30_000);
