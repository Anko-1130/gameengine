import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';

export interface CascadedShadowOptions {
  cascades?: number;
  shadowMapSize?: number;
  maxDistance?: number;
  lightDirection?: THREE.Vector3;
  lightColor?: THREE.ColorRepresentation;
  lightIntensity?: number;
  fade?: boolean;
}

/**
 * WebGLRenderer cascade-shadow wrapper. CSM's shader integration is kept
 * isolated here so a future WebGPU backend can use CSMShadowNode separately.
 */
export class CascadedShadowSystem {
  readonly csm: CSM;
  private readonly registeredMaterials = new WeakSet<THREE.Material>();
  private readonly splitFar: number;
  private readonly originalCallbacks = new Map<THREE.Material, THREE.Material['onBeforeCompile']>();
  private disposed = false;

  constructor(camera: THREE.Camera, scene: THREE.Scene, options: CascadedShadowOptions = {}) {
    const cascades = options.cascades ?? 3;
    if (!Number.isInteger(cascades) || cascades < 2 || cascades > 4) {
      throw new RangeError('Cascade count must be an integer from 2 to 4.');
    }

    const cameraFar = (camera as THREE.PerspectiveCamera).far;
    this.splitFar = Number.isFinite(cameraFar) ? Math.min(cameraFar, options.maxDistance ?? 180) : (options.maxDistance ?? 180);

    this.csm = new CSM({
      camera,
      parent: scene,
      cascades,
      maxFar: options.maxDistance ?? 180,
      mode: 'practical',
      shadowMapSize: options.shadowMapSize ?? 2048,
      lightDirection: (options.lightDirection ?? new THREE.Vector3(-8, -14, -7)).clone().normalize(),
      lightIntensity: options.lightIntensity ?? 1,
      lightNear: 0.1,
      lightFar: options.maxDistance ?? 180,
      lightMargin: 30,
    });
    this.csm.fade = options.fade ?? true;

    for (const [index, light] of this.csm.lights.entries()) {
      light.userData.aetherCSMCascade = true;
      light.userData.aetherCascadeIndex = index;
      light.color.set(options.lightColor ?? '#ffe2c2');
      light.shadow.bias = -0.00018;
      light.shadow.normalBias = 0.025;
    }
    this.csm.updateFrustums();
    this.updateCascadeMetadata();
  }

  private updateCascadeMetadata(): void {
    const camera = this.csm.camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    for (let index = 0; index < this.csm.lights.length; index++) {
      const light = this.csm.lights[index];
      light.userData.aetherCascadeNear = index === 0
        ? camera.near
        : this.csm.breaks[index - 1] * this.splitFar;
      light.userData.aetherCascadeFar = this.csm.breaks[index] * this.splitFar;
    }
  }

  get cascadeCount(): number {
    return this.csm.cascades;
  }

  get splitDistances(): readonly number[] {
    return this.csm.breaks.map(value => value * this.splitFar);
  }

  registerObject(root: THREE.Object3D): void {
    if (this.disposed) throw new Error('Cannot register objects on a disposed shadow system.');
    root.traverse(object => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (this.registeredMaterials.has(material)) continue;
        if (
          (material as THREE.Material & { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial ||
          (material as THREE.Material & { isMeshPhysicalMaterial?: boolean }).isMeshPhysicalMaterial ||
          (material as THREE.Material & { isMeshPhongMaterial?: boolean }).isMeshPhongMaterial ||
          (material as THREE.Material & { isMeshLambertMaterial?: boolean }).isMeshLambertMaterial
        ) {
          const originalCallback = material.onBeforeCompile;
          this.csm.setupMaterial(material);
          const cascadeCallback = material.onBeforeCompile;
          material.onBeforeCompile = function (shader, renderer) {
            originalCallback.call(this, shader, renderer);
            cascadeCallback.call(this, shader, renderer);
          };
          this.originalCallbacks.set(material, originalCallback);
          this.registeredMaterials.add(material);
        }
      }
    });
  }

  setShadowMapSize(size: number): void {
    if (!Number.isInteger(size) || size < 256 || size > 8192) {
      throw new RangeError('Shadow map size must be an integer from 256 to 8192.');
    }
    this.csm.shadowMapSize = size;
    for (const light of this.csm.lights) light.shadow.mapSize.set(size, size);
    this.csm.updateFrustums();
    this.updateCascadeMetadata();
  }

  setEnabled(enabled: boolean): void {
    for (const light of this.csm.lights) light.visible = enabled;
  }

  update(): void {
    if (this.disposed) return;
    this.csm.camera.updateMatrixWorld(true);
    this.csm.update();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.csm.remove();
    this.csm.dispose();
    for (const [material, originalCallback] of this.originalCallbacks) {
      material.onBeforeCompile = originalCallback;
      material.needsUpdate = true;
    }
    this.originalCallbacks.clear();
  }
}
