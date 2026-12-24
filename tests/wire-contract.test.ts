import { expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { ProvenanceSchema } from "../src/contract/capture";
import { GuessMetadataResultSchema, SourceLineageSchema } from "../src/contract/library";
import { PdfRecordSchema, ReadOutcomeListSchema, StoreFailureSchema } from "../src/contract/store";

const SCHEMAS = {
  GuessMetadataResult: GuessMetadataResultSchema,
  PdfRecord: PdfRecordSchema,
  Provenance: ProvenanceSchema,
  ReadOutcomeList: ReadOutcomeListSchema,
  SourceLineage: SourceLineageSchema,
  StoreFailure: StoreFailureSchema,
};

const CasesSchema = z.array(
  z
    .strictObject({
      name: z.string(),
      schema: z.enum([
        "GuessMetadataResult",
        "PdfRecord",
        "Provenance",
        "ReadOutcomeList",
        "SourceLineage",
        "StoreFailure",
      ]),
      value: z.json(),
      accepted_by: z.array(z.enum(["zod", "python", "rust"])),
      reason: z.string().optional(),
      zod_output: z.json().optional(),
    })
    .refine((entry) => entry.accepted_by.length % 3 === 0 || entry.reason !== undefined),
);

const cases = CasesSchema.parse(
  await Bun.file(join(import.meta.dir, "fixtures/wire-contract.json")).json(),
);

for (const { name, schema, value, accepted_by, zod_output } of cases) {
  test(`${schema}: ${name}`, () => {
    const parsed = SCHEMAS[schema].safeParse(value);

    expect(parsed.success).toBe(accepted_by.includes("zod"));
    if (parsed.success) {
      expect(JSON.parse(JSON.stringify(parsed.data))).toEqual(zod_output ?? value);
    }
  });
}
