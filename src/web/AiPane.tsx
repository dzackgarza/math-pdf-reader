import {
  AlertTriangle,
  LoaderCircle,
  MessageSquare,
  PanelRightClose,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { AiSessionRequestSchema, AiSessionSchema } from "../contract/ai";
import ExtractionRunner, { extractionStatus } from "./components/ExtractionRunner";
import type { ReaderExtraction } from "./readerTabs";
import { request } from "./useLibraryApi";

const STORAGE_KEY = "pdf-bucket.ai-pane";
const MIN_WIDTH = 320;
const MAX_WIDTH = 800;
const DEFAULT_WIDTH = 420;

const SavedPaneSchema = z.strictObject({
  collapsed: z.boolean(),
  width: z.number().int().min(MIN_WIDTH).max(MAX_WIDTH),
});
type SavedPane = z.infer<typeof SavedPaneSchema>;

function readPane(): SavedPane {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw === null
    ? { collapsed: true, width: DEFAULT_WIDTH }
    : SavedPaneSchema.parse(JSON.parse(raw));
}

export function useAiPane() {
  const [pane, setPane] = useState(readPane);
  const change = useCallback((next: Partial<SavedPane>) => {
    setPane((current) => {
      const saved = { ...current, ...next };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      return saved;
    });
  }, []);
  return { pane, change };
}

type Session =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; address: string };

type PaneProps = {
  itemKey: string;
  pane: SavedPane;
  onChange: (next: Partial<SavedPane>) => void;
  extraction: ReturnType<ReaderExtraction>;
};

function Chat({ itemKey }: { itemKey: string }) {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setSession({ status: "loading" });
    request(
      AiSessionSchema,
      "POST",
      "/api/ai/session",
      AiSessionRequestSchema.parse({ key: itemKey }),
    )
      .then(({ pairUrl }) => {
        if (current) {
          setSession({ status: "ready", address: pairUrl });
        }
      })
      .catch((error: Error) => {
        console.error(`The assistant is not available: ${error.message}`);
        if (current) {
          setSession({ status: "failed", message: error.message });
        }
      });
    return () => {
      current = false;
    };
  }, [itemKey, attempt]);

  if (session.status === "loading") {
    return (
      <output className="flex items-center gap-2 p-4 text-sm text-muted">
        <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> Starting the assistant
      </output>
    );
  }
  if (session.status === "failed") {
    return (
      <div role="alert" className="p-4 text-sm">
        <p className="flex items-center gap-2 font-medium text-danger">
          <AlertTriangle aria-hidden className="h-4 w-4" /> The assistant is not available
        </p>
        <p className="mt-2 break-words whitespace-pre-wrap text-muted">{session.message}</p>
        <button
          type="button"
          onClick={() => setAttempt((count) => count + 1)}
          className="mt-3 inline-flex items-center gap-2 rounded-md border border-line px-2.5 py-1.5 hover:bg-surface"
        >
          <RefreshCw aria-hidden className="h-3.5 w-3.5" /> Try again
        </button>
      </div>
    );
  }
  return (
    <iframe title="Assistant" src={session.address} className="h-full w-full border-0 bg-panel" />
  );
}

export function AiPane({ itemKey, pane, onChange, extraction }: PaneProps) {
  const [dragging, setDragging] = useState(false);
  const start = useRef({ x: 0, width: 0 });

  const status = extraction && extractionStatus(extraction.item, extraction.attempt);
  const showActivity = status === "running" || status === "failed" || status === "unlabelled";
  if (pane.collapsed) {
    return (
      <aside className="flex w-9 shrink-0 flex-col items-center border-l border-line bg-panel pt-2">
        <button
          type="button"
          aria-label="Open the assistant"
          title="Open the assistant"
          onClick={() => onChange({ collapsed: false })}
          className="flex h-7 w-7 items-center justify-center rounded text-muted hover:bg-ink/[0.08] hover:text-ink"
        >
          <MessageSquare aria-hidden className="h-4 w-4" />
        </button>
        {showActivity && (
          <span
            role="status"
            title={
              status === "running"
                ? "Extracting"
                : status === "failed"
                  ? "Extraction failed"
                  : "Unlabelled extraction"
            }
            className="mt-2 flex h-6 w-6 items-center justify-center text-muted"
          >
            {status === "running" ? (
              <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
            ) : (
              <AlertTriangle aria-hidden className="h-4 w-4 text-warning" />
            )}
          </span>
        )}
      </aside>
    );
  }
  return (
    <aside
      aria-label="Assistant"
      style={{ width: pane.width }}
      className="relative flex shrink-0 flex-col border-l border-line bg-panel"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the assistant"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = { x: event.clientX, width: pane.width };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (dragging) {
            const width = start.current.width + start.current.x - event.clientX;
            onChange({
              width: Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width))),
            });
          }
        }}
        onPointerUp={() => setDragging(false)}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/30"
      />
      <header className="flex h-9 shrink-0 items-center justify-between border-b border-line pr-1.5 pl-3 text-[0.8125rem] font-medium">
        Assistant
        <button
          type="button"
          aria-label="Collapse the assistant"
          title="Collapse the assistant"
          onClick={() => onChange({ collapsed: true })}
          className="flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-ink/[0.08] hover:text-ink"
        >
          <PanelRightClose aria-hidden className="h-4 w-4" />
        </button>
      </header>
      {extraction && showActivity && (
        <section
          aria-label="Extraction"
          className="max-h-[45%] shrink-0 overflow-y-auto border-b border-line px-3 py-2"
        >
          <ExtractionRunner key={itemKey} {...extraction} />
        </section>
      )}
      <div className={`min-h-0 flex-1 ${dragging ? "pointer-events-none" : ""}`}>
        <Chat key={itemKey} itemKey={itemKey} />
      </div>
    </aside>
  );
}
