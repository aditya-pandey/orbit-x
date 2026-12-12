// The console login. Users (control.users) sign in with a login and a
// password stored only as a scrypt hash; a signed cookie keeps them signed
// in. Everything except the public endpoints needs a signed-in user.
// Locally, with no ADMIN_PASSWORD_HASH, the console is open and anyone
// without a session acts as a platform admin (handy for development);
// production refuses to start that way. Only Node's built-in crypto.

import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import dotenv from "dotenv";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { controlPool, currentSpaceOrNull } from "./db.ts";
import { loadUsers, userById, userByLogin, roleIn, type User, type Role, mayOpenProfiles } from "./users.ts";

// Settings are read as soon as this file loads, so load env file here first.
dotenv.config({ path: process.env.ENV_FILE ?? ".env", quiet: true });

const COOKIE = process.env.SESSION_COOKIE ?? "orbit_exp_session";
const SESSION_HOURS = 12;
const isProduction = process.env.NODE_ENV === "production";

export const bootstrapLogin = process.env.ADMIN_USER ?? "admin";
export const bootstrapHash = process.env.ADMIN_PASSWORD_HASH ?? "";
if (isProduction && (!bootstrapHash || !process.env.SESSION_SECRET)) {
  throw new Error("In production, ADMIN_PASSWORD_HASH and SESSION_SECRET must be set (see docs/deploy.md).");
}
export const authRequired = bootstrapHash !== "";
const sessionSecret = process.env.SESSION_SECRET ?? randomBytes(32).toString("hex");
const secureCookie = process.env.COOKIE_SECURE === "true";

// Who's making a request: a user, or "local" in open local mode.
export type Who = { user: User | null; login: string; platformAdmin: boolean };
const LOCAL: Who = { user: null, login: "local", platformAdmin: true };

declare module "fastify" {
  interface FastifyRequest {
    who: Who | null;
    role: Role | "admin" | null;
  }
}

// ---------- Passwords ----------

