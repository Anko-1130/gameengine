import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DeferredSSGIPass } from './DeferredSSGIPass';
import { DeferredGBuffer } from './DeferredGBuffer';

describe('DeferredSSGIPass', () => {
  it('starts at balanced settings and exposes quality controls', () => {
    const pass = new DeferredSSGIPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      new THREE.PerspectiveCamera(),
    );
    expect(pass.rayCount).toBe(4);
    expect(pass.stepCount).toBe(8);
    expect(pass.currentIntensity).toBe(0.16);

    pass.setQuality('high');
    expect(pass.rayCount).toBe(8);
    expect(pass.stepCount).toBe(16);
    expect(pass.currentIntensity).toBe(0.22);

    pass.setQuality('mobile');
    expect(pass.rayCount).toBe(2);
    expect(pass.stepCount).toBe(5);
    pass.dispose();
  });

  it('clamps intensity and disposes safely more than once', () => {
    const pass = new DeferredSSGIPass(
      new DeferredGBuffer({ supportsDeferredGBuffer: false }),
      new THREE.PerspectiveCamera(),
    );
    pass.setIntensity(5);
    expect(pass.currentIntensity).toBe(0.5);
    pass.setIntensity(-1);
    expect(pass.currentIntensity).toBe(0);
    expect(() => pass.setSize(0, 0)).not.toThrow();
    pass.dispose();
    pass.dispose();
  });
});
