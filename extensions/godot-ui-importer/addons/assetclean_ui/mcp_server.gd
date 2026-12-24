@tool
extends RefCounted

const Importer = preload("res://addons/assetclean_ui/importer.gd")
const PROTOCOL_VERSION = "2025-11-25"
const SERVER_NAME_KEY = "assetclean-godot"
const READ_ONLY_TOOLS = ["get_studio_info", "list_prefabs", "preview_psd", "check_skin_psd"]
const MUTATING_TOOLS = ["import_psd", "import_package", "export_skin_psd", "apply_skin_psd"]

var _importer
var _skin
var _tcp: TCPServer
var _running := false
var _port := 0
var _project_path := ""
var _identity := ""
var _instance_id := ""
var _peers: Array[StreamPeerTCP] = []
var _buffers: Array[PackedByteArray] = []

func _init(importer = null, skin = null) -> void:
	_importer = importer
	_skin = skin
	_project_path = ProjectSettings.globalize_path("res://").rstrip("/")
	_identity = ("assetclean-godot-mcp:" + _project_path.to_lower()).sha256_text().substr(0, 24)
	_instance_id = (str(Time.get_ticks_usec()) + ":" + _identity).sha256_text().substr(0, 12)
	_port = 20000 + (int(("0x" + _identity.substr(0, 7)).hex_to_int()) % 10000)

func expected_context() -> String:
	return _identity + ":" + _instance_id

func evaluate_context_guard(params: Dictionary, is_scoped: bool, read_only: bool) -> String:
	if params.has("_meta") and params["_meta"] != null and typeof(params["_meta"]) != TYPE_DICTIONARY:
		return "PROJECT_CONTEXT_MISMATCH"
	if params.has("arguments") and params["arguments"] != null and typeof(params["arguments"]) != TYPE_DICTIONARY:
		return "PROJECT_CONTEXT_MISMATCH"

	var meta_dict: Dictionary = params["_meta"] if (params.has("_meta") and typeof(params["_meta"]) == TYPE_DICTIONARY) else {}
	var args_dict: Dictionary = params["arguments"] if (params.has("arguments") and typeof(params["arguments"]) == TYPE_DICTIONARY) else {}
	var meta_present := meta_dict.has("expected_context")
	var args_present := args_dict.has("expected_context")

	if meta_present and args_present and meta_dict["expected_context"] != args_dict["expected_context"]:
		return "PROJECT_CONTEXT_MISMATCH"

	var has_token := meta_present or args_present
	if has_token:
		var raw_val = meta_dict["expected_context"] if meta_present else args_dict["expected_context"]
		if typeof(raw_val) != TYPE_STRING:
			return "PROJECT_CONTEXT_MISMATCH"
		var token: String = raw_val
		if token.is_empty():
			return "PROJECT_CONTEXT_MISMATCH"
		if token != expected_context():
			var colon := token.find(":")
			if colon > 0 and colon + 1 < token.length() and token.substr(0, colon) == _identity:
				return "EDITOR_INSTANCE_CHANGED"
			return "PROJECT_CONTEXT_MISMATCH"

	if not is_scoped and not read_only and not has_token:
		return "PROJECT_CONTEXT_REQUIRED"
	return ""

static func clean_tool_arguments(targs: Dictionary) -> Dictionary:
	var copy := targs.duplicate()
	copy.erase("expected_context")
	return copy

func settings_path() -> String:
	return _project_path.path_join(".godot/assetclean-mcp.json")

func load_enabled_setting() -> bool:
	if not FileAccess.file_exists(settings_path()):
		return false
	var f := FileAccess.open(settings_path(), FileAccess.READ)
	var data = JSON.parse_string(f.get_as_text())
	f.close()
	return typeof(data) == TYPE_DICTIONARY and bool(data.get("enabled", false))

func _save_enabled(enabled: bool) -> void:
	var dir := settings_path().get_base_dir()
	DirAccess.make_dir_recursive_absolute(dir)
	var f := FileAccess.open(settings_path(), FileAccess.WRITE)
	f.store_string(JSON.stringify({"enabled": enabled, "port": _port}, "  ") + "\n")
	f.close()

func is_running() -> bool:
	return _running and _tcp != null

func url() -> String:
	return "http://127.0.0.1:%d/mcp/project/%s/" % [_port, _identity]

