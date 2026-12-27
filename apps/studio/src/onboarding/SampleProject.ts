import { downloadBlob } from "../tools/download";
import { SAMPLE_PROJECT_NAME } from "./onboarding";
import { loadVoyageSheets } from "../workbench/voyageSheets";
import type { Skin } from "../workbench/voyageArt";

export type TemplateChoice = { name: string; skin: Skin };

export async function createStarportSampleProject(signal?: AbortSignal, template?: TemplateChoice) {
  const skin = template?.skin ?? "sunny";
  const lobby = template?.name === "大厅主界面";
  const [{ createTemplateProject }, images] = await Promise.all([
    import("../workbench/templates"), loadVoyageSheets(skin, lobby, signal),
  ]);
  signal?.throwIfAborted();
  const project = await createTemplateProject(template?.name ?? "七日签到弹窗", skin, images);
  if (!template) project.name = SAMPLE_PROJECT_NAME;
  return project;
}

export async function downloadSamplePsd() {
  const { buildPsdBlob } = await import("../engines/psd");
  const project = await createStarportSampleProject();
  try {
    downloadBlob(await buildPsdBlob(project), "starport-checkin-sample.psd");
  } finally {
    for (const asset of project.assets) if (asset.previewUrl) URL.revokeObjectURL(asset.previewUrl);
  }
}
