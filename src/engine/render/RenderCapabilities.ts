export interface RenderCapabilities {
  backend: 'webgl2';
  maxTextureSize: number;
  maxDrawBuffers: number;
  maxColorAttachments: number;
  supportsMRT: boolean;
  supportsDeferredGBuffer: boolean;
  supportsFloatColorBuffer: boolean;
  supportsTimestampQueries: boolean;
  supportsCompute: false;
  supportsStorageBuffers: false;
  supportsIndirectDraw: false;
}

function readLimit(gl: WebGL2RenderingContext, parameter: number): number {
  try {
    const value: unknown = gl.getParameter(parameter);
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** Conservative capability report for the active WebGL2 context. */
export function detectWebGL2Capabilities(gl: WebGL2RenderingContext): RenderCapabilities {
  const maxTextureSize = readLimit(gl, gl.MAX_TEXTURE_SIZE);
  const maxDrawBuffers = readLimit(gl, gl.MAX_DRAW_BUFFERS);
  const maxColorAttachments = readLimit(gl, gl.MAX_COLOR_ATTACHMENTS);
  const supportsFloatColorBuffer = gl.getExtension('EXT_color_buffer_float') !== null;
  const supportsTimestampQueries = gl.getExtension('EXT_disjoint_timer_query_webgl2') !== null;

  return {
    backend: 'webgl2',
    maxTextureSize,
    maxDrawBuffers,
    maxColorAttachments,
    supportsMRT: maxDrawBuffers >= 2 && maxColorAttachments >= 2,
    supportsDeferredGBuffer: maxDrawBuffers >= 5 && maxColorAttachments >= 5 && supportsFloatColorBuffer,
    supportsFloatColorBuffer,
    supportsTimestampQueries,
    supportsCompute: false,
    supportsStorageBuffers: false,
    supportsIndirectDraw: false,
  };
}

/** API-presence check only; this does not claim a WebGPU device is initialized. */
export function isWebGPUApiAvailable(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as Navigator & { gpu?: unknown }).gpu);
}
