import * as THREE from 'three';

export class AnimatorComponent {
  readonly mixer: THREE.AnimationMixer;
  readonly actions = new Map<string, THREE.AnimationAction>();

  constructor(readonly root: THREE.Object3D, clips: THREE.AnimationClip[]) {
    this.mixer = new THREE.AnimationMixer(root);
    for (const clip of clips) {
      this.actions.set(clip.name || `Animation_${this.actions.size}`, this.mixer.clipAction(clip));
    }
  }

  play(name: string, fadeSeconds = 0.18, loop = true): boolean {
    const action = this.actions.get(name);
    if (!action) return false;
    for (const current of this.actions.values()) {
      if (current !== action && current.isRunning()) current.fadeOut(fadeSeconds);
    }
    action.reset();
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    action.fadeIn(fadeSeconds).play();
    return true;
  }

  update(deltaSeconds: number): void {
    this.mixer.update(deltaSeconds);
  }

  stopAll(fadeSeconds = 0.12): void {
    for (const action of this.actions.values()) action.fadeOut(fadeSeconds);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.actions.clear();
  }
}
