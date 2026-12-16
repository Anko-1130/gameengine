export function vec3(x = 0, y = 0, z = 0) {
  return new Float32Array([x, y, z]);
}

export function quatIdentity(out = new Float32Array(4)) {
  out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1;
  return out;
}

export function quatNormalize(out, q) {
  const length = Math.hypot(q[0], q[1], q[2], q[3]);
  if (length < 1e-12) return quatIdentity(out);
  const inverse = 1 / length;
  out[0] = q[0] * inverse; out[1] = q[1] * inverse;
  out[2] = q[2] * inverse; out[3] = q[3] * inverse;
  return out;
}

export function quatMultiply(out, a, b) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = ax * bw + aw * bx + ay * bz - az * by;
  out[1] = ay * bw + aw * by + az * bx - ax * bz;
  out[2] = az * bw + aw * bz + ax * by - ay * bx;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

export function mat4Identity(out = new Float32Array(16)) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  return out;
}

export function mat4Multiply(out, a, b) {
  const a00=a[0],a01=a[1],a02=a[2],a03=a[3],a10=a[4],a11=a[5],a12=a[6],a13=a[7];
  const a20=a[8],a21=a[9],a22=a[10],a23=a[11],a30=a[12],a31=a[13],a32=a[14],a33=a[15];
  let b0=b[0],b1=b[1],b2=b[2],b3=b[3];
  out[0]=b0*a00+b1*a10+b2*a20+b3*a30;
  out[1]=b0*a01+b1*a11+b2*a21+b3*a31;
  out[2]=b0*a02+b1*a12+b2*a22+b3*a32;
  out[3]=b0*a03+b1*a13+b2*a23+b3*a33;
  b0=b[4];b1=b[5];b2=b[6];b3=b[7];
  out[4]=b0*a00+b1*a10+b2*a20+b3*a30;
  out[5]=b0*a01+b1*a11+b2*a21+b3*a31;
  out[6]=b0*a02+b1*a12+b2*a22+b3*a32;
  out[7]=b0*a03+b1*a13+b2*a23+b3*a33;
  b0=b[8];b1=b[9];b2=b[10];b3=b[11];
  out[8]=b0*a00+b1*a10+b2*a20+b3*a30;
  out[9]=b0*a01+b1*a11+b2*a21+b3*a31;
  out[10]=b0*a02+b1*a12+b2*a22+b3*a32;
  out[11]=b0*a03+b1*a13+b2*a23+b3*a33;
  b0=b[12];b1=b[13];b2=b[14];b3=b[15];
  out[12]=b0*a00+b1*a10+b2*a20+b3*a30;
  out[13]=b0*a01+b1*a11+b2*a21+b3*a31;
  out[14]=b0*a02+b1*a12+b2*a22+b3*a32;
  out[15]=b0*a03+b1*a13+b2*a23+b3*a33;
  return out;
}

export function mat4Compose(out, position, rotation, scale) {
  const x=rotation[0],y=rotation[1],z=rotation[2],w=rotation[3];
  const x2=x+x,y2=y+y,z2=z+z;
  const xx=x*x2,xy=x*y2,xz=x*z2,yy=y*y2,yz=y*z2,zz=z*z2;
  const wx=w*x2,wy=w*y2,wz=w*z2;
  const sx=scale[0],sy=scale[1],sz=scale[2];
  out[0]=(1-(yy+zz))*sx; out[1]=(xy+wz)*sx; out[2]=(xz-wy)*sx; out[3]=0;
  out[4]=(xy-wz)*sy; out[5]=(1-(xx+zz))*sy; out[6]=(yz+wx)*sy; out[7]=0;
  out[8]=(xz+wy)*sz; out[9]=(yz-wx)*sz; out[10]=(1-(xx+yy))*sz; out[11]=0;
  out[12]=position[0]; out[13]=position[1]; out[14]=position[2]; out[15]=1;
  return out;
}

export function mat4TransformPoint(out, matrix, point) {
  const x=point[0],y=point[1],z=point[2];
  const w=matrix[3]*x+matrix[7]*y+matrix[11]*z+matrix[15];
  const inverseW = w && w !== 1 ? 1 / w : 1;
  out[0]=(matrix[0]*x+matrix[4]*y+matrix[8]*z+matrix[12])*inverseW;
  out[1]=(matrix[1]*x+matrix[5]*y+matrix[9]*z+matrix[13])*inverseW;
  out[2]=(matrix[2]*x+matrix[6]*y+matrix[10]*z+matrix[14])*inverseW;
  return out;
}

export function interpolateMat4(out, previous, current, alpha) {
  const t = Math.max(0, Math.min(1, alpha));
  for (let i = 0; i < 16; i++) out[i] = previous[i] + (current[i] - previous[i]) * t;
  return out;
}

export class TransformGraph {
  constructor() {
    this.nodes = new Map();
    this.nextId = 1;
    this.topologyDirty = true;
    this.order = [];
  }

  create(options = {}) {
    const id = this.nextId++;
    const node = {
      id, parent: null, children: new Set(),
      position: vec3(...(options.position ?? [0,0,0])),
      rotation: new Float32Array(options.rotation ?? [0,0,0,1]),
      scale: vec3(...(options.scale ?? [1,1,1])),
      localMatrix: mat4Identity(), worldMatrix: mat4Identity(),
      previousWorldMatrix: mat4Identity(), dirty: true
    };
    this.nodes.set(id, node);
    this.topologyDirty = true;
    return node;
  }

  get(id) {
    const node = this.nodes.get(id);
    if (!node) throw new Error("Unknown transform node: " + id);
    return node;
  }

  setParent(id, parentId = null) {
    const node = this.get(id);
    const parent = parentId === null ? null : this.get(parentId);
    if (parentId === id) throw new Error("A transform cannot parent itself");
    for (let cursor = parent; cursor; cursor = cursor.parent === null ? null : this.get(cursor.parent)) {
      if (cursor.id === id) throw new Error("Transform hierarchy cycle detected");
    }
    if (node.parent !== null) this.get(node.parent).children.delete(id);
    node.parent = parentId;
    if (parent) parent.children.add(id);
    this.markDirty(id);
    this.topologyDirty = true;
  }

  markDirty(id) {
    const node = this.get(id);
    if (node.dirty) return;
    node.dirty = true;
    for (const child of node.children) this.markDirty(child);
  }

  update() {
    if (this.topologyDirty) this.#rebuildOrder();
    for (const id of this.order) {
      const node = this.nodes.get(id);
      if (!node.dirty) continue;
      node.previousWorldMatrix.set(node.worldMatrix);
      mat4Compose(node.localMatrix, node.position, node.rotation, node.scale);
      if (node.parent === null) node.worldMatrix.set(node.localMatrix);
      else mat4Multiply(node.worldMatrix, this.get(node.parent).worldMatrix, node.localMatrix);
      node.dirty = false;
    }
    return this.order.length;
  }

  remove(id) {
    const node = this.get(id);
    if (node.parent !== null) this.get(node.parent).children.delete(id);
    for (const childId of node.children) {
      const child = this.get(childId);
      child.parent = null;
      this.markDirty(childId);
    }
    this.nodes.delete(id);
    this.topologyDirty = true;
    return true;
  }

  #rebuildOrder() {
    const order = [];
    const stack = [];
    for (const node of this.nodes.values()) if (node.parent === null) stack.push(node.id);
    while (stack.length) {
      const id = stack.pop();
      order.push(id);
      const children = [...this.get(id).children];
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
    if (order.length !== this.nodes.size) throw new Error("Transform graph contains an unreachable cycle");
    this.order = order;
    this.topologyDirty = false;
  }
}
