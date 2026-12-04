import { z } from "zod";
import {
  ActivitySchema,
  CollectionSchema,
  ItemNoteSchema,
  MirrorSchema,
  PreferencesSchema,
  ReadingSchema,
  ReadingSessionSchema,
  SavedSearchSchema,
  SourceLineageSchema,
  SourceCheckSchema,
  ZoteroRecordSchema,
} from "./library";
import { StoredItemSchema } from "./store";
import { NonEmptySchema } from "./text";

export const ItemFilingSchema = z.strictObject({
  tags: z.array(NonEmptySchema),
  collections: z.array(NonEmptySchema),
  notes: z.array(ItemNoteSchema),
  reading: ReadingSchema,
  sourceCheck: SourceCheckSchema,
  mirrors: z.array(MirrorSchema),
  sourceLineage: SourceLineageSchema.optional(),
  modifiedAt: z.iso.datetime({ offset: true }),
  zotero: ZoteroRecordSchema.optional(),
});

export const OrganizationSchema = z.strictObject({
  version: z.literal(2),
  collections: z.array(CollectionSchema),
  savedSearches: z.array(SavedSearchSchema),
  items: z.record(NonEmptySchema, ItemFilingSchema),
  activity: z.array(ActivitySchema),
  preferences: PreferencesSchema,
});

export const SessionsSchema = z.strictObject({
  version: z.literal(1),
  sessions: z.array(ReadingSessionSchema),
});

export const RemovedKeysSchema = z.strictObject({
  version: z.literal(1),
  keys: z.array(NonEmptySchema),
});

const ExtractionFileRecordSchema = z.strictObject({
  name: NonEmptySchema,
  sizeBytes: z.int().nonnegative(),
});

export const ExtractionRecordSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("none") }),
  z.strictObject({
    status: z.literal("extracted"),
    sourceKind: z.enum(["arxiv_latex", "ocr", "document_structure"]),
    authoritative: z.boolean(),
    markdown: ExtractionFileRecordSchema.optional(),
    files: z.array(ExtractionFileRecordSchema),
  }),
  z.strictObject({
    status: z.literal("unlabelled"),
    reason: NonEmptySchema,
    markdown: ExtractionFileRecordSchema,
    files: z.array(ExtractionFileRecordSchema),
  }),
]);

export const ExportedItemSchema = StoredItemSchema.extend({
  filing: ItemFilingSchema,
  extraction: ExtractionRecordSchema,
});

export const IndexExportSchema = z.strictObject({
  version: z.literal(3),
  collections: z.array(CollectionSchema),
  savedSearches: z.array(SavedSearchSchema),
  activity: z.array(ActivitySchema),
  preferences: PreferencesSchema,
  sessions: z.array(ReadingSessionSchema),
  items: z.array(ExportedItemSchema),
});

export type ItemFiling = z.infer<typeof ItemFilingSchema>;
export type Organization = z.infer<typeof OrganizationSchema>;
export type Sessions = z.infer<typeof SessionsSchema>;
export type RemovedKeys = z.infer<typeof RemovedKeysSchema>;
export type ExtractionRecord = z.infer<typeof ExtractionRecordSchema>;
export type ExportedItem = z.infer<typeof ExportedItemSchema>;
export type IndexExport = z.infer<typeof IndexExportSchema>;
