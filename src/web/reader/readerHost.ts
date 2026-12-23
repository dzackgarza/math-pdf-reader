import type {
  AnnotationPlugin,
  CommandsPlugin,
  DocumentManagerPlugin,
  ExportPlugin,
  InteractionManagerPlugin,
  PluginRegistry,
  ScrollPlugin,
  SearchPlugin,
  UIPlugin,
  ViewportPlugin,
  ZoomPlugin,
} from "@embedpdf/react-pdf-viewer";
import type { BucketItem, Preferences, SavedTab } from "../../contract/library";
import type { DocumentStorage, Position } from "./documentStorage";

export type TabEntry = { key: string; title: string; asleep: boolean };

export type ReaderProjection = { tabs: TabEntry[]; active: string | null };

export type ReaderControl = {
  open: (key: string, title: string, at?: PageAsked) => void;
  activate: (key: string) => void;
  close: (key: string) => Promise<void>;
  discard: (key: string) => void;
  sleep: (key: string) => Promise<void>;
  retitle: (key: string, title: string) => void;
  settleAll: () => Promise<void>;
  saved: () => SavedTab[];
  restore: (tabs: SavedTab[]) => void;
};

export const PAGE_BOX = 'div[style*="transform-origin"][style*="background-color"]';

export const SEARCH_PANEL = "search-panel";
export const SEARCH_FIELD = `[data-sidebar-id="${SEARCH_PANEL}"] input[type="text"]`;

export function plugin<
  T extends
    | ExportPlugin
    | ScrollPlugin
    | AnnotationPlugin
    | CommandsPlugin
    | UIPlugin
    | DocumentManagerPlugin
    | InteractionManagerPlugin
    | SearchPlugin
    | ViewportPlugin
    | ZoomPlugin,
>(registry: PluginRegistry, id: string): ReturnType<T["provides"]> {
  const found = registry.getPlugin<T>(id);
  if (found === null) {
    throw new Error(`the reader has no ${id} plugin`);
  }
  return found.provides() as ReturnType<T["provides"]>;
}

export type PageAsked = number | { fragment: string };

export type OpenAt = { position: Position } | { page: number } | { fragment: string } | null;

export type Opening = { at: OpenAt; documentLoaded: boolean };

export type OpenTab = {
  status: "open";
  opening: Opening;
  storage: DocumentStorage;
  item: BucketItem;
  preferences: Preferences;
  laidOut: boolean;
  parked: Position | null;
  lastShown: number | null;
};

export type SleepingTab = { status: "sleeping"; at: OpenAt };

export type TabState =
  | SleepingTab
  | { status: "loading"; opening: Opening }
  | { status: "failed"; opening: Opening; message: string }
  | OpenTab;

export type PaperTab = { key: string; title: string; state: TabState };

export type Capabilities = {
  documents: ReturnType<DocumentManagerPlugin["provides"]>;
  scroll: ReturnType<ScrollPlugin["provides"]>;
  zoom: ReturnType<ZoomPlugin["provides"]>;
  annotations: ReturnType<AnnotationPlugin["provides"]>;
  exporter: ReturnType<ExportPlugin["provides"]>;
  ui: ReturnType<UIPlugin["provides"]>;
  commands: ReturnType<CommandsPlugin["provides"]>;
  search: ReturnType<SearchPlugin["provides"]>;
  interaction: ReturnType<InteractionManagerPlugin["provides"]>;
  viewport: ReturnType<ViewportPlugin["provides"]>;
};

export function newHost() {
  return {
    caps: null as Capabilities | null,
    tabs: [] as PaperTab[],
    showings: 0,
    focus: null as string | null,
    moving: false,
    nightMode: false,
    whenReady: [] as (() => void)[],
  };
}

export type ReaderHost = ReturnType<typeof newHost>;

export function tabOf(host: ReaderHost, key: string): PaperTab | undefined {
  return host.tabs.find((tab) => tab.key === key);
}

export function openTab(host: ReaderHost, key: string): OpenTab | null {
  const state = tabOf(host, key)?.state;
  return state?.status === "open" ? state : null;
}

export function activeToolbar(host: ReaderHost): string | null | undefined {
  const documentId = host.caps === null ? null : host.caps.documents.getActiveDocumentId();
  return documentId === null || host.caps === null || openTab(host, documentId)?.laidOut !== true
    ? undefined
    : host.caps.ui.forDocument(documentId).getActiveToolbar("top", "secondary");
}
