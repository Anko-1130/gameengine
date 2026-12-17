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
uniform mat4 uView;
uniform int uLocalLightCount;
uniform vec4 uLocalLightPositionRange[4];
uniform vec4 uLocalLightColorIntensity[4];
uniform vec4 uLocalLightDirectionCone[4];
uniform int uLocalLightType[4];
uniform sampler2DShadow uVolumetricShadowMap0;
uniform sampler2DShadow uVolumetricShadowMap1;
uniform sampler2DShadow uVolumetricShadowMap2;
uniform sampler2DShadow uVolumetricShadowMap3;
uniform mat4 uVolumetricShadowMatrix[4];
uniform vec2 uVolumetricCascadeRanges[4];
uniform vec2 uVolumetricShadowMapSizes[4];
uniform vec4 uVolumetricShadowParams[4];
uniform int uVolumetricShadowCascadeCount;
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
float sampleVolumetricShadow(int cascadeIndex, vec3 coordinate) {
  if (cascadeIndex == 0) return texture2D(uVolumetricShadowMap0, coordinate);
  if (cascadeIndex == 1) return texture2D(uVolumetricShadowMap1, coordinate);
  if (cascadeIndex == 2) return texture2D(uVolumetricShadowMap2, coordinate);
  return texture2D(uVolumetricShadowMap3, coordinate);
}
float volumetricDirectionalVisibility(vec3 worldPosition) {
  if (uVolumetricShadowCascadeCount <= 0) return 1.0;
  float viewDepth = -(uView * vec4(worldPosition, 1.0)).z;
  int cascadeIndex = -1;
  for (int i = 0; i < 4; i++) {
    if (i >= uVolumetricShadowCascadeCount) break;
    vec2 range = uVolumetricCascadeRanges[i];
    if (viewDepth >= range.x && viewDepth <= range.y) {
      cascadeIndex = i;
      break;
    }
  }
  if (cascadeIndex < 0) return 1.0;
  vec4 projected = uVolumetricShadowMatrix[cascadeIndex] * vec4(worldPosition, 1.0);
  vec3 coordinate = projected.xyz / max(abs(projected.w), 0.000001);
  if (coordinate.x < 0.0 || coordinate.x > 1.0 ||
      coordinate.y < 0.0 || coordinate.y > 1.0 ||
      coordinate.z < 0.0 || coordinate.z > 1.0) return 1.0;
  vec2 texel = 1.0 / max(uVolumetricShadowMapSizes[cascadeIndex], vec2(1.0));
  float radius = clamp(uVolumetricShadowParams[cascadeIndex].y, 0.0, 2.0);
  float visibility = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 sampleUv = coordinate.xy + vec2(float(x), float(y)) * texel * max(radius, 0.5);
      vec3 compareCoordinate = vec3(
        sampleUv, coordinate.z - uVolumetricShadowParams[cascadeIndex].x
      );
      visibility += sampleVolumetricShadow(cascadeIndex, compareCoordinate);
    }
  }
  visibility /= 9.0;
  return mix(1.0, visibility, clamp(uVolumetricShadowParams[cascadeIndex].z, 0.0, 1.0));
}
vec3 evaluateLocalVolumetricLights(vec3 worldPosition, vec3 rayDirection) {
  vec3 result = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uLocalLightCount) break;
    vec3 toLight = uLocalLightPositionRange[i].xyz - worldPosition;
    float distanceToLight = length(toLight);
    float range = max(uLocalLightPositionRange[i].w, 0.001);
    if (distanceToLight >= range || distanceToLight <= 0.001) continue;
    vec3 lightDirection = toLight / distanceToLight;
    float attenuation = pow(max(1.0 - distanceToLight / range, 0.0), 2.0) /
      max(1.0 + distanceToLight * distanceToLight * 0.025, 1.0);
    float coneAttenuation = 1.0;
    if (uLocalLightType[i] == 1) {
      vec3 fromLight = -lightDirection;
      float cone = dot(normalize(uLocalLightDirectionCone[i].xyz), fromLight);
      coneAttenuation = smoothstep(
        uLocalLightDirectionCone[i].w,
        min(1.0, uLocalLightDirectionCone[i].w + 0.08),
        cone
      );
    }
    float phase = henyeyGreenstein(dot(-rayDirection, lightDirection), uAnisotropy);
    result += uLocalLightColorIntensity[i].rgb *
      uLocalLightColorIntensity[i].w * attenuation * coneAttenuation * phase;
  }
  return result;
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
    float directionalVisibility = volumetricDirectionalVisibility(worldPosition);
    vec3 directionalScatter = uLightColor * phase * directionalVisibility;
    vec3 localScatter = evaluateLocalVolumetricLights(worldPosition, rayDirection);
    vec3 incidentLight = uFogColor + directionalScatter + localScatter;
    scattering += incidentLight * inScatter;
    transmittance *= sampleTransmittance;
    if (transmittance < 0.015) break;
  }

  vec3 result = sceneColor.rgb * transmittance + scattering;
  gl_FragColor = vec4(max(result, vec3(0.0)), sceneColor.a);
}
`;

const temporalFragmentShader = `
precision highp float;
uniform sampler2D tCurrentFog;
uniform sampler2D tHistoryFog;
uniform sampler2D tHistoryDepth;
uniform sampler2D tDepth;
uniform mat4 uInverseProjection;
uniform mat4 uCameraWorld;
uniform mat4 uView;
uniform mat4 uPreviousView;
uniform mat4 uPreviousViewProjection;
uniform float uMaxDistance;
uniform float uHistoryWeight;
uniform int uHistoryValid;
in vec2 vUv;
layout(location = 0) out vec4 outFog;
layout(location = 1) out vec4 outDepth;
vec3 reconstructViewPosition(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPosition = uInverseProjection * clip;
  return viewPosition.xyz / max(abs(viewPosition.w), 0.000001);
}
void main() {
  vec4 current = texture(tCurrentFog, vUv);
  float depth = texture(tDepth, vUv).r;
  vec3 viewPosition = reconstructViewPosition(vUv, min(depth, 0.9999));
  vec3 worldPosition = (uCameraWorld * vec4(viewPosition, 1.0)).xyz;
  float currentDepth = depth >= 0.999999 ? uMaxDistance : max(-viewPosition.z, 0.0);
  if (depth >= 0.999999) {
    vec3 cameraPosition = (uCameraWorld * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    vec3 worldRay = normalize(worldPosition - cameraPosition);
    worldPosition = cameraPosition + worldRay * uMaxDistance;
  }
  vec4 previousViewPosition = uPreviousView * vec4(worldPosition, 1.0);
  vec4 previousClip = uPreviousViewProjection * vec4(worldPosition, 1.0);
  vec2 previousUv = previousClip.xy / max(abs(previousClip.w), 0.000001) * 0.5 + 0.5;
  bool inside = previousClip.w > 0.0 && all(greaterThan(previousUv, vec2(0.001))) && all(lessThan(previousUv, vec2(0.999)));
  float historyDepth = inside ? texture(tHistoryDepth, previousUv).r : 0.0;
  float expectedPreviousDepth = depth >= 0.999999 ? uMaxDistance : max(-previousViewPosition.z, 0.0);
  float tolerance = max(0.03, expectedPreviousDepth * 0.018);
  bool depthMatches = abs(historyDepth - expectedPreviousDepth) <= tolerance;
  vec4 result = current;
  if (uHistoryValid == 1 && inside && depthMatches) {
    vec4 history = texture(tHistoryFog, previousUv);
    vec3 neighborhoodMin = current.rgb;
    vec3 neighborhoodMax = current.rgb;
    vec2 texel = 1.0 / max(vec2(textureSize(tCurrentFog, 0)), vec2(1.0));
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 sampleColor = texture(tCurrentFog, clamp(vUv + vec2(float(x), float(y)) * texel, vec2(0.0), vec2(1.0))).rgb;
        neighborhoodMin = min(neighborhoodMin, sampleColor);
        neighborhoodMax = max(neighborhoodMax, sampleColor);
      }
    }
    history.rgb = clamp(history.rgb, neighborhoodMin - vec3(0.025), neighborhoodMax + vec3(0.025));
    float confidence = 1.0 - smoothstep(tolerance * 0.35, tolerance, abs(historyDepth - expectedPreviousDepth));
    float weight = clamp(uHistoryWeight * confidence, 0.0, 0.94);
    result = vec4(mix(current.rgb, history.rgb, weight), mix(current.a, history.a, weight));
  }
  outFog = result;
  outDepth = vec4(currentDepth, 0.0, 0.0, 1.0);
}
`;

const copyFragmentShader = `
uniform sampler2D tInput;
in vec2 vUv;
out vec4 outColor;
void main() { outColor = texture(tInput, vUv); }
`;

/**
 * Depth-aware screen-space volumetric fog approximation. It ray-marches the
 * camera-to-depth segment with height density and Henyey-Greenstein phase
 * scattering. It requires the deferred depth buffer and is not a froxel or
 * volumetric lighting supports local point/spot scattering and cascaded directional
 * shadow sampling when valid shadow depth textures are available.
 */
export class VolumetricFogPass extends Pass {
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly temporalMaterial: THREE.ShaderMaterial;
  private readonly temporalQuad: FullScreenQuad;
  private readonly copyMaterial: THREE.ShaderMaterial;
  private readonly copyQuad: FullScreenQuad;
  private readonly settings: VolumetricFogSettings;
  private frameIndex = 0;
  private historyTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private historyReadIndex = 0;
  private historyIsValid = false;
  private historyWeight = 0.86;
  private width = 0;
  private height = 0;
  private previousView = new THREE.Matrix4();
  private previousViewProjection = new THREE.Matrix4();
  private previousCameraPosition = new THREE.Vector3();
  private previousCameraQuaternion = new THREE.Quaternion();
  private previousProjection = new THREE.Matrix4();
  private readonly cameraQuaternionScratch = new THREE.Quaternion();
  private disposed = false;
  private readonly cameraPositionScratch = new THREE.Vector3();
  private readonly towardCameraScratch = new THREE.Vector3();
  private readonly localLightCandidatePool: Array<{
    light: THREE.PointLight | THREE.SpotLight;
    position: THREE.Vector3;
    direction: THREE.Vector3;
    distanceSquared: number;
    score: number;
  }> = [];
  private readonly activeLocalLightCandidates: typeof this.localLightCandidatePool = [];

  constructor(
    private readonly gBuffer: DeferredGBuffer,
    private readonly camera: THREE.Camera,
    settings: Partial<VolumetricFogSettings> = {},
    private readonly scene?: THREE.Scene,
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
        uView: { value: new THREE.Matrix4() },
        uLocalLightCount: { value: 0 },
        uLocalLightPositionRange: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uLocalLightColorIntensity: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uLocalLightDirectionCone: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uLocalLightType: { value: new Array<number>(4).fill(0) },
        uVolumetricShadowMap0: { value: null },
        uVolumetricShadowMap1: { value: null },
        uVolumetricShadowMap2: { value: null },
        uVolumetricShadowMap3: { value: null },
        uVolumetricShadowMatrix: { value: Array.from({ length: 4 }, () => new THREE.Matrix4()) },
        uVolumetricCascadeRanges: { value: Array.from({ length: 4 }, () => new THREE.Vector2()) },
        uVolumetricShadowMapSizes: { value: Array.from({ length: 4 }, () => new THREE.Vector2(1, 1)) },
        uVolumetricShadowParams: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uVolumetricShadowCascadeCount: { value: 0 },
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
    this.temporalMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tCurrentFog: { value: null }, tHistoryFog: { value: null },
        tHistoryDepth: { value: null }, tDepth: { value: null },
        uInverseProjection: { value: new THREE.Matrix4() },
        uCameraWorld: { value: new THREE.Matrix4() }, uView: { value: new THREE.Matrix4() },
        uPreviousView: { value: new THREE.Matrix4() },
        uPreviousViewProjection: { value: new THREE.Matrix4() },
        uMaxDistance: { value: this.settings.maxDistance },
        uHistoryWeight: { value: this.historyWeight }, uHistoryValid: { value: 0 },
      },
      vertexShader, fragmentShader: temporalFragmentShader,
      depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.temporalQuad = new FullScreenQuad(this.temporalMaterial);
    this.copyMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: { tInput: { value: null } },
      vertexShader, fragmentShader: copyFragmentShader,
      depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.copyQuad = new FullScreenQuad(this.copyMaterial);
  }

  /** Synchronizes aerial scattering with the active atmospheric sun without per-frame allocations. */
  setAtmosphereLighting(
    skyColor: THREE.Color,
    sunColor: THREE.Color,
    sunDirection: THREE.Vector3,
  ): void {
    if (![sunDirection.x, sunDirection.y, sunDirection.z].every(Number.isFinite) ||
        sunDirection.lengthSq() < 1e-8) {
      throw new RangeError('Atmospheric volumetric light direction must be finite and non-zero.');
    }
    const previousSky = this.material.uniforms.uFogColor.value as THREE.Color;
    const previousSun = this.material.uniforms.uLightColor.value as THREE.Color;
    const previousDirection = this.material.uniforms.uLightDirection.value as THREE.Vector3;
    const skyDelta = Math.max(Math.abs(previousSky.r - skyColor.r), Math.abs(previousSky.g - skyColor.g), Math.abs(previousSky.b - skyColor.b));
    const sunDelta = Math.max(Math.abs(previousSun.r - sunColor.r), Math.abs(previousSun.g - sunColor.g), Math.abs(previousSun.b - sunColor.b));
    const directionDot = previousDirection.lengthSq() > 1e-8
      ? previousDirection.dot(sunDirection) / (previousDirection.length() * sunDirection.length())
      : -1;
    if (skyDelta > 0.025 || sunDelta > 0.04 || directionDot < 0.9998) this.invalidateHistory();
    previousSky.copy(skyColor);
    previousSun.copy(sunColor);
    previousDirection.copy(sunDirection).normalize();
    if (this.settings.color instanceof THREE.Color) this.settings.color.copy(skyColor);
    else this.settings.color = skyColor.clone();
    if (this.settings.lightColor instanceof THREE.Color) this.settings.lightColor.copy(sunColor);
    else this.settings.lightColor = sunColor.clone();
    this.settings.lightDirection.copy(sunDirection).normalize();
  }

  get currentSampleCount(): number { return this.settings.samples; }
  get currentHistoryWeight(): number { return this.historyWeight; }
  get hasValidHistory(): boolean { return this.historyIsValid; }

  setQuality(quality: 'mobile' | 'balanced' | 'high'): void {
    if (quality !== 'mobile' && quality !== 'balanced' && quality !== 'high') throw new RangeError('Unknown volumetric quality profile.');
    const samples = quality === 'high' ? 48 : quality === 'balanced' ? 24 : 12;
    const historyWeight = quality === 'high' ? 0.9 : quality === 'balanced' ? 0.84 : 0.68;
    if (samples !== this.settings.samples || historyWeight !== this.historyWeight) this.invalidateHistory();
    this.settings.samples = samples;
    this.historyWeight = historyWeight;
    this.material.uniforms.uSampleCount.value = samples;
    this.temporalMaterial.uniforms.uHistoryWeight.value = historyWeight;
  }

  setHistoryWeight(weight: number): void {
    if (!Number.isFinite(weight) || weight < 0 || weight > 0.94) throw new RangeError('Volumetric history weight must be in [0, 0.94].');
    if (weight !== this.historyWeight) this.invalidateHistory();
    this.historyWeight = weight;
    this.temporalMaterial.uniforms.uHistoryWeight.value = weight;
  }

  invalidateHistory(): void { this.historyIsValid = false; }

  /** Adjusts ray-march work under the shared frame budget. */
  setBudgetSamples(samples: number): void {
    if (!Number.isInteger(samples) || samples < 8 || samples > 48) {
      throw new RangeError('Volumetric fog budget samples must be an integer from 8 to 48.');
    }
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
    this.temporalMaterial.uniforms.uMaxDistance.value = next.maxDistance;
    this.invalidateHistory();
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
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
      throw new RangeError('Volumetric fog target dimensions must be finite and non-negative.');
    }
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    this.material.uniforms.uResolution.value.set(nextWidth, nextHeight);
    if (nextWidth === this.width && nextHeight === this.height) return;
    this.historyTargets?.[0].dispose();
    this.historyTargets?.[1].dispose();
    const createHistory = (name: string): THREE.WebGLRenderTarget => {
      const target = new THREE.WebGLRenderTarget(nextWidth, nextHeight, {
        count: 2, format: THREE.RGBAFormat, type: THREE.HalfFloatType,
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
        depthBuffer: false, stencilBuffer: false,
      });
      target.textures[0].name = name + ' Fog Radiance';
      target.textures[0].minFilter = THREE.LinearFilter;
      target.textures[0].magFilter = THREE.LinearFilter;
      target.textures[1].name = name + ' Previous View Depth';
      target.textures[1].minFilter = THREE.NearestFilter;
      target.textures[1].magFilter = THREE.NearestFilter;
      target.textures.forEach(texture => { texture.colorSpace = THREE.NoColorSpace; });
      return target;
    };
    this.historyTargets = [createHistory('Aether Volumetric History A'), createHistory('Aether Volumetric History B')];
    this.width = nextWidth;
    this.height = nextHeight;
    this.historyReadIndex = 0;
    this.invalidateHistory();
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
    this.material.uniforms.uView.value.copy(this.camera.matrixWorldInverse);
    this.updateVolumetricLighting();
    this.material.uniforms.uFrameIndex.value = this.frameIndex++ % 4096;
    this.temporalMaterial.uniforms.tDepth.value = depthTexture;
    this.temporalMaterial.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);
    this.temporalMaterial.uniforms.uCameraWorld.value.copy(this.camera.matrixWorld);
    this.temporalMaterial.uniforms.uView.value.copy(this.camera.matrixWorldInverse);
    this.temporalMaterial.uniforms.uPreviousView.value.copy(this.previousView);
    this.temporalMaterial.uniforms.uPreviousViewProjection.value.copy(this.previousViewProjection);
    this.temporalMaterial.uniforms.uMaxDistance.value = this.settings.maxDistance;
    const cameraPosition = this.camera.getWorldPosition(this.cameraPositionScratch);
    this.camera.getWorldQuaternion(this.cameraQuaternionScratch);
    if (this.historyIsValid) {
      const moved = cameraPosition.distanceTo(this.previousCameraPosition);
      const rotated = this.cameraQuaternionScratch.angleTo(this.previousCameraQuaternion);
      if (moved > 8 || rotated > 0.75 || !this.previousProjection.equals(this.camera.projectionMatrix)) this.invalidateHistory();
    }
    this.temporalMaterial.uniforms.uHistoryValid.value = this.historyIsValid ? 1 : 0;
    if (!this.historyTargets) this.setSize(readBuffer.width, readBuffer.height);
    const readIndex = this.historyReadIndex;
    const writeIndex = 1 - readIndex;
    const historyRead = this.historyTargets![readIndex];
    const historyWrite = this.historyTargets![writeIndex];
    renderer.setRenderTarget(writeBuffer);
    if (this.clear) renderer.clear();
    this.quad.render(renderer);
    this.temporalMaterial.uniforms.tCurrentFog.value = writeBuffer.texture;
    this.temporalMaterial.uniforms.tHistoryFog.value = historyRead.textures[0];
    this.temporalMaterial.uniforms.tHistoryDepth.value = historyRead.textures[1];
    renderer.setRenderTarget(historyWrite);
    renderer.clear(true, false, false);
    this.temporalQuad.render(renderer);
    this.copyMaterial.uniforms.tInput.value = historyWrite.textures[0];
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.copyQuad.render(renderer);
    this.historyReadIndex = writeIndex;
    this.historyIsValid = true;
    this.previousView.copy(this.camera.matrixWorldInverse);
    this.previousViewProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.previousCameraPosition.copy(cameraPosition);
    this.previousCameraQuaternion.copy(this.cameraQuaternionScratch);
    this.previousProjection.copy(this.camera.projectionMatrix);
  }

  private updateVolumetricLighting(): void {
    const positions = this.material.uniforms.uLocalLightPositionRange.value as THREE.Vector4[];
    const colors = this.material.uniforms.uLocalLightColorIntensity.value as THREE.Vector4[];
    const directions = this.material.uniforms.uLocalLightDirectionCone.value as THREE.Vector4[];
    const types = this.material.uniforms.uLocalLightType.value as number[];
    const shadowUniforms = [
      this.material.uniforms.uVolumetricShadowMap0,
      this.material.uniforms.uVolumetricShadowMap1,
      this.material.uniforms.uVolumetricShadowMap2,
      this.material.uniforms.uVolumetricShadowMap3,
    ];
    const shadowMatrices = this.material.uniforms.uVolumetricShadowMatrix.value as THREE.Matrix4[];
    const shadowRanges = this.material.uniforms.uVolumetricCascadeRanges.value as THREE.Vector2[];
    const shadowSizes = this.material.uniforms.uVolumetricShadowMapSizes.value as THREE.Vector2[];
    const shadowParams = this.material.uniforms.uVolumetricShadowParams.value as THREE.Vector4[];
    for (let i = 0; i < 4; i++) {
      positions[i].set(0, 0, 0, 0);
      colors[i].set(0, 0, 0, 0);
      directions[i].set(0, 0, -1, 1);
      types[i] = 0;
      shadowUniforms[i].value = null;
      shadowMatrices[i].identity();
      shadowRanges[i].set(0, 0);
      shadowSizes[i].set(1, 1);
      shadowParams[i].set(0, 0, 0, 0);
    }

    const cameraPosition = this.camera.getWorldPosition(this.cameraPositionScratch);
    const localLights = this.activeLocalLightCandidates;
    localLights.length = 0;
    let candidateIndex = 0;
    const cascades: Array<{
      index: number;
      texture: THREE.Texture;
      matrix: THREE.Matrix4;
      near: number;
      far: number;
      size: THREE.Vector2;
      bias: number;
      radius: number;
      intensity: number;
    }> = [];
    let hasCSM = false;

    this.scene?.traverseVisible(object => {
      const light = object as THREE.Light & {
        isPointLight?: boolean;
        isSpotLight?: boolean;
        distance?: number;
        decay?: number;
        angle?: number;
        penumbra?: number;
        target?: THREE.Object3D;
      };
      if (light.userData.aetherCSMCascade) {
        hasCSM = true;
        const index = Number(light.userData.aetherCascadeIndex);
        const shadow = (light as THREE.DirectionalLight).shadow;
        const depthTexture = shadow?.map?.depthTexture;
        if (depthTexture && depthTexture.compareFunction !== null &&
            Number.isInteger(index) && index >= 0 && index < 4) {
          cascades.push({
            index,
            texture: depthTexture,
            matrix: shadow.matrix.clone(),
            near: Number(light.userData.aetherCascadeNear) || 0,
            far: Number(light.userData.aetherCascadeFar) || this.settings.maxDistance,
            size: shadow.mapSize.clone(),
            bias: shadow.bias,
            radius: shadow.radius,
            intensity: shadow.intensity,
          });
        }
        return;
      }
      if (!light.isPointLight && !light.isSpotLight) return;
      const local = light as THREE.PointLight | THREE.SpotLight;
      let candidate = this.localLightCandidatePool[candidateIndex];
      if (!candidate) {
        candidate = {
          light: local,
          position: new THREE.Vector3(),
          direction: new THREE.Vector3(),
          distanceSquared: 0,
          score: 0,
        };
        this.localLightCandidatePool.push(candidate);
      }
      candidateIndex++;
      candidate.light = local;
      local.getWorldPosition(candidate.position);
      candidate.distanceSquared = candidate.position.distanceToSquared(cameraPosition);
      const distance = Math.sqrt(candidate.distanceSquared);
      const range = local.distance > 0 ? local.distance : this.settings.maxDistance;
      const normalizedDistance = distance / Math.max(range, 0.001);
      const rangeFalloff = Math.pow(Math.max(1 - Math.pow(normalizedDistance, 4), 0), 2);
      const physicalAttenuation = rangeFalloff /
        Math.max(1 + candidate.distanceSquared * 0.025, 1);
      let coneContribution = 1;
      if ((local as THREE.SpotLight).isSpotLight) {
        const spot = local as THREE.SpotLight;
        spot.getWorldDirection(candidate.direction).normalize();
        const towardCamera = this.towardCameraScratch.copy(cameraPosition).sub(candidate.position);
        const distanceToCamera = Math.max(towardCamera.length(), 0.001);
        towardCamera.multiplyScalar(1 / distanceToCamera);
        const outer = Math.cos(spot.angle);
        const inner = Math.cos(spot.angle * (1 - spot.penumbra));
        coneContribution = THREE.MathUtils.smoothstep(
          candidate.direction.dot(towardCamera), outer, inner,
        );
      }
      const luminance = local.color.r * 0.2126 + local.color.g * 0.7152 + local.color.b * 0.0722;
      candidate.score = Math.max(local.intensity, 0) * Math.max(luminance, 0) *
        physicalAttenuation * coneContribution;
      localLights.push(candidate);
    });

    localLights.sort((a, b) => b.score - a.score || a.distanceSquared - b.distanceSquared);
    const localCount = Math.min(4, localLights.length);
    for (let i = 0; i < localCount; i++) {
      const entry = localLights[i];
      const light = entry.light;
      const range = light.distance > 0 ? light.distance : this.settings.maxDistance;
      positions[i].set(entry.position.x, entry.position.y, entry.position.z, range);
      colors[i].set(light.color.r, light.color.g, light.color.b, light.intensity);
      if ((light as THREE.SpotLight).isSpotLight) {
        const spot = light as THREE.SpotLight;
        const direction = spot.getWorldDirection(entry.direction).normalize();
        directions[i].set(direction.x, direction.y, direction.z, Math.cos(spot.angle));
        types[i] = 1;
      } else {
        types[i] = 0;
      }
    }
    this.material.uniforms.uLocalLightCount.value = localCount;

    if (!hasCSM) {
      this.scene?.traverseVisible(object => {
        const light = object as THREE.DirectionalLight;
        if (!light.isDirectionalLight || !light.castShadow) return;
        const depthTexture = light.shadow.map?.depthTexture;
        if (!depthTexture || depthTexture.compareFunction === null) return;
        cascades.push({
          index: 0,
          texture: depthTexture,
          matrix: light.shadow.matrix.clone(),
          near: 0,
          far: this.settings.maxDistance,
          size: light.shadow.mapSize.clone(),
          bias: light.shadow.bias,
          radius: light.shadow.radius,
          intensity: light.shadow.intensity,
        });
      });
    }

    cascades.sort((a, b) => a.index - b.index);
    const shadowCount = Math.min(4, cascades.length);
    for (let i = 0; i < shadowCount; i++) {
      const cascade = cascades[i];
      shadowUniforms[i].value = cascade.texture;
      shadowMatrices[i].copy(cascade.matrix);
      shadowRanges[i].set(cascade.near, cascade.far);
      shadowSizes[i].copy(cascade.size);
      shadowParams[i].set(cascade.bias, cascade.radius, cascade.intensity, 0);
    }
    this.material.uniforms.uVolumetricShadowCascadeCount.value = shadowCount;
  }

  override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.historyTargets?.[0].dispose();
    this.historyTargets?.[1].dispose();
    this.historyTargets = null;
    this.material.dispose();
    this.quad.dispose();
    this.temporalMaterial.dispose();
    this.temporalQuad.dispose();
    this.copyMaterial.dispose();
    this.copyQuad.dispose();
  }
}
