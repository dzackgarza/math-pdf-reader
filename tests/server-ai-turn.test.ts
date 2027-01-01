import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiSessionSchema } from "../src/contract/ai";
import { CONFIG_PATH, loadAppConfig } from "../src/contract/config";
import { fixtureExtractionManifest, storedBucket } from "./assistant-bucket";
import { askAssistant, assistantClient, freePort } from "./assistant-turn";
import { closedPortUrl } from "./bucket";

async function loopbackChat(
  reply: () => Promise<Response> | Response,
  env: Record<string, string> = {},
) {
  const model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: reply,
  });
  const home = mkdtempSync(join(tmpdir(), "pdf-bucket-ai-home-"));
  mkdirSync(join(home, ".config/opencode"), { recursive: true });
  writeFileSync(
    join(home, ".config/opencode/opencode.json"),
    JSON.stringify({
      providers: {
        opencode: { settings: { baseURL: new URL("/v1", model.url).href } },
      },
    }),
  );
  const config = loadAppConfig(CONFIG_PATH);
  const app = await storedBucket(
    config.ai.binary,
    undefined,
    freePort(),
    fixtureExtractionManifest(),
    {
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local/share"),
      HTTP_PROXY: closedPortUrl(),
      HTTPS_PROXY: closedPortUrl(),
      NO_PROXY: "127.0.0.1,localhost",
      ...env,
    },
    config,
  );
  const stop = async () => {
    await app.stop();
    model.stop(true);
  };
  try {
    const opened = await app.request("/api/ai/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "long-notes" }),
    });
    expect(opened.status).toBe(200);
    const { pairUrl, sessionUrl } = AiSessionSchema.parse(await opened.json());
    const assistantRequest = assistantClient(app.indexExport, pairUrl);
    const chat = sessionUrl.split("/session/").at(-1)!;
    const turn = () =>
      askAssistant(assistantRequest, chat, "What is on the cover?").then(
        (parts) => parts.map((part) => part.text).join(""),
        (error: Error) => error.message,
      );
    return { app, assistantRequest, chat, turn, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function completion(answer: string): Response {
  const event = (delta: { content?: string }, finish: "stop" | null) =>
    `data: ${JSON.stringify({
      id: "completion",
      object: "chat.completion.chunk",
      created: 1,
      model: "fixture",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return new Response(`${event({ content: answer }, null)}${event({}, "stop")}data: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("a turn that gives no answer is reported with the result that the assistant recorded", async () => {
  let answer = "The answer.";
  let refused = false;
  const { assistantRequest, chat, turn, stop } = await loopbackChat(() =>
    refused
      ? Response.json(
          {
            type: "error",
            error: {
              type: "FreeUsageLimitError",
              message: "Rate limit exceeded. Please try again later.",
            },
          },
          { status: 429 },
        )
      : completion(answer),
  );
  try {
    const answered = await turn();
    refused = true;
    const refusal = await turn();
    refused = false;
    answer = "";
    const silence = await turn();
    const selected = await assistantRequest(`/api/session/${chat}/model`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: { id: "absent-model", providerID: "opencode" },
      }),
    });
    expect(selected.status).toBe(204);
    const unavailable = await turn();

    expect({ answered, refusal, silence, unavailable }).toEqual({
      answered: "The answer.",
      refusal: expect.stringMatching(/failed: provider\.free-limit \(429\)/),
      silence: expect.stringMatching(/without text.*stop/),
      unavailable: expect.stringMatching(/failed: .*opencode\/absent-model/),
    });
  } finally {
    await stop();
  }
}, 30_000);

test("the assistant ends when the app ends", async () => {
  const { assistantRequest, stop } = await loopbackChat(() => completion("The answer."));
  const status = () =>
    assistantRequest("/api/info").then(
      (response) => response.status,
      () => "no response",
    );
  try {
    expect(await status()).toBe(200);
  } finally {
    await stop();
  }
  while ((await status()) !== "no response") {
    await Bun.sleep(50);
  }
}, 30_000);

test("the assistant finishes a turn that continues for longer than 10 seconds after the app published an extraction", async () => {
  const gate = join(mkdtempSync(join(tmpdir(), "pdf-bucket-gate-")), "gate");
  const published = Promise.withResolvers<void>();
  const { app, turn, stop } = await loopbackChat(
    async () => {
      await published.promise;
      await Bun.sleep(10_500);
      return completion("The answer.");
    },
    { TOKIO_WORKER_THREADS: "1", PDF_BUCKET_TEST_EXTRACTION_RECORDED: gate },
  );
  try {
    const answer = turn();
    const copies = await Promise.all(
      Array.from({ length: 40 }, () => app.request("/pdf/long-notes.pdf")),
    );
    expect(copies.map(({ status }) => status)).toEqual(copies.map(() => 200));
    await Promise.all(copies.map((copy) => copy.arrayBuffer()));
    const extracted = app.request("/api/items/long-notes/extractions/markdown", {
      method: "POST",
    });
    while (!existsSync(`${gate}.ready`)) {
      await Bun.sleep(10);
    }
    await Bun.sleep(100);
    writeFileSync(`${gate}.release`, "");
    expect((await extracted).status).toBe(200);
    published.resolve();
    expect(await answer).toBe("The answer.");
  } finally {
    await stop();
  }
}, 45_000);
