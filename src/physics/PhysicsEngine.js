export class SpatialHash {
  constructor(cellSize = 4) {
    if (!(cellSize > 0)) throw new RangeError("cellSize must be positive");
    this.cellSize = cellSize;
    this.cells = new Map();
    this.memberships = new Map();
  }

  clear() {
    this.cells.clear();
    this.memberships.clear();
  }

  insert(id, bounds) {
    this.remove(id);
    const keys = keysForBounds(bounds, this.cellSize);
    this.memberships.set(id, keys);
    for (const key of keys) {
      let bucket = this.cells.get(key);
      if (!bucket) this.cells.set(key, bucket = new Set());
      bucket.add(id);
    }
  }

  remove(id) {
    const keys = this.memberships.get(id);
    if (!keys) return;
    for (const key of keys) {
      const bucket = this.cells.get(key);
      bucket?.delete(id);
      if (bucket?.size === 0) this.cells.delete(key);
    }
    this.memberships.delete(id);
  }

  query(bounds) {
    const result = new Set();
    for (const key of keysForBounds(bounds, this.cellSize)) {
      for (const id of this.cells.get(key) ?? []) result.add(id);
    }
    return result;
  }

  pairs() {
    const result = new Set();
    for (const bucket of this.cells.values()) {
      const ids = [...bucket];
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = Math.min(ids[i], ids[j]);
          const b = Math.max(ids[i], ids[j]);
          result.add(a + ":" + b);
        }
      }
    }
    return result;
  }
}

export class BVH {
  constructor(options = {}) {
    this.leafSize = options.leafSize ?? 8;
    this.root = null;
    this.items = [];
  }

  build(items, boundsOf = item => item.bounds) {
    this.items = [...items].map(item => ({ item, bounds: cloneBounds(boundsOf(item)) }));
    this.root = this.#buildNode(this.items);
    return this;
  }

  queryAABB(bounds, output = []) {
    if (this.root) this.#query(this.root, bounds, output);
    return output;
  }

  raycast(origin, direction, maxDistance = Infinity) {
    if (!this.root) return null;
    let best = null;
    const stack = [this.root];
    while (stack.length) {
      const node = stack.pop();
      const distance = rayAABB(origin, direction, node.bounds, maxDistance);
      if (distance === null || (best && distance >= best.distance)) continue;
      if (node.items) {
        for (const entry of node.items) {
          const hit = rayAABB(origin, direction, entry.bounds, maxDistance);
          if (hit !== null && (!best || hit < best.distance)) best = { item: entry.item, distance: hit };
        }
      } else {
        if (node.left) stack.push(node.left);
        if (node.right) stack.push(node.right);
      }
    }
    return best;
  }

  #buildNode(entries) {
    if (!entries.length) return null;
    const bounds = unionBounds(entries.map(entry => entry.bounds));
    if (entries.length <= this.leafSize) return { bounds, items: entries };
    const extent = [
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
      bounds.max[2] - bounds.min[2]
    ];
    let axis = extent[1] > extent[0] ? 1 : 0;
    if (extent[2] > extent[axis]) axis = 2;
    entries.sort((a, b) => center(a.bounds, axis) - center(b.bounds, axis));
    const middle = entries.length >> 1;
    return {
      bounds,
      left: this.#buildNode(entries.slice(0, middle)),
      right: this.#buildNode(entries.slice(middle))
    };
  }

  #query(node, bounds, output) {
    if (!overlaps(node.bounds, bounds)) return;
    if (node.items) {
      for (const entry of node.items) if (overlaps(entry.bounds, bounds)) output.push(entry.item);
    } else {
      if (node.left) this.#query(node.left, bounds, output);
      if (node.right) this.#query(node.right, bounds, output);
    }
  }
}

export class PhysicsEngine {
  constructor(options = {}) {
    this.gravity = new Float32Array(options.gravity ?? [0, -9.81, 0]);
    this.hash = new SpatialHash(options.cellSize ?? 4);
    this.bodies = new Map();
    this.nextId = 1;
    this.contacts = [];
    this.onCollision = options.onCollision ?? null;
    this.maxDelta = options.maxDelta ?? 1 / 30;
  }

