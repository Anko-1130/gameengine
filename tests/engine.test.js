import { describe, expect, it } from "vitest";
import { EngineCore, EventBus, ServiceContainer } from "../src/core/EngineCore.js";
import { ArchetypeECS, SystemScheduler } from "../src/core/ArchetypeECS.js";
import { mat4Compose, mat4Identity, mat4Multiply, mat4TransformPoint, TransformGraph } from "../src/math/SpatialTransform.js";
import { SpatialHash, BVH, PhysicsEngine } from "../src/physics/PhysicsEngine.js";
import { WorldStreaming } from "../src/world/WorldStreaming.js";
import { NavMesh, ActionNode, BehaviorStatus, BehaviorTree, ConditionNode, SequenceNode, WaitNode, CrowdSimulator } from "../src/ai/NavigationAndAI.js";
import * as THREE from "three";
import { HierarchicalDepthBuffer, InstanceBatcher, LODSelector, FrustumCuller } from "../src/graphics/CullingAndBatching.js";
import { RenderGraph } from "../src/graphics/RenderPipeline.js";
import { AssetCache, AssetPipeline, WorkerPool } from "../src/assets/AssetPipeline.js";

describe("EngineCore and event infrastructure", () => {
  it("runs deterministic fixed steps and exposes interpolation alpha", () => {
    const engine = new EngineCore({ hz: 60 });
    let steps = 0;
    engine.addSystem(() => steps++);
    const alpha = engine.advance(1 / 30);
    expect(steps).toBe(2);
    expect(alpha).toBeCloseTo(0, 5);
    expect(engine.metrics.fixedSteps).toBe(2);
  });

  it("supports time scale and rejects invalid frequency", () => {
    const engine = new EngineCore();
    engine.setTimeScale(0);
    engine.advance(0.5);
    expect(engine.simulationTime).toBe(0);
    expect(() => engine.setFrequency(90)).toThrow(RangeError);
  });

  it("dispatches one-shot listeners exactly once", () => {
    const bus = new EventBus();
    let count = 0;
    bus.on("ready", () => count++, { once: true });
    bus.emit("ready");
    bus.emit("ready");
    expect(count).toBe(1);
    expect(bus.listenerCount("ready")).toBe(0);
  });

  it("resolves singleton factories through the DI container", () => {
    const services = new ServiceContainer();
    let creations = 0;
    services.registerFactory("clock", () => ({ id: ++creations }));
    expect(services.get("clock")).toBe(services.get("clock"));
    expect(creations).toBe(1);
  });
});

describe("Archetype ECS", () => {
  it("stores component fields in typed columns and moves entities between archetypes", () => {
    const world = new ArchetypeECS({ initialCapacity: 2 });
    world.defineComponent("Position", { x: Float32Array, y: Float32Array, z: Float32Array });
    world.defineComponent("Health", { current: Float32Array, max: { type: Float32Array, default: 100 } });
    const entity = world.create();
    world.add(entity, "Position", { x: 2, y: 3, z: 4 });
    world.add(entity, "Health", { current: 75 });
    expect(world.get(entity, "Position")).toEqual({ x: 2, y: 3, z: 4 });
    expect(world.get(entity, "Health")).toEqual({ current: 75, max: 100 });
    expect(world.query("Position", "Health").length).toBe(1);
    world.remove(entity, "Health");
    expect(world.has(entity, "Health")).toBe(false);
    expect(world.get(entity, "Position").y).toBe(3);
  });

  it("grows chunk storage and applies structural commands at a synchronization point", () => {
    const world = new ArchetypeECS({ initialCapacity: 1 });
    world.defineComponent("Tag", { value: Uint32Array });
    const ids = [world.create(), world.create(), world.create()];
    world.commands.add(ids[1], "Tag", { value: 42 });
    world.commands.destroy(ids[0]);
    world.flushCommands();
    expect(world.entityCount()).toBe(2);
    expect(world.get(ids[1], "Tag").value).toBe(42);
    expect(world.get(ids[2], "Tag")).toBeUndefined();
  });

  it("schedules independent systems in parallel layers and orders data hazards", async () => {
    const scheduler = new SystemScheduler();
    const order = [];
    scheduler.add({ name: "write-position", writes: ["position"], run: async () => order.push("write") });
    scheduler.add({ name: "read-position", reads: ["position"], run: async () => order.push("read") });
    scheduler.add({ name: "audio", reads: ["audio"], run: async () => order.push("audio") });
    const layers = scheduler.compile();
    expect(layers).toEqual([["write-position", "audio"], ["read-position"]]);
    await scheduler.execute({});
    expect(order).toContain("read");
  });

  it("rejects cyclic system dependencies", () => {
    const scheduler = new SystemScheduler();
    scheduler.add({ name: "a", after: ["b"], run() {} });
    scheduler.add({ name: "b", after: ["a"], run() {} });
    expect(() => scheduler.compile()).toThrow(/cycle/i);
  });
});

