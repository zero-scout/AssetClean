/**
 * 官网子页面的 id（纯数据，没有依赖）：路由解析（router.ts）、文档中心（pages-more.tsx 的 DOCS）和页面元信息（routes.ts）共用这一份，
 * 增删章节时三处会被类型检查对齐。
 */
export const DOC_IDS = ["start", "editor", "naming", "skin", "ai", "cloud", "mcp", "cli", "package", "limits"] as const;
export type DocId = (typeof DOC_IDS)[number];

export const ENGINE_IDS = ["cocos", "cocos2x", "unity", "godot", "unreal"] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export const LEARN_IDS = ["naming", "faq"] as const;
export type LearnId = (typeof LEARN_IDS)[number];
