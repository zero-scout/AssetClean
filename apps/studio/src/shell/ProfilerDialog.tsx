import { syncProjectScenes, type StudioAsset, type StudioProject, type UiNode } from "../model";
import { Icon } from "../ui/Icon";
import { Dialog } from "./Dialog";

export type ProfilerIssue = {
  severity: "warn" | "info";
  title: string;
  detail: string;
  nodeId?: string;
};

export type ProjectAnalysis = {
  nodeCount: number;
  visibleNodeCount: number;
  maxDepth: number;
  imageNodeCount: number;
  textNodeCount: number;
  assetCount: number;
  unusedAssets: StudioAsset[];
  estimatedVramBytes: number;
  estimatedDrawCalls: number;
  issues: ProfilerIssue[];
};

function formatVram(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function analyzeProject(project: StudioProject): ProjectAnalysis {
  let nodeCount = 0;
  let visibleNodeCount = 0;
  let maxDepth = 0;
  let imageNodeCount = 0;
  let textNodeCount = 0;
  let estimatedDrawCalls = 0;
  let lastBatchKey: string | null = null;
  let deepestNode: { id: string; name: string; depth: number } | undefined;

  const assetById = new Map(project.assets.map((asset) => [asset.id, asset]));
  const usedAssetIds = new Set<string>();
  const issues: ProfilerIssue[] = [];

  // 记录跨所有场景引用过的资源，防止清理未用资源时误删其他场景用到的图片
  const collectRefs = (node: UiNode) => {
    if (node.assetId) usedAssetIds.add(node.assetId);
    if (node.textStyle?.fontAssetId) usedAssetIds.add(node.textStyle.fontAssetId);
    if (node.buttonStates?.pressedAssetId) usedAssetIds.add(node.buttonStates.pressedAssetId);
    if (node.buttonStates?.hoverAssetId) usedAssetIds.add(node.buttonStates.hoverAssetId);
    if (node.buttonStates?.disabledAssetId) usedAssetIds.add(node.buttonStates.disabledAssetId);
    for (const child of node.children) collectRefs(child);
  };
  for (const scene of syncProjectScenes(project).scenes) collectRefs(scene.root);
  for (const comp of project.components ?? []) collectRefs(comp.root);

  const walk = (node: UiNode, depth: number, parentVisible: boolean) => {
    const visible = parentVisible && node.visible;
    if (depth > 0) {
      nodeCount += 1;
      if (visible) visibleNodeCount += 1;
      if (depth > maxDepth) {
        maxDepth = depth;
        deepestNode = { id: node.id, name: node.name, depth };
      }
      if (node.kind === "image" || node.kind === "button") imageNodeCount += 1;
      if (node.kind === "text" || (node.kind === "button" && node.text)) textNodeCount += 1;

      if (visible) {
        let batchKey: string | null = null;
        if ((node.kind === "image" || node.kind === "button") && node.assetId) {
          batchKey = `img:${node.assetId}`;
        } else if (node.kind === "text") {
          batchKey = node.textStyle?.fontAssetId ? `fnt:${node.textStyle.fontAssetId}` : `txt:${node.textStyle?.color ?? "#fff"}`;
        } else if (node.kind === "button" && !node.assetId && node.children.length === 0) {
          batchKey = "btn:placeholder";
        }
        if (batchKey && batchKey !== lastBatchKey) {
          estimatedDrawCalls += 1;
          lastBatchKey = batchKey;
        }
        if (node.kind === "button" && node.assetId && node.text) {
          const textKey = `txt:${node.textStyle?.color ?? "#fff"}`;
          if (textKey !== lastBatchKey) {
            estimatedDrawCalls += 1;
            lastBatchKey = textKey;
          }
        }
      }

      if ((node.kind === "image" || node.kind === "button") && node.assetId) {
        const asset = assetById.get(node.assetId);
        if (asset && !asset.slice && node.frame.width >= 300 && node.frame.height >= 120) {
          issues.push({
            severity: "info",
            title: `较大图片未使用九宫格：${node.name}`,
            detail: `显示尺寸 ${Math.round(node.frame.width)}×${Math.round(node.frame.height)}，若是圆角面板或边框建议配置九宫格以减包体`,
            nodeId: node.id,
          });
        }
      }
    }
    for (const child of node.children) walk(child, depth + 1, visible);
  };

  walk(project.root, 0, project.root.visible);

  let estimatedVramBytes = 0;
  for (const asset of project.assets) {
    if ((asset.kind ?? "image") === "image" || asset.kind === "bitmap-font") {
      const w = asset.width ?? 0;
      const h = asset.height ?? 0;
      estimatedVramBytes += w * h * 4;
      if (w > 1024 || h > 1024) {
        issues.push({
          severity: "warn",
          title: `超大贴图：${asset.fileName}`,
          detail: `分辨率 ${w}×${h}（显存约 ${formatVram(w * h * 4)}），建议裁切或压缩至 1024 以内`,
        });
      }
    }
  }

  const unusedAssets = project.assets.filter((asset) => !usedAssetIds.has(asset.id));
  if (unusedAssets.length > 0) {
    issues.push({
      severity: "info",
      title: `存在 ${unusedAssets.length} 个未被画布引用的资源`,
      detail: `可一键清理以减小导出包体积（例如：${unusedAssets.slice(0, 3).map((a) => a.fileName).join("、")}${unusedAssets.length > 3 ? "…" : ""}）`,
    });
  }

  if (maxDepth > 8 && deepestNode) {
    issues.push({
      severity: "warn",
      title: `节点嵌套层级过深（最深 ${maxDepth} 层）`,
      detail: `最深节点「${deepestNode.name}」可能导致布局排版与合批开销增大，建议拆平或合并静态层`,
      nodeId: deepestNode.id,
    });
  }

  return {
    nodeCount,
    visibleNodeCount,
    maxDepth,
    imageNodeCount,
    textNodeCount,
    assetCount: project.assets.length,
    unusedAssets,
    estimatedVramBytes,
    estimatedDrawCalls,
    issues,
  };
}

export function ProfilerDialog({
  project,
  onSelectNode,
  onCleanUnused,
  onClose,
}: {
  project: StudioProject;
  onSelectNode: (id: string) => void;
  onCleanUnused: (assetIds: string[]) => void;
  onClose: () => void;
}) {
  const report = analyzeProject(project);
  return (
    <Dialog
      title="UI 性能分析器"
      icon="zap"
      onClose={onClose}
      width={640}
      footer={
        <>
          {report.unusedAssets.length > 0 && (
            <button
              className="btn btn-ghost"
              onClick={() => onCleanUnused(report.unusedAssets.map((a) => a.id))}
            >
              <Icon name="trash" size={14} />清理 {report.unusedAssets.length} 个未用资源
            </button>
          )}
          <button className="btn btn-primary" onClick={onClose}>完成</button>
        </>
      }
    >
      <div className="profiler-stats">
        <div className="profiler-stat">
          <span>节点数（可见 / 总计）</span>
          <b>{report.visibleNodeCount} / {report.nodeCount}</b>
          <small>最大层级深度 {report.maxDepth}</small>
        </div>
        <div className="profiler-stat">
          <span>预估 DrawCall</span>
          <b>{report.estimatedDrawCalls}</b>
          <small>图片 {report.imageNodeCount} · 文字 {report.textNodeCount}</small>
        </div>
        <div className="profiler-stat">
          <span>贴图资源数量</span>
          <b>{report.assetCount}</b>
          <small>未引用 {report.unusedAssets.length} 个</small>
        </div>
        <div className="profiler-stat">
          <span>预估显存占用</span>
          <b>{formatVram(report.estimatedVramBytes)}</b>
          <small>按 RGBA32 未压缩估算</small>
        </div>
      </div>

      <div className="profiler-head">
        <strong>优化建议与诊断（{report.issues.length}）</strong>
        <span className="muted">点击带定位图标的条目可直接在画布中选中节点</span>
      </div>
      {report.issues.length === 0 ? (
        <div className="profiler-empty">
          <Icon name="check" size={18} />
          <span>结构健康：暂未发现超大贴图、过深嵌套或未引用资源。</span>
        </div>
      ) : (
        <div className="profiler-list">
          {report.issues.map((issue, index) => (
            <button
              key={`${issue.title}-${index}`}
              type="button"
              className={`profiler-item ${issue.severity} ${issue.nodeId ? "clickable" : ""}`}
              disabled={!issue.nodeId}
              onClick={() => {
                if (!issue.nodeId) return;
                onSelectNode(issue.nodeId);
                onClose();
              }}
            >
              <span className="profiler-badge">
                <Icon name={issue.severity === "warn" ? "alert" : "info"} size={14} />
              </span>
              <span className="profiler-text">
                <strong>{issue.title}</strong>
                <span>{issue.detail}</span>
              </span>
              {issue.nodeId && <Icon name="cursor" size={14} />}
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}
