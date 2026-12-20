/**
 * パッケージ名(UPM の name)の提案。
 * 1. 表示名・ルートのフォルダ名・ファイル名に英数字の手がかりがあれば、そこから機械的に作る
 * 2. 手がかりが無い(日本語だけなど)とき、OpenRouter の LLM に「英語の短い名前」を考えさせる(キーがあるときだけ)
 * 3. それでも作れなければ連番
 * 名前は `<接頭辞>.<slug>`。slug は小文字英数字とハイフンだけ。既存の Package と重なれば `-2`, `-3` を付ける。
 */

export interface SuggestInput {
  prefix: string;
  displayName: string;
  /** unitypackage 内のルート(例: `Assets/Shop/Item`)。最後の要素を手がかりにする */
  rootPath: string;
  /** アップロードしたファイル名 */
  filename: string;
  /** パッケージ内の README などの先頭(あれば) */
  readme: string | null;
  /** 既にある Package 名 */
  existing: Set<string>;
}

export interface LlmOptions {
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface Suggestion {
  packageName: string;
  source: "heuristic" | "llm" | "fallback";
  note?: string;
}

const MAX_SLUG = 40;

/** 英数字の単語を取り出して slug にする。英字が 3 文字未満しか無ければ null(「v2」のような断片で名前を作らない) */
export function slugify(text: string): string | null {
  // camelCase / PascalCase を単語に分ける: DummyShopItem → Dummy Shop Item
  const spaced = text.normalize("NFKC").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  const words = spaced.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const slug = words.join("-").slice(0, MAX_SLUG).replace(/-+$/, "");
  return (slug.match(/[a-z]/g)?.length ?? 0) >= 3 ? slug : null;
}

/** 既存の名前と重ならないようにする */
export function uniqueName(base: string, existing: Set<string>): string {
  if (!existing.has(base)) return base;
  for (let n = 2; ; n++) {
    const name = `${base}-${n}`;
    if (!existing.has(name)) return name;
  }
}

/** 日本語などの非 ASCII 文字を含むか(記号・空白を除く) */
const hasNonAscii = (text: string) => /[^\x00-\x7f]/.test(text.normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, ""));

/**
 * 表示名が英数字だけのとき、それで作る。
 * 日本語が混ざる名前(例: 「Quest対応ワールド固定ギミック」)から英字だけを拾うと、意味の無い名前(`quest`)になるので、
 * LLM が使えないときの代わり({@link asciiPartSlug})に回す。
 */
function displaySlug(input: SuggestInput): string | null {
  return hasNonAscii(input.displayName) ? null : slugify(input.displayName);
}

/** 日本語が混ざる表示名から、英数字の部分だけで作る(LLM が使えないときの代わり) */
function asciiPartSlug(input: SuggestInput): string | null {
  return slugify(input.displayName);
}

/** 表示名に手がかりが無いとき(LLM が使えない場合の代わり): ルートのフォルダ名 → ファイル名の順に使う */
function folderSlug(input: SuggestInput): string | null {
  const root = input.rootPath.split("/").filter(Boolean).pop() ?? "";
  const file = input.filename.replace(/\.unitypackage$/i, "");
  for (const candidate of [root, file]) {
    const slug = slugify(candidate);
    if (slug) return slug;
  }
  return null;
}

const SYSTEM_PROMPT =
  "You name Unity packages. Given a product's display name, folder name, file name and README excerpt (often Japanese), " +
  'reply with ONLY a JSON object {"slug":"..."} where slug is a short English name of 1 to 4 words in lowercase kebab-case ' +
  "(letters, digits and hyphens only), e.g. \"cat-ear-hairpin\". Translate or romanize the meaning; do not add a company or author prefix.";

/** LLM に slug を考えさせる。失敗したら理由つきで null */
export async function llmSlug(input: SuggestInput, llm: LlmOptions): Promise<{ slug: string | null; note?: string }> {
  const f = llm.fetch ?? fetch;
  const root = input.rootPath.split("/").filter(Boolean).pop() ?? "";
  const user = [
    `display name: ${input.displayName}`,
    `folder name: ${root}`,
    `file name: ${input.filename}`,
    input.readme ? `README excerpt:\n${input.readme.slice(0, 1500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  try {
    const res = await f("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${llm.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: llm.model,
        temperature: 0,
        // liquid/lfm-3-1.7b は思考(reasoning)に 1000 トークン前後使ってから答えるので、少ないと content が空になる
        max_tokens: 3000,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(llm.timeoutMs ?? 60_000),
    });
    if (!res.ok) return { slug: null, note: `LLM が応答しませんでした(HTTP ${res.status})` };
    const data = (await res.json()) as { choices?: { finish_reason?: string; message?: { content?: string | null } }[] };
    const content = data.choices?.[0]?.message?.content ?? "";
    if (!content.trim()) {
      return { slug: null, note: `LLM の答えが空でした(finish_reason: ${data.choices?.[0]?.finish_reason ?? "不明"})` };
    }
    // 小さいモデルは JSON の前後に文を付けることがあるので、{...} を探す。無ければ本文をそのまま slug の元にする
    const json = /\{[^{}]*\}/.exec(content)?.[0];
    let raw = content;
    if (json) {
      try {
        raw = String((JSON.parse(json) as { slug?: unknown }).slug ?? "");
      } catch {
        raw = content;
      }
    }
    const slug = slugify(raw);
    return slug ? { slug } : { slug: null, note: `LLM の答えから名前を作れませんでした(答え: ${content.replace(/\s+/g, " ").slice(0, 60)})` };
  } catch (err) {
    return { slug: null, note: `LLM に接続できませんでした(${err instanceof Error ? err.message : String(err)})` };
  }
}

/**
 * 1. 表示名が英数字だけなら、それで作る(LLM は使わない)
 * 2. 日本語が含まれるなら LLM に、表示名・フォルダ名・ファイル名・README から英語の短い名前を考えさせる
 * 3. LLM が使えない・失敗したときは、表示名の英数字の部分・フォルダ名・ファイル名の順に英数字で作り、それも無ければ連番
 */
export async function suggestPackageName(input: SuggestInput, llm: LlmOptions | null): Promise<Suggestion> {
  const make = (slug: string) => uniqueName(`${input.prefix}.${slug}`, input.existing);

  const direct = displaySlug(input);
  if (direct) return { packageName: make(direct), source: "heuristic" };

  let note: string | undefined;
  if (llm) {
    const result = await llmSlug(input, llm);
    if (result.slug) return { packageName: make(result.slug), source: "llm" };
    note = result.note;
  } else {
    note = "表示名に英数字が無く、LLM(OPENROUTER_API_KEY)も未設定です";
  }
  const folder = asciiPartSlug(input) ?? folderSlug(input);
  if (folder) return { packageName: make(folder), source: "heuristic", note: `${note}。表示名の英数字・フォルダ名・ファイル名から作りました` };
  return { packageName: make("package"), source: "fallback", note: `${note ?? "名前の手がかりがありませんでした"}。連番の名前にしたので、手で直してください` };
}

/** README まで読んで LLM を使う価値があるか(表示名に英数字が無いとき) */
export const needsLlm = (input: SuggestInput) => displaySlug(input) === null;
