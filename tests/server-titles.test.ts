import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { z } from "zod";
import { CaptureResponseSchema, MetadataEventSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import {
  ArxivPromotionResponseSchema,
  ArxivSearchResponseSchema,
  FolderImportResponseSchema,
  LibraryPayloadSchema,
  type RetrieveMetadataOutcome,
  RetrieveMetadataResponseSchema,
} from "../src/contract/library";
import {
  type Bucket,
  type BucketOptions,
  closedPortUrl,
  serveBucket,
  subscribeEvents,
} from "./bucket";

const fixtures = join(import.meta.dir, "fixtures");
const arxivPdf = readFileSync(join(fixtures, "arxiv-2609.21174v1.pdf"));
const lectureNotes = readFileSync(join(fixtures, "lecture-notes.pdf"));
const resolvedArxiv = readFileSync(join(fixtures, "zotero/resolve-arxiv.json"), "utf8");
const unidentified = readFileSync(join(fixtures, "zotero/resolve-unidentified.json"), "utf8");
const version = readFileSync(join(fixtures, "zotero/version.json"), "utf8");

const arxiv = "https://arxiv.org/pdf/2609.21174v1";

const ResolveRequestSchema = z.strictObject({
  operation: z.literal("resolve_url"),
  url: z.url(),
});

const resolved: string[] = [];
const zotero = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const headers = { "Content-Type": "application/json" };
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/version") {
      return new Response(version, { headers });
    }
    if (request.method !== "POST" || pathname !== "/write") {
      return new Response("not the write API", { status: 404 });
    }
    const { url } = ResolveRequestSchema.parse(await request.json());
    resolved.push(url);
    if (url === arxiv) {
      return new Response(resolvedArxiv, { headers });
    }
    return new Response(unidentified, { status: 422, headers });
  },
});
afterAll(() => zotero.stop(true));
const zoteroDown = closedPortUrl();
const extractionsManifest = join(
  mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-")),
  "extractions.json",
);
writeFileSync(
  extractionsManifest,
  JSON.stringify({
    plugins: [
      {
        id: "source",
        name: "arXiv source",
        source_kind: "arxiv_latex",
        authoritative: true,
        command: ["pdfbucket-arxiv-source", "$pdf", "$output", zoteroDown],
        accepted_inputs: [
          { kind: "pdf", id: "pdf", label: "PDF", limits: [{ kind: "source", value: "arxiv" }] },
        ],
      },
    ],
  }),
);
const NOT_RUNNING = {
  status: "zotero_unavailable",
  message: "Zotero is not running: start Zotero",
} as const;

async function bucket(root: string, zoteroUrl: string, config?: BucketOptions["config"]) {
  const app = await serveBucket({ root, zoteroUrl, extractionsManifest, config });
  const events = await subscribeEvents(app);
  return { ...app, metadata: () => events.next("metadata", MetadataEventSchema) };
}

type Subscribed = Awaited<ReturnType<typeof bucket>>;

async function capture(
  app: Subscribed,
  bytes: Buffer,
  filename: string,
  pdfUrl: string,
  titleHint: string,
) {
  const form = new FormData();
  form.set("pdf", new File([new Uint8Array(bytes)], filename, { type: "application/pdf" }));
  form.set("pdf_url", pdfUrl);
  form.set("title_hint", titleHint);
  const response = await app.request("/capture-bytes", { method: "POST", body: form });
  expect(response.status).toBe(200);
  return CaptureResponseSchema.parse(await response.json());
}

async function item(app: Bucket, key: string) {
  const payload = LibraryPayloadSchema.parse(await (await app.request("/api/library")).json());
  const found = payload.items.find((candidate) => candidate.id === key);
  if (found === undefined) {
    throw new Error(`the library lists no item ${key}`);
  }
  return found;
}

async function retrieve(app: Bucket, key: string) {
  const response = await app.request(`/api/items/${key}/metadata`, { method: "POST" });
  expect(response.status).toBe(200);
  return RetrieveMetadataResponseSchema.parse(await response.json());
}

async function readerMeta(app: Bucket, key: string, name: string) {
  const { document } = parseHTML(await (await app.request(`/read/${key}`)).text());
  return [...document.querySelectorAll(`meta[name="${name}"]`)].map((meta) =>
    meta.getAttribute("content"),
  );
}

