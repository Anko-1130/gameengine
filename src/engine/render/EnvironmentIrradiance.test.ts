import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EnvironmentIrradiance } from './EnvironmentIrradiance';

describe('EnvironmentIrradiance', () => {
  it('is safe to dispose more than once and ignores future updates', async () => {
    const irradiance = new EnvironmentIrradiance({} as THREE.WebGLRenderer, new THREE.Scene(), false);
    expect(irradiance.isDisposed).toBe(false);
    irradiance.dispose();
    irradiance.dispose();
    expect(irradiance.isDisposed).toBe(true);
    expect(await irradiance.updateFromScene(new THREE.Scene())).toBe(false);
    await expect(irradiance.captureLocalProbe(new THREE.Vector3(), 10)).resolves.toBeNull();
  });

  it('rejects invalid local probe influence settings', async () => {
    const irradiance = new EnvironmentIrradiance({} as THREE.WebGLRenderer, new THREE.Scene(), false);
    await expect(irradiance.captureLocalProbe(new THREE.Vector3(), 0)).rejects.toThrow(RangeError);
    await expect(irradiance.captureLocalProbe(new THREE.Vector3(), 10, 8)).rejects.toThrow(RangeError);
    irradiance.dispose();
  });
});
