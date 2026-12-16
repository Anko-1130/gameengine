export const BehaviorStatus = Object.freeze({
  SUCCESS: "success",
  FAILURE: "failure",
  RUNNING: "running"
});

export class NavMesh {
  constructor(nodes = []) {
    this.nodes = nodes.map((node, index) => ({
      id: node.id ?? index,
      position: new Float32Array(node.position),
      neighbors: [...(node.neighbors ?? [])]
    }));
    this.byId = new Map(this.nodes.map(node => [node.id, node]));
  }

  static fromTriangles(vertices, indices, options = {}) {
    const triangles = [];
    const edgeOwners = new Map();
    const positionAt = index => [
      vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2]
    ];
    const vertexKey = index => {
      const point = positionAt(index);
      return point.map(value => Math.round(value * 10000)).join(",");
    };
    for (let offset = 0; offset < indices.length; offset += 3) {
      const ids = [indices[offset], indices[offset + 1], indices[offset + 2]];
      const points = ids.map(positionAt);
      const center = [
        (points[0][0] + points[1][0] + points[2][0]) / 3,
        (points[0][1] + points[1][1] + points[2][1]) / 3,
        (points[0][2] + points[1][2] + points[2][2]) / 3
      ];
      const normal = triangleNormal(points[0], points[1], points[2]);
      if (normal[1] < Math.cos(options.maxSlopeRadians ?? Math.PI / 3)) continue;
      const node = { id: triangles.length, position: new Float32Array(center), neighbors: [] };
      triangles.push(node);
      for (let edge = 0; edge < 3; edge++) {
        const a = vertexKey(ids[edge]);
        const b = vertexKey(ids[(edge + 1) % 3]);
        const key = a < b ? a + "|" + b : b + "|" + a;
        const owner = edgeOwners.get(key);
        if (owner !== undefined) {
          node.neighbors.push(owner);
          triangles[owner].neighbors.push(node.id);
        } else edgeOwners.set(key, node.id);
      }
    }
    return new NavMesh(triangles);
  }

  nearest(position, maxDistance = Infinity) {
    let result = null;
    let best = maxDistance * maxDistance;
    for (const node of this.nodes) {
      const distance = distanceSquared3(position, node.position);
      if (distance < best) {
        best = distance;
        result = node;
      }
    }
    return result;
  }

  findPath(startPosition, endPosition, options = {}) {
    const start = this.nearest(startPosition, options.maxSnapDistance ?? Infinity);
    const goal = this.nearest(endPosition, options.maxSnapDistance ?? Infinity);
    if (!start || !goal) return [];
    if (start.id === goal.id) return [new Float32Array(goal.position)];
    const open = new MinHeap();
    const cameFrom = new Map();
    const gScore = new Map([[start.id, 0]]);
    const closed = new Set();
    open.push({ id: start.id, score: distance3(start.position, goal.position) });
    while (open.size) {
      const current = open.pop().id;
      if (current === goal.id) return reconstructPath(cameFrom, goal, this.byId);
      if (closed.has(current)) continue;
      closed.add(current);
      const node = this.byId.get(current);
      for (const neighborId of node.neighbors) {
        if (closed.has(neighborId)) continue;
        const neighbor = this.byId.get(neighborId);
        if (!neighbor) continue;
        const tentative = gScore.get(current) + distance3(node.position, neighbor.position);
        if (tentative >= (gScore.get(neighborId) ?? Infinity)) continue;
        cameFrom.set(neighborId, current);
        gScore.set(neighborId, tentative);
        open.push({ id: neighborId, score: tentative + distance3(neighbor.position, goal.position) });
      }
    }
    return [];
  }
}

export class BehaviorNode {
  tick() {
    throw new Error("BehaviorNode.tick must be implemented");
  }
}

export class ActionNode extends BehaviorNode {
  constructor(action) {
    super();
    if (typeof action !== "function") throw new TypeError("ActionNode requires a function");
    this.action = action;
  }

  tick(context) {
    const result = this.action(context);
    return normalizeStatus(result);
  }
}

export class ConditionNode extends BehaviorNode {
  constructor(predicate) {
    super();
    this.predicate = predicate;
  }

  tick(context) {
    return this.predicate(context) ? BehaviorStatus.SUCCESS : BehaviorStatus.FAILURE;
  }
}

export class SequenceNode extends BehaviorNode {
  constructor(children = []) {
    super();
    this.children = children;
    this.cursor = 0;
  }

  tick(context) {
    while (this.cursor < this.children.length) {
      const result = this.children[this.cursor].tick(context);
      if (result === BehaviorStatus.RUNNING) return result;
      if (result === BehaviorStatus.FAILURE) {
        this.cursor = 0;
        return result;
      }
      this.cursor++;
    }
    this.cursor = 0;
    return BehaviorStatus.SUCCESS;
  }

  reset() {
    this.cursor = 0;
    for (const child of this.children) child.reset?.();
  }
}

export class SelectorNode extends BehaviorNode {
  constructor(children = []) {
    super();
    this.children = children;
    this.cursor = 0;
  }

  tick(context) {
    while (this.cursor < this.children.length) {
      const result = this.children[this.cursor].tick(context);
      if (result === BehaviorStatus.RUNNING) return result;
      if (result === BehaviorStatus.SUCCESS) {
        this.cursor = 0;
        return result;
      }
      this.cursor++;
    }
    this.cursor = 0;
    return BehaviorStatus.FAILURE;
  }

  reset() {
    this.cursor = 0;
    for (const child of this.children) child.reset?.();
  }
}

