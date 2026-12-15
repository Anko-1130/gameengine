import * as THREE from 'three';
import { Scene } from '../core/Scene';
import { Transform } from '../components/Transform';
import { MeshComponent, Object3DComponent } from '../components/RenderComponents';

type SerializedObject = Record<string, unknown>;
interface EntityDocument {
  id: number;
  name: string;
  active: boolean;
  parentId?: number | null;
  transform?: {
    position: [number, number, number];
    rotation: [number, number, number];
    scale: [number, number, number];
  };
  visual?: SerializedObject;
}

export interface SceneDocument {
  version: 2;
  name: string;
  entities: EntityDocument[];
}

interface LegacySceneDocument {
  version: 1;
  name: string;
  entities: Array<{
    id: number;
    name: string;
    active: boolean;
    transform?: EntityDocument['transform'];
  }>;
}

export class SceneSerializer {
  static serialize(scene: Scene): SceneDocument {
    return {
      version: 2,
      name: scene.name,
      entities: [...scene.entities.values()].map(entity => {
        const transform = entity.get(Transform);
        const external = entity.get(Object3DComponent);
        const mesh = entity.get(MeshComponent);
        let visual: THREE.Object3D | undefined = external?.object.clone(true);
        if (!visual && mesh) visual = mesh.createObject();
        return {
          id: entity.id,
          name: entity.name,
          active: entity.active,
          parentId: entity.parentId,
          transform: transform ? {
            position: transform.position.toArray() as [number, number, number],
            rotation: [transform.rotation.x, transform.rotation.y, transform.rotation.z],
            scale: transform.scale.toArray() as [number, number, number],
          } : undefined,
          visual: visual ? visual.toJSON() as unknown as SerializedObject : undefined,
        };
      }),
    };
  }

  static stringify(scene: Scene): string {
    return JSON.stringify(this.serialize(scene), null, 2);
  }

  static deserialize(source: string | SceneDocument | LegacySceneDocument): Scene {
    const document = typeof source === 'string' ? JSON.parse(source) as SceneDocument | LegacySceneDocument : source;
    if (document.version !== 1 && document.version !== 2) throw new Error('Unsupported scene document version.');
    if (!Array.isArray(document.entities)) throw new Error('Invalid scene document: entities must be an array.');

    const scene = new Scene(document.name || 'Imported Scene');
    const loader = new THREE.ObjectLoader();
    const idMap = new Map<number, number>();
    for (const record of document.entities) {
      const entity = scene.createEntity(record.name || 'Entity');
      idMap.set(record.id, entity.id);
      entity.active = record.active !== false;
      if (record.transform) {
        const transform = entity.add(new Transform());
        transform.position.fromArray(record.transform.position);
        transform.rotation.set(...record.transform.rotation);
        transform.scale.fromArray(record.transform.scale);
      }
      if ('visual' in record && record.visual) {
        const object = loader.parse(record.visual as never);
        entity.add(new Object3DComponent(object, true));
      }
    }
    if (document.version === 2) {
      for (const record of document.entities) {
        const childId = idMap.get(record.id);
        const parentId = record.parentId === null || record.parentId === undefined ? null : idMap.get(record.parentId);
        if (childId !== undefined && (parentId === null || parentId !== undefined)) scene.setParent(childId, parentId);
      }
    }
    return scene;
  }
}
