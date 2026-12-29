import {
  Color,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  Raycaster,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from "three";

import { settle, type Spot } from "./bubbles";
import { daylightAt, wrapHour, type Daylight } from "./daylight";
import { COLORS, createFelt } from "./felt";
import { makeGoods } from "./goods";
import { buildLand } from "./land";
import { placeOf, type Display, type Framing, type Guest, type GuestTone } from "./layout";
import { drawsInSoftware } from "./gpu";
import { createQuality, follow, moving, snap, type Spring } from "./motion";
import { buildPerson, buildSeller, type Person } from "./people";
import { buildYurt, COUNTER } from "./yurt";

export type ShopScene = {
  /** Собирает шейдеры в фоне; до этого кадров нет: первый кадр ждал бы их и замораживал страницу. */
  prepare: () => Promise<void>;
  setGuests: (guests: Guest[]) => void;
  setHour: (hour: number) => void;
  /** `null` — пустые полки. */
  setDisplay: (display: Display | null) => void;
  /** Продавец за прилавком: без него юрта пустая. */
  setSeller: (present: boolean) => void;
  setFraming: (framing: Framing) => void;
  /** Закрытую сцену не рисуем. */
  setPaused: (paused: boolean) => void;
  select: (id: string | null) => void;
  nudge: (yaw: number, pitch: number) => void;
  dispose: () => void;
};

export type ShopSceneOptions = {
  hour: number;
  display: Display | null;
  seller?: boolean;
  reducedMotion: boolean;
  /** Подписи DOM над головами: ключ — id покупателя или `seller`. */
  labels?: () => Map<string, HTMLElement>;
  onHover?: (id: string | null, x: number, y: number) => void;
  onSelect?: (id: string | null) => void;
  onLight?: (light: Daylight) => void;
};

const COATS: Record<GuestTone, number[]> = {
  waiting: [COLORS.sun],
  bot: [0x2f9fc0, 0x6fc4d8, 0x3d7fb8, 0x57b3a6],
  human: [COLORS.felt],
  done: [COLORS.zhusan],
};
const HATS = [COLORS.anar, COLORS.ink, 0x4d7c5a, 0x6b4a8f, 0xd9793f];

const YAW_LIMIT = 0.95;
const PITCH_MIN = 0.02;
const PITCH_MAX = 0.62;
const HOME_YAW = 0.3;
const HOME_PITCH = 0.12;
const TALK = 1.2;
const FOV = 30;

type Actor = Person & {
  id: string;
  tone: GuestTone;
  at: Vector3;
  goal: Vector3;
  face: number;
  leaving: boolean;
  scale: number;
  phase: number;
  pin: Mesh;
};

type Item = {
  group: Group;
  home: Vector3;
  size: number;
  drop: number;
  leaving: boolean;
  hop: number;
  counter: boolean;
};

function hash(id: string): number {
  let value = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    value ^= id.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

/** Отдаёт поток странице: нажатия и прокрутка проходят между частями сборки. */
function breathe(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

/** Собирает сцену по частям, чтобы страница не замирала. `null` — сборку отменили через `signal`. */
export async function createShopScene(
  canvas: HTMLCanvasElement,
  options: ShopSceneOptions,
  signal: AbortSignal,
): Promise<ShopScene | null> {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
  if (drawsInSoftware(renderer.getContext())) {
    renderer.dispose();
    throw new Error("no gpu");
  }
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = options.reducedMotion;

  const scene = new Scene();
  const fog = new Fog(0xffffff, 26, 84);
  scene.fog = fog;
  const camera = new PerspectiveCamera(FOV, 1, 0.5, 200);
  await breathe();
  const felt = createFelt();
  const cancel = () => {
    felt.dispose();
    renderer.dispose();
    return null;
  };

  await breathe();
  if (signal.aborted) return cancel();
  const land = buildLand(felt);
  scene.add(land.group);
  await breathe();
  const yurt = buildYurt(felt);
  scene.add(yurt.group);
  const seller = buildSeller(felt);
  seller.group.position.set(0, 0, 1.98);
  let sellerGoal = options.seller === false ? 0.001 : 0.98;
  seller.group.scale.setScalar(sellerGoal);
  scene.add(seller.group);

  const fill = new HemisphereLight(0xffffff, 0x8aa08a, 1);
  scene.add(fill);
  const key = new DirectionalLight(0xffffff, 1);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -9;
  key.shadow.camera.right = 9;
  key.shadow.camera.top = 9;
  key.shadow.camera.bottom = -9;
  key.shadow.camera.far = 50;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.03;
  key.shadow.radius = 5;
  scene.add(key, key.target);

  const actors = new Map<string, Actor>();
  const items: Item[] = [];
  const pinGeometry = new SphereGeometry(0.11, 18, 12);
  const pinMaterial = new MeshBasicMaterial({ color: COLORS.sun });
  const ray = new Raycaster();
  const spot = new Vector3();
  const sellerTop = new Vector3(0.1, 2.5, 3.1);

  let hour = wrapHour(options.hour);
  let hourGoal = hour;
  let framing: Required<Framing> = { x: 0, y: 0, distance: 14, turn: 0 };
  const distance: Spring = { value: framing.distance, speed: 0 };
  const yaw: Spring = { value: HOME_YAW, speed: 0 };
  const pitch: Spring = { value: HOME_PITCH, speed: 0 };
  const lookX: Spring = { value: 0, speed: 0 };
  const lookY: Spring = { value: 0, speed: 0 };
  const look = { x: 0, y: 0 };
  let yawGoal = HOME_YAW;
  let pitchGoal = HOME_PITCH;
  let width = 1;
  let height = 1;
  let handle = 0;
  let last = 0;
  let clock = 0;
  let onScreen = false;
  let paused = false;
  let strolling = false;
  let visible = false;
  let prepared = false;
  let disposed = false;
  let lively = 0;
  let tick = 0;
  let stirring = true;
  let mouse: { x: number; y: number; over: boolean } | null = null;
  const quality = createQuality(Math.min(window.devicePixelRatio || 1, 1.75));
  let hovered: string | null = null;
  let selected: string | null = null;
  let hoveredItem: Item | null = null;
  let pointer: { id: number; x: number; y: number; moved: number } | null = null;

  function paintHour() {
    const light = daylightAt(hour);
    land.apply(light);
    fog.color.setRGB(...light.horizon, "srgb");
    fill.intensity = light.fill;
    fill.color.setRGB(...light.horizon, "srgb").lerp(new Color(0xffffff), 0.72);
    fill.groundColor.setRGB(...light.ground, "srgb");
    key.color.setRGB(...light.key, "srgb");
    key.intensity = light.keyPower;
    const lift = Math.max(0.32, light.stars > 0.5 ? 0.8 : light.sun);
    const side = light.stars > 0.5 ? -0.55 : light.arc;
    key.position.set(side * 11 - 2, 5 + lift * 13, 10);
    yurt.setLamp(light.lamp);
    options.onLight?.(light);
  }

  function put(display: Display | null, first: boolean) {
    for (const item of items) item.leaving = true;
    if (!display) return;
    const goods = makeGoods(display, 17, felt);
    goods.forEach((group, i) => {
      const counter = i < 5;
      const home = new Vector3();
      let size = 0.92;
      if (counter) {
        const x = [-0.98, 0.98, -0.55, 0.55, 0][i];
        home.set(x, COUNTER.y, COUNTER.z + (i > 1 && i < 4 ? 0.12 : 0.02));
        if (i === 4) size = 0.001;
      } else {
        const level = Math.floor((i - 5) / 4);
        const angle = Math.PI - 0.66 + ((i - 5) % 4) * 0.44;
        home.set(Math.sin(angle) * 1.98, [0.77, 1.21, 1.63][level], Math.cos(angle) * 1.98);
        group.rotation.y = angle + Math.PI;
        size = 0.62;
      }
      group.position.copy(home);
      group.scale.setScalar(0.001);
      scene.add(group);
      items.push({
        group,
        home,
        size,
        drop: first && options.reducedMotion ? 1 : -i * 0.07,
        leaving: false,
        hop: 0,
        counter,
      });
    });
  }

  function freeItem(item: Item) {
    scene.remove(item.group);
    item.group.traverse((child) => {
      if (child instanceof Mesh) child.geometry.dispose();
    });
  }

  function addActor(guest: Guest) {
    const seed = hash(guest.id);
    const coats = COATS[guest.tone];
    const person = buildPerson(coats[seed % coats.length], HATS[(seed >>> 4) % HATS.length], felt);
    const pin = new Mesh(pinGeometry, pinMaterial);
    pin.position.y = 1.72;
    person.group.add(pin);
    const side = seed % 2 ? 1 : -1;
    const actor: Actor = {
      ...person,
      id: guest.id,
      tone: guest.tone,
      at: new Vector3(side * 13, 0, 7),
      goal: new Vector3(),
      face: 0,
      leaving: false,
      scale: 0.001,
      phase: (seed % 628) / 100,
      pin,
    };
    person.group.traverse((child) => {
      child.userData.guest = guest.id;
    });
    actors.set(guest.id, actor);
    scene.add(person.group);
    return actor;
  }

  function aim() {
    const lean = options.reducedMotion ? 0 : 1;
    const y = yaw.value + lookX.value * 0.06 * lean;
    const p = Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitch.value + lookY.value * 0.035 * lean));
    const away = distance.value;
    camera.position.set(
      Math.sin(y) * Math.cos(p) * away,
      1.55 + Math.sin(p) * away,
      Math.cos(y) * Math.cos(p) * away,
    );
    camera.lookAt(0, 1.55, 0);
    camera.updateMatrixWorld();
  }

  function resize() {
    const box = canvas.getBoundingClientRect();
    width = Math.max(1, box.width);
    height = Math.max(1, box.height);
    renderer.setPixelRatio(quality.ratio);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.setViewOffset(width, height, -framing.x * width, -framing.y * height, width, height);
    camera.updateProjectionMatrix();
    invalidate();
  }

  function placeLabels() {
    const labels = options.labels?.();
    if (!labels) return;
    const spots: Spot[] = [];
    const shown: HTMLElement[] = [];
    for (const [id, element] of labels) {
      if (id === "seller") spot.copy(sellerTop);
      else {
        const actor = actors.get(id);
        // Пока покупатель идёт к прилавку, он молчит: иначе реплика едет поверх текста.
        if (!actor || actor.at.distanceTo(actor.goal) > TALK) {
          element.style.visibility = "hidden";
          continue;
        }
        spot.copy(actor.at);
        spot.y += 1.62 * actor.scale;
      }
      spot.project(camera);
      element.style.visibility = spot.z < 1 ? "visible" : "hidden";
      if (spot.z >= 1) continue;
      const x = (spot.x * 0.5 + 0.5) * width;
      const bubble = element.firstElementChild as HTMLElement | null;
      spots.push({
        x,
        y: (-spot.y * 0.5 + 0.5) * height,
        w: bubble?.offsetWidth ?? 0,
        h: bubble?.offsetHeight ?? 0,
        side: x > width * 0.6 ? "end" : "start",
      });
      shown.push(element);
    }
    settle(spots, width).forEach(({ x, y, side }, i) => {
      shown[i].dataset.side = side;
      shown[i].style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    });
  }

  function moveActor(actor: Actor, seconds: number) {
    const calm = options.reducedMotion;
    const away = spot.copy(actor.goal).sub(actor.at);
    const left = away.length();
    const walking = left > 0.04;
    if (walking || actor.scale < 0.98) stirring = true;
    if (calm) actor.at.copy(actor.goal);
    else if (walking) actor.at.addScaledVector(away.normalize(), Math.min(left, seconds * 4.2));
    const growing = actor.leaving && !walking ? 0 : 1;
    actor.scale += (growing - actor.scale) * (calm ? 1 : Math.min(1, seconds * 7));

    const watching = actor.id === hovered || actor.id === selected || actor.tone === "waiting";
    const target = watching ? camera.position : spot.set(0, 0, COUNTER.z - 0.6);
    let face = Math.atan2(target.x - actor.at.x, target.z - actor.at.z);
    if (walking && !calm) {
      face = Math.atan2(actor.goal.x - actor.at.x, actor.goal.z - actor.at.z);
    } else if (actor.tone === "done" && !watching) face = Math.atan2(actor.at.x, 1.5);
    const turn = Math.atan2(Math.sin(face - actor.face), Math.cos(face - actor.face));
    actor.face += turn * (calm ? 1 : Math.min(1, seconds * 8));

    const step = walking ? Math.abs(Math.sin(clock * 11 + actor.phase)) * 0.16 : 0;
    const breath = calm ? 0 : Math.sin(clock * 2.1 + actor.phase) * 0.012;
    const lift = actor.id === hovered || actor.id === selected ? 0.12 : 0;
    actor.group.position.set(actor.at.x, step + lift, actor.at.z);
    actor.group.rotation.set(
      0,
      actor.face,
      walking ? Math.sin(clock * 11 + actor.phase) * 0.07 : 0,
    );
    actor.group.scale.set(actor.scale, actor.scale * (1 + breath), actor.scale);
    actor.pin.visible = actor.tone === "waiting";
    actor.pin.position.y = 1.52 + (calm ? 0 : Math.abs(Math.sin(clock * 3 + actor.phase)) * 0.16);
    actor.parcel.visible = actor.tone === "done";
  }

  function moveItem(item: Item, seconds: number) {
    if (item.leaving || item.drop < 1 || item.hop > 0) stirring = true;
    if (item.leaving) {
      const next = item.group.scale.x - seconds * (options.reducedMotion ? 99 : 4);
      item.group.scale.setScalar(Math.max(0.001, next));
      return;
    }
    item.drop = options.reducedMotion ? 1 : Math.min(1, item.drop + seconds * 1.7);
    const t = Math.max(0, item.drop);
    const bounce = t < 0.55 ? 1 - (t / 0.55) ** 2 : Math.sin(((t - 0.55) / 0.45) * Math.PI) * 0.12;
    item.hop = Math.max(0, item.hop - seconds * 1.6);
    const jump = Math.sin(item.hop * Math.PI) * 0.34;
    const held = item === hoveredItem ? 0.07 : 0;
    item.group.position.y = item.home.y + (item.counter ? bounce * 0.9 : 0) + jump + held;
    if (item.counter && item.hop > 0) item.group.rotation.y += seconds * 7;
    item.group.scale.setScalar(Math.max(0.001, item.size * Math.min(1, t * 3)));
  }

  function moveSeller(seconds: number) {
    const size = seller.group.scale.x;
    if (Math.abs(sellerGoal - size) > 0.002) {
      stirring = true;
      const next = options.reducedMotion
        ? sellerGoal
        : size + (sellerGoal - size) * Math.min(1, seconds * 5);
      seller.group.scale.setScalar(next);
      seller.group.visible = next > 0.01;
    }
    if (options.reducedMotion) return;
    let goal: Vector3 | null = null;
    const focus = actors.get(selected ?? hovered ?? "");
    if (focus) goal = focus.at;
    else {
      const talking = [...actors.values()].filter(
        (actor) => actor.tone === "bot" && !actor.leaving,
      );
      if (talking.length) goal = talking[Math.floor(clock / 3.2) % talking.length].at;
    }
    const x = goal ? goal.x : camera.position.x * 0.5;
    const z = goal ? goal.z : camera.position.z;
    const face = Math.max(-0.9, Math.min(0.9, Math.atan2(x, z - 1.98)));
    seller.head.rotation.y += (face - seller.head.rotation.y) * Math.min(1, seconds * 5);
    seller.group.rotation.y += (face * 0.35 - seller.group.rotation.y) * Math.min(1, seconds * 4);
    seller.head.rotation.x = Math.sin(clock * 1.7) * 0.05;
    seller.group.position.y = Math.abs(Math.sin(clock * 2.2)) * 0.025;
    const wave = clock % 7 < 1.8 ? 1 : 0;
    const raise = wave ? 2.5 + Math.sin(clock * 10) * 0.28 : 0.25;
    seller.arm.rotation.z += (raise - seller.arm.rotation.z) * Math.min(1, seconds * 9);
  }

  function draw(now: number) {
    handle = 0;
    if (!visible) return;
    // Пока в сцене ничего не происходит, хватает 30 кадров в секунду.
    const busy = lively > 0 || stirring || settling();
    if (last && !busy && now - last < 30) {
      handle = requestAnimationFrame(draw);
      return;
    }
    const seconds = last ? Math.min(0.06, (now - last) / 1000) : 0.016;
    if (last && busy && quality.note(now - last)) resize();
    last = now;
    clock += seconds;
    lively = Math.max(0, lively - seconds);

    readMouse();
    if (options.reducedMotion) {
      snap(yaw, yawGoal);
      snap(pitch, pitchGoal);
      snap(distance, framing.distance);
    } else {
      const pace = pointer ? 0.09 : strolling ? 1.1 : 0.4;
      follow(yaw, yawGoal, pace, seconds);
      follow(pitch, pitchGoal, pace, seconds);
      follow(distance, framing.distance, strolling ? 1.1 : 0.7, seconds);
      follow(lookX, look.x, 0.34, seconds);
      follow(lookY, look.y, 0.34, seconds);
    }
    stirring = false;
    let turn = hourGoal - hour;
    if (turn > 12) turn -= 24;
    if (turn < -12) turn += 24;
    if (Math.abs(turn) > 0.004) {
      stirring = true;
      hour = wrapHour(hour + turn * (options.reducedMotion ? 1 : Math.min(1, seconds * 3.4)));
      paintHour();
    }
    aim();
    for (const actor of [...actors.values()]) {
      moveActor(actor, seconds);
      if (actor.leaving && actor.scale < 0.02) {
        scene.remove(actor.group);
        actor.dispose();
        actors.delete(actor.id);
      }
    }
    for (let i = items.length - 1; i >= 0; i -= 1) {
      moveItem(items[i], seconds);
      if (items[i].leaving && items[i].group.scale.x <= 0.002) freeItem(items.splice(i, 1)[0]);
    }
    moveSeller(seconds);
    if (!options.reducedMotion) land.drift(seconds, clock);
    // Тени — половина работы кадра, а меняются медленно: полная частота им не нужна.
    tick += 1;
    if (tick % (busy && !stirring ? 4 : 2) === 1) renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    placeLabels();
    if (!options.reducedMotion) handle = requestAnimationFrame(draw);
  }

  function settling(): boolean {
    return (
      moving(yaw, yawGoal) ||
      moving(pitch, pitchGoal) ||
      moving(distance, framing.distance, 0.01) ||
      moving(lookX, look.x, 0.004) ||
      moving(lookY, look.y, 0.004)
    );
  }

  /** Мышь разбирается раз в кадр, сколько бы событий ни пришло. */
  function readMouse() {
    if (!mouse || pointer) return;
    const box = canvas.getBoundingClientRect();
    const x = mouse.x - box.left;
    const y = mouse.y - box.top;
    const inside = x >= 0 && y >= 0 && x <= box.width && y <= box.height;
    look.x = inside ? (x / width) * 2 - 1 : 0;
    look.y = inside ? (y / height) * 2 - 1 : 0;
    const found = mouse.over && inside ? pick(x, y) : { guest: null, item: null };
    mouse = null;
    const before = hovered;
    hovered = found.guest;
    hoveredItem = found.item;
    canvas.style.cursor = hovered || hoveredItem ? "pointer" : "grab";
    if (hovered || before) options.onHover?.(hovered, x, y);
  }

  function invalidate() {
    if (!handle && visible) handle = requestAnimationFrame(draw);
  }

  function pick(x: number, y: number): { guest: string | null; item: Item | null } {
    ray.setFromCamera(new Vector2((x / width) * 2 - 1, 1 - (y / height) * 2), camera);
    const targets: Object3D[] = [
      ...[...actors.values()].map((actor) => actor.group),
      ...items.filter((item) => item.counter && !item.leaving).map((item) => item.group),
    ];
    const hit = ray.intersectObjects(targets, true)[0]?.object;
    if (!hit) return { guest: null, item: null };
    if (typeof hit.userData.guest === "string") return { guest: hit.userData.guest, item: null };
    return { guest: null, item: items.find((item) => item.group === hit.parent) ?? null };
  }

  function local(event: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function onDown(event: PointerEvent) {
    if (event.button !== 0) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
    canvas.setPointerCapture(event.pointerId);
    lively = 2;
  }

  /** Слушаем окно, а не холст: над кнопками и текстом поверх сцены взгляд не сбивается. */
  function onMouse(event: PointerEvent) {
    if (event.pointerType !== "mouse" || !visible) return;
    mouse = { x: event.clientX, y: event.clientY, over: event.target === canvas };
    lively = Math.max(lively, 0.5);
    invalidate();
  }

  function onScroll() {
    lively = Math.max(lively, 0.4);
  }

  function onMove(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.moved += Math.abs(dx) + Math.abs(dy);
    if (pointer.moved < 5) return;
    canvas.style.cursor = "grabbing";
    turnBy(-dx * 0.006, dy * 0.004);
  }

  function turnBy(byYaw: number, byPitch: number) {
    strolling = false;
    yawGoal = Math.min(HOME_YAW + YAW_LIMIT, Math.max(HOME_YAW - YAW_LIMIT, yawGoal + byYaw));
    pitchGoal = Math.min(PITCH_MAX, Math.max(PITCH_MIN, pitchGoal + byPitch));
    lively = 1.5;
    invalidate();
  }

  function onUp(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const tapped = pointer.moved < 5;
    pointer = null;
    canvas.style.cursor = "grab";
    if (!tapped) {
      // Юрта докручивается по инерции, как если бы её толкнули.
      if (!options.reducedMotion) turnBy(yaw.speed * 0.16, pitch.speed * 0.16);
      return;
    }
    const at = local(event);
    const found = pick(at.x, at.y);
    if (found.item) found.item.hop = 1;
    else options.onSelect?.(found.guest);
    invalidate();
  }

  function onCancel() {
    pointer = null;
  }

  function onLeave() {
    look.x = 0;
    look.y = 0;
    mouse = null;
    if (hovered) options.onHover?.(null, 0, 0);
    hovered = null;
    hoveredItem = null;
    lively = Math.max(lively, 0.5);
    invalidate();
  }

  function onVisibility() {
    visible = prepared && !disposed && onScreen && !paused && !document.hidden;
    last = 0;
    invalidate();
  }

  await breathe();
  put(options.display, true);
  await breathe();
  if (signal.aborted) return cancel();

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
  window.addEventListener("pointermove", onMouse, { passive: true });
  window.addEventListener("scroll", onScroll, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  canvas.style.cursor = "grab";

  paintHour();
  aim();
  resize();

  return {
    async prepare() {
      try {
        await renderer.compileAsync(scene, camera);
      } finally {
        prepared = true;
        onVisibility();
      }
    },
    setGuests(guests) {
      const first = actors.size === 0;
      const seen = new Set(guests.map((guest) => guest.id));
      const order: Record<GuestTone, number> = { waiting: 0, human: 0, bot: 0, done: 0 };
      for (const guest of guests) {
        let actor = actors.get(guest.id);
        if (!actor) actor = addActor(guest);
        else if (actor.tone !== guest.tone) {
          const coats = COATS[guest.tone];
          actor.coat.color.setHex(coats[hash(guest.id) % coats.length]);
          actor.tone = guest.tone;
        }
        actor.leaving = false;
        const [x, z] = placeOf(guest.tone, order[guest.tone]);
        order[guest.tone] += 1;
        actor.goal.set(x, 0, z);
        if (first) {
          actor.at.copy(actor.goal);
          actor.face = Math.atan2(-x, -z);
        }
      }
      for (const actor of actors.values()) {
        if (seen.has(actor.id) || actor.leaving) continue;
        actor.leaving = true;
        actor.goal.set(Math.sign(actor.at.x || 1) * 13, 0, 6);
      }
      invalidate();
    },
    setHour(value) {
      hourGoal = wrapHour(value);
      invalidate();
    },
    setDisplay(display) {
      put(display, false);
      invalidate();
    },
    setSeller(present) {
      sellerGoal = present ? 0.98 : 0.001;
      invalidate();
    },
    setFraming(value) {
      const { x, y, turn } = framing;
      framing = { ...framing, ...value };
      if (framing.turn !== turn) {
        yawGoal = HOME_YAW + framing.turn;
        pitchGoal = HOME_PITCH;
        strolling = true;
      }
      if (framing.x !== x || framing.y !== y) resize();
      else invalidate();
    },
    setPaused(value) {
      if (paused === value) return;
      paused = value;
      onVisibility();
    },
    select(id) {
      selected = id;
      invalidate();
    },
    nudge: turnBy,
    dispose() {
      if (handle) cancelAnimationFrame(handle);
      disposed = true;
      visible = false;
      watcher.disconnect();
      sizer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("pointermove", onMouse);
      window.removeEventListener("scroll", onScroll);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      for (const actor of actors.values()) actor.dispose();
      scene.traverse((child) => {
        if (child instanceof Mesh) child.geometry.dispose();
      });
      pinMaterial.dispose();
      felt.dispose();
      renderer.dispose();
    },
  };
}