const ARXIV_AUTHORS = [
  "Maria Fernanda Zordan Bonini",
  "Robson Ricardo de Araujo",
  "Antonio Aparecido de Andrade",
  "Jéfferson Luiz Rocha Bastos",
];

const notes = "https://www.math.example.edu/~author/notes.pdf";

test("an arXiv capture takes the title, authors, year and abstract Zotero resolves for its PDF URL", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-titles-"));
  const app = await bucket(root, zotero.url.origin);
  const captured = await capture(app, arxivPdf, "2609.21174v1", arxiv, "View PDF");

  expect(await app.metadata()).toEqual({
    key: captured.key,
    outcome: {
      status: "resolved",
      method: "pdf_recognition",
      title: "On The Cyclicity of Algebraic Lattices",
    },
  });
  expect(resolved).toContain(arxiv);
  const reread = await bucket(root, zoteroDown);
  const listed = await item(reread, "2609.21174v1");
  expect([listed.title, listed.titleSource]).toEqual([
    "On The Cyclicity of Algebraic Lattices",
    "resolver",
  ]);
  expect(listed.provenance.title_hint).toBe("View PDF");
  expect(listed.authors).toEqual(ARXIV_AUTHORS);
  expect(listed.year).toBe(2026);
  expect(listed.abstract).toStartWith(
    "This work presents theoretical advances in the study of cyclic and quasi-cyclic lattices.",
  );
  expect(await readerMeta(reread, "2609.21174v1", "citation_title")).toEqual([
    "On The Cyclicity of Algebraic Lattices",
  ]);
  expect(await readerMeta(reread, "2609.21174v1", "citation_author")).toEqual(ARXIV_AUTHORS);
});

test("with Zotero down, a capture succeeds, reports that Zotero is not running, and falls back to the PDF's own title, then to the hint", async () => {
  const app = await bucket(mkdtempSync(join(tmpdir(), "pdf-bucket-titles-")), zoteroDown);
  await capture(app, arxivPdf, "2609.21174v1", arxiv, "View PDF");
  await capture(app, lectureNotes, "notes.pdf", notes, "Lecture notes on lattices");

  const outcomes = [await app.metadata(), await app.metadata()];
  expect(outcomes).toContainEqual({ key: "2609.21174v1", outcome: NOT_RUNNING });
  expect(outcomes).toContainEqual({ key: "notes", outcome: NOT_RUNNING });
  const fromPdf = await item(app, "2609.21174v1");
  const fromHint = await item(app, "notes");
  expect([fromPdf.title, fromPdf.titleSource]).toEqual([
    "On The Cyclicity of Algebraic Lattices",
    "pdf-metadata",
  ]);
  expect([fromHint.title, fromHint.titleSource]).toEqual([
    "Lecture notes on lattices",
    "capture-hint",
  ]);
  expect(fromPdf.authors).toEqual(ARXIV_AUTHORS);
  expect(fromHint.authors).toEqual([]);
});

test("Retrieve metadata resolves an item captured while Zotero was down", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-titles-"));
  const offline = await bucket(root, zoteroDown);
  await capture(offline, arxivPdf, "2609.21174v1", arxiv, "View PDF");
  await offline.metadata();
  await offline.stop();
  const online = await bucket(root, zotero.url.origin);

  const retrieved = await retrieve(online, "2609.21174v1");

  expect(retrieved.outcome).toEqual({
    status: "resolved",
    method: "pdf_recognition",
    title: "On The Cyclicity of Algebraic Lattices",
  });
  expect([retrieved.item.title, retrieved.item.titleSource, retrieved.item.year]).toEqual([
    "On The Cyclicity of Algebraic Lattices",
    "resolver",
    2026,
  ]);
  expect(await item(online, "2609.21174v1")).toEqual(retrieved.item);
});

test("Retrieve metadata with Zotero down says to start Zotero and keeps the title the item had", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-titles-"));
  const online = await bucket(root, zotero.url.origin);
  await capture(online, arxivPdf, "2609.21174v1", arxiv, "View PDF");
  await online.metadata();

  const retrieved = await retrieve(await bucket(root, zoteroDown), "2609.21174v1");

  expect(retrieved.outcome).toEqual(NOT_RUNNING);
  expect([retrieved.item.title, retrieved.item.titleSource]).toEqual([
    "On The Cyclicity of Algebraic Lattices",
    "resolver",
  ]);
});

