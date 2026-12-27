import { createNode, createProject, type StudioProject, type UiNode } from "../model";
import { assetUsers, effectiveLockedIds } from "../editor/ai/nodes";
import { revokeProjectUrls } from "../project-lifecycle";
import { voyageAnimations, voyageAssets, type Skin } from "./voyageArt";
import type { SampleSheets } from "./voyageSheets";

const sizes: Record<string, [number, number]> = {
  "七日签到弹窗": [1280, 720], "商城": [1280, 720], "大厅主界面": [1920, 1080],
  "背包": [1280, 720], "结算界面": [720, 1280], "设置面板": [1280, 720],
};

const scenes = new Map([
  ["大厅主界面", "lobby"], ["七日签到弹窗", "signin"], ["商城", "market"],
  ["背包", "bag"], ["设置面板", "settings"], ["结算界面", "result"],
]);

const ink = "#142943", white = "#fff9e7", muted = "#c6daee", gold = "#ffda88", aqua = "#82f5ef";
type Frame = UiNode["frame"];
const box = (x: number, y: number, width: number, height: number): Frame => ({ x, y, width, height });

// 同一模板的节点与贴图使用相同的路径，切换皮肤只更换像素内容。
export function voyageLayout(name: string) {
  const [width, height] = sizes[name]!;
  const project = createProject(name, width, height);
  project.root.id = "voyage_canvas_" + scenes.get(name);
  const keys = new Set<string>();
  function art(key: string) {
    keys.add(key);
    return "voyage_" + key;
  }
  function node(kind: UiNode["kind"], name: string, frame: Frame, props: Partial<UiNode>): UiNode {
    return { ...createNode(kind), id: "voyage_" + name, name, frame, ...props };
  }
  const img = (key: string, frame: Frame, id = key) => node("image", id, frame, { assetId: art(key) });
  const icon = (key: string, x: number, y: number, size: number, id = key) => img(key, box(x,y,size,size), id);
  const group = (id: string, frame: Frame, children: UiNode[]) => node("container", id, frame, { children });
  function label(id: string, text: string, frame: Frame, fontSize: number, color = white, align: "left" | "center" | "right" = "center") {
    return node("text", id, frame, { text, textStyle: { fontSize, color, horizontalAlign: align, verticalAlign: "center", bold: true } });
  }
  function button(id: string, text: string, frame: Frame, size = 23, key = "primary") {
    const bright = ["primary","light"].includes(key);
    return node("button", "btn_" + id, frame, {
      text, assetId: art(key), buttonStates: { pressedAssetId: art(bright ? "pressed" : key === "slot" ? "panel" : "slot"), hoverAssetId: art(bright ? (key === "light" ? "primary" : "light") : "active"), disabledAssetId: art("disabled") },
      textStyle: { fontSize: size, bold: true, color: bright ? ink : white, horizontalAlign: "center", verticalAlign: "center" },
    });
  }

  const layers = project.root.children;
  layers.push(img("sky",box(0,0,width,height),"bg_sky"));
  if (name === "大厅主界面") {
    layers.push(
      icon("port",1004,76,850), icon("ship",762,228,240), img("deck",box(0,0,1920,1080)),
      icon("captain",0,128,952), icon("chest",748,742,244),
      img("panel",box(70,32,404,110),"profile"),
      label("player","星港船长",box(183,38,260,48),34,white,"left"),
      label("level","Lv. 32",box(184,84,104,42),24,gold,"left"),
      img("track",box(284,97,152,18),"exp_track"), img("fill",box(285,98,114,16),"exp_fill"),
      icon("avatar",29,18,144), icon("avatar_frame",29,18,144),
      img("panel",box(1140,24,645,66),"currencies"),
      button("settings","⚙",box(1810,22,76,72),38,"panel"),
      img("panel",box(22,946,704,120),"navigation"),
    );
    ["coin","gem","energy"].forEach((item,i) => {
      const x = 1164 + i*210;
      layers.push(icon(item,x,24,64),label(item+"_value",["128,560","3,280","45/60"][i]!,box(x+65,26,132,60),29));
    });
    ["calendar","bag","shop","mail"].forEach((item,i) => {
      const x = 48 + i*166;
      layers.push(group("nav_"+item,box(x,910,155,146),[
        icon(item,x+29,910,98),label("nav_label_"+item,["签到","背包","商城","邮件"][i]!,box(x,1007,155,42),28),
      ]));
    });
    layers.push(
      button("adventure","　 冒险模式",box(1274,780,308,91),34,"light"),icon("compass",1283,771,106),
      button("arena","　竞技场",box(1583,780,300,91),34,"panel"),icon("trophy",1605,786,78),
      button("start","开始冒险  »",box(1274,890,609,139),62),
    );
    art("open"); art("star");
  } else {
    layers.push(img("shade",box(0,0,width,height)));
    if (name === "结算界面") {
      for (const victory of [true,false]) {
        const id = victory ? "victory" : "defeat";
        const result = group(id,box(52,104,616,1080),[
          img(victory ? "panel" : "danger",box(52,198,616,986),id+"_panel"),
          icon(victory ? "trophy" : "compass",238,104,244,id+"_badge"),
          label(id+"_title",victory ? "航行胜利" : "航行失败",box(76,352,568,94),64,gold),
          label(id+"_route","第 03 航段   ·   云海灯塔",box(76,463,568,48),28),
          ...[0,1,2].map(i => ({ ...icon("star",186+i*116,537,116,id+"_star_"+i), opacity: victory ? 1 : .26 })),
          label(id+"_exp",victory ? "船长经验   + 240" : "船长经验   + 30",box(76,680,568,46),28,aqua),
          img("track",box(138,742,444,24),id+"_track"),img("fill",box(138,742,victory ? 352 : 182,24),id+"_progress"),
          ...["coin","gem","chest"].flatMap((key,i) => [
            icon(key,140+i*166,808,108,id+"_"+key),
            label(id+"_count_"+i,(victory ? ["× 1,200","× 30","× 1"] : ["× 100","× 0","× 0"])[i]!,box(120+i*166,928,148,44),25),
          ]),
          button(id+"_home","返回大厅",box(96,1036,246,86),28,"light"),
          button(id+"_retry",victory ? "下一航段" : "重新挑战",box(368,1036,250,86),28),
        ]);
        result.visible = victory;
        layers.push(result);
      }
    } else {
      layers.push(img("panel",box(72,52,1136,616),"bg_panel"),icon("compass",104,74,72,"header_compass"),
        button("close","×",box(1117,80,58,56),31,"slot"));
      const title = label("title_text",name === "七日签到弹窗" ? "星港七日签到" : name,box(190,76,396,68),34,white,"left");
      if (name === "七日签到弹窗") {
        const icons = ["coin","gem","energy","potion","scope","hat","open"];
        const prizes = ["金币 ×500","钻石 ×30","体力 ×60","星露药剂","远航望镜","船长帽","航海宝箱"];
        layers.push(group("grid_rewards",box(114,197,1052,280),icons.map((key,i) => {
          const x = 114 + i * 152, id = "day" + (i+1);
          return group("slot_"+id+(i===1 ? "_active" : ""),box(x,197,140,280),[
            img(i===1 ? "active" : "slot",box(x,197,140,280),"sp_"+id),
            label("txt_"+id,"第 "+(i+1)+" 天",box(x,215,140,34),19,i===1 ? aqua : muted),
            icon(key,x+18,258,104,"ic_"+id),
            label("txt_reward_"+id,prizes[i]!,box(x,370,140,36),19),
            label("txt_state_"+id,i===0 ? "已领取" : i===1 ? "今日可领" : i===6 ? "累计奖励" : "待解锁",box(x,418,140,30),16,i<2 ? aqua : muted),
          ]);
        })),button("claim","立即领取",box(486,528,308,82),29),title,
        label("subtitle_text","连续签到七天，领取航海宝箱",box(605,88,470,46),21,gold,"right"));
      } else if (name === "商城") {
        layers.push(title,icon("coin",888,81,56),label("balance","128,560",box(946,88,136,42),25,gold));
        ["精选","道具","补给"].forEach((text,i)=>layers.push(button("category_"+i,text,box(116,191+i*96,192,72),22,i ? "slot" : "light")));
        ["potion","energy","scope","hat","ship","open"].forEach((key,i)=>{
          const x = 338 + (i%3)*280, y = 174 + Math.floor(i/3)*230;
          layers.push(group("item_"+i,box(x,y,264,218),[
            img("slot",box(x,y,264,218),"card_"+i),icon(key,x+80,y+8,104),
            label("item_name_"+i,["星露药剂","体力补给","远航望镜","船长帽","白帆飞艇","航海宝箱"][i]!,box(x,y+110,264,32),19),
            button("buy_"+i,"　"+[80,120,360,500,1280,980][i],box(x+42,y+150,180,52),19),icon("coin",x+68,y+157,36,"cost_"+i),
          ]));
        });
      } else if (name === "背包") {
        layers.push(title,label("capacity","已使用   12 / 60",box(820,84,252,48),22,muted,"right"));
        ["scope","hat","potion","ship","compass","chest","gem","energy","mail","bag","star","coin"].forEach((key,i)=>{
          const x = 118 + i%4*151, y = 176 + Math.floor(i/4)*151;
          layers.push(group("slot_"+i,box(x,y,138,138),[
            img(i===0 ? "active" : i%3===0 ? "danger" : "slot",box(x,y,138,138),"quality_"+i),
            icon(key,x+22,y+10,94),label("quantity_"+i,"× "+[1,1,8,1,2,5,32,4,9,1,6,98][i],box(x+36,y+97,84,30),17,white,"right"),
          ]));
        });
        layers.push(img("slot",box(754,176,402,440),"detail"),icon("scope",862,191,186,"detail_icon"),
          label("item_name","远航望镜",box(760,377,390,52),30,gold),
          label("description","稀有装备   ·   视野 + 12%",box(760,438,390,40),21,muted),
          button("equip","装  备",box(832,514,246,68),25));
      } else {
        layers.push(title);
        ["背景音乐","音效音量","画面质量","航行提醒"].forEach((text,i)=>{
          const y = 175 + i * 80;
          layers.push(label("option_"+i,text,box(162,y,240,60),24,white,"left"));
          if (i < 2) {
            const w = i ? 304 : 456;
            layers.push(img("track",box(450,y+19,570,22),"track_"+i),img("fill",box(450,y+19,w,22),"fill_"+i),
              icon("compass",425+w,y+5,50,"knob_"+i),label("volume_"+i,i ? "53%" : "80%",box(1030,y,88,60),20));
          } else if (i === 2) {
            ["流畅","均衡","高清"].forEach((v,j)=>layers.push(button("quality_"+j,v,box(450+j*196,y,182,60),20,j===2 ? "light" : "slot")));
          } else {
            layers.push(img("active",box(450,y,116,60),"switch"),icon("star",506,y+3,54,"switch_knob"),
              label("status","已开启",box(584,y,150,60),20,aqua,"left"));
          }
        });
        layers.push(button("reset","恢复默认",box(356,533,260,78),24,"light"),button("confirm","确认设置",box(658,533,260,78),24));
        const dialog = group("confirm_dialog",box(0,0,1280,720),[
          img("shade",box(0,0,1280,720),"dialog_shade"),img("panel",box(336,188,608,344),"dialog_panel"),
          label("question","恢复默认设置？",box(356,246,568,78),32),
          button("cancel","取消",box(395,380,228,74),24,"light"),button("accept","确认",box(657,380,228,74),24),
        ]);
        dialog.visible = false;
        layers.push(dialog);
      }
    }
  }
  return { project, keys: [...keys] };
}

