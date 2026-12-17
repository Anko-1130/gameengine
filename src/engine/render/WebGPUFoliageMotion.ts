export interface WebGPUFoliageWindSettings {
  amplitude: number;
  frequency: number;
  speed: number;
  gust: number;
  baseY: number;
  topY: number;
}

/** Evaluates the exact local-space wind function used by the WebGPU TSL foliage material. */
export function deformFoliageVertexPosition(
  x: number,
  y: number,
  z: number,
  timeSeconds: number,
  wind: WebGPUFoliageWindSettings,
): [number, number, number] {
  if (![x, y, z, timeSeconds, wind.amplitude, wind.frequency, wind.speed,
    wind.gust, wind.baseY, wind.topY].every(Number.isFinite) ||
    wind.amplitude < 0 || wind.frequency < 0 || wind.speed < 0 ||
    wind.gust < 0 || wind.topY <= wind.baseY) {
    throw new RangeError('WebGPU foliage wind inputs must be finite and have valid ranges.');
  }
  const heightT = Math.max(0, Math.min(1, (y - wind.baseY) / (wind.topY - wind.baseY)));
  const height = heightT * heightT * (3 - 2 * heightT);
  const phase = x * wind.frequency + z * wind.frequency * 0.73 + timeSeconds * wind.speed;
  const primary = Math.sin(phase + y * 0.45) * wind.amplitude;
  const detail = Math.sin(phase * 1.37 + y * 1.13 + x * 0.17 - z * 0.13) * wind.amplitude * 0.22;
  const gust = Math.sin(timeSeconds * wind.speed * 0.31 + x * 0.031 - z * 0.047) *
    wind.amplitude * wind.gust;
  const bendX = primary + detail + gust;
  const bendZ = primary * 0.38 + detail * 0.62 + gust * 0.25;
  return [x + bendX * height, y, z + bendZ * height];
}

/** Writes previous-frame deformed positions to a private geometry attribute for TSL velocity generation. */
export function writePreviousFoliagePositions(
  sourcePositions: ArrayLike<number>,
  itemSize: number,
  timeSeconds: number,
  wind: WebGPUFoliageWindSettings,
  target: Float32Array,
): void {
  if (!Number.isInteger(itemSize) || itemSize < 3 || sourcePositions.length % itemSize !== 0 ||
      target.length !== sourcePositions.length / itemSize * 3) {
    throw new RangeError('Foliage position buffers have incompatible dimensions.');
  }
  for (let vertex = 0; vertex < sourcePositions.length / itemSize; vertex++) {
    const source = vertex * itemSize;
    const position = deformFoliageVertexPosition(
      Number(sourcePositions[source]),
      Number(sourcePositions[source + 1]),
      Number(sourcePositions[source + 2]),
      timeSeconds,
      wind,
    );
    const output = vertex * 3;
    target[output] = position[0];
    target[output + 1] = position[1];
    target[output + 2] = position[2];
  }
}
