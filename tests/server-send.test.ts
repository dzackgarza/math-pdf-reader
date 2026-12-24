import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CaptureResponseSchema, MetadataEventSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import {
  ApiErrorSchema,
  type BucketItem,
  LibraryPayloadSchema,
  SendAndExtractResponseSchema,
  SendResponseSchema,
  type ZoteroRecord,
} from "../src/contract/library";
import {
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  type Bucket as ServedBucket,
  serveBucket,
  subscribeEvents,
} from "./bucket";
import { captureBytes, recordZotero } from "./store";
import { refusal, type ZoteroRequest, type ZoteroStub, zoteroStub } from "./zotero-stub";

const lectureNotes = join(import.meta.dir, "fixtures/lecture-notes.pdf");
const problemSet = join(import.meta.dir, "fixtures/problem-set.pdf");
const extractor = join(import.meta.dir, "fixtures/plugins/extractor.sh");

const zoteroUrl = closedPortUrl();
type Bucket = {
  root: string;
  origin: string;
  request: (path: string, init?: RequestInit) => Promise<Response>;
};

async function emptyBucket(): Promise<Bucket> {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-send-"));
  const app = await serveBucket({
    root,
    zoteroUrl,
    extractionsManifest: EXTRACTIONS_MANIFEST,
  });
  return {
    root,
    origin: app.origin,
    request: (path, init) => app.request(path, init),
  };
}

async function capture(
  bucket: Bucket,
  key: string,
  pdf: string = lectureNotes,
): Promise<void> {
  const form = new FormData();
  form.set(
    "pdf",
    new File([readFileSync(pdf)], `${key}.pdf`, {
      type: "application/pdf",
    }),
  );
  form.set("pdf_url", `https://www.math.example.edu/~author/${key}.pdf`);
  form.set("title_hint", "Lattices and Quadratic Forms");
  expect(
    CaptureResponseSchema.parse(
      await (
        await bucket.request("/capture-bytes", { method: "POST", body: form })
      ).json(),
    ),
  ).toMatchObject({ key, existing: false });
}

const SENT: ZoteroRecord = {
  itemKey: "ABCD2345",
  sentAt: "2026-09-23T18:00:00.000Z",
  method: "page_metadata",
  steps: [{ step: "fields" }, { step: "pdf", attachmentKey: "EFGH6789" }],
};

async function item(
  bucket: Bucket,
  key: string,
): Promise<BucketItem | undefined> {
  const payload = LibraryPayloadSchema.parse(
    await (await bucket.request("/api/library")).json(),
  );
  return payload.items.find((candidate) => candidate.id === key);
}

async function errorKind(response: Response): Promise<string> {
  return ApiErrorSchema.parse(await response.json()).error.kind;
}
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function entityTag(response: Response): string {
  const tag = response.headers.get("ETag");
  if (tag === null) {
    throw new Error("the PDF has no entity tag");
  }
  return tag;
}

function standaloneKey(zotero: ZoteroStub): string {
  const [child] = zotero.standalone;
  if (child === undefined) {
    throw new Error("Zotero holds no standalone PDF");
  }
  return child.key;
}

async function localPaper(bucket: Bucket, key: string) {
  const served = await bucket.request(`/pdf/${key}.pdf`);
  const filed = await item(bucket, key);
  return {
    served: sha256(new Uint8Array(await served.arrayBuffer())),
    stored: sha256(readFileSync(join(bucket.root, key, `${key}.pdf`))),
    collections: filed?.collections,
    tags: filed?.tags,
    notes: filed?.notes.map((note) => note.note),
  };
}

async function expectPaperKept(
  bucket: Bucket,
  key: string,
  before: Awaited<ReturnType<typeof localPaper>>,
): Promise<void> {
  expect(await localPaper(bucket, key)).toEqual(before);
  expect((await bucket.request(`/read/${key}`)).status).toBe(200);
}


test("a send while Zotero is not running says to start Zotero and records no Zotero item", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  await file(bucket, "lattices");
  const before = await localPaper(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(ApiErrorSchema.parse(await response.json()).error).toMatchObject({
    kind: "zotero_unavailable",
    message: "Zotero is not running: start Zotero",
  });
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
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
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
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

  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: ["markdown"],
  });
  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_unavailable");
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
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
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: ["notes"],
  });
  const response = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_unavailable");
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: SENT,
    pending: ["notes"],
  });
});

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
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
});

test("a web page on another site cannot send an item or delete it", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  const fromAnotherSite = {
    Origin: "https://pages.example.com",
    "Sec-Fetch-Site": "cross-site",
  };

  const send = await bucket.request("/api/items/lattices/zotero", {
    method: "POST",
    headers: fromAnotherSite,
  });
  const removal = await bucket.request("/api/items/lattices", {
    method: "DELETE",
    headers: fromAnotherSite,
  });

  expect(await errorKind(send)).toBe("cross_origin_request");
  expect(await errorKind(removal)).toBe("cross_origin_request");
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
});

function requestAs(
  bucket: Bucket,
  host: string,
  method: string,
  path: string,
): Promise<{ status: number; body: string }> {
  const origin = new URL(bucket.origin);
  return new Promise((resolve, reject) => {
    const sent = httpRequest(
      {
        host: origin.hostname,
        port: origin.port,
        method,
        path,
        headers: { Host: host, "Sec-Fetch-Site": "same-origin" },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body }),
        );
      },
    );
    sent.on("error", reject);
    sent.end();
  });
}

