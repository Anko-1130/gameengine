import * as THREE from 'three/webgpu';
import type { WebGLRenderer } from 'three';
import { MeshStandardNodeMaterial, MeshPhysicalNodeMaterial, VolumeNodeMaterial } from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import {
  add,
  diffuseColor,
  float,
  metalness,
  mrt,
  normalView,
  normalLocal,
  normalWorld,
  positionLocal,
  positionGeometry,
  positionPrevious,
  uv,
  positionWorld,
  uniform,
  texture,
  mix,
  clamp,
  dot,
  normalize,
  pow,
  sqrt,
  smoothstep,
  fract,
  step,
  floor,
  min,
  max,
  output,
  packNormalToRGB,
  pass,
  roughness,
  screenUV,
  sample,
  unpackRGBToNormal,
  vec2,
  vec3,
  vec4,
  velocity,
  reflectVector,
  pmremTexture,
  shadow,
} from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { temporalReproject } from 'three/addons/tsl/display/TemporalReprojectNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { bayer16 } from 'three/addons/tsl/math/Bayer.js';
import {
  screenCoordinate,
  cameraPosition,
  time,
  Fn,
} from 'three/tsl';
import type { VolumetricFogSettings } from './VolumetricFogPass';
import { DEFAULT_VOLUMETRIC_FOG_SETTINGS, validateVolumetricFogSettings } from './VolumetricFogPass';
import { Entity } from '../core/Entity';
import { Scene } from '../core/Scene';
import { Transform } from '../components/Transform';
import {
  InstancedMeshComponent,
  LODComponent,
  MeshComponent,
  Object3DComponent,
} from '../components/RenderComponents';
import { TerrainComponent } from '../components/TerrainComponent';
import type { RenderProfile, RenderQuality } from './Renderer';
import { GIProbeVolume } from './GIProbeVolume';
import { ReflectionProbeComponent } from '../components/ReflectionProbeComponent';
import { MeshletDrawingPipeline } from 'three/addons/pipelines/MeshletDrawingPipeline.js';
import { GICaptureScheduler } from './GICaptureScheduler';
import { EnvironmentIrradiance } from './EnvironmentIrradiance';
import { pcssShadowFilter } from './WebGPUShadowFilter';
import { AtmosphereLut } from './AtmosphereLut';
import { AtmosphereScatteringLut } from './AtmosphereScatteringLut';
import { applyGIBakeAsset, createGIBakeAsset, type GIBakeAsset } from './GIBakeAsset';

export interface WebGPURenderCapabilities {
  backend: 'webgpu';
  supportsDeferredGBuffer: true;
  supportsCompute: true;
  supportsStorageBuffers: true;
  supportsIndirectDraw: true;
  supportsGpuDrivenMeshlets: true;
  supportsScreenSpaceGI: true;
  supportsScreenSpaceReflections: true;
  supportsCascadedShadows: true;
  supportsLocalShadows: true;
  supportsSpotLightShadows: true;
  supportsAtmosphericSky: true;
  supportsVolumetricFog: true;
  supportsVolumetricTemporalHistory: true;
  supportsVolumetricShadowing: true;
  supportsSpatialGIProbes: true;
  supportsGIProbeCapture: true;
  supportsLocalReflectionProbes: true;
  supportsFoliageSubsurface: true;
  supportsFoliageThicknessMap: true;
  supportsCustomGLSLMaterials: false;
}

interface NativeVegetationMetadata {
  supported: boolean;
  wind?: {
    amplitude: number;
    frequency: number;
    speed: number;
    gust: number;
    baseY: number;
    topY: number;
  } | null;
  foliage?: {
    transmissionStrength: number;
    transmissionColor: [number, number, number];
    thickness: number;
    transmissionWrap: number;
    absorptionColor: [number, number, number];
    scatteringPower: number;
    thicknessMap: THREE.Texture | null;
  } | null;
}

interface RenderableRecord {
  source: object;
  visualRoot: THREE.Group;
  materials: Map<THREE.Material, THREE.Material>;
}

/**
 * Native WebGPU renderer for the editor/runtime scene.
 *
 * The implementation uses Three.js r187's WebGPU renderer and TSL render
 * pipeline. Legacy GLSL hooks are deliberately not carried into the WebGPU
 * backend: source assets are left untouched and their standard PBR parameters
 * are copied into backend-owned materials. Unsupported custom effects are
 * reported instead of mutating or silently changing source materials.
 */
