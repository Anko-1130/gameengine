import { Fn, If, float, max, reference, renderGroup, texture, vec2 } from 'three/tsl';

export const PCSS_BLOCKER_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-0.942, -0.399], [-0.538, 0.742], [0.061, 0.945], [0.85, 0.53],
  [0.66, -0.67], [-0.23, -0.89], [-0.73, -0.45], [0.24, 0.1],
];

export const PCSS_FILTER_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0, -1], [0.5, -0.866], [0.866, -0.5], [1, 0],
  [0.866, 0.5], [0.5, 0.866], [0, 1], [-0.5, 0.866],
  [-0.866, 0.5], [-1, 0], [-0.866, -0.5], [-0.5, -0.866],
];

export const PCSS_MIN_PENUMBRA_RADIUS = 1;
export const PCSS_MAX_PENUMBRA_RADIUS = 12;
export const PCSS_PENUMBRA_SCALE = 2.5;

/** CPU reference for the blocker-distance/contact-hardening radius used by the TSL filter. */
export function computePCSSPenumbraRadius(
  receiverDepth: number,
  averageBlockerDepth: number,
  lightRadius: number,
): number {
  if (
    !Number.isFinite(receiverDepth) ||
    !Number.isFinite(averageBlockerDepth) ||
    !Number.isFinite(lightRadius) ||
    averageBlockerDepth <= 0 ||
    receiverDepth <= averageBlockerDepth
  ) return PCSS_MIN_PENUMBRA_RADIUS;

  const ratio = (receiverDepth - averageBlockerDepth) / Math.max(averageBlockerDepth, 0.0001);
  return Math.min(
    PCSS_MAX_PENUMBRA_RADIUS,
    Math.max(PCSS_MIN_PENUMBRA_RADIUS, ratio * lightRadius * PCSS_PENUMBRA_SCALE),
  );
}

/** Contact-hardening PCSS filter shared by CSM cascades and local SpotLight shadows. */
export const pcssShadowFilter = Fn(({ depthTexture, shadowCoord, shadow }: {
  depthTexture: any;
  shadowCoord: any;
  shadow: any;
}) => {
  const mapSize = reference('mapSize', 'vec2', shadow).setGroup(renderGroup);
  const lightRadius = reference('radius', 'float', shadow).setGroup(renderGroup);
  const texelSize = vec2(1).div(mapSize);
  const blockerRadius = texelSize.mul(4);
  const blockerDepth = float(0).toVar();
  const blockerCount = float(0).toVar();

  for (const [x, y] of PCSS_BLOCKER_OFFSETS) {
    const uv = shadowCoord.xy.add(vec2(x, y).mul(blockerRadius));
    const sampleDepth = texture(depthTexture).sample(uv).r;
    If(shadowCoord.z.greaterThan(sampleDepth), () => {
      blockerDepth.addAssign(sampleDepth);
      blockerCount.addAssign(1);
    });
  }

  const visibility = float(1).toVar();
  If(blockerCount.greaterThan(0), () => {
    const averageBlocker = blockerDepth.div(blockerCount);
    const penumbra = shadowCoord.z.sub(averageBlocker)
      .div(max(averageBlocker, float(0.0001)))
      .mul(lightRadius)
      .mul(PCSS_PENUMBRA_SCALE)
      .clamp(PCSS_MIN_PENUMBRA_RADIUS, PCSS_MAX_PENUMBRA_RADIUS);
    const filterRadius = texelSize.mul(penumbra);
    const filteredVisibility = float(0).toVar();

    for (const [x, y] of PCSS_FILTER_OFFSETS) {
      const uv = shadowCoord.xy.add(vec2(x, y).mul(filterRadius));
      filteredVisibility.addAssign(texture(depthTexture, uv).compare(shadowCoord.z));
    }

    visibility.assign(filteredVisibility.div(PCSS_FILTER_OFFSETS.length));
  });

  return visibility;
});
