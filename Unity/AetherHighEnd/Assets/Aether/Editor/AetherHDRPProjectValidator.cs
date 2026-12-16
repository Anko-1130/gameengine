using System;
using System.Linq;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.HighDefinition;

namespace Aether.Editor
{
    public static class AetherHDRPProjectValidator
    {
        [MenuItem("AETHER/Graphics/Apply High-End Windows Defaults")]
        private static void ApplyHighEndWindowsDefaults()
        {
            if (!EditorUtility.DisplayDialog(
                "Apply AETHER High-End Defaults",
                "This sets Linear color space and prioritizes Direct3D 12 with Direct3D 11 fallback " +
                "for Windows 64-bit builds. It does not overwrite HDRP assets or quality profiles.",
                "Apply",
                "Cancel"))
            {
                return;
            }

            PlayerSettings.colorSpace = ColorSpace.Linear;
            PlayerSettings.SetGraphicsAPIs(
                BuildTarget.StandaloneWindows64,
                new[]
                {
                    GraphicsDeviceType.Direct3D12,
                    GraphicsDeviceType.Direct3D11
                }
            );

            AssetDatabase.SaveAssets();
            Debug.Log(
                "AETHER defaults applied. Run AETHER > Graphics > Validate HDRP Project, " +
                "then complete any remaining steps in Window > Rendering > HDRP Wizard."
            );
        }

        [MenuItem("AETHER/Graphics/Validate HDRP Project")]
        private static void ValidateHDRPProject()
        {
            bool valid = true;
            var pipeline = GraphicsSettings.currentRenderPipeline;
            bool isHDRP = pipeline is HDRenderPipelineAsset;

            if (!isHDRP)
            {
                valid = false;
                Debug.LogError(
                    "The active Render Pipeline is not HDRP. Open Window > Rendering > HDRP Wizard, " +
                    "create/assign the HDRP Pipeline Asset and Global Settings, then validate again."
                );
            }
            else
            {
                Debug.Log("HDRP pipeline asset is active.");
            }

            if (PlayerSettings.colorSpace != ColorSpace.Linear)
            {
                valid = false;
                Debug.LogError("Linear color space is required. Run Apply High-End Windows Defaults.");
            }
            else
            {
                Debug.Log("Linear color space is active.");
            }

            if (!SystemInfo.supportsComputeShaders)
            {
                valid = false;
                Debug.LogError("The current graphics device does not support Compute Shaders; HDRP cannot run.");
            }
            else
            {
                Debug.Log("Compute Shader support is available.");
            }

            if (!SystemInfo.supportsInstancing)
            {
                valid = false;
                Debug.LogError("GPU instancing is not supported by the current graphics device.");
            }
            else
            {
                Debug.Log("GPU instancing is supported.");
            }

            GraphicsDeviceType[] apis = PlayerSettings.GetGraphicsAPIs(BuildTarget.StandaloneWindows64);
            bool hasD3D12 = apis.Contains(GraphicsDeviceType.Direct3D12);
            if (!hasD3D12)
            {
                Debug.LogWarning(
                    "Direct3D 12 is not in the Windows 64-bit Graphics APIs list. " +
                    "Hardware ray tracing requires a supported API and GPU."
                );
            }

            if (SystemInfo.supportsRayTracing)
            {
                Debug.Log("The current graphics device reports ray-tracing support.");
            }
            else
            {
                Debug.LogWarning(
                    "The current graphics device does not report ray-tracing support. " +
                    "HDRP raster features remain usable; hardware ray tracing will be unavailable."
                );
            }

            Debug.Log(
                $"AETHER HDRP validation {(valid ? "passed" : "has blocking issues")}. " +
                $"Editor GPU: {SystemInfo.graphicsDeviceName}; API: {SystemInfo.graphicsDeviceType}; " +
                $"Windows player APIs: {string.Join(", ", apis)}."
            );
        }
    }
}
