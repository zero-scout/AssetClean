@tool
extends RefCounted

const Importer = preload("res://addons/assetclean_ui/importer.gd")

static func _sha256_bytes(buf: PackedByteArray) -> String:
	var hc := HashingContext.new()
	hc.start(HashingContext.HASH_SHA256)
	hc.update(buf)
	return hc.finish().hex_encode()

static func _is_inside_dir(root_abs: String, target_abs: String) -> bool:
	var root_norm := root_abs.replace("\\", "/").simplify_path().rstrip("/")
	var target_norm := target_abs.replace("\\", "/").simplify_path()
	if OS.get_name() == "Windows":
		return target_norm.to_lower().begins_with((root_norm + "/").to_lower())
	return target_norm.begins_with(root_norm + "/")

static func _is_safe_skin_image_rel(rel_file: String) -> bool:
	var norm := rel_file.replace("\\", "/").strip_edges()
	if not norm.begins_with("images/") or norm.find("..") >= 0 or norm.find(":") >= 0:
		return false
	var parts := norm.split("/")
	if parts.size() != 2 or parts[1].is_empty() or parts[1].begins_with("."):
		return false
	return parts[1].to_lower().ends_with(".png")

static func _validate_skin_manifest(manifest) -> String:
	if typeof(manifest) != TYPE_DICTIONARY:
		return "skin.json 不是合法的 JSON 对象"
	if str(manifest.get("format", "")) != "cocos-ui-studio/skin-package" or int(manifest.get("version", 0)) != 1:
		return "不是受支持的换皮包格式（需为 cocos-ui-studio/skin-package v1）"
	if typeof(manifest.get("images", null)) != TYPE_ARRAY:
		return "skin.json 缺少 images 数组"
	return ""

