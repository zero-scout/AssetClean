# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender extension for one-way, user-paired local GLB updates."""
import hashlib
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from time import monotonic
from uuid import uuid4

import bpy
from bpy.app.handlers import persistent
from mathutils import Matrix, Vector

ID_KEY = "assetclean_link_id"
INDEX = "assetclean-link.json"
MAX_BYTES = 32 * 1024 * 1024
MAX_OBJECTS = 128
MAX_INDEX = 128 * 1024
_busy = False
_due = 0
_last_target = None
_owners = {}


def _identity(obj):
    # Blender duplicates custom properties when duplicating a mesh object.
    key = obj.get(ID_KEY)
    if isinstance(key, str) and re.fullmatch("[a-f0-9]{32}", key):
        owner = _owners.get(key)
        peers = [o for o in bpy.data.objects if o.get(ID_KEY) == key]
        if len(peers) == 1 or (owner or min(o.session_uid for o in peers)) == obj.session_uid:
            _owners[key] = obj.session_uid
            return key
    key = uuid4().hex
    obj[ID_KEY] = key
    _owners[key] = obj.session_uid
    return key


def _export(context, obj, path):
    # Bake modifiers and center a temporary mesh. Leave source geometry, parenting,
    # animation, transforms and the user's selection untouched after export.
    dg = context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(dg)
    mesh = bpy.data.meshes.new_from_object(evaluated, depsgraph=dg)
    copy = None
    active = context.view_layer.objects.active
    selected = list(context.selected_objects)
    try:
        if not mesh.polygons:
            raise ValueError("活动物体没有可导出的面")
        copy = bpy.data.objects.new("AssetClean", mesh)
        context.scene.collection.objects.link(copy)
        for i, slot in enumerate(evaluated.material_slots):
            if i < len(mesh.materials) and slot.material:
                mesh.materials[i] = slot.material
        mesh.transform(obj.matrix_world.to_3x3().to_4x4())
        mesh.update()
        context.view_layer.update()
        center = sum((Vector(corner) for corner in copy.bound_box), Vector()) / 8
        mesh.transform(Matrix.Translation(-center))
        mesh.update()
        for other in selected:
            other.select_set(False)
        copy.select_set(True)
        context.view_layer.objects.active = copy
        result = bpy.ops.export_scene.gltf(
            filepath=str(path), export_format="GLB", use_selection=True,
            export_yup=True, export_materials="EXPORT", export_normals=True,
            export_texcoords=True, export_animations=False, export_cameras=False,
            export_lights=False, export_extras=False, export_skins=False,
        )
        if "FINISHED" not in result or not path.is_file():
            raise ValueError("请检查 Blender 内置 glTF 2.0 导出器")
    finally:
        if copy is not None:
            bpy.data.objects.remove(copy, do_unlink=True)
        bpy.data.meshes.remove(mesh)
        for other in selected:
            other.select_set(True)
        context.view_layer.objects.active = active
        # Flush temporary selection / object removal while the handler is muted.
        context.view_layer.update()


def _publish(context):
    obj = context.active_object
    if not obj or obj.type != "MESH" or not obj.select_get() or context.mode != "OBJECT":
        raise ValueError("请在物体模式选中一个网格物体")
    if obj.library:
        raise ValueError("请先将链接的物体转为本地副本")
    settings = context.window_manager.assetclean_link
    folder = Path(bpy.path.abspath(settings.folder))
    if not settings.folder or not folder.is_absolute() or not folder.is_dir():
        raise ValueError("请选择一个本机专用目录")
    index = folder / INDEX
    manifest = {"format": "assetclean.link/1", "objects": {}}
    if index.exists():
        if index.is_symlink() or index.stat().st_size > MAX_INDEX:
            raise ValueError("请使用新的本机专用目录")
        manifest = json.loads(index.read_text(encoding="utf-8"))
        if (not isinstance(manifest, dict) or manifest.get("format") != "assetclean.link/1"
                or not isinstance(manifest.get("objects"), dict)):
            raise ValueError("目录包含其他格式的索引，请更换目录")
    objects = manifest["objects"]
    key = _identity(obj)
    if key not in objects and len(objects) >= MAX_OBJECTS:
        raise ValueError("目录物体已达 128 个，请更换目录")
    with TemporaryDirectory(dir=folder, prefix=".assetclean-") as work:
        glb = Path(work) / "mesh.glb"
        _export(context, obj, glb)
        size = glb.stat().st_size
        if size > MAX_BYTES:
            raise ValueError("单个物体超过 32 MiB，请减面或缩小贴图")
        digest = hashlib.sha256(glb.read_bytes()).hexdigest()
        previous = objects.get(key, {})
        dest = folder / f"assetclean-{key}.glb"
        if dest.is_symlink() or (dest.exists() and key not in objects):
            raise ValueError("目标文件已被占用，请更换目录")
        if (dest.is_file() and previous.get("sha256") == digest
                and previous.get("name") == obj.name and dest.stat().st_size == size
                and hashlib.sha256(dest.read_bytes()).hexdigest() == digest):
            return f"已同步 {obj.name}"
        revision = previous.get("revision", 0) + 1
        objects[key] = {"name": obj.name, "revision": revision, "size": size, "sha256": digest}
        draft = Path(work) / INDEX
        draft.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        if draft.stat().st_size > MAX_INDEX:
            raise ValueError("索引过大，请更换目录")
        # The consumer reads only committed revisions and verifies the matching digest.
        glb.replace(dest)
        draft.replace(index)
        return f"{obj.name} · 版本 {revision}"