func start(remember := true) -> Dictionary:
	if _running:
		return {"running": true, "url": url(), "port": _port}
	var base := _port
	for offset in range(21):
		var srv := TCPServer.new()
		if srv.listen(base + offset, "127.0.0.1") == OK:
			_tcp = srv
			_port = base + offset
			_running = true
			if remember:
				_save_enabled(true)
			return {"running": true, "url": url(), "port": _port}
	return {"running": false, "error": "无法绑定 127.0.0.1:" + str(base)}

func stop(remember := true) -> Dictionary:
	_running = false
	for p in _peers:
		p.disconnect_from_host()
	_peers.clear()
	_buffers.clear()
	if _tcp != null:
		_tcp.stop()
		_tcp = null
	if remember:
		_save_enabled(false)
	return {"running": false, "url": url(), "port": _port}

func write_client_config(client: String) -> String:
	var file := _project_path.path_join(".cursor/mcp.json") if client == "cursor" else _project_path.path_join(".mcp.json")
	DirAccess.make_dir_recursive_absolute(file.get_base_dir())
	var root := {}
	if FileAccess.file_exists(file):
		var rf := FileAccess.open(file, FileAccess.READ)
		var parsed = JSON.parse_string(rf.get_as_text())
		rf.close()
		if typeof(parsed) == TYPE_DICTIONARY:
			root = parsed
	var servers: Dictionary = root.get("mcpServers", {}) if typeof(root.get("mcpServers", null)) == TYPE_DICTIONARY else {}
	servers[SERVER_NAME_KEY] = {"type": "http", "url": url()} if client != "cursor" else {"url": url()}
	root["mcpServers"] = servers
	var wf := FileAccess.open(file, FileAccess.WRITE)
	wf.store_string(JSON.stringify(root, "  ") + "\n")
	wf.close()
	return file

func poll() -> void:
	if not _running or _tcp == null:
		return
	while _tcp.is_connection_available():
		var peer := _tcp.take_connection()
		if peer != null:
			_peers.append(peer)
			_buffers.append(PackedByteArray())

	var i := _peers.size() - 1
	while i >= 0:
		var peer := _peers[i]
		peer.poll()
		if peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
			_peers.remove_at(i)
			_buffers.remove_at(i)
			i -= 1
			continue
		var avail := peer.get_available_bytes()
		if avail > 0:
			var got := peer.get_data(avail)
			if got.size() >= 2 and got[0] == OK:
				var chunk: PackedByteArray = got[1]
				_buffers[i].append_array(chunk)
				_try_serve_http(i)
		i -= 1

static func _find_header_end(buf: PackedByteArray) -> int:
	var n := buf.size()
	for idx in range(n - 3):
		if buf[idx] == 13 and buf[idx + 1] == 10 and buf[idx + 2] == 13 and buf[idx + 3] == 10:
			return idx
	return -1

func _is_allowed_host(host_hdr: String) -> bool:
	var h := host_hdr.strip_edges().to_lower()
	if h.is_empty():
		return true
	var allowed := [
		"127.0.0.1:%d" % _port,
		"localhost:%d" % _port,
		"[::1]:%d" % _port,
		"127.0.0.1",
		"localhost",
		"[::1]",
	]
	return allowed.has(h)

