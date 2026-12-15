import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'; import type { Object3D } from 'three';
export class ModelLoader { private loader = new GLTFLoader(); load(url: string): Promise<Object3D> { return new Promise((resolve,reject)=>this.loader.load(url,gltf=>resolve(gltf.scene),undefined,reject)); } }