describe("Typed transform math and hierarchy", () => {
  it("composes, multiplies and transforms points with column-major matrices", () => {
    const identity = mat4Identity();
    const transform = mat4Compose(new Float32Array(16), [4, 5, 6], [0, 0, 0, 1], [2, 2, 2]);
    const combined = mat4Multiply(new Float32Array(16), identity, transform);
    const point = mat4TransformPoint(new Float32Array(3), combined, [1, 1, 1]);
    expect([...point]).toEqual([6, 7, 8]);
  });

  it("updates parent-child world matrices in topological order", () => {
    const graph = new TransformGraph();
    const parent = graph.create({ position: [3, 0, 0] });
    const child = graph.create({ position: [0, 2, 0] });
    graph.setParent(child.id, parent.id);
    graph.update();
    expect([...child.worldMatrix.slice(12, 15)]).toEqual([3, 2, 0]);
    parent.position[0] = 5;
    graph.markDirty(parent.id);
    graph.update();
    expect(child.worldMatrix[12]).toBe(5);
    expect(() => graph.setParent(parent.id, child.id)).toThrow(/cycle/i);
  });
});

describe("Physics broadphase and collision", () => {
  it("finds spatial hash pairs and BVH intersections", () => {
    const hash = new SpatialHash(2);
    hash.insert(1, { min: [0, 0, 0], max: [1, 1, 1] });
    hash.insert(2, { min: [0.5, 0, 0], max: [1.5, 1, 1] });
    expect(hash.pairs().size).toBe(1);
    const bvh = new BVH({ leafSize: 1 });
    bvh.build([
      { id: "near", bounds: { min: [0, 0, 0], max: [1, 1, 1] } },
      { id: "far", bounds: { min: [10, 0, 0], max: [11, 1, 1] } }
    ]);
    expect(bvh.queryAABB({ min: [-1, -1, -1], max: [2, 2, 2] }).map(item => item.id)).toEqual(["near"]);
  });

  it("resolves sphere against static floor and supports ray queries", () => {
    const physics = new PhysicsEngine({ gravity: [0, -9.81, 0] });
    physics.createBody({ type: "fixed", shape: { type: "box", halfExtents: [5, 0.5, 5] }, position: [0, -0.5, 0] });
    const ball = physics.createBody({ type: "dynamic", shape: { type: "sphere", radius: 0.5 }, position: [0, 0, 0] });
    for (let i = 0; i < 120; i++) physics.step(1 / 60);
    expect(ball.position[1]).toBeGreaterThan(-0.08);
    const hit = physics.raycast([0, 4, 0], [0, -1, 0], 10);
    expect(hit?.body).toBe(ball);
    expect(hit?.distance).toBeGreaterThan(0);
  });
});

