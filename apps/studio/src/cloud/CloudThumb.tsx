import { useEffect, useState } from "react";
import { Icon } from "../ui/Icon";
import { fetchCloudFile } from "./api";

/** 云端项目 / 历史版本的缩略图：按文件哈希从云端取，用完释放。 */
export function CloudThumb({ projectId, hash }: { projectId: string; hash: string | null }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    setUrl(undefined);
    if (!hash) return;
    let alive = true;
    let made: string | undefined;
    fetchCloudFile(projectId, hash, "image/png").then(
      (blob) => {
        if (!alive) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [projectId, hash]);
  return url ? <img src={url} alt="" draggable={false} /> : <Icon name="scene" size={22} />;
}
