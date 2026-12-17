import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { DeferredGBuffer } from './DeferredGBuffer';

const giFragmentShader = `
uniform sampler2D tSceneColor;
uniform sampler2D tNormalRoughness;
uniform sampler2D tAlbedoMetalness;
uniform sampler2D tDepth;
uniform sampler2D tPreviousBounce;
uniform mat4 uProjection;
uniform mat4 uInverseProjection;
uniform int uRayCount;
uniform int uStepCount;
uniform float uMaxDistance;
uniform float uThickness;
uniform float uIntensity;
uniform float uBounceEnergy;
uniform float uFrameIndex;
uniform vec2 uResolution;
varying vec2 vUv;
const float PI = 3.141592653589793;
vec3 reconstructViewPosition(vec2 uv, float depth) {
  vec4 clipPosition = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPosition = uInverseProjection * clipPosition;
  return viewPosition.xyz / max(abs(viewPosition.w), 0.000001);
}
vec2 projectViewPosition(vec3 position) {
  vec4 clipPosition = uProjection * vec4(position, 1.0);
  return clipPosition.xy / max(abs(clipPosition.w), 0.000001) * 0.5 + 0.5;
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  float depth = texture2D(tDepth, vUv).x;
  vec4 normalRoughness = texture2D(tNormalRoughness, vUv);
  vec4 albedoMetalness = texture2D(tAlbedoMetalness, vUv);
  if (depth >= 0.999999 || normalRoughness.a <= 0.0 || uIntensity <= 0.0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  float metalness = clamp(albedoMetalness.a, 0.0, 1.0);
  if (metalness >= 0.92) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec3 surfacePosition = reconstructViewPosition(vUv, depth);
  vec3 normal = normalize(normalRoughness.xyz * 2.0 - 1.0);
  vec3 helperAxis = abs(normal.z) < 0.95 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 tangent = normalize(cross(helperAxis, normal));
  vec3 bitangent = normalize(cross(normal, tangent));
  float noise = fract(hash12(floor(vUv * uResolution)) +
    uFrameIndex * 0.7548776662466927);
  vec3 accumulatedRadiance = vec3(0.0);
  for (int rayIndex = 0; rayIndex < 8; rayIndex++) {
    if (rayIndex >= uRayCount) break;
    float sampleU = (float(rayIndex) + 0.5) / float(max(uRayCount, 1));
    float sampleV = fract(float(rayIndex) * 0.61803398875 + noise);
    float phi = 2.0 * PI * sampleV;
    float radial = sqrt(sampleU);
    float height = sqrt(max(1.0 - sampleU, 0.0));
    vec3 rayDirection = normalize(
      tangent * (cos(phi) * radial) +
      bitangent * (sin(phi) * radial) +
      normal * height
    );
    vec3 rayOrigin = surfacePosition + normal * 0.035 + rayDirection * 0.025;
    for (int stepIndex = 0; stepIndex < 16; stepIndex++) {
      if (stepIndex >= uStepCount) break;
      float stepRatio = (float(stepIndex) + 1.0) / float(max(uStepCount, 1));
      float rayDistance = 0.06 + uMaxDistance * pow(stepRatio, 1.35);
      vec3 rayPosition = rayOrigin + rayDirection * rayDistance;
      if (rayPosition.z >= -0.02) break;
      vec2 sampleUv = projectViewPosition(rayPosition);
      if (sampleUv.x <= 0.002 || sampleUv.x >= 0.998 ||
          sampleUv.y <= 0.002 || sampleUv.y >= 0.998) break;
      float sceneDepth = texture2D(tDepth, sampleUv).x;
      if (sceneDepth < 0.999999) {
        vec3 scenePosition = reconstructViewPosition(sampleUv, sceneDepth);
        float separation = scenePosition.z - rayPosition.z;
        float thickness = uThickness + rayDistance * 0.012;
        if (separation >= -thickness * 0.35 && separation <= thickness) {
          vec3 hitNormal = normalize(texture2D(tNormalRoughness, sampleUv).xyz * 2.0 - 1.0);
          float hitFacing = max(dot(hitNormal, -rayDirection), 0.0);
          if (hitFacing > 0.04) {
            float edgeDistance = min(min(sampleUv.x, 1.0 - sampleUv.x),
                                     min(sampleUv.y, 1.0 - sampleUv.y));
            float edgeFade = smoothstep(0.0, 0.1, edgeDistance);
            float distanceFade = 1.0 - smoothstep(uMaxDistance * 0.65, uMaxDistance, rayDistance);
            float confidence = hitFacing * edgeFade * distanceFade;
            vec3 sampleRadiance = texture2D(tSceneColor, sampleUv).rgb;
            if (uBounceEnergy > 0.0) {
              sampleRadiance += texture2D(tPreviousBounce, sampleUv).rgb *
                (uBounceEnergy / max(uIntensity, 0.001));
            }
            accumulatedRadiance += sampleRadiance * confidence;
            break;
          }
        }
      }
    }
  }
  vec3 diffuseAlbedo = max(albedoMetalness.rgb, vec3(0.0)) * (1.0 - metalness);
  vec3 indirectRadiance = accumulatedRadiance / float(max(uRayCount, 1));
  indirectRadiance *= diffuseAlbedo * uIntensity;
  float luminance = dot(indirectRadiance, vec3(0.2126, 0.7152, 0.0722));
  if (luminance > 1.25) indirectRadiance *= 1.25 / luminance;
  gl_FragColor = vec4(max(indirectRadiance, vec3(0.0)), 1.0);
}
`;

