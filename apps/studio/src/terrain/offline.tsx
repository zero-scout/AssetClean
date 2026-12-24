import "../styles/tokens.css";
import "../styles/primitives.css";
import "../styles.css";
import "../shell/studio-shell.css";
import { createRoot } from "react-dom/client";
import { ConfirmProvider, IconButton, ToastProvider } from "@ui";
import { Icon } from "../ui/Icon";
import { useTheme } from "../ui/theme";
import { TerrainWorkspace } from "./TerrainWorkspace";

function OfflineStudio() {
  const [theme, toggle] = useTheme();
  const themeLabel = theme === "light" ? "切换为深色" : "切换为浅色";
  return (
    <ToastProvider>
      <ConfirmProvider>
        <div className="studio-shell" data-studio="terrain">
          <header className="studio-topbar">
            <div className="studio-brand">
              <img src={document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href} width={26} height={26} alt="" />
              <span>AssetClean AI</span>
            </div>
            <div className="studio-crumbs">
              <Icon name="chevronRight" size={13} />
              <h1>像素地形工坊</h1>
            </div>
            <span className="muted">离线版</span>
            <IconButton aria-label={themeLabel} title={themeLabel} onClick={toggle}>
              <Icon name={theme === "light" ? "moon" : "sun"} size={17} />
            </IconButton>
          </header>
          <main className="studio-content" aria-label="像素地形工坊">
            <TerrainWorkspace onBack={() => {}} />
          </main>
        </div>
      </ConfirmProvider>
    </ToastProvider>
  );
}

createRoot(document.getElementById("root")!).render(<OfflineStudio />);
