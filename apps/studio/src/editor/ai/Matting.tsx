import { useState } from "react";
import type { AiQuota } from "../../account/api";
import type { MattingMode } from "./client";
import type { AiContext } from "./context";
import EditPanel from "./Edit";

const MODES: Array<{ id: MattingMode; label: string }> = [
  { id: "general", label: "通用" },
  { id: "hair", label: "人物发丝" },
  { id: "glow", label: "光效 / 半透明" },
];

export default function Matting({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  const [mode, setMode] = useState<MattingMode>("general");
  const maskOnly = quota.features?.matting === true;
  return (
    <EditPanel
      task="matting"
      quota={quota}
      userId={userId}
      ctx={ctx}
      lead={maskOnly ? "仅调整透明度，保留原尺寸和解码后的 8 位 sRGB 颜色。支持单帧 PNG、JPEG、WebP，最大 8 MB。" : "分离主体与背景，输出透明 PNG。"}
      startLabel="开始抠图"
      params={{ task: "matting", mode }}
      notice={maskOnly ? "请检查发丝和半透明边缘。透明区域仍保留颜色，请勿用来遮挡敏感内容。" : "当前服务使用第三方重绘抠图，可能改变细节。纯色背景也可使用本地工具箱。"}
      options={
        <div className="fld">
          <span className="fld-label">方式</span>
          <div className="segmented" role="group" aria-label="方式">
            {MODES.map((item) => <button key={item.id} className={mode === item.id ? "on" : ""} onClick={() => setMode(item.id)}>{item.label}</button>)}
          </div>
        </div>
      }
    />
  );
}
