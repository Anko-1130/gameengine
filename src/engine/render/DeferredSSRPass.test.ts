import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DeferredSSRPass } from './DeferredSSRPass';
import { DeferredGBuffer } from './DeferredGBuffer';

describe('DeferredSSRPass', () => {
  it('supports quality changes and safe repeated disposal without a GPU target', () => {
    const gBuffer = new DeferredGBuffer({ supportsDeferredGBuffer: false });
    const pass = new DeferredSSRPass(gBuffer, new THREE.PerspectiveCamera());
    expect(pass.enabled).toBe(true);
    pass.setQuality('mobile');
    pass.setQuality('balanced');
    pass.setQuality('high');
    pass.setIntensity(1.5);
    pass.setSize(1280, 720);
    pass.dispose();
    pass.dispose();
    gBuffer.dispose();
  });
});
