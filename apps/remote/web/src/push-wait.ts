// SPDX-License-Identifier: Apache-2.0
// The two time limits of the notification control: the wait for a freshly
// registered push worker to activate (Chromium refuses a subscribe until
// it does), and the wait for the host's reply to a push request.

/** How long a host reply may take before the request fails. */
export const REPLY_LIMIT_MS = 15_000;
/** How long a push registration may take to get an active worker. */
export const ACTIVATION_LIMIT_MS = 10_000;

export const REPLY_TIMEOUT_MESSAGE = "The host did not answer. Try again.";
export const ACTIVATION_FAILED_MESSAGE =
  "Notifications could not start in this browser. Try again.";
export const CLOSED_MESSAGE = "The connection closed. Try again.";

/**
 * Fails `answered` after REPLY_LIMIT_MS: `onTimeout` runs first, so the
 * caller can drop its entry and a late reply finds nothing. The timer is
 * cleared as soon as `answered` settles either way.
 */
export function withReplyLimit<T>(answered: Promise<T>, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error(REPLY_TIMEOUT_MESSAGE));
    }, REPLY_LIMIT_MS);
    answered.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Follows one worker until it activates (resolves) or turns redundant
 * (calls back with the failure). Returns the function that stops listening.
 */
function watchWorker(
  worker: ServiceWorker,
  finish: (err?: Error) => void,
): () => void {
  const check = (): boolean => {
    if (worker.state === "activated") {
      finish();
      return true;
    }
    if (worker.state === "redundant") {
      finish(new Error(ACTIVATION_FAILED_MESSAGE));
      return true;
    }
    return false;
  };
  if (check()) {
    return () => undefined;
  }
  const listener = (): void => {
    check();
  };
  worker.addEventListener("statechange", listener);
  return () => worker.removeEventListener("statechange", listener);
}

/**
 * Resolves once the registration returned by `register` has an active
 * worker. It waits on `installing`, else `waiting`; with neither it waits
 * for `updatefound`. Fails after ACTIVATION_LIMIT_MS, counted from this call.
 */
export function waitActive(reg: ServiceWorkerRegistration): Promise<void> {
  if (reg.active) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const stops: Array<() => void> = [];
    const finish = (err?: Error): void => {
      clearTimeout(timer);
      for (const stop of stops) {
        stop();
      }
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    };
    const timer = setTimeout(
      () => finish(new Error(ACTIVATION_FAILED_MESSAGE)),
      ACTIVATION_LIMIT_MS,
    );
    const first = reg.installing ?? reg.waiting;
    if (first) {
      stops.push(watchWorker(first, finish));
      return;
    }
    const onUpdate = (): void => {
      const installing = reg.installing;
      if (installing) {
        reg.removeEventListener("updatefound", onUpdate);
        stops.push(watchWorker(installing, finish));
      }
    };
    reg.addEventListener("updatefound", onUpdate);
    stops.push(() => reg.removeEventListener("updatefound", onUpdate));
  });
}