test("Retrieve metadata on a source no Zotero method identifies reports each method's attempt; an unknown key is not found", async () => {
  const app = await bucket(mkdtempSync(join(tmpdir(), "pdf-bucket-titles-")), zotero.url.origin);
  await capture(app, lectureNotes, "notes.pdf", notes, "Lecture notes on lattices");
  await app.metadata();

  const retrieved = await retrieve(app, "notes");

  expect(retrieved.outcome).toEqual({
    status: "unidentified",
    attempts: [
      {
        method: "pdf_recognition",
        outcome: "no_match",
        message: "the recognizer produced no parent item (see the Zotero debug log)",
      },
      { method: "identifier", outcome: "no_match", message: "no DOI, ISBN or arXiv ID found" },
    ],
  });
  expect([retrieved.item.title, retrieved.item.titleSource]).toEqual([
    "Lecture notes on lattices",
    "capture-hint",
  ]);
  expect((await app.request(`/api/items/missing/metadata`, { method: "POST" })).status).toBe(404);
});

test("a folder import asks Zotero to resolve the bucket's own URL for the stored PDF", async () => {
  const app = await bucket(mkdtempSync(join(tmpdir(), "pdf-bucket-titles-")), zotero.url.origin);
  const folder = mkdtempSync(join(tmpdir(), "pdf-bucket-titles-folder-"));
  copyFileSync(join(fixtures, "lecture-notes.pdf"), join(folder, "notes.pdf"));

  const response = await app.request("/api/import-folder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: folder }),
  });

  expect(response.status).toBe(200);
  const [file] = FolderImportResponseSchema.parse(await response.json()).files;
  if (file?.status !== "stored") {
    throw new Error(`the folder's PDF was not stored: ${JSON.stringify(file)}`);
  }
  const { key, outcome } = await app.metadata();
  expect([key, outcome.status]).toEqual([file.key, "unidentified"]);
  expect(resolved).toContain(`${app.origin}/pdf/${file.key}.pdf`);
});

test("an existing PDF's capture runs no Retrieve metadata", async () => {
  const app = await bucket(mkdtempSync(join(tmpdir(), "pdf-bucket-titles-")), zoteroDown);
  const first = await capture(app, lectureNotes, "notes.pdf", arxiv, "View PDF");

  const again = await capture(
    app,
    lectureNotes,
    "other-name.pdf",
    "https://mirror.example.org/notes.pdf",
    "View PDF",
  );

  const third = await capture(app, arxivPdf, "2609.21174v1", arxiv, "View PDF");

  expect([again.existing, again.key]).toEqual([true, first.key]);
  expect((await app.metadata()).key).toBe(first.key);
  expect((await app.metadata()).key).toBe(third.key);
});

function heldZotero(answer: string, status = 200) {
  const requests = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
  let received = 0;
  const reply = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const headers = { "Content-Type": "application/json" };
      if (new URL(request.url).pathname === "/version") {
        return new Response(version, { headers });
      }
      const { url } = ResolveRequestSchema.parse(await request.json());
      requests[received++]?.resolve(url);
      await reply.promise;
      return new Response(answer, { status, headers });
    },
  });
  return {
    url: server.url.origin,
    asked: requests[0].promise,
    askedAgain: requests[1].promise,
    release: () => reply.resolve(),
    stop: () => server.stop(true),
  };
}

test.each<
  [reply: string, answer: string, status: number, ownOutcome: RetrieveMetadataOutcome["status"]]
