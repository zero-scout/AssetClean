import { useLayoutEffect, useState, type RefObject } from "react";
import { useAccount } from "../account/api";
import { Icon } from "../ui/Icon";
import { TerrainBoard } from "./TerrainBoard";
import { GRASS, SAND, WATER, materials, valley } from "./model";
import { carryPreview } from "./project";
import { useTerrain } from "./useTerrain";

type Props = { transfer: RefObject<(() => void) | null> };

export default function QuickDraw(props: Props) {
  const { user, ready } = useAccount();
  const owner = user?.id ?? null;
  return ready ? <Preview key={owner ?? "guest"} owner={owner} {...props} /> : null;
}

function Preview({ transfer, owner }: Props & { owner: number | null }) {
  const [material, setMaterial] = useState(WATER);
  const { map, change, atlases, canUndo } = useTerrain(valley);
  useLayoutEffect(() => {
    transfer.current = canUndo ? () => carryPreview(map, owner) : null;
    return () => {
      transfer.current = null;
    };
  }, [map, transfer, canUndo, owner]);
  return (
    <>
      <TerrainBoard
        map={map}
        atlases={atlases}
        material={material}
        onChange={change}
        onPick={(id) => setMaterial(id === SAND || id === WATER ? id : GRASS)}
      />
      <div className="tr-demo-tools">
        <div role="group" aria-label="试画笔刷">
          {[WATER, SAND, GRASS].map((id) => (
            <button key={id} type="button" aria-pressed={material === id} onClick={() => setMaterial(id)}>
              <i style={{ backgroundColor: materials[id].color }} />
              {materials[id].label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="比较拼法">
          {[false, true].map((rounded) => (
            <button
              key={String(rounded)}
              type="button"
              aria-pressed={map.rounded === rounded}
              onClick={() => {
                if (rounded !== map.rounded) change({ ...map, rounded });
              }}
            >
              {rounded ? "双网格" : "普通方格"}
            </button>
          ))}
        </div>
        <button type="button" aria-label="撤销试画" title="撤销试画" disabled={!canUndo} onClick={() => change("undo")}>
          <Icon name="undo" size={16} />
        </button>
      </div>
    </>
  );
}
