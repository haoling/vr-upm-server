import { AnalysisResult, PackageNameSuggestRequest, type PackageNameSuggestResponse } from "@vr-upm/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Db } from "../db/client.js";
import { packages, uploads } from "../db/schema.js";
import { fail, parseJsonBody } from "../http.js";
import { uploadFilePath } from "../uploads/storage.js";
import { findReadmeGuid, readAssetHead } from "./readme.js";
import { type LlmOptions, needsLlm, suggestPackageName } from "./suggest.js";

export interface PackageNameDeps {
  db: Db;
  workspaceDir: string;
  prefix: string;
  /** LLM を使わないなら null */
  llm: LlmOptions | null;
}

/**
 * パッケージ名の提案。`POST /package-names/suggest`
 * 表示名・ルートのフォルダ名・ファイル名から作る。英数字の手がかりが無いときだけ LLM を使い、
 * その場合は Upload の中の README(あれば先頭 4 KB)も LLM に渡す。
 */
export function packageNameRoutes({ db, workspaceDir, prefix, llm }: PackageNameDeps) {
  return new Hono().post("/suggest", async (c) => {
    const body = await parseJsonBody(c, PackageNameSuggestRequest);
    if (body instanceof Response) return body;

    const upload = body.uploadId === undefined ? undefined : db.select().from(uploads).where(eq(uploads.id, body.uploadId)).get();
    if (body.uploadId !== undefined && !upload) return fail(404, { error: "upload not found", code: "not-found" });

    const existing = new Set(db.select({ name: packages.name }).from(packages).all().map((r) => r.name));
    const input = {
      prefix,
      displayName: body.displayName ?? "",
      rootPath: body.rootPath ?? "",
      filename: upload?.originalFilename ?? "",
      readme: null as string | null,
      existing,
    };

    // LLM を使うときだけ、README を読む(元ファイルを 1 回なめるので、必要なときに限る)
    if (!llm || !needsLlm(input)) return c.json((await suggestPackageName(input, llm)) satisfies PackageNameSuggestResponse);
    if (upload && upload.fileState === "stored") {
      const parsed = AnalysisResult.safeParse(upload.analysisJson);
      const readme = parsed.success ? findReadmeGuid(parsed.data, input.rootPath) : null;
      if (readme) {
        try {
          input.readme = await readAssetHead(uploadFilePath(workspaceDir, upload.sha256), readme.guid);
        } catch {
          // README が読めなくても名前は作れる
        }
      }
    }
    return c.json((await suggestPackageName(input, llm)) satisfies PackageNameSuggestResponse);
  });
}
