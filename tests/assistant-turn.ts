import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

export const MessagesSchema = z.object({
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
  const password = readFileSync(
    join(dirname(indexExport), "ai/password"),
    "utf8",
  ).trim();
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  return (path: string, init?: RequestInit) =>
    fetch(`${origin}${path}`, {
      ...init,
      headers: { ...init?.headers, Authorization: authorization },
    });
}

export async function askAssistant(
  assistantRequest: ReturnType<typeof assistantClient>,
  chat: string,
  text: string,
) {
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
