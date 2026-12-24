import { useMemo, useState } from "react";
import { createId, flattenNodes, type StudioProject, type UiNode } from "../../model";
import { applyNames, previewRename } from "../../tools/project-tools";
import { useBetaMode } from "../../account/plans";
import { Icon } from "../../ui/Icon";
import type { AiContext } from "./context";

type AuditItem = {
  id: string;
  nodeId: string;
  nodeName: string;
  issue: string;
};

function scanSceneHealth(project: StudioProject): {
  renameCount: number;
  items: AuditItem[];
} {
  const renames = previewRename(project.root, ["semantic", "button", "panel", "ref"]);
  const assetIds = new Set(project.assets.map((a) => a.id));
  const nodes = flattenNodes(project.root).filter((n) => n.id !== project.root.id);
  const items: AuditItem[] = [];

  for (const r of renames) {
    items.push({
      id: `ren-${r.id}`,
      nodeId: r.id,
      nodeName: r.from,
      issue: `建议重命名为 ${r.to}`,
    });
  }
  for (const n of nodes) {
    if (!n.visible) {
      items.push({
        id: `hid-${n.id}`,
        nodeId: n.id,
        nodeName: n.name,
        issue: "当前已隐藏（默认不导出，需保留请加 keep_ 前缀）",
      });
    }
    if ((n.kind === "image" || n.kind === "button") && n.assetId && !assetIds.has(n.assetId)) {
      items.push({
        id: `miss-${n.id}`,
        nodeId: n.id,
        nodeName: n.name,
        issue: "引用的图片资源缺失，导出前请补图",
      });
    }
  }
  return { renameCount: renames.length, items };
}

function buildShopSkeleton(canvasW: number, canvasH: number): UiNode {
  const pw = Math.min(760, Math.max(460, Math.round(canvasW * 0.62)));
  const ph = Math.min(440, Math.max(300, Math.round(canvasH * 0.64)));
  const px = Math.round((canvasW - pw) * 0.5);
  const py = Math.round((canvasH - ph) * 0.5);
  const colGap = 20;
  const padX = 28;
  const cardW = Math.round((pw - padX * 2 - colGap * 2) / 3);
  const cardH = ph - 116;

  const cards: UiNode[] = [
    { name: "体力补给包", price: "60 钻石" },
    { name: "英雄招募令", price: "300 钻石" },
    { name: "限定皮肤箱", price: "980 钻石" },
  ].map((item, idx) => {
    const cx = px + padX + idx * (cardW + colGap);
    const cy = py + 84;
    return {
      id: createId("node"),
      name: `slot_goods_${idx + 1}`,
      kind: "container",
      frame: { x: cx, y: cy, width: cardW, height: cardH },
      visible: true,
      opacity: 1,
      source: "manual",
      children: [
        {
          id: createId("node"),
          name: `txt_goods_name_${idx + 1}`,
          kind: "text",
          frame: { x: cx + 12, y: cy + 16, width: cardW - 24, height: 30 },
          visible: true,
          opacity: 1,
          source: "manual",
          text: item.name,
          textStyle: { fontSize: 18, color: "#F8FAFC", bold: true, horizontalAlign: "center" },
          children: [],
        },
        {
          id: createId("node"),
          name: `txt_goods_price_${idx + 1}`,
          kind: "text",
          frame: { x: cx + 12, y: cy + cardH - 102, width: cardW - 24, height: 26 },
          visible: true,
          opacity: 1,
          source: "manual",
          text: item.price,
          textStyle: { fontSize: 16, color: "#FBBF24", bold: true, horizontalAlign: "center" },
          children: [],
        },
        {
          id: createId("node"),
          name: `btn_buy_${idx + 1}`,
          kind: "button",
          frame: { x: cx + 18, y: cy + cardH - 60, width: cardW - 36, height: 42 },
          visible: true,
          opacity: 1,
          source: "manual",
          text: "购买",
          textStyle: { fontSize: 16, color: "#FFFFFF", bold: true, horizontalAlign: "center" },
          children: [],
        },
      ],
    };
  });

  return {
    id: createId("node"),
    name: "panel_shop",
    kind: "container",
    frame: { x: px, y: py, width: pw, height: ph },
    visible: true,
    opacity: 1,
    source: "manual",
    children: [
      {
        id: createId("node"),
        name: "txt_shop_title",
        kind: "text",
        frame: { x: px + 28, y: py + 22, width: 240, height: 38 },
        visible: true,
        opacity: 1,
        source: "manual",
        text: "限时商城",
        textStyle: { fontSize: 26, color: "#FFFFFF", bold: true, horizontalAlign: "left" },
        children: [],
      },
      {
        id: createId("node"),
        name: "btn_shop_close",
        kind: "button",
        frame: { x: px + pw - 60, y: py + 20, width: 38, height: 38 },
        visible: true,
        opacity: 1,
        source: "manual",
        text: "×",
        textStyle: { fontSize: 22, color: "#E2E8F0", bold: true, horizontalAlign: "center" },
        children: [],
      },
      ...cards,
    ],
  };
}

