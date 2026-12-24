#if UNITY_EDITOR
using System;
using System.IO;
using System.Collections.Generic;
using UnityEngine;
using UnityEditor;
using UnityEngine.Tilemaps;

// Put this script in an Editor directory. The importer only runs from its menu item.
// A second import creates a new output folder and a new Grid; it never overwrites the first one.
namespace AssetClean.EditorTools
{
    public static class TerrainImporter
    {
        [Serializable] class Layer { public string name; public int columns, rows; public int[] tiles; }
        [Serializable] class Map { public int width, height, size; public Layer[] layers; }

        const string Menu = "Assets/AssetClean/Import Terrain";

        [MenuItem(Menu, true)]
        static bool CanImport() => AssetDatabase.GetAssetPath(Selection.activeObject).EndsWith("/map.unity.json", StringComparison.Ordinal);

        [MenuItem(Menu)]
        static void Import()
        {
            var source = AssetDatabase.GetAssetPath(Selection.activeObject);
            if (!CanImport()) return;
            var folder = Path.GetDirectoryName(source).Replace('\\', '/');
            var map = JsonUtility.FromJson<Map>(File.ReadAllText(source));
            if (map == null || map.width < 4 || map.height < 4 || map.width > 96 || map.height > 96 ||
                (map.size != 16 && map.size != 32 && map.size != 64) || map.layers == null ||
                map.layers.Length < 5 || map.layers.Length > 6)
                throw new InvalidDataException("Invalid AssetClean terrain.");
            var names = new [] { "grass", "sand", "water", "stone", "snow", "details" };
            for (int n = 0; n < map.layers.Length; n++)
            {
                var layer = map.layers[n];
                if (layer == null || layer.name != names[n] || layer.tiles == null || layer.tiles.Length != map.width * map.height ||
                    layer.columns != (n < 5 ? 4 : map.width) || layer.rows != (n < 5 ? 4 : map.height) ||
                    !File.Exists(folder + "/" + names[n] + ".png"))
                    throw new InvalidDataException("A terrain layer or atlas is missing or invalid.");
                foreach (int id in layer.tiles)
                    if (id < -1 || id >= layer.columns * layer.rows) throw new InvalidDataException("Tile ID out of range.");
            }
            string guid = AssetDatabase.CreateFolder(folder, "TerrainTiles");
            string output = AssetDatabase.GUIDToAssetPath(guid);
            if (string.IsNullOrEmpty(output)) throw new IOException("Cannot create terrain asset folder.");
            var root = new GameObject("Terrain", typeof(Grid));
            Undo.RegisterCreatedObjectUndo(root, "Import terrain");
            for (int n = 0; n < map.layers.Length; n++)
            {
                Layer layer = map.layers[n];
                var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false);
                if (!texture.LoadImage(File.ReadAllBytes(folder + "/" + layer.name + ".png")) ||
                    texture.width != layer.columns * map.size || texture.height != layer.rows * map.size)
                    throw new InvalidDataException("Incorrect atlas dimensions: " + layer.name);
                texture.filterMode = FilterMode.Point;
                texture.wrapMode = TextureWrapMode.Clamp;
                texture.name = layer.name;
                string asset = output + "/" + layer.name + ".asset";
                AssetDatabase.CreateAsset(texture, asset);
                var go = new GameObject(layer.name, typeof(Tilemap), typeof(TilemapRenderer));
                go.transform.SetParent(root.transform, false);
                go.GetComponent<TilemapRenderer>().sortingOrder = n;
                var cells = new TileBase[map.width * map.height];
                var tiles = new Dictionary<int, Tile>();
                for (int i = 0; i < cells.Length; i++)
                {
                    int id = layer.tiles[i];
                    if (id < 0) continue;
                    if (!tiles.TryGetValue(id, out var tile))
                    {
                        int x = id % layer.columns;
                        int y = layer.rows - 1 - id / layer.columns;
                        var rect = new Rect(x * map.size, y * map.size, map.size, map.size);
                        var sprite = Sprite.Create(texture, rect, new Vector2(.5f, .5f), map.size, 0, SpriteMeshType.FullRect);
                        sprite.name = layer.name + "_" + id;
                        AssetDatabase.AddObjectToAsset(sprite, asset);
                        tile = ScriptableObject.CreateInstance<Tile>();
                        tile.name = sprite.name + "_tile";
                        tile.sprite = sprite;
                        tile.colliderType = Tile.ColliderType.None;
                        AssetDatabase.AddObjectToAsset(tile, asset);
                        tiles.Add(id, tile);
                    }
                    int row = map.height - 1 - i / map.width;
                    cells[row * map.width + i % map.width] = tile;
                }
                go.GetComponent<Tilemap>().SetTilesBlock(new BoundsInt(0, 0, 0, map.width, map.height, 1), cells);
                EditorUtility.SetDirty(texture);
            }
            AssetDatabase.SaveAssets();
            Selection.activeGameObject = root;
            if (SceneView.lastActiveSceneView != null) SceneView.lastActiveSceneView.FrameSelected();
        }
    }
}
#endif
