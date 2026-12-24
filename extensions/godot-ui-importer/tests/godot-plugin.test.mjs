import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const addonRoot = path.resolve(__dirname, '..', 'addons', 'assetclean_ui');
const bridgeScript = path.join(addonRoot, 'bridge', 'psd-bridge.cjs');
const tempDirs = [];

function makeTemp(prefix = 'ac-godot-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Godot 4 扩展结构、桥接脚本与 .tscn 规范', () => {
  it('addons/assetclean_ui 目录完整且包含 8 个 MCP 工具定义与安全护栏', () => {
    for (const file of ['plugin.cfg', 'plugin.gd', 'dock.gd', 'importer.gd', 'skin.gd', 'mcp_server.gd', 'README.md']) {
      assert.ok(fs.existsSync(path.join(addonRoot, file)), `缺少 ${file}`);
    }
    const cfg = fs.readFileSync(path.join(addonRoot, 'plugin.cfg'), 'utf8');
    assert.match(cfg, /script="plugin\.gd"/);

    const mcp = fs.readFileSync(path.join(addonRoot, 'mcp_server.gd'), 'utf8');
    assert.match(mcp, /const Importer = preload/);
    assert.match(mcp, /"127\.0\.0\.1"/);
    assert.match(mcp, /403/);
    for (const tool of ['get_studio_info', 'list_prefabs', 'preview_psd', 'import_psd', 'import_package', 'export_skin_psd', 'check_skin_psd', 'apply_skin_psd']) {
      assert.ok(mcp.includes(`"${tool}"`), `缺少 MCP 工具 ${tool}`);
    }

    // AUDIT-P0-02：mcp_server.gd 必须强制校验完整 <project_id>:<instance_id>（严禁放行裸 _identity）、支持 params._meta 并剔除 arguments.expected_context
    assert.doesNotMatch(mcp, /provided_ctx\s*!=\s*_identity/, '严禁把裸 _identity 当作有效 expected_context 放行');
    assert.doesNotMatch(mcp, /"PROJECT_MISMATCH"/, '路由级工程不匹配错误码须统一为 PROJECT_CONTEXT_MISMATCH');
    assert.doesNotMatch(mcp, /expected_context"\)\]\.strip_edges\(\)/, 'expected_context 须精确比对，不得静默剥离首尾空白放行');
    assert.match(mcp, /func evaluate_context_guard\(/);
    assert.match(mcp, /params\.has\("_meta"\)/);
    assert.match(mcp, /colon\s*\+\s*1\s*<\s*token\.length\(\)/);
    assert.match(mcp, /EDITOR_INSTANCE_CHANGED/);
    assert.match(mcp, /PROJECT_CONTEXT_MISMATCH/);
    assert.match(mcp, /PROJECT_CONTEXT_REQUIRED/);
    assert.match(mcp, /copy\.erase\("expected_context"\)/);
    assert.match(mcp, /_call_tool\(tname,\s*clean_tool_arguments\(targs\)\)/);

    assert.ok(fs.existsSync(bridgeScript), '缺少 bridge/psd-bridge.cjs');
    assert.ok(fs.existsSync(path.join(addonRoot, 'bridge', '.gdignore')), '缺少 bridge/.gdignore');

    // AUDIT-P1-18：skin.gd 须支持 StyleBoxTexture、树形父级偏移累加以及按源 PNG 真实像素尺寸写入 sprite.rect/originalSize
    const skinGd = fs.readFileSync(path.join(addonRoot, 'skin.gd'), 'utf8');
    assert.match(skinGd, /type=\\"StyleBoxTexture\\"/);
    assert.match(skinGd, /theme_override_styles\/normal = SubResource/);
    assert.match(skinGd, /frame_by_path/);
    assert.match(skinGd, /image_dims/);
    assert.match(skinGd, /"originalSize":\s*\{"width":\s*src_w,\s*"height":\s*src_h\}/);
  });

  it('psd-bridge.cjs 可预览 PSD、输出项目包并生成与打包换皮 PSD', () => {
    const repoRoot = path.resolve(__dirname, '..', '..', '..');
    const outDir = makeTemp('ac-gd-bridge-');
    const psdFile = path.join(outDir, 'sample.psd');
    execFileSync('node', [path.join(repoRoot, 'tools', 'fixtures', 'sample-psd.mjs'), psdFile, 'v1'], { cwd: repoRoot });

    const previewOut = execFileSync('node', [bridgeScript, 'preview-psd', '--psd', psdFile, '--name', 'DemoPopup'], { encoding: 'utf8' });
    const preview = JSON.parse(previewOut.trim());
    assert.equal(preview.ok, true);
    assert.ok(preview.nodeCount >= 4);

    const pkgDir = path.join(outDir, 'pkg');
    const pkgOut = execFileSync('node', [bridgeScript, 'psd-to-package', '--psd', psdFile, '--name', 'DemoPopup', '--out-dir', pkgDir], { encoding: 'utf8' });
    const pkg = JSON.parse(pkgOut.trim());
    assert.equal(pkg.ok, true);
    assert.ok(fs.existsSync(path.join(pkgDir, 'uiir.json')));

    // 验证换皮桥接：写模板 -> 生成 PSD -> pack-skin
    const tmplDir = path.join(outDir, 'skin-tmpl');
    fs.mkdirSync(path.join(tmplDir, 'images'), { recursive: true });
    const uiir = JSON.parse(fs.readFileSync(path.join(pkgDir, 'uiir.json'), 'utf8'));
    const imgAsset = uiir.assets.find((a) => !a.kind || a.kind === 'image');
    assert.ok(imgAsset);
    fs.copyFileSync(path.join(pkgDir, imgAsset.relativePath), path.join(tmplDir, 'images', 'tex1.png'));
    fs.writeFileSync(
      path.join(tmplDir, 'template.json'),
      JSON.stringify({
        format: 'cocos-ui-studio/skin-template',
        version: 1,
        prefab: { url: 'res://DemoPopup.tscn', uuid: 'u1', name: 'DemoPopup' },
        canvas: uiir.canvas,
        images: [{ uuid: 'tex1', url: 'res://tex1.png', file: 'images/tex1.png', width: imgAsset.width || 100, height: imgAsset.height || 100, ext: '.png' }],
        nodes: [{
          layerPath: 'bg',
          name: 'bg',
          fileId: null,
          depth: 0,
          hasChildren: false,
          active: true,
          opacity: 1,
          rect: { x: 0, y: 0, width: imgAsset.width || 100, height: imgAsset.height || 100 },
          sprite: {
            frameUuid: 'sf1',
            imageUuid: 'tex1',
            rect: { x: 0, y: 0, width: imgAsset.width || 100, height: imgAsset.height || 100 },
            rotated: false,
            originalSize: { width: imgAsset.width || 100, height: imgAsset.height || 100 },
            offset: { x: 0, y: 0 },
            insets: { top: 0, right: 0, bottom: 0, left: 0 },
            type: 'simple',
            trim: false,
            color: '#ffffffff',
          },
        }],
      }),
    );

    const skinPsdOut = JSON.parse(execFileSync('node', [bridgeScript, 'write-skin-psd', '--template-dir', tmplDir], { encoding: 'utf8' }).trim());
    assert.equal(skinPsdOut.ok, true);
    assert.ok(fs.existsSync(skinPsdOut.psdPath));

    const packSkinOut = JSON.parse(
      execFileSync('node', [bridgeScript, 'pack-skin', '--input', skinPsdOut.psdPath, '--out-dir', path.join(outDir, 'packed-skin')], { encoding: 'utf8' }).trim(),
    );
    assert.equal(packSkinOut.ok, true);
    assert.ok(fs.existsSync(path.join(outDir, 'packed-skin', 'skin.json')));
  });

  const godotExe = [
    process.env.GODOT_EXE,
    'D:\\Godot\\Godot_v4.7.2-stable_win64_console.exe',
    'D:\\Godot\\Godot_v4.7.2-stable_win64.exe',
  ].find((p) => p && fs.existsSync(p));

  it('真实 Godot 4 引擎可无错加载并编译 addons/assetclean_ui 全部 GDScript', { skip: godotExe ? false : '未检测到本地 Godot 4 可执行文件' }, () => {
    const projDir = makeTemp('ac-gd-compile-');
    fs.cpSync(addonRoot, path.join(projDir, 'addons', 'assetclean_ui'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, 'project.godot'),
      'config_version=5\n\n[application]\nconfig/name="GodotCompileCheck"\n\n[editor_plugins]\nenabled=PackedStringArray("res://addons/assetclean_ui/plugin.cfg")\n',
      'utf8',
    );
    // AUDIT-P1-18：在无头 Godot 中实际执行 export_skin_psd 验证嵌套父偏移、Button StyleBoxTexture 与真实贴图尺寸
    fs.mkdirSync(path.join(projDir, 'ui'), { recursive: true });
    const testTscn = [
      '[gd_scene format=3]',
      '[ext_resource type="Texture2D" path="res://ui/btn.png" id="1"]',
      '[sub_resource type="StyleBoxTexture" id="sb_1"]',
      'texture = ExtResource("1")',
      'texture_margin_left = 4.0',
      'texture_margin_top = 4.0',
      'texture_margin_right = 4.0',
      'texture_margin_bottom = 4.0',
      '[node name="Root" type="Control"]',
      'offset_right = 800.0',
      'offset_bottom = 600.0',
      '[node name="Panel" type="Control" parent="."]',
      'offset_left = 100.0',
      'offset_top = 50.0',
      'offset_right = 500.0',
      'offset_bottom = 350.0',
      '[node name="BtnGo" type="Button" parent="Panel"]',
      'offset_left = 20.0',
      'offset_top = 30.0',
      'offset_right = 220.0',
      'offset_bottom = 110.0',
      'theme_override_styles/normal = SubResource("sb_1")',
    ].join('\n');
    fs.writeFileSync(path.join(projDir, 'ui', 'DemoSkin.tscn'), testTscn, 'utf8');

    fs.writeFileSync(
      path.join(projDir, 'check_scripts.gd'),
      [
        'extends SceneTree',
        'const P = preload("res://addons/assetclean_ui/plugin.gd")',
        'const D = preload("res://addons/assetclean_ui/dock.gd")',
        'const I = preload("res://addons/assetclean_ui/importer.gd")',
        'const S = preload("res://addons/assetclean_ui/skin.gd")',
        'const M = preload("res://addons/assetclean_ui/mcp_server.gd")',
        'func _init() -> void:',
        '\tvar imp = I.new()',
        '\tvar sk = S.new()',
        '\tvar srv = M.new(imp, sk)',
        '\tvar dock = D.new()',
        '\tif srv.url().find("127.0.0.1:") < 0:',
        '\t\tquit(1)',
        '\t\treturn',
        '\tvar full_ctx: String = srv.expected_context()',
        '\tvar bare_id: String = full_ctx.split(":")[0]',
        '\tif srv.evaluate_context_guard({"arguments": {}}, false, false) != "PROJECT_CONTEXT_REQUIRED":',
        '\t\tquit(2)',
        '\t\treturn',
        '\tif srv.evaluate_context_guard({"arguments": {"expected_context": bare_id}}, false, false) != "PROJECT_CONTEXT_MISMATCH":',
        '\t\tquit(3)',
        '\t\treturn',
        '\tif srv.evaluate_context_guard({"arguments": {"expected_context": bare_id + ":"}}, false, false) != "PROJECT_CONTEXT_MISMATCH":',
        '\t\tquit(8)',
        '\t\treturn',
        '\tif srv.evaluate_context_guard({"arguments": {"expected_context": ""}}, false, false) != "PROJECT_CONTEXT_MISMATCH":',
        '\t\tquit(9)',
        '\t\treturn',
        '\tif srv.evaluate_context_guard({"arguments": {"expected_context": " " + full_ctx + " "}}, false, false) != "PROJECT_CONTEXT_MISMATCH":',
        '\t\tquit(10)',
        '\t\treturn',
        '\tif srv.evaluate_context_guard({"arguments": {"expected_context": bare_id + ":staleinst"}}, false, false) != "EDITOR_INSTANCE_CHANGED":',
        '\t\tquit(4)',
        '\t\treturn',
        '\tif srv.evaluate_context_guard({"_meta": {"expected_context": full_ctx}, "arguments": {}}, false, false) != "":',
        '\t\tquit(5)',
        '\t\treturn',
        '\tif srv.evaluate_context_guard({"_meta": {"expected_context": full_ctx}, "arguments": {"expected_context": bare_id + ":other"}}, true, true) != "PROJECT_CONTEXT_MISMATCH":',
        '\t\tquit(6)',
        '\t\treturn',
        '\tvar cleaned: Dictionary = M.clean_tool_arguments({"psdPath": "a.psd", "expected_context": full_ctx})',
        '\tif cleaned.has("expected_context") or str(cleaned.get("psdPath", "")) != "a.psd":',
        '\t\tquit(7)',
        '\t\treturn',
        '\tvar img := Image.create(16, 16, false, Image.FORMAT_RGBA8)',
        '\timg.fill(Color(0.2, 0.6, 0.9, 1.0))',
        '\timg.save_png(ProjectSettings.globalize_path("res://ui/btn.png"))',
        '\tvar exp: Dictionary = sk.export_skin_psd("res://ui/DemoSkin.tscn", "res://skin_out")',
        '\tif not bool(exp.get("ok", false)):',
        '\t\tpush_error("export_skin_psd failed: " + str(exp))',
        '\t\tquit(11)',
        '\t\treturn',
        '\tvar tf := FileAccess.open(str(exp["templateDir"]).path_join("template.json"), FileAccess.READ)',
        '\tvar tpl: Dictionary = JSON.parse_string(tf.get_as_text())',
        '\ttf.close()',
        '\tvar found_btn := false',
        '\tfor n in tpl.get("nodes", []):',
        '\t\tif str(n.get("name", "")) == "BtnGo":',
        '\t\t\tfound_btn = true',
        '\t\t\tvar r: Dictionary = n["rect"]',
        '\t\t\tif int(r["x"]) != 120 or int(r["y"]) != 80 or int(r["width"]) != 200 or int(r["height"]) != 80:',
        '\t\t\t\tpush_error("bad rect: " + str(r))',
        '\t\t\t\tquit(12)',
        '\t\t\t\treturn',
        '\t\t\tif not n.has("sprite"):',
        '\t\t\t\tpush_error("missing StyleBoxTexture sprite on Button")',
        '\t\t\t\tquit(13)',
        '\t\t\t\treturn',
        '\t\t\tvar sp: Dictionary = n["sprite"]',
        '\t\t\tif int(sp["originalSize"]["width"]) != 16 or int(sp["originalSize"]["height"]) != 16 or str(sp["type"]) != "sliced":',
        '\t\t\t\tpush_error("bad sprite dims/type: " + str(sp))',
        '\t\t\t\tquit(14)',
        '\t\t\t\treturn',
        '\tif not found_btn:',
        '\t\tquit(15)',
        '\t\treturn',
        '\tdock.free()',
        '\tprint("GODOT_SCRIPTS_OK")',
        '\tquit(0)',
      ].join('\n'),
      'utf8',
    );
    const res = spawnSync(godotExe, ['--headless', '--path', projDir, '-s', 'res://check_scripts.gd'], { encoding: 'utf8', timeout: 30_000 });
    const out = `${res.stdout || ''}\n${res.stderr || ''}`;
    assert.equal(res.status, 0, out);
    assert.ok(out.includes('GODOT_SCRIPTS_OK'), out);
    assert.doesNotMatch(out, /SCRIPT ERROR|Parse Error/i);
  });

  it('AUDIT-P2-17 / P2-19：Godot MCP Schema 对齐 layerNames/rulesFile、list_prefabs 支持 filter/limit、支持相对路径解析与同级节点去重', () => {
    const mcpSrc = fs.readFileSync(path.join(addonRoot, 'mcp_server.gd'), 'utf8');
    const impSrc = fs.readFileSync(path.join(addonRoot, 'importer.gd'), 'utf8');
    assert.match(mcpSrc, /"layerNames"/);
    assert.match(mcpSrc, /"rulesFile"/);
    assert.match(mcpSrc, /"useRulesFile"/);
    assert.match(mcpSrc, /func _resolve_project_path\(/);
    assert.match(mcpSrc, /filter_text/);
    assert.match(impSrc, /layerNames/);
    assert.match(impSrc, /sibling_names/);
  });
});
