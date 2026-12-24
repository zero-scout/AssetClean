import { useEffect, useState, type FormEvent } from "react";
import { ApiError, createApiKey, listApiKeys, revokeApiKey, type ApiKeySummary } from "../account/api";
import { formatDate } from "../account/plans";
import { copyText } from "../shell/clipboard";
import { Dialog } from "../shell/Dialog";
import { Icon } from "../ui/Icon";

export function ApiKeysDialog({ onClose }: { onClose: () => void }) {
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();

  const reload = () => {
    setLoading(true);
    setError(undefined);
    listApiKeys()
      .then((res) => setKeys(res.keys))
      .catch((err) => setError(err instanceof ApiError ? err.message : "读取 API 密钥失败"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    reload();
  }, []);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setCopied(false);
    try {
      const res = await createApiKey(name.trim() || "CI 构建脚本");
      setCreatedSecret(res.secret);
      setName("");
      setKeys((prev) => [res.key, ...prev]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "创建密钥失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (item: ApiKeySummary) => {
    setRevoking(item.id);
    setError(undefined);
    try {
      await revokeApiKey(item.id);
      setKeys((prev) => prev.filter((k) => k.id !== item.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "吊销密钥失败");
    } finally {
      setRevoking(null);
    }
  };

  const copySecret = async () => {
    if (!createdSecret) return;
    setError(undefined);
    if (await copyText(createdSecret)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      setCopied(false);
      setError("复制失败，请手动选中下方密钥复制");
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8787";

  return (
    <Dialog
      title="开发者 API 密钥"
      icon="key"
      onClose={onClose}
      width={600}
      footer={<button className="btn btn-primary" onClick={onClose}>完成</button>}
    >
      <p className="plans-lead">
        使用 Bearer API 密钥调用 <code>/api/v1</code> 开放接口（查询账号额度、列出云端项目、读取 UIIR 与校验结构）。密钥与密码一样，请勿提交到 Git 仓库。
      </p>

      <form className="apikey-create" onSubmit={handleCreate}>
        <input
          type="text"
          maxLength={60}
          placeholder="密钥用途，例如：CI 构建脚本"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="密钥名称"
        />
        <button className="btn btn-primary" type="submit" disabled={busy}>
          <Icon name="plus" size={14} />{busy ? "创建中…" : "创建密钥"}
        </button>
      </form>

      {error && (
        <div className="tool-problem" role="alert">
          <Icon name="alert" size={14} />{error}
        </div>
      )}

      {createdSecret && (
        <div className="apikey-secret" role="status">
          <div className="apikey-secret-head">
            <strong><Icon name="check" size={14} />新密钥已生成（仅显示这一次，关闭后无法再查看）</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copySecret()}>
              <Icon name={copied ? "check" : "copy"} size={13} />{copied ? "已复制" : "复制密钥"}
            </button>
          </div>
          <code>{createdSecret}</code>
        </div>
      )}

      <div className="apikey-list-wrap">
        <div className="apikey-list-head">
          <span>有效密钥（{keys.length} / 10）</span>
        </div>
        {loading ? (
          <p className="muted">正在读取…</p>
        ) : keys.length === 0 ? (
          <p className="muted">还没有创建过 API 密钥。</p>
        ) : (
          <div className="apikey-list">
            {keys.map((item) => (
              <div key={item.id} className="apikey-row">
                <div className="apikey-meta">
                  <strong>{item.name}</strong>
                  <span>
                    <code>{item.prefix}</code> · 创建于 {formatDate(item.createdAt)} ·{" "}
                    {item.lastUsedAt ? `最近使用 ${formatDate(item.lastUsedAt)}` : "尚未使用"}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm danger"
                  disabled={revoking === item.id}
                  onClick={() => void handleRevoke(item)}
                >
                  {revoking === item.id ? "吊销中…" : "吊销"}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <details className="apikey-examples">
        <summary>查看 HTTP 调用示例</summary>
        <pre className="setup-code">
          <code>{`# 查询当前账号额度\ncurl -H "Authorization: Bearer <API_KEY>" ${origin}/api/v1/me\n\n# 列出云端项目\ncurl -H "Authorization: Bearer <API_KEY>" ${origin}/api/v1/projects\n\n# 校验 UIIR v2 JSON\ncurl -X POST -H "Authorization: Bearer <API_KEY>" -H "Content-Type: application/json" --data @uiir.json ${origin}/api/v1/uiir/validate`}</code>
        </pre>
      </details>
    </Dialog>
  );
}
