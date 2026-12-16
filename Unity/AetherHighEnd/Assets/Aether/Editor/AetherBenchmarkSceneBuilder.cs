using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering.HighDefinition;
using UnityEngine.SceneManagement;
using UnityEngine.Rendering;

namespace Aether.Editor
{
    public static class AetherBenchmarkSceneBuilder
    {
        private const string GeneratedFolder = "Assets/Aether/Generated";
        private const string ScenesFolder = "Assets/Aether/Scenes";

        [MenuItem("AETHER/Graphics/Create HDRP Benchmark Scene")]
        private static void CreateBenchmarkScene()
        {
            if (!(GraphicsSettings.currentRenderPipeline is HDRenderPipelineAsset))
            {
                EditorUtility.DisplayDialog(
                    "HDRP is not configured",
                    "Complete Window > Rendering > HDRP Wizard first, then run this command again.",
                    "OK"
                );
                return;
            }

            if (!EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo()) return;

            EnsureFolder("Assets/Aether");
            EnsureFolder(GeneratedFolder);
            EnsureFolder(ScenesFolder);

            Scene scene = EditorSceneManager.NewScene(
                NewSceneSetup.EmptyScene,
                NewSceneMode.Single
            );

            Material floorMaterial = CreateLitMaterial(
                "Benchmark_Floor", new Color(0.52f, 0.55f, 0.57f), 0.02f, 0.18f
            );
            Material wallMaterial = CreateLitMaterial(
                "Benchmark_Wall", new Color(0.72f, 0.72f, 0.69f), 0f, 0.1f
            );
            Material redMaterial = CreateLitMaterial(
                "Benchmark_Red_Color_Bleed", new Color(0.66f, 0.09f, 0.07f), 0.05f, 0.28f
            );
            Material blueMaterial = CreateLitMaterial(
                "Benchmark_Blue_Color_Bleed", new Color(0.06f, 0.18f, 0.52f), 0.04f, 0.32f
            );
            Material brushedMetal = CreateLitMaterial(
                "Benchmark_Brushed_Metal", new Color(0.66f, 0.7f, 0.76f), 0.92f, 0.76f
            );
            Material emissiveMaterial = CreateLitMaterial(
                "Benchmark_Emissive", new Color(1f, 0.83f, 0.59f), 0.08f, 0.68f
            );
            if (emissiveMaterial.HasProperty("_EmissiveColor"))
                emissiveMaterial.SetColor("_EmissiveColor", new Color(3.5f, 1.65f, 0.55f, 1f));

            CreatePrimitive("Benchmark Floor", PrimitiveType.Plane,
                new Vector3(0f, 0f, 0f), new Vector3(3f, 1f, 2.4f), floorMaterial);
            CreatePrimitive("Benchmark Back Wall", PrimitiveType.Cube,
                new Vector3(0f, 3.5f, -12f), new Vector3(30f, 7f, 0.35f), wallMaterial);
            CreatePrimitive("Benchmark Left Wall", PrimitiveType.Cube,
                new Vector3(-15f, 3.5f, 0f), new Vector3(0.35f, 7f, 24f), wallMaterial);
            CreatePrimitive("Benchmark Right Wall", PrimitiveType.Cube,
                new Vector3(15f, 3.5f, 0f), new Vector3(0.35f, 7f, 24f), wallMaterial);

            CreatePrimitive("Red Color-Bleed Panel", PrimitiveType.Cube,
                new Vector3(-7.2f, 2.2f, -11.72f), new Vector3(4.2f, 3.2f, 0.18f), redMaterial);
            CreatePrimitive("Blue Color-Bleed Panel", PrimitiveType.Cube,
                new Vector3(7.2f, 2.2f, -11.72f), new Vector3(4.2f, 3.2f, 0.18f), blueMaterial);

            for (int i = 0; i < 9; i++)
            {
                float roughness = 0.06f + i * 0.115f;
                float metalness = i % 3 == 0 ? 0.92f : (i % 3 == 1 ? 0.48f : 0.04f);
                Color tint = i % 2 == 0
                    ? new Color(0.76f, 0.78f, 0.82f)
                    : new Color(0.77f, 0.64f, 0.47f);

                Material sphereMaterial = CreateLitMaterial(
                    $"Benchmark_Sphere_{i + 1:00}",
                    tint,
                    metalness,
                    1f - roughness
                );

                CreatePrimitive(
                    $"PBR Roughness {roughness:F2} Metalness {metalness:F2}",
                    PrimitiveType.Sphere,
                    new Vector3(-10f + i * 2.5f, 1.05f, -5.1f),
                    Vector3.one * 1.36f,
                    sphereMaterial
                );
            }

            for (int i = 0; i < 5; i++)
            {
                CreatePrimitive(
                    $"Reflection Corridor Frame {i + 1}",
                    PrimitiveType.Cube,
                    new Vector3(0f, 2.8f, -1.8f - i * 1.75f),
                    new Vector3(8.8f, 5.6f, 0.12f),
                    i % 2 == 0 ? brushedMetal : wallMaterial
                );
            }

            CreatePrimitive("Emissive Corridor Strip", PrimitiveType.Cube,
                new Vector3(0f, 5.75f, -4.8f), new Vector3(0.18f, 0.2f, 17f), emissiveMaterial);

            CreateLight(
                "Warm Point Light", LightType.Point, new Vector3(-4.5f, 3.1f, -2.8f),
                Color(1f, 0.7f, 0.42f), 2500f, 18f, 0f, Vector3.zero
            );
            CreateLight(
                "Cool Spot Light", LightType.Spot, new Vector3(5.5f, 5.8f, -1.2f),
                Color(0.62f, 0.74f, 1f), 5200f, 24f, 36f, new Vector3(2f, 0f, -8f)
            );
            CreateLight(
                "Warm Directional Key", LightType.Directional, new Vector3(-6f, 9f, 7f),
                Color(1f, 0.89f, 0.76f), 50000f, 0f, 0f, new Vector3(0f, 0f, 0f)
            );

            GameObject probeObject = new GameObject("Benchmark Box Reflection Probe");
            ReflectionProbe probe = probeObject.AddComponent<ReflectionProbe>();
            probe.mode = ReflectionProbeMode.Realtime;
            probe.refreshMode = ReflectionProbeRefreshMode.OnAwake;
            probe.resolution = 256;
            probe.boxProjection = true;
            probe.size = new Vector3(8f, 5f, 16f);
            probe.center = new Vector3(0f, 2.5f, -5f);

            HDAdditionalReflectionData hdProbe = probeObject.AddComponent<HDAdditionalReflectionData>();
            hdProbe.settingsRaw.mode = ProbeSettings.Mode.Realtime;
            hdProbe.settingsRaw.realtimeMode = ProbeSettings.RealtimeMode.OnEnable;
            hdProbe.settingsRaw.timeSlicing = false;
            hdProbe.influenceVolume.shape = InfluenceShape.Box;
            hdProbe.influenceVolume.boxSize = new Vector3(8f, 5f, 16f);
            hdProbe.influenceVolume.boxBlendDistancePositive = new Vector3(0.8f, 0.8f, 0.8f);
            hdProbe.influenceVolume.boxBlendDistanceNegative = new Vector3(0.8f, 0.8f, 0.8f);

            CreateBenchmarkLightingVolume();

            Mesh leafMesh = CreateLeafMesh();
            string leafMeshPath = AssetDatabase.GenerateUniqueAssetPath(
                GeneratedFolder + "/Benchmark_Leaf_Mesh.asset"
            );
            AssetDatabase.CreateAsset(leafMesh, leafMeshPath);

            Material leafMaterial = CreateLitMaterial(
                "Benchmark_Foliage", new Color(0.32f, 0.52f, 0.22f), 0f, 0.22f
            );
            if (leafMaterial.HasProperty("_DoubleSidedEnable"))
                leafMaterial.SetFloat("_DoubleSidedEnable", 1f);
            leafMaterial.doubleSidedGI = true;
            EditorUtility.SetDirty(leafMaterial);

            GameObject foliageObject = new GameObject("Benchmark GPU Instanced Foliage");
            foliageObject.transform.position = new Vector3(0f, 0f, -1f);
            var foliage = foliageObject.AddComponent<Aether.Graphics.AetherInstancedVegetation>();
            SerializedObject foliageSerialized = new SerializedObject(foliage);
            foliageSerialized.FindProperty("mesh").objectReferenceValue = leafMesh;
            foliageSerialized.FindProperty("material").objectReferenceValue = leafMaterial;
            foliageSerialized.FindProperty("instanceCount").intValue = 360;
            foliageSerialized.FindProperty("areaSize").vector2Value = new Vector2(12f, 8f);
            foliageSerialized.FindProperty("seed").intValue = 0x51A7;
            foliageSerialized.FindProperty("minScale").floatValue = 0.65f;
            foliageSerialized.FindProperty("maxScale").floatValue = 1.25f;
            foliageSerialized.ApplyModifiedPropertiesWithoutUndo();
            foliage.RebuildInstances();

            GameObject cameraObject = new GameObject("Main Camera");
            Camera camera = cameraObject.AddComponent<Camera>();
            cameraObject.tag = "MainCamera";
            camera.transform.position = new Vector3(0f, 4.5f, 21f);
            camera.transform.LookAt(new Vector3(0f, 2.2f, -5f));
            camera.fieldOfView = 55f;
            camera.nearClipPlane = 0.05f;
            camera.farClipPlane = 300f;
            camera.clearFlags = CameraClearFlags.SolidColor;
            camera.backgroundColor = new Color(0.045f, 0.055f, 0.07f);

            HDAdditionalCameraData cameraData = cameraObject.AddComponent<HDAdditionalCameraData>();
            cameraData.customRenderingSettings = true;
            ref FrameSettings cameraFrameSettings = ref cameraData.renderingPathCustomFrameSettings;
            cameraFrameSettings.SetEnabled(FrameSettingsField.SSGI, true);
            cameraFrameSettings.SetEnabled(FrameSettingsField.ContactShadows, true);
            ref FrameSettingsOverrideMask cameraFrameSettingsMask =
                ref cameraData.renderingPathCustomFrameSettingsOverrideMask;
            cameraFrameSettingsMask.mask[(uint)FrameSettingsField.SSGI] = true;
            cameraFrameSettingsMask.mask[(uint)FrameSettingsField.ContactShadows] = true;

            GameObject runnerObject = new GameObject("AETHER Graphics Benchmark Runner");
            runnerObject.AddComponent<Aether.Graphics.AetherGraphicsBenchmarkRunner>();

            AssetDatabase.SaveAssets();
            string scenePath = AssetDatabase.GenerateUniqueAssetPath(
                ScenesFolder + "/AetherGraphicsBenchmark.unity"
            );
            EditorSceneManager.SaveScene(scene, scenePath);
            Selection.activeGameObject = cameraObject;

            Debug.Log(
                $"AETHER HDRP benchmark scene created at {scenePath}. " +
                "The foliage batch is GPU-instanced; GI and hardware ray tracing still require HDRP Wizard configuration."
            );
        }

