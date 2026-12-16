import { describe, expect, it } from 'vitest';
import { injectDeferredGBufferOutputs, DeferredGBuffer } from './DeferredGBuffer';

describe('DeferredGBuffer', () => {
  it('adds material, foliage SSS and compatibility MRT outputs after the built-in forward output', () => {
    const source = 'void main() {\n#include <opaque_fragment>\n}';
    const result = injectDeferredGBufferOutputs(source);

    expect(result).not.toBeNull();
    expect(result).toContain('layout(location = 1)');
    expect(result).toContain('layout(location = 2)');
    expect(result).toContain('layout(location = 3)');
    expect(result).toContain('layout(location = 4)');
    expect(result).toContain('aetherGBufferNormalRoughness = vec4(normalize(normal)');
    expect(result).toContain('max(roughnessFactor, 0.04)');
    expect(result).toContain('#ifdef AETHER_FOLIAGE_SSS');
    expect(result).toContain('aetherFoliageScatterProfile()');
    expect(result).toContain('aetherFoliageTransmissionWrap');
    expect(result).toContain('aetherGBufferFoliageSSS = vec4(');
    expect(result).toContain('#include <opaque_fragment>');
    expect(result!.indexOf('#include <opaque_fragment>')).toBeLessThan(
      result!.indexOf('aetherGBufferNormalRoughness ='),
    );
  });

  it('does not modify shader sources that do not expose the expected material chunks', () => {
    expect(injectDeferredGBufferOutputs('void main() { gl_FragColor = vec4(1.0); }')).toBeNull();
  });

  it('does not allocate MRT resources when the active device lacks the required capabilities', () => {
    const gbuffer = new DeferredGBuffer({ supportsDeferredGBuffer: false });
    expect(gbuffer.supported).toBe(false);
    expect(gbuffer.capture({} as never, {} as never, {} as never)).toBe(false);
    gbuffer.dispose();
    expect(gbuffer.supported).toBe(false);
  });
});
