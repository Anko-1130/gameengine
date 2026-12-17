import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { DeferredGBuffer } from './DeferredGBuffer';

export const MAX_DEFERRED_LIGHTS = 8;
export function reflectionProbeInfluenceAtPosition(
  worldPosition: THREE.Vector3,
  center: THREE.Vector3,
  radius: number,
  boxHalfExtents: THREE.Vector3 | null = null,
): number {
  if (![worldPosition.x, worldPosition.y, worldPosition.z,
    center.x, center.y, center.z, radius].every(Number.isFinite) || radius <= 0) {
    throw new RangeError('Reflection probe influence inputs must be finite and radius must be positive.');
  }
  if (boxHalfExtents) {
    if (![boxHalfExtents.x, boxHalfExtents.y, boxHalfExtents.z]
      .every(value => Number.isFinite(value) && value > 0)) {
      throw new RangeError('Reflection probe box extents must be finite and positive.');
    }
    const ratio = Math.max(
      Math.abs(worldPosition.x - center.x) / boxHalfExtents.x,
      Math.abs(worldPosition.y - center.y) / boxHalfExtents.y,
      Math.abs(worldPosition.z - center.z) / boxHalfExtents.z,
    );
    return 1 - THREE.MathUtils.smoothstep(ratio, 0.82, 1);
  }
  const distanceRatio = worldPosition.distanceTo(center) / radius;
  const weight = 1 - THREE.MathUtils.smoothstep(distanceRatio, 0.55, 1);
  return weight * weight;
}