func export_skin_psd(scene_res_path: String, output_parent_dir := "") -> Dictionary:
	var abs_scene := ProjectSettings.globalize_path(scene_res_path)
	if not FileAccess.file_exists(abs_scene):
		return {"ok": false, "error": "找不到场景文件: " + scene_res_path}

	var f := FileAccess.open(abs_scene, FileAccess.READ)
	var tscn := f.get_as_text()
	f.close()

	var scene_name := scene_res_path.get_file().get_basename()
	var base_out := ProjectSettings.globalize_path("res://skin") if output_parent_dir.is_empty() else ProjectSettings.globalize_path(output_parent_dir)
	DirAccess.make_dir_recursive_absolute(base_out)

	var template_dir := base_out.path_join(scene_name + "_换皮")
	var suffix := 2
	while DirAccess.dir_exists_absolute(template_dir):
		template_dir = base_out.path_join("%s_换皮_%d" % [scene_name, suffix])
		suffix += 1
	DirAccess.make_dir_recursive_absolute(template_dir.path_join("images"))

	# Parse ext_resources, StyleBoxTexture sub_resources, and nodes from .tscn (AUDIT-P1-18)
	var ext_textures := {}
	var sub_styles := {}
	var raw_nodes: Array = []
	var nodes_arr: Array = []
	var images_arr: Array = []
	var seen_images := {}
	var image_dims := {}
	var root_w := 1280
	var root_h := 720

	var blocks := tscn.replace("\r\n", "\n").split("\n[")
	for idx in range(blocks.size()):
		var blk := blocks[idx] if idx == 0 else ("[" + blocks[idx])
		var lines := blk.strip_edges().split("\n")
		if lines.is_empty():
			continue
		var hdr := lines[0]
		if hdr.begins_with("[ext_resource ") and hdr.find("type=\"Texture2D\"") >= 0:
			var p_idx := hdr.find("path=\"")
			var id_idx := hdr.find("id=\"")
			if p_idx >= 0 and id_idx >= 0:
				var tex_path := hdr.substr(p_idx + 6, hdr.find("\"", p_idx + 6) - p_idx - 6)
				var tex_id := hdr.substr(id_idx + 4, hdr.find("\"", id_idx + 4) - id_idx - 4)
				ext_textures[tex_id] = tex_path
		elif hdr.begins_with("[sub_resource ") and hdr.find("type=\"StyleBoxTexture\"") >= 0:
			var sid_idx := hdr.find("id=\"")
			if sid_idx >= 0:
				var sub_id := hdr.substr(sid_idx + 4, hdr.find("\"", sid_idx + 4) - sid_idx - 4)
				var style_info := {"ext_id": "", "left": 0, "top": 0, "right": 0, "bottom": 0}
				for raw_l in lines:
					var l := raw_l.strip_edges()
					if l.begins_with("texture = ExtResource(\"") and l.ends_with("\")"):
						style_info["ext_id"] = l.substr(23, l.length() - 25)
					elif l.begins_with("texture_margin_left = "): style_info["left"] = int(round(float(l.substr(22))))
					elif l.begins_with("texture_margin_top = "): style_info["top"] = int(round(float(l.substr(21))))
					elif l.begins_with("texture_margin_right = "): style_info["right"] = int(round(float(l.substr(23))))
					elif l.begins_with("texture_margin_bottom = "): style_info["bottom"] = int(round(float(l.substr(24))))
				sub_styles[sub_id] = style_info
		elif hdr.begins_with("[node "):
			var n_idx := hdr.find("name=\"")
			var n_name := hdr.substr(n_idx + 6, hdr.find("\"", n_idx + 6) - n_idx - 6) if n_idx >= 0 else "Node"
			var t_idx := hdr.find("type=\"")
			var n_type := hdr.substr(t_idx + 6, hdr.find("\"", t_idx + 6) - t_idx - 6) if t_idx >= 0 else "Control"
			var par_idx := hdr.find("parent=\"")
			var has_parent := par_idx >= 0
			var par_path := hdr.substr(par_idx + 8, hdr.find("\"", par_idx + 8) - par_idx - 8) if has_parent else ""
			var gd_path := "." if not has_parent else (n_name if par_path == "." else (par_path + "/" + n_name))
			var al := 0.0
			var at := 0.0
			var ar := 0.0
			var ab := 0.0
			var ol := 0.0
			var ot := 0.0
			var oright := 0.0
			var obot := 0.0
			var has_oright := false
			var has_obot := false
			var tex_ext := ""
			var style_sub := ""
			var label_text := ""
			var active := true
			var pm_l := 0
			var pm_t := 0
			var pm_r := 0
			var pm_b := 0
			for raw_l in lines:
				var l := raw_l.strip_edges()
				if l.begins_with("anchor_left = "): al = float(l.substr(14))
				elif l.begins_with("anchor_top = "): at = float(l.substr(13))
				elif l.begins_with("anchor_right = "): ar = float(l.substr(15))
				elif l.begins_with("anchor_bottom = "): ab = float(l.substr(16))
				elif l.begins_with("offset_left = "): ol = float(l.substr(14))
				elif l.begins_with("offset_top = "): ot = float(l.substr(13))
				elif l.begins_with("offset_right = "):
					oright = float(l.substr(15))
					has_oright = true
				elif l.begins_with("offset_bottom = "):
					obot = float(l.substr(16))
					has_obot = true
				elif l.begins_with("visible = false"): active = false
				elif l.begins_with("texture = ExtResource(\"") and l.ends_with("\")"): tex_ext = l.substr(23, l.length() - 25)
				elif l.begins_with("texture_normal = ExtResource(\"") and l.ends_with("\")"): tex_ext = l.substr(30, l.length() - 32)
				elif l.begins_with("theme_override_styles/normal = SubResource(\"") and l.ends_with("\")"): style_sub = l.substr(44, l.length() - 46)
				elif l.begins_with("patch_margin_left = "): pm_l = int(round(float(l.substr(20))))
				elif l.begins_with("patch_margin_top = "): pm_t = int(round(float(l.substr(19))))
				elif l.begins_with("patch_margin_right = "): pm_r = int(round(float(l.substr(21))))
				elif l.begins_with("patch_margin_bottom = "): pm_b = int(round(float(l.substr(22))))
				elif l.begins_with("text = \"") and l.ends_with("\""): label_text = l.substr(8, l.length() - 9)
			if not has_parent:
				if not has_oright: oright = 0.0 if ar > al else 1280.0
				if not has_obot: obot = 0.0 if ab > at else 720.0
				var raw_rw := ((ar * 1280.0 + oright) - (al * 1280.0 + ol)) if ar > al else (oright - ol)
				var raw_rh := ((ab * 720.0 + obot) - (at * 720.0 + ot)) if ab > at else (obot - ot)
				root_w = int(round(raw_rw)) if raw_rw > 0.0 else 1280
				root_h = int(round(raw_rh)) if raw_rh > 0.0 else 720
			else:
				# Godot 在拉伸锚点下会省略默认的 offset_right = 0.0 / offset_bottom = 0.0
				if not has_oright: oright = 0.0 if ar > al else (ol + 100.0)
				if not has_obot: obot = 0.0 if ab > at else (ot + 100.0)
			raw_nodes.append({
				"name": n_name,
				"type": n_type,
				"has_parent": has_parent,
				"par_path": par_path,
				"gd_path": gd_path,
				"al": al, "at": at, "ar": ar, "ab": ab,
				"ol": ol, "ot": ot, "oright": oright, "obot": obot,
				"tex_ext": tex_ext, "style_sub": style_sub,
				"label_text": label_text, "active": active,
				"insets": {"left": pm_l, "top": pm_t, "right": pm_r, "bottom": pm_b},
			})

	# 统计每个节点的子节点数量，构造树形绝对坐标与 layerPath
	var child_parent_set := {}
	for rn in raw_nodes:
		if rn["has_parent"]:
			child_parent_set[rn["par_path"]] = true

	var frame_by_path := {}
	var layer_prefix_by_path := {}
	var depth_by_path := {}
	var sibling_counts := {}

	for rn in raw_nodes:
		var has_parent: bool = rn["has_parent"]
		var par_path: String = rn["par_path"]
		var gd_path: String = rn["gd_path"]
		var n_name: String = rn["name"]
		var abs_x := 0.0
		var abs_y := 0.0
		var node_w := float(root_w)
		var node_h := float(root_h)
		var depth := 0
		var parent_prefix := ""
		if has_parent:
			var pframe: Dictionary = frame_by_path.get(par_path, {"x": 0.0, "y": 0.0, "width": float(root_w), "height": float(root_h)})
			var pw := float(pframe["width"])
			var ph := float(pframe["height"])
			var local_l := float(rn["al"]) * pw + float(rn["ol"])
			var local_t := float(rn["at"]) * ph + float(rn["ot"])
			var local_r := float(rn["ar"]) * pw + float(rn["oright"])
			var local_b := float(rn["ab"]) * ph + float(rn["obot"])
			abs_x = float(pframe["x"]) + local_l
			abs_y = float(pframe["y"]) + local_t
			node_w = max(1.0, local_r - local_l)
			node_h = max(1.0, local_b - local_t)
			depth = int(depth_by_path.get(par_path, 0)) + 1
			parent_prefix = str(layer_prefix_by_path.get(par_path, ""))
		frame_by_path[gd_path] = {"x": abs_x, "y": abs_y, "width": node_w, "height": node_h}
		depth_by_path[gd_path] = depth

		var sib_key := parent_prefix + "|" + n_name
		var seq := int(sibling_counts.get(sib_key, 0)) + 1
		sibling_counts[sib_key] = seq
		var unique_name := n_name if seq == 1 else ("%s#%d" % [n_name, seq])
		var base_layer_path := unique_name if parent_prefix.is_empty() else (parent_prefix + "/" + unique_name)
		var has_children := child_parent_set.has(gd_path)
		layer_prefix_by_path[gd_path] = base_layer_path

		var entry := {
			"layerPath": (base_layer_path + "/" + unique_name) if has_children else base_layer_path,
			"name": n_name,
			"fileId": null,
			"depth": depth,
			"hasChildren": has_children,
			"active": rn["active"],
			"opacity": 1.0,
			"rect": {"x": int(round(abs_x)), "y": int(round(abs_y)), "width": int(max(1, round(node_w))), "height": int(max(1, round(node_h)))},
		}

		var tex_ext: String = rn["tex_ext"]
		var insets: Dictionary = rn["insets"]
		if tex_ext.is_empty() and not str(rn["style_sub"]).is_empty() and sub_styles.has(rn["style_sub"]):
			var sb: Dictionary = sub_styles[rn["style_sub"]]
			tex_ext = str(sb.get("ext_id", ""))
			if int(sb.get("left", 0)) + int(sb.get("top", 0)) + int(sb.get("right", 0)) + int(sb.get("bottom", 0)) > 0:
				insets = {"left": int(sb["left"]), "top": int(sb["top"]), "right": int(sb["right"]), "bottom": int(sb["bottom"])}

		if not tex_ext.is_empty() and ext_textures.has(tex_ext):
			var tex_res := str(ext_textures[tex_ext])
			var tex_abs := ProjectSettings.globalize_path(tex_res)
			var uuid := tex_res.sha256_text().substr(0, 24)
			if tex_res.to_lower().ends_with(".png") and FileAccess.file_exists(tex_abs) and not seen_images.has(uuid):
				seen_images[uuid] = tex_res
				var img_obj := Image.load_from_file(tex_abs)
				var w := img_obj.get_width() if img_obj != null else int(round(node_w))
				var h := img_obj.get_height() if img_obj != null else int(round(node_h))
				image_dims[uuid] = {"width": w, "height": h}
				var rf := FileAccess.open(tex_abs, FileAccess.READ)
				var wf := FileAccess.open(template_dir.path_join("images").path_join(uuid + ".png"), FileAccess.WRITE)
				if rf != null and wf != null:
					var tex_bytes := rf.get_buffer(rf.get_length())
					wf.store_buffer(tex_bytes)
					rf.close()
					wf.close()
					images_arr.append({"uuid": uuid, "url": tex_res, "file": "images/" + uuid + ".png", "width": w, "height": h, "ext": ".png", "sourceHash": _sha256_bytes(tex_bytes)})
				else:
					if rf != null: rf.close()
					if wf != null: wf.close()
					seen_images.erase(uuid)
			if seen_images.has(uuid):
				var dims: Dictionary = image_dims.get(uuid, {"width": entry["rect"]["width"], "height": entry["rect"]["height"]})
				var src_w := int(dims["width"])
				var src_h := int(dims["height"])
				var is_sliced := int(insets["left"]) + int(insets["top"]) + int(insets["right"]) + int(insets["bottom"]) > 0
				entry["sprite"] = {
					"frameUuid": uuid,
					"imageUuid": uuid,
					"frameName": tex_res.get_file().get_basename(),
					"rect": {"x": 0, "y": 0, "width": src_w, "height": src_h},
					"rotated": false,
					"originalSize": {"width": src_w, "height": src_h},
					"offset": {"x": 0, "y": 0},
					"insets": insets,
					"type": "sliced" if is_sliced else "simple",
					"trim": false,
					"color": "#ffffffff",
				}
		elif not str(rn["label_text"]).is_empty():
			entry["label"] = {"text": rn["label_text"], "fontSize": 24, "color": "#ffffff", "align": "center"}
		nodes_arr.append(entry)

	var template := {
		"format": "cocos-ui-studio/skin-template",
		"version": 1,
		"prefab": {"url": scene_res_path, "uuid": scene_res_path.sha256_text().substr(0, 24), "name": scene_name},
		"canvas": {"width": root_w, "height": root_h},
		"images": images_arr,
		"nodes": nodes_arr,
	}
	var tf := FileAccess.open(template_dir.path_join("template.json"), FileAccess.WRITE)
	tf.store_string(JSON.stringify(template, "  ") + "\n")
	tf.close()

	var psd_res := Importer.run_bridge(["write-skin-psd", "--template-dir", template_dir])
	return {
		"ok": true,
		"templateDir": template_dir,
		"psdPath": psd_res.get("psdPath", template_dir.path_join(scene_name + ".psd")),
		"images": images_arr.size(),
	}