        private static void CreateBenchmarkLightingVolume()
        {
            var profile = ScriptableObject.CreateInstance<VolumeProfile>();
            profile.name = "AETHER HDRP Benchmark Volume Profile";

            GlobalIllumination gi = profile.Add<GlobalIllumination>();
            gi.enable.overrideState = true;
            gi.enable.value = true;
            gi.tracing.overrideState = true;
            gi.tracing.value = RayCastingMode.RayMarching;
            gi.fullResolutionSS.overrideState = true;
            gi.fullResolutionSS.value = true;
            gi.depthBufferThickness.overrideState = true;
            gi.depthBufferThickness.value = 0.1f;

            ContactShadows contact = profile.Add<ContactShadows>();
            contact.enable.overrideState = true;
            contact.enable.value = true;
            contact.length.overrideState = true;
            contact.length.value = 0.2f;
            contact.opacity.overrideState = true;
            contact.opacity.value = 0.85f;
            contact.maxDistance.overrideState = true;
            contact.maxDistance.value = 25f;

            VisualEnvironment environment = profile.Add<VisualEnvironment>();
            environment.skyType.overrideState = true;
            environment.skyType.value = (int)SkyType.PhysicallyBased;
            environment.skyAmbientMode.overrideState = true;
            environment.skyAmbientMode.value = SkyAmbientMode.Dynamic;
            profile.Add<PhysicallyBasedSky>(true);

            string profilePath = AssetDatabase.GenerateUniqueAssetPath(
                GeneratedFolder + "/AETHER_HDRP_Benchmark_Volume_Profile.asset"
            );
            AssetDatabase.CreateAsset(profile, profilePath);

            var volumeObject = new GameObject("AETHER HDRP Benchmark Global Volume");
            var volume = volumeObject.AddComponent<Volume>();
            volume.isGlobal = true;
            volume.priority = 10f;
            volume.sharedProfile = profile;
        }

