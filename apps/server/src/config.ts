import { z } from "zod";

const Env = z.object({
  MODE: z.enum(["all", "api", "worker"]).default("all"),
  PORT: z.coerce.number().int().positive().default(3000),
  DB_PATH: z.string().default("./data/db/app.sqlite"),
  WORKSPACE_DIR: z.string().default("./data/workspace"),
  ALLOWED_ORIGINS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  // アップロードボディの上限(バイト)。既定は解析側の入力上限と同じ 4 GiB
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(4 * 1024 ** 3),
  // publish 先の Verdaccio(クラスタ内の Service を指す。DESIGN.md 8.4)。どちらか欠けると publish は無効
  REGISTRY_URL: z.string().url().optional(),
  // publish 権限を持つサービスアカウントのトークン。管理画面にも API にも返さない
  REGISTRY_TOKEN: z.string().min(1).optional(),
  // Unity から見える外部 URL(設定ガイドに表示する)。クラスタ内の REGISTRY_URL とは別
  REGISTRY_PUBLIC_URL: z.string().url().optional(),
  // Verdaccio の htpasswd ファイル(Verdaccio と共有するボリューム)。端末トークンの発行・無効化に使う。
  // REGISTRY_URL も必要(発行時にログインしてトークンを得るため)
  REGISTRY_HTPASSWD_PATH: z.string().min(1).optional(),
  // パッケージ名の提案(`POST /api/package-names/suggest`)の接頭辞。例: com.haoling.booth → com.haoling.booth.<名前>
  PACKAGE_NAME_PREFIX: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*$/)
    .default("com.haoling.booth"),
  // 英数字の手がかりが無い名前(日本語など)を、OpenRouter の LLM に英語の短い名前にさせる。キーが無ければ LLM は使わない
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  OPENROUTER_MODEL: z.string().min(1).default("liquid/lfm-3-1.7b"),
  WEB_DIST_DIR: z.string().optional(),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return Env.parse(env);
}
