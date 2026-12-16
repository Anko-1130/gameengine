import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

export class WorkerPool {
  constructor(options = {}) {
    this.size = Math.max(0, options.size ?? Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1));
    this.workers = [];
    this.pending = new Map();
    this.nextId = 1;
    this.nextWorker = 0;
    this.disposed = false;
    this.workerUrl = null;
    if (this.size > 0 && typeof Worker === "function" && typeof Blob === "function" && typeof URL?.createObjectURL === "function") {
      const source = "self.onmessage = function(event) { const data = event.data; try { let result; if (data.type === 'json') result = JSON.parse(data.value); else if (data.type === 'bytes') result = data.value.byteLength; else throw new Error('Unsupported worker operation'); self.postMessage({ id: data.id, result }); } catch (error) { self.postMessage({ id: data.id, error: error.message }); } };";
      this.workerUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      for (let i = 0; i < this.size; i++) this.#spawn();
    }
  }

  run(type, value) {
    if (this.disposed) return Promise.reject(new Error("WorkerPool has been disposed"));
    if (!this.workers.length) return Promise.resolve().then(() => {
      if (type === "json") return JSON.parse(value);
      if (type === "bytes") return value.byteLength;
      throw new Error("Unsupported worker operation: " + type);
    });
    const id = this.nextId++;
    const worker = this.workers[this.nextWorker++ % this.workers.length];
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, type, value });
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const worker of this.workers) worker.terminate();
    for (const entry of this.pending.values()) entry.reject(new Error("WorkerPool disposed"));
    this.pending.clear();
    this.workers.length = 0;
    if (this.workerUrl) URL.revokeObjectURL(this.workerUrl);
    this.workerUrl = null;
  }

  #spawn() {
    const worker = new Worker(this.workerUrl);
    worker.addEventListener("message", event => {
      const entry = this.pending.get(event.data.id);
      if (!entry) return;
      this.pending.delete(event.data.id);
      if (event.data.error) entry.reject(new Error(event.data.error));
      else entry.resolve(event.data.result);
    });
    worker.addEventListener("error", event => {
      for (const [id, entry] of this.pending) {
        entry.reject(event.error ?? new Error(event.message || "Worker failed"));
        this.pending.delete(id);
      }
    });
    this.workers.push(worker);
  }
}

export class AssetCache {
  constructor(options = {}) {
    this.budgetBytes = options.budgetBytes ?? 256 * 1024 * 1024;
    this.entries = new Map();
    this.bytes = 0;
    this.clock = 0;
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    entry.lastUsed = ++this.clock;
    return entry.value;
  }

  set(key, value, options = {}) {
    const previous = this.entries.get(key);
    if (previous) this.#remove(previous);
    const entry = {
      key, value,
      bytes: Math.max(0, options.bytes ?? estimateBytes(value)),
      refs: options.refs ?? 0,
      lastUsed: ++this.clock,
      dispose: options.dispose ?? defaultDispose
    };
    this.entries.set(key, entry);
    this.bytes += entry.bytes;
    this.evict();
    return entry;
  }

  acquire(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    entry.refs++;
    entry.lastUsed = ++this.clock;
    return entry.value;
  }

  release(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    entry.refs = Math.max(0, entry.refs - 1);
    entry.lastUsed = ++this.clock;
    this.evict();
    return true;
  }

  evict() {
    if (this.bytes <= this.budgetBytes) return 0;
    const candidates = [...this.entries.values()].filter(entry => entry.refs === 0).sort((a, b) => a.lastUsed - b.lastUsed);
    let removed = 0;
    for (const entry of candidates) {
      if (this.bytes <= this.budgetBytes) break;
      this.#remove(entry);
      removed++;
    }
    return removed;
  }

  clear(force = false) {
    for (const entry of [...this.entries.values()]) {
      if (force || entry.refs === 0) this.#remove(entry);
    }
  }

  stats() {
    return { entries: this.entries.size, bytes: this.bytes, budgetBytes: this.budgetBytes, referenced: [...this.entries.values()].filter(entry => entry.refs > 0).length };
  }

  #remove(entry) {
    this.entries.delete(entry.key);
    this.bytes -= entry.bytes;
    try { entry.dispose(entry.value); } catch { /* Resource cleanup must not block cache eviction. */ }
  }
}

export class AssetPipeline {
  constructor(options = {}) {
    this.cache = new AssetCache({ budgetBytes: options.budgetBytes });
    this.workers = new WorkerPool({ size: options.workerCount });
    this.dracoPath = options.dracoPath ?? "https://www.gstatic.com/draco/versioned/decoders/1.5.7/";
    this.ktx2Path = options.ktx2Path ?? "/basis/";
    this.loading = new Map();
    this.dracoLoader = null;
    this.ktx2Loader = null;
    this.disposed = false;
  }