describe("World streaming", () => {
  it("loads predicted interest chunks and unloads distant chunks", async () => {
    const events = [];
    const streaming = new WorldStreaming({
      chunkSize: 10, loadRadius: 0, unloadRadius: 1, maxConcurrent: 2,
      loader: async meta => ({ key: meta.key }),
      unloader: data => events.push("unload:" + data.key),
      onState: event => events.push(event.type + ":" + event.key)
    });
    streaming.update([0, 0, 0]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(streaming.stats().active).toBe(1);
    streaming.update([100, 0, 0]);
    // Keep the chunk outside the interest radius for a second update so unload hysteresis can expire.
    streaming.update([100, 0, 0]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(streaming.stats().active).toBe(1);
    expect(events.some(value => value.startsWith("unload:"))).toBe(true);
    await streaming.dispose();
  });
});

describe("Navigation and AI", () => {
  it("builds a triangle adjacency navmesh and finds a path", () => {
    const vertices = new Float32Array([0,0,0, 1,0,0, 0,0,1, 1,0,1]);
    const nav = NavMesh.fromTriangles(vertices, new Uint32Array([0,2,1, 1,2,3]));
    const path = nav.findPath([0.1,0,0.1], [0.9,0,0.9]);
    expect(path).toHaveLength(2);
  });

  it("ticks behavior nodes and scores utility actions", () => {
    let complete = false;
    const tree = new BehaviorTree(new SequenceNode([
      new ConditionNode(() => true),
      new WaitNode(0.1),
      new ActionNode(() => { complete = true; return BehaviorStatus.SUCCESS; })
    ]));
    expect(tree.tick({ delta: 0.05 })).toBe(BehaviorStatus.RUNNING);
    expect(tree.tick({ delta: 0.1 })).toBe(BehaviorStatus.SUCCESS);
    expect(complete).toBe(true);
  });

  it("steers nearby agents apart while respecting a finite speed", () => {
    const crowd = new CrowdSimulator({ maxSpeed: 2 });
    const a = crowd.addAgent({ position: [0,0,0], desiredVelocity: [1,0,0] });
    const b = crowd.addAgent({ position: [0.5,0,0], desiredVelocity: [1,0,0] });
    crowd.step(1 / 30);
    expect(crowd.agents.get(a).velocity[0]).toBeLessThan(2);
    expect(crowd.agents.get(b).velocity[0]).toBeGreaterThan(-2);
  });
});

describe("Graphics helpers and asset pipeline", () => {
  it("compiles render passes in dependency order without changing insertion order", () => {
    const graph = new RenderGraph();
    const order = [];
    graph.add({ name: "post", after: ["scene"], execute: () => order.push("post") });
    graph.add({ name: "scene", execute: () => order.push("scene") });
    graph.add({ name: "overlay", after: ["post"], execute: () => order.push("overlay") });
    expect(graph.compile()).toEqual(["scene", "post", "overlay"]);
    graph.execute({});
    expect(order).toEqual(["scene", "post", "overlay"]);
    expect(() => graph.add({ name: "cycle", after: ["cycle"], execute() {} }).compile()).toThrow(/cycle/);
  });

  it("reuses frustum bounds objects while testing meshes", () => {
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const geometry = new THREE.BoxGeometry();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    mesh.updateMatrixWorld();
    const culler = new FrustumCuller();
    culler.update(camera);
    const scratch = culler.boundsSphere;
    expect(culler.contains(mesh)).toBe(true);
    expect(culler.boundsSphere).toBe(scratch);
    geometry.dispose();
    mesh.material.dispose();
  });

  it("builds a conservative hierarchical depth buffer", () => {
    const hzb = new HierarchicalDepthBuffer().build(4, 4, new Float32Array(16).fill(0.2));
    expect(hzb.isOccluded(0, 0, 3, 3, 0.9)).toBe(true);
    expect(hzb.isOccluded(0, 0, 3, 3, 0.1)).toBe(false);
  });

  it("keeps instanced source visibility separate from batch visibility", () => {
    const scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry();
    const material = new THREE.MeshStandardMaterial();
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);
    const batcher = new InstanceBatcher();
    batcher.add(mesh);
    batcher.build(scene);
    batcher.update();
    const instance = [...batcher.batches.values()][0].instances[0];
    const matrix = new THREE.Matrix4();
    instance.getMatrixAt(0, matrix);
    expect(matrix.elements[0]).toBeCloseTo(1);
    batcher.setVisible(mesh, false);
    batcher.update();
    instance.getMatrixAt(0, matrix);
    expect(matrix.elements[0]).toBe(0);
    batcher.dispose();
    geometry.dispose();
    material.dispose();
  });

  it("switches LOD levels with distance thresholds", () => {
    const near = { visible: true }, far = { visible: false };
    const lod = new LODSelector([{ distance: 0, object: near }, { distance: 20, object: far }]);
    expect(lod.select(50)).toBe(far);
    expect(near.visible).toBe(false);
    expect(far.visible).toBe(true);
  });

  it("uses LRU cache references and procedural generators", async () => {
    const cache = new AssetCache({ budgetBytes: 8 });
    cache.set("a", new Uint8Array(8), { bytes: 8 });
    cache.acquire("a");
    cache.set("b", new Uint8Array(8), { bytes: 8 });
    expect(cache.get("a")).toBeDefined();
    expect(cache.get("b")).toBeUndefined();
    cache.release("a");

    const workers = new WorkerPool({ size: 0 });
    expect(await workers.run("json", '{"ok":true}')).toEqual({ ok: true });
    workers.dispose();

    const assets = new AssetPipeline({ workerCount: 0, budgetBytes: 1024 * 1024 });
    const geometry = assets.createHeightfieldGeometry(2, 2, 2, 2, (u, v) => u + v);
    const texture = assets.createNoiseTexture(4, 4, 7);
    expect(geometry.getAttribute("position").count).toBe(9);
    expect(texture.image.data.length).toBe(64);
    geometry.dispose();
    texture.dispose();
    await assets.dispose();
  });
});
