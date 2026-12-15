import * as THREE from 'three';

export interface SpatialAudioOptions {
  refDistance?: number;
  maxDistance?: number;
  rolloffFactor?: number;
  loop?: boolean;
  volume?: number;
}

export class Audio3DSystem {
  readonly listener = new THREE.AudioListener();
  private readonly loader = new THREE.AudioLoader();
  private readonly sounds = new Set<THREE.PositionalAudio>();

  attachToCamera(camera: THREE.Camera): void {
    camera.add(this.listener);
  }

  async unlock(): Promise<void> {
    if (this.listener.context.state !== 'running') await this.listener.context.resume();
  }

  load(url: string): Promise<AudioBuffer> {
    return this.loader.loadAsync(url);
  }

  createSpatialSound(parent: THREE.Object3D, buffer: AudioBuffer, options: SpatialAudioOptions = {}): THREE.PositionalAudio {
    const sound = new THREE.PositionalAudio(this.listener);
    sound.setBuffer(buffer);
    sound.setRefDistance(options.refDistance ?? 1);
    sound.setMaxDistance(options.maxDistance ?? 35);
    sound.setRolloffFactor(options.rolloffFactor ?? 1);
    sound.setLoop(options.loop ?? false);
    sound.setVolume(options.volume ?? 1);
    parent.add(sound);
    this.sounds.add(sound);
    return sound;
  }

  dispose(): void {
    for (const sound of this.sounds) {
      if (sound.isPlaying) sound.stop();
      sound.parent?.remove(sound);
    }
    this.sounds.clear();
    this.listener.removeFromParent();
  }
}
