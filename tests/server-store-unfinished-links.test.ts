import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import {
  directoriesOf,
  library,
  operationToken,
  pdfOf,
  removeHomes,
  serve,
  unfinishedReplacement,
} from "./store";
import { cases } from "./weekly";

setDefaultTimeout(30_000);
afterAll(removeHomes);

test.each(cases(["after"], ["before"]))(
  "the import settles a linked arXiv item that the JSON version hid %s the exchange",
  async (moment) => {
    const { home, old, replacement, linked, hide } = await unfinishedReplacement("linked");
    const exchanged = moment === "after";
    hide(`.linked-retired-${operationToken("linked")}`, "linked.pdf", linked);
    if (exchanged) {
      writeFileSync(pdfOf(home.root, "problem-set"), replacement);
    }

    const app = await serve(home);

    const { items } = await library(app);
    expect(items.map((item) => item.id)).toEqual(
      exchanged ? ["problem-set"] : ["linked", "problem-set"],
    );
    expect(readFileSync(pdfOf(home.root, "problem-set"))).toEqual(exchanged ? replacement : old);
    if (!exchanged) {
      expect(readFileSync(pdfOf(home.root, "linked"))).toEqual(linked);
    }
    expect(directoriesOf(home.root)).toEqual(
      exchanged ? ["legacy-records", "problem-set"] : ["legacy-records", "linked", "problem-set"],
    );
  },
);
