export type AssetKind = 'model'|'texture'|'audio'|'material'|'scene';
export interface AssetRecord { id: string; name: string; kind: AssetKind; source: string; size: number; }
export class AssetRegistry {
  private assets = new Map<string,AssetRecord>();
  add(record: AssetRecord): void { if (this.assets.has(record.id)) throw new Error('Asset id already exists: '+record.id); this.assets.set(record.id,record); }
  get(id: string): AssetRecord|undefined { return this.assets.get(id); }
  remove(id: string): boolean { return this.assets.delete(id); }
  list(kind?: AssetKind): AssetRecord[] { return [...this.assets.values()].filter(a=>!kind||a.kind===kind); }
}
