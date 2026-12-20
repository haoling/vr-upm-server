import { describe, expect, it } from "vitest";
import { deriveScopes, manifestSnippet, parseScopes, upmconfigSnippet } from "./unitySetup.js";

describe("unitySetup", () => {
  it("パッケージ名から scope を集める", () => {
    expect(deriveScopes(["com.haoling.booth.a", "com.haoling.b", "com.other.x", "single"])).toEqual(["com.haoling", "com.other", "single"]);
  });
  it("scope の入力を分割する", () => {
    expect(parseScopes("com.a, com.b\ncom.a  ")).toEqual(["com.a", "com.b"]);
  });
  it("スニペットを作る", () => {
    expect(JSON.parse(manifestSnippet("https://u.example", ["com.a"]))).toEqual({
      scopedRegistries: [{ name: "vr-upm", url: "https://u.example", scopes: ["com.a"] }],
    });
    expect(upmconfigSnippet("https://u.example", "T")).toBe('[npmAuth."https://u.example"]\ntoken = "T"\nalwaysAuth = true\n');
  });
});
