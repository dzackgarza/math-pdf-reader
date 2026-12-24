import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { ApiErrorSchema, GuessMetadataResponseSchema } from "../src/contract/library";
import { closedPortUrl, serveBucket } from "./bucket";
import { captureBytes, listItems, NO_EXTRACTIONS_MANIFEST } from "./store";

const GUESS = { title: "Perfect Lattices", authors: ["Jacques Martinet"], year: 2003 };
const VALID = JSON.stringify(GUESS);
const REFUSED = '{"title":"Perfect Lattices","authors":["Unknown"],"year":2003}';

async function guessWith(...answers: string[]) {
  const provider = spawn(
    join(import.meta.dir, "../.venv/bin/python"),
    [join(import.meta.dir, "chat_completions.py"), ...answers],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const printed = createInterface({ input: provider.stdout })[Symbol.asyncIterator]();
  const proxy = `http://127.0.0.1:${(await printed.next()).value}`;
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-guess-"));
  const key = await captureBytes(root, {
    bytes: readFileSync(join(import.meta.dir, "fixtures/lecture-notes.pdf")),
    filename: "lecture-notes.pdf",
    pdfUrl: "https://example.org/lecture-notes.pdf",
    titleHint: "Download PDF",
  });
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: NO_EXTRACTIONS_MANIFEST,
    env: { http_proxy: proxy, https_proxy: proxy, no_proxy: "localhost" },
  });
  const response = await app.request(`/api/items/${key}/guess-metadata`, { method: "POST" });
  const body = await response.json();
  await app.stop();
  provider.kill();
  const requests: string[] = [];
  for (let line = await printed.next(); line.done !== true; line = await printed.next()) {
    requests.push(line.value);
  }
  const [stored] = await listItems(root, [key]);
  return { status: response.status, body, requests, stored };
}

test("a guess of the fallback provider is recorded in the PDF after an answer that the schema refuses", async () => {
  const { status, body, requests, stored } = await guessWith(REFUSED, VALID);

  expect(requests).toEqual(["answered", "answered"]);
  expect(status).toBe(200);
  const response = GuessMetadataResponseSchema.parse(body);
  expect(response.provider).toBe("ollama");
  expect(response.metadata).toEqual(GUESS);
  expect([response.item.title, response.item.titleSource]).toEqual(["Perfect Lattices", "guess"]);
  expect(stored?.title).toEqual({ text: "Perfect Lattices", source: "guess" });
  expect([stored?.authors, stored?.year]).toEqual([["Jacques Martinet"], 2003]);
}, 30_000);

test("provider answers that the schema refuses leave the PDF as it was captured", async () => {
  const { status, body, requests, stored } = await guessWith(REFUSED);

  expect(requests).toEqual(["answered", "answered", "answered"]);
  expect(status).toBe(502);
  expect(ApiErrorSchema.parse(body).error.kind).toBe("metadata_guess_failed");
  expect(stored?.title).toEqual({ text: "Download PDF", source: "capture-hint" });
  expect(stored?.year).toBeNull();
}, 30_000);
