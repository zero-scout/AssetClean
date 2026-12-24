import type { AiQuota } from "../../account/api";
import type { AiContext } from "./context";
import EditPanel from "./Edit";

/** AI 高清放大：放大 2 倍，替换进节点时显示尺寸不变。只在服务端开通了放大时才会出现（见 aigc.tsx）。 */
export default function Upscale({ quota, userId, ctx }: { quota: AiQuota; userId: number; ctx: AiContext }) {
  return (
    <EditPanel
      task="upscale"
      quota={quota}
      userId={userId}
      ctx={ctx}
      lead="把低分辨率的素材放大 2 倍，边缘更清楚。替换进画布后，节点的显示尺寸不变。"
      startLabel="开始放大"
      params={{ task: "upscale", scale: 2 }}
      options={<p className="aig-info">放大倍数：2×</p>}
    />
  );
}