function buildCombatHudSkeleton(canvasW: number, canvasH: number): UiNode {
  const pad = 28;
  const skillSize = 72;
  const skillGap = 14;
  const skillsX = Math.max(pad, canvasW - pad - (skillSize * 3 + skillGap * 2));
  const skillsY = Math.max(pad, canvasH - pad - skillSize);

  return {
    id: createId("node"),
    name: "hud_combat",
    kind: "container",
    frame: { x: 0, y: 0, width: canvasW, height: canvasH },
    visible: true,
    opacity: 1,
    source: "manual",
    children: [
      {
        id: createId("node"),
        name: "hud_status_top",
        kind: "container",
        frame: { x: pad, y: pad, width: 280, height: 74 },
        visible: true,
        opacity: 1,
        source: "manual",
        children: [
          {
            id: createId("node"),
            name: "txt_hp_value",
            kind: "text",
            frame: { x: pad + 10, y: pad + 8, width: 240, height: 26 },
            visible: true,
            opacity: 1,
            source: "manual",
            text: "HP  1280 / 1280",
            textStyle: { fontSize: 16, color: "#4ADE80", bold: true, horizontalAlign: "left" },
            children: [],
          },
          {
            id: createId("node"),
            name: "txt_mp_value",
            kind: "text",
            frame: { x: pad + 10, y: pad + 38, width: 240, height: 24 },
            visible: true,
            opacity: 1,
            source: "manual",
            text: "MP   360 / 400",
            textStyle: { fontSize: 14, color: "#60A5FA", bold: false, horizontalAlign: "left" },
            children: [],
          },
        ],
      },
      {
        id: createId("node"),
        name: "txt_danger_warning",
        kind: "text",
        frame: { x: Math.round((canvasW - 280) * 0.5), y: pad + 8, width: 280, height: 34 },
        visible: true,
        opacity: 1,
        source: "manual",
        text: "⚠ BOSS 即将释放全屏大招",
        textStyle: { fontSize: 18, color: "#F87171", bold: true, horizontalAlign: "center" },
        children: [],
      },
      {
        id: createId("node"),
        name: "hud_skills_bar",
        kind: "container",
        frame: { x: skillsX, y: skillsY, width: skillSize * 3 + skillGap * 2, height: skillSize },
        visible: true,
        opacity: 1,
        source: "manual",
        children: ["技能 1", "技能 2", "终极技"].map((label, idx) => ({
          id: createId("node"),
          name: `btn_skill_${idx + 1}`,
          kind: "button" as const,
          frame: {
            x: skillsX + idx * (skillSize + skillGap),
            y: skillsY,
            width: skillSize,
            height: skillSize,
          },
          visible: true,
          opacity: 1,
          source: "manual" as const,
          text: label,
          textStyle: { fontSize: 14, color: "#FFFFFF", bold: true, horizontalAlign: "center" as const },
          children: [],
        })),
      },
    ],
  };
}

