/**
 * Which document in the window may use the bridge (Sol autopilot-w3-train-B1).
 *
 * The window loads the dashboard at http://127.0.0.1:<port>, the address
 * the app probes, so no name lookup can send it to another listener. On top
 * of that, every main-frame navigation the window starts (a load from main,
 * a link, a reload, history, a redirect chain) is proven again: main asks
 * the server on that address for this launch's proof (supervisor.proveOwn).
 * Until that answer comes back the bridge waits; if it fails, or the window
 * navigates again meanwhile, the bridge refuses the document. Same-document
 * changes (a hash, pushState) keep the document and its trust.
 *
 * Electron-free and pure apart from the injected verify().
 */

import { classifyUrl } from "./nav-policy.mjs";

/** @param {unknown} raw */
function originOf(raw) {
  try {
    return new URL(String(raw || "")).origin;
  } catch {
    return "";
  }
}

/**
 * @param {{ appOrigin: string, verify: () => Promise<boolean>, onRefused?: (url: string) => void }} deps
 */
export function createDocumentTrust({ appOrigin, verify, onRefused = () => {} }) {
  let generation = 0;
  /** @type {Promise<boolean>} */
  let current = Promise.resolve(false);
  let settled = true;
  let trusted = false;

  return {
    /**
     * A main-frame, cross-document navigation started (did-start-navigation).
     * @param {string} url
     */
    navigationStarted(url) {
      generation += 1;
      const gen = generation;
      trusted = false;
      if (classifyUrl(url, appOrigin) !== "app") {
        settled = true;
        current = Promise.resolve(false);
        return current;
      }
      settled = false;
      current = Promise.resolve()
        .then(() => verify())
        .catch(() => false)
        .then((proven) => {
          if (gen !== generation) return false;
          trusted = proven === true;
          settled = true;
          if (!trusted) onRefused(url);
          return trusted;
        });
      return current;
    },
    /**
     * May the frame showing `frameUrl` use the bridge? Waits for the proof of
     * the navigation in progress. A document that is replaced while waiting
     * is refused.
     * @param {unknown} frameUrl
     */
    async allows(frameUrl) {
      if (originOf(frameUrl) !== appOrigin) return false;
      const gen = generation;
      const ok = await current;
      return ok && gen === generation;
    },
    /** The synchronous form, for the one sendSync fallback: no waiting. @param {unknown} frameUrl */
    allowsNow(frameUrl) {
      return settled && trusted && originOf(frameUrl) === appOrigin;
    },
  };
}
