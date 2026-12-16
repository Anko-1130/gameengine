import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { SSRPass } from "three/addons/postprocessing/SSRPass.js";

export class RenderGraph {
  constructor() {
    this.passes = new Map();
    this.order = [];
    this.dirty = true;
  }

  add(pass) {
    if (!pass?.name || typeof pass.execute !== "function" || this.passes.has(pass.name)) {
      throw new TypeError("Render passes need a unique name and execute function");
    }
    this.passes.set(pass.name, { ...pass, after: new Set(pass.after ?? []) });
    this.dirty = true;
    return this;
  }

  remove(name) {
    const removed = this.passes.delete(name);
    if (removed) this.dirty = true;
    return removed;
  }

  compile() {
    const entries = [...this.passes.values()];
    const indegree = new Map(entries.map(pass => [pass.name, 0]));
    const outgoing = new Map(entries.map(pass => [pass.name, []]));
    for (const pass of entries) {
      for (const dependency of pass.after) {
        if (!this.passes.has(dependency)) throw new Error("Unknown render dependency: " + dependency);
        outgoing.get(dependency).push(pass.name);
        indegree.set(pass.name, indegree.get(pass.name) + 1);
      }
    }
    const ready = entries.filter(pass => indegree.get(pass.name) === 0).map(pass => pass.name);
    const order = [];
    for (let cursor = 0; cursor < ready.length; cursor++) {
      const name = ready[cursor];
      order.push(name);
      for (const target of outgoing.get(name)) {
        indegree.set(target, indegree.get(target) - 1);
        if (indegree.get(target) === 0) ready.push(target);
      }
    }
    if (order.length !== entries.length) throw new Error("Render graph contains a dependency cycle");
    this.order = order;
    this.dirty = false;
    return [...order];
  }

  execute(context) {
    if (this.dirty) this.compile();
    for (const name of this.order) {
      const pass = this.passes.get(name);
      if (pass.enabled !== false) pass.execute(context);
    }
  }
}