test("a page on another host name bound to the bucket's address can neither read nor change it", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  const port = new URL(bucket.origin).port;
  const rebound = `rebound.example:${port}`;

  const read = await requestAs(bucket, rebound, "GET", "/api/library");
  const pdf = await requestAs(bucket, rebound, "GET", "/pdf/lattices.pdf");
  const removal = await requestAs(
    bucket,
    rebound,
    "DELETE",
    "/api/items/lattices",
  );
  const own = await requestAs(
    bucket,
    `127.0.0.1:${port}`,
    "GET",
    "/api/library",
  );

  expect(ApiErrorSchema.parse(JSON.parse(read.body)).error.kind).toBe(
    "cross_origin_request",
  );
  expect(ApiErrorSchema.parse(JSON.parse(pdf.body)).error.kind).toBe(
    "cross_origin_request",
  );
  expect(ApiErrorSchema.parse(JSON.parse(removal.body)).error.kind).toBe(
    "cross_origin_request",
  );
  expect(
    LibraryPayloadSchema.parse(JSON.parse(own.body)).items.map(
      (entry) => entry.id,
    ),
  ).toContain("lattices");
});

test("a JSON route refuses a body a form on another site can send", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/notes", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ note: "planted" }),
  });

  expect(await errorKind(response)).toBe("unsupported_media_type");
  expect((await item(bucket, "lattices"))?.notes).toEqual([]);
});

test("Send PDF Only refuses an item with notes or Markdown, which a standalone PDF cannot hold", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  await bucket.request("/api/items/lattices/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      note: "Lemma 2 needs the sign convention of section 1.",
    }),
  });
  writeFileSync(
    join(bucket.root, "lattices", "lattices.md"),
    "# Lattices and Quadratic Forms\n",
  );
  const before = await localPaper(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero/pdf-only", {
    method: "POST",
  });

  expect(ApiErrorSchema.parse(await response.json()).error).toMatchObject({
    kind: "pdf_only_refused",
    message:
      "lattices has a note and an extraction's Markdown, which a standalone PDF in Zotero cannot hold: send it to a Zotero item",
  });
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
  await expectPaperKept(bucket, "lattices", before);
});

test("Send PDF Only while Zotero is not running says to start Zotero and records nothing", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero/pdf-only", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_unavailable");
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "unsent",
  });
});

const STANDALONE: ZoteroRecord = {
  itemKey: "QRST2345",
  sentAt: "2026-09-23T18:00:00.000Z",
  method: "standalone_attachment",
  steps: [{ step: "pdf", attachmentKey: "QRST2345" }],
};

test("a standalone PDF in Zotero owes nothing more, and every send of it is refused", async () => {
  const bucket = await emptyBucket();
  await capture(bucket, "lattices");
  recordZotero(bucket.root, "lattices", STANDALONE);
  writeFileSync(
    join(bucket.root, "lattices", "lattices.md"),
    "# Lattices and Quadratic Forms\n",
  );

  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: STANDALONE,
    pending: [],
  });
  const sends = await Promise.all(
    ["/zotero", "/zotero/extracted", "/zotero/pdf-only"].map((route) =>
      bucket.request(`/api/items/lattices${route}`, { method: "POST" }),
    ),
  );

  expect(await Promise.all(sends.map(errorKind))).toEqual([
    "already_sent",
    "already_sent",
    "already_sent",
  ]);
});

async function stubbedBucket(
  chain: Record<string, string> = { markdown: "markdown" },
  options: { arxivPlugin?: string; existingPaper?: boolean } = {},
): Promise<{ app: ServedBucket; bucket: Bucket; zotero: ZoteroStub }> {
  const zotero = zoteroStub();
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-send-"));
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: Object.entries(chain).map(([id, mode]) => ({
        id,
        name: `Fixture extractor (${mode})`,
        source_kind: id === options.arxivPlugin ? "arxiv_latex" : "document_structure",
        authoritative: true,
        command: ["sh", extractor, mode, "$pdf", "$output"],
        accepted_inputs: [
          { kind: "pdf", id: "pdf", label: "PDF", limits: [] },
        ],
      })),
    }),
  );
  if (options.existingPaper) {
    await captureBytes(root, {
      bytes: readFileSync(lectureNotes),
      filename: "lattices.pdf",
      pdfUrl: "https://www.math.example.edu/~author/lattices.pdf",
      titleHint: "Lattices and Quadratic Forms",
    });
  }
  const config = loadAppConfig(CONFIG_PATH);
  const app = await serveBucket({
    root,
    zoteroUrl: zotero.url,
    extractionsManifest: manifestPath,
    config: {
      ...config,
      plugins: { ...config.plugins, send_extraction_chain: Object.keys(chain) },
    },
  });
  return {
    app,
    bucket: { root, origin: app.origin, request: app.request },
    zotero,
  };
}

