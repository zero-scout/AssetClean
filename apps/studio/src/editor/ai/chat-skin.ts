import { canvasIntent } from "../../../../../packages/uiir/src/canvas-plan";
import type { SkinSample } from "../../skin/skin-assets";
import { STYLES } from "./styles";

export type SkinAction =
  | { kind: "sample" | "package"; sample: SkinSample }
  | { kind: "shop"; projectId: string }
  | { kind: "images" }
  | { kind: "guide" };

/** 对话历史只恢复本站的有限入口，不从文本、模型输出或存储中读取下载地址。 */
export function readSkinAction(value: unknown): SkinAction | undefined {
  if (!value || typeof value !== "object" || !("kind" in value)) return;
  const { kind } = value;
  if (kind === "images" || kind === "guide") return { kind };
  if ((kind === "sample" || kind === "package") && "sample" in value && (value.sample === "shop" || value.sample === "lobby")) {
    return { kind, sample: value.sample };
  }
  if (kind === "shop" && "projectId" in value && typeof value.projectId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value.projectId)) {
    return { kind, projectId: value.projectId };
  }
}

export const SKIN_GUIDE = [
  "1. 在 Cocos Creator 3.x 插件里选中带可用 SpriteFrame 的 Prefab，导出换皮目录。把整个目录或它的 ZIP 发给美术，保留 template.json 和 images。",
  "2. 美术在换皮工坊打开目录或 ZIP，换图并核对共享引用。下载「换皮工程包」可继续编辑。要交回插件，请另导出「引擎更新包」。也可在 Photoshop 编辑随附的 PSD，保留图层名和画布尺寸。",
  "3. 开发在原工程用插件检查引擎更新包或改好的 PSD，核对共用和冲突项，确认备份后写回。只替换通过检查的 PNG，不改 Prefab、UUID 和脚本。",
  "",
  "没有 Prefab 的代码界面可按贴图目录处理。示例和普通贴图不能原位写回引擎。",
].join("\n");

export type SkinIntent = "sample" | "package" | "shop" | "scene" | "single" | "images" | "guide" | "choose";

/** 本地意图先于任何模型或图片工具。缺少做什么、对谁做时不推断付费任务。 */
export function skinIntent(input: string, selectedImage = false, hasShop = false): SkinIntent | undefined {
  const text = input.trim().replace(/\s+/g, "");
  const noPrefab = /(?:没(?:有)?|无|不含|不存在)(?:任何|静态|一个)?(?:prefab|预制体)/i.test(text);
  const dynamic = /(?:代码|脚本|运行时)(?:动态)?(?:创建|生成|搭建|绘制)/.test(text);
  // “把商店标题改成赛博朋克”仍走文字修改，即使当前恰好选中了图片。
  if (/(?:标题|店名|文字|文本)(?:文字|内容)?(?:改成|改为|换成|设为)/.test(text)) return;
  const preset = /晨曦星港|冰川星港|星港(?:皮肤|预设)|本地预设|免费预设/.test(text) && /切换|换成|改成|套用|预设|体验/.test(text);
  const target = /(?:换成|改成|换为|改为|变成|重绘成)(.+)/.exec(text)?.[1];
  const skin = preset || /换皮|换肤|皮肤包|换个风格|换画风|重绘这/.test(text)
    || !!target && (/^.{1,40}(?:风|主题)/.test(target) || STYLES.some(style => target.startsWith(style.replace(/\s+/g, ""))));
  if (noPrefab || (dynamic && skin)) return "images";
  if (!skin) return;
  const question = /怎么|怎样|如何|为什么|能否|能不能|可不可以|可以吗|教程|教我|分析|解释|说明|不要|暂不|先别|只问|多少点|多少钱|收费吗|[？?]|吗$/.test(text);
  if (/回流|美术|写回|引擎更新包|插件导出|无损.*流程|(?:导出|当前|已有|我的).*换皮包/.test(text) && (question || /包|发给|写回/.test(text))) return "guide";
  if (/(?:换皮|皮肤|体验|样例|示例|工程)包|打个?包|压缩包|zip/i.test(text) && !/不(?:要|用)打包|不(?:要|用)下载/.test(text)) return "package";
  if (preset || /示例|样例|演示|没(?:有|装)(?:安装)?(?:cocos|引擎|素材|工程)/i.test(text)) return "sample";
  if (question) return "choose";
  if (canvasIntent(input) === "shop") return "shop";
  if (/不(?:用|使用|调用|要)AI/i.test(text)) return "sample";
  if (/(?:整套|整个|整张|全部|全套|所有|全屏|整屏)(?:的)?(?:游戏)?(?:界面|页面|场景|画布|UI|贴图|图片)|(?:界面|画布|场景|UI)(?:全部|整体|整套)|整套换皮/i.test(text)) return "scene";
  const one = /选中|这(?:一)?张|这个图|单张|单图|这幅|单独/.test(text);
  // 商品图集的既有入口仍交给 artIntent。
  if (hasShop && !one && /图标|图集/.test(text) && /商品|商店|商城|道具|图集|整套|一套|所有|全部/.test(text)) return;
  if (one || (selectedImage && /换成|换为|改成|改为|重绘|换个风格|换皮成|换皮为/.test(text))) return "single";
  if (/试试|体验|试一下|试用|尝试|看看效果/.test(text)) return "sample";
  return "choose";
}

export function skinStyle(text: string): string {
  const target = /(?:换皮成|换皮为|换成|换为|改成|改为|变成|重绘成)\s*(.+)/.exec(text)?.[1];
  return (target ?? (/(?:换皮|换肤|换个风格)[。！!]*$/.test(text) ? "" : text)).trim().replace(/[。！!]+$/, "");
}

export function skinReply(intent: SkinIntent, text: string, hasCanvas: boolean, selectedImage: boolean): { content: string; skin?: SkinAction } {
  const sample = /大厅/.test(text) ? "lobby" : "shop";
  const name = sample === "lobby" ? "大厅" : "商城";
  switch (intent) {
    case "sample":
      return { content: "星港" + name + "示例默认使用「晨曦星港」。点「冰川星港」替换贴图，再切回晨曦对比。示例在浏览器本地运行，不用安装 Cocos，不扣点。", skin: { kind: intent, sample } };
    case "package":
      return { content: "下载星港" + name + "的换皮工程包，直接把 ZIP 拖回换皮工坊即可编辑。也可以现在打开。示例在本地打包，不扣点，不能用于引擎写回。", skin: { kind: intent, sample } };
    case "images":
      return { content: "代码生成的界面没有可供插件导出的 Prefab 时，直接拖入 PNG、JPG 或 WebP 贴图目录。普通素材包按原相对路径导出修改，不能从贴图推断完整界面布局或直接写回引擎。", skin: { kind: intent } };
    case "guide":
      return { content: SKIN_GUIDE, skin: { kind: intent } };
    case "single":
    case "scene":
      return { content: "当前无法使用 AI 重绘，未提交任务。可以先用星港示例在本地切换预设，不扣点。", skin: { kind: "sample", sample } };
    default:
      return {
        content: (hasCanvas ? "可以先用星港示例试换预设，不会改动当前画布。" : "还没有可重绘的图片，可以先打开星港示例试换预设。")
          + (selectedImage ? "重绘单图可说「把选中的这张图换成冰晶风格」。" : "单图重绘需要先选中一张图片。")
          + "整套重绘可说「把整套界面换成暗黑风」。AI 重绘先核对范围和点数，确认后才提交。",
        skin: { kind: "sample", sample },
      };
  }
}
