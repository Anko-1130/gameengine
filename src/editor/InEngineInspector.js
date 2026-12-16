import * as THREE from "three";

export class InEngineInspector {
  constructor(options = {}) {
    this.scene = options.scene ?? null;
    this.renderer = options.renderer ?? null;
    this.container = options.container ?? null;
    this.selected = null;
    this.panel = null;
    this.tree = null;
    this.inspector = null;
    this.onSelection = options.onSelection ?? (() => {});
    this.objectLoader = new THREE.ObjectLoader();
    this.disposed = false;
    if (this.container && this.scene) this.mount(this.container, this.scene);
  }

  mount(container, scene = this.scene) {
    if (this.disposed) throw new Error("Inspector has been disposed");
    if (!container || !scene) throw new TypeError("A container and scene are required");
    this.container = container;
    this.scene = scene;
    this.panel = element("section", "aether-inspector");
    Object.assign(this.panel.style, {
      position: "absolute", inset: "12px 12px 12px auto", width: "284px", maxWidth: "min(84vw, 360px)",
      zIndex: "20", overflow: "auto", color: "#e6edf3", background: "rgba(13,18,25,.94)",
      border: "1px solid #344254", borderRadius: "10px", padding: "12px",
      font: "12px/1.45 system-ui,sans-serif", boxShadow: "0 12px 40px rgba(0,0,0,.3)"
    });
    const heading = element("div", "Inspector");
    Object.assign(heading.style, { fontSize: "14px", fontWeight: "700", marginBottom: "8px" });
    this.panel.append(heading);

    const toolbar = element("div");
    Object.assign(toolbar.style, { display: "flex", gap: "6px", marginBottom: "10px" });
    const refresh = makeButton("Refresh", () => this.refresh());
    const exportButton = makeButton("Export JSON", () => this.exportScene());
    const importButton = makeButton("Import JSON", () => this.#chooseImport());
    toolbar.append(refresh, exportButton, importButton);
    this.panel.append(toolbar);

    const layout = element("div");
    Object.assign(layout.style, { display: "grid", gridTemplateColumns: "1fr", gap: "12px" });
    this.tree = element("div");
    this.inspector = element("div");
    layout.append(this.tree, this.inspector);
    this.panel.append(layout);
    const computed = getComputedStyle(container);
    if (computed.position === "static") container.style.position = "relative";
    container.append(this.panel);
    this.refresh();
    return this;
  }

  refresh() {
    if (!this.scene || !this.tree || !this.inspector) return;
    this.tree.replaceChildren();
    const title = element("div", "Hierarchy");
    Object.assign(title.style, { color: "#91a6bd", fontWeight: "700", margin: "4px 0" });
    this.tree.append(title);
    for (const child of this.scene.children) this.#appendTreeNode(child, 0);
    this.#renderInspector();
  }

  select(object) {
    this.selected = object ?? null;
    if (this.renderer?.transformControls) {
      if (object) this.renderer.transformControls.attach(object);
      else this.renderer.transformControls.detach();
    }
    this.onSelection(this.selected);
    this.#renderInspector();
  }

  exportScene() {
    if (!this.scene?.toJSON) throw new Error("The current scene does not support Three.js serialization");
    const json = JSON.stringify(this.scene.toJSON(), null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = element("a");
    anchor.href = url;
    anchor.download = "aether-scene.json";
    anchor.click();
    URL.revokeObjectURL(url);
    return json;
  }

  importScene(serialized) {
    if (!this.scene) throw new Error("No scene is attached");
    const data = typeof serialized === "string" ? JSON.parse(serialized) : serialized;
    const imported = this.objectLoader.parse(data);
    if (!imported?.isScene) throw new TypeError("The JSON document does not contain a Three.js scene");
    this.scene.clear();
    this.scene.background = imported.background;
    this.scene.environment = imported.environment;
    this.scene.fog = imported.fog;
    while (imported.children.length) this.scene.add(imported.children[0]);
    this.select(null);
    this.refresh();
    return this.scene;
  }

  dispose() {
    if (this.disposed) return;
    this.renderer?.transformControls?.detach();
    this.panel?.remove();
    this.panel = this.tree = this.inspector = null;
    this.selected = null;
    this.disposed = true;
  }

  #appendTreeNode(object, depth) {
    const row = makeButton((object.visible === false ? "◌ " : "● ") + (object.name || object.type || "Object"), () => this.select(object));
    Object.assign(row.style, {
      display: "block", width: "100%", textAlign: "left", margin: "2px 0",
      padding: "5px 6px 5px " + (6 + depth * 12) + "px",
      background: this.selected === object ? "#243b52" : "transparent",
      color: this.selected === object ? "#ffffff" : "#c5d1dd",
      border: "0", borderRadius: "5px", cursor: "pointer"
    });
    this.tree.append(row);
    for (const child of object.children) this.#appendTreeNode(child, depth + 1);
  }

  #renderInspector() {
    if (!this.inspector) return;
    this.inspector.replaceChildren();
    const title = element("div", "Inspector");
    Object.assign(title.style, { color: "#91a6bd", fontWeight: "700", margin: "4px 0 8px" });
    this.inspector.append(title);
    if (!this.selected) {
      this.inspector.append(element("div", "Select an object in the hierarchy."));
      return;
    }
    this.inspector.append(element("div", this.selected.name || this.selected.type));
    for (const [label, vector, keys] of [
      ["Position", this.selected.position, ["x", "y", "z"]],
      ["Rotation", this.selected.rotation, ["x", "y", "z"]],
      ["Scale", this.selected.scale, ["x", "y", "z"]]
    ]) {
      if (!vector) continue;
      const group = element("fieldset");
      Object.assign(group.style, { border: "1px solid #344254", borderRadius: "6px", margin: "8px 0", padding: "7px" });
      const legend = element("legend", label);
      group.append(legend);
      for (const key of keys) {
        const line = element("label");
        Object.assign(line.style, { display: "grid", gridTemplateColumns: "18px 1fr", gap: "6px", alignItems: "center", margin: "3px 0" });
        line.append(element("span", key.toUpperCase()));
        const input = element("input");
        input.type = "number";
        input.step = "0.01";
        input.value = Number(vector[key]).toFixed(3);
        Object.assign(input.style, { boxSizing: "border-box", width: "100%", background: "#101923", color: "#e6edf3", border: "1px solid #344254", borderRadius: "4px", padding: "4px" });
        input.addEventListener("change", () => {
          const value = Number(input.value);
          if (!Number.isFinite(value)) return;
          vector[key] = value;
          this.selected.updateMatrix?.();
          this.selected.updateMatrixWorld?.(true);
        });
        line.append(input);
        group.append(line);
      }
      this.inspector.append(group);
    }
    const visibility = element("label", "Visible ");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = this.selected.visible !== false;
    checkbox.addEventListener("change", () => { this.selected.visible = checkbox.checked; this.refresh(); });
    visibility.append(checkbox);
    this.inspector.append(visibility);
  }

  #chooseImport() {
    const input = element("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (file) this.importScene(await file.text());
    });
    input.click();
  }
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeButton(label, action) {
  const button = element("button", label);
  button.type = "button";
  button.addEventListener("click", action);
  Object.assign(button.style, {
    background: "#1c2a38", color: "#dce7f1", border: "1px solid #3a4c60",
    borderRadius: "5px", padding: "5px 7px", font: "inherit", cursor: "pointer"
  });
  return button;
}
