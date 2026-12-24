@tool
extends RefCounted

static func _is_inside_dir(root_abs: String, target_abs: String) -> bool:
	var root_norm := root_abs.replace("\\", "/").simplify_path().rstrip("/")
	var target_norm := target_abs.replace("\\", "/").simplify_path()
	if OS.get_name() == "Windows":
		return target_norm.to_lower().begins_with((root_norm + "/").to_lower())
	return target_norm.begins_with(root_norm + "/")

static func _is_allowed_asset_rel(rel_path: String) -> bool:
	var norm := rel_path.replace("\\", "/")
	if not norm.begins_with("assets/") or norm.find("..") >= 0 or norm.find(":") >= 0:
		return false
	var parts := norm.split("/")
	if parts.size() != 2 and not (parts.size() == 3 and parts[1] == "fonts"):
		return false
	if parts[-1].is_empty() or parts[-1].begins_with("."):
		return false
	var lower := parts[-1].to_lower()
	return lower.ends_with(".png") or lower.ends_with(".fnt")

static func bridge_script_path() -> String:
	return ProjectSettings.globalize_path("res://addons/assetclean_ui/bridge/psd-bridge.cjs")

static func docs_dir_path() -> String:
	return ProjectSettings.globalize_path("res://addons/assetclean_ui/bridge/docs")

static func find_node_executable() -> String:
	var candidates := [
		"C:/Program Files/nodejs/node.exe",
		"/usr/local/bin/node",
		"/opt/homebrew/bin/node",
		"/usr/bin/node",
	]
	for candidate in candidates:
		if FileAccess.file_exists(candidate):
			return candidate
	return "node"

static func run_bridge(args: Array) -> Dictionary:
	var script := bridge_script_path()
	if not FileAccess.file_exists(script):
		return {"ok": false, "error": "找不到 psd-bridge.cjs: " + script}
	var cmd_args: Array[String] = [script]
	for item in args:
		cmd_args.append(str(item))
	var output: Array = []
	var code := OS.execute(find_node_executable(), cmd_args, output, true)
	var text := ""
	for line in output:
		text += str(line) + "\n"
	var lines := text.strip_edges().split("\n")
	var last := lines[lines.size() - 1] if lines.size() > 0 else "{}"
	var parsed = JSON.parse_string(last)
	if typeof(parsed) != TYPE_DICTIONARY:
		return {"ok": false, "error": text.strip_edges() if not text.is_empty() else ("Bridge exit code " + str(code))}
	if code != 0 and not parsed.has("ok"):
		parsed["ok"] = false
	return parsed

static func safe_name(raw: String, fallback := "AssetCleanUI") -> String:
	var cleaned := raw.strip_edges()
	for bad in ["\\", "/", ":", "*", "?", "\"", "<", ">", "|", " "]:
		cleaned = cleaned.replace(bad, "_")
	while cleaned.begins_with("."):
		cleaned = cleaned.substr(1)
	return cleaned if not cleaned.is_empty() else fallback

static func _gd_escape(s: String) -> String:
	return s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "").replace("\t", "\\t")

static func _hex_to_gd_color(hex: String, alpha := 1.0) -> String:
	var col := Color.from_string(hex, Color.WHITE)
	col.a *= clampf(alpha, 0.0, 1.0)
	return "Color(%s, %s, %s, %s)" % [snappedf(col.r, 0.0001), snappedf(col.g, 0.0001), snappedf(col.b, 0.0001), snappedf(col.a, 0.0001)]

