import { downloadBlob } from "../tools/download";
import { SAMPLE_PROJECT_NAME } from "./onboarding";

export async function createStarportSampleProject() {
  const { createTemplateProject } = await import("../workbench/templates");
  const project = await createTemplateProject("七日签到弹窗");
  project.name = SAMPLE_PROJECT_NAME;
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
