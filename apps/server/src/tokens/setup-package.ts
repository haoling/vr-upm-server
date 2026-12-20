import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

/** 設定ファイルに埋め込む値。呼び出し側(routes)で形式を検証してから渡す */
export interface SetupPackageInput {
  /** Unity から見えるレジストリ URL(https) */
  registryUrl: string;
  /** scopedRegistries の scopes(`com.haoling` など) */
  scopes: string[];
  /** この端末用のトークン */
  token: string;
  /** manifest の scopedRegistries[].name */
  registryName: string;
}

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const csString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const FOLDER_META = (guid: string) => `fileFormatVersion: 2\nguid: ${guid}\nfolderAsset: yes\nDefaultImporter:\n  externalObjects: {}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n`;
const SCRIPT_META = (guid: string) =>
  `fileFormatVersion: 2\nguid: ${guid}\nMonoImporter:\n  externalObjects: {}\n  serializedVersion: 2\n  defaultReferences: []\n  executionOrder: 0\n  icon: {instanceID: 0}\n  userData: \n  assetBundleName: \n  assetBundleVariant: \n`;

/** Unity に取り込まれたときに、自分で設定を書き込んで自分を消す Editor スクリプト */
export function setupScript({ registryUrl, scopes, token, registryName }: SetupPackageInput): string {
  const scopeList = scopes.map(csString).join(", ");
  return `// vr-upm-server が生成した接続設定です。取り込むと一度だけ実行され、このフォルダごと消えます。
// トークンが入っているので、このファイルを git に入れないでください(取り込み後は残りません)。
using System;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;

[InitializeOnLoad]
public static class VrUpmSetup
{
    const string RegistryUrl = ${csString(registryUrl)};
    const string RegistryName = ${csString(registryName)};
    const string Token = ${csString(token)};
    static readonly string[] Scopes = { ${scopeList} };
    const string SelfFolder = "Assets/VrUpmSetup";

    static VrUpmSetup()
    {
        // ドメインリロード直後に走るので、少し待ってから実行する
        EditorApplication.delayCall += Run;
    }

    static void Run()
    {
        try
        {
            var tomlResult = WriteUpmConfig();
            var manifestResult = PatchManifest();
            EditorUtility.DisplayDialog(
                "VR UPM の設定",
                "設定しました。\\n\\n・~/.upmconfig.toml: " + tomlResult + "\\n・Packages/manifest.json: " + manifestResult +
                "\\n\\nPackage Manager の My Registries にパッケージが出ます。このセットアップ用ファイルは削除されます。",
                "OK");
            AssetDatabase.DeleteAsset(SelfFolder);
            AssetDatabase.Refresh();
        }
        catch (Exception e)
        {
            Debug.LogError("[VR UPM] 設定に失敗しました: " + e);
            EditorUtility.DisplayDialog("VR UPM の設定", "失敗しました: " + e.Message + "\\n\\nConsole を確認してください。", "OK");
        }
    }

    // ~/.upmconfig.toml にこのレジストリの [npmAuth."<url>"] を書く(既にあれば置き換える)
    static string WriteUpmConfig()
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var path = Path.Combine(home, ".upmconfig.toml");
        var header = "[npmAuth.\\"" + RegistryUrl + "\\"]";
        var lines = File.Exists(path) ? File.ReadAllLines(path) : new string[0];
        var sb = new StringBuilder();
        var skipping = false;
        foreach (var line in lines)
        {
            var t = line.Trim();
            if (t.StartsWith("["))
            {
                skipping = t == header;
                if (skipping) continue;
            }
            else if (skipping) continue;
            sb.AppendLine(line);
        }
        if (sb.Length > 0 && !sb.ToString().EndsWith("\\n\\n")) sb.AppendLine();
        sb.AppendLine(header);
        sb.AppendLine("token = \\"" + Token + "\\"");
        sb.AppendLine("alwaysAuth = true");
        File.WriteAllText(path, sb.ToString(), new UTF8Encoding(false));
        return path + " に書きました";
    }

    // Packages/manifest.json の scopedRegistries にこのレジストリを足す(既に同じ URL があれば何もしない)
    static string PatchManifest()
    {
        var path = Path.Combine(Directory.GetCurrentDirectory(), "Packages", "manifest.json");
        var json = File.ReadAllText(path);
        if (json.Contains("\\"url\\": \\"" + RegistryUrl + "\\"") || json.Contains("\\"url\\":\\"" + RegistryUrl + "\\""))
            return "既に同じ URL の設定があるのでそのままにしました(scopes は手で確認してください)";

        var scopes = new StringBuilder();
        for (var i = 0; i < Scopes.Length; i++) scopes.Append(i > 0 ? ", " : "").Append('"').Append(Scopes[i]).Append('"');
        var entry = "{\\n      \\"name\\": \\"" + RegistryName + "\\",\\n      \\"url\\": \\"" + RegistryUrl + "\\",\\n      \\"scopes\\": [" + scopes + "]\\n    }";

        var key = json.IndexOf("\\"scopedRegistries\\"", StringComparison.Ordinal);
        string patched;
        if (key < 0)
        {
            var brace = json.IndexOf('{');
            patched = json.Substring(0, brace + 1) + "\\n  \\"scopedRegistries\\": [\\n    " + entry + "\\n  ]," + json.Substring(brace + 1);
        }
        else
        {
            var open = json.IndexOf('[', key);
            var empty = IsEmptyArray(json, open);
            patched = json.Substring(0, open + 1) + "\\n    " + entry + (empty ? "\\n  " : ",") + json.Substring(open + 1);
        }
        File.WriteAllText(path, patched, new UTF8Encoding(false));
        return "scopedRegistries に追加しました";
    }

    static bool IsEmptyArray(string json, int open)
    {
        for (var i = open + 1; i < json.Length; i++)
        {
            if (char.IsWhiteSpace(json[i])) continue;
            return json[i] == ']';
        }
        return true;
    }
}
`;
}

