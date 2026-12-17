import * as THREE from 'three';
import { InstancedMeshComponent, LODComponent } from './RenderComponents';

export interface VegetationWindOptions {
  amplitude?: number;
  frequency?: number;
  speed?: number;
  gustStrength?: number;
}

export interface VegetationFoliageOptions {
  transmissionStrength?: number;
  transmissionColor?: THREE.ColorRepresentation;
  thickness?: number;
  thicknessMap?: THREE.Texture;
  absorptionColor?: THREE.ColorRepresentation;
  scatteringPower?: number;
  transmissionWrap?: number;
}

export interface VegetationScatterOptions {
  count: number;
  areaX: number;
  areaZ: number;
  seed?: number;
  minScale?: number;
  maxScale?: number;
  minScaleY?: number;
  maxScaleY?: number;
  heightAt: (x: number, z: number) => number;
  normalAt?: (x: number, z: number) => THREE.Vector3;
  densityAt?: (x: number, z: number) => number;
  minUpDot?: number;
  alignToNormal?: boolean;
  colorJitter?: number;
  hueJitter?: number;
  wind?: VegetationWindOptions;
  foliage?: VegetationFoliageOptions;
  /** GPU per-instance frustum rejection; enabled by default for vegetation batches. */
  gpuCulling?: boolean;
}

function installVegetationGpuFrustumCulling(
  geometry: THREE.BufferGeometry,
  materials: THREE.Material[],
  deformationMargin = 0,
): (camera: THREE.Camera) => void {
  geometry.computeBoundingSphere();
  const geometryRadius = (geometry.boundingSphere?.radius ?? 1) + Math.max(deformationMargin, 0);
  const projectionView = new THREE.Matrix4();
  const frustum = new THREE.Frustum();
  const planes = Array.from({ length: 6 }, () => new THREE.Vector4());
  const update = (camera: THREE.Camera): void => {
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    projectionView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projectionView);
    for (let index = 0; index < 6; index++) {
      const plane = frustum.planes[index];
      planes[index].set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    }
    for (const material of materials) {
      const shader = material.userData.aetherVegetationCullShader as {
        uniforms: Record<string, { value: unknown }>;
      } | undefined;
      if (!shader) continue;
      const target = shader.uniforms.aetherFrustumPlanes.value as THREE.Vector4[];
      for (let index = 0; index < 6; index++) target[index].copy(planes[index]);
    }
  };
  for (const material of materials) {
    const originalCompile = material.onBeforeCompile;
    const originalCacheKey = material.customProgramCacheKey;
    material.onBeforeCompile = (shader, renderer) => {
      originalCompile.call(material, shader, renderer);
      shader.uniforms.aetherFrustumPlanes = {
        value: Array.from({ length: 6 }, () => new THREE.Vector4()),
      };
      shader.uniforms.aetherCullRadius = { value: geometryRadius };
      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        `#include <common>
uniform vec4 aetherFrustumPlanes[6];
uniform float aetherCullRadius;`,
      );
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>
#ifdef USE_INSTANCING
  vec4 aetherInstanceWorldCenter = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float aetherModelScale = max(length(modelMatrix[0].xyz),
    max(length(modelMatrix[1].xyz), length(modelMatrix[2].xyz)));
  float aetherInstanceScale = max(length(instanceMatrix[0].xyz),
    max(length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)));
  float aetherInstanceRadius = aetherCullRadius * aetherModelScale * aetherInstanceScale;
  bool aetherInstanceVisible = true;
  for (int aetherPlaneIndex = 0; aetherPlaneIndex < 6; aetherPlaneIndex++) {
    if (dot(aetherFrustumPlanes[aetherPlaneIndex].xyz, aetherInstanceWorldCenter.xyz) +
        aetherFrustumPlanes[aetherPlaneIndex].w < -aetherInstanceRadius) {
      aetherInstanceVisible = false;
    }
  }
  if (!aetherInstanceVisible) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
#endif`,
      );
      material.userData.aetherVegetationCullShader = shader;
    };
    material.customProgramCacheKey = () =>
      originalCacheKey.call(material) + '|aether-vegetation-gpu-frustum-cull-v1';
    material.needsUpdate = true;
  }
  return update;
}

