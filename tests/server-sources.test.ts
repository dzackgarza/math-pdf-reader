import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import {
  ApiErrorSchema,
  ArxivPromotionResponseSchema,
  RebuildOutcomeSchema,
} from "../src/contract/library";
import { recoveryCases } from "./fixtures/recovery-cases";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  outlinedNotes,
  problemSet,
  readIndexExport,
  recordMetadata,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("Verify records whether the PDF URL and each mirror still serve the captured bytes", async () => {
  served.set("/notes/verified.pdf", lectureNotes);
  served.set("/mirror/verified.pdf", lectureNotes);
  const { request, capture, item } = await bucket(null);
  await capture(lectureNotes, "verified", at("/notes/verified.pdf"));
  expect((await item("verified")).sourceCheck).toEqual({ status: "unchecked" });

  await request("POST", "/api/items/verified/mirrors", {
    url: at("/mirror/verified.pdf"),
  });
  await request("POST", "/api/items/verified/mirrors", {
    url: at("/gone/verified.pdf"),
  });
  await request("POST", "/api/items/verified/verify");
  const checked = await item("verified");
  expect(checked.sourceCheck).toMatchObject({ status: "accessible" });
  expect(checked.mirrors.map((mirror) => [mirror.url, mirror.check.status])).toEqual([
    [at("/mirror/verified.pdf"), "accessible"],
    [at("/gone/verified.pdf"), "dead"],
  ]);

  served.set("/notes/verified.pdf", problemSet);
  await request("POST", "/api/items/verified/verify");
  expect((await item("verified")).sourceCheck).toMatchObject({
    status: "changed",
  });
  served.delete("/notes/verified.pdf");
  await request("POST", "/api/items/verified/verify");
  expect((await item("verified")).sourceCheck).toMatchObject({
    status: "dead",
  });

  await request(
    "DELETE",
    `/api/items/verified/mirrors?url=${encodeURIComponent(at("/gone/verified.pdf"))}`,
  );
  expect((await item("verified")).mirrors.map((mirror) => mirror.url)).toEqual([
    at("/mirror/verified.pdf"),
  ]);
  const notUrl = await request("POST", "/api/items/verified/mirrors", {
    url: "not a url",
  });
  expect(ApiErrorSchema.parse(await notUrl.json()).error.kind).toBe("invalid_request");
  expect(
    ApiErrorSchema.parse(await (await request("POST", "/api/items/missing/verify")).json()).error
      .kind,
  ).toBe("unknown_item");
});

test("an item the export holds whose PDF is gone needs re-fetching; Rebuild restores it from the PDF URL or a mirror", async () => {
  served.set("/notes/kept-url.pdf", lectureNotes);
  served.set("/mirror/moved.pdf", problemSet);
  const exportFile = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-sources-export-")),
    "index.json",
  );
  const { root, request, capture, library, item } = await bucket(exportFile);
  await capture(lectureNotes, "kept-url", at("/notes/kept-url.pdf"));
  await capture(problemSet, "moved", at("/notes/moved.pdf"));
  await capture(outlinedNotes, "lost", at("/gone/lost.pdf"));
  await recordMetadata(root, "kept-url", "resolver", {
    title: "Integral Lattices",
    authors: ["Maryna Viazovska"],
    year: 2017,
  });
  await request("POST", "/api/items/moved/mirrors", {
    url: at("/mirror/moved.pdf"),
  });
  let exported = readIndexExport(exportFile);
  while (
    exported?.items.find((entry) => entry.key === "moved")?.filing.mirrors
      .length !== 1
  ) {
    await Bun.sleep(50);
    exported = readIndexExport(exportFile);
  }

  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-sources-away-"));
  for (const key of ["kept-url", "moved", "lost"]) {
    renameSync(join(root, key, `${key}.pdf`), join(away, `${key}.pdf`));
  }
  const missing = (await library()).missing;
  expect(missing.map((entry) => [entry.key, entry.title]).sort()).toEqual([
    ["kept-url", "Integral Lattices"],
    ["lost", "Notes lost"],
    ["moved", "Notes moved"],
  ]);

  const rebuild = async (key: string) =>
    RebuildOutcomeSchema.parse(
      await (await request("POST", `/api/items/${key}/rebuild`)).json(),
    );
  const rebuildOutcomes = Object.fromEntries(
    await Promise.all(
      recoveryCases.map(async ({ key }) => [key, await rebuild(key)] as const),
    ),
  );
  const recoverable = recoveryCases.filter((fixture) => fixture.recoverable);
  const restoredCases = recoverable.filter(
    (fixture) => rebuildOutcomes[fixture.key].status === "restored",
  );
  expect(restoredCases.length / recoverable.length).toBeGreaterThanOrEqual(
    0.95,
  );

  expect(rebuildOutcomes["kept-url"]).toMatchObject({
    status: "restored",
    from: at("/notes/kept-url.pdf"),
    metadata: { status: "recorded" },
  });
  expect(rebuildOutcomes["moved"]).toMatchObject({
    status: "restored",
    from: at("/mirror/moved.pdf"),
  });
  expect(rebuildOutcomes["lost"]).toMatchObject({ status: "unrestored" });

  const restored = await item("kept-url");
  expect([restored.title, restored.titleSource, restored.authors]).toEqual([
    "Integral Lattices",
    "resolver",
    ["Maryna Viazovska"],
  ]);
  expect((await item("moved")).mirrors.map((mirror) => mirror.url)).toEqual([
    at("/mirror/moved.pdf"),
  ]);
  expect((await library()).missing.map((entry) => entry.key)).toEqual(["lost"]);
});

test("rebuilding a lost preferred PDF restores its lineage", async () => {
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
  const { root, request, capture, item } = await bucket(exportFile, localArxiv);
  await capture(
    lectureNotes,
    "rebuild-original",
    at("/notes/rebuild-original.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "rebuild-original",
    request,
  );
  const promoted = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/rebuild-original/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  expect(
    (
      await request("POST", `/api/items/${promoted.key}/mirrors`, {
        url: at("/pdf/1234.5678v1"),
      })
    ).status,
  ).toBe(200);
  const deadline = Date.now() + 10_000;
  while (
    !readIndexExport(exportFile)?.items.some(
      (entry) => entry.key === promoted.key && entry.filing.mirrors.length > 0,
    )
  ) {
    if (Date.now() > deadline)
      throw new Error("the preferred item's export did not arrive");
    await Bun.sleep(50);
  }
  const away = mkdtempSync(join(tmpdir(), "pdf-bucket-rebuild-away-"));
  renameSync(
    join(root, promoted.key, `${promoted.key}.pdf`),
    join(away, `${promoted.key}.pdf`),
  );
  const rebuild = RebuildOutcomeSchema.parse(
    await (await request("POST", `/api/items/${promoted.key}/rebuild`)).json(),
  );
  expect(rebuild.status).toBe("restored");
  expect((await item("rebuild-original")).sourceLineage).toEqual(
    promoted.sourceLineage,
  );
  expect((await item(promoted.key)).sourceLineage).toEqual(
    promoted.sourceLineage,
  );
}, 60_000);
