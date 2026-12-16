import * as THREE from "three";

export class FrustumCuller {
  constructor() {
    this.frustum = new THREE.Frustum();
    this.projectionView = new THREE.Matrix4();
    this.boundsSphere = new THREE.Sphere();
    this.worldPosition = new THREE.Vector3();
    this.visibleCount = 0;
    this.testedCount = 0;
  }

  update(camera) {
    camera.updateMatrixWorld();
    this.projectionView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projectionView);
    this.visibleCount = 0;
    this.testedCount = 0;
    return this;
  }

  contains(object) {
    this.testedCount++;
    if (!object.visible) return false;
    if (!object.geometry) {
      const visible = this.frustum.containsPoint(object.getWorldPosition(this.worldPosition));
      if (visible) this.visibleCount++;
      return visible;
    }
    if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere();
    this.boundsSphere.copy(object.geometry.boundingSphere).applyMatrix4(object.matrixWorld);
    const visible = this.frustum.intersectsSphere(this.boundsSphere);
    if (visible) this.visibleCount++;
    return visible;
  }

  filter(objects, camera) {
    this.update(camera);
    return objects.filter(object => this.contains(object));
  }
}

export class InstanceBatcher {
  constructor(options = {}) {
    this.maxInstances = options.maxInstances ?? 1024;
    this.batches = new Map();
    this.sourceToBatch = new WeakMap();
    this.dirty = true;
  }

  add(mesh, key = null) {
    if (!mesh?.isMesh) throw new TypeError("InstanceBatcher accepts THREE.Mesh objects");
    const batchKey = key ?? mesh.geometry.uuid + ":" + mesh.material.uuid;
    let batch = this.batches.get(batchKey);
    if (!batch) {
      batch = {
        key: batchKey,
        geometry: mesh.geometry,
        material: mesh.material,
        sources: [],
        instances: []
      };
      this.batches.set(batchKey, batch);
    }
    const record = { mesh, batch, visible: mesh.visible !== false };
    batch.sources.push(record);
    this.sourceToBatch.set(mesh, record);
    this.dirty = true;
    return record;
  }

  remove(mesh) {
    const record = this.sourceToBatch.get(mesh);
    if (!record) return false;
    const index = record.batch.sources.indexOf(record);
    if (index !== -1) record.batch.sources.splice(index, 1);
    mesh.visible = record.visible;
    this.sourceToBatch.delete(mesh);
    this.dirty = true;
    return true;
  }

  build(scene) {
    this.#disposeInstances();
    for (const batch of this.batches.values()) {
      const groups = [];
      for (let offset = 0; offset < batch.sources.length; offset += this.maxInstances) {
        const sources = batch.sources.slice(offset, offset + this.maxInstances);
        const instanced = new THREE.InstancedMesh(batch.geometry, batch.material, sources.length);
        instanced.count = sources.length;
        instanced.frustumCulled = true;
        instanced.castShadow = sources.some(record => record.mesh.castShadow);
        instanced.receiveShadow = sources.some(record => record.mesh.receiveShadow);
        for (let i = 0; i < sources.length; i++) {
          const mesh = sources[i].mesh;
          mesh.updateWorldMatrix(true, false);
          instanced.setMatrixAt(i, mesh.matrixWorld);
          sources[i].visible = mesh.visible !== false;
          mesh.visible = false;
        }
        instanced.instanceMatrix.needsUpdate = true;
        scene.add(instanced);
        groups.push(instanced);
      }
      batch.instances = groups;
    }
    this.dirty = false;
    return [...this.batches.values()].reduce((count, batch) => count + batch.sources.length, 0);
  }

  setVisible(mesh, visible) {
    const record = this.sourceToBatch.get(mesh);
    if (!record) return false;
    record.visible = Boolean(visible);
    return true;
  }

  update() {
    for (const batch of this.batches.values()) {
      let index = 0;
      for (const instanced of batch.instances) {
        const remaining = Math.min(instanced.count, batch.sources.length - index);
        for (let i = 0; i < remaining; i++, index++) {
          const record = batch.sources[index];
          const mesh = record.mesh;
          if (!record.visible) {
            instanced.setMatrixAt(i, ZERO_MATRIX);
            continue;
          }
          mesh.updateWorldMatrix(true, false);
          instanced.setMatrixAt(i, mesh.matrixWorld);
        }
        instanced.instanceMatrix.needsUpdate = true;
      }
    }
  }

