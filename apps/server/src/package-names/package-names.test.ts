import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeUnitypackage } from "@vr-upm/core";
import { buildUnitypackage, unitypackageEntries } from "@vr-upm/fixtures";
import { PackageNameSuggestResponse } from "@vr-upm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { openDb } from "../db/client.js";
import { findReadmeGuid, readAssetHead } from "./readme.js";
import { slugify, suggestPackageName, uniqueName } from "./suggest.js";

const base = { prefix: "com.haoling.booth", displayName: "", rootPath: "", filename: "", readme: null, existing: new Set<string>() };
const llmResponse = (content: string, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status })) as unknown as typeof fetch;

describe("slugify", () => {
  it("英数字を小文字のハイフン区切りにする", () => {
    expect(slugify("Dummy Shop_Item")).toBe("dummy-shop-item");
    expect(slugify("DummyShopItem")).toBe("dummy-shop-item");
    expect(slugify("ねこ耳 Hairpin v2")).toBe("hairpin-v2");
  });
  it("英字が 3 文字未満しか無ければ null", () => {
    expect(slugify("ドミノ髪飾り_v2")).toBeNull();
    expect(slugify("")).toBeNull();
  });
  it("長い名前は切り詰める", () => {
    expect((slugify("a".repeat(100)) ?? "").length).toBeLessThanOrEqual(40);
  });
});

describe("uniqueName", () => {
  it("既にあれば連番を付ける", () => {
    expect(uniqueName("a.b", new Set(["a.b", "a.b-2"]))).toBe("a.b-3");
    expect(uniqueName("a.b", new Set())).toBe("a.b");
  });
});

describe("suggestPackageName", () => {
  it("英数字の表示名なら LLM を呼ばずに作る", async () => {
    const f = llmResponse("{}");
    const r = await suggestPackageName({ ...base, displayName: "Cat Ear Hairpin" }, { apiKey: "k", model: "m", fetch: f });
    expect(r).toEqual({ packageName: "com.haoling.booth.cat-ear-hairpin", source: "heuristic" });
    expect(f).not.toHaveBeenCalled();
  });
  it("日本語が混ざる表示名は、英字だけを拾わず LLM に任せる(「Quest対応…」が quest にならない)", async () => {
    const f = llmResponse('{"slug":"quest-compatible-world-fixed-gimmick"}');
    const r = await suggestPackageName({ ...base, displayName: "Quest対応ワールド固定ギミック" }, { apiKey: "k", model: "m", fetch: f });
    expect(r).toEqual({ packageName: "com.haoling.booth.quest-compatible-world-fixed-gimmick", source: "llm" });
    expect(f).toHaveBeenCalledOnce();
  });
  it("日本語が混ざる表示名で LLM が使えないときは、英字の部分を使い、理由を返す", async () => {
    const r = await suggestPackageName({ ...base, displayName: "Quest対応ワールド固定ギミック" }, null);
    expect(r.packageName).toBe("com.haoling.booth.quest");
    expect(r.source).toBe("heuristic");
    expect(r.note).toContain("OPENROUTER_API_KEY");
  });
  it("LLM が使えないときは、フォルダ名、ファイル名の順に使う", async () => {
    expect((await suggestPackageName({ ...base, displayName: "髪飾り", rootPath: "Assets/Shop/HairPin" }, null)).packageName).toBe("com.haoling.booth.hair-pin");
    expect((await suggestPackageName({ ...base, displayName: "髪飾り", filename: "cat_ear.unitypackage" }, null)).packageName).toBe("com.haoling.booth.cat-ear");
  });
  it("日本語だけなら LLM に英語の名前を考えさせる(README も渡す)", async () => {
    const f = llmResponse('はい。{"slug": "Cat Ear Hairpin"}');
    const r = await suggestPackageName({ ...base, displayName: "ねこ耳ヘアピン", readme: "ねこ耳のヘアピンです" }, { apiKey: "key", model: "liquid/lfm-3-1.7b", fetch: f });
    expect(r).toEqual({ packageName: "com.haoling.booth.cat-ear-hairpin", source: "llm" });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer key");
    const sent = JSON.parse(String(init.body));
    expect(sent.model).toBe("liquid/lfm-3-1.7b");
    expect(JSON.stringify(sent.messages)).toContain("ねこ耳のヘアピンです");
  });
  it("LLM が失敗したら連番の名前と理由を返す", async () => {
    const r = await suggestPackageName({ ...base, displayName: "ねこ耳" }, { apiKey: "k", model: "m", fetch: llmResponse("", 401) });
    expect(r.source).toBe("fallback");
    expect(r.packageName).toBe("com.haoling.booth.package");
    expect(r.note).toContain("401");
  });
  it("LLM の content が空(思考で token を使い切った)でも理由を返す", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: null } }] }))) as unknown as typeof fetch;
    const r = await suggestPackageName({ ...base, displayName: "ねこ耳" }, { apiKey: "k", model: "m", fetch: f });
    expect(r.note).toContain("length");
  });
  it("LLM が未設定でも連番の名前を返す", async () => {
    const r = await suggestPackageName({ ...base, displayName: "ねこ耳", existing: new Set(["com.haoling.booth.package"]) }, null);
    expect(r).toMatchObject({ packageName: "com.haoling.booth.package-2", source: "fallback" });
  });
});

