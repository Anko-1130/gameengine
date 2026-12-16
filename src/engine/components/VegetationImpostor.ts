import * as THREE from 'three';

export interface VegetationImpostorOptions {
  /** Horizontal azimuth views stored across atlas columns. */
  columns: number;
  /** Elevation views stored across atlas rows. */
  rows: number;
  width: number;
  height: number;
  alphaTest?: number;
  tint?: THREE.ColorRepresentation;
  /** Optional vertical pivot in normalized mesh-height coordinates. */
  pivotY?: number;
}

export interface VegetationLODOptions {
  nearDistance: number;
  midDistance: number;
  farDistance: number;
  hysteresis?: number;
}

/**
 * Camera-facing, multi-view vegetation impostor.
 * The atlas stores azimuth views in columns and elevation views in rows.
 * It is intended as the far LOD after authored near/mid geometry.
 */
export class VegetationImpostor {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly geometry: THREE.PlaneGeometry;
  readonly material: THREE.ShaderMaterial;
  private disposed = false;
  private readonly cameraPosition = new THREE.Vector3();
  private readonly worldPosition = new THREE.Vector3();
  private readonly cameraWorldQuaternion = new THREE.Quaternion();
  private readonly parentWorldQuaternion = new THREE.Quaternion();

  constructor(readonly texture: THREE.Texture, options: VegetationImpostorOptions) {
    if (!texture?.isTexture) throw new TypeError('Vegetation impostor requires an atlas texture.');
    if (!Number.isInteger(options.columns) || options.columns < 1 || options.columns > 32 ||
        !Number.isInteger(options.rows) || options.rows < 1 || options.rows > 16) {
      throw new RangeError('Vegetation impostor atlas dimensions are invalid.');
    }
    if (!Number.isFinite(options.width) || options.width <= 0 ||
        !Number.isFinite(options.height) || options.height <= 0) {
      throw new RangeError('Vegetation impostor dimensions must be positive.');
    }
    const alphaTest = options.alphaTest ?? 0.45;
    const pivotY = options.pivotY ?? 0.5;
    if (!Number.isFinite(alphaTest) || alphaTest < 0 || alphaTest > 1 ||
        !Number.isFinite(pivotY) || pivotY < 0 || pivotY > 1) {
      throw new RangeError('Vegetation impostor alphaTest and pivotY must be in [0, 1].');
    }

    this.geometry = new THREE.PlaneGeometry(options.width, options.height);
    this.geometry.translate(0, options.height * (0.5 - pivotY), 0);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tImpostorAtlas: { value: texture },
        uAtlasGrid: { value: new THREE.Vector2(options.columns, options.rows) },
        uAtlasFrame: { value: 0 },
        uAlphaTest: { value: alphaTest },
        uTint: { value: new THREE.Color(options.tint ?? 0xffffff) },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tImpostorAtlas;
        uniform vec2 uAtlasGrid;
        uniform float uAtlasFrame;
        uniform float uAlphaTest;
        uniform vec3 uTint;
        varying vec2 vUv;
        void main() {
          float frame = clamp(uAtlasFrame, 0.0, uAtlasGrid.x * uAtlasGrid.y - 1.0);
          float column = mod(frame, uAtlasGrid.x);
          float row = floor(frame / uAtlasGrid.x);
          vec2 atlasUv = (vUv + vec2(column, row)) / uAtlasGrid;
          vec4 texel = texture2D(tImpostorAtlas, atlasUv);
          if (texel.a < uAlphaTest) discard;
          gl_FragColor = vec4(texel.rgb * uTint, texel.a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: true,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = true;
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      if (this.disposed) return;
      this.mesh.updateWorldMatrix(true, false);
      camera.getWorldPosition(this.cameraPosition);
      this.mesh.getWorldPosition(this.worldPosition);
      const toCamera = this.cameraPosition.sub(this.worldPosition).normalize();
      const azimuth = (Math.atan2(toCamera.x, toCamera.z) + Math.PI * 2) % (Math.PI * 2);
      const elevation = Math.asin(THREE.MathUtils.clamp(toCamera.y, -1, 1));
      const column = Math.round(azimuth / (Math.PI * 2) * options.columns) % options.columns;
      const normalizedElevation = THREE.MathUtils.clamp(elevation / (Math.PI * 0.5) * 0.5 + 0.5, 0, 1);
      const row = Math.min(options.rows - 1, Math.round(normalizedElevation * (options.rows - 1)));
      this.material.uniforms.uAtlasFrame.value = row * options.columns + column;
      camera.getWorldQuaternion(this.cameraWorldQuaternion);
      if (this.mesh.parent) {
        this.mesh.parent.getWorldQuaternion(this.parentWorldQuaternion).invert();
        this.mesh.quaternion.copy(this.parentWorldQuaternion.multiply(this.cameraWorldQuaternion));
      } else {
        this.mesh.quaternion.copy(this.cameraWorldQuaternion);
      }
      this.mesh.updateMatrixWorld(true);
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
  }
}

/** Builds a conventional THREE.LOD using two mesh tiers and a multi-view impostor. */
export function createVegetationLOD(
  near: THREE.Object3D,
  mid: THREE.Object3D,
  far: VegetationImpostor,
  options: VegetationLODOptions,
): THREE.LOD {
  const { nearDistance, midDistance, farDistance } = options;
  const hysteresis = options.hysteresis ?? 0.12;
  if (![nearDistance, midDistance, farDistance, hysteresis].every(Number.isFinite) ||
      nearDistance < 0 || midDistance <= nearDistance || farDistance <= midDistance ||
      hysteresis < 0 || hysteresis >= 0.5) {
    throw new RangeError('Vegetation LOD distances must increase and hysteresis must be in [0, 0.5).');
  }
  const lod = new THREE.LOD();
  lod.addLevel(near, nearDistance, hysteresis);
  lod.addLevel(mid, midDistance, hysteresis);
  lod.addLevel(far.mesh, farDistance, hysteresis);
  lod.autoUpdate = true;
  return lod;
}