const combineGIFragmentShader = `
uniform sampler2D tBounce0;
uniform sampler2D tBounce1;
uniform int uBounceCount;
varying vec2 vUv;
void main() {
  vec3 indirect = texture2D(tBounce0, vUv).rgb;
  if (uBounceCount > 1) indirect += texture2D(tBounce1, vUv).rgb;
  gl_FragColor = vec4(max(indirect, vec3(0.0)), 1.0);
}
`;

const temporalVertexShader = `
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const temporalFragmentShader = `
precision highp float;
uniform sampler2D tCurrentGI;
uniform sampler2D tHistoryGI;
uniform sampler2D tHistoryNormal;
uniform sampler2D tMotionVectors;
uniform int uMotionVectorsValid;
uniform sampler2D tNormalRoughness;
uniform sampler2D tDepth;
uniform mat4 uInverseProjection;
uniform mat4 uCameraWorld;
uniform mat4 uPreviousView;
uniform mat4 uPreviousViewProjection;
uniform vec2 uResolution;
uniform float uHistoryWeight;
uniform int uHistoryValid;
in vec2 vUv;
layout(location = 0) out vec4 outRadiance;
layout(location = 1) out vec4 outWorldNormal;

vec3 reconstructViewPosition(vec2 uv, float depth) {
  vec4 clipPosition = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPosition = uInverseProjection * clipPosition;
  return viewPosition.xyz / max(abs(viewPosition.w), 0.000001);
}
vec3 rgbToYCoCg(vec3 c) {
  return vec3(c.r * 0.25 + c.g * 0.5 + c.b * 0.25,
              c.r * 0.5 - c.b * 0.5,
             -c.r * 0.25 + c.g * 0.5 - c.b * 0.25);
}
vec3 yCoCgToRgb(vec3 c) {
  return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}
