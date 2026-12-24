import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CaptureResponseSchema } from "../src/contract/capture";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import {
  ArxivPromotionResponseSchema,
  LibraryPayloadSchema,
  RebuildOutcomeSchema,
} from "../src/contract/library";
import { closedPortUrl, EXTRACTIONS_MANIFEST, serveBucket } from "./bucket";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  outlinedNotes,
  problemSet,
  readIndexExport,
  waitForFile,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("a missing replaced PDF requires recovery and cannot be promoted again", async () => {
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
  await capture(
    lectureNotes,
    "missing-preferred",
    at("/notes/missing-preferred.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "missing-preferred",
    request,
  );
  const first = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/missing-preferred/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-preferred-away-"));
  renameSync(
    join(root, first.key, `${first.key}.pdf`),
    join(away, `${first.key}.pdf`),
  );

  const response = await request(
    "POST",
    "/api/items/missing-preferred/arxiv/promote",
    candidate,
  );
  expect(response.status).toBe(404);
  expect((await library()).items).toEqual([]);
});

test("a preferred PDF lost before its first export remains rebuildable after restart", async () => {
  served.set("/pdf/1234.5678v1", problemSet);
  const config = loadAppConfig(CONFIG_PATH);
  const localArxiv = {
    ...config,
    rebuild: { ...config.rebuild, download_timeout_seconds: 1 },
    arxiv: {
      api_url: at("/api/query"),
      abs_url: at("/abs/"),
      pdf_url: at("/pdf/"),
      e_print_url: at("/e-print/"),
      request_interval_seconds: 0,
    },
  };
  const exportFile = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-promotion-export-")),
    "index.json",
  );
  const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-gate-")), "after");
  const { root, app, request, capture } = await bucket(
    exportFile,
    localArxiv,
    EXTRACTIONS_MANIFEST,
    { PDF_BUCKET_TEST_PROMOTION_AFTER: gate },
  );
  await capture(lectureNotes, "early-loss", at("/notes/early-loss.pdf"));
  const candidate = await discoveredCandidate(root, "early-loss", request);
  const pending = request(
    "POST",
    "/api/items/early-loss/arxiv/promote",
    candidate,
  ).catch(() => undefined);
  await waitForFile(`${gate}.ready`);
  await app.stop();
  await pending;
  const preferred = "early-loss";
  expect(
    readIndexExport(exportFile)?.items.some(
      (entry) =>
        entry.key === preferred &&
        entry.provenance.pdf_url === "https://arxiv.org/pdf/1234.5678v1",
    ),
  ).toBe(false);
  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-early-loss-"));
  renameSync(
    join(root, preferred, `${preferred}.pdf`),
    join(away, `${preferred}.pdf`),
  );
  const restarted = await serveBucket({
    root,
    indexExport: exportFile,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    config: localArxiv,
  });
  try {
    const deadline = Date.now() + 10_000;
    while (
      !readIndexExport(exportFile)?.items.some(
        (entry) =>
          entry.key === preferred &&
          entry.provenance.pdf_url === "https://arxiv.org/pdf/1234.5678v1",
      )
    ) {
      if (Date.now() > deadline)
        throw new Error("the missing promotion was not exported");
      await Bun.sleep(50);
    }
    const exported = readIndexExport(exportFile);
    const entry = exported?.items.find((item) => item.key === preferred);
    if (exported === undefined || entry === undefined)
      throw new Error("the missing promotion has no recovery record");
    entry.filing.mirrors.push({
      url: at("/pdf/1234.5678v1"),
      check: { status: "unchecked" },
    });
    writeFileSync(exportFile, JSON.stringify(exported));
    const response = await restarted.request(
      `/api/items/${preferred}/rebuild`,
      { method: "POST" },
    );
    expect(RebuildOutcomeSchema.parse(await response.json()).status).toBe(
      "restored",
    );
    const library = LibraryPayloadSchema.parse(
      await (await restarted.request("/api/library")).json(),
    );
    expect(
      library.items.find((item) => item.id === "early-loss")?.sourceLineage
        ?.preferredKey,
    ).toBe(preferred);
    expect(
      library.items.find((item) => item.id === preferred)?.sourceLineage
        ?.originalKey,
    ).toBe("early-loss");
  } finally {
    await restarted.stop();
  }
}, 60_000);

test("a missing promotion reserves its key even before the export can record it", async () => {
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
  const exportDir = mkdtempSync(join(tmpdir(), "pdf-bucket-reserved-export-"));
  const exportFile = join(exportDir, "index.json");
  const { root, app, request, capture } = await bucket(exportFile, localArxiv);
  await capture(lectureNotes, "reserved-original", at("/notes/reserved.pdf"));
  const candidate = await discoveredCandidate(
    root,
    "reserved-original",
    request,
  );
  const promoted = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/reserved-original/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  const deadline = Date.now() + 10_000;
  while (
    !readIndexExport(exportFile)?.items.some(
      (entry) => entry.key === promoted.key,
    )
  ) {
    if (Date.now() > deadline)
      throw new Error("the promotion was not exported");
    await Bun.sleep(50);
  }
  await app.stop();
  const exported = readIndexExport(exportFile);
  if (exported === null) throw new Error("the export is missing");
  exported.items = exported.items.filter((entry) => entry.key !== promoted.key);
  writeFileSync(exportFile, JSON.stringify(exported));
  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-reserved-away-"));
  renameSync(
    join(root, promoted.key, `${promoted.key}.pdf`),
    join(away, "preferred.pdf"),
  );
  chmodSync(exportDir, 0o555);
  const restarted = await serveBucket({
    root,
    indexExport: exportFile,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: EXTRACTIONS_MANIFEST,
    config: localArxiv,
  });
  try {
    const form = new FormData();
    form.set(
      "pdf",
      new File([outlinedNotes], `${promoted.key}.pdf`, {
        type: "application/pdf",
      }),
    );
    form.set("pdf_url", at("/notes/other.pdf"));
    form.set("title_hint", "Another paper");
    const response = CaptureResponseSchema.parse(
      await (
        await restarted.request("/capture-bytes", {
          method: "POST",
          body: form,
        })
      ).json(),
    );
    expect(response.key).not.toBe(promoted.key);
    expect(
      readIndexExport(exportFile)?.items.some(
        (entry) => entry.key === promoted.key,
      ),
    ).toBe(false);
  } finally {
    await restarted.stop();
    chmodSync(exportDir, 0o700);
  }
}, 60_000);
