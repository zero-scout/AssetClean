import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useConfirm } from "@ui";
import { onBeforeSignOut, useAccount } from "../account/api";
import { safeFileStem } from "../model";
import { makeDefaultDoc, type VfxFileDoc, type VfxNotify } from "./composable-graph";
import { BUILTIN_VFX_TEMPLATES, validateVfxFile, type VfxTemplateEntry } from "./sdk";
import {
  TenantVfxStore, chooseDefaultScopeMode, resolveCloudProjectLink, type CloudProjectLinkInfo,
  type SaveStatusCallback, type VfxBootstrapData, type VfxTenantScopeMode, type VfxWorkspaceFileMeta,
} from "./tenant-fs";

const defaultDoc = () => makeDefaultDoc(BUILTIN_VFX_TEMPLATES[0]);

function availablePath(name: string, files: VfxWorkspaceFileMeta[]) {
  const stem = safeFileStem(name);
  let path = stem + ".vfx.json";
  for (let i = 2; files.some(f => f.path === path); i++) path = stem + "_" + i + ".vfx.json";
  return path;
}

async function loadDocument(store: TenantVfxStore, path: string) {
  const file = await store.readFile(path) as VfxFileDoc;
  if (!validateVfxFile(file).ok || !Array.isArray(file.graph.wires) || !file.stage) {
    throw new Error(`“${path}”不是有效的特效工程，原文件未更改。`);
  }
  return file;
}

