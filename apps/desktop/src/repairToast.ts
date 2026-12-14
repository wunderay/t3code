import { ipcRenderer } from "electron";
import { classify } from "./window/repairReason.ts";

const selector = '[data-slot^="toast-viewport"]';
const observed = new WeakSet<Element>();
const reported = new WeakSet<Element>();
function connect() {
  for (const viewport of document.querySelectorAll(selector)) {
    if (observed.has(viewport)) continue;
    observed.add(viewport);
    const check = () => {
      for (const toast of viewport.querySelectorAll('[data-type="error"]')) {
        if (reported.has(toast)) continue;
        const reason = classify(toast.textContent ?? "");
        if (reason !== "user-cancelled") {
          reported.add(toast);
          ipcRenderer.send("t3:repair-toast", reason);
        }
      }
    };
    new MutationObserver(check).observe(viewport, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-type"],
    });
    check();
  }
}
window.addEventListener(
  "DOMContentLoaded",
  () => {
    // Toast portals mount outside the chat tree. Never scan messages for error text.
    new MutationObserver(connect).observe(document.body, { childList: true });
    connect();
  },
  { once: true },
);
