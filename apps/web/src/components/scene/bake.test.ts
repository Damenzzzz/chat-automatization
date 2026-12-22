import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial } from "three";
import { describe, expect, it } from "vitest";

import { bake } from "./bake";

function scene() {
  const root = new Group();
  const wood = new MeshBasicMaterial();
  const felt = new MeshBasicMaterial();
  const cube = new BoxGeometry(1, 1, 1);
  const put = (parent: Group, material: MeshBasicMaterial, x: number) => {
    const mesh = new Mesh(cube, material);
    mesh.position.x = x;
    parent.add(mesh);
    return mesh;
  };
  const nested = new Group();
  nested.position.y = 5;
  root.add(nested);
  put(root, wood, 0);
  put(root, wood, 3);
  put(nested, wood, 0);
  put(root, felt, 1);
  const cloud = put(root, wood, 20);
  return { root, wood, cloud };
}

const meshes = (root: Group) => {
  const found: Mesh[] = [];
  root.traverse((child) => {
    if (child instanceof Mesh) found.push(child);
  });
  return found;
};

describe("bake", () => {
  it("склеивает детали одного материала и не трогает подвижные", () => {
    const { root, wood, cloud } = scene();
    bake(root, [cloud]);
    expect(meshes(root)).toHaveLength(3);
    expect(meshes(root)).toContain(cloud);
    expect(meshes(root).filter((mesh) => mesh.material === wood)).toHaveLength(2);
  });

  it("оставляет детали на своих местах, даже если группа уже сдвинута", () => {
    const { root, cloud } = scene();
    root.position.set(2, 0, 0);
    const before = new Box3().setFromObject(root);
    bake(root, [cloud]);
    const after = new Box3().setFromObject(root);
    expect(after.min.distanceTo(before.min)).toBeLessThan(1e-6);
    expect(after.max.distanceTo(before.max)).toBeLessThan(1e-6);
  });
});
