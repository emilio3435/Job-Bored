/**
 * The launch rule every PDF browser check shares (W1 B1): a check launches a process, so at most one
 * runs at a time, and an answer newer than the caller's `reuseMs` is returned instead of launching
 * again. Used by POST /health/probe (server/health-deep.mjs) and POST /api/workflow/autopilot/health/probe
 * (server/autopilot.mjs).
 */

/** A PDF browser check this recent is reused instead of launching another. */
export const PROBE_REUSE_MS = 30_000;

/**
 * @template T
 * @param {{ probe: () => Promise<T>, now?: () => number }} options
 */
export function createProbeGate({ probe, now = Date.now }) {
  /** @type {Promise<T> | null} */
  let running = null;
  /** @type {{ at: number, result: T } | null} */
  let last = null;
  return {
    /**
     * Joins a check already running; else returns the last answer when it finished less than `reuseMs`
     * ago; else launches one. `reuseMs: 0` always launches unless one is running.
     * @param {{ reuseMs?: number }} [options]
     * @returns {Promise<T>}
     */
    run({ reuseMs = 0 } = {}) {
      if (running) return running;
      if (last && now() - last.at < reuseMs) return Promise.resolve(last.result);
      running = probe()
        .then((result) => {
          last = { at: now(), result };
          return result;
        })
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}
