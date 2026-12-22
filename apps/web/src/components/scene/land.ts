import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  ConeGeometry,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Points,
  ShaderMaterial,
  SphereGeometry,
} from "three";

import { bake } from "./bake";
import type { Daylight } from "./daylight";
import { COLORS, type Felt } from "./felt";

export type Land = {
  group: Group;
  apply: (light: Daylight) => void;
  drift: (seconds: number, time: number) => void;
};

function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

function mountain(width: number, height: number, random: () => number): BufferGeometry {
  const geometry = new ConeGeometry(width, height, 9, 5);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i += 1) {
    const y = position.getY(i);
    if (y < height / 2 - 0.1 && y > -height / 2 + 0.1) {
      position.setX(i, position.getX(i) * (0.82 + random() * 0.36));
      position.setZ(i, position.getZ(i) * (0.82 + random() * 0.36));
      position.setY(i, y + (random() - 0.5) * height * 0.09);
    }
  }
  const flat = geometry.toNonIndexed();
  geometry.dispose();
  flat.computeVertexNormals();
  const points = flat.getAttribute("position");
  const colors = new Float32Array(points.count * 3);
  const rock = new Color(0x6f8fb0);
  const snow = new Color(0xffffff);
  for (let i = 0; i < points.count; i += 3) {
    const middle = (points.getY(i) + points.getY(i + 1) + points.getY(i + 2)) / 3;
    const paint = middle > height * 0.12 ? snow : rock;
    for (let k = 0; k < 3; k += 1) paint.toArray(colors, (i + k) * 3);
  }
  flat.setAttribute("color", new BufferAttribute(colors, 3));
  return flat;
}

