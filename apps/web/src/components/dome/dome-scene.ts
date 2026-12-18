import {
  AdditiveBlending,
  BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Float32BufferAttribute,
  Fog,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  QuadraticBezierCurve3,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  TorusGeometry,
  TubeGeometry,
  Vector3,
  WebGLRenderer,
} from "three";

import { POLES, POLES_PER_SECTOR, SECTORS, type Bead, type Tone } from "./dome-model";

const NIGHT = 0x050b1a;
const GLOW = 0x3de0f5;
const SKY = 0x00b2cf;
const SUN = 0xffc629;
const TONE: Record<Tone, number> = {
  waiting: SUN,
  bot: GLOW,
  human: 0xffffff,
  done: 0x19d3b0,
};

const WALL_RADIUS = 2;
const WALL_HEIGHT = 0.85;
const CROWN_RADIUS = 0.46;
const CROWN_Y = 2.05;
const WALL_SHARE = 0.22;
const CENTER_Y = 1;
const PITCH_MIN = -0.12;
const PITCH_MAX = 1.2;
const TAU = Math.PI * 2;

export type DomeScene = {
  setBeads(beads: Bead[]): void;
  select(id: string | null): void;
  nudge(yaw: number, pitch: number): void;
  dispose(): void;
};

export type DomeOptions = {
  labels: () => (HTMLElement | null)[];
  reducedMotion: boolean;
  onHover: (id: string | null, x: number, y: number) => void;
  onSelect: (id: string | null) => void;
};

type Item = {
  bead: Bead;
  mesh: Mesh<SphereGeometry, MeshBasicMaterial>;
  halo: Sprite;
  height: number;
  grown: number;
  phase: number;
  gone: boolean;
};

function poleAngle(pole: number): number {
  return ((pole + 0.5) / POLES) * TAU;
}

const roof = new QuadraticBezierCurve3(
  new Vector3(WALL_RADIUS, WALL_HEIGHT, 0),
  new Vector3(WALL_RADIUS * 0.86, WALL_HEIGHT + 0.62, 0),
  new Vector3(CROWN_RADIUS, CROWN_Y, 0),
);

function onPole(pole: number, height: number, target: Vector3): Vector3 {
  const angle = poleAngle(pole);
  let radius = WALL_RADIUS;
  let y = (height / WALL_SHARE) * WALL_HEIGHT;
  if (height > WALL_SHARE) {
    const point = roof.getPoint((height - WALL_SHARE) / (1 - WALL_SHARE));
    radius = point.x;
    y = point.y;
  }
  return target.set(Math.sin(angle) * radius, y, Math.cos(angle) * radius);
}

function glowTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(
      size / 2,
      size / 2,
      0,
      size / 2,
      size / 2,
      size / 2,
    );
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.25, "rgba(255,255,255,0.45)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }
  return new CanvasTexture(canvas);
}