function tarHeader(path: string, size: number, type: "0" | "5"): Buffer {
  if (path.length > 100) throw new Error(`tar path too long: ${path}`);
  const h = Buffer.alloc(512);
  h.write(path, 0, "utf8");
  h.write(`${(type === "5" ? 0o755 : 0o644).toString(8).padStart(7, "0")}\0`, 100);
  h.write("0000000\0", 108);
  h.write("0000000\0", 116);
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  h.write("00000000000\0", 136); // mtime 固定
  h.fill(0x20, 148, 156);
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return h;
}

function tarFile(path: string, body: Buffer): Buffer[] {
  const pad = (512 - (body.length % 512)) % 512;
  return [tarHeader(path, body.length, "0"), body, Buffer.alloc(pad)];
}

/** 設定用の .unitypackage(gzip された tar)をメモリ上に作る。同じ入力なら同じバイト列になる */
export function buildSetupPackage(input: SetupPackageInput): Buffer {
  const entries: { guid: string; pathname: string; asset?: Buffer; meta: string }[] = [];
  const folderGuid = md5("Assets/VrUpmSetup");
  const editorGuid = md5("Assets/VrUpmSetup/Editor");
  const scriptGuid = md5("Assets/VrUpmSetup/Editor/VrUpmSetup.cs");
  entries.push({ guid: folderGuid, pathname: "Assets/VrUpmSetup", meta: FOLDER_META(folderGuid) });
  entries.push({ guid: editorGuid, pathname: "Assets/VrUpmSetup/Editor", meta: FOLDER_META(editorGuid) });
  entries.push({
    guid: scriptGuid,
    pathname: "Assets/VrUpmSetup/Editor/VrUpmSetup.cs",
    asset: Buffer.from(setupScript(input), "utf8"),
    meta: SCRIPT_META(scriptGuid),
  });
  entries.sort((a, b) => (a.guid < b.guid ? -1 : 1));
  const chunks: Buffer[] = [];
  for (const e of entries) {
    chunks.push(tarHeader(`${e.guid}/`, 0, "5"));
    if (e.asset) chunks.push(...tarFile(`${e.guid}/asset`, e.asset));
    chunks.push(...tarFile(`${e.guid}/asset.meta`, Buffer.from(e.meta, "utf8")));
    chunks.push(...tarFile(`${e.guid}/pathname`, Buffer.from(e.pathname, "utf8")));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}
