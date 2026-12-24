import { useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Rgba, SkinFrame } from "@cocos-ui-studio/psd-import";
import { Button, Dialog } from "@ui";
import { useAccount } from "../account/api";
import { LoginDialog } from "../account/LoginDialog";
import { STYLES, STYLE_DETAIL } from "../editor/ai/styles";
import { Icon } from "../ui/Icon";
import { SkinPng } from "./SkinPng";
import { Bitmap } from "./Bitmap";
import { skinAiOriginal } from "./skin-ai";
import type { Replacement } from "./skin-project";
import { useSkinAi } from "./useSkinAi";
import "./skin-ai.css";

type Props = {
  frame: SkinFrame;
  texture: Rgba;
  hidden: boolean;
  busy: boolean;
  changed: boolean;
  onHide: (hidden: boolean) => void;
  onClose: () => void;
  onApply: (item: Replacement) => void;
};

export function SkinAiDialog(props: Props) {
  const { user, ready } = useAccount();
  const [login, setLogin] = useState(false);
  if (user) return <SkinAiSession key={user.id} userId={user.id} {...props} />;
  if (login) return createPortal(<LoginDialog onClose={() => setLogin(false)} />, document.body);
  return (
    <Dialog title="AI 换肤" icon="sparkle" size="sm" onClose={props.onClose} footer={<>
      <Button onClick={props.onClose}>返回工坊</Button>
      <Button variant="primary" disabled={!ready} onClick={() => setLogin(true)}>登录</Button>
    </>}>
      {ready ? "登录后查看 AI 重绘权限和可用点数。手动替换图片无需使用 AI。" : "正在核对登录状态…"}
    </Dialog>
  );
}

function Picture({ image, label, viewport, peer }: {
  image: Rgba;
  label: string;
  viewport?: RefObject<HTMLDivElement | null>;
  peer?: RefObject<HTMLDivElement | null>;
}) {
  return <figure className="skin-ai-picture">
    <figcaption>{label}</figcaption>
    <div className="checker" ref={viewport} tabIndex={peer ? 0 : undefined} aria-label={label}
      onScroll={event => {
        const target = peer?.current;
        if (!target) return;
        const { scrollTop, scrollLeft } = event.currentTarget;
        if (target.scrollTop !== scrollTop) target.scrollTop = scrollTop;
        if (target.scrollLeft !== scrollLeft) target.scrollLeft = scrollLeft;
      }}>
      <Bitmap image={image} />
    </div>
  </figure>;
}

