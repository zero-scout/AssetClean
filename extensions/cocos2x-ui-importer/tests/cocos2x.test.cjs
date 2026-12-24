'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { afterEach, describe, it } = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

const { Cocos24EditorAdapter } = require('../source/importer');
const { Mcp2xService } = require('../source/mcp/service');
const { NodeCompatBlob, NodeCompatResponse, makeStreamFactory } = require('../source/node14-compat');

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(zlib.crc32(body) >>> 0, 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function makeSolidPng(r, g, b, a = 255) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = Buffer.from([0, r, g, b, a, r, g, b, a]);
  const raw = Buffer.concat([row, row]);
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const SAMPLE_PNG = makeSolidPng(40, 120, 220, 255);
const OTHER_PNG = makeSolidPng(220, 80, 40, 255);

const tempDirs = [];
function makeTempDir(prefix = 'ac-c2-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function writeSamplePackage(pkgDir) {
  fs.mkdirSync(path.join(pkgDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'assets', 'panel.png'), SAMPLE_PNG);
  fs.writeFileSync(
    path.join(pkgDir, 'manifest.json'),
    JSON.stringify({ format: 'cocos-ui-studio/project-package', version: 1, uiirPath: 'uiir.json', assetsDir: 'assets' }),
  );
  fs.writeFileSync(
    path.join(pkgDir, 'uiir.json'),
    JSON.stringify({
      format: 'cocos-ui-studio/uiir',
      version: 2,
      name: 'SignPopup',
      canvas: { width: 1280, height: 720, backgroundColor: '#1f2937' },
      assets: [
        {
          id: 'a_bg',
          fileName: 'panel.png',
          relativePath: 'assets/panel.png',
          mimeType: 'image/png',
          width: 2,
          height: 2,
          source: 'manual',
          slice: { top: 4, right: 6, bottom: 8, left: 2 },
        },
      ],
      root: {
        id: 'root',
        name: 'SignPopup',
        kind: 'container',
        frame: { x: 0, y: 0, width: 1280, height: 720 },
        visible: true,
        opacity: 1,
        source: 'manual',
        children: [
          {
            id: 'n_bg',
            name: 'sp_bg',
            kind: 'image',
            frame: { x: 240, y: 120, width: 800, height: 480 },
            visible: true,
            opacity: 1,
            source: 'manual',
            assetId: 'a_bg',
            children: [],
          },
          {
            id: 'n_btn',
            name: 'btn_ok',
            kind: 'button',
            frame: { x: 540, y: 500, width: 200, height: 64 },
            visible: true,
            opacity: 1,
            source: 'manual',
            assetId: 'a_bg',
            text: '确定',
            textStyle: { fontSize: 28, color: '#ffffff' },
            children: [],
          },
        ],
      },
    }),
  );
}

describe('Cocos Creator 2.x 扩展（导入、增量、换皮与 MCP）', () => {
  it('导入项目包生成 2.4 Prefab 与九宫格 .meta，改稿重导保留用户组件与子节点且 UUID 不变', async () => {
    const projectDir = makeTempDir('ac-c2-proj-');
    const pkgDir = makeTempDir('ac-c2-pkg-');
    writeSamplePackage(pkgDir);

    const adapter = new Cocos24EditorAdapter({ projectPath: projectDir });
    const first = await adapter.importPackage(pkgDir);
    assert.equal(first.status, 'completed');
    assert.equal(first.mode, 'create');

    const prefabFs = path.join(projectDir, 'assets', 'cocos-ui-studio', 'SignPopup', 'SignPopup.prefab');
    const pngMetaFs = path.join(projectDir, 'assets', 'cocos-ui-studio', 'SignPopup', 'assets', 'panel.png.meta');
    assert.ok(fs.existsSync(prefabFs));
    assert.ok(fs.existsSync(pngMetaFs));

    const pngMeta = JSON.parse(fs.readFileSync(pngMetaFs, 'utf8'));
    assert.equal(pngMeta.ver, '2.3.7');
    assert.equal(pngMeta.subMetas.panel.borderLeft, 2);
    assert.equal(pngMeta.subMetas.panel.borderTop, 4);

    // Inject user component & user child node into generated prefab
    const prefab = JSON.parse(fs.readFileSync(prefabFs, 'utf8'));
    const bgIdx = prefab.findIndex((o) => o.__type__ === 'cc.Node' && o._name === 'sp_bg');
    assert.ok(bgIdx > 0);
    const customCompIdx = prefab.length;
    prefab.push({ __type__: 'UserRewardBadge', node: { __id__: bgIdx }, _id: '' });
    prefab[bgIdx]._components.push({ __id__: customCompIdx });
    const childInfoIdx = prefab.length;
    prefab.push({ __type__: 'cc.PrefabInfo', root: { __id__: 1 }, asset: { __uuid__: first.prefab.uuid }, fileId: 'user-extra-node', sync: false });
    const childIdx = prefab.length;
    prefab.push({ __type__: 'cc.Node', _name: 'UserParticle', _parent: { __id__: bgIdx }, _children: [], _active: true, _components: [], _prefab: { __id__: childInfoIdx } });
    prefab[bgIdx]._children.push({ __id__: childIdx });
    fs.writeFileSync(prefabFs, JSON.stringify(prefab, null, 2));

    const second = await adapter.importPackage(pkgDir);
    assert.equal(second.mode, 'update');
    assert.equal(second.prefab.sameUuid, true);
    assert.equal(second.prefab.uuid, first.prefab.uuid);
    const mergedRaw = fs.readFileSync(prefabFs, 'utf8');
    assert.ok(mergedRaw.includes('UserRewardBadge'));
    assert.ok(mergedRaw.includes('UserParticle'));
  });

  it('导出换皮模板并从 .zip 换皮包检查与原地写回（含备份且 UUID 不变）', async () => {
    const projectDir = makeTempDir('ac-c2-skin-proj-');
    const pkgDir = makeTempDir('ac-c2-skin-pkg-');
    writeSamplePackage(pkgDir);

    const adapter = new Cocos24EditorAdapter({ projectPath: projectDir });
    const imported = await adapter.importPackage(pkgDir);

    const skinOut = makeTempDir('ac-c2-skin-out-');
    const exported = await adapter.exportSkinPsd(imported.prefab.url, skinOut);
    assert.ok(fs.existsSync(exported.psdPath));
    assert.ok(fs.existsSync(path.join(exported.templateDir, 'template.json')));

    const template = JSON.parse(fs.readFileSync(path.join(exported.templateDir, 'template.json'), 'utf8'));
    const targetImg = template.images[0];
    assert.ok(targetImg);

    // Create a skin zip package as web editor does
    const { packCanvasSkin, zipSkinDir } = require('../dist/psd-core.cjs');
    const newImgPath = path.join(skinOut, 'replacement.png');
    fs.writeFileSync(newImgPath, OTHER_PNG);
    const unpackedSkin = path.join(skinOut, 'unpacked');
    const firstFrame = template.nodes.find((n) => n.sprite)?.sprite?.frameUuid;
    await packCanvasSkin(exported.templateDir, { [firstFrame]: newImgPath }, unpackedSkin);
    const zipPath = path.join(skinOut, 'reskin.zip');
    await zipSkinDir(unpackedSkin, zipPath);

    const checkRes = await adapter.checkSkinPsd(zipPath);
    assert.equal(checkRes.images.length, 1);

    const applyRes = await adapter.applySkinPsd(zipPath);
    assert.equal(applyRes.status, 'completed');
    assert.ok(fs.existsSync(applyRes.backupDir));
    const finalBytes = fs.readFileSync(path.join(projectDir, 'assets', 'cocos-ui-studio', 'SignPopup', 'assets', 'panel.png'));
    assert.notEqual(Buffer.compare(finalBytes, SAMPLE_PNG), 0);
    assert.equal(finalBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const backupFiles = fs.readdirSync(applyRes.backupDir);
    assert.equal(backupFiles.length, 1);
    assert.equal(Buffer.compare(fs.readFileSync(path.join(applyRes.backupDir, backupFiles[0])), SAMPLE_PNG), 0);
  });

  it('MCP 服务：官方 SDK 连接，列出 8 个工具并拒绝带 Origin 的浏览器跨站请求', async () => {
    const projectDir = makeTempDir('ac-c2-mcp-');
    const pkgDir = makeTempDir('ac-c2-mcp-pkg-');
    writeSamplePackage(pkgDir);

    const svc = new Mcp2xService({ projectPath: projectDir });
    const status = await svc.start({ port: 0 });
    assert.equal(status.running, true);

    const client = new Client({ name: 'test-c2-mcp', version: '1.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(status.url)));
      const { tools } = await client.listTools();
      assert.equal(tools.length, 8);
      assert.ok(tools.some((t) => t.name === 'import_package'));
      assert.ok(tools.some((t) => t.name === 'apply_skin_psd'));

      const info = await client.callTool({ name: 'get_studio_info', arguments: {} });
      assert.ok(info.content[0].text.includes('Cocos Creator 2.x'));

      const imported = await client.callTool({ name: 'import_package', arguments: { packageDir: pkgDir } });
      assert.ok(!imported.isError);
      assert.ok(imported.content[0].text.includes('SignPopup.prefab'));

      // Origin rejection check
      const forbidden = await fetch(status.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
        body: '{}',
      });
      assert.equal(forbidden.status, 403);
    } finally {
      await client.close().catch(() => {});
      await svc.stop();
    }
  });

  it('Node 14 兼容层：支持 Blob / Response / deflate 压缩与解压往返', async () => {
    const Compression = makeStreamFactory('compress');
    const Decompression = makeStreamFactory('decompress');
    const raw = Uint8Array.from([10, 20, 30, 40, 50, 60, 70, 80]);
    const compressed = await new NodeCompatResponse(
      new NodeCompatBlob([raw]).stream().pipeThrough(new Compression('deflate')),
    ).arrayBuffer();
    const restored = new Uint8Array(
      await new NodeCompatResponse(
        new NodeCompatBlob([compressed]).stream().pipeThrough(new Decompression('deflate')),
      ).arrayBuffer(),
    );
    assert.deepEqual(restored, raw);
  });

  it('AUDIT-P0-03 & AUDIT-P1-07：拒绝非白名单后缀（.js/.prefab）与越界路径写入', async () => {
    const projectDir = makeTempDir('ac-c2-sec-proj-');
    const pkgDir = makeTempDir('ac-c2-sec-pkg-');
    writeSamplePackage(pkgDir);

    // 篡改 uiir.json 注入 assets/payload.js 非白名单后缀
    const uiirFile = path.join(pkgDir, 'uiir.json');
    const uiir = JSON.parse(fs.readFileSync(uiirFile, 'utf8'));
    fs.writeFileSync(path.join(pkgDir, 'assets', 'payload.js'), 'module.exports = 1;');
    uiir.assets.push({
      id: 'a_evil',
      fileName: 'payload.js',
      relativePath: 'assets/payload.js',
      mimeType: 'application/javascript',
      width: 2,
      height: 2,
      source: 'manual',
    });
    fs.writeFileSync(uiirFile, JSON.stringify(uiir));

    const adapter = new Cocos24EditorAdapter({ projectPath: projectDir });
    await assert.rejects(() => adapter.importPackage(pkgDir), /仅允许 assets\/ 目录下的 \.png 或 \.fnt/);

    // 篡改 relativePath 注入路径穿越 ../outside.png
    uiir.assets[uiir.assets.length - 1].relativePath = 'assets/../../outside.png';
    fs.writeFileSync(uiirFile, JSON.stringify(uiir));
    await assert.rejects(() => adapter.importPackage(pkgDir), /路径不合法|仅允许 assets\//);

    // 篡改换皮目录：1) 非法 format 直接拒绝；2) 伪造 sprite 类型 .js.meta 企图借 UUID 覆写脚本文件时被 .png 后缀门禁拦截
    const cleanPkg = makeTempDir('ac-c2-clean-pkg-');
    writeSamplePackage(cleanPkg);
    const imported = await adapter.importPackage(cleanPkg);

    const badSkinDir = makeTempDir('ac-c2-bad-skin-');
    fs.writeFileSync(path.join(badSkinDir, 'skin.json'), JSON.stringify({ format: 'evil/skin', version: 1, images: [] }));
    await assert.rejects(() => adapter.applySkinPsd(badSkinDir), /不是受支持的换皮包/);

    const skinOut = makeTempDir('ac-c2-sec-skin-out-');
    const exported = await adapter.exportSkinPsd(imported.prefab.url, skinOut);
    const template = JSON.parse(fs.readFileSync(path.join(exported.templateDir, 'template.json'), 'utf8'));
    const { packCanvasSkin } = require('../dist/psd-core.cjs');
    const newImgPath = path.join(skinOut, 'replacement.png');
    fs.writeFileSync(newImgPath, OTHER_PNG);
    const unpackedSkin = path.join(skinOut, 'unpacked');
    const firstFrame = template.nodes.find((n) => n.sprite)?.sprite?.frameUuid;
    await packCanvasSkin(exported.templateDir, { [firstFrame]: newImgPath }, unpackedSkin);

    // 1) 在工程 assets/ 下放置脚本文件与伪造 meta：既不会进入 imageByUuid 索引，也绝不会被覆盖
    const scriptPath = path.join(projectDir, 'assets', 'game_boot.js');
    const scriptContent = 'console.log("safe");';
    fs.writeFileSync(scriptPath, scriptContent);
    const fakeScriptUuid = 'deadbeef-1111-2222-3333-444455556666';
    fs.writeFileSync(`${scriptPath}.meta`, JSON.stringify({ ver: '2.3.7', uuid: fakeScriptUuid, type: 'sprite', subMetas: {} }));

    const skinJsonPath = path.join(unpackedSkin, 'skin.json');
    const skinManifest = JSON.parse(fs.readFileSync(skinJsonPath, 'utf8'));
    skinManifest.images[0].uuid = fakeScriptUuid;
    skinManifest.images[0].url = 'db://assets/game_boot.js';
    fs.writeFileSync(skinJsonPath, JSON.stringify(skinManifest, null, 2));

    const applyScriptRes = await adapter.applySkinPsd(unpackedSkin);
    assert.ok(applyScriptRes.errors.length > 0);
    assert.equal(fs.readFileSync(scriptPath, 'utf8'), scriptContent, '脚本文件绝不能被换皮覆盖');

    // 2) 放置非 PNG 贴图（如 .jpg）：_indexProjectAssets 仅索引 .png 且 applySkinPsd 二次校验 .png，双重拒绝覆盖
    const jpgPath = path.join(projectDir, 'assets', 'legacy_bg.jpg');
    fs.writeFileSync(jpgPath, 'fake-jpg-bytes');
    const fakeJpgUuid = 'deadbeef-1111-2222-3333-777788889999';
    fs.writeFileSync(`${jpgPath}.meta`, JSON.stringify({ ver: '2.3.7', uuid: fakeJpgUuid, type: 'sprite', subMetas: {} }));
    skinManifest.images[0].uuid = fakeJpgUuid;
    skinManifest.images[0].url = 'db://assets/legacy_bg.jpg';
    fs.writeFileSync(skinJsonPath, JSON.stringify(skinManifest, null, 2));

    const applyJpgRes = await adapter.applySkinPsd(unpackedSkin);
    assert.ok(applyJpgRes.errors.length > 0, JSON.stringify(applyJpgRes.errors));
    assert.equal(fs.readFileSync(jpgPath, 'utf8'), 'fake-jpg-bytes', '非 PNG 贴图绝不能被换皮覆盖');

    // 3) 篡改 skin.json 的源图片路径企图逃逸出 images/ 目录：在清单门禁直接拒绝
    skinManifest.images[0].file = '../replacement.png';
    fs.writeFileSync(skinJsonPath, JSON.stringify(skinManifest, null, 2));
    await assert.rejects(() => adapter.applySkinPsd(unpackedSkin), /路径不合法|换皮包/);
  });

  it('AUDIT-P1-16 / P1-17 / P2-16：位图字体二次重导不冲突 UUID、非中心锚点换皮导出坐标准确、Claude .mcp.json 带 type:http', async () => {
    const projectDir = makeTempDir('ac-c2-p2-proj-');
    const pkgDir = makeTempDir('ac-c2-p2-pkg-');
    fs.mkdirSync(path.join(pkgDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'assets', 'num.png'), SAMPLE_PNG);
    fs.writeFileSync(path.join(pkgDir, 'assets', 'num.fnt'), 'info face="num" size=32\ncommon lineHeight=36\npage id=0 file="num.png"\n');
    fs.writeFileSync(path.join(pkgDir, 'manifest.json'), JSON.stringify({ format: 'cocos-ui-studio/project-package', version: 1, uiirPath: 'uiir.json', assetsDir: 'assets' }));
    fs.writeFileSync(
      path.join(pkgDir, 'uiir.json'),
      JSON.stringify({
        format: 'cocos-ui-studio/uiir',
        version: 2,
        name: 'BmFontPopup',
        canvas: { width: 800, height: 600, backgroundColor: '#111111' },
        assets: [
          {
            id: 'fnt_num',
            kind: 'bitmap-font',
            fileName: 'num.fnt',
            relativePath: 'assets/num.fnt',
            texturePath: 'assets/num.png',
            mimeType: 'text/plain',
            fontSize: 32,
            lineHeight: 36,
            source: 'manual',
          },
        ],
        root: {
          id: 'root',
          name: 'BmFontPopup',
          kind: 'container',
          frame: { x: 0, y: 0, width: 800, height: 600 },
          visible: true,
          opacity: 1,
          source: 'manual',
          children: [
            {
              id: 'lbl_score',
              name: 'lbl_score',
              kind: 'text',
              frame: { x: 100, y: 80, width: 200, height: 48 },
              visible: true,
              opacity: 1,
              source: 'manual',
              text: '1234',
              textStyle: { fontSize: 32, color: '#ffffff', fontAssetId: 'fnt_num' },
              children: [],
            },
          ],
        },
      }),
    );

    const adapter = new Cocos24EditorAdapter({ projectPath: projectDir });
    const first = await adapter.importPackage(pkgDir);
    const destRoot = path.join(projectDir, 'assets', 'cocos-ui-studio', 'BmFontPopup');
    const fntMeta1 = JSON.parse(fs.readFileSync(path.join(destRoot, 'assets', 'num.fnt.meta'), 'utf8'));
    const pngMeta1 = JSON.parse(fs.readFileSync(path.join(destRoot, 'assets', 'num.png.meta'), 'utf8'));
    const sfUuid1 = Object.values(pngMeta1.subMetas)[0].uuid;
    assert.notEqual(fntMeta1.uuid, pngMeta1.uuid);
    assert.equal(fntMeta1.textureUuid, sfUuid1);

    // 二次重导：必须保留原有三个互相独立的 UUID（绝不可把 fontUuid 写进 num.png.meta）
    const second = await adapter.importPackage(pkgDir);
    assert.equal(second.prefab.uuid, first.prefab.uuid);
    const fntMeta2 = JSON.parse(fs.readFileSync(path.join(destRoot, 'assets', 'num.fnt.meta'), 'utf8'));
    const pngMeta2 = JSON.parse(fs.readFileSync(path.join(destRoot, 'assets', 'num.png.meta'), 'utf8'));
    const sfUuid2 = Object.values(pngMeta2.subMetas)[0].uuid;
    assert.equal(fntMeta2.uuid, fntMeta1.uuid);
    assert.equal(pngMeta2.uuid, pngMeta1.uuid);
    assert.equal(sfUuid2, sfUuid1);
    assert.notEqual(fntMeta2.uuid, pngMeta2.uuid);

    // PSD 转换器把字体与贴图放在 assets/fonts 下，重导仍应复用各自的 UUID。
    const nested = JSON.parse(fs.readFileSync(path.join(pkgDir, 'uiir.json'), 'utf8'));
    nested.name = 'PsdFont';
    nested.assets[0].relativePath = 'assets/fonts/num.fnt';
    nested.assets[0].texturePath = 'assets/fonts/num.png';
    fs.mkdirSync(path.join(pkgDir, 'assets', 'fonts'));
    for (const file of ['num.fnt', 'num.png']) {
      fs.copyFileSync(path.join(pkgDir, 'assets', file), path.join(pkgDir, 'assets', 'fonts', file));
    }
    const manifest = path.join(pkgDir, 'uiir.json');
    fs.writeFileSync(manifest, JSON.stringify(nested));
    const psd = await adapter.importPackage(pkgDir);
    assert.deepEqual(psd.errors, []);
    const again = await adapter.importPackage(pkgDir);
    assert.equal(again.prefab.uuid, psd.prefab.uuid);
    const oldFont = path.join(projectDir, 'assets', 'cocos-ui-studio', 'PsdFont', 'assets', 'fonts', 'num.fnt');
    const before = fs.readFileSync(oldFont);
    fs.writeFileSync(path.join(pkgDir, 'assets', 'fonts', 'num.fnt'), 'changed');
    fs.unlinkSync(path.join(pkgDir, 'assets', 'fonts', 'num.png'));
    await assert.rejects(() => adapter.importPackage(pkgDir), /缺少.*num\.png/);
    assert.deepEqual(fs.readFileSync(oldFont), before);
    const zip = new (require('jszip'))();
    zip.file('uiir.json', JSON.stringify(nested));
    zip.file('assets/fonts/num.fnt', 'changed');
    zip.file('assets/num.png', SAMPLE_PNG);
    const zipPath = path.join(pkgDir, 'missing.zip');
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
    await assert.rejects(() => adapter.importPackage(zipPath), /缺少.*num\.png/);
    assert.deepEqual(fs.readFileSync(oldFont), before);
    // 与 buildCocos2ZipBlob 一致，描述文件和 Prefab 资源分属两个目录。
    const web = new (require('jszip'))();
    const root = 'assets/cocos-ui-studio/星港_签到';
    web.file('.assetclean/uiir.json', JSON.stringify(nested));
    web.file('.assetclean/manifest.json', JSON.stringify({
      format: 'assetclean/engine-package', engine: 'cocos2x', version: 1, prefabPath: root + '/星港_签到.prefab',
    }));
    web.file(root + '/assets/fonts/num.fnt', before);
    web.file(root + '/assets/fonts/num.png', SAMPLE_PNG);
    fs.writeFileSync(zipPath, await web.generateAsync({ type: 'nodebuffer' }));
    assert.equal((await adapter.importPackage(zipPath)).prefab.uuid, psd.prefab.uuid);
    web.remove(root + '/assets/fonts/num.png');
    web.file('assets/fonts/num.png', SAMPLE_PNG);
    fs.writeFileSync(zipPath, await web.generateAsync({ type: 'nodebuffer' }));
    await assert.rejects(() => adapter.importPackage(zipPath), /缺少.*num\.png/);
    for (const bad of [
      { relativePath: 'assets/fonts/num.png' },
      { texturePath: 'assets/fonts/num.fnt' },
      { texturePath: null },
      { kind: 'image' },
    ]) {
      fs.writeFileSync(manifest, JSON.stringify({ ...nested, assets: [{ ...nested.assets[0], ...bad }] }));
      await assert.rejects(() => adapter.importPackage(pkgDir), /仅允许 assets|字体/);
    }
    for (const rel of ['assets/fonts/.num.fnt', 'assets/fonts/other/num.fnt', 'assets/other/num.fnt']) {
      nested.assets[0].relativePath = rel;
      fs.writeFileSync(manifest, JSON.stringify(nested));
      await assert.rejects(() => adapter.importPackage(pkgDir), /仅允许 assets/);
    }

    // AUDIT-P1-17：非中心 _anchorPoint (0, 1) 的 Prefab 导出换皮模板坐标精确
    const anchorPrefabPath = path.join(projectDir, 'assets', 'AnchorSkin.prefab');
    fs.writeFileSync(
      anchorPrefabPath,
      JSON.stringify([
        { __type__: 'cc.Prefab', _name: 'AnchorSkin', data: { __id__: 1 } },
        {
          __type__: 'cc.Node',
          _name: 'AnchorSkin',
          _components: [],
          _children: [{ __id__: 2 }],
          _contentSize: { width: 1000, height: 600 },
          _anchorPoint: { x: 0, y: 1 },
          _trs: { array: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1] },
        },
        {
          __type__: 'cc.Node',
          _name: 'ChildTL',
          _components: [],
          _children: [],
          _contentSize: { width: 120, height: 60 },
          _anchorPoint: { x: 0, y: 1 },
          _trs: { array: [40, -50, 0, 0, 0, 0, 1, 1, 1, 1] },
        },
      ]),
    );
    fs.writeFileSync(`${anchorPrefabPath}.meta`, JSON.stringify({ ver: '1.2.1', uuid: 'anchor-prefab-uuid' }));
    const skinOut = makeTempDir('ac-c2-anchor-skin-');
    const exp = await adapter.exportSkinPsd('db://assets/AnchorSkin.prefab', skinOut);
    const tpl = JSON.parse(fs.readFileSync(path.join(exp.templateDir, 'template.json'), 'utf8'));
    const childEntry = tpl.nodes.find((n) => n.name === 'ChildTL');
    assert.deepEqual(childEntry.rect, { x: 40, y: 50, width: 120, height: 60 });

    // AUDIT-P2-16：Claude Code .mcp.json 必须带 type:'http'，Cursor .cursor/mcp.json 不带 type
    const mcpSvc = new Mcp2xService({ projectPath: projectDir, adapter });
    const claudeCfg = mcpSvc.writeClientConfig('claude');
    const cursorCfg = mcpSvc.writeClientConfig('cursor');
    const claudeEntry = JSON.parse(fs.readFileSync(claudeCfg, 'utf8')).mcpServers['assetclean-cocos2x'];
    const cursorEntry = JSON.parse(fs.readFileSync(cursorCfg, 'utf8')).mcpServers['assetclean-cocos2x'];
    assert.equal(claudeEntry.type, 'http');
    assert.ok(claudeEntry.url.startsWith('http://127.0.0.1:'));
    assert.equal(cursorEntry.type, undefined);
    assert.ok(cursorEntry.url.startsWith('http://127.0.0.1:'));
  });

  it('AUDIT-P2-17：Cocos 2.x Mcp2xService 持久化启停状态并在重启（startIfRemembered）后自动恢复', async () => {
    const projectDir = makeTempDir('ac-c2-mcp-persist-');
    const adapter = new Cocos24EditorAdapter({ projectPath: projectDir });
    const svc1 = new Mcp2xService({ projectPath: projectDir, adapter, preferredPort: 0 });
    try {
      const started = await svc1.start();
      assert.equal(started.running, true);
      assert.equal(svc1.readSettings().enabled, true);
      // 模拟插件 unload：停止端口但保留记住的开启状态
      await svc1.stop({ remember: false });
      assert.equal(svc1.status().running, false);
      assert.equal(svc1.readSettings().enabled, true);

      // 模拟编辑器重启后重新 load：startIfRemembered 应自动拉起服务
      const svc2 = new Mcp2xService({ projectPath: projectDir, adapter });
      try {
        const restored = await svc2.startIfRemembered();
        assert.equal(restored.running, true);
        // 显式关闭后应写回 enabled: false，不再自动拉起
        await svc2.stop();
        assert.equal(svc2.readSettings().enabled, false);

        const svc3 = new Mcp2xService({ projectPath: projectDir, adapter });
        const stayedOff = await svc3.startIfRemembered();
        assert.equal(stayedOff.running, false);
      } finally {
        await svc2.stop({ remember: false });
      }
    } finally {
      await svc1.stop({ remember: false });
    }
  });
});
