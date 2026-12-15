import * as THREE from 'three';
import { Scene } from '../core/Scene';
import { Transform } from '../components/Transform';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Entity } from '../core/Entity';
export interface RenderProfile { exposure: number; toneMapping: THREE.ToneMapping; shadows: boolean; pixelRatioCap: number; }
export const SEMI_REAL_PROFILE: RenderProfile = { exposure: 1.08, toneMapping: THREE.ACESFilmicToneMapping, shadows: true, pixelRatioCap: 2 };
export class EngineRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly world = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 1, .1, 2000);
  readonly controls: OrbitControls;
  private readonly objects = new Map<number, THREE.Object3D>();
  constructor(private readonly canvas: HTMLCanvasElement, profile = SEMI_REAL_PROFILE) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = profile.toneMapping; this.renderer.toneMappingExposure = profile.exposure;
    this.renderer.shadowMap.enabled = profile.shadows; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.world.background = new THREE.Color('#aeb9c5');
    this.world.fog = new THREE.Fog('#aeb9c5', 24, 110);
    this.camera.position.set(7,6,9); this.camera.lookAt(0,0,0);
    this.controls = new OrbitControls(this.camera, this.canvas); this.controls.enableDamping = true; this.controls.dampingFactor = .08; this.controls.target.set(0,1,0);
    this.world.add(new THREE.HemisphereLight(0xe7efff,0x55483b,2.1));
    const sun = new THREE.DirectionalLight(0xffe2c2,3.2); sun.position.set(8,12,5); sun.castShadow = true; sun.shadow.mapSize.set(2048,2048); this.world.add(sun);
    this.world.add(new THREE.AmbientLight(0xffffff,.18));
    this.resize();
  }
  resize(): void { const w=Math.max(1,this.canvas.clientWidth),h=Math.max(1,this.canvas.clientHeight); this.renderer.setPixelRatio(Math.min(devicePixelRatio||1,SEMI_REAL_PROFILE.pixelRatioCap)); this.renderer.setSize(w,h,false); this.camera.aspect=w/h; this.camera.updateProjectionMatrix(); }
  sync(scene: Scene): void {
    for (const [id,obj] of this.objects) if (!scene.entities.has(id)) { this.world.remove(obj); this.objects.delete(id); }
    for (const entity of scene.entities.values()) this.syncEntity(entity);
  }
  private syncEntity(entity: Entity): void {
    const transform=entity.get(Transform);
    let object=this.objects.get(entity.id);
    if (!object) { object=new THREE.Group(); object.name=entity.name; this.objects.set(entity.id,object); this.world.add(object); }
    object.visible=entity.active;
    if (transform) { object.position.copy(transform.position); object.rotation.copy(transform.rotation); object.scale.copy(transform.scale); }
    const external=entity.components.get('Object3DComponent') as Object3DComponent|undefined;
    if (external && object.children.length===0) object.add(external.object);
    const mesh=entity.components.get('MeshComponent') as MeshComponent|undefined;
    if (mesh && object.children.length===0) { const child=new THREE.Mesh(mesh.geometry,mesh.material); child.castShadow=true; child.receiveShadow=true; object.add(child); }
  }
  pick(clientX: number, clientY: number): string | null {
    const rect=this.canvas.getBoundingClientRect();
    const pointer=new THREE.Vector2(((clientX-rect.left)/rect.width)*2-1,-((clientY-rect.top)/rect.height)*2+1);
    const raycaster=new THREE.Raycaster(); raycaster.setFromCamera(pointer,this.camera);
    const hit=raycaster.intersectObjects([...this.objects.values()],true)[0];
    if(!hit) return null;
    let root: THREE.Object3D=hit.object; while(root.parent && ![...this.objects.values()].includes(root)) root=root.parent;
    return root.name || null;
  }
  render(): void { this.controls.update(); this.renderer.render(this.world,this.camera); }
  dispose(): void { this.controls.dispose(); this.renderer.dispose(); }
}
export class MeshComponent { constructor(public geometry: THREE.BufferGeometry, public material: THREE.Material) {} }
export class Object3DComponent { constructor(public object: THREE.Object3D) {} }