func _unpack_skin(input_path: String) -> Dictionary:
	var abs_in := ProjectSettings.globalize_path(input_path)
	var out_dir := OS.get_user_data_dir().path_join("assetclean_skin_" + str(Time.get_ticks_usec()))
	DirAccess.make_dir_recursive_absolute(out_dir)
	if abs_in.to_lower().ends_with(".zip") and FileAccess.file_exists(abs_in):
		var zr := ZIPReader.new()
		if zr.open(abs_in) != OK:
			Importer._cleanup_dir(out_dir)
			return {"ok": false, "error": "无法打开换皮压缩包"}
		for entry in zr.get_files():
			if entry.ends_with("/"):
				continue
			var norm := entry.replace("\\", "/")
			if norm.begins_with("/") or norm.find("..") >= 0 or (norm.length() > 1 and norm[1] == ":"):
				zr.close()
				Importer._cleanup_dir(out_dir)
				return {"ok": false, "error": "压缩包路径不合法: " + entry}
			var target := out_dir.path_join(norm)
			if not _is_inside_dir(out_dir, target):
				zr.close()
				Importer._cleanup_dir(out_dir)
				return {"ok": false, "error": "压缩包条目越界: " + entry}
			DirAccess.make_dir_recursive_absolute(target.get_base_dir())
			var f := FileAccess.open(target, FileAccess.WRITE)
			f.store_buffer(zr.read_file(entry))
			f.close()
		zr.close()
		var skin_json := out_dir.path_join("skin.json")
		if not FileAccess.file_exists(skin_json):
			Importer._cleanup_dir(out_dir)
			return {"ok": false, "error": "换皮压缩包缺少 skin.json"}
		var mf := FileAccess.open(skin_json, FileAccess.READ)
		var manifest = JSON.parse_string(mf.get_as_text())
		mf.close()
		var merr := _validate_skin_manifest(manifest)
		if not merr.is_empty():
			Importer._cleanup_dir(out_dir)
			return {"ok": false, "error": merr}
		return {"ok": true, "skinDir": out_dir, "manifest": manifest}
	var bridge_res := Importer.run_bridge(["pack-skin", "--input", abs_in, "--out-dir", out_dir])
	if not bool(bridge_res.get("ok", false)):
		Importer._cleanup_dir(out_dir)
		return bridge_res
	var b_err := _validate_skin_manifest(bridge_res.get("manifest", null))
	if not b_err.is_empty():
		Importer._cleanup_dir(out_dir)
		return {"ok": false, "error": b_err}
	bridge_res["skinDir"] = str(bridge_res.get("skinDir", out_dir))
	return bridge_res