export class WaitNode extends BehaviorNode {
  constructor(duration) {
    super();
    this.duration = Math.max(0, duration);
    this.elapsed = 0;
  }

  tick(context) {
    this.elapsed += context.delta ?? 0;
    if (this.elapsed < this.duration) return BehaviorStatus.RUNNING;
    this.elapsed = 0;
    return BehaviorStatus.SUCCESS;
  }

  reset() {
    this.elapsed = 0;
  }
}

export class BehaviorTree {
  constructor(root) {
    if (!(root instanceof BehaviorNode)) throw new TypeError("BehaviorTree root must be a BehaviorNode");
    this.root = root;
  }

  tick(context) {
    return this.root.tick(context);
  }

  reset() {
    this.root.reset?.();
  }
}

export class UtilityAI {
  constructor() {
    this.considerations = [];
  }

  add(name, score, execute, options = {}) {
    if (typeof score !== "function" || typeof execute !== "function") throw new TypeError("Utility actions require score and execute functions");
    this.considerations.push({ name, score, execute, weight: options.weight ?? 1, threshold: options.threshold ?? 0 });
    return this;
  }

  evaluate(context) {
    let best = null;
    for (const action of this.considerations) {
      const raw = Number(action.score(context));
      const score = Number.isFinite(raw) ? raw * action.weight : 0;
      if (score < action.threshold) continue;
      if (!best || score > best.score) best = { name: action.name, score, execute: action.execute };
    }
    if (!best) return null;
    return { name: best.name, score: best.score, result: best.execute(context) };
  }
}

export class CrowdSimulator {
  constructor(options = {}) {
    this.neighborDistance = options.neighborDistance ?? 2.5;
    this.separationWeight = options.separationWeight ?? 1.4;
    this.maxSpeed = options.maxSpeed ?? 3;
    this.agents = new Map();
    this.nextId = 1;
  }

  addAgent(options = {}) {
    const id = options.id ?? this.nextId++;
    this.agents.set(id, {
      id,
      position: new Float32Array(options.position ?? [0, 0, 0]),
      velocity: new Float32Array(options.velocity ?? [0, 0, 0]),
      desiredVelocity: new Float32Array(options.desiredVelocity ?? [0, 0, 0]),
      radius: options.radius ?? 0.35,
      maxSpeed: options.maxSpeed ?? this.maxSpeed,
      userData: options.userData ?? null
    });
    return id;
  }

  removeAgent(id) {
    return this.agents.delete(id);
  }

  setDesiredVelocity(id, velocity) {
    const agent = this.agents.get(id);
    if (!agent) throw new Error("Unknown crowd agent: " + id);
    agent.desiredVelocity.set(velocity);
  }

  step(deltaSeconds) {
    const dt = Math.max(0, Math.min(deltaSeconds, 0.1));
    const agents = [...this.agents.values()];
    const nextVelocities = new Map();
    for (const agent of agents) {
      let avoidX = 0, avoidZ = 0;
      for (const other of agents) {
        if (other === agent) continue;
        const dx = agent.position[0] - other.position[0];
        const dz = agent.position[2] - other.position[2];
        const distanceSquared = dx * dx + dz * dz;
        const minDistance = this.neighborDistance + agent.radius + other.radius;
        if (distanceSquared < 1e-8 || distanceSquared >= minDistance * minDistance) continue;
        const distance = Math.sqrt(distanceSquared);
        const strength = (minDistance - distance) / minDistance;
        avoidX += dx / distance * strength;
        avoidZ += dz / distance * strength;
      }
      let vx = agent.desiredVelocity[0] + avoidX * this.separationWeight;
      let vz = agent.desiredVelocity[2] + avoidZ * this.separationWeight;
      const speed = Math.hypot(vx, vz);
      if (speed > agent.maxSpeed) {
        vx = vx / speed * agent.maxSpeed;
        vz = vz / speed * agent.maxSpeed;
      }
      nextVelocities.set(agent.id, [vx, agent.desiredVelocity[1], vz]);
    }
    for (const agent of agents) {
      const velocity = nextVelocities.get(agent.id);
      agent.velocity.set(velocity);
      for (let axis = 0; axis < 3; axis++) agent.position[axis] += agent.velocity[axis] * dt;
    }
    return agents.length;
  }
}

class MinHeap {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  push(item) {
    const items = this.items;
    items.push(item);
    let index = items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (items[parent].score <= item.score) break;
      items[index] = items[parent];
      index = parent;
    }
    items[index] = item;
  }

  pop() {
    const items = this.items;
    const first = items[0];
    const last = items.pop();
    if (items.length) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        if (left >= items.length) break;
        const child = right < items.length && items[right].score < items[left].score ? right : left;
        if (items[child].score >= last.score) break;
        items[index] = items[child];
        index = child;
      }
      items[index] = last;
    }
    return first;
  }
}

function triangleNormal(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const normal = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const length = Math.hypot(...normal) || 1;
  return normal.map(value => value / length);
}

function distanceSquared3(a, b) {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  return x * x + y * y + z * z;
}

function distance3(a, b) {
  return Math.sqrt(distanceSquared3(a, b));
}

function reconstructPath(cameFrom, goal, byId) {
  const path = [new Float32Array(goal.position)];
  let current = goal.id;
  while (cameFrom.has(current)) {
    current = cameFrom.get(current);
    const node = byId.get(current);
    path.push(new Float32Array(node.position));
  }
  path.reverse();
  return path;
}

function normalizeStatus(value) {
  if (value === BehaviorStatus.RUNNING || value === BehaviorStatus.FAILURE) return value;
  return BehaviorStatus.SUCCESS;
}
