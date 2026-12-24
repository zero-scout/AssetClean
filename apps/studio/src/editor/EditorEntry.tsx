import { CloudIndicator } from "../cloud/CloudIndicator";
import { Editor, type EditorProps } from "./Editor";

type Props = Omit<EditorProps, "cloudSlot"> & { projectId: string; onReloadCloud: () => Promise<void> };

/** 编辑器的懒加载入口：把云端状态（连同它的样式）和编辑器放在同一个包里。 */
export default function EditorEntry({ onReloadCloud, ...props }: Props) {
  return <Editor {...props} cloudSlot={<CloudIndicator projectId={props.projectId} saved={props.saveState === "saved"} onReload={onReloadCloud} />} />;
}
