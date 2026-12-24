import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

const RecordedErrorSchema = z.object({
  type: z.string(),
  message: z.string(),
  status: z.number().optional(),
});

const TurnResultSchema = z.object({
  data: z.tuple([
    z.object({
      outcome: z.enum(["succeeded", "failed", "interrupted"]),
      error: RecordedErrorSchema.optional(),
    }),
  ]),
});

export const MessagesSchema = z.object({
  data: z.array(
    z.object({
      finish: z.string().optional(),
      error: RecordedErrorSchema.optional(),
      retry: z.object({ attempt: z.number(), error: RecordedErrorSchema }).optional(),
      content: z.array(
        z
          .object({
            type: z.string(),
            text: z.string().optional(),
            name: z.string().optional(),
            state: z
              .object({
                status: z.string(),
                content: z.array(z.object({ text: z.string().optional() })).optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough(),
      ),
    }),
  ),
});

export function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = server.port;
  server.stop(true);
  if (port === undefined) {
    throw new Error("the temporary listener did not bind a port");
  }
  return port;
}

export function assistantClient(indexExport: string, pairUrl: string) {
  const origin = new URL(pairUrl).origin;
  const directory = join(dirname(indexExport), "ai");
  const password = readFileSync(join(directory, "password"), "utf8").trim();
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  return (path: string, init?: RequestInit) =>
    fetch(`${origin}${path}`, {
      ...init,
      headers: { ...init?.headers, Authorization: authorization },
    }).catch((error: Error) => {
      const output = readFileSync(join(directory, "opencode.log"), "utf8").trim();
      throw new Error(`the assistant gave no response to ${path}: ${error.message}\n${output}`);
    });
}

export async function askAssistant(
  assistantRequest: ReturnType<typeof assistantClient>,
  chat: string,
  text: string,
) {
  const prompt = await assistantRequest(`/api/session/${chat}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  expect(prompt.status).toBe(200);
  const waited = await assistantRequest(`/api/experimental/session/${chat}/wait`, {
    method: "POST",
    signal: AbortSignal.timeout(300_000),
  });
  expect(waited.status).toBe(204);
  const results = await assistantRequest(
    `/api/session/${chat}/message?type=idle&order=desc&limit=1`,
  );
  expect(results.status).toBe(200);
  const [{ outcome, error }] = TurnResultSchema.parse(await results.json()).data;
  if (outcome !== "succeeded") {
    const status = error?.status === undefined ? "" : ` (${error.status})`;
    const reason = error === undefined ? "" : `: ${error.type}${status}: ${error.message}`;
    throw new Error(`the assistant's turn ${outcome}${reason}`);
  }
  const messages = await assistantRequest(
    `/api/session/${chat}/message?type=assistant&order=desc&limit=1`,
  );
  expect(messages.status).toBe(200);
  const answers = MessagesSchema.parse(await messages.json()).data;
  const parts = answers.flatMap((message) => message.content);
  if (!parts.some((part) => part.type === "text" && part.text !== undefined && part.text !== "")) {
    const finish = answers.map((message) => message.finish).join(", ");
    throw new Error(`the assistant ended its turn without text (finish: ${finish})`);
  }
  return parts;
}