describe("README と API", () => {
  let dir: string;
  afterEach(async () => {
    vi.unstubAllGlobals();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const entries = unitypackageEntries([
    { pathname: "Assets/Shop", content: undefined },
    { pathname: "Assets/Shop/readme.txt", content: Buffer.from("ねこ耳のヘアピンです\nUse freely.") },
    { pathname: "Assets/Shop/a.fbx", content: Buffer.from("fbx") },
  ]);

  it("README の GUID を見つけて先頭を読む", async () => {
    dir = await mkdtemp(join(tmpdir(), "vr-upm-names-"));
    const file = join(dir, "x.unitypackage");
    await writeFile(file, buildUnitypackage(entries));
    const analysis = await analyzeUnitypackage(buildUnitypackage(entries));
    const hit = findReadmeGuid(analysis, "Assets/Shop");
    expect(hit).not.toBeNull();
    expect(await readAssetHead(file, hit!.guid)).toContain("ねこ耳のヘアピンです");
    expect(findReadmeGuid(analysis, "Assets/Other")).toBeNull();
  });

  it("API: Upload の README を LLM に渡して名前を返す", async () => {
    dir = await mkdtemp(join(tmpdir(), "vr-upm-names-"));
    const db = openDb(":memory:");
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit) => {
        sent.push(String(init.body));
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"slug":"cat-ear-hairpin"}' } }] }));
      }),
    );
    const app = createApp({
      config: { MODE: "all", ALLOWED_ORIGINS: ["https://a.example"], WORKSPACE_DIR: dir, MAX_UPLOAD_BYTES: 1 << 20, OPENROUTER_API_KEY: "k" },
      db,
    });
    const upload = await app.request("/api/uploads?filename=nekomimi.unitypackage", {
      method: "POST",
      headers: { origin: "https://a.example" },
      body: new Uint8Array(buildUnitypackage(entries)),
    });
    const id = ((await upload.json()) as { upload: { id: number } }).upload.id;
    const res = await app.request("/api/package-names/suggest", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://a.example" },
      body: JSON.stringify({ uploadId: id, displayName: "ねこ耳", rootPath: "Assets/Shop" }),
    });
    expect(res.status).toBe(200);
    expect(PackageNameSuggestResponse.parse(await res.json())).toEqual({ packageName: "com.haoling.booth.cat-ear-hairpin", source: "llm" });
    expect(sent[0]).toContain("ねこ耳のヘアピンです");
  });
});