async function json(
  bucket: Bucket,
  method: string,
  path: string,
  body: unknown,
): Promise<Response> {
  return bucket.request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function file(bucket: Bucket, key: string): Promise<void> {
  const collection = await (
    await json(bucket, "POST", "/api/collections", { name: "Quadratic forms" })
  ).json();
  await json(bucket, "POST", "/api/bulk/collections", {
    keys: [key],
    add: [collection.id],
    remove: [],
  });
  await json(bucket, "POST", "/api/bulk/tags", {
    keys: [key],
    add: ["topic:Lattices"],
    remove: [],
  });
  await json(bucket, "POST", `/api/items/${key}/notes`, {
    note: "Section 3 proves the bound.",
  });
}

test("capture, reading, annotation, extraction, filing, Retrieve Metadata and delete write nothing to Zotero", async () => {
  const { bucket, zotero } = await stubbedBucket();
  await capture(bucket, "lattices");
  await capture(bucket, "problems", problemSet);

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
  await file(bucket, "lattices");
  expect(
    (
      await json(bucket, "PUT", "/api/items/lattices/reading", {
        page: 1,
        pages: 2,
        zoom: "automatic",
        edition: (await item(bucket, "lattices"))?.provenance,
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

  expect((await item(bucket, "lattices"))?.extraction.status).not.toBe("none");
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

  await capture(bucket, "problems", problemSet);
  await asked.promise;
  expect((await bucket.request("/read/problems")).status).toBe(200);
  await file(bucket, "problems");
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

const LATTICES_URL = "https://www.math.example.edu/~author/lattices.pdf";

async function send(bucket: Bucket, key: string): Promise<Response> {
  return bucket.request(`/api/items/${key}/zotero`, { method: "POST" });
}

test("Send to Zotero files the new Zotero item in the collection selected in Zotero", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  const sent = SendResponseSchema.parse(body);
  expect(sent.created).toBe(true);
  expect(zotero.items.get(sent.itemKey)?.collections).toEqual(["LATT2345"]);
});

test("Send to Zotero files a work Zotero already holds in the selected collection", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.items.set("HELD2345", {
    key: "HELD2345",
    url: LATTICES_URL,
    collections: ["OLDC2345"],
    fields: {},
    deleted: false,
  });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(SendResponseSchema.parse(body)).toMatchObject({ itemKey: "HELD2345", created: false });
  expect(zotero.items.get("HELD2345")?.collections).toEqual([
    "OLDC2345",
    "LATT2345",
  ]);
});

test("Send to Zotero with the library root selected in Zotero files the item in no collection", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "library_root" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ target: { kind: "library" } });
  const sent = SendResponseSchema.parse(body);
  expect(zotero.items.get(sent.itemKey)?.collections).toEqual([]);
  expect(zotero.writes()).toContain("get_selected_collection");
});

async function sendPdfOnly(bucket: Bucket, key: string): Promise<Response> {
  return bucket.request(`/api/items/${key}/zotero/pdf-only`, { method: "POST" });
}

async function keepOffline(bucket: Bucket, key: string): Promise<void> {
  const collection = await (
    await json(bucket, "POST", "/api/collections", { name: "Offline shelf" })
  ).json();
  expect(
    (await json(bucket, "PATCH", `/api/collections/${collection.id}`, { keepOffline: true }))
      .status,
  ).toBe(200);
  expect(
    (
      await json(bucket, "POST", "/api/bulk/collections", {
        keys: [key],
        add: [collection.id],
        remove: [],
      })
    ).status,
  ).toBe(200);
}

const refusesCollectionName = ({ path }: { path: string }) =>
  path.includes("/collections/LATT2345") ? new Response("Unavailable", { status: 503 }) : null;

test("Send PDF Only retains the paper until the target collection can be named", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");
  const before = await localPaper(bucket, "lattices");
  zotero.refuse = refusesCollectionName;

  const failed = await sendPdfOnly(bucket, "lattices");

  expect(failed.status).toBe(502);
  expect(await errorKind(failed)).toBe("zotero_failed");
  expect(zotero.standalone).toHaveLength(1);
  const attachmentKey = standaloneKey(zotero);
  await expectPaperKept(bucket, "lattices", before);
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: {
      itemKey: attachmentKey,
      pendingCollectionKey: "LATT2345",
      sentAt: expect.any(String),
      method: "standalone_attachment",
      steps: [{ step: "pdf", attachmentKey }],
    },
    pending: [],
  });

  zotero.refuse = null;
  const response = await sendPdfOnly(bucket, "lattices");

  expect(response.status).toBe(200);
  expect(SendResponseSchema.parse(await response.json())).toEqual({
    itemKey: attachmentKey,
    created: false,
    performed: [],
    kept: false,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(zotero.standalone).toHaveLength(1);
  expect(await item(bucket, "lattices")).toBeUndefined();
  expect((await bucket.request("/read/lattices")).status).toBe(404);
});

test("Send PDF Only of a paper that Keep offline holds owes nothing once the target collection is named", async () => {
  const { bucket, zotero } = await stubbedBucket(undefined, { existingPaper: true });
  await keepOffline(bucket, "lattices");
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  const before = await localPaper(bucket, "lattices");
  zotero.refuse = refusesCollectionName;
  expect(await errorKind(await sendPdfOnly(bucket, "lattices"))).toBe("zotero_failed");
  const attachmentKey = standaloneKey(zotero);

  zotero.refuse = null;
  const response = await sendPdfOnly(bucket, "lattices");

  expect(SendResponseSchema.parse(await response.json())).toEqual({
    itemKey: attachmentKey,
    created: false,
    performed: [],
    kept: true,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(zotero.standalone).toHaveLength(1);
  await expectPaperKept(bucket, "lattices", before);
  expect((await item(bucket, "lattices"))?.zotero).toEqual({
    status: "sent",
    record: {
      itemKey: attachmentKey,
      sentAt: expect.any(String),
      method: "standalone_attachment",
      steps: [{ step: "pdf", attachmentKey }],
    },
    pending: [],
  });
});

test("Send PDF Only names the collection selected in Zotero that holds the standalone PDF", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "lattices");

  const response = await sendPdfOnly(bucket, "lattices");

  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(SendResponseSchema.parse(body).itemKey).toBe(standaloneKey(zotero));
});

test("Send PDF Only with the library root selected in Zotero names the library root", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "library_root" };
  await capture(bucket, "lattices");

  const response = await sendPdfOnly(bucket, "lattices");

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ target: { kind: "library" } });
  expect(zotero.standalone).toHaveLength(1);
});