// Stored as "scrypt$<salt hex>$<hash hex>". scrypt is slow on purpose, so
// guessing passwords from a stolen hash takes a very long time.
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 64).toString("hex")}`;
}

function passwordMatches(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  // timingSafeEqual takes the same time whether the first or last byte differs,
  // so an attacker can't learn the hash by timing the answers.
  return timingSafeEqual(actual, expected);
}

// A readable temporary password, e.g. "hazel-7k2m-river-9qx4".
export function temporaryPassword(): string {
  return randomBytes(12).toString("base64url").replace(/[-_]/g, "x").match(/.{4}/g)!.join("-");
}

export const PASSWORD_RULE = "at least 10 characters";
export function passwordOk(password: unknown): password is string {
  return typeof password === "string" && password.length >= 10 && password.length <= 200;
}

// ---------- Sessions: a signed cookie holding the user's id ----------

function sign(value: string): string {
  return createHmac("sha256", sessionSecret).update(value).digest("base64url");
}

function makeSession(userId: string): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, exp: Date.now() + SESSION_HOURS * 3_600_000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

// Valid only if the signature matches (nobody changed it), it hasn't
// expired, and the user still exists and isn't disabled.
function sessionUser(request: FastifyRequest): User | null {
  const cookie = readCookie(request, COOKIE);
  if (!cookie) return null;
  const [payload, signature] = cookie.split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as { u?: string; exp?: number };
    if (!data.u || !data.exp || data.exp <= Date.now()) return null;
    const user = userById(data.u);
    return user && !user.disabled ? user : null;
  } catch {
    return null;
  }
}

function setCookie(reply: FastifyReply, value: string, maxAgeSeconds: number): void {
  // HttpOnly: page scripts can't read it. SameSite=Lax: other sites can't send
  // it with their requests. Secure: only over HTTPS (on in production).
  const parts = [`${COOKIE}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`];
  if (secureCookie) parts.push("Secure");
  reply.header("Set-Cookie", parts.join("; "));
}

// True when the console may be used by this request.
export function signedIn(request: FastifyRequest): boolean {
  return request.who !== null;
}

// ---------- Slowing down password guessing ----------

const FAIL_LIMIT = 5;
const LOCK_MS = 15 * 60_000;
const failures = new Map<string, { count: number; until: number }>();

function lockedOut(ip: string): boolean {
  const entry = failures.get(ip);
  return Boolean(entry && entry.count >= FAIL_LIMIT && entry.until > Date.now());
}

function recordFailure(ip: string): void {
  const entry = failures.get(ip);
  const fresh = !entry || entry.until <= Date.now();
  failures.set(ip, { count: fresh ? 1 : entry.count + 1, until: Date.now() + LOCK_MS });
}

// ---------- Which addresses are public ----------

// Public: what a visitor's browser needs, the login itself, and health checks.
// Everything else under /api and every console page needs a session.
const PUBLIC_API = new Set(["/api/decide", "/api/login", "/api/logout", "/api/session"]);

function needsSession(path: string): "page" | "api" | null {
  if (path === "/app/login") return null;
  if (path === "/app" || /^\/app\/[a-z]+$/.test(path)) return "page"; // console pages (not their .js/.css files)
  if (path.startsWith("/api/") && !PUBLIC_API.has(path)) return "api";
  return null;
}

// Works out who's asking. Registered first, before the workspace is chosen.
export function registerIdentity(app: FastifyInstance): void {
  app.decorateRequest("who", null);
  app.decorateRequest("role", null);
  app.addHook("onRequest", async (request) => {
    const user = sessionUser(request);
    if (user) request.who = { user, login: user.login, platformAdmin: user.platformAdmin };
    else if (!authRequired) request.who = LOCAL;
  });
}

// Signing in, signing out, the session, changing your own password, and
// the guard on every page and API that needs a session.
export function registerAuth(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    const kind = needsSession(path);
    if (!kind || request.who) return;
    if (kind === "page") {
      return reply.redirect(`/app/login?next=${encodeURIComponent(request.url)}`);
    }
    return reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "sign in to the orbit experience console first" } });
  });

  // A viewer can look but not change. Every API request that isn't a read is
  // refused for them (their own password and signing out excepted).
  app.addHook("preHandler", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (!path.startsWith("/api/") || ["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
    if (path === "/api/login" || path === "/api/logout" || path.startsWith("/api/account/") || path.startsWith("/api/admin/")) return;
    // Looking someone up is a read sent as POST, so the ID stays out of addresses.
    if (path === "/api/ex/people/find") return;
    if (PUBLIC_API.has(path)) return;
    if (request.role === "viewer") {
      return reply.code(403).send({ error: { code: "VIEW_ONLY", message: "you can look at this workspace but not change it" } });
    }
  });

  app.get("/app/login", (_request, reply) => reply.sendFile("app/login.html"));

  // Who you are, what you may do here, and the workspace in the top bar.
  app.get("/api/session", async (request) => {
    const who = request.who;
    const space = who ? currentSpaceOrNull() : undefined;
    return {
      authRequired,
      user: who ? { login: who.login, name: who.user?.name ?? "", platformAdmin: who.platformAdmin, mustChangePassword: who.user?.mustChangePassword ?? false } : null,
      role: request.role,
      // Whether this user may open one employee's profile here (People).
      profileAccess: Boolean(who && space && mayOpenProfiles(who.user, who.platformAdmin, space)),
      workspace: space
        ? {
            name: space.workspaceName,
            slug: space.workspaceSlug,
            sandbox: space.sandbox,
            environment: space.sandbox === "prod" ? "Prod" : space.sandbox,
            appUrl: space.settings.appUrl,
            features: space.settings.features,
            shiftWindows: space.settings.shiftWindows,
          }
        : null,
    };
  });

  app.post<{ Body: { username?: unknown; password?: unknown } }>("/api/login", async (request, reply) => {
    if (lockedOut(request.ip)) {
      return reply.code(429).header("Retry-After", String(LOCK_MS / 1000)).send({ error: { code: "TOO_MANY_ATTEMPTS", message: "too many wrong passwords; try again in 15 minutes" } });
    }
    const { username, password } = request.body ?? {};
    const user = typeof username === "string" ? userByLogin(username) : undefined;
    const ok = user && !user.disabled && typeof password === "string" && passwordMatches(password, user.passwordHash);
    if (!ok) {
      recordFailure(request.ip);
      // The same answer for a wrong name, a wrong password or a disabled user: no hints.
      return reply.code(401).send({ error: { code: "WRONG_LOGIN", message: "wrong username or password" } });
    }
    failures.delete(request.ip);
    await controlPool.query("UPDATE users SET last_sign_in_at = now() WHERE id = $1", [user.id]);
    setCookie(reply, makeSession(user.id), SESSION_HOURS * 3600);
    return { user: user.login, mustChangePassword: user.mustChangePassword };
  });

  app.post("/api/logout", async (_request, reply) => {
    setCookie(reply, "", 0);
    return { user: null };
  });

  // Change your own password (also how a temporary password is replaced).
  app.post<{ Body: { current?: unknown; next?: unknown } }>("/api/account/password", async (request, reply) => {
    const user = request.who?.user;
    if (!user) return reply.code(400).send({ error: { code: "NO_ACCOUNT", message: "the open local console has no account to change" } });
    const { current, next } = request.body ?? {};
    if (typeof current !== "string" || !passwordMatches(current, user.passwordHash)) {
      return reply.code(400).send({ error: { code: "WRONG_PASSWORD", message: "your current password isn't right" } });
    }
    if (!passwordOk(next)) return reply.code(400).send({ error: { code: "WEAK_PASSWORD", message: `the new password needs ${PASSWORD_RULE}` } });
    await controlPool.query("UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1", [user.id, hashPassword(next)]);
    await loadUsers();
    return { changed: true };
  });
}

export { roleIn };
