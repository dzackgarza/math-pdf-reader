import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CaptureResponseSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ApiErrorSchema, type BucketItem, LibraryPayloadSchema } from "../src/contract/library";
import {
  closedPortUrl,
  EXTRACTIONS_MANIFEST,
  EXTRACTOR,
  type Bucket as ServedBucket,
  serveBucket,
  sha256,
} from "./bucket";
import { captureBytes } from "./store";

const VERSION = readFileSync(join(import.meta.dir, "fixtures/zotero/version.json"));
const ADDON_VERSION = "3.11.2";

export type ZoteroRequest = {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
};

export type ZoteroChild = {
  key: string;
  data: {
    key: string;
    parentItem: string;
    itemType: "attachment" | "note";
    title: string;
    contentType?: string;
    filename?: string;
    note?: string;
    collections?: string[];
  };
};

export type ZoteroItem = {
  key: string;
  url: string;
  collections: string[];
  fields: Record<string, string>;
  deleted: boolean;
};

export type Selection =
  | { kind: "collection"; key: string; name: string }
  | { kind: "library_root" }
  | { kind: "no_window" };

export type ZoteroStub = {
  url: string;
  requests: ZoteroRequest[];
  items: Map<string, ZoteroItem>;
  standalone: ZoteroChild[];
  selection: Selection;
  refuse: ((request: ZoteroRequest) => Response | Promise<Response> | null) | null;
  children(itemKey: string): ZoteroChild[];
  writes(): string[];
  stop(): void;
};

const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function success(operation: string, details: Record<string, unknown>, extra = {}): Response {
  return answer(200, {
    success: true,
    operation,
    stage: "completed",
    version: ADDON_VERSION,
    details,
    ...extra,
  });
}

export function refusal(
  status: number,
  operation: string,
  error: string,
  request: unknown,
): Response {
  return answer(status, {
    success: false,
    operation,
    stage: operation === "attach_file_to_item" ? "attach_endpoint" : "write_endpoint",
    error,
    details: { request },
    version: ADDON_VERSION,
  });
}

function contentType(fileName: string): string {
  if (fileName.endsWith(".pdf")) {
    return "application/pdf";
  }
  if (fileName.endsWith(".md")) {
    return "text/markdown";
  }
  return "application/octet-stream";
}

