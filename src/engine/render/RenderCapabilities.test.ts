import { describe, expect, it, vi } from 'vitest';
import { detectWebGL2Capabilities } from './RenderCapabilities';

describe('RenderCapabilities', () => {
  it('reports only features available from the active WebGL2 context', () => {
    const limits = new Map<number, number>([[1, 8192], [2, 5], [3, 5]]);
    const gl = {
      MAX_TEXTURE_SIZE: 1,
      MAX_DRAW_BUFFERS: 2,
      MAX_COLOR_ATTACHMENTS: 3,
      getParameter: vi.fn((parameter: number) => limits.get(parameter) ?? 0),
      getExtension: vi.fn((name: string) => name === 'EXT_color_buffer_float' ? {} : null),
    } as unknown as WebGL2RenderingContext;

    const capabilities = detectWebGL2Capabilities(gl);
    expect(capabilities.maxTextureSize).toBe(8192);
    expect(capabilities.supportsMRT).toBe(true);
    expect(capabilities.supportsDeferredGBuffer).toBe(true);
    expect(capabilities.supportsCompute).toBe(false);
    expect(capabilities.supportsStorageBuffers).toBe(false);
    expect(capabilities.supportsIndirectDraw).toBe(false);
  });

  it('does not advertise deferred G-buffer on a device with insufficient attachments', () => {
    const gl = {
      MAX_TEXTURE_SIZE: 1,
      MAX_DRAW_BUFFERS: 2,
      MAX_COLOR_ATTACHMENTS: 3,
      getParameter: (parameter: number) => parameter === 1 ? 4096 : parameter === 2 ? 5 : 5,
      getExtension: () => ({}),
    } as unknown as WebGL2RenderingContext;

    expect(detectWebGL2Capabilities(gl).supportsDeferredGBuffer).toBe(false);

    const fourAttachments = {
      MAX_TEXTURE_SIZE: 1,
      MAX_DRAW_BUFFERS: 2,
      MAX_COLOR_ATTACHMENTS: 3,
      getParameter: (parameter: number) => parameter === 1 ? 4096 : 4,
      getExtension: () => ({}),
    } as unknown as WebGL2RenderingContext;
    expect(detectWebGL2Capabilities(fourAttachments).supportsDeferredGBuffer).toBe(false);
  });
});
