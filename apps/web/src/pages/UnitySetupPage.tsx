import { type DeviceToken } from "@vr-upm/shared";
import { useEffect, useState } from "react";
import { api } from "../api.js";
import { formatDateTime } from "../format.js";
import { useLoad } from "../hooks.js";
import { deriveScopes, manifestSnippet, parseScopes, upmconfigSnippet } from "../unitySetup.js";

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => setDone(true));
      }}
    >
      {done ? "コピーしました" : "コピー"}
    </button>
  );
}

function download(blob: Blob, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** 発行直後だけ出す。トークン本体はここで画面を閉じたら二度と見られない */
function IssuedToken({ token, secret, url, scopes, canDownload, onClose }: { token: DeviceToken; secret: string; url: string; scopes: string[]; canDownload: boolean; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="issued" aria-label="発行したトークン">
      <h3>「{token.name}」のトークンを発行しました</h3>
      <p className="error">この画面を閉じるとトークンは二度と表示できません。今ダウンロードするか、コピーしてください(なくした場合は削除して発行し直します)。</p>
      <p>
        <strong>いちばん簡単:</strong> 下のファイルをダウンロードして、設定したい Unity プロジェクトを開いた状態で、ファイルをダブルクリック(または Assets &gt; Import Package &gt; Custom Package)して Import してください。Package Manager の設定とトークンが自動で入ります。
      </p>
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!canDownload}
          onClick={() => {
            setError(null);
            api.setupPackage({ token: secret, scopes, registryUrl: url }).then(
              (blob) => download(blob, "vr-upm-setup.unitypackage"),
              (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
            );
          }}
        >
          設定パッケージ (.unitypackage) をダウンロード
        </button>
        {error && <span className="error">{error}</span>}
      </div>
      <p>手で設定する場合は、トークンを次の内容で <code>~/.upmconfig.toml</code> に書きます。</p>
      <pre className="log">{upmconfigSnippet(url, secret)}</pre>
      <Copy text={upmconfigSnippet(url, secret)} />
      <div className="actions">
        <button type="button" onClick={onClose}>
          閉じる
        </button>
      </div>
    </section>
  );
}

export function UnitySetupPage() {
  const registry = useLoad(() => api.registry(), []).state;
  const tokens = useLoad(() => api.tokens(), []);
  const packages = useLoad(() => api.packages(), []).state;
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ token: DeviceToken; secret: string } | null>(null);
  const [scopesInput, setScopesInput] = useState("");
  const [urlInput, setUrlInput] = useState("");

  const derived = packages.status === "ready" ? deriveScopes(packages.data.packages.map((p) => p.name)) : [];
  useEffect(() => {
    if (scopesInput === "" && derived.length > 0) setScopesInput(derived.join(", "));
  }, [derived.join(","), scopesInput]);

  const info = registry.status === "ready" ? registry.data : null;
  // URL はサーバーの REGISTRY_PUBLIC_URL が正。未設定のときだけ手入力(ダミーの URL は出さない)
  const realUrl = (info?.publicUrl ?? urlInput.trim()).replace(/\/+$/, "");
  const url = realUrl || "<レジストリの URL>";
  const scopes = parseScopes(scopesInput);
  const ready = realUrl !== "" && scopes.length > 0;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      tokens.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1>Unity 接続</h1>
      <p>Unity の Package Manager からこのサーバーのパッケージを入れられるようにします。端末(PC)ごとにトークンを発行し、なくしたり漏れたりした端末のぶんだけ無効化できます。</p>

      <h2>1. 接続情報</h2>
      {info && !info.publicUrl && (
        <p>
          外部 URL が未設定です(サーバーの <code>REGISTRY_PUBLIC_URL</code>)。Unity から見える URL を入力してください:{" "}
          <input value={urlInput} onChange={(e) => setUrlInput(e.target.value)} placeholder="https://upm.example.com" size={32} />
        </p>
      )}
      <dl className="meta">
        <dt>レジストリ URL</dt>
        <dd>
          <code>{url}</code>
        </dd>
        <dt>scope</dt>
        <dd>
          <input value={scopesInput} onChange={(e) => setScopesInput(e.target.value)} placeholder="com.haoling" size={32} />{" "}
          <span className="hint">
            登録済みの Package 全部の scope が自動で入ります(パッケージ名の先頭 2 区切り。例: com.haoling.shop.item → com.haoling)。新しい接頭辞のパッケージを足したら、設定パッケージを取り込み直してください。
            scope は「この接頭辞の名前はこのレジストリで探す」という意味で、パッケージが自動でインストールされることはありません。
            <code>com</code> のように広すぎる scope にすると、Unity 標準の <code>com.unity.*</code> までこのレジストリで探して見つからなくなるので避けてください。
          </span>
        </dd>
      </dl>

      <h2>2. 端末トークン</h2>
      {info && !info.tokensEnabled && (
        <p className="error">
          端末トークンは未設定です。サーバーに <code>REGISTRY_URL</code> と <code>REGISTRY_HTPASSWD_PATH</code>(Verdaccio と共有する htpasswd ファイル)を設定してください。
        </p>
      )}
      {issued && (
        <IssuedToken token={issued.token} secret={issued.secret} url={url} scopes={scopes} canDownload={ready} onClose={() => setIssued(null)} />
      )}
      <form
        className="upload-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const res = await api.createToken(name.trim());
            setIssued({ token: res.token, secret: res.secret });
            setName("");
          });
        }}
      >
        <label>
          端末の名前 <input value={name} onChange={(e) => setName(e.target.value)} placeholder="自宅PC" maxLength={100} />
        </label>
        <button type="submit" className="primary" disabled={busy || name.trim() === "" || info?.tokensEnabled === false}>
          トークンを発行
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {tokens.state.status === "ready" &&
        (tokens.state.data.tokens.length === 0 ? (
          <p>まだトークンはありません。</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>端末</th>
                <th>状態</th>
                <th>発行日時</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {tokens.state.data.tokens.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>
                    <span className={`status ${t.status === "active" ? "ready" : "failed"}`}>{t.status === "active" ? "有効" : "無効"}</span>
                    {t.revokedAt && <span className="hint"> {formatDateTime(t.revokedAt)}</span>}
                  </td>
                  <td>{formatDateTime(t.createdAt)}</td>
                  <td className="actions">
                    {t.status === "active" ? (
                      <button type="button" disabled={busy} onClick={() => void run(() => api.revokeToken(t.id))}>
                        無効化
                      </button>
                    ) : (
                      <button type="button" disabled={busy} onClick={() => void run(() => api.restoreToken(t.id))}>
                        有効に戻す
                      </button>
                    )}
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`「${t.name}」のトークンを削除します。この端末はパッケージを取得できなくなります。`)) void run(() => api.deleteToken(t.id));
                      }}
                    >
                      削除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}

      <h2>3. Unity での設定のしかた</h2>
      <h3>かんたん: 設定パッケージを取り込む</h3>
      <ol>
        <li>上の「トークンを発行」を押し、出てきた「設定パッケージ (.unitypackage) をダウンロード」を押す。</li>
        <li>設定したい Unity プロジェクトを開いたまま、ダウンロードしたファイルをダブルクリックして Import する(または Assets &gt; Import Package &gt; Custom Package)。</li>
        <li>「VR UPM の設定」ダイアログが出れば完了。Package Manager の「My Registries」に自分のパッケージが並びます。セットアップ用のファイルは自動で消えます。</li>
      </ol>
      <p className="hint">
        パッケージにはトークンが入っているので、人に渡したり git に入れたりしないでください。別の端末や別のプロジェクトには、その端末のトークンを発行して同じ手順を行います(トークンは <code>~/.upmconfig.toml</code> に端末ごとに保存されるので、同じ端末の 2 つ目以降のプロジェクトは設定パッケージを取り込み直すだけで OK)。
      </p>

      <h3>手動で設定する</h3>
      <p>
        ① <code>Packages/manifest.json</code> に追記(git に入れてよい。トークンは入れない):
      </p>
      <pre className="log">{manifestSnippet(url, scopes)}</pre>
      <Copy text={manifestSnippet(url, scopes)} />
      <p>
        ② 端末のホームフォルダの <code>.upmconfig.toml</code>(Windows: <code>%USERPROFILE%\.upmconfig.toml</code>、macOS / Linux: <code>~/.upmconfig.toml</code>)に、発行したトークンで追記:
      </p>
      <pre className="log">{upmconfigSnippet(url, "<発行したトークン>")}</pre>
      <p>
        ③ <code>alwaysAuth = true</code> が必須です(読み取りも認証が必要なため)。Unity を開き直し、Package Manager の「My Registries」を確認します。
      </p>

      <h3>うまくいかないとき</h3>
      <ul>
        <li>Package Manager に出ない: Unity を再起動。<code>alwaysAuth = true</code> と URL の末尾スラッシュ違いも確認。</li>
        <li>401 / 403 エラー: トークンが無効化・削除されているか、トークンの貼り間違い。新しく発行し直す。</li>
        <li>端末をなくした・トークンが漏れた: 上の一覧でその端末だけ「無効化」または「削除」。ほかの端末はそのまま使えます。</li>
      </ul>
    </>
  );
}
