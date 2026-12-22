import {
  CanvasTexture,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
} from "three";

export const COLORS = {
  felt: 0xf7f8f4,
  kok: 0x00afca,
  sun: 0xffc629,
  anar: 0xb5283c,
  ink: 0x14213d,
  wood: 0xb98350,
  woodDark: 0x8a5a34,
  zhusan: 0x7e9b83,
  skin: 0xf0c49a,
};

function canvas(width: number, height: number) {
  const element = document.createElement("canvas");
  element.width = width;
  element.height = height;
  const context = element.getContext("2d");
  if (!context) throw new Error("2d canvas is unavailable");
  return { element, context };
}

function fuzz(): Texture {
  const { element, context } = canvas(256, 256);
  context.fillStyle = "#808080";
  context.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5200; i += 1) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const angle = Math.random() * Math.PI * 2;
    const length = 3 + Math.random() * 8;
    const tone = 90 + Math.random() * 90;
    context.strokeStyle = `rgb(${tone} ${tone} ${tone} / 0.5)`;
    context.lineWidth = 0.6 + Math.random() * 0.8;
    context.beginPath();
    context.moveTo(x, y);
    context.quadraticCurveTo(
      x + Math.cos(angle) * length,
      y + Math.sin(angle) * length,
      x + Math.cos(angle + 0.8) * length,
      y + Math.sin(angle + 0.8) * length,
    );
    context.stroke();
  }
  const texture = new CanvasTexture(element);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  return texture;
}

/** Қошқар мүйіз: пара завитков бараньих рогов на стебле, как в аппликации сырмака. */
function horns(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  flip: 1 | -1,
) {
  context.save();
  context.translate(x, y);
  context.scale(size, size * flip);
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = 0.15;
  for (const side of [-1, 1]) {
    context.beginPath();
    context.moveTo(0, 0.5);
    context.lineTo(0, 0.02);
    context.bezierCurveTo(0, -0.46, side * 0.5, -0.5, side * 0.5, -0.12);
    context.bezierCurveTo(side * 0.5, 0.2, side * 0.17, 0.18, side * 0.2, -0.06);
    context.stroke();
  }
  context.beginPath();
  context.moveTo(-0.24, 0.42);
  context.lineTo(0.24, 0.42);
  context.stroke();
  context.restore();
}

export function ornamentBand(ground: string, figure: string, edge: string): CanvasTexture {
  const { element, context } = canvas(512, 128);
  context.fillStyle = ground;
  context.fillRect(0, 0, 512, 128);
  context.fillStyle = edge;
  context.fillRect(0, 0, 512, 9);
  context.fillRect(0, 119, 512, 9);
  context.strokeStyle = figure;
  for (let i = 0; i < 4; i += 1) {
    horns(context, 64 + i * 128, 64, 78, 1);
    horns(context, i * 128, 64, 52, -1);
  }
  horns(context, 512, 64, 52, -1);
  const texture = new CanvasTexture(element);
  texture.wrapS = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function rug(): CanvasTexture {
  const { element, context } = canvas(512, 512);
  context.fillStyle = "#b5283c";
  context.fillRect(0, 0, 512, 512);
  context.strokeStyle = "#f7f8f4";
  context.lineWidth = 12;
  context.beginPath();
  context.arc(256, 256, 238, 0, Math.PI * 2);
  context.stroke();
  for (let i = 0; i < 8; i += 1) {
    context.save();
    context.translate(256, 256);
    context.rotate((i / 8) * Math.PI * 2);
    context.strokeStyle = i % 2 ? "#ffc629" : "#f7f8f4";
    horns(context, 0, -146, i % 2 ? 96 : 116, 1);
    context.restore();
  }
  context.strokeStyle = "#ffc629";
  horns(context, 256, 256, 90, 1);
  const texture = new CanvasTexture(element);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export type Felt = ReturnType<typeof createFelt>;

export function createFelt() {
  const bump = fuzz();
  const cache = new Map<string, MeshStandardMaterial>();
  const textures: Texture[] = [bump];

  function felt(color: number, map?: Texture): MeshStandardMaterial {
    const key = `felt:${color}:${map?.uuid ?? ""}`;
    let material = cache.get(key);
    if (!material) {
      material = new MeshPhysicalMaterial({
        color,
        map: map ?? null,
        roughness: 0.95,
        sheen: 0.6,
        sheenRoughness: 0.6,
        sheenColor: 0xffffff,
        bumpMap: bump,
        bumpScale: 1.4,
      });
      cache.set(key, material);
    }
    return material;
  }

  function hard(color: number, roughness = 0.45, metalness = 0): MeshStandardMaterial {
    const key = `hard:${color}:${roughness}:${metalness}`;
    let material = cache.get(key);
    if (!material) {
      material = new MeshStandardMaterial({ color, roughness, metalness });
      cache.set(key, material);
    }
    return material;
  }

  function own<T extends Texture>(texture: T): T {
    textures.push(texture);
    return texture;
  }

  return {
    felt,
    hard,
    own,
    dispose() {
      for (const material of cache.values()) material.dispose();
      for (const texture of textures) texture.dispose();
    },
  };
}
