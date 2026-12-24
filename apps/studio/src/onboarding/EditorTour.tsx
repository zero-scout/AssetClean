import { useEffect, useRef, useState } from "react";
import { clearTourRequest, completeEditorTour, isSampleProjectName, useOnboarding } from "./onboarding";
import {
  intersectWithViewport,
  padAndClamp,
  SpotlightTour,
  useInlineTourHost,
  type SpotlightBox,
  type SpotlightStep,
} from "./SpotlightTour";
import "./onboarding.css";

export type TourFocusZone = "layers" | "inspector" | "center" | "export" | null;

type Props = {
  projectName: string;
  /** 从 AI 创作中心直达工具时，用户仍可手动播放教程。 */
  suppressSampleTour?: boolean;
  selectedNodeName?: string;
  hasBtnClaim: boolean;
  targetEngineLabel: string;
  exportedCount: number;
  toolOpenedCount: number;
  inspectorTouchedCount: number;
  /** 当工具栏下拉、弹窗或 AI 面板展开时自动暂停遮罩，避免遮住刚弹出的菜单 */
  maskPaused?: boolean;
  /** 当重型弹窗或 AI 面板覆盖画布时暂隐底部引导条，关闭后自动恢复 */
  cardHidden?: boolean;
  onSelectBtnClaim?: () => void;
  onFocusZoneChange?: (zone: TourFocusZone) => void;
  onActiveChange?: (active: boolean) => void;
};

const EDITOR_AUTO_PAUSE_SELECTORS = [
  ".menu-pop",
  ".popover[open] .popover-panel",
  ".ed-menu-pop",
  ".ed-pop",
  ".modal-backdrop",
  ".ed-modal-backdrop",
];

function resolveCanvasSecondary(vw: number, vh: number): SpotlightBox | null {
  if (typeof document === "undefined") return null;
  const canvasEl = document.querySelector('[data-tour-target="canvas"]');
  const viewportEl = document.querySelector('[data-tour-target="canvas-viewport"]');
  if (canvasEl && viewportEl) {
    return intersectWithViewport(
      canvasEl.getBoundingClientRect(),
      viewportEl.getBoundingClientRect(),
      0,
      6,
      vw,
      vh,
    );
  }
  if (viewportEl) {
    return padAndClamp(viewportEl.getBoundingClientRect(), -6, 12, vw, vh);
  }
  return null;
}

/**
 * 画布编辑器 4 步交互聚光灯新手引导：
 * - SVG 动态挖空遮罩压暗无关区域，聚焦当前步骤目标区（1/2 步同时保留中间画布副视窗便于实时看效果）；
 * - 亮窗区 100% 穿透可操作，点击暗区轻闪目标框提示；打开菜单/弹窗时自动暂停遮罩不挡交互。
 */