test("Send to Zotero with no Zotero window open says so and makes no Zotero item", async () => {
  const { bucket, zotero } = await stubbedBucket();
  zotero.selection = { kind: "no_window" };
  await capture(bucket, "lattices");

  const response = await send(bucket, "lattices");

  expect(response.status).toBe(502);
  expect(ApiErrorSchema.parse(await response.json()).error).toEqual({
    kind: "zotero_failed",
    message:
      "Zotero refused get_selected_collection (409 Conflict): No Zotero window is open, so no collection is selected.",
  });
  expect(zotero.writes()).not.toContain("import_from_url");
  expect(zotero.items.size).toBe(0);
  expect((await item(bucket, "lattices"))?.zotero).toEqual({ status: "unsent" });
});

const attachesPdf = (request: { path: string; body: Record<string, unknown> | null }) =>
  request.path === "/attach" && String(request.body?.file_name).endsWith(".pdf");

test("a send whose PDF attach fails keeps the Zotero item, and the next send attaches only the PDF", async () => {
  const { bucket, zotero } = await stubbedBucket(undefined, { existingPaper: true });
  await file(bucket, "lattices");
  zotero.refuse = (request) =>
    attachesPdf(request)
      ? refusal(500, "attach_file_to_item", "Disk full", request.body)
      : null;
  const before = await localPaper(bucket, "lattices");

  const failed = await send(bucket, "lattices");

  expect(failed.status).toBe(502);
  expect(ApiErrorSchema.parse(await failed.json()).error).toEqual({
    kind: "zotero_failed",
    message: "Zotero refused attach_file_to_item (500 Internal Server Error): Disk full",
  });
  const [itemKey] = zotero.items.keys();
  const owed = (await item(bucket, "lattices"))?.zotero;
  expect(owed).toMatchObject({ status: "sent", record: { itemKey } });
  expect(owed?.status === "sent" && owed.pending).toContain("pdf");
  await expectPaperKept(bucket, "lattices", before);

  zotero.refuse = null;
  const retried = await send(bucket, "lattices");

  expect(retried.status).toBe(200);
  const retriedBody: unknown = await retried.json();
  expect(retriedBody).toMatchObject({ target: { kind: "earlier_send" } });
  expect(SendResponseSchema.parse(retriedBody)).toMatchObject({
    itemKey,
    created: false,
    performed: ["pdf", "notes"],
  });
  expect(zotero.writes().filter((write) => write === "import_from_url")).toHaveLength(1);
  expect(
    zotero.children(itemKey).filter((child) => child.data.contentType === "application/pdf"),
  ).toHaveLength(1);
  expect(await item(bucket, "lattices")).toBeUndefined();
}, 30_000);

const paper = join(import.meta.dir, "fixtures/arxiv-2609.21174v1.pdf");
const highlightedPaper = join(import.meta.dir, "fixtures/arxiv-2609.21174v1-highlighted.pdf");

const heldPdfs = (zotero: ZoteroStub, itemKey: string): string[] =>
  zotero
    .children(itemKey)
    .filter((child) => child.data.contentType === "application/pdf")
    .map((child) => child.key);

function newestPdf(zotero: ZoteroStub, itemKey: string): string {
  const key = heldPdfs(zotero, itemKey).at(-1);
  if (key === undefined) {
    throw new Error(`Zotero item ${itemKey} holds no PDF`);
  }
  return key;
}

test("a send whose old Zotero PDF cannot be trashed keeps the paper, and the next send trashes only that PDF", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  await capture(bucket, "k3-surfaces", paper);
  const { itemKey } = SendResponseSchema.parse(await (await send(bucket, "k3-surfaces")).json());
  const [replaced] = heldPdfs(zotero, itemKey);
  await capture(bucket, "k3-surfaces", highlightedPaper);
  const before = await localPaper(bucket, "k3-surfaces");
  zotero.refuse = (request) =>
    request.body?.operation === "trash_item"
      ? refusal(500, "trash_item", "Library is read-only", request.body)
      : null;

  const failed = await send(bucket, "k3-surfaces");

  expect(failed.status).toBe(502);
  expect(await errorKind(failed)).toBe("zotero_failed");
  await expectPaperKept(bucket, "k3-surfaces", before);
  const [, attached] = heldPdfs(zotero, itemKey);
  expect(heldPdfs(zotero, itemKey)).toEqual([replaced, attached]);
  const owed = (await item(bucket, "k3-surfaces"))?.zotero;
  expect(owed).toMatchObject({ status: "sent", record: { itemKey } });
  expect(owed?.status === "sent" && owed.pending).toContain("pdf");

  zotero.refuse = null;
  const retried = await send(bucket, "k3-surfaces");

  expect(await retried.json()).toMatchObject({
    itemKey,
    created: false,
    performed: ["pdf"],
    kept: false,
  });
  expect(heldPdfs(zotero, itemKey)).toEqual([attached]);
  expect(zotero.requests.filter(attachesPdf)).toHaveLength(2);
  expect(zotero.items.size).toBe(1);
  expect(zotero.writes().filter((write) => write === "import_from_url")).toHaveLength(2);
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

async function attachInZotero(zotero: ZoteroStub, itemKey: string, pdf: string): Promise<string> {
  const response = await fetch(`${zotero.url}/attach`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item_key: itemKey,
      file_name: "from-another-client.pdf",
      title: "Full Text PDF",
      file_bytes_base64: readFileSync(pdf).toString("base64"),
    }),
  });
  expect(response.status).toBe(200);
  return newestPdf(zotero, itemKey);
}

