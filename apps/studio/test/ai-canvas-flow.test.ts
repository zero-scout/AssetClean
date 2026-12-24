import { describe, expect, it, vi } from "vitest";
import { canvasIntent, matchesCanvasRequest, readCanvasPlan, SHOP_ICONS } from "../../../packages/uiir/src/canvas-plan";
import { shopFrame, shopEdit, shopIcons } from "../src/editor/ai/shop";
import { artIntent, gridSize, splitSheet } from "../src/editor/ai/chat-art";
import { extractAgentEnvelope, applyCanvasAgentActions } from "../src/editor/ai/canvas-agent";
import { createFreeformProject, createNode } from "../src/model";
import type { AiContext } from "../src/editor/ai/context";

const text = "帮我生成一个MMO的商店界面，有商品图标的";
const fenced = (data: unknown) => "已规划。\n```assetclean-actions\n" + JSON.stringify({ actions: data }) + "\n```";

describe("画布指令协议、素材交付与故障恢复", () => {
  it("只执行完整合法的一组指令，截断和未知动作不能被展示或部分执行", () => {
    const full = fenced([{ type: "create_shop" }]);
    for (const raw of [full.slice(0, -3), full.slice(0, -8), full + full, full + "{}", fenced([]),
      fenced([{ type:"create_shop" },{type:"unknown"}]), fenced([{ type:"create_frame",nodes:[] }]),
      fenced([{ type:"create_frame",nodes:Array.from({length:321},()=>({kind:"image"})) }])]) {
      const parsed = extractAgentEnvelope(raw);
      expect(parsed.invalid).toBe(true);
      expect(parsed.actions).toEqual([]);
      expect(parsed.displayText).not.toContain("actions");
    }
    expect(extractAgentEnvelope(full).displayText).toBe("已规划。");
    expect(readCanvasPlan('这是一段配置\n```json\n{"width":1}\n```').kind).toBe("text");
    expect(readCanvasPlan('{"actions":[{"type":"create_shop"}]}').kind).toBe("plan");
  });

  it("手输商店展开真实图标、价格和可编辑控件，不能让模型指定任意远程贴图", () => {
    expect(canvasIntent(text)).toBe("shop");
    expect(canvasIntent("如何生成一个商店？")).toBe("chat");
    expect(canvasIntent("把商店标题改为星海集市")).toBe("edit");
    for (const input of [text, "生成竖屏冰川商店", "设计 1920x1080 商城", "生成 1024×768 商店"]) {
      const frame = shopFrame({ items: [{ icon: "https://example.test/tracker", name: "x" }] }, input);
      const cards = frame.nodes.filter(n => n.name.startsWith("goods_"));
      expect(cards).toHaveLength(12);
      expect(new Set(cards.map(card => card.children?.[1]?.art)).size).toBe(12);
      for (const card of cards) {
        expect(card.children?.some(n => n.kind === "button" && n.text === "购买")).toBe(true);
        expect(card.children?.[1]?.art?.split(":")[1]).toBeOneOf(SHOP_ICONS);
        for (const node of card.children ?? []) {
          expect(node.x).toBeGreaterThanOrEqual(card.x - 1);
          expect(node.y).toBeGreaterThanOrEqual(card.y - 1);
          expect(node.x + node.width).toBeLessThanOrEqual(card.x + card.width + 1);
          expect(node.y + node.height).toBeLessThanOrEqual(card.y + card.height + 1);
        }
      }
    }
  });

  it("显式商品数量和尺寸在请求前校验，不裁掉高位数，也不静默补成十二件", () => {
    for (const count of ["六", "6"]) {
      const frame = shopFrame({}, "生成有" + count + "件商品的商店");
      expect(frame.nodes.filter(node => node.name.startsWith("goods_"))).toHaveLength(6);
    }
    expect(() => shopFrame({}, "生成有20件商品的商店")).toThrow("1 到 12");
    expect(() => shopFrame({}, "10000×800 商店")).toThrow("4096");
  });

  it("改价仅定位选中的画板，取消和项目变化时不提交，不给出成功提示", async () => {
    const project = createFreeformProject();
    const shop = (id: string) => ({ ...createNode("container"), id, children: [
      {...createNode("text"), id: id + "_title", name: "txt_shop_title"},
      {...createNode("text"), id: id + "_price", name: "txt_price_01", text: "280"},
      {...createNode("image"), id: id + "_icon", name: "sp_shop_icon_01"},
    ]});
    project.root.children=[shop("old"), shop("new")];
    project.frameMeta={old:{backgroundColor:"#112233"},new:{backgroundColor:"#223344"}};
    const ctx = {project,selection:["new"],commit:vi.fn(),commitCanvas:vi.fn(()=>false),notify:vi.fn()} as unknown as AiContext;
    const edit = shopEdit(ctx,"把第一个商品价格改为 88")!;
    expect(edit.targetIds).toEqual(["new_price"]);
    expect(shopEdit(ctx, "请把第1件商品的价格改为 0")?.text).toBe("0");
    for (const price of ["100000", "-7", "1.2"]) {
      expect(() => shopEdit(ctx, "把第1件商品价格改为" + price)).toThrow("整数");
    }
    expect(shopEdit(ctx, "别把商店标题改为测试")).toBeUndefined();
    expect(() => shopEdit({ ...ctx, selection: ["old", "new"] }, "把商店标题改为测试")).toThrow("一块");
    expect(() => shopEdit({ ...ctx, selection: [] }, "把第一个商品价格改为 88")).toThrow("一块");
    expect(shopIcons(project.root.children[1]!)).toHaveLength(1);
    const c = new AbortController();
    c.abort();
    await expect(applyCanvasAgentActions(ctx,[edit],c.signal)).rejects.toThrow();
    expect(ctx.commitCanvas).not.toHaveBeenCalled();
    await expect(applyCanvasAgentActions(ctx,[edit])).rejects.toThrow("场景发生");
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(project.root.children[1]?.children[1]?.text).toBe("280");
  });

  it("自然语言明确区分咨询、界面生成与需确认的图片请求", () => {
    expect(artIntent(text,false)).toBeUndefined();
    expect(artIntent("怎样去背景？",true)).toBeUndefined();
    expect(artIntent("绘制商品图标",true)).toBe("sheet");
    expect(artIntent("生成一张红宝石图标",false)).toBe("generate");
    expect(artIntent("生成一张红宝石图标",true)).toBe("generate");
    expect(artIntent("生成一个商品图标",true)).toBe("generate");
    expect(artIntent("把选中的商品图标换成蓝色",true)).toBe("recolor");
    expect(artIntent("重新生成 12 个商品图标",true)).toBe("sheet");
    expect(artIntent("帮我把选中图片抠图",false)).toBe("matting");
    expect(artIntent("把选中图标改成蓝色",false)).toBe("recolor");
    expect(artIntent("帮我换皮",false)).toBeUndefined();
    expect(artIntent("把选中的这张图换成冰晶风格",false)).toBe("reskin");
    expect(artIntent("再做一个有商品图标的商店",true)).toBeUndefined();
    expect(artIntent("再生成一个冰川商城，有图标",true)).toBeUndefined();
    expect(artIntent("给商品重新生成一套图标",true)).toBe("sheet");
    expect(canvasIntent("制作带商品图标的商店")).toBe("shop");
    expect(canvasIntent("帮我生成商店，只要建议，先别动手")).toBe("chat");
    expect(canvasIntent("如何把第一个商品价格改为 88")).toBe("chat");
    expect(matchesCanvasRequest("如何删除选中图层？",[{type:"update_selected",delete:true}])).toBe(false);
    expect(matchesCanvasRequest("将选中项居中，不能删除",[{type:"update_selected",delete:true}])).toBe(false);
    expect(matchesCanvasRequest("把按钮改成金色",[{type:"create_shop"}])).toBe(false);
    expect(matchesCanvasRequest("把标题加粗",[{type:"update_selected",bold:true}])).toBe(true);
    expect(matchesCanvasRequest("把标题加粗",[{type:"align_selected",mode:"center"}])).toBe(false);
    expect(matchesCanvasRequest("把标题加粗",[{type:"update_frame",width:512}])).toBe(false);
    expect(matchesCanvasRequest("不要加粗选中文字",[{type:"update_selected",bold:true}])).toBe(false);
    expect(matchesCanvasRequest("把标题加粗",[{type:"add_nodes",nodes:[{kind:"text"}]}])).toBe(false);
    expect(matchesCanvasRequest("删除选中元素",[{type:"update_selected",delete:true}])).toBe(true);
  });

  it("拒绝类型错误、越界或让目标清单失效的动作，不抛解析异常", () => {
    for (const action of [
      {type:"update_selected",targetNames:[null],text:"a"},
      {type:"update_selected",text:123},
      {type:"update_selected",delete:false},
      {type:"add_nodes",nodes:[{kind:{toString:1}}]},
      {type:"create_frame",nodes:[{kind:"text",x:1e100}]},
      {type:"align_selected",mode:{toString:"bad"}},
      {type:"create_shop",items:[null]},
      {type:"create_shop",items:[{icon:"bag",price:-5}]},
      {type:"create_shop",items:[{icon:"https://example.test/not-an-icon"}]},
      {type:"create_frame",nodes:[{kind:"image",fill:"url(invalid)"}]},
      {type:"update_selected",width:0},
      {type:"update_selected",opacity:42},
    ]) expect(readCanvasPlan(fenced([action])).kind).toBe("invalid");
  });

  it("选区为空、重名冲突、跨目标不完整、目标锁定时整组不写入", async () => {
    const project = createFreeformProject();
    project.root.children=["first","second"].map(id=>({...createNode("text"),id,name:"同名",text:"旧文案"}));
    const ctx = { project, selection:[], commit:vi.fn(), commitCanvas:vi.fn(()=>true), notify:vi.fn(), select:vi.fn() } as unknown as AiContext;
    const change = {type:"update_selected" as const, text:"新文案"};
    await expect(applyCanvasAgentActions(ctx,[change])).rejects.toThrow("选中");
    await expect(applyCanvasAgentActions(ctx,[{...change,targetNames:["同名"]}])).rejects.toThrow("重名");
    await expect(applyCanvasAgentActions(ctx,[{...change,targetIds:["first","missing"]}])).rejects.toThrow("目标");
    await expect(applyCanvasAgentActions(ctx,[{...change,targetIds:["first"]},{type:"align_selected",mode:"left"}])).rejects.toThrow("选中");
    ctx.selection = ["first"];
    project.lockedIds = ["first"];
    await expect(applyCanvasAgentActions(ctx,[{type:"align_selected",mode:"top"}])).rejects.toThrow("锁定");
    expect(ctx.commitCanvas).not.toHaveBeenCalled();
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(project.root.children.map(n=>n.text)).toEqual(["旧文案","旧文案"]);
  });

  it("切分 4×3 PNG，空格或连体图标不能被静默塞回画布", () => {
    expect(gridSize(12)).toEqual({cols:4,rows:3});
    const width=400,height=300;
    const data=new Uint8ClampedArray(width*height*4).fill(255);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if(x%100>18 && x%100<78 && y%100>16 && y%100<73)data[(y*width+x)*4]=0;
    }
    const source={data,width,height};
    expect(splitSheet(source,12)).toHaveLength(12);
    for(let y=0;y<height;y++)data.fill(255,y*width*4,(y*width+100)*4);
    expect(()=>splitSheet(source,12)).toThrow();
    data.fill(255);
    for(let y=12;y<height-12;y++)for(let x=12;x<width-12;x++)data[(y*width+x)*4]=0;
    expect(()=>splitSheet(source,12)).toThrow("间隙");
  });
});
