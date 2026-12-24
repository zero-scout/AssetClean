import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ChangeEvent, type Ref } from "react";
import { Button, Dialog } from "@ui";
import { StudioShell, type StudioPageProps } from "../shell/StudioShell";
import { Icon } from "../ui/Icon";
import SkinStudio from "./SkinStudio";
import { createSkinSample, type SkinSample } from "./skin-assets";
import { loadDroppedSkinFolder, loadSkinFolder, loadSkinFromUrl, type SkinOpenOptions, type SkinProject } from "./skin-project";
import "./skin-page.css";

type ImportChoice = { paths: string[]; reason?: string; finish: (value?: string) => void };
type Open = (read: (options: SkinOpenOptions) => Promise<SkinProject>) => void;

export function SkinStudioPage({ initialProject, canLeaveRef, ...page }: StudioPageProps & {
  initialProject?: SkinProject;
  canLeaveRef?: Ref<() => Promise<boolean>>;
}) {
  const [project, setProject] = useState(initialProject);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [choice, setChoice] = useState<ImportChoice>();
  const request = useRef<AbortController | null>(null);
  const canReplace = useRef<() => Promise<boolean>>(null);
  const revision = useRef(0);
  const [params] = useState(() => new URLSearchParams(window.location.search));

  useImperativeHandle(canLeaveRef, () => () => canReplace.current?.() ?? Promise.resolve(true), []);
  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setChoice(undefined);
    setBusy(false);
  }, []);

  const open = useCallback(async (read: (options: SkinOpenOptions) => Promise<SkinProject>) => {
    if (request.current) return;
    const controller = request.current = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError("");

    function choose(paths: string[], reason?: string) {
      signal.throwIfAborted();
      return new Promise<string | undefined>(resolve => {
        const stop = () => resolve(undefined);
        signal.addEventListener("abort", stop, { once: true });
        setChoice({ paths, reason, finish(value) {
          signal.removeEventListener("abort", stop);
          setChoice(undefined);
          resolve(value);
        } });
      });
    }
    try {
      const next = await read({
        signal,
        chooseTemplate: paths => choose(paths),
        confirmImages: async reason => !!await choose([], reason),
      });
      signal.throwIfAborted();
      // 解包、校验成功后再确认替换。即使读入失败，也保留原工作区和未保存改动。
      if (canReplace.current && !await canReplace.current()) return;
      signal.throwIfAborted();
      revision.current++;
      setProject(next);
      setPicker(false);
    } catch (cause) {
      if (!signal.aborted && !(cause instanceof Error && cause.name === "AbortError")) {
        if (cause instanceof DOMException && ["NotReadableError", "NotFoundError", "NotAllowedError"].includes(cause.name)) {
          setError("文件暂时无法读取，请确认下载已完成、文件仍在原位置且有读取权限，再重新选择。");
        } else {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const fixture = import.meta.env.DEV && params.get("skin");
    const sample = params.get("sample");
    if (!initialProject) {
      if (fixture) void open(({ signal }) => loadSkinFromUrl(fixture, signal));
      else if (sample === "lobby" || sample === "shop") void open(({ signal }) => createSkinSample(sample, signal));
    }
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [initialProject, open, params]);

  const start = <SkinStart {...{ open, busy, cancel, error }} compact={!!project} images={params.get("mode") === "images"} />;
  return (
    <>
      {project ? (
        <SkinStudio key={revision.current} page={page} project={project} onClose={page.onBack} canLeaveRef={canReplace}
          onOpen={drop => {
            setError("");
            setPicker(true);
            if (drop) void open(options => loadDroppedSkinFolder(drop, options));
          }} />
      ) : (
        <StudioShell {...page} studio="skin">{start}</StudioShell>
      )}
      {picker && <Dialog size="wide" title="打开另一个换皮工程" onClose={() => { cancel(); setPicker(false); }}>
        {start}
      </Dialog>}
      {choice && <Dialog title={choice.reason ? "用普通贴图模式打开？" : "请选择一个模板"} onClose={() => choice.finish()}
        footer={<>
          <Button data-dialog-initial="" onClick={() => choice.finish()}>取消</Button>
          {choice.reason && <Button variant="primary" onClick={() => choice.finish("images")}>打开普通贴图</Button>}
        </>}>
        {choice.reason ? <p className="ui-confirm-message">{choice.reason}</p> : (
          <div className="skin-template-list">
            {choice.paths.map(path => <Button key={path} onClick={() => choice.finish(path)}>{path}</Button>)}
          </div>
        )}
      </Dialog>}
    </>
  );
}

function SkinStart({ open, busy, cancel, error, compact, images }: {
  open: Open; busy: boolean; cancel: () => void; error: string; compact: boolean; images: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const folder = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { folder.current?.setAttribute("webkitdirectory", ""); }, []);

  function select(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length) open(options => loadSkinFolder(files, options));
  }

  function sample(id: SkinSample, title: string) {
    const art = id === "lobby" ? "lobby" : "market";
    return (
      <button type="button" className="skin-sample" data-sample={id} disabled={busy}
        onClick={() => open(({ signal }) => createSkinSample(id, signal))}>
        <span><img src={import.meta.env.BASE_URL + "starport/voyage/" + art + "-sunny.webp"} alt="" /></span>
        <strong>{title}<Icon name="arrowRight" size={17} /></strong>
      </button>
    );
  }

  return (
    <section className={`skin-start${compact ? " compact" : ""}${images ? " images-first" : ""}`} aria-busy={busy}
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = busy ? "none" : "copy"; setDragging(!busy); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const transfer = event.dataTransfer;
        open(options => loadDroppedSkinFolder(transfer, options));
      }}>
      {!compact && <div className="skin-intro">
        <h2>{images ? "给贴图换个风格" : <>给游戏界面<span>换皮</span></>}</h2>
        <p>{images ? "导入一次原图，选风格生成新皮肤。可直接下载单张 PNG，也可按原路径打包导出。" :
          "先试一套预设，或选中原图让 AI 换肤。下载换皮工程包，下次拖回来接着改。"}</p>
      </div>}
      <section className="skin-samples">
        <h3>用星港示例体验</h3>
        <p>打开大厅或商城，切换晨曦与冰川两套贴图，无需安装 Cocos。</p>
        <div className="skin-sample-links">{sample("lobby", "星港大厅")}{sample("shop", "星港商城")}</div>
      </section>
      <section className={`skin-drop${dragging ? " over" : ""}`} data-testid="skin-folder-drop">
        <h3><Icon name="folder" size={21} />打开自己的素材</h3>
        <p>把换皮工程 ZIP、Cocos 导出的模板或图片拖到这里。支持 PNG、JPG 和 WebP。</p>
        <div className="skin-import-buttons">
          <Button variant="primary" disabled={busy} onClick={() => file.current?.click()}>选择图片或 ZIP</Button>
          <Button disabled={busy} onClick={() => folder.current?.click()}>选择文件夹</Button>
        </div>
        <input ref={folder} type="file" multiple hidden aria-label="选择换皮文件夹" onChange={select} />
        <input ref={file} type="file" multiple hidden aria-label="选择图片或 ZIP" accept=".zip,.png,.jpg,.jpeg,.webp" onChange={select} />
        <details>
          <summary>已有 Cocos 工程，如何导出？</summary>
          <p>在 Creator 3.x 插件中选择含 Sprite 的 Prefab，导出换皮 PSD，把包含 template.json 和 images 的目录或 ZIP 拖入。没有 Prefab 时可以直接选贴图目录，工坊会保留路径，无法推断界面布局。</p>
          <a href="/learn/l13-web-reskin" target="_blank" rel="noreferrer">查看插件导出步骤</a>
          <p>纯代码界面可在 Creator 3.x 的浏览器开发预览中手动采集当前帧。快照只支持预览和导出普通素材，无法原位写回。</p>
          <a href="/downloads/assetclean-cocos-snapshot.zip" download>下载 Creator 快照采集工具</a>
        </details>
      </section>
      <div className="skin-feedback">
        {error && <p className="skin-import-error" role="alert">{error}</p>}
        {busy ? <div role="status"><span className="ui-spinner" />正在读取…<Button onClick={cancel}>取消读取</Button></div>
          : <div><Icon name="shield" size={15} />预设和手动换图在本机完成。AI 换肤确认点数后才上传所选图。</div>}
      </div>
    </section>
  );
}
