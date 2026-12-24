/** 云端和编辑器共用的指令边界。只读数据，绝不从模型执行脚本、URL 或付费调用。 */
export const SHOP_ICONS = ["chest", "gem", "energy", "compass", "potion", "coin", "trophy", "ship", "hat", "scope", "bag", "star"] as const;
export type ShopIcon = (typeof SHOP_ICONS)[number];

export const CANVAS_GUIDE = [
  "画布指令必须紧凑，禁止缩进、注释和省略号。只输出一个 assetclean-actions 块，不要解释内部指令。不要声称已执行。",
  '创建商店/商城只用 {"actions":[{"type":"create_shop","name":"星海商店","width":1280,"height":720,"theme":"sunny","items":[{"icon":"chest","name":"远航宝箱","price":280}]}]}。',
  "默认商店生成12件不同商品，横屏4列3行，竖屏3列4行，指定数量可为1至12。主题 sunny 或 glacier。图标按商品含义选 " + SHOP_ICONS.join(",") + "。由编辑器展开商品、分组和控件，不要用 create_frame 逐个列出商店节点。",
  "其他界面使用 create_frame，简化到必要的层级、文字、按钮，最多32个主要节点。image 可用 icon 指定以上素材。不要输出无素材也无填充的图片。所有节点含嵌套层坐标均相对画板左上角。不要为未要求的删除、覆盖或上传创建指令。",
  "修改已有元素可用 update_selected 的 targetNames 指定项目摘要中已有的精确名称（字符串数组），禁止捏造目标。纯咨询不附指令。",
].join("\n");

export function canvasIntent(input: string): "shop" | "create" | "edit" | "chat" {
  const s = input.trim();
  if (/怎么|怎样|如何|讲解|解释|教程|示例代码|只(要|需|做)(文字|建议|分析|说明)|先分析|(?:不要|不用|别|禁止|暂不|先不|不必)(?:实际|直接|帮我|再|自动)?(?:生成|制作|创建|新建|画|操作|动手|修改|编辑|执行|更改|变更|调整|绘制|改动|改为|加粗|移动|隐藏)|^(?:do not|don't|never)\b|能否|能不能|可不可以|为什么|吗[？?]?$|^(?:how|why|what)\b/i.test(s)) return "chat";
  if (/(生成|制作|搭建|创建|绘制|帮我做|设计|画个|画一|建个|做一|做个|来一|新建|create|build|design)/i.test(s)) {
    if (/(商城|商店|商铺|店铺|小卖部|shop\b|store\b)/i.test(s) && !/(?:仅|只)(?:要|画|生成|做).{0,5}图标|(?:为|给|重绘).{0,8}(?:商店|商城).{0,10}图标|(?:商店|商城)(?:的)?(?:商品)?图标/.test(s)) return "shop";
    if (/界面|面板|画板|弹窗|关卡图|登录页|首页|主菜单|背包|\bUI\b|HUD|布局|游戏UI/i.test(s)) return "create";
  }
  if (/修改|改成|调整|改为|改到|换成|设为|替换|重命名|规范.*命名|补齐.*命名|对齐|隐藏|显示出来|删除|删掉|移除|去掉|移动|挪动|调大|调小|改色|加粗|居中|添加|增加|新增|加一|放大|缩小|改[下变]|(?:向|往)[上下左右]移|\b(?:move|resize|add|delete|remove|align|update|rename)\b/i.test(s)) return "edit";
  return "chat";
}

/** 模型的回复不能把咨询升级为操作，也不能用生成请求覆盖已有画板。 */
export function matchesCanvasRequest(prompt: string, actions: Record<string, unknown>[]): boolean {
  const intent = canvasIntent(prompt);
  if (intent === "chat" || !validPlan({ actions })) return false;
  if (intent === "shop") return actions.length === 1 && actions[0]?.type === "create_shop";
  if (intent === "create") return actions.every(a => a.type === "create_frame");
  return actions.every(a => {
    if (a.type === "create_frame" || a.type === "create_shop") return false;
    if (a.type === "rename_layers") return /命名|rename/i.test(prompt);
    if (a.type === "update_frame") return /画板|画布|分辨率|背景|frame|canvas/i.test(prompt);
    if (a.type === "align_selected") return /对齐|居中|靠[左右上下]|align|center/i.test(prompt);
    if (a.type === "add_nodes") return /增加|添加|新增|加一|add\b/i.test(prompt);
    if (a.delete) return /删除|移除|删掉|去掉|\b(?:delete|remove)\b/i.test(prompt)
      && !/不|别|禁止|避免|保留|\b(?:not|never|without)\b/i.test(prompt);
    return true;
  });
}

type Plan = { kind: "text" | "invalid"; text: string } | { kind: "plan"; text: string; actions: Record<string, unknown>[] };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** 限制总节点及嵌套，拒绝整组中的任何无效动作，以免半套界面入库。 */
function validFields(data: Record<string, unknown>): boolean {
  for (const key of ["x","y","dx","dy","width","height","fontSize","radius","strokeWidth","opacity"]) {
    const n = data[key];
    if (n !== undefined && (typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) > 100000)) return false;
  }
  for (const key of ["name","text","fill","color","strokeColor","backgroundColor","parentName","parentId"]) {
    const s = data[key];
    if (s !== undefined && (typeof s !== "string" || s.length > 400 || (key !== "text" && !s.trim()))) return false;
  }
  for (const key of ["width", "height", "fontSize"]) {
    const n = data[key];
    if (typeof n === "number" && (n <= 0 || n > 8192)) return false;
  }
  if (typeof data.opacity === "number" && (data.opacity < 0 || data.opacity > 1)) return false;
  for (const key of ["fill", "color", "strokeColor", "backgroundColor"]) {
    const color = data[key];
    if (typeof color === "string" && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color.trim())) return false;
  }
  for (const key of ["bold","transparent","visible","delete"]) {
    if (key in data && typeof data[key] !== "boolean") return false;
  }
  for (const key of ["targetIds","targetNames"]) {
    const list = data[key];
    if (list !== undefined && !(Array.isArray(list) && list.length && list.length <= 50 &&
      list.every(v => typeof v === "string" && v.trim() && v.length <= 120))) return false;
  }
  return true;
}

