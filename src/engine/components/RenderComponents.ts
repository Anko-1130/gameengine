import * as THREE from 'three';

export class MeshComponent {
  constructor(
    public geometry: THREE.BufferGeometry,
    public material: THREE.Material | THREE.Material[],
  ) {}

  createObject(): THREE.Mesh {
    return new THREE.Mesh(this.geometry, this.material);
  }
}

export class Object3DComponent {
  constructor(public object: THREE.Object3D) {}
}