  createBody(options = {}) {
    const id = this.nextId++;
    const type = options.type ?? "dynamic";
    const shape = options.shape ?? { type: "sphere", radius: 0.5 };
    const mass = type === "dynamic" ? Math.max(0, options.mass ?? 1) : 0;
    const body = {
      id, type, shape: shape.type,
      position: new Float32Array(options.position ?? [0, 0, 0]),
      previousPosition: new Float32Array(options.position ?? [0, 0, 0]),
      velocity: new Float32Array(options.velocity ?? [0, 0, 0]),
      radius: shape.radius ?? 0.5,
      halfExtents: new Float32Array(shape.halfExtents ?? [0.5, 0.5, 0.5]),
      inverseMass: mass > 0 ? 1 / mass : 0,
      restitution: clamp(options.restitution ?? 0.05, 0, 1),
      friction: clamp(options.friction ?? 0.65, 0, 1),
      linearDamping: Math.max(0, options.linearDamping ?? 0.01),
      active: options.active !== false,
      userData: options.userData ?? null
    };
    if (type === "dynamic" && body.inverseMass === 0) body.type = "fixed";
    if (body.shape !== "sphere" && body.shape !== "box") throw new Error("Supported shapes are sphere and box");
    this.bodies.set(id, body);
    this.hash.insert(id, bodyBounds(body));
    return body;
  }

  removeBody(bodyOrId) {
    const id = typeof bodyOrId === "number" ? bodyOrId : bodyOrId.id;
    const removed = this.bodies.delete(id);
    this.hash.remove(id);
    return removed;
  }

  getBody(id) {
    return this.bodies.get(id);
  }

  step(deltaSeconds) {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new RangeError("deltaSeconds must be non-negative");
    const dt = Math.min(deltaSeconds, this.maxDelta);
    for (const body of this.bodies.values()) {
      if (!body.active) continue;
      body.previousPosition.set(body.position);
      if (body.inverseMass > 0) {
        for (let axis = 0; axis < 3; axis++) {
          body.velocity[axis] += this.gravity[axis] * dt;
          body.velocity[axis] *= 1 / (1 + body.linearDamping * dt);
          body.position[axis] += body.velocity[axis] * dt;
        }
      }
      this.hash.insert(body.id, bodyBounds(body));
    }
    this.contacts.length = 0;
    for (const pair of this.hash.pairs()) {
      const separator = pair.indexOf(":");
      const a = this.bodies.get(Number(pair.slice(0, separator)));
      const b = this.bodies.get(Number(pair.slice(separator + 1)));
      if (!a || !b || (!a.inverseMass && !b.inverseMass) || !a.active || !b.active) continue;
      const contact = collide(a, b);
      if (!contact) continue;
      resolveContact(a, b, contact);
      this.contacts.push({ a, b, normal: contact.normal, penetration: contact.penetration });
      if (this.onCollision) this.onCollision(a, b, contact);
    }
    for (const body of this.bodies.values()) this.hash.insert(body.id, bodyBounds(body));
    return this.contacts.length;
  }

  raycast(origin, direction, maxDistance = Infinity, predicate = () => true) {
    const ray = normalize3(direction);
    let best = null;
    for (const body of this.bodies.values()) {
      if (!body.active || !predicate(body)) continue;
      const distance = body.shape === "sphere"
        ? raySphere(origin, ray, body.position, body.radius, maxDistance)
        : rayAABB(origin, ray, bodyBounds(body), maxDistance);
      if (distance !== null && (!best || distance < best.distance)) {
        best = {
          body, distance,
          point: new Float32Array([
            origin[0] + ray[0] * distance,
            origin[1] + ray[1] * distance,
            origin[2] + ray[2] * distance
          ])
        };
      }
    }
    return best;
  }

  shapeCastSphere(origin, displacement, radius, predicate = () => true) {
    const length = Math.hypot(displacement[0], displacement[1], displacement[2]);
    if (length < 1e-8) return null;
    const direction = [displacement[0] / length, displacement[1] / length, displacement[2] / length];
    let best = null;
    for (const body of this.bodies.values()) {
      if (!body.active || !predicate(body)) continue;
      const bounds = bodyBounds(body);
      const expanded = {
        min: new Float32Array([bounds.min[0] - radius, bounds.min[1] - radius, bounds.min[2] - radius]),
        max: new Float32Array([bounds.max[0] + radius, bounds.max[1] + radius, bounds.max[2] + radius])
      };
      const distance = rayAABB(origin, direction, expanded, length);
      if (distance !== null && (!best || distance < best.distance)) {
        best = { body, distance, fraction: distance / length };
      }
    }
    return best;
  }

  interpolate(body, alpha, out = new Float32Array(3)) {
    const t = clamp(alpha, 0, 1);
    for (let i = 0; i < 3; i++) out[i] = body.previousPosition[i] + (body.position[i] - body.previousPosition[i]) * t;
    return out;
  }

  dispose() {
    this.bodies.clear();
    this.hash.clear();
    this.contacts.length = 0;
  }
}

export class CharacterController {
  constructor(physics, options = {}) {
    this.physics = physics;
    this.radius = options.radius ?? 0.35;
    this.height = options.height ?? 1.8;
    this.skin = options.skin ?? 0.03;
    this.maxSlopeRadians = options.maxSlopeRadians ?? Math.PI / 4;
    this.grounded = false;
    this.velocity = new Float32Array(3);
  }