        private static Material CreateLitMaterial(
            string name,
            UnityEngine.Color baseColor,
            float metallic,
            float smoothness
        )
        {
            Shader shader = Shader.Find("HDRP/Lit");
            if (shader == null)
                throw new System.InvalidOperationException(
                    "HDRP/Lit shader was not found. Confirm the HDRP package is resolved."
                );

            var material = new Material(shader) { name = name, enableInstancing = true };
            if (material.HasProperty("_BaseColor")) material.SetColor("_BaseColor", baseColor);
            if (material.HasProperty("_Metallic")) material.SetFloat("_Metallic", metallic);
            if (material.HasProperty("_Smoothness")) material.SetFloat("_Smoothness", smoothness);

            string path = AssetDatabase.GenerateUniqueAssetPath(
                GeneratedFolder + "/" + name + ".mat"
            );
            AssetDatabase.CreateAsset(material, path);
            return material;
        }

        private static void CreatePrimitive(
            string name,
            PrimitiveType type,
            Vector3 position,
            Vector3 scale,
            Material material
        )
        {
            GameObject instance = GameObject.CreatePrimitive(type);
            instance.name = name;
            instance.transform.position = position;
            instance.transform.localScale = scale;

            Collider collider = instance.GetComponent<Collider>();
            if (collider != null) Object.DestroyImmediate(collider);

            MeshRenderer renderer = instance.GetComponent<MeshRenderer>();
            renderer.sharedMaterial = material;
            renderer.shadowCastingMode = ShadowCastingMode.On;
            renderer.receiveShadows = true;
        }

