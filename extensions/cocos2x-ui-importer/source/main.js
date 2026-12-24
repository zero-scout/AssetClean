'use strict';

require('./node14-compat');
const { Cocos24EditorAdapter } = require('./importer');
const { Mcp2xService } = require('./mcp/service');

let mcp = null;
const adapter = () => new Cocos24EditorAdapter();

function replyError(event, err) {
  if (!event || !event.reply) return;
  event.reply(err instanceof Error ? err : new Error(String(err && err.message ? err.message : err || 'Unknown error')));
}

module.exports = {
  load() {
    mcp = new Mcp2xService({ log: (lvl, msg) => (Editor?.[lvl] || Editor?.log || console.log)(`[AssetClean 2.x] ${msg}`) });
    mcp.startIfRemembered().catch(() => {});
  },
  unload() {
    if (mcp) mcp.stop({ remember: false }).catch(() => {});
    mcp = null;
  },
  messages: {
    open() {
      Editor.Panel.open('cocos2x-ui-importer');
    },
    async 'import-package'(event, pkgPath) {
      try {
        const res = await adapter().importPackage(pkgPath);
        if (event.reply) event.reply(null, res);
      } catch (err) {
        replyError(event, err);
      }
    },
    async 'import-psd'(event, psdPath, opts) {
      try {
        const res = await adapter().importPsd(psdPath, opts || {});
        if (event.reply) event.reply(null, res);
      } catch (err) {
        replyError(event, err);
      }
    },
    async 'export-skin'(event, prefabUrl, outDir) {
      try {
        const res = await adapter().exportSkinPsd(prefabUrl, outDir);
        if (event.reply) event.reply(null, res);
      } catch (err) {
        replyError(event, err);
      }
    },
    async 'apply-skin'(event, inputPath) {
      try {
        const res = await adapter().applySkinPsd(inputPath);
        if (event.reply) event.reply(null, res);
      } catch (err) {
        replyError(event, err);
      }
    },
    async 'mcp-start'(event) {
      try {
        const res = await mcp.start();
        if (event.reply) event.reply(null, res);
      } catch (err) {
        replyError(event, err);
      }
    },
    async 'mcp-stop'(event) {
      try {
        const res = await mcp.stop();
        if (event.reply) event.reply(null, res);
      } catch (err) {
        replyError(event, err);
      }
    },
    'mcp-status'(event) {
      if (event.reply) event.reply(null, mcp ? mcp.status() : { running: false });
    },
    'mcp-write-config'(event, client) {
      try {
        const file = mcp.writeClientConfig(client);
        if (event.reply) event.reply(null, { file, status: mcp.status() });
      } catch (err) {
        replyError(event, err);
      }
    },
  },
};
