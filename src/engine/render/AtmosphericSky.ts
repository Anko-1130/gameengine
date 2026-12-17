import * as THREE from 'three';
import { AtmosphereLut } from './AtmosphereLut';
import { AtmosphereScatteringLut } from './AtmosphereScatteringLut';
import { VolumetricCloudField } from './VolumetricCloudField';

export interface AtmosphereLightingState {
  daylight: number;
  skyColor: THREE.Color;
  groundColor: THREE.Color;
  hemisphereIntensity: number;
}

/**
 * Procedural Rayleigh/Mie sky dome.
 *
 * The shader is evaluated in world direction space, so camera translation does
 * not create parallax. The dome is camera-centered and is intentionally kept
 * out of the depth buffer. Sun direction is supplied by the active CSM light.
 */
export class AtmosphericSky {
  readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  readonly sunDirection = new THREE.Vector3(0.3, 0.82, 0.48).normalize();
  readonly state: AtmosphereLightingState = {
    daylight: 1,
    skyColor: new THREE.Color(0x91bce8),
    groundColor: new THREE.Color(0x51483e),
    hemisphereIntensity: 1.25,
  };

  private readonly cameraOffset = new THREE.Vector3();
  private readonly atmosphereLut = new AtmosphereLut();
  private readonly scatteringLut = new AtmosphereScatteringLut();
  private readonly cloudField = new VolumetricCloudField();

