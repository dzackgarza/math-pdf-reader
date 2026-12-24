import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { LibraryPayloadSchema } from "../src/contract/library";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  problemSet,
  waitForFile,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test.each(["BEFORE", "AFTER"] as const)(
  "promotion interrupted %s publication recovers consistently",
  async (phase) => {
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
    const gate = join(
      mkdtempSync(join(tmpdir(), "pdf-bucket-gate-")),
      phase.toLowerCase(),
    );
    const { root, app, request, capture } = await bucket(
      null,
      localArxiv,
      EXTRACTIONS_MANIFEST,
      { [`PDF_BUCKET_TEST_PROMOTION_${phase}`]: gate },
    );
    await capture(lectureNotes, "interrupted", at("/notes/interrupted.pdf"));
    const document = join(root, "interrupted");
    const candidate = await discoveredCandidate(root, "interrupted", request);
    const originalPdf = readFileSync(join(document, "interrupted.pdf"));
    const promotion = request(
      "POST",
      "/api/items/interrupted/arxiv/promote",
      candidate,
    ).catch(() => undefined);
    await waitForFile(`${gate}.ready`);
    await app.stop();
    await promotion;
    const restarted = await serveBucket({
      root,
      zoteroUrl: closedPortUrl(),
      extractionsManifest: EXTRACTIONS_MANIFEST,
      config: localArxiv,
    });
    try {
      const library = LibraryPayloadSchema.parse(
        await (await restarted.request("/api/library")).json(),
      );
      expect(library.items.map((item) => item.id)).toEqual(["interrupted"]);
      const current = library.items[0];
      expect(current).toBeDefined();
      if (phase === "AFTER") {
        expect(current?.sourceLineage?.preferredKey).toBe("interrupted");
        expect(current?.provenance.pdf_url).toBe(candidate.pdfUrl);
        expect(readFileSync(join(document, "interrupted.pdf"))).not.toEqual(
          originalPdf,
        );
      } else {
        expect(current?.sourceLineage).toBeUndefined();
        expect(current?.provenance.pdf_url).toBe(at("/notes/interrupted.pdf"));
        expect(readFileSync(join(document, "interrupted.pdf"))).toEqual(
          originalPdf,
        );
      }
    } finally {
      await restarted.stop();
    }
  },
  60_000,
);