static func _parse_existing_tscn(tscn: String) -> Dictionary:
	var ext_sections := {}
	var sub_sections := {}
	var managed_extras := {}
	var user_nodes: Array = []
	var connections: Array = []
	var managed_paths := {}

	var blocks := tscn.replace("\r\n", "\n").split("\n[")
	for idx in range(blocks.size()):
		var raw_block := blocks[idx] if idx == 0 else ("[" + blocks[idx])
		raw_block = raw_block.strip_edges()
		if raw_block.is_empty():
			continue
		var lines := raw_block.split("\n")
		var header := lines[0]
		if header.begins_with("[ext_resource "):
			var id_pos := header.find("id=\"")
			if id_pos >= 0:
				var end_q := header.find("\"", id_pos + 4)
				if end_q > id_pos:
					ext_sections[header.substr(id_pos + 4, end_q - id_pos - 4)] = raw_block
		elif header.begins_with("[sub_resource "):
			var sid_pos := header.find("id=\"")
			if sid_pos >= 0:
				var end_q := header.find("\"", sid_pos + 4)
				if end_q > sid_pos:
					sub_sections[header.substr(sid_pos + 4, end_q - sid_pos - 4)] = raw_block
		elif header.begins_with("[connection "):
			connections.append(raw_block)
		elif header.begins_with("[node "):
			var is_managed := false
			var cus_id := ""
			var extras: Array[String] = []
			for li in range(1, lines.size()):
				var l := lines[li]
				if l == "metadata/cus_managed = true":
					is_managed = true
				elif l.begins_with("metadata/cus_id = \"") and l.ends_with("\""):
					cus_id = l.substr(19, l.length() - 20)
				elif l.begins_with("script = ") or (l.begins_with("metadata/") and not l.begins_with("metadata/cus_")):
					extras.append(l)
			if is_managed and not cus_id.is_empty():
				if extras.size() > 0:
					managed_extras[cus_id] = extras
			else:
				user_nodes.append(raw_block)
	return {
		"ext": ext_sections,
		"sub": sub_sections,
		"extras": managed_extras,
		"user_nodes": user_nodes,
		"connections": connections,
		"managed_paths": managed_paths,
	}

static func _write_layer_names_tmp(layer_names: Dictionary) -> String:
	if layer_names.is_empty():
		return ""
	var tmp_file := OS.get_user_data_dir().path_join("assetclean_layers_" + str(Time.get_ticks_msec()) + ".json")
	DirAccess.make_dir_recursive_absolute(tmp_file.get_base_dir())
	var wf := FileAccess.open(tmp_file, FileAccess.WRITE)
	if wf == null:
		return ""
	wf.store_string(JSON.stringify(layer_names))
	wf.close()
	return tmp_file

func preview_psd(psd_path: String, options := {}) -> Dictionary:
	var args: Array = ["preview-psd", "--psd", ProjectSettings.globalize_path(psd_path)]
	if options.has("name") and str(options["name"]) != "":
		args.append_array(["--name", str(options["name"])])
	if bool(options.get("keepHidden", false)):
		args.append("--keep-hidden")
	if options.has("useRulesFile") and not bool(options["useRulesFile"]):
		args.append("--no-rules")
	elif options.has("rulesFile") and str(options["rulesFile"]) != "":
		args.append_array(["--rules", ProjectSettings.globalize_path(str(options["rulesFile"]))])
	var tmp_layers := ""
	if options.has("layerNames") and typeof(options["layerNames"]) == TYPE_DICTIONARY and options["layerNames"].size() > 0:
		tmp_layers = _write_layer_names_tmp(options["layerNames"])
		if not tmp_layers.is_empty():
			args.append_array(["--layer-names-file", tmp_layers])
	if options.has("layerLimit"):
		args.append_array(["--limit", str(int(options["layerLimit"]))])
	var res := run_bridge(args)
	if not tmp_layers.is_empty() and FileAccess.file_exists(tmp_layers):
		DirAccess.remove_absolute(tmp_layers)
	return res

