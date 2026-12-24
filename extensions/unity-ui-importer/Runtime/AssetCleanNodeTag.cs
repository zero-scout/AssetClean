using System;
using UnityEngine;

namespace AssetClean.UI
{
    [DisallowMultipleComponent]
    public sealed class AssetCleanNodeTag : MonoBehaviour
    {
        public string nodeId = string.Empty;
        public bool managedRoot;
        public string[] managedComponentTypes = Array.Empty<string>();
    }
}
