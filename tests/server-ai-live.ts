import { expect, test } from "bun:test";
import { createHash, randomInt, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { ApiErrorSchema, ArxivSearchResponseSchema, LibraryPayloadSchema } from "../src/contract/library";
import { AiSessionSchema } from "../src/contract/ai";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { ExtractionOutcomeSchema } from "../src/contract/extraction";
import { closedPortUrl, serveBucket } from "./bucket";
import { recordMetadata } from "./store";

const MessagesSchema = z.object({
  data: z.array(
    z.object({
      content: z.array(
        z
          .object({
            type: z.string(),
            text: z.string().optional(),
            name: z.string().optional(),
            state: z
              .object({
                status: z.string(),
                content: z
                  .array(z.object({ text: z.string().optional() }))
                  .optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough(),
      ),
    }),
  ),
});

function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = server.port;
  server.stop(true);
  if (port === undefined) {
    throw new Error("the temporary listener did not bind a port");
  }
  return port;
}

test("the assistant inspects the original PDF with the shell and discovers a new artifact in the same chat", async () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-live-"));
  const config = loadAppConfig(CONFIG_PATH);
  const aiPort = freePort();
  config.ai.port = aiPort;
  let replacement: Uint8Array<ArrayBuffer> | undefined;
  const publisher = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/query") {
        return new Response('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/1234.5678v1</id><title>Lecture Notes</title><published>2024-01-01T00:00:00Z</published><author><name>An Author</name></author></entry></feed>');
      }
      if (path === "/pdf/1234.5678v1" && replacement) {
        return new Response(replacement, { headers: { "Content-Type": "application/pdf" } });
      }
      return new Response(null, { status: 404 });
    },
  });
  config.arxiv = {
    api_url: new URL("/api/query", publisher.url).href,
    abs_url: new URL("/abs/", publisher.url).href,
    pdf_url: new URL("/pdf/", publisher.url).href,
    e_print_url: new URL("/e-print/", publisher.url).href,
    request_interval_seconds: 0,
  };
  const marker = `pdf-bucket-live-discovery-${randomUUID()}`;
  const passage = `The lattice $Z^2$ has determinant 1. Source verification: ${marker}`;
  const manifestPath = join(root, "extractions.json");
  writeFileSync(
    manifestPath,
    JSON.stringify({
      plugins: [
        {
          id: "live-passage",
          name: "Live passage fixture",
          source_kind: "document_structure",
          authoritative: true,
          command: [
            "sh",
            join(import.meta.dir, "fixtures/plugins/extractor.sh"),
            "record",
            "$pdf",
            "$output",
            "# Lecture 2",
            passage,
          ],
          accepted_inputs: [
            { kind: "pdf", id: "pdf", label: "PDF", limits: [] },
          ],
        },
      ],
    }),
  );
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
    config,
    env: { XDG_DATA_HOME: join(process.env.HOME!, ".local", "share") },
  });
  let diagnosticTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const catalogNumber = String(randomInt(100000, 1000000));
    const fixtures = join(import.meta.dir, "fixtures");
    const scan = Bun.spawnSync([
      join(import.meta.dir, "../.venv/bin/python"),
      join(fixtures, "assistant-scan.py"),
      join(fixtures, "long-notes.pdf"),
      catalogNumber,
    ]);
    expect({ status: scan.exitCode, stderr: scan.stderr.toString() }).toEqual({
      status: 0,
      stderr: "",
    });
    const form = new FormData();
    form.set(
      "pdf",
      new File([new Uint8Array(scan.stdout)], "long-notes.pdf", {
        type: "application/pdf",
      }),
    );
    form.set("pdf_url", "https://www.math.example.edu/~author/long-notes.pdf");
    form.set("title_hint", "Long Notes");
    expect(
      (await app.request("/capture-bytes", { method: "POST", body: form }))
        .status,
    ).toBe(200);
    expect((await app.request("/api/ai/text/long-notes")).status).toBe(404);

    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    const addresses = AiSessionSchema.parse(await opened.json());
    const assistantOrigin = new URL(addresses.pairUrl).origin;
    const sessionID = addresses.sessionUrl.split("/session/").at(-1)!;
    const password = readFileSync(
      join(dirname(app.indexExport), "ai/password"),
      "utf8",
    ).trim();
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const assistantRequest = (path: string, init?: RequestInit) =>
      fetch(`${assistantOrigin}${path}`, {
        ...init,
        headers: { ...init?.headers, Authorization: authorization },
      });

    async function ask(text: string, chat = sessionID) {
      const prompt = await assistantRequest(
        `/api/session/${chat}/prompt`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        },
      );
      expect(prompt.status).toBe(200);
      const waited = await assistantRequest(
        `/api/experimental/session/${chat}/wait`,
        {
          method: "POST",
          signal: AbortSignal.timeout(300_000),
        },
      );
      expect(waited.status).toBe(204);
      const messages = await assistantRequest(
        `/api/session/${chat}/message?type=assistant&order=desc&limit=1`,
      );
      expect(messages.status).toBe(200);
      return MessagesSchema.parse(await messages.json()).data.flatMap(
        (message) => message.content,
      );
    }

    let stage = "original prompt";
    let currentChat = sessionID;
    diagnosticTimer = setTimeout(() => {
      void (async () => {
        try {
          const response = await assistantRequest(
            `/api/session/${currentChat}/message?type=assistant&order=desc&limit=50`,
            { signal: AbortSignal.timeout(5_000) },
          );
          const messages = MessagesSchema.parse(await response.json());
          const trace = messages.data.flatMap((message) => message.content).map((part) => ({
            type: part.type,
            name: part.name,
            status: part.state?.status,
            hasPublishedPassage: part.state?.content?.some((block) => block.text?.includes(passage) === true),
          }));
          process.stderr.write(`assistant-live stalled at ${stage}: ${JSON.stringify(trace)}\n`);
        } catch (error) {
          process.stderr.write(`assistant-live stalled at ${stage}: ${String(error)}\n`);
        }
      })();
    }, 200_000);

    const pdf = join(root, "long-notes", "long-notes.pdf");
    const expectedHash = createHash("sha256")
      .update(readFileSync(pdf))
      .digest("hex");
    const pdfAnswer = await ask(
      [
        "Use the shell tool to inspect the original PDF and report its SHA-256.",
        "Run pdftoppm -f 1 -l 1 -scale-to 1800 -png long-notes.pdf | tesseract stdin stdout with your shell to read the scanned cover.",
        "Use the OCR output to report the printed catalog number and a line labeled Signer with the name you can read.",
        "Use only the scanned cover for this question. If it labels the signature as redacted, enter UNREADABLE and explain the limitation.",
      ].join(" "),
    );
    const coverAnswer = pdfAnswer
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join(" ");
    expect(coverAnswer).toContain(expectedHash);
    const originalHistory = await assistantRequest(`/api/session/${sessionID}/message?type=assistant&order=desc&limit=50`);
    expect(originalHistory.status).toBe(200);
    expect(MessagesSchema.parse(await originalHistory.json()).data.flatMap((message) => message.content).some((part) =>
      part.type === "tool" && part.name === "shell" && part.state?.status === "completed" &&
      part.state.content?.some((block) => block.text?.includes(expectedHash) === true) === true,
    )).toBe(true);
    expect(coverAnswer).toContain(catalogNumber);
    expect(coverAnswer.replaceAll("*", "")).toMatch(
      /Signer\s*[:|]\s*\x60?UNREADABLE/i,
    );
    expect(coverAnswer).toMatch(
      /redact|obscur|black(?:ed| box| bar| rectangle)/i,
    );
    stage = "extraction setup";

    const displayed = LibraryPayloadSchema.parse(
      await (await app.request("/api/library")).json(),
    ).items.find((item) => item.id === "long-notes");
    if (displayed === undefined) {
      throw new Error("the document left the library");
    }
    const pageReport = await app.request("/api/items/long-notes/reading", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        page: 2,
        pages: 210,
        zoom: "automatic",
        edition: displayed.provenance,
      }),
    });
    expect(pageReport.status).toBe(200);
    const context = await (await app.request("/api/ai/view/long-notes")).text();
    expect(context).toContain("page 2");
    expect(context).toContain("PDF text search hint only");
    expect(context).toContain("lattice Z2");
    const accession = randomUUID();
    writeFileSync(
      join(root, "long-notes", "catalog.json"),
      JSON.stringify({ accession }),
    );
    const paper = join(root, "long-notes");
    const markdownPath = join(paper, "long-notes.md");
    expect(existsSync(markdownPath)).toBe(false);
    const extraction = await app.request(
      "/api/items/long-notes/extractions/live-passage",
      {
        method: "POST",
      },
    );
    expect(extraction.status).toBe(200);
    const outcome = ExtractionOutcomeSchema.parse(await extraction.json());
    expect(outcome).toMatchObject({
      status: "succeeded",
      key: "long-notes",
      plugin_id: "live-passage",
      markdown: { path: "long-notes.md" },
    });
    const published = readFileSync(markdownPath, "utf8");
    expect(published).toContain(passage);
    expect(outcome.status).toBe("succeeded");
    if (outcome.status === "succeeded") {
      expect(outcome.markdown?.sha256).toBe(
        createHash("sha256").update(published).digest("hex"),
      );
    }
    const library = LibraryPayloadSchema.parse(
      await (await app.request("/api/library")).json(),
    );
    expect(
      library.items.find((item) => item.id === "long-notes")?.extraction,
    ).toMatchObject({
      status: "extracted",
      sourceKind: "document_structure",
      authoritative: true,
    });
    stage = "extraction prompt";
    const discoveryParts = await ask(
      "Find the new Markdown in this paper directory. Use the reader's current page to locate the passage. Use the shell tool to run cat on the Markdown file you find. Return the lattice notation exactly as written in that file and its source verification value. Also report the accession identifier from the separate catalog metadata.",
    );
    const discoveryAnswer = discoveryParts
      .filter((part) => part.type === "text")
      .map((part) => {
        if (part.text === undefined) {
          throw new Error("the assistant returned a text part without text");
        }
        return part.text;
      })
      .join("\n");
    const transcript = await assistantRequest(
      `/api/session/${sessionID}/message?type=assistant&order=desc&limit=50`,
    );
    expect(transcript.status).toBe(200);
    const toolCalls = MessagesSchema.parse(await transcript.json())
      .data.flatMap((message) => message.content)
      .filter((part) => part.type === "tool");
    const shellReads = toolCalls.filter(
      (part) =>
        part.name === "shell" &&
        part.state?.status === "completed" &&
        part.state.content?.some((block) => block.text?.includes(passage) === true) === true,
    );
    expect(discoveryAnswer).toContain("Z^2");
    expect(discoveryAnswer).toContain(marker);
    expect(discoveryAnswer).toContain(accession);
    expect(
      shellReads.length,
      JSON.stringify(toolCalls.map((part) => ({
        name: part.name,
        status: part.state?.status,
        hasPublishedPassage: part.state?.content?.some((block) => block.text?.includes(passage) === true),
      }))),
    ).toBeGreaterThan(0);
    stage = "arXiv search";
    await recordMetadata(root, "long-notes", "resolver", { title: "Lecture Notes", authors: ["An Author"], year: 2024 });
    const search = await app.request("/api/items/long-notes/arxiv", { method: "POST" });
    const [candidate] = ArxivSearchResponseSchema.parse(await search.json()).matches;
    expect(candidate?.id).toBe("1234.5678");
    const promote = () => app.request("/api/items/long-notes/arxiv/promote", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(candidate),
    });
    const chatUrl = async () => {
      const response = await app.request("/api/ai/session", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "long-notes" }),
      });
      return AiSessionSchema.parse(await response.json()).sessionUrl;
    };
    stage = "missing-PDF promotion";
    const failedPromotion = await promote();
    expect(failedPromotion.status).toBe(422);
    const failure = ApiErrorSchema.parse(await failedPromotion.json()).error;
    expect(failure.kind).toBe("no_pdf_at_url");
    expect(failure.message).toContain("404");
    expect(await chatUrl()).toBe(addresses.sessionUrl);
    const latestAnswer = async (id: string) => {
      const response = await assistantRequest(`/api/session/${id}/message?type=assistant&order=desc&limit=1`);
      expect(response.status).toBe(200);
      return MessagesSchema.parse(await response.json()).data.flatMap((message) => message.content)
        .filter((part) => part.type === "text").map((part) => part.text).join(" ");
    };
    expect(await latestAnswer(sessionID)).toContain(marker);
    const editionNumber = String(randomInt(1000000, 10000000));
    const edition = Bun.spawnSync([join(import.meta.dir, "../.venv/bin/python"), join(fixtures, "assistant-scan.py"), join(fixtures, "long-notes.pdf"), editionNumber]);
    expect(edition.exitCode).toBe(0);
    replacement = new Uint8Array(edition.stdout);
    stage = "replacement promotion";
    expect((await promote()).status).toBe(200);
    stage = "replacement session";
    const newUrl = await chatUrl();
    expect(newUrl).not.toBe(addresses.sessionUrl);
    const newId = newUrl.split("/session/").at(-1)!;
    currentChat = newId;
    stage = "replacement prompt";
    const answer = await ask("Inspect the scanned cover of the current PDF using pdftoppm and tesseract. What catalog number is printed there?", newId);
    expect(answer.filter((part) => part.type === "text").map((part) => part.text).join(" ")).toContain(editionNumber);
    stage = "repeat promotion";
    expect((await promote()).status).toBe(200);
    expect(await chatUrl()).toBe(newUrl);
    expect(await latestAnswer(newId)).toContain(editionNumber);
  } finally {
    if (diagnosticTimer !== undefined) {
      clearTimeout(diagnosticTimer);
    }
    publisher.stop(true);
    try {
      await app.stop();
    } finally {
      for (const path of [root, ...app.temporaryPaths]) {
        rmSync(path, { recursive: true, force: true });
      }
    }
  }
}, 240_000);