func import_psd(psd_path: String, options := {}) -> Dictionary:
	var tmp_dir := OS.get_user_data_dir().path_join("assetclean_tmp_" + str(Time.get_ticks_msec()))
	DirAccess.make_dir_recursive_absolute(tmp_dir)
	var args: Array = ["psd-to-package", "--psd", ProjectSettings.globalize_path(psd_path), "--out-dir", tmp_dir]
	if options.has("name") and str(options["name"]) != "":
		args.append_array(["--name", str(options["name"])])
	if bool(options.get("keepHidden", false)):
		args.append("--keep-hidden")
	if options.has("useRulesFile") and not bool(options["useRulesFile"]):
		args.append("--no-rules")
	elif options.has("rulesFile") and str(options["rulesFile"]) != "":
		args.append_array(["--rules", ProjectSettings.globalize_path(str(options["rulesFile"]))])
	var tmp_layers := ""
	if options.has("layerNames") and typeof(options["layerNames"]) == TYPE_DICTIONARY and options["layerNames"].size() > 0:
		tmp_layers = _write_layer_names_tmp(options["layerNames"])
		if not tmp_layers.is_empty():
			args.append_array(["--layer-names-file", tmp_layers])
	var res := run_bridge(args)
	if not tmp_layers.is_empty() and FileAccess.file_exists(tmp_layers):
		DirAccess.remove_absolute(tmp_layers)
	if not bool(res.get("ok", false)):
		_cleanup_dir(tmp_dir)
		return res
	var report := import_package(tmp_dir)
	_cleanup_dir(tmp_dir)
	report["psdPath"] = res.get("psdPath", psd_path)
	return report