/** Deterministic, seeded vegetation placement using one GPU instanced batch. */
export class VegetationScatter {
  static create(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    options: VegetationScatterOptions,
  ): InstancedMeshComponent {
    const count = options.count;
    if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) {
      throw new RangeError('Vegetation count must be an integer from 0 to 1000000.');
    }
    if (!Number.isFinite(options.areaX) || options.areaX <= 0 ||
        !Number.isFinite(options.areaZ) || options.areaZ <= 0) {
      throw new RangeError('Vegetation area dimensions must be positive.');
    }
    const minScale = options.minScale ?? 0.8;
    const maxScale = options.maxScale ?? 1.25;
    const minUpDot = options.minUpDot ?? 0.75;
    const minScaleY = options.minScaleY ?? minScale;
    const maxScaleY = options.maxScaleY ?? maxScale;
    const colorJitter = options.colorJitter ?? 0.06;
    const hueJitter = options.hueJitter ?? 0;
    if (!Number.isFinite(minScale) || !Number.isFinite(maxScale) || minScale <= 0 || maxScale < minScale ||
        !Number.isFinite(minScaleY) || !Number.isFinite(maxScaleY) || minScaleY <= 0 || maxScaleY < minScaleY) {
      throw new RangeError('Vegetation scale range is invalid.');
    }
    if (!Number.isFinite(minUpDot) || minUpDot < -1 || minUpDot > 1) {
      throw new RangeError('minUpDot must be in [-1, 1].');
    }
    if (!Number.isFinite(colorJitter) || colorJitter < 0 || colorJitter > 1) {
      throw new RangeError('colorJitter must be in [0, 1].');
    }
    if (!Number.isFinite(hueJitter) || hueJitter < 0 || hueJitter > 0.5) {
      throw new RangeError('hueJitter must be in [0, 0.5].');
    }
    const wind = options.wind;
    const windAmplitude = wind?.amplitude ?? 0.12;
    const windFrequency = wind?.frequency ?? 0.08;
    const windSpeed = wind?.speed ?? 1;
    const windGust = wind?.gustStrength ?? 0.2;
    if (wind && (!Number.isFinite(windAmplitude) || windAmplitude < 0 || windAmplitude > 2 ||
        !Number.isFinite(windFrequency) || windFrequency < 0 || windFrequency > 10 ||
        !Number.isFinite(windSpeed) || windSpeed < 0 || windSpeed > 20 ||
        !Number.isFinite(windGust) || windGust < 0 || windGust > 1)) {
      throw new RangeError('Vegetation wind settings are outside supported ranges.');
    }

