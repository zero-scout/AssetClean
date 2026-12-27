import { useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog } from "@ui";
import type { StudioProject } from "../model";
import type { Route } from "../router";
import { revokeProjectUrls } from "../project-lifecycle";
import { EditorChunk } from "../route-chunks";
import { createStarportSampleProject, type TemplateChoice } from "./SampleProject";

export function useSampleLoader(route: Route) {
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<{ title: string; retry?: () => void }>();

  function cancel() {
    active.current?.abort();
    active.current = null;
    setState(undefined);
  }
  useLayoutEffect(() => cancel, [route]);

  async function open(prepare: () => Promise<boolean>, ready: (project: StudioProject, id: string) => void, template?: TemplateChoice) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    let sample: StudioProject | undefined;
    let timer: number | undefined;
    signal.addEventListener("abort", () => {
      window.clearTimeout(timer);
      if (sample) revokeProjectUrls(sample);
    }, { once: true });
    function fail() {
      if (signal.aborted) return;
      controller.abort();
      active.current = null;
      setState({ title: "暂时无法打开", retry: () => void open(prepare, ready, template) });
    }
    try {
      if (!(await prepare()) || signal.aborted) return;
      setState({ title: template ? `正在打开「${template.name}」` : "正在打开《星港七日签到》" });
      timer = window.setTimeout(fail, template?.name === "大厅主界面" ? 60000 : 28000);
      const [{ newProjectId }] = await Promise.all([
        import("../workbench/storage"),
        EditorChunk.preload().then(() => {
          if (!EditorChunk.isReady()) throw new Error("编辑器加载中断");
        }),
        createStarportSampleProject(signal, template).then(project => {
          if (signal.aborted) revokeProjectUrls(project);
          else sample = project;
        }),
      ]);
      if (signal.aborted || !sample) return;
      ready(sample, newProjectId());
      sample = undefined;
    } catch {
      fail();
    } finally {
      if (active.current === controller) cancel();
    }
  }

  const loading = !!state && !state.retry;
  const dialog = state && (
    <Dialog size="sm" title={state.title} onClose={cancel}
      footer={<>
        <Button onClick={cancel}>取消</Button>
        {!loading && <Button variant="primary" onClick={state.retry}>重试</Button>}
      </>}>
      <p role={loading ? "status" : "alert"}>{loading
        ? "正在加载示例画面和图层，取消后不会新建项目。"
        : <>示例素材或编辑器未能加载完成。请重试，或<a href="" data-reload>重新加载</a>页面。</>}</p>
    </Dialog>
  );
  return { open, loading, dialog };
}
