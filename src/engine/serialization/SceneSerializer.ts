import { Scene } from '../core/Scene'; import { Transform } from '../components/Transform';
export interface SceneDocument { version: 1; name: string; entities: Array<{id:number;name:string;active:boolean;transform?:{position:[number,number,number];rotation:[number,number,number];scale:[number,number,number]}}>; }
export class SceneSerializer {
  static serialize(scene: Scene): SceneDocument { return {version:1,name:scene.name,entities:[...scene.entities.values()].map(e=>{const t=e.get(Transform);return {id:e.id,name:e.name,active:e.active,transform:t?{position:t.position.toArray() as [number,number,number],rotation:[t.rotation.x,t.rotation.y,t.rotation.z],scale:t.scale.toArray() as [number,number,number]}:undefined};})}; }
  static stringify(scene: Scene): string { return JSON.stringify(this.serialize(scene),null,2); }
}
