import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import {
  bucket,
  captureBrowser,
  captureInPlace,
  downloads,
  type Engine,
  followLink,
  provenance,
  sha256,
  site,
  subscribeToCaptures,
} from "./capture-browser";
import { pdfBytes } from "./fixture-site";

describe.each<Engine>(["chrome", "firefox"])("capture in %s", (engine) => {
  captureBrowser(engine);

  test("a Content-Disposition download is captured under its declared filename", async () => {
    expect(await captureInPlace("/downloads.html")).toBe(`${bucket.origin}/read/problem-set`);
    expect(bucket.files()).toContain("problem-set/problem-set.pdf");
    const stored = await provenance("problem-set");
    expect(stored.pdf_url).toBe(`${site.origin}/download?id=problem-set`);
    expect(stored.title_hint).toBe("Problem set 3");
  });

  test("a PDF link with the download attribute is captured, and no download is left", async () => {
    const captures = await subscribeToCaptures(bucket.origin);
    await followLink("/article.html");
    expect(await captures.next()).toBe(`${bucket.origin}/read/offprint`);
    const stored = await provenance("offprint");
    expect(stored.pdf_url).toBe(`${site.origin}/content/pdf/10.5555/offprint.pdf`);
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/content/pdf/10.5555/offprint.pdf")));
    while (readdirSync(downloads).length > 0) {
      await Bun.sleep(50);
    }
  });

  test("a DOI link that redirects to the PDF is captured at its final PDF URL with its link text", async () => {
    expect(await captureInPlace("/citation.html")).toBe(`${bucket.origin}/read/redirected`);
    const stored = await provenance("redirected");
    expect(stored.pdf_url).toBe(`${site.origin}/articles/redirected.pdf`);
    expect(stored.title_hint).toBe("Full text via DOI");
  });

  test("a PDF link with a fragment is captured at its final PDF URL with its link text", async () => {
    expect(await captureInPlace("/fragment.html")).toBe(`${bucket.origin}/read/fragment`);
    const stored = await provenance("fragment");
    expect(stored.pdf_url).toBe(`${site.origin}/notes/fragment.pdf`);
    expect(stored.title_hint).toBe("Chapter two, page 2");
  });

  test("a PDF cited in a ChatGPT answer is captured with its file name, not the citation's site label or the chat's title", async () => {
    expect(await captureInPlace("/answer.html")).toBe(`${bucket.origin}/read/cited`);
    const stored = await provenance("cited");
    expect(stored.pdf_url).toBe(`${site.origin}/notes/cited.pdf`);
    expect(stored.title_hint).toBe("cited.pdf");
  });

  test("a PDF URL whose file name holds a Latin-1 escape is captured under that name", async () => {
    await captureInPlace("/latin1.html");
    expect(bucket.files()).toContain("caf%E9/caf%E9.pdf");
    const stored = await provenance("caf%E9");
    expect(stored.pdf_url).toBe(`${site.origin}/notes/caf%E9.pdf`);
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/notes/caf%E9.pdf")));
  });

  test("a gzip-encoded PDF is stored as the decoded PDF", async () => {
    expect(await captureInPlace("/compressed.html")).toBe(`${bucket.origin}/read/compressed`);
    const stored = await provenance("compressed");
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/notes/compressed.pdf")));
  });

  test("a single-use PDF URL is captured from the browser's one request", async () => {
    const fetches = () => site.requests.filter((request) => request.path === "/once/ticket.pdf");
    expect(await captureInPlace("/ticket.html")).toBe(`${bucket.origin}/read/ticket`);
    const stored = await provenance("ticket");
    expect(stored.original_sha256).toBe(sha256(pdfBytes("/once/ticket.pdf")));
    expect(fetches().length).toBe(1);
    while (readdirSync(downloads).length > 0) {
      await Bun.sleep(50);
    }
  });
});
