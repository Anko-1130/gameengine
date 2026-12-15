import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { DeferredGBuffer } from './DeferredGBuffer';

const fragmentShader = `
uniform sampler2D tSceneColor;
uniform sampler2D tNormalRoughness;
uniform sampler2D tAlbedoMetalness;
uniform sampler2D tDepth;
uniform mat4 uProjection;
uniform mat4 uInverseProjection;
uniform int uRayCount;
uniform int uStepCount;
uniform float uMaxDistance;
uniform float uThickness;
uniform float uIntensity;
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
  vec4 baseColor = texture2D(tSceneColor, vUv);
  float depth = texture2D(tDepth, vUv).x;
  vec4 normalRoughness = texture2D(tNormalRoughness, vUv);
  vec4 albedoMetalness = texture2D(tAlbedoMetalness, vUv);

  if (depth >= 0.999999 || normalRoughness.a <= 0.0 || uIntensity <= 0.0) {
    gl_FragColor = baseColor;
    return;
  }

  float metalness = clamp(albedoMetalness.a, 0.0, 1.0);
  if (metalness >= 0.92) {
    gl_FragColor = baseColor;
    return;
  }

  vec3 surfacePosition = reconstructViewPosition(vUv, depth);
  vec3 normal = normalize(normalRoughness.xyz * 2.0 - 1.0);
  vec3 helperAxis = abs(normal.z) < 0.95 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 tangent = normalize(cross(helperAxis, normal));
  vec3 bitangent = normalize(cross(normal, tangent));
  float noise = hash12(floor(vUv * uResolution));

  vec3 accumulatedRadiance = vec3(0.0);
  float totalConfidence = 0.0;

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
    bool foundHit = false;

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
            float edgeDistance = min(
              min(sampleUv.x, 1.0 - sampleUv.x),
              min(sampleUv.y, 1.0 - sampleUv.y)
            );
            float edgeFade = smoothstep(0.0, 0.1, edgeDistance);
            float distanceFade = 1.0 - smoothstep(uMaxDistance * 0.65, uMaxDistance, rayDistance);
            float confidence = hitFacing * edgeFade * distanceFade;
            vec3 incomingRadiance = texture2D(tSceneColor, sampleUv).rgb;
            accumulatedRadiance += incomingRadiance * confidence;
            totalConfidence += confidence;
            foundHit = true;
          }
        }
      }

      if (foundHit) break;
    }
  }

  // Cosine-weighted hemisphere samples estimate diffuse incident radiance.
  // Misses contribute zero, naturally limiting leakage at screen boundaries.
  vec3 indirectRadiance = accumulatedRadiance / float(max(uRayCount, 1));
  vec3 diffuseAlbedo = max(albedoMetalness.rgb, vec3(0.0)) * (1.0 - metalness);
  indirectRadiance *= diffuseAlbedo * uIntensity;
  float luminance = dot(indirectRadiance, vec3(0.2126, 0.7152, 0.0722));
  if (luminance > 1.25) indirectRadiance *= 1.25 / luminance;

  gl_FragColor = vec4(max(baseColor.rgb + indirectRadiance, vec3(0.0)), baseColor.a);
}
`;

const vertexShader = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Adds one-bounce screen-space diffuse color bleeding to the deferred path.
 * It complements SH probes but is deliberately view-dependent and cannot
 * receive contributions from geometry outside the current depth/color buffers.
 */
export class DeferredSSGIPass extends Pass {
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private disposed = false;
  private rays = 4;
  private steps = 8;
  private maxDistance = 3.5;
  private thickness = 0.14;
  private intensity = 0.16;

  constructor(
    private readonly gBuffer: DeferredGBuffer,
    private readonly camera: THREE.Camera,
  ) {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tSceneColor: { value: null },
        tNormalRoughness: { value: null },
        tAlbedoMetalness: { value: null },
        tDepth: { value: null },
        uProjection: { value: new THREE.Matrix4() },
        uInverseProjection: { value: new THREE.Matrix4() },
        uRayCount: { value: this.rays },
        uStepCount: { value: this.steps },
        uMaxDistance: { value: this.maxDistance },
        uThickness: { value: this.thickness },
        uIntensity: { value: this.intensity },
        uResolution: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  get rayCount(): number {
    return this.rays;
  }

  get stepCount(): number {
    return this.steps;
  }

  get currentIntensity(): number {
    return this.intensity;
  }

  setQuality(quality: 'mobile' | 'balanced' | 'high'): void {
    this.rays = quality === 'high' ? 8 : quality === 'balanced' ? 4 : 2;
    this.steps = quality === 'high' ? 16 : quality === 'balanced' ? 8 : 5;
    this.maxDistance = quality === 'high' ? 5.0 : quality === 'balanced' ? 3.5 : 2.2;
    this.thickness = quality === 'high' ? 0.1 : quality === 'balanced' ? 0.14 : 0.2;
    this.intensity = quality === 'high' ? 0.22 : quality === 'balanced' ? 0.16 : 0.1;
    this.material.uniforms.uRayCount.value = this.rays;
    this.material.uniforms.uStepCount.value = this.steps;
    this.material.uniforms.uMaxDistance.value = this.maxDistance;
    this.material.uniforms.uThickness.value = this.thickness;
    this.material.uniforms.uIntensity.value = this.intensity;
  }

  setIntensity(intensity: number): void {
    this.intensity = THREE.MathUtils.clamp(intensity, 0, 0.5);
    this.material.uniforms.uIntensity.value = this.intensity;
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
    const textures = this.gBuffer.textures;
    const depthTexture = this.gBuffer.depthTexture;
    if (textures.length < 3 || !depthTexture) return;

    this.material.uniforms.tSceneColor.value = readBuffer.texture;
    this.material.uniforms.tNormalRoughness.value = textures[1];
    this.material.uniforms.tAlbedoMetalness.value = textures[2];
    this.material.uniforms.tDepth.value = depthTexture;
    this.material.uniforms.uProjection.value.copy(this.camera.projectionMatrix);
    this.material.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);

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