async function citationOfK3Surfaces(): Promise<{
  bucket: Bucket;
  zotero: ZoteroStub;
  itemKey: string;
}> {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  const itemKey = "HELD2345";
  zotero.items.set(itemKey, {
    key: itemKey,
    url: "https://www.math.example.edu/~author/k3-surfaces.pdf",
    collections: [],
    fields: {},
    deleted: false,
  });
  await capture(bucket, "k3-surfaces", highlightedPaper);
  return { bucket, zotero, itemKey };
}

async function refusedReplacement() {
  const { bucket, zotero, itemKey } = await citationOfK3Surfaces();
  const replaced = await attachInZotero(zotero, itemKey, paper);
  zotero.refuse = (request) =>
    request.body?.operation === "trash_item"
      ? refusal(500, "trash_item", "Library is read-only", request.body)
      : null;
  expect(await errorKind(await send(bucket, "k3-surfaces"))).toBe("zotero_failed");
  zotero.refuse = null;
  const attached = newestPdf(zotero, itemKey);
  expect(heldPdfs(zotero, itemKey)).toEqual([replaced, attached]);
  return { bucket, zotero, itemKey, replaced, attached };
}

async function addHighlight(bucket: Bucket, key: string): Promise<void> {
  const served = await bucket.request(`/pdf/${key}.pdf`);
  const directory = mkdtempSync(join(tmpdir(), "pdf-bucket-highlight-"));
  const [from, to] = [join(directory, "from.pdf"), join(directory, "to.pdf")];
  writeFileSync(from, new Uint8Array(await served.arrayBuffer()));
  const edited = Bun.spawnSync([
    "uv",
    "run",
    "--locked",
    "python",
    join(import.meta.dir, "fixtures/add-highlight.py"),
    from,
    to,
  ]);
  expect(edited.exitCode, edited.stderr.toString()).toBe(0);
  const saved = await bucket.request(`/api/items/${key}/pdf`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/pdf",
      "If-Match": entityTag(served),
    },
    body: new Uint8Array(readFileSync(to)),
  });
  expect(saved.status).toBe(200);
}

