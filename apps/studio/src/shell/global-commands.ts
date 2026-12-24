import type { StudioTool, WorkbenchTab } from "../router";
import { LEARN_HANDBOOK_META, LEARN_LESSON_META } from "../ui/site/learn-slugs";
import type { ProjectSummary } from "../workbench/storage";
import type { PaletteExtraCommand } from "./CommandPalette";
import type { Handlers } from "./commands";

export type WorkbenchRequest = { kind: "lesson"; slug: string } | { kind: "tour" };

type Actions = {
  jump: (tab: WorkbenchTab, request?: WorkbenchRequest) => void;
  openStudio: (tool: StudioTool) => void;
  newProject: () => void;
  openSample: () => void;
  openProject: (id: string) => void;
  toggleTheme: () => void;
};

export function globalCommands(actions: Actions, projects: Pick<ProjectSummary, "id" | "name">[]) {
  const { jump } = actions;
  const handlers: Handlers = {
    "file.new": actions.newProject,
    "file.open": () => jump("local"),
    "file.home": () => jump("dashboard"),
    "project.sample": actions.openSample,
    "nav.dashboard": () => jump("dashboard"),
    "nav.local": () => jump("local"),
    "nav.cloud": () => jump("cloud"),
    "nav.shared": () => jump("shared"),
    "nav.tools": () => jump("tools"),
    "nav.ai": () => jump("ai"),
    "nav.templates": () => jump("templates"),
    "nav.learn": () => jump("learn"),
    "nav.settings": () => jump("settings"),
    "workbench.vfx": () => actions.openStudio("vfx"),
    "workbench.terrain": () => actions.openStudio("terrain"),
    "workbench.frames": () => actions.openStudio("frames"),
    "workbench.skin": () => actions.openStudio("skin"),
    "workbench.sfx": () => actions.openStudio("sfx"),
    "learn.replay": () => jump("dashboard", { kind: "tour" }),
    "view.theme": actions.toggleTheme,
  };
  const extraCommands: PaletteExtraCommand[] = projects.map((item) => ({
    id: `local:${item.id}`,
    def: { label: `打开「${item.name}」`, icon: "folder", hint: "最近的本地项目" },
    onSelect: () => actions.openProject(item.id),
  }));
  for (const [group, items] of [["课程", LEARN_LESSON_META], ["手册", LEARN_HANDBOOK_META]] as const) {
    for (const item of items) {
      extraCommands.push({
        id: item.slug,
        def: { label: `${group} · ${item.title}`, icon: "book", hint: item.description },
        onSelect: () => jump("learn", { kind: "lesson", slug: item.slug }),
      });
    }
  }
  return { handlers, extraCommands };
}
