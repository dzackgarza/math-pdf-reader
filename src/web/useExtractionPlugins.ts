import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import type { BucketItem } from "../contract/library";
import { Sha256Schema } from "../contract/text";
import { onBucketEvent } from "./bucketEvents";
import type { ExtractionAttempt } from "./libraryActions";
import { useKeyedAttempts } from "./useKeyedAttempts";
import {
  EXTRACTION_OUTCOME_STATUS,
  type ExtractionOutcome,
  ExtractionOutcomeSchema,
  type ExtractionPlugin,
  ExtractionPluginsResponseSchema,
} from "../contract/extraction";
import { requestError } from "./useLibraryApi";

export type PluginsState =
  | { status: "loading" }
  | { status: "ready"; plugins: ExtractionPlugin[] }
  | { status: "failed"; message: string };

const OUTCOME_STATUSES = new Set<number>(Object.values(EXTRACTION_OUTCOME_STATUS));

async function fetchPlugins(): Promise<ExtractionPlugin[]> {
  const response = await fetch("/api/plugins/extractions");
  if (!response.ok) {
    throw await requestError(response);
  }
  return ExtractionPluginsResponseSchema.parse(await response.json()).plugins;
}

export function useExtractionPlugins(): PluginsState {
  const [state, setState] = useState<PluginsState>({ status: "loading" });
  useEffect(() => {
    fetchPlugins().then(
      (plugins) => setState({ status: "ready", plugins }),
      (error: Error) => {
        console.error(`Extraction plugins: ${error.message}`);
        setState({ status: "failed", message: error.message });
      },
    );
  }, []);
  return state;
}

const Activity = z.record(
  z.string(),
  z.strictObject({
    sha256: Sha256Schema,
    failure: ExtractionOutcomeSchema.nullable(),
  }),
);

export function useExtractionActivity(items: BucketItem[], refresh: () => void) {
  const [jobs, setJobs] = useState<z.infer<typeof Activity>>({});
  const [pending, setPending] = useKeyedAttempts<ExtractionAttempt>();
  useEffect(
    () =>
      onBucketEvent("extraction", (event) => {
        const snapshot = Activity.parse(JSON.parse(event.data));
        setJobs(snapshot);
        refresh();
      }),
    [refresh],
  );

  const attempts = useMemo(() => {
    const result = new Map<string, ExtractionAttempt>();
    for (const item of items) {
      const job = jobs[item.id];
      const local = pending.get(`${item.id}:${item.provenance.original_sha256}`);
      if (local?.kind === "running") {
        result.set(item.id, local);
      } else if (job?.sha256 === item.provenance.original_sha256) {
        result.set(
          item.id,
          job.failure === null ? { kind: "running" } : { kind: "finished", outcome: job.failure },
        );
      } else if (local) {
        result.set(item.id, local);
      }
    }
    return result;
  }, [items, jobs, pending]);
  return [attempts, setPending] as const;
}

export async function runExtraction(
  key: string,
  pluginId: string | null,
): Promise<ExtractionOutcome | null> {
  if (pluginId === null) {
    const response = await fetch(`/api/items/${encodeURIComponent(key)}/enrichment`, {
      method: "POST",
    });
    if (!response.ok) throw await requestError(response);
    return null;
  }
  const path = `/api/items/${encodeURIComponent(key)}/extractions/${encodeURIComponent(pluginId)}`;
  const response = await fetch(path, { method: "POST" });
  if (!OUTCOME_STATUSES.has(response.status)) {
    throw await requestError(response);
  }
  const outcome = ExtractionOutcomeSchema.parse(await response.json());
  const expected = EXTRACTION_OUTCOME_STATUS[outcome.status];
  if (response.status !== expected) {
    throw new Error(
      `the server answered a ${outcome.status} run with ${response.status}, not ${expected}`,
    );
  }
  return outcome;
}
