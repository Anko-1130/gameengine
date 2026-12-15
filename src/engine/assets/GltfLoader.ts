import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export type LoadedModel = Pick<GLTF, 'scene' | 'scenes' | 'animations' | 'cameras' | 'asset'>;

export class ModelLoader {
  private readonly loader = new GLTFLoader();
  private readonly draco = new DRACOLoader();

  constructor(dracoDecoderPath?: string) {
    this.loader.setMeshoptDecoder(MeshoptDecoder);
    if (dracoDecoderPath) {
      this.draco.setDecoderPath(dracoDecoderPath);
      this.loader.setDRACOLoader(this.draco);
    }
  }

  load(url: string): Promise<LoadedModel> {
    return this.loader.loadAsync(url);
  }

  loadFromArrayBuffer(data: ArrayBuffer, resourcePath = ''): Promise<LoadedModel> {
    return this.loader.parseAsync(data, resourcePath);
  }

  dispose(): void {
    this.draco.dispose();
  }
}
