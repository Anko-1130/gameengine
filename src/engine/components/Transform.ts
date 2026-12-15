import { Euler, Quaternion, Vector3 } from 'three';
export class Transform {
  position = new Vector3();
  rotation = new Euler();
  scale = new Vector3(1,1,1);
  get quaternion(): Quaternion { return new Quaternion().setFromEuler(this.rotation); }
}
