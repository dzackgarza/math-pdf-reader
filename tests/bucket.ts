import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import { type AppConfig, CONFIG_PATH, loadAppConfig, REPO_ROOT } from "../src/contract/config";

export const SERVER_BINARY = join(REPO_ROOT, "target/debug/pdf-bucket");
export const SHIPPED_EXTRACTIONS_MANIFEST = join(REPO_ROOT, "plugins/manifests/extractions.json");
export const EXTRACTIONS_MANIFEST = join(import.meta.dir, "fixtures/plugins/no-extractions.json");
const WITHOUT_PROVIDER_KEYS = {
  MISTRAL_API_KEY: undefined,
  MINERU_API_KEY: undefined,
  MINERU_API_TOKEN: undefined,
  GEMINI_API_KEY: undefined,
};

const verifiedRuntime = new Set<string>();

export function requireTestRuntime(target: "python" | "server" | "web"): void {
  if (verifiedRuntime.has(target)) return;
  const check = Bun.spawnSync(
    ["python3", join(REPO_ROOT, "scripts/test-runtime.py"), "check", target],
    {
      cwd: REPO_ROOT,
      env: process.env,
      stdout: "inherit",
      stderr: "pipe",
    },
  );
  if (check.exitCode !== 0) throw new Error(check.stderr.toString());
  verifiedRuntime.add(target);
}

export type BucketOptions = {
  root: string;
  zoteroUrl: string;
  extractionsManifest: string;
  indexExport?: string;
  config?: AppConfig;
  extensions?: string;
  appBuild?: string;
  checkout?: string;
  env?: Record<string, string>;
  log?: string;
};

export type Bucket = {
  origin: string;
  indexExport: string;
  temporaryPaths: string[];
  request(path: string, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
};

function scratch(name: string, temporaryPaths: string[]): string {
  const path = mkdtempSync(join(tmpdir(), `pdf-bucket-${name}-`));
  temporaryPaths.push(path);
  return path;
}

function configPath(config: AppConfig | undefined, temporaryPaths: string[]): string {
  if (config === undefined) {
    return CONFIG_PATH;
  }
  const path = join(scratch("config", temporaryPaths), "pdf-bucket.config.json");
  writeFileSync(path, JSON.stringify(config));
  return path;
}

function spawnBucket(options: BucketOptions) {
  requireTestRuntime("server");
  const temporaryPaths: string[] = [];
  const indexExport = options.indexExport ?? join(scratch("export", temporaryPaths), "index.json");
  const configFile = configPath(options.config, temporaryPaths);
  const extensions = options.extensions ?? scratch("extensions", temporaryPaths);
  const appBuild = options.appBuild ?? scratch("app-build", temporaryPaths);
  const command = [
    SERVER_BINARY,
    "serve",
    options.root,
    options.zoteroUrl,
    options.extractionsManifest,
    "--index-export",
    indexExport,
    "--config",
    configFile,
    "--extensions",
    extensions,
    "--app-build",
    appBuild,
    "--checkout",
    options.checkout ?? REPO_ROOT,
  ];
  const server = Bun.spawn(command, {
    stdin: "pipe",
    stdout: "pipe",
    stderr: options.log === undefined ? "inherit" : Bun.file(options.log),
    env: { ...process.env, ...WITHOUT_PROVIDER_KEYS, ...options.env },
  });
  return { server, command, indexExport, temporaryPaths };
}

async function reachesGate(server: Bun.Subprocess, gate: string, base: string): Promise<void> {
  while (!existsSync(`${base}.ready`)) {
    if (server.exitCode !== null) {
      throw new Error(`pdf-bucket serve exited with ${server.exitCode} before ${gate}`);
    }
    await Bun.sleep(10);
  }
}

export async function killAtGate(
  options: BucketOptions,
  gate: string,
  act?: (origin: string) => Promise<Response>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "pdf-bucket-gate-"));
  const base = join(directory, "gate");
  const spawned = spawnBucket({ ...options, env: { ...options.env, [gate]: base } });
  const { server, temporaryPaths } = spawned;
  const answer =
    act === undefined ? undefined : act(await printedOrigin(spawned)).catch(() => undefined);
  await reachesGate(server, gate, base);
  server.kill("SIGKILL");
  await server.exited;
  await answer;
  removeDirectories([directory, ...temporaryPaths]);
}

function removeDirectories(paths: string[]): void {
  for (const path of paths) {
    rmSync(path, { recursive: true });
  }
}

