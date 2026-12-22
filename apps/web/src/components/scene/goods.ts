import {
  BoxGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  Mesh,
  SphereGeometry,
  TorusGeometry,
  TorusKnotGeometry,
  type BufferGeometry,
  type Material,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import { bake } from "./bake";
import { COLORS, type Felt } from "./felt";
import type { Display } from "./layout";

type Part = [BufferGeometry, Material, number, number, number, [number, number, number]?];
type Maker = (felt: Felt) => Part[];

function assemble(parts: Part[]): Group {
  const group = new Group();
  for (const [geometry, material, x, y, z, turn] of parts) {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    if (turn) mesh.rotation.set(...turn);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  bake(group);
  return group;
}

function box(w: number, h: number, d: number, r = 0.04) {
  return new RoundedBoxGeometry(w, h, d, 3, r);
}

function bouquet(petal: number, core: number): Maker {
  return (felt) => {
    const parts: Part[] = [
      [
        new ConeGeometry(0.2, 0.42, 18, 1, false),
        felt.felt(COLORS.felt),
        0,
        0.21,
        0,
        [Math.PI, 0, 0],
      ],
      [
        new TorusGeometry(0.1, 0.025, 8, 20),
        felt.felt(COLORS.anar),
        0,
        0.17,
        0,
        [Math.PI / 2, 0, 0],
      ],
    ];
    const spots = [
      [0, 0.56, 0],
      [0.15, 0.49, 0.05],
      [-0.14, 0.5, 0.06],
      [0.05, 0.48, 0.16],
      [-0.06, 0.49, -0.14],
      [0.11, 0.5, -0.11],
      [-0.1, 0.46, 0.16],
    ];
    spots.forEach(([x, y, z], i) => {
      parts.push([
        new IcosahedronGeometry(0.115, 1),
        felt.felt(i % 3 === 1 ? core : petal),
        x,
        y,
        z,
      ]);
    });
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2;
      parts.push([
        new SphereGeometry(0.075, 10, 6),
        felt.felt(COLORS.zhusan),
        Math.cos(a) * 0.2,
        0.41,
        Math.sin(a) * 0.2,
      ]);
    }
    return parts;
  };
}

const pot: Maker = (felt) => [
  [new CylinderGeometry(0.17, 0.12, 0.24, 20), felt.hard(0xc56a45, 0.8), 0, 0.12, 0],
  ...[0, 1, 2, 3, 4].map((i): Part => [
    new CapsuleGeometry(0.035, 0.26, 4, 8),
    felt.felt(COLORS.zhusan),
    Math.cos(i * 1.26) * 0.07,
    0.38,
    Math.sin(i * 1.26) * 0.07,
    [Math.sin(i * 1.26) * 0.4, 0, -Math.cos(i * 1.26) * 0.4],
  ]),
];

const tire: Maker = (felt) => [
  [new TorusGeometry(0.22, 0.1, 14, 28), felt.hard(0x232b3e, 0.85), 0, 0.32, 0],
  [
    new CylinderGeometry(0.15, 0.15, 0.1, 24),
    felt.hard(0xd5dde4, 0.3, 0.5),
    0,
    0.32,
    0,
    [Math.PI / 2, 0, 0],
  ],
  [
    new CylinderGeometry(0.045, 0.045, 0.13, 12),
    felt.hard(COLORS.sun),
    0,
    0.32,
    0,
    [Math.PI / 2, 0, 0],
  ],
];

const oil: Maker = (felt) => [
  [box(0.28, 0.42, 0.18, 0.05), felt.hard(COLORS.sun, 0.4), 0, 0.21, 0],
  [new CylinderGeometry(0.05, 0.06, 0.1, 14), felt.hard(COLORS.ink), -0.07, 0.46, 0],
  [box(0.2, 0.18, 0.01, 0.005), felt.hard(COLORS.anar), 0, 0.2, 0.092],
];

const battery: Maker = (felt) => [
  [box(0.42, 0.3, 0.26), felt.hard(COLORS.ink, 0.5), 0, 0.15, 0],
  [box(0.43, 0.08, 0.27, 0.03), felt.hard(COLORS.kok), 0, 0.29, 0],
  [new CylinderGeometry(0.03, 0.03, 0.06, 10), felt.hard(0xd5dde4, 0.3, 0.6), 0.13, 0.35, 0],
  [new CylinderGeometry(0.03, 0.03, 0.06, 10), felt.hard(COLORS.anar), -0.13, 0.35, 0],
];

function phone(color: number): Maker {
  return (felt) => [
    [box(0.27, 0.5, 0.035, 0.03), felt.hard(color, 0.3), 0, 0.27, 0, [-0.18, 0, 0]],
    [box(0.235, 0.455, 0.01, 0.005), felt.hard(0x9fe6f2, 0.15), 0, 0.272, 0.018, [-0.18, 0, 0]],
    [box(0.24, 0.05, 0.18, 0.02), felt.hard(COLORS.wood, 0.7), 0, 0.025, -0.02],
  ];
}

const headphones: Maker = (felt) => [
  [new TorusGeometry(0.2, 0.032, 10, 28, Math.PI), felt.hard(COLORS.ink), 0, 0.24, 0],
  [
    new CylinderGeometry(0.105, 0.105, 0.08, 20),
    felt.felt(COLORS.anar),
    -0.2,
    0.2,
    0,
    [0, 0, Math.PI / 2],
  ],
  [
    new CylinderGeometry(0.105, 0.105, 0.08, 20),
    felt.felt(COLORS.anar),
    0.2,
    0.2,
    0,
    [0, 0, Math.PI / 2],
  ],
  [box(0.36, 0.09, 0.22, 0.03), felt.felt(COLORS.felt), 0, 0.045, 0],
];

const speaker: Maker = (felt) => [
  [new CylinderGeometry(0.16, 0.16, 0.38, 28), felt.felt(COLORS.kok), 0, 0.19, 0],
  [new TorusGeometry(0.15, 0.018, 8, 28), felt.hard(COLORS.sun), 0, 0.385, 0, [Math.PI / 2, 0, 0]],
];

function folded(top: number, bottom: number): Maker {
  return (felt) => [
    [box(0.44, 0.09, 0.32), felt.felt(bottom), 0, 0.045, 0],
    [box(0.43, 0.09, 0.31), felt.felt(COLORS.felt), 0.01, 0.135, 0, [0, 0.05, 0]],
    [box(0.42, 0.1, 0.3), felt.felt(top), -0.01, 0.23, 0, [0, -0.06, 0]],
    [
      new TorusGeometry(0.07, 0.018, 8, 20),
      felt.felt(COLORS.felt),
      0,
      0.285,
      0.05,
      [Math.PI / 2, 0, 0],
    ],
  ];
}

function hat(color: number): Maker {
  return (felt) => [
    [new CylinderGeometry(0.33, 0.35, 0.035, 28), felt.felt(color), 0, 0.02, 0],
    [new SphereGeometry(0.2, 22, 12, 0, Math.PI * 2, 0, Math.PI / 2), felt.felt(color), 0, 0.03, 0],
    [new TorusGeometry(0.2, 0.022, 8, 28), felt.felt(COLORS.sun), 0, 0.065, 0, [Math.PI / 2, 0, 0]],
  ];
}

const boot: Maker = (felt) => [
  [box(0.17, 0.4, 0.18, 0.06), felt.felt(COLORS.anar), 0, 0.26, -0.06],
  [box(0.17, 0.17, 0.38, 0.07), felt.felt(COLORS.anar), 0, 0.12, 0.04],
  [box(0.18, 0.05, 0.4, 0.02), felt.hard(COLORS.ink), 0, 0.03, 0.04],
];

function bottle(color: number, cap: number): Maker {
  return (felt) => [
    [new CylinderGeometry(0.1, 0.11, 0.3, 22), felt.hard(color, 0.25), 0, 0.15, 0],
    [new CylinderGeometry(0.035, 0.05, 0.08, 14), felt.hard(cap, 0.35, 0.3), 0, 0.34, 0],
    [new SphereGeometry(0.05, 14, 10), felt.hard(cap, 0.35, 0.3), 0, 0.4, 0],
  ];
}

const mirror: Maker = (felt) => [
  [new TorusGeometry(0.2, 0.03, 10, 32), felt.hard(COLORS.sun, 0.35, 0.4), 0, 0.36, 0],
  [
    new CylinderGeometry(0.19, 0.19, 0.015, 32),
    felt.hard(0xcdf3fa, 0.06, 0.2),
    0,
    0.36,
    0,
    [Math.PI / 2, 0, 0],
  ],
  [new CylinderGeometry(0.02, 0.03, 0.16, 10), felt.hard(COLORS.sun, 0.35, 0.4), 0, 0.09, 0],
  [new CylinderGeometry(0.12, 0.14, 0.03, 22), felt.hard(COLORS.sun, 0.35, 0.4), 0, 0.015, 0],
];

const jar: Maker = (felt) => [
  [new CylinderGeometry(0.15, 0.15, 0.13, 26), felt.hard(0xf6c6cf, 0.3), 0, 0.065, 0],
  [new CylinderGeometry(0.155, 0.155, 0.06, 26), felt.hard(COLORS.felt, 0.4), 0, 0.16, 0],
];

const cake: Maker = (felt) => [
  [new CylinderGeometry(0.3, 0.32, 0.03, 30), felt.hard(COLORS.felt, 0.4), 0, 0.015, 0],
  [new CylinderGeometry(0.23, 0.23, 0.16, 30), felt.felt(0xf6c6cf), 0, 0.11, 0],
  [new CylinderGeometry(0.15, 0.15, 0.14, 26), felt.felt(COLORS.felt), 0, 0.26, 0],
  ...[0, 1, 2, 3, 4, 5].map((i): Part => [
    new SphereGeometry(0.036, 10, 8),
    felt.felt(COLORS.anar),
    Math.cos(i * 1.047) * 0.19,
    0.21,
    Math.sin(i * 1.047) * 0.19,
  ]),
  [new SphereGeometry(0.05, 12, 10), felt.felt(COLORS.anar), 0, 0.37, 0],
];

const bread: Maker = (felt) => [
  [new TorusGeometry(0.17, 0.085, 12, 26), felt.felt(0xd99a4e), 0, 0.085, 0, [Math.PI / 2, 0, 0]],
  [new TorusGeometry(0.16, 0.08, 12, 26), felt.felt(0xe3ab62), 0.02, 0.22, 0, [Math.PI / 2, 0, 0]],
];

const apples: Maker = (felt) => [
  [new CylinderGeometry(0.27, 0.2, 0.15, 26, 1), felt.hard(COLORS.wood, 0.8), 0, 0.075, 0],
  ...(
    [
      [0, 0.2, 0.09],
      [0.12, 0.19, -0.03],
      [-0.12, 0.19, -0.02],
      [0, 0.2, -0.13],
      [0.02, 0.32, -0.01],
    ] as const
  ).map(([x, y, z], i): Part => [
    new SphereGeometry(0.105, 16, 12),
    felt.hard(i === 2 ? COLORS.sun : COLORS.anar, 0.4),
    x,
    y,
    z,
  ]),
];

function parcel(color: number, ribbon: number): Maker {
  return (felt) => [
    [box(0.36, 0.3, 0.32), felt.felt(color), 0, 0.15, 0],
    [box(0.07, 0.31, 0.33, 0.01), felt.felt(ribbon), 0, 0.15, 0],
    [new TorusKnotGeometry(0.05, 0.016, 40, 6), felt.felt(ribbon), 0, 0.34, 0],
  ];
}

const books: Maker = (felt) => [
  [box(0.36, 0.08, 0.27, 0.02), felt.felt(COLORS.anar), 0, 0.04, 0],
  [box(0.34, 0.07, 0.25, 0.02), felt.felt(COLORS.kok), 0.02, 0.115, 0, [0, 0.2, 0]],
  [box(0.3, 0.08, 0.23, 0.02), felt.felt(COLORS.sun), -0.01, 0.19, 0, [0, -0.15, 0]],
];

const cup: Maker = (felt) => [
  [new CylinderGeometry(0.13, 0.1, 0.22, 24), felt.hard(COLORS.felt, 0.3), 0, 0.11, 0],
  [new TorusGeometry(0.07, 0.02, 8, 20), felt.hard(COLORS.felt, 0.3), 0.15, 0.12, 0],
  [new CylinderGeometry(0.115, 0.115, 0.01, 24), felt.hard(0x6e3f22, 0.3), 0, 0.215, 0],
];

const drum: Maker = (felt) => [
  [new CylinderGeometry(0.16, 0.16, 0.26, 26), felt.felt(COLORS.kok), 0, 0.13, 0],
  [new BoxGeometry(0.02, 0.02, 0.02), felt.felt(COLORS.kok), 0, 0.1, 0],
  [new CylinderGeometry(0.165, 0.165, 0.04, 26), felt.felt(COLORS.sun), 0, 0.27, 0],
];

const SETS: Record<Display, Maker[]> = {
  flowers: [
    bouquet(0xf29bb4, COLORS.felt),
    pot,
    bouquet(COLORS.anar, 0xf29bb4),
    bouquet(COLORS.felt, COLORS.sun),
    bouquet(COLORS.sun, 0xf28c4b),
  ],
  auto: [tire, oil, battery, tire, oil],
  electronics: [phone(COLORS.ink), headphones, speaker, phone(COLORS.anar), phone(COLORS.felt)],
  clothes: [
    folded(COLORS.kok, COLORS.ink),
    hat(COLORS.anar),
    boot,
    folded(COLORS.sun, COLORS.zhusan),
    hat(COLORS.ink),
  ],
  beauty: [
    bottle(0xf29bb4, COLORS.sun),
    mirror,
    jar,
    bottle(COLORS.kok, COLORS.felt),
    bottle(COLORS.zhusan, COLORS.wood),
  ],
  food: [bread, cake, apples, cup, bread],
  goods: [parcel(COLORS.kok, COLORS.sun), books, parcel(COLORS.anar, COLORS.felt), cup, drum],
};

export function makeGoods(display: Display, count: number, felt: Felt): Group[] {
  const set = SETS[display];
  return Array.from({ length: count }, (_, i) => assemble(set[i % set.length](felt)));
}
