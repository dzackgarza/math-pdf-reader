import { createContext, type ReactNode, useContext } from "react";
import type { ItemExtractionActions } from "./components/ExtractionRunner";

export type ItemMenu = (key: string, tabEntries: ReactNode) => ReactNode | null;

export type ReaderExtraction = (key: string) => ItemExtractionActions | null;

export type ReaderTabsApi = {
  openReader: (key: string, title: string) => void;
  closeReader: (key: string) => Promise<void>;
  libraryShown: boolean;
  setItemMenu: (menu: ItemMenu | null) => void;
  setExtractionView: (view: ReaderExtraction | null) => void;
};

export const ReaderTabsContext = createContext<ReaderTabsApi | null>(null);

export function useReaderTabs(): ReaderTabsApi {
  const api = useContext(ReaderTabsContext);
  if (api === null) {
    throw new Error("useReaderTabs is called outside ReaderTabs");
  }
  return api;
}
