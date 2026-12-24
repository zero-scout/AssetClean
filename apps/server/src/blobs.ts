import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { HttpError, bodyChunks } from "./http.ts";

/** 云端项目里的图片等文件按内容的 SHA-256 存，每个用户一个目录：同一个用户重复上传同一张图只占一份，不同用户之间互不相通。 */
export const HASH_RE = /^[0-9a-f]{64}$/;

export function blobPath(blobDir: string, userId: number, hash: string): string {
  return join(blobDir, String(userId), hash.slice(0, 2), hash);
}

export function blobExists(blobDir: string, userId: number, hash: string): boolean {
  return existsSync(blobPath(blobDir, userId, hash));
}

export async function removeBlob(path: string): Promise<void> {
  await rm(path, { force: true });
}

/**
 * 把请求体写成临时文件：边收边算哈希，超过 limit 或哈希对不上就丢掉。
 * 调用方在事务核验通过后再原子重命名到最终路径，失败时负责删除临时文件。
 */
export async function stageBlob(
  req: IncomingMessage,
  options: { path: string; hash: string; limit: number; onBytes?: (delta: number, total: number) => void },
): Promise<{ tempPath: string; size: number }> {
  await mkdir(dirname(options.path), { recursive: true });
  const tempPath = `${options.path}.${randomBytes(6).toString("hex")}.tmp`;
  const hasher = createHash("sha256");
  const handle = await open(tempPath, "w");
  let closed = false;
  let size = 0;
  try {
    for await (const chunk of bodyChunks(req)) {
      size += chunk.length;
      options.onBytes?.(chunk.length, size);
      if (size > options.limit) throw new HttpError(413, "文件太大，或者云端空间不够了");
      hasher.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, null);
        offset += bytesWritten;
      }
    }
    await handle.close();
    closed = true;
    if (hasher.digest("hex") !== options.hash) throw new HttpError(400, "文件内容和校验值对不上，请重新上传");
    return { tempPath, size };
  } catch (error) {
    if (!closed) await handle.close().catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * 把请求体写成文件：边收边算哈希，超过 limit 或哈希对不上就丢掉。
 * 先写临时文件，成功后再改名，不会留下写了一半的文件。
 */
export async function storeBlob(req: IncomingMessage, options: { path: string; hash: string; limit: number }): Promise<number> {
  const { tempPath, size } = await stageBlob(req, options);
  try {
    await rename(tempPath, options.path);
    return size;
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}
