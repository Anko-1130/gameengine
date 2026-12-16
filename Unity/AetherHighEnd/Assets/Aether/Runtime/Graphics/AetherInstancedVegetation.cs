using System;
using UnityEngine;
using UnityEngine.Rendering;

namespace Aether.Graphics
{
    /// <summary>
    /// Deterministic GPU-instanced vegetation placement for HDRP.
    /// Geometry and material stay artist-authored; this component owns placement and submission.
    /// </summary>
    [ExecuteAlways]
    [DisallowMultipleComponent]
    public sealed class AetherInstancedVegetation : MonoBehaviour
    {
        private const int MaxInstancesPerDraw = 1023;

        [Header("Rendering")]
        [SerializeField] private Mesh mesh;
        [SerializeField] private Material material;

        [Header("Placement")]
        [SerializeField, Min(0)] private int instanceCount = 360;
        [SerializeField] private Vector2 areaSize = new Vector2(12f, 8f);
        [SerializeField] private int seed = 0x51A7;
        [SerializeField, Min(0.01f)] private float minScale = 0.65f;
        [SerializeField, Min(0.01f)] private float maxScale = 1.25f;
        [SerializeField, Range(0f, 1f)] private float heightJitter = 0.03f;

        private Matrix4x4[] localMatrices = Array.Empty<Matrix4x4>();
        private readonly Matrix4x4[] worldBatch = new Matrix4x4[MaxInstancesPerDraw];
        private Bounds localBounds;
        private bool cacheValid;

        public int InstanceCount => localMatrices.Length;

        private void OnEnable()
        {
            RebuildInstances();
            RenderPipelineManager.beginCameraRendering += OnBeginCameraRendering;
        }

        private void OnDisable()
        {
            RenderPipelineManager.beginCameraRendering -= OnBeginCameraRendering;
        }

        private void OnValidate()
        {
            instanceCount = Mathf.Clamp(instanceCount, 0, 1000000);
            areaSize.x = Mathf.Max(0.1f, areaSize.x);
            areaSize.y = Mathf.Max(0.1f, areaSize.y);
            minScale = Mathf.Max(0.01f, minScale);
            maxScale = Mathf.Max(minScale, maxScale);
            heightJitter = Mathf.Clamp01(heightJitter);
            RebuildInstances();
        }

        public void RebuildInstances()
        {
            cacheValid = false;

            if (mesh == null || instanceCount <= 0)
            {
                localMatrices = Array.Empty<Matrix4x4>();
                localBounds = new Bounds(Vector3.zero, Vector3.zero);
                cacheValid = true;
                return;
            }

            localMatrices = new Matrix4x4[instanceCount];
            uint randomState = unchecked((uint)seed);
            if (randomState == 0u) randomState = 0x6D2B79F5u;

            for (int i = 0; i < localMatrices.Length; i++)
            {
                float x = (Next01(ref randomState) - 0.5f) * areaSize.x;
                float z = (Next01(ref randomState) - 0.5f) * areaSize.y;
                float y = Next01(ref randomState) * heightJitter;
                float yaw = Next01(ref randomState) * 360f;
                float scale = Mathf.Lerp(minScale, maxScale, Next01(ref randomState));
                float widthScale = Mathf.Lerp(0.82f, 1.18f, Next01(ref randomState));
                float depthScale = Mathf.Lerp(0.82f, 1.18f, Next01(ref randomState));

                Vector3 position = new Vector3(x, y, z);
                Quaternion rotation = Quaternion.Euler(0f, yaw, 0f);
                Vector3 size = new Vector3(scale * widthScale, scale, scale * depthScale);
                localMatrices[i] = Matrix4x4.TRS(position, rotation, size);
            }

            float meshRadius = mesh.bounds.extents.magnitude * maxScale;
            Vector3 boundsSize = new Vector3(
                areaSize.x + meshRadius * 2f,
                Mathf.Max(1f, meshRadius * 2f + heightJitter),
                areaSize.y + meshRadius * 2f
            );
            localBounds = new Bounds(new Vector3(0f, meshRadius * 0.5f, 0f), boundsSize);
            cacheValid = true;
        }

        private void OnBeginCameraRendering(ScriptableRenderContext context, Camera camera)
        {
            if (camera == null || camera.cameraType == CameraType.Preview) return;
            if (mesh == null || material == null || localMatrices.Length == 0) return;

            if (!material.enableInstancing)
            {
                Debug.LogError(
                    "AetherInstancedVegetation requires GPU Instancing on its material.",
                    this
                );
                enabled = false;
                return;
            }

            if (!cacheValid) RebuildInstances();

            RenderParams renderParams = new RenderParams(material)
            {
                camera = camera,
                layer = gameObject.layer,
                worldBounds = TransformBounds(localBounds, transform.localToWorldMatrix),
                shadowCastingMode = ShadowCastingMode.On,
                receiveShadows = true,
                lightProbeUsage = LightProbeUsage.BlendProbes
            };

            Matrix4x4 localToWorld = transform.localToWorldMatrix;
            for (int start = 0; start < localMatrices.Length; start += MaxInstancesPerDraw)
            {
                int count = Mathf.Min(MaxInstancesPerDraw, localMatrices.Length - start);
                for (int i = 0; i < count; i++)
                {
                    worldBatch[i] = localToWorld * localMatrices[start + i];
                }

                Graphics.RenderMeshInstanced(ref renderParams, mesh, 0, worldBatch, count);
            }
        }

        private static Bounds TransformBounds(Bounds bounds, Matrix4x4 matrix)
        {
            Vector3 center = matrix.MultiplyPoint3x4(bounds.center);
            Vector3 extents = bounds.extents;
            Vector3 axisX = matrix.MultiplyVector(new Vector3(extents.x, 0f, 0f));
            Vector3 axisY = matrix.MultiplyVector(new Vector3(0f, extents.y, 0f));
            Vector3 axisZ = matrix.MultiplyVector(new Vector3(0f, 0f, extents.z));

            Vector3 worldExtents = new Vector3(
                Mathf.Abs(axisX.x) + Mathf.Abs(axisY.x) + Mathf.Abs(axisZ.x),
                Mathf.Abs(axisX.y) + Mathf.Abs(axisY.y) + Mathf.Abs(axisZ.y),
                Mathf.Abs(axisX.z) + Mathf.Abs(axisY.z) + Mathf.Abs(axisZ.z)
            );

            return new Bounds(center, worldExtents * 2f);
        }

        private static float Next01(ref uint state)
        {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            return (state & 0x00FFFFFFu) / 16777216f;
        }
    }
}
