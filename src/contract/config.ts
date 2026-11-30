import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { NonEmptySchema } from "./text";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const CONFIG_PATH = join(REPO_ROOT, "pdf-bucket.config.json");

export const AppConfigSchema = z.strictObject({
  server: z.strictObject({
    host: NonEmptySchema,
    port: z.number().int().positive(),
  }),
  capture: z.strictObject({
    min_frame_width: z.number().int().positive(),
    min_frame_height: z.number().int().positive(),
    link_origin_max_age_seconds: z.number().int().positive(),
    native_open_timeout_seconds: z.number().int().positive(),
    firefox_addon_id: NonEmptySchema,
  }),
  zotero: z.strictObject({ url: z.url({ protocol: /^http$/ }) }),
  arxiv: z.strictObject({
    api_url: z.url(),
    abs_url: z.url(),
    pdf_url: z.url(),
    e_print_url: z.url(),
    request_interval_seconds: z.number().int().nonnegative(),
  }),
  rebuild: z.strictObject({
    concurrent_downloads: z.number().int().positive(),
    download_timeout_seconds: z.number().int().positive(),
  }),
  plugins: z.strictObject({
    extraction_timeout_seconds: z.number().int().positive(),
    send_extraction_chain: z.array(z.string().min(1)).min(1),
  }),
  ai: z.strictObject({
    binary: NonEmptySchema,
    port: z.number().int().positive(),
    model: NonEmptySchema,
    startup_timeout_seconds: z.number().int().positive(),
  }),
  store: z.strictObject({ command_timeout_seconds: z.number().int().positive() }),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;

export function loadAppConfig(configPath: string): AppConfig {
  return AppConfigSchema.parse(JSON.parse(readFileSync(configPath, "utf8")));
}

export const STORE_COMMAND = [join(REPO_ROOT, ".venv/bin/pdfbucket")];
