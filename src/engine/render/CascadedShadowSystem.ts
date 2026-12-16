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
  shadowBias?: number;
  normalBias?: number;
  filterRadius?: number;
  stabilize?: boolean;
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
  private shadowBias: number;
  private normalBias: number;
  private filterRadius: number;
  private stabilize: boolean;
  private readonly stabilizationRight = new THREE.Vector3();
  private readonly stabilizationUp = new THREE.Vector3();
  private readonly stabilizationWorldPosition = new THREE.Vector3();
  private readonly stabilizationSnappedPosition = new THREE.Vector3();
  private readonly stabilizationDelta = new THREE.Vector3();
  private readonly stabilizationLocalPosition = new THREE.Vector3();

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
    this.shadowBias = options.shadowBias ?? -0.00012;
    this.normalBias = options.normalBias ?? 0.018;
    this.filterRadius = options.filterRadius ?? 2;
    this.stabilize = options.stabilize ?? true;
    this.validateShadowSettings(this.shadowBias, this.normalBias, this.filterRadius);

    for (const [index, light] of this.csm.lights.entries()) {
      light.userData.aetherCSMCascade = true;
      light.userData.aetherCascadeIndex = index;
      light.color.set(options.lightColor ?? '#ffe2c2');
      light.shadow.bias = this.shadowBias;
      light.shadow.normalBias = this.normalBias;
      light.shadow.radius = this.filterRadius;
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

  setShadowQuality(options: { mapSize?: number; bias?: number; normalBias?: number; filterRadius?: number; stabilize?: boolean }): void {
    const bias = options.bias ?? this.shadowBias;
    const normalBias = options.normalBias ?? this.normalBias;
    const filterRadius = options.filterRadius ?? this.filterRadius;
    this.validateShadowSettings(bias, normalBias, filterRadius);
    if (options.mapSize !== undefined) this.setShadowMapSize(options.mapSize);
    this.shadowBias = bias;
    this.normalBias = normalBias;
    this.filterRadius = filterRadius;
    if (options.stabilize !== undefined) this.stabilize = options.stabilize;
    for (const light of this.csm.lights) {
      light.shadow.bias = bias;
      light.shadow.normalBias = normalBias;
      light.shadow.radius = filterRadius;
    }
  }

  private validateShadowSettings(bias: number, normalBias: number, filterRadius: number): void {
    if (!Number.isFinite(bias) || Math.abs(bias) > 0.02) throw new RangeError('Shadow bias must be finite and within [-0.02, 0.02].');
    if (!Number.isFinite(normalBias) || normalBias < 0 || normalBias > 2) throw new RangeError('Shadow normal bias must be within [0, 2].');
    if (!Number.isFinite(filterRadius) || filterRadius < 0 || filterRadius > 12) throw new RangeError('Shadow filter radius must be within [0, 12].');
  }

  setEnabled(enabled: boolean): void {
    for (const light of this.csm.lights) light.visible = enabled;
  }

  update(): void {
    if (this.disposed) return;
    this.csm.camera.updateMatrixWorld(true);
    this.csm.update();
    if (this.stabilize) this.stabilizeShadowCameras();
  }

  private stabilizeShadowCameras(): void {
    const right = this.stabilizationRight;
    const up = this.stabilizationUp;
    const worldPosition = this.stabilizationWorldPosition;
    const snappedPosition = this.stabilizationSnappedPosition;
    const delta = this.stabilizationDelta;
    const localPosition = this.stabilizationLocalPosition;
    for (const light of this.csm.lights) {
      const shadowCamera = light.shadow.camera as THREE.OrthographicCamera;
      if (!shadowCamera.isOrthographicCamera) continue;
      shadowCamera.updateMatrixWorld(true);
      const elements = shadowCamera.matrixWorld.elements;
      right.set(elements[0], elements[1], elements[2]).normalize();
      up.set(elements[4], elements[5], elements[6]).normalize();
      shadowCamera.getWorldPosition(worldPosition);
      const width = Math.max(shadowCamera.right - shadowCamera.left, 0.001);
      const height = Math.max(shadowCamera.top - shadowCamera.bottom, 0.001);
      const mapWidth = Math.max(light.shadow.mapSize.x, 1);
      const mapHeight = Math.max(light.shadow.mapSize.y, 1);
      const texelX = width / mapWidth;
      const texelY = height / mapHeight;
      const projectedX = worldPosition.dot(right);
      const projectedY = worldPosition.dot(up);
      const offsetX = Math.round(projectedX / texelX) * texelX - projectedX;
      const offsetY = Math.round(projectedY / texelY) * texelY - projectedY;
      delta.copy(right).multiplyScalar(offsetX).addScaledVector(up, offsetY);
      if (delta.lengthSq() <= 1e-12) continue;
      snappedPosition.copy(worldPosition).add(delta);
      if (shadowCamera.parent) {
        localPosition.copy(snappedPosition);
        shadowCamera.parent.worldToLocal(localPosition);
        shadowCamera.position.copy(localPosition);
      } else {
        shadowCamera.position.copy(snappedPosition);
      }
      shadowCamera.updateMatrixWorld(true);
    }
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
