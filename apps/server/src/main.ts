import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { ComputePlugin } from "./compute.ts";

const config = loadConfig();
mkdirSync(dirname(config.dbFile), { recursive: true });
const modulePath = process.env.ASSETCLEAN_COMPUTE_MODULE;
let compute: ComputePlugin | undefined;
if (modulePath) {
  const provider = await import(pathToFileURL(resolve(modulePath)).href);
  compute = await provider.default();
  if (!compute) throw new Error("Empty compute adapter");
}
const app = createApp(config, { compute });
const address = await app.listen();
console.log("AssetClean Community listening on " + address.address + ":" + address.port);
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  const timer = setTimeout(() => process.exit(1), 15000);
  await app.close();
  clearTimeout(timer);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
