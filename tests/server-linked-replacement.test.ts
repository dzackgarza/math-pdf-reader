import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig, STORE_COMMAND } from "../src/contract/config";
import { ArxivPromotionResponseSchema } from "../src/contract/library";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  listItems,
  problemSet,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("explicit retry consolidates a linked legacy arXiv pair", async () => {
  const originalKey = "replacement-check-c03a9c1f4a234cfcb02a619efbe743d0";
  const preferredKey = `${originalKey}-arxiv`;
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
  const { root, request, capture, library, item } = await bucket(
    null,
    localArxiv,
  );
  await capture(lectureNotes, originalKey, at("/notes/legacy.pdf"));
  const candidate = await discoveredCandidate(root, originalKey, request);
  await capture(problemSet, preferredKey, candidate.pdfUrl);
  const preferredBefore = (await listItems(root, [preferredKey]))[0]
    ?.provenance;
  expect(preferredBefore).toBeDefined();
  const original = (await listItems(root, [originalKey]))[0];
  if (original === undefined) throw new Error("the original PDF is missing");
  const preferredPath = join(root, preferredKey, `${preferredKey}.pdf`);
  const embeddedPath = `${preferredPath}.lineage`;
  const embed = Bun.spawn(
    [
      ...STORE_COMMAND,
      "embed-lineage",
      `--original-key=${originalKey}`,
      `--original-provenance=${JSON.stringify(original.provenance)}`,
      `--preferred-key=${preferredKey}`,
      `--discovered-source-url=${candidate.pdfUrl}`,
      `--promoted-at=${new Date().toISOString()}`,
      "--",
      preferredPath,
      embeddedPath,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [exit, stderr] = await Promise.all([
    embed.exited,
    new Response(embed.stderr).text(),
  ]);
  if (exit !== 0) throw new Error(`legacy lineage fixture failed: ${stderr}`);
  renameSync(embeddedPath, preferredPath);
  writeFileSync(join(root, originalKey, "notes.txt"), "original attachment");
  const obsoleteExtraction = join(root, preferredKey, `${preferredKey}.md`);
  writeFileSync(obsoleteExtraction, "# Reviewed extraction\n");
  const originalBytes = readFileSync(
    join(root, originalKey, `${originalKey}.pdf`),
  );
  const refused = await request(
    "POST",
    `/api/items/${originalKey}/arxiv/promote`,
    candidate,
  );
  expect(refused.status).toBe(400);
  expect(readFileSync(join(root, originalKey, `${originalKey}.pdf`))).toEqual(
    originalBytes,
  );
  expect(existsSync(preferredPath)).toBe(true);
  renameSync(
    obsoleteExtraction,
    join(root, preferredKey, "preferred-notes.txt"),
  );
  expect(
    (
      await request("POST", "/api/bulk/tags", {
        keys: [preferredKey],
        add: ["keep"],
        remove: [],
      })
    ).status,
  ).toBe(200);
  const filedRefusal = await request(
    "POST",
    `/api/items/${originalKey}/arxiv/promote`,
    candidate,
  );
  expect(filedRefusal.status).toBe(400);
  expect(readFileSync(join(root, originalKey, `${originalKey}.pdf`))).toEqual(
    originalBytes,
  );
  expect((await item(preferredKey)).tags).toContain("keep");
  expect(
    (
      await request("POST", "/api/bulk/tags", {
        keys: [preferredKey],
        add: [],
        remove: ["keep"],
      })
    ).status,
  ).toBe(200);
  const response = await request(
    "POST",
    `/api/items/${originalKey}/arxiv/promote`,
    candidate,
  );
  expect(response.status).toBe(200);
  const result = ArxivPromotionResponseSchema.parse(await response.json());
  expect(result).toMatchObject({ key: originalKey, originalKey });
  expect((await library()).items.map((paper) => paper.id)).toEqual([
    originalKey,
  ]);
  expect((await item(originalKey)).provenance.pdf_url).toBe(candidate.pdfUrl);
  expect((await item(originalKey)).provenance).toEqual(preferredBefore);
  expect(readFileSync(join(root, originalKey, "notes.txt"), "utf8")).toBe(
    "original attachment",
  );
  expect(
    readFileSync(join(root, originalKey, "preferred-notes.txt"), "utf8"),
  ).toBe("# Reviewed extraction\n");
  expect(existsSync(join(root, preferredKey))).toBe(false);
});
