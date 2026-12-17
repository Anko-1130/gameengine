import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SSRPass } from 'three/addons/postprocessing/SSRPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { Scene } from '../core/Scene';
import { Entity } from '../core/Entity';
import { Transform } from '../components/Transform';
import { MeshComponent, Object3DComponent, InstancedMeshComponent, LODComponent } from '../components/RenderComponents';
import { applyVegetationDensityScale } from '../components/VegetationScatter';
import { AdaptiveResolutionController } from './AdaptiveResolutionController';
import { ReflectionProbeComponent } from '../components/ReflectionProbeComponent';
import { detectWebGL2Capabilities, type RenderCapabilities } from './RenderCapabilities';
import { CascadedShadowSystem } from './CascadedShadowSystem';
import { TerrainComponent } from '../components/TerrainComponent';
import { RenderGraph } from './RenderGraph';
import { FrameProfiler, type ProfilerSnapshot } from './FrameProfiler';
import { DeferredGBuffer } from './DeferredGBuffer';
import { EnvironmentIrradiance } from './EnvironmentIrradiance';
import { AtmosphericSky } from './AtmosphericSky';
import { DeferredLightingPass } from './DeferredLightingPass';
import { DeferredSSRPass } from './DeferredSSRPass';
import { DeferredSSGIPass } from './DeferredSSGIPass';
import { MotionVectorPass } from './MotionVectorPass';
import { VolumetricFogPass, type VolumetricFogSettings } from './VolumetricFogPass';
import { GICaptureScheduler } from './GICaptureScheduler';
import { GIProbeVolume } from './GIProbeVolume';
import { applyGIBakeAsset, createGIBakeAsset, type GIBakeAsset } from './GIBakeAsset';
import { RadianceBudgetGovernor, type RadianceBudgetPlan } from './RadianceBudgetGovernor';
import { DynamicSceneChangeTracker } from './DynamicSceneChangeTracker';

export type RenderQuality = 'mobile' | 'balanced' | 'high';
export type TransformMode = 'translate' | 'rotate' | 'scale';
export interface RenderProfile {
  exposure: number;
  toneMapping: THREE.ToneMapping;
  shadows: boolean;
  shadowMapSize: number;
  pixelRatioCap: number;
  bloomStrength: number;
  background: THREE.ColorRepresentation;
}

export const SEMI_REAL_PROFILE: RenderProfile = {
  exposure: 1.08,
  toneMapping: THREE.ACESFilmicToneMapping,
  shadows: true,
  shadowMapSize: 2048,
  pixelRatioCap: 2,
  bloomStrength: 0.12,
  background: '#aeb9c5',
};

export const RENDER_PROFILES: Record<RenderQuality, RenderProfile> = {
  mobile: { ...SEMI_REAL_PROFILE, shadowMapSize: 1024, pixelRatioCap: 1.25, bloomStrength: 0.06 },
  balanced: { ...SEMI_REAL_PROFILE, shadowMapSize: 2048, pixelRatioCap: 1.75, bloomStrength: 0.1 },
  high: { ...SEMI_REAL_PROFILE, shadowMapSize: 4096, pixelRatioCap: 2, bloomStrength: 0.16 },
};

/** Returns a defensive copy and rejects invalid values crossing JS/API boundaries. */
export function getRenderProfile(quality: RenderQuality): RenderProfile {
  if (!Object.prototype.hasOwnProperty.call(RENDER_PROFILES, quality)) {
    throw new RangeError('Unknown render quality profile: ' + String(quality));
  }
  return { ...RENDER_PROFILES[quality] };
}

