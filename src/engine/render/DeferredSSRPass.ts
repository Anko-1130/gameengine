import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { DeferredGBuffer } from './DeferredGBuffer';

const fragmentShader = `
uniform sampler2D tSceneColor;
uniform sampler2D tNormalRoughness;
uniform sampler2D tDepth;
uniform mat4 uProjection;
uniform mat4 uInverseProjection;
uniform int uStepCount;
uniform float uMaxDistance;
uniform float uThickness;
uniform float uIntensity;
uniform vec2 uResolution;

varying vec2 vUv;

vec3 reconstructViewPosition(vec2 uv, float depth) {
  vec4 clipPosition = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPosition = uInverseProjection * clipPosition;
  return viewPosition.xyz / max(abs(viewPosition.w), 0.000001);
}

vec2 projectViewPosition(vec3 position) {
  vec4 clipPosition = uProjection * vec4(position, 1.0);
  return clipPosition.xy / clipPosition.w * 0.5 + 0.5;
}

void main() {
  vec4 baseColor = texture2D(tSceneColor, vUv);
  float depth = texture2D(tDepth, vUv).x;
  vec4 normalRoughness = texture2D(tNormalRoughness, vUv);

  if (depth >= 0.999999 || normalRoughness.a <= 0.0) {
    gl_FragColor = baseColor;
    return;
  }

  float roughness = clamp(normalRoughness.a, 0.04, 1.0);
  if (roughness >= 0.92) {
    gl_FragColor = baseColor;
    return;
  }

  vec3 surfacePosition = reconstructViewPosition(vUv, depth);
  vec3 normal = normalize(normalRoughness.xyz * 2.0 - 1.0);
  vec3 viewDirection = normalize(-surfacePosition);
  vec3 reflectionDirection = normalize(reflect(-viewDirection, normal));
  vec3 rayOrigin = surfacePosition + normal * 0.025 + reflectionDirection * 0.04;

  bool hit = false;
  vec2 hitUv = vec2(0.0);
  float previousDistance = 0.04;
  float hitDistance = 0.0;

  for (int stepIndex = 0; stepIndex < 48; stepIndex++) {
    if (stepIndex >= uStepCount) break;

    float rayDistance = 0.04 + uMaxDistance * (float(stepIndex + 1) / float(uStepCount));
    vec3 rayPosition = rayOrigin + reflectionDirection * rayDistance;
    if (rayPosition.z >= -0.02) break;

    vec2 sampleUv = projectViewPosition(rayPosition);
    if (sampleUv.x <= 0.002 || sampleUv.x >= 0.998 || sampleUv.y <= 0.002 || sampleUv.y >= 0.998) break;

    float sceneDepth = texture2D(tDepth, sampleUv).x;
    if (sceneDepth < 0.999999) {
      vec3 scenePosition = reconstructViewPosition(sampleUv, sceneDepth);
      float separation = scenePosition.z - rayPosition.z;
      if (separation >= 0.0 && separation <= uThickness + rayDistance * 0.002) {
        hit = true;
        hitUv = sampleUv;
        hitDistance = rayDistance;
        break;
      }
    }
    previousDistance = rayDistance;
  }

  if (!hit) {
    gl_FragColor = baseColor;
    return;
  }

  // Refine the first depth crossing to reduce coarse-step artifacts.
  float lowDistance = previousDistance;
  float highDistance = hitDistance;
  for (int refineIndex = 0; refineIndex < 5; refineIndex++) {
    float midDistance = (lowDistance + highDistance) * 0.5;
    vec3 midPosition = rayOrigin + reflectionDirection * midDistance;
    vec2 midUv = projectViewPosition(midPosition);
    float midDepth = texture2D(tDepth, midUv).x;
    if (midDepth >= 0.999999) {
      lowDistance = midDistance;
    } else {
      vec3 scenePosition = reconstructViewPosition(midUv, midDepth);
      if (midPosition.z < scenePosition.z) highDistance = midDistance;
      else lowDistance = midDistance;
      hitUv = midUv;
    }
  }

  vec3 reflectedColor = texture2D(tSceneColor, hitUv).rgb;
  float nDotV = max(dot(normal, viewDirection), 0.0);
  float fresnel = 0.04 + 0.96 * pow(1.0 - nDotV, 5.0);
  float edgeDistance = min(min(hitUv.x, 1.0 - hitUv.x), min(hitUv.y, 1.0 - hitUv.y));
  float edgeFade = smoothstep(0.0, 0.12, edgeDistance);
  float distanceFade = 1.0 - smoothstep(uMaxDistance * 0.65, uMaxDistance, hitDistance);
  float roughnessFade = pow(1.0 - roughness, 2.0);
  float confidence = edgeFade * distanceFade * roughnessFade;
  float reflectionWeight = clamp(uIntensity * fresnel * confidence, 0.0, 0.85);

  gl_FragColor = vec4(mix(baseColor.rgb, reflectedColor, reflectionWeight), baseColor.a);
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
 * Screen-space reflections for the deferred path. The pass ray-marches the
 * deferred depth/normal buffers and composites against deferred PBR lighting.
 * It intentionally leaves misses untouched so the existing environment and
 * forward fallback remain visible.
 */
export class DeferredSSRPass extends Pass {
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private disposed = false;
  private steps = 28;
  private maxDistance = 36;
  private thickness = 0.12;
  private intensity = 0.5;

  constructor(
    private readonly gBuffer: DeferredGBuffer,
    private readonly camera: THREE.Camera,
  ) {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tSceneColor: { value: null },
        tNormalRoughness: { value: null },
        tDepth: { value: null },
        uProjection: { value: new THREE.Matrix4() },
        uInverseProjection: { value: new THREE.Matrix4() },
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

  setQuality(quality: 'mobile' | 'balanced' | 'high'): void {
    this.steps = quality === 'high' ? 44 : quality === 'balanced' ? 28 : 16;
    this.maxDistance = quality === 'high' ? 52 : quality === 'balanced' ? 36 : 22;
    this.thickness = quality === 'high' ? 0.1 : quality === 'balanced' ? 0.12 : 0.16;
    this.material.uniforms.uStepCount.value = this.steps;
    this.material.uniforms.uMaxDistance.value = this.maxDistance;
    this.material.uniforms.uThickness.value = this.thickness;
  }

  setIntensity(intensity: number): void {
    this.intensity = THREE.MathUtils.clamp(intensity, 0, 1);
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
    if (textures.length < 2 || !depthTexture) return;

    this.material.uniforms.tSceneColor.value = readBuffer.texture;
    this.material.uniforms.tNormalRoughness.value = textures[1];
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
