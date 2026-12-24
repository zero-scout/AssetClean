@tool
extends VBoxContainer

var _importer
var _skin
var _mcp
var _pkg_input: LineEdit
var _scene_input: LineEdit
var _skin_input: LineEdit
var _mcp_btn: Button
var _url_box: LineEdit
var _log: TextEdit

func _init() -> void:
	name = "AssetClean UI"

func setup(importer, skin, mcp) -> void:
	_importer = importer
	_skin = skin
	_mcp = mcp
	_build_ui()
	refresh_status()

func _build_ui() -> void:
	var title := Label.new()
	title.text = "AssetClean UI · Godot 4"
	add_child(title)

	_pkg_input = LineEdit.new()
	_pkg_input.placeholder_text = "PSD 或 .zip 项目包绝对/res:// 路径"
	add_child(_pkg_input)

	var btn_import := Button.new()
	btn_import.text = "导入 PSD / 项目包为 .tscn"
	btn_import.pressed.connect(func():
		var p := _pkg_input.text.strip_edges()
		var res = _importer.import_psd(p) if p.to_lower().ends_with(".psd") else _importer.import_package(p)
		_log.text = JSON.stringify(res, "  ")
	)
	add_child(btn_import)

	_scene_input = LineEdit.new()
	_scene_input.placeholder_text = "换皮源场景（res://...tscn）"
	add_child(_scene_input)

	var btn_exp := Button.new()
	btn_exp.text = "导出换皮模板（PSD + images）"
	btn_exp.pressed.connect(func(): _log.text = JSON.stringify(_skin.export_skin_psd(_scene_input.text.strip_edges()), "  "))
	add_child(btn_exp)

	_skin_input = LineEdit.new()
	_skin_input.placeholder_text = "改好的换皮 PSD 或 .zip 路径"
	add_child(_skin_input)

	var btn_apply := Button.new()
	btn_apply.text = "应用换皮（自动备份原图）"
	btn_apply.pressed.connect(func(): _log.text = JSON.stringify(_skin.apply_skin_psd(_skin_input.text.strip_edges()), "  "))
	add_child(btn_apply)

	_url_box = LineEdit.new()
	_url_box.editable = false
	add_child(_url_box)

	var row := HBoxContainer.new()
	_mcp_btn = Button.new()
	_mcp_btn.text = "启动 MCP"
	_mcp_btn.pressed.connect(func():
		if _mcp.is_running(): _mcp.stop(true)
		else: _mcp.start(true)
		refresh_status()
	)
	row.add_child(_mcp_btn)

	var btn_claude := Button.new()
	btn_claude.text = "写入 .mcp.json"
	btn_claude.pressed.connect(func(): _log.text = "已写入：" + _mcp.write_client_config("claude"))
	row.add_child(btn_claude)

	var btn_cursor := Button.new()
	btn_cursor.text = "写入 Cursor"
	btn_cursor.pressed.connect(func(): _log.text = "已写入：" + _mcp.write_client_config("cursor"))
	row.add_child(btn_cursor)
	add_child(row)

	_log = TextEdit.new()
	_log.custom_minimum_size = Vector2(0, 180)
	_log.editable = false
	add_child(_log)

func refresh_status() -> void:
	if _mcp == null:
		return
	_url_box.text = _mcp.url()
	_mcp_btn.text = "停止 MCP" if _mcp.is_running() else "启动 MCP"