export const DEFERRED_LIGHTING_FRAGMENT_SHADER = `
uniform sampler2D tForwardColor;
uniform sampler2D tNormalRoughness;
uniform sampler2D tAlbedoMetalness;
uniform sampler2D tEmissive;
uniform sampler2D tFoliageSSSProfile;
uniform sampler2D tDepth;
uniform sampler2D uCloudShadowMap;
uniform float uCloudShadowWorldScale;
uniform float uCloudShadowStrength;
uniform mat4 uInverseProjection;
uniform mat4 uInverseView;
uniform int uLightCount;
uniform vec4 uLightPositionType[8];
uniform vec4 uLightColorIntensity[8];
uniform vec4 uLightDirectionCone[8];
uniform vec2 uLightDistanceDecay[8];
uniform float uLightPenumbra[8];
uniform float uLightUsesCSM[8];
uniform int uCSMCascadeCount;
uniform sampler2DShadow uCSMShadowMap0;
uniform sampler2DShadow uCSMShadowMap1;
uniform sampler2DShadow uCSMShadowMap2;
uniform sampler2DShadow uCSMShadowMap3;
uniform mat4 uCSMShadowMatrices[4];
uniform vec2 uCSMCascadeRanges[4];
uniform vec2 uCSMShadowMapSizes[4];
uniform vec4 uCSMShadowParams[4];
uniform sampler2DShadow uSpotShadowMap0;
uniform sampler2DShadow uSpotShadowMap1;
uniform sampler2DShadow uSpotShadowMap2;
uniform sampler2DShadow uSpotShadowMap3;
uniform mat4 uSpotShadowMatrices[4];
uniform vec2 uSpotShadowMapSizes[4];
uniform vec4 uSpotShadowParams[4];
uniform int uSpotShadowLightIndices[4];
uniform int uSpotShadowCount;
uniform vec4 uIrradianceProbePositionRadius[8];
uniform vec3 uLocalIrradianceSH[72];
uniform int uLocalIrradianceProbeCount;
uniform sampler2D tGIProbeSHData;
uniform sampler2D tGIProbeOcclusion;
uniform vec3 uGIProbeBoundsMin;
uniform vec3 uGIProbeBoundsMax;
uniform vec3 uGIProbeGridResolution;
uniform float uGIProbeCount;
uniform int uGIProbeEnabled;
uniform float uGIProbeLeakReduction;
uniform samplerCube uReflectionProbe0;
uniform samplerCube uReflectionProbe1;
uniform vec4 uReflectionProbePositionRadius[2];
uniform vec3 uReflectionProbeBoxHalfExtents[2];
uniform int uReflectionProbeCount;
uniform vec3 uAmbientColor;
uniform vec3 uHemisphereSky;
uniform vec3 uHemisphereGround;
uniform float uHemisphereIntensity;
uniform vec3 uIrradianceSH[9];
uniform float uSHIntensity;

varying vec2 vUv;

const float PI = 3.141592653589793;

vec3 fresnelSchlick(float cosTheta, vec3 f0) {
  return f0 + (1.0 - f0) * pow(1.0 - clamp(cosTheta, 0.0, 1.0), 5.0);
}

float distributionGGX(vec3 n, vec3 h, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float nDotH = max(dot(n, h), 0.0);
  float nDotH2 = nDotH * nDotH;
  float denominator = nDotH2 * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denominator * denominator, 0.0001);
}

float geometrySchlickGGX(float nDotV, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) / 8.0;
  return nDotV / max(nDotV * (1.0 - k) + k, 0.0001);
}

float geometrySmith(vec3 n, vec3 v, vec3 l, float roughness) {
  return geometrySchlickGGX(max(dot(n, v), 0.0), roughness) *
         geometrySchlickGGX(max(dot(n, l), 0.0), roughness);
}

vec3 evaluateIrradianceSH(vec3 n) {
  float x = n.x;
  float y = n.y;
  float z = n.z;
  vec3 result = uIrradianceSH[0] * 0.886227;
  result += uIrradianceSH[1] * (2.0 * 0.511664 * y);
  result += uIrradianceSH[2] * (2.0 * 0.511664 * z);
  result += uIrradianceSH[3] * (2.0 * 0.511664 * x);
  result += uIrradianceSH[4] * (2.0 * 0.429043 * x * y);
  result += uIrradianceSH[5] * (2.0 * 0.429043 * y * z);
  result += uIrradianceSH[6] * (0.743125 * z * z - 0.247708);
  result += uIrradianceSH[7] * (2.0 * 0.429043 * x * z);
  result += uIrradianceSH[8] * (0.429043 * (x * x - y * y));
  return max(result, vec3(0.0)) * uSHIntensity;
}

vec3 evaluateLocalIrradianceSH(vec3 n, int offset) {
  float x = n.x;
  float y = n.y;
  float z = n.z;
  vec3 result = uLocalIrradianceSH[offset] * 0.886227;
  result += uLocalIrradianceSH[offset + 1] * (2.0 * 0.511664 * y);
  result += uLocalIrradianceSH[offset + 2] * (2.0 * 0.511664 * z);
  result += uLocalIrradianceSH[offset + 3] * (2.0 * 0.511664 * x);
  result += uLocalIrradianceSH[offset + 4] * (2.0 * 0.429043 * x * y);
  result += uLocalIrradianceSH[offset + 5] * (2.0 * 0.429043 * y * z);
  result += uLocalIrradianceSH[offset + 6] * (0.743125 * z * z - 0.247708);
  result += uLocalIrradianceSH[offset + 7] * (2.0 * 0.429043 * x * z);
  result += uLocalIrradianceSH[offset + 8] * (0.429043 * (x * x - y * y));
  return max(result, vec3(0.0)) * uSHIntensity;
}

float sampleCSMDepth(int cascadeIndex, vec3 coordinate) {
  if (cascadeIndex == 0) return texture(uCSMShadowMap0, coordinate);
  if (cascadeIndex == 1) return texture(uCSMShadowMap1, coordinate);
  if (cascadeIndex == 2) return texture(uCSMShadowMap2, coordinate);
  return texture(uCSMShadowMap3, coordinate);
}

float findCSMBlockerDepth(int cascadeIndex, vec2 uv, float receiverDepth) {
  if (sampleCSMDepth(cascadeIndex, vec3(uv, receiverDepth)) > 0.5) return -1.0;
  float lowDepth = 0.0;
  float highDepth = receiverDepth;
  // Binary-search the depth-comparison sampler to recover the stored blocker
  // depth without requiring a second raw-depth texture or readback.
  for (int iteration = 0; iteration < 8; iteration++) {
    float middleDepth = (lowDepth + highDepth) * 0.5;
    float visible = sampleCSMDepth(cascadeIndex, vec3(uv, middleDepth));
    if (visible > 0.5) lowDepth = middleDepth;
    else highDepth = middleDepth;
  }
  return (lowDepth + highDepth) * 0.5;
}

float sampleCSMShadowMap(int cascadeIndex, vec3 worldPosition, vec3 worldNormal) {
  vec3 biasedPosition = worldPosition + worldNormal * uCSMShadowParams[cascadeIndex].y;
  vec4 shadowPosition = uCSMShadowMatrices[cascadeIndex] * vec4(biasedPosition, 1.0);
  if (shadowPosition.w <= 0.0) return 1.0;
  vec3 coordinate = shadowPosition.xyz / shadowPosition.w;
  if (coordinate.x < 0.0 || coordinate.x > 1.0 ||
      coordinate.y < 0.0 || coordinate.y > 1.0 ||
      coordinate.z < 0.0 || coordinate.z > 1.0) return 1.0;

  vec2 texel = 1.0 / max(uCSMShadowMapSizes[cascadeIndex], vec2(1.0));
  vec3 compareBase = vec3(coordinate.xy,
    coordinate.z + uCSMShadowParams[cascadeIndex].x);
  float baseRadius = max(uCSMShadowParams[cascadeIndex].z, 0.5);
  float blockerDepthSum = 0.0;
  float blockerCount = 0.0;
  // 8-tap blocker search. Each comparison sampler is binary-searched to
  // recover actual blocker depth, not merely a binary coverage estimate.
  for (int blockerIndex = 0; blockerIndex < 8; blockerIndex++) {
    vec2 blockerGrid = vec2(float(blockerIndex % 4) - 1.5,
      float(blockerIndex / 4) - 0.5);
    vec2 blockerUv = compareBase.xy + blockerGrid * texel * baseRadius * 2.0;
    if (any(lessThan(blockerUv, vec2(0.0))) ||
        any(greaterThan(blockerUv, vec2(1.0)))) continue;
    float blockerDepth = findCSMBlockerDepth(cascadeIndex, blockerUv, compareBase.z);
    if (blockerDepth >= 0.0 && blockerDepth < compareBase.z) {
      blockerDepthSum += blockerDepth;
      blockerCount += 1.0;
    }
  }
  if (blockerCount < 0.5) return 1.0;
  float averageBlockerDepth = blockerDepthSum / blockerCount;
  float penumbraRatio = max(compareBase.z - averageBlockerDepth, 0.0) /
    max(averageBlockerDepth, 0.001);
  float filterRadius = clamp(penumbraRatio * baseRadius * 24.0, 0.5, 16.0);
  float rotation = fract(sin(dot(worldPosition.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
  mat2 rotationMatrix = mat2(cos(rotation), -sin(rotation), sin(rotation), cos(rotation));

  // 4x4 rotated tent sampling softens cascade transitions and reduces
  // structured aliasing. Radius expands with estimated blocker coverage.
  float visibility = 0.0;
  float totalWeight = 0.0;
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      vec2 grid = (vec2(float(x), float(y)) - 1.5) / 1.5;
      vec2 offset = rotationMatrix * grid;
      float weightX = (x == 0 || x == 3) ? 0.72 : 1.0;
      float weightY = (y == 0 || y == 3) ? 0.72 : 1.0;
      float weight = weightX * weightY;
      visibility += sampleCSMDepth(cascadeIndex,
        compareBase + vec3(offset * texel * filterRadius, 0.0)) * weight;
      totalWeight += weight;
    }
  }
  visibility /= max(totalWeight, 0.0001);
  return mix(1.0, visibility, uCSMShadowParams[cascadeIndex].w);
}

float sampleSpotShadowMap(int shadowIndex, vec3 coordinate) {
  if (shadowIndex == 0) return texture(uSpotShadowMap0, coordinate);
  if (shadowIndex == 1) return texture(uSpotShadowMap1, coordinate);
  if (shadowIndex == 2) return texture(uSpotShadowMap2, coordinate);
  return texture(uSpotShadowMap3, coordinate);
}

float findSpotBlockerDepth(int shadowIndex, vec2 uv, float receiverDepth) {
  if (sampleSpotShadowMap(shadowIndex, vec3(uv, receiverDepth)) > 0.5) return -1.0;
  float lowDepth = 0.0;
  float highDepth = receiverDepth;
  for (int iteration = 0; iteration < 8; iteration++) {
    float middleDepth = (lowDepth + highDepth) * 0.5;
    float visible = sampleSpotShadowMap(shadowIndex, vec3(uv, middleDepth));
    if (visible > 0.5) lowDepth = middleDepth;
    else highDepth = middleDepth;
  }
  return (lowDepth + highDepth) * 0.5;
}

float sampleSpotShadow(vec3 worldPosition, vec3 worldNormal, int lightIndex) {
  for (int shadowIndex = 0; shadowIndex < 4; shadowIndex++) {
    if (shadowIndex >= uSpotShadowCount) break;
    if (uSpotShadowLightIndices[shadowIndex] != lightIndex) continue;
    vec3 biasedPosition = worldPosition +
      worldNormal * uSpotShadowParams[shadowIndex].y;
    vec4 projected = uSpotShadowMatrices[shadowIndex] * vec4(biasedPosition, 1.0);
    if (projected.w <= 0.0) return 1.0;
    vec3 coordinate = projected.xyz / projected.w;
    if (coordinate.x < 0.0 || coordinate.x > 1.0 ||
        coordinate.y < 0.0 || coordinate.y > 1.0 ||
        coordinate.z < 0.0 || coordinate.z > 1.0) return 1.0;

    vec2 texel = 1.0 / max(uSpotShadowMapSizes[shadowIndex], vec2(1.0));
    vec3 compareBase = vec3(
      coordinate.xy, coordinate.z + uSpotShadowParams[shadowIndex].x
    );
    float baseRadius = max(uSpotShadowParams[shadowIndex].z, 0.5);
    float blockerDepthSum = 0.0;
    float blockerCount = 0.0;
    for (int blockerIndex = 0; blockerIndex < 8; blockerIndex++) {
      vec2 blockerGrid = vec2(float(blockerIndex % 4) - 1.5,
        float(blockerIndex / 4) - 0.5);
      vec2 blockerUv = compareBase.xy + blockerGrid * texel * baseRadius * 2.0;
      if (any(lessThan(blockerUv, vec2(0.0))) ||
          any(greaterThan(blockerUv, vec2(1.0)))) continue;
      float blockerDepth = findSpotBlockerDepth(shadowIndex, blockerUv, compareBase.z);
      if (blockerDepth >= 0.0 && blockerDepth < compareBase.z) {
        blockerDepthSum += blockerDepth;
        blockerCount += 1.0;
      }
    }
    if (blockerCount < 0.5) return 1.0;
    float averageBlockerDepth = blockerDepthSum / blockerCount;
    float penumbraRatio = max(compareBase.z - averageBlockerDepth, 0.0) /
      max(averageBlockerDepth, 0.001);
    float filterRadius = clamp(penumbraRatio * baseRadius * 24.0, 0.5, 16.0);
    float rotation = fract(sin(dot(worldPosition.xz, vec2(39.346, 11.135))) * 24634.6345) * 6.2831853;
    mat2 rotationMatrix = mat2(cos(rotation), -sin(rotation), sin(rotation), cos(rotation));
    float visibility = 0.0;
    float totalWeight = 0.0;
    for (int y = 0; y < 4; y++) {
      for (int x = 0; x < 4; x++) {
        vec2 grid = (vec2(float(x), float(y)) - 1.5) / 1.5;
        vec2 offset = rotationMatrix * grid;
        float weight = ((x == 0 || x == 3) ? 0.72 : 1.0) *
          ((y == 0 || y == 3) ? 0.72 : 1.0);
        visibility += sampleSpotShadowMap(shadowIndex,
          compareBase + vec3(offset * texel * filterRadius, 0.0)) * weight;
        totalWeight += weight;
      }
    }
    visibility /= max(totalWeight, 0.0001);
    return mix(1.0, visibility, clamp(uSpotShadowParams[shadowIndex].w, 0.0, 1.0));
  }
  return 1.0;
}

float sampleCSMShadow(vec3 worldPosition, vec3 worldNormal, float viewDepth) {
  for (int cascadeIndex = 0; cascadeIndex < 4; cascadeIndex++) {
    if (cascadeIndex >= uCSMCascadeCount) break;
    vec2 range = uCSMCascadeRanges[cascadeIndex];
    if (viewDepth >= range.x && viewDepth <= range.y) {
      float visibility = sampleCSMShadowMap(cascadeIndex, worldPosition, worldNormal);
      float fadeWidth = max((range.y - range.x) * 0.1, 0.001);
      if (cascadeIndex < uCSMCascadeCount - 1 && viewDepth > range.y - fadeWidth) {
        float nextVisibility = sampleCSMShadowMap(cascadeIndex + 1, worldPosition, worldNormal);
        visibility = mix(visibility, nextVisibility, smoothstep(range.y - fadeWidth, range.y, viewDepth));
      } else if (cascadeIndex == uCSMCascadeCount - 1 && viewDepth > range.y - fadeWidth) {
        visibility = mix(visibility, 1.0, smoothstep(range.y - fadeWidth, range.y, viewDepth));
      }
      return visibility;
    }
  }
  return 1.0;
}


vec3 evaluateGIProbeSH(vec3 n, float probeIndex) {
  float row = (probeIndex + 0.5) / max(uGIProbeCount, 1.0);
  vec3 coefficients[9];
  for (int coefficientIndex = 0; coefficientIndex < 9; coefficientIndex++) {
    float column = (float(coefficientIndex) + 0.5) / 9.0;
    coefficients[coefficientIndex] = texture2D(tGIProbeSHData, vec2(column, row)).rgb;
  }
  float x = n.x, y = n.y, z = n.z;
  vec3 result = coefficients[0] * 0.886227;
  result += coefficients[1] * (2.0 * 0.511664 * y);
  result += coefficients[2] * (2.0 * 0.511664 * z);
  result += coefficients[3] * (2.0 * 0.511664 * x);
  result += coefficients[4] * (2.0 * 0.429043 * x * y);
  result += coefficients[5] * (2.0 * 0.429043 * y * z);
  result += coefficients[6] * (0.743125 * z * z - 0.247708);
  result += coefficients[7] * (2.0 * 0.429043 * x * z);
  result += coefficients[8] * (0.429043 * (x * x - y * y));
  return max(result, vec3(0.0));
}

vec3 evaluateGIVolumeSH(vec3 n, vec3 worldPosition, out float coverage) {
  coverage = 0.0;
  if (uGIProbeEnabled == 0 || uGIProbeCount < 1.0) return vec3(0.0);
  vec3 extent = uGIProbeBoundsMax - uGIProbeBoundsMin;
  vec3 normalizedPosition = (worldPosition - uGIProbeBoundsMin) / max(extent, vec3(0.0001));
  if (any(lessThan(normalizedPosition, vec3(0.0))) ||
      any(greaterThan(normalizedPosition, vec3(1.0)))) return vec3(0.0);

  vec3 gridPosition = normalizedPosition * (uGIProbeGridResolution - 1.0);
  vec3 baseCell = min(floor(gridPosition), uGIProbeGridResolution - 2.0);
  vec3 fraction = clamp(gridPosition - baseCell, 0.0, 1.0);
  vec3 irradiance = vec3(0.0);
  float weightSum = 0.0;

  for (int z = 0; z <= 1; z++) {
    for (int y = 0; y <= 1; y++) {
      for (int x = 0; x <= 1; x++) {
        vec3 corner = baseCell + vec3(float(x), float(y), float(z));
        float trilinearWeight =
          (x == 1 ? fraction.x : 1.0 - fraction.x) *
          (y == 1 ? fraction.y : 1.0 - fraction.y) *
          (z == 1 ? fraction.z : 1.0 - fraction.z);
        float probeIndex = corner.x +
          uGIProbeGridResolution.x * (corner.y + uGIProbeGridResolution.y * corner.z);
        float row = (probeIndex + 0.5) / max(uGIProbeCount, 1.0);
        vec4 occlusion = texture2D(tGIProbeOcclusion, vec2(0.25, row));
        vec4 availabilityData = texture2D(tGIProbeOcclusion, vec2(0.75, row));
        float probeAvailable = step(0.5, availabilityData.a);
        vec3 bentNormal = normalize(occlusion.rgb * 2.0 - 1.0);
        vec3 probePosition = uGIProbeBoundsMin +
          (corner / (uGIProbeGridResolution - 1.0)) * extent;
        vec3 toSurface = normalize(worldPosition - probePosition + vec3(0.00001));
        float bentNormalStrength = availabilityData.r;
        float directionalVisibility = mix(
          1.0, max(dot(bentNormal, toSurface), 0.05),
          uGIProbeLeakReduction * bentNormalStrength
        );
        float scalarVisibility = mix(1.0, occlusion.a, uGIProbeLeakReduction);
        float weight = trilinearWeight * directionalVisibility * scalarVisibility * probeAvailable;
        irradiance += evaluateGIProbeSH(n, probeIndex) * weight;
        weightSum += weight;
      }
    }
  }
  coverage = clamp(weightSum, 0.0, 1.0);
  return weightSum > 0.0001 ? irradiance / weightSum : vec3(0.0);
}

vec3 boxProjectReflectionDirection(int probeIndex, vec3 worldPosition, vec3 reflectionDirection) {
  vec3 halfExtents = uReflectionProbeBoxHalfExtents[probeIndex];
  if (max(max(halfExtents.x, halfExtents.y), halfExtents.z) <= 0.0001) {
    return normalize(reflectionDirection);
  }
  vec3 center = uReflectionProbePositionRadius[probeIndex].xyz;
  vec3 directionSign = vec3(reflectionDirection.x >= 0.0 ? 1.0 : -1.0,
    reflectionDirection.y >= 0.0 ? 1.0 : -1.0,
    reflectionDirection.z >= 0.0 ? 1.0 : -1.0);
  vec3 safeDirection = directionSign * max(abs(reflectionDirection), vec3(0.00001));
  vec3 t0 = (center - halfExtents - worldPosition) / safeDirection;
  vec3 t1 = (center + halfExtents - worldPosition) / safeDirection;
  vec3 tFar = max(t0, t1);
  float tExit = min(tFar.x, min(tFar.y, tFar.z));
  vec3 hitPosition = worldPosition + reflectionDirection * max(tExit, 0.0);
  return normalize(hitPosition - center);
}

float reflectionProbeInfluence(int probeIndex, vec3 worldPosition) {
  vec3 halfExtents = uReflectionProbeBoxHalfExtents[probeIndex];
  vec3 center = uReflectionProbePositionRadius[probeIndex].xyz;
  if (max(max(halfExtents.x, halfExtents.y), halfExtents.z) > 0.0001) {
    vec3 boxRatio = abs(worldPosition - center) / halfExtents;
    float edgeRatio = max(boxRatio.x, max(boxRatio.y, boxRatio.z));
    return 1.0 - smoothstep(0.82, 1.0, edgeRatio);
  }
  float distanceRatio = distance(worldPosition, center) /
    max(uReflectionProbePositionRadius[probeIndex].w, 0.001);
  float weight = 1.0 - smoothstep(0.55, 1.0, distanceRatio);
  return weight * weight;
}

vec3 sampleProbeSpecular(int probeIndex, vec3 direction, float roughness) {
  float spread = roughness * roughness * 0.24;
  vec3 upAxis = abs(direction.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(upAxis, direction));
  vec3 bitangent = normalize(cross(direction, tangent));
  vec3 result = vec3(0.0);
  if (probeIndex == 0) {
    result += textureCube(uReflectionProbe0, direction).rgb * 0.4;
    result += textureCube(uReflectionProbe0, normalize(direction + tangent * spread)).rgb * 0.15;
    result += textureCube(uReflectionProbe0, normalize(direction - tangent * spread)).rgb * 0.15;
    result += textureCube(uReflectionProbe0, normalize(direction + bitangent * spread)).rgb * 0.15;
    result += textureCube(uReflectionProbe0, normalize(direction - bitangent * spread)).rgb * 0.15;
  } else {
    result += textureCube(uReflectionProbe1, direction).rgb * 0.4;
    result += textureCube(uReflectionProbe1, normalize(direction + tangent * spread)).rgb * 0.15;
    result += textureCube(uReflectionProbe1, normalize(direction - tangent * spread)).rgb * 0.15;
    result += textureCube(uReflectionProbe1, normalize(direction + bitangent * spread)).rgb * 0.15;
    result += textureCube(uReflectionProbe1, normalize(direction - bitangent * spread)).rgb * 0.15;
  }
  return result;
}

void main() {
  vec4 forwardColor = texture2D(tForwardColor, vUv);
  float depth = texture2D(tDepth, vUv).x;
  vec4 normalRoughness = texture2D(tNormalRoughness, vUv);

  // Background, transparent surfaces, and non-standard materials retain the
  // original forward-rendered result.
  if (depth >= 0.999999 || normalRoughness.a <= 0.0) {
    gl_FragColor = forwardColor;
    return;
  }

  vec4 clipPosition = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPosition4 = uInverseProjection * clipPosition;
  vec3 viewPosition = viewPosition4.xyz / max(abs(viewPosition4.w), 0.000001);
  vec3 n = normalize(normalRoughness.xyz * 2.0 - 1.0);
  vec3 v = normalize(-viewPosition);
  vec3 worldNormal = normalize(mat3(uInverseView) * n);
  vec3 worldPosition = (uInverseView * vec4(viewPosition, 1.0)).xyz;

  vec4 albedoMetalness = texture2D(tAlbedoMetalness, vUv);
  vec3 albedo = max(albedoMetalness.rgb, vec3(0.0));
  float metalness = clamp(albedoMetalness.a, 0.0, 1.0);
  float roughness = clamp(normalRoughness.a, 0.04, 1.0);
  vec4 emissiveAO = texture2D(tEmissive, vUv);
  vec3 emissive = emissiveAO.rgb;
  vec4 foliageSSSProfile = texture2D(tFoliageSSSProfile, vUv);
  bool foliageSSSEnabled = foliageSSSProfile.a > 0.0;
  float foliageSSSWrap = clamp(emissiveAO.a, 0.0, 1.0);

  vec3 f0 = mix(vec3(0.04), albedo, metalness);
  float nDotV = max(dot(n, v), 0.0);
  vec3 color = emissive;

  vec3 irradiance = uAmbientColor;
  irradiance += mix(uHemisphereGround, uHemisphereSky, worldNormal.y * 0.5 + 0.5) * uHemisphereIntensity;

  vec3 globalIrradiance = evaluateIrradianceSH(worldNormal);
  vec3 localIrradiance = vec3(0.0);
  float localProbeWeightSum = 0.0;
  float localProbeCoverage = 0.0;
  for (int probeIndex = 0; probeIndex < 8; probeIndex++) {
    if (probeIndex >= uLocalIrradianceProbeCount) break;
    vec4 probe = uIrradianceProbePositionRadius[probeIndex];
    float distanceRatio = distance(worldPosition, probe.xyz) / max(probe.w, 0.001);
    float weight = 1.0 - smoothstep(0.65, 1.0, distanceRatio);
    weight *= weight;
    localIrradiance += evaluateLocalIrradianceSH(worldNormal, probeIndex * 9) * weight;
    localProbeWeightSum += weight;
    localProbeCoverage = 1.0 - (1.0 - localProbeCoverage) * (1.0 - weight);
  }
  if (localProbeWeightSum > 0.0001) {
    localIrradiance /= localProbeWeightSum;
    globalIrradiance = mix(globalIrradiance, localIrradiance, clamp(localProbeCoverage, 0.0, 1.0));
  }
  float volumeCoverage = 0.0;
  vec3 volumeIrradiance = evaluateGIVolumeSH(worldNormal, worldPosition, volumeCoverage);
  if (volumeCoverage > 0.0001) {
    globalIrradiance = mix(globalIrradiance, volumeIrradiance, volumeCoverage);
  }
  irradiance += globalIrradiance;
  vec3 worldViewDirection = normalize(uInverseView[3].xyz - worldPosition);
  vec3 worldReflectionDirection = reflect(-worldViewDirection, worldNormal);
  vec3 probeSpecular = vec3(0.0);
  float reflectionWeight = 0.0;
  for (int reflectionIndex = 0; reflectionIndex < 2; reflectionIndex++) {
    if (reflectionIndex >= uReflectionProbeCount) break;
    vec4 probe = uReflectionProbePositionRadius[reflectionIndex];
    float weight = reflectionProbeInfluence(reflectionIndex, worldPosition);
    vec3 projectedDirection = boxProjectReflectionDirection(
      reflectionIndex, worldPosition, worldReflectionDirection
    );
    probeSpecular += sampleProbeSpecular(reflectionIndex, projectedDirection, roughness) * weight;
    reflectionWeight += weight;
  }
  if (reflectionWeight > 0.0001) {
    float reflectionCoverage = clamp(reflectionWeight, 0.0, 1.0);
    probeSpecular /= reflectionWeight;
    color += probeSpecular * fresnelSchlick(nDotV, f0) *
      (1.0 - roughness * 0.55) * reflectionCoverage;
  }
  vec3 fAmbient = fresnelSchlick(nDotV, f0);
  vec3 diffuseAmbient = (1.0 - fAmbient) * (1.0 - metalness) * albedo / PI;
  color += diffuseAmbient * irradiance;

  for (int i = 0; i < 8; i++) {
    if (i >= uLightCount) break;

    vec4 positionType = uLightPositionType[i];
    vec4 colorIntensity = uLightColorIntensity[i];
    vec3 lightDirection;
    float attenuation = 1.0;

    if (positionType.w < 0.5) {
      lightDirection = normalize(positionType.xyz);
    } else {
      vec3 toLight = positionType.xyz - viewPosition;
      float distanceToLight = length(toLight);
      lightDirection = toLight / max(distanceToLight, 0.0001);
      vec2 distanceDecay = uLightDistanceDecay[i];
      if (distanceDecay.x > 0.0) {
        float normalizedDistance = distanceToLight / distanceDecay.x;
        float cutoff = clamp(1.0 - pow(normalizedDistance, 4.0), 0.0, 1.0);
        attenuation *= cutoff * cutoff;
      }
      attenuation /= max(pow(distanceToLight, max(distanceDecay.y, 0.0)), 0.01);

      if (positionType.w > 1.5) {
        float coneCosine = dot(-lightDirection, normalize(uLightDirectionCone[i].xyz));
        attenuation *= smoothstep(uLightDirectionCone[i].w, uLightPenumbra[i], coneCosine);
      }
    }

    vec3 radiance = colorIntensity.rgb * colorIntensity.a * attenuation;
    if (uLightUsesCSM[i] > 0.5) {
      radiance *= sampleCSMShadow(worldPosition, worldNormal, -viewPosition.z);
      vec2 cloudShadowUv = fract(worldPosition.xz / max(uCloudShadowWorldScale, 1.0) + 0.5);
      float cloudTransmittance = texture2D(uCloudShadowMap, cloudShadowUv).r;
      radiance *= mix(1.0, cloudTransmittance, uCloudShadowStrength);
    } else if (positionType.w > 1.5) {
      radiance *= sampleSpotShadow(worldPosition, worldNormal, i);
    }
    float nDotL = max(dot(n, lightDirection), 0.0);
    if (nDotL > 0.0) {
      vec3 h = normalize(v + lightDirection);
      vec3 f = fresnelSchlick(max(dot(h, v), 0.0), f0);
      float d = distributionGGX(n, h, roughness);
      float g = geometrySmith(n, v, lightDirection, roughness);
      vec3 specular = (d * g * f) / max(4.0 * nDotV * nDotL, 0.001);
      vec3 diffuse = (1.0 - f) * (1.0 - metalness) * albedo / PI;
      color += (diffuse + specular) * radiance * nDotL;
    }

    if (foliageSSSEnabled) {
      float backFaceNdotL = max(dot(-n, lightDirection), 0.0);
      if (backFaceNdotL > 0.0) {
        float wrap = foliageSSSWrap;
        float wrappedLobe = clamp((backFaceNdotL + wrap) / (1.0 + wrap), 0.0, 1.0);
        float scatteringPower = clamp(foliageSSSProfile.a, 0.25, 8.0);
        float directionalLobe = pow(backFaceNdotL, scatteringPower);
        float transmission = directionalLobe + wrappedLobe * 0.25;
        color += albedo * (1.0 - metalness) * foliageSSSProfile.rgb * radiance * transmission;
      }
    }
  }

  gl_FragColor = vec4(max(color, vec3(0.0)), forwardColor.a);
}
`;

