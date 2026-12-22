import {
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  type BufferGeometry,
  type Material,
} from "three";

import { COLORS, ornamentBand, type Felt } from "./felt";

function piece(group: Group, geometry: BufferGeometry, material: Material, x = 0, y = 0, z = 0) {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function coat(height: number, width: number) {
  return new LatheGeometry(
    [
      [0, 0],
      [width, 0],
      [width * 1.02, height * 0.08],
      [width * 0.86, height * 0.5],
      [width * 0.55, height * 0.88],
      [width * 0.3, height],
      [0, height],
    ].map(([x, y]) => new Vector2(x, y)),
    28,
  );
}

export type Seller = { group: Group; head: Group; arm: Group };

/** Сатушы: продавец-бот в тақия. */
export function buildSeller(felt: Felt): Seller {
  const group = new Group();
  piece(group, coat(0.95, 0.44), felt.felt(COLORS.kok));
  piece(
    group,
    new CapsuleGeometry(0.035, 0.5, 4, 8),
    felt.felt(COLORS.sun),
    0,
    0.42,
    0.33,
  ).rotation.x = -0.28;
  const head = new Group();
  head.position.y = 1.12;
  group.add(head);
  piece(head, new SphereGeometry(0.29, 28, 20), felt.felt(COLORS.skin));
  const eye = felt.hard(COLORS.ink, 0.25);
  piece(head, new SphereGeometry(0.034, 12, 10), eye, -0.1, 0.02, 0.27);
  piece(head, new SphereGeometry(0.034, 12, 10), eye, 0.1, 0.02, 0.27);
  const smile = piece(head, new TorusGeometry(0.075, 0.013, 6, 16, Math.PI), eye, 0, -0.07, 0.268);
  smile.rotation.z = Math.PI;
  const cheek = felt.felt(0xf29b8a);
  piece(head, new SphereGeometry(0.04, 10, 8), cheek, -0.17, -0.06, 0.215);
  piece(head, new SphereGeometry(0.04, 10, 8), cheek, 0.17, -0.06, 0.215);
  const band = felt.own(ornamentBand("#14213d", "#ffc629", "#ffc629"));
  band.repeat.set(2, 1);
  const cap = new CylinderGeometry(0.235, 0.265, 0.17, 30, 1, true);
  piece(head, cap, felt.felt(0xffffff, band), 0, 0.235, 0);
  piece(
    head,
    new SphereGeometry(0.236, 26, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    felt.felt(COLORS.ink),
    0,
    0.315,
    0,
  ).scale.y = 0.28;

  const arm = new Group();
  arm.position.set(0.3, 0.74, 0.06);
  group.add(arm);
  piece(arm, new CapsuleGeometry(0.075, 0.3, 4, 10), felt.felt(COLORS.kok), 0.02, -0.17, 0);
  piece(arm, new SphereGeometry(0.085, 14, 10), felt.felt(COLORS.skin), 0.02, -0.38, 0);
  const other = new Group();
  other.position.set(-0.3, 0.74, 0.06);
  other.rotation.z = -0.25;
  group.add(other);
  piece(other, new CapsuleGeometry(0.075, 0.3, 4, 10), felt.felt(COLORS.kok), -0.02, -0.17, 0);
  piece(other, new SphereGeometry(0.085, 14, 10), felt.felt(COLORS.skin), -0.02, -0.38, 0);
  return { group, head, arm };
}

const bodyGeometry = coat(0.92, 0.36);
const headGeometry = new SphereGeometry(0.235, 22, 16);
const hatGeometry = new SphereGeometry(0.248, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2.1);
const scarfGeometry = new TorusGeometry(0.15, 0.05, 8, 20);
const parcelGeometry = new CylinderGeometry(0.15, 0.15, 0.22, 4);

export type Person = {
  group: Group;
  coat: MeshStandardMaterial;
  parcel: Mesh;
  dispose: () => void;
};

export function buildPerson(color: number, hatColor: number, felt: Felt): Person {
  const group = new Group();
  const own = felt.felt(COLORS.felt).clone();
  own.color.setHex(color);
  piece(group, bodyGeometry, own);
  piece(group, headGeometry, felt.felt(COLORS.skin), 0, 1.06, 0);
  piece(group, hatGeometry, felt.felt(hatColor), 0, 1.09, 0).rotation.x = -0.22;
  piece(group, scarfGeometry, felt.felt(hatColor), 0, 0.87, 0).rotation.x = Math.PI / 2;
  const eye = felt.hard(COLORS.ink, 0.25);
  const eyes = new SphereGeometry(0.026, 8, 6);
  piece(group, eyes, eye, -0.08, 1.05, 0.218);
  piece(group, eyes, eye, 0.08, 1.05, 0.218);
  const parcel = piece(group, parcelGeometry, felt.felt(COLORS.sun), 0, 0.5, 0.38);
  parcel.rotation.y = Math.PI / 4;
  parcel.visible = false;
  return {
    group,
    coat: own,
    parcel,
    dispose() {
      own.dispose();
      eyes.dispose();
    },
  };
}
