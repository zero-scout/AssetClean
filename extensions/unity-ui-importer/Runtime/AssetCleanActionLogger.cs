using UnityEngine;

namespace AssetClean.UI
{
    [DisallowMultipleComponent]
    public sealed class AssetCleanActionLogger : MonoBehaviour
    {
        public void OnButtonClick(string nodeId)
        {
            Debug.Log($"[AssetCleanUI] button clicked: {nodeId}", this);
        }
    }
}
