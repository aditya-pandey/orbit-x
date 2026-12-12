// Personal details never leave the app. The collector only keeps codes and
// counts, but a mistake in an app could still put a name or an email in a
// signal, so the kit removes anything that looks personal before queueing it.

// Field names that hold personal details or free text.
const PERSONAL_KEY = /^(name|full_?name|first_?name|last_?name|display_?name|e_?mail|email_?address|phone|phone_?number|mobile|mobile_?number|address|amount|salary|ctc|pan|aadhaar|password|comment|comments|note|notes|message|text|free_?text)$/i;
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
// A whole value that is a phone number: 10 to 15 digits, maybe with spaces or dashes.
const PHONE = /^\+?\d[\d\s-]{8,18}\d$/;
const digits = (s: string) => s.replace(/\D/g, "").length;

const looksPersonal = (value: string) => EMAIL.test(value) || (PHONE.test(value) && digits(value) >= 10 && digits(value) <= 15);

// A copy of the payload without personal fields or undefined values, and the
// names of the fields removed.
export function scrub(payload: Record<string, unknown>, depth = 0): { clean: Record<string, unknown>; removed: string[] } {
  const clean: Record<string, unknown> = {};
  const removed: string[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || typeof value === "function") continue;
    if (PERSONAL_KEY.test(key) || (typeof value === "string" && looksPersonal(value))) {
      removed.push(key);
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value) && depth < 3) {
      const inner = scrub(value as Record<string, unknown>, depth + 1);
      clean[key] = inner.clean;
      removed.push(...inner.removed.map((k) => `${key}.${k}`));
      continue;
    }
    clean[key] = value;
  }
  return { clean, removed };
}

// Error messages can hold names or amounts, so only a short code is sent.
// Anything without one is "unexpected".
export function errorCodeOf(error: unknown): string {
  const code = typeof error === "string" ? error : (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(code) ? code : "unexpected";
}