export function zoteroStub(): ZoteroStub {
  let next = 0;
  const key = () => {
    next += 1;
    let n = next;
    let text = "";
    for (let i = 0; i < 8; i += 1) {
      text = KEY_ALPHABET[n % KEY_ALPHABET.length] + text;
      n = Math.floor(n / KEY_ALPHABET.length);
    }
    return text;
  };
  const children = new Map<string, ZoteroChild[]>();
  const storage = mkdtempSync(join(tmpdir(), "zotero-stub-storage-"));
  const stub: ZoteroStub = {
    url: "",
    requests: [],
    items: new Map(),
    standalone: [],
    selection: { kind: "library_root" },
    refuse: null,
    children: (itemKey) => children.get(itemKey) ?? [],
    writes: () =>
      stub.requests.flatMap((request) => {
        if (request.method !== "POST") {
          return [];
        }
        if (request.path === "/attach") {
          return ["attach"];
        }
        return [String(request.body?.operation)];
      }),
    stop: () => void server.stop(true),
  };
  const selectedCollection = (request: unknown): string | null | Response => {
    switch (stub.selection.kind) {
      case "collection":
        return stub.selection.key;
      case "library_root":
        return null;
      case "no_window":
        return refusal(
          409,
          String((request as { operation?: string }).operation ?? "attach_file_to_item"),
          "No Zotero window is open, so no collection is selected.",
          request,
        );
    }
  };
  const write = (body: Record<string, unknown>): Response => {
    const operation = String(body.operation);
    switch (operation) {
      case "get_selected_collection": {
        const selected = selectedCollection(body);
        if (selected instanceof Response) {
          return selected;
        }
        if (selected === null) {
          return refusal(404, operation, "No Collection selected.", body);
        }
        const name = stub.selection.kind === "collection" ? stub.selection.name : "";
        return success(operation, { collection_key: selected, collection_name: name });
      }
      case "import_from_url": {
        const url = String(body.url);
        const collections = (body.collection_keys as string[] | undefined) ?? [];
        const held = [...stub.items.values()].find((item) => item.url === url && !item.deleted);
        const item = held ?? {
          key: key(),
          url,
          collections: [],
          fields: {},
          deleted: false,
        };
        for (const collection of collections) {
          if (!item.collections.includes(collection)) {
            item.collections.push(collection);
          }
        }
        stub.items.set(item.key, item);
        return answer(200, {
          success: true,
          operation,
          stage: "completed",
          version: ADDON_VERSION,
          item_key: item.key,
          item_id: next,
          method: "page_metadata",
          existing: held !== undefined,
          citation_key: `stub${next}`,
          details: {
            url,
            final_url: url,
            collection_keys: item.collections,
            translator: null,
            attempts: [{ method: "page_metadata", outcome: "identified", message: url }],
            attachment_failures: [],
          },
        });
      }
      case "update_item_fields": {
        const item = stub.items.get(String(body.item_key));
        if (item === undefined) {
          return refusal(404, operation, "Item not found", body);
        }
        item.fields = { ...item.fields, ...(body.fields as Record<string, string>) };
        return success(operation, {
          item_key: item.key,
          field_names: Object.keys(body.fields as object),
        });
      }
      case "attach_note": {
        const parent = String(body.parent_item_key);
        if (!stub.items.has(parent)) {
          return refusal(404, operation, "Item not found", body);
        }
        const noteKey = key();
        const note = String(body.note_text);
        children.set(parent, [
          ...stub.children(parent),
          {
            key: noteKey,
            data: { key: noteKey, parentItem: parent, itemType: "note", title: note, note },
          },
        ]);
        return success(
          operation,
          { parent_item_key: parent, note_length: note.length, title: note },
          { note_key: noteKey, note_id: next },
        );
      }
      case "trash_item": {
        const target = String(body.item_key);
        const item = stub.items.get(target);
        if (item !== undefined) {
          item.deleted = true;
          return success(operation, { item_key: target, item_type: "preprint" });
        }
        if (stub.standalone.some((child) => child.key === target)) {
          stub.standalone = stub.standalone.filter((child) => child.key !== target);
          return success(operation, { item_key: target, item_type: "attachment" });
        }
        for (const [parent, held] of children) {
          if (held.some((child) => child.key === target)) {
            children.set(
              parent,
              held.filter((child) => child.key !== target),
            );
            return success(operation, { item_key: target, item_type: "attachment" });
          }
        }
        return refusal(404, operation, "Item not found", body);
      }
      case "resolve_url":
        return answer(
          422,
          JSON.parse(
            readFileSync(
              join(import.meta.dir, "fixtures/zotero/resolve-unidentified.json"),
              "utf8",
            ),
          ),
        );
      default:
        return refusal(400, operation, `Unsupported operation: ${operation}`, body);
    }
  };
  const attach = (body: Record<string, unknown>): Response => {
    const fileName = String(body.file_name);
    const attachmentKey = key();
    const parent = body.item_key === undefined ? null : (body.item_key as string);
    const child: ZoteroChild = {
      key: attachmentKey,
      data: {
        key: attachmentKey,
        parentItem: parent ?? "",
        itemType: "attachment",
        title: String(body.title),
        contentType: contentType(fileName),
        filename: fileName,
      },
    };
    let collection: string | null = null;
    if (parent === null) {
      const selected = selectedCollection(body);
      if (selected instanceof Response) {
        return selected;
      }
      collection = selected;
      child.data.collections = selected === null ? [] : [selected];
      stub.standalone.push(child);
    } else {
      if (!stub.items.has(parent)) {
        return refusal(404, "attach_file_to_item", `Item not found: ${parent}`, body);
      }
      children.set(parent, [...stub.children(parent), child]);
    }
    writeFileSync(
      join(storage, attachmentKey),
      Buffer.from(String(body.file_bytes_base64), "base64"),
    );
    return answer(200, {
      success: true,
      operation: "attach_file_to_item",
      stage: "completed",
      version: ADDON_VERSION,
      attachment_key: attachmentKey,
      attachment_id: next,
      message: `Attached ${fileName}`,
      handler: "fulltext-attach",
      details: {
        parent_item_key: parent,
        collection_key: collection,
        file_path: null,
        source_mode: "bytes",
        title: String(body.title),
      },
    });
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(incoming) {
      const url = new URL(incoming.url);
      const request: ZoteroRequest = {
        method: incoming.method,
        path: url.pathname + url.search,
        body: incoming.method === "POST" ? await incoming.json() : null,
      };
      stub.requests.push(request);
      const refused = await stub.refuse?.(request);
      if (refused instanceof Response) {
        return refused;
      }
      if (request.method === "GET" && url.pathname === "/version") {
        return new Response(VERSION, { headers: { "Content-Type": "application/json" } });
      }
      if (request.method === "POST" && url.pathname === "/write") {
        return write(request.body ?? {});
      }
      if (request.method === "POST" && url.pathname === "/attach") {
        return attach(request.body ?? {});
      }
      const collection = url.pathname.match(/^\/api\/users\/0\/collections\/([^/]+)$/);
      if (request.method === "GET" && collection !== null) {
        const { selection } = stub;
        if (selection.kind === "collection" && selection.key === collection[1]) {
          return answer(200, {
            key: selection.key,
            data: { key: selection.key, name: selection.name, parentCollection: false },
          });
        }
        return new Response("Not found\n", {
          status: 404,
          headers: { "Content-Type": "text/plain" },
        });
      }
      const viewed = url.pathname.match(/^\/api\/users\/0\/items\/([^/]+)\/file\/view\/url$/);
      if (request.method === "GET" && viewed !== null) {
        return new Response(pathToFileURL(join(storage, viewed[1])).href, {
          headers: { "Content-Type": "text/plain" },
        });
      }
      if (request.method === "GET" && url.pathname === "/api/users/0/items") {
        const keys = (url.searchParams.get("itemKey") ?? "").split(",");
        const held = [...stub.standalone, ...[...children.values()].flat()].filter((child) =>
          keys.includes(child.key),
        );
        return answer(200, held, { "Total-Results": String(held.length) });
      }
      const read = url.pathname.match(/^\/api\/users\/0\/items\/([^/]+)\/children$/);
      if (request.method === "GET" && read !== null) {
        const itemType = url.searchParams.get("itemType");
        const held = stub
          .children(read[1])
          .filter((child) => itemType === null || child.data.itemType === itemType);
        return answer(200, held, { "Total-Results": String(held.length) });
      }
      return new Response("No endpoint found\n", {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      });
    },
  });
  stub.url = server.url.origin;
  return stub;
}

