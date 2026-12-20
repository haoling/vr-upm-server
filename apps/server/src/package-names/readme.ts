import { Writable } from "node:stream";
import { createReadStream } from "node:fs";
import { inspectUnitypackage } from "@vr-upm/core";
import type { AnalysisResult } from "@vr-upm/shared";

const README_NAME = /(^|\/)(read[ _-]?me|はじめに|説明|使い方|manual|説明書)[^/]*\.(txt|md|markdown)$/i;
const MAX_README_BYTES = 4096;

/** 解析結果から、ルートの下にある README らしいファイルの GUID を探す。無ければ null */
export function findReadmeGuid(analysis: AnalysisResult, rootPath: string): { guid: string; size: number } | null {
  const root = rootPath.replace(/\/+$/, "");
  const hit = analysis.assets.find(
    (a) => a.kind === "file" && README_NAME.test(a.pathname) && (root === "" || a.pathname === root || a.pathname.startsWith(`${root}/`)),
  );
  return hit && hit.size !== null && hit.size > 0 ? { guid: hit.guid, size: hit.size } : null;
}

/** unitypackage から、その GUID のファイルの先頭 4 KB を文字列で取り出す(UTF-8 として読む) */
export async function readAssetHead(file: string, guid: string): Promise<string | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  const sink = (g: string) =>
    new Writable({
      write(chunk: Buffer, _enc, cb) {
        if (g === guid && total < MAX_README_BYTES) {
          chunks.push(chunk);
          total += chunk.length;
        }
        cb();
      },
    });
  await inspectUnitypackage(createReadStream(file), { assetSink: sink });
  if (chunks.length === 0) return null;
  return Buffer.concat(chunks).subarray(0, MAX_README_BYTES).toString("utf8");
}
