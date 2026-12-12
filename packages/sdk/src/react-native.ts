// The kit for React Native and Expo apps.
//
//   import AsyncStorage from "@react-native-async-storage/async-storage";
//   import { createOrbit } from "@orbit-experience/sdk/react-native";
//
//   export const orbit = createOrbit({ key: "<write key>", url: "https://<platform>", storage: AsyncStorage });
//
// It follows the app's on-screen state: task clocks pause in the background,
// and the queue is sent when the app leaves or comes back to the screen.

import { AppState, type AppStateStatus } from "react-native";
import { createClient, VERSION, type OrbitClient } from "./client.js";
import type { OrbitOptions } from "./types.js";

export type ReactNativeOrbit<T extends string = string> = OrbitClient<T>;

export function createOrbit<T extends string = string>(options: OrbitOptions): ReactNativeOrbit<T> {
  if (!options.storage && options.debug) {
    console.info("[orbit] no storage given: signals are kept in memory only and lost if the app closes before they are sent. Pass AsyncStorage.");
  }
  let state: AppStateStatus = AppState.currentState;
  const client = createClient<T>({ gatherMs: 1000, ...options, sdk: `react-native/${VERSION}`, onScreen: state === "active" || state == null });
  const subscription = AppState.addEventListener("change", (next) => {
    // "inactive" (iOS: the app switcher, a call coming in) counts as off screen.
    const wasOn = state === "active";
    state = next;
    if (next === "active" && !wasOn) client.lifecycle("active");
    else if (next !== "active" && wasOn) client.lifecycle("background");
  });
  const stop = client.stop;
  return Object.assign(client, {
    stop() {
      subscription.remove();
      stop();
    },
  });
}

export { errorCodeOf } from "./privacy.js";
export type { OrbitClient } from "./client.js";
export type { TaskRun, TaskSlot } from "./task.js";
export type * from "./types.js";
