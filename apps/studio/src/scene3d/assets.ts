import type { Vec } from "./model";
export const maxFileSize = 32 * 1024 * 1024;

// Self-contained glTF binaries only. Never resolve project-supplied URLs.
export function checkGlb(data: ArrayBuffer): Vec {
  if (data.byteLength < 32 || data.byteLength > maxFileSize) throw Error("GLB 需小于 32 MiB");
  const v = new DataView(data);
  const u = (offset: number) => v.getUint32(offset, true);
  if (
    u(0) !== 0x46546c67 ||
    u(4) !== 2 ||
    u(8) !== data.byteLength ||
    u(16) !== 0x4e4f534a ||
    u(12) > data.byteLength - 20
  )
    throw Error("请使用 GLB 2.0 文件");
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, u(12))));
  if (
    json.asset?.version !== "2.0" ||
    !json.meshes?.length ||
    json.buffers?.length !== 1 ||
    json.buffers[0].uri != null ||
    json.images?.some((i: { uri?: string }) => i.uri != null) ||
    json.nodes?.length > 4000
  )
    throw Error("需要内嵌贴图、包含网格的单文件 GLB");
  let count = 0;
  const a = [Infinity, Infinity, Infinity],
    b = a.map((x) => -x);
  for (const mesh of json.meshes)
    for (const p of mesh.primitives) {
      const acc = json.accessors[p.attributes.POSITION];
      count += acc.count;
      if (acc.min && acc.max)
        for (let j = 0; j < 3; j++) {
          a[j] = Math.min(a[j], acc.min[j]);
          b[j] = Math.max(b[j], acc.max[j]);
        }
    }
  if (!Number.isSafeInteger(count) || count > 2_000_000) throw Error("请精简网格后再导入");
  const ext = b.map((v, i) => (Number.isFinite(v - a[i]) ? v - a[i] : 1));
  const k = 2.5 / Math.max(0.01, ...ext);
  return ext.map((d) => Math.max(0.01, +Math.abs(d * k).toFixed(3))) as Vec;
}
