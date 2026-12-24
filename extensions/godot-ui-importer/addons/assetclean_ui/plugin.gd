@tool
extends EditorPlugin

const ImporterTool = preload("res://addons/assetclean_ui/importer.gd")
const SkinTool = preload("res://addons/assetclean_ui/skin.gd")
const McpServerTool = preload("res://addons/assetclean_ui/mcp_server.gd")
const DockScript = preload("res://addons/assetclean_ui/dock.gd")

var _dock: Control
var _mcp: McpServerTool
var _importer: ImporterTool
var _skin: SkinTool

func _enter_tree() -> void:
	_importer = ImporterTool.new()
	_skin = SkinTool.new()
	_mcp = McpServerTool.new(_importer, _skin)

	_dock = DockScript.new()
	_dock.setup(_importer, _skin, _mcp)
	add_control_to_dock(DOCK_SLOT_RIGHT_UL, _dock)

	if _mcp.load_enabled_setting():
		_mcp.start(false)
		_dock.refresh_status()

func _process(_delta: float) -> void:
	if _mcp != null:
		_mcp.poll()

func _exit_tree() -> void:
	if _mcp != null:
		_mcp.stop(false)
		_mcp = null
	if _dock != null:
		remove_control_from_docks(_dock)
		_dock.queue_free()
		_dock = null
