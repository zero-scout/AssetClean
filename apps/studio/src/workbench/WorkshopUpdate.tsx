import { editionLabel, openStudio } from "../state/boot";
import { useState } from "react";
import { Button, Dialog } from "@ui";
import { navigateTo } from "../router";
import { Icon } from "../ui/Icon";
import { workshopReleases } from "../workshopReleases";
import game from "./updates/studio.webp";
import terrain from "./updates/terrain.webp";
import skin from "./updates/skin.webp";
import "./updates/updates.css";

const screenshots = { game, terrain, skin };
const dismissed = new Set<string>();

type Props = {
  userId: number;
  manual: boolean;
  onClose: () => void;
  onOpenStudio: (tool: "terrain" | "skin") => void;
};

export function WorkshopUpdate({ userId, manual, onClose, onOpenStudio }: Props) {
  const latest = workshopReleases[0];
  const key = `assetclean:workshop-update:${latest.build}:${userId}`;
  const [open, setOpen] = useState(() => {
    if (dismissed.has(key)) return false;
    try { return localStorage.getItem(key) !== "seen"; } catch { return true; }
  });
  const [release, select] = useState(latest);
  if (!open && !manual) return null;

  function close() {
    dismissed.add(key);
    try { localStorage.setItem(key, "seen"); } catch { /* 存储受限时本次访问内仍然生效 */ }
    setOpen(false);
    select(latest);
    onClose();
  }

  return (
    <Dialog size="wide" title="版本更新" icon="note" onClose={close}
      footer={<>
        <a className="wb-updates-archive" href="/changelog" onClick={close}>全部更新日志 <Icon name="arrowRight" size={14} /></a>
        <Button variant="primary" onClick={close}>知道了</Button>
      </>}>
      <div className="wb-workshop-update">
        <nav aria-label="版本记录">
          <strong>版本记录</strong>
          {workshopReleases.map(item => (
            <button type="button" key={item.build} aria-current={release === item ? "true" : undefined} onClick={() => select(item)}>
              <span>{item.date.slice(5).replace("-", ".")} · {item.time}{item === latest && <b>最新</b>}</span>
              {item.label}
            </button>
          ))}
        </nav>
        <select aria-label="选择更新版本" value={release.build}
          onChange={event => select(workshopReleases[event.target.selectedIndex])}>
          {workshopReleases.map(item => (
            <option key={item.build} value={item.build}>{item.date.slice(5)} {item.time} · {item.label}</option>
          ))}
        </select>
        <article key={release.build} tabIndex={0} aria-label={release.title}>
          <div className="wb-release-meta">
            <time dateTime={`${release.date}T${release.time}:00+08:00`}>{release.date} · {release.time}</time>
            <span>{openStudio && release === latest ? editionLabel : "封闭内测版"} · {release.build}</span>
          </div>
          <h3>{release.title}</h3>
          {release.features.length > 1 && (
            <div className="wb-release-index">
              {release.features.map(feature => (
                <button type="button" key={feature.tool} onClick={() => {
                  const target = document.getElementById("release-" + feature.tool);
                  target?.focus({ preventScroll: true });
                  target?.scrollIntoView({ block: "start" });
                }}>{feature.title}<Icon name="chevronDown" size={14} /></button>
              ))}
            </div>
          )}
          {release.features.map((feature, index) => (
            <section key={feature.tool} id={"release-" + feature.tool} tabIndex={-1}>
              <header>
                <h4><span>{String(index + 1).padStart(2, "0")}</span>{feature.title}</h4>
                <Button size="sm" aria-label={`打开${feature.title}`} onClick={() => {
                  close();
                  if (feature.tool === "game") navigateTo({ page: "game" });
                  else onOpenStudio(feature.tool);
                }}>打开 <Icon name="arrowRight" size={14} /></Button>
              </header>
              <p>{feature.summary}</p>
              {feature.changes.map((change, groupIndex) => (
                <div key={change.title}>
                  <h5><span>{change.kind}</span>{change.title}</h5>
                  <ul>{change.items.map(item => <li key={item}>{item}</li>)}</ul>
                  {groupIndex === 0 && (
                    <figure>
                      <img src={screenshots[feature.tool]} loading="lazy" width="1280" height="720" alt={`${feature.title}实际界面`} />
                      <figcaption>{feature.caption}</figcaption>
                    </figure>
                  )}
                </div>
              ))}
              <aside><strong>使用限制</strong>{feature.limits}</aside>
            </section>
          ))}
          <p>遇到问题时，请附上操作步骤和脱敏截图，{!openStudio && "发到内测群或"}<a href="/contact" onClick={close}>提交反馈</a>。</p>
        </article>
      </div>
    </Dialog>
  );
}
