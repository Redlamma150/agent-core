import { createSign, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { isLocalRequest } from "../core/local.js";
import type { PushPayload } from "./push.js";

/**
 * M35: what the store app needs from the core. The phone reaches the core over Tailscale, as the web app does; nothing
 * here opens the core to the internet.
 */

/** Origins of the app inside the iPhone and Android shells (Capacitor). Only these get CORS headers. */
export const APP_ORIGINS = new Set(["capacitor://localhost", "ionic://localhost", "https://localhost", "http://localhost"]);

/** Answers preflight requests from the store app and adds CORS headers for its origins only. Registered on the root, before auth. */
export function registerCors(app: FastifyInstance): void {
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (!origin || !APP_ORIGINS.has(origin)) return;
    reply.header("access-control-allow-origin", origin);
    reply.header("vary", "origin");
    reply.header("access-control-allow-headers", "authorization, content-type");
    reply.header("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    reply.header("access-control-max-age", "600");
    if (req.method === "OPTIONS") {
      reply.code(204).send();
      return reply;
    }
  });
}

export const PAIR_MINUTES = 10;
export const PAIR_ATTEMPTS = 5;

/**
 * Connecting a phone without typing the long access token: the computer shows a 6-digit code for 10 minutes, the phone
 * sends it once and gets the token. One code at a time, single use, and five wrong tries end it.
 */
export class Pairing {
  private code: { value: string; expires: number; left: number } | null = null;

  /** `addresses`: where a phone can reach the core (the Tailscale address and port), shown next to the code. */
  constructor(private token: string, private now: () => number = Date.now, private addresses: string[] = []) {}

  start(): { code: string; expires_at: string; addresses: string[] } {
    const value = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expires = this.now() + PAIR_MINUTES * 60_000;
    this.code = { value, expires, left: PAIR_ATTEMPTS };
    return { code: value, expires_at: new Date(expires).toISOString(), addresses: this.addresses };
  }

  /** The token for the right code, or null. A wrong code counts against the attempts. */
  claim(input: string): string | null {
    const c = this.code;
    if (!c || this.now() > c.expires) {
      this.code = null;
      return null;
    }
    if (input.replace(/\s/g, "") !== c.value) {
      c.left--;
      if (c.left <= 0) this.code = null;
      return null;
    }
    this.code = null;
    return this.token;
  }
}

/** `POST /pair` is the one route without the token: it is how the phone gets it. */
export function registerPairClaim(app: FastifyInstance, pairing: Pairing): void {
  app.post("/pair", async (req, reply) => {
    const { code } = z.object({ code: z.string().trim().min(6).max(12) }).parse(req.body);
    const token = pairing.claim(code);
    if (!token) return reply.code(401).send({ error: "bad_code", message: "הקוד שגוי או שפג תוקפו. צור קוד חדש במחשב." });
    return { token };
  });
}

/** Routes behind the token: a new code (from the computer only) and the phone's push registration. */
export function registerMobile(app: FastifyInstance, pairing: Pairing, native: NativePushService): void {
  app.post("/pair/start", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "local_only", message: "קוד חיבור נוצר רק מהמחשב עצמו." });
    return pairing.start();
  });
  const tokenBody = z.object({ platform: z.enum(["ios", "android"]), token: z.string().min(10).max(4096) });
  app.post("/push/native", async (req, reply) => {
    const b = tokenBody.parse(req.body);
    native.register(b.platform, b.token);
    return reply.code(204).send();
  });
  app.post("/push/native/remove", async (req, reply) => {
    native.remove(z.object({ token: z.string().min(10).max(4096) }).parse(req.body).token);
    return reply.code(204).send();
  });
  app.get("/push/native", async () => ({ configured: native.configured(), devices: native.count() }));
}

export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** A signed JWT asking Google for an FCM access token (RS256, one hour). */
export function fcmAssertion(sa: ServiceAccount, nowSec: number): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: sa.token_uri ?? "https://oauth2.googleapis.com/token", iat: nowSec, exp: nowSec + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${signer.sign(sa.private_key).toString("base64url")}`;
}

/**
 * Notifications to the store app through Firebase Cloud Messaging (which also delivers to iPhones once the APNs key is
 * in the Firebase project). Without a service account file it stores tokens and sends nothing. Payloads carry the same
 * short texts as web push, no task content.
 */
export class NativePushService {
  private access: { token: string; until: number } | null = null;

  constructor(private db: Db, private account: ServiceAccount | null, private fetchFn: FetchFn = fetch as unknown as FetchFn, private log: (line: string) => void = console.log) {}

  static fromFile(db: Db, path: string | undefined, log?: (line: string) => void): NativePushService {
    if (!path) return new NativePushService(db, null, undefined, log);
    const sa = JSON.parse(readFileSync(path, "utf8")) as ServiceAccount;
    if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error("FCM_SERVICE_ACCOUNT_FILE is not a Firebase service account file");
    return new NativePushService(db, sa, undefined, log);
  }

  configured(): boolean {
    return this.account !== null;
  }

  register(platform: "ios" | "android", token: string): void {
    this.db.prepare("INSERT INTO native_push_tokens (token, platform) VALUES (?, ?) ON CONFLICT(token) DO UPDATE SET platform = excluded.platform").run(token, platform);
  }

  remove(token: string): void {
    this.db.prepare("DELETE FROM native_push_tokens WHERE token = ?").run(token);
  }

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM native_push_tokens").get() as { n: number }).n;
  }

  private async accessToken(): Promise<string> {
    const now = Date.now();
    if (this.access && this.access.until > now + 60_000) return this.access.token;
    const sa = this.account!;
    const res = await this.fetchFn(sa.token_uri ?? "https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: fcmAssertion(sa, Math.floor(now / 1000)) }).toString(),
    });
    if (!res.ok) throw new Error(`token request failed (${res.status})`);
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    this.access = { token: body.access_token, until: now + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  async notifyAll(payload: PushPayload): Promise<void> {
    if (!this.account) return;
    const rows = this.db.prepare("SELECT token FROM native_push_tokens").all() as { token: string }[];
    if (rows.length === 0) return;
    let bearer: string;
    try {
      bearer = await this.accessToken();
    } catch (err) {
      return this.log(`native push: ${(err as Error).message}`);
    }
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.account.project_id)}/messages:send`;
    await Promise.allSettled(
      rows.map(async ({ token }) => {
        const res = await this.fetchFn(url, {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify({ message: { token, notification: { title: payload.title, body: payload.body }, data: { url: payload.url } } }),
        });
        // A token the phone no longer has comes back as 404 (UNREGISTERED) or 400: forget it.
        if (res.status === 404 || res.status === 400) this.remove(token);
        else if (!res.ok) this.log(`native push failed (status ${res.status})`);
      }),
    );
  }
}
