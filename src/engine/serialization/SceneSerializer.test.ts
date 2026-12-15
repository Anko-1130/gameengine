import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Scene } from '../core/Scene';
import { Transform } from '../components/Transform';
import { Object3DComponent, MeshComponent } from '../components/RenderComponents';
import { SceneSerializer } from './SceneSerializer';

describe('SceneSerializer', () => {
  it('serializes and restores entity transforms and renderable geometry', () => {
    const scene = new Scene('Test');
    const entity = scene.createEntity('Player');
    const transform = entity.add(new Transform());
    transform.position.set(1, 2, 3);
    entity.add(new MeshComponent(
      new THREE.BoxGeometry(1, 2, 3),
      new THREE.MeshPhysicalMaterial({ color: '#aabbcc', roughness: 0.4 }),
    ));

    const restored = SceneSerializer.deserialize(SceneSerializer.stringify(scene));
    const record = [...restored.entities.values()][0];
    expect(restored.name).toBe('Test');
    expect(record.name).toBe('Player');
    expect(record.get(Transform)?.position.toArray()).toEqual([1, 2, 3]);
    const visual = record.get(Object3DComponent)?.object;
    expect(visual).toBeDefined();
    expect((visual as THREE.Mesh).isMesh).toBe(true);
  });

  it('continues to read version 1 scene files', () => {
    const legacy = { version: 1 as const, name: 'Legacy', entities: [{ id: 1, name: 'Old Entity', active: true }] };
    expect(SceneSerializer.deserialize(legacy).findByName('Old Entity')).toHaveLength(1);
  });
});
