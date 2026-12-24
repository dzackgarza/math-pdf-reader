import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

test.each(["CREATED", "PENDING", "BEFORE", "AFTER", "RECORDED"] as const)(
  "an interrupted %s replacement recovers its paper and cleans its staging directory",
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
    await capture(
      lectureNotes,
      "cleanup-original",
      at("/notes/cleanup-original.pdf"),
    );
    const document = join(root, "cleanup-original");
    writeFileSync(join(document, "catalog.txt"), "independent paper data");
    const candidate = await discoveredCandidate(
      root,
      "cleanup-original",
      request,
    );
    const originalPdf = readFileSync(join(document, "cleanup-original.pdf"));
    const pending = request(
      "POST",
      "/api/items/cleanup-original/arxiv/promote",
      candidate,
    ).catch(() => undefined);
    await waitForFile(`${gate}.ready`);
    await app.stop();
    await pending;
    const prefix = `.replacement-${Buffer.from("cleanup-original").toString("hex")}-`;
    expect(
      readdirSync(root).filter((name) => name.startsWith(prefix)),
    ).toHaveLength(1);
    const unrelated = join(
      root,
      `.replacement-${Buffer.from("unrelated").toString("hex")}-00000000-0000-4000-8000-000000000001`,
    );
    mkdirSync(unrelated);
    writeFileSync(join(unrelated, "pending.pdf"), "user data");
    const restarted = await serveBucket({
      root,
      zoteroUrl: closedPortUrl(),
      extractionsManifest: EXTRACTIONS_MANIFEST,
      config: localArxiv,
    });
    try {
      const deadline = Date.now() + 10_000;
      while (readdirSync(root).some((name) => name.startsWith(prefix))) {
        if (Date.now() > deadline)
          throw new Error("the interrupted promotion was not cleaned");
        await Bun.sleep(50);
      }
      const library = LibraryPayloadSchema.parse(
        await (await restarted.request("/api/library")).json(),
      );
      expect(library.items.map((item) => item.id)).toEqual([
        "cleanup-original",
      ]);
      expect(readFileSync(join(document, "catalog.txt"), "utf8")).toBe(
        "independent paper data",
      );
      if (phase === "AFTER" || phase === "RECORDED") {
        expect(library.items[0]?.sourceLineage?.preferredKey).toBe(
          "cleanup-original",
        );
        expect(library.items[0]?.provenance.pdf_url).toBe(candidate.pdfUrl);
        expect(
          readFileSync(join(document, "cleanup-original.pdf")),
        ).not.toEqual(originalPdf);
      } else {
        expect(library.items[0]?.sourceLineage).toBeUndefined();
        expect(readFileSync(join(document, "cleanup-original.pdf"))).toEqual(
          originalPdf,
        );
      }
      expect(readFileSync(join(unrelated, "pending.pdf"), "utf8")).toBe(
        "user data",
      );
    } finally {
      await restarted.stop();
    }
  },
  60_000,
);