  constructor(radius = 900) {
    if (!Number.isFinite(radius) || radius < 100) {
      throw new RangeError('Atmosphere sky radius must be at least 100.');
    }
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uSunDirection: { value: this.sunDirection },
        uSunIntensity: { value: 18.0 },
        uRayleighStrength: { value: 1.0 },
        uMieStrength: { value: 0.85 },
        uExposure: { value: 1.0 },
        uAtmosphereLut: { value: this.atmosphereLut.texture },
        uAtmosphereLutSize: { value: new THREE.Vector2(this.atmosphereLut.width, this.atmosphereLut.height) },
        uAtmosphereScatteringLut: { value: this.scatteringLut.texture },
        uAtmosphereScatteringLutSize: { value: new THREE.Vector3(this.scatteringLut.width, this.scatteringLut.height, this.scatteringLut.sunSlices) },
        uCloudTime: { value: 0 },
        uCloudCoverage: { value: 0.52 },
        uCloudDensity: { value: 0.68 },
        uCloudSpeed: { value: 0.004 },
        uCloudDensityAtlas: { value: this.cloudField.densityTexture },
        uCloudAtlasSize: { value: this.cloudField.atlasSize },
        uCloudVolumeSize: { value: this.cloudField.volumeSize },
        uCloudAtlasTiles: { value: new THREE.Vector2(this.cloudField.atlasColumns, Math.ceil(this.cloudField.volumeSize.z / this.cloudField.atlasColumns)) },
      },
      vertexShader: `
varying vec3 vWorldDirection;
void main() {
  vWorldDirection = normalize(mat3(modelMatrix) * position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`,
      fragmentShader: `
uniform vec3 uSunDirection;
uniform float uSunIntensity;
uniform float uRayleighStrength;
uniform float uMieStrength;
uniform float uExposure;
uniform sampler2D uAtmosphereLut;
uniform vec2 uAtmosphereLutSize;
uniform sampler2D uAtmosphereScatteringLut;
uniform vec3 uAtmosphereScatteringLutSize;
uniform float uCloudTime;
uniform float uCloudCoverage;
uniform float uCloudDensity;
uniform float uCloudSpeed;
uniform sampler2D uCloudDensityAtlas;
uniform vec2 uCloudAtlasSize;
uniform vec3 uCloudVolumeSize;
uniform vec2 uCloudAtlasTiles;
varying vec3 vWorldDirection;

const float PI = 3.141592653589793;
float rayleighPhase(float cosine) {
  return 3.0 * (1.0 + cosine * cosine) / (16.0 * PI);
}

vec4 sampleAtmosphereLut(float cosine, float altitude) {
  vec2 uv = vec2(clamp(cosine * 0.5 + 0.5, 0.0, 1.0), clamp(altitude, 0.0, 1.0));
  vec2 pixel = uv * (uAtmosphereLutSize - 1.0);
  vec2 base = floor(pixel);
  vec2 f = fract(pixel);
  vec2 invSize = 1.0 / uAtmosphereLutSize;
  vec2 uv00 = (base + vec2(0.5, 0.5)) * invSize;
  vec2 uv10 = (base + vec2(1.5, 0.5)) * invSize;
  vec2 uv01 = (base + vec2(0.5, 1.5)) * invSize;
  vec2 uv11 = (base + vec2(1.5, 1.5)) * invSize;
  vec4 a = mix(texture2D(uAtmosphereLut, uv00), texture2D(uAtmosphereLut, uv10), f.x);
  vec4 b = mix(texture2D(uAtmosphereLut, uv01), texture2D(uAtmosphereLut, uv11), f.x);
  return mix(a, b, f.y);
}
vec4 sampleAtmosphereScatteringSlice(float viewCosine, float altitude, float sliceIndex) {
  vec2 dimensions = uAtmosphereScatteringLutSize.xy;
  vec2 pixel = vec2(clamp(viewCosine * 0.5 + 0.5, 0.0, 1.0),
    clamp(altitude, 0.0, 1.0)) * (dimensions - 1.0);
  vec2 base = floor(pixel);
  vec2 f = fract(pixel);
  float rowBase = sliceIndex * dimensions.y;
  vec2 uv00 = vec2(base.x + 0.5, rowBase + base.y + 0.5) /
    vec2(dimensions.x, dimensions.y * uAtmosphereScatteringLutSize.z);
  vec2 uv10 = uv00 + vec2(1.0 / dimensions.x, 0.0);
  vec2 uv01 = uv00 + vec2(0.0, 1.0 / (dimensions.y * uAtmosphereScatteringLutSize.z));
  vec2 uv11 = uv01 + vec2(1.0 / dimensions.x, 0.0);
  vec4 a = mix(texture2D(uAtmosphereScatteringLut, uv00),
    texture2D(uAtmosphereScatteringLut, uv10), f.x);
  vec4 b = mix(texture2D(uAtmosphereScatteringLut, uv01),
    texture2D(uAtmosphereScatteringLut, uv11), f.x);
  return mix(a, b, f.y);
}
vec4 sampleAtmosphereScattering(float viewCosine, float altitude, float sunCosine) {
  float slicePosition = clamp(sunCosine * 0.5 + 0.5, 0.0, 1.0) *
    (uAtmosphereScatteringLutSize.z - 1.0);
  float lowerSlice = floor(slicePosition);
  float upperSlice = min(lowerSlice + 1.0, uAtmosphereScatteringLutSize.z - 1.0);
  return mix(
    sampleAtmosphereScatteringSlice(viewCosine, altitude, lowerSlice),
    sampleAtmosphereScatteringSlice(viewCosine, altitude, upperSlice),
    fract(slicePosition)
  );
}
float cloudSliceDensity(vec3 p, float sliceIndex) {
  vec2 volumePixel = clamp(p.xy, vec2(0.0), vec2(1.0)) * (uCloudVolumeSize.xy - 1.0);
  vec2 base = floor(volumePixel);
  vec2 f = fract(volumePixel);
  float tileX = mod(sliceIndex, uCloudAtlasTiles.x);
  float tileY = floor(sliceIndex / uCloudAtlasTiles.x);
  vec2 tileOrigin = vec2(tileX * uCloudVolumeSize.x, tileY * uCloudVolumeSize.y);
  vec2 invAtlas = 1.0 / uCloudAtlasSize;
  vec2 uv00 = (tileOrigin + base + vec2(0.5)) * invAtlas;
  vec2 uv10 = uv00 + vec2(invAtlas.x, 0.0);
  vec2 uv01 = uv00 + vec2(0.0, invAtlas.y);
  vec2 uv11 = uv01 + vec2(invAtlas.x, 0.0);
  float a = mix(texture2D(uCloudDensityAtlas, uv00).r,
    texture2D(uCloudDensityAtlas, uv10).r, f.x);
  float b = mix(texture2D(uCloudDensityAtlas, uv01).r,
    texture2D(uCloudDensityAtlas, uv11).r, f.x);
  return mix(a, b, f.y);
}
float sampleCloudDensity(vec3 p) {
  p.xz = fract(p.xz);
  p.y = clamp(p.y, 0.0, 1.0);
  float slicePosition = p.z * (uCloudVolumeSize.z - 1.0);
  float lowerSlice = floor(slicePosition);
  float upperSlice = min(lowerSlice + 1.0, uCloudVolumeSize.z - 1.0);
  return mix(cloudSliceDensity(p, lowerSlice), cloudSliceDensity(p, upperSlice),
    fract(slicePosition));
}
float cloudHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float cloudNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(cloudHash(i), cloudHash(i + vec2(1.0, 0.0)), f.x),
    mix(cloudHash(i + vec2(0.0, 1.0)), cloudHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float cloudFbm(vec2 p) {
  float value = 0.0; float amplitude = 0.5; mat2 octave = mat2(1.62, 1.18, -1.18, 1.62);
  for (int i = 0; i < 4; i++) { value += cloudNoise(p) * amplitude; p = octave * p; amplitude *= 0.5; }
  return value;
}
float miePhase(float cosine) {
  const float g = 0.76;
  float g2 = g * g;
  float denominator = max(1.0 + g2 - 2.0 * g * cosine, 0.001);
  return (1.0 - g2) / (4.0 * PI * pow(denominator, 1.5));
}

void main() {
  vec3 viewDirection = normalize(vWorldDirection);
  vec3 sunDirection = normalize(uSunDirection);
  float mu = clamp(dot(viewDirection, sunDirection), -1.0, 1.0);
  float elevation = clamp(sunDirection.y, -0.16, 1.0);
  float daylight = smoothstep(-0.12, 0.16, elevation);

  // A bounded optical path approximation avoids the horizon singularity of
  // an infinite plane-parallel atmosphere while retaining the long-path glow.
  float viewHeight = max(viewDirection.y, 0.0);
  float zenithFade = pow(max(viewHeight, 0.0), 0.42);
  vec4 viewLut = sampleAtmosphereLut(viewDirection.y, 0.025);
  vec4 sunLut = sampleAtmosphereLut(elevation, 0.025);
  vec3 transmittance = viewLut.rgb;
  vec3 sunTransmittance = sunLut.rgb;

  vec4 precomputedScattering = sampleAtmosphereScattering(
    viewDirection.y, 0.025, elevation
  );
  // The compact LUT integrates at a representative relative azimuth. Correct
  // its phase term per pixel using the exact view/sun angle and RGB Rayleigh
  // coefficients, avoiding the baked-in azimuth approximation in the visible sky.

  vec3 zenithColor = mix(vec3(0.006, 0.012, 0.035), vec3(0.035, 0.16, 0.43), daylight);
  vec3 horizonColor = mix(vec3(0.018, 0.022, 0.045), vec3(0.72, 0.79, 0.88), daylight);
  float horizonBlend = exp(-abs(viewDirection.y) * 3.2);
  vec3 baseSky = mix(zenithColor * (0.45 + zenithFade), horizonColor, horizonBlend);

  float sunset = (1.0 - smoothstep(-0.08, 0.24, elevation)) *
    smoothstep(-0.28, -0.02, elevation);
  vec3 sunsetTint = vec3(1.0, 0.34, 0.12);
  float approximateNu = clamp(viewDirection.y * elevation +
    0.5 * sqrt(max(1.0 - viewDirection.y * viewDirection.y, 0.0)) *
    sqrt(max(1.0 - elevation * elevation, 0.0)), -1.0, 1.0);
  vec3 betaRayleigh = vec3(5.8e-3, 13.5e-3, 33.1e-3);
  const float betaMie = 21.0e-3;
  vec3 actualPhase = betaRayleigh * rayleighPhase(mu) + vec3(betaMie * miePhase(mu));
  vec3 lutPhase = betaRayleigh * rayleighPhase(approximateNu) +
    vec3(betaMie * miePhase(approximateNu));
  vec3 phaseCorrection = actualPhase / max(lutPhase, vec3(1e-7));
  vec3 inScattering = (precomputedScattering.rgb * phaseCorrection +
    vec3(precomputedScattering.a * 0.12)) * uSunIntensity;
  inScattering = mix(inScattering, inScattering * sunsetTint, sunset * 0.72);

  float sunDisk = smoothstep(cos(0.0093), cos(0.00465), mu);
  float sunHalo = pow(max(mu, 0.0), 48.0) * 0.12 +
    pow(max(mu, 0.0), 9.0) * 0.025;
  vec3 sunColor = mix(vec3(1.0, 0.35, 0.16), vec3(1.0, 0.91, 0.76),
    smoothstep(-0.08, 0.28, elevation));
  vec3 diskRadiance = sunColor * (sunDisk * 24.0 + sunHalo * uSunIntensity);

  // Below the horizon the atmosphere transitions smoothly to a low-energy
  // night sky instead of clamping to a flat daytime gradient.
  vec3 nightFloor = vec3(0.0025, 0.004, 0.012) *
    (0.35 + 0.65 * (1.0 - abs(viewDirection.y)));
  vec3 skyRadiance = baseSky + inScattering + diskRadiance;
  vec2 cloudProjection = viewDirection.xz / max(viewDirection.y + 0.16, 0.16);
  vec3 cloudRay = normalize(vec3(viewDirection.x * 0.58,
    max(viewDirection.y, 0.035), viewDirection.z * 0.58));
  vec3 cloudStart = vec3(
    fract(cloudProjection.x * 0.0018 + uCloudTime * uCloudSpeed * 0.17),
    0.08,
    fract(cloudProjection.y * 0.0018 + uCloudTime * uCloudSpeed * 0.11)
  );
  float cloudTransmittance = 1.0;
  vec3 cloudRadiance = vec3(0.0);
  float cloudSilverLining = pow(max(mu, 0.0), 18.0) * 0.45;
  vec3 cloudLighting = mix(vec3(0.16, 0.19, 0.24), sunColor,
    clamp(daylight * (0.48 + cloudSilverLining), 0.0, 0.88));
  cloudLighting *= 0.72 + sunTransmittance * 0.28;
  float cloudHorizonFade = smoothstep(0.008, 0.075, viewDirection.y);
  for (int cloudStep = 0; cloudStep < 16; cloudStep++) {
    float travel = (float(cloudStep) + 0.5) * 0.055;
    vec3 cloudPosition = cloudStart + cloudRay * travel;
    float density = sampleCloudDensity(cloudPosition) * uCloudDensity * cloudHorizonFade;
    float extinction = density * 0.42;
    float stepAlpha = 1.0 - exp(-extinction);
    cloudRadiance += cloudTransmittance * stepAlpha * cloudLighting;
    cloudTransmittance *= 1.0 - stepAlpha;
  }
  skyRadiance = skyRadiance * cloudTransmittance + cloudRadiance;
  skyRadiance = mix(nightFloor + skyRadiance * 0.12, skyRadiance, daylight);
  gl_FragColor = vec4(max(skyRadiance * uExposure, vec3(0.0)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: true,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 24), material);
    this.mesh.name = 'AETHER_PHYSICAL_ATMOSPHERE';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    this.mesh.matrixAutoUpdate = true;
  }

  update(cameraPosition: THREE.Vector3, sunDirection: THREE.Vector3): AtmosphereLightingState {
    if (![cameraPosition.x, cameraPosition.y, cameraPosition.z,
      sunDirection.x, sunDirection.y, sunDirection.z].every(Number.isFinite) ||
      sunDirection.lengthSq() < 1e-8) {
      throw new RangeError('Atmosphere camera and sun vectors must be finite and sun direction non-zero.');
    }
    this.cameraOffset.copy(cameraPosition);
    this.mesh.position.copy(this.cameraOffset);
    this.sunDirection.copy(sunDirection).normalize();
    this.mesh.material.uniforms.uSunDirection.value.copy(this.sunDirection);

    const cloudTime = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
    this.mesh.material.uniforms.uCloudTime.value = cloudTime;
    this.cloudField.updateSunDirection(this.sunDirection, cloudTime);
    const elevation = this.sunDirection.y;
    const daylight = THREE.MathUtils.smoothstep(elevation, -0.12, 0.16);
    const dusk = (1 - THREE.MathUtils.smoothstep(Math.abs(elevation), 0.02, 0.32)) *
      THREE.MathUtils.smoothstep(elevation, -0.3, 0.02);
    this.state.daylight = daylight;
    this.state.skyColor.setRGB(
      THREE.MathUtils.lerp(0.012, 0.28, daylight) + dusk * 0.28,
      THREE.MathUtils.lerp(0.018, 0.48, daylight) + dusk * 0.09,
      THREE.MathUtils.lerp(0.045, 0.82, daylight) - dusk * 0.12,
    );
    this.state.groundColor.setRGB(
      THREE.MathUtils.lerp(0.012, 0.22, daylight) + dusk * 0.035,
      THREE.MathUtils.lerp(0.016, 0.17, daylight) + dusk * 0.012,
      THREE.MathUtils.lerp(0.035, 0.12, daylight),
    );
    this.state.hemisphereIntensity = THREE.MathUtils.lerp(0.12, 1.35, daylight) +
      dusk * 0.24;
    return this.state;
  }

  get cloudShadowTexture(): THREE.Texture {
    return this.cloudField.shadowTexture;
  }

  get cloudShadowWorldScale(): number {
    return this.cloudField.worldScale;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.atmosphereLut.dispose();
    this.scatteringLut.dispose();
    this.cloudField.dispose();
  }
}
