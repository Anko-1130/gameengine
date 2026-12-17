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
  cameraPosition,
  diffuseColor,
  float,
  metalness,
  mrt,
  normalView,
  normalLocal,
  normalWorld,
  positionLocal,
  positionWorld,
  uniform,
  texture,
  mix,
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
  uv,
} from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { bayer16 } from 'three/addons/tsl/math/Bayer.js';
import {
  screenCoordinate,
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
import { GICaptureScheduler } from './GICaptureScheduler';
import { EnvironmentIrradiance } from './EnvironmentIrradiance';
import { applyGIBakeAsset, createGIBakeAsset, type GIBakeAsset } from './GIBakeAsset';
import { writePreviousFoliagePositions, type WebGPUFoliageWindSettings } from './WebGPUFoliageMotion';
import { AtmosphereScatteringLut } from './AtmosphereScatteringLut';
import { VolumetricCloudField } from './VolumetricCloudField';
import { configureWebGPUSpotLightShadow, PCSSShadowFilter } from './WebGPUShadowFilters';
import { WebGPUIndirectVegetationBatch } from './WebGPUIndirectVegetationBatch';

export interface WebGPURenderCapabilities {
  backend: 'webgpu';
  supportsDeferredGBuffer: true;
  supportsCompute: true;
  supportsStorageBuffers: true;
  supportsIndirectDraw: true;
  supportsScreenSpaceGI: true;
  supportsScreenSpaceReflections: true;
  supportsCascadedShadows: true;
  supportsAtmosphericSky: true;
  supportsVolumetricFog: true;
  supportsVolumetricTemporalHistory: true;
  supportsVolumetricShadowing: true;
  supportsSpatialGIProbes: true;
  supportsGIProbeCapture: true;
  supportsLocalReflectionProbes: true;
  supportsFoliageSubsurface: false;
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
    thicknessMapUnsupported: boolean;
  } | null;
}

interface FogLocalLightUniforms {
  position: any;
  direction: any;
  color: any;
  parameters: any;
  isSpot: any;
}

interface WindMotionRecord {
  geometry: THREE.BufferGeometry;
  basePositions: Float32Array;
  previousPositions: Float32Array;
  wind: WebGPUFoliageWindSettings;
}