  move(position, displacement) {
    const length = Math.hypot(displacement[0], displacement[1], displacement[2]);
    if (length < 1e-8) return { position: new Float32Array(position), grounded: this.grounded, hit: null };
    const direction = [displacement[0] / length, displacement[1] / length, displacement[2] / length];
    const hit = this.physics.shapeCastSphere(position, displacement, this.radius);
    const travel = hit ? Math.max(0, hit.distance - this.skin) : length;
    const result = new Float32Array([
      position[0] + direction[0] * travel,
      position[1] + direction[1] * travel,
      position[2] + direction[2] * travel
    ]);
    this.grounded = Boolean(hit && direction[1] < -0.1);
    return { position: result, grounded: this.grounded, hit };
  }
}

function collide(a, b) {
  if (a.shape === "sphere" && b.shape === "sphere") return sphereSphere(a, b);
  if (a.shape === "box" && b.shape === "box") return boxBox(a, b);
  return a.shape === "sphere" ? sphereBox(a, b) : invertContact(sphereBox(b, a));
}

function sphereSphere(a, b) {
  const dx=b.position[0]-a.position[0],dy=b.position[1]-a.position[1],dz=b.position[2]-a.position[2];
  const distanceSquared=dx*dx+dy*dy+dz*dz, radius=a.radius+b.radius;
  if (distanceSquared >= radius*radius) return null;
  const distance=Math.sqrt(distanceSquared)||1e-8;
  return { normal: new Float32Array([dx/distance,dy/distance,dz/distance]), penetration: radius-distance };
}

function boxBox(a, b) {
  const delta=[b.position[0]-a.position[0],b.position[1]-a.position[1],b.position[2]-a.position[2]];
  const overlap=[
    a.halfExtents[0]+b.halfExtents[0]-Math.abs(delta[0]),
    a.halfExtents[1]+b.halfExtents[1]-Math.abs(delta[1]),
    a.halfExtents[2]+b.halfExtents[2]-Math.abs(delta[2])
  ];
  if (overlap[0] <= 0 || overlap[1] <= 0 || overlap[2] <= 0) return null;
  let axis=overlap[1] < overlap[0] ? 1 : 0;
  if (overlap[2] < overlap[axis]) axis=2;
  const normal=new Float32Array(3);
  normal[axis]=delta[axis] < 0 ? -1 : 1;
  return { normal, penetration: overlap[axis] };
}

function sphereBox(sphere, box) {
  const bounds=bodyBounds(box);
  const closest=[
    clamp(sphere.position[0],bounds.min[0],bounds.max[0]),
    clamp(sphere.position[1],bounds.min[1],bounds.max[1]),
    clamp(sphere.position[2],bounds.min[2],bounds.max[2])
  ];
  let dx=closest[0]-sphere.position[0],dy=closest[1]-sphere.position[1],dz=closest[2]-sphere.position[2];
  let distance=Math.hypot(dx,dy,dz);
  if (distance >= sphere.radius) return null;
  if (distance < 1e-8) {
    const gaps=[
      box.halfExtents[0]-Math.abs(sphere.position[0]-box.position[0]),
      box.halfExtents[1]-Math.abs(sphere.position[1]-box.position[1]),
      box.halfExtents[2]-Math.abs(sphere.position[2]-box.position[2])
    ];
    let axis=gaps[1]<gaps[0]?1:0;
    if (gaps[2]<gaps[axis]) axis=2;
    const normal=new Float32Array(3);
    normal[axis]=sphere.position[axis]<box.position[axis]?1:-1;
    return { normal, penetration: sphere.radius + Math.max(0,gaps[axis]) };
  }
  return { normal: new Float32Array([dx/distance,dy/distance,dz/distance]), penetration: sphere.radius-distance };
}

function invertContact(contact) {
  if (!contact) return null;
  return { normal: new Float32Array([-contact.normal[0],-contact.normal[1],-contact.normal[2]]), penetration: contact.penetration };
}

