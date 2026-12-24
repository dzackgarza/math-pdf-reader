import { exportContracts, type JsonSchema, type JsonValue, printSchema } from "./contract-export";

const INLINED = ["ItemTitle", "Read", "Unreadable", "ReadOutcome"] as const;

const exported = exportContracts(INLINED, ({ jsonSchema }) => {
  if (jsonSchema.format === "uri" || jsonSchema.format === "date-time") {
    delete jsonSchema.pattern;
  }
  if (jsonSchema.const !== undefined) {
    jsonSchema.enum = [jsonSchema.const];
    if (typeof jsonSchema.const === "number") {
      jsonSchema.type = "integer";
    }
    delete jsonSchema.const;
  }
});

function isSchema(value: JsonValue | undefined): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pascal(word: string): string {
  return word
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function discriminator(variant: JsonSchema): string | undefined {
  const properties = variant.properties;
  if (!isSchema(properties)) {
    return undefined;
  }
  for (const property of Object.values(properties)) {
    if (isSchema(property) && Array.isArray(property.enum) && property.enum.length === 1) {
      return String(property.enum[0]);
    }
  }
  return undefined;
}

function exhaustiveRecord(schema: JsonSchema): void {
  const names = schema.propertyNames;
  if (!isSchema(names) || !Array.isArray(names.enum) || !isSchema(schema.additionalProperties)) {
    return;
  }
  const value = schema.additionalProperties;
  schema.properties = Object.fromEntries(names.enum.map((name) => [String(name), value]));
  schema.additionalProperties = false;
  delete schema.propertyNames;
}

function name(schema: JsonSchema, path: string, nested: boolean): void {
  exhaustiveRecord(schema);
  if (nested && schema.$ref === undefined && (schema.enum !== undefined || schema.type === "object" || schema.oneOf !== undefined)) {
    schema.title = path;
  }
  if (isSchema(schema.properties)) {
    for (const [property, child] of Object.entries(schema.properties)) {
      if (isSchema(child)) {
        name(child, path + pascal(property), true);
      }
    }
  }
  for (const keyword of ["oneOf", "anyOf"]) {
    const variants = schema[keyword];
    if (Array.isArray(variants)) {
      variants.forEach((variant, index) => {
        if (isSchema(variant)) {
          name(variant, path + pascal(discriminator(variant) ?? `Variant${index}`), true);
        }
      });
    }
  }
  if (isSchema(schema.items)) {
    name(schema.items, `${path}Item`, true);
  }
  if (isSchema(schema.additionalProperties)) {
    name(schema.additionalProperties, `${path}Value`, true);
  }
}

for (const [id, definition] of exported) {
  name(definition, id, false);
}
printSchema({ $defs: Object.fromEntries(exported) });
