import { useEffect, useRef, useState } from 'react';
import { Activity, Box, ChevronDown, Code2, Download, FolderOpen, Grid2X2, Layers3, Maximize2, Monitor, Play, Plus, Settings2, Sun, Upload, WandSparkles, Trash2, Pause, Smartphone } from 'lucide-react';
import * as THREE from 'three';
import { Engine } from '../engine/core/Engine';
import { Transform } from '../engine/components/Transform';
import { AnimatorComponent } from '../engine/components/AnimatorComponent';
import { MaterialFactory } from '../engine/components/MaterialFactory';
import { MeshComponent, Object3DComponent } from '../engine/components/RenderComponents';
import { EngineRenderer, RENDER_PROFILES, type RenderQuality, type TransformMode } from '../engine/render/Renderer';
import { WebGPUEngineRenderer } from '../engine/render/WebGPUEngineRenderer';
import { SceneSerializer } from '../engine/serialization/SceneSerializer';
import { ModelLoader } from '../engine/assets/GltfLoader';
import { PhysicsWorld, type PhysicsBodyBinding } from '../engine/physics/PhysicsWorld';
import { EngineInput } from '../engine/input/EngineInput';
import { GIProbeVolume } from '../engine/render/GIProbeVolume';
import { ReflectionProbeComponent } from '../engine/components/ReflectionProbeComponent';
import type { GIBakeAsset } from '../engine/render/GIBakeAsset';
import { VegetationScatter } from '../engine/components/VegetationScatter';

