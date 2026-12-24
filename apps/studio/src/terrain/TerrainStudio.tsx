import { useAiQuota } from "../account/ai";
import { takeMedia } from "../media/transfer";
import { lazy, useEffect, useState } from "react";
import { useAccount } from "../account/api";
import { StudioShell } from "../shell/StudioShell";
import { draftKey } from "./project";
import { TerrainWorkspace, type TerrainPageProps } from "./TerrainWorkspace";

const AtlasDialog = lazy(() => import("../media/MediaDialog"));
const AiTexture = lazy(() => import("./AiTexture"));

export default function TerrainStudio(props: TerrainPageProps) {
  const { ready, user } = useAccount();
  const owner = user?.id ?? null;
  const quota = useAiQuota();
  const [job, setJob] = useState<{ owner: number; id: string }>();
  useEffect(() => {
    if (!owner) return;
    const id = takeMedia(owner, "tileset");
    if (id) setJob({ owner, id });
  }, [owner]);
  const atlasJob = job?.owner === owner ? job.id : undefined;
  const hasAtlas = !!atlasJob || quota?.mediaModels?.some(item => item.kind === "tileset");
  return (
    <StudioShell {...props} studio="terrain">
      {ready ? (
        <TerrainWorkspace key={draftKey(props.context?.localProjectId, owner)} {...props} owner={owner} generator={AiTexture}
          atlasJob={atlasJob} AtlasDialog={hasAtlas ? AtlasDialog : undefined} />
      ) : (
        <p role="status">正在确认草稿所属账号…</p>
      )}
    </StudioShell>
  );
}
