import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { DeferredGBuffer } from './DeferredGBuffer';

export interface VolumetricFogSettings {
  color: THREE.ColorRepresentation;
  lightColor: THREE.ColorRepresentation;
  /** Direction from the fog sample toward the directional light, in world space. */
  lightDirection: THREE.Vector3;
  density: number;
  baseHeight: number;
  heightFalloff: number;
  maxDistance: number;
  anisotropy: number;
  samples: number;
}

export const DEFAULT_VOLUMETRIC_FOG_SETTINGS: VolumetricFogSettings = {
  color: '#b9c8d8',
  lightColor: '#fff0d8',
  lightDirection: new THREE.Vector3(-0.35, 0.82, -0.45).normalize(),
  density: 0.018,
  baseHeight: 0,
  heightFalloff: 0.08,
  maxDistance: 180,
  anisotropy: 0.25,
  samples: 24,
};

export function validateVolumetricFogSettings(settings: VolumetricFogSettings): VolumetricFogSettings {
  const finite = (value: number, name: string): void => {
    if (!Number.isFinite(value)) throw new RangeError(`Volumetric fog ${name} must be finite.`);
  };
  finite(settings.density, 'density');
  finite(settings.baseHeight, 'baseHeight');
  finite(settings.heightFalloff, 'heightFalloff');
  finite(settings.maxDistance, 'maxDistance');
  finite(settings.anisotropy, 'anisotropy');
  if (settings.density < 0 || settings.density > 0.2) throw new RangeError('Volumetric fog density must be between 0 and 0.2.');
  if (settings.heightFalloff < 0 || settings.heightFalloff > 10) throw new RangeError('Volumetric fog heightFalloff must be between 0 and 10.');
  if (settings.maxDistance < 1 || settings.maxDistance > 2000) throw new RangeError('Volumetric fog maxDistance must be between 1 and 2000.');
  if (settings.anisotropy < -0.9 || settings.anisotropy > 0.9) throw new RangeError('Volumetric fog anisotropy must be between -0.9 and 0.9.');
  if (!Number.isInteger(settings.samples) || settings.samples < 8 || settings.samples > 48) {
    throw new RangeError('Volumetric fog samples must be an integer between 8 and 48.');
  }
  if (![settings.lightDirection.x, settings.lightDirection.y, settings.lightDirection.z].every(Number.isFinite) ||
      settings.lightDirection.lengthSq() < 1e-8) {
    throw new RangeError('Volumetric fog lightDirection must be a finite non-zero vector.');
  }
  // THREE.Color validates supported color representations and keeps the API immutable.
  const color = new THREE.Color(settings.color);
  const lightColor = new THREE.Color(settings.lightColor);
  return {
    ...settings,
    color,
    lightColor,
    lightDirection: settings.lightDirection.clone().normalize(),
  };
}

const vertexShader = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const fragmentShader = `
precision highp float;
uniform sampler2D tSceneColor;
uniform sampler2D tDepth;
uniform mat4 uInverseProjection;
uniform mat4 uCameraWorld;
uniform vec3 uCameraPosition;
uniform vec3 uFogColor;
uniform vec3 uLightColor;
uniform vec3 uLightDirection;
uniform vec2 uResolution;
uniform float uDensity;
uniform float uBaseHeight;
uniform float uHeightFalloff;
uniform float uMaxDistance;
uniform float uAnisotropy;
uniform int uSampleCount;
uniform float uFrameIndex;
varying vec2 vUv;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 reconstructWorldPosition(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view = uInverseProjection * clip;
  view /= max(abs(view.w), 0.000001);
  return (uCameraWorld * vec4(view.xyz, 1.0)).xyz;
}
float henyeyGreenstein(float cosineAngle, float g) {
  float g2 = g * g;
  float denominator = pow(max(1.0 + g2 - 2.0 * g * cosineAngle, 0.001), 1.5);
  return (1.0 - g2) / (12.5663706144 * denominator);
}
void main() {
  vec4 sceneColor = texture2D(tSceneColor, vUv);
  if (uDensity <= 0.000001) {
    gl_FragColor = sceneColor;
    return;
  }

  float depth = texture2D(tDepth, vUv).r;
  vec3 rayEnd = depth >= 0.999999
    ? uCameraPosition + normalize(reconstructWorldPosition(vUv, 0.9999) - uCameraPosition) * uMaxDistance
    : reconstructWorldPosition(vUv, depth);
  vec3 rayVector = rayEnd - uCameraPosition;
  float rayLength = min(length(rayVector), uMaxDistance);
  if (rayLength <= 0.001) {
    gl_FragColor = sceneColor;
    return;
  }

  vec3 rayDirection = rayVector / max(length(rayVector), 0.000001);
  float stepLength = rayLength / float(uSampleCount);
  float jitter = hash12(gl_FragCoord.xy + vec2(uFrameIndex * 17.0, uFrameIndex * 31.0));
  float phase = henyeyGreenstein(dot(-rayDirection, normalize(uLightDirection)), uAnisotropy);
  vec3 scattering = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < 48; i++) {
    if (i >= uSampleCount) break;
    float distanceAlongRay = (float(i) + jitter) * stepLength;
    vec3 worldPosition = uCameraPosition + rayDirection * distanceAlongRay;
    float heightDensity = exp(clamp(-(worldPosition.y - uBaseHeight) * uHeightFalloff, -8.0, 8.0));
    float localDensity = uDensity * heightDensity;
    float opticalDepth = localDensity * stepLength;
    float sampleTransmittance = exp(-opticalDepth);
    float inScatter = (1.0 - sampleTransmittance) * transmittance;
    vec3 incidentLight = uFogColor + uLightColor * phase;
    scattering += incidentLight * inScatter;
    transmittance *= sampleTransmittance;
    if (transmittance < 0.015) break;
  }

  vec3 result = sceneColor.rgb * transmittance + scattering;
  gl_FragColor = vec4(max(result, vec3(0.0)), sceneColor.a);
}
`;