type Tab = 'scene' | 'game' | 'assets';
type Drawer = 'none' | 'hierarchy' | 'inspector' | 'assets';
type Axis = 'x' | 'y' | 'z';
type TransformField = 'position' | 'rotation' | 'scale';
type PrimitiveKind = 'Cube' | 'Sphere' | 'Capsule' | 'Plane' | 'Point Light' | 'Directional Light';
interface HierarchyItem { id: number; name: string; }
type ActiveRenderer = EngineRenderer | WebGPUEngineRenderer;

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<ActiveRenderer | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const physicsRef = useRef<PhysicsWorld | null>(null);
  const inputRef = useRef<EngineInput | null>(null);
  const heroBodyRef = useRef<PhysicsBodyBinding | null>(null);
  const [canvasGeneration, setCanvasGeneration] = useState(0);
  const [tab, setTab] = useState<Tab>('scene');
  const [quality, setQuality] = useState<RenderQuality>('high');
  const [toolMode, setToolMode] = useState<TransformMode>('translate');
  const [bloom, setBloom] = useState(true);
  const [ssr, setSsr] = useState(true);
  const [gtao, setGtao] = useState(true);
  const [volumetricFog, setVolumetricFog] = useState(false);
  const [environmentGI, setEnvironmentGI] = useState(true);
  const [deferredGBuffer, setDeferredGBuffer] = useState(true);
  const [adaptiveResolution, setAdaptiveResolution] = useState(false);
  const [renderScale, setRenderScale] = useState(100);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [objects, setObjects] = useState<HierarchyItem[]>([]);
  const [running, setRunning] = useState(true);
  const [fps, setFps] = useState(60);
  const [drawCalls, setDrawCalls] = useState(0);
  const [triangles, setTriangles] = useState(0);
  const [drawer, setDrawer] = useState<Drawer>('none');
  const [toast, setToast] = useState('');
  const [modelCount, setModelCount] = useState(0);
  const toastTimer = useRef<number | undefined>(undefined);

  const notify = (message: string) => {
    setToast(message);
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2200);
  };

  const refreshHierarchy = () => {
    const scene = engineRef.current?.scene;
    if (!scene) return;
    setObjects([...scene.entities.values()].map(entity => ({ id: entity.id, name: entity.name })));
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let recovering = false;
    let unregisterPhysics: (() => void) | undefined;
    let physics: PhysicsWorld | null = null;
    let giVolume: GIProbeVolume | null = null;
    let engineForCleanup: Engine | null = null;
    let rendererForCleanup: ActiveRenderer | null = null;
    let inputForCleanup: EngineInput | null = null;
    let resizeHandler: (() => void) | undefined;

    void (async () => {
      const engine = new Engine({ fixedDelta: 1 / 60, maxSubSteps: 5, maxFrameDelta: 0.1 });
      const addMesh = (name: string, geometry: THREE.BufferGeometry, material: THREE.Material, position: THREE.Vector3) => {
        const entity = engine.scene.createEntity(name);
        const transform = entity.add(new Transform());
        transform.position.copy(position);
        entity.add(new MeshComponent(geometry, material, true));
        return entity;
      };

      addMesh('Ground', new THREE.BoxGeometry(20, 0.18, 20), MaterialFactory.ground(), new THREE.Vector3(0, -0.09, 0));
      const hero = addMesh('Hero Character', new THREE.CapsuleGeometry(0.48, 1.1, 8, 18),
        MaterialFactory.semiReal('#b8c7d8', { roughness: 0.42, metalness: 0.08, clearcoat: 0.2 }), new THREE.Vector3(0, 1.16, 0));
      addMesh('Architectural Block', new THREE.BoxGeometry(2.2, 2.2, 2.2),
        MaterialFactory.semiReal('#d7dce2', { roughness: 0.3, metalness: 0.18 }), new THREE.Vector3(-3, 1.1, 0));
      addMesh('Accent Sphere', new THREE.SphereGeometry(1, 48, 32),
        MaterialFactory.semiReal('#c18d70', { roughness: 0.48 }), new THREE.Vector3(3, 1, 0));

      const grassGeometry = new THREE.PlaneGeometry(0.22, 0.9, 1, 4);
      grassGeometry.translate(0, 0.45, 0);
      const grassSourceMaterial = new THREE.MeshStandardMaterial({
        color: '#5d7d45',
        roughness: 0.9,
        metalness: 0,
      });
      const grassBatch = VegetationScatter.create(grassGeometry, grassSourceMaterial, {
        count: 420,
        areaX: 18,
        areaZ: 18,
        seed: 0x4a37,
        minScale: 0.7,
        maxScale: 1.25,
        minScaleY: 0.8,
        maxScaleY: 1.3,
        heightAt: () => 0.004,
        densityAt: (x, z) => {
          const clearOfHero = Math.hypot(x, z) > 2.4;
          const clearOfBlock = Math.hypot(x + 3, z) > 2.0;
          const clearOfSphere = Math.hypot(x - 3, z) > 1.8;
          return clearOfHero && clearOfBlock && clearOfSphere ? 1 : 0;
        },
        colorJitter: 0.1,
        hueJitter: 0.035,
        wind: { amplitude: 0.075, frequency: 0.14, speed: 0.9, gustStrength: 0.22 },
        foliage: {
          transmissionStrength: 0.38,
          transmissionColor: '#a8cf7c',
          thickness: 0.22,
          absorptionColor: '#587b40',
          scatteringPower: 1.8,
          transmissionWrap: 0.32,
        },
      });
      grassGeometry.dispose();
      grassSourceMaterial.dispose();
      const grassEntity = engine.scene.createEntity('Wind-Swaying Grass');
      grassEntity.add(new Transform());
      grassEntity.add(grassBatch);

      let renderer: ActiveRenderer;
      const nativeVegetation = grassBatch.mesh.userData.aetherNativeVegetation as
        { supported?: boolean; foliage?: { thicknessMapUnsupported?: boolean } } | undefined;
      const hasUnportedLegacyShader = nativeVegetation?.supported !== true ||
        nativeVegetation.foliage?.thicknessMapUnsupported === true;
      try {
        if (hasUnportedLegacyShader) {
          throw new Error('The scene contains a foliage feature that is not supported by the native TSL vegetation path.');
        }
        renderer = await WebGPUEngineRenderer.create(canvas, RENDER_PROFILES.high);
        if (cancelled) {
          renderer.dispose();
          engine.dispose();
          return;
        }
        notify('Native WebGPU renderer initialized');
      } catch (error) {
        if (cancelled) {
          engine.dispose();
          return;
        }
        renderer = new EngineRenderer(canvas, RENDER_PROFILES.high);
        notify(hasUnportedLegacyShader
          ? 'WebGL2 retained for unsupported foliage features; supported wind and transmission use native TSL on WebGPU'
          : 'WebGPU unavailable; WebGL2 compatibility renderer active');
      }
      if (cancelled) {
        renderer.dispose();
        engine.dispose();
        return;
      }
      const input = new EngineInput(window);
      engineForCleanup = engine;
      rendererForCleanup = renderer;
      inputForCleanup = input;
      engineRef.current = engine;
      rendererRef.current = renderer;
      inputRef.current = input;
      engine.scene.name = 'Aether Demo';

      const grid = new THREE.GridHelper(20, 40, 0x68717b, 0x89919a);
      grid.position.y = 0.005;
      renderer.world.add(grid);

      renderer.sync(engine.scene);
      if (renderer instanceof WebGPUEngineRenderer && renderer.unsupportedReasons.size > 0) {
        const unsupportedSummary = [...renderer.unsupportedReasons.values()].slice(0, 3).join('; ');
        renderer.dispose(true);
        renderer = new EngineRenderer(canvas, RENDER_PROFILES.high);
        rendererForCleanup = renderer;
        rendererRef.current = renderer;
        renderer.world.add(grid);
        renderer.sync(engine.scene);
        notify('WebGL2 compatibility renderer retained unsupported scene materials: ' + unsupportedSummary);
      }
      const supportsSpatialProbes = !('supportsSpatialGIProbes' in renderer.capabilities) ||
        renderer.capabilities.supportsSpatialGIProbes;
      if (renderer.capabilities.supportsDeferredGBuffer && supportsSpatialProbes) {
        giVolume = new GIProbeVolume({
          bounds: new THREE.Box3(
            new THREE.Vector3(-10, 0.25, -10),
            new THREE.Vector3(10, 4.5, 10),
          ),
          spacing: new THREE.Vector3(10, 4.25, 10),
          captureResolution: 32,
          captureRadius: 18,
        });
        renderer.setGIProbeVolume(giVolume);
      } else if ('backend' in renderer.capabilities && renderer.capabilities.backend === 'webgpu') {
        notify('WebGPU active: SSGI is enabled; spatial probe GI remains unsupported');
      }

      const resize = () => renderer.resize();
      resizeHandler = resize;
      window.addEventListener('resize', resize);

      const configureRenderer = (target: ActiveRenderer) => {
        target.setQuality(quality);
        target.setTransformMode(toolMode);
        target.setBloomEnabled(bloom);
        target.setSSREnabled(ssr);
        target.setGTAOEnabled(gtao);
        target.setVolumetricFogEnabled(volumetricFog);
        target.setEnvironmentGIEnabled(environmentGI);
        target.setDeferredGBufferEnabled(deferredGBuffer);
        target.setAdaptiveResolution(adaptiveResolution, 60);
      };
      configureRenderer(renderer);

      const installWebGLContextRecovery = (active: EngineRenderer) => {
        active.setContextHandlers(
          () => {
            if (cancelled || rendererRef.current !== active) return;
            recovering = true;
            notify('WebGL context lost; waiting for browser restoration');
          },
          () => {
            if (cancelled || rendererRef.current !== active) return;
            active.sync(engine.scene);
            recovering = false;
            notify('WebGL context restored; render targets and scene state rebuilt');
          },
        );
      };

      const installDeviceLossRecovery = (active: WebGPUEngineRenderer) => {
        active.setDeviceLostHandler(() => {
          if (cancelled || recovering || rendererRef.current !== active) return;
          recovering = true;
          notify('WebGPU device lost; rebuilding renderer resources');
          void (async () => {
            const environmentSnapshot = active.world.environment?.clone() ?? null;
            const environmentIntensity = active.world.environmentIntensity;
            const showEnvironmentAsBackground = active.world.environment !== null &&
              active.world.background === active.world.environment;
            let recovered: WebGPUEngineRenderer | null = null;
            try {
              active.dispose(true);
              const recoveryCanvas = canvasRef.current;
              if (!recoveryCanvas) throw new Error('The renderer canvas is unavailable.');
              for (const entity of engine.scene.entities.values()) {
                entity.get(ReflectionProbeComponent)?.recreateBackendResources('webgpu');
              }
              recovered = await WebGPUEngineRenderer.create(recoveryCanvas, RENDER_PROFILES.high);
              if (cancelled) {
                recovered.dispose(true);
                return;
              }
              renderer = recovered;
              rendererRef.current = recovered;
              rendererForCleanup = recovered;
              recovered.world.add(grid);
              recovered.sync(engine.scene);
              if (recovered.unsupportedReasons.size > 0) {
                throw new Error('The recovered scene contains materials without a native WebGPU implementation.');
              }
              if (giVolume && !giVolume.isDisposed) recovered.setGIProbeVolume(giVolume, false);
              configureRenderer(recovered);
              if (environmentSnapshot) {
                await recovered.setEnvironmentTexture(environmentSnapshot.clone(), showEnvironmentAsBackground);
                recovered.world.environmentIntensity = environmentIntensity;
              }
              installDeviceLossRecovery(recovered);
              recovered.selectEntity(engine.scene.entities.get(hero.id));
              await recovered.prepareGpuDrivenScene();
              if (cancelled) {
                recovered.dispose(true);
                return;
              }
              resizeHandler?.();
              notify('WebGPU device and scene resources restored');
            } catch (recoveryError) {
              recovered?.dispose(true);
              if (cancelled) return;

              // A canvas that has acquired a WebGPU context cannot be reused for WebGL2.
              // Remount it through React before creating the compatibility renderer.
              setCanvasGeneration(generation => generation + 1);
              await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
              if (cancelled) return;
              const fallbackCanvas = canvasRef.current;
              if (!fallbackCanvas) throw new Error('The replacement canvas is unavailable.');
              for (const entity of engine.scene.entities.values()) {
                entity.get(ReflectionProbeComponent)?.recreateBackendResources('webgl');
              }
              const fallback = new EngineRenderer(fallbackCanvas, RENDER_PROFILES.high);
              renderer = fallback;
              rendererRef.current = fallback;
              rendererForCleanup = fallback;
              fallback.world.add(grid);
              fallback.sync(engine.scene);
              if (giVolume && !giVolume.isDisposed) fallback.setGIProbeVolume(giVolume, false);
              configureRenderer(fallback);
              installWebGLContextRecovery(fallback);
              if (environmentSnapshot) {
                await fallback.setEnvironmentTexture(environmentSnapshot.clone(), showEnvironmentAsBackground);
                fallback.world.environmentIntensity = environmentIntensity;
              }
              fallback.selectEntity(engine.scene.entities.get(hero.id));
              resizeHandler?.();
              notify('WebGPU recovery failed; WebGL2 compatibility renderer restored');
            } finally {
              environmentSnapshot?.dispose();
              recovering = false;
            }
          })();
        });
      };

      if (renderer instanceof WebGPUEngineRenderer) {
        installDeviceLossRecovery(renderer);
        await renderer.prepareGpuDrivenScene();
      } else if (renderer instanceof EngineRenderer) {
        installWebGLContextRecovery(renderer);
      }

      let lastUiUpdate = 0;
      let smoothedFrameMs = 1000 / 60;
      const frame = (delta: number) => {
        if (recovering) return;
        if (Number.isFinite(delta) && delta > 0) smoothedFrameMs += (delta * 1000 - smoothedFrameMs) * 0.12;
        renderer.updateAdaptiveResolution(delta);
        renderer.sync(engine.scene);
        renderer.render(delta);
        const now = performance.now();
        if (now - lastUiUpdate > 250) {
          lastUiUpdate = now;
          setFps(Math.round(1000 / Math.max(smoothedFrameMs, 1)));
          setDrawCalls(renderer.statistics.drawCalls);
          setTriangles(renderer.statistics.triangles);
          setRenderScale(Math.round(renderer.currentRenderScale * 100));
          window.dispatchEvent(new CustomEvent("aether:metrics", { detail: {
            fps: Math.round(1 / Math.max(delta, 0.001)),
            drawCalls: renderer.statistics.drawCalls,
            triangles: renderer.statistics.triangles,
            renderScale: renderer.currentRenderScale
          } }));
        }
      };
      engine.start(frame);
      refreshHierarchy();
      setSelectedId(hero.id);

      PhysicsWorld.create().then(world => {
        if (cancelled) { world.dispose(); return; }
        physics = world;
        physicsRef.current = world;
        const ground = engine.scene.findByName('Ground')[0];
        const groundTransform = ground?.get(Transform);
        if (groundTransform) world.createBody(groundTransform, {
          type: 'fixed',
          shape: { type: 'cuboid', halfExtents: new THREE.Vector3(10, 0.09, 10) },
          friction: 0.9,
        });
        const heroTransform = hero.get(Transform);
        if (heroTransform) heroBodyRef.current = world.createBody(heroTransform, {
          type: 'dynamic',
          shape: { type: 'capsule', halfHeight: 0.55, radius: 0.48 },
          density: 1.2, friction: 0.78, ccd: true, linearDamping: 0.25,
        });
        unregisterPhysics = engine.addFixedUpdateSystem(dt => {
          world.step(dt);
          const body = heroBodyRef.current?.body;
          if (!body) return;
          const moveX = input.axis('moveRight', 'moveLeft');
          const moveZ = input.axis('moveBackward', 'moveForward');
          const velocity = body.linvel();
          const speed = input.isActionPressed('sprint') ? 6.2 : 3.8;
          body.setLinvel({ x: moveX * speed, y: velocity.y, z: moveZ * speed }, true);
        });
      }).catch(() => notify('Physics initialization failed'));
    })().catch(error => {
      console.error('Aether renderer initialization failed', error);
      notify('Renderer initialization failed');
    });

    return () => {
      cancelled = true;
      unregisterPhysics?.();
      physics?.dispose();
      physicsRef.current = null;
      heroBodyRef.current = null;
      inputForCleanup?.dispose();
      inputRef.current = null;
      if (resizeHandler) window.removeEventListener('resize', resizeHandler);
      engineForCleanup?.dispose();
      rendererForCleanup?.dispose();
      giVolume?.dispose();
      rendererRef.current = null;
      engineRef.current = null;
      if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current);
    };
  }, []);;

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!running) engine.stop();
    else if (!engine.isRunning) {
      let lastUiUpdate = 0;
      let smoothedFrameMs = 1000 / 60;
      engine.start((delta) => {
        if (Number.isFinite(delta) && delta > 0) smoothedFrameMs += (delta * 1000 - smoothedFrameMs) * 0.12;
        const renderer = rendererRef.current;
        const currentEngine = engineRef.current;
        if (!renderer || !currentEngine) return;
        renderer.updateAdaptiveResolution(delta);
        renderer.sync(currentEngine.scene);
        renderer.render(delta);
        const now = performance.now();
        if (now - lastUiUpdate > 250) {
          lastUiUpdate = now;
          setFps(Math.round(1000 / Math.max(smoothedFrameMs, 1)));
          setRenderScale(Math.round(renderer.currentRenderScale * 100));
        window.dispatchEvent(new CustomEvent("aether:metrics", { detail: {
          fps: Math.round(1 / Math.max(delta, 0.001)),
          drawCalls: renderer.statistics.drawCalls,
          triangles: renderer.statistics.triangles,
          renderScale: renderer.currentRenderScale
        } }));
        }
      });
    }
  }, [running]);

  useEffect(() => { rendererRef.current?.setQuality(quality); }, [quality]);
  useEffect(() => { rendererRef.current?.setTransformMode(toolMode); }, [toolMode]);
  useEffect(() => {
    const selected = selectedId === null ? undefined : engineRef.current?.scene.entities.get(selectedId);
    rendererRef.current?.selectEntity(selected);
  }, [selectedId, objects]);
  useEffect(() => { rendererRef.current?.setBloomEnabled(bloom); }, [bloom]);
  useEffect(() => { rendererRef.current?.setSSREnabled(ssr); }, [ssr]);
  useEffect(() => { rendererRef.current?.setGTAOEnabled(gtao); }, [gtao]);
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (!renderer.setVolumetricFogEnabled(volumetricFog) && volumetricFog) {
      setVolumetricFog(false);
      notify('Volumetric fog is not supported by the active renderer');
    }
  }, [volumetricFog]);
  useEffect(() => { rendererRef.current?.setEnvironmentGIEnabled(environmentGI); }, [environmentGI]);
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (!renderer.setDeferredGBufferEnabled(deferredGBuffer) && deferredGBuffer) {
      setDeferredGBuffer(false);
      notify('This GPU does not support the five-target floating-point G-buffer');
    }
  }, [deferredGBuffer]);
  useEffect(() => {
    rendererRef.current?.setAdaptiveResolution(adaptiveResolution, 60);
    if (!adaptiveResolution) setRenderScale(100);
  }, [adaptiveResolution]);

  const selectedEntity = selectedId === null ? undefined : engineRef.current?.scene.entities.get(selectedId);
  const selectedTransform = selectedEntity?.get(Transform);
  const selectedMesh = selectedEntity?.get(MeshComponent);
  const selectedMaterial = selectedMesh ? (Array.isArray(selectedMesh.material) ? selectedMesh.material[0] : selectedMesh.material) : undefined;
  const selectedColor = selectedMaterial && 'color' in selectedMaterial ? '#' + (selectedMaterial as THREE.MeshStandardMaterial).color.getHexString() : '#ffffff';

  const addPrimitive = (kind: PrimitiveKind) => {
    const scene = engineRef.current?.scene;
    if (!scene) return;
    const entity = scene.createEntity(kind === 'Point Light' || kind === 'Directional Light' ? kind : kind + ' ' + (scene.entities.size + 1));
    const transform = entity.add(new Transform());
    transform.position.set((Math.random() - 0.5) * 4, kind === 'Plane' ? 0 : 1.1, (Math.random() - 0.5) * 4);
    if (kind === 'Cube') entity.add(new MeshComponent(new THREE.BoxGeometry(), MaterialFactory.semiReal('#b9c4d0'), true));
    else if (kind === 'Sphere') entity.add(new MeshComponent(new THREE.SphereGeometry(0.5, 40, 28), MaterialFactory.semiReal('#c18d70'), true));
    else if (kind === 'Capsule') entity.add(new MeshComponent(new THREE.CapsuleGeometry(0.42, 0.9, 8, 16), MaterialFactory.semiReal('#b8c7d8'), true));
    else if (kind === 'Plane') {
      transform.rotation.x = -Math.PI / 2;
      entity.add(new MeshComponent(new THREE.PlaneGeometry(5, 5), MaterialFactory.ground('#8a8e93'), true));
    } else if (kind === 'Point Light') {
      const light = new THREE.PointLight(0xffdfbb, 18, 18, 2);
      light.castShadow = true;
      entity.add(new Object3DComponent(light));
    } else {
      const light = new THREE.DirectionalLight(0xffe2c2, 2.5);
      light.castShadow = true;
      entity.add(new Object3DComponent(light));
    }
    setSelectedId(entity.id);
    refreshHierarchy();
    notify(entity.name + ' created');
    setDrawer('inspector');
  };

  const deleteSelected = () => {
    if (selectedId === null || !engineRef.current) return;
    engineRef.current.scene.destroyEntity(selectedId);
    setSelectedId(null);
    refreshHierarchy();
    notify('Entity removed');
  };

  const setMaterialColor = (color: string) => {
    if (!selectedMesh) return;
    const materials = Array.isArray(selectedMesh.material) ? selectedMesh.material : [selectedMesh.material];
    for (const material of materials) if ('color' in material) (material as THREE.MeshStandardMaterial).color.set(color);
    refreshHierarchy();
  };

  const importEnvironment = async (file?: File) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try { await rendererRef.current?.loadEnvironment(url, true); notify('HDR environment applied'); }
    catch { notify('HDR environment import failed'); }
    finally { URL.revokeObjectURL(url); }
  };

  const exportGIBake = () => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    try {
      const asset = renderer.exportGIBake();
      const url = URL.createObjectURL(new Blob([JSON.stringify(asset)], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'aether-gi-bake.json';
      anchor.click();
      URL.revokeObjectURL(url);
      notify('GI probe bake exported');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'GI bake export failed');
    }
  };

  const importGIBake = async (file?: File) => {
    if (!file) return;
    const renderer = rendererRef.current;
    if (!renderer) return;
    try {
      const asset = JSON.parse(await file.text()) as GIBakeAsset;
      if (rendererRef.current !== renderer) return;
      renderer.restoreGIBake(asset);
      notify('GI probe bake restored');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'GI bake import failed');
    }
  };

  const setTransformValue = (field: TransformField, axis: Axis, value: number) => {
    if (!selectedTransform || !Number.isFinite(value)) return;
    if (field === 'position') selectedTransform.position[axis] = value;
    else if (field === 'rotation') selectedTransform.rotation[axis] = THREE.MathUtils.degToRad(value);
    else selectedTransform.scale[axis] = Math.max(0.001, value);
    refreshHierarchy();
  };

  const exportScene = () => {
    const scene = engineRef.current?.scene;
    if (!scene) return;
    const json = SceneSerializer.stringify(scene);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = scene.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.aether-scene.json';
    anchor.click();
    URL.revokeObjectURL(url);
    notify('3D scene exported');
  };

  const importModel = async (file?: File) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const loader = new ModelLoader();
    try {
      const model = await loader.load(url);
      const scene = engineRef.current?.scene;
      if (!scene) return;
      const entity = scene.createEntity(file.name.replace(/\.(glb|gltf)$/i, '') || 'Imported Model');
      const transform = entity.add(new Transform());
      transform.position.set(0, 0, 0);
      entity.add(new Object3DComponent(model.scene, true));
      if (model.animations.length) entity.add(new AnimatorComponent(model.scene, model.animations));
      setSelectedId(entity.id);
      setModelCount(count => count + 1);
      refreshHierarchy();
      notify(model.animations.length ? 'Model imported · ' + model.animations.length + ' animations' : 'Model imported');
    } catch {
      notify('Model import failed');
    } finally {
      URL.revokeObjectURL(url);
      loader.dispose();
    }
  };

  const importScene = async (file?: File) => {
    if (!file) return;
    try {
      const nextScene = SceneSerializer.deserialize(await file.text());
      if (engineRef.current) {
        engineRef.current.scene.dispose();
        engineRef.current.scene = nextScene;
        setSelectedId(null);
        refreshHierarchy();
        notify('Scene loaded');
      }
    } catch {
      notify('Scene file is invalid');
    }
  };

  const onVirtualMove = (action: string, pressed: boolean) => inputRef.current?.setVirtualAction(action, pressed);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Layers3 size={19} /></div>
          <span>AETHER<span className="brand-light"> ENGINE</span></span>
          <span className="version">0.2.0 · THREE r187</span>
        </div>
        <div className="project-name">3D GAME PROJECT <ChevronDown size={13} /></div>
        <div className="top-actions">
          <span className="save-state"><i /> LOCAL SCENE</span>
          <label className="import-action"><Upload size={14} /> IMPORT MODEL<input type="file" accept=".glb,.gltf" onChange={e => void importModel(e.target.files?.[0])} /></label>
          <button className="icon-btn" aria-label="Settings"><Settings2 size={17} /></button>
          <button className="publish" onClick={exportScene}><Download size={15} /> EXPORT SCENE</button>
        </div>
      </header>
      <nav className="toolbar">
        <div className="tool-group">
          <button className="tool active"><MouseIcon /> SELECT</button>
          <button className={'tool ' + (toolMode === 'translate' ? 'active' : '')} onClick={() => setToolMode('translate')}>MOVE</button>
          <button className={'tool ' + (toolMode === 'rotate' ? 'active' : '')} onClick={() => setToolMode('rotate')}>ROTATE</button>
          <button className={'tool ' + (toolMode === 'scale' ? 'active' : '')} onClick={() => setToolMode('scale')}>SCALE</button>
          <button className="tool" onClick={() => addPrimitive('Cube')}><Plus size={14} /> CUBE</button>
          <button className="tool" onClick={() => addPrimitive('Sphere')}><Box size={14} /> SPHERE</button>
          <button className="tool" onClick={() => addPrimitive('Directional Light')}><Sun size={14} /> LIGHT</button>
        </div>
        <div className="toolbar-center">
          <button className={'view-btn ' + (tab === 'scene' ? 'active' : '')} onClick={() => setTab('scene')}><Grid2X2 size={14} /> SCENE</button>
          <button className={'view-btn ' + (tab === 'game' ? 'active' : '')} onClick={() => setTab('game')}><Play size={13} /> GAME</button>
          <button className={'view-btn ' + (tab === 'assets' ? 'active' : '')} onClick={() => setTab('assets')}><FolderOpen size={14} /> ASSETS</button>
        </div>
        <div className="tool-group right-tools">
          <label className="quality-control">QUALITY<select value={quality} onChange={e => setQuality(e.target.value as RenderQuality)}><option value="mobile">MOBILE</option><option value="balanced">BALANCED</option><option value="high">HIGH</option></select></label>
          <label className="bloom-control"><input type="checkbox" checked={bloom} onChange={e => setBloom(e.target.checked)} /> BLOOM</label>
          <label className="bloom-control"><input type="checkbox" checked={ssr} onChange={e => setSsr(e.target.checked)} /> SSR</label>
          <label className="bloom-control"><input type="checkbox" checked={gtao} onChange={e => setGtao(e.target.checked)} /> GTAO</label>
          <label className="bloom-control"><input type="checkbox" checked={volumetricFog} onChange={e => setVolumetricFog(e.target.checked)} /> VOLUMETRICS</label>
          <label className="bloom-control"><input type="checkbox" checked={environmentGI} onChange={e => setEnvironmentGI(e.target.checked)} /> GI</label>
          <label className="bloom-control"><input type="checkbox" checked={deferredGBuffer} onChange={e => setDeferredGBuffer(e.target.checked)} /> DEFERRED</label>
          <label className="bloom-control"><input type="checkbox" checked={adaptiveResolution} onChange={e => setAdaptiveResolution(e.target.checked)} /> AUTO RES</label>
          <button className="tool" onClick={() => { const renderer = rendererRef.current; if (renderer) void renderer.captureDynamicGI().then(ok => notify(ok ? 'Dynamic scene GI probe refreshed' : 'Dynamic scene GI refresh skipped')); }}><Sun size={14} /> CAPTURE GI</button>
          <label className="import-action"><Upload size={13} /> IMPORT GI BAKE<input type="file" accept=".json,application/json" onChange={e => void importGIBake(e.target.files?.[0])} /></label>
          <button className="tool" onClick={exportGIBake}><Download size={13} /> EXPORT GI BAKE</button>
          <button className="tool" onClick={() => notify('Semi-real lighting profile active')}><WandSparkles size={15} /> LOOK DEV</button>
        </div>
      </nav>

      <section className="workspace">
        <aside className={'left-panel ' + (drawer === 'hierarchy' ? 'mobile-open' : '')}>
          <div className="panel-heading"><span>HIERARCHY · {objects.length}</span><button className="small-icon" onClick={() => addPrimitive('Cube')}><Plus size={15} /></button></div>
          <div className="scene-label"><ChevronDown size={13} /> <FolderOpen size={14} /> {engineRef.current?.scene.name ?? 'Aether Demo'}</div>
          <div className="tree">{objects.map(item => (
            <button key={item.id} className={'tree-item ' + (selectedId === item.id ? 'selected' : '')} onClick={() => { setSelectedId(item.id); setDrawer('inspector'); }}>
              <Box size={14} /><span>{item.name}</span>
            </button>
          ))}</div>
          <div className="panel-bottom"><span>{objects.length} OBJECTS</span><span>{modelCount} IMPORTED</span></div>
        </aside>

        <section className="viewport">
          <div className="viewport-head">
            <div className="breadcrumbs">AETHER DEMO <span>/</span> {tab.toUpperCase()} <span>/</span> PERSPECTIVE</div>
            <div className="viewport-controls">
              <button className="tiny-btn" title="Desktop viewport"><Monitor size={14} /></button>
              <button className="tiny-btn" title="Fullscreen" onClick={() => canvasRef.current?.requestFullscreen?.()}><Maximize2 size={14} /></button>
              <button className="tiny-btn" title="Mobile profile"><Smartphone size={14} /></button>
            </div>
          </div>
          <div className="canvas-wrap">
            <canvas key={canvasGeneration} ref={canvasRef} onPointerDown={event => {
              if (event.button !== 0) return;
              const picked = rendererRef.current?.pick(event.clientX, event.clientY);
              if (picked !== undefined && picked !== null) {
                setSelectedId(picked);
                setDrawer('inspector');
              }
            }} />
            <div className="axis-gizmo"><span className="axis-y">Y</span><span className="axis-x">X</span><span className="axis-z">Z</span></div>
            <div className="viewport-label">PERSPECTIVE <span>·</span> PBR / ACES</div>
            <div className="selection-tag"><span /> {(selectedEntity?.name ?? 'NO SELECTION').toUpperCase()}</div>
            {tab === 'game' && <>
              <div className="game-overlay">GAME PREVIEW</div>
              <div className="touch-controls">
                <div className="touch-pad">
                  <button onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); onVirtualMove('moveForward', true); }} onPointerUp={event => { onVirtualMove('moveForward', false); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onPointerCancel={() => onVirtualMove('moveForward', false)} onLostPointerCapture={() => onVirtualMove('moveForward', false)}>▲</button>
                  <div>
                    <button onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); onVirtualMove('moveLeft', true); }} onPointerUp={event => { onVirtualMove('moveLeft', false); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onPointerCancel={() => onVirtualMove('moveLeft', false)} onLostPointerCapture={() => onVirtualMove('moveLeft', false)}>◀</button>
                    <button onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); onVirtualMove('moveBackward', true); }} onPointerUp={event => { onVirtualMove('moveBackward', false); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onPointerCancel={() => onVirtualMove('moveBackward', false)} onLostPointerCapture={() => onVirtualMove('moveBackward', false)}>▼</button>
                    <button onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); onVirtualMove('moveRight', true); }} onPointerUp={event => { onVirtualMove('moveRight', false); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }} onPointerCancel={() => onVirtualMove('moveRight', false)} onLostPointerCapture={() => onVirtualMove('moveRight', false)}>▶</button>
                  </div>
                </div>
              </div>
            </>}
          </div>
          <div className="viewport-footer">
            <span><i className="live-dot" /> REALTIME</span><span>FPS <b>{fps}</b></span><span>DRAW <b>{drawCalls}</b></span><span>TRIS <b>{triangles.toLocaleString()}</b></span><span>RES <b>{renderScale}%</b></span><span className="footer-spacer" />
            <button onClick={exportScene}><Download size={13} /> SAVE SCENE</button>
          </div>
        </section>

        <aside className={'right-panel ' + (drawer === 'inspector' ? 'drawer-open' : '')}>
          <div className="panel-heading"><span>INSPECTOR</span><button className="small-icon" onClick={() => setDrawer('none')}>×</button></div>
          {selectedEntity && selectedTransform ? <>
            <div className="inspector-object">
              <div className="object-icon"><Box size={19} /></div>
              <div><strong>{selectedEntity.name}</strong><small>{selectedMesh ? 'MESH RENDERER · PBR' : 'SCENE ENTITY'}</small></div>
              <button className="dots" aria-label="Delete entity" onClick={deleteSelected}><Trash2 size={15} /></button>
            </div>
            <div className="component">
              <div className="component-title"><ChevronDown size={13} /> <Grid2X2 size={14} /> TRANSFORM</div>
              {([['position', 'POSITION'], ['rotation', 'ROTATION °'], ['scale', 'SCALE']] as [TransformField, string][]).map(([field, label]) => (
                <div className="property" key={field}>
                  <label>{label}</label>
                  <div className="xyz">{(['x', 'y', 'z'] as Axis[]).map(axis => {
                    const raw = field === 'position' ? selectedTransform.position[axis] : field === 'rotation' ? THREE.MathUtils.radToDeg(selectedTransform.rotation[axis]) : selectedTransform.scale[axis];
                    return <label className="value-field" key={axis}><em>{axis.toUpperCase()}</em><input aria-label={label + ' ' + axis} type="number" step={field === 'rotation' ? 1 : 0.1} value={Number(raw.toFixed(2))} onChange={e => setTransformValue(field, axis, Number(e.target.value))} /></label>;
                  })}</div>
                </div>
              ))}
            </div>
            {selectedMesh && <div className="component">
              <div className="component-title"><ChevronDown size={13} /> <Box size={14} /> MESH RENDERER</div>
              <div className="component-content"><label>SHADING MODEL</label><div className="material-slot"><div /> PHYSICAL · SEMI-REAL</div><label className="color-field">BASE COLOR<input type="color" value={selectedColor} onChange={e => setMaterialColor(e.target.value)} /></label><div className="toggle-row">CAST SHADOWS <b>ON</b><span>RECEIVE <b>ON</b></span></div></div>
            </div>}
            {selectedEntity.get(AnimatorComponent) && <div className="component">
              <div className="component-title"><ChevronDown size={13} /> <Activity size={14} /> ANIMATION</div>
              <div className="component-content">{[...selectedEntity.get(AnimatorComponent)!.actions.keys()].map(name => (
                <button className="animation-action" key={name} onClick={() => { selectedEntity.get(AnimatorComponent)?.play(name); notify('Animation: ' + name); }}><Play size={12} /> {name}</button>
              ))}</div>
            </div>}
            <button className="add-component" onClick={deleteSelected}><Trash2 size={14} /> REMOVE ENTITY</button>
          </> : <div className="empty-inspector"><Box size={24} /><strong>No entity selected</strong><span>Select an object in the hierarchy or viewport.</span></div>}
        </aside>
      </section>

      <footer className={'bottom-panel ' + (drawer === 'assets' ? 'mobile-assets-open' : '')}>
        <div className="bottom-tabs">
          <button className={tab === 'assets' ? 'selected' : ''} onClick={() => setTab('assets')}><FolderOpen size={14} /> PROJECT</button>
          <button><Activity size={14} /> CONSOLE <span className="count">0</span></button><button><Code2 size={14} /> PROFILER</button>
        </div>
        <div className="asset-area">
          <div className="asset-path">ASSETS <span>/</span> 3D PROJECT</div>
          <div className="asset-grid">
            <label className="import-tile"><input type="file" accept=".glb,.gltf" onChange={e => void importModel(e.target.files?.[0])} /><div className="folder-icon"><Upload /></div>IMPORT MODEL</label>
            <label className="import-tile"><input type="file" accept=".json" onChange={e => void importScene(e.target.files?.[0])} /><div className="folder-icon"><FolderOpen /></div>LOAD SCENE</label>
            <label className="import-tile"><input type="file" accept=".hdr,.exr" onChange={e => void importEnvironment(e.target.files?.[0])} /><div className="folder-icon"><Sun /></div>HDR ENV</label>
            <button onClick={() => addPrimitive('Cube')}><div className="folder-icon"><Box /></div>PRIMITIVES</button>
            <button onClick={() => addPrimitive('Directional Light')}><div className="folder-icon"><Sun /></div>LIGHTING</button>
            <button onClick={exportScene}><div className="folder-icon"><Download /></div>EXPORT SCENE</button>
          </div>
        </div>
      </footer>

      <div className="mobile-bar">
        <button onClick={() => setDrawer(drawer === 'hierarchy' ? 'none' : 'hierarchy')}><Layers3 /> HIERARCHY</button>
        <button onClick={() => addPrimitive('Cube')}><Plus /> ADD</button>
        <button onClick={() => setRunning(value => !value)} className={running ? 'playing' : ''}>{running ? <Pause /> : <Play />} {running ? 'PAUSE' : 'PLAY'}</button>
        <button onClick={() => setDrawer(drawer === 'inspector' ? 'none' : 'inspector')}><Settings2 /> INSPECT</button>
        <button onClick={() => setDrawer(drawer === 'assets' ? 'none' : 'assets')}><FolderOpen /> ASSETS</button>
      </div>
      {toast && <div className="toast">{toast}</div>}
    </main>
  );
}

function MouseIcon() { return <span className="tool-glyph">⌖</span>; }