const vertexShader = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export class DeferredLightingPass extends Pass {
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private disposed = false;
  private currentLightCount = 0;
  private currentProbeCount = 0;
  private currentLocalProbeCount = 0;
  private currentShadowCascadeCount = 0;
  private currentReflectionProbeCount = 0;

  constructor(
    private readonly gBuffer: DeferredGBuffer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
  ) {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tForwardColor: { value: null },
        tNormalRoughness: { value: null },
        tAlbedoMetalness: { value: null },
        tEmissive: { value: null },
        tFoliageSSSProfile: { value: null },
        tDepth: { value: null },
        uCloudShadowMap: { value: null },
        uCloudShadowWorldScale: { value: 256 },
        uCloudShadowStrength: { value: 0.65 },
        uInverseProjection: { value: new THREE.Matrix4() },
        uInverseView: { value: new THREE.Matrix4() },
        uLightCount: { value: 0 },
        uLightPositionType: { value: Array.from({ length: MAX_DEFERRED_LIGHTS }, () => new THREE.Vector4()) },
        uLightColorIntensity: { value: Array.from({ length: MAX_DEFERRED_LIGHTS }, () => new THREE.Vector4()) },
        uLightDirectionCone: { value: Array.from({ length: MAX_DEFERRED_LIGHTS }, () => new THREE.Vector4()) },
        uLightDistanceDecay: { value: Array.from({ length: MAX_DEFERRED_LIGHTS }, () => new THREE.Vector2()) },
        uLightPenumbra: { value: new Array<number>(MAX_DEFERRED_LIGHTS).fill(0) },
        uLightUsesCSM: { value: new Array<number>(MAX_DEFERRED_LIGHTS).fill(0) },
        uCSMCascadeCount: { value: 0 },
        uCSMShadowMap0: { value: null },
        uCSMShadowMap1: { value: null },
        uCSMShadowMap2: { value: null },
        uCSMShadowMap3: { value: null },
        uCSMShadowMatrices: { value: Array.from({ length: 4 }, () => new THREE.Matrix4()) },
        uCSMCascadeRanges: { value: Array.from({ length: 4 }, () => new THREE.Vector2()) },
        uCSMShadowMapSizes: { value: Array.from({ length: 4 }, () => new THREE.Vector2(1, 1)) },
        uCSMShadowParams: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uSpotShadowMap0: { value: null },
        uSpotShadowMap1: { value: null },
        uSpotShadowMap2: { value: null },
        uSpotShadowMap3: { value: null },
        uSpotShadowMatrices: { value: Array.from({ length: 4 }, () => new THREE.Matrix4()) },
        uSpotShadowMapSizes: { value: Array.from({ length: 4 }, () => new THREE.Vector2(1, 1)) },
        uSpotShadowParams: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uSpotShadowLightIndices: { value: new Array<number>(4).fill(-1) },
        uSpotShadowCount: { value: 0 },
        uIrradianceProbePositionRadius: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
        uLocalIrradianceSH: { value: Array.from({ length: 72 }, () => new THREE.Vector3()) },
        uLocalIrradianceProbeCount: { value: 0 },
        tGIProbeSHData: { value: null },
        tGIProbeOcclusion: { value: null },
        uGIProbeBoundsMin: { value: new THREE.Vector3() },
        uGIProbeBoundsMax: { value: new THREE.Vector3() },
        uGIProbeGridResolution: { value: new THREE.Vector3(2, 2, 2) },
        uGIProbeCount: { value: 0 },
        uGIProbeEnabled: { value: 0 },
        uGIProbeLeakReduction: { value: 0.7 },
        uReflectionProbe0: { value: null },
        uReflectionProbe1: { value: null },
        uReflectionProbePositionRadius: { value: Array.from({ length: 2 }, () => new THREE.Vector4()) },
        uReflectionProbeBoxHalfExtents: { value: Array.from({ length: 2 }, () => new THREE.Vector3()) },
        uReflectionProbeCount: { value: 0 },
        uAmbientColor: { value: new THREE.Vector3() },
        uHemisphereSky: { value: new THREE.Vector3() },
        uHemisphereGround: { value: new THREE.Vector3() },
        uHemisphereIntensity: { value: 0 },
        uIrradianceSH: { value: Array.from({ length: 9 }, () => new THREE.Vector3()) },
        uSHIntensity: { value: 0 },
      },
      vertexShader,
      fragmentShader: DEFERRED_LIGHTING_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  get lightCount(): number {
    return this.currentLightCount;
  }

  get probeCount(): number {
    return this.currentProbeCount;
  }

  get localProbeCount(): number {
    return this.currentLocalProbeCount;
  }

  get shadowCascadeCount(): number {
    return this.currentShadowCascadeCount;
  }

  get reflectionProbeCount(): number {
    return this.currentReflectionProbeCount;
  }

  get spotShadowCount(): number {
    return this.material.uniforms.uSpotShadowCount.value as number;
  }

  setCloudShadowMap(texture: THREE.Texture, worldScale = 256, strength = 0.65): void {
    if (!Number.isFinite(worldScale) || worldScale <= 0 ||
        !Number.isFinite(strength) || strength < 0 || strength > 1) {
      throw new RangeError('Cloud shadow world scale must be positive and strength must be in [0, 1].');
    }
    this.material.uniforms.uCloudShadowMap.value = texture;
    this.material.uniforms.uCloudShadowWorldScale.value = worldScale;
    this.material.uniforms.uCloudShadowStrength.value = strength;
  }

  setGIProbeVolume(volume: import('./GIProbeVolume').GIProbeVolume | null): void {
    this.material.uniforms.uGIProbeEnabled.value = volume && !volume.isDisposed ? 1 : 0;
    this.material.uniforms.tGIProbeSHData.value = volume && !volume.isDisposed ? volume.shTexture : null;
    this.material.uniforms.tGIProbeOcclusion.value = volume && !volume.isDisposed ? volume.occlusionTexture : null;
    if (volume && !volume.isDisposed) {
      this.material.uniforms.uGIProbeBoundsMin.value.copy(volume.bounds.min);
      this.material.uniforms.uGIProbeBoundsMax.value.copy(volume.bounds.max);
      this.material.uniforms.uGIProbeGridResolution.value.copy(volume.resolution);
      this.material.uniforms.uGIProbeCount.value = volume.probeCount;
      this.material.uniforms.uGIProbeLeakReduction.value = volume.leakReduction;
    } else {
      this.material.uniforms.uGIProbeCount.value = 0;
    }
  }

  updateLightingState(): void {
    if (this.disposed) return;

    this.scene.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    const inverseView = this.camera.matrixWorldInverse;
    const positions = this.material.uniforms.uLightPositionType.value as THREE.Vector4[];
    const colors = this.material.uniforms.uLightColorIntensity.value as THREE.Vector4[];
    const directions = this.material.uniforms.uLightDirectionCone.value as THREE.Vector4[];
    const distanceDecay = this.material.uniforms.uLightDistanceDecay.value as THREE.Vector2[];
    const penumbras = this.material.uniforms.uLightPenumbra.value as number[];
    const lightUsesCSM = this.material.uniforms.uLightUsesCSM.value as number[];
    const csmMatrices = this.material.uniforms.uCSMShadowMatrices.value as THREE.Matrix4[];
    const csmRanges = this.material.uniforms.uCSMCascadeRanges.value as THREE.Vector2[];
    const csmMapSizes = this.material.uniforms.uCSMShadowMapSizes.value as THREE.Vector2[];
    const csmParams = this.material.uniforms.uCSMShadowParams.value as THREE.Vector4[];
    const csmMapUniforms = [
      this.material.uniforms.uCSMShadowMap0,
      this.material.uniforms.uCSMShadowMap1,
      this.material.uniforms.uCSMShadowMap2,
      this.material.uniforms.uCSMShadowMap3,
    ];
    const spotMapUniforms = [
      this.material.uniforms.uSpotShadowMap0,
      this.material.uniforms.uSpotShadowMap1,
      this.material.uniforms.uSpotShadowMap2,
      this.material.uniforms.uSpotShadowMap3,
    ];
    const spotMatrices = this.material.uniforms.uSpotShadowMatrices.value as THREE.Matrix4[];
    const spotMapSizes = this.material.uniforms.uSpotShadowMapSizes.value as THREE.Vector2[];
    const spotParams = this.material.uniforms.uSpotShadowParams.value as THREE.Vector4[];
    const spotLightIndices = this.material.uniforms.uSpotShadowLightIndices.value as number[];
    for (let i = 0; i < 4; i++) {
      spotMapUniforms[i].value = null;
      spotMatrices[i].identity();
      spotMapSizes[i].set(1, 1);
      spotParams[i].set(0, 0, 0, 0);
      spotLightIndices[i] = -1;
    }
    this.material.uniforms.uSpotShadowCount.value = 0;
    const csmAvailable = [false, false, false, false];
    for (let i = 0; i < MAX_DEFERRED_LIGHTS; i++) lightUsesCSM[i] = 0;
    for (let i = 0; i < 4; i++) {
      csmMapUniforms[i].value = null;
      csmMatrices[i].identity();
      csmRanges[i].set(0, 0);
      csmMapSizes[i].set(1, 1);
      csmParams[i].set(0, 0, 1, 0);
    }

    for (let i = 0; i < MAX_DEFERRED_LIGHTS; i++) {
      positions[i].set(0, 0, 0, 0);
      colors[i].set(0, 0, 0, 0);
      directions[i].set(0, 0, 0, 0);
      distanceDecay[i].set(0, 2);
      penumbras[i] = 0;
    }

    const ambient = new THREE.Vector3();
    const hemisphereSky = new THREE.Vector3();
    const hemisphereGround = new THREE.Vector3();
    let hemisphereIntensity = 0;
    const sh = Array.from({ length: 9 }, () => new THREE.Vector3());
    let shIntensity = 0;
    let probeCount = 0;
    let lightCount = 0;
    type DeferredLightCandidate = {
      light: THREE.Light & {
        isDirectionalLight?: boolean;
        isPointLight?: boolean;
        isSpotLight?: boolean;
        distance?: number;
        decay?: number;
        angle?: number;
        penumbra?: number;
        target?: THREE.Object3D;
      };
      score: number;
      distanceSquared: number;
    };
    const lightCandidates: DeferredLightCandidate[] = [];
    const localProbes: Array<{ probe: THREE.LightProbe; position: THREE.Vector3; radius: number; distanceSquared: number }> = [];
    const reflectionProbes: Array<{ texture: THREE.CubeTexture; position: THREE.Vector3; radius: number; distanceSquared: number; boxHalfExtents: THREE.Vector3 | null }> = [];

    const worldPosition = new THREE.Vector3();
    const worldDirection = new THREE.Vector3();
    const viewPosition = new THREE.Vector3();
    const viewDirection = new THREE.Vector3();
    const targetPosition = new THREE.Vector3();
    const cameraWorldPosition = this.camera.getWorldPosition(new THREE.Vector3());

    this.scene.traverseVisible(object => {
      const reflectionProbe = object.userData.aetherReflectionProbe as {
        texture?: THREE.CubeTexture;
        position?: THREE.Vector3;
        influenceRadius?: number;
        boxHalfExtents?: THREE.Vector3 | null;
        isDisposed?: boolean;
      } | undefined;
      if (reflectionProbe?.texture && reflectionProbe.position && !reflectionProbe.isDisposed) {
        const radius = reflectionProbe.influenceRadius ?? 24;
        if (Number.isFinite(radius) && radius > 0) {
          reflectionProbes.push({
            texture: reflectionProbe.texture,
            position: reflectionProbe.position.clone(),
            radius,
            distanceSquared: reflectionProbe.position.distanceToSquared(cameraWorldPosition),
            boxHalfExtents: reflectionProbe.boxHalfExtents?.clone() ?? null,
          });
        }
      }

      const light = object as THREE.Light & {
        isAmbientLight?: boolean;
        isHemisphereLight?: boolean;
        isDirectionalLight?: boolean;
        isPointLight?: boolean;
        isSpotLight?: boolean;
        groundColor?: THREE.Color;
        distance?: number;
        decay?: number;
        angle?: number;
        penumbra?: number;
        target?: THREE.Object3D;
      };

      if (light.isAmbientLight) {
        ambient.x += light.color.r * light.intensity;
        ambient.y += light.color.g * light.intensity;
        ambient.z += light.color.b * light.intensity;
        return;
      }

      if (light.isHemisphereLight && light.groundColor) {
        hemisphereSky.x += light.color.r * light.intensity;
        hemisphereSky.y += light.color.g * light.intensity;
        hemisphereSky.z += light.color.b * light.intensity;
        hemisphereGround.x += light.groundColor.r * light.intensity;
        hemisphereGround.y += light.groundColor.g * light.intensity;
        hemisphereGround.z += light.groundColor.b * light.intensity;
        hemisphereIntensity += light.intensity;
        return;
      }

      if ((light as THREE.LightProbe).isLightProbe) {
        const probe = light as THREE.LightProbe;
        const radius = Number(probe.userData.aetherProbeRadius);
        if (Number.isFinite(radius) && radius > 0 && probe.userData.aetherGlobalIrradiance !== true) {
          const position = probe.getWorldPosition(new THREE.Vector3());
          localProbes.push({
            probe,
            position,
            radius,
            distanceSquared: position.distanceToSquared(cameraWorldPosition),
          });
        } else {
          for (let i = 0; i < 9; i++) sh[i].addScaledVector(probe.sh.coefficients[i], probe.intensity);
        }
        shIntensity = 1;
        probeCount++;
        return;
      }

      if (light.userData.aetherCSMCascade) {
        const cascadeIndex = Number(light.userData.aetherCascadeIndex);
        if (Number.isInteger(cascadeIndex) && cascadeIndex >= 0 && cascadeIndex < 4) {
          const directional = light as THREE.DirectionalLight;
          const shadow = directional.shadow;
          const depthTexture = shadow.map?.depthTexture;
          if (depthTexture && depthTexture.compareFunction !== null) {
            const near = Number(light.userData.aetherCascadeNear);
            const far = Number(light.userData.aetherCascadeFar);
            csmMapUniforms[cascadeIndex].value = depthTexture;
            csmMatrices[cascadeIndex].copy(shadow.matrix);
            csmRanges[cascadeIndex].set(
              Number.isFinite(near) ? near : 0,
              Number.isFinite(far) ? far : 180,
            );
            csmMapSizes[cascadeIndex].copy(shadow.mapSize);
            csmParams[cascadeIndex].set(shadow.bias, shadow.normalBias, shadow.radius, shadow.intensity);
            csmAvailable[cascadeIndex] = true;
          }
        }
      }

      if (!light.isDirectionalLight && !light.isPointLight && !light.isSpotLight) return;
      // CSM creates one directional light per cascade. The deferred path uses
      // one representative direct-light entry instead of summing all cascades.
      if (light.userData.aetherCSMCascade && light.userData.aetherCascadeIndex !== 0) return;

      let distanceSquared = 0;
      let attenuation = 1;
      if (light.isDirectionalLight) {
        light.getWorldPosition(worldPosition);
      } else {
        light.getWorldPosition(worldPosition);
        distanceSquared = worldPosition.distanceToSquared(cameraWorldPosition);
        const distanceToCamera = Math.sqrt(distanceSquared);
        const range = light.distance ?? 0;
        const decay = Math.max(light.decay ?? 2, 0);
        if (range > 0) {
          const normalizedDistance = distanceToCamera / range;
          const cutoff = Math.max(1 - Math.pow(normalizedDistance, 4), 0);
          attenuation *= cutoff * cutoff;
        }
        attenuation /= Math.max(Math.pow(Math.max(distanceToCamera, 0.1), decay), 0.01);

        if (light.isSpotLight) {
          light.getWorldDirection(worldDirection);
          viewDirection.copy(cameraWorldPosition).sub(worldPosition);
          if (viewDirection.lengthSq() > 1e-8) viewDirection.normalize();
          const spot = light as THREE.SpotLight;
          const outer = Math.cos(spot.angle);
          const inner = Math.cos(spot.angle * (1 - spot.penumbra));
          const cone = THREE.MathUtils.smoothstep(worldDirection.dot(viewDirection), outer, inner);
          // Keep a small floor because camera direction is only a proxy for
          // illumination on visible surfaces, not a complete light-volume test.
          attenuation *= Math.max(cone, 0.05);
        }
      }

      const luminance = light.color.r * 0.2126 + light.color.g * 0.7152 + light.color.b * 0.0722;
      const globalLightBias = light.isDirectionalLight ? 1.5 : 1;
      const csmLightBias = light.userData.aetherCSMCascade ? 2 : 1;
      const score = Math.max(light.intensity, 0) * Math.max(luminance, 0) *
        attenuation * globalLightBias * csmLightBias;
      lightCandidates.push({
        light,
        score,
        distanceSquared,
      });
    });

    // Scene traversal order should not decide which lights survive the fixed
    // shader limit. Rank by approximate visible contribution, then distance.
    lightCandidates.sort((a, b) =>
      b.score - a.score || a.distanceSquared - b.distanceSquared,
    );
    const selectedLights = lightCandidates.slice(0, MAX_DEFERRED_LIGHTS);
    lightCount = selectedLights.length;

    for (let lightIndex = 0; lightIndex < lightCount; lightIndex++) {
      const light = selectedLights[lightIndex].light;
      if (light.isDirectionalLight) {
        light.getWorldPosition(worldPosition);
        if (light.target) {
          light.target.getWorldPosition(targetPosition);
          worldDirection.copy(worldPosition).sub(targetPosition).normalize();
        } else {
          worldDirection.set(0, 1, 0);
        }
        viewDirection.copy(worldDirection).transformDirection(inverseView);
        positions[lightIndex].set(viewDirection.x, viewDirection.y, viewDirection.z, 0);
      } else {
        const type = light.isSpotLight ? 2 : 1;
        light.getWorldPosition(worldPosition);
        viewPosition.copy(worldPosition).applyMatrix4(inverseView);
        positions[lightIndex].set(viewPosition.x, viewPosition.y, viewPosition.z, type);
        if (light.isSpotLight) {
          light.getWorldDirection(worldDirection);
          viewDirection.copy(worldDirection).transformDirection(inverseView);
          const spot = light as THREE.SpotLight;
          directions[lightIndex].set(
            viewDirection.x,
            viewDirection.y,
            viewDirection.z,
            Math.cos(spot.angle),
          );
          penumbras[lightIndex] = Math.cos(spot.angle * (1 - spot.penumbra));
        }
        distanceDecay[lightIndex].set(light.distance ?? 0, light.decay ?? 2);
      }

      colors[lightIndex].set(light.color.r, light.color.g, light.color.b, light.intensity);
      if (light.isSpotLight && (light as THREE.SpotLight).castShadow &&
          this.material.uniforms.uSpotShadowCount.value < 4) {
        const spot = light as THREE.SpotLight;
        const depthTexture = spot.shadow.map?.depthTexture;
        if (depthTexture && depthTexture.compareFunction !== null) {
          const shadowIndex = this.material.uniforms.uSpotShadowCount.value as number;
          spotMapUniforms[shadowIndex].value = depthTexture;
          spotMatrices[shadowIndex].copy(spot.shadow.matrix);
          spotMapSizes[shadowIndex].copy(spot.shadow.mapSize);
          spotParams[shadowIndex].set(
            spot.shadow.bias, spot.shadow.normalBias, spot.shadow.radius, spot.shadow.intensity,
          );
          spotLightIndices[shadowIndex] = lightIndex;
          this.material.uniforms.uSpotShadowCount.value = shadowIndex + 1;
        }
      }
      if (light.userData.aetherCSMCascade && light.userData.aetherCascadeIndex === 0) {
        lightUsesCSM[lightIndex] = 1;
      }
    }

    this.material.uniforms.uLightCount.value = lightCount;
    this.material.uniforms.uAmbientColor.value.copy(ambient);
    if (hemisphereIntensity > 0) {
      hemisphereSky.multiplyScalar(1 / hemisphereIntensity);
      hemisphereGround.multiplyScalar(1 / hemisphereIntensity);
    }
    this.material.uniforms.uHemisphereSky.value.copy(hemisphereSky);
    this.material.uniforms.uHemisphereGround.value.copy(hemisphereGround);
    this.material.uniforms.uHemisphereIntensity.value = hemisphereIntensity;
    const coefficients = this.material.uniforms.uIrradianceSH.value as THREE.Vector3[];
    for (let i = 0; i < 9; i++) coefficients[i].copy(sh[i]);
    this.material.uniforms.uSHIntensity.value = shIntensity;

    localProbes.sort((a, b) => a.distanceSquared - b.distanceSquared);
    const localProbePositions = this.material.uniforms.uIrradianceProbePositionRadius.value as THREE.Vector4[];
    const localProbeSH = this.material.uniforms.uLocalIrradianceSH.value as THREE.Vector3[];
    const localProbeCount = Math.min(8, localProbes.length);
    for (let probeIndex = 0; probeIndex < 8; probeIndex++) {
      localProbePositions[probeIndex].set(0, 0, 0, 0);
      for (let coefficientIndex = 0; coefficientIndex < 9; coefficientIndex++) {
        localProbeSH[probeIndex * 9 + coefficientIndex].set(0, 0, 0);
      }
    }
    for (let probeIndex = 0; probeIndex < localProbeCount; probeIndex++) {
      const entry = localProbes[probeIndex];
      localProbePositions[probeIndex].set(entry.position.x, entry.position.y, entry.position.z, entry.radius);
      for (let coefficientIndex = 0; coefficientIndex < 9; coefficientIndex++) {
        localProbeSH[probeIndex * 9 + coefficientIndex]
          .copy(entry.probe.sh.coefficients[coefficientIndex])
          .multiplyScalar(entry.probe.intensity);
      }
    }
    this.material.uniforms.uLocalIrradianceProbeCount.value = localProbeCount;

    reflectionProbes.sort((a, b) => {
      const influenceA = reflectionProbeInfluenceAtPosition(
        cameraWorldPosition, a.position, a.radius, a.boxHalfExtents,
      );
      const influenceB = reflectionProbeInfluenceAtPosition(
        cameraWorldPosition, b.position, b.radius, b.boxHalfExtents,
      );
      return influenceB - influenceA || a.distanceSquared - b.distanceSquared;
    });
    const reflectionCount = Math.min(2, reflectionProbes.length);
    const reflectionPositions = this.material.uniforms.uReflectionProbePositionRadius.value as THREE.Vector4[];
    const reflectionBoxHalfExtents = this.material.uniforms.uReflectionProbeBoxHalfExtents.value as THREE.Vector3[];
    for (let i = 0; i < 2; i++) {
      reflectionPositions[i].set(0, 0, 0, 0);
      reflectionBoxHalfExtents[i].set(0, 0, 0);
    }
    this.material.uniforms.uReflectionProbe0.value = reflectionCount > 0 ? reflectionProbes[0].texture : null;
    this.material.uniforms.uReflectionProbe1.value = reflectionCount > 1 ? reflectionProbes[1].texture : null;
    for (let i = 0; i < reflectionCount; i++) {
      const entry = reflectionProbes[i];
      reflectionPositions[i].set(entry.position.x, entry.position.y, entry.position.z, entry.radius);
      if (entry.boxHalfExtents) reflectionBoxHalfExtents[i].copy(entry.boxHalfExtents);
    }
    this.material.uniforms.uReflectionProbeCount.value = reflectionCount;

    let shadowCascadeCount = 0;
    while (shadowCascadeCount < 4 && csmAvailable[shadowCascadeCount]) shadowCascadeCount++;
    this.material.uniforms.uCSMCascadeCount.value = shadowCascadeCount;

    this.currentLightCount = lightCount;
    this.currentProbeCount = probeCount;
    this.currentLocalProbeCount = localProbeCount;
    this.currentShadowCascadeCount = shadowCascadeCount;
    this.currentReflectionProbeCount = reflectionCount;
  }

  render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
  ): void {
    if (this.disposed || !this.gBuffer.supported) return;

    this.updateLightingState();
    const textures = this.gBuffer.textures;
    if (textures.length < 4 || !this.gBuffer.depthTexture) return;

    this.material.uniforms.tForwardColor.value = textures[0];
    this.material.uniforms.tNormalRoughness.value = textures[1];
    this.material.uniforms.tAlbedoMetalness.value = textures[2];
    this.material.uniforms.tEmissive.value = textures[3];
    this.material.uniforms.tFoliageSSSProfile.value = textures[4] ?? null;
    this.material.uniforms.tDepth.value = this.gBuffer.depthTexture;
    this.material.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);
    this.material.uniforms.uInverseView.value.copy(this.camera.matrixWorld);

    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.quad.render(renderer);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.material.dispose();
    this.quad.dispose();
  }
}