interface RenderableRecord {
  source: object;
  visualRoot: THREE.Group;
  materials: Map<THREE.Material, THREE.Material>;
  ownedGeometries: Set<THREE.BufferGeometry>;
  windMotion: WindMotionRecord[];
  indirectVegetation: WebGPUIndirectVegetationBatch[];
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
    supportsScreenSpaceGI: true,
    supportsScreenSpaceReflections: true,
    supportsCascadedShadows: true,
    supportsAtmosphericSky: true,
    supportsVolumetricFog: true,
    supportsVolumetricTemporalHistory: true,
    supportsVolumetricShadowing: true,
    supportsSpatialGIProbes: true,
    supportsGIProbeCapture: true,
    supportsLocalReflectionProbes: true,
    supportsFoliageSubsurface: false,
    supportsCustomGLSLMaterials: false,
  };

  private readonly sky: SkyMesh;
  private readonly atmosphereScatteringLut = new AtmosphereScatteringLut({ width: 96, height: 32, sunSlices: 16 });
  private readonly cloudShadowField = new VolumetricCloudField({
    width: 32, height: 16, depth: 32, atlasColumns: 8, shadowResolution: 96, worldScale: 256,
  });
  private readonly cloudShadowStrength = uniform(0.68);
  private readonly atmosphereAltitude = uniform(0.025);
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
  private readonly fogLocalLights: FogLocalLightUniforms[] = Array.from({ length: 4 }, () => ({
    position: uniform(new THREE.Vector3()),
    direction: uniform(new THREE.Vector3(0, -1, 0)),
    color: uniform(new THREE.Color(0x000000)),
    parameters: uniform(new THREE.Vector4(0, 0, 0, 0)),
    isSpot: uniform(0),
  }));

  private readonly volumetricLayer = 10;
  private fogSettings: VolumetricFogSettings = validateVolumetricFogSettings({
    ...DEFAULT_VOLUMETRIC_FOG_SETTINGS,
    lightDirection: DEFAULT_VOLUMETRIC_FOG_SETTINGS.lightDirection.clone(),
  });
  private volumetricFogEnabled = false;
  private readonly giPass: ReturnType<typeof ssgi>;
  private readonly secondBouncePass: ReturnType<typeof ssgi>;
  private readonly ssrPass: ReturnType<typeof ssr>;
  private readonly gtaoPass: ReturnType<typeof ao>;
  private readonly objects = new Map<number, THREE.Group>();
  private readonly reflectionProbes = new Map<number, { probe: ReflectionProbeComponent; owner: THREE.Object3D }>();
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
  private probeVolumeLightingNode: any | null = null;
  private readonly windTime = uniform(0);
  private readonly sunDirection = uniform(new THREE.Vector3(0, 1, 0));
  private elapsedSeconds = 0;
  private deviceLossMessage: string | null = null;
  private deviceLossHandler: ((message: string) => void) | null = null;
  private rendererDisposePromise: Promise<void> = Promise.resolve();

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    renderer: THREE.WebGPURenderer,
    profile: RenderProfile,
  ) {
    this.renderer = renderer;
    const defaultDeviceLostHandler = renderer.onDeviceLost;
    renderer.onDeviceLost = info => {
      this.deviceLossMessage = info.message || info.reason || 'Unknown WebGPU device loss';
      defaultDeviceLostHandler.call(renderer, info);
      this.deviceLossHandler?.(this.deviceLossMessage);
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
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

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
    this.transformControls.addEventListener('objectChange', () => this.commitTransform());
    this.world.add(this.transformControls.getHelper());

    this.world.add(new THREE.HemisphereLight(0xe7efff, 0x55483b, 1.35));
    this.world.add(new THREE.AmbientLight(0xffffff, 0.12));

    this.sun = new THREE.DirectionalLight(0xffe2c2, 3.0);
    this.sun.position.set(-8, 14, 7);
    this.sun.castShadow = true;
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
    (this.sun.shadow as THREE.DirectionalLight['shadow'] & { filterNode?: unknown }).filterNode = PCSSShadowFilter;
    this.csm = new CSMShadowNode(this.sun, { cascades: 4, maxFar: 180, mode: 'practical', lightMargin: 80 });
    // CSM clones LightShadow instances during its lazy _init(); LightShadow.copy()
    // does not copy the custom filterNode, so install PCSS on each cascade after
    // the clones are created and before Three.js builds the shadow shader nodes.
    const initializeCascades = (this.csm as any)._init.bind(this.csm);
    (this.csm as any)._init = (builder: any): void => {
      initializeCascades(builder);
      for (const cascadeLight of this.csm.lights) {
        (cascadeLight.shadow as THREE.DirectionalLight['shadow'] & { filterNode?: unknown }).filterNode = PCSSShadowFilter;
      }
    };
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
    this.attachCalibratedAtmosphereLut();
    this.world.add(this.sky);
    this.updateSkySun(35, 25);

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
      const cloudUv = positionRay.xz.div(this.cloudShadowField.worldScale).add(0.5);
      const cloudTransmittance = mix(
        float(1),
        texture(this.cloudShadowField.shadowTexture).sample(cloudUv).r,
        this.cloudShadowStrength,
      );
      const directional = this.fogLightColor.mul(phase).mul(0.75)
        .mul((this.csm as any).r).mul(cloudTransmittance);
      let localScattering: any = vec3(0);
      for (const light of this.fogLocalLights) {
        const toLight = light.position.sub(positionRay);
        const distanceSquared = toLight.dot(toLight).max(1);
        const distance = distanceSquared.sqrt();
        const lightDirection = toLight.div(distance);
        const rangeFalloff = float(1).sub(distance.div(light.parameters.y.max(1))).clamp(0, 1);
        const hasRange = step(float(0.0001), light.parameters.y);
        const rangeAttenuation = mix(float(1), rangeFalloff.mul(rangeFalloff), hasRange);
        const inverseSquare = float(1).div(distanceSquared);
        const coneCosine = light.direction.dot(lightDirection.negate());
        const coneAttenuation = coneCosine.sub(light.parameters.w)
          .div(light.parameters.z.sub(light.parameters.w).max(float(0.0001)))
          .clamp(0, 1);
        const spotAttenuation = mix(float(1), coneAttenuation.mul(coneAttenuation), light.isSpot);
        const localPhase = rayDirection.negate().dot(lightDirection).max(0).mul(0.65).add(0.35)
          .mul(this.fogPhaseIntensity);
        const contribution = light.color.mul(light.parameters.x)
          .mul(rangeAttenuation).mul(inverseSquare).mul(spotAttenuation).mul(localPhase);
        localScattering = localScattering.add(contribution);
      }
      return this.fogAmbientColor.mul(0.12).add(directional).add(localScattering);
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
    // Reproject the low-resolution fog layer with the same depth/velocity history
    // used by the beauty pass. The final TAA still resolves the combined image.
    const temporallyFilteredFog = traa(
      this.volumetricFogNode,
      sceneDepth,
      this.scenePass.getTextureNode('velocity'),
      this.camera,
    );
    this.sceneColorNode = this.scenePass.add(temporallyFilteredFog.mul(this.volumeIntensity));
    const sceneColor = this.sceneColorNode;
    const sceneNormalPacked = this.scenePass.getTextureNode('normal');
    const sceneNormal = sample(uv => unpackRGBToNormal(sceneNormalPacked.sample(uv)));
    const sceneMetalRough = this.scenePass.getTextureNode('metalrough');

    this.giPass = ssgi(sceneColor, sceneDepth, sceneNormal, this.camera);
    this.giPass.sliceCount.value = 2;
    this.giPass.stepCount.value = 12;
    this.giPass.radius.value = 12;
    this.giPass.giIntensity.value = 8;
    this.giPass.aoIntensity.value = 1.05;
    this.giPass.useTemporalFiltering = true;

    // A second, lower-cost SSGI pass samples a scene buffer that already
    // contains first-bounce diffuse radiance. This lets the second pass
    // transport that energy to other visible surfaces instead of merely
    // multiplying the first-bounce result by a scalar.
    const firstBounceScene = vec4(
      sceneColor.rgb.add(
        this.scenePass.getTextureNode('diffuseColor').rgb.mul(this.giPass.getGINode().rgb),
      ),
      sceneColor.a,
    );
    this.secondBouncePass = ssgi(firstBounceScene, sceneDepth, sceneNormal, this.camera);
    this.secondBouncePass.resolutionScale = 0.5;
    this.secondBouncePass.sliceCount.value = 1;
    this.secondBouncePass.stepCount.value = 6;
    this.secondBouncePass.radius.value = 8;
    this.secondBouncePass.giIntensity.value = 2.2;
    this.secondBouncePass.aoIntensity.value = 0;
    this.secondBouncePass.useTemporalFiltering = true;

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

  get deviceLossReason(): string | null {
    return this.deviceLossMessage;
  }

  setDeviceLostHandler(handler: ((message: string) => void) | null): void {
    this.assertLive();
    this.deviceLossHandler = handler;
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
    this.secondBouncePass.stepCount.value = Math.max(4, Math.floor(profiles[quality].giSteps / 2));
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
    this.camera.aspect = cssWidth / cssHeight;
    this.camera.updateProjectionMatrix();
    if (this.csm.camera) this.csm.updateFrustums();
  }

  render(deltaSeconds = 0): void {
    this.assertLive();
    if (this.giProbeVolume?.isDisposed) this.setGIProbeVolume(null, false);
    const previousWindTime = this.elapsedSeconds;
    if (Number.isFinite(deltaSeconds) && deltaSeconds > 0) {
      this.elapsedSeconds += Math.min(deltaSeconds, 0.1);
      this.windTime.value = this.elapsedSeconds;
    }
    this.updatePreviousFoliagePositions(previousWindTime);
    this.world.updateMatrixWorld(true);
    this.sunDirection.value.copy(this.sun.position).normalize();
    this.cloudShadowField.updateSunDirection(this.sunDirection.value, this.elapsedSeconds);
    this.fogLightDirection.value.copy(this.fogSettings.lightDirection).normalize();
    this.updateVolumetricLocalLights();
    this.controls.update();
    if (this.volumetricFogEnabled) {
      this.volumeMesh.position.copy(this.camera.position);
      this.volumeMesh.updateMatrixWorld(true);
    }
    this.camera.updateMatrixWorld(true);
    for (const record of this.records.values()) {
      for (const batch of record.indirectVegetation) batch.update(this.camera, this.renderer);
    }
    this.atmosphereAltitude.value = THREE.MathUtils.clamp(this.camera.position.y / 80000, 0, 1);
    if (this.csm.camera) this.csm.updateFrustums();
    this.updateReflectionProbes(deltaSeconds);
    void this.giCaptureScheduler.processFrame(1);
    this.pipeline.render();
    // Advance source instance transform history only after the visible frame has
    // consumed the compacted current/previous matrices for velocity reprojection.
    for (const record of this.records.values()) {
      for (const batch of record.indirectVegetation) batch.finishFrame(this.renderer);
    }
    this.frameIndex++;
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
    const sceneNormalPacked = this.scenePass.getTextureNode('normal');
    const sceneNormal = sample(uv => unpackRGBToNormal(sceneNormalPacked.sample(uv)));
    const giAo = this.giPass.getAONode();
    const rawGIColor = this.giPass.getGINode();
    const rawSecondBounce = this.secondBouncePass.getGINode();
    // Edge-aware spatial denoising uses scene depth and normals. The final TRAA
    // below then accumulates the denoised GI with velocity reprojection,
    // disocclusion rejection and neighborhood variance clipping.
    const giColor: any = denoise(rawGIColor, sceneDepth, sceneNormal, this.camera);
    // Give indirect diffuse a dedicated history instead of relying solely on
    // the final beauty accumulation. The separate TRAA buffer rejects
    // disoccluded history using the same depth/velocity inputs.
    const temporallyFilteredGI = traa(
      vec4(giColor.rgb, sceneColor.a),
      sceneDepth,
      sceneVelocity,
      this.camera,
    );
    const secondBounceDenoised: any = denoise(rawSecondBounce, sceneDepth, sceneNormal, this.camera);
    const temporallyFilteredSecondBounce = traa(
      vec4(secondBounceDenoised.rgb, sceneColor.a),
      sceneDepth,
      sceneVelocity,
      this.camera,
    );
    const totalDiffuseGI = temporallyFilteredGI.rgb.add(temporallyFilteredSecondBounce.rgb.mul(0.35));
    const gtao = this.gtaoPass.getTextureNode().sample(screenUV).r;
    const combinedAo = this.gtaoEnabled ? giAo.mul(gtao) : giAo;

    const base = this.deferredEnabled
      ? vec4(
          add(sceneColor.rgb.mul(combinedAo),
            sceneDiffuse.rgb.mul(totalDiffuseGI)),
          sceneColor.a,
        )
      : this.gtaoEnabled
        ? vec4(sceneColor.rgb.mul(gtao), sceneColor.a)
        : sceneColor;
    const temporallyFilteredSpecular = this.ssrEnabled
      ? traa(
          vec4(this.ssrPass.rgb, base.a),
          sceneDepth,
          sceneVelocity,
          this.camera,
        )
      : null;
    const reflected = temporallyFilteredSpecular
      ? vec4(base.rgb.add(temporallyFilteredSpecular.rgb), base.a)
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
        this.records.set(entity.id, {
          source: {},
          visualRoot,
          materials: new Map(),
          ownedGeometries: new Set(),
          windMotion: [],
          indirectVegetation: [],
        });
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
        this.releaseRenderableRecord(record);
        let visual: THREE.Object3D;
        if (external) visual = external.object;
        else if (instanced) {
          const wrapper = new THREE.Group();
          wrapper.name = instanced.mesh.name || 'Instanced Vegetation';
          wrapper.add(instanced.createObject().clone());
          visual = wrapper;
        }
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
          if (vegetation?.supported && renderable instanceof THREE.InstancedMesh) {
            // The GPU-owned geometry receives indirect draw arguments without mutating
            // the canonical ECS/WebGL geometry or its source attributes.
            const geometry = renderable.geometry.clone();
            renderable.geometry = geometry;
            record.ownedGeometries.add(geometry);
            if (vegetation.wind) {
              const positionAttribute = geometry.getAttribute('position');
              const basePositions = new Float32Array(positionAttribute.count * 3);
              for (let vertex = 0; vertex < positionAttribute.count; vertex++) {
                const offset = vertex * 3;
                basePositions[offset] = positionAttribute.getX(vertex);
                basePositions[offset + 1] = positionAttribute.getY(vertex);
                basePositions[offset + 2] = positionAttribute.getZ(vertex);
              }
              const previousPositions = new Float32Array(basePositions.length);
              geometry.setAttribute('positionPrevious', new THREE.BufferAttribute(previousPositions, 3));
              record.windMotion.push({ geometry, basePositions, previousPositions, wind: vegetation.wind });
            }
          }
          const webgpuMaterials = sourceMaterials.map(material =>
            vegetation?.supported
              ? this.getBackendVegetationMaterial(material, vegetation, record.materials)
              : this.getBackendMaterial(material, record.materials),
          );
          renderable.material = Array.isArray(renderable.material) ? webgpuMaterials : webgpuMaterials[0];

          // Attach a native Three.js indirect draw batch to the same scene node.
          // The source ECS mesh remains untouched for WebGL2 and editor data.
          if (instanced && renderable instanceof THREE.InstancedMesh && vegetation?.supported && webgpuMaterials.length === 1) {
            try {
              const batch = new WebGPUIndirectVegetationBatch(
                instanced.mesh,
                webgpuMaterials[0],
                renderable,
              );
              record.indirectVegetation.push(batch);
              renderable.parent?.add(batch.mesh);
              renderable.visible = false;
            } catch (error) {
              renderable.geometry.setIndirect(null);
              this.unsupported.set(renderable.uuid, error instanceof Error ? error.message : String(error));
            }
          }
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
        const record = this.records.get(id);
        if (record) this.releaseRenderableRecord(record);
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
    this.syncNativeSpotlightShadows();
    this.syncReflectionProbes(scene);
  }

  /**
   * Composites the calibrated WebGL atmospheric single-scattering LUT with
   * Three.js' native WebGPU sky model. Four-tap interpolation in view cosine
   * and altitude plus linear interpolation between sun-angle slices avoids
   * nearest-slice banding while preserving native cloud shading.
   */
  private attachCalibratedAtmosphereLut(): void {
    const lut = this.atmosphereScatteringLut;
    const sourceColorNode: any = this.sky.material.colorNode;
    if (!sourceColorNode) return;
    const viewCoordinate = positionWorld.sub(cameraPosition).normalize().y
      .clamp(-1, 1).add(1).mul((lut.width - 1) * 0.5);
    const altitudeCoordinate = this.atmosphereAltitude.mul(lut.height - 1);
    const sunCoordinate = this.sunDirection.y.clamp(-1, 1).add(1).mul((lut.sunSlices - 1) * 0.5);
    const sampleSlice = (slice: any): any => {
      const x0 = floor(viewCoordinate);
      const x1 = min(x0.add(1), lut.width - 1);
      const tx = viewCoordinate.sub(x0);
      const y0 = floor(altitudeCoordinate);
      const y1 = min(y0.add(1), lut.height - 1);
      const ty = altitudeCoordinate.sub(y0);
      const atlasUv = (x: any, y: any): any => vec2(
        x.add(0.5).div(lut.width),
        slice.mul(lut.height).add(y).add(0.5).div(lut.height * lut.sunSlices),
      );
      const textureNode = texture(lut.texture);
      const lower = mix(
        textureNode.sample(atlasUv(x0, y0)).rgb,
        textureNode.sample(atlasUv(x1, y0)).rgb,
        tx,
      );
      const upper = mix(
        textureNode.sample(atlasUv(x0, y1)).rgb,
        textureNode.sample(atlasUv(x1, y1)).rgb,
        tx,
      );
      return mix(lower, upper, ty);
    };
    const lowerSun = floor(sunCoordinate);
    const upperSun = min(lowerSun.add(1), lut.sunSlices - 1);
    const sunFraction = sunCoordinate.sub(lowerSun);
    const calibrated = mix(sampleSlice(lowerSun), sampleSlice(upperSun), sunFraction);
    const scatteringRadiance = calibrated.mul(18);
    // Keep native SkyMesh's sun disc, haze and procedural clouds; the calibrated
    // LUT corrects its base radiance rather than replacing those effects.
    this.sky.material.colorNode = mix(
      sourceColorNode,
      vec4(scatteringRadiance, sourceColorNode.a),
      float(0.22),
    ) as any;
    this.sky.material.needsUpdate = true;
  }

  private syncNativeSpotlightShadows(): void {
    this.world.traverse(object => {
      const light = object as THREE.SpotLight;
      if (light.isSpotLight && light.castShadow) configureWebGPUSpotLightShadow(light);
    });
  }

  private updateVolumetricLocalLights(): void {
    const candidates: Array<{
      light: THREE.PointLight | THREE.SpotLight;
      intensity: number;
      distance: number;
      isSpot: boolean;
    }> = [];
    this.world.traverse(object => {
      const candidate = object as THREE.Object3D & {
        isPointLight?: boolean;
        isSpotLight?: boolean;
        intensity?: number;
        distance?: number;
      };
      if (!candidate.visible || (!candidate.isPointLight && !candidate.isSpotLight)) return;
      const light = candidate as THREE.PointLight | THREE.SpotLight;
      if ((candidate.intensity ?? 0) > 0) {
        candidates.push({
          light,
          intensity: candidate.intensity ?? 0,
          distance: candidate.distance ?? 0,
          isSpot: candidate.isSpotLight === true,
        });
      }
    });
    candidates.sort((a, b) => b.intensity - a.intensity);
    for (let index = 0; index < this.fogLocalLights.length; index++) {
      const slot = this.fogLocalLights[index];
      const entry = candidates[index];
      if (!entry) {
        slot.color.value.setRGB(0, 0, 0);
        slot.parameters.value.set(0, 0, 0, 0);
        slot.isSpot.value = 0;
        continue;
      }
      const light = entry.light;
      light.getWorldPosition(slot.position.value);
      slot.color.value.copy(light.color);
      if (entry.isSpot) {
        const spot = light as THREE.SpotLight;
        const targetPosition = spot.target.getWorldPosition(new THREE.Vector3());
        slot.direction.value.copy(targetPosition.sub(slot.position.value)).normalize();
        const outer = Math.cos(spot.angle);
        const inner = Math.cos(spot.angle * (1 - spot.penumbra));
        slot.parameters.value.set(entry.intensity, entry.distance, inner, outer);
        slot.isSpot.value = 1;
      } else {
        slot.direction.value.set(0, -1, 0);
        slot.parameters.value.set(entry.intensity, entry.distance, 1, -1);
        slot.isSpot.value = 0;
      }
    }
  }


  private updatePreviousFoliagePositions(timeSeconds: number): void {
    for (const record of this.records.values()) {
      for (const motion of record.windMotion) {
        writePreviousFoliagePositions(
          motion.basePositions,
          3,
          timeSeconds,
          motion.wind,
          motion.previousPositions,
        );
        motion.geometry.getAttribute('positionPrevious').needsUpdate = true;
      }
    }
  }

  private releaseRenderableRecord(record: RenderableRecord): void {
    record.visualRoot.clear();
    for (const material of record.materials.values()) material.dispose();
    for (const geometry of record.ownedGeometries) geometry.dispose();
    record.materials.clear();
    record.ownedGeometries.clear();
    for (const batch of record.indirectVegetation) batch.dispose();
    record.indirectVegetation.length = 0;
    record.windMotion.length = 0;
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
      }
      this.reflectionProbes.set(entity.id, { probe, owner });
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
        const relative = positionWorld.sub(center);
        const normalizedDistance = relative.abs().div(extents);
        const edgeDistance = max(normalizedDistance.x, max(normalizedDistance.y, normalizedDistance.z));
        weight = float(1).sub(edgeDistance).clamp(0, 1).pow(2);

        const safeDirection = direction.add(vec3(0.00001));
        const boxMin = center.sub(extents);
        const boxMax = center.add(extents);
        const distanceA = boxMax.sub(positionWorld).div(safeDirection);
        const distanceB = boxMin.sub(positionWorld).div(safeDirection);
        const exitDistance = min(max(distanceA, distanceB).x,
          min(max(distanceA, distanceB).y, max(distanceA, distanceB).z)).max(0);
        const intersection = positionWorld.add(direction.mul(exitDistance));
        sampleDirection = intersection.sub(center).normalize();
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
      this.unsupported.set(source.uuid, 'This foliage uses custom GLSL features that are not yet represented by the native TSL material.');
      return this.getBackendMaterial(source, cache);
    }

    const material = new MeshStandardNodeMaterial();
    material.copy(source);
    material.side = THREE.DoubleSide;
    const wind = metadata.wind;
    if (wind) {
      const p = positionLocal;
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
      material.positionNode = displacement;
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

    const foliage = metadata.foliage;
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
      let localScattering: any = vec3(0);
      for (const light of this.fogLocalLights) {
        const toLight = light.position.sub(positionWorld);
        const distanceSquared = toLight.dot(toLight).max(1);
        const distance = distanceSquared.sqrt();
        const lightDirection = toLight.div(distance);
        const rangeFalloff = float(1).sub(distance.div(light.parameters.y.max(1))).clamp(0, 1);
        const hasRange = step(float(0.0001), light.parameters.y);
        const rangeAttenuation = mix(float(1), rangeFalloff.mul(rangeFalloff), hasRange);
        const coneCosine = light.direction.dot(lightDirection.negate());
        const coneAttenuation = coneCosine.sub(light.parameters.w)
          .div(light.parameters.z.sub(light.parameters.w).max(float(0.0001)))
          .clamp(0, 1);
        const spotAttenuation = mix(float(1), coneAttenuation.mul(coneAttenuation), light.isSpot);
        const localBackLighting = normalWorld.negate().normalize().dot(lightDirection).max(0);
        const localWrapped = localBackLighting.add(foliage.transmissionWrap)
          .div(1 + foliage.transmissionWrap).clamp(0, 1);
        const localLobe = localBackLighting.pow(foliage.scatteringPower).add(localWrapped.mul(0.25));
        const localIntensity = light.parameters.x.mul(rangeAttenuation)
          .mul(float(1).div(distanceSquared)).mul(spotAttenuation);
        localScattering = localScattering.add(light.color.mul(localLobe).mul(localIntensity));
      }
      const sunScattering = vec3(directionalLobe.add(wrapped.mul(0.25)));
      const attenuation = sunScattering.add(localScattering)
        .mul(foliage.transmissionStrength)
        .mul(absorption);
      material.userData.aetherFoliageEmissiveNode = transmission.mul(attenuation);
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
    material.userData.aetherBaseEmissionNode = emission;
    if (material.userData.aetherFoliageEmissiveNode) {
      material.userData.aetherBaseEmissionNode = add(
        emission,
        material.userData.aetherFoliageEmissiveNode,
      );
    }
    this.attachProbeVolumeLighting(material);
    this.attachLocalReflectionEnvironment(material);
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
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    if (showAsBackground) this.world.background = hdr;
    this.world.environment = hdr;
    this.environmentTextures.add(hdr);
    this.rebuildLocalReflectionEnvironmentNode();
    this.world.environmentIntensity = this.environmentGIEnabled ? 1 : 0;
    try {
      await this.environmentIrradiance.updateFromTexture(hdr);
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
        if ((object as THREE.Mesh).isMesh) occluders.push(object);
      });
    } finally {
      helper.visible = previousVisible;
    }

    for (let index = 0; index < volume.probeCount; index++) {
      if (volume.hasProbe(index)) continue;
      const position = volume.getProbePosition(index);
      void this.requestLocalGICapture(position, volume.captureRadius, volume.captureResolution)
        .then(probe => {
          if (!probe) return;
          if (this.giProbeVolume !== volume || volume.isDisposed) {
            this.world.remove(probe);
            return;
          }
          this.world.remove(probe);
          this.world.updateMatrixWorld(true);
          volume.setProbe(index, probe, volume.estimateOcclusion(position, occluders));
        })
        .catch(() => {
          // Keep missing probes transparent; the shader blends only valid neighbors.
        });
    }
  }

  setDeferredSSGIEnabled(enabled: boolean): void {
    this.deferredEnabled = enabled;
    this.rebuildOutput();
  }

  /**
   * Invalidates irradiance probes affected by a dynamic scene change.
   * Without bounds, all probes are conservatively invalidated.
   */
  notifyDynamicObjectsMoved(bounds?: THREE.Box3): number {
    this.assertLive();
    const volume = this.giProbeVolume;
    if (!volume || volume.isDisposed) return 0;
    const affectedBounds = bounds?.clone() ?? volume.bounds.clone();
    if (affectedBounds.isEmpty()) return 0;
    const invalidated = bounds
      ? volume.clearProbes(affectedBounds)
      : volume.clearAllProbes();
    if (invalidated > 0) this.setGIProbeVolume(volume, true);
    return invalidated;
  }

  /** Exports a fully captured WebGPU probe volume using the shared portable GI bake format. */
  exportGIBake(): GIBakeAsset {
    this.assertLive();
    if (!this.giProbeVolume) throw new Error('No GI probe volume is active.');
    return createGIBakeAsset(this.giProbeVolume);
  }

  /** Restores validated baked SH/visibility data and refreshes the active TSL bindings. */
  restoreGIBake(asset: GIBakeAsset): void {
    this.assertLive();
    if (!this.giProbeVolume) throw new Error('No GI probe volume is active.');
    applyGIBakeAsset(this.giProbeVolume, asset);
    this.probeVolumeLightingNode = this.buildGIProbeIrradianceNode(this.giProbeVolume);
    for (const record of this.records.values()) {
      for (const material of record.materials.values()) this.attachProbeVolumeLighting(material);
    }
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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transformControls.detach();
    this.transformControls.dispose();
    this.controls.dispose();
    this.pipeline.dispose();
    this.giCaptureScheduler.dispose();
    this.environmentIrradiance.dispose();
    for (const { probe } of this.reflectionProbes.values()) probe.dispose();
    this.reflectionProbes.clear();
    for (const target of this.reflectionProbePMREMs.values()) target.dispose();
    this.reflectionProbePMREMs.clear();
    this.dirtyReflectionProbeIds.clear();
    this.pmrem.dispose();
    this.volumeMesh.geometry.dispose();
    this.volumeMaterial.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.atmosphereScatteringLut.dispose();
    this.cloudShadowField.dispose();
    this.giPass.dispose();
    this.secondBouncePass.dispose();
    this.gtaoPass.dispose();
    this.ssrPass.dispose();
    this.csm.dispose();
    for (const record of this.records.values()) this.releaseRenderableRecord(record);
    this.records.clear();
    this.objects.clear();
    for (const texture of this.environmentTextures) texture.dispose();
    this.environmentTextures.clear();
    this.rendererDisposePromise = Promise.resolve(this.renderer.dispose()).then(() => undefined);
    this.world.clear();
  }

  async disposeAsync(): Promise<void> {
    this.dispose();
    await this.rendererDisposePromise;
  }

  private assertLive(): void {
    if (this.disposed) throw new Error('WebGPUEngineRenderer has been disposed.');
    if (this.deviceLossMessage) throw new Error('WebGPU device was lost: ' + this.deviceLossMessage);
  }
}
