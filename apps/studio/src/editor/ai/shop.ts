import { SHOP_ICONS, type ShopIcon } from "../../../../../packages/uiir/src/canvas-plan";
import { assetPath, createId, findNode, flattenNodes, type StudioAsset, type UiNode } from "../../model";
import type { Skin } from "../../workbench/voyageArt";
import type { AiContext } from "./context";
import type { AgentNodeSpec, CreateFrameAction, UpdateSelectedAction } from "./canvas-agent";

const products: Record<ShopIcon, [string, number]> = {
  chest: ["远航宝箱", 280], gem: ["深海晶石", 120], energy: ["星辉能量", 60], compass: ["寻星罗盘", 360],
  potion: ["月光药剂", 90], coin: ["金币补给", 80], trophy: ["冠军奖杯", 490], ship: ["破浪帆船", 680],
  hat: ["船长礼帽", 320], scope: ["黄铜望远镜", 180], bag: ["探险背包", 220], star: ["许愿星", 150],
};

export function isShopIcon(value: unknown): value is ShopIcon {
  return typeof value === "string" && SHOP_ICONS.some(icon => icon === value);
}

type Product = { icon: ShopIcon; name: string; price: number };

function label(value: unknown, fallback: string, max = 7) {
  return typeof value === "string" && value.trim() ? Array.from(value.replace(/[\u0000-\u001f]/g, "").trim()).slice(0, max).join("") || fallback : fallback;
}

const numerals = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

export function shopLayout(prompt: string) {
  const amount = /(?:^|[^\d一二三四五六七八九十百])(\d+|[一二三四五六七八九十百两]+)\s*(?:个|件|款|种|格)?(?:商品|货物|道具|物品)/.exec(prompt)?.[1];
  const count = !amount ? 12 : /^\d+$/.test(amount) ? Number(amount) : amount === "两" ? 2 : numerals.indexOf(amount);
  if (count < 1 || count > 12) throw new Error("一块商店画板可放 1 到 12 件商品，请调整数量。");
  const size = /(\d{2,})\s*[xX×*]\s*(\d{2,})/.exec(prompt);
  const wide = !/竖屏|竖版|portrait/i.test(prompt);
  const width = size ? Number(size[1]) : wide ? 1280 : 750;
  const height = size ? Number(size[2]) : wide ? 720 : 1334;
  if (Math.min(width, height) < 320 || Math.max(width, height) > 4096) throw new Error("商店画板的宽高需要在 320 到 4096 像素之间。");
  return { width, height, count };
}

function productList(request: Record<string, unknown>, count: number): Product[] {
  const items = Array.isArray(request.items) ? request.items : [];
  const seen = new Set<ShopIcon>();
  return SHOP_ICONS.slice(0, count).map((_, index) => {
    const item = items[index];
    const supplied = isShopIcon(item?.icon) && !seen.has(item.icon);
    const icon: ShopIcon = supplied ? item.icon : SHOP_ICONS.find(key => !seen.has(key))!;
    seen.add(icon);
    const [title, price] = products[icon];
    return {
      icon, name: supplied ? label(item.name, title) : title,
      price: Number.isInteger(item?.price) && item.price >= 0 && item.price <= 99999 ? item.price : price,
    };
  });
}

