import {
  BoxGeometry,
  CatmullRomCurve3,
  CircleGeometry,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  PointLight,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import { bake } from "./bake";
import { COLORS, ornamentBand, rug, type Felt } from "./felt";

const TAU = Math.PI * 2;
const RADIUS = 2.4;
const WALL = 2.05;
const DOOR = 0.66;
export const COUNTER = { y: 0.86, z: 2.62, width: 2.5 };

export type Yurt = { group: Group; setLamp: (power: number) => void };

export function buildYurt(felt: Felt): Yurt {
  const group = new Group();
  const cream = felt.felt(COLORS.felt);
  const wood = felt.hard(COLORS.wood, 0.7);
  const woodDark = felt.hard(COLORS.woodDark, 0.75);

  function add(geometry: BufferGeometry, material: Material, place?: (mesh: Mesh) => void): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    place?.(mesh);
    group.add(mesh);
    return mesh;
  }

  function lathe(points: [number, number][], from: number, length: number, segments = 72) {
    return new LatheGeometry(
      points.map(([x, y]) => new Vector2(x, y)),
      segments,
      from,
      length,
    );
  }

  const open = DOOR;
  const around = TAU - DOOR * 2;

  add(
    lathe(
      [
        [RADIUS - 0.16, 0],
        [RADIUS, 0],
        [RADIUS + 0.05, WALL * 0.5],
        [RADIUS, WALL],
        [RADIUS - 0.16, WALL],
        [RADIUS - 0.16, 0],
      ],
      open,
      around,
    ),
    cream,
  );

  const band = felt.own(ornamentBand("#00afca", "#f7f8f4", "#ffc629"));
  const lower = band.clone();
  lower.repeat.set(4, 1);
  felt.own(lower);
  add(
    lathe(
      [
        [RADIUS + 0.035, 0.12],
        [RADIUS + 0.075, 0.4],
        [RADIUS + 0.085, 0.68],
      ],
      open + 0.02,
      around - 0.04,
    ),
    felt.felt(0xffffff, lower),
  );

  const roof: [number, number][] = [
    [RADIUS + 0.2, WALL - 0.08],
    [RADIUS + 0.12, WALL + 0.12],
    [RADIUS - 0.35, WALL + 0.62],
    [RADIUS - 1.05, WALL + 1.08],
    [0.62, WALL + 1.36],
    [0.58, WALL + 1.3],
    [RADIUS - 1.1, WALL + 0.98],
    [RADIUS - 0.45, WALL + 0.5],
    [RADIUS, WALL],
    [RADIUS + 0.2, WALL - 0.08],
  ];
  add(lathe(roof, 0, TAU, 96), cream);

  const crown = felt.own(ornamentBand("#b5283c", "#f7f8f4", "#ffc629"));
  crown.repeat.set(4, 1);
  add(
    lathe(
      [
        [RADIUS + 0.215, WALL - 0.06],
        [RADIUS + 0.15, WALL + 0.12],
        [RADIUS - 0.03, WALL + 0.34],
      ],
      0,
      TAU,
      96,
    ),
    felt.felt(0xffffff, crown),
  );

  const rope = felt.felt(COLORS.anar);
  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * TAU + TAU / 24;
    const at = (radius: number, y: number) =>
      new Vector3(Math.sin(angle) * radius, y, Math.cos(angle) * radius);
    const path = new CatmullRomCurve3([
      at(RADIUS - 0.02, WALL + 0.36),
      at(RADIUS - 0.34, WALL + 0.65),
      at(RADIUS - 1.04, WALL + 1.11),
      at(0.66, WALL + 1.38),
    ]);
    add(new TubeGeometry(path, 16, 0.028, 6), rope);
  }

  const ring = add(new TorusGeometry(0.62, 0.085, 12, 48), wood, (mesh) => {
    mesh.rotation.x = Math.PI / 2;
    mesh.position.y = WALL + 1.38;
  });
  ring.receiveShadow = false;
  for (let i = 0; i < 6; i += 1) {
    const cross = i < 3 ? 0 : Math.PI / 2;
    const shift = ((i % 3) - 1) * 0.17;
    const half = Math.sqrt(0.62 * 0.62 - shift * shift);
    const arc = new CatmullRomCurve3(
      [-1, -0.5, 0, 0.5, 1].map((t) => {
        const along = t * half;
        const lift = WALL + 1.38 + (1 - t * t) * 0.27;
        return cross ? new Vector3(shift, lift, along) : new Vector3(along, lift, shift);
      }),
    );
    add(new TubeGeometry(arc, 14, 0.028, 6), wood);
  }

  for (const side of [-1, 1]) {
    const angle = side * open;
    add(
      new RoundedBoxGeometry(0.17, WALL + 0.04, 0.26, 3, 0.04),
      felt.hard(COLORS.anar, 0.6),
      (mesh) => {
        mesh.position.set(
          Math.sin(angle) * (RADIUS - 0.03),
          (WALL + 0.04) / 2,
          Math.cos(angle) * (RADIUS - 0.03),
        );
        mesh.rotation.y = angle;
      },
    );
  }

  const stripes = 9;
  const spread = open + 0.13;
  for (let i = 0; i < stripes; i += 1) {
    const from = -spread + (i / stripes) * spread * 2;
    const step = (spread * 2) / stripes;
    const paint = felt.felt(i % 2 ? COLORS.felt : COLORS.kok);
    add(
      lathe(
        [
          [RADIUS + 0.12, WALL + 0.02],
          [RADIUS + 0.5, WALL - 0.05],
          [RADIUS + 0.8, WALL - 0.17],
          [RADIUS + 0.78, WALL - 0.21],
          [RADIUS + 0.49, WALL - 0.1],
          [RADIUS + 0.12, WALL - 0.03],
        ],
        from,
        step,
        6,
      ),
      paint,
    );
    const middle = from + step / 2;
    const edge = RADIUS + 0.79;
    add(
      new CylinderGeometry(
        (edge * step) / 2,
        (edge * step) / 2,
        0.035,
        20,
        1,
        false,
        -Math.PI / 2,
        Math.PI,
      ),
      paint,
      (mesh) => {
        mesh.position.set(Math.sin(middle) * edge, WALL - 0.18, Math.cos(middle) * edge);
        mesh.rotation.order = "YXZ";
        mesh.rotation.set(Math.PI / 2, middle, 0);
      },
    );
  }

  add(new CircleGeometry(RADIUS - 0.18, 64), felt.felt(0xffffff, felt.own(rug())), (mesh) => {
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.03;
    mesh.castShadow = false;
  });

  add(new RoundedBoxGeometry(COUNTER.width, 0.1, 0.72, 4, 0.05), wood, (mesh) => {
    mesh.position.set(0, COUNTER.y - 0.05, COUNTER.z);
  });
  const front = band.clone();
  front.repeat.set(1.1, 1);
  felt.own(front);
  add(
    new RoundedBoxGeometry(COUNTER.width - 0.16, COUNTER.y - 0.12, 0.56, 4, 0.06),
    cream,
    (mesh) => {
      mesh.position.set(0, (COUNTER.y - 0.1) / 2, COUNTER.z);
    },
  );
  add(new BoxGeometry(COUNTER.width - 0.2, 0.44, 0.02), felt.felt(0xffffff, front), (mesh) => {
    mesh.position.set(0, 0.41, COUNTER.z + 0.29);
  });

  for (const y of [0.78, 1.2, 1.62]) {
    add(
      lathe(
        [
          [RADIUS - 0.62, y],
          [RADIUS - 0.18, y],
          [RADIUS - 0.18, y + 0.05],
          [RADIUS - 0.62, y + 0.05],
          [RADIUS - 0.62, y],
        ],
        Math.PI - 0.95,
        1.9,
        40,
      ),
      woodDark,
    );
  }

  const lamp = new PointLight(0xffb45c, 0, 11, 1.6);
  lamp.position.set(0, WALL + 0.3, 0.7);
  const face = new PointLight(0xffc88a, 0, 5, 1.5);
  face.position.set(0.5, WALL - 0.35, 3);
  group.add(lamp, face);
  const glow = new MeshStandardMaterial({ color: COLORS.sun, emissive: 0xffb03a });
  add(new CylinderGeometry(0.1, 0.16, 0.16, 16), glow, (mesh) => {
    mesh.position.set(0, WALL + 0.3, 0.9);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
  });

  bake(group);

  return {
    group,
    setLamp(power) {
      lamp.intensity = power * 24;
      face.intensity = power * 3.4;
      glow.emissiveIntensity = power * 2.4;
    },
  };
}