export const lectureNotesPath = join(import.meta.dir, "fixtures/lecture-notes.pdf");

export const problemSetPath = join(import.meta.dir, "fixtures/problem-set.pdf");

export type SendBucket = {
  root: string;
  origin: string;
  request: (path: string, init?: RequestInit) => Promise<Response>;
};

export async function capture(
  bucket: SendBucket,
  key: string,
  pdf: string = lectureNotesPath,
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
      await (await bucket.request("/capture-bytes", { method: "POST", body: form })).json(),
    ),
  ).toMatchObject({ key, existing: false });
}

export async function libraryItem(
  bucket: SendBucket,
  key: string,
): Promise<BucketItem | undefined> {
  const payload = LibraryPayloadSchema.parse(await (await bucket.request("/api/library")).json());
  return payload.items.find((candidate) => candidate.id === key);
}

export async function errorKind(response: Response): Promise<string> {
  return ApiErrorSchema.parse(await response.json()).error.kind;
}

export function entityTag(response: Response): string {
  const tag = response.headers.get("ETag");
  if (tag === null) {
    throw new Error("the PDF has no entity tag");
  }
  return tag;
}

export async function localPaper(bucket: SendBucket, key: string) {
  const served = await bucket.request(`/pdf/${key}.pdf`);
  const filed = await libraryItem(bucket, key);
  return {
    served: sha256(new Uint8Array(await served.arrayBuffer())),
    stored: sha256(readFileSync(join(bucket.root, key, `${key}.pdf`))),
    collections: filed?.collections,
    tags: filed?.tags,
    notes: filed?.notes.map((note) => note.note),
  };
}

export async function expectPaperKept(
  bucket: SendBucket,
  key: string,
  before: Awaited<ReturnType<typeof localPaper>>,
): Promise<void> {
  expect(await localPaper(bucket, key)).toEqual(before);
  expect((await bucket.request(`/read/${key}`)).status).toBe(200);
}