export function currentShop(ctx: AiContext) {
  const frames = ctx.project.root.children.filter(n => ctx.project.frameMeta?.[n.id]);
  const candidates = frames.filter(frame => frame.children.some(c => c.name === "txt_shop_title"));
  if (ctx.selection.length) return candidates.find(c => ctx.selection.every(id => findNode(c, id)));
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function shopIcons(shop: UiNode) {
  return flattenNodes(shop).filter(n => n.kind === "image" && /^sp_shop_icon_\d{2}$/.test(n.name)).sort((a,b) => a.name.localeCompare(b.name));
}

/** 常见的连续调整直接作用于当前商店，不让重名画板一起改动。 */
export function shopEdit(ctx: AiContext, prompt: string): UpdateSelectedAction | undefined {
  const text = prompt.trim().replace(/^(?:请)?(?:帮我)?(?:把|将)?\s*/, "");
  const price = /^(?:商店|商城)?(?:的)?第\s*(\d+|[零一二三四五六七八九十两]+)\s*(?:件|个|款|格)?(?:商品|物品|道具)?的?(?:价格|售价|价钱)\s*(?:改为|改成|改到|换成|设为|调整为|设置为)\s*([+-]?[\d.]+)\s*(?:金币|钻石)?[。！!]?\s*$/.exec(text);
  const title = /^(?:商店|商城|商铺|店铺)?(?:的)?(?:标题|店名)(?:文字)?\s*(?:改为|改成|换成|设为)\s*[「“"]?([^」”"。！!，,？?]+?)[」”"]?[。！!]?\s*$/.exec(text);
  if (!price && !title) return;
  const shop = currentShop(ctx);
  if (!shop) {
    if (ctx.project.root.children.some(f => f.children.some(n => n.name === "txt_shop_title"))) {
      throw new Error("请先选中要修改的一块商店画板。");
    }
    return;
  }
  if (price && !/^\d{1,5}$/.test(price[2]!)) throw new Error("商品价格需要是 0 到 99999 之间的整数。");
  if (title && (!title[1]?.trim() || Array.from(title[1].trim()).length > 8)) throw new Error("商店标题请填写 1 到 8 个字。");
  const index = price && (Number(price[1]) || numerals.indexOf(price[1]!));
  const target = flattenNodes(shop).find(n => n.name === (price ? "txt_price_" + String(index).padStart(2, "0") : "txt_shop_title"));
  if (!target) throw new Error("当前商店没有这个商品，请检查商品序号。");
  return { type: "update_selected", targetIds: [target.id], text: price?.[2] ?? title![1]!.trim() };
}

export function shopFrame(request: Record<string, unknown>, prompt: string): CreateFrameAction {
  const { width, height, count } = shopLayout(prompt);
  const portrait = height > width;
  const theme: Skin = /冰|雪|极光|glacier/i.test(prompt) || request.theme === "glacier" ? "glacier" : "sunny";
  const items = productList(request, count);
  const title = label(request.name, /MMO/i.test(prompt) ? "星海商店" : "远航商店", 8);
  const sx = width / (portrait ? 750 : 1280), sy = height / (portrait ? 1334 : 720);
  const scale = Math.min(sx, sy);
  const gold = theme === "glacier" ? "#9DF0FF" : "#FFDB88";
  const ink = "#142338", light = "#FFF6D8", muted = "#AFCEDE";
  const nodes: AgentNodeSpec[] = [];
  function box(x: number, y: number, w: number, h: number) {
    return { x: Math.round(x * sx), y: Math.round(y * sy), width: Math.round(w * sx), height: Math.round(h * sy) };
  }
  const art = (name: string, key: string, x: number, y: number, w: number, h = w): AgentNodeSpec =>
    ({ kind: "image", name, ...box(x, y, w, h), art: theme + ":" + key });
  function icon(name: string, key: ShopIcon, x: number, y: number, size: number): AgentNodeSpec {
    const spec = art(name, key, x, y, size);
    const side = Math.round(size * scale);
    spec.x += Math.round((spec.width - side) / 2);
    spec.y += Math.round((spec.height - side) / 2);
    return { ...spec, width: side, height: side };
  }
  const text = (name: string, value: string, x: number, y: number, w: number, h: number, size: number, color = light, align: "left" | "center" = "left"): AgentNodeSpec =>
    ({ name, kind: "text", ...box(x, y, w, h), text: value, fontSize: Math.max(8, Math.round(size * scale)), color, bold: true, align });
  const button = (name: string, value: string, x: number, y: number, w: number, h: number, selected: boolean): AgentNodeSpec =>
    ({ ...text(name, value, x, y, w, h, portrait ? 22 : 16, selected ? ink : light, "center"), kind: "button", art: theme + (selected ? ":primary" : ":slot") });
  const W = portrait ? 750 : 1280, H = portrait ? 1334 : 720;
  nodes.push(art("bg_shop_scene", "sky", 0, 0, W, H), { ...art("bg_shop_shade", "shade", 0, 0, W, H), opacity: 0.8 });
  nodes.push(art("bg_shop_header", "panel", 22, 18, W - 44, 82),
    icon("sp_shop_mark", "compass", 40, 26, 66),
    text("txt_shop_title", title, 115, 32, portrait ? 245 : 485, 54, portrait ? 28 : 32, gold));
  if (!portrait) nodes.push(text("txt_shop_subtitle", "星港交易所   /   冒险者专享", 435, 38, 300, 42, 16, muted));
  nodes.push(icon("sp_wallet_coin", "coin", W - 393, 38, 42), text("txt_wallet_coin", "128,560", W - 346, 36, 105, 46, 21, gold),
    icon("sp_wallet_gem", "gem", W - 233, 38, 42), text("txt_wallet_gem", "3,280", W - 185, 36, 83, 46, 21),
    button("btn_shop_close", "×", W - 92, 32, 52, 52, false));
  const tabs = ["精选推荐", "稀有道具", "装备补给", "限时特惠"];
  if (!portrait) {
    nodes.push(art("bg_shop_nav", "panel", 22, 112, 205, 532),
      text("txt_category", "商品分类", 48, 133, 162, 38, 22, gold),
      icon("sp_daily", "chest", 68, 439, 112),
      text("txt_daily", "每日补给", 36, 554, 177, 34, 20, gold, "center"),
      text("txt_refresh", "每日 05:00 刷新", 36, 590, 177, 28, 15, muted, "center"));
  }
  nodes.push(...tabs.map((t, i) => button("btn_category_" + (i + 1), t, portrait ? 22 + i * 179 : 37, portrait ? 115 : 187 + i * 60, portrait ? 169 : 175, portrait ? 60 : 49, i === 0)));
  const cols = Math.min(items.length, portrait ? 3 : 4);
  const rows = Math.ceil(items.length / cols);
  const left = portrait ? 22 : 238, top = portrait ? 192 : 112;
  const gap = portrait ? 12 : 10;
  const cw = (W - left - 22 - (cols - 1) * gap) / cols;
  const ch = ((portrait ? 1234 : 644) - top - (rows - 1) * gap) / rows;
  items.forEach((item, i) => {
    const x = left + (i % cols) * (cw + gap), y = top + Math.floor(i / cols) * (ch + gap);
    const id = String(i + 1).padStart(2, "0");
    const sz = portrait ? 108 : 92;
    const children = [
      art("bg_goods_" + id, "slot", x, y, cw, ch),
      icon("sp_shop_icon_" + id, item.icon, x + (portrait ? (cw - sz) / 2 : 10), y + (portrait ? 9 : (ch - sz - 38) / 2), sz),
      text("txt_product_" + id, item.name, x + (portrait ? 7 : 104), y + (portrait ? 116 : ch / 2 - 54), cw - (portrait ? 14 : 113), 34, portrait ? 22 : 18, light, portrait ? "center" : "left"),
      icon("sp_price_" + id, "gem", x + (portrait ? cw / 2 - 48 : 103), y + (portrait ? 151 : ch / 2 - 14), 28),
      text("txt_price_" + id, String(item.price), x + (portrait ? cw / 2 - 15 : 137), y + (portrait ? 148 : ch / 2 - 17), 82, 34, 20, gold),
      button("btn_buy_" + id, "购买", x + 16, y + ch - (portrait ? 62 : 53), cw - 32, portrait ? 48 : 40, true),
    ];
    nodes.push({ name: "goods_" + id, kind: "container", ...box(x, y, cw, ch), children });
  });
  nodes.push(art("bg_shop_footer", "panel", 22, H - (portrait ? 84 : 64), W - 44, portrait ? 64 : 48),
    text("txt_shop_notice", "已购商品将自动放入背包", 46, H - (portrait ? 81 : 63), W - 270, portrait ? 58 : 46, portrait ? 21 : 16, muted),
    text("txt_page", "共 " + items.length + " 件商品", W - 215, H - (portrait ? 81 : 63), 180, portrait ? 58 : 46, portrait ? 21 : 16, gold, "center"));
  return { type: "create_frame", name: title, width, height, presetLabel: width + "×" + height, backgroundColor: "#112138", nodes };
}

/** 仅从已知的项目贴图或随站点发布的本地图集取材。模型没有指定外部地址的能力。 */
export async function resolveShopArt(keys: ReadonlySet<string>, existing: StudioAsset[], portrait: boolean) {
  const assets: StudioAsset[] = [];
  const ids = new Map<string, string>();
  for (const theme of ["sunny", "glacier"] as const) {
    const missing: string[] = [];
    for (const key of keys) {
      if (!key.startsWith(theme + ":")) continue;
      const stem = key.split(":")[1]!;
      const match = existing.find(a => a.blob && (
        a.id === "shop_" + theme + "_" + stem + (stem === "sky" && portrait ? "_tall" : "") ||
        (theme === "sunny" && a.id === "voyage_" + stem && (stem !== "sky" || ((a.width ?? 0) < (a.height ?? 0)) === portrait)) ||
        (isShopIcon(stem) && !a.id.startsWith("voyage_") && a.fileName.toLowerCase().replace(/\.[^.]+$/, "") === stem)));
      if (match) ids.set(key, match.id);
      else missing.push(stem);
    }
    if (!missing.length) continue;
    const { voyageAssets } = await import("../../workbench/voyageArt");
    const atlas = await voyageAssets(missing, theme, portrait);
    for (const asset of atlas.assets) {
      const stem = asset.id.slice("voyage_".length);
      const wanted = "shop_" + theme + "_" + stem + (stem === "sky" && portrait ? "_tall" : "");
      const id = existing.some(a => a.id === wanted) ? createId("asset") : wanted;
      const fileName = wanted + ".png";
      ids.set(theme + ":" + stem, id);
      assets.push({ ...asset, id, fileName, relativePath: assetPath(fileName, id) });
    }
  }
  return { assets, ids };
}
