# @orbit-experience/sdk

The app kit for **orbit experience**. Add it to an app, give it the app's write key, and the app starts sending experience signals: screens opened, tasks started and finished, errors seen, quick ratings. The platform turns them into the EX Index, journeys and friction reports.

It works in **React Native and Expo apps** (the main target), in web pages, and has two React hooks. It has no dependencies of its own.

> Proprietary. Copyright the orbit experience owner. Not for use outside the organisations it is licensed to. Do not publish to the public npm registry.

---

## What it does for you

| You write | The kit handles |
|---|---|
| `orbit.consent(true)` | Nothing leaves the phone before this. Saying no clears what was saved. |
| `orbit.identify({ employeeId })` | A random device code, kept between launches, joined to the employee once they sign in. |
| `orbit.startTask("apply_leave")` | A clock that counts only the time the app is on screen. Taps, steps, errors, and caps on every number. |
| `orbit.track(...)` | A queue saved on the phone. Signals are sent in batches of up to 50 and retried with growing waits when the phone is offline. |
| (nothing) | Personal fields such as names, emails, phone numbers, amounts and free text are removed before anything is saved or sent. |

If you know Adobe: this is the equivalent of the **Adobe Experience Platform Mobile SDK** with the Edge extension. The write key plays the part of the datastream ID, and the console's live view plays the part of Assurance.

---

## Install

The package is private. Choose one way to get it:

**A. From a file (simplest, works today).** In the orbit-experience repo:

```sh
npm run sdk:pack          # builds and writes packages/sdk/orbit-experience-sdk-0.1.0.tgz
```

Copy the `.tgz` into your app (for example `vendor/`) and install it:

```sh
npm install ./vendor/orbit-experience-sdk-0.1.0.tgz
```

**B. From the company's private registry** (once one is set up, such as Azure Artifacts, GitHub Packages or Verdaccio):

```sh
npm install @orbit-experience/sdk
```

### React Native / Expo: two more packages

```sh
npx expo install @react-native-async-storage/async-storage   # where the queue is kept
npx expo install expo-crypto                                 # optional: stronger random ids
```

Without a storage package the kit still works, but signals waiting to be sent are lost if the app is closed first. `expo-secure-store` is **not** suitable: it is meant for small secrets, and the queue can be larger than it allows.

---

## Use it: React Native

### 1. Create the kit once

```ts
// src/lib/orbit.ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createOrbit } from "@orbit-experience/sdk/react-native";

export const orbit = createOrbit({
  key: process.env.EXPO_PUBLIC_ORBIT_KEY!,      // from the console: Data, Connected apps
  url: process.env.EXPO_PUBLIC_ORBIT_URL!,      // e.g. https://ex.example.in
  storage: AsyncStorage,
  debug: __DEV__,                                // logs what it does while you develop
});
```

Use a **dev** key while you build. A dev key writes into the dev sandbox, so test signals never mix with real ones.

### 2. Ask for consent, then sign the person in

```ts
orbit.consent(userSaidYes);                       // from your settings or first-run screen
orbit.identify({ employeeId: user.id, persona: "shop_floor", locationId: "GGN", language: "hi" });
// on sign-out:
orbit.reset();                                    // the next signals get a new device code
```

`identify` accepts only the fields listed: `employeeId`, `persona`, `locationId`, `shiftCode`, `grade`, `language` and `joinedOn` (YYYY-MM-DD). Never pass names, phone numbers or emails.

### 3. Measure a task

On a screen where one job gets done, use the hook:

```tsx
import { useScreen, useTaskSlot } from "@orbit-experience/sdk/react";
import { orbit } from "../lib/orbit";

export function ApplyLeave() {
  useScreen(orbit, "leave.apply");
  const leave = useTaskSlot(orbit, "apply_leave", "choose_dates");

  return (
    <>
      <DatePicker onChange={() => leave.touch("choose_dates")} />
      <ReasonPicker onChange={() => leave.touch("reason")} />
      <Button title="Submit" onPress={() => submit().then(() => leave.complete(), leave.error)} />
    </>
  );
}
```

The attempt starts when the screen opens. Every `touch` counts as a click at a named step. If the person leaves without finishing, it is reported as given up at the last step reached. Time spent in another app does not count.

Without React, use the run directly:

```ts
const run = orbit.startTask("apply_leave");
run.click();
run.step("reason");
run.complete({ switches: 1 });                     // they had to open one other system on the way
```

