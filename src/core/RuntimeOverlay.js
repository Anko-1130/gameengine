export class RuntimeOverlay {
  constructor(options = {}) {
    this.title = options.title ?? "AETHER RUNTIME";
    this.metrics = { fps: 0, drawCalls: 0, triangles: 0, renderScale: 1 };
    this.root = null;
    this.running = false;
    this.raf = 0;
    this.onMetrics = event => {
      if (event.detail && typeof event.detail === "object") {
        Object.assign(this.metrics, event.detail);
        this.render();
      }
    };
  }

  mount(container = document.body) {
    if (this.root) return this;
    this.root = document.createElement("aside");
    this.root.setAttribute("aria-label", "Runtime profiler");
    Object.assign(this.root.style, {
      position: "fixed", top: "10px", right: "10px", zIndex: "9999",
      pointerEvents: "none", padding: "8px 10px", borderRadius: "7px",
      color: "#e8f0f8", background: "rgba(8,13,20,.78)",
      border: "1px solid rgba(160,185,210,.26)",
      boxShadow: "0 4px 18px rgba(0,0,0,.22)",
      font: "10px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace",
      letterSpacing: ".02em", whiteSpace: "pre"
    });
    container.append(this.root);
    if (typeof window !== "undefined") window.addEventListener("aether:metrics", this.onMetrics);
    this.running = true;
    this.#tick();
    this.render();
    return this;
  }

  render() {
    if (!this.root) return;
    const memory = typeof performance !== "undefined" && performance.memory
      ? formatBytes(performance.memory.usedJSHeapSize)
      : "n/a";
    this.root.textContent =
      this.title + "\n" +
      "FPS          " + Math.round(this.metrics.fps ?? 0).toString().padStart(3, " ") + "\n" +
      "DRAW CALLS   " + Math.round(this.metrics.drawCalls ?? 0) + "\n" +
      "TRIANGLES    " + Math.round(this.metrics.triangles ?? 0).toLocaleString() + "\n" +
      "RENDER SCALE " + Math.round((this.metrics.renderScale ?? 1) * 100) + "%\n" +
      "JS HEAP      " + memory;
  }

  dispose() {
    this.running = false;
    if (this.raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.raf);
    if (typeof window !== "undefined") window.removeEventListener("aether:metrics", this.onMetrics);
    this.root?.remove();
    this.root = null;
  }

  #tick() {
    if (!this.running || typeof requestAnimationFrame !== "function") return;
    this.render();
    this.raf = requestAnimationFrame(() => this.#tick());
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "n/a";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MiB";
}
