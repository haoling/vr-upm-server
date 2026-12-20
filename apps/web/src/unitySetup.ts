/** パッケージ名(`com.haoling.booth.item`)から、scopedRegistries の scope(先頭 2 区切り `com.haoling`)を集める */
export function deriveScopes(packageNames: string[]): string[] {
  const scopes = new Set<string>();
  for (const name of packageNames) {
    const parts = name.split(".");
    scopes.add(parts.length >= 2 ? parts.slice(0, 2).join(".") : name);
  }
  return [...scopes].sort();
}

/** scope の入力(カンマ・空白・改行区切り)を配列にする。空は捨てる */
export function parseScopes(input: string): string[] {
  return [...new Set(input.split(/[\s,]+/).filter(Boolean))];
}

export const manifestSnippet = (url: string, scopes: string[]) =>
  JSON.stringify({ scopedRegistries: [{ name: "vr-upm", url, scopes }] }, null, 2);

export const upmconfigSnippet = (url: string, token: string) => `[npmAuth."${url}"]\ntoken = "${token}"\nalwaysAuth = true\n`;