export function buildLand(felt: Felt): Land {
  const group = new Group();
  const random = noise(7);

  const sky = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { zenith: { value: new Color() }, horizon: { value: new Color() } },
    vertexShader:
      "varying vec3 at; void main(){ at = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader:
      "uniform vec3 zenith; uniform vec3 horizon; varying vec3 at; void main(){ float t = smoothstep(0.0, 0.3, at.y); gl_FragColor = vec4(mix(horizon, zenith, t), 1.0); }",
  });
  const dome = new Mesh(new SphereGeometry(90, 32, 16), sky);
  dome.renderOrder = -2;
  group.add(dome);

  const starPlaces = new Float32Array(260 * 3);
  for (let i = 0; i < 260; i += 1) {
    const angle = -Math.PI / 2 + (random() - 0.5) * 2.6;
    const lift = 0.09 + random() * 0.8;
    const flat = Math.cos(lift);
    starPlaces[i * 3] = Math.cos(angle) * flat * 84;
    starPlaces[i * 3 + 1] = Math.sin(lift) * 84;
    starPlaces[i * 3 + 2] = Math.sin(angle) * flat * 84;
  }
  const starGeometry = new BufferGeometry();
  starGeometry.setAttribute("position", new BufferAttribute(starPlaces, 3));
  const starSizes = new Float32Array(260).map(() => 1 + random() * 2.4);
  starGeometry.setAttribute("size", new BufferAttribute(starSizes, 1));
  const stars = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { power: { value: 0 }, scale: { value: 1.6 } },
    vertexShader:
      "attribute float size; uniform float scale; void main(){ gl_PointSize = size * scale; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader:
      "uniform float power; void main(){ float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(1.0, 0.96, 0.86, power * smoothstep(0.5, 0.1, d)); }",
  });
  const starField = new Points(starGeometry, stars);
  starField.renderOrder = -1;
  group.add(starField);

  const sunMaterial = new MeshBasicMaterial({ color: COLORS.sun, fog: false });
  const sun = new Mesh(new CircleGeometry(4.6, 64), sunMaterial);
  group.add(sun);
  const moonMaterial = new MeshBasicMaterial({ color: 0xf4f1dc, fog: false, transparent: true });
  const moon = new Mesh(new CircleGeometry(2.6, 48), moonMaterial);
  moon.position.set(-15, 15, -72);
  moon.lookAt(0, 2, 12);
  group.add(moon);

  const ground = felt.felt(0xffffff).clone();
  ground.bumpScale = 3;
  const plain = new Mesh(new CircleGeometry(70, 72), ground);
  plain.rotation.x = -Math.PI / 2;
  plain.receiveShadow = true;
  group.add(plain);

  const hill = new MeshStandardMaterial({ roughness: 1 });
  const mounds: [number, number, number, number, number][] = [
    [-21, -26, 16, 2.5, 9],
    [18, -30, 19, 3, 10],
    [-3, -40, 24, 3.2, 9],
    [34, -20, 14, 2.2, 9],
    [-38, -18, 15, 2.4, 9],
  ];
  for (const [x, z, wide, tall, deep] of mounds) {
    const mound = new Mesh(new SphereGeometry(1, 36, 18), hill);
    mound.position.set(x, -0.6, z);
    mound.scale.set(wide, tall, deep);
    group.add(mound);
  }

  const rock = new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true });
  const peaks: [number, number, number, number][] = [
    [-44, -62, 12, 8],
    [-31, -66, 12, 12],
    [-18, -68, 13, 9.5],
    [-6, -66, 11, 13],
    [7, -70, 14, 10.5],
    [20, -66, 12, 14],
    [33, -68, 13, 10],
    [46, -62, 12, 8],
  ];
  for (const [x, z, wide, tall] of peaks) {
    const peak = new Mesh(mountain(wide, tall, random), rock);
    peak.position.set(x, tall / 2 - 1.5, z);
    peak.rotation.y = random() * 3;
    group.add(peak);
  }

  const cloudMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffffff,
    roughness: 1,
    transparent: true,
    opacity: 0.96,
    fog: false,
  });
  const puff = new IcosahedronGeometry(1, 3);
  const clouds: Group[] = [];
  for (const [x, y, z, size] of [
    [-15, 12.5, -34, 1.5],
    [7, 14.5, -42, 1.9],
    [21, 11, -36, 1.4],
    [-29, 15.5, -44, 2],
  ]) {
    const cloud = new Group();
    for (const [dx, dy, scale] of [
      [0, 0, 1.15],
      [-1.3, -0.25, 0.8],
      [1.25, -0.2, 0.9],
      [2.2, -0.42, 0.55],
      [-2.1, -0.45, 0.5],
    ]) {
      const ball = new Mesh(puff, cloudMaterial);
      ball.position.set(dx, dy, 0);
      ball.scale.set(scale, scale * 0.72, scale * 0.7);
      cloud.add(ball);
    }
    cloud.position.set(x, y, z);
    cloud.scale.setScalar(size);
    bake(cloud);
    clouds.push(cloud);
    group.add(cloud);
  }

  const blade = new ConeGeometry(0.035, 0.34, 5);
  const grass = felt.felt(COLORS.zhusan);
  for (let i = 0; i < 46; i += 1) {
    const angle = random() * Math.PI * 2;
    const far = 5.6 + random() * 9;
    const tuft = new Group();
    for (let k = 0; k < 4; k += 1) {
      const leaf = new Mesh(blade, grass);
      leaf.position.set((random() - 0.5) * 0.2, 0.14, (random() - 0.5) * 0.2);
      leaf.rotation.set((random() - 0.5) * 0.7, 0, (random() - 0.5) * 0.7);
      tuft.add(leaf);
    }
    tuft.position.set(Math.sin(angle) * far, 0, Math.cos(angle) * far);
    tuft.scale.setScalar(0.7 + random() * 0.7);
    group.add(tuft);
  }

  bake(group, [dome, sun, moon, ...clouds]);

  return {
    group,
    apply(light) {
      (sky.uniforms.zenith.value as Color).setRGB(...light.zenith, "srgb-linear");
      (sky.uniforms.horizon.value as Color).setRGB(...light.horizon, "srgb-linear");
      stars.uniforms.power.value = light.stars;
      ground.color.setRGB(...light.ground, "srgb");
      hill.color.setRGB(...light.ground, "srgb").multiplyScalar(0.86);
      cloudMaterial.opacity = 0.96 - light.stars * 0.86;
      // Свой свет, иначе снизу облака зеленеют от травы и мешают заголовку.
      cloudMaterial.emissiveIntensity = 0.55 * (1 - light.stars);
      moonMaterial.opacity = light.stars;
      sun.position.set(light.arc * 26 + 4, light.sun * 26 - 4, -74);
      sun.lookAt(0, 2, 12);
      sun.visible = light.sun > -0.2 && light.stars < 0.9;
    },
    drift(seconds, time) {
      clouds.forEach((cloud, i) => {
        cloud.position.x += seconds * (0.16 + i * 0.05);
        if (cloud.position.x > 40) cloud.position.x = -40;
        cloud.position.y += Math.sin(time * 0.4 + i) * 0.0008;
      });
    },
  };
}