export class EngineRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly world = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 1, 0.05, 3000);
  readonly controls: OrbitControls;
  readonly transformControls: TransformControls;
  readonly capabilities: RenderCapabilities;
  private readonly reflectionProbes = new Map<number, { probe: ReflectionProbeComponent; owner: THREE.Object3D }>();
  private readonly reflectionProbePMREMs = new Map<number, THREE.WebGLCubeRenderTarget>();
  private readonly dirtyReflectionProbeIds = new Set<number>();
  private readonly cascadedShadows: CascadedShadowSystem;
  private readonly atmosphereSky: AtmosphericSky;
  private readonly atmosphereCaptureScene: THREE.Scene;
  private readonly atmosphereCaptureGeometry: THREE.SphereGeometry;
  private readonly hemisphereLight: THREE.HemisphereLight;
  private readonly atmosphereSunPosition = new THREE.Vector3();
  private readonly atmosphereTargetPosition = new THREE.Vector3();
  private readonly atmosphereSunDirection = new THREE.Vector3();
  private lastAtmosphereCaptureTime = 0;
  private atmosphereCapturePending = false;
  private readonly objects = new Map<number, THREE.Group>();
  private readonly dynamicSceneChanges = new DynamicSceneChangeTracker();
  private readonly visualRoots = new Map<number, THREE.Group>();
  private readonly visualSources = new Map<number, MeshComponent | Object3DComponent | InstancedMeshComponent | LODComponent | TerrainComponent | undefined>();
  private selectedId: number | null = null;
  private selectedTransform: Transform | undefined;
  private readonly pmrem: THREE.PMREMGenerator;
  private environmentTarget: THREE.WebGLRenderTarget | null = null;
  private environmentBackgroundTexture: THREE.Texture | null = null;
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly ssrPass: SSRPass;
  private readonly gtaoPass: GTAOPass;
  private readonly deferredGBuffer: DeferredGBuffer;
  private readonly deferredLightingPass: DeferredLightingPass;
  private readonly deferredSSRPass: DeferredSSRPass;
  private readonly deferredSSGIPass: DeferredSSGIPass;
  private readonly motionVectorPass: MotionVectorPass;
  private readonly volumetricFogPass: VolumetricFogPass;
  private volumetricFogEnabled = false;
  private readonly environmentIrradiance: EnvironmentIrradiance;
  private readonly giCaptureScheduler = new GICaptureScheduler();
  private giProbeVolume: GIProbeVolume | null = null;
  private readonly outputPass: OutputPass;
  private ssrEnabled = true;
  private deferredLightingEnabled = false;
  private deferredSSGIEnabled = true;
  private readonly renderGraph: RenderGraph;
  private disposed = false;
  private readonly frameProfiler = new FrameProfiler(600);
  private frameIndex = 0;
  private readonly renderGraphResources = new Map<string, unknown>();
  private readonly renderGraphUserData = new Map<string, unknown>();
  private readonly bloomPass: UnrealBloomPass;
  private profile: RenderProfile;
  private renderScale = 1;
  private adaptiveResolutionEnabled = false;
  private adaptiveController = new AdaptiveResolutionController();
  private readonly radianceBudgetGovernor = new RadianceBudgetGovernor();
  private radianceBudgetEnabled = true;
  private currentRadianceBudget: RadianceBudgetPlan = this.radianceBudgetGovernor.currentPlan;
  private lastCpuFrameMs = 0;
  private latestGpuFrameMs: number | undefined;
  private lastBudgetCameraPosition = new THREE.Vector3();
  private lastBudgetCameraQuaternion = new THREE.Quaternion();
  private budgetCameraInitialized = false;
  private dynamicChangePulse = 0;
  private lastAppliedVegetationScale = 1;
  private activeQuality: RenderQuality = 'high';
  private radianceBudgetContext = {
    vegetationCoverage: 0.35,
    lightingComplexity: 0.35,
    volumetricCoverage: 0.25,
    disocclusion: 0,
  };

  constructor(private readonly canvas: HTMLCanvasElement, profile = RENDER_PROFILES.high) {
    this.profile = { ...profile };
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.capabilities = detectWebGL2Capabilities(this.renderer.getContext() as WebGL2RenderingContext);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = profile.toneMapping;
    this.renderer.toneMappingExposure = profile.exposure;
    this.renderer.shadowMap.enabled = profile.shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.world.background = null;
    this.world.fog = new THREE.FogExp2('#aeb9c5', 0.006);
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

    this.hemisphereLight = new THREE.HemisphereLight(0xe7efff, 0x55483b, 1.35);
    this.world.add(this.hemisphereLight);
    this.world.add(new THREE.AmbientLight(0xffffff, 0.16));
    this.cascadedShadows = new CascadedShadowSystem(this.camera, this.world, {
      cascades: 3,
      shadowMapSize: profile.shadowMapSize,
      maxDistance: 180,
      lightDirection: new THREE.Vector3(-8, -14, -7),
      lightColor: '#ffe2c2',
      lightIntensity: 1,
      fade: true,
    });

    this.atmosphereSky = new AtmosphericSky();
    this.world.add(this.atmosphereSky.mesh);
    this.updateAtmosphere();
    // Capture a compact sky dome from inside the atmosphere. The 50-unit
    // capture sphere stays inside the irradiance CubeCamera far plane while
    // sharing the exact same scattering material and sun direction as the view.
    this.atmosphereCaptureScene = new THREE.Scene();
    this.atmosphereCaptureGeometry = new THREE.SphereGeometry(50, 48, 24);
    this.atmosphereCaptureScene.add(new THREE.Mesh(
      this.atmosphereCaptureGeometry, this.atmosphereSky.mesh.material,
    ));

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem.compileEquirectangularShader();
    this.environmentTarget = this.pmrem.fromScene(this.atmosphereCaptureScene, 0.04);
    this.world.environment = this.environmentTarget.texture;
    this.environmentIrradiance = new EnvironmentIrradiance(
      this.renderer,
      this.world,
      this.capabilities.supportsFloatColorBuffer,
    );
    void this.environmentIrradiance.updateFromScene(this.atmosphereCaptureScene)
      .catch(() => false);

    this.deferredGBuffer = new DeferredGBuffer(this.capabilities, 1, 1);
    this.deferredLightingPass = new DeferredLightingPass(this.deferredGBuffer, this.world, this.camera);
    this.deferredLightingPass.enabled = false;
    this.deferredSSRPass = new DeferredSSRPass(this.deferredGBuffer, this.camera);
    this.deferredSSRPass.enabled = false;
    this.motionVectorPass = new MotionVectorPass(this.world, this.camera, this.deferredGBuffer);
    this.deferredSSGIPass = new DeferredSSGIPass(this.deferredGBuffer, this.camera);
    this.deferredSSGIPass.enabled = false;
    this.volumetricFogPass = new VolumetricFogPass(this.deferredGBuffer, this.camera, {}, this.world);
    this.volumetricFogPass.enabled = false;
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.world, this.camera);
    this.ssrPass = new SSRPass({
      renderer: this.renderer,
      scene: this.world,
      camera: this.camera,
      width: Math.max(1, canvas.clientWidth),
      height: Math.max(1, canvas.clientHeight),
      selects: null,
      groundReflector: null,
    });
    this.ssrPass.resolutionScale = 0.55;
    this.ssrPass.opacity = 0.55;
    this.ssrPass.maxDistance = 36;
    this.ssrPass.thickness = 0.08;
    this.gtaoPass = new GTAOPass(this.world, this.camera, 1, 1);
    this.gtaoPass.blendIntensity = 0.72;
    this.gtaoPass.updateGtaoMaterial({ samples: 8, radius: 0.5, distanceExponent: 1.35 });
    this.renderPass.enabled = false;
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.ssrPass);
    this.composer.addPass(this.deferredLightingPass);
    this.composer.addPass(this.motionVectorPass);
    this.composer.addPass(this.deferredSSGIPass);
    this.composer.addPass(this.deferredSSRPass);
    this.composer.addPass(this.gtaoPass);
    this.composer.addPass(this.volumetricFogPass);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), profile.bloomStrength, 0.45, 0.88);
    this.bloomPass.threshold = 0.88;
    this.bloomPass.radius = 0.45;
    this.composer.addPass(this.bloomPass);
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    this.renderGraph = new RenderGraph(['scene', 'camera', 'renderer', 'backbuffer']);
    this.renderGraph.addPass({
      id: 'cascaded-shadows',
      reads: ['scene', 'camera'],
      writes: ['shadow-state'],
      execute: () => {
        this.cascadedShadows.update();
        this.updateAtmosphere();
      },
    });
    this.renderGraph.addPass({
      id: 'deferred-gbuffer',
      reads: ['scene', 'camera', 'renderer', 'shadow-state'],
      writes: ['gbuffer-state'],
      after: ['cascaded-shadows'],
      execute: context => {
        if (this.deferredLightingEnabled && this.deferredGBuffer.capture(this.renderer, this.world, this.camera)) {
          context.resources.set('gbuffer', this.deferredGBuffer);
        } else {
          context.resources.delete('gbuffer');
        }
      },
    });
    this.renderGraph.addPass({
      id: 'gi-capture-budget',
      reads: ['scene', 'renderer'],
      writes: ['gi-capture-state'],
      execute: () => {
        const budget = this.currentRadianceBudget.giCaptureBudget;
        if (budget > 0) void this.giCaptureScheduler.processFrame(budget);
      },
    });
    this.renderGraph.addPass({
      id: 'reflection-probes',
      reads: ['scene', 'renderer', 'shadow-state'],
      writes: ['reflection-state'],
      after: ['cascaded-shadows'],
      execute: context => {
        for (const [id, { probe, owner }] of this.reflectionProbes) {
          if (probe.update(this.renderer, this.world, context.deltaSeconds, owner)) {
            this.dirtyReflectionProbeIds.add(id);
          }
          const filtered = this.reflectionProbePMREMs.get(id);
          owner.userData.aetherReflectionProbe = filtered ? {
            texture: filtered.texture,
            position: probe.position,
            influenceRadius: probe.influenceRadius,
            boxHalfExtents: probe.boxHalfExtents,
            maxLod: Math.max(0, filtered.texture.mipmaps.length - 1),
            isDisposed: probe.isDisposed,
          } : undefined;
        }

        // GGX prefiltering is expensive. Process at most one changed local probe
        // per frame and keep the previous valid PMREM until its replacement exists.
        const nextDirtyId = this.currentRadianceBudget.reflectionUpdateBudget > 0
          ? this.dirtyReflectionProbeIds.values().next().value as number | undefined
          : undefined;
        if (nextDirtyId !== undefined) {
          const entry = this.reflectionProbes.get(nextDirtyId);
          if (entry && !entry.probe.isDisposed) {
            const nextPMREM = this.pmrem.fromCubemap(entry.probe.texture) as THREE.WebGLCubeRenderTarget;
            this.reflectionProbePMREMs.get(nextDirtyId)?.dispose();
            this.reflectionProbePMREMs.set(nextDirtyId, nextPMREM);
            entry.owner.userData.aetherReflectionProbe = {
              texture: nextPMREM.texture,
              position: entry.probe.position,
              influenceRadius: entry.probe.influenceRadius,
              boxHalfExtents: entry.probe.boxHalfExtents,
              maxLod: Math.max(0, nextPMREM.texture.mipmaps.length - 1),
              isDisposed: entry.probe.isDisposed,
            };
          }
          this.dirtyReflectionProbeIds.delete(nextDirtyId);
        }
      },
    });
    this.renderGraph.addPass({
      id: 'post-processing',
      reads: ['scene', 'camera', 'shadow-state', 'reflection-state', 'gbuffer-state'],
      writes: ['backbuffer'],
      after: ['reflection-probes'],
      execute: () => {
        this.deferredLightingPass.setCloudShadowMap(
          this.atmosphereSky.cloudShadowTexture,
          this.atmosphereSky.cloudShadowWorldScale,
          0.68,
        );
        this.motionVectorPass.enabled = this.deferredLightingEnabled &&
          this.deferredSSGIEnabled && this.deferredGBuffer.supported;
        this.deferredSSGIPass.setMotionVectorTexture(
          this.motionVectorPass.enabled ? this.motionVectorPass.texture : null,
        );
        this.composer.render();
      },
    });
    this.resize();
  }

  private updateAtmosphere(): void {
    const sun = this.cascadedShadows.csm.lights[0];
    if (sun) {
      sun.updateMatrixWorld(true);
      sun.target.updateMatrixWorld(true);
      sun.getWorldPosition(this.atmosphereSunPosition);
      sun.target.getWorldPosition(this.atmosphereTargetPosition);
      this.atmosphereSunDirection.copy(this.atmosphereSunPosition)
        .sub(this.atmosphereTargetPosition).normalize();
    } else {
      this.atmosphereSunDirection.set(0.3, 0.82, 0.48).normalize();
    }
    const lighting = this.atmosphereSky.update(this.camera.position, this.atmosphereSunDirection);
    this.hemisphereLight.color.copy(lighting.skyColor);
    this.hemisphereLight.groundColor.copy(lighting.groundColor);
    this.hemisphereLight.intensity = lighting.hemisphereIntensity;
    if (sun && this.volumetricFogPass) {
      this.volumetricFogPass.setAtmosphereLighting(
        lighting.skyColor, sun.color, this.atmosphereSunDirection,
      );
    }
    const fog = this.world.fog;
    if (fog instanceof THREE.FogExp2) {
      fog.color.copy(lighting.skyColor).lerp(lighting.groundColor, 0.28);
      fog.density = THREE.MathUtils.lerp(0.0018, 0.006, lighting.daylight);
    }

    // Keep specular and diffuse IBL coherent with slowly advecting clouds and
    // changing solar elevation without rebuilding expensive environment maps
    // every frame. Captures are throttled and never overlap.
    const now = performance.now();
    if (this.environmentIrradiance && !this.atmosphereCapturePending &&
        now - this.lastAtmosphereCaptureTime >= 5000) {
      this.atmosphereCapturePending = true;
      this.lastAtmosphereCaptureTime = now;
      try {
        const nextEnvironment = this.pmrem.fromScene(this.atmosphereCaptureScene, 0.04);
        const previousEnvironment = this.environmentTarget;
        this.environmentTarget = nextEnvironment;
        this.world.environment = nextEnvironment.texture;
        previousEnvironment?.dispose();
        void this.environmentIrradiance.updateFromScene(this.atmosphereCaptureScene)
          .catch(() => false)
          .finally(() => { this.atmosphereCapturePending = false; });
      } catch {
        this.atmosphereCapturePending = false;
      }
    }
  }

  resize(): void {
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    const ratio = Math.min(window.devicePixelRatio || 1, this.profile.pixelRatioCap) * this.renderScale;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.deferredGBuffer.resize(width * ratio, height * ratio);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  setQuality(quality: RenderQuality): void {
    this.activeQuality = quality;
    this.profile = getRenderProfile(quality);
    this.renderer.toneMappingExposure = this.profile.exposure;
    this.renderer.shadowMap.enabled = this.profile.shadows;
    this.cascadedShadows.setEnabled(this.profile.shadows);
    this.cascadedShadows.setShadowQuality({
      mapSize: this.profile.shadowMapSize,
      bias: quality === 'high' ? -0.00008 : quality === 'balanced' ? -0.00012 : -0.0002,
      normalBias: quality === 'high' ? 0.012 : quality === 'balanced' ? 0.018 : 0.03,
      filterRadius: quality === 'high' ? 3.5 : quality === 'balanced' ? 2 : 1,
      stabilize: true,
    });
    this.bloomPass.strength = this.profile.bloomStrength;
    this.ssrPass.resolutionScale = quality === 'high' ? 0.8 : quality === 'balanced' ? 0.55 : 0.32;
    this.deferredSSRPass.setQuality(quality);
    this.deferredSSGIPass.setQuality(quality);
    this.volumetricFogPass.setQuality(quality);
    this.gtaoPass.updateGtaoMaterial({
      samples: quality === 'high' ? 16 : quality === 'balanced' ? 8 : 4,
      radius: quality === 'high' ? 0.65 : quality === 'balanced' ? 0.5 : 0.35,
      distanceExponent: 1.35,
    });
    this.resize();
  }

  setRenderScale(scale: number): void {
    if (!Number.isFinite(scale)) throw new RangeError('Render scale must be finite.');
    const next = THREE.MathUtils.clamp(scale, 0.65, 1);
    if (Math.abs(next - this.renderScale) < 0.001) return;
    this.renderScale = next;
    this.resize();
  }

  get currentRenderScale(): number { return this.renderScale; }

  setAdaptiveResolution(enabled: boolean, targetFps = 60): void {
    this.adaptiveResolutionEnabled = enabled;
    this.adaptiveController = new AdaptiveResolutionController({ targetFps });
    if (!enabled) this.setRenderScale(1);
  }

  updateAdaptiveResolution(deltaSeconds: number): number {
    if (!this.adaptiveResolutionEnabled) return this.renderScale;
    const next = this.adaptiveController.update(deltaSeconds, this.renderScale);
    if (Math.abs(next - this.renderScale) >= 0.001) this.setRenderScale(next);
    return this.renderScale;
  }

  get adaptiveMetrics(): { enabled: boolean; renderScale: number; measuredFps: number } {
    return { enabled: this.adaptiveResolutionEnabled, renderScale: this.renderScale, measuredFps: this.adaptiveController.lastMeasuredFps };
  }

  /** Current coordinated quality allocation for vegetation, GI and lighting. */
  get radianceBudgetMetrics(): RadianceBudgetPlan {
    return { ...this.currentRadianceBudget };
  }

  /**
   * Enables or disables the unified frame-budget governor. It is enabled by
   * default; disabling it restores the selected fixed quality profile.
   */
  setRadianceBudgetGovernorEnabled(enabled: boolean): void {
    if (this.radianceBudgetEnabled === enabled) return;
    this.radianceBudgetEnabled = enabled;
    if (!enabled) {
      this.radianceBudgetGovernor.reset();
      this.currentRadianceBudget = this.radianceBudgetGovernor.currentPlan;
      this.setRenderScale(1);
      this.deferredSSGIPass.setQuality(this.activeQuality);
      this.volumetricFogPass.setQuality(this.activeQuality);
      applyVegetationDensityScale(this.world, 1);
      this.lastAppliedVegetationScale = 1;
    }
  }

  /** Supplies an asynchronous GPU timer-query sample when the host has one. */
  reportGpuFrameTimeMs(frameTimeMs: number | null): void {
    if (frameTimeMs === null) {
      this.latestGpuFrameMs = undefined;
      return;
    }
    if (!Number.isFinite(frameTimeMs) || frameTimeMs < 0) {
      throw new RangeError('GPU frame time must be finite and non-negative.');
    }
    this.latestGpuFrameMs = frameTimeMs;
  }

  /** Optional scene-analysis hints improve visual-importance allocation. */
  setRadianceBudgetContext(context: Partial<{
    vegetationCoverage: number;
    lightingComplexity: number;
    volumetricCoverage: number;
    disocclusion: number;
  }>): void {
    for (const [key, value] of Object.entries(context)) {
      if (value === undefined) continue;
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        throw new RangeError(`Radiance budget context ${key} must be in [0, 1].`);
      }
    }
    this.radianceBudgetContext = { ...this.radianceBudgetContext, ...context };
  }

  private updateRadianceBudget(deltaSeconds: number): void {
    const position = this.camera.position;
    const quaternion = this.camera.quaternion;
    let cameraMotion = 0;
    if (this.budgetCameraInitialized) {
      const translation = position.distanceTo(this.lastBudgetCameraPosition);
      const rotation = 2 * Math.acos(THREE.MathUtils.clamp(
        Math.abs(quaternion.dot(this.lastBudgetCameraQuaternion)), 0, 1,
      ));
      cameraMotion = THREE.MathUtils.clamp(translation * 0.3 + rotation * 0.9, 0, 1);
    } else {
      this.budgetCameraInitialized = true;
    }
    this.lastBudgetCameraPosition.copy(position);
    this.lastBudgetCameraQuaternion.copy(quaternion);

    const intervalMs = deltaSeconds > 0 ? deltaSeconds * 1000 : undefined;
    const measuredCpuMs = this.lastCpuFrameMs || intervalMs || 1000 / 60;
    this.currentRadianceBudget = this.radianceBudgetGovernor.update(
      Math.max(deltaSeconds, 1 / 240),
      {
        frameIntervalMs: intervalMs,
        cpuFrameMs: measuredCpuMs,
        gpuFrameMs: this.latestGpuFrameMs,
        cameraMotion,
        sceneChange: this.dynamicChangePulse,
        disocclusion: Math.max(this.radianceBudgetContext.disocclusion, this.dynamicChangePulse),
        giHistoryConfidence: this.deferredSSGIPass.hasValidHistory
          ? (this.dynamicChangePulse > 0 ? 0.35 : 0.9)
          : 0.55,
        vegetationCoverage: this.radianceBudgetContext.vegetationCoverage,
        lightingComplexity: this.radianceBudgetContext.lightingComplexity,
        volumetricCoverage: this.radianceBudgetContext.volumetricCoverage,
      },
    );

    if (Math.abs(this.currentRadianceBudget.renderScale - this.renderScale) >= 0.049) {
      this.setRenderScale(this.currentRadianceBudget.renderScale);
    }
    this.deferredSSGIPass.setBudgetQuality(
      this.currentRadianceBudget.giRayCount,
      this.currentRadianceBudget.giStepCount,
      this.currentRadianceBudget.giHistoryWeight,
    );
    this.volumetricFogPass.setBudgetSamples(this.currentRadianceBudget.volumetricSamples);
    if (Math.abs(this.currentRadianceBudget.vegetationDensityScale - this.lastAppliedVegetationScale) >= 0.049) {
      applyVegetationDensityScale(this.world, this.currentRadianceBudget.vegetationDensityScale);
      this.lastAppliedVegetationScale = this.currentRadianceBudget.vegetationDensityScale;
    }
    this.dynamicChangePulse = Math.max(0, this.dynamicChangePulse - Math.max(deltaSeconds, 1 / 60) * 1.75);
  }

  setBloomEnabled(enabled: boolean): void {
    this.bloomPass.enabled = enabled;
  }

  setSSREnabled(enabled: boolean): void {
    this.ssrEnabled = enabled;
    this.updateRenderPath();
  }

  /**
   * Call after geometry changes that bypass the tracked rigid, skinned, or
   * vegetation-wind motion paths. This conservatively invalidates temporal GI
   * history for custom deformation without a registered previous-frame state.
   */
  notifyDynamicObjectsMoved(bounds?: THREE.Box3): number {
    this.deferredSSGIPass.invalidateHistory();
    this.dynamicChangePulse = 1;
    const affectedBounds = bounds && !bounds.isEmpty() ? bounds : undefined;
    for (const entry of this.reflectionProbes.values()) {
      const extents = entry.probe.boxHalfExtents ??
        new THREE.Vector3(entry.probe.influenceRadius, entry.probe.influenceRadius, entry.probe.influenceRadius);
      const probeBounds = new THREE.Box3().setFromCenterAndSize(
        entry.probe.position,
        extents.clone().multiplyScalar(2),
      );
      if (!affectedBounds || probeBounds.intersectsBox(affectedBounds)) entry.probe.markDirty();
    }
    const volume = this.giProbeVolume;
    if (!volume || volume.isDisposed) return 0;
    const invalidated = affectedBounds
      ? volume.clearProbes(affectedBounds)
      : volume.clearAllProbes();
    if (invalidated > 0) this.setGIProbeVolume(volume, true);
    return invalidated;
  }

  setGTAOEnabled(enabled: boolean): void {
    this.gtaoPass.enabled = enabled;
  }

  /** Enables depth-aware volumetric fog when the deferred depth buffer is active. */
  setVolumetricFogEnabled(enabled: boolean): boolean {
    if (enabled && (!this.deferredGBuffer.supported || !this.deferredLightingEnabled)) return false;
    this.volumetricFogEnabled = enabled;
    this.volumetricFogPass.enabled = enabled;
    return true;
  }

  setVolumetricFogSettings(settings: Partial<VolumetricFogSettings>): void {
    this.volumetricFogPass.setSettings(settings);
  }

  setDeferredSSGIEnabled(enabled: boolean): void {
    if (this.deferredSSGIEnabled !== enabled) this.deferredSSGIPass.invalidateHistory();
    this.deferredSSGIEnabled = enabled;
    this.deferredSSGIPass.enabled = this.deferredLightingEnabled && enabled;
  }

  setEnvironmentGIEnabled(enabled: boolean): void {
    this.environmentIrradiance.setEnabled(enabled);
  }

  setDeferredGBufferEnabled(enabled: boolean): boolean {
    if (enabled && !this.deferredGBuffer.supported) return false;
    if (this.deferredLightingEnabled !== enabled) this.deferredSSGIPass.invalidateHistory();
    this.deferredLightingEnabled = enabled;
    this.deferredLightingPass.enabled = enabled;
    this.updateRenderPath();
    return true;
  }

  private updateRenderPath(): void {
    this.ssrPass.enabled = !this.deferredLightingEnabled && this.ssrEnabled;
    this.renderPass.enabled = !this.deferredLightingEnabled && !this.ssrEnabled;
    this.deferredLightingPass.enabled = this.deferredLightingEnabled;
    this.deferredSSGIPass.enabled = this.deferredLightingEnabled && this.deferredSSGIEnabled;
    this.deferredSSRPass.enabled = this.deferredLightingEnabled && this.ssrEnabled;
    this.volumetricFogPass.enabled = this.deferredLightingEnabled && this.volumetricFogEnabled;
  }

  async captureDynamicGI(): Promise<boolean> {
    const helper = this.transformControls.getHelper();
    const wasVisible = helper.visible;
    helper.visible = false;
    try {
      return await this.environmentIrradiance.updateFromScene(this.world);
    } finally {
      helper.visible = wasVisible;
    }
  }

  requestLocalGICapture(
    position: THREE.Vector3,
    radius: number,
    resolution = 32,
  ): Promise<THREE.LightProbe | null> {
    const capturePosition = position.clone();
    return this.giCaptureScheduler.enqueue(() =>
      this.captureLocalGI(capturePosition, radius, resolution),
    );
  }

  /**
   * Activates an automatically populated GI probe grid. Captures are queued
   * through the existing one-capture-per-frame scheduler; completed probes
   * update the volume texture without stalling the render loop.
   */
  setGIProbeVolume(volume: GIProbeVolume | null, captureMissing = true): void {
    this.giProbeVolume = volume;
    this.deferredLightingPass.setGIProbeVolume(volume);
    if (!volume || !captureMissing || volume.isDisposed) return;

    const transformHelper = this.transformControls.getHelper();
    const helperWasVisible = transformHelper.visible;
    const occluders: THREE.Object3D[] = [];
    try {
      transformHelper.visible = false;
      this.world.updateMatrixWorld(true);
      this.world.traverseVisible(object => {
        if ((object as THREE.Mesh).isMesh) occluders.push(object);
      });
    } finally {
      transformHelper.visible = helperWasVisible;
    }

    for (let index = 0; index < volume.probeCount; index++) {
      if (volume.hasProbe(index)) continue;
      const position = volume.getProbePosition(index);
      const captureRevision = volume.getProbeRevision(index);
      void this.requestLocalGICapture(position, volume.captureRadius, volume.captureResolution)
        .then(probe => {
          if (!probe) return;
          // A capture may finish after its volume was replaced or disposed.
          // Do not leave that now-unowned probe in the scene as a local probe.
          if (this.giProbeVolume !== volume || volume.isDisposed) {
            this.world.remove(probe);
            return;
          }
          // A scene change during capture invalidates this result. A fresh capture
          // was queued by the invalidation path, so never overwrite its revision.
          if (volume.getProbeRevision(index) !== captureRevision) {
            this.world.remove(probe);
            return;
          }
          // Volume-owned probes are sampled from the 3D grid; keeping them in
          // the scene as well would make deferred lighting accumulate them twice.
          this.world.remove(probe);
          this.world.updateMatrixWorld(true);
          const occlusion = volume.estimateOcclusion(position, occluders);
          volume.setProbe(index, probe, occlusion);
        })
        .catch(() => {
          // Keep the cell invalid; the volume blends available probes with global SH.
        });
    }
  }

  /** Exports the currently active, fully captured probe volume as a portable bake asset. */
  exportGIBake(): GIBakeAsset {
    if (!this.giProbeVolume) throw new Error('No GI probe volume is active.');
    return createGIBakeAsset(this.giProbeVolume);
  }

  /** Restores a validated bake into the active volume and refreshes deferred lighting bindings. */
  restoreGIBake(asset: GIBakeAsset): void {
    if (!this.giProbeVolume) throw new Error('No GI probe volume is active.');
    applyGIBakeAsset(this.giProbeVolume, asset);
    this.deferredLightingPass.setGIProbeVolume(this.giProbeVolume);
  }

  get pendingGICaptures(): number {
    return this.giCaptureScheduler.pendingCount;
  }

  async captureLocalGI(
    position: THREE.Vector3,
    radius: number,
    resolution = 32,
  ): Promise<THREE.LightProbe | null> {
    const helper = this.transformControls.getHelper();
    const wasVisible = helper.visible;
    helper.visible = false;
    try {
      return await this.environmentIrradiance.captureLocalProbe(position, radius, resolution, this.world);
    } finally {
      helper.visible = wasVisible;
    }
  }

  get deferredGBufferMetrics(): { supported: boolean; width: number; height: number; attachments: number } {
    return {
      supported: this.deferredGBuffer.supported,
      width: this.deferredGBuffer.width,
      height: this.deferredGBuffer.height,
      attachments: this.deferredGBuffer.textures.length,
    };
  }

  setTransformMode(mode: TransformMode): void {
    this.transformControls.setMode(mode);
  }

  selectEntity(entity: Entity | undefined): void {
    this.selectedId = entity?.id ?? null;
    this.selectedTransform = entity?.get(Transform);
    const object = entity ? this.objects.get(entity.id) : undefined;
    if (object) this.transformControls.attach(object);
    else this.transformControls.detach();
  }

  private commitTransform(): void {
    const object = this.transformControls.object;
    if (!object || !this.selectedTransform) return;
    this.selectedTransform.position.copy(object.position);
    this.selectedTransform.rotation.copy(object.rotation);
    this.selectedTransform.scale.copy(object.scale);
  }

  async loadEnvironment(url: string, showAsBackground = false): Promise<void> {
    if (this.disposed) throw new Error('EngineRenderer has been disposed.');
    this.atmosphereSky.mesh.visible = !showAsBackground;
    const hdr = await new RGBELoader().loadAsync(url);
    if (this.disposed) {
      hdr.dispose();
      return;
    }
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    let target: THREE.WebGLRenderTarget | null = null;
    try {
      target = this.pmrem.fromEquirectangular(hdr);
      try {
        await this.environmentIrradiance.updateFromTexture(hdr);
      } catch {
        // Keep the last valid diffuse probe if this device cannot read the capture target.
      }
      // An asynchronous HDR load may finish after the renderer has been torn down.
      if (this.disposed) {
        target.dispose();
        hdr.dispose();
        return;
      }

      // PMREM is the roughness-filtered IBL representation. Keep the original
      // HDR source for the visible sky so sharp sun discs, cloud edges and
      // horizon detail are not constrained by the lower-resolution PMREM atlas.
      this.world.environment = target.texture;
      if (showAsBackground) {
        const previousBackground = this.environmentBackgroundTexture;
        this.environmentBackgroundTexture = hdr;
        this.world.background = hdr;
        if (previousBackground && previousBackground !== hdr) previousBackground.dispose();
      } else {
        hdr.dispose();
      }

      this.environmentTarget?.dispose();
      this.environmentTarget = target;
      target = null;
    } catch (error) {
      target?.dispose();
      hdr.dispose();
      throw error;
    }
  }

  sync(scene: Scene): void {
    for (const [id, object] of this.objects) {
      if (!scene.entities.has(id)) {
        this.world.remove(object);
        object.clear();
        this.visualRoots.get(id)?.clear();
        this.objects.delete(id);
        this.visualRoots.delete(id);
        this.visualSources.delete(id);
      }
    }

    for (const entity of scene.entities.values()) this.syncEntity(entity);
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

    this.world.updateMatrixWorld(true);
    const changedBounds = this.dynamicSceneChanges.update(this.objects);
    if (changedBounds) this.notifyDynamicObjectsMoved(changedBounds.isEmpty() ? undefined : changedBounds);

    const liveProbeIds = new Set<number>();
    for (const entity of scene.entities.values()) {
      const probe = entity.get(ReflectionProbeComponent) as ReflectionProbeComponent | undefined;
      const owner = this.objects.get(entity.id);
      if (!probe || !owner) continue;
      liveProbeIds.add(entity.id);
      const previous = this.reflectionProbes.get(entity.id);
      if (previous && previous.probe !== probe) {
        previous.probe.dispose();
        this.reflectionProbePMREMs.get(entity.id)?.dispose();
        this.reflectionProbePMREMs.delete(entity.id);
        this.dirtyReflectionProbeIds.delete(entity.id);
      }
      probe.setBackend('webgl');
      this.reflectionProbes.set(entity.id, { probe, owner });
      owner.updateWorldMatrix(true, false);
      probe.setPosition(owner.getWorldPosition(new THREE.Vector3()));
    }
    for (const [id, entry] of this.reflectionProbes) {
      if (!liveProbeIds.has(id)) {
        entry.probe.dispose();
        this.reflectionProbePMREMs.get(id)?.dispose();
        this.reflectionProbePMREMs.delete(id);
        this.dirtyReflectionProbeIds.delete(id);
        delete entry.owner.userData.aetherReflectionProbe;
        this.reflectionProbes.delete(id);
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
  }

  private syncEntity(entity: Entity): void {
    let object = this.objects.get(entity.id);
    if (!object) {
      object = new THREE.Group();
      object.name = entity.name;
      object.userData.entityId = entity.id;
      const visualRoot = new THREE.Group();
      visualRoot.name = 'Renderable';
      object.add(visualRoot);
      this.objects.set(entity.id, object);
      this.visualRoots.set(entity.id, visualRoot);
    }

    const transform = entity.get(Transform);
    object.name = entity.name;
    object.visible = entity.active;
    if (transform) {
      object.position.copy(transform.position);
      object.rotation.copy(transform.rotation);
      object.scale.copy(transform.scale);
    }

    const visualRoot = this.visualRoots.get(entity.id);
    const external = entity.get(Object3DComponent);
    const instanced = entity.get(InstancedMeshComponent);
    const lod = entity.get(LODComponent);
    const terrain = entity.get(TerrainComponent);
    const mesh = entity.get(MeshComponent);
    const source = external ?? instanced ?? lod ?? terrain ?? mesh;
    if (visualRoot && this.visualSources.get(entity.id) !== source) {
      visualRoot.clear();
      if (external) visualRoot.add(external.object);
      else if (instanced) visualRoot.add(instanced.createObject());
      else if (lod) visualRoot.add(lod.createObject());
      else if (terrain) visualRoot.add(terrain.createObject());
      else if (mesh) visualRoot.add(mesh.createObject());
      this.visualSources.set(entity.id, source);
      visualRoot.traverse(child => {
        const renderable = child as THREE.Mesh;
        if (renderable.isMesh) {
          renderable.castShadow = true;
          renderable.receiveShadow = true;
        }
      });
      this.cascadedShadows.registerObject(visualRoot);
      applyVegetationDensityScale(visualRoot, this.currentRadianceBudget.vegetationDensityScale);
    } else if (instanced) {
      instanced.commit();
    }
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
    if (!hit) return null;
    let current: THREE.Object3D | null = hit.object;
    while (current && typeof current.userData.entityId !== 'number') current = current.parent;
    return current?.userData.entityId ?? null;
  }

  render(deltaSeconds = 0): void {
    const startedAt = performance.now();
    this.controls.update();
    if (this.radianceBudgetEnabled) this.updateRadianceBudget(deltaSeconds);
    this.renderGraph.execute({
      frameIndex: this.frameIndex++,
      deltaSeconds,
      resources: this.renderGraphResources,
      userData: this.renderGraphUserData,
    });
    const cpuFrameMs = Math.max(0, performance.now() - startedAt);
    this.lastCpuFrameMs = cpuFrameMs;
    const stats = this.statistics;
    this.frameProfiler.record({
      cpuFrameMs,
      drawCalls: stats.drawCalls,
      triangles: stats.triangles,
      geometries: stats.geometries,
      textures: stats.textures,
    });
  }

  get profilingMetrics(): ProfilerSnapshot {
    return this.frameProfiler.snapshot();
  }

  get statistics(): { drawCalls: number; triangles: number; geometries: number; textures: number } {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transformControls.detach();
    this.transformControls.dispose();
    this.controls.dispose();
    this.composer.dispose();
    this.renderPass.dispose();
    this.ssrPass.dispose();
    this.deferredLightingPass.dispose();
    this.deferredSSRPass.dispose();
    this.deferredSSGIPass.dispose();
    this.motionVectorPass.dispose();
    this.volumetricFogPass.dispose();
    this.gtaoPass.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    const ownedEnvironmentTexture = this.environmentTarget?.texture;
    this.environmentTarget?.dispose();
    this.environmentTarget = null;
    if (this.world.environment === ownedEnvironmentTexture) this.world.environment = null;
    if (this.environmentBackgroundTexture) {
      if (this.world.background === this.environmentBackgroundTexture) this.world.background = null;
      this.environmentBackgroundTexture.dispose();
      this.environmentBackgroundTexture = null;
    }
    this.deferredGBuffer.dispose();
    this.environmentIrradiance.dispose();
    this.giCaptureScheduler.dispose();
    this.cascadedShadows.dispose();
    this.atmosphereSky.dispose();
    this.atmosphereCaptureGeometry.dispose();
    for (const { probe } of this.reflectionProbes.values()) probe.dispose();
    this.reflectionProbes.clear();
    for (const target of this.reflectionProbePMREMs.values()) target.dispose();
    this.reflectionProbePMREMs.clear();
    this.dirtyReflectionProbeIds.clear();
    this.pmrem.dispose();
    this.renderer.dispose();
    this.objects.clear();
    this.dynamicSceneChanges.clear();
    this.visualRoots.clear();
    this.visualSources.clear();
    this.renderGraph.clear();
    this.frameProfiler.clear();
  }
}