const styles = STYLES.slice(1);
function SkinAiSession({ userId, frame, texture, hidden, busy, changed, onHide, onClose, onApply }: Props & { userId: number }) {
  const [style, setStyle] = useState(styles[0]!);
  const [note, setNote] = useState("");
  const [fullSize, setFullSize] = useState(false);
  const before = useRef<HTMLDivElement>(null);
  const after = useRef<HTMLDivElement>(null);
  const original = useMemo(() => skinAiOriginal(frame, texture), [frame, texture]);
  const ai = useSkinAi(userId, original);
  const zoomed = !!ai.result && fullSize;
  const configuring = !ai.waiting && !ai.done;
  const close = () => configuring ? onClose() : onHide(true);

  if (hidden) return (
    <Button size="sm" variant="ai" data-testid="skin-ai-resume" disabled={busy} onClick={() => onHide(false)}
      title={frame.name} aria-live="polite">
      <Icon name="sparkle" size={15} />{ai.result ? "查看新皮肤" : ai.waiting ? "查看换肤进度" : "查看换肤任务"}
    </Button>
  );

  const footer = configuring ? (
    <>
      <span className="skin-ai-privacy">确认后，第三方 AI 仅接收所选原图、风格和补充要求。</span>
      <Button variant="ghost" onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={busy || !!ai.blocked} data-testid="skin-ai-generate" onClick={() => void ai.generate(style, note)}>
        <Icon name="sparkle" size={15} />确认生成{ai.price !== undefined && " · " + ai.price + " 点"}
      </Button>
    </>
  ) : ai.waiting ? (
    <>
      {ai.slow && <Button variant="ghost" onClick={onClose}>不再跟踪</Button>}
      <Button onClick={close}>收起窗口</Button>
      {ai.slow && <Button variant="primary" onClick={ai.extend}>继续查询</Button>}
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={onClose}>放弃结果</Button>
      {ai.canReadAgain ? <Button variant="primary" onClick={ai.retryRead}>重新读取结果</Button> :
        <Button onClick={() => { setFullSize(false); ai.reset(); }}>换个风格</Button>}
      {ai.result && <Button variant="primary" disabled={busy} data-testid="skin-ai-apply" onClick={() => {
        if (ai.result && ai.current()) onApply({ image: ai.result, fileName: "AI 换肤-" + style + ".png" });
      }}>{changed ? "覆盖当前修改" : "应用到贴图"}</Button>}
    </>
  );

  return (
    <Dialog title={ai.result ? "预览新皮肤" : "AI 换肤"} icon="sparkle" size="lg" onClose={close} footer={footer}>
      <div className="skin-ai" data-testid="skin-ai-dialog">
        <div className="skin-ai-file">
          <strong title={frame.url}>{frame.name}</strong>
          <span>{original.width} × {original.height}</span>
          {frame.nodes.length > 1 && <span className="skin-ai-shared">{frame.nodes.length} 个节点共用，应用后一起变化</span>}
          {ai.result && <SkinPng image={ai.result} name={frame.name} preview />}
          {ai.result && Math.max(original.width, original.height) > 240 &&
            <Button size="sm" aria-pressed={zoomed} onClick={() => setFullSize(!zoomed)}>
              {zoomed ? "适应窗口" : "原尺寸对比"}
            </Button>}
        </div>
        <div className={configuring ? "skin-ai-setup" : "skin-ai-compare"} data-full-size={zoomed}>
          <Picture label="原图" image={original} viewport={before} peer={zoomed ? after : undefined} />
          {configuring ? (
            <div className="skin-ai-options">
              <strong>选择风格</strong>
              <div role="group" aria-label="选择风格" className="skin-ai-styles">
                {styles.map(item => <Button key={item} variant={style === item ? "ai" : "secondary"}
                  data-dialog-initial={style === item ? "" : undefined} aria-pressed={style === item}
                  onClick={() => setStyle(item)}>{item}</Button>)}
              </div>
              <span className="skin-ai-detail">{STYLE_DETAIL[style]}</span>
              <label>补充要求（可选）
                <textarea rows={2} maxLength={300} value={note} placeholder="例如，保留图标形状，边缘加一圈金色描边"
                  onChange={event => setNote(event.target.value)} />
              </label>
            </div>
          ) : ai.result ? (
            <Picture label={style + " · 待应用"} image={ai.result} viewport={after} peer={zoomed ? before : undefined} />
          ) : (
            <div role="status" className="skin-ai-progress">
              {ai.waiting && !ai.slow && <span className="ui-spinner" />}
              <strong>{style}</strong>
              {ai.waiting ? ai.progress : "未能读取结果"}
            </div>
          )}
        </div>
        {ai.message && <div role="alert" className="skin-ai-error">{ai.message} 原图已保留。</div>}
        {configuring ? <>
          <div className="skin-ai-charge" role="status">
            {ai.price !== undefined && <strong>本次 1 张 · {ai.price} 点　可用 {ai.balance} 点</strong>}
            {!ai.blocked && <span>先预览，满意后再应用</span>}
            {ai.blocked && <span>{ai.blocked}</span>}
            {ai.blocked && !ai.checking && <Button size="sm" onClick={() => void ai.refresh()}>刷新额度</Button>}
          </div>
        </> : ai.result ? <>
          {changed && <div role="alert" className="skin-ai-error">生成期间这张贴图有新修改，应用将覆盖这些修改。</div>}
          <p role="status">{zoomed ? "滚动任意一张图可同步查看细节。" : "已恢复原图尺寸和透明度。"}可直接下载单张 PNG，或应用到贴图后打包导出。重新生成会单独计费。</p>
        </> : <p>{ai.waiting ? "可以先收起窗口，稍后在工坊查看这次任务。离开页面不会取消已提交的任务。" :
          "重新读取不会扣点。重新生成会单独计费。"}</p>}
      </div>
    </Dialog>
  );
}
