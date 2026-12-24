import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ArxivPromotionResponseSchema } from "../src/contract/library";
import {
  arxivPublisher,
  bucket,
  discoveredCandidate,
  lectureNotes,
  onRecords,
  problemSet,
} from "./store";

setDefaultTimeout(30_000);

const publisher = arxivPublisher();
const { at, served } = publisher;
afterAll(publisher.stop);

test("promotion lineage is recoverable from the preferred PDF without the filing document", async () => {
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
  const { root, request, capture, item } = await bucket(null, localArxiv);
  await capture(
    lectureNotes,
    "lineage-original",
    at("/notes/lineage-original.pdf"),
  );
  const candidate = await discoveredCandidate(
    root,
    "lineage-original",
    request,
  );
  const response = await request(
    "POST",
    "/api/items/lineage-original/arxiv/promote",
    candidate,
  );
  const promoted = ArxivPromotionResponseSchema.parse(await response.json());
  onRecords(root, (records) => records.run("DELETE FROM filings"));
  expect((await item("lineage-original")).sourceLineage).toEqual(
    promoted.sourceLineage,
  );
  expect((await item(promoted.key)).sourceLineage).toEqual(
    promoted.sourceLineage,
  );
  const repeated = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/lineage-original/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  expect(repeated).toMatchObject({ existing: true, key: promoted.key });
});

test("saving a preferred PDF preserves its source lineage when the editor omits it", async () => {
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
  const { root, app, request, capture, item } = await bucket(null, localArxiv);
  await capture(lectureNotes, "save-original", at("/notes/save-original.pdf"));
  const candidate = await discoveredCandidate(root, "save-original", request);
  const promoted = ArxivPromotionResponseSchema.parse(
    await (
      await request("POST", "/api/items/save-original/arxiv/promote", candidate)
    ).json(),
  );
  const pdf = await app.request(`/pdf/${promoted.key}.pdf`);
  const tag = pdf.headers.get("etag");
  if (tag === null) throw new Error("the PDF has no entity tag");
  const saved = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-editor-")),
    "saved.pdf",
  );
  const editor = Bun.spawn(
    [
      "uv",
      "run",
      "--locked",
      "python",
      "-c",
      "import pikepdf,sys; p=pikepdf.open(sys.argv[1]); del p.docinfo['/PDFBucketSourceLineage']; p.save(sys.argv[2])",
      join(root, promoted.key, `${promoted.key}.pdf`),
      saved,
    ],
    { stderr: "pipe" },
  );
  const error = await new Response(editor.stderr).text();
  if ((await editor.exited) !== 0) throw new Error(error);
  const response = await app.request(`/api/items/${promoted.key}/pdf`, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf", "If-Match": tag },
    body: new Uint8Array(readFileSync(saved)),
  });
  expect(response.status).toBe(200);
  expect((await item("save-original")).sourceLineage).toEqual(
    promoted.sourceLineage,
  );
  expect((await item(promoted.key)).sourceLineage).toEqual(
    promoted.sourceLineage,
  );
});

test("a preferred PDF with inconsistent lineage is reported without hiding other papers", async () => {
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
  await capture(lectureNotes, "readable-original", at("/notes/readable.pdf"));
  const candidate = await discoveredCandidate(
    root,
    "readable-original",
    request,
  );
  const promoted = ArxivPromotionResponseSchema.parse(
    await (
      await request(
        "POST",
        "/api/items/readable-original/arxiv/promote",
        candidate,
      )
    ).json(),
  );
  mkdirSync(join(root, "wrong-key"));
  renameSync(
    join(root, promoted.key, `${promoted.key}.pdf`),
    join(root, "wrong-key", "wrong-key.pdf"),
  );
  const result = await library();
  expect(result.items).toEqual([]);
  expect(result.unreadable).toEqual([
    {
      file: "wrong-key/wrong-key.pdf",
      message: "inconsistent embedded source lineage",
    },
  ]);
});