test("highlights added after a refused trash reach Zotero with the next send", async () => {
  const { bucket, zotero, itemKey, replaced, attached } = await refusedReplacement();
  await addHighlight(bucket, "k3-surfaces");
  const { served } = await localPaper(bucket, "k3-surfaces");

  const retried = await send(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  const held = heldPdfs(zotero, itemKey);
  expect(held).toHaveLength(1);
  expect([replaced, attached]).not.toContain(held[0]);
  const bytes = String(zotero.requests.filter(attachesPdf).at(-1)?.body?.file_bytes_base64);
  expect(sha256(Buffer.from(bytes, "base64"))).toBe(served);
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

async function zoteroFile(zotero: ZoteroStub, attachmentKey: string): Promise<string> {
  const answer = await fetch(`${zotero.url}/api/users/0/items/${attachmentKey}/file/view/url`);
  return sha256(readFileSync(fileURLToPath(await answer.text())));
}

const LATER_STEPS = {
  markdown: {
    prepare: async (bucket: Bucket) => {
      writeFileSync(join(bucket.root, "k3-surfaces", "k3-surfaces.md"), "# K3 surfaces\n");
    },
    isWrite: ({ path, body }: ZoteroRequest) =>
      path === "/attach" && String(body?.file_name).endsWith("_extracted.md"),
  },
  source: {
    prepare: async (bucket: Bucket) => {
      const directory = join(bucket.root, "k3-surfaces", "k3-surfaces.extraction");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "source.eprint"), Bun.gzipSync(Buffer.from("Native TeX source")));
      writeFileSync(
        join(directory, "metadata.json"),
        JSON.stringify({ sourceKind: "arxiv_latex", authoritative: true }),
      );
    },
    isWrite: ({ path, body }: ZoteroRequest) =>
      path === "/attach" && body?.file_name === "source.eprint",
  },
  notes: {
    prepare: async (bucket: Bucket) => {
      const added = await json(bucket, "POST", "/api/items/k3-surfaces/notes", {
        note: "Section 3 proves the bound.",
      });
      expect(added.status).toBe(200);
    },
    isWrite: ({ body }: ZoteroRequest) => body?.operation === "attach_note",
  },
};

async function sendRefusedAfterPdf(step: keyof typeof LATER_STEPS) {
  const { prepare, isWrite } = LATER_STEPS[step];
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  await capture(bucket, "k3-surfaces", paper);
  await prepare(bucket);
  zotero.refuse = (request) =>
    isWrite(request) ? refusal(500, "write", "Library is read-only", request.body) : null;
  expect(await errorKind(await send(bucket, "k3-surfaces"))).toBe("zotero_failed");
  const [itemKey = ""] = zotero.items.keys();
  expect(heldPdfs(zotero, itemKey)).toHaveLength(1);
  expect((await item(bucket, "k3-surfaces"))?.zotero).toMatchObject({ pending: [step] });
  zotero.refuse = null;
  const accepted = zotero.requests.length;
  const doneOnce = () => zotero.requests.slice(accepted).filter(isWrite).length === 1;
  return { bucket, zotero, itemKey, doneOnce };
}

test.each(["markdown", "source", "notes"] as const)(
  "highlights added after Zotero refused the %s step reach Zotero with the send that removes the paper",
  async (step) => {
    const { bucket, zotero, itemKey, doneOnce } = await sendRefusedAfterPdf(step);
    await addHighlight(bucket, "k3-surfaces");
    const { served } = await localPaper(bucket, "k3-surfaces");

    const retried = await send(bucket, "k3-surfaces");

    expect(retried.status).toBe(200);
    expect(await item(bucket, "k3-surfaces")).toBeUndefined();
    const held = heldPdfs(zotero, itemKey);
    expect(held).toHaveLength(1);
    expect(await zoteroFile(zotero, held[0] ?? "")).toBe(served);
    expect(SendResponseSchema.parse(await retried.json()).performed).toEqual(["pdf", step]);
    expect(doneOnce()).toBe(true);
    expect(zotero.items.size).toBe(1);
    expect(zotero.writes().filter((write) => write === "import_from_url")).toHaveLength(1);
  },
  30_000,
);

test("a send that finishes a refused step of a paper without new highlights attaches no second PDF", async () => {
  const { bucket, zotero, itemKey, doneOnce } = await sendRefusedAfterPdf("notes");
  const held = heldPdfs(zotero, itemKey);

  const retried = await send(bucket, "k3-surfaces");

  expect(SendResponseSchema.parse(await retried.json()).performed).toEqual(["notes"]);
  expect(heldPdfs(zotero, itemKey)).toEqual(held);
  expect(zotero.requests.filter(attachesPdf)).toHaveLength(1);
  expect(doneOnce()).toBe(true);
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("highlights added before Send PDF Only names its collection reach Zotero with the send that removes the paper", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "k3-surfaces", paper);
  zotero.refuse = refusesCollectionName;
  expect(await errorKind(await sendPdfOnly(bucket, "k3-surfaces"))).toBe("zotero_failed");
  await addHighlight(bucket, "k3-surfaces");
  const { served } = await localPaper(bucket, "k3-surfaces");
  zotero.refuse = null;

  const retried = await sendPdfOnly(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
  expect(zotero.standalone).toHaveLength(1);
  expect(await zoteroFile(zotero, zotero.standalone[0]?.key ?? "")).toBe(served);
}, 30_000);

async function unnamedStandalone() {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "k3-surfaces", paper);
  zotero.refuse = refusesCollectionName;
  expect(await errorKind(await sendPdfOnly(bucket, "k3-surfaces"))).toBe("zotero_failed");
  zotero.refuse = null;
  await addHighlight(bucket, "k3-surfaces");
  return { bucket, zotero, sentFirst: zotero.standalone[0]?.key ?? "" };
}

test("an accepted Send PDF Only whose paper is extracted before the next one finishes with the later highlights", async () => {
  const { bucket, zotero, sentFirst } = await unnamedStandalone();
  await LATER_STEPS.markdown.prepare(bucket);
  const { served } = await localPaper(bucket, "k3-surfaces");

  const retried = await sendPdfOnly(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  const [held] = zotero.standalone;
  expect(zotero.standalone).toHaveLength(1);
  expect(held?.key).not.toBe(sentFirst);
  expect(await zoteroFile(zotero, held?.key ?? "")).toBe(served);
  expect(SendResponseSchema.parse(await retried.json())).toEqual({
    itemKey: held?.key ?? "",
    created: true,
    performed: ["pdf"],
    kept: false,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("a standalone PDF that Zotero refuses to trash is trashed by the next Send PDF Only", async () => {
  const { bucket, zotero, sentFirst } = await unnamedStandalone();
  const before = await localPaper(bucket, "k3-surfaces");
  zotero.refuse = (request) =>
    request.body?.operation === "trash_item"
      ? refusal(500, "trash_item", "Library is read-only", request.body)
      : null;

  const refused = await sendPdfOnly(bucket, "k3-surfaces");

  expect(refused.status).toBe(502);
  expect(await errorKind(refused)).toBe("zotero_failed");
  await expectPaperKept(bucket, "k3-surfaces", before);
  expect(zotero.standalone).toHaveLength(2);
  const [, attached] = zotero.standalone;
  const owed = (await item(bucket, "k3-surfaces"))?.zotero;
  expect(owed).toMatchObject({
    status: "sent",
    record: { pendingReplacement: { attachmentKey: attached?.key, replacedKey: sentFirst } },
    pending: ["pdf"],
  });
  zotero.refuse = null;
  expect(await errorKind(await send(bucket, "k3-surfaces"))).toBe("already_sent");
  expect((await item(bucket, "k3-surfaces"))?.zotero).toEqual(owed);

  const retried = await sendPdfOnly(bucket, "k3-surfaces");

  expect(await retried.json()).toMatchObject({
    itemKey: attached?.key,
    created: false,
    performed: ["pdf"],
    kept: false,
    target: { kind: "collection", collectionKey: "LATT2345", collectionName: "Lattices" },
  });
  expect(zotero.standalone.map((child) => child.key)).toEqual([attached?.key]);
  expect(await zoteroFile(zotero, attached?.key ?? "")).toBe(before.served);
  expect(zotero.requests.filter(attachesPdf)).toHaveLength(2);
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("a highlight added while the plugins of Send to Zotero and Extract run reaches Zotero when every plugin fails", async () => {
  const { bucket, zotero } = await stubbedBucket({ slow: "fail-on-release" });
  await capture(bucket, "k3-surfaces", paper);
  const attached = Promise.withResolvers<void>();
  zotero.refuse = (request) => {
    if (attachesPdf(request)) {
      attached.resolve();
    }
    return null;
  };

  const sending = bucket.request("/api/items/k3-surfaces/zotero/extracted", { method: "POST" });
  await attached.promise;
  await addHighlight(bucket, "k3-surfaces");
  const { served } = await localPaper(bucket, "k3-surfaces");
  writeFileSync(join(bucket.root, "extraction-release"), "release");
  const response = await sending;

  expect(response.status).toBe(200);
  const { send: sent, extractions } = SendAndExtractResponseSchema.parse(await response.json());
  expect(extractions.map((outcome) => outcome.status)).toEqual(["failed"]);
  expect(sent.performed).toEqual(["fields", "pdf"]);
  const held = heldPdfs(zotero, sent.itemKey);
  expect(held).toHaveLength(1);
  expect(await zoteroFile(zotero, held[0] ?? "")).toBe(served);
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("the next send after a refused trash keeps the old Zotero PDF when it has more annotations", async () => {
  const { bucket, zotero, itemKey, replaced } = await refusedReplacement();
  zotero.refuse = ({ path }) =>
    path === `/api/users/0/items/${replaced}/children?itemType=annotation`
      ? Response.json([], { headers: { "Total-Results": "2" } })
      : null;

  const retried = await send(bucket, "k3-surfaces");

  expect(retried.status).toBe(200);
  expect(heldPdfs(zotero, itemKey)).toEqual([replaced]);
  expect(await item(bucket, "k3-surfaces")).toBeUndefined();
}, 30_000);

test("a PDF from another client beside a refused replacement is refused and stays", async () => {
  const { bucket, zotero, itemKey, attached } = await refusedReplacement();
  const foreign = await attachInZotero(zotero, itemKey, problemSet);
  const before = await localPaper(bucket, "k3-surfaces");

  const retried = await send(bucket, "k3-surfaces");

  expect(retried.status).toBe(502);
  expect(await errorKind(retried)).toBe("zotero_failed");
  expect(heldPdfs(zotero, itemKey)).toEqual([attached, foreign]);
  await expectPaperKept(bucket, "k3-surfaces", before);
}, 30_000);

test("a send refuses a Zotero item that held several PDFs before it and changes none of them", async () => {
  const { bucket, zotero, itemKey } = await citationOfK3Surfaces();
  const held = [
    await attachInZotero(zotero, itemKey, paper),
    await attachInZotero(zotero, itemKey, problemSet),
  ];
  const before = await localPaper(bucket, "k3-surfaces");

  for (const response of [await send(bucket, "k3-surfaces"), await send(bucket, "k3-surfaces")]) {
    expect(response.status).toBe(502);
    expect(await errorKind(response)).toBe("zotero_failed");
  }

  expect(heldPdfs(zotero, itemKey)).toEqual(held);
  await expectPaperKept(bucket, "k3-surfaces", before);
}, 30_000);

test("Send to Zotero and Extract with every plugin failing sends the PDF and no Markdown", async () => {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail", broken: "fail" });
  await capture(bucket, "lattices");

  const response = await bucket.request("/api/items/lattices/zotero/extracted", {
    method: "POST",
  });

  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions.map((outcome) => [outcome.plugin_id, outcome.status])).toEqual([
    ["quota", "failed"],
    ["broken", "failed"],
  ]);
  expect(sent.send.performed).toEqual(["fields", "pdf"]);
  const children = zotero.children(sent.send.itemKey);
  expect(children.map((child) => child.data.contentType)).toEqual(["application/pdf"]);
}, 30_000);

test("Send to Zotero and Extract attaches the PDF before any plugin runs", async () => {
  const { bucket, zotero } = await stubbedBucket({ markdown: "markdown" }, { existingPaper: true });
  zotero.refuse = (request) =>
    attachesPdf(request)
      ? refusal(500, "attach_file_to_item", "Disk full", request.body)
      : null;

  const response = await bucket.request("/api/items/lattices/zotero/extracted", {
    method: "POST",
  });

  expect(await errorKind(response)).toBe("zotero_failed");
  expect((await item(bucket, "lattices"))?.extraction).toEqual({ status: "none" });
  expect(zotero.writes().filter((write) => write === "attach")).toHaveLength(1);
}, 30_000);

test("Send to Zotero and Extract on a paper with Markdown attaches that Markdown and runs no plugin", async () => {
  const { bucket, zotero } = await stubbedBucket({ markdown: "record" }, { existingPaper: true });
  const markdown = "# Lattices and Quadratic Forms\n\nThe user's own extraction.\n";
  writeFileSync(join(bucket.root, "lattices", "lattices.md"), markdown);

  const response = await bucket.request("/api/items/lattices/zotero/extracted", {
    method: "POST",
  });

  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions).toEqual([]);
  expect(sent.send.performed).toContain("markdown");
  const attached = zotero.requests.filter(
    (request) =>
      request.path === "/attach" && request.body?.file_name === `${sent.send.itemKey}_extracted.md`,
  );
  expect(attached).toHaveLength(1);
  expect(
    Buffer.from(String(attached[0]?.body?.file_bytes_base64), "base64").toString("utf8"),
  ).toBe(markdown);
}, 30_000);

test("Send to Zotero and Extract attaches the downloaded arXiv source archive", async () => {
  const { bucket, zotero } = await stubbedBucket({ broken: "fail" });
  await capture(bucket, "lattices");
  const directory = join(bucket.root, "lattices", "lattices.extraction");
  mkdirSync(directory, { recursive: true });
  const archive = Bun.gzipSync(Buffer.from("Native TeX source"));
  writeFileSync(join(directory, "source.eprint"), archive);
  writeFileSync(join(directory, "metadata.json"), JSON.stringify({ sourceKind: "arxiv_latex", authoritative: true }));
  const response = await bucket.request("/api/items/lattices/zotero/extracted", { method: "POST" });
  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions).toEqual([]);
  const attached = zotero.requests.filter((request) => request.path === "/attach" && request.body?.file_name === "source.eprint");
  expect(attached.map((request) => request.body?.file_bytes_base64)).toEqual([Buffer.from(archive).toString("base64")]);
}, 30_000);

test("Send to Zotero and Extract attaches the arXiv source archive that its chain downloads", async () => {
  const { bucket, zotero } = await stubbedBucket(
    { source: "source" },
    { arxivPlugin: "source", existingPaper: true },
  );
  await keepOffline(bucket, "lattices");
  expect((await item(bucket, "lattices"))?.extraction).toEqual({ status: "none" });

  const response = await bucket.request("/api/items/lattices/zotero/extracted", { method: "POST" });

  expect(response.status).toBe(200);
  const { send: sent, extractions } = SendAndExtractResponseSchema.parse(await response.json());
  expect(extractions.map((outcome) => [outcome.plugin_id, outcome.status])).toEqual([
    ["source", "succeeded"],
  ]);
  expect(sent.performed).toEqual(["fields", "pdf", "source"]);
  const [pdf, source] = zotero.children(sent.itemKey);
  expect(zotero.children(sent.itemKey).map((child) => child.data.filename)).toEqual([
    "lattices.pdf",
    "source.eprint",
  ]);
  const attached = zotero.requests.find(
    (request) => request.path === "/attach" && request.body?.file_name === "source.eprint",
  );
  expect(attached?.body?.file_bytes_base64).toBe(
    readFileSync(join(bucket.root, "lattices", "lattices.extraction", "source.eprint")).toString(
      "base64",
    ),
  );
  expect((await item(bucket, "lattices"))?.zotero).toMatchObject({
    status: "sent",
    record: {
      itemKey: sent.itemKey,
      steps: [
        { step: "fields" },
        { step: "pdf", attachmentKey: pdf?.key },
        { step: "source", attachmentKey: source?.key },
      ],
    },
    pending: [],
  });
  expect(zotero.items.size).toBe(1);
}, 30_000);

test("Send to Zotero and Extract reports source service failure before trying OCR", async () => {
  const { bucket, zotero } = await stubbedBucket({ ocr: "markdown", source: "fail" }, { arxivPlugin: "source" });
  await capture(bucket, "lattices");
  const response = await bucket.request("/api/items/lattices/zotero/extracted", { method: "POST" });
  expect(response.status).toBe(200);
  const sent = SendAndExtractResponseSchema.parse(await response.json());
  expect(sent.extractions.map((outcome) => [outcome.plugin_id, outcome.status])).toEqual([["source", "failed"]]);
  expect(zotero.children(sent.send.itemKey).map((child) => child.data.contentType)).toEqual(["application/pdf"]);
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
  expect((await item(bucket, "lattices"))?.zotero).toEqual({ status: "unsent" });
  expect(zotero.items.size).toBe(0);
  await expectPaperKept(bucket, "lattices", before);
}, 30_000);

test("a send leaves a paper in the library when a Keep offline collection holds it, directly or through a subcollection, and removes any other paper", async () => {
  const { bucket } = await stubbedBucket();
  await capture(bucket, "direct", lectureNotes);
  await capture(bucket, "nested", problemSet);
  await capture(bucket, "outside", join(import.meta.dir, "fixtures/long-notes.pdf"));
  const offline = await (
    await json(bucket, "POST", "/api/collections", { name: "Offline shelf" })
  ).json();
  const shelf = await (
    await json(bucket, "POST", "/api/collections", {
      name: "Lower shelf",
      parentId: offline.id,
    })
  ).json();
  const other = await (
    await json(bucket, "POST", "/api/collections", { name: "Elsewhere" })
  ).json();
  expect(
    (await json(bucket, "PATCH", `/api/collections/${offline.id}`, { keepOffline: true }))
      .status,
  ).toBe(200);
  for (const [key, collection] of [
    ["direct", offline.id],
    ["nested", shelf.id],
    ["outside", other.id],
  ]) {
    await json(bucket, "POST", "/api/bulk/collections", {
      keys: [key],
      add: [collection],
      remove: [],
    });
  }

  const kept = [];
  for (const key of ["direct", "nested", "outside"]) {
    const response = await send(bucket, key);
    expect(response.status).toBe(200);
    kept.push([key, SendResponseSchema.parse(await response.json()).kept]);
  }

  expect(kept).toEqual([
    ["direct", true],
    ["nested", true],
    ["outside", false],
  ]);
  const payload = LibraryPayloadSchema.parse(
    await (await bucket.request("/api/library")).json(),
  );
  expect(payload.items.map((candidate) => candidate.id).sort()).toEqual([
    "direct",
    "nested",
  ]);
  expect((await bucket.request("/read/direct")).status).toBe(200);
  expect((await bucket.request("/read/nested")).status).toBe(200);
  expect((await bucket.request("/read/outside")).status).toBe(404);
}, 30_000);