func _try_serve_http(index: int) -> void:
	var raw_bytes := _buffers[index]
	var sep := _find_header_end(raw_bytes)
	if sep < 0:
		if raw_bytes.size() > 65536:
			_buffers[index] = PackedByteArray()
			_send_http(_peers[index], 400, {"error": "Header too large"})
		return
	var head := raw_bytes.slice(0, sep).get_string_from_utf8()
	var header_lines := head.split("\r\n")
	var req_parts := header_lines[0].split(" ")
	if req_parts.size() < 2:
		return
	var method := req_parts[0].to_upper()
	var full_path := req_parts[1]
	var headers := {}
	for hi in range(1, header_lines.size()):
		var colon := header_lines[hi].find(":")
		if colon > 0:
			headers[header_lines[hi].substr(0, colon).strip_edges().to_lower()] = header_lines[hi].substr(colon + 1).strip_edges()

	var content_len := int(headers.get("content-length", "0"))
	if content_len < 0 or content_len > 10 * 1024 * 1024:
		_buffers[index] = PackedByteArray()
		_send_http(_peers[index], 413, {"error": "Payload too large"})
		return
	var body_start := sep + 4
	if raw_bytes.size() - body_start < content_len:
		return
	var body_raw := raw_bytes.slice(body_start, body_start + content_len).get_string_from_utf8()
	_buffers[index] = raw_bytes.slice(body_start + content_len)

	if headers.has("origin") and not str(headers["origin"]).is_empty():
		_send_http(_peers[index], 403, {"error": "Forbidden: invalid Origin header"})
		return
	if not _is_allowed_host(str(headers.get("host", ""))):
		_send_http(_peers[index], 403, {"error": "Forbidden: invalid Host header"})
		return

	var path_only := full_path.split("?")[0]
	var scoped_prefix := "/mcp/project/" + _identity
	var is_scoped := false
	var kind := "rpc"
	if path_only.begins_with("/mcp/project/"):
		var rest := path_only.substr("/mcp/project/".length())
		var seg := rest.split("/")[0]
		if seg != _identity:
			_send_http(_peers[index], 409, {"error": "PROJECT_CONTEXT_MISMATCH"})
			return
		is_scoped = true
		if path_only == scoped_prefix or path_only == scoped_prefix + "/":
			kind = "rpc"
		elif path_only == scoped_prefix + "/health":
			kind = "health"
		elif path_only == scoped_prefix + "/tools":
			kind = "tools"
		else:
			_send_http(_peers[index], 404, {"error": "ENDPOINT_NOT_FOUND"})
			return
	elif path_only == "/" or path_only == "/mcp" or path_only == "/mcp/":
		kind = "rpc"
	elif path_only == "/health":
		kind = "health"
	elif path_only == "/tools":
		kind = "tools"
	else:
		_send_http(_peers[index], 404, {"error": "ENDPOINT_NOT_FOUND"})
		return

	var ctx_info := {"project_id": _identity, "instance_id": _instance_id, "expected_context": expected_context(), "project_path": _project_path}
	if method == "GET" and kind == "health":
		_send_http(_peers[index], 200, {"ok": true, "name": "AssetClean Godot 4", "projectIdentity": _identity, "context": ctx_info})
		return
	if method == "GET" and kind == "tools":
		_send_http(_peers[index], 200, {"ok": true, "context": ctx_info, "tools": _tools_list()})
		return
	if method == "GET" and kind == "rpc":
		_send_http(_peers[index], 405, {"error": "Method Not Allowed: SSE streams are not supported"})
		return
	if method != "POST":
		_send_http(_peers[index], 405, {"error": "Method Not Allowed"})
		return

	var rpc = JSON.parse_string(body_raw)
	if typeof(rpc) != TYPE_DICTIONARY:
		_send_http(_peers[index], 400, {"error": "Parse error"})
		return

	var rpc_method := str(rpc.get("method", ""))
	var rpc_id = rpc.get("id", null)
	if rpc_method.begins_with("notifications/"):
		_send_empty(_peers[index], 202)
		return

	if rpc_method == "initialize":
		_send_http(_peers[index], 200, {
			"jsonrpc": "2.0",
			"id": rpc_id,
			"result": {
				"protocolVersion": PROTOCOL_VERSION,
				"serverInfo": {"name": "AssetClean Godot 4 - " + _project_path.get_file(), "version": "0.5.0"},
				"funplay": {"server": SERVER_NAME_KEY, "projectIdentity": _identity, "routingVersion": 1, "context": ctx_info},
				"capabilities": {"tools": {}, "resources": {}},
				"instructions": "AssetClean Godot 4 Control/tscn MCP server for " + _project_path,
			},
		})
		return

	if rpc_method == "tools/list":
		_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "result": {"tools": _tools_list()}})
		return

	if rpc_method == "resources/list":
		_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "result": {"resources": [
			{"uri": "assetclean-godot://docs/psd-naming", "name": "psd-naming", "title": "PSD 图层命名规范", "mimeType": "text/markdown"},
			{"uri": "assetclean-godot://docs/skin", "name": "skin", "title": "换皮回流指南", "mimeType": "text/markdown"},
		]}})
		return

	if rpc_method == "resources/read":
		var p: Dictionary = rpc.get("params", {}) if typeof(rpc.get("params", null)) == TYPE_DICTIONARY else {}
		var uri := str(p.get("uri", ""))
		var fname := "skin.md" if uri.ends_with("skin") else "psd-naming.md"
		var fpath := Importer.docs_dir_path().path_join(fname)
		var txt := "# " + fname
		if FileAccess.file_exists(fpath):
			var rf := FileAccess.open(fpath, FileAccess.READ)
			txt = rf.get_as_text()
			rf.close()
		_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "result": {"contents": [{"uri": uri, "mimeType": "text/markdown", "text": txt}]}})
		return

	if rpc_method == "tools/call":
		if rpc.has("params") and rpc["params"] != null and typeof(rpc["params"]) != TYPE_DICTIONARY:
			_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": -32602, "message": "Invalid params"}})
			return
		var p: Dictionary = rpc.get("params", {}) if typeof(rpc.get("params", null)) == TYPE_DICTIONARY else {}
		var tname := str(p.get("name", ""))
		if tname.is_empty():
			_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": -32602, "message": "Invalid params: 'name' is required"}})
			return
		var read_only := READ_ONLY_TOOLS.has(tname) and not MUTATING_TOOLS.has(tname)
		var ctx_err := evaluate_context_guard(p, is_scoped, read_only)
		if not ctx_err.is_empty():
			_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": -32001, "message": ctx_err}})
			return
		var targs: Dictionary = p.get("arguments", {}) if typeof(p.get("arguments", null)) == TYPE_DICTIONARY else {}
		var out := _call_tool(tname, clean_tool_arguments(targs))
		_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "result": out})
		return

	_send_http(_peers[index], 200, {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": -32601, "message": "Method not found: " + rpc_method}})

func _resolve_project_path(raw: String) -> String:
	var trimmed := raw.strip_edges()
	if trimmed.is_empty():
		return ""
	if trimmed.begins_with("res://") or trimmed.begins_with("user://"):
		return ProjectSettings.globalize_path(trimmed)
	if trimmed.is_absolute_path():
		return trimmed
	return _project_path.path_join(trimmed)

func _call_tool(name: String, args: Dictionary) -> Dictionary:
	var res := {}
	if name == "get_studio_info":
		res = {"ok": true, "engine": "godot-4", "project": {"path": _project_path}}
		return {"content": [{"type": "text", "text": "Godot 4 工程：" + _project_path}], "structuredContent": {"data": res}}
	elif name == "list_prefabs":
		var scenes := _list_tscns("res://")
		var filter_text := str(args.get("filter", "")).strip_edges().to_lower()
		if not filter_text.is_empty():
			var filtered: Array = []
			for item in scenes:
				if str(item.get("path", "")).to_lower().find(filter_text) >= 0:
					filtered.append(item)
			scenes = filtered
		var limit_val := int(args.get("limit", 0))
		if limit_val > 0 and scenes.size() > limit_val:
			scenes = scenes.slice(0, limit_val)
		return {"content": [{"type": "text", "text": "共找到 .tscn 场景 %d 个" % scenes.size()}], "structuredContent": {"data": {"total": scenes.size(), "items": scenes}}}
	elif name == "preview_psd":
		var resolved_args := args.duplicate(true)
		if resolved_args.has("rulesFile") and not str(resolved_args["rulesFile"]).is_empty():
			resolved_args["rulesFile"] = _resolve_project_path(str(resolved_args["rulesFile"]))
		res = _importer.preview_psd(_resolve_project_path(str(args.get("psdPath", ""))), resolved_args)
	elif name == "import_psd":
		var resolved_args := args.duplicate(true)
		if resolved_args.has("rulesFile") and not str(resolved_args["rulesFile"]).is_empty():
			resolved_args["rulesFile"] = _resolve_project_path(str(resolved_args["rulesFile"]))
		res = _importer.import_psd(_resolve_project_path(str(args.get("psdPath", ""))), resolved_args)
	elif name == "import_package":
		res = _importer.import_package(_resolve_project_path(str(args.get("packageDir", ""))))
	elif name == "export_skin_psd":
		var out_raw := str(args.get("outputDir", ""))
		res = _skin.export_skin_psd(str(args.get("prefab", "")), _resolve_project_path(out_raw) if not out_raw.is_empty() else "")
	elif name == "check_skin_psd":
		res = _skin.check_skin_psd(_resolve_project_path(str(args.get("psdPath", ""))))
	elif name == "apply_skin_psd":
		res = _skin.apply_skin_psd(_resolve_project_path(str(args.get("psdPath", ""))))
	else:
		return {"isError": true, "content": [{"type": "text", "text": "未知工具: " + name}]}

	if not bool(res.get("ok", true)):
		return {"isError": true, "content": [{"type": "text", "text": str(res.get("error", "工具执行失败"))}]}
	return {"content": [{"type": "text", "text": JSON.stringify(res)}], "structuredContent": {"data": res}}

func _list_tscns(dir_url: String) -> Array:
	var items: Array = []
	var da := DirAccess.open(dir_url)
	if da == null:
		return items
	da.list_dir_begin()
	var name := da.get_next()
	while not name.is_empty():
		if not name.begins_with("."):
			var full := dir_url.path_join(name)
			if da.current_is_dir():
				items.append_array(_list_tscns(full))
			elif name.ends_with(".tscn"):
				items.append({"path": full})
		name = da.get_next()
	da.list_dir_end()
	return items

func _tools_list() -> Array:
	return [
		{"name": "get_studio_info", "title": "AssetClean Godot 4 Info", "description": "Show Godot 4 project info.", "inputSchema": {"type": "object", "properties": {"expected_context": {"type": "string"}}, "required": []}, "annotations": {"readOnlyHint": true}},
		{"name": "list_prefabs", "title": "List Godot .tscn Scenes", "description": "List UI scenes under res://.", "inputSchema": {"type": "object", "properties": {"filter": {"type": "string"}, "limit": {"type": "number"}, "expected_context": {"type": "string"}}, "required": []}, "annotations": {"readOnlyHint": true}},
		{"name": "preview_psd", "title": "Preview PSD Import", "description": "Preview PSD conversion to Godot Control nodes.", "inputSchema": {"type": "object", "properties": {"psdPath": {"type": "string"}, "name": {"type": "string"}, "keepHidden": {"type": "boolean"}, "rulesFile": {"type": "string"}, "useRulesFile": {"type": "boolean"}, "layerNames": {"type": "object"}, "layerLimit": {"type": "number"}, "expected_context": {"type": "string"}}, "required": ["psdPath"]}, "annotations": {"readOnlyHint": true}},
		{"name": "import_psd", "title": "Import PSD as Godot Scene", "description": "Convert PSD into a Godot 4 .tscn UI scene with incremental merge.", "inputSchema": {"type": "object", "properties": {"psdPath": {"type": "string"}, "name": {"type": "string"}, "keepHidden": {"type": "boolean"}, "rulesFile": {"type": "string"}, "useRulesFile": {"type": "boolean"}, "layerNames": {"type": "object"}, "expected_context": {"type": "string"}}, "required": ["psdPath"]}, "annotations": {"readOnlyHint": false}},
		{"name": "import_package", "title": "Import Project Package", "description": "Import AssetClean .zip or package folder as Godot 4 .tscn.", "inputSchema": {"type": "object", "properties": {"packageDir": {"type": "string"}, "expected_context": {"type": "string"}}, "required": ["packageDir"]}, "annotations": {"readOnlyHint": false}},
		{"name": "export_skin_psd", "title": "Export Reskin PSD", "description": "Export existing .tscn into layered reskin folder.", "inputSchema": {"type": "object", "properties": {"prefab": {"type": "string"}, "outputDir": {"type": "string"}, "expected_context": {"type": "string"}}, "required": ["prefab"]}, "annotations": {"readOnlyHint": false}},
		{"name": "check_skin_psd", "title": "Check Reskin PSD / .zip", "description": "Inspect changes before writing textures.", "inputSchema": {"type": "object", "properties": {"psdPath": {"type": "string"}, "expected_context": {"type": "string"}}, "required": ["psdPath"]}, "annotations": {"readOnlyHint": true}},
		{"name": "apply_skin_psd", "title": "Apply Reskin PSD / .zip", "description": "Back up originals and overwrite modified PNG textures in-place.", "inputSchema": {"type": "object", "properties": {"psdPath": {"type": "string"}, "expected_context": {"type": "string"}}, "required": ["psdPath"]}, "annotations": {"destructiveHint": true}},
	]

func _send_http(peer: StreamPeerTCP, status: int, payload: Dictionary) -> void:
	var reason := "OK"
	if status == 400: reason = "Bad Request"
	elif status == 403: reason = "Forbidden"
	elif status == 404: reason = "Not Found"
	elif status == 405: reason = "Method Not Allowed"
	elif status == 409: reason = "Conflict"
	elif status == 413: reason = "Payload Too Large"
	var body_bytes := JSON.stringify(payload).to_utf8_buffer()
	var hdr := "HTTP/1.1 %d %s\r\nContent-Type: application/json; charset=utf-8\r\nMCP-Protocol-Version: %s\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % [status, reason, PROTOCOL_VERSION, body_bytes.size()]
	peer.put_data(hdr.to_utf8_buffer())
	peer.put_data(body_bytes)
	peer.disconnect_from_host()

func _send_empty(peer: StreamPeerTCP, status: int) -> void:
	var hdr := "HTTP/1.1 %d Accepted\r\nMCP-Protocol-Version: %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" % [status, PROTOCOL_VERSION]
	peer.put_data(hdr.to_utf8_buffer())
	peer.disconnect_from_host()