export async function stubbedBucket(
  chain: Record<string, string> = { markdown: "markdown" },
  options: { arxivPlugin?: string; existingPaper?: boolean } = {},
): Promise<{ app: ServedBucket; bucket: SendBucket; zotero: ZoteroStub }> {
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
        command: ["sh", EXTRACTOR, mode, "$pdf", "$output"],
        accepted_inputs: [{ kind: "pdf", id: "pdf", label: "PDF", limits: [] }],
      })),
    }),
  );
  if (options.existingPaper === true) {
    await captureBytes(root, {
      bytes: readFileSync(lectureNotesPath),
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

export async function sendJson(
  bucket: SendBucket,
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

export async function filePaper(bucket: SendBucket, key: string): Promise<void> {
  const collection = await (
    await sendJson(bucket, "POST", "/api/collections", { name: "Quadratic forms" })
  ).json();
  await sendJson(bucket, "POST", "/api/bulk/collections", {
    keys: [key],
    add: [collection.id],
    remove: [],
  });
  await sendJson(bucket, "POST", "/api/bulk/tags", {
    keys: [key],
    add: ["topic:Lattices"],
    remove: [],
  });
  await sendJson(bucket, "POST", `/api/items/${key}/notes`, {
    note: "Section 3 proves the bound.",
  });
}

export async function send(bucket: SendBucket, key: string): Promise<Response> {
  return bucket.request(`/api/items/${key}/zotero`, { method: "POST" });
}

export async function sendPdfOnly(bucket: SendBucket, key: string): Promise<Response> {
  return bucket.request(`/api/items/${key}/zotero/pdf-only`, { method: "POST" });
}

export async function keepOffline(bucket: SendBucket, key: string): Promise<void> {
  const collection = await (
    await sendJson(bucket, "POST", "/api/collections", { name: "Offline shelf" })
  ).json();
  expect(
    (await sendJson(bucket, "PATCH", `/api/collections/${collection.id}`, { keepOffline: true }))
      .status,
  ).toBe(200);
  expect(
    (
      await sendJson(bucket, "POST", "/api/bulk/collections", {
        keys: [key],
        add: [collection.id],
        remove: [],
      })
    ).status,
  ).toBe(200);
}

export const refusesCollectionName = ({ path }: { path: string }) =>
  path.includes("/collections/LATT2345") ? new Response("Unavailable", { status: 503 }) : null;

export const attachesPdf = (request: { path: string; body: Record<string, unknown> | null }) =>
  request.path === "/attach" && String(request.body?.file_name).endsWith(".pdf");

export const paper = join(import.meta.dir, "fixtures/arxiv-2609.21174v1.pdf");

export const highlightedPaper = join(
  import.meta.dir,
  "fixtures/arxiv-2609.21174v1-highlighted.pdf",
);

export const heldPdfs = (zotero: ZoteroStub, itemKey: string): string[] =>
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

export async function attachInZotero(
  zotero: ZoteroStub,
  itemKey: string,
  pdf: string,
): Promise<string> {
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

export async function citationOfK3Surfaces(): Promise<{
  bucket: SendBucket;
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

export async function refusedReplacement() {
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

export async function addHighlight(bucket: SendBucket, key: string): Promise<void> {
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

export async function zoteroFile(zotero: ZoteroStub, attachmentKey: string): Promise<string> {
  const answer = await fetch(`${zotero.url}/api/users/0/items/${attachmentKey}/file/view/url`);
  return sha256(readFileSync(fileURLToPath(await answer.text())));
}

export async function unnamedStandalone() {
  const { bucket, zotero } = await stubbedBucket({ quota: "fail" });
  zotero.selection = { kind: "collection", key: "LATT2345", name: "Lattices" };
  await capture(bucket, "k3-surfaces", paper);
  zotero.refuse = refusesCollectionName;
  expect(await errorKind(await sendPdfOnly(bucket, "k3-surfaces"))).toBe("zotero_failed");
  zotero.refuse = null;
  await addHighlight(bucket, "k3-surfaces");
  return { bucket, zotero, sentFirst: zotero.standalone[0]?.key ?? "" };
}

export const LATER_STEPS = {
  markdown: {
    prepare: async (bucket: SendBucket) => {
      writeFileSync(join(bucket.root, "k3-surfaces", "k3-surfaces.md"), "# K3 surfaces\n");
    },
    isWrite: ({ path, body }: ZoteroRequest) =>
      path === "/attach" && String(body?.file_name).endsWith("_extracted.md"),
  },
  source: {
    prepare: async (bucket: SendBucket) => {
      const directory = join(bucket.root, "k3-surfaces", "k3-surfaces.extraction");
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "source.eprint"),
        Bun.gzipSync(Buffer.from("Native TeX source")),
      );
      writeFileSync(
        join(directory, "metadata.json"),
        JSON.stringify({ sourceKind: "arxiv_latex", authoritative: true }),
      );
    },
    isWrite: ({ path, body }: ZoteroRequest) =>
      path === "/attach" && body?.file_name === "source.eprint",
  },
  notes: {
    prepare: async (bucket: SendBucket) => {
      const added = await sendJson(bucket, "POST", "/api/items/k3-surfaces/notes", {
        note: "Section 3 proves the bound.",
      });
      expect(added.status).toBe(200);
    },
    isWrite: ({ body }: ZoteroRequest) => body?.operation === "attach_note",
  },
};

const zoteroUrl = closedPortUrl();

export async function emptyBucket(): Promise<SendBucket> {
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
