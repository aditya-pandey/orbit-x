// The kit for web apps built with a bundler (React, Vue, plain modules).
// Pages without a build step can keep using the script tag at /sdk/v1/orbit.js.
//
//   import { createOrbit } from "@orbit-experience/sdk/web";
//   export const orbit = createOrbit({ key: "<write key>", url: "https://<platform>" });
//
// The queue lives in localStorage. Task clocks pause while the tab is hidden,
// and what is queued is handed over as the page closes.

import { createClient, VERSION, type OrbitClient } from "./client.js";
import { memoryStorage } from "./transport.js";
import type { KeyValueStorage, OrbitOptions } from "./types.js";

function browserStorage(): KeyValueStorage {
  try {
    const probe = "orbit.exp.probe";
    globalThis.localStorage.setItem(probe, "1");
    globalThis.localStorage.removeItem(probe);
    return globalThis.localStorage;
  } catch {
    // Private mode or blocked storage.
    return memoryStorage();
  }
}

export function createOrbit<T extends string = string>(options: OrbitOptions): OrbitClient<T> {
  const doc = (globalThis as { document?: Document }).document;
  const client = createClient<T>({
    storage: browserStorage(),
    ...options,
    sdk: `web/${VERSION}`,
    simpleRequests: true,
    onScreen: doc ? doc.visibilityState !== "hidden" : true,
  });
  if (doc) {
    const changed = () => client.lifecycle(doc.visibilityState === "hidden" ? "background" : "active");
    doc.addEventListener("visibilitychange", changed);
    const stop = client.stop;
    return Object.assign(client, {
      stop() {
        doc.removeEventListener("visibilitychange", changed);
        stop();
      },
    });
  }
  return client;
}

export { errorCodeOf } from "./privacy.js";
export type { OrbitClient } from "./client.js";
export type { TaskRun, TaskSlot } from "./task.js";
export type * from "./types.js";