float linearViewDepth(vec2 uv, float depth) {
  vec4 clipPosition = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPosition = uInverseProjection * clipPosition;
  return abs(viewPosition.z / max(abs(viewPosition.w), 0.000001));
}
vec3 spatialDenoise(vec2 uv, float centerLinearDepth, vec3 centerNormal) {
  vec2 texel = 1.0 / max(uResolution, vec2(1.0));
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  float depthSigma = max(0.015, centerLinearDepth * 0.02);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 sampleUv = clamp(
        uv + vec2(float(x), float(y)) * texel,
        texel * 0.5,
        vec2(1.0) - texel * 0.5
      );
      float sampleDepth = texture(tDepth, sampleUv).r;
      if (sampleDepth >= 0.999999) continue;
      float sampleLinearDepth = linearViewDepth(sampleUv, sampleDepth);
      vec3 sampleNormal = normalize(texture(tNormalRoughness, sampleUv).xyz * 2.0 - 1.0);
      float depthWeight = exp(-abs(sampleLinearDepth - centerLinearDepth) / depthSigma);
      float normalWeight = pow(max(dot(centerNormal, sampleNormal), 0.0), 24.0);
      float spatialWeight = (x == 0 && y == 0) ? 1.0 : 0.5;
      float weight = depthWeight * normalWeight * spatialWeight;
      sum += texture(tCurrentGI, sampleUv).rgb * weight;
      weightSum += weight;
    }
  }
  return weightSum > 0.0001 ? sum / weightSum : texture(tCurrentGI, uv).rgb;
}
void main() {
  float depth = texture(tDepth, vUv).r;
  vec4 normalRoughness = texture(tNormalRoughness, vUv);
  if (depth >= 0.999999 || normalRoughness.a <= 0.0) {
    outRadiance = vec4(0.0);
    outWorldNormal = vec4(0.5, 0.5, 1.0, 0.0);
    return;
  }

  vec3 viewPosition = reconstructViewPosition(vUv, depth);
  vec3 worldPosition = (uCameraWorld * vec4(viewPosition, 1.0)).xyz;
  vec3 viewNormal = normalize(normalRoughness.xyz * 2.0 - 1.0);
  vec3 worldNormal = normalize(mat3(uCameraWorld) * viewNormal);
  float currentLinearDepth = max(-viewPosition.z, 0.0);
  vec3 currentGI = spatialDenoise(vUv, currentLinearDepth, viewNormal);

  vec3 accumulatedGI = currentGI;
  if (uHistoryValid == 1) {
    vec4 previousClip = uPreviousViewProjection * vec4(worldPosition, 1.0);
    vec4 motionData = texture(tMotionVectors, vUv);
    bool hasObjectMotion = uMotionVectorsValid == 1 && motionData.a > 0.5;
    vec2 cameraReprojectedUv = previousClip.xy / max(abs(previousClip.w), 0.000001) * 0.5 + 0.5;
    vec2 previousUv = hasObjectMotion ? vUv - motionData.xy : cameraReprojectedUv;
    float cameraReprojectedDepth = -(uPreviousView * vec4(worldPosition, 1.0)).z;
    float previousViewDepth = hasObjectMotion ? motionData.z : cameraReprojectedDepth;
    bool inside = (hasObjectMotion || previousClip.w > 0.0) &&
      previousUv.x > 0.002 && previousUv.x < 0.998 &&
      previousUv.y > 0.002 && previousUv.y < 0.998;
    if (inside) {
      vec4 previousGI = texture(tHistoryGI, previousUv);
      vec4 previousNormalData = texture(tHistoryNormal, previousUv);
      vec3 previousNormal = normalize(previousNormalData.xyz * 2.0 - 1.0);
      float depthTolerance = max(0.035, previousViewDepth * 0.018);
      float depthError = abs(previousGI.a - previousViewDepth);
      float normalAgreement = dot(previousNormal, worldNormal);
      bool depthMatches = previousGI.a > 0.0 && depthError <= depthTolerance;
      bool normalMatches = previousNormalData.a > 0.5 && normalAgreement >= 0.88;
      if (depthMatches && normalMatches) {
        vec3 neighborhoodMin = vec3(1e6);
        vec3 neighborhoodMax = vec3(-1e6);
        vec3 neighborhoodMean = vec3(0.0);
        vec3 neighborhoodSecondMoment = vec3(0.0);
        float neighborhoodCount = 0.0;
        vec2 texel = 1.0 / max(uResolution, vec2(1.0));
        float sampleDepthTolerance = max(0.02, currentLinearDepth * 0.02);
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec2 sampleUv = clamp(
              vUv + vec2(float(x), float(y)) * texel,
              texel * 0.5,
              vec2(1.0) - texel * 0.5
            );
            float sampleDepth = texture(tDepth, sampleUv).r;
            vec4 sampleNormalData = texture(tNormalRoughness, sampleUv);
            if (sampleDepth >= 0.999999 || sampleNormalData.a <= 0.0 ||
                abs(linearViewDepth(sampleUv, sampleDepth) - currentLinearDepth) > sampleDepthTolerance) continue;
            vec3 sampleNormal = normalize(sampleNormalData.xyz * 2.0 - 1.0);
            if (dot(sampleNormal, viewNormal) < 0.82) continue;

            vec3 sampleColor = rgbToYCoCg(texture(tCurrentGI, sampleUv).rgb);
            neighborhoodMin = min(neighborhoodMin, sampleColor);
            neighborhoodMax = max(neighborhoodMax, sampleColor);
            neighborhoodMean += sampleColor;
            neighborhoodSecondMoment += sampleColor * sampleColor;
            neighborhoodCount += 1.0;
          }
        }
        neighborhoodCount = max(neighborhoodCount, 1.0);
        neighborhoodMean /= neighborhoodCount;
        vec3 variance = max(neighborhoodSecondMoment / neighborhoodCount -
          neighborhoodMean * neighborhoodMean, vec3(0.0));
        vec3 sigma = sqrt(variance);
        vec3 lower = max(neighborhoodMin, neighborhoodMean - 1.25 * sigma);
        vec3 upper = min(neighborhoodMax, neighborhoodMean + 1.25 * sigma);
        vec3 historyYCoCg = clamp(rgbToYCoCg(previousGI.rgb), lower, upper);
        vec3 clippedHistory = max(yCoCgToRgb(historyYCoCg), vec3(0.0));
        // Fade history continuously as reprojection approaches a depth or
        // normal discontinuity. Binary rejection alone causes visible shimmer
        // around thin geometry and moving disocclusion boundaries.
        float depthConfidence = 1.0 - smoothstep(
          depthTolerance * 0.35, depthTolerance, depthError
        );
        float normalConfidence = smoothstep(0.88, 0.98, normalAgreement);
        float neighborhoodConfidence = smoothstep(2.0, 6.0, neighborhoodCount);
        float motionConfidence = uMotionVectorsValid == 1
          ? (hasObjectMotion ? 1.0 - smoothstep(0.02, 0.14, length(motionData.xy)) * 0.35 : 0.18)
          : 1.0;
        float temporalConfidence = depthConfidence * normalConfidence *
          max(neighborhoodConfidence, 0.25) * motionConfidence;
        float effectiveHistoryWeight = clamp(
          uHistoryWeight * temporalConfidence, 0.0, 0.97
        );
        accumulatedGI = mix(currentGI, clippedHistory, effectiveHistoryWeight);
      }
    }
  }

  outRadiance = vec4(accumulatedGI, max(-viewPosition.z, 0.0));
  outWorldNormal = vec4(worldNormal * 0.5 + 0.5, 1.0);
}
`;

const compositeFragmentShader = `
uniform sampler2D tSceneColor;
uniform sampler2D tIndirectRadiance;
varying vec2 vUv;
void main() {
  vec4 sceneColor = texture2D(tSceneColor, vUv);
  vec3 indirect = texture2D(tIndirectRadiance, vUv).rgb;
  gl_FragColor = vec4(max(sceneColor.rgb + indirect, vec3(0.0)), sceneColor.a);
}
`;
const compositeVertexShader = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

function createBounceTarget(width: number, height: number, name: string): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(width, height, {
    format: THREE.RGBAFormat, type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: false, stencilBuffer: false,
  });
  target.texture.name = name;
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
}

function createHistoryTarget(width: number, height: number, name: string): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(width, height, {
    count: 2,
    format: THREE.RGBAFormat,
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  target.textures[0].name = name + ' Radiance + Linear Depth';
  target.textures[1].name = name + ' World Normal';
  target.textures.forEach(texture => { texture.colorSpace = THREE.NoColorSpace; });
  return target;
}

/**
 * Screen-space diffuse GI with temporal reprojection, YCoCg variance clipping,
 * and depth/normal-aware spatial denoising. Camera motion is reprojected in
 * world space; disoccluded pixels are rejected by depth and normal tests.
 * Animated objects do not yet provide per-object motion vectors.
 */
export class DeferredSSGIPass extends Pass {
  private readonly giMaterial: THREE.ShaderMaterial;
  private readonly giQuad: FullScreenQuad;
  private readonly combineGIMaterial: THREE.ShaderMaterial;
  private readonly combineGIQuad: FullScreenQuad;
  private readonly temporalMaterial: THREE.ShaderMaterial;
  private readonly temporalQuad: FullScreenQuad;
  private readonly compositeMaterial: THREE.ShaderMaterial;
  private readonly compositeQuad: FullScreenQuad;
  private currentGITarget: THREE.WebGLRenderTarget | null = null;
  private bounceTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private historyTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private historyReadIndex = 0;
  private historyIsValid = false;
  private disposed = false;
  private rays = 4;
  private steps = 8;
  private maxDistance = 3.5;
  private thickness = 0.14;
  private intensity = 0.16;
  private bounceCount = 2;
  private bounceEnergy = 0.35;
  private historyWeight = 0.88;
  private frameIndex = 0;
  private width = 0;
  private height = 0;
  private readonly previousView = new THREE.Matrix4();
  private readonly previousViewProjection = new THREE.Matrix4();
  private previousCameraPosition = new THREE.Vector3();
  private previousCameraQuaternion = new THREE.Quaternion();
  private previousProjection = new THREE.Matrix4();
  private readonly currentView = new THREE.Matrix4();
  private readonly currentViewProjection = new THREE.Matrix4();
  private readonly cameraPosition = new THREE.Vector3();
  private readonly cameraQuaternion = new THREE.Quaternion();

  constructor(
    private readonly gBuffer: DeferredGBuffer,
    private readonly camera: THREE.Camera,
  ) {
    super();
    this.giMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tSceneColor: { value: null },
        tNormalRoughness: { value: null },
        tAlbedoMetalness: { value: null },
        tDepth: { value: null },
        tPreviousBounce: { value: null },
        uProjection: { value: new THREE.Matrix4() },
        uInverseProjection: { value: new THREE.Matrix4() },
        uRayCount: { value: this.rays },
        uStepCount: { value: this.steps },
        uMaxDistance: { value: this.maxDistance },
        uThickness: { value: this.thickness },
        uIntensity: { value: this.intensity },
        uBounceEnergy: { value: 0 },
        uFrameIndex: { value: this.frameIndex },
        uResolution: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: compositeVertexShader,
      fragmentShader: giFragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.giQuad = new FullScreenQuad(this.giMaterial);

    this.combineGIMaterial = new THREE.ShaderMaterial({
      uniforms: { tBounce0: { value: null }, tBounce1: { value: null }, uBounceCount: { value: 1 } },
      vertexShader: compositeVertexShader,
      fragmentShader: combineGIFragmentShader,
      depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.combineGIQuad = new FullScreenQuad(this.combineGIMaterial);

    this.temporalMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tCurrentGI: { value: null },
        tHistoryGI: { value: null },
        tHistoryNormal: { value: null },
        tMotionVectors: { value: null },
        uMotionVectorsValid: { value: 0 },
        tNormalRoughness: { value: null },
        tDepth: { value: null },
        uInverseProjection: { value: new THREE.Matrix4() },
        uCameraWorld: { value: new THREE.Matrix4() },
        uPreviousView: { value: new THREE.Matrix4() },
        uPreviousViewProjection: { value: new THREE.Matrix4() },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uHistoryWeight: { value: this.historyWeight },
        uHistoryValid: { value: 0 },
      },
      vertexShader: temporalVertexShader,
      fragmentShader: temporalFragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.temporalQuad = new FullScreenQuad(this.temporalMaterial);

    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tSceneColor: { value: null },
        tIndirectRadiance: { value: null },
      },
      vertexShader: compositeVertexShader,
      fragmentShader: compositeFragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.compositeQuad = new FullScreenQuad(this.compositeMaterial);
  }

  get rayCount(): number { return this.rays; }
  get stepCount(): number { return this.steps; }
  get currentIntensity(): number { return this.intensity; }
  get currentBounceCount(): number { return this.bounceCount; }
  get currentBounceEnergy(): number { return this.bounceEnergy; }
  get currentHistoryWeight(): number { return this.historyWeight; }
  get hasValidHistory(): boolean { return this.historyIsValid; }

  setMotionVectorTexture(texture: THREE.Texture | null): void {
    this.temporalMaterial.uniforms.tMotionVectors.value = texture;
    this.temporalMaterial.uniforms.uMotionVectorsValid.value = texture ? 1 : 0;
  }

  setQuality(quality: 'mobile' | 'balanced' | 'high'): void {
    if (quality !== 'mobile' && quality !== 'balanced' && quality !== 'high') {
      throw new RangeError('Unknown SSGI quality profile.');
    }
    const nextRays = quality === 'high' ? 8 : quality === 'balanced' ? 4 : 2;
    const nextSteps = quality === 'high' ? 16 : quality === 'balanced' ? 8 : 5;
    const nextMaxDistance = quality === 'high' ? 5.0 : quality === 'balanced' ? 3.5 : 2.2;
    const nextThickness = quality === 'high' ? 0.1 : quality === 'balanced' ? 0.14 : 0.2;
    const nextIntensity = quality === 'high' ? 0.22 : quality === 'balanced' ? 0.16 : 0.1;
    const nextBounceCount = quality === 'mobile' ? 1 : 2;
    const nextBounceEnergy = quality === 'high' ? 0.55 : quality === 'balanced' ? 0.35 : 0;
    const nextHistoryWeight = quality === 'high' ? 0.93 : quality === 'balanced' ? 0.88 : 0.76;
    const settingsChanged =
      this.rays !== nextRays || this.steps !== nextSteps ||
      this.maxDistance !== nextMaxDistance || this.thickness !== nextThickness ||
      this.intensity !== nextIntensity || this.bounceCount !== nextBounceCount ||
      this.bounceEnergy !== nextBounceEnergy || this.historyWeight !== nextHistoryWeight;
    this.rays = nextRays;
    this.steps = nextSteps;
    this.maxDistance = nextMaxDistance;
    this.thickness = nextThickness;
    this.intensity = nextIntensity;
    this.bounceCount = nextBounceCount;
    this.bounceEnergy = nextBounceEnergy;
    this.historyWeight = nextHistoryWeight;
    if (settingsChanged) this.invalidateHistory();
    this.giMaterial.uniforms.uRayCount.value = this.rays;
    this.giMaterial.uniforms.uStepCount.value = this.steps;
    this.giMaterial.uniforms.uMaxDistance.value = this.maxDistance;
    this.giMaterial.uniforms.uThickness.value = this.thickness;
    this.giMaterial.uniforms.uIntensity.value = this.intensity;
    this.temporalMaterial.uniforms.uHistoryWeight.value = this.historyWeight;
  }

  setBounceSettings(count: number, energy: number): void {
    if (!Number.isInteger(count) || count < 1 || count > 2) throw new RangeError('SSGI bounce count must be 1 or 2.');
    if (!Number.isFinite(energy) || energy < 0 || energy > 0.75) throw new RangeError('SSGI bounce energy must be in [0, 0.75].');
    const nextEnergy = count === 1 ? 0 : energy;
    if (count !== this.bounceCount || nextEnergy !== this.bounceEnergy) this.invalidateHistory();
    this.bounceCount = count;
    this.bounceEnergy = nextEnergy;
  }

  setIntensity(intensity: number): void {
    if (!Number.isFinite(intensity)) throw new RangeError('SSGI intensity must be finite.');
    const nextIntensity = THREE.MathUtils.clamp(intensity, 0, 0.5);
    if (nextIntensity !== this.intensity) this.invalidateHistory();
    this.intensity = nextIntensity;
    this.giMaterial.uniforms.uIntensity.value = this.intensity;
  }

  setHistoryWeight(weight: number): void {
    if (!Number.isFinite(weight)) throw new RangeError('SSGI history weight must be finite.');
    this.historyWeight = THREE.MathUtils.clamp(weight, 0, 0.97);
    this.temporalMaterial.uniforms.uHistoryWeight.value = this.historyWeight;
  }

  /**
   * Applies a frame-budgeted sample count without invalidating temporal history.
   * The history path absorbs small sample-count changes through variance clipping.
   */
  setBudgetQuality(rayCount: number, stepCount: number, historyWeight: number): void {
    if (!Number.isInteger(rayCount) || rayCount < 2 || rayCount > 8) {
      throw new RangeError('SSGI budget rayCount must be an integer from 2 to 8.');
    }
    if (!Number.isInteger(stepCount) || stepCount < 5 || stepCount > 16) {
      throw new RangeError('SSGI budget stepCount must be an integer from 5 to 16.');
    }
    if (!Number.isFinite(historyWeight) || historyWeight < 0 || historyWeight > 0.97) {
      throw new RangeError('SSGI budget historyWeight must be in [0, 0.97].');
    }
    this.rays = rayCount;
    this.steps = stepCount;
    this.historyWeight = historyWeight;
    this.giMaterial.uniforms.uRayCount.value = rayCount;
    this.giMaterial.uniforms.uStepCount.value = stepCount;
    this.temporalMaterial.uniforms.uHistoryWeight.value = historyWeight;
  }

  invalidateHistory(): void {
    this.historyIsValid = false;
  }

  override setSize(width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
      throw new RangeError('SSGI render dimensions must be finite and non-negative.');
    }
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    this.giMaterial.uniforms.uResolution.value.set(nextWidth, nextHeight);
    this.temporalMaterial.uniforms.uResolution.value.set(nextWidth, nextHeight);
    if (nextWidth === this.width && nextHeight === this.height) return;
    this.currentGITarget?.dispose();
    this.bounceTargets?.[0].dispose();
    this.bounceTargets?.[1].dispose();
    this.historyTargets?.[0].dispose();
    this.historyTargets?.[1].dispose();
    this.width = nextWidth;
    this.height = nextHeight;
    this.currentGITarget = new THREE.WebGLRenderTarget(nextWidth, nextHeight, {
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.currentGITarget.texture.name = 'Aether SSGI Accumulated Bounce Radiance';
    this.currentGITarget.texture.colorSpace = THREE.NoColorSpace;
    this.bounceTargets = [createBounceTarget(nextWidth, nextHeight, 'Aether SSGI Bounce 0'), createBounceTarget(nextWidth, nextHeight, 'Aether SSGI Bounce 1')];
    this.historyTargets = [
      createHistoryTarget(nextWidth, nextHeight, 'Aether SSGI History A'),
      createHistoryTarget(nextWidth, nextHeight, 'Aether SSGI History B'),
    ];
    this.historyReadIndex = 0;
    this.invalidateHistory();
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    if (this.disposed || !this.gBuffer.supported || !this.currentGITarget || !this.bounceTargets || !this.historyTargets) return;
    const textures = this.gBuffer.textures;
    const depthTexture = this.gBuffer.depthTexture;
    if (textures.length < 3 || !depthTexture) return;

    this.camera.updateMatrixWorld(true);
    const cameraPosition = this.camera.getWorldPosition(this.cameraPosition);
    const cameraQuaternion = this.camera.getWorldQuaternion(this.cameraQuaternion);
    if (this.historyIsValid) {
      const translation = cameraPosition.distanceTo(this.previousCameraPosition);
      const rotation = cameraQuaternion.angleTo(this.previousCameraQuaternion);
      const projectionChanged = !this.previousProjection.equals(this.camera.projectionMatrix);
      if (translation > 8 || rotation > 0.75 || projectionChanged) this.invalidateHistory();
    }

    this.giMaterial.uniforms.uFrameIndex.value = this.frameIndex++ % 4096;
    this.giMaterial.uniforms.tSceneColor.value = readBuffer.texture;
    this.giMaterial.uniforms.tNormalRoughness.value = textures[1];
    this.giMaterial.uniforms.tAlbedoMetalness.value = textures[2];
    this.giMaterial.uniforms.tDepth.value = depthTexture;
    this.giMaterial.uniforms.uProjection.value.copy(this.camera.projectionMatrix);
    this.giMaterial.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);

    const bounce0 = this.bounceTargets[0];
    const bounce1 = this.bounceTargets[1];
    this.giMaterial.uniforms.tPreviousBounce.value = bounce1.texture;
    this.giMaterial.uniforms.uBounceEnergy.value = 0;
    renderer.setRenderTarget(bounce0);
    renderer.clear(true, false, false);
    this.giQuad.render(renderer);
    if (this.bounceCount > 1 && this.bounceEnergy > 0) {
      this.giMaterial.uniforms.tPreviousBounce.value = bounce0.texture;
      this.giMaterial.uniforms.uBounceEnergy.value = this.bounceEnergy;
      renderer.setRenderTarget(bounce1);
      renderer.clear(true, false, false);
      this.giQuad.render(renderer);
    }
    this.combineGIMaterial.uniforms.tBounce0.value = bounce0.texture;
    this.combineGIMaterial.uniforms.tBounce1.value = bounce1.texture;
    this.combineGIMaterial.uniforms.uBounceCount.value = this.bounceCount > 1 && this.bounceEnergy > 0 ? 2 : 1;
    renderer.setRenderTarget(this.currentGITarget);
    renderer.clear(true, false, false);
    this.combineGIQuad.render(renderer);

    const readHistory = this.historyTargets[this.historyReadIndex];
    const writeIndex = 1 - this.historyReadIndex;
    const writeHistory = this.historyTargets[writeIndex];
    const previousView = this.previousView;
    const previousViewProjection = this.previousViewProjection;
    const currentView = this.currentView.copy(this.camera.matrixWorld).invert();
    const currentViewProjection = this.currentViewProjection.multiplyMatrices(
      this.camera.projectionMatrix,
      currentView,
    );

    this.temporalMaterial.uniforms.tCurrentGI.value = this.currentGITarget.texture;
    this.temporalMaterial.uniforms.tHistoryGI.value = readHistory.textures[0];
    this.temporalMaterial.uniforms.tHistoryNormal.value = readHistory.textures[1];
    this.temporalMaterial.uniforms.tNormalRoughness.value = textures[1];
    this.temporalMaterial.uniforms.tDepth.value = depthTexture;
    this.temporalMaterial.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);
    this.temporalMaterial.uniforms.uCameraWorld.value.copy(this.camera.matrixWorld);
    this.temporalMaterial.uniforms.uPreviousView.value.copy(previousView);
    this.temporalMaterial.uniforms.uPreviousViewProjection.value.copy(previousViewProjection);
    this.temporalMaterial.uniforms.uHistoryValid.value = this.historyIsValid ? 1 : 0;

    renderer.setRenderTarget(writeHistory);
    renderer.clear(true, false, false);
    this.temporalQuad.render(renderer);

    this.compositeMaterial.uniforms.tSceneColor.value = readBuffer.texture;
    this.compositeMaterial.uniforms.tIndirectRadiance.value = writeHistory.textures[0];
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.compositeQuad.render(renderer);

    this.historyReadIndex = writeIndex;
    this.historyIsValid = true;
    this.previousView.copy(currentView);
    this.previousViewProjection.copy(currentViewProjection);
    this.previousCameraPosition.copy(cameraPosition);
    this.previousCameraQuaternion.copy(cameraQuaternion);
    this.previousProjection.copy(this.camera.projectionMatrix);
  }

  override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.currentGITarget?.dispose();
    this.bounceTargets?.[0].dispose();
    this.bounceTargets?.[1].dispose();
    this.historyTargets?.[0].dispose();
    this.historyTargets?.[1].dispose();
    this.giMaterial.dispose();
    this.combineGIMaterial.dispose();
    this.temporalMaterial.dispose();
    this.compositeMaterial.dispose();
    this.giQuad.dispose();
    this.combineGIQuad.dispose();
    this.temporalQuad.dispose();
    this.compositeQuad.dispose();
    this.currentGITarget = null;
    this.bounceTargets = null;
    this.historyTargets = null;
    this.invalidateHistory();
  }
}
