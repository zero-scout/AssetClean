import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  resolve: {
    // 测试直接用 uiir 源码，避免依赖过期的 dist。
    alias: {
      "@cocos-ui-studio/uiir": fileURLToPath(new URL("../uiir/src/index.ts", import.meta.url)),
    },
  },
});