/**
 * Depth-aware screen-space volumetric fog approximation. It ray-marches the
 * camera-to-depth segment with height density and Henyey-Greenstein phase
 * scattering. It requires the deferred depth buffer and is not a froxel or
 * shadowed volumetric implementation.
 */
export class VolumetricFogPass extends Pass {
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly settings: VolumetricFogSettings;
  private frameIndex = 0;
  private disposed = false;

  constructor(
    private readonly gBuffer: DeferredGBuffer,
    private readonly camera: THREE.Camera,
    settings: Partial<VolumetricFogSettings> = {},
  ) {
    super();
    this.settings = validateVolumetricFogSettings({
      ...DEFAULT_VOLUMETRIC_FOG_SETTINGS,
      ...settings,
      lightDirection: settings.lightDirection?.clone() ?? DEFAULT_VOLUMETRIC_FOG_SETTINGS.lightDirection.clone(),
    });
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tSceneColor: { value: null },
        tDepth: { value: null },
        uInverseProjection: { value: new THREE.Matrix4() },
        uCameraWorld: { value: new THREE.Matrix4() },
        uCameraPosition: { value: new THREE.Vector3() },
        uFogColor: { value: new THREE.Color(this.settings.color) },
        uLightColor: { value: new THREE.Color(this.settings.lightColor) },
        uLightDirection: { value: this.settings.lightDirection.clone() },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uDensity: { value: this.settings.density },
        uBaseHeight: { value: this.settings.baseHeight },
        uHeightFalloff: { value: this.settings.heightFalloff },
        uMaxDistance: { value: this.settings.maxDistance },
        uAnisotropy: { value: this.settings.anisotropy },
        uSampleCount: { value: this.settings.samples },
        uFrameIndex: { value: 0 },
      },
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setQuality(quality: 'mobile' | 'balanced' | 'high'): void {
    const samples = quality === 'high' ? 40 : quality === 'balanced' ? 24 : 12;
    this.settings.samples = samples;
    this.material.uniforms.uSampleCount.value = samples;
  }

  setSettings(settings: Partial<VolumetricFogSettings>): void {
    const next = validateVolumetricFogSettings({
      ...this.settings,
      ...settings,
      lightDirection: settings.lightDirection?.clone() ?? this.settings.lightDirection.clone(),
    });
    Object.assign(this.settings, next);
    this.material.uniforms.uFogColor.value.copy(new THREE.Color(next.color));
    this.material.uniforms.uLightColor.value.copy(new THREE.Color(next.lightColor));
    this.material.uniforms.uLightDirection.value.copy(next.lightDirection);
    this.material.uniforms.uDensity.value = next.density;
    this.material.uniforms.uBaseHeight.value = next.baseHeight;
    this.material.uniforms.uHeightFalloff.value = next.heightFalloff;
    this.material.uniforms.uMaxDistance.value = next.maxDistance;
    this.material.uniforms.uAnisotropy.value = next.anisotropy;
    this.material.uniforms.uSampleCount.value = next.samples;
  }

  get currentSettings(): VolumetricFogSettings {
    return {
      ...this.settings,
      color: new THREE.Color(this.settings.color),
      lightColor: new THREE.Color(this.settings.lightColor),
      lightDirection: this.settings.lightDirection.clone(),
    };
  }

  override setSize(width: number, height: number): void {
    this.material.uniforms.uResolution.value.set(Math.max(1, width), Math.max(1, height));
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    if (this.disposed || !this.gBuffer.supported) return;
    const depthTexture = this.gBuffer.depthTexture;
    if (!depthTexture) return;

    this.camera.updateMatrixWorld(true);
    this.material.uniforms.tSceneColor.value = readBuffer.texture;
    this.material.uniforms.tDepth.value = depthTexture;
    this.material.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);
    this.material.uniforms.uCameraWorld.value.copy(this.camera.matrixWorld);
    this.material.uniforms.uCameraPosition.value.setFromMatrixPosition(this.camera.matrixWorld);
    this.material.uniforms.uFrameIndex.value = this.frameIndex++ % 4096;

    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.quad.render(renderer);
  }

  override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.material.dispose();
    this.quad.dispose();
  }
}