def _send(context):
    global _busy, _due
    if _busy:
        return False
    _busy = True
    settings = context.window_manager.assetclean_link
    try:
        settings.status = _publish(context)
        return True
    except Exception as exc:
        settings.status = str(exc)[:144]
        settings.automatic = False
        return False
    finally:
        _due = 0
        _busy = False


@persistent
def _on_update(scene, depsgraph):
    global _due
    wm = bpy.context.window_manager
    if _busy or not wm or not wm.assetclean_link.automatic:
        return
    obj = bpy.context.active_object
    if not obj or obj.type != "MESH":
        return
    relevant = {obj, obj.data}
    for slot in obj.material_slots:
        if slot.material:
            relevant.update((slot.material, slot.material.node_tree))
    if any(u.id.original in relevant for u in depsgraph.updates):
        _due = monotonic() + 0.45


def _tick():
    global _last_target, _due
    context = bpy.context
    settings = context.window_manager.assetclean_link
    if not settings.automatic or not settings.folder:
        _last_target, _due = None, 0
        return 0.5
    obj = context.active_object
    if not obj or obj.type != "MESH" or not obj.select_get():
        _last_target, _due = None, 0
        return 0.25
    target = (settings.folder, obj.session_uid, obj.name)
    if target != _last_target:
        _last_target, _due = target, monotonic() + 0.45
    if _due and monotonic() >= _due and context.mode == "OBJECT" and not _busy:
        _send(context)
        if context.screen:
            for area in context.screen.areas:
                if area.type == "VIEW_3D":
                    area.tag_redraw()
    return 0.15


@persistent
def _reset(_):
    global _last_target, _due
    _last_target, _due = None, 0
    _owners.clear()
    if bpy.context.window_manager:
        settings = bpy.context.window_manager.assetclean_link
        settings.automatic = False
        settings.folder = ""
        settings.status = ""


class ASSETCLEAN_PG_settings(bpy.types.PropertyGroup):
    folder: bpy.props.StringProperty(name="同步目录", subtype="DIR_PATH", options={"SKIP_SAVE"})
    automatic: bpy.props.BoolProperty(name="自动同步活动物体", options={"SKIP_SAVE"})
    status: bpy.props.StringProperty(options={"SKIP_SAVE"})


class ASSETCLEAN_OT_push(bpy.types.Operator):
    bl_idname = "assetclean.push_active"
    bl_label = "发送活动物体"
    bl_description = "发送活动网格，不上传源文件，首次同步写入物体标识"

    def execute(self, context):
        ok = _send(context)
        self.report({"INFO" if ok else "ERROR"}, context.window_manager.assetclean_link.status)
        return {"FINISHED"} if ok else {"CANCELLED"}


class ASSETCLEAN_PT_link(bpy.types.Panel):
    bl_label = "AssetClean Link"
    bl_idname = "ASSETCLEAN_PT_link"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "AssetClean"

    def draw(self, context):
        layout = self.layout
        settings = context.window_manager.assetclean_link
        layout.label(text="网页与此处选择同一专用目录")
        row = layout.row()
        row.enabled = not settings.automatic
        row.prop(settings, "folder", text="")
        row = layout.column()
        row.enabled = bool(settings.folder)
        row.operator("assetclean.push_active", icon="EXPORT")
        row.prop(settings, "automatic")
        if settings.status:
            layout.label(text=settings.status)


CLASSES = [ASSETCLEAN_PG_settings, ASSETCLEAN_OT_push, ASSETCLEAN_PT_link]


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.WindowManager.assetclean_link = bpy.props.PointerProperty(type=ASSETCLEAN_PG_settings)
    bpy.app.handlers.depsgraph_update_post.append(_on_update)
    bpy.app.handlers.load_post.append(_reset)
    bpy.app.timers.register(_tick, first_interval=0.5, persistent=True)


def unregister():
    if bpy.app.timers.is_registered(_tick):
        bpy.app.timers.unregister(_tick)
    bpy.app.handlers.load_post.remove(_reset)
    bpy.app.handlers.depsgraph_update_post.remove(_on_update)
    _reset(None)
    del bpy.types.WindowManager.assetclean_link
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