        private static void CreateLight(
            string name,
            LightType type,
            Vector3 position,
            UnityEngine.Color color,
            float intensity,
            float range,
            float spotAngle,
            Vector3 target
        )
        {
            GameObject lightObject = new GameObject(name);
            lightObject.transform.position = position;
            Light light = lightObject.AddComponent<Light>();
            if (lightObject.GetComponent<HDAdditionalLightData>() == null)
                lightObject.AddComponent<HDAdditionalLightData>();

            light.type = type;
            light.color = color;
            light.lightUnit = type == LightType.Directional ? LightUnit.Lux : LightUnit.Lumen;
            light.intensity = intensity;
            light.range = range;
            light.spotAngle = spotAngle;
            light.shadows = LightShadows.Soft;
            light.shadowStrength = 0.85f;

            if (type == LightType.Spot)
                lightObject.transform.rotation = Quaternion.LookRotation(target - position);
            else if (type == LightType.Directional)
                lightObject.transform.rotation = Quaternion.Euler(50f, -30f, 0f);
        }

        private static Mesh CreateLeafMesh()
        {
            var mesh = new Mesh { name = "AETHER Benchmark Leaf" };
            mesh.vertices = new[]
            {
                new Vector3(-0.32f, 0f, 0f),
                new Vector3( 0.32f, 0f, 0f),
                new Vector3(-0.22f, 1.25f, 0f),
                new Vector3( 0.22f, 1.25f, 0f)
            };
            mesh.uv = new[]
            {
                new Vector2(0f, 0f),
                new Vector2(1f, 0f),
                new Vector2(0.16f, 1f),
                new Vector2(0.84f, 1f)
            };
            mesh.triangles = new[] { 0, 2, 1, 1, 2, 3 };
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();
            return mesh;
        }

        private static void EnsureFolder(string path)
        {
            string[] parts = path.Split('/');
            string current = parts[0];
            for (int i = 1; i < parts.Length; i++)
            {
                string next = current + "/" + parts[i];
                if (!AssetDatabase.IsValidFolder(next))
                    AssetDatabase.CreateFolder(current, parts[i]);
                current = next;
            }
        }

        private static UnityEngine.Color Color(float r, float g, float b)
        {
            return new UnityEngine.Color(r, g, b, 1f);
        }
    }
}
