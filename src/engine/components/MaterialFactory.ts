import * as THREE from 'three';

export interface SemiRealMaterialOptions {
  roughness?: number;
  metalness?: number;
  clearcoat?: number;
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  transparent?: boolean;
  opacity?: number;
}

export class MaterialFactory {
  static semiReal(color: THREE.ColorRepresentation, options: SemiRealMaterialOptions = {}): THREE.MeshPhysicalMaterial {
    return new THREE.MeshPhysicalMaterial({
      color,
      roughness: options.roughness ?? 0.5,
      metalness: options.metalness ?? 0.04,
      clearcoat: options.clearcoat ?? 0.14,
      clearcoatRoughness: 0.38,
      emissive: options.emissive ?? 0x000000,
      emissiveIntensity: options.emissiveIntensity ?? 0,
      transparent: options.transparent ?? false,
      opacity: options.opacity ?? 1,
    });
  }

  static stylized(color: THREE.ColorRepresentation): THREE.MeshToonMaterial {
    return new THREE.MeshToonMaterial({ color, gradientMap: null });
  }

  static ground(color: THREE.ColorRepresentation = '#777b80'): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.92, metalness: 0.01 });
  }
}
