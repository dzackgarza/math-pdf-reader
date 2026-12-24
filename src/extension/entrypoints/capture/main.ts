import pTimeout from "p-timeout";
import { browser } from "wxt/browser";
import type { CaptureResponse } from "../../../contract/capture";
import { bucketBuild, newerThanLoaded } from "../../bucket-config";
import { reopenAfterReload } from "../../bucket-status";
import { outcomeFromCaptureHash, pdfUrlFromCaptureQuery } from "../../interception";
import {
  type CaptureOutcome,
  CaptureOutcomeSchema,
  DoneReplySchema,
  type Failed,
  failed,
  type RuntimeMessage,
} from "../../messages";

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) {
    throw new Error(`capture page is missing #${id}`);
  }
  return found;
}

function link(href: string, text: string): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.textContent = text;
  return anchor;
}

function detail(term: string, value: Node | string): Node[] {
  const dt = document.createElement("dt");
  dt.textContent = term;
  const dd = document.createElement("dd");
  dd.append(value);
  return [dt, dd];
}
function unanswered(error: unknown): Failed {
  return failed("extension", `Math PDF Reader's extension gave no usable answer: ${String(error)}`);
}
async function openNatively(pdfUrl: URL): Promise<void> {
  const message: RuntimeMessage = { type: "exempt", pdf_url: pdfUrl.href };
  const reply = await pTimeout(browser.runtime.sendMessage(message), {
    milliseconds: bucketBuild.nativeOpenTimeoutMs,
  })
    .then((raw) => DoneReplySchema.parse(raw))
    .catch(unanswered);
  if (reply.kind === "failed") {
    element("capture").dataset.state = "failed";
    renderFailure(pdfUrl, reply.error, "Not opened");
    return;
  }
  location.replace(pdfUrl.href);
}
async function leaveTab(pdfUrl: URL): Promise<void> {
  const message: RuntimeMessage = { type: "leave-tab", can_go_back: history.length > 1 };
  const reply = await browser.runtime
    .sendMessage(message)
    .then((raw) => DoneReplySchema.parse(raw))
    .catch(unanswered);
  if (reply.kind === "failed") {
    element("capture").dataset.state = "failed";
    renderFailure(pdfUrl, reply.error, "Saved, but this tab could not close");
  }
}
function renderStoredInFrame(response: CaptureResponse): void {
  if (!response.reader_url.startsWith(`${bucketBuild.bucketOrigin}/`)) {
    throw new Error(`the reader URL ${response.reader_url} is not at Math PDF Reader`);
  }
  const reader = link(response.reader_url, response.provenance.title_hint);
  reader.target = "_blank";
  element("heading").replaceChildren(reader);
}

function renderFailure(pdfUrl: URL, error: Failed["error"], heading: string): void {
  document.title = `${heading} · Math PDF Reader`;
  element("heading").textContent = heading;
  element("details").replaceChildren(
    ...detail("Error", error.detail),
    ...detail("PDF", pdfUrl.href),
  );
  const native = link(pdfUrl.href, "Open in the browser");
  native.id = "open-natively";
  native.addEventListener("click", (event) => {
    event.preventDefault();
    void openNatively(pdfUrl);
  });
  element("actions").replaceChildren(native);
}

function settle(pdfUrl: URL, outcome: CaptureOutcome, inFrame: boolean): void {
  element("capture").dataset.state = outcome.kind;
  if (outcome.kind === "failed") {
    renderFailure(pdfUrl, outcome.error, "Not saved");
    return;
  }
  if (inFrame) {
    renderStoredInFrame(outcome.response);
    return;
  }
  void leaveTab(pdfUrl);
}

const pdfUrl = pdfUrlFromCaptureQuery(location.search);
const shownOutcome = outcomeFromCaptureHash(location.hash);
const inFrame = window.self !== window.top;
const handsBack =
  import.meta.env.FIREFOX &&
  inFrame &&
  (window.innerWidth < bucketBuild.minFrameWidth ||
    window.innerHeight < bucketBuild.minFrameHeight);
if (newerThanLoaded()) {
  element("heading").textContent = "Math PDF Reader's extension is reloading to a new build";
  void reopenAfterReload.setValue(pdfUrl.href).then(() => browser.runtime.reload());
} else if (shownOutcome !== null) {
  settle(pdfUrl, shownOutcome, inFrame);
} else if (handsBack) {
  void openNatively(pdfUrl);
} else {
  document.documentElement.dataset.frame = String(inFrame);
  const message: RuntimeMessage = { type: "capture", pdf_url: pdfUrl.href };
  void browser.runtime
    .sendMessage(message)
    .then((raw) => CaptureOutcomeSchema.parse(raw))
    .catch(unanswered)
    .then((outcome) => settle(pdfUrl, outcome, inFrame));
}