    let state = (options.seed ?? 0x6d2b79f5) >>> 0;
    const random = (): number => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };

    const gpuCulling = options.gpuCulling ?? count >= 1024;
    let activeMaterial = material;
    let activeGeometry = geometry;
    let windTimeUniform: { value: number } | undefined;
    let depthWindTimeUniform: { value: number } | undefined;
    let windBaseY = 0;
    let windTopY = 1;
    let depthMaterial: THREE.MeshDepthMaterial | undefined;
    if (wind) {
      activeGeometry = geometry.clone();
      if (!activeGeometry.boundingBox) activeGeometry.computeBoundingBox();
      const bounds = activeGeometry.boundingBox;
      const baseY = bounds?.min.y ?? 0;
      const topY = Math.max(baseY + 0.001, bounds?.max.y ?? 1);
      windBaseY = baseY;
      windTopY = topY;
      const maxDisplacement = windAmplitude * (1.22 + windGust);
      if (bounds) {
        bounds.expandByVector(new THREE.Vector3(maxDisplacement, 0, maxDisplacement));
        activeGeometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());
      }

      const commonWindCode = `#include <common>
uniform float aetherWindTime;
uniform float aetherWindAmplitude;
uniform float aetherWindFrequency;
uniform float aetherWindSpeed;
uniform float aetherWindGust;
uniform float aetherWindBaseY;
uniform float aetherWindTopY;`;
      const injectWind = (
        targetMaterial: THREE.Material,
        assignTime: (uniform: { value: number }) => void,
        suffix: string,
      ): void => {
        const originalCompile = targetMaterial.onBeforeCompile;
        const originalCacheKey = targetMaterial.customProgramCacheKey;
        targetMaterial.onBeforeCompile = (shader, activeRenderer) => {
          originalCompile.call(targetMaterial, shader, activeRenderer);
          const timeUniform = { value: 0 };
          shader.uniforms.aetherWindTime = timeUniform;
          shader.uniforms.aetherWindAmplitude = { value: windAmplitude };
          shader.uniforms.aetherWindFrequency = { value: windFrequency };
          shader.uniforms.aetherWindSpeed = { value: windSpeed };
          shader.uniforms.aetherWindGust = { value: windGust };
          shader.uniforms.aetherWindBaseY = { value: baseY };
          shader.uniforms.aetherWindTopY = { value: topY };
          assignTime(timeUniform);
          shader.vertexShader = shader.vertexShader.replace('#include <common>', commonWindCode);
          const windEvaluation = `float aetherWindHeightT = clamp(
  (position.y - aetherWindBaseY) / max(aetherWindTopY - aetherWindBaseY, 0.001), 0.0, 1.0
);
float aetherWindHeight = aetherWindHeightT * aetherWindHeightT *
  (3.0 - 2.0 * aetherWindHeightT);
float aetherWindHeightDerivative = 6.0 * aetherWindHeightT *
  (1.0 - aetherWindHeightT) / max(aetherWindTopY - aetherWindBaseY, 0.001);
vec3 aetherWindOrigin = modelMatrix[3].xyz;
#ifdef USE_INSTANCING
  aetherWindOrigin = instanceMatrix[3].xyz;
#endif
float aetherWindPhase = aetherWindTime * aetherWindSpeed +
  dot(aetherWindOrigin.xz, vec2(aetherWindFrequency, aetherWindFrequency * 0.73));
float aetherWindWavePhase = aetherWindPhase + position.y * 0.45;
float aetherWindWave = sin(aetherWindWavePhase) * aetherWindAmplitude;
float aetherWindWaveDerivative = cos(aetherWindWavePhase) *
  0.45 * aetherWindAmplitude;
// A second, shorter-wavelength gust breaks the synchronized billboard-like
// motion of dense foliage while keeping the deformation deterministic.
float aetherWindDetailPhase = aetherWindPhase * 1.37 + position.y * 1.13 +
  dot(position.xz, vec2(0.17, -0.13));
float aetherWindDetail = sin(aetherWindDetailPhase) * aetherWindAmplitude * 0.22;
float aetherWindDetailDerivative = cos(aetherWindDetailPhase) *
  1.13 * aetherWindAmplitude * 0.22;
float aetherWindGustWave = sin(aetherWindTime * aetherWindSpeed * 0.31 +
  dot(aetherWindOrigin.xz, vec2(0.031, -0.047))) *
  aetherWindAmplitude * aetherWindGust;
float aetherWindCombined = aetherWindWave + aetherWindDetail + aetherWindGustWave;
float aetherWindNormalSlopeX = (aetherWindWaveDerivative + aetherWindDetailDerivative) * aetherWindHeight +
  aetherWindCombined * aetherWindHeightDerivative;
float aetherWindNormalSlopeZ = (aetherWindWaveDerivative * 0.38 + aetherWindDetailDerivative * 0.62) *
  aetherWindHeight + (aetherWindWave * 0.38 + aetherWindDetail * 0.62 +
  aetherWindGustWave * 0.25) * aetherWindHeightDerivative;`;
          const windDisplacement = `transformed.x += aetherWindCombined * aetherWindHeight;
transformed.z += (aetherWindWave * 0.38 + aetherWindDetail * 0.62 +
  aetherWindGustWave * 0.25) * aetherWindHeight;`;
          if (shader.vertexShader.includes('#include <defaultnormal_vertex>')) {
            // Apply the inverse-transpose approximation of the bend Jacobian
            // after morph/skin normal transforms but before view-space conversion.
            shader.vertexShader = shader.vertexShader.replace(
              '#include <defaultnormal_vertex>',
              `${windEvaluation}
objectNormal.x -= aetherWindNormalSlopeX * objectNormal.y;
objectNormal.z -= aetherWindNormalSlopeZ * objectNormal.y;
#include <defaultnormal_vertex>`,
            );
            shader.vertexShader = shader.vertexShader.replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
${windDisplacement}`,
            );
          } else {
            // Depth materials do not carry normals, but must use the exact same
            // evaluated displacement as the visible foliage to keep shadows aligned.
            shader.vertexShader = shader.vertexShader.replace(
              '#include <begin_vertex>',
              `${windEvaluation}
#include <begin_vertex>
${windDisplacement}`,
            );
          }
        };
        targetMaterial.customProgramCacheKey = () => originalCacheKey.call(targetMaterial) + suffix;
      };

      const windMaterial = material.clone();
      injectWind(windMaterial, uniform => { windTimeUniform = uniform; }, '|aether-vegetation-wind-v2');
      activeMaterial = windMaterial;
      depthMaterial = new THREE.MeshDepthMaterial();
      injectWind(depthMaterial, uniform => { depthWindTimeUniform = uniform; }, '|aether-vegetation-wind-depth-v2');
    }

    const windMaterialForDisposal = wind ? activeMaterial : undefined;
    const foliage = options.foliage;
    if (foliage) {
      const transmissionStrength = foliage.transmissionStrength ?? 0.65;
      const thickness = foliage.thickness ?? 0.35;
      const transmissionWrap = foliage.transmissionWrap ?? 0.3;
      const thicknessMap = foliage.thicknessMap ?? null;
      const absorptionColor = new THREE.Color(foliage.absorptionColor ?? '#6f9b50');
      const scatteringPower = foliage.scatteringPower ?? 1.5;
      if (!Number.isFinite(transmissionStrength) || transmissionStrength < 0 || transmissionStrength > 2 ||
          !Number.isFinite(thickness) || thickness < 0 || thickness > 1 ||
          !Number.isFinite(transmissionWrap) || transmissionWrap < 0 || transmissionWrap > 1 ||
          !Number.isFinite(scatteringPower) || scatteringPower < 0.25 || scatteringPower > 8) {
        throw new RangeError('Foliage transmission strength must be in [0, 2], thickness and wrap in [0, 1], and scatteringPower in [0.25, 8].');
      }
      const transmissionColor = new THREE.Color(foliage.transmissionColor ?? '#b7e58a');
      // Wind already owns an isolated material; extend that same material so its
      // onBeforeCompile hook is preserved when foliage shading is composed.
      const foliageMaterial = wind ? activeMaterial : activeMaterial.clone();
      foliageMaterial.side = THREE.DoubleSide;
      foliageMaterial.defines = {
        ...(foliageMaterial.defines ?? {}),
        USE_UV: '',
        AETHER_FOLIAGE_SSS: '',
      };
      const originalProgramCacheKey = foliageMaterial.customProgramCacheKey;
      const originalCompile = foliageMaterial.onBeforeCompile;
      foliageMaterial.onBeforeCompile = (shader, activeRenderer) => {
        originalCompile.call(foliageMaterial, shader, activeRenderer);
        shader.uniforms.aetherFoliageTransmissionColor = { value: transmissionColor };
        shader.uniforms.aetherFoliageTransmissionStrength = { value: transmissionStrength };
        shader.uniforms.aetherFoliageThickness = { value: thickness };
        shader.uniforms.aetherFoliageTransmissionWrap = { value: transmissionWrap };
        shader.uniforms.aetherFoliageThicknessMap = { value: thicknessMap };
        shader.uniforms.aetherFoliageUseThicknessMap = { value: thicknessMap ? 1 : 0 };
        shader.uniforms.aetherFoliageAbsorptionColor = { value: absorptionColor };
        shader.uniforms.aetherFoliageScatteringPower = { value: scatteringPower };
        shader.vertexShader = shader.vertexShader.replace(
          '#include <common>',
          `#include <common>
varying vec2 vAetherFoliageUv;`,
        );
        shader.vertexShader = shader.vertexShader.replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
vAetherFoliageUv = uv;`,
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <common>',
          `#include <common>
varying vec2 vAetherFoliageUv;
uniform vec3 aetherFoliageTransmissionColor;
uniform float aetherFoliageTransmissionStrength;
uniform float aetherFoliageThickness;
uniform float aetherFoliageTransmissionWrap;
uniform sampler2D aetherFoliageThicknessMap;
uniform float aetherFoliageUseThicknessMap;
uniform vec3 aetherFoliageAbsorptionColor;
uniform float aetherFoliageScatteringPower;
float aetherFoliageSurfaceThickness() {
  float mapThickness = 1.0;
  if (aetherFoliageUseThicknessMap > 0.5) {
    mapThickness = texture2D(aetherFoliageThicknessMap, vAetherFoliageUv).r;
  }
  return clamp(aetherFoliageThickness * mapThickness, 0.0, 1.0);
}
vec3 aetherFoliageScatterProfileAtThickness(float surfaceThickness) {
  return exp(-aetherFoliageAbsorptionColor * surfaceThickness * 4.0);
}
vec3 aetherFoliageScatterProfile() {
  return aetherFoliageScatterProfileAtThickness(aetherFoliageSurfaceThickness());
}
float aetherFoliageBackLighting(vec3 lightDirection, vec3 surfaceNormal, float surfaceThickness) {
  float backFaceNdotL = max(dot(-surfaceNormal, lightDirection), 0.0);
  float wrapped = clamp((backFaceNdotL + aetherFoliageTransmissionWrap) /
    (1.0 + aetherFoliageTransmissionWrap), 0.0, 1.0);
  float directionalLobe = pow(backFaceNdotL, aetherFoliageScatteringPower);
  return (directionalLobe + wrapped * 0.25) * exp(-surfaceThickness * 2.0);
}`,
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
float aetherFoliageSurfaceThicknessForLighting = aetherFoliageSurfaceThickness();
vec3 aetherFoliageScatterProfileForLighting =
  aetherFoliageScatterProfileAtThickness(aetherFoliageSurfaceThicknessForLighting);
#if NUM_DIR_LIGHTS > 0
  for (int aetherLightIndex = 0; aetherLightIndex < NUM_DIR_LIGHTS; aetherLightIndex++) {
    float transmittance = aetherFoliageBackLighting(directionalLights[aetherLightIndex].direction, normal, aetherFoliageSurfaceThicknessForLighting);
    reflectedLight.directDiffuse += diffuseColor.rgb * aetherFoliageTransmissionColor * aetherFoliageScatterProfileForLighting *
      directionalLights[aetherLightIndex].color * aetherFoliageTransmissionStrength * transmittance;
  }
#endif
#if NUM_POINT_LIGHTS > 0
  for (int aetherLightIndex = 0; aetherLightIndex < NUM_POINT_LIGHTS; aetherLightIndex++) {
    vec3 toPointLight = pointLights[aetherLightIndex].position - geometryPosition;
    float pointDistance = length(toPointLight);
    vec3 pointDirection = toPointLight / max(pointDistance, 0.0001);
    float pointAttenuation = getDistanceAttenuation(
      pointDistance, pointLights[aetherLightIndex].distance, pointLights[aetherLightIndex].decay
    );
    float transmittance = aetherFoliageBackLighting(pointDirection, normal, aetherFoliageSurfaceThicknessForLighting) * pointAttenuation;
    reflectedLight.directDiffuse += diffuseColor.rgb * aetherFoliageTransmissionColor * aetherFoliageScatterProfileForLighting *
      pointLights[aetherLightIndex].color * aetherFoliageTransmissionStrength * transmittance;
  }
#endif
#if NUM_SPOT_LIGHTS > 0
  for (int aetherLightIndex = 0; aetherLightIndex < NUM_SPOT_LIGHTS; aetherLightIndex++) {
    vec3 toSpotLight = spotLights[aetherLightIndex].position - geometryPosition;
    float spotDistance = length(toSpotLight);
    vec3 spotDirectionToLight = toSpotLight / max(spotDistance, 0.0001);
    float spotAngle = dot(spotDirectionToLight, spotLights[aetherLightIndex].direction);
    float spotAttenuation = getSpotAttenuation(
      spotLights[aetherLightIndex].coneCos,
      spotLights[aetherLightIndex].penumbraCos,
      spotAngle
    );
    spotAttenuation *= getDistanceAttenuation(
      spotDistance, spotLights[aetherLightIndex].distance, spotLights[aetherLightIndex].decay
    );
    float transmittance = aetherFoliageBackLighting(spotDirectionToLight, normal, aetherFoliageSurfaceThicknessForLighting) * spotAttenuation;
    reflectedLight.directDiffuse += diffuseColor.rgb * aetherFoliageTransmissionColor * aetherFoliageScatterProfileForLighting *
      spotLights[aetherLightIndex].color * aetherFoliageTransmissionStrength * transmittance;
  }
#endif`,
        );
      };
      foliageMaterial.customProgramCacheKey = () =>
        originalProgramCacheKey.call(foliageMaterial) + '|aether-foliage-sss-v3-deferred-' + (thicknessMap ? 'map' : 'constant');
      activeMaterial = foliageMaterial;
      if (!depthMaterial) depthMaterial = new THREE.MeshDepthMaterial();
      depthMaterial.side = THREE.DoubleSide;
      const sourceMaterial = activeMaterial as THREE.MeshStandardMaterial;
      depthMaterial.map = sourceMaterial.map;
      depthMaterial.alphaMap = sourceMaterial.alphaMap;
      depthMaterial.alphaTest = sourceMaterial.alphaTest;
    }

    if (gpuCulling && activeMaterial === material) activeMaterial = material.clone();
    if (gpuCulling && !depthMaterial) {
      depthMaterial = new THREE.MeshDepthMaterial();
      depthMaterial.side = THREE.DoubleSide;
      const depthSource = activeMaterial as THREE.MeshStandardMaterial;
      depthMaterial.map = depthSource.map;
      depthMaterial.alphaMap = depthSource.alphaMap;
      depthMaterial.alphaTest = depthSource.alphaTest;
    }

    const batch = new InstancedMeshComponent(activeGeometry, activeMaterial, Math.max(1, count), 0);
    if (wind || foliage || gpuCulling) {
      if (wind) batch.ownGeometry(activeGeometry);
      if (wind || foliage || gpuCulling) batch.ownMaterial(activeMaterial as THREE.Material);
      if (windMaterialForDisposal && windMaterialForDisposal !== activeMaterial) {
        batch.ownMaterial(windMaterialForDisposal as THREE.Material);
      }
      if (depthMaterial) {
        batch.ownMaterial(depthMaterial);
        batch.mesh.customDepthMaterial = depthMaterial;
      }
      const updateWindTime = (): void => {
        const now = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
        if (windTimeUniform) windTimeUniform.value = now;
        if (depthWindTimeUniform) depthWindTimeUniform.value = now;
        if (wind) {
          // The motion-vector pass consumes this exact deformation state and
          // retains the previous frame's time independently of the color pass.
          batch.mesh.userData.aetherWindMotion = {
            time: now,
            amplitude: windAmplitude,
            frequency: windFrequency,
            speed: windSpeed,
            gust: windGust,
            baseY: windBaseY,
            topY: windTopY,
          };
        }
      };
      let updateGpuCull: ((camera: THREE.Camera) => void) | undefined;
      if (gpuCulling && depthMaterial) {
        updateGpuCull = installVegetationGpuFrustumCulling(
          activeGeometry, [activeMaterial, depthMaterial],
          wind ? windAmplitude * 1.5 : 0,
        );
      }
      const previousOnBeforeRender = batch.mesh.onBeforeRender;
      const previousOnBeforeShadow = batch.mesh.onBeforeShadow;
      batch.mesh.onBeforeRender = (renderer, scene, camera, renderGeometry, renderMaterial, group) => {
        previousOnBeforeRender.call(batch.mesh, renderer, scene, camera, renderGeometry, renderMaterial, group);
        updateWindTime();
        updateGpuCull?.(camera);
      };
      batch.mesh.onBeforeShadow = (renderer, object, camera, shadowCamera, renderGeometry, renderMaterial, group) => {
        previousOnBeforeShadow.call(batch.mesh, renderer, object, camera, shadowCamera, renderGeometry, renderMaterial, group);
        updateWindTime();
        updateGpuCull?.(shadowCamera);
      };
    }
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const matrix = new THREE.Matrix4();
    let accepted = 0;

    for (let attempt = 0; attempt < Math.max(count * 4, count); attempt++) {
      if (accepted >= count) break;
      const x = (random() - 0.5) * options.areaX;
      const z = (random() - 0.5) * options.areaZ;
      const y = options.heightAt(x, z);
      if (!Number.isFinite(y)) throw new RangeError('Vegetation heightAt returned a non-finite value.');

      if (options.densityAt) {
        const density = options.densityAt(x, z);
        if (!Number.isFinite(density) || density < 0 || density > 1) {
          throw new RangeError('Vegetation densityAt must return a value in [0, 1].');
        }
        if (random() > density) continue;
      }

      const normal = options.normalAt?.(x, z).clone().normalize() ?? up;
      if (!Number.isFinite(normal.x + normal.y + normal.z)) throw new RangeError('Vegetation normalAt returned an invalid normal.');
      if (normal.y < minUpDot) continue;

      position.set(x, y, z);
      const yaw = random() * Math.PI * 2;
      rotation.setFromAxisAngle(up, yaw);
      if (options.alignToNormal) {
        const align = new THREE.Quaternion().setFromUnitVectors(up, normal);
        rotation.premultiply(align);
      }
      const uniformScale = THREE.MathUtils.lerp(minScale, maxScale, random());
      const verticalScale = THREE.MathUtils.lerp(minScaleY, maxScaleY, random());
      scale.set(uniformScale, verticalScale, uniformScale);
      matrix.compose(position, rotation, scale);
      batch.setMatrixAt(accepted, matrix);

      if (colorJitter > 0 || hueJitter > 0) {
        if (hueJitter > 0) {
          const hue = (0.30 + (random() * 2 - 1) * hueJitter + 1) % 1;
          const saturation = 0.72 + random() * 0.2;
          const lightness = 0.42 + random() * 0.18;
          batch.setColorAt(accepted, new THREE.Color().setHSL(hue, saturation, lightness));
        } else {
          const tint = 1 - colorJitter + random() * colorJitter * 2;
          batch.setColorAt(accepted, new THREE.Color(tint, tint, tint));
        }
      }
      accepted++;
    }

    batch.setCount(accepted);
    batch.mesh.userData.aetherVegetationBudget = { baseCount: accepted, appliedScale: 1 };
    const sourceShaderIsNativeCompatible =
      material.onBeforeCompile === THREE.Material.prototype.onBeforeCompile &&
      material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey;
    const nativeTransmissionColor = new THREE.Color(foliage?.transmissionColor ?? '#b7e58a');
    const nativeAbsorptionColor = new THREE.Color(foliage?.absorptionColor ?? '#6f9b50');
    batch.mesh.userData.aetherNativeVegetation = {
      supported: sourceShaderIsNativeCompatible,
      wind: wind ? {
        amplitude: windAmplitude,
        frequency: windFrequency,
        speed: windSpeed,
        gust: windGust,
        baseY: windBaseY,
        topY: windTopY,
      } : null,
      foliage: foliage ? {
        transmissionStrength: foliage.transmissionStrength ?? 0.65,
        transmissionColor: [nativeTransmissionColor.r, nativeTransmissionColor.g, nativeTransmissionColor.b],
        thickness: foliage.thickness ?? 0.35,
        transmissionWrap: foliage.transmissionWrap ?? 0.3,
        absorptionColor: [nativeAbsorptionColor.r, nativeAbsorptionColor.g, nativeAbsorptionColor.b],
        scatteringPower: foliage.scatteringPower ?? 1.5,
        thicknessMap: foliage.thicknessMap ?? null,
        // Kept for compatibility with older editor diagnostics; native TSL now samples this map.
        thicknessMapUnsupported: false,
      } : null,
    };
    batch.commit();
    return batch;
  }
}