>([
  ["a resolved", resolvedArxiv, 200, "error"],
  ["an unidentified", unidentified, 422, "unidentified"],
])(
  "%s Zotero reply for the old edition leaves a promoted paper's arXiv metadata in place",
  async (_reply, answer, status, ownOutcome) => {
    const late = heldZotero(answer, status);
    const publisher = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/query") {
          return new Response(
            '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2301.01235v1</id><title>Promotion Notes</title><author><name>An Author</name></author></entry></feed>',
          );
        }
        if (pathname === "/pdf/2301.01235v1") {
          return new Response(new Uint8Array(readFileSync(join(fixtures, "problem-set.pdf"))));
        }
        return new Response("not published", { status: 404 });
      },
    });
    const at = (path: string) => publisher.url.origin + path;
    const app = await bucket(mkdtempSync(join(tmpdir(), "pdf-bucket-titles-")), late.url, {
      ...loadAppConfig(CONFIG_PATH),
      arxiv: {
        api_url: at("/api/query"),
        abs_url: at("/abs/"),
        pdf_url: at("/pdf/"),
        e_print_url: at("/e-print/"),
        request_interval_seconds: 0,
      },
    });
    try {
      const { key } = await capture(
        app,
        lectureNotes,
        "notes.pdf",
        notes,
        "Notes on promotion, a draft",
      );
      expect(await late.asked).toBe(notes);
      expect((await item(app, key)).title).toBe("Notes on promotion, a draft");
      const ownRequest = app.request(`/api/items/${key}/metadata`, { method: "POST" });
      expect(await late.askedAgain).toBe(notes);
      const search = await app.request(`/api/items/${key}/arxiv`, { method: "POST" });
      const { matches } = ArxivSearchResponseSchema.parse(await search.json());
      const promoted = await app.request(`/api/items/${key}/arxiv/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(matches[0]),
      });
      expect(promoted.status, await promoted.clone().text()).toBe(200);
      expect(ArxivPromotionResponseSchema.parse(await promoted.json()).key).toBe(key);
      const edition = await item(app, key);
      expect(edition.title).toBe("Promotion Notes");
      expect(edition.authors).toEqual(["An Author"]);
      const bytes = await (await app.request(`/pdf/${key}.pdf`)).bytes();

      late.release();
      const { outcome } = RetrieveMetadataResponseSchema.parse(await (await ownRequest).json());
      const next = await capture(app, arxivPdf, "2609.21174v1", arxiv, "View PDF");

      expect((await app.metadata()).key).toBe(next.key);
      const listed = await item(app, key);
      expect(listed.title).toBe("Promotion Notes");
      expect(listed.authors).toEqual(["An Author"]);
      expect(listed.provenance).toEqual(edition.provenance);
      expect(await readerMeta(app, key, "citation_title")).toEqual(["Promotion Notes"]);
      expect(await (await app.request(`/pdf/${key}.pdf`)).bytes()).toEqual(bytes);
      expect(outcome.status).toBe(ownOutcome);
    } finally {
      late.stop();
      publisher.stop(true);
      await app.stop();
    }
  },
  30_000,
);

test("a Zotero reply after an annotation save enriches the same edition and keeps the annotation", async () => {
  const late = heldZotero(resolvedArxiv);
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-titles-"));
  const app = await bucket(root, late.url);
  const python = async (script: string, ...args: string[]) => {
    const run = Bun.spawn(["uv", "run", "--locked", "python", "-c", script, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [printed, error] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    if ((await run.exited) !== 0) {
      throw new Error(error);
    }
    return printed.trim();
  };
  try {
    const { key } = await capture(app, lectureNotes, "notes.pdf", notes, "View PDF");
    expect(await late.asked).toBe(notes);
    const stored = join(root, key, `${key}.pdf`);
    const etag = (await app.request(`/pdf/${key}.pdf`)).headers.get("ETag");
    if (etag === null) {
      throw new Error("the PDF has no entity tag");
    }
    const annotated = join(mkdtempSync(join(tmpdir(), "pdf-bucket-annotated-")), "annotated.pdf");
    await python(
      "import pikepdf,sys; p=pikepdf.open(sys.argv[1]); n=pikepdf.Name; p.pages[0].Annots=p.make_indirect(pikepdf.Array([p.make_indirect(pikepdf.Dictionary(Type=n.Annot,Subtype=n.Highlight,Rect=[72,700,300,714],QuadPoints=[72,714,300,714,72,700,300,700],Contents='the main theorem'))])); p.save(sys.argv[2])",
      stored,
      annotated,
    );
    const saved = await app.request(`/api/items/${key}/pdf`, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf", "If-Match": etag },
      body: new Uint8Array(readFileSync(annotated)),
    });
    expect(saved.status, await saved.clone().text()).toBe(200);

    late.release();
    const { outcome } = await app.metadata();

    expect(outcome.status).toBe("resolved");
    const listed = await item(app, key);
    expect([listed.title, listed.authors]).toEqual([
      "On The Cyclicity of Algebraic Lattices",
      ARXIV_AUTHORS,
    ]);
    expect(
      await python(
        "import pikepdf,sys; p=pikepdf.open(sys.argv[1]); print(p.pages[0].Annots[0].Contents)",
        stored,
      ),
    ).toBe("the main theorem");
  } finally {
    late.stop();
    await app.stop();
  }
}, 30_000);