export async function failedStart(options: BucketOptions): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "pdf-bucket-failed-start-"));
  const log = join(directory, "server.log");
  const { server, temporaryPaths } = spawnBucket({ ...options, log });
  const exitCode = await server.exited;
  if (exitCode !== 1) {
    throw new Error(`the start ended with ${exitCode}, not 1`);
  }
  const printed = readFileSync(log, "utf8");
  removeDirectories([directory, ...temporaryPaths]);
  return printed;
}

async function printedOrigin({ server, command }: ReturnType<typeof spawnBucket>): Promise<string> {
  const reader = server.stdout.getReader();
  let printed = "";
  while (!printed.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) {
      throw new Error(`pdf-bucket serve exited before printing its origin: ${command.join(" ")}`);
    }
    printed += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return printed.trim();
}

export async function serveBucket(options: BucketOptions): Promise<Bucket> {
  const spawned = spawnBucket(options);
  const { server, indexExport, temporaryPaths } = spawned;
  const origin = await printedOrigin(spawned);
  return {
    origin,
    indexExport,
    temporaryPaths,
    request: (path, init) => fetch(new URL(path, origin), init),
    stop: async () => {
      server.kill();
      await server.exited;
    },
  };
}

export function closedPortUrl(): string {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const url = server.url.origin;
  server.stop(true);
  return url;
}

export async function subscribeEvents(app: Bucket) {
  const response = await app.request("/api/events");
  if (response.body === null) {
    throw new Error("the event stream response has no body");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const received: { name: string; data: string }[] = [];
  let buffered = "";
  return {
    async next<T>(name: string, schema: z.ZodType<T>): Promise<T> {
      for (;;) {
        const index = received.findIndex((event) => event.name === name);
        if (index !== -1) {
          const [event] = received.splice(index, 1);
          return schema.parse(JSON.parse(event.data));
        }
        const chunk = await reader.read();
        if (chunk.done) {
          throw new Error(`the event stream ended before a ${name} event`);
        }
        buffered += decoder.decode(chunk.value, { stream: true });
        const blocks = buffered.split("\n\n");
        buffered = blocks.pop() ?? "";
        for (const block of blocks) {
          const fields = new Map(
            block.split("\n").map((line) => {
              const colon = line.indexOf(":");
              return [line.slice(0, colon), line.slice(colon + 1).trimStart()] as const;
            }),
          );
          const event = fields.get("event");
          const data = fields.get("data");
          if (event !== undefined && data !== undefined) {
            received.push({ name: event, data });
          }
        }
      }
    },
    close: () => reader.cancel(),
  };
}

export const TEN_PAGE_NOTES = join(import.meta.dir, "fixtures/ten-page-notes.pdf");

export const EXTRACTOR = join(import.meta.dir, "fixtures/plugins/extractor.sh");

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function bucketWithExtractors(
  plugins: { mode: string; maxPages: number; source?: "arxiv" }[],
  appConfig: AppConfig = loadAppConfig(CONFIG_PATH),
) {
  const root = mkdtempSync(join(tmpdir(), "pdf-bucket-extract-"));
  const manifestPath = join(
    mkdtempSync(join(tmpdir(), "pdf-bucket-manifest-")),
    "extractions.json",
  );
  const manifest = {
    plugins: plugins.map(({ mode, maxPages, source }) => ({
      id: mode,
      name: `Fixture extractor (${mode})`,
      source_kind: "document_structure",
      authoritative: true,
      command: ["sh", EXTRACTOR, mode, "$pdf", "$output"],
      accepted_inputs: [
        {
          kind: "pdf",
          id: "pdf",
          label: "PDF",
          limits: [
            { kind: "max_pages", value: maxPages },
            ...(source === undefined
              ? []
              : [{ kind: "source", value: source }]),
          ],
        },
      ],
    })),
  };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const app = await serveBucket({
    root,
    zoteroUrl: closedPortUrl(),
    extractionsManifest: manifestPath,
    config: appConfig,
  });
  const form = new FormData();
  form.set(
    "pdf",
    new File([readFileSync(TEN_PAGE_NOTES)], "lattices.pdf", {
      type: "application/pdf",
    }),
  );
  form.set("pdf_url", "https://www.math.example.edu/~author/lattices.pdf");
  form.set("title_hint", "Ten Lectures on Integral Lattices");
  const captured = await app.request("/capture-bytes", {
    method: "POST",
    body: form,
  });
  expect(captured.status).toBe(200);
  return { root, app, manifestPath };
}