export function EditorTour({
  projectName,
  suppressSampleTour = false,
  selectedNodeName,
  hasBtnClaim,
  targetEngineLabel,
  exportedCount,
  toolOpenedCount,
  inspectorTouchedCount,
  maskPaused = false,
  cardHidden = false,
  onSelectBtnClaim,
  onFocusZoneChange,
  onActiveChange,
}: Props) {
  const onboarding = useOnboarding();
  const isSample = isSampleProjectName(projectName);

  // 消费一次性请求后，非示例项目也要保持本次引导，直到用户退出。
  const [replaying, setReplaying] = useState(false);
  const shouldActivate = !onboarding.editorTourDone && (onboarding.tourRequested || (isSample && !suppressSampleTour) || replaying);
  const navigation = useInlineTourHost(shouldActivate && !cardHidden, ".editor-mode .workspace-nav");

  const [step, setStep] = useState(0);
  const [celebrating, setCelebrating] = useState(false);

  const initialSelectedRef = useRef(selectedNodeName);
  const initialExportRef = useRef(exportedCount);
  const initialToolRef = useRef(toolOpenedCount);
  const initialInspectorRef = useRef(inspectorTouchedCount);
  const autoAdvancedStep1Ref = useRef(false);

  useEffect(() => {
    if (!shouldActivate) {
      onFocusZoneChange?.(null);
      return;
    }
    if (onboarding.tourRequested) {
      setReplaying(true);
      setStep(0);
      setCelebrating(false);
      initialSelectedRef.current = selectedNodeName;
      initialExportRef.current = exportedCount;
      initialToolRef.current = toolOpenedCount;
      initialInspectorRef.current = inspectorTouchedCount;
      autoAdvancedStep1Ref.current = false;
      clearTourRequest();
    }
  }, [shouldActivate, onboarding.tourRequested]); // eslint-disable-line react-hooks/exhaustive-deps

  const zones: TourFocusZone[] = ["layers", "inspector", "center", "export"];
  const activeZone: TourFocusZone = shouldActivate && !celebrating ? (zones[step] ?? null) : null;

  useEffect(() => {
    onActiveChange?.(shouldActivate);
    return () => onActiveChange?.(false);
  }, [shouldActivate, onActiveChange]);

  useEffect(() => {
    onFocusZoneChange?.(activeZone);
    return () => onFocusZoneChange?.(null);
  }, [activeZone, onFocusZoneChange]);

  const step1Done = hasBtnClaim
    ? selectedNodeName === "btn_claim"
    : Boolean(selectedNodeName && selectedNodeName !== initialSelectedRef.current);

  useEffect(() => {
    if (!shouldActivate || celebrating || step !== 0 || !step1Done || autoAdvancedStep1Ref.current) return;
    autoAdvancedStep1Ref.current = true;
    const timer = window.setTimeout(() => setStep(1), 720);
    return () => window.clearTimeout(timer);
  }, [shouldActivate, celebrating, step, step1Done]);

  const step2Done = inspectorTouchedCount > initialInspectorRef.current;
  const step3Done = toolOpenedCount > initialToolRef.current;
  const step4Done = exportedCount > initialExportRef.current;

  useEffect(() => {
    if (!shouldActivate || celebrating || step !== 3 || !step4Done) return;
    setCelebrating(true);
  }, [shouldActivate, celebrating, step, step4Done]);

  if (!shouldActivate) return null;

  const steps: SpotlightStep[] = [
    {
      id: "layers",
      short: "选中图层",
      title: hasBtnClaim ? "在左侧图层列表选择 btn_claim" : "在左侧查看图层",
      desc: hasBtnClaim
        ? "点选后观察中间画布自动框选对应按钮，右侧也会同步亮出它的组件属性。"
        : "选中图层后可以在右侧修改属性。空白项目可以先跳过引导，用画布底部的工具添加内容。",
      done: step1Done,
      badge: step1Done ? (hasBtnClaim ? "已选中 btn_claim" : "已选中图层") : null,
      primary: { selector: '[data-tour-target="layers"], .ed-left-restore', pad: 3, radius: 12 },
      secondary: { resolve: resolveCanvasSecondary },
      quickAction: hasBtnClaim && !step1Done && onSelectBtnClaim ? { label: "帮我选中", run: onSelectBtnClaim } : null,
    },
    {
      id: "inspector",
      short: "校验属性",
      title: "在右侧核对尺寸、九宫格或文字",
      desc: "微调坐标、九宫格边距或按钮文案，在画布上实时预览效果。",
      done: step2Done,
      badge: step2Done ? "已体验实时编辑" : null,
      primary: { selector: '[data-tour-target="inspector"]', pad: 3, radius: 12 },
      secondary: { resolve: resolveCanvasSecondary },
      quickAction: null,
    },
    {
      id: "center",
      short: "工具与 AI",
      title: "随时打开顶部「工具箱」或「AI 对话」",
      desc: "抠图去背、序列帧拆帧、技能特效工坊与智能换皮都在这里一键直达。",
      done: step3Done,
      badge: step3Done ? "已打开工具" : null,
      primary: { selector: '[data-tour-target="center"]', pad: 10, radius: 22 },
      secondary: null,
      quickAction: null,
    },
    {
      id: "export",
      short: "导出",
      title: `一键导出原生 ${targetEngineLabel} 工程包`,
      desc: "点右上角「导出」下载带组件与贴图的工程包，点旁边的箭头切换目标引擎。",
      done: step4Done,
      badge: step4Done ? "导出成功" : null,
      primary: { selector: '[data-tour-target="export"]', pad: 7, radius: 22 },
      secondary: null,
      quickAction: null,
    },
  ];

  if (navigation) {
    const hints = [
      hasBtnClaim ? "点下方「图层」，选择 btn_claim。" : "点下方「图层」查看项目内容，空白画布可先添加素材。",
      "点下方「属性」调整尺寸，再回到「画布」看效果。",
      "点下方「AI 对话」查看助手，或从左上角菜单打开工具。",
      "点下方「导出」，选择目标引擎和格式。",
    ];
    steps.forEach((item, index) => {
      item.title = hints[index]!;
      item.desc = undefined;
    });
  }

  return (
    <SpotlightTour
      open={shouldActivate}
      inlineHost={navigation}
      ariaLabel="画布互动向导"
      kickerPrefix="互动向导"
      steps={steps}
      stepIndex={step}
      onStepChange={setStep}
      onClose={() => completeEditorTour()}
      finishLabel="完成引导"
      skipLabel="跳过引导"
      showPrevButton={false}
      maskPaused={maskPaused}
      cardHidden={cardHidden}
      autoPauseSelectors={EDITOR_AUTO_PAUSE_SELECTORS}

      celebrating={celebrating}
      celebration={{
        kicker: "已导出工程包",
        title: `可在浏览器下载列表中查看 ${targetEngineLabel} 工程包。`,
        ctaLabel: "开始自由创作",
        onCta: () => completeEditorTour(),
      }}
      measureDeps={[activeZone, selectedNodeName]}
    />
  );
}
