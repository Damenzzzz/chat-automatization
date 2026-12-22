import { Mesh, type BufferGeometry, type Group, type Material, type Object3D } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

function inside(object: Object3D, stops: Object3D[]): boolean {
  for (let at: Object3D | null = object; at; at = at.parent) if (stops.includes(at)) return true;
  return false;
}

/**
 * Склеивает неподвижные детали группы с одним материалом: сцена рисуется за меньшее число вызовов.
 * `movable` — то, что двигается, прячется или меняется отдельно.
 */
export function bake(root: Group, movable: Object3D[] = []) {
  root.updateMatrixWorld(true);
  const home = root.matrixWorld.clone().invert();
  const piles = new Map<string, Mesh[]>();
  root.traverse((child) => {
    if (!(child instanceof Mesh) || Array.isArray(child.material)) return;
    if (!child.visible || child.children.length || inside(child, movable)) return;
    if (child.matrixWorld.determinant() <= 0) return;
    const geometry = child.geometry as BufferGeometry;
    const key = [
      (child.material as Material).uuid,
      child.castShadow,
      child.receiveShadow,
      child.renderOrder,
      geometry.index !== null,
      Object.keys(geometry.attributes).sort().join(),
    ].join("|");
    piles.set(key, [...(piles.get(key) ?? []), child]);
  });

  const old = new Set<BufferGeometry>();
  for (const pile of piles.values()) {
    if (pile.length < 2) continue;
    const parts = pile.map((mesh) =>
      (mesh.geometry as BufferGeometry)
        .clone()
        .applyMatrix4(home.clone().multiply(mesh.matrixWorld)),
    );
    const geometry = mergeGeometries(parts);
    parts.forEach((part) => part.dispose());
    if (!geometry) continue;
    const [first] = pile;
    const whole = new Mesh(geometry, first.material);
    whole.castShadow = first.castShadow;
    whole.receiveShadow = first.receiveShadow;
    whole.renderOrder = first.renderOrder;
    for (const mesh of pile) {
      old.add(mesh.geometry as BufferGeometry);
      mesh.removeFromParent();
    }
    root.add(whole);
  }

  root.traverse((child) => {
    if (child instanceof Mesh) old.delete(child.geometry as BufferGeometry);
  });
  old.forEach((geometry) => geometry.dispose());
}