function lattice(): BufferGeometry {
  const points: number[] = [];
  const parts = 6;
  const span = (3 / POLES) * TAU;
  for (let index = 0; index < POLES; index += 1) {
    const start = (index / POLES) * TAU;
    for (const direction of [1, -1]) {
      for (let part = 0; part < parts; part += 1) {
        for (const step of [part, part + 1]) {
          const share = step / parts;
          const angle = start + direction * span * share;
          points.push(
            Math.sin(angle) * WALL_RADIUS,
            share * WALL_HEIGHT,
            Math.cos(angle) * WALL_RADIUS,
          );
        }
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
  return geometry;
}

export function createDomeScene(canvas: HTMLCanvasElement, options: DomeOptions): DomeScene {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(NIGHT, 0);

  const scene = new Scene();
  const camera = new PerspectiveCamera(30, 1, 0.1, 40);
  const tilt = new Group();
  const dome = new Group();
  tilt.position.y = CENTER_Y;
  dome.position.y = -CENTER_Y;
  tilt.add(dome);
  scene.add(tilt);

  const disposables: { dispose(): void }[] = [];
  function keep<T extends { dispose(): void }>(resource: T): T {
    disposables.push(resource);
    return resource;
  }

  const frame = keep(new MeshBasicMaterial({ color: GLOW, transparent: true, opacity: 0.55 }));
  const rim = keep(new MeshBasicMaterial({ color: SKY, transparent: true, opacity: 0.9 }));
  const crown = keep(new MeshBasicMaterial({ color: GLOW }));
  const wall = keep(new LineBasicMaterial({ color: GLOW, transparent: true, opacity: 0.2 }));

  dome.add(new LineSegments(keep(lattice()), wall));

  for (const [y, tube] of [
    [0, 0.022],
    [WALL_HEIGHT, 0.016],
  ]) {
    const ring = new Mesh(keep(new TorusGeometry(WALL_RADIUS, tube, 8, 96)), rim);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    dome.add(ring);
  }

  const poleGeometry = keep(new TubeGeometry(roof, 14, 0.008, 5));
  for (let pole = 0; pole < POLES; pole += 1) {
    const mesh = new Mesh(poleGeometry, frame);
    mesh.rotation.y = poleAngle(pole) - Math.PI / 2;
    dome.add(mesh);
  }

  const crownRing = new Mesh(keep(new TorusGeometry(CROWN_RADIUS, 0.034, 10, 64)), crown);
  crownRing.rotation.x = Math.PI / 2;
  crownRing.position.y = CROWN_Y;
  dome.add(crownRing);
  for (const turn of [0, Math.PI / 2]) {
    for (const offset of [-0.13, 0, 0.13]) {
      const reach = Math.sqrt(CROWN_RADIUS ** 2 - offset ** 2);
      const arc = new QuadraticBezierCurve3(
        new Vector3(-reach, CROWN_Y, offset),
        new Vector3(0, CROWN_Y + 0.34, offset),
        new Vector3(reach, CROWN_Y, offset),
      );
      const bar = new Mesh(keep(new TubeGeometry(arc, 12, 0.014, 5)), crown);
      bar.rotation.y = turn;
      dome.add(bar);
    }
  }

  const glow = keep(glowTexture());
  const sunMaterial = keep(
    new SpriteMaterial({
      map: glow,
      color: GLOW,
      transparent: true,
      opacity: 0.25,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  const sun = new Sprite(sunMaterial);
  sun.position.y = CROWN_Y + 0.1;
  sun.scale.setScalar(1.7);
  dome.add(sun);

  const groundMaterial = keep(
    new MeshBasicMaterial({
      map: glow,
      color: SKY,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      fog: false,
    }),
  );
  const ground = new Mesh(keep(new CircleGeometry(WALL_RADIUS * 1.9, 48)), groundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  dome.add(ground);

  const beadGeometry = keep(new SphereGeometry(0.066, 16, 12));
  const items = new Map<string, Item>();
  let selected: string | null = null;
  let hovered: string | null = null;

  function addItem(bead: Bead): Item {
    const material = new MeshBasicMaterial({ color: TONE[bead.tone], fog: false });
    const mesh = new Mesh(beadGeometry, material);
    const halo = new Sprite(
      new SpriteMaterial({
        map: glow,
        color: TONE[bead.tone],
        transparent: true,
        opacity: 0.8,
        blending: AdditiveBlending,
        depthWrite: false,
        fog: false,
      }),
    );
    mesh.add(halo);
    dome.add(mesh);
    const item: Item = {
      bead,
      mesh,
      halo,
      height: options.reducedMotion ? bead.height : 0,
      grown: options.reducedMotion ? 1 : 0,
      phase: Math.random() * TAU,
      gone: false,
    };
    items.set(bead.id, item);
    return item;
  }

  function dropItem(item: Item) {
    dome.remove(item.mesh);
    item.mesh.material.dispose();
    item.halo.material.dispose();
    items.delete(item.bead.id);
  }

  let yaw = 0.5;
  let pitch = 0.3;
  let yawTarget: number | null = null;
  let spin = 0;
  let faced = false;
  let width = 1;
  let height = 1;
  let distance = 9;
  let visible = true;
  let onScreen = true;
  let handle = 0;
  let last = 0;
  let idle = 0;
  let pointer: { id: number; x: number; y: number; moved: number } | null = null;
  const point = new Vector3();
  const forward = new Vector3();

  function resize() {
    const box = canvas.getBoundingClientRect();
    width = Math.max(1, box.width);
    height = Math.max(1, box.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    distance = 9.4 / Math.min(1, camera.aspect / 1.25);
    camera.position.set(0, CENTER_Y + 0.1, distance);
    camera.lookAt(0, CENTER_Y - 0.12, 0);
    camera.updateProjectionMatrix();
    scene.fog = new Fog(NIGHT, distance - 1.2, distance + 3.4);
    invalidate();
  }

  function project(source: Vector3): { x: number; y: number; depth: number } {
    point.copy(source).project(camera);
    return { x: (point.x * 0.5 + 0.5) * width, y: (-point.y * 0.5 + 0.5) * height, depth: point.z };
  }

  function pick(x: number, y: number, reach: number): string | null {
    let best: string | null = null;
    let bestDepth = Infinity;
    for (const item of items.values()) {
      if (item.gone) continue;
      const spot = project(item.mesh.getWorldPosition(forward));
      if (Math.hypot(spot.x - x, spot.y - y) <= reach && spot.depth < bestDepth) {
        best = item.bead.id;
        bestDepth = spot.depth;
      }
    }
    return best;
  }

  function placeLabels() {
    const labels = options.labels();
    for (let sector = 0; sector < SECTORS.length; sector += 1) {
      const label = labels[sector];
      if (!label) continue;
      const angle = poleAngle(sector * POLES_PER_SECTOR + POLES_PER_SECTOR / 2 - 0.5);
      forward.set(
        Math.sin(angle) * WALL_RADIUS * 1.16,
        -0.06,
        Math.cos(angle) * WALL_RADIUS * 1.16,
      );
      dome.localToWorld(forward);
      const spot = project(forward);
      const facing = Math.cos(angle + yaw);
      label.style.transform = `translate3d(${spot.x.toFixed(1)}px, ${spot.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      label.style.opacity = Math.min(1, Math.max(0, (facing + 0.3) / 0.5)).toFixed(2);
    }
  }

  function draw(now: number) {
    handle = 0;
    const delta = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
    last = now;
    const time = now / 1000;
    let moving = false;

    if (!pointer) {
      if (yawTarget !== null) {
        const gap = yawTarget - yaw;
        yaw += gap * Math.min(1, delta * 3);
        if (Math.abs(gap) < 0.002) yawTarget = null;
        moving = true;
      } else if (Math.abs(spin) > 0.0005) {
        yaw += spin * delta;
        spin *= Math.exp(-delta * 3.2);
        moving = true;
      } else if (!options.reducedMotion && !hovered && !selected) {
        idle += delta;
        if (idle > 1.2) yaw += delta * 0.09;
        moving = true;
      }
    }

    tilt.rotation.x = pitch;
    dome.rotation.y = yaw;
    tilt.updateMatrixWorld(true);

    let waiting = 0;
    for (const item of items.values()) {
      const target = item.gone ? 0 : 1;
      if (options.reducedMotion) {
        item.height = item.bead.height;
        item.grown = target;
      } else {
        item.height += (item.bead.height - item.height) * Math.min(1, delta * 2.2);
        item.grown += (target - item.grown) * Math.min(1, delta * 5);
        if (
          Math.abs(item.bead.height - item.height) > 0.002 ||
          Math.abs(target - item.grown) > 0.01
        )
          moving = true;
      }
      if (item.gone && item.grown < 0.03) {
        dropItem(item);
        continue;
      }
      onPole(item.bead.pole, item.height, item.mesh.position);
      const isWaiting = item.bead.tone === "waiting";
      if (isWaiting) waiting += 1;
      const active = item.bead.id === selected || item.bead.id === hovered;
      const pulse =
        isWaiting && !options.reducedMotion ? 1 + 0.22 * Math.sin(time * 2.6 + item.phase) : 1;
      const size = (isWaiting ? 1.35 : 1) * (active ? 1.5 : 1) * item.grown;
      item.mesh.scale.setScalar(Math.max(0.001, size));
      item.halo.scale.setScalar((isWaiting ? 0.5 : 0.34) * pulse);
      item.halo.material.opacity = active ? 1 : isWaiting ? 0.85 : 0.55;
      if (isWaiting && !options.reducedMotion) moving = true;
    }

    const lit = waiting > 0;
    sunMaterial.color.setHex(lit ? SUN : GLOW);
    crown.color.setHex(lit ? SUN : GLOW);
    sunMaterial.opacity =
      lit && !options.reducedMotion ? 0.5 + 0.12 * Math.sin(time * 1.4) : lit ? 0.55 : 0.22;

    renderer.render(scene, camera);
    placeLabels();
    if (moving && visible) invalidate();
  }

  function invalidate() {
    if (!handle && visible) handle = requestAnimationFrame(draw);
  }

  function local(event: PointerEvent): { x: number; y: number } {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function setHover(id: string | null, x: number, y: number) {
    if (id !== hovered) {
      hovered = id;
      canvas.style.cursor = id ? "pointer" : "grab";
      invalidate();
    }
    options.onHover(id, x, y);
  }

  function onDown(event: PointerEvent) {
    if (event.button !== 0) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
    yawTarget = null;
    spin = 0;
    idle = 0;
  }

  function onMove(event: PointerEvent) {
    const spot = local(event);
    if (!pointer || pointer.id !== event.pointerId) {
      if (event.pointerType === "mouse") setHover(pick(spot.x, spot.y, 16), spot.x, spot.y);
      return;
    }
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.moved += Math.abs(dx) + Math.abs(dy);
    if (pointer.moved < 4) return;
    if (hovered) setHover(null, spot.x, spot.y);
    yaw += dx * 0.008;
    pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch + dy * 0.006));
    spin = dx * 0.5;
    invalidate();
  }

  function onUp(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const tapped = pointer.moved < 4;
    pointer = null;
    idle = 0;
    canvas.style.cursor = "grab";
    if (tapped) {
      const spot = local(event);
      spin = 0;
      options.onSelect(pick(spot.x, spot.y, event.pointerType === "mouse" ? 16 : 28));
    } else if (options.reducedMotion) {
      spin = 0;
    }
    invalidate();
  }

  function onCancel() {
    pointer = null;
    canvas.style.cursor = "grab";
    invalidate();
  }

  function onLeave() {
    if (!pointer) setHover(null, 0, 0);
  }

  function onVisibility() {
    visible = !document.hidden && onScreen;
    last = 0;
    invalidate();
  }

  const watcher = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    onVisibility();
  });
  watcher.observe(canvas);
  const sizer = new ResizeObserver(resize);
  sizer.observe(canvas);
  document.addEventListener("visibilitychange", onVisibility);
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onCancel);
  canvas.addEventListener("pointerleave", onLeave);
  canvas.style.cursor = "grab";
  resize();

  return {
    setBeads(beads) {
      const seen = new Set<string>();
      for (const bead of beads) {
        seen.add(bead.id);
        const item = items.get(bead.id);
        if (!item) {
          addItem(bead);
          continue;
        }
        if (item.bead.tone !== bead.tone) {
          item.mesh.material.color.setHex(TONE[bead.tone]);
          item.halo.material.color.setHex(TONE[bead.tone]);
        }
        item.bead = bead;
        item.gone = false;
      }
      for (const item of items.values()) {
        if (!seen.has(item.bead.id)) item.gone = true;
      }
      if (!faced && beads.length > 0) {
        faced = true;
        const first = beads.find((bead) => bead.tone === "waiting") ?? beads[0];
        const target = -poleAngle(first.pole) + 0.35;
        if (options.reducedMotion) yaw = target;
        else yawTarget = target + Math.round((yaw - target) / TAU) * TAU;
      }
      invalidate();
    },
    select(id) {
      selected = id;
      idle = 0;
      invalidate();
    },
    nudge(byYaw, byPitch) {
      yawTarget = null;
      spin = 0;
      idle = 0;
      yaw += byYaw;
      pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch + byPitch));
      invalidate();
    },
    dispose() {
      if (handle) cancelAnimationFrame(handle);
      visible = false;
      watcher.disconnect();
      sizer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      canvas.removeEventListener("pointerleave", onLeave);
      for (const item of [...items.values()]) dropItem(item);
      for (const resource of disposables) resource.dispose();
      renderer.dispose();
    },
  };
}
