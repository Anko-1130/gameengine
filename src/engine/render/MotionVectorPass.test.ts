import { describe, expect, it } from 'vitest';
import { injectMotionVectorShader } from './MotionVectorPass';

describe('motion vector shader injection', () => {
  it('writes screen-space velocity and previous linear depth', () => {
    const shader = {
      uniforms: {},
      vertexShader: '#include <common>\nvoid main() { vec3 transformed = position; #include <project_vertex> }',
      fragmentShader: '#include <common>\nvoid main() { #include <opaque_fragment> }',
    };
    injectMotionVectorShader(shader);
    expect(shader.vertexShader).toContain('uAetherPreviousModelMatrix');
    expect(shader.vertexShader).toContain('vAetherPreviousLinearDepth');
    expect(shader.vertexShader).toContain('vAetherCurrentClip = gl_Position');
    expect(shader.fragmentShader).toContain('aetherCurrentUv - aetherPreviousUv');
    expect(shader.fragmentShader).toContain('vAetherPreviousLinearDepth');
  });

  it('keeps instanced transforms in the previous-frame clip calculation', () => {
    const shader = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <project_vertex>',
      fragmentShader: '#include <common>\n#include <opaque_fragment>',
    };
    injectMotionVectorShader(shader);
    expect(shader.vertexShader).toContain('#ifdef USE_INSTANCING');
    expect(shader.vertexShader).toContain('instanceMatrix * aetherPreviousLocalPosition');
  });
});
