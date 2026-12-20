import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DeviceTokenCreateResponse, DeviceTokenListResponse } from "@vr-upm/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { openDb } from "../db/client.js";
import { startVerdaccio, type TestVerdaccio } from "../test-support/verdaccio.js";

const ORIGIN = "https://upm.example.com";
let verdaccio: TestVerdaccio;
let dir: string;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "vr-upm-tokens-"));
  verdaccio = await startVerdaccio(dir, [{ name: "unity", password: "unity-pass" }]);
  app = createApp({
    config: {
      MODE: "all",
      ALLOWED_ORIGINS: [ORIGIN],
      WORKSPACE_DIR: join(dir, "ws"),
      MAX_UPLOAD_BYTES: 1024,
      REGISTRY_URL: verdaccio.url,
      REGISTRY_HTPASSWD_PATH: join(dir, "htpasswd"),
      REGISTRY_PUBLIC_URL: "https://upm.example.com",
    },
    db: openDb(":memory:"),
  });
});
afterAll(async () => {
  await verdaccio?.close();
  await rm(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown = {}) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify(body) });
const del = (path: string) => app.request(path, { method: "DELETE", headers: { origin: ORIGIN } });
/** そのトークンでレジストリを引く。認証が通れば(パッケージが無いので)404、通らなければ 401/403 */
const registryStatus = async (token: string) =>
  (await fetch(`${verdaccio.url}/com.haoling.nothing`, { headers: { authorization: `Bearer ${token}` } })).status;

describe("端末トークン", () => {
  it("発行 → 無効化 → 有効化 → 削除で、レジストリの認証が追従する", async () => {
    const res = await post("/api/tokens", { name: "自宅PC" });
    expect(res.status).toBe(201);
    const { token, secret } = DeviceTokenCreateResponse.parse(await res.json());
    expect(token).toMatchObject({ name: "自宅PC", status: "active" });
    expect(await registryStatus(secret)).toBe(404);

    // 一覧にトークン本体は出ない
    const listText = await (await app.request("/api/tokens")).text();
    expect(listText).not.toContain(secret);
    expect(DeviceTokenListResponse.parse(JSON.parse(listText)).tokens).toHaveLength(1);

    expect((await post(`/api/tokens/${token.id}/revoke`)).status).toBe(200);
    expect(await registryStatus(secret)).toBeGreaterThanOrEqual(401);

    expect((await post(`/api/tokens/${token.id}/restore`)).status).toBe(200);
    expect(await registryStatus(secret)).toBe(404);

    expect((await del(`/api/tokens/${token.id}`)).status).toBe(204);
    expect(await registryStatus(secret)).toBeGreaterThanOrEqual(401);
    expect((await del(`/api/tokens/${token.id}`)).status).toBe(404);

    // 手書きのユーザー(unity)は残っている
    expect(await readFile(join(dir, "htpasswd"), "utf8")).toContain("unity:");
  });

  it("端末ごとに独立している(片方を無効化してももう片方は使える)", async () => {
    const a = DeviceTokenCreateResponse.parse(await (await post("/api/tokens", { name: "A" })).json());
    const b = DeviceTokenCreateResponse.parse(await (await post("/api/tokens", { name: "B" })).json());
    await post(`/api/tokens/${a.token.id}/revoke`);
    expect(await registryStatus(a.secret)).toBeGreaterThanOrEqual(401);
    expect(await registryStatus(b.secret)).toBe(404);
  });

  it("名前が空なら 400", async () => {
    expect((await post("/api/tokens", { name: " " })).status).toBe(400);
  });

  it("設定パッケージは unitypackage で、URL・scope・トークンを含む", async () => {
    const res = await post("/api/setup-package", { token: "abc12345", scopes: ["com.haoling"] });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("vr-upm-setup.unitypackage");
    const tar = gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8");
    expect(tar).toContain("Assets/VrUpmSetup/Editor/VrUpmSetup.cs");
    expect(tar).toContain('RegistryUrl = "https://upm.example.com"');
    expect(tar).toContain('Token = "abc12345"');
    expect(tar).toContain('"com.haoling"');
    expect((await post("/api/setup-package", { token: 'x"; evil', scopes: ["com.haoling"] })).status).toBe(400);
  });
});

describe("未設定", () => {
  it("htpasswd が無いと発行は 503", async () => {
    const bare = createApp({
      config: { MODE: "all", ALLOWED_ORIGINS: [ORIGIN], WORKSPACE_DIR: dir, MAX_UPLOAD_BYTES: 1024 },
      db: openDb(":memory:"),
    });
    const res = await bare.request("/api/tokens", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ name: "x" }),
    });
    expect(res.status).toBe(503);
  });
});