export function useVfxWorkspace(localProjectId: string | undefined, notify: VfxNotify, canLeaveRef?: Ref<() => Promise<boolean>>) {
  const { user } = useAccount();
  const askConfirm = useConfirm();
  const storeRef = useRef<TenantVfxStore | null>(null);
  if (!storeRef.current) storeRef.current = new TenantVfxStore({ localProjectId });
  const [cloudProjectInfo, setCloudProjectInfo] = useState<CloudProjectLinkInfo | null>(null);
  const [bootstrap, setBootstrap] = useState<VfxBootstrapData | null>(null);
  const scopeMode = bootstrap?.scope.mode ?? "local";
  const [activePath, setActivePath] = useState("default.vfx.json");
  const [doc, setDoc] = useState(defaultDoc);
  const docRef = useRef(doc);
  const pathRef = useRef(activePath);
  const [saveState, setSaveState] = useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<VfxFileDoc[]>([]);
  const [redoStack, setRedoStack] = useState<VfxFileDoc[]>([]);
  const switching = useRef(false);
  const [loading, setLoading] = useState(true);

  const activate = useCallback((path: string, file: VfxFileDoc) => {
    docRef.current = file;
    setDoc(file);
    pathRef.current = path;
    setActivePath(path);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedNodeId(file.graph.nodes[0]?.id ?? null);
    setSaveState("idle");
  }, []);

  const onStatus = useCallback<SaveStatusCallback>((path, state, message, saved) => {
    if (path !== pathRef.current) return;
    setSaveState(state);
    if (saved) {
      setBootstrap(current => current && {
        ...current, files: current.files.some(f => f.path === path)
          ? current.files.map(f => f.path === path ? saved : f)
          : [...current.files, saved],
      });
    }
    if (state === "error") notify("warn", `未能保存，已保留当前编辑。请重试。 ${message ?? ""}`);
  }, [notify]);

  const canLeave = useCallback(async () => {
    if (switching.current) {
      notify("info", "正在切换工程，请稍后再试。");
      return false;
    }
    return storeRef.current!.flushPendingSaves();
  }, [notify]);
  useImperativeHandle(canLeaveRef, () => canLeave, [canLeave]);

  useEffect(() => {
    const flush = () => { if (document.hidden) void storeRef.current?.flushPendingSaves(); };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!storeRef.current?.hasPendingSaves) return;
      event.preventDefault();
      event.returnValue = true;
      void storeRef.current.flushPendingSaves();
    };
    const off = onBeforeSignOut(() => { void storeRef.current?.flushPendingSaves(); });
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      off();
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("beforeunload", beforeUnload);
      void storeRef.current?.flushPendingSaves();
    };
  }, []);

  // 列表和首文件均加载成功后才替换工作区。不能把上一个库的文档留在空库里。
  const loadScope = useCallback(async (mode: VfxTenantScopeMode, cloudId?: string, signal?: AbortSignal) => {
    const store = new TenantVfxStore({ mode, localProjectId, cloudProjectId: cloudId });
    const data = await store.bootstrap();
    const first = data.files.find(f => !f.isFolder);
    let file: VfxFileDoc | undefined;
    if (first) {
      try {
        file = await loadDocument(store, first.path);
      } catch (error) {
        if (!signal) throw error;
        if (!signal.aborted) notify("warn", error instanceof Error ? error.message : "无法读取首个特效工程。");
      }
    }
    if (signal?.aborted) return;
    storeRef.current = store;
    if (cloudId && mode !== "local") {
      const available = mode === "project" || data.scope.projectLibraryAvailable;
      setCloudProjectInfo(link => link?.cloudProjectId === cloudId ? { ...link, projectLibraryAvailable: available } : link);
    }
    setBootstrap(data);
    activate(file && first ? first.path : availablePath("default", data.files), file ?? defaultDoc());
  }, [activate, localProjectId, notify]);

  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const init = async () => {
      const link = await resolveCloudProjectLink(localProjectId);
      if (signal.aborted) return;
      setCloudProjectInfo(link);
      // 成员自己的套餐不能代表项目主人的权限，非主人先从个人库查询共享状态。
      const mode = chooseDefaultScopeMode({ signedIn: Boolean(user), cloudProject: link, ownerPlan: link?.role === "owner" ? user?.plan : undefined });
      try {
        await loadScope(mode, link?.cloudProjectId, signal);
      } catch (error) {
        if (signal.aborted) return;
        if (mode === "local") throw error;
        await loadScope("local", undefined, signal);
        if (!signal.aborted) notify("warn", "云端特效库暂不可用，已打开本机库。");
      }
      if (!signal.aborted) initialized.current = true;
    };
    void init().catch(error => {
      if (!signal.aborted) notify("warn", error instanceof Error ? error.message : "加载特效工作区失败");
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [loadScope, localProjectId, user?.id, user?.plan, notify]);

  const refreshWorkspace = async () => {
    const store = storeRef.current!;
    try {
      const data = await store.bootstrap();
      if (storeRef.current === store) setBootstrap(data);
    } catch (error) {
      notify("warn", error instanceof Error ? error.message : "刷新特效列表失败");
    }
  };

  async function switchAfterSave(change: (store: TenantVfxStore) => Promise<void>) {
    if (loading || switching.current) return;
    switching.current = true;
    setLoading(true);
    const store = storeRef.current!;
    try {
      if (await store.flushPendingSaves()) await change(store);
    } catch (error) {
      notify("warn", error instanceof Error ? error.message : "切换特效工程失败");
    } finally {
      switching.current = false;
      setLoading(false);
    }
  }

  const switchScope = async (next: VfxTenantScopeMode) => {
    if (next === scopeMode && bootstrap) return;
    if (next !== "local" && !user) return notify("warn", "请先登录后再切换到云端特效库");
    if (next === "project" && !cloudProjectInfo?.cloudProjectId) return notify("warn", "当前项目尚未转为云端项目，无法使用项目团队特效库");
    await switchAfterSave(async () => {
      await loadScope(next, cloudProjectInfo?.cloudProjectId);
      initialized.current = true;
      notify("ok", `已切换到${next === "local" ? "本机离线" : next === "personal" ? "个人云端" : "项目团队"}特效库`);
    });
  };

  const pushUndoSnapshot = useCallback(() => {
    if (!bootstrap?.scope.writable || switching.current) return;
    const snapshot = structuredClone(docRef.current);
    setUndoStack(stack => [...stack.slice(-49), snapshot]);
    setRedoStack([]);
  }, [bootstrap]);

  const commit = useCallback((file: VfxFileDoc) => {
    docRef.current = file;
    setDoc(file);
    setSaveState("dirty");
    storeRef.current!.scheduleSave(activePath, file, onStatus);
  }, [activePath, onStatus]);

  const mutateDoc = useCallback((update: (previous: VfxFileDoc) => VfxFileDoc, recordHistory = true) => {
    if (switching.current || !bootstrap || activePath !== pathRef.current || scopeMode !== storeRef.current!.scopeMode) return;
    if (!bootstrap.scope.writable) return notify("warn", "当前项目为只读成员权限，仅可预览与导出，无法保存修改");
    const next = update(docRef.current);
    if (recordHistory) pushUndoSnapshot();
    commit(next);
  }, [activePath, bootstrap, commit, notify, pushUndoSnapshot, scopeMode]);

  const handleUndo = () => {
    if (switching.current || !bootstrap?.scope.writable || !undoStack.length) return;
    setRedoStack([...redoStack, docRef.current]);
    setUndoStack(undoStack.slice(0, -1));
    commit(undoStack.at(-1)!);
  };

  const handleRedo = () => {
    if (switching.current || !bootstrap?.scope.writable || !redoStack.length) return;
    setUndoStack([...undoStack, docRef.current]);
    setRedoStack(redoStack.slice(0, -1));
    commit(redoStack.at(-1)!);
  };

  const save = async () => {
    if (switching.current || !bootstrap?.scope.writable) return;
    const store = storeRef.current!;
    if (store.hasConflict(activePath)) {
      if (!await askConfirm({ title: "另存特效副本？", message: "原工程在别处被修改或删除。本次编辑将保存为独立副本。", confirmLabel: "另存副本" })) return;
      switching.current = true;
      setLoading(true);
      try {
        const path = availablePath(doc.name + "_副本", (await store.bootstrap()).files);
        const copy = { ...docRef.current, name: path.slice(0, -".vfx.json".length) };
        if (await store.saveConflictCopy(activePath, path, copy)) {
          activate(path, copy);
          await refreshWorkspace();
          notify("ok", `已保存副本「${copy.name}」。`);
        }
      } catch (error) {
        notify("warn", error instanceof Error ? error.message : "无法保存副本，请重试。");
      } finally {
        switching.current = false;
        setLoading(false);
      }
      return;
    }
    if (await store.saveNow(activePath, docRef.current, onStatus)) notify("ok", "特效工程已保存。");
  };

  const handleOpenFile = (path: string) => switchAfterSave(async store => {
    if (path !== activePath) activate(path, await loadDocument(store, path));
  });

  const createFile = (template?: VfxTemplateEntry) => switchAfterSave(async store => {
    const name = template?.name ?? "新特效";
    const file = makeDefaultDoc(template);
    const existing = (await store.bootstrap()).files;
    const path = availablePath(name, existing);
    if (store.writable) {
      file.name = path.slice(0, -".vfx.json".length);
      await store.writeFile(path, file);
      await refreshWorkspace();
    } else if (!template) {
      return notify("warn", "当前特效库为只读，无法新建文件。");
    }
    activate(path, file);
    notify("ok", store.writable ? `已新建特效文件「${file.name}」` : `正在预览「${name}」`);
  });

  const handleDelete = async (path: string) => {
    if (!bootstrap?.scope.writable) return;
    if (!await askConfirm({ title: "删除特效工程？", message: `将永久删除“${path}”，此操作无法恢复。`, confirmLabel: "删除工程", variant: "danger" })) return;
    await switchAfterSave(async store => {
      await store.deleteEntry(path, bootstrap?.files.find(file => file.path === path));
      const remaining = (bootstrap?.files ?? []).filter(f => f.path !== path);
      setBootstrap(data => data && { ...data, files: remaining });
      if (activePath !== path) return;
      activate(availablePath("default", remaining), defaultDoc());
      const other = remaining.find(f => !f.isFolder);
      if (other) activate(other.path, await loadDocument(store, other.path));
    });
  };

  return {
    storeRef, cloudProjectInfo, scopeMode, bootstrap, activePath, doc, saveState,
    loading, selectedNodeId, setSelectedNodeId, undoStack, redoStack, refreshWorkspace, switchScope,
    pushUndoSnapshot, mutateDoc, handleUndo, handleRedo, handleOpenFile, createFile, handleDelete, save,
  };
}