func check_skin_psd(input_path: String) -> Dictionary:
	var unpacked := _unpack_skin(input_path)
	if not bool(unpacked.get("ok", false)):
		return unpacked
	var skin_dir := str(unpacked.get("skinDir", ""))
	var manifest: Dictionary = unpacked.get("manifest", {})
	var res := {"ok": true, "prefab": manifest.get("prefab", {}), "images": manifest.get("images", []), "stats": manifest.get("stats", {})}
	if not skin_dir.is_empty():
		Importer._cleanup_dir(skin_dir)
	return res

func apply_skin_psd(input_path: String) -> Dictionary:
	var unpacked := _unpack_skin(input_path)
	if not bool(unpacked.get("ok", false)):
		return unpacked
	var skin_dir := str(unpacked.get("skinDir", ""))
	var manifest: Dictionary = unpacked.get("manifest", {})
	var merr := _validate_skin_manifest(manifest)
	if not merr.is_empty():
		if not skin_dir.is_empty():
			Importer._cleanup_dir(skin_dir)
		return {"ok": false, "error": merr}

	var proj_root := ProjectSettings.globalize_path("res://")
	var backup_dir := ProjectSettings.globalize_path("res://.godot/assetclean-ui/skin-backup/" + str(Time.get_ticks_msec()))
	var results: Array = []
	var errors: Array = []
	var updated_count := 0

	for img in manifest.get("images", []):
		if typeof(img) != TYPE_DICTIONARY:
			continue
		var res_url := str(img.get("url", "")).strip_edges()
		var rel_file := str(img.get("file", "")).replace("\\", "/")

		# 严格限制目标必须位于 res:// 工程目录内且扩展名为 .png，杜绝覆盖宿主机文件或 @tool GDScript (RCE)
		if not res_url.begins_with("res://") or res_url.begins_with("res://.godot/") or res_url.find("..") >= 0 or not res_url.to_lower().ends_with(".png"):
			errors.append({"url": res_url, "message": "拒绝写入非工程 PNG 目标路径: " + res_url})
			continue
		if not _is_safe_skin_image_rel(rel_file):
			errors.append({"url": res_url, "message": "换皮包源文件路径不合法: " + rel_file})
			continue

		var target_abs := ProjectSettings.globalize_path(res_url)
		var src_abs := skin_dir.path_join(rel_file)
		if not _is_inside_dir(proj_root, target_abs) or not _is_inside_dir(skin_dir, src_abs):
			errors.append({"url": res_url, "message": "路径超出安全目录边界: " + res_url})
			continue
		if not FileAccess.file_exists(target_abs) or not FileAccess.file_exists(src_abs):
			errors.append({"url": res_url, "message": "工程中找不到目标贴图: " + res_url})
			continue

		var rf := FileAccess.open(target_abs, FileAccess.READ)
		var orig_bytes := rf.get_buffer(rf.get_length())
		rf.close()
		var sf := FileAccess.open(src_abs, FileAccess.READ)
		var next_bytes := sf.get_buffer(sf.get_length())
		sf.close()
		if orig_bytes == next_bytes:
			results.append({"url": res_url, "status": "unchanged"})
			continue

		var expected_hash := str(img.get("sourceHash", "")).strip_edges()
		if not expected_hash.is_empty():
			var current_hash := _sha256_bytes(orig_bytes)
			if current_hash.to_lower() != expected_hash.to_lower():
				errors.append({"url": res_url, "message": "目标贴图导出后已被外部修改，已跳过覆盖: " + res_url})
				continue

		DirAccess.make_dir_recursive_absolute(backup_dir)
		var safe_backup_stem := Importer.safe_name(str(img.get("uuid", "img")), "img")
		var bf := FileAccess.open(backup_dir.path_join(safe_backup_stem + ".png"), FileAccess.WRITE)
		bf.store_buffer(orig_bytes)
		bf.close()
		var wf := FileAccess.open(target_abs, FileAccess.WRITE)
		wf.store_buffer(next_bytes)
		wf.close()
		updated_count += 1
		results.append({"url": res_url, "status": "updated"})

	if not skin_dir.is_empty():
		Importer._cleanup_dir(skin_dir)

	if updated_count > 0 and Engine.is_editor_hint() and EditorInterface.get_resource_filesystem() != null:
		EditorInterface.get_resource_filesystem().scan()

	return {"ok": errors.is_empty(), "updated": updated_count, "backupDir": backup_dir if updated_count > 0 else "", "images": results, "errors": errors}
