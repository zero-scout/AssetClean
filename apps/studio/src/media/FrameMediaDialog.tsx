import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Dialog } from "@ui";
import { fetchAiJob, isSigningOut, peekUserId } from "../account/api";
import MediaDialog from "./MediaDialog";
import { mediaKind, readMediaFile } from "./transfer";

/** Opening a fresh frames page from a completed result is already an explicit
 * request to use that file. Existing work always keeps the manual confirmation. */
export default function FrameMediaDialog(props: ComponentProps<typeof MediaDialog> & {
  incoming?: number;
  kind: "sprite" | "video";
  onUse: (file: File) => Promise<void>;
}) {
  const { incoming, kind, initialJob } = props;
  const latest = useRef(props);
  latest.current = props;
  const [manual, setManual] = useState(false);
  const [applying, setApplying] = useState(false);
  useEffect(() => {
    if (!incoming || !initialJob || manual) return;
    const controller = new AbortController();
    const { signal } = controller;
    const valid = () => !signal.aborted && !isSigningOut() && incoming === peekUserId();
    const receive = async () => {
      if (!valid()) return;
      const { job } = await fetchAiJob(initialJob);
      if (!valid() || job.id !== initialJob || mediaKind(job) !== kind) throw Error("结果已失效");
      const file = await readMediaFile(job, incoming, signal);
      if (!valid()) return;
      setApplying(true);
      await latest.current.onUse(file);
      if (valid()) latest.current.onClose();
    };
    void receive().catch(() => { if (!signal.aborted) setManual(true); });
    return () => controller.abort();
  }, [incoming, initialJob, kind, manual]);
  if (!incoming || !initialJob || manual) return <MediaDialog {...props} />;
  return <Dialog title={kind === "video" ? "载入生成的视频" : "载入生成的雪碧图"} onClose={props.onClose}>
    <p role="status">{applying ? "正在读取文件信息…" : "正在获取已有结果，不会重复扣点。"}</p>
  </Dialog>;
}
