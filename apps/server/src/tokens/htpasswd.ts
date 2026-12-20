import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";

/** 管理画面が管理する htpasswd ユーザーの接頭辞。`publisher` / `unity` など手書きの行には触れない */
export const MANAGED_PREFIX = "device-";

/**
 * htpasswd の `{SHA}` 形式。パスワードは 256bit のランダム値なので、SHA-1 でも総当たりはできない。
 * (bcrypt にしない理由: 依存を増やさず、Verdaccio 側のテストと同じ形式にするため)
 */
export const htpasswdLine = (username: string, password: string) =>
  `${username}:{SHA}${createHash("sha1").update(password, "utf8").digest("base64")}`;

/**
 * htpasswd ファイルの管理対象(`device-` で始まる)行を、`active` の一覧で置き換える。
 * それ以外の行(publisher / unity など)はそのまま残す。同じディレクトリに書いてから rename する。
 */
export async function syncHtpasswd(path: string, active: { username: string; passwordHash: string }[]): Promise<void> {
  let current = "";
  try {
    current = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const kept = current.split("\n").filter((l) => l.trim() !== "" && !l.startsWith(MANAGED_PREFIX));
  const lines = [...kept, ...active.map((a) => `${a.username}:${a.passwordHash}`)];
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${lines.join("\n")}\n`, { mode: 0o644 });
  await rename(tmp, path);
}

/** ユーザー名・パスワードでログインして、レジストリのトークンを得る(`npm login` と同じ API) */
export async function loginForToken(registryUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${registryUrl.replace(/\/$/, "")}/-/user/org.couchdb.user:${encodeURIComponent(username)}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
    },
    body: JSON.stringify({ name: username, password }),
  });
  if (!res.ok) throw new Error(`レジストリのログインに失敗しました (${res.status})`);
  return ((await res.json()) as { token: string }).token;
}
