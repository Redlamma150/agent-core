import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/api/server.js";
import { fcmAssertion, NativePushService, Pairing, PAIR_ATTEMPTS, type FetchFn } from "../src/api/mobile.js";
import { PushService } from "../src/api/push.js";
import { ApprovalService } from "../src/core/approvals.js";
import { TaskService } from "../src/core/tasks.js";
import { openDb } from "../src/db/index.js";

const TOKEN = "t".repeat(40);

function app(pairing = new Pairing(TOKEN), nativePush?: NativePushService) {
  const db = openDb(":memory:");
  const tasks = new TaskService(db);
  const driver = { start: () => undefined } as never;
  return { db, pairing, app: buildApp({ db, accessToken: TOKEN, tasks, approvals: new ApprovalService(db, tasks, { reminderMinutes: 10, reminderCount: 2 }), driver, push: new PushService(db, async () => {}, () => {}), vapidPublicKey: "K", pairing, nativePush }) };
}

describe("pairing a phone (M35)", () => {
  it("gives the token for the right code once, within ten minutes", () => {
    let now = 0;
    const p = new Pairing(TOKEN, () => now);
    const { code } = p.start();
    expect(code).toMatch(/^\d{6}$/);
    expect(p.claim("000000" === code ? "111111" : "000000")).toBeNull();
    expect(p.claim(code)).toBe(TOKEN);
    expect(p.claim(code)).toBeNull(); // single use
    const again = p.start().code;
    now = 11 * 60_000;
    expect(p.claim(again)).toBeNull(); // expired
  });

  it("ends a code after five wrong tries", () => {
    const p = new Pairing(TOKEN);
    const { code } = p.start();
    const wrong = code === "123456" ? "654321" : "123456";
    for (let i = 0; i < PAIR_ATTEMPTS; i++) p.claim(wrong);
    expect(p.claim(code)).toBeNull();
  });

  it("only the computer makes a code; the phone claims it without the token", async () => {
    const t = app();
    const fromPhone = await t.app.inject({ method: "POST", url: "/pair/start", headers: { authorization: `Bearer ${TOKEN}`, "x-forwarded-for": "100.1.2.3" } });
    expect(fromPhone.statusCode).toBe(403);
    const local = await t.app.inject({ method: "POST", url: "/pair/start", headers: { authorization: `Bearer ${TOKEN}` }, remoteAddress: "127.0.0.1" });
    expect(local.statusCode).toBe(200);
    const bad = await t.app.inject({ method: "POST", url: "/pair", payload: { code: "999999x" } });
    expect(bad.statusCode).toBe(401);
    const ok = await t.app.inject({ method: "POST", url: "/pair", payload: { code: local.json().code } });
    expect(ok.json()).toEqual({ token: TOKEN });
    expect((await t.app.inject({ method: "GET", url: "/tasks" })).statusCode).toBe(401); // everything else still needs the token
  });
});

describe("CORS for the store app (M35)", () => {
  it("answers preflight and adds headers for the app's origins only", async () => {
    const t = app();
    const pre = await t.app.inject({ method: "OPTIONS", url: "/tasks", headers: { origin: "capacitor://localhost", "access-control-request-method": "GET" } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("capacitor://localhost");
    expect(pre.headers["access-control-allow-headers"]).toContain("authorization");
    const real = await t.app.inject({ method: "GET", url: "/tasks", headers: { origin: "https://localhost", authorization: `Bearer ${TOKEN}` } });
    expect(real.headers["access-control-allow-origin"]).toBe("https://localhost");
    const other = await t.app.inject({ method: "GET", url: "/tasks", headers: { origin: "https://evil.example", authorization: `Bearer ${TOKEN}` } });
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("push to the store app (M35)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const sa = { project_id: "proj-1", client_email: "core@proj-1.iam.gserviceaccount.com", private_key: privateKey };

  it("signs a valid RS256 assertion for Google", () => {
    const jwt = fcmAssertion(sa, 1_800_000_000);
    const [h, c, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(c!, "base64url").toString())).toMatchObject({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", exp: 1_800_003_600 });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${c}`);
    expect(v.verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("sends the short text to every phone and forgets tokens the phone no longer has", async () => {
    const db = openDb(":memory:");
    const sent: { url: string; body: string }[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      sent.push({ url, body: init.body });
      if (url.includes("oauth2")) return { ok: true, status: 200, json: async () => ({ access_token: "AT", expires_in: 3600 }), text: async () => "" };
      const gone = init.body.includes("old-token-xxxx");
      return { ok: !gone, status: gone ? 404 : 200, json: async () => ({}), text: async () => "" };
    };
    const native = new NativePushService(db, sa, fetchFn, () => {});
    native.register("ios", "phone-token-1234");
    native.register("android", "old-token-xxxx");
    await native.notifyAll({ title: "בקשת אישור חדשה", body: "משימה #4 ממתינה לאישור שלך", url: "/#/approvals" });
    const messages = sent.filter((s) => s.url.includes("fcm.googleapis.com"));
    expect(messages).toHaveLength(2);
    expect(messages[0]!.url).toBe("https://fcm.googleapis.com/v1/projects/proj-1/messages:send");
    expect(JSON.parse(messages[0]!.body).message).toMatchObject({ notification: { title: "בקשת אישור חדשה" }, data: { url: "/#/approvals" } });
    expect(native.count()).toBe(1);
  });

  it("without a service account it keeps tokens and sends nothing", async () => {
    const t = app();
    const headers = { authorization: `Bearer ${TOKEN}` };
    expect((await t.app.inject({ method: "POST", url: "/push/native", headers, payload: { platform: "ios", token: "abcdefghijkl" } })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: "/push/native", headers })).json()).toEqual({ configured: false, devices: 1 });
    expect((await t.app.inject({ method: "POST", url: "/push/native/remove", headers, payload: { token: "abcdefghijkl" } })).statusCode).toBe(204);
  });
});
