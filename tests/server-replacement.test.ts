import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ArxivPromotionResponseSchema, ArxivSearchResponseSchema } from "../src/contract/library";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  listItems,
  problemSet,
  recordMetadata,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("confident arXiv replacement keeps one filed paper and is idempotent", async () => {
  served.set("/notes/promotion.pdf", lectureNotes);
  served.set("/pdf/1234.5678v1", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const { root, request, capture, library, item } = await bucket(null, localArxiv);
  await capture(lectureNotes, "000-original", at("/notes/promotion.pdf"));
  await recordMetadata(root, "000-original", "resolver", {
    title: "Promotion Notes",
    authors: ["An Author"],
    year: 2024,
  });
  const originalBefore = (await listItems(root, ["000-original"]))[0]?.provenance;
  expect(originalBefore).toBeDefined();
  const document = join(root, "000-original");
  writeFileSync(join(document, "000-original.md"), "# Superseded PDF extraction\n");
  mkdirSync(join(document, "research"));
  writeFileSync(join(document, "research", "catalog.json"), '{"subject":"lattice"}');
  expect(
    (
      await request("POST", "/api/items/000-original/mirrors", {
        url: at("/mirror/promotion.pdf"),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request("POST", "/api/bulk/tags", {
        keys: ["000-original"],
        add: ["research"],
        remove: [],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request("PUT", "/api/items/000-original/reading", {
        page: 1,
        pages: 2,
        zoom: "automatic",
        edition: originalBefore,
      })
    ).status,
  ).toBe(200);

  const search = ArxivSearchResponseSchema.parse(
    await (await request("POST", "/api/items/000-original/arxiv")).json(),
  );
  const candidate = search.matches[0];
  expect(candidate).toBeDefined();
  const [firstResponse, secondResponse] = await Promise.all([
    request("POST", "/api/items/000-original/arxiv/promote", candidate),
    request("POST", "/api/items/000-original/arxiv/promote", candidate),
  ]);
  const results = [
    ArxivPromotionResponseSchema.parse(await firstResponse.json()),
    ArxivPromotionResponseSchema.parse(await secondResponse.json()),
  ];
  const first = results.find((result) => !result.existing);
  const second = results.find((result) => result.existing);
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  if (first === undefined || second === undefined) throw new Error("promotion was not idempotent");
  expect(first.existing).toBe(false);
  expect(first.sourceLineage.originalKey).toBe("000-original");
  expect(first.sourceLineage.preferredKey).toBe(first.key);

  const preferred = await item(first.key);
  expect(first.key).toBe("000-original");
  expect(preferred.sourceLineage?.originalProvenance).toEqual(originalBefore);
  expect(preferred.provenance.pdf_url).toBe(
    "https://arxiv.org/pdf/1234.5678v1",
  );
  expect(preferred.mirrors.map((mirror) => mirror.url)).toContain(
    at("/mirror/promotion.pdf"),
  );
  expect(preferred.tags).toContain("research");
  expect(preferred.reading).toMatchObject({
    status: "viewed",
    page: 1,
    pages: 2,
  });
  expect((await library()).items.map((entry) => entry.id)).toEqual([
    "000-original",
  ]);
  expect(
    readFileSync(join(root, "000-original", "000-original.pdf")),
  ).not.toEqual(lectureNotes);
  expect(existsSync(join(document, "000-original.md"))).toBe(false);
  expect(readFileSync(join(document, "research", "catalog.json"), "utf8")).toBe(
    '{"subject":"lattice"}',
  );

  expect(second).toMatchObject({ existing: true, key: first.key });
  expect((await library()).items.map((entry) => entry.id)).toEqual([
    "000-original",
  ]);
});

test("a long paper key can be replaced without exceeding filesystem name limits", async () => {
  served.set("/pdf/1234.5678v1", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const { root, request, capture, library } = await bucket(null, localArxiv);
  const key = `long-${"x".repeat(115)}`;
  await capture(lectureNotes, key, at("/notes/long.pdf"));
  const candidate = await discoveredCandidate(root, key, request);
  const response = await request(
    "POST",
    `/api/items/${key}/arxiv/promote`,
    candidate,
  );
  expect(response.status).toBe(200);
  expect(ArxivPromotionResponseSchema.parse(await response.json()).key).toBe(
    key,
  );
  expect((await library()).items.map((paper) => paper.id)).toEqual([key]);
});

test("promotion preserves a distinct arXiv item even when its original bytes match", async () => {
  served.set("/pdf/1234.5678v1", lectureNotes);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const { root, request, capture, item, library } = await bucket(
    null,
    localArxiv,
  );
  await capture(lectureNotes, "same-bytes", at("/notes/same-bytes.pdf"));
  const original = (await item("same-bytes")).provenance;
  const candidate = await discoveredCandidate(root, "same-bytes", request);
  const response = await request(
    "POST",
    "/api/items/same-bytes/arxiv/promote",
    candidate,
  );
  expect(response.status).toBe(200);
  const promoted = ArxivPromotionResponseSchema.parse(await response.json());
  expect(promoted.key).toBe("same-bytes");
  expect((await item("same-bytes")).sourceLineage?.originalProvenance).toEqual(
    original,
  );
  expect((await item(promoted.key)).provenance.pdf_url).toBe(
    "https://arxiv.org/pdf/1234.5678v1",
  );
  expect((await library()).items).toHaveLength(1);
});

test("a promoted item is eligible for version-matched arXiv source extraction", async () => {
  const source = gzipSync(
    Buffer.from(
      "\\documentclass{article}\\begin{document}Promoted source.\\end{document}",
    ),
  );
  served.set("/pdf/1234.5678v1", problemSet);
  served.set("/e-print/1234.5678v1", new Uint8Array(source));
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const manifest = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-promotion-manifest-")),
    "extractions.json",
  );
  writeFileSync(
    manifest,
    JSON.stringify({
      plugins: [
        {
          id: "arxiv-source",
          name: "arXiv LaTeX source",
          source_kind: "arxiv_latex",
          authoritative: true,
          command: [
            "pdfbucket-arxiv-source",
            "$pdf",
            "$output",
            publisher.url.origin,
          ],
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
  const { root, request, capture, item } = await bucket(
    null,
    localArxiv,
    manifest,
  );
  await capture(
    lectureNotes,
    "extraction-original",
    at("/notes/extraction-original.pdf"),
  );
  const original = (await item("extraction-original")).provenance;
  const candidate = await discoveredCandidate(
    root,
    "extraction-original",
    request,
  );
  const promotion = await request(
    "POST",
    "/api/items/extraction-original/arxiv/promote",
    candidate,
  );
  expect(promotion.status).toBe(200);
  const promoted = ArxivPromotionResponseSchema.parse(await promotion.json());
  const extraction = await request(
    "POST",
    `/api/items/${promoted.key}/extractions/arxiv-source`,
  );
  expect(extraction.status).toBe(200);
  expect(
    readFileSync(
      join(root, promoted.key, `${promoted.key}.extraction/source.eprint`),
    ),
  ).toEqual(source);
  expect(
    readFileSync(
      join(root, promoted.key, `${promoted.key}.extraction/source/main.tex`),
      "utf8",
    ),
  ).toContain("Promoted source.");
  expect(
    (await item("extraction-original")).sourceLineage?.originalProvenance,
  ).toEqual(original);
});
