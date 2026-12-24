/** 让浏览器下载一个文件。 */
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export type OutFile = { name: string; data: Blob | string };

/** 一个文件直接下；多个打成 zip。 */
export async function downloadFiles(files: OutFile[], zipName: string) {
  if (files.length === 1) {
    const [file] = files;
    downloadBlob(typeof file!.data === "string" ? new Blob([file!.data], { type: "text/plain;charset=utf-8" }) : file!.data, file!.name);
    return;
  }
  // 打 zip 才需要 jszip（约 100 kB），用到再加载
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const file of files) zip.file(file.name, file.data);
  downloadBlob(await zip.generateAsync({ type: "blob" }), zipName);
}