### 4. Ask how it went (optional)

```ts
orbit.lastTaskRun()?.rate({ helpful: true, rating: 5 });
```

### 5. Show a nudge (optional)

```ts
const decision = await orbit.decide("home-banner");   // null if offline or nothing to show
if (decision?.offer) {
  orbit.nudgeShown(decision);
  // show decision.offer.headline, .body, .ctaLabel
  // when tapped:
  orbit.nudgeClicked(decision);
}
```

### 6. Errors and other signals

```ts
try { await save(); } catch (e) { orbit.error(e, { screen: "leave.apply" }); }   // only the error's code is sent
orbit.track("search.submitted", { resultCount: 12 });
```

The signal types an app may send are set by the workspace's pack (see the console under Data, Signals). If the platform refuses a signal (for example an unknown type), the kit drops it and does not retry. With `debug: true` it logs why, and `orbit.on` reports it as `rejected` with the reason code.

---

## Use it: web

```ts
import { createOrbit } from "@orbit-experience/sdk/web";
export const orbit = createOrbit({ key: "<web write key>", url: "https://ex.example.in" });
```

It keeps the queue in the browser's local storage and sends what is left when the tab is hidden or closed. Add the page's address to the workspace's allowed origins first (`npm run workspace -- origin …`).

---

## What it sends

Each signal is a small JSON record. For example, one finished task:

```json
{ "type": "task.completed",
  "payload": { "task": "apply_leave", "taskRunId": "…", "clicks": 7, "ms": 41250, "switches": 1 } }
```

The kit attaches a random signal id, the device code and the time. It sends signals to `POST /collect/batch` with the header `X-Orbit-Key`. The platform answers for each signal separately:

| Answer | What the kit does |
|---|---|
| 201 stored, 200 already had it | Removes it from the queue |
| 4xx refused (bad shape, unknown type) | Removes it and reports why |
| 5xx or no answer | Keeps it and tries again after 2 s, 4 s, 8 s … up to 1 min |

**Never sent:** names, emails, phone numbers, addresses, amounts, salaries, ID numbers, passwords, or anything typed into a free-text box. The kit removes fields with those names, and values that look like emails or phone numbers, before saving.

---

## Watch it work

```ts
orbit.on((notice) => console.log(notice));   // queued, delivered, rejected, retrying, dropped
orbit.pending();                             // how many signals are waiting
```

Then open the console, pick the dev sandbox, and go to **Data, Signals, Arriving now**. Refused signals are listed under **Refused** on the same page.

---

## Moving One App onto the kit

One App's phone app currently sends each signal on its own (`apps/mobile/src/lib/experience.ts`). It keeps no queue and does not retry, so anything sent while offline is lost. To switch, keep the `TelemetryAdapter` shape and hand the work to the kit:

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createOrbit } from "@orbit-experience/sdk/react-native";
import type { TelemetryAdapter, TelemetryEvent } from "@one/telemetry";

export const orbit = createOrbit({
  key: process.env.EXPO_PUBLIC_EXPERIENCE_KEY!,
  url: process.env.EXPO_PUBLIC_EXPERIENCE_URL!,
  storage: AsyncStorage,
});

export const setMobileTelemetryConsent = (enabled: boolean) => orbit.consent(enabled);

export function createOrbitMobileAdapter(): TelemetryAdapter {
  return {
    identify(traits) {
      orbit.identify({ employeeId: traits.employeeId, persona: traits.persona, locationId: traits.locationId, language: traits.language });
    },
    track(event: TelemetryEvent) {
      const { type, ...rest } = event;
      orbit.track(type, rest);
    },
  };
}
```

Visitors keep working, but the kit makes a new device code. Old and new codes both join to the same employee once `identify` runs.

---

## For people working on the kit

```sh
npm run sdk:test     # type check and 16 tests (from the repo root)
npm run sdk:build    # writes dist/
npm test             # the root tests include sdk-contract: every signal the kit builds passes the collector's checks
npm run smoke        # includes a live send through the kit to the smoke workspace
```

| File | What it is |
|---|---|
| `src/client.ts` | The core: consent, device code, queue, batches, retries |
| `src/task.ts` | Task attempts and their on-screen clock |
| `src/privacy.ts` | Removes personal fields before anything is saved |
| `src/react-native.ts`, `src/web.ts` | Platform wrappers: storage and on-screen state |
| `src/react.ts` | `useTaskSlot`, `useScreen` |
