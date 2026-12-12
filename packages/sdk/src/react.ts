// React hooks, for React Native and React web screens alike.
//
//   const leave = useTaskSlot(orbit, "apply_leave", "choose_dates");
//   <DatePicker onChange={() => leave.touch("choose_dates")} />
//   <Button onPress={() => submit().then(() => leave.complete(), leave.error)} />
//
// The attempt begins when the screen opens (or, with { beginNow: false }, on
// the first touch) and counts as given up if the screen closes unfinished.

import { useEffect, useRef } from "react";
import type { OrbitClient } from "./client.js";
import type { TaskSlot } from "./task.js";

export function useTaskSlot<T extends string>(orbit: OrbitClient<T>, task: T, firstStep = "start", { beginNow = true }: { beginNow?: boolean } = {}): TaskSlot<T> {
  const slot = useRef<TaskSlot<T> | null>(null);
  if (!slot.current) slot.current = orbit.taskSlot(task, firstStep);
  useEffect(() => slot.current!.open(beginNow), [beginNow]);
  return slot.current;
}

// Sends screen.viewed once each time the screen opens.
export function useScreen(orbit: OrbitClient<string>, name: string): void {
  useEffect(() => { orbit.screen(name); }, [orbit, name]);
}