function resolveContact(a, b, contact) {
  const inverseMass=a.inverseMass+b.inverseMass;
  if (inverseMass <= 0) return;
  const n=contact.normal;
  const correction=Math.max(contact.penetration-0.001,0)*0.82/inverseMass;
  for (let i=0;i<3;i++) {
    a.position[i]-=n[i]*correction*a.inverseMass;
    b.position[i]+=n[i]*correction*b.inverseMass;
  }
  const relative=[b.velocity[0]-a.velocity[0],b.velocity[1]-a.velocity[1],b.velocity[2]-a.velocity[2]];
  const normalSpeed=relative[0]*n[0]+relative[1]*n[1]+relative[2]*n[2];
  if (normalSpeed > 0) return;
  const restitution=Math.min(a.restitution,b.restitution);
  const impulse=-(1+restitution)*normalSpeed/inverseMass;
  for (let i=0;i<3;i++) {
    a.velocity[i]-=n[i]*impulse*a.inverseMass;
    b.velocity[i]+=n[i]*impulse*b.inverseMass;
  }
  const tangent=[relative[0]-normalSpeed*n[0],relative[1]-normalSpeed*n[1],relative[2]-normalSpeed*n[2]];
  const tangentLength=Math.hypot(...tangent);
  if (tangentLength < 1e-8) return;
  for (let i=0;i<3;i++) tangent[i]/=tangentLength;
  const frictionImpulse=clamp(
    -(relative[0]*tangent[0]+relative[1]*tangent[1]+relative[2]*tangent[2])/inverseMass,
    -impulse*Math.sqrt(a.friction*b.friction),
    impulse*Math.sqrt(a.friction*b.friction)
  );
  for (let i=0;i<3;i++) {
    a.velocity[i]-=tangent[i]*frictionImpulse*a.inverseMass;
    b.velocity[i]+=tangent[i]*frictionImpulse*b.inverseMass;
  }
}

function bodyBounds(body) {
  const radius=body.shape==="sphere"
    ? [body.radius,body.radius,body.radius]
    : body.halfExtents;
  return {
    min:new Float32Array([body.position[0]-radius[0],body.position[1]-radius[1],body.position[2]-radius[2]]),
    max:new Float32Array([body.position[0]+radius[0],body.position[1]+radius[1],body.position[2]+radius[2]])
  };
}

function keysForBounds(bounds, cellSize) {
  const min=bounds.min,max=bounds.max,keys=[];
  const x0=Math.floor(min[0]/cellSize),x1=Math.floor(max[0]/cellSize);
  const y0=Math.floor(min[1]/cellSize),y1=Math.floor(max[1]/cellSize);
  const z0=Math.floor(min[2]/cellSize),z1=Math.floor(max[2]/cellSize);
  for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(let z=z0;z<=z1;z++)keys.push(x+","+y+","+z);
  return keys;
}

function rayAABB(origin,direction,bounds,maxDistance=Infinity) {
  let near=0,far=maxDistance;
  for(let axis=0;axis<3;axis++){
    const inverse=direction[axis]===0?Infinity:1/direction[axis];
    if(!Number.isFinite(inverse)){
      if(origin[axis]<bounds.min[axis]||origin[axis]>bounds.max[axis])return null;
      continue;
    }
    let a=(bounds.min[axis]-origin[axis])*inverse;
    let b=(bounds.max[axis]-origin[axis])*inverse;
    if(a>b){const swap=a;a=b;b=swap;}
    near=Math.max(near,a);far=Math.min(far,b);
    if(far<near)return null;
  }
  return near<=maxDistance?near:null;
}

function raySphere(origin,direction,centerPosition,radius,maxDistance) {
  const ox=origin[0]-centerPosition[0],oy=origin[1]-centerPosition[1],oz=origin[2]-centerPosition[2];
  const b=ox*direction[0]+oy*direction[1]+oz*direction[2];
  const c=ox*ox+oy*oy+oz*oz-radius*radius;
  const discriminant=b*b-c;
  if(discriminant<0)return null;
  const root=Math.sqrt(discriminant);
  const distance=-b-root>=0?-b-root:-b+root;
  return distance>=0&&distance<=maxDistance?distance:null;
}

function normalize3(value) {
  const length=Math.hypot(value[0],value[1],value[2])||1;
  return [value[0]/length,value[1]/length,value[2]/length];
}

function cloneBounds(bounds) {
  return { min:new Float32Array(bounds.min), max:new Float32Array(bounds.max) };
}

function unionBounds(bounds) {
  const min=new Float32Array([Infinity,Infinity,Infinity]);
  const max=new Float32Array([-Infinity,-Infinity,-Infinity]);
  for(const boundsEntry of bounds)for(let i=0;i<3;i++){
    min[i]=Math.min(min[i],boundsEntry.min[i]);
    max[i]=Math.max(max[i],boundsEntry.max[i]);
  }
  return {min,max};
}

function overlaps(a,b) {
  return a.min[0]<=b.max[0]&&a.max[0]>=b.min[0]&&
    a.min[1]<=b.max[1]&&a.max[1]>=b.min[1]&&
    a.min[2]<=b.max[2]&&a.max[2]>=b.min[2];
}

function center(bounds,axis) {
  return (bounds.min[axis]+bounds.max[axis])*0.5;
}

function clamp(value,min,max) {
  return Math.max(min,Math.min(max,value));
}
