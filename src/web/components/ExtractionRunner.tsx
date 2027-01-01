import { AlertTriangle, LoaderCircle, Play, RotateCcw } from "lucide-react";
import prettyBytes from "pretty-bytes";
import { type ReactNode, useState } from "react";
import { type ExtractionPlugin, type PdfLimit, pluginAcceptsUrl } from "../../contract/extraction";
import type { BucketItem } from "../../contract/library";
import type { ExtractionAttempt } from "../libraryActions";
import type { PluginsState } from "../useExtractionPlugins";

export type ItemExtractionActions = {
  item: BucketItem;
  plugins: PluginsState;
  attempt: ExtractionAttempt | undefined;
  onRun: (pluginId: string | null) => void;
};

function pluginName(plugins: ExtractionPlugin[], id: string): string {
  const plugin = plugins.find((candidate) => candidate.id === id);
  return plugin === undefined ? id : plugin.name;
}

function limitText(limit: PdfLimit, observed: number | string): string {
  if (limit.kind === "source") {
    return `this PDF is not from ${limit.value}`;
  }
  if (typeof observed !== "number") {
    return "this PDF does not satisfy the plugin's input requirements";
  }
  return limit.kind === "max_pages"
    ? `this PDF has ${observed} pages; the plugin accepts at most ${limit.value}`
    : `this PDF is ${prettyBytes(observed)}; the plugin accepts at most ${prettyBytes(limit.value)}`;
}

function Outcome({
  attempt,
  plugins,
}: {
  attempt: ExtractionAttempt;
  plugins: ExtractionPlugin[];
}) {
  if (attempt.kind === "running") return null;
  if (attempt.kind === "error") {
    return (
      <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
        {attempt.message}
      </p>
    );
  }
  const { outcome } = attempt;
  const name = pluginName(plugins, outcome.plugin_id);
  if (outcome.status === "succeeded") return null;
  if (outcome.status === "rejected") {
    return (
      <div role="alert" className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
        <p className="flex items-center gap-2 font-medium">
          <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" /> {name} did not run
        </p>
        <ul className="mt-1 list-disc pl-6">
          {outcome.violations.map((violation) => (
            <li key={violation.limit.kind}>{limitText(violation.limit, violation.observed)}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (outcome.status === "timed_out") {
    return (
      <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
        <p className="flex items-center gap-2 font-medium">
          <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" /> {name} ran past its{" "}
          {outcome.seconds} s limit and was stopped; nothing was written
        </p>
      </div>
    );
  }
  return (
    <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
      <p className="flex items-center gap-2 font-medium">
        <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" /> {name} exited with code{" "}
        {outcome.exit_code}; nothing was written
      </p>
      <pre className="mt-2 max-h-48 overflow-auto rounded bg-panel/70 p-2 font-mono text-xs whitespace-pre-wrap">
        {outcome.stderr.trim() === "" ? "(no stderr)" : outcome.stderr}
      </pre>
    </div>
  );
}

function RunControls({
  item,
  plugins,
  onRun,
}: {
  item: BucketItem;
  plugins: ExtractionPlugin[];
  onRun: (pluginId: string) => void;
}) {
  const available = plugins.filter((plugin) => pluginAcceptsUrl(plugin, item.provenance.pdf_url));
  const [chosen, setChosen] = useState(available.length > 0 ? available[0].id : "");
  const selected = available.some((plugin) => plugin.id === chosen)
    ? chosen
    : (available[0]?.id ?? "");
  if (available.length === 0) {
    return <p className="text-sm text-muted">No extraction plugin accepts this source.</p>;
  }
  return (
    <div className="flex items-center gap-2">
      <select
        aria-label="Extraction plugin"
        value={selected}
        onChange={(event) => setChosen(event.target.value)}
        title={plugins.find((plugin) => plugin.id === chosen)?.accepted_inputs[0]?.label}
        className="min-w-0 flex-1 rounded-md border border-line bg-panel px-2 py-1.5 text-sm"
      >
        {available.map((plugin) => (
          <option key={plugin.id} value={plugin.id}>
            {plugin.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-label="Run extraction"
        title="Run extraction"
        disabled={selected === ""}
        onClick={() => onRun(selected)}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line hover:bg-surface disabled:opacity-60"
      >
        <Play aria-hidden className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function extractionStatus(item: BucketItem, attempt: ExtractionAttempt | undefined) {
  if (attempt?.kind === "running") return "running";
  if (attempt?.kind === "error" || attempt?.kind === "finished" || item.enrichmentFailure) {
    return "failed";
  }
  return item.extraction.status;
}

export default function ExtractionRunner({
  item,
  plugins,
  attempt,
  onRun,
  children,
}: ItemExtractionActions & { children?: ReactNode }) {
  const status = extractionStatus(item, attempt);
  if (status === "running") {
    return (
      <div className="space-y-2">
        <p role="status" className="flex items-center gap-2 text-sm text-muted">
          <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />
          Extracting…
        </p>
        {children}
      </div>
    );
  }

  const failed = status === "failed";
  const unlabelled = item.extraction.status === "unlabelled";
  const retry =
    attempt?.kind === "finished"
      ? attempt.outcome.plugin_id
      : attempt?.kind === "error"
        ? attempt.pluginId
        : null;
  return (
    <div className="w-full min-w-0 space-y-1 text-sm">
      {(failed || unlabelled) && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="inline-flex items-center gap-1.5 text-warning">
            <AlertTriangle aria-hidden className="h-3.5 w-3.5" />
            {failed ? "Extraction failed" : "Unlabelled extraction"}
          </span>
          {failed && (
            <button
              type="button"
              aria-label="Retry extraction"
              onClick={() => onRun(retry)}
              className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-1 font-medium text-accent hover:bg-surface"
            >
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
              Retry
            </button>
          )}
        </div>
      )}
      <details key={item.id} className="space-y-2">
        <summary
          aria-label="Extraction options"
          className="cursor-pointer text-muted hover:text-ink"
        >
          {failed || unlabelled
            ? "Details and alternatives"
            : status === "extracted"
              ? "Files and options"
              : "Extract text"}
        </summary>
        {children}
        {attempt?.kind === "error" || attempt?.kind === "finished" ? (
          <Outcome attempt={attempt} plugins={plugins.status === "ready" ? plugins.plugins : []} />
        ) : item.enrichmentFailure ? (
          <p
            role="alert"
            className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-danger"
          >
            {item.enrichmentFailure}
          </p>
        ) : null}
        {item.extraction.status === "unlabelled" && (
          <p className="text-warning">
            Missing source label ({item.extraction.reason}). Run extraction again to identify the
            source.
          </p>
        )}
        {plugins.status === "ready" ? (
          <RunControls item={item} plugins={plugins.plugins} onRun={onRun} />
        ) : plugins.status === "failed" ? (
          <p role="alert" className="text-danger">
            Could not list providers. {plugins.message}
          </p>
        ) : (
          <p className="text-muted">Loading providers…</p>
        )}
      </details>
    </div>
  );
}