export function validPlan(value: unknown): value is { actions: Record<string, unknown>[] } {
  if (!record(value) || !Array.isArray(value.actions) || !value.actions.length || value.actions.length > 24) return false;
  const count = value.actions.length;
  let left = 320;
  function nodes(list: unknown, depth: number): boolean {
    return depth < 12 && Array.isArray(list) && list.every(n => --left >= 0 && record(n) &&
      typeof n.kind === "string" && ["container", "button", "image", "text"].includes(n.kind) && validFields(n) &&
      (n.children === undefined || nodes(n.children, depth + 1)));
  }
  return value.actions.every((a: unknown) => {
    if (!record(a) || !validFields(a)) return false;
    switch (a.type) {
      case "create_shop":
        return count === 1 && (a.theme === undefined || a.theme === "sunny" || a.theme === "glacier") &&
          (a.items === undefined || (Array.isArray(a.items) && a.items.length <= 12 && a.items.every(item =>
            record(item) && validFields(item) &&
            (item.icon === undefined || SHOP_ICONS.some(icon => item.icon === icon)) &&
            (item.price === undefined || (typeof item.price === "number" && Number.isInteger(item.price) && item.price >= 0 && item.price <= 99999)),
          )));
      case "create_frame":
      case "add_nodes":
        return nodes(a.nodes, 0) && Array.isArray(a.nodes) && a.nodes.length > 0;
      case "align_selected": return typeof a.mode === "string" && ["left", "center", "right", "top", "middle", "bottom"].includes(a.mode);
      case "update_frame": return ["width", "height", "backgroundColor", "transparent", "name"].some(key => key in a);
      case "update_nodes":
      case "update_selected": return a.delete === true || ["x", "y", "dx", "dy", "width", "height", "opacity", "fontSize", "text", "bold", "name", "color", "fill", "visible"].some(key => key in a);
      case "rename_layers": return true;
      default: return false;
    }
  });
}

export function readCanvasPlan(reply: string): Plan {
  const text = reply.trim();
  const tag = "```";
  const marker = /assetclean-actions|["']actions["']\s*:|["']type["']\s*:\s*["'](?:create_frame|create_shop|update_selected|update_nodes|add_nodes|update_frame|align_selected|rename_layers)/i;
  if (!marker.test(text)) return { kind: "text", text };
  const invalid = { kind: "invalid" as const, text: "" };
  const start = text.search(/\{\s*["']actions["']\s*:/i);
  if (start < 0 || text.length > 65536) return invalid;
  const prefix = text.slice(0, start).trimEnd();
  const opener = /```(?:assetclean-actions|json)?\s*$/i.exec(prefix);
  const prose = opener ? prefix.slice(0, opener.index).trim() : prefix;
  if (marker.test(prose) || (opener && !text.endsWith(tag))) return invalid;
  const body = text.slice(start, opener ? -tag.length : undefined).trim();
  try {
    const data: unknown = JSON.parse(body);
    return validPlan(data) ? { kind: "plan", text: prose, actions: data.actions } : invalid;
  } catch {
    return invalid;
  }
}
