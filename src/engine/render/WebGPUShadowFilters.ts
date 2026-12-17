import * as THREE from 'three/webgpu';
import { Fn, If, float, max, reference, texture, vec2 } from 'three/tsl';

/**
 * Practical PCSS-style filter for WebGPU shadow nodes.
 *
 * Four blocker taps estimate average blocker depth, then five comparison taps
 * use a receiver/blocker-dependent penumbra. The search is intentionally
 * bounded in texels to avoid cascade-edge explosions and pathological cost.
 */
export const PCSSShadowFilter = Fn(({
  depthTexture,
  shadowCoord,
  shadow,
  depthLayer,
}: any, builder: any) => {
  const mapSize = reference('mapSize', 'vec2', shadow);
  const radius = reference('radius', 'float', shadow);
  const near = reference('near', 'float', shadow.camera);
  const far = reference('far', 'float', shadow.camera);
  const texelSize = vec2(1).div(max(mapSize, vec2(1)));
  const searchRadius = texelSize.mul(max(radius, float(4))).mul(2);

  const rawDepth = (uv: any): any => {
    let sampled = texture(depthTexture, uv);
    if (depthTexture.isArrayTexture) sampled = sampled.depth(depthLayer);
    return sampled;
  };
  const compareDepth = (uv: any): any => {
    let sampled = texture(depthTexture, uv);
    if (depthTexture.isArrayTexture) sampled = sampled.depth(depthLayer);
    return sampled.compare(shadowCoord.z);
  };
  const linearizeDepth = (depth: any): any => {
    const range = far.sub(near);
    return builder.renderer.reversedDepthBuffer
      ? near.mul(far).div(max(near.add(depth.mul(range)), float(0.00001)))
      : near.mul(far).div(max(far.sub(depth.mul(range)), float(0.00001)));
  };

  const receiverDepth = linearizeDepth(shadowCoord.z);
  const blockerSum = float(0).toVar();
  const blockerCount = float(0).toVar();
  const blockerOffsets = [
    vec2(-1, -1), vec2(1, -1), vec2(-1, 1), vec2(1, 1),
  ];
  for (const offset of blockerOffsets) {
    const depth = rawDepth(shadowCoord.xy.add(offset.mul(searchRadius)));
    const blocker = builder.renderer.reversedDepthBuffer
      ? depth.greaterThan(shadowCoord.z)
      : depth.lessThan(shadowCoord.z);
    If(blocker, () => {
      blockerSum.addAssign(linearizeDepth(depth));
      blockerCount.addAssign(1);
    });
  }

  const averageBlocker = blockerSum.div(max(blockerCount, float(1)));
  const penumbra = blockerCount.greaterThan(0).select(
    receiverDepth.sub(averageBlocker).div(max(averageBlocker, float(0.001))).mul(0.12).clamp(0, 4),
    float(0),
  );
  const filterRadius = texelSize.mul(max(radius, float(1))).mul(penumbra.max(0.15));
  const center = compareDepth(shadowCoord.xy);
  const left = compareDepth(shadowCoord.xy.add(vec2(-1, 0).mul(filterRadius)));
  const right = compareDepth(shadowCoord.xy.add(vec2(1, 0).mul(filterRadius)));
  const up = compareDepth(shadowCoord.xy.add(vec2(0, -1).mul(filterRadius)));
  const down = compareDepth(shadowCoord.xy.add(vec2(0, 1).mul(filterRadius)));
  return center.add(left).add(right).add(up).add(down).mul(0.2);
});

/** Enables a bounded, high-quality local shadow map on a native WebGPU spotlight. */
export function configureWebGPUSpotLightShadow(light: THREE.SpotLight): boolean {
  if (!light.castShadow) return false;
  const shadow = light.shadow as THREE.SpotLight['shadow'] & { filterNode?: unknown };
  const near = 0.05;
  const far = light.distance > near ? light.distance : 100;
  let projectionChanged = false;
  if (shadow.mapSize.x !== 1024 || shadow.mapSize.y !== 1024) shadow.mapSize.set(1024, 1024);
  if (shadow.bias !== -0.00008) shadow.bias = -0.00008;
  if (shadow.normalBias !== 0.015) shadow.normalBias = 0.015;
  if (shadow.radius !== 3) shadow.radius = 3;
  if (shadow.camera.near !== near) { shadow.camera.near = near; projectionChanged = true; }
  if (shadow.camera.far !== far) { shadow.camera.far = far; projectionChanged = true; }
  if (projectionChanged) shadow.camera.updateProjectionMatrix();
  if (shadow.filterNode !== PCSSShadowFilter) shadow.filterNode = PCSSShadowFilter;
  return true;
}

export interface CascadedShadowFilterTarget {
  lights: Array<{ shadow: THREE.LightShadow & { filterNode?: unknown } }>;
  _init(builder: unknown): void;
}

/** Installs the filter after CSM has lazily cloned its individual LightShadow objects. */
export function installPCSSOnCascadeShadows(csm: CascadedShadowFilterTarget): void {
  const initialize = csm._init.bind(csm);
  csm._init = (builder: unknown): void => {
    initialize(builder);
    for (const cascadeLight of csm.lights) {
      cascadeLight.shadow.filterNode = PCSSShadowFilter;
    }
  };
}
