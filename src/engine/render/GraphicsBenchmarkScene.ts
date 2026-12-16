import * as THREE from 'three';
import { VegetationScatter } from '../components/VegetationScatter';
import type { InstancedMeshComponent } from '../components/RenderComponents';

export interface GraphicsBenchmarkSceneOptions {
  foliageCount?: number;
  seed?: number;
}

export interface GraphicsBenchmarkSceneHandle {
  root: THREE.Group;
  foliage: InstancedMeshComponent;
  dispose(): void;
}

/** Deterministic GI, reflection, PBR, foliage and lighting stress scene. */
export function createGraphicsBenchmarkScene(
  scene: THREE.Scene,
  options: GraphicsBenchmarkSceneOptions = {},
): GraphicsBenchmarkSceneHandle {
  const root = new THREE.Group();
  root.name = 'Aether Graphics Benchmark - PBR GI Interior';
  scene.add(root);

  const floorMaterial = new THREE.MeshStandardMaterial({ color: '#858b90', roughness: 0.82, metalness: 0.02 });
  const wallMaterial = new THREE.MeshStandardMaterial({ color: '#b8b9b4', roughness: 0.9, metalness: 0 });
  const accentRed = new THREE.MeshStandardMaterial({ color: '#a83d32', roughness: 0.72, metalness: 0.05 });
  const accentBlue = new THREE.MeshStandardMaterial({ color: '#315f9b', roughness: 0.68, metalness: 0.04 });
  const brushedMetal = new THREE.MeshStandardMaterial({ color: '#aab3bd', roughness: 0.24, metalness: 0.92 });
  const emissiveMaterial = new THREE.MeshStandardMaterial({
    color: '#fff0ca', emissive: '#ff9d43', emissiveIntensity: 3.5, roughness: 0.32, metalness: 0.08,
  });

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(30, 24), floorMaterial);
  floor.name = 'Benchmark Floor';
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  root.add(floor);

  const backWall = new THREE.Mesh(new THREE.BoxGeometry(30, 7, 0.35), wallMaterial);
  backWall.name = 'Benchmark Back Wall';
  backWall.position.set(0, 3.5, -12);
  backWall.receiveShadow = true;
  root.add(backWall);

  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.35, 7, 24), wallMaterial);
    wall.name = side < 0 ? 'Benchmark Left Wall' : 'Benchmark Right Wall';
    wall.position.set(side * 15, 3.5, 0);
    wall.receiveShadow = true;
    root.add(wall);
  }

  const redPanel = new THREE.Mesh(new THREE.BoxGeometry(4.2, 3.2, 0.18), accentRed);
  redPanel.position.set(-7.2, 2.2, -11.72);
  redPanel.name = 'Red Color-Bleed Panel';
  root.add(redPanel);
  const bluePanel = new THREE.Mesh(new THREE.BoxGeometry(4.2, 3.2, 0.18), accentBlue);
  bluePanel.position.set(7.2, 2.2, -11.72);
  bluePanel.name = 'Blue Color-Bleed Panel';
  root.add(bluePanel);

  for (let index = 0; index < 9; index++) {
    const roughness = 0.06 + index * 0.115;
    const metalness = index % 3 === 0 ? 0.92 : index % 3 === 1 ? 0.48 : 0.04;
    const material = new THREE.MeshStandardMaterial({
      color: index % 2 === 0 ? '#c2c8d0' : '#c4a77e', roughness, metalness,
    });
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.68, 48, 32), material);
    sphere.name = `PBR Roughness ${roughness.toFixed(2)} Metalness ${metalness.toFixed(2)}`;
    sphere.position.set(-10 + index * 2.5, 1.05, -5.1);
    sphere.castShadow = true;
    sphere.receiveShadow = true;
    root.add(sphere);
  }

  for (let index = 0; index < 5; index++) {
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(8.8, 5.6, 0.12),
      index % 2 === 0 ? brushedMetal : wallMaterial,
    );
    frame.name = `Reflection Corridor Frame ${index}`;
    frame.position.set(0, 2.8, -1.8 - index * 1.75);
    frame.castShadow = true;
    frame.receiveShadow = true;
    root.add(frame);
  }

  const emissiveBar = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.2, 17), emissiveMaterial);
  emissiveBar.name = 'Emissive Corridor Strip';
  emissiveBar.position.set(0, 5.75, -4.8);
  root.add(emissiveBar);

  const pointLight = new THREE.PointLight(0xffb36b, 115, 18, 2);
  pointLight.position.set(-4.5, 3.1, -2.8);
  pointLight.castShadow = true;
  root.add(pointLight);

  const spotLight = new THREE.SpotLight(0x9dbdff, 220, 24, Math.PI / 5, 0.35, 2);
  spotLight.position.set(5.5, 5.8, -1.2);
  spotLight.target.position.set(2, 0, -8);
  spotLight.castShadow = true;
  root.add(spotLight, spotLight.target);

  const keyLight = new THREE.DirectionalLight(0xffe4c5, 2.2);
  keyLight.position.set(-6, 9, 7);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  root.add(keyLight);

  const thicknessData = new Uint8Array([
    48, 72, 88, 52,
    70, 145, 162, 76,
    55, 154, 178, 64,
    42, 68, 90, 48,
  ]);
  const thicknessMap = new THREE.DataTexture(thicknessData, 4, 4, THREE.RedFormat, THREE.UnsignedByteType);
  thicknessMap.name = 'Benchmark Leaf Thickness Map';
  thicknessMap.minFilter = THREE.LinearFilter;
  thicknessMap.magFilter = THREE.LinearFilter;
  thicknessMap.wrapS = THREE.RepeatWrapping;
  thicknessMap.wrapT = THREE.RepeatWrapping;
  thicknessMap.colorSpace = THREE.NoColorSpace;
  thicknessMap.needsUpdate = true;

  const leafGeometry = new THREE.PlaneGeometry(0.65, 1.25, 2, 4);
  const leafMaterial = new THREE.MeshStandardMaterial({
    color: '#6c9b54', roughness: 0.78, metalness: 0, side: THREE.DoubleSide,
  });
  const foliage = VegetationScatter.create(leafGeometry, leafMaterial, {
    count: options.foliageCount ?? 360,
    areaX: 12,
    areaZ: 8,
    seed: options.seed ?? 0x51a7,
    minScale: 0.65,
    maxScale: 1.25,
    minScaleY: 0.85,
    maxScaleY: 1.45,
    heightAt: () => 0.03,
    colorJitter: 0.1,
    wind: { amplitude: 0.08, frequency: 0.07, speed: 0.8, gustStrength: 0.16 },
    foliage: {
      transmissionStrength: 0.72,
      transmissionColor: '#b4df84',
      thickness: 0.72,
      thicknessMap,
      absorptionColor: '#557d35',
      scatteringPower: 1.9,
      transmissionWrap: 0.28,
    },
  });
  foliage.mesh.name = 'Benchmark SSS Foliage';
  foliage.mesh.position.set(0, 0, -1);
  foliage.mesh.castShadow = true;
  foliage.mesh.receiveShadow = true;
  root.add(foliage.mesh);

  const dispose = (): void => {
    root.removeFromParent();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    root.traverse(object => {
      if (!(object as THREE.Mesh).isMesh || object === foliage.mesh) return;
      const mesh = object as THREE.Mesh;
      geometries.add(mesh.geometry);
      for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material])) materials.add(material);
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    foliage.dispose();
    leafGeometry.dispose();
    leafMaterial.dispose();
    thicknessMap.dispose();
    root.clear();
  };

  return { root, foliage, dispose };
}
