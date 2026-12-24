import { z } from "zod";
import * as ai from "../src/contract/ai";
import * as capture from "../src/contract/capture";
import * as config from "../src/contract/config";
import * as extraction from "../src/contract/extraction";
import * as files from "../src/contract/files";
import * as library from "../src/contract/library";
import * as store from "../src/contract/store";
import * as text from "../src/contract/text";

export type JsonSchema = { [keyword: string]: JsonValue };
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonSchema;

type Override = NonNullable<Parameters<typeof z.toJSONSchema>[1]>["override"];

const SUFFIX = "Schema";

function contracts(): Map<string, z.ZodType> {
  const named = new Map<string, z.ZodType>();
  const seen = new Set<z.ZodType>();
  for (const module of [text, ai, capture, config, extraction, library, files, store]) {
    for (const [name, value] of Object.entries(module)) {
      if (name.endsWith(SUFFIX) && value instanceof z.ZodType && !seen.has(value)) {
        seen.add(value);
        named.set(name.slice(0, -SUFFIX.length), value);
      }
    }
  }
  return named;
}

export function exportContracts(inlined: readonly string[], override: Override): Map<string, JsonSchema> {
  const named = contracts();
  for (const name of inlined) {
    if (!named.delete(name)) {
      throw new Error(`src/contract exports no ${name}${SUFFIX}`);
    }
  }
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of named) {
    registry.add(schema, { id });
  }
  const { schemas } = z.toJSONSchema(registry, {
    uri: (id) => `#/$defs/${id}`,
    unrepresentable: "throw",
    override,
  });
  return new Map(
    Object.entries(schemas).map(([id, { $schema, $id, ...schema }]) => [id, schema as JsonSchema]),
  );
}

export function printSchema(document: JsonSchema): void {
  process.stdout.write(
    `${JSON.stringify({ $schema: "https://json-schema.org/draft/2020-12/schema", ...document }, null, 2)}\n`,
  );
}
