import "./main.tsx";
import { RuntimeOverlay } from "./core/RuntimeOverlay.js";

const profiler = typeof document !== "undefined" ? new RuntimeOverlay() : null;
if (profiler && document.body) profiler.mount(document.body);
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => profiler?.dispose(), { once: true });
}

export * from "./core/EngineCore.js";
export * from "./core/ArchetypeECS.js";
export * from "./math/SpatialTransform.js";
export * from "./input/UniversalInput.js";
export * from "./physics/PhysicsEngine.js";
export * from "./graphics/RenderPipeline.js";
export * from "./graphics/CullingAndBatching.js";
export * from "./world/WorldStreaming.js";
export * from "./assets/AssetPipeline.js";
export * from "./ai/NavigationAndAI.js";
export * from "./editor/InEngineInspector.js";
