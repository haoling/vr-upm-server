import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// DESIGN.md 7章のデータモデル。JSON 列は text(mode: "json") で持つ。

const createdAt = () =>
  text("created_at")
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`);

export const uploads = sqliteTable("uploads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sha256: text("sha256").notNull().unique(),
  originalFilename: text("original_filename").notNull(),
  size: integer("size").notNull(),
  uploadedAt: createdAt(),
  analysisJson: text("analysis_json", { mode: "json" }),
  fileState: text("file_state", { enum: ["stored", "archived", "missing"] })
    .notNull()
    .default("stored"),
  archivedAt: text("archived_at"),
  archiveNote: text("archive_note"),
});

export const packages = sqliteTable("packages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  displayName: text("display_name").notNull(),
  sourceUrl: text("source_url"),
  configTemplate: text("config_template", { mode: "json" }),
  createdAt: createdAt(),
});

export const builds = sqliteTable(
  "builds",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id),
    uploadId: integer("upload_id")
      .notNull()
      .references(() => uploads.id),
    version: text("version").notNull(),
    sourceVersionLabel: text("source_version_label"),
    configSnapshot: text("config_snapshot", { mode: "json" }).notNull(),
    status: text("status", { enum: ["queued", "building", "ready", "published", "failed"] })
      .notNull()
      .default("queued"),
    tarballIntegrity: text("tarball_integrity"),
    tarballSize: integer("tarball_size"),
    /** ファイル一覧・サイズ・警告(DryRunReport)。UI の dry-run 表示に使う */
    dryRun: text("dry_run", { mode: "json" }),
    log: text("log"),
    createdAt: createdAt(),
    /** publish した日時(status = published のとき) */
    publishedAt: text("published_at"),
  },
  (t) => [
    index("builds_status_idx").on(t.status),
    // 同じパッケージ・version の再 publish は禁止(DESIGN.md 3.3 の 4)。アプリ側の確認が競合しても DB が止める
    uniqueIndex("builds_published_version_uq")
      .on(t.packageId, t.version)
      .where(sql`status = 'published'`),
  ],
);

export const guidIndex = sqliteTable(
  "guid_index",
  {
    guid: text("guid").notNull(),
    packageName: text("package_name").notNull(),
    version: text("version").notNull(),
    path: text("path").notNull(),
  },
  (t) => [primaryKey({ columns: [t.guid, t.packageName, t.version] })],
);

export const knownPackages = sqliteTable("known_packages", {
  name: text("name").primaryKey(),
  detectRules: text("detect_rules", { mode: "json" }).notNull(),
  replacementDependency: text("replacement_dependency"),
});

/**
 * Unity 用の端末トークン。端末ごとに Verdaccio の htpasswd ユーザー(`device-xxxx`)を 1 つ作る。
 * トークン本体(レジストリが返す値)は保存しない。無効化はユーザー行の削除で、有効化は同じパスワードを書き戻す
 * (トークンの中身はユーザー名とパスワードなので、書き戻せば同じトークンがまた通る)。
 */
export const deviceTokens = sqliteTable("device_tokens", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  username: text("username").notNull().unique(),
  /** htpasswd の `{SHA}...`(平文のパスワードは保存しない) */
  passwordHash: text("password_hash").notNull(),
  status: text("status", { enum: ["active", "revoked"] }).notNull().default("active"),
  createdAt: createdAt(),
  revokedAt: text("revoked_at"),
});