export interface VegetationClusterOptions extends VegetationScatterOptions {
  clusterSize?: number;
  lodDistance?: number;
  lowDetailGeometry: THREE.BufferGeometry;
  lowDetailMaterial: THREE.Material;
  lowDetailDensity?: number;
}

/**
 * Spatially partitions vegetation into independently bounded instanced
 * clusters. Each cluster owns a high/low detail pair and uses hysteretic LOD;
 * Three.js frustum culling then rejects whole cluster bounds before submission.
 */
export class VegetationClusterScatter {
  static create(
    highDetailGeometry: THREE.BufferGeometry,
    highDetailMaterial: THREE.Material,
    options: VegetationClusterOptions,
  ): LODComponent {
    const clusterSize = options.clusterSize ?? 32;
    const lodDistance = options.lodDistance ?? 72;
    const lowDetailDensity = options.lowDetailDensity ?? 0.42;
    if (!Number.isSafeInteger(options.count) || options.count < 0 || options.count > 1_000_000 ||
        !Number.isFinite(options.areaX) || options.areaX <= 0 ||
        !Number.isFinite(options.areaZ) || options.areaZ <= 0) {
      throw new RangeError('Vegetation cluster count and area dimensions are invalid.');
    }
    if (!Number.isFinite(clusterSize) || clusterSize < 4 || clusterSize > 256 ||
        !Number.isFinite(lodDistance) || lodDistance < clusterSize || lodDistance > 2000 ||
        !Number.isFinite(lowDetailDensity) || lowDetailDensity < 0.1 || lowDetailDensity > 1) {
      throw new RangeError('Vegetation cluster size, LOD distance, or low-detail density is invalid.');
    }
    const columns = Math.max(1, Math.ceil(options.areaX / clusterSize));
    const rows = Math.max(1, Math.ceil(options.areaZ / clusterSize));
    const clusterCount = columns * rows;
    if (!Number.isSafeInteger(clusterCount) || clusterCount > 4096) {
      throw new RangeError('Vegetation cluster count must not exceed 4096.');
    }
    const result = new LODComponent();
    const baseSeed = options.seed ?? 0x6d2b79f5;
    const position = new THREE.Vector3();

    try {
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          const index = row * columns + column;
          const count = Math.floor(options.count / clusterCount) +
            (index < options.count % clusterCount ? 1 : 0);
          if (count <= 0) continue;
          const width = Math.min(clusterSize, options.areaX - column * clusterSize);
          const depth = Math.min(clusterSize, options.areaZ - row * clusterSize);
          const centerX = -options.areaX * 0.5 + column * clusterSize + width * 0.5;
          const centerZ = -options.areaZ * 0.5 + row * clusterSize + depth * 0.5;
          const clusterOptions: VegetationScatterOptions = {
            ...options,
            count,
            areaX: width,
            areaZ: depth,
            seed: (baseSeed + Math.imul(index + 1, 0x9e3779b9)) >>> 0,
            heightAt: (x, z) => options.heightAt(x + centerX, z + centerZ),
            normalAt: options.normalAt
              ? (x, z) => options.normalAt!(x + centerX, z + centerZ)
              : undefined,
            densityAt: options.densityAt
              ? (x, z) => options.densityAt!(x + centerX, z + centerZ)
              : undefined,
          };
          const highBatch = VegetationScatter.create(
            highDetailGeometry, highDetailMaterial, clusterOptions,
          );
          result.own(highBatch);
          const lowBatch = VegetationScatter.create(
            options.lowDetailGeometry,
            options.lowDetailMaterial,
            { ...clusterOptions, count: Math.max(1, Math.floor(count * lowDetailDensity)) },
          );
          const cluster = new THREE.Group();
          cluster.name = 'AETHER_VEGETATION_CLUSTER_' + index;
          position.set(centerX, 0, centerZ);
          cluster.position.copy(position);
          const lod = new THREE.LOD();
          lod.autoUpdate = true;
          lod.addLevel(highBatch.createObject(), 0, clusterSize * 0.08);
          lod.addLevel(lowBatch.createObject(), lodDistance, clusterSize * 0.12);
          cluster.add(lod);
          result.lod.add(cluster);
          result.own(lowBatch);
        }
      }
      return result;
    } catch (error) {
      result.dispose();
      throw error;
    }
  }
}

/**
 * Applies a stable, deterministic density tier to meshes created by
 * VegetationScatter. Placement data and instance transforms remain resident;
 * only the submitted instance prefix changes, so recovery needs no rebuild.
 */
export function applyVegetationDensityScale(root: THREE.Object3D, scale: number): void {
  if (!Number.isFinite(scale) || scale < 0 || scale > 1) {
    throw new RangeError('Vegetation density scale must be in [0, 1].');
  }
  root.traverse(object => {
    const mesh = object as THREE.InstancedMesh;
    if (!mesh.isInstancedMesh) return;
    const budget = mesh.userData.aetherVegetationBudget as
      { baseCount?: number; appliedScale?: number } | undefined;
    if (!budget || !Number.isSafeInteger(budget.baseCount) ||
        (budget.baseCount as number) < 0 || budget.appliedScale === scale) return;
    mesh.count = Math.min(mesh.instanceMatrix.count, Math.floor((budget.baseCount as number) * scale));
    budget.appliedScale = scale;
  });
}