export class RenderPipeline {
  constructor(renderer, scene, camera, options = {}) {
    if (!renderer || !scene || !camera) throw new TypeError("renderer, scene and camera are required");
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.quality = options.quality ?? "high";
    this.graph = new RenderGraph();
    this.resources = new Map();
    this.disposed = false;
    this.renderScale = options.renderScale ?? 1;
    this.features = { ssr: options.ssr !== false, gtao: options.gtao !== false, bloom: options.bloom !== false };
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = options.exposure ?? 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(scene, camera);
    this.ssrPass = new SSRPass({
      renderer, scene, camera,
      width: Math.max(1, renderer.domElement.width),
      height: Math.max(1, renderer.domElement.height),
      selects: null,
      groundReflector: null
    });
    this.ssrPass.enabled = this.features.ssr;
    this.ssrPass.resolutionScale = options.ssrResolutionScale ?? 0.55;
    this.ssrPass.maxDistance = options.ssrDistance ?? 32;
    this.ssrPass.thickness = options.ssrThickness ?? 0.08;
    this.gtaoPass = new GTAOPass(scene, camera, 1, 1);
    this.gtaoPass.enabled = this.features.gtao;
    this.gtaoPass.updateGtaoMaterial({ samples: options.aoSamples ?? 8, radius: options.aoRadius ?? 0.5, distanceExponent: 1.35 });
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), options.bloomStrength ?? 0.12, 0.45, 0.9);
    this.bloomPass.enabled = this.features.bloom;
    this.outputPass = new OutputPass();
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.ssrPass);
    this.composer.addPass(this.gtaoPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.context = { renderer, scene, camera, resources: this.resources, delta: 0, frame: 0 };
    this.frame = 0;
    this.graph.add({ name: "scene-sync", execute: context => options.beforeRender?.(context) });
    this.graph.add({ name: "render", after: ["scene-sync"], execute: context => {
      if (options.useComposer === false) renderer.render(scene, camera);
      else this.composer.render(context.delta);
    }});
    this.graph.add({ name: "post-render", after: ["render"], execute: context => options.afterRender?.(context) });
    this.resize();
  }

  addExtension(name, execute, after = ["scene-sync"]) {
    this.#assertAlive();
    this.graph.add({ name, execute, after });
    if (!after.includes("render") && !after.includes("post-render")) {
      this.graph.passes.get("render").after.add(name);
    }
    return () => {
      this.graph.passes.get("render")?.after.delete(name);
      return this.graph.remove(name);
    };
  }

  setFeature(name, enabled) {
    if (!(name in this.features)) throw new Error("Unknown render feature: " + name);
    this.features[name] = Boolean(enabled);
    const pass = name === "ssr" ? this.ssrPass : name === "gtao" ? this.gtaoPass : this.bloomPass;
    pass.enabled = this.features[name];
  }

  setQuality(quality) {
    const profiles = {
      mobile: { pixelRatio: 1.25, ssrScale: 0.35, aoSamples: 4, bloom: 0.06 },
      balanced: { pixelRatio: 1.5, ssrScale: 0.5, aoSamples: 8, bloom: 0.1 },
      high: { pixelRatio: 2, ssrScale: 0.65, aoSamples: 16, bloom: 0.14 }
    };
    const profile = profiles[quality];
    if (!profile) throw new Error("Unknown quality profile: " + quality);
    this.quality = quality;
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, profile.pixelRatio));
    this.ssrPass.resolutionScale = profile.ssrScale;
    this.gtaoPass.updateGtaoMaterial({ samples: profile.aoSamples, radius: 0.5, distanceExponent: 1.35 });
    this.bloomPass.strength = profile.bloom;
    this.resize();
  }

  resize(width, height) {
    this.#assertAlive();
    const canvas = this.renderer.domElement;
    const cssWidth = width ?? canvas.clientWidth ?? canvas.width;
    const cssHeight = height ?? canvas.clientHeight ?? canvas.height;
    if (!cssWidth || !cssHeight) return;
    const renderWidth = Math.max(1, Math.floor(cssWidth * this.renderScale));
    const renderHeight = Math.max(1, Math.floor(cssHeight * this.renderScale));
    this.renderer.setSize(cssWidth, cssHeight, false);
    this.composer.setSize(renderWidth, renderHeight);
    this.camera.aspect = cssWidth / cssHeight;
    this.camera.updateProjectionMatrix();
  }

  render(deltaSeconds = 0) {
    this.#assertAlive();
    this.context.delta = Math.max(0, deltaSeconds);
    this.context.frame = ++this.frame;
    this.graph.execute(this.context);
  }

  createPBRMaterial(options = {}) {
    return new THREE.MeshPhysicalMaterial({
      color: options.color ?? 0xffffff,
      roughness: options.roughness ?? 0.72,
      metalness: options.metalness ?? 0,
      clearcoat: options.clearcoat ?? 0,
      clearcoatRoughness: options.clearcoatRoughness ?? 0.25,
      transmission: options.transmission ?? 0,
      thickness: options.thickness ?? 0,
      ior: options.ior ?? 1.5,
      envMapIntensity: options.envMapIntensity ?? 1,
      map: options.map ?? null,
      normalMap: options.normalMap ?? null,
      roughnessMap: options.roughnessMap ?? null,
      metalnessMap: options.metalnessMap ?? null,
      aoMap: options.aoMap ?? null,
      emissive: options.emissive ?? 0x000000,
      emissiveIntensity: options.emissiveIntensity ?? 1
    });
  }

  createToonMaterial(options = {}) {
    const material = new THREE.MeshToonMaterial({
      color: options.color ?? 0xffffff,
      gradientMap: options.gradientMap ?? null,
      map: options.map ?? null,
      side: options.side ?? THREE.FrontSide
    });
    const rimColor = new THREE.Color(options.rimColor ?? 0xffffff);
    const rimStrength = options.rimStrength ?? 0.35;
    material.onBeforeCompile = shader => {
      shader.uniforms.aetherRimColor = { value: rimColor };
      shader.uniforms.aetherRimStrength = { value: rimStrength };
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <common>",
        "#include <common>\nuniform vec3 aetherRimColor;\nuniform float aetherRimStrength;"
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        "#include <opaque_fragment>\nfloat aetherRim = pow(1.0 - max(dot(normalize(normal), normalize(vViewPosition)), 0.0), 3.0);\noutgoingLight += aetherRimColor * aetherRim * aetherRimStrength;"
      );
    };
    material.customProgramCacheKey = () => "aether-toon-rim-v1";
    return material;
  }

  createOutlineMaterial(options = {}) {
    return new THREE.MeshBasicMaterial({
      color: options.color ?? 0x101820,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true
    });
  }

  async setEnvironment(texture, options = {}) {
    this.#assertAlive();
    const generator = new THREE.PMREMGenerator(this.renderer);
    try {
      const target = generator.fromEquirectangular(texture);
      const previous = this.resources.get("environmentTarget");
      this.scene.environment = target.texture;
      this.resources.set("environmentTarget", target);
      this.scene.environmentIntensity = options.intensity ?? 1;
      previous?.dispose?.();
      return target.texture;
    } finally {
      generator.dispose();
    }
  }

  dispose() {
    if (this.disposed) return;
    this.composer.dispose();
    this.ssrPass.dispose?.();
    this.gtaoPass.dispose?.();
    this.bloomPass.dispose?.();
    this.resources.get("environmentTarget")?.dispose?.();
    this.resources.clear();
    this.graph.passes.clear();
    this.disposed = true;
  }

  #assertAlive() {
    if (this.disposed) throw new Error("RenderPipeline has been disposed");
  }
}
