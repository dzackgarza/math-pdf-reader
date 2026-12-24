import { expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { ApiErrorSchema, GuessMetadataResponseSchema } from "../src/contract/library";
import { StoredItemSchema } from "../src/contract/store";

const RunSchema = z.strictObject({
  status: z.int(),
  body: z.json(),
  asked: z.int(),
  stored: StoredItemSchema,
});

const VALID = '{"title":"Perfect Lattices","authors":["Jacques Martinet"],"year":2003}';
const REFUSED = '{"title":"Perfect Lattices","authors":["Unknown"],"year":2003}';

function guessWith(...answers: string[]) {
  const run = Bun.spawnSync(
    [
      "unshare",
      "-rn",
      "sh",
      "-c",
      'ip link set lo up && exec "$@"',
      "sh",
      "bun",
      join(import.meta.dir, "guess-metadata-run.ts"),
      ...answers,
    ],
    { stdin: "ignore", stderr: "inherit" },
  );
  return RunSchema.parse(JSON.parse(run.stdout.toString()));
}

test("a guess of the fallback provider is recorded in the PDF after an answer that the schema refuses", () => {
  const { status, body, asked, stored } = guessWith(REFUSED, VALID);

  expect(status).toBe(200);
  expect(asked).toBe(2);
  const response = GuessMetadataResponseSchema.parse(body);
  expect(response.provider).toBe("ollama");
  expect(response.metadata).toEqual(JSON.parse(VALID));
  expect([response.item.title, response.item.titleSource]).toEqual(["Perfect Lattices", "guess"]);
  expect(stored.title).toEqual({ text: "Perfect Lattices", source: "guess" });
  expect([stored.authors, stored.year]).toEqual([["Jacques Martinet"], 2003]);
}, 30_000);

test("provider answers that the schema refuses leave the PDF as it was captured", () => {
  const { status, body, stored } = guessWith(REFUSED);

  expect(status).toBe(502);
  expect(ApiErrorSchema.parse(body).error.kind).toBe("metadata_guess_failed");
  expect(stored.title).toEqual({ text: "Download PDF", source: "capture-hint" });
  expect(stored.year).toBeNull();
}, 30_000);