  dispose() {
    this.#disposeInstances();
    this.batches.clear();
  }

  #disposeInstances() {
    for (const batch of this.batches.values()) {
      for (const instance of batch.instances) {
        instance.parent?.remove(instance);
        instance.dispose?.();
      }
      batch.instances = [];
      for (const source of batch.sources) source.mesh.visible = source.visible;
    }
  }
}

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

export class LODSelector {
  constructor(levels = []) {
    this.levels = [...levels].sort((a, b) => a.distance - b.distance);
    if (this.levels.some(level => !Number.isFinite(level.distance) || level.distance < 0 || !level.object)) {
      throw new TypeError("Each LOD level needs a non-negative distance and an object");
    }
    this.current = -1;
    this.hysteresis = 0.08;
  }

  select(distance) {
    if (!this.levels.length) return null;
    let target = 0;
    while (target + 1 < this.levels.length && distance >= this.levels[target + 1].distance) target++;
    if (this.current >= 0 && target !== this.current) {
      const boundary = this.levels[Math.max(target, this.current)].distance;
      const margin = boundary * this.hysteresis;
      if (target > this.current && distance < boundary + margin) target = this.current;
      if (target < this.current && distance > boundary - margin) target = this.current;
    }
    if (target !== this.current) {
      for (let i = 0; i < this.levels.length; i++) this.levels[i].object.visible = i === target;
      this.current = target;
    }
    return this.levels[target].object;
  }
}

export class HierarchicalDepthBuffer {
  constructor() {
    this.levels = [];
    this.width = 0;
    this.height = 0;
  }

  build(width, height, depthValues) {
    if (!(width > 0 && height > 0) || depthValues.length !== width * height) {
      throw new RangeError("Depth buffer dimensions do not match data");
    }
    this.width = width;
    this.height = height;
    let level = { width, height, values: new Float32Array(depthValues) };
    this.levels = [level];
    while (level.width > 1 || level.height > 1) {
      const nextWidth = Math.max(1, Math.ceil(level.width / 2));
      const nextHeight = Math.max(1, Math.ceil(level.height / 2));
      const values = new Float32Array(nextWidth * nextHeight);
      for (let y = 0; y < nextHeight; y++) {
        for (let x = 0; x < nextWidth; x++) {
          let maximum = 0;
          for (let oy = 0; oy < 2; oy++) for (let ox = 0; ox < 2; ox++) {
            const sx = x * 2 + ox, sy = y * 2 + oy;
            if (sx < level.width && sy < level.height) maximum = Math.max(maximum, level.values[sy * level.width + sx]);
          }
          values[y * nextWidth + x] = maximum;
        }
      }
      level = { width: nextWidth, height: nextHeight, values };
      this.levels.push(level);
    }
    return this;
  }

  isOccluded(minX, minY, maxX, maxY, nearestDepth) {
    if (!this.levels.length) return false;
    const x0 = clamp(Math.floor(minX), 0, this.width - 1);
    const y0 = clamp(Math.floor(minY), 0, this.height - 1);
    const x1 = clamp(Math.ceil(maxX), x0, this.width - 1);
    const y1 = clamp(Math.ceil(maxY), y0, this.height - 1);
    const span = Math.max(x1 - x0 + 1, y1 - y0 + 1);
    const mip = Math.min(this.levels.length - 1, Math.max(0, Math.floor(Math.log2(span)) - 1));
    const level = this.levels[mip];
    const scale = 2 ** mip;
    const lx0 = Math.floor(x0 / scale), ly0 = Math.floor(y0 / scale);
    const lx1 = Math.floor(x1 / scale), ly1 = Math.floor(y1 / scale);
    for (let y = ly0; y <= ly1; y++) {
      for (let x = lx0; x <= lx1; x++) {
        if (level.values[y * level.width + x] >= nearestDepth) return false;
      }
    }
    return true;
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