export function CanvasQuickActions({ ctx }: { ctx: AiContext }) {
  const betaMode = useBetaMode();
  const [showAudit, setShowAudit] = useState(false);
  const health = useMemo(() => scanSceneHealth(ctx.project), [ctx.project]);

  const runFixNames = () => {
    const changes = previewRename(ctx.project.root, ["semantic", "button", "panel", "ref"]);
    if (changes.length === 0) {
      ctx.notify({ tone: "info", message: "当前场景图层命名均已规范，无需修改。" });
      return;
    }
    const map = new Map(changes.map((c) => [c.id, c.to]));
    ctx.commit((prev) => ({ ...prev, root: applyNames(prev.root, map) }));
    ctx.notify({ tone: "success", message: `已自动补齐 ${changes.length} 个图层前缀（Ctrl+Z 可撤销）。` });
  };

  const insertNodeGroup = (node: UiNode, label: string) => {
    ctx.commit((prev) => ({
      ...prev,
      root: { ...prev.root, children: [...prev.root.children, node] },
    }));
    ctx.select([node.id]);
    ctx.notify({ tone: "success", message: `已在画布插入「${label}」可编辑骨架（Ctrl+Z 可撤销）。` });
  };

  return (
    <div className="ai-local-box">
      <div className="ai-local-head">
        <strong>画布一键动作</strong>
        <span className="ai-local-pill">{betaMode ? "本地处理 · 0 点" : "免登录 · 0 点数"}</span>
      </div>
      <div className="ai-ideas ai-local-grid">
        <button type="button" onClick={runFixNames}>
          <span className="ai-local-card-top">
            <span className="ai-local-card-ic" aria-hidden="true"><Icon name="edit" size={14} /></span>
            {health.renameCount > 0 ? <em className="ai-badge-num">{health.renameCount}</em> : null}
          </span>
          <span className="ai-local-card-copy">
            <strong>补齐图层命名</strong>
            <span>{health.renameCount > 0 ? "一键补全 btn_ / sp_ 前缀" : "当前命名已全部规范"}</span>
          </span>
        </button>
        <button type="button" onClick={() => setShowAudit((v) => !v)}>
          <span className="ai-local-card-top">
            <span className="ai-local-card-ic" aria-hidden="true"><Icon name="shield" size={14} /></span>
            {health.items.length > 0 ? <em className="ai-badge-num">{health.items.length}</em> : null}
          </span>
          <span className="ai-local-card-copy">
            <strong>场景导出体检</strong>
            <span>{showAudit ? "点击收起检查清单" : "排查隐藏层、缺图与前缀"}</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => insertNodeGroup(buildShopSkeleton(ctx.project.canvas.width, ctx.project.canvas.height), "商城界面骨架")}
        >
          <span className="ai-local-card-top">
            <span className="ai-local-card-ic" aria-hidden="true"><Icon name="template" size={14} /></span>
          </span>
          <span className="ai-local-card-copy">
            <strong>插入商城骨架</strong>
            <span>标题 · 3 列商品卡 · 购买按钮</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => insertNodeGroup(buildCombatHudSkeleton(ctx.project.canvas.width, ctx.project.canvas.height), "战斗 HUD 骨架")}
        >
          <span className="ai-local-card-top">
            <span className="ai-local-card-ic" aria-hidden="true"><Icon name="zap" size={14} /></span>
          </span>
          <span className="ai-local-card-copy">
            <strong>插入战斗 HUD</strong>
            <span>血蓝条 · 技能槽 · 危险提示</span>
          </span>
        </button>
      </div>
      <p className="ai-local-note">本机离线直改，随时可 Ctrl+Z 撤销</p>

      {showAudit && (
        <div className="ai-audit-list">
          {health.items.length === 0 ? (
            <div className="ai-audit-ok">
              <Icon name="check" size={13} />
              <span>当前场景未发现明显导出隐患。</span>
            </div>
          ) : (
            health.items.slice(0, 8).map((item) => (
              <button
                key={item.id}
                type="button"
                className="ai-audit-row"
                onClick={() => ctx.select([item.nodeId])}
                title="点击在画布选中该节点"
              >
                <strong>{item.nodeName}</strong>
                <span>{item.issue}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