func import_package(pkg_or_zip_path: String) -> Dictionary:
	var abs_in := ProjectSettings.globalize_path(pkg_or_zip_path)
	var work_dir := abs_in
	var extracted := false
	if abs_in.to_lower().ends_with(".zip") and FileAccess.file_exists(abs_in):
		work_dir = OS.get_user_data_dir().path_join("assetclean_zip_" + str(Time.get_ticks_msec()))
		DirAccess.make_dir_recursive_absolute(work_dir)
		var zr := ZIPReader.new()
		var err := zr.open(abs_in)
		if err != OK:
			_cleanup_dir(work_dir)
			return {"ok": false, "error": "无法打开压缩包: " + abs_in}
		for file_name in zr.get_files():
			if file_name.ends_with("/"):
				continue
			var norm := file_name.replace("\\", "/")
			if norm.begins_with("/") or norm.find("..") >= 0 or (norm.length() > 1 and norm[1] == ":"):
				zr.close()
				_cleanup_dir(work_dir)
				return {"ok": false, "error": "压缩包包含不安全路径: " + file_name}
			var target := work_dir.path_join(norm)
			if not _is_inside_dir(work_dir, target):
				zr.close()
				_cleanup_dir(work_dir)
				return {"ok": false, "error": "压缩包条目越出解压目录: " + file_name}
			DirAccess.make_dir_recursive_absolute(target.get_base_dir())
			var f := FileAccess.open(target, FileAccess.WRITE)
			if f != null:
				f.store_buffer(zr.read_file(file_name))
				f.close()
		zr.close()
		extracted = true

	var uiir_path := work_dir.path_join("uiir.json")
	if not FileAccess.file_exists(uiir_path):
		uiir_path = work_dir.path_join(".assetclean/uiir.json")
	if not FileAccess.file_exists(uiir_path):
		if extracted:
			_cleanup_dir(work_dir)
		return {"ok": false, "error": "项目包缺少 uiir.json: " + abs_in}

	var uiir_file := FileAccess.open(uiir_path, FileAccess.READ)
	var uiir = JSON.parse_string(uiir_file.get_as_text())
	uiir_file.close()
	if typeof(uiir) != TYPE_DICTIONARY or str(uiir.get("format", "")) != "cocos-ui-studio/uiir":
		if extracted:
			_cleanup_dir(work_dir)
		return {"ok": false, "error": "无效的 uiir.json 格式"}

	var proj_name := safe_name(str(uiir.get("name", "AssetCleanUI")))
	var res_root := "res://addons/assetclean_ui/imported/" + proj_name
	var abs_root := ProjectSettings.globalize_path(res_root)
	DirAccess.make_dir_recursive_absolute(abs_root.path_join("assets"))

	var existing_data := {}
	var scene_res_path := res_root + "/" + proj_name + ".tscn"
	var scene_abs_path := abs_root.path_join(proj_name + ".tscn")
	var is_update := FileAccess.file_exists(scene_abs_path)
	if is_update:
		var old_f := FileAccess.open(scene_abs_path, FileAccess.READ)
		existing_data = _parse_existing_tscn(old_f.get_as_text())
		old_f.close()

	var ext_lines: Array[String] = []
	var sub_lines: Array[String] = []
	var ext_by_asset_id := {}
	var asset_by_id := {}
	var files_to_copy := {}

	var src_pkg_base := uiir_path.get_base_dir()
	if src_pkg_base.ends_with(".assetclean"):
		src_pkg_base = src_pkg_base.get_base_dir()

	for asset in uiir.get("assets", []):
		if typeof(asset) != TYPE_DICTIONARY:
			continue
		var a_id := str(asset.get("id", ""))
		var rel_path := str(asset.get("relativePath", "")).replace("\\", "/")
		if a_id.is_empty() or rel_path.is_empty():
			continue
		if not _is_allowed_asset_rel(rel_path):
			if extracted:
				_cleanup_dir(work_dir)
			return {"ok": false, "error": "项目包包含不允许的资源路径或后缀（仅允许 assets/ 和 assets/fonts/ 下的 .png 与 .fnt）: " + rel_path}
		var tex_rel := str(asset.get("texturePath", "")).replace("\\", "/")
		if not tex_rel.is_empty() and (not _is_allowed_asset_rel(tex_rel) or not tex_rel.to_lower().ends_with(".png")):
			if extracted:
				_cleanup_dir(work_dir)
			return {"ok": false, "error": "位图字体贴图路径不合法: " + tex_rel}
		asset_by_id[a_id] = asset
		for copy_rel in ([rel_path, tex_rel] if not tex_rel.is_empty() else [rel_path]):
			var src_file := src_pkg_base.path_join(copy_rel)
			if not FileAccess.file_exists(src_file):
				src_file = work_dir.path_join(copy_rel)
			if not _is_inside_dir(work_dir, src_file):
				if extracted:
					_cleanup_dir(work_dir)
				return {"ok": false, "error": "资源路径超出项目包目录边界: " + copy_rel}
			var dst_file := abs_root.path_join(copy_rel)
			if not FileAccess.file_exists(src_file):
				if extracted:
					_cleanup_dir(work_dir)
				return {"ok": false, "error": "项目包缺少资源: " + copy_rel}
			files_to_copy[dst_file] = src_file
		var res_tex := res_root.path_join(rel_path)
		var ext_id := "ac_" + a_id.sha256_text().substr(0, 8)
		ext_by_asset_id[a_id] = ext_id
		var rtype := "FontFile" if str(asset.get("kind", "image")) == "bitmap-font" else "Texture2D"
		ext_lines.append("[ext_resource type=\"%s\" path=\"%s\" id=\"%s\"]" % [rtype, _gd_escape(res_tex), ext_id])

	# Validate every source before replacing any existing project asset.
	for dst_file in files_to_copy:
		var err := DirAccess.make_dir_recursive_absolute(dst_file.get_base_dir())
		if err == OK and files_to_copy[dst_file] != dst_file:
			err = DirAccess.copy_absolute(files_to_copy[dst_file], dst_file)
		if err != OK:
			if extracted:
				_cleanup_dir(work_dir)
			return {"ok": false, "error": "无法复制资源: " + dst_file + " (" + error_string(err) + ")"}

	# Preserve user scripts referenced via `script = ExtResource(...)`
	for eid in existing_data.get("ext", {}).keys():
		var blk := str(existing_data["ext"][eid])
		if blk.find("type=\"Script\"") >= 0 or (blk.find(res_root) < 0 and not eid.begins_with("ac_")):
			ext_lines.append(blk)

	var node_blocks: Array[String] = []
	var extras_map: Dictionary = existing_data.get("extras", {})
	var counters := {"nodes": 0}

	_emit_node(uiir.get("root", {}), {}, "", ext_by_asset_id, asset_by_id, sub_lines, node_blocks, extras_map, counters, {})

	for u_block in existing_data.get("user_nodes", []):
		node_blocks.append(str(u_block))

	var load_steps := 1 + ext_lines.size() + sub_lines.size()
	var uid := "uid://" + proj_name.sha256_text().substr(0, 12)
	var parts: Array[String] = ["[gd_scene load_steps=%d format=3 uid=\"%s\"]" % [load_steps, uid]]
	if ext_lines.size() > 0:
		parts.append("\n\n".join(ext_lines))
	if sub_lines.size() > 0:
		parts.append("\n\n".join(sub_lines))
	parts.append("\n\n".join(node_blocks))
	for conn in existing_data.get("connections", []):
		parts.append(str(conn))

	var out_file := FileAccess.open(scene_abs_path, FileAccess.WRITE)
	out_file.store_string("\n\n".join(parts) + "\n")
	out_file.close()

	if Engine.is_editor_hint() and EditorInterface.get_resource_filesystem() != null:
		EditorInterface.get_resource_filesystem().scan()

	if extracted:
		_cleanup_dir(work_dir)

	return {
		"ok": true,
		"mode": "update" if is_update else "create",
		"scenePath": scene_res_path,
		"nodeCount": counters["nodes"],
		"preservedUserNodes": existing_data.get("user_nodes", []).size(),
	}

