import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closedPortUrl, serveBucket } from "./bucket";
import { captureBytes, listItems, NO_EXTRACTIONS_MANIFEST } from "./store";

const answers = process.argv.slice(2);
let asked = 0;
const ollama = Bun.serve({
  hostname: "127.0.0.1",
  port: 11434,
  fetch() {
    const content = answers[Math.min(asked, answers.length - 1)];
    asked += 1;
    return Response.json({
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 1790000000,
      model: "deepseek-v4-pro:cloud",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  },
});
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
});
const response = await app.request(`/api/items/${key}/guess-metadata`, { method: "POST" });
const body = await response.json();
await app.stop();
ollama.stop(true);
const [stored] = await listItems(root, [key]);
console.log(JSON.stringify({ status: response.status, body, asked, stored }));
