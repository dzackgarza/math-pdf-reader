import { exportContracts, type JsonSchema, printSchema } from "./contract-export";

const DOCUMENTS = ["ReadOutcomeList", "StoreFailure", "GuessMetadataResult"] as const;
const EXACT_URL = "pdfbucket.scalars.ExactUrl";

const exported = exportContracts([], ({ jsonSchema }) => {
  if (jsonSchema.format === "uri") {
    jsonSchema["x-python-type"] = EXACT_URL;
  }
  if (jsonSchema.pattern !== undefined) {
    jsonSchema.pattern = jsonSchema.pattern.replaceAll("\\d", "[0-9]");
  }
});

const definitions: Record<string, JsonSchema> = {};

function include(id: string): void {
  if (definitions[id] !== undefined) {
    return;
  }
  const definition = exported.get(id);
  if (definition === undefined) {
    throw new Error(`src/contract exports no ${id}Schema`);
  }
  definitions[id] = definition;
  for (const [, referenced] of JSON.stringify(definition).matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g)) {
    include(referenced);
  }
}

DOCUMENTS.forEach(include);
printSchema({
  $defs: definitions,
  oneOf: DOCUMENTS.map((id) => ({ $ref: `#/$defs/${id}` })),
});