static func _cleanup_dir(dir_path: String) -> void:
	var da := DirAccess.open(dir_path)
	if da == null:
		return
	da.list_dir_begin()
	var item := da.get_next()
	while not item.is_empty():
		if item != "." and item != "..":
			var full := dir_path.path_join(item)
			if da.current_is_dir():
				_cleanup_dir(full)
			else:
				da.remove(item)
		item = da.get_next()
	da.list_dir_end()
	DirAccess.remove_absolute(dir_path)

func _emit_node(
	node: Dictionary,
	parent_frame: Dictionary,
	parent_gd_path: String,
	ext_by_asset_id: Dictionary,
	asset_by_id: Dictionary,
	sub_lines: Array[String],
	node_blocks: Array[String],
	extras_map: Dictionary,
	counters: Dictionary,
	sibling_names: Dictionary = {}
) -> void:
	counters["nodes"] += 1
	var nid := str(node.get("id", "node"))
	var base_name := safe_name(str(node.get("name", nid)), nid).replace(".", "_").replace(":", "_").replace("/", "_")
	var nname := base_name
	if not parent_gd_path.is_empty():
		var suffix := 2
		while sibling_names.has(nname):
			nname = "%s_%d" % [base_name, suffix]
			suffix += 1
		sibling_names[nname] = true
	var kind := str(node.get("kind", "container"))
	var frame: Dictionary = node.get("frame", {})
	var fx := float(frame.get("x", 0))
	var fy := float(frame.get("y", 0))
	var fw := float(frame.get("width", 100))
	var fh := float(frame.get("height", 100))
	var is_root := parent_gd_path.is_empty()
	var gd_path := "." if is_root else (nname if parent_gd_path == "." else (parent_gd_path + "/" + nname))

	var asset_id := str(node.get("assetId", ""))
	var ext_id := str(ext_by_asset_id.get(asset_id, ""))
	var asset: Dictionary = asset_by_id.get(asset_id, {})
	var slice = asset.get("slice", null)
	var btn_states: Dictionary = node.get("buttonStates", {}) if typeof(node.get("buttonStates", null)) == TYPE_DICTIONARY else {}
	var has_states := not str(btn_states.get("pressedAssetId", "")).is_empty() or not str(btn_states.get("hoverAssetId", "")).is_empty() or not str(btn_states.get("disabledAssetId", "")).is_empty()

	var gd_type := "Control"
	var props: Array[String] = []
	if is_root:
		props.append("layout_mode = 3")
		props.append("anchors_preset = 0")
		props.append("offset_right = %s" % snappedf(fw, 0.01))
		props.append("offset_bottom = %s" % snappedf(fh, 0.01))
	else:
		var ox := fx - float(parent_frame.get("x", 0))
		var oy := fy - float(parent_frame.get("y", 0))
		props.append("layout_mode = 0")
		props.append("offset_left = %s" % snappedf(ox, 0.01))
		props.append("offset_top = %s" % snappedf(oy, 0.01))
		props.append("offset_right = %s" % snappedf(ox + fw, 0.01))
		props.append("offset_bottom = %s" % snappedf(oy + fh, 0.01))

	if not bool(node.get("visible", true)):
		props.append("visible = false")
	var op := float(node.get("opacity", 1.0))
	if op < 0.999:
		props.append("modulate = Color(1, 1, 1, %s)" % snappedf(op, 0.001))

	if kind == "image":
		if typeof(slice) == TYPE_DICTIONARY:
			gd_type = "NinePatchRect"
			if not ext_id.is_empty():
				props.append("texture = ExtResource(\"%s\")" % ext_id)
			props.append("patch_margin_left = %d" % int(slice.get("left", 0)))
			props.append("patch_margin_top = %d" % int(slice.get("top", 0)))
			props.append("patch_margin_right = %d" % int(slice.get("right", 0)))
			props.append("patch_margin_bottom = %d" % int(slice.get("bottom", 0)))
		else:
			gd_type = "TextureRect"
			if not ext_id.is_empty():
				props.append("texture = ExtResource(\"%s\")" % ext_id)
			props.append("expand_mode = 1")
			props.append("stretch_mode = 0")
	elif kind == "text":
		gd_type = "Label"
		var st: Dictionary = node.get("textStyle", {}) if typeof(node.get("textStyle", null)) == TYPE_DICTIONARY else {}
		props.append("text = \"%s\"" % _gd_escape(str(node.get("text", ""))))
		if st.has("fontSize"):
			props.append("theme_override_font_sizes/font_size = %d" % int(st["fontSize"]))
		if st.has("color"):
			props.append("theme_override_colors/font_color = %s" % _hex_to_gd_color(str(st["color"])))
	elif kind == "button":
		if not ext_id.is_empty() and has_states and typeof(slice) != TYPE_DICTIONARY:
			gd_type = "TextureButton"
			props.append("ignore_texture_size = true")
			props.append("stretch_mode = 0")
			props.append("texture_normal = ExtResource(\"%s\")" % ext_id)
			for pair in [["pressedAssetId", "texture_pressed"], ["hoverAssetId", "texture_hover"], ["disabledAssetId", "texture_disabled"]]:
				var sid := str(ext_by_asset_id.get(str(btn_states.get(pair[0], "")), ""))
				if not sid.is_empty():
					props.append("%s = ExtResource(\"%s\")" % [pair[1], sid])
		else:
			gd_type = "Button"
			if node.has("text"):
				props.append("text = \"%s\"" % _gd_escape(str(node.get("text", ""))))
			if not ext_id.is_empty():
				var sub_id := "StyleBoxTexture_" + nid.sha256_text().substr(0, 8)
				var slines := ["[sub_resource type=\"StyleBoxTexture\" id=\"%s\"]" % sub_id, "texture = ExtResource(\"%s\")" % ext_id]
				if typeof(slice) == TYPE_DICTIONARY:
					slines.append("texture_margin_left = %d" % int(slice.get("left", 0)))
					slines.append("texture_margin_top = %d" % int(slice.get("top", 0)))
					slines.append("texture_margin_right = %d" % int(slice.get("right", 0)))
					slines.append("texture_margin_bottom = %d" % int(slice.get("bottom", 0)))
				sub_lines.append("\n".join(slines))
				props.append("theme_override_styles/normal = SubResource(\"%s\")" % sub_id)

	if extras_map.has(nid):
		for extra_line in extras_map[nid]:
			props.append(str(extra_line))
	props.append("metadata/cus_id = \"%s\"" % _gd_escape(nid))
	props.append("metadata/cus_managed = true")

	var header := "[node name=\"%s\" type=\"%s\"]" % [_gd_escape(nname), gd_type] if is_root else "[node name=\"%s\" type=\"%s\" parent=\"%s\"]" % [_gd_escape(nname), gd_type, _gd_escape(parent_gd_path)]
	node_blocks.append(header + "\n" + "\n".join(props))

	var child_sibling_names := {}
	for child in node.get("children", []):
		if typeof(child) == TYPE_DICTIONARY:
			_emit_node(child, frame, gd_path, ext_by_asset_id, asset_by_id, sub_lines, node_blocks, extras_map, counters, child_sibling_names)