  async load(url, options = {}) {
    this.#assertAlive();
    const key = options.key ?? url;
    const cached = this.cache.acquire(key);
    if (cached !== undefined) return cached;
    if (this.loading.has(key)) {
      const value = await this.loading.get(key);
      const acquired = this.cache.acquire(key);
      return acquired ?? value;
    }
    const task = (async () => {
      const response = await fetch(url, { signal: options.signal, credentials: options.credentials ?? "same-origin" });
      if (!response.ok) throw new Error("Asset request failed: " + response.status + " " + url);
      let value, bytes = 0;
      const type = options.type ?? inferType(url);
      if (type === "json") {
        const text = await response.text();
        value = await this.workers.run("json", text);
        bytes = new TextEncoder().encode(text).byteLength;
      } else if (type === "text") {
        value = await response.text();
        bytes = new TextEncoder().encode(value).byteLength;
      } else {
        value = await response.arrayBuffer();
        bytes = value.byteLength;
      }
      this.cache.set(key, value, { bytes, refs: 1, dispose: options.dispose });
      return value;
    })();
    this.loading.set(key, task);
    try {
      return await task;
    } finally {
      this.loading.delete(key);
    }
  }

  async loadGLTF(url, renderer, options = {}) {
    this.#assertAlive();
    const key = options.key ?? "gltf:" + url;
    const cached = this.cache.acquire(key);
    if (cached !== undefined) return cached;
    const loader = new GLTFLoader(options.manager);
    if (options.draco !== false) {
      if (!this.dracoLoader) {
        this.dracoLoader = new DRACOLoader(options.manager);
        this.dracoLoader.setDecoderPath(options.dracoPath ?? this.dracoPath);
      }
      loader.setDRACOLoader(this.dracoLoader);
    }
    if (options.ktx2 !== false && renderer) {
      if (!this.ktx2Loader) {
        this.ktx2Loader = new KTX2Loader(options.manager);
        this.ktx2Loader.setTranscoderPath(options.ktx2Path ?? this.ktx2Path);
        this.ktx2Loader.detectSupport(renderer);
      }
      loader.setKTX2Loader(this.ktx2Loader);
    }
    const gltf = await new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
    const bytes = estimateBytes(gltf.scene);
    this.cache.set(key, gltf, { bytes, refs: 1, dispose: disposeGLTF });
    return gltf;
  }

  release(key) {
    return this.cache.release(key);
  }

  createHeightfieldGeometry(width, depth, segmentsX, segmentsZ, sampleHeight) {
    if (!(segmentsX > 0 && segmentsZ > 0) || typeof sampleHeight !== "function") {
      throw new TypeError("A valid grid and height sampler are required");
    }
    const positions = new Float32Array((segmentsX + 1) * (segmentsZ + 1) * 3);
    const uvs = new Float32Array((segmentsX + 1) * (segmentsZ + 1) * 2);
    let vertex = 0, uv = 0;
    for (let z = 0; z <= segmentsZ; z++) {
      for (let x = 0; x <= segmentsX; x++) {
        const u = x / segmentsX, v = z / segmentsZ;
        positions[vertex++] = (u - 0.5) * width;
        positions[vertex++] = sampleHeight(u, v);
        positions[vertex++] = (v - 0.5) * depth;
        uvs[uv++] = u;
        uvs[uv++] = v;
      }
    }
    const indices = [];
    for (let z = 0; z < segmentsZ; z++) {
      for (let x = 0; x < segmentsX; x++) {
        const a = z * (segmentsX + 1) + x;
        const b = a + segmentsX + 1;
        indices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }

  createNoiseTexture(width, height, seed = 1) {
    let state = seed >>> 0 || 1;
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      const value = state & 255;
      const offset = i * 4;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
    const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.NoColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.workers.dispose();
    this.dracoLoader?.dispose();
    this.ktx2Loader?.dispose();
    this.cache.clear(true);
    this.loading.clear();
  }

  #assertAlive() {
    if (this.disposed) throw new Error("AssetPipeline has been disposed");
  }
}

function inferType(url) {
  const extension = url.split(/[?#]/, 1)[0].split(".").pop().toLowerCase();
  if (["json", "gltf"].includes(extension)) return "json";
  if (["txt", "csv", "glsl", "wgsl"].includes(extension)) return "text";
  return "binary";
}

function estimateBytes(value) {
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value?.isBufferGeometry) {
    return Object.values(value.attributes).reduce((sum, attribute) => sum + attribute.array.byteLength, 0) +
      (value.index?.array.byteLength ?? 0);
  }
  if (value?.isObject3D) {
    let bytes = 0;
    value.traverse(object => {
      if (object.geometry) bytes += estimateBytes(object.geometry);
    });
    return bytes;
  }
  if (value?.scene?.isObject3D) return estimateBytes(value.scene);
  try { return new TextEncoder().encode(JSON.stringify(value)).byteLength; } catch { return 0; }
}

function defaultDispose(value) {
  value?.dispose?.();
}

function disposeGLTF(gltf) {
  gltf.scene?.traverse(object => {
    object.geometry?.dispose?.();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) if (value?.isTexture) value.dispose?.();
      material.dispose?.();
    }
  });
}
