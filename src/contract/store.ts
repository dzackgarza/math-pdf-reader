import { z } from "zod";
import { ProvenanceSchema } from "./capture";
import { SourceLineageSchema, TitleSourceSchema } from "./library";
import { NonEmptySchema } from "./text";

export const ItemTitleSchema = z.strictObject({
  text: NonEmptySchema,
  source: TitleSourceSchema,
});

export const PdfRecordSchema = z.strictObject({
  provenance: ProvenanceSchema,
  title: ItemTitleSchema,
  authors: z.array(NonEmptySchema),
  year: z.int().nullable(),
  abstract: NonEmptySchema.nullable(),
  source_lineage: SourceLineageSchema.nullable(),
  pages: z.int().min(1),
});

export const ReadSchema = z.strictObject({ status: z.literal("read"), record: PdfRecordSchema });

export const UnreadableSchema = z.strictObject({
  status: z.literal("unreadable"),
  message: NonEmptySchema,
});

export const ReadOutcomeSchema = z.discriminatedUnion("status", [ReadSchema, UnreadableSchema]);

export const ReadOutcomeListSchema = z.array(ReadOutcomeSchema);

export const StoreFailureSchema = z.strictObject({
  kind: z.enum(["unreadable_pdf", "missing_provenance", "invalid_metadata"]),
  message: NonEmptySchema,
});

export const StoredItemSchema = PdfRecordSchema.omit({ pages: true, source_lineage: true }).extend({
  key: NonEmptySchema,
});

export type PdfRecord = z.infer<typeof PdfRecordSchema>;
export type StoredItem = z.infer<typeof StoredItemSchema>;
