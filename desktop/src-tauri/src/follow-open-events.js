(bucketOrigin) => {
  if (location.origin !== bucketOrigin) {
    return;
  }
  const tauri = window.__TAURI__;
  const bucketWindow = tauri.window.getCurrentWindow();
  const FOCUS_WAIT_MS = 3000;
  const FOCUS_LOOK_MS = 50;
  const reportFocusFailure = (reason) => {
    window.dispatchEvent(
      new CustomEvent("pdf-bucket-focus-failed", {
        detail: {
          message: `The reader opened, but Math PDF Reader could not focus its window${reason}. Click the window to focus it.`,
        },
      }),
    );
  };
  const reportFocusError = (error) => {
    reportFocusFailure(`: ${String(error)}`);
  };
  const focusArrives = async () => {
    const end = performance.now() + FOCUS_WAIT_MS;
    while (!document.hasFocus()) {
      if (performance.now() >= end) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, FOCUS_LOOK_MS));
    }
    return true;
  };
  const focusWhenVisible = () => {
    requestAnimationFrame(() => {
      bucketWindow.setFocus().catch(reportFocusError);
    });
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      focusWhenVisible();
    }
  });
  const events = new EventSource(`${bucketOrigin}/api/events`);
  events.addEventListener("open-reader", async () => {
    try {
      await bucketWindow.show();
      await bucketWindow.unminimize();
      await bucketWindow.setFocus();
    } catch (error) {
      reportFocusError(error);
      return;
    }
    if (!(await focusArrives())) {
      reportFocusFailure("");
    }
  });
  tauri.event.listen("quit-requested", async () => {
    const pending = [];
    window.dispatchEvent(
      new CustomEvent("pdf-bucket-quit", {
        detail: { waitUntil: (settled) => pending.push(settled) },
      }),
    );
    const outcomes = await Promise.allSettled(pending);
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    await tauri.event.emit(
      "quit-settled",
      failed === undefined
        ? { status: "settled" }
        : { status: "failed", message: String(failed.reason) },
    );
  });
};
