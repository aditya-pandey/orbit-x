// How the kit sends a request: fetch, with a time limit. Never throws; no
// answer comes back as status 0, and the queue tries again later.

import type { IncomingResponse, KeyValueStorage, OutgoingRequest } from "./types.js";

export async function fetchTransport({ url, method, headers, body, timeoutMs, keepalive }: OutgoingRequest): Promise<IncomingResponse> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const init: RequestInit = { method, headers, credentials: "omit" };
    if (body !== undefined) init.body = body;
    if (controller) init.signal = controller.signal;
    if (keepalive) init.keepalive = true;
    const response = await fetch(url, init);
    let parsed: unknown = null;
    try { parsed = await response.json(); } catch { /* no body */ }
    return { status: response.status, body: parsed };
  } catch {
    return { status: 0, body: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Keeps things for as long as the app runs. Used when the app gives no
// storage: signals then don't survive the app being closed.
export function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}
