import { randomBytes } from "node:crypto";
import {
  DeviceTokenCreateRequest,
  type DeviceToken,
  type DeviceTokenCreateResponse,
  type DeviceTokenListResponse,
} from "@vr-upm/shared";
import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { deviceTokens } from "../db/schema.js";
import { fail, parseId, parseJsonBody } from "../http.js";
import { htpasswdLine, loginForToken, syncHtpasswd } from "./htpasswd.js";
import { buildSetupPackage } from "./setup-package.js";

type Row = typeof deviceTokens.$inferSelect;

const toToken = (r: Row): DeviceToken => ({
  id: r.id,
  name: r.name,
  username: r.username,
  status: r.status,
  createdAt: r.createdAt,
  revokedAt: r.revokedAt,
});

export interface TokenDeps {
  db: Db;
  /** クラスタ内のレジストリ URL(発行時のログインに使う) */
  registryUrl: string | null;
  htpasswdPath: string | null;
  /** Unity から見える URL(設定パッケージに入れる) */
  publicUrl: string | null;
}

export const SetupPackageRequest = z.object({
  /** 発行直後に画面が受け取ったトークン本体 */
  token: z.string().regex(/^[A-Za-z0-9._~+/=-]{8,2000}$/),
  scopes: z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]*$/)).min(1).max(20),
  /** REGISTRY_PUBLIC_URL が未設定のときだけ使う */
  registryUrl: z.string().url().optional(),
});

/**
 * 端末トークンの発行・無効化・有効化・削除と、Unity 用の設定パッケージ生成。
 * Verdaccio は端末ごとの失効ができないので、端末ごとに htpasswd ユーザーを作って対応する(README 参照)。
 */
export function tokenRoutes({ db, registryUrl, htpasswdPath, publicUrl }: TokenDeps) {
  const notConfigured = () =>
    fail(503, { error: "端末トークンは使えません(REGISTRY_URL と REGISTRY_HTPASSWD_PATH を設定してください)", code: "tokens-not-configured" });
  const notFound = () => fail(404, { error: "token not found", code: "not-found" });
  const byId = (id: number) => db.select().from(deviceTokens).where(eq(deviceTokens.id, id)).get();
  /** DB の active な行で htpasswd を作り直す(DB が正) */
  const sync = (path: string) =>
    syncHtpasswd(
      path,
      db.select().from(deviceTokens).where(eq(deviceTokens.status, "active")).all(),
    );
  // 書き込みは 1 つずつ行う(読んで → 書く、が重ならないように)
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };

  return new Hono()
    .get("/tokens", (c) => {
      const rows = db.select().from(deviceTokens).orderBy(asc(deviceTokens.id)).all();
      return c.json({ tokens: rows.map(toToken) } satisfies DeviceTokenListResponse);
    })
    .post("/tokens", async (c) => {
      if (!registryUrl || !htpasswdPath) return notConfigured();
      const body = await parseJsonBody(c, DeviceTokenCreateRequest);
      if (body instanceof Response) return body;
      const password = randomBytes(32).toString("base64url");
      const username = `device-${randomBytes(4).toString("hex")}`;
      const row = db
        .insert(deviceTokens)
        .values({ name: body.name, username, passwordHash: htpasswdLine(username, password).slice(username.length + 1) })
        .returning()
        .get();
      try {
        const secret = await serial(async () => {
          await sync(htpasswdPath);
          return loginForToken(registryUrl, username, password);
        });
        return c.json({ token: toToken(row), secret } satisfies DeviceTokenCreateResponse, 201);
      } catch (err) {
        // レジストリに通らないトークンを残さない
        db.delete(deviceTokens).where(eq(deviceTokens.id, row.id)).run();
        await serial(() => sync(htpasswdPath)).catch(() => undefined);
        return fail(502, { error: err instanceof Error ? err.message : "レジストリへのログインに失敗しました", code: "publish-failed" });
      }
    })
    .post("/tokens/:id/revoke", async (c) => {
      if (!htpasswdPath) return notConfigured();
      const id = parseId(c.req.param("id"));
      const row = id === null ? undefined : byId(id);
      if (!row) return notFound();
      db.update(deviceTokens).set({ status: "revoked", revokedAt: new Date().toISOString() }).where(eq(deviceTokens.id, row.id)).run();
      await serial(() => sync(htpasswdPath));
      return c.json(toToken(byId(row.id) as Row));
    })
    .post("/tokens/:id/restore", async (c) => {
      if (!htpasswdPath) return notConfigured();
      const id = parseId(c.req.param("id"));
      const row = id === null ? undefined : byId(id);
      if (!row) return notFound();
      db.update(deviceTokens).set({ status: "active", revokedAt: null }).where(eq(deviceTokens.id, row.id)).run();
      await serial(() => sync(htpasswdPath));
      return c.json(toToken(byId(row.id) as Row));
    })
    .delete("/tokens/:id", async (c) => {
      if (!htpasswdPath) return notConfigured();
      const id = parseId(c.req.param("id"));
      if (id === null || !byId(id)) return notFound();
      db.delete(deviceTokens).where(eq(deviceTokens.id, id)).run();
      await serial(() => sync(htpasswdPath));
      return c.body(null, 204);
    })
    .post("/setup-package", async (c) => {
      const body = await parseJsonBody(c, SetupPackageRequest);
      if (body instanceof Response) return body;
      const url = (publicUrl ?? body.registryUrl)?.replace(/\/+$/, "");
      if (!url) return fail(400, { error: "レジストリの外部 URL がありません(REGISTRY_PUBLIC_URL)", code: "invalid-request" });
      const data = buildSetupPackage({ registryUrl: url, scopes: body.scopes, token: body.token, registryName: "vr-upm" });
      return new Response(new Uint8Array(data), {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": 'attachment; filename="vr-upm-setup.unitypackage"',
          "cache-control": "no-store",
        },
      });
    });
}