export async function createTemplateProject(name: string, skin: Skin = "sunny", sample?: SampleSheets): Promise<StudioProject> {
  const { project, keys } = voyageLayout(name);
  const { assets, canvases } = await voyageAssets(keys, skin, project.canvas.height > project.canvas.width, sample);
  project.assets = assets;
  if (name === "大厅主界面") {
    try {
      project.animations = await voyageAnimations(canvases, sample?.slash, sample?.signal);
    } catch (error) {
      revokeProjectUrls(project);
      throw error;
    }
  }
  return project;
}

// AI 原位写回会保留文件名和 id，仅对与原始模板内容一致的资源换皮。
async function sameImage(a?: Blob, b?: Blob) {
  if (!a || !b || a.size !== b.size) return false;
  const [left, right] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const bytes = new Uint8Array(right);
  return new Uint8Array(left).every((value, i) => value === bytes[i]);
}

export async function reskinVoyage(project: StudioProject, skin: Skin): Promise<StudioProject> {
  const name = [...scenes].find(([, key]) => project.root.id === "voyage_canvas_" + key)?.[0];
  if (!name) throw new Error("无法识别星港模板");
  const original = await createTemplateProject(name, skin === "sunny" ? "glacier" : "sunny");
  const locked = effectiveLockedIds(project);
  const users = assetUsers(project);
  let source: StudioProject | undefined;
  let next: StudioProject | undefined;
  try {
    const target = source = await createTemplateProject(name, skin);
    const assets = await Promise.all(project.assets.map(async asset => {
      if ([...users.get(asset.id) ?? []].some(id => locked.has(id))) return asset;
      const match = target.assets.find(a => a.id === asset.id && a.fileName === asset.fileName);
      if (!match || !await sameImage(asset.blob, original.assets.find(a => a.id === asset.id)?.blob)) return asset;
      const updated = { ...asset, blob: match.blob, previewUrl: match.previewUrl, mimeType: match.mimeType, width: match.width, height: match.height };
      delete updated.contentHash;
      return updated;
    }));
    const animations = project.animations && await Promise.all(project.animations.map(async anim => {
      const base = original.animations?.find(a => a.id === anim.id && a.id !== "slash");
      const match = target.animations?.find(a => a.id === anim.id);
      if (!base || !match || base.frames.length !== anim.frames.length) return anim;
      const unchanged = await Promise.all(anim.frames.map((frame, i) => sameImage(frame.blob, base.frames[i]?.blob)));
      return unchanged.every(Boolean) ? { ...anim, frames: match.frames } : anim;
    }));
    next = { ...project, assets, animations };
    return next;
  } finally {
    revokeProjectUrls(original);
    revokeProjectUrls(source, next);
  }
}
