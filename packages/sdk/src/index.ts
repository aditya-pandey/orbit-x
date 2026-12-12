// @orbit-experience/sdk: the kit an app adds to send signals to orbit
// experience. Import the entry for the platform:
//
//   @orbit-experience/sdk/react-native   React Native and Expo apps
//   @orbit-experience/sdk/web            web apps built with a bundler
//   @orbit-experience/sdk/react          hooks for either (useTaskSlot, useScreen)
//
// This entry has the platform-free core, for tests and other runtimes.

export { createClient, VERSION, type OrbitClient } from "./client.js";
export { errorCodeOf, scrub } from "./privacy.js";
export { fetchTransport, memoryStorage } from "./transport.js";
export type { TaskRun, TaskSlot } from "./task.js";
export type * from "./types.js";