export class WebGPUEngineRenderer {
  readonly renderer: THREE.WebGPURenderer;
  readonly world = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 1, 0.05, 3000);
  readonly controls: OrbitControls;
  readonly transformControls: TransformControls;
  readonly capabilities: WebGPURenderCapabilities = {
    backend: 'webgpu',
    supportsDeferredGBuffer: true,
    supportsCompute: true,
    supportsStorageBuffers: true,
    supportsIndirectDraw: true,
    supportsGpuDrivenMeshlets: true,
    supportsScreenSpaceGI: true,
    supportsScreenSpaceReflections: true,
    supportsCascadedShadows: true,
    supportsLocalShadows: true,
    supportsSpotLightShadows: true,
    supportsAtmosphericSky: true,
    supportsVolumetricFog: true,
    supportsVolumetricTemporalHistory: true,
    supportsVolumetricShadowing: true,
    supportsSpatialGIProbes: true,
    supportsGIProbeCapture: true,
    supportsLocalReflectionProbes: true,
    supportsFoliageSubsurface: true,
    supportsFoliageThicknessMap: true,
    supportsCustomGLSLMaterials: false,
  };

  private readonly sky: SkyMesh;
  private readonly atmosphereLut = new AtmosphereLut({ width: 64, height: 16, integrationSteps: 12 });
  private readonly atmosphereScatteringLut = new AtmosphereScatteringLut({ width: 48, height: 16, sunSlices: 8, viewSteps: 8, sunSteps: 8 });
  private readonly sun: THREE.DirectionalLight;
  private readonly csm: CSMShadowNode;
  private readonly pipeline: THREE.RenderPipeline;
  private readonly scenePass: ReturnType<typeof pass>;
  private readonly sceneColorNode: any;
  private readonly volumetricPass: ReturnType<typeof pass>;
  private readonly volumeMaterial: VolumeNodeMaterial;
  private readonly volumeMesh: THREE.Mesh;
  private readonly volumetricFogNode: any;
  private readonly volumeBlurStrength = uniform(0.55);
  private readonly volumeIntensity = uniform(0);
  private readonly fogDensity = uniform(DEFAULT_VOLUMETRIC_FOG_SETTINGS.density * 100);
  private readonly fogBaseHeight = uniform(DEFAULT_VOLUMETRIC_FOG_SETTINGS.baseHeight);
  private readonly fogHeightFalloff = uniform(DEFAULT_VOLUMETRIC_FOG_SETTINGS.heightFalloff);
  private readonly fogPhaseIntensity = uniform((() => {
    const g = DEFAULT_VOLUMETRIC_FOG_SETTINGS.anisotropy;
    return (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g, 1.5));
  })());
  private readonly fogLightDirection = uniform(DEFAULT_VOLUMETRIC_FOG_SETTINGS.lightDirection.clone());
  private readonly fogLightColor = uniform(new THREE.Color(DEFAULT_VOLUMETRIC_FOG_SETTINGS.lightColor));
  private readonly fogAmbientColor = uniform(new THREE.Color(DEFAULT_VOLUMETRIC_FOG_SETTINGS.color));
  private readonly volumetricLayer = 10;
  private fogSettings: VolumetricFogSettings = validateVolumetricFogSettings({
    ...DEFAULT_VOLUMETRIC_FOG_SETTINGS,
    lightDirection: DEFAULT_VOLUMETRIC_FOG_SETTINGS.lightDirection.clone(),
  });
  private volumetricFogEnabled = false;
  private readonly giPass: ReturnType<typeof ssgi>;
  private readonly giSecondBounce: ReturnType<typeof ssgi>;
  private readonly giDenoise: ReturnType<typeof denoise>;
  private readonly volumetricTemporal: ReturnType<typeof temporalReproject>;
  private readonly giTemporal: ReturnType<typeof temporalReproject>;
  private readonly ssrTemporal: ReturnType<typeof temporalReproject>;
  private readonly temporalSize = new THREE.Vector2();
  private readonly ssrPass: ReturnType<typeof ssr>;
  private readonly gtaoPass: ReturnType<typeof ao>;
  private readonly objects = new Map<number, THREE.Group>();
  private readonly reflectionProbes = new Map<number, { probe: ReflectionProbeComponent; owner: THREE.Object3D; boxRotation: THREE.Quaternion }>();
  private readonly reflectionProbePMREMs = new Map<number, THREE.CubeRenderTarget>();
  private readonly dirtyReflectionProbeIds = new Set<number>();
  private lastReflectionProbeId = -1;
  private readonly pmrem: THREE.PMREMGenerator;
  private localReflectionEnvironmentNode: any | null = null;
  private readonly records = new Map<number, RenderableRecord>();
  private readonly unsupported = new Map<string, string>();
  private selectedId: number | null = null;
  private selectedTransform?: Transform;
  private quality: RenderQuality = 'high';
  private bloomEnabled = true;
  private ssrEnabled = true;
  private gtaoEnabled = true;
  private environmentGIEnabled = true;
  private deferredEnabled = true;
  private adaptiveResolutionEnabled = false;
  private renderScale = 1;
  private targetFrameMs = 1000 / 60;
  private smoothedFrameMs = 1000 / 60;
  private frameIndex = 0;
  private disposed = false;
  private readonly environmentTextures = new Set<THREE.Texture>();
  private readonly giCaptureScheduler = new GICaptureScheduler();
  private readonly environmentIrradiance: EnvironmentIrradiance;
  private giProbeVolume: GIProbeVolume | null = null;
  private dynamicProbeCaptureGeneration = 0;
  private giProbeCaptureGeneration = 0;
  private dynamicProbeRefreshInFlight = false;
  private dynamicProbeRefreshPending = false;
  private deviceLostHandler: ((info: { api: string; message: string; reason?: string | null }) => void) | null = null;
  private probeVolumeLightingNode: any | null = null;
  private readonly windTime = uniform(0);
  private readonly previousWindTime = uniform(0);
  private readonly sunDirection = uniform(new THREE.Vector3(0, 1, 0));
  private elapsedSeconds = 0;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    renderer: THREE.WebGPURenderer,
    profile: RenderProfile,
  ) {
    this.renderer = renderer;
    const defaultDeviceLostHandler = this.renderer.onDeviceLost.bind(this.renderer);
    this.renderer.onDeviceLost = info => {
      defaultDeviceLostHandler(info);
      this.deviceLostHandler?.(info);
    };
    this.pmrem = new THREE.PMREMGenerator(renderer);
    // EnvironmentIrradiance uses the renderer's common readback API. The
    // legacy WebGL type is only retained at the TS boundary; the runtime
    // WebGPURenderer path is selected by LightProbeGenerator.isWebGLRenderer.
    this.environmentIrradiance = new EnvironmentIrradiance(
      renderer as unknown as WebGLRenderer, this.world, true, 32, 0.18,
    );
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = profile.toneMapping;
    this.renderer.toneMappingExposure = profile.exposure;
    this.renderer.shadowMap.enabled = true;
    // Three.js r187 WebGPU ShadowNode supports Basic, PCF and VSM filters;
    // PCFSoftShadowMap has no WebGPU filter implementation and would fail shader setup.
    // The custom PCSS filter node below overrides the supported PCF base for CSM/SpotLight.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Route eligible opaque meshes and instanced batches through Three.js r187's
    // GPU meshlet culling, compaction and indirect-draw pipeline. Unsupported
    // materials continue through its standard drawing fallback.
    this.renderer.drawingPipeline = new MeshletDrawingPipeline({
      occlusionCulling: true,
      lodThreshold: 1,
      shadowLodThreshold: 1,
      minScreenRadius: 0,
    });

    this.world.background = new THREE.Color(profile.background);
    this.world.fog = new THREE.FogExp2('#aeb9c5', 0.0018);
    this.camera.position.set(7, 6, 9);
    this.camera.lookAt(0, 0.8, 0);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 250;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.target.set(0, 0.8, 0);

    this.transformControls = new TransformControls(this.camera, canvas);
    this.transformControls.setSize(0.85);
    this.transformControls.addEventListener('dragging-changed', event => {
      this.controls.enabled = !(event as { value: boolean }).value;
    });
    this.transformControls.addEventListener('objectChange', () => {
      this.commitTransform();
      this.notifyDynamicObjectsMoved();
    });
    this.world.add(this.transformControls.getHelper());

    this.world.add(new THREE.HemisphereLight(0xe7efff, 0x55483b, 1.35));
    this.world.add(new THREE.AmbientLight(0xffffff, 0.12));

    this.sun = new THREE.DirectionalLight(0xffe2c2, 3.0);
    this.sun.position.set(-8, 14, 7);
    this.sun.castShadow = true;
    const sunShadow = this.sun.shadow as THREE.LightShadow & { filterNode?: unknown };
    sunShadow.filterNode = pcssShadowFilter;
    const cloneSunShadow = sunShadow.clone.bind(sunShadow);
    sunShadow.clone = () => {
      const clone = cloneSunShadow();
      (clone as THREE.LightShadow & { filterNode?: unknown }).filterNode = pcssShadowFilter;
      return clone;
    };
    // Four cascades multiply depth-buffer cost. Cap each cascade at 2K;
    // mobile profiles still honor their lower 1K target.
    const cascadeShadowSize = Math.min(profile.shadowMapSize, 2048);
    this.sun.shadow.mapSize.set(cascadeShadowSize, cascadeShadowSize);
    this.sun.shadow.camera.near = 0.5;
    this.sun.shadow.camera.far = 300;
    this.sun.shadow.camera.left = -100;
    this.sun.shadow.camera.right = 100;
    this.sun.shadow.camera.top = 100;
    this.sun.shadow.camera.bottom = -100;
    this.sun.shadow.bias = -0.00004;
    this.sun.shadow.normalBias = 0.015;
    this.csm = new CSMShadowNode(this.sun, { cascades: 4, maxFar: 180, mode: 'practical', lightMargin: 80 });
    this.csm.fade = true;
    this.sun.shadow.shadowNode = this.csm;
    this.world.add(this.sun, this.sun.target);

    this.sky = new SkyMesh();
    this.sky.scale.setScalar(450000);
    this.sky.rayleigh.value = 2.4;
    this.sky.turbidity.value = 8;
    this.sky.mieCoefficient.value = 0.004;
    this.sky.mieDirectionalG.value = 0.78;
    this.sky.cloudCoverage.value = 0.36;
    this.sky.cloudDensity.value = 0.42;
    this.sky.cloudElevation.value = 0.48;
    this.installAtmosphereLutCorrection();
    this.world.add(this.sky);
    this.updateSkySun(35, 25);
    // Feed the same procedural cloud field into the directional light so
    // clouds cast projected shadows on opaque surfaces, fog and foliage.
    (this.sun as any).colorNode = Fn(() =>
      uniform(this.sun.color).mul(this.sun.intensity).mul(this.cloudShadowAt(positionWorld)),
    )();

    this.scenePass = pass(this.world, this.camera);
    this.scenePass.setMRT(mrt({
      output,
      diffuseColor,
      normal: packNormalToRGB(normalView),
      metalrough: vec2(metalness, roughness),
      velocity,
    }));
    const sceneDepth = this.scenePass.getTextureNode('depth');

    // Native depth-aware volume ray march. The volume is rendered in its own
    // low-resolution layer and composited before GI/reflections to avoid
    // sampling the fog twice in later passes.
    this.volumeMaterial = new VolumeNodeMaterial();
    this.volumeMaterial.steps = DEFAULT_VOLUMETRIC_FOG_SETTINGS.samples;
    this.volumeMaterial.offsetNode = bayer16(screenCoordinate);
    this.volumeMaterial.depthNode = sceneDepth.sample(screenUV);
    this.volumeMaterial.scatteringNode = Fn(({ positionRay }: { positionRay: any }) => {
      const heightDensity = positionRay.y.sub(this.fogBaseHeight)
        .mul(this.fogHeightFalloff).negate().clamp(-8, 8).exp();
      return vec3(this.fogDensity.mul(heightDensity));
    });
    (this.volumeMaterial as VolumeNodeMaterial & { scatteringEmissiveNode: unknown }).scatteringEmissiveNode = Fn(({ positionRay }: { positionRay: any }) => {
      const rayDirection = positionRay.sub(cameraPosition).normalize();
      const directionalCosine = rayDirection.negate().dot(this.fogLightDirection).max(0);
      const phase = directionalCosine.mul(0.85).add(0.15).mul(this.fogPhaseIntensity);
      // VolumetricLightingModel updates shadowPositionWorld for each ray sample;
      // reusing the CSM node applies the same PCSS visibility to in-scattering.
      const cloudVisibility = this.cloudShadowAt(positionRay);
      const directional = this.fogLightColor.mul(phase).mul(0.75)
        .mul(this.csm as any).mul(cloudVisibility);
      return this.fogAmbientColor.mul(0.12).add(directional);
    });
    this.volumeMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), this.volumeMaterial);
    this.volumeMesh.name = 'AETHER WebGPU Volumetric Fog';
    this.volumeMesh.scale.setScalar(DEFAULT_VOLUMETRIC_FOG_SETTINGS.maxDistance);
    this.volumeMesh.position.copy(this.camera.position);
    this.volumeMesh.layers.set(this.volumetricLayer);
    this.volumeMesh.visible = false;
    this.world.add(this.volumeMesh);

    const volumeLayers = new THREE.Layers();
    volumeLayers.set(this.volumetricLayer);
    this.volumetricPass = pass(this.world, this.camera, { depthBuffer: false });
    this.volumetricPass.setLayers(volumeLayers);
    this.volumetricPass.setResolutionScale(0.35);
    this.volumetricFogNode = gaussianBlur(this.volumetricPass, this.volumeBlurStrength);
    const sceneNormalPacked = this.scenePass.getTextureNode('normal');
    const sceneNormal = sample(uv => unpackRGBToNormal(sceneNormalPacked.sample(uv)));
    const sceneVelocity = this.scenePass.getTextureNode('velocity');
    const sceneMetalRough = this.scenePass.getTextureNode('metalrough');

    // Keep a separate temporal history for the low-resolution volume layer.
    // Surface depth/normal/motion guides reject disocclusions and moving geometry,
    // while the lower-resolution beauty input is upsampled by the reprojection node.
    this.volumetricTemporal = temporalReproject(
      this.volumetricFogNode, sceneDepth, sceneNormalPacked, sceneVelocity, this.camera,
      { mode: 'diffuse', accumulate: true },
    );
    this.volumetricTemporal.maxFrames.value = 16;
    this.volumetricTemporal.flickerSuppression.value = 1.15;
    this.volumetricTemporal.clampIntensity.value = 0.85;
    this.sceneColorNode = this.scenePass.add(
      (this.volumetricTemporal as any).getTextureNode().sample(screenUV).mul(this.volumeIntensity),
    );
    const sceneColor = this.sceneColorNode;

    this.giPass = ssgi(sceneColor, sceneDepth, sceneNormal, this.camera);
    this.giPass.sliceCount.value = 2;
    this.giPass.stepCount.value = 12;
    this.giPass.radius.value = 12;
    this.giPass.giIntensity.value = 8;
    this.giPass.aoIntensity.value = 1.05;
    this.giPass.useTemporalFiltering = true;
    // Edge-aware spatial denoising is applied before the final TRAA pass. TRAA
    // then accumulates the denoised GI using scene depth and motion vectors.
    this.giDenoise = denoise(this.giPass.getGINode(), sceneDepth, sceneNormal, this.camera);
    this.giDenoise.radius.value = 2.5;
    this.giDenoise.lumaPhi.value = 4;
    this.giDenoise.depthPhi.value = 2;
    this.giDenoise.normalPhi.value = 16;

    // A lower-cost second SSGI evaluation samples direct + first-bounce radiance,
    // approximating the second diffuse bounce without doubling the primary pass cost.
    this.giSecondBounce = ssgi(
      sceneColor.add((this.giDenoise as any).rgb), sceneDepth, sceneNormal, this.camera,
    );
    this.giSecondBounce.stepCount.value = 6;
    this.giSecondBounce.radius.value = 8;
    this.giSecondBounce.giIntensity.value = 2.5;
    this.giSecondBounce.aoIntensity.value = 0;
    this.giSecondBounce.useTemporalFiltering = true;
    const giCombined = (this.giDenoise as any).rgb.add(this.giSecondBounce.getGINode());

    this.gtaoPass = ao(sceneDepth, sceneNormal, this.camera);
    this.gtaoPass.radius.value = 0.55;
    this.gtaoPass.samples.value = 16;
    this.gtaoPass.useTemporalFiltering = false;

    this.ssrPass = ssr(sceneColor, sceneDepth, sceneNormal, {
      metalnessNode: sceneMetalRough.r,
      roughnessNode: sceneMetalRough.g,
      reflectNonMetals: true,
      stochastic: false,
      camera: this.camera,
    });
    this.ssrPass.quality.value = 0.72;
    this.ssrPass.maxDistance.value = 0.82;
    this.ssrPass.intensity.value = 0.78;
    this.ssrPass.thickness.value = 0.045;
    this.ssrPass.binaryRefine = true;

    // Diffuse GI uses velocity reprojection, depth/normal confidence and YCoCg
    // variance clipping. Specular SSR additionally reprojects the reflected hit point.
    this.giTemporal = temporalReproject(
      giCombined, sceneDepth, sceneNormalPacked, sceneVelocity, this.camera,
      { mode: 'diffuse', accumulate: true },
    );
    this.giTemporal.maxFrames.value = 32;
    this.giTemporal.flickerSuppression.value = 1.0;
    this.ssrTemporal = temporalReproject(
      this.ssrPass, sceneDepth, sceneNormalPacked, sceneVelocity, this.camera,
      { mode: 'specular', hitPointReprojection: true, accumulate: true },
    );
    this.ssrTemporal.maxFrames.value = 24;
    this.ssrTemporal.flickerSuppression.value = 1.0;

    this.pipeline = new THREE.RenderPipeline(this.renderer);
    this.pipeline.outputNode = this.buildOutputNode(profile.bloomStrength);
    this.resize();
  }

  static async create(canvas: HTMLCanvasElement, profile: RenderProfile): Promise<WebGPUEngineRenderer> {
    if (!canvas) throw new TypeError('A canvas is required to initialize the WebGPU renderer.');
    if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
      throw new Error('WebGPU is unavailable in this browser.');
    }
    const renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      forceWebGL: false,
    });
    try {
      await renderer.init();
      return new WebGPUEngineRenderer(canvas, renderer, profile);
    } catch (error) {
      renderer.dispose();
      throw error;
    }
  }

  get currentRenderScale(): number {
    return this.renderScale;
  }

  get unsupportedReasons(): ReadonlyMap<string, string> {
    return new Map(this.unsupported);
  }

  get statistics(): { drawCalls: number; triangles: number; geometries: number; textures: number } {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  setQuality(quality: RenderQuality): void {
    this.assertLive();
    const profiles: Record<RenderQuality, { pixelRatio: number; giSteps: number; giSlices: number; ssrQuality: number; bloom: number; fogSteps: number; fogScale: number }> = {
      mobile: { pixelRatio: 1.15, giSteps: 6, giSlices: 1, ssrQuality: 0.35, bloom: 0.06, fogSteps: 10, fogScale: 0.22 },
      balanced: { pixelRatio: 1.5, giSteps: 9, giSlices: 2, ssrQuality: 0.52, bloom: 0.1, fogSteps: 16, fogScale: 0.32 },
      high: { pixelRatio: 2, giSteps: 12, giSlices: 2, ssrQuality: 0.72, bloom: 0.16, fogSteps: 24, fogScale: 0.45 },
    };
    this.quality = quality;
    this.giPass.stepCount.value = profiles[quality].giSteps;
    this.giPass.sliceCount.value = profiles[quality].giSlices;
    this.ssrPass.quality.value = profiles[quality].ssrQuality;
    this.volumeMaterial.steps = profiles[quality].fogSteps;
    this.volumetricPass.setResolutionScale(profiles[quality].fogScale);
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, profiles[quality].pixelRatio) * this.renderScale);
    this.resize();
  }

  setTransformMode(mode: 'translate' | 'rotate' | 'scale'): void {
    this.transformControls.setMode(mode);
  }

  selectEntity(entity: Entity | undefined): void {
    this.selectedId = entity?.id ?? null;
    this.selectedTransform = entity?.get(Transform);
    const object = entity ? this.objects.get(entity.id) : undefined;
    if (object) this.transformControls.attach(object);
    else this.transformControls.detach();
  }

  setBloomEnabled(enabled: boolean): void {
    this.bloomEnabled = enabled;
    this.rebuildOutput();
  }

  setSSREnabled(enabled: boolean): void {
    this.ssrEnabled = enabled;
    this.rebuildOutput();
  }

  setGTAOEnabled(enabled: boolean): void {
    this.gtaoEnabled = enabled;
    this.rebuildOutput();
  }

  setEnvironmentGIEnabled(enabled: boolean): void {
    this.environmentGIEnabled = enabled;
    this.world.environmentIntensity = enabled ? 1 : 0;
    this.rebuildOutput();
  }

  setDeferredGBufferEnabled(enabled: boolean): boolean {
    this.deferredEnabled = enabled;
    this.rebuildOutput();
    return true;
  }

  setAdaptiveResolution(enabled: boolean, targetFps = 60): void {
    this.adaptiveResolutionEnabled = enabled;
    if (Number.isFinite(targetFps) && targetFps >= 20 && targetFps <= 240) {
      this.targetFrameMs = 1000 / targetFps;
    }
    if (!enabled) this.setRenderScale(1);
  }

  updateAdaptiveResolution(deltaSeconds: number): void {
    if (!this.adaptiveResolutionEnabled || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    const frameMs = deltaSeconds * 1000;
    this.smoothedFrameMs += (frameMs - this.smoothedFrameMs) * 0.06;
    if (this.frameIndex % 12 !== 0) return;
    let next = this.renderScale;
    if (this.smoothedFrameMs > this.targetFrameMs * 1.06) next -= 0.04;
    else if (this.smoothedFrameMs < this.targetFrameMs * 0.88) next += 0.02;
    this.setRenderScale(THREE.MathUtils.clamp(next, 0.65, 1));
  }

  private setRenderScale(scale: number): void {
    if (Math.abs(scale - this.renderScale) < 0.015) return;
    this.renderScale = scale;
    const ratio = Math.min(globalThis.devicePixelRatio || 1, this.quality === 'high' ? 2 : this.quality === 'balanced' ? 1.5 : 1.15) * scale;
    this.renderer.setPixelRatio(ratio);
    this.resize();
  }

  resize(width?: number, height?: number): void {
    this.assertLive();
    const cssWidth = width ?? this.canvas.clientWidth ?? this.canvas.width;
    const cssHeight = height ?? this.canvas.clientHeight ?? this.canvas.height;
    if (!cssWidth || !cssHeight) return;
    this.renderer.setSize(cssWidth, cssHeight, false);
    const temporalSize = this.renderer.getDrawingBufferSize(this.temporalSize);
    (this.volumetricTemporal as any).setSize(temporalSize.x, temporalSize.y);
    (this.giTemporal as any).setSize(temporalSize.x, temporalSize.y);
    (this.ssrTemporal as any).setSize(temporalSize.x, temporalSize.y);
    this.camera.aspect = cssWidth / cssHeight;
    this.camera.updateProjectionMatrix();
    if (this.csm.camera) this.csm.updateFrustums();
  }

  setDeviceLostHandler(
    handler: ((info: { api: string; message: string; reason?: string | null }) => void) | null,
  ): void {
    this.assertLive();
    this.deviceLostHandler = handler;
  }

  /** Prepares meshlets and compiles GPU-driven draw/compute pipelines for the synced scene. */
  async prepareGpuDrivenScene(): Promise<void> {
    this.assertLive();
    await this.renderer.compileAsync(this.world, this.camera);
  }

  render(deltaSeconds = 0): void {
    this.assertLive();
    if (this.giProbeVolume?.isDisposed) this.setGIProbeVolume(null, false);
    if (Number.isFinite(deltaSeconds) && deltaSeconds > 0) {
      this.previousWindTime.value = this.windTime.value;
      this.elapsedSeconds += Math.min(deltaSeconds, 0.1);
      this.windTime.value = this.elapsedSeconds;
    }
    this.sunDirection.value.copy(this.sun.position).normalize();
    this.fogLightDirection.value.copy(this.fogSettings.lightDirection).normalize();
    this.controls.update();
    if (this.volumetricFogEnabled) {
      this.volumeMesh.position.copy(this.camera.position);
      this.volumeMesh.updateMatrixWorld(true);
    }
    this.camera.updateMatrixWorld(true);
    this.world.updateMatrixWorld(true);
    this.updateFoliageScatteringUniforms();
    if (this.csm.camera) this.csm.updateFrustums();
    this.updateReflectionProbes(deltaSeconds);
    void this.giCaptureScheduler.processFrame(1);
    this.pipeline.render();
    this.frameIndex++;
  }

  /**
   * Blends the calibrated spherical-atmosphere LUT into SkyMesh radiance while
   * retaining its procedural cloud and sun-disc layers. The blend is deliberately
   * conservative until the full cloud-shadow/horizon model is ported.
   */
  /**
   * Samples the same deterministic gradient-noise cloud field as SkyMesh and
   * projects it onto a cloud plane along the sun ray. The result attenuates
   * direct in-scattering in fog and foliage, coupling visible clouds to lighting.
   */
  private cloudShadowAt(worldPosition: any): any {
    // Keep the same sinless gradient-noise and octave drift as SkyMesh so
    // projected lighting shadows follow the visible cloud field.
    const gradient: any = (Fn as any)(([i]: any[]) => {
      const p: any = fract(vec3(i.x, i.y, i.x).mul(vec3(0.1031, 0.1030, 0.0973))).toVar();
      p.addAssign(dot(p, p.yzx.add(33.33)));
      return fract(p.xx.add(p.yz).mul(p.zy)).mul(2).sub(1);
    }, { i: 'vec2', return: 'vec2' });
    const noise: any = (Fn as any)(([p]: any[]) => {
      const point = vec2(p.x, p.y);
      const cell: any = floor(point);
      const local: any = fract(point);
      const fade: any = local.mul(local).mul(local)
        .mul(local.mul(local.mul(6).sub(15)).add(10));
      const a = dot(gradient(cell), local);
      const b = dot(gradient(cell.add(vec2(1, 0))), local.sub(vec2(1, 0)));
      const c = dot(gradient(cell.add(vec2(0, 1))), local.sub(vec2(0, 1)));
      const d = dot(gradient(cell.add(vec2(1, 1))), local.sub(vec2(1, 1)));
      return mix(mix(a, b, fade.x), mix(c, d, fade.x), fade.y).mul(1.6);
    }, { p: 'vec2', return: 'float' });

    const sun = normalize(this.sunDirection);
    const cloudElevation = mix(1, 0.1, this.sky.cloudElevation);
    const cloudHeight = cameraPosition.y.add(float(1).div(cloudElevation));
    const rayDistance = cloudHeight.sub(worldPosition.y)
      .div(max(sun.y, 0.05)).max(0);
    const cloudPosition = worldPosition.add(vec3(sun.x.mul(rayDistance), 0, sun.z.mul(rayDistance)));
    const cloudUV = cloudPosition.xz.sub(cameraPosition.xz).mul(this.sky.cloudScale)
      .add(time.mul(this.sky.cloudSpeed));
    const drift = time.mul(this.sky.cloudSpeed).mul(300);
    const p = cloudUV.mul(1000);
    const cloudNoise = noise(p)
      .add(noise(p.mul(2).add(vec2(drift, drift))).mul(0.5))
      .add(noise(p.mul(4).add(vec2(drift.mul(3), drift.mul(3)))).mul(0.25))
      .add(noise(p.mul(8).add(vec2(drift.mul(7), drift.mul(7)))).mul(0.125))
      .mul(0.7).add(0.5).clamp(0, 1);
    const region = noise(cloudUV.mul(300)).mul(0.37).add(0.5);
    const coverage = clamp(this.sky.cloudCoverage.add(region.sub(0.5).mul(0.6)), 0, 1);
    const threshold = float(1).sub(coverage);
    const cloudMask = smoothstep(threshold, threshold.add(0.3), cloudNoise);
    return float(1).sub(cloudMask.mul(this.sky.cloudDensity).mul(0.65)).clamp(0.25, 1);
  }

  private installAtmosphereLutCorrection(): void {
    const scatteringTexture = texture(this.atmosphereScatteringLut.texture);
    const transmittanceTexture = texture(this.atmosphereLut.texture);
    const originalColorNode = (this.sky.material as any).colorNode;
    const width = this.atmosphereScatteringLut.width;
    const height = this.atmosphereScatteringLut.height;
    const sunSlices = this.atmosphereScatteringLut.sunSlices;

    (this.sky.material as any).colorNode = Fn(() => {
      const original = originalColorNode as any;
      const direction = normalize(positionWorld.sub(cameraPosition));
      const sun = normalize(this.sky.sunPosition);
      const viewCosine = direction.y.clamp(-1, 1);
      const sunCosine = sun.y.clamp(-1, 1);
      // The LUT altitude axis is quadratic in physical altitude (0–80 km).
      // Convert the camera's world-space meters to that normalized table coordinate.
      const altitude = sqrt(clamp(cameraPosition.y.div(80000), 0, 1));

      const slicePosition = clamp(sunCosine.mul(0.5).add(0.5), 0, 1).mul(sunSlices - 1);
      const lowerSlice = floor(slicePosition);
      const upperSlice = min(lowerSlice.add(1), sunSlices - 1);
      const sampleSlice = (slice: any) => {
        const pixel = vec2(
          clamp(viewCosine.mul(0.5).add(0.5), 0, 1).mul(width - 1),
          altitude.mul(height - 1),
        );
        const base = floor(pixel);
        const fraction = fract(pixel);
        const rowBase = slice.mul(height);
        const atlasSize = vec2(width, height * sunSlices);
        const uv00 = vec2(base.x.add(0.5), rowBase.add(base.y).add(0.5)).div(atlasSize);
        const uv10 = uv00.add(vec2(1 / width, 0));
        const uv01 = uv00.add(vec2(0, 1 / (height * sunSlices)));
        const uv11 = uv01.add(vec2(1 / width, 0));
        const a = mix(mix(scatteringTexture.sample(uv00), scatteringTexture.sample(uv10), fraction.x),
          mix(scatteringTexture.sample(uv01), scatteringTexture.sample(uv11), fraction.x), fraction.y);
        return a;
      };

      const precomputed = mix(sampleSlice(lowerSlice), sampleSlice(upperSlice), fract(slicePosition));
      const actualNu = clamp(dot(direction, sun), -1, 1);
      const approximateNu = clamp(
        viewCosine.mul(sunCosine).add(
          sqrt(max(float(1).sub(viewCosine.mul(viewCosine)), 0))
            .mul(sqrt(max(float(1).sub(sunCosine.mul(sunCosine)), 0)))
            .mul(0.5),
        ),
        -1,
        1,
      );
      const betaRayleigh = vec3(5.8e-3, 13.5e-3, 33.1e-3);
      const miePhase = (nu: any) => float(1 - 0.76 * 0.76)
        .div(float(4 * Math.PI).mul(pow(max(float(1 + 0.76 * 0.76).sub(nu.mul(1.52)), 0.001), 1.5)));
      const rayleighPhase = (nu: any) => float(3)
        .mul(float(1).add(nu.mul(nu)))
        .div(16 * Math.PI);
      const actualPhase = betaRayleigh.mul(rayleighPhase(actualNu))
        .add(vec3(miePhase(actualNu).mul(21e-3)));
      const lutPhase = betaRayleigh.mul(rayleighPhase(approximateNu))
        .add(vec3(miePhase(approximateNu).mul(21e-3)));
      const phaseCorrection = actualPhase.div(max(lutPhase, vec3(1e-7)));
      const lutInScattering = precomputed.rgb.mul(phaseCorrection)
        .add(vec3(precomputed.a.mul(0.12)))
        .mul(18);

      const viewTransmittance = transmittanceTexture.sample(vec2(
        clamp(viewCosine.mul(0.5).add(0.5), 0, 1), altitude,
      )).rgb;
      const sunTransmittance = transmittanceTexture.sample(vec2(
        clamp(sunCosine.mul(0.5).add(0.5), 0, 1), altitude,
      )).rgb;
      const attenuation = mix(vec3(1), viewTransmittance.mul(sunTransmittance), 0.08);
      const calibrated = original.rgb.mul(attenuation).add(lutInScattering.mul(0.01));
      return vec4(mix(original.rgb, calibrated, 0.22), original.a);
    })();
  }

  private rebuildOutput(): void {
    if (this.disposed) return;
    this.pipeline.outputNode = this.buildOutputNode(this.quality === 'high' ? 0.16 : this.quality === 'balanced' ? 0.1 : 0.06);
    this.pipeline.needsUpdate = true;
  }

  private buildOutputNode(bloomStrength = 0.16): any {
    const sceneColor = this.sceneColorNode;
    const sceneDiffuse = this.scenePass.getTextureNode('diffuseColor');
    const sceneDepth = this.scenePass.getTextureNode('depth');
    const sceneVelocity = this.scenePass.getTextureNode('velocity');
    const giAo = this.giPass.getAONode();
    const giColor = (this.giTemporal as any).getTextureNode().sample(screenUV).rgb;
    const gtao = this.gtaoPass.getTextureNode().sample(screenUV).r;
    const combinedAo = this.gtaoEnabled ? giAo.mul(gtao) : giAo;

    const base = this.deferredEnabled
      ? vec4(
          add(sceneColor.rgb.mul(combinedAo),
            sceneDiffuse.rgb.mul(giColor.rgb)),
          sceneColor.a,
        )
      : this.gtaoEnabled
        ? vec4(sceneColor.rgb.mul(gtao), sceneColor.a)
        : sceneColor;
    const reflected = this.ssrEnabled
      ? vec4(base.rgb.add((this.ssrTemporal as any).getTextureNode().sample(screenUV).rgb), base.a)
      : base;
    const temporal = traa(reflected, sceneDepth, sceneVelocity, this.camera);
    return this.bloomEnabled ? bloom(temporal, bloomStrength, 0.45, 0.88) : temporal;
  }

  sync(scene: Scene): void {
    this.assertLive();
    const live = new Set<number>();
    for (const entity of scene.entities.values()) {
      if (entity.isDisposed) continue;
      live.add(entity.id);
      let object = this.objects.get(entity.id);
      if (!object) {
        object = new THREE.Group();
        object.name = entity.name;
        object.userData.entityId = entity.id;
        const visualRoot = new THREE.Group();
        visualRoot.name = 'Renderable';
        object.add(visualRoot);
        this.objects.set(entity.id, object);
        this.records.set(entity.id, { source: {}, visualRoot, materials: new Map() });
      }

      const transform = entity.get(Transform);
      object.name = entity.name;
      object.visible = entity.active;
      if (transform) {
        object.position.copy(transform.position);
        object.quaternion.setFromEuler(transform.rotation);
        object.scale.copy(transform.scale);
      }

      const external = entity.get(Object3DComponent);
      const instanced = entity.get(InstancedMeshComponent);
      const lod = entity.get(LODComponent);
      const terrain = entity.get(TerrainComponent);
      const mesh = entity.get(MeshComponent);
      const source = external ?? instanced ?? lod ?? terrain ?? mesh;
      const record = this.records.get(entity.id)!;
      if (source && record.source !== source) {
        record.visualRoot.clear();
        record.materials.clear();
        let visual: THREE.Object3D;
        if (external) visual = external.object;
        else if (instanced) visual = instanced.createObject();
        else if (lod) visual = lod.createObject();
        else if (terrain) visual = terrain.createObject();
        else if (mesh) visual = mesh.createObject();
        else continue;

        visual.traverse(child => {
          const renderable = child as THREE.Mesh;
          if (!renderable.isMesh) return;
          renderable.castShadow = true;
          renderable.receiveShadow = true;
          const sourceMaterials = Array.isArray(renderable.material) ? renderable.material : [renderable.material];
          const vegetation = renderable instanceof THREE.InstancedMesh
            ? renderable.userData.aetherNativeVegetation as NativeVegetationMetadata | undefined
            : undefined;
          const webgpuMaterials = sourceMaterials.map(material =>
            vegetation?.supported
              ? this.getBackendVegetationMaterial(material, vegetation, record.materials)
              : this.getBackendMaterial(material, record.materials),
          );
          renderable.material = Array.isArray(renderable.material) ? webgpuMaterials : webgpuMaterials[0];
        });
        record.visualRoot.add(visual);
        record.source = source;
      } else if (instanced) {
        instanced.commit();
      }
    }

    for (const [id, object] of this.objects) {
      if (!live.has(id)) {
        this.world.remove(object);
        object.clear();
        this.objects.delete(id);
        this.records.delete(id);
      }
    }

    for (const entity of scene.entities.values()) {
      const object = this.objects.get(entity.id);
      if (!object) continue;
      const parent = entity.parentId === null ? undefined : this.objects.get(entity.parentId);
      if (parent) {
        if (object.parent !== parent) parent.add(object);
      } else if (object.parent !== this.world) {
        this.world.add(object);
      }
    }

    this.world.traverse(object => {
      const light = object as THREE.SpotLight & { isSpotLight?: boolean; shadow: THREE.LightShadow & { filterNode?: unknown } };
      if (light.isSpotLight && light.castShadow) light.shadow.filterNode = pcssShadowFilter;
    });

    if (this.selectedId !== null) {
      const selected = this.objects.get(this.selectedId);
      if (selected && this.transformControls.object !== selected) this.transformControls.attach(selected);
      if (!scene.entities.has(this.selectedId)) {
        this.selectedId = null;
        this.selectedTransform = undefined;
        this.transformControls.detach();
      }
    }
    for (const record of this.records.values()) {
      for (const [sourceMaterial] of record.materials) this.getBackendMaterial(sourceMaterial, record.materials);
    }
    this.updateFoliageScatteringGraph();
    this.syncReflectionProbes(scene);
  }

  private syncReflectionProbes(scene: Scene): void {
    const live = new Set<number>();
    let changed = false;
    for (const entity of scene.entities.values()) {
      const probe = entity.get(ReflectionProbeComponent);
      const owner = this.objects.get(entity.id);
      if (!probe || !owner || entity.isDisposed || probe.isDisposed) continue;
      live.add(entity.id);
      probe.setBackend('webgpu');
      const previous = this.reflectionProbes.get(entity.id);
      if (previous && previous.probe !== probe) {
        previous.probe.dispose();
        delete previous.owner.userData.aetherReflectionProbe;
        this.reflectionProbePMREMs.get(entity.id)?.dispose();
        this.reflectionProbePMREMs.delete(entity.id);
        this.dirtyReflectionProbeIds.delete(entity.id);
        changed = true;
      } else if (previous && previous.boxRotation.angleTo(probe.boxRotation) > 1e-6) {
        changed = true;
      }
      this.reflectionProbes.set(entity.id, {
        probe,
        owner,
        boxRotation: probe.boxRotation.clone(),
      });
      owner.updateWorldMatrix(true, false);
      probe.setPosition(owner.getWorldPosition(new THREE.Vector3()));
    }

    for (const [id, entry] of this.reflectionProbes) {
      if (live.has(id)) continue;
      entry.probe.dispose();
      this.reflectionProbePMREMs.get(id)?.dispose();
      this.reflectionProbePMREMs.delete(id);
      this.dirtyReflectionProbeIds.delete(id);
      delete entry.owner.userData.aetherReflectionProbe;
      this.reflectionProbes.delete(id);
      changed = true;
    }
    if (changed) this.rebuildLocalReflectionEnvironmentNode();
  }

  private updateReflectionProbes(deltaSeconds: number): void {
    // Advance every timer, then capture one due probe in round-robin order.
    const due: Array<[number, { probe: ReflectionProbeComponent; owner: THREE.Object3D }]> = [];
    for (const entry of this.reflectionProbes.entries()) {
      if (entry[1].probe.shouldCapture(deltaSeconds)) due.push(entry);
    }
    if (due.length === 0) return;
    const startIndex = due.findIndex(([id]) => id > this.lastReflectionProbeId);
    const [id, { probe, owner }] = due[startIndex >= 0 ? startIndex : 0];
    if (!probe.update(this.renderer, this.world, 0, owner)) return;

    this.dirtyReflectionProbeIds.add(id);
    const previousPMREM = this.reflectionProbePMREMs.get(id);
    // Reuse an existing PMREM target so node bindings and material pipelines
    // remain stable across interval/every-frame updates.
    const nextPMREM = this.pmrem.fromCubemap(
      probe.texture,
      previousPMREM ?? null,
    ) as THREE.CubeRenderTarget;
    if (!previousPMREM) {
      this.reflectionProbePMREMs.set(id, nextPMREM);
      this.rebuildLocalReflectionEnvironmentNode();
    }
    owner.userData.aetherReflectionProbe = {
      texture: nextPMREM.texture,
      position: probe.position,
      influenceRadius: probe.influenceRadius,
      boxHalfExtents: probe.boxHalfExtents,
      maxLod: Math.max(0, nextPMREM.texture.mipmaps.length - 1),
      isDisposed: probe.isDisposed,
    };
    this.dirtyReflectionProbeIds.delete(id);
    this.lastReflectionProbeId = id;
  }

  private buildLocalReflectionEnvironmentNode(): any | null {
    const probes = [...this.reflectionProbes.entries()]
      .map(([id, entry]) => ({ id, ...entry, pmrem: this.reflectionProbePMREMs.get(id) }))
      .filter(entry => entry.pmrem && !entry.probe.isDisposed)
      .slice(0, 2);
    if (probes.length === 0) return null;

    const direction = reflectVector.normalize();
    const hasGlobalEnvironment = this.world.environment !== null && this.world.environmentIntensity > 0;
    const global = hasGlobalEnvironment
      ? pmremTexture(this.world.environment!, direction, roughness)
      : vec3(0);
    const localWeights: any[] = [];
    const localSamples: any[] = [];

    for (const entry of probes) {
      const center = uniform(entry.probe.position);
      let sampleDirection: any = direction;
      let weight: any;

      if (entry.probe.boxHalfExtents) {
        const extents = uniform(entry.probe.boxHalfExtents);
        // Transform the surface point and reflection ray into the probe's
        // oriented local box space. Axis uniforms keep the TSL graph portable
        // across WGSL backends without relying on matrix indexing support.
        const axisX = uniform(new THREE.Vector3(1, 0, 0).applyQuaternion(entry.probe.boxRotation));
        const axisY = uniform(new THREE.Vector3(0, 1, 0).applyQuaternion(entry.probe.boxRotation));
        const axisZ = uniform(new THREE.Vector3(0, 0, 1).applyQuaternion(entry.probe.boxRotation));
        const relativeWorld = positionWorld.sub(center);
        const relative = vec3(dot(relativeWorld, axisX), dot(relativeWorld, axisY), dot(relativeWorld, axisZ));
        const localDirection = vec3(dot(direction, axisX), dot(direction, axisY), dot(direction, axisZ));
        const normalizedDistance = relative.abs().div(extents);
        const edgeDistance = max(normalizedDistance.x, max(normalizedDistance.y, normalizedDistance.z));
        weight = float(1).sub(edgeDistance).clamp(0, 1).pow(2);

        const safeDirection = localDirection.add(vec3(0.00001));
        const distanceA = extents.sub(relative).div(safeDirection);
        const distanceB = extents.negate().sub(relative).div(safeDirection);
        const exitDistance = min(max(distanceA, distanceB).x,
          min(max(distanceA, distanceB).y, max(distanceA, distanceB).z)).max(0);
        const localIntersection = relative.add(localDirection.mul(exitDistance));
        const worldIntersection = center
          .add(axisX.mul(localIntersection.x))
          .add(axisY.mul(localIntersection.y))
          .add(axisZ.mul(localIntersection.z));
        sampleDirection = worldIntersection.sub(center).normalize();
      } else {
        weight = float(1).sub(positionWorld.sub(center).length().div(entry.probe.influenceRadius)).clamp(0, 1);
        weight = weight.mul(weight);
      }

      localWeights.push(weight);
      localSamples.push(pmremTexture(entry.pmrem!.texture, sampleDirection, roughness));
    }

    const totalLocal = localWeights.reduce((sum, weight) => sum.add(weight), float(0));
    const globalWeight = hasGlobalEnvironment
      ? float(1).sub(min(totalLocal, float(1)))
      : float(0);
    const totalWeight = max(totalLocal.add(globalWeight), float(0.0001));
    let radiance: any = global.mul(globalWeight);
    for (let i = 0; i < localSamples.length; i++) {
      radiance = add(radiance, localSamples[i].mul(localWeights[i]));
    }
    return radiance.div(totalWeight);
  }

  private rebuildLocalReflectionEnvironmentNode(): void {
    this.localReflectionEnvironmentNode = this.buildLocalReflectionEnvironmentNode();
    for (const record of this.records.values()) {
      for (const material of record.materials.values()) this.attachLocalReflectionEnvironment(material);
    }
  }

  private attachLocalReflectionEnvironment(material: THREE.Material): void {
    if (!(material instanceof MeshStandardNodeMaterial)) return;
    if (material.envNode !== this.localReflectionEnvironmentNode) {
      material.envNode = this.localReflectionEnvironmentNode;
      material.needsUpdate = true;
    }
  }

  private getBackendVegetationMaterial(
    source: THREE.Material,
    metadata: NativeVegetationMetadata,
    cache: Map<THREE.Material, THREE.Material>,
  ): THREE.Material {
    const cached = cache.get(source);
    if (cached) return cached;
    if (!(source instanceof THREE.MeshStandardMaterial)) {
      this.unsupported.set(source.uuid, 'Native WebGPU vegetation currently requires MeshStandardMaterial-compatible foliage.');
      return this.getBackendMaterial(source, cache);
    }
    if (!metadata.supported) {
      this.unsupported.set(source.uuid, 'This foliage uses a thickness map or shader feature that is not yet supported by the TSL vegetation material.');
      return this.getBackendMaterial(source, cache);
    }

    const material = new MeshPhysicalNodeMaterial();
    material.copy(source);
    material.side = THREE.DoubleSide;
    const foliage = metadata.foliage;
    if (foliage) {
      // Use the native physical transmission model as well as the custom
      // wrapped-light lobe. Thickness-map values feed the physical path and
      // attenuation color/distance provide wavelength-dependent absorption.
      material.transmission = THREE.MathUtils.clamp(foliage.transmissionStrength, 0, 1);
      material.thickness = Math.max(foliage.thickness, 0);
      material.thicknessMap = foliage.thicknessMap;
      material.attenuationColor.setRGB(...foliage.absorptionColor);
      material.attenuationDistance = Math.max(foliage.thickness, 0.001);
    }
    const wind = metadata.wind;
    if (wind) {
      const p = positionLocal;
      const pPrevious = positionGeometry;
      const heightT = p.y.sub(wind.baseY).div(Math.max(wind.topY - wind.baseY, 0.001)).clamp(0, 1);
      const height = heightT.mul(heightT).mul(float(3).sub(heightT.mul(2)));
      const phase = p.x.mul(wind.frequency)
        .add(p.z.mul(wind.frequency * 0.73))
        .add(this.windTime.mul(wind.speed));
      const primaryPhase = phase.add(p.y.mul(0.45));
      const primary = primaryPhase.sin().mul(wind.amplitude);
      const detailPhase = phase.mul(1.37)
        .add(p.y.mul(1.13))
        .add(p.x.mul(0.17))
        .sub(p.z.mul(0.13));
      const detail = detailPhase.sin().mul(wind.amplitude * 0.22);
      const gust = this.windTime.mul(wind.speed * 0.31)
        .add(p.x.mul(0.031))
        .sub(p.z.mul(0.047))
        .sin()
        .mul(wind.amplitude * wind.gust);
      const bendX = primary.add(detail).add(gust);
      const bendZ = primary.mul(0.38).add(detail.mul(0.62)).add(gust.mul(0.25));
      const displacement = p.add(vec3(bendX.mul(height), 0, bendZ.mul(height)));

      // VelocityNode consumes positionPrevious when the velocity MRT is built.
      // Re-evaluate the same deformation with the previous frame's wind time.
      const previousPhase = pPrevious.x.mul(wind.frequency)
        .add(pPrevious.z.mul(wind.frequency * 0.73))
        .add(this.previousWindTime.mul(wind.speed));
      const previousPrimary = previousPhase.add(pPrevious.y.mul(0.45)).sin().mul(wind.amplitude);
      const previousDetail = previousPhase.mul(1.37)
        .add(pPrevious.y.mul(1.13))
        .add(pPrevious.x.mul(0.17))
        .sub(pPrevious.z.mul(0.13))
        .sin()
        .mul(wind.amplitude * 0.22);
      const previousGust = this.previousWindTime.mul(wind.speed * 0.31)
        .add(pPrevious.x.mul(0.031))
        .sub(pPrevious.z.mul(0.047))
        .sin()
        .mul(wind.amplitude * wind.gust);
      const previousBendX = previousPrimary.add(previousDetail).add(previousGust);
      const previousBendZ = previousPrimary.mul(0.38)
        .add(previousDetail.mul(0.62))
        .add(previousGust.mul(0.25));
      const previousHeightT = pPrevious.y.sub(wind.baseY)
        .div(Math.max(wind.topY - wind.baseY, 0.001)).clamp(0, 1);
      const previousHeight = previousHeightT.mul(previousHeightT)
        .mul(float(3).sub(previousHeightT.mul(2)));
      const previousDisplacement = pPrevious.add(vec3(
        previousBendX.mul(previousHeight), 0, previousBendZ.mul(previousHeight),
      ));
      material.positionNode = Fn((builder: any) => {
        if (builder.needsPreviousData()) positionPrevious.assign(previousDisplacement);
        return displacement;
      })();
      material.castShadowPositionNode = displacement;

      const heightDerivative = heightT.mul(float(1).sub(heightT)).mul(6 / Math.max(wind.topY - wind.baseY, 0.001));
      const slopeX = primaryPhase.cos().mul(wind.amplitude * 0.45).add(detailPhase.cos().mul(wind.amplitude * 0.22 * 1.13))
        .mul(height).add(bendX.mul(heightDerivative));
      const slopeZ = primaryPhase.cos().mul(wind.amplitude * 0.45 * 0.38)
        .add(detailPhase.cos().mul(wind.amplitude * 0.22 * 1.13 * 0.62))
        .mul(height).add(bendZ.mul(heightDerivative));
      material.normalNode = normalLocal
        .add(vec3(slopeX.mul(normalLocal.y).negate(), 0, slopeZ.mul(normalLocal.y).negate()))
        .normalize();
    }

    if (foliage && foliage.transmissionStrength > 0) {
      const transmission = vec3(...foliage.transmissionColor);
      const thicknessSample = foliage.thicknessMap
        ? texture(foliage.thicknessMap).sample(uv()).r
        : float(1);
      const surfaceThickness = thicknessSample.mul(foliage.thickness).clamp(0, 1);
      const absorption = vec3(...foliage.absorptionColor).mul(surfaceThickness.mul(-4)).exp();
      const backLighting = normalWorld.negate().normalize().dot(this.sunDirection).max(0);
      const wrapped = backLighting.add(foliage.transmissionWrap)
        .div(1 + foliage.transmissionWrap).clamp(0, 1);
      const directionalLobe = backLighting.pow(foliage.scatteringPower);
      const cloudVisibility = this.cloudShadowAt(positionWorld);
      const attenuation = directionalLobe.add(wrapped.mul(0.25))
        .mul(cloudVisibility)
        .mul(foliage.transmissionStrength)
        .mul(absorption)
        .mul(surfaceThickness.mul(-2).exp());
      const sunColor = vec3(this.sun.color.r, this.sun.color.g, this.sun.color.b).mul(this.sun.intensity);
      material.userData.aetherFoliageEmissiveNode = transmission.mul(attenuation).mul(sunColor);
      material.userData.aetherNativeVegetationMetadata = metadata;
    }

    this.initializeNodeMaterial(material, source);
    material.name = source.name ? source.name + ' [AETHER WebGPU Foliage]' : 'AETHER WebGPU Foliage';
    material.userData.aetherNativeVegetation = true;
    cache.set(source, material);
    return material;
  }

  private initializeNodeMaterial(
    material: MeshStandardNodeMaterial,
    source: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  ): void {
    const emission = uniform(new THREE.Vector3(
      source.emissive.r * source.emissiveIntensity,
      source.emissive.g * source.emissiveIntensity,
      source.emissive.b * source.emissiveIntensity,
    ));
    material.userData.aetherBaseEmissionUniform = emission;
    let baseEmission: any = emission;
    if (material.userData.aetherFoliageEmissiveNode) {
      baseEmission = add(emission, material.userData.aetherFoliageEmissiveNode);
    }
    material.userData.aetherBaseEmissionBaseNode = baseEmission;
    material.userData.aetherBaseEmissionNode = baseEmission;
    this.attachProbeVolumeLighting(material);
    this.attachLocalReflectionEnvironment(material);
  }

  /**
   * Builds a foliage transmission lobe for every local point/spot light in the
   * scene. The light data is uniform-backed and refreshed per frame, while the
   * graph is rebuilt only when the light set or its cone/range configuration changes.
   */
  private updateFoliageScatteringGraph(): void {
    const lights: Array<THREE.PointLight | THREE.SpotLight> = [];
    this.world.traverse(object => {
      const light = object as THREE.PointLight | THREE.SpotLight;
      const isPoint = (object as any).isPointLight === true;
      const isSpot = (object as any).isSpotLight === true;
      if (!object.visible || object === this.sun || light.intensity <= 0) return;
      if (isPoint || isSpot) lights.push(light);
    });
    const selectedLights = lights.slice(0, 8);

    for (const record of this.records.values()) {
      for (const material of record.materials.values()) {
        if (!(material instanceof MeshStandardNodeMaterial) ||
            !material.userData.aetherNativeVegetationMetadata) continue;
        const metadata = material.userData.aetherNativeVegetationMetadata as NativeVegetationMetadata;
        const foliage = metadata.foliage;
        if (!foliage || foliage.transmissionStrength <= 0) continue;
        const signature = selectedLights.map(light => [
          light.uuid,
          (light as any).isSpotLight ? (light as THREE.SpotLight).angle : 0,
          (light as any).isSpotLight ? (light as THREE.SpotLight).penumbra : 0,
          light.distance,
          light.decay,
        ].join(':')).join('|');
        if (material.userData.aetherFoliageLightSignature === signature) continue;

        const bindings = selectedLights.map(light => ({
          light,
          position: uniform(new THREE.Vector3()),
          direction: uniform(new THREE.Vector3(0, -1, 0)),
          color: uniform(light.color.clone()),
          intensity: uniform(light.intensity),
          distance: uniform(light.distance),
          decay: uniform(light.decay),
          isSpot: (light as any).isSpotLight === true,
          hasRange: light.distance > 0,
          cosOuter: Math.cos((light as any).isSpotLight ? (light as THREE.SpotLight).angle : 0),
          cosInner: Math.cos((light as any).isSpotLight
            ? (light as THREE.SpotLight).angle * (1 - (light as THREE.SpotLight).penumbra)
            : 0),
        }));
        let localScattering: any = vec3(0);
        if (bindings.length > 0) {
          const thicknessSample = foliage.thicknessMap
            ? texture(foliage.thicknessMap).sample(uv()).r
            : float(1);
          const surfaceThickness = thicknessSample.mul(foliage.thickness).clamp(0, 1);
          const absorption = vec3(...foliage.absorptionColor).mul(surfaceThickness.mul(-4)).exp();
          const transmission = vec3(...foliage.transmissionColor);
          for (const binding of bindings) {
            const toLight = binding.position.sub(positionWorld);
            const distanceSquared = max(dot(toLight, toLight), float(0.01));
            const lightDistance = sqrt(distanceSquared);
            const lightDirection = toLight.div(lightDistance);
            const backLighting = normalWorld.negate().normalize().dot(lightDirection).max(0);
            const wrapped = backLighting.add(foliage.transmissionWrap)
              .div(1 + foliage.transmissionWrap).clamp(0, 1);
            const lobe = backLighting.pow(foliage.scatteringPower)
              .add(wrapped.mul(0.25));
            let attenuation: any = float(1).div(
              pow(max(lightDistance, float(0.01)), binding.decay),
            );
            const rangeFade = binding.hasRange
              ? float(1).sub(lightDistance.div(binding.distance)).clamp(0, 1).pow(2)
              : float(1);
            attenuation = attenuation.mul(rangeFade);
            let cone: any = float(1);
            if (binding.isSpot) {
              const coneCosine = binding.direction.dot(lightDirection.negate());
              cone = coneCosine.sub(binding.cosOuter)
                .div(Math.max(binding.cosInner - binding.cosOuter, 0.001))
                .clamp(0, 1);
            }
            const contribution = transmission.mul(lobe)
              .mul(foliage.transmissionStrength)
              .mul(absorption)
              .mul(surfaceThickness.mul(-2).exp())
              .mul(binding.color)
              .mul(binding.intensity)
              .mul(attenuation)
              .mul(cone)
              .mul(binding.light.castShadow ? (shadow as any)(binding.light) : float(1));
            localScattering = localScattering.add(contribution);
          }
        }
        material.userData.aetherFoliageLightBindings = bindings;
        material.userData.aetherFoliageLightSignature = signature;
        const baseEmission = material.userData.aetherBaseEmissionBaseNode ??
          material.userData.aetherBaseEmissionUniform;
        material.userData.aetherBaseEmissionNode = bindings.length > 0
          ? add(baseEmission, localScattering)
          : baseEmission;
        this.attachProbeVolumeLighting(material);
      }
    }
  }

  private updateFoliageScatteringUniforms(): void {
    for (const record of this.records.values()) {
      for (const material of record.materials.values()) {
        const bindings = material.userData.aetherFoliageLightBindings as Array<{
          light: THREE.PointLight | THREE.SpotLight;
          position: { value: THREE.Vector3 };
          direction: { value: THREE.Vector3 };
          color: { value: THREE.Color };
          intensity: { value: number };
          distance: { value: number };
          decay: { value: number };
        }> | undefined;
        if (!bindings) continue;
        for (const binding of bindings) {
          binding.light.getWorldPosition(binding.position.value);
          binding.light.getWorldDirection(binding.direction.value);
          binding.color.value.copy(binding.light.color);
          binding.intensity.value = binding.light.intensity;
          binding.distance.value = binding.light.distance;
          binding.decay.value = binding.light.decay;
        }
      }
    }
  }

  private attachProbeVolumeLighting(material: THREE.Material): void {
    if (!(material instanceof MeshStandardNodeMaterial)) return;
    const userData = material.userData;
    const baseEmission = userData.aetherBaseEmissionNode as any;
    const sharedProbeNode = this.giProbeVolume && !this.giProbeVolume.isDisposed
      ? this.probeVolumeLightingNode
      : null;

    let nextEmission = baseEmission ?? null;
    if (sharedProbeNode) {
      if (userData.aetherProbeGraphSource !== sharedProbeNode) {
        const diffuseFill = sharedProbeNode
          .mul(diffuseColor.rgb)
          .mul(float(1).sub(metalness))
          .mul(0.31830988618 * 0.35);
        userData.aetherProbeGraphSource = sharedProbeNode;
        userData.aetherProbeCompositeEmission = baseEmission
          ? add(baseEmission, diffuseFill)
          : diffuseFill;
      }
      nextEmission = userData.aetherProbeCompositeEmission;
    } else {
      userData.aetherProbeGraphSource = null;
      userData.aetherProbeCompositeEmission = null;
    }

    if (material.emissiveNode !== nextEmission) {
      material.emissiveNode = nextEmission;
      material.needsUpdate = true;
    }
  }

  /**
   * Per-pixel L2 SH probe interpolation. The two DataTextures intentionally
   * match GIProbeVolume's stable nine-coefficient and two-texel probe layout.
   * Eight-cell trilinear interpolation is weighted by visibility and bent
   * normals, so missing probes and wall-adjacent probes do not leak light.
   */
  private buildGIProbeIrradianceNode(volume: GIProbeVolume): any {
    const sh = texture(volume.shTexture);
    const occlusion = texture(volume.occlusionTexture);
    const boundsMin = uniform(volume.bounds.min.clone());
    const boundsMax = uniform(volume.bounds.max.clone());
    const resolution = uniform(volume.resolution.clone());
    const extent = boundsMax.sub(boundsMin);
    const safeExtent = max(extent, vec3(0.0001));
    const normalized = positionWorld.sub(boundsMin).div(safeExtent);
    const inside = step(0, normalized.x).mul(step(normalized.x, 1))
      .mul(step(0, normalized.y)).mul(step(normalized.y, 1))
      .mul(step(0, normalized.z)).mul(step(normalized.z, 1));
    const grid = normalized.mul(resolution.sub(1));
    const baseCell = min(floor(grid), resolution.sub(2)).max(vec3(0));
    const fraction = grid.sub(baseCell).clamp(0, 1);

    const evaluateSH = (normal: any, probeIndex: any): any => {
      const row = probeIndex.add(0.5).div(volume.probeCount);
      const coefficients: any[] = [];
      for (let coefficient = 0; coefficient < 9; coefficient++) {
        coefficients.push(sh.sample(vec2((coefficient + 0.5) / 9, row)).rgb);
      }
      const x = normal.x;
      const y = normal.y;
      const z = normal.z;
      let result = coefficients[0].mul(0.886227);
      result = result.add(coefficients[1].mul(y).mul(2 * 0.511664));
      result = result.add(coefficients[2].mul(z).mul(2 * 0.511664));
      result = result.add(coefficients[3].mul(x).mul(2 * 0.511664));
      result = result.add(coefficients[4].mul(x.mul(y)).mul(2 * 0.429043));
      result = result.add(coefficients[5].mul(y.mul(z)).mul(2 * 0.429043));
      result = result.add(coefficients[6].mul(z.mul(z).mul(0.743125).sub(0.247708)));
      result = result.add(coefficients[7].mul(x.mul(z)).mul(2 * 0.429043));
      result = result.add(coefficients[8].mul(x.mul(x).sub(y.mul(y))).mul(0.429043));
      return max(result, vec3(0));
    };

    let irradiance: any = vec3(0);
    let weightSum: any = float(0);
    for (let z = 0; z <= 1; z++) {
      for (let y = 0; y <= 1; y++) {
        for (let x = 0; x <= 1; x++) {
          const corner = baseCell.add(vec3(x, y, z));
          const wx = x === 1 ? fraction.x : float(1).sub(fraction.x);
          const wy = y === 1 ? fraction.y : float(1).sub(fraction.y);
          const wz = z === 1 ? fraction.z : float(1).sub(fraction.z);
          const trilinear = wx.mul(wy).mul(wz);
          const probeIndex = corner.x.add(
            resolution.x.mul(corner.y.add(resolution.y.mul(corner.z))),
          );
          const row = probeIndex.add(0.5).div(volume.probeCount);
          const visibilityData = occlusion.sample(vec2(0.25, row));
          const availabilityData = occlusion.sample(vec2(0.75, row));
          const bentNormal = visibilityData.rgb.mul(2).sub(1).normalize();
          const probePosition = boundsMin.add(corner.div(resolution.sub(1)).mul(extent));
          const toSurface = positionWorld.sub(probePosition).add(vec3(0.00001)).normalize();
          const bentStrength = availabilityData.r;
          const directionalVisibility = mix(
            float(1),
            max(bentNormal.dot(toSurface), float(0.05)),
            float(volume.leakReduction).mul(bentStrength),
          );
          const scalarVisibility = mix(float(1), visibilityData.a, volume.leakReduction);
          const valid = step(0.5, availabilityData.a);
          const weight = trilinear.mul(directionalVisibility).mul(scalarVisibility).mul(valid);
          irradiance = irradiance.add(evaluateSH(normalWorld.normalize(), probeIndex).mul(weight));
          weightSum = weightSum.add(weight);
        }
      }
    }
    return irradiance.div(max(weightSum, float(0.0001)))
      .mul(inside)
      .mul(0.31830988618);
  }

  private getBackendMaterial(source: THREE.Material, cache: Map<THREE.Material, THREE.Material>): THREE.Material {
    let material = cache.get(source);
    if (material) {
      const nodeMaterial = material as MeshStandardNodeMaterial & {
        positionNode?: any;
        castShadowPositionNode?: any;
        normalNode?: any;
        emissiveNode?: any;
        envNode?: any;
        userData: Record<string, any>;
      };
      const preservedNodes = {
        positionNode: nodeMaterial.positionNode,
        castShadowPositionNode: nodeMaterial.castShadowPositionNode,
        normalNode: nodeMaterial.normalNode,
        emissiveNode: nodeMaterial.emissiveNode,
        envNode: nodeMaterial.envNode,
      };
      const preservedData = { ...nodeMaterial.userData };
      material.copy(source);
      Object.assign(nodeMaterial, preservedNodes);
      nodeMaterial.userData = { ...nodeMaterial.userData, ...preservedData };
      const hasCustomShader = source.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile ||
        source.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey;
      if (hasCustomShader) {
        material.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
        material.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
      }
      if (nodeMaterial.userData.aetherBaseEmissionUniform && 'emissive' in source) {
        const pbrSource = source as THREE.MeshStandardMaterial;
        nodeMaterial.userData.aetherBaseEmissionUniform.value.set(
          pbrSource.emissive.r * pbrSource.emissiveIntensity,
          pbrSource.emissive.g * pbrSource.emissiveIntensity,
          pbrSource.emissive.b * pbrSource.emissiveIntensity,
        );
      }
      this.attachProbeVolumeLighting(material);
      this.attachLocalReflectionEnvironment(material);
      return material;
    }

    const hasCustomShader = source.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile ||
      source.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey;
    if (hasCustomShader) {
      this.unsupported.set(source.uuid, 'Custom onBeforeCompile GLSL was not ported to TSL; standard PBR properties are retained.');
    }
    if (source instanceof THREE.MeshPhysicalMaterial) {
      const node = new MeshPhysicalNodeMaterial();
      node.copy(source);
      material = node;
      this.initializeNodeMaterial(node, source);
    } else if (source instanceof THREE.MeshStandardMaterial) {
      const node = new MeshStandardNodeMaterial();
      node.copy(source);
      material = node;
      this.initializeNodeMaterial(node, source);
    } else {
      this.unsupported.set(source.uuid,
        'This material type has no native TSL equivalent; the scene must use the WebGL2 compatibility renderer.');
      material = source.clone();
    }
    if (hasCustomShader) {
      material.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
      material.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
    }
    cache.set(source, material);
    return material;
  }

  pick(clientX: number, clientY: number): number | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const pointer = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, this.camera);
    const hit = raycaster.intersectObjects([...this.objects.values()], true)[0];
    let current: THREE.Object3D | null = hit?.object ?? null;
    while (current && typeof current.userData.entityId !== 'number') current = current.parent;
    return current?.userData.entityId ?? null;
  }

  async loadEnvironment(url: string, showAsBackground = false): Promise<void> {
    this.assertLive();
    const hdr = await new RGBELoader().loadAsync(url);
    if (this.disposed) {
      hdr.dispose();
      return;
    }
    await this.setEnvironmentTexture(hdr, showAsBackground);
  }

  /** Rebinds a retained HDR texture after renderer/device recreation. */
  async setEnvironmentTexture(texture: THREE.Texture, showAsBackground = false): Promise<void> {
    this.assertLive();
    texture.mapping = THREE.EquirectangularReflectionMapping;
    if (showAsBackground) this.world.background = texture;
    this.world.environment = texture;
    this.environmentTextures.add(texture);
    this.rebuildLocalReflectionEnvironmentNode();
    this.world.environmentIntensity = this.environmentGIEnabled ? 1 : 0;
    try {
      await this.environmentIrradiance.updateFromTexture(texture);
    } catch (error) {
      this.unsupported.set('EnvironmentIrradiance', error instanceof Error ? error.message : 'Environment SH capture failed.');
    }
  }

  private updateSkySun(elevation: number, azimuth: number): void {
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);
    const sun = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    this.sky.sunPosition.value.copy(sun);
    this.sun.position.copy(sun).multiplyScalar(200);
    this.sun.target.position.set(0, 0, 0);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
  }

  setVolumetricFogEnabled(enabled: boolean): boolean {
    this.assertLive();
    this.volumetricFogEnabled = enabled;
    this.volumeMesh.visible = enabled;
    this.volumeIntensity.value = enabled ? 1 : 0;
    this.world.fog = enabled ? null : new THREE.FogExp2(this.fogSettings.color, 0.0018);
    return true;
  }

  setVolumetricFogSettings(settings: unknown): void {
    this.assertLive();
    if (!settings || typeof settings !== 'object') return;
    const partial = settings as Partial<VolumetricFogSettings>;
    if (partial.lightDirection !== undefined && !(partial.lightDirection instanceof THREE.Vector3)) {
      throw new TypeError('Volumetric fog lightDirection must be a THREE.Vector3.');
    }
    const next = validateVolumetricFogSettings({
      ...this.fogSettings,
      ...partial,
      lightDirection: partial.lightDirection?.clone() ?? this.fogSettings.lightDirection.clone(),
    });
    this.fogSettings = next;
    this.fogDensity.value = next.density * 100;
    this.fogBaseHeight.value = next.baseHeight;
    this.fogHeightFalloff.value = next.heightFalloff;
    const g = next.anisotropy;
    this.fogPhaseIntensity.value = (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g, 1.5));
    this.fogLightDirection.value.copy(next.lightDirection);
    this.fogLightColor.value.set(next.lightColor);
    this.fogAmbientColor.value.set(next.color);
    this.volumeMaterial.steps = next.samples;
    this.volumeMesh.scale.setScalar(next.maxDistance);
    if (!this.volumetricFogEnabled) this.world.fog = new THREE.FogExp2(next.color, 0.0018);
  }

  setGIProbeVolume(volume: GIProbeVolume | null, captureMissing = true): void {
    this.assertLive();
    this.giProbeVolume = volume;
    const generation = ++this.giProbeCaptureGeneration;
    this.probeVolumeLightingNode = volume && !volume.isDisposed
      ? this.buildGIProbeIrradianceNode(volume)
      : null;
    this.unsupported.delete('GIProbeVolume');
    for (const record of this.records.values()) {
      for (const material of record.materials.values()) this.attachProbeVolumeLighting(material);
    }
    if (!volume || !captureMissing || volume.isDisposed) return;

    const helper = this.transformControls.getHelper();
    const previousVisible = helper.visible;
    const occluders: THREE.Object3D[] = [];
    try {
      helper.visible = false;
      this.world.updateMatrixWorld(true);
      this.world.traverseVisible(object => {
        if ((object as THREE.Mesh).isMesh && object !== this.sky && object !== this.volumeMesh) occluders.push(object);
      });
    } finally {
      helper.visible = previousVisible;
    }

    const initialCaptures: Promise<void>[] = [];
    for (let index = 0; index < volume.probeCount; index++) {
      if (volume.hasProbe(index)) continue;
      const position = volume.getProbePosition(index);
      initialCaptures.push(this.requestLocalGICapture(position, volume.captureRadius, volume.captureResolution)
        .then(probe => {
          if (!probe) return;
          this.world.remove(probe);
          if (generation !== this.giProbeCaptureGeneration ||
              this.giProbeVolume !== volume || volume.isDisposed || this.disposed) return;
          this.world.updateMatrixWorld(true);
          volume.setProbe(index, probe, volume.estimateOcclusion(position, occluders));
        })
        .catch(() => {
          // Keep missing probes transparent; the shader blends only valid neighbors.
        }));
    }

    // Capture a second world-space bounce only after the first SH field is
    // complete. The second pass renders against the now-populated probe field,
    // so surfaces feed indirect irradiance back into neighboring probes.
    void Promise.all(initialCaptures).then(async () => {
      if (generation !== this.giProbeCaptureGeneration ||
          this.giProbeVolume !== volume || volume.isDisposed ||
          this.disposed || !volume.isComplete) return;
      const isCurrent = () =>
        generation === this.giProbeCaptureGeneration &&
        this.giProbeVolume === volume && !volume.isDisposed && !this.disposed;
      for (let bounce = 1; bounce < volume.worldSpaceBounceCount && isCurrent(); bounce++) {
        await this.captureProbeVolumeBounce(volume, occluders, isCurrent);
      }
    });
  }

  private async captureProbeVolumeBounce(
    volume: GIProbeVolume,
    occluders: THREE.Object3D[],
    isCurrent: () => boolean,
  ): Promise<void> {
    const captures: Promise<void>[] = [];
    for (let index = 0; index < volume.probeCount; index++) {
      const position = volume.getProbePosition(index);
      captures.push(this.requestLocalGICapture(position, volume.captureRadius, volume.captureResolution)
        .then(probe => {
          if (!probe) return;
          this.world.remove(probe);
          if (!isCurrent()) return;
          this.world.updateMatrixWorld(true);
          volume.setProbe(index, probe, volume.estimateOcclusion(position, occluders));
        })
        .catch(() => {
          // Preserve the last valid first/second-bounce probe if a recapture fails.
        }));
    }
    await Promise.all(captures);
  }

  setDeferredSSGIEnabled(enabled: boolean): void {
    this.deferredEnabled = enabled;
    this.rebuildOutput();
  }

  /**
   * Invalidates dynamic lighting captures. Reflection probes become dirty and
   * the active SH volume is refreshed through the existing per-frame capture
   * scheduler, without blocking the render loop.
   */
  notifyDynamicObjectsMoved(): void {
    this.assertLive();
    for (const { probe } of this.reflectionProbes.values()) probe.markDirty();

    const volume = this.giProbeVolume;
    if (!volume || volume.isDisposed) return;
    if (this.dynamicProbeRefreshInFlight) {
      this.dynamicProbeRefreshPending = true;
      return;
    }

    this.dynamicProbeRefreshInFlight = true;
    this.dynamicProbeRefreshPending = false;
    const generation = ++this.dynamicProbeCaptureGeneration;
    const helper = this.transformControls.getHelper();
    const previousVisible = helper.visible;
    const occluders: THREE.Object3D[] = [];
    try {
      helper.visible = false;
      this.world.updateMatrixWorld(true);
      this.world.traverseVisible(object => {
        if ((object as THREE.Mesh).isMesh && object !== this.sky && object !== this.volumeMesh) occluders.push(object);
      });
    } finally {
      helper.visible = previousVisible;
    }

    const captures: Promise<void>[] = [];
    for (let index = 0; index < volume.probeCount; index++) {
      const position = volume.getProbePosition(index);
      captures.push(
        this.requestLocalGICapture(position, volume.captureRadius, volume.captureResolution)
          .then(probe => {
            if (!probe) return;
            this.world.remove(probe);
            if (generation !== this.dynamicProbeCaptureGeneration ||
                this.giProbeVolume !== volume || volume.isDisposed || this.disposed) return;
            volume.setProbe(index, probe, volume.estimateOcclusion(position, occluders));
          })
          .catch(() => {
            // Keep the last valid SH sample if a dynamic recapture fails.
          }),
      );
    }

    void Promise.all(captures).then(async () => {
      if (generation === this.dynamicProbeCaptureGeneration &&
          this.giProbeVolume === volume && !volume.isDisposed && !this.disposed &&
          volume.isComplete) {
        const isCurrent = () =>
          generation === this.dynamicProbeCaptureGeneration &&
          this.giProbeVolume === volume && !volume.isDisposed && !this.disposed;
        for (let bounce = 1; bounce < volume.worldSpaceBounceCount && isCurrent(); bounce++) {
          await this.captureProbeVolumeBounce(volume, occluders, isCurrent);
        }
      }
    }).finally(() => {
      this.dynamicProbeRefreshInFlight = false;
      if (this.dynamicProbeRefreshPending && !this.disposed &&
          this.giProbeVolume && !this.giProbeVolume.isDisposed) {
        this.dynamicProbeRefreshPending = false;
        this.notifyDynamicObjectsMoved();
      }
    });
  }

  async captureDynamicGI(): Promise<boolean> {
    this.assertLive();
    const helper = this.transformControls.getHelper();
    const previousVisible = helper.visible;
    helper.visible = false;
    try {
      return await this.environmentIrradiance.updateFromScene(this.world);
    } finally {
      helper.visible = previousVisible;
    }
  }

  requestLocalGICapture(
    position: THREE.Vector3,
    radius: number,
    resolution = 32,
  ): Promise<THREE.LightProbe | null> {
    const capturePosition = position.clone();
    return this.giCaptureScheduler.enqueue(() => this.captureLocalGI(capturePosition, radius, resolution));
  }

  private async captureLocalGI(
    position: THREE.Vector3,
    radius: number,
    resolution: number,
  ): Promise<THREE.LightProbe | null> {
    const helper = this.transformControls.getHelper();
    const previousVisible = helper.visible;
    helper.visible = false;
    try {
      return await this.environmentIrradiance.captureLocalProbe(position, radius, resolution, this.world);
    } finally {
      helper.visible = previousVisible;
    }
  }

  /** Exports the active, fully captured SH probe volume in the shared portable bake format. */
  exportGIBake(): GIBakeAsset {
    this.assertLive();
    if (!this.giProbeVolume) throw new Error('No GI probe volume is active.');
    return createGIBakeAsset(this.giProbeVolume);
  }

  /** Restores a validated bake and rebuilds the WebGPU probe-lighting node bindings. */
  restoreGIBake(asset: GIBakeAsset): void {
    this.assertLive();
    if (!this.giProbeVolume) throw new Error('No GI probe volume is active.');
    applyGIBakeAsset(this.giProbeVolume, asset);
    this.setGIProbeVolume(this.giProbeVolume, false);
  }

  get pendingGICaptures(): number {
    return this.giCaptureScheduler.pendingCount;
  }

  get deferredGBufferMetrics(): { supported: boolean; width: number; height: number; attachments: number } {
    return {
      supported: true,
      width: this.canvas.width,
      height: this.canvas.height,
      attachments: 5,
    };
  }

  private commitTransform(): void {
    const object = this.transformControls.object;
    if (!object || !this.selectedTransform) return;
    this.selectedTransform.position.copy(object.position);
    this.selectedTransform.rotation.copy(object.rotation);
    this.selectedTransform.scale.copy(object.scale);
  }

  dispose(preserveSceneResources = false): void {
    if (this.disposed) return;
    this.disposed = true;
    this.deviceLostHandler = null;
    this.dynamicProbeCaptureGeneration++;
    this.giProbeCaptureGeneration++;
    this.dynamicProbeRefreshPending = false;
    this.transformControls.detach();
    this.transformControls.dispose();
    this.controls.dispose();
    this.pipeline.dispose();
    this.giCaptureScheduler.dispose();
    this.environmentIrradiance.dispose();
    for (const { probe } of this.reflectionProbes.values()) {
      if (!preserveSceneResources) probe.dispose();
    }
    this.reflectionProbes.clear();
    for (const target of this.reflectionProbePMREMs.values()) target.dispose();
    this.reflectionProbePMREMs.clear();
    this.dirtyReflectionProbeIds.clear();
    this.pmrem.dispose();
    this.volumeMesh.geometry.dispose();
    this.volumeMaterial.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.atmosphereLut.dispose();
    this.atmosphereScatteringLut.dispose();
    this.giPass.dispose();
    this.giSecondBounce.dispose();
    this.giDenoise.dispose();
    this.volumetricTemporal.dispose();
    this.giTemporal.dispose();
    this.ssrTemporal.dispose();
    this.gtaoPass.dispose();
    this.ssrPass.dispose();
    this.csm.dispose();
    for (const record of this.records.values()) {
      for (const material of record.materials.values()) material.dispose();
    }
    this.records.clear();
    this.objects.clear();
    for (const texture of this.environmentTextures) texture.dispose();
    this.environmentTextures.clear();
    this.renderer.dispose();
    this.world.clear();
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPUEngineRenderer has been disposed.');
  }
}
