import * as THREE from 'three';
import type { AbilityDefinition, MaterialRegion } from '../types/addon';

/**
 * Generates crisp 64x64 Minecraft-style pixel-art entity textures procedurally.
 * Divided into 4 clean 32x32 quadrants matching our UV export mapping:
 *  - top-left  (0..31,  0..31): primary
 *  - top-right (32..63, 0..31): secondary
 *  - bot-left  (0..31, 32..63): core
 *  - bot-right (32..63,32..63): dark
 */
function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

export function getRegionUvBounds(region: MaterialRegion): [number, number, number, number] {
  // Returns [u0, v0, u1, v1] inside 64x64 texture
  // Remember in canvas/Bedrock v=0 is top, while Three.js canvas texture flipsY by default.
  switch (region) {
    case 'primary':
      return [0, 0, 32, 32];
    case 'secondary':
      return [32, 0, 64, 32];
    case 'core':
      return [0, 32, 32, 64];
    case 'dark':
      return [32, 32, 64, 64];
  }
}

export function createEntityTextureCanvas(ability: AbilityDefinition): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  const seedMap: Record<AbilityDefinition['id'], number> = {
    fire: 101,
    water: 202,
    earth: 303,
    air: 404,
    lightning: 505,
    magma: 606,
    metal: 707,
    blood: 808,
    sand: 909,
    plant: 1010,
    mist: 1122,
    mirror: 1233,
    sonic: 1344,
    comet: 1455,
    smoke: 1566,
    combustion: 1677,
    avatar: 1788,
    spirit: 1899,
    cosmic: 2011,
    ice: 2122,
    gravity: 2233,
    void: 2344,
    poison: 2455,
    crystal: 2566,
  };
  const rand = seededRand(seedMap[ability.id]);

  const paintQuadrant = (
    qx: number,
    qy: number,
    hex: string,
    highlightHex: string,
    mode:
      | 'flame'
      | 'ice'
      | 'stone'
      | 'wind'
      | 'volt'
      | 'magma'
      | 'metal'
      | 'blood'
      | 'sand'
      | 'plant'
      | 'mist'
      | 'mirror'
      | 'sonic'
      | 'comet'
      | 'smoke'
      | 'combustion'
      | 'avatar'
      | 'spirit'
      | 'cosmic'
      | 'frost'
      | 'gravity'
      | 'void'
      | 'poison'
      | 'crystal'
  ) => {
    const [r, g, b] = hexToRgb(hex);
    const [hr, hg, hb] = hexToRgb(highlightHex);

    for (let y = 0; y < 32; y += 2) {
      for (let x = 0; x < 32; x += 2) {
        const edgeDist = Math.min(x, y, 30 - x, 30 - y);
        const edgeBoost = edgeDist <= 2 ? 0.16 : 0;
        const n = (rand() - 0.5) * 32;
        let mix = 0;

        if (mode === 'flame') {
          mix = Math.max(0, Math.sin((x / 32) * Math.PI * 3 + y * 0.25) * 0.25);
        } else if (mode === 'ice') {
          mix = (x + y) % 12 === 0 ? 0.35 : Math.abs(Math.sin(x * 0.3 - y * 0.3)) * 0.15;
        } else if (mode === 'stone') {
          const crack = (x * 3 + y * 5) % 18 === 0 && rand() > 0.35;
          mix = crack ? -0.35 : edgeBoost * 1.1;
        } else if (mode === 'wind') {
          mix = y % 6 === 0 ? 0.32 : Math.sin(x * 0.4 + y * 0.15) * 0.18;
        } else if (mode === 'magma') {
          const vein = Math.abs(Math.sin(x * 0.28 + y * 0.22)) < 0.22;
          mix = vein ? 0.62 : -0.2;
        } else if (mode === 'metal') {
          const brushed = y % 4 === 0 ? 0.2 : -0.05;
          const sheen = Math.abs(x + y - 32) < 5 ? 0.32 : 0;
          mix = brushed + sheen;
        } else if (mode === 'blood') {
          const ripple = Math.sin(Math.hypot(x - 16, y - 16) * 0.65);
          mix = ripple > 0.4 ? 0.42 : -0.14;
        } else if (mode === 'sand') {
          mix = Math.sin(y * 0.55 + Math.sin(x * 0.25) * 2) * 0.26;
        } else if (mode === 'plant') {
          const leaf = (x + y * 2) % 10 === 0;
          mix = leaf ? 0.36 : -0.1;
        } else if (mode === 'mist') {
          mix = Math.sin(x * 0.25 + y * 0.18) * 0.32 + Math.cos(y * 0.35) * 0.14;
        } else if (mode === 'mirror') {
          const sheen = Math.abs(x - y) < 4 || Math.abs(x + y - 32) < 4;
          mix = sheen ? 0.62 : edgeBoost * 1.1;
        } else if (mode === 'sonic') {
          const ring = Math.abs((Math.hypot(x - 16, y - 16) % 7) - 3.5) < 1.3;
          mix = ring ? 0.56 : -0.1;
        } else if (mode === 'comet') {
          const d = Math.hypot(x - 16, y - 16);
          mix = d < 6 ? -0.55 : d < 9 ? 0.72 : (x * 7 + y * 13) % 29 === 0 ? 0.5 : -0.1;
        } else if (mode === 'smoke') {
          const swirl = Math.sin(x * 0.32 - y * 0.28) + Math.cos(y * 0.22);
          mix = swirl > 0.7 ? 0.58 : -0.18;
        } else if (mode === 'combustion') {
          const ring = Math.abs(Math.hypot(x - 16, y - 16) - 8);
          mix = ring < 2.2 ? 0.72 : Math.hypot(x - 16, y - 16) < 4.5 ? -0.45 : Math.sin(x * 0.4 + y * 0.4) * 0.2;
        } else if (mode === 'avatar') {
          const d = Math.hypot(x - 16, y - 16);
          const arrow = Math.abs(x - 16) < 3.5 || (y > 16 && Math.abs(x - 16) < 9 - (y - 16) * 0.5);
          mix = arrow ? 0.74 : Math.abs(d - 11) < 2.2 ? 0.45 : -0.12;
        } else if (mode === 'spirit') {
          const swirl = Math.sin(Math.atan2(y - 16, x - 16) * 2 + Math.hypot(x - 16, y - 16) * 0.35);
          mix = swirl > 0.3 ? 0.68 : Math.hypot(x - 16, y - 16) < 5 ? 0.5 : -0.16;
        } else if (mode === 'cosmic') {
          const d = Math.hypot(x - 16, y - 16);
          const ring = Math.abs((d % 8) - 4) < 1.2;
          const star = (x * 11 + y * 17) % 31 === 0;
          mix = star ? 0.85 : ring ? 0.55 : -0.22;
        } else if (mode === 'frost') {
          const facet = Math.abs((x - 16) + (y - 16)) < 4 || Math.abs((x - 16) - (y - 16)) < 4;
          mix = facet ? 0.68 : (x + y) % 8 === 0 ? 0.3 : -0.1;
        } else if (mode === 'gravity') {
          const d = Math.hypot(x - 16, y - 16);
          mix = d < 6 ? -0.6 : Math.abs(d - 10) < 2.2 ? 0.72 : -0.18;
        } else if (mode === 'void') {
          const swirl = Math.sin(Math.hypot(x - 16, y - 16) * 0.55 - Math.atan2(y - 16, x - 16) * 2);
          mix = swirl > 0.5 ? 0.65 : -0.35;
        } else if (mode === 'poison') {
          const bubble = Math.sin(x * 0.45) * Math.cos(y * 0.45);
          mix = bubble > 0.45 ? 0.62 : -0.18;
        } else if (mode === 'crystal') {
          const diamond = Math.abs(x - 16) + Math.abs(y - 16);
          mix = diamond < 8 ? 0.8 : Math.abs(diamond - 13) < 2 ? 0.55 : -0.14;
        } else {
          // volt
          const arc = Math.abs((x - 16) - Math.sin(y * 0.45) * 6) < 2.2;
          mix = arc ? 0.55 : edgeBoost * 0.8;
        }

        const pr = clampByte(r + (hr - r) * Math.max(0, mix) + (mix < 0 ? mix * 85 : 0) + n + edgeBoost * 35);
        const pg = clampByte(g + (hg - g) * Math.max(0, mix) + (mix < 0 ? mix * 85 : 0) + n + edgeBoost * 35);
        const pb = clampByte(b + (hb - b) * Math.max(0, mix) + (mix < 0 ? mix * 85 : 0) + n + edgeBoost * 35);

        ctx.fillStyle = `rgb(${pr},${pg},${pb})`;
        ctx.fillRect(qx + x, qy + y, 2, 2);
      }
    }

    // Subtle crisp Minecraft pixel border per quadrant
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(qx + 0.5, qy + 0.5, 31, 31);
  };

  const modeMap: Record<
    AbilityDefinition['id'],
    | 'flame'
    | 'ice'
    | 'stone'
    | 'wind'
    | 'volt'
    | 'magma'
    | 'metal'
    | 'blood'
    | 'sand'
    | 'plant'
    | 'mist'
    | 'mirror'
    | 'sonic'
    | 'comet'
    | 'smoke'
    | 'combustion'
    | 'avatar'
    | 'spirit'
    | 'cosmic'
    | 'frost'
    | 'gravity'
    | 'void'
    | 'poison'
    | 'crystal'
  > = {
    fire: 'flame',
    water: 'ice',
    earth: 'stone',
    air: 'wind',
    lightning: 'volt',
    magma: 'magma',
    metal: 'metal',
    blood: 'blood',
    sand: 'sand',
    plant: 'plant',
    mist: 'mist',
    mirror: 'mirror',
    sonic: 'sonic',
    comet: 'comet',
    smoke: 'smoke',
    combustion: 'combustion',
    avatar: 'avatar',
    spirit: 'spirit',
    cosmic: 'cosmic',
    ice: 'frost',
    gravity: 'gravity',
    void: 'void',
    poison: 'poison',
    crystal: 'crystal',
  };
  const mode = modeMap[ability.id];

  paintQuadrant(0, 0, ability.accentHex, ability.coreHex, mode);
  paintQuadrant(32, 0, ability.secondaryHex, ability.coreHex, mode);
  paintQuadrant(0, 32, ability.coreHex, '#FFFFFF', mode);
  paintQuadrant(32, 32, ability.darkHex, ability.accentHex, mode);

  return canvas;
}

/** Creates a crisp Minecraft-style 16x16 item scroll/sigil icon for the Resource Pack */
export function createItemIconCanvas(ability: AbilityDefinition, isUlt: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, 16, 16);

  // Outer ornate border frame
  ctx.fillStyle = ability.darkHex;
  ctx.fillRect(2, 2, 12, 12);
  ctx.fillStyle = isUlt ? '#FDE047' : ability.secondaryHex;
  ctx.fillRect(2, 2, 12, 1);
  ctx.fillRect(2, 13, 12, 1);
  ctx.fillRect(2, 2, 1, 12);
  ctx.fillRect(13, 2, 1, 12);

  // Inner emblem body
  ctx.fillStyle = ability.accentHex;
  ctx.fillRect(4, 4, 8, 8);

  // Distinct pixel silhouette per element
  ctx.fillStyle = isUlt ? '#FFFFFF' : ability.coreHex;
  if (ability.id === 'fire') {
    ctx.fillRect(7, 3, 2, 3);
    ctx.fillRect(6, 5, 4, 4);
    ctx.fillRect(5, 7, 6, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 8, 2, 3);
  } else if (ability.id === 'water') {
    ctx.fillRect(7, 4, 2, 2);
    ctx.fillRect(6, 6, 4, 2);
    ctx.fillRect(5, 8, 6, 3);
    ctx.fillRect(6, 11, 4, 1);
  } else if (ability.id === 'earth') {
    ctx.fillRect(4, 7, 8, 5);
    ctx.fillRect(6, 4, 4, 3);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(5, 8, 6, 1);
  } else if (ability.id === 'air') {
    ctx.fillRect(4, 5, 7, 2);
    ctx.fillRect(9, 7, 2, 2);
    ctx.fillRect(5, 9, 6, 2);
    ctx.fillRect(4, 7, 2, 2);
  } else if (ability.id === 'magma') {
    ctx.fillRect(5, 9, 6, 3);
    ctx.fillRect(6, 6, 4, 3);
    ctx.fillStyle = '#FEF08A';
    ctx.fillRect(7, 4, 2, 4);
  } else if (ability.id === 'metal') {
    ctx.fillRect(5, 5, 6, 6);
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(7, 7, 2, 2);
    ctx.fillStyle = '#E0F2FE';
    ctx.fillRect(4, 4, 3, 2);
    ctx.fillRect(9, 10, 3, 2);
  } else if (ability.id === 'blood') {
    ctx.fillRect(5, 5, 6, 6);
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(7, 4, 4, 6);
    ctx.fillStyle = '#FECDD3';
    ctx.fillRect(5, 6, 2, 4);
  } else if (ability.id === 'sand') {
    ctx.fillRect(4, 6, 8, 2);
    ctx.fillRect(5, 8, 6, 2);
    ctx.fillRect(6, 10, 4, 2);
    ctx.fillRect(6, 4, 4, 2);
  } else if (ability.id === 'plant') {
    ctx.fillRect(7, 7, 2, 5);
    ctx.fillRect(5, 5, 3, 3);
    ctx.fillRect(8, 4, 3, 3);
  } else if (ability.id === 'mist') {
    ctx.fillRect(4, 5, 8, 2);
    ctx.fillRect(3, 8, 10, 2);
    ctx.fillRect(5, 11, 6, 2);
  } else if (ability.id === 'mirror') {
    ctx.fillRect(5, 4, 6, 8);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(6, 5, 4, 6);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(7, 6, 2, 4);
  } else if (ability.id === 'sonic') {
    ctx.fillRect(4, 4, 8, 2);
    ctx.fillRect(4, 10, 8, 2);
    ctx.fillRect(6, 6, 4, 4);
  } else if (ability.id === 'comet') {
    ctx.fillRect(5, 5, 6, 6);
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(6, 6, 4, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(5, 5, 6, 1);
    ctx.fillRect(5, 10, 6, 1);
  } else if (ability.id === 'smoke') {
    ctx.fillRect(4, 4, 4, 4);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(8, 8, 4, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(6, 6, 4, 4);
  } else if (ability.id === 'combustion') {
    // 第三の眼（額の眼モチーフ）
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(4, 6, 8, 4);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(5, 5, 6, 6);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(6, 6, 4, 4);
    ctx.fillStyle = '#09090B';
    ctx.fillRect(7, 7, 2, 2);
  } else if (ability.id === 'avatar') {
    // 蒼白の矢モチーフ（アバター状態）
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 3, 2, 6);
    ctx.fillRect(5, 8, 6, 2);
    ctx.fillRect(6, 10, 4, 2);
    ctx.fillRect(7, 12, 2, 1);
  } else if (ability.id === 'spirit') {
    // 光闇の双霊環（ラーヴァ＆ヴァートゥ）
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(4, 5, 5, 5);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(7, 6, 5, 5);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 7, 2, 2);
  } else if (ability.id === 'cosmic') {
    // 黄金の星冠＋七輪コア
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(4, 4, 8, 2);
    ctx.fillRect(4, 10, 8, 2);
    ctx.fillRect(4, 4, 2, 8);
    ctx.fillRect(10, 4, 2, 8);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 3, 2, 10);
    ctx.fillRect(3, 7, 10, 2);
  } else if (ability.id === 'ice') {
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 3, 2, 10);
    ctx.fillRect(3, 7, 10, 2);
    ctx.fillRect(5, 5, 2, 2);
    ctx.fillRect(9, 5, 2, 2);
    ctx.fillRect(5, 9, 2, 2);
    ctx.fillRect(9, 9, 2, 2);
  } else if (ability.id === 'gravity') {
    ctx.fillStyle = '#09090B';
    ctx.fillRect(6, 6, 4, 4);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(4, 7, 8, 2);
    ctx.fillRect(7, 4, 2, 8);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(5, 5, 2, 2);
    ctx.fillRect(9, 9, 2, 2);
  } else if (ability.id === 'void') {
    ctx.fillStyle = '#09090B';
    ctx.fillRect(5, 5, 6, 6);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(4, 6, 2, 4);
    ctx.fillRect(10, 6, 2, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 4, 2, 8);
  } else if (ability.id === 'poison') {
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(5, 6, 6, 6);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(6, 4, 2, 2);
    ctx.fillRect(9, 5, 2, 2);
    ctx.fillRect(7, 8, 2, 2);
  } else if (ability.id === 'crystal') {
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(7, 3, 2, 10);
    ctx.fillRect(5, 5, 6, 6);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(6, 6, 2, 3);
  } else {
    ctx.fillRect(8, 3, 2, 4);
    ctx.fillRect(6, 6, 5, 2);
    ctx.fillRect(6, 8, 2, 4);
    ctx.fillRect(5, 11, 2, 2);
  }

  if (isUlt) {
    // Corner golden spark stars indicating Ultimate scroll
    ctx.fillStyle = '#FDE047';
    ctx.fillRect(1, 1, 2, 2);
    ctx.fillRect(13, 1, 2, 2);
    ctx.fillRect(1, 13, 2, 2);
    ctx.fillRect(13, 13, 2, 2);
  }

  return canvas;
}

/** Creates a golden 16x16 pixel-art icon for the Elemental Gacha Scroll item */
export function createGachaIconCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, 16, 16);

  // Deep royal frame
  ctx.fillStyle = '#3B0764';
  ctx.fillRect(2, 2, 12, 12);
  // Gold ornate border
  ctx.fillStyle = '#F59E0B';
  ctx.fillRect(2, 2, 12, 1);
  ctx.fillRect(2, 13, 12, 1);
  ctx.fillRect(2, 2, 1, 12);
  ctx.fillRect(13, 2, 1, 12);
  // Highlight corners
  ctx.fillStyle = '#FEF08A';
  ctx.fillRect(1, 1, 2, 2);
  ctx.fillRect(13, 1, 2, 2);
  ctx.fillRect(1, 13, 2, 2);
  ctx.fillRect(13, 13, 2, 2);
  // Inner mystic gem background
  ctx.fillStyle = '#6D28D9';
  ctx.fillRect(4, 4, 8, 8);
  // Four-point golden star emblem
  ctx.fillStyle = '#FDE047';
  ctx.fillRect(7, 3, 2, 10);
  ctx.fillRect(3, 7, 10, 2);
  ctx.fillRect(6, 6, 4, 4);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(7, 7, 2, 2);

  return canvas;
}

/** Creates a distinct 16x16 Minecraft-style pixel-art weapon icon for each elemental role */
export function createWeaponIconCanvas(ability: AbilityDefinition): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, 16, 16);

  if (ability.id === 'fire') {
    // 烈火の双節棍 (Blazing twin-section rod / flame glaive)
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(3, 10, 2, 4);
    ctx.fillRect(11, 2, 2, 4);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(4, 8, 3, 3);
    ctx.fillRect(9, 5, 3, 3);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(2, 11, 2, 3);
    ctx.fillRect(12, 1, 2, 3);
    // Glowing flame chain connecting both handles
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(6, 7, 2, 2);
    ctx.fillRect(7, 6, 2, 2);
    ctx.fillRect(8, 5, 1, 1);
  } else if (ability.id === 'water') {
    // 蒼氷の長薙刀 (Glacial curved naginata)
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 9; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(9, 3, 4, 2);
    ctx.fillRect(10, 2, 4, 2);
    ctx.fillRect(12, 1, 3, 2);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(11, 1, 3, 1);
    ctx.fillRect(13, 2, 2, 2);
    ctx.fillRect(9, 5, 2, 2);
  } else if (ability.id === 'earth') {
    // 岩鋼の大戦槌 (Colossal jade-veined warhammer)
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(6, 2, 7, 6);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(7, 1, 6, 6);
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(5, 3, 2, 4);
    ctx.fillRect(12, 3, 2, 4);
    // Glowing jade inlay stripe
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 3, 5, 2);
  } else if (ability.id === 'air') {
    // 旋風の羽棍 (Airbender winged glider staff)
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 12; i++) {
      ctx.fillRect(2 + i, 13 - i, 1, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(5, 3, 6, 2);
    ctx.fillRect(4, 4, 3, 2);
    ctx.fillRect(10, 5, 2, 5);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(6, 2, 5, 2);
    ctx.fillRect(11, 6, 2, 4);
    ctx.fillRect(13, 1, 2, 2);
  } else if (ability.id === 'magma') {
    // 溶岩の巨斧
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 9; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(7, 1, 7, 6);
    ctx.fillRect(9, 6, 5, 2);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(10, 2, 3, 4);
  } else if (ability.id === 'metal') {
    // 鋼鉄の双鎌刃
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(7, 2, 6, 2);
    ctx.fillRect(11, 3, 3, 5);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(8, 1, 5, 1);
  } else if (ability.id === 'blood') {
    // 緋月の曲刀
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(2, 12, 3, 2);
    ctx.fillRect(4, 10, 2, 2);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(5, 7, 3, 3);
    ctx.fillRect(7, 4, 4, 3);
    ctx.fillRect(10, 2, 4, 3);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(9, 1, 5, 2);
  } else if (ability.id === 'sand') {
    // 砂風の円月刃
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 5; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(7, 2, 6, 6);
    ctx.fillStyle = '#0B0E14';
    ctx.fillRect(9, 4, 2, 2);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(8, 1, 5, 2);
  } else if (ability.id === 'plant') {
    // 翠蔓の護杖槍
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 10; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(9, 2, 5, 5);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(11, 1, 3, 3);
    ctx.fillRect(8, 5, 2, 2);
  } else if (ability.id === 'mist') {
    // 霧隠の扇刃
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(4, 11, 3, 3);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(5, 6, 7, 5);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(7, 3, 6, 5);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(10, 2, 3, 3);
  } else if (ability.id === 'mirror') {
    // 円鏡の護輪
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(4, 4, 8, 8);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(5, 5, 6, 6);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 7, 2, 2);
  } else if (ability.id === 'sonic') {
    // 鳴弦の笛戟
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 9; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(9, 2, 4, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(11, 1, 3, 2);
  } else if (ability.id === 'comet') {
    // 彗星の星杖
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(8, 2, 6, 6);
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(9, 3, 4, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(10, 1, 2, 2);
  } else if (ability.id === 'smoke') {
    // 焔舞の双環
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(3, 7, 6, 6);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(7, 3, 6, 6);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(6, 6, 4, 4);
  } else if (ability.id === 'combustion') {
    // 爆印の鉄甲
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(4, 9, 8, 5);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(4, 3, 2, 7);
    ctx.fillRect(7, 1, 2, 9);
    ctx.fillRect(10, 3, 2, 7);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(7, 10, 2, 2);
    ctx.fillRect(7, 2, 2, 2);
  } else if (ability.id === 'avatar') {
    // 四元の大杖（滑空杖＋蒼白コア）
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 11; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(6, 3, 8, 2);
    ctx.fillRect(10, 2, 2, 8);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(10, 2, 4, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(11, 1, 3, 3);
  } else if (ability.id === 'spirit') {
    // 霊界の双灯扇
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(7, 8, 2, 6);
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(2, 4, 6, 6);
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(8, 4, 6, 6);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(6, 5, 4, 4);
  } else if (ability.id === 'cosmic') {
    // 星環の聖杖
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 10; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(8, 2, 6, 2);
    ctx.fillRect(8, 6, 6, 2);
    ctx.fillRect(8, 2, 2, 6);
    ctx.fillRect(12, 2, 2, 6);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(10, 4, 2, 2);
  } else if (ability.id === 'ice') {
    // 氷晶の大剣
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(2, 12, 3, 2);
    ctx.fillRect(4, 10, 2, 2);
    ctx.fillStyle = ability.accentHex;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(5 + i, 9 - i, 3, 3);
    }
    ctx.fillStyle = ability.coreHex;
    for (let i = 0; i < 6; i++) {
      ctx.fillRect(6 + i, 8 - i, 2, 2);
    }
  } else if (ability.id === 'gravity') {
    // 星引の戦鎚
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(6, 2, 8, 6);
    ctx.fillStyle = '#09090B';
    ctx.fillRect(8, 4, 4, 2);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(9, 3, 2, 4);
  } else if (ability.id === 'void') {
    // 虚空の裂刃
    ctx.fillStyle = ability.darkHex;
    ctx.fillRect(2, 12, 3, 2);
    ctx.fillStyle = '#09090B';
    for (let i = 0; i < 9; i++) {
      ctx.fillRect(4 + i, 10 - i, 3, 2);
    }
    ctx.fillStyle = ability.coreHex;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(5 + i, 9 - i, 1, 2);
    }
  } else if (ability.id === 'poison') {
    // 毒蛇の曲鎌
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(3 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(7, 2, 6, 3);
    ctx.fillRect(11, 4, 3, 4);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(8, 1, 5, 1);
  } else if (ability.id === 'crystal') {
    // 紅晶の刺槍
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 9; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(9, 1, 5, 5);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(11, 2, 2, 2);
  } else {
    // 紫電の短戟 (Lightning twin-pronged conductive sai/halberd)
    ctx.fillStyle = ability.darkHex;
    for (let i = 0; i < 6; i++) {
      ctx.fillRect(2 + i, 13 - i, 2, 2);
    }
    ctx.fillStyle = ability.accentHex;
    ctx.fillRect(6, 6, 5, 2);
    ctx.fillRect(8, 4, 2, 5);
    // Twin prongs & center bolt blade
    ctx.fillStyle = ability.secondaryHex;
    ctx.fillRect(8, 2, 2, 4);
    ctx.fillRect(11, 3, 2, 4);
    ctx.fillRect(9, 1, 4, 2);
    ctx.fillStyle = ability.coreHex;
    ctx.fillRect(12, 1, 3, 2);
    ctx.fillRect(10, 4, 2, 2);
  }

  return canvas;
}

/** Converts a Canvas into a crisp pixelated Three.js Texture */
export function canvasToMinecraftTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Converts a Canvas into PNG Uint8Array for bundling inside JSZip archives */
export async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('PNG生成に失敗しました'));
        return;
      }
      blob
        .arrayBuffer()
        .then((buf) => resolve(new Uint8Array(buf)))
        .catch(reject);
    }, 'image/png');
  });
}

/** Creates a subtle Minecraft-style ground stone arena CanvasTexture */
export function createArenaFloorTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(9001);

  ctx.fillStyle = '#151A24';
  ctx.fillRect(0, 0, size, size);

  // Subtle carved basalt block grid
  const cell = 16;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const shade = 19 + Math.floor(rand() * 8);
      ctx.fillStyle = `rgb(${shade}, ${shade + 4}, ${shade + 12})`;
      ctx.fillRect(x, y, cell, cell);
      ctx.strokeStyle = 'rgba(255,255,255,0.035)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

/** Generates pack_icon.png (128x128) for both Behavior Pack and Resource Pack */
export function createPackIconCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0B0E14';
  ctx.fillRect(0, 0, 128, 128);

  // 4-element quadrant crest + center lightning diamond
  ctx.fillStyle = '#EA580C';
  ctx.fillRect(14, 14, 46, 46);
  ctx.fillStyle = '#0284C7';
  ctx.fillRect(68, 14, 46, 46);
  ctx.fillStyle = '#CA8A04';
  ctx.fillRect(14, 68, 46, 46);
  ctx.fillStyle = '#14B8A6';
  ctx.fillRect(68, 68, 46, 46);

  // Inner dark frame
  ctx.fillStyle = '#0B0E14';
  ctx.fillRect(36, 36, 56, 56);

  // Lightning diamond core
  ctx.fillStyle = '#6366F1';
  ctx.fillRect(46, 46, 36, 36);
  ctx.fillStyle = '#FEF08A';
  ctx.fillRect(58, 50, 12, 28);
  ctx.fillRect(50, 58, 28, 12);

  // Outer pixel border
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 120, 120);

  return canvas;
}

/**
 * Generates a 64x64 pixel-art texture for the elemental:training_dummy entity.
 * Quadrants:
 *  - top-left  (0..31,  0..31): primary   (warm oak wood post & crossbar)
 *  - top-right (32..63, 0..31): secondary (burlap / straw canvas body & head)
 *  - bot-left  (0..31, 32..63): core      (red/cream bullseye target plate)
 *  - bot-right (32..63,32..63): dark      (dark spruce base & iron brackets)
 */
export function createTrainingDummyTextureCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const rand = seededRand(4242);

  // Primary (0..31, 0..31): oak wood grain
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const grain = Math.sin(x * 0.55) * 10 + (rand() - 0.5) * 18;
      const r = clampByte(166 + grain);
      const g = clampByte(120 + grain * 0.78);
      const b = clampByte(70 + grain * 0.55);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.fillStyle = 'rgba(92,58,28,0.45)';
  ctx.fillRect(6, 0, 2, 32);
  ctx.fillRect(20, 0, 2, 32);

  // Secondary (32..63, 0..31): burlap canvas weave
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const weave = ((x + y) % 4 === 0 ? 10 : -8) + (rand() - 0.5) * 14;
      const r = clampByte(218 + weave);
      const g = clampByte(192 + weave * 0.9);
      const b = clampByte(142 + weave * 0.8);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(32 + x, y, 2, 2);
    }
  }
  // Subtle stitched seam
  ctx.fillStyle = 'rgba(130,96,52,0.55)';
  ctx.fillRect(32, 24, 32, 2);
  ctx.fillRect(46, 0, 2, 32);

  // Core (0..31, 32..63): crisp bullseye target plate
  ctx.fillStyle = '#F5EAD0';
  ctx.fillRect(0, 32, 32, 32);
  ctx.fillStyle = '#DC2626';
  ctx.fillRect(2, 34, 28, 28);
  ctx.fillStyle = '#F5EAD0';
  ctx.fillRect(6, 38, 20, 20);
  ctx.fillStyle = '#DC2626';
  ctx.fillRect(10, 42, 12, 12);
  ctx.fillStyle = '#FDE047';
  ctx.fillRect(13, 45, 6, 6);
  ctx.fillStyle = '#991B1B';
  ctx.fillRect(0, 32, 32, 2);
  ctx.fillRect(0, 62, 32, 2);
  ctx.fillRect(0, 32, 2, 32);
  ctx.fillRect(30, 32, 2, 32);

  // Dark (32..63, 32..63): dark spruce / iron brackets
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const n = (rand() - 0.5) * 18;
      const r = clampByte(72 + n);
      const g = clampByte(56 + n * 0.85);
      const b = clampByte(44 + n * 0.75);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(32 + x, 32 + y, 2, 2);
    }
  }
  ctx.fillStyle = '#94A3B8';
  ctx.fillRect(34, 34, 4, 4);
  ctx.fillRect(58, 34, 4, 4);
  ctx.fillRect(34, 58, 4, 4);
  ctx.fillRect(58, 58, 4, 4);

  return canvas;
}

/**
 * Generates a 64x64 pixel-art texture for the destructible elemental:scarecrow entity.
 * Quadrants:
 *  - top-left  (0..31,  0..31): primary   (golden straw & hay coat)
 *  - top-right (32..63, 0..31): secondary (carved pumpkin orange head)
 *  - bot-left  (0..31, 32..63): core      (glowing golden lantern eyes / blessing ribbon)
 *  - bot-right (32..63,32..63): dark      (dark oak post & wide-brim hat)
 */
export function createScarecrowTextureCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const rand = seededRand(7741);

  // Primary (0..31, 0..31): golden straw weave
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const n = (rand() - 0.5) * 26;
      const stripe = y % 6 === 0 ? 18 : x % 8 === 0 ? -12 : 0;
      const r = clampByte(218 + stripe + n);
      const g = clampByte(178 + stripe * 0.85 + n * 0.85);
      const b = clampByte(72 + stripe * 0.5 + n * 0.6);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.fillStyle = '#92400E';
  ctx.fillRect(0, 14, 32, 2);
  ctx.fillRect(0, 26, 32, 2);

  // Secondary (32..63, 0..31): carved pumpkin orange
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const rib = x % 8 === 0 ? -24 : 10;
      const n = (rand() - 0.5) * 16;
      const r = clampByte(234 + rib + n);
      const g = clampByte(120 + rib * 0.7 + n * 0.7);
      const b = clampByte(22 + n * 0.5);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(32 + x, y, 2, 2);
    }
  }
  // Smiling jack-o-lantern accents
  ctx.fillStyle = '#FEF08A';
  ctx.fillRect(38, 10, 6, 4);
  ctx.fillRect(52, 10, 6, 4);
  ctx.fillRect(40, 20, 16, 4);
  ctx.fillStyle = '#451A03';
  ctx.fillRect(44, 20, 4, 2);
  ctx.fillRect(50, 22, 4, 2);

  // Core (0..31, 32..63): glowing blessing charm / golden ribbon
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const d = Math.hypot(x - 16, y - 16);
      const glow = Math.max(0, 1 - d / 18);
      const r = clampByte(245 + glow * 10);
      const g = clampByte(188 + glow * 62);
      const b = clampByte(32 + glow * 180);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, 32 + y, 2, 2);
    }
  }
  ctx.fillStyle = '#DC2626';
  ctx.fillRect(0, 32, 32, 3);
  ctx.fillRect(0, 61, 32, 3);
  ctx.fillStyle = '#FEF08A';
  ctx.fillRect(13, 45, 6, 6);

  // Dark (32..63, 32..63): dark spruce post & witch hat
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const n = (rand() - 0.5) * 18;
      const r = clampByte(66 + n);
      const g = clampByte(44 + n * 0.8);
      const b = clampByte(32 + n * 0.7);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(32 + x, 32 + y, 2, 2);
    }
  }
  ctx.fillStyle = '#D97706';
  ctx.fillRect(32, 44, 32, 3);

  return canvas;
}

/**
 * Generates a 16x16 fully transparent PNG texture for the invisible
 * elemental:ranking_text hologram entity (only its floating nameTag renders).
 */
export function createRankingTextTextureCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 16, 16);
  return canvas;
}

/**
 * Generates a crisp 64x64 emissive quadrant atlas texture for the 3D voxel
 * floating label entities (elemental:label_pvp and elemental:label_1v1),
 * matching getRegionUvBounds:
 *   primary   (0..31,  0..31)
 *   secondary (32..63, 0..31)
 *   core      (0..31,  32..63)
 *   dark      (32..63, 32..63)
 */
export function createFloatingLabelTextureCanvas(
  kind: 'pvp' | '1v1' | '2v2' | 'kit' | 'language' | 'cosmetic' | 'kitinfo' | 'back'
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  const seedMap = {
    pvp: 0x505650,
    '1v1': 0x317631,
    '2v2': 0x327632,
    kit: 0x4b174b,
    language: 0x4c414e,
    cosmetic: 0x444543,
    kitinfo: 0x494e46,
    back: 0x424143,
  } as const;
  const rand = seededRand(seedMap[kind]);

  const paletteMap = {
    pvp: {
      primaryA: [220, 38, 38] as const,
      primaryB: [249, 115, 22] as const,
      secondaryA: [245, 158, 11] as const,
      secondaryB: [253, 224, 71] as const,
      coreCenter: '#FFFBEB',
      coreMid: '#FEF08A',
      coreEdge: '#F97316',
      coreBorder: '#DC2626',
      darkBase: [69, 10, 10] as const,
      darkHi: '#991B1B',
      rivet: '#FDE047',
    },
    '1v1': {
      primaryA: [2, 132, 199] as const,
      primaryB: [56, 189, 248] as const,
      secondaryA: [56, 189, 248] as const,
      secondaryB: [253, 224, 71] as const,
      coreCenter: '#FFFFFF',
      coreMid: '#E0F2FE',
      coreEdge: '#38BDF8',
      coreBorder: '#0284C7',
      darkBase: [8, 47, 73] as const,
      darkHi: '#0369A1',
      rivet: '#7DD3FC',
    },
    '2v2': {
      primaryA: [79, 70, 229] as const,
      primaryB: [239, 68, 68] as const,
      secondaryA: [245, 158, 11] as const,
      secondaryB: [253, 224, 71] as const,
      coreCenter: '#FFFFFF',
      coreMid: '#FEF3C7',
      coreEdge: '#F59E0B',
      coreBorder: '#B45309',
      darkBase: [30, 27, 75] as const,
      darkHi: '#3730A3',
      rivet: '#FCA5A5',
    },
    kit: {
      primaryA: [5, 150, 105] as const,
      primaryB: [52, 211, 153] as const,
      secondaryA: [245, 158, 11] as const,
      secondaryB: [253, 224, 71] as const,
      coreCenter: '#ECFDF5',
      coreMid: '#A7F3D0',
      coreEdge: '#10B981',
      coreBorder: '#047857',
      darkBase: [6, 78, 59] as const,
      darkHi: '#065F46',
      rivet: '#FDE047',
    },
    language: {
      primaryA: [109, 40, 217] as const,
      primaryB: [167, 139, 250] as const,
      secondaryA: [56, 189, 248] as const,
      secondaryB: [224, 242, 254] as const,
      coreCenter: '#FFFFFF',
      coreMid: '#DDD6FE',
      coreEdge: '#8B5CF6',
      coreBorder: '#5B21B6',
      darkBase: [46, 16, 101] as const,
      darkHi: '#5B21B6',
      rivet: '#BAE6FD',
    },
    cosmetic: {
      primaryA: [190, 24, 93] as const,
      primaryB: [244, 114, 182] as const,
      secondaryA: [245, 158, 11] as const,
      secondaryB: [254, 240, 138] as const,
      coreCenter: '#FFF1F2',
      coreMid: '#FBCFE8',
      coreEdge: '#EC4899',
      coreBorder: '#9D174D',
      darkBase: [80, 7, 36] as const,
      darkHi: '#9D174D',
      rivet: '#FDE047',
    },
    kitinfo: {
      primaryA: [217, 119, 6] as const,
      primaryB: [251, 191, 36] as const,
      secondaryA: [254, 240, 138] as const,
      secondaryB: [255, 251, 235] as const,
      coreCenter: '#FFFFFF',
      coreMid: '#FEF3C7',
      coreEdge: '#F59E0B',
      coreBorder: '#B45309',
      darkBase: [69, 26, 3] as const,
      darkHi: '#92400E',
      rivet: '#FEF08A',
    },
    back: {
      primaryA: [13, 148, 136] as const,
      primaryB: [45, 212, 191] as const,
      secondaryA: [103, 232, 249] as const,
      secondaryB: [207, 250, 254] as const,
      coreCenter: '#FFFFFF',
      coreMid: '#CCFBF1',
      coreEdge: '#14B8A6',
      coreBorder: '#0F766E',
      darkBase: [19, 78, 74] as const,
      darkHi: '#115E59',
      rivet: '#5EEAD4',
    },
  } as const;
  const palettes = paletteMap[kind];

  // Primary (0..31, 0..31): energetic beveled gradient
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const t = (x + y) / 62;
      const n = (rand() - 0.5) * 18;
      const r = clampByte(palettes.primaryA[0] * (1 - t) + palettes.primaryB[0] * t + n);
      const g = clampByte(palettes.primaryA[1] * (1 - t) + palettes.primaryB[1] * t + n);
      const b = clampByte(palettes.primaryA[2] * (1 - t) + palettes.primaryB[2] * t + n);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(0, 0, 32, 2);
  ctx.fillRect(0, 0, 2, 32);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(0, 30, 32, 2);
  ctx.fillRect(30, 0, 2, 32);

  // Secondary (32..63, 0..31): bright glowing crystalline accent
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const diag = Math.abs(x - y) < 8 ? 0.8 : (x + y) / 62;
      const n = (rand() - 0.5) * 16;
      const r = clampByte(palettes.secondaryA[0] * (1 - diag) + palettes.secondaryB[0] * diag + n);
      const g = clampByte(palettes.secondaryA[1] * (1 - diag) + palettes.secondaryB[1] * diag + n);
      const b = clampByte(palettes.secondaryA[2] * (1 - diag) + palettes.secondaryB[2] * diag + n);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(32 + x, y, 2, 2);
    }
  }
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.fillRect(32, 0, 32, 2);
  ctx.fillRect(32, 0, 2, 32);

  // Core (0..31, 32..63): ultra-bright radiant face for 3D letters
  ctx.fillStyle = palettes.coreBorder;
  ctx.fillRect(0, 32, 32, 32);
  ctx.fillStyle = palettes.coreEdge;
  ctx.fillRect(2, 34, 28, 28);
  ctx.fillStyle = palettes.coreMid;
  ctx.fillRect(4, 36, 24, 24);
  ctx.fillStyle = palettes.coreCenter;
  ctx.fillRect(8, 40, 16, 16);
  // Subtle sparkle pixels
  ctx.fillStyle = palettes.coreMid;
  ctx.fillRect(10, 42, 2, 2);
  ctx.fillRect(20, 50, 2, 2);

  // Dark (32..63, 32..63): forged obsidian frame slab with glowing corner rivets
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const n = (rand() - 0.5) * 14;
      const r = clampByte(palettes.darkBase[0] + n);
      const g = clampByte(palettes.darkBase[1] + n);
      const b = clampByte(palettes.darkBase[2] + n);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(32 + x, 32 + y, 2, 2);
    }
  }
  ctx.fillStyle = palettes.darkHi;
  ctx.fillRect(32, 32, 32, 2);
  ctx.fillRect(32, 62, 32, 2);
  ctx.fillRect(32, 32, 2, 32);
  ctx.fillRect(62, 32, 2, 32);
  ctx.fillStyle = palettes.rivet;
  ctx.fillRect(36, 36, 2, 2);
  ctx.fillRect(58, 36, 2, 2);
  ctx.fillRect(36, 58, 2, 2);
  ctx.fillRect(58, 58, 2, 2);

  return canvas;
}

export const UI_ICON_KINDS = [
  'pull1',
  'pull10',
  'lobby',
  'kit',
  'passive',
  'controls',
  'close',
  'back',
  'prefix',
  'killfx',
  'aura',
  'all_off',
  'all_auto',
  'tab_unlocked',
  'tab_locked',
  'tab_all',
  'lang_ja',
  'lang_en',
  'lang_zh',
  'lang_ko',
  'lang_es',
  'check',
  'custom',
  'dummy_spawn',
  'dummy_clear',
] as const;
export type UiIconKind = (typeof UI_ICON_KINDS)[number];

function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  color: string
) {
  ctx.fillStyle = color;
  ctx.fillRect(x + r, y, w - r * 2, h);
  ctx.fillRect(x, y + r, w, h - r * 2);
  ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
}

/**
 * Generates crisp 32x32 high-contrast pixel-art button icons for every
 * ActionFormData menu button in the exported Bedrock addon.
 */
export function createUiIconCanvas(kind: UiIconKind): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, 32, 32);

  const badge = (border: string, top: string, bot: string) => {
    fillRoundedRect(ctx, 1, 1, 30, 30, 4, '#020617');
    fillRoundedRect(ctx, 2, 2, 28, 28, 3, border);
    const g = ctx.createLinearGradient(0, 4, 0, 28);
    g.addColorStop(0, top);
    g.addColorStop(1, bot);
    ctx.fillStyle = g;
    ctx.fillRect(4, 4, 24, 24);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(4, 4, 24, 2);
  };

  const drawLangGlyph = (
    border: string,
    top: string,
    bot: string,
    glyph: string[],
    ox: number,
    oy: number,
    scale = 2,
    fg = '#FFFFFF'
  ) => {
    badge(border, top, bot);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    glyph.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) {
        if (row[rx] === '#') ctx.fillRect(ox + rx * scale + 1, oy + ry * scale + 1, scale, scale);
      }
    });
    ctx.fillStyle = fg;
    glyph.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) {
        if (row[rx] === '#') ctx.fillRect(ox + rx * scale, oy + ry * scale, scale, scale);
      }
    });
  };

  switch (kind) {
    case 'pull1': {
      badge('#38BDF8', '#1E3A8A', '#0F172A');
      // Four-point radiant cyan star
      ctx.fillStyle = '#0EA5E9';
      ctx.fillRect(14, 6, 4, 20);
      ctx.fillRect(6, 14, 20, 4);
      ctx.fillStyle = '#7DD3FC';
      ctx.fillRect(13, 9, 6, 14);
      ctx.fillRect(9, 13, 14, 6);
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(14, 14, 4, 4);
      ctx.fillRect(15, 7, 2, 18);
      ctx.fillRect(7, 15, 18, 2);
      break;
    }
    case 'pull10': {
      badge('#FACC15', '#78350F', '#2E1065');
      // Large golden burst star + two mini stars
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(14, 5, 4, 22);
      ctx.fillRect(5, 14, 22, 4);
      ctx.fillRect(10, 10, 12, 12);
      ctx.fillStyle = '#FDE047';
      ctx.fillRect(12, 8, 8, 16);
      ctx.fillRect(8, 12, 16, 8);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(14, 12, 4, 8);
      ctx.fillRect(12, 14, 8, 4);
      ctx.fillStyle = '#FEF08A';
      ctx.fillRect(6, 6, 3, 3);
      ctx.fillRect(23, 6, 3, 3);
      ctx.fillRect(6, 23, 3, 3);
      ctx.fillRect(23, 23, 3, 3);
      break;
    }
    case 'lobby': {
      badge('#34D399', '#065F46', '#064E3B');
      // Crisp house / sanctuary beacon silhouette
      ctx.fillStyle = '#A7F3D0';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(16 - i - 1, 7 + i, (i + 1) * 2, 2);
      }
      ctx.fillStyle = '#ECFDF5';
      ctx.fillRect(9, 15, 14, 10);
      ctx.fillStyle = '#047857';
      ctx.fillRect(14, 19, 4, 6);
      ctx.fillStyle = '#FDE047';
      ctx.fillRect(10, 17, 3, 3);
      ctx.fillRect(19, 17, 3, 3);
      break;
    }
    case 'kit': {
      badge('#10B981', '#065F46', '#0F172A');
      // Shield + bright blade emblem
      ctx.fillStyle = '#34D399';
      ctx.fillRect(8, 7, 16, 11);
      ctx.fillRect(10, 18, 12, 4);
      ctx.fillRect(13, 22, 6, 3);
      ctx.fillStyle = '#064E3B';
      ctx.fillRect(10, 9, 12, 8);
      ctx.fillRect(12, 17, 8, 4);
      ctx.fillStyle = '#FDE047';
      ctx.fillRect(15, 9, 2, 12);
      ctx.fillRect(11, 13, 10, 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(15, 9, 2, 2);
      break;
    }
    case 'passive': {
      badge('#A78BFA', '#4C1D95', '#1E1B4B');
      // Glowing amethyst rune diamond
      ctx.fillStyle = '#C4B5FD';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(16 - i, 7 + i, i * 2, 2);
        ctx.fillRect(16 - i, 23 - i, i * 2, 2);
      }
      ctx.fillStyle = '#8B5CF6';
      ctx.fillRect(12, 11, 8, 10);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(14, 12, 4, 4);
      ctx.fillStyle = '#FDE047';
      ctx.fillRect(15, 17, 2, 2);
      break;
    }
    case 'controls': {
      badge('#38BDF8', '#0C4A6E', '#0F172A');
      // Clean game controller glyph
      ctx.fillStyle = '#E0F2FE';
      ctx.fillRect(6, 11, 20, 10);
      ctx.fillRect(8, 9, 16, 14);
      ctx.fillStyle = '#0F172A';
      // D-pad
      ctx.fillRect(10, 13, 2, 6);
      ctx.fillRect(8, 15, 6, 2);
      // Action buttons
      ctx.fillStyle = '#F43F5E';
      ctx.fillRect(20, 13, 2, 2);
      ctx.fillStyle = '#FACC15';
      ctx.fillRect(22, 15, 2, 2);
      ctx.fillStyle = '#22C55E';
      ctx.fillRect(20, 17, 2, 2);
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(18, 15, 2, 2);
      break;
    }
    case 'close': {
      badge('#F43F5E', '#881337', '#4C0519');
      ctx.fillStyle = '#FFFFFF';
      for (let i = 0; i < 14; i++) {
        ctx.fillRect(9 + i, 9 + i, 3, 2);
        ctx.fillRect(20 - i, 9 + i, 3, 2);
      }
      break;
    }
    case 'back': {
      badge('#94A3B8', '#334155', '#1E293B');
      ctx.fillStyle = '#F8FAFC';
      // Left arrow
      ctx.fillRect(13, 14, 12, 4);
      for (let i = 0; i < 6; i++) {
        ctx.fillRect(8 + i, 14 - i, 3, 4 + i * 2);
      }
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(15, 15, 9, 2);
      break;
    }
    case 'prefix': {
      badge('#FACC15', '#78350F', '#451A03');
      // Royal golden crown
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(6, 18, 20, 5);
      ctx.fillRect(6, 11, 4, 7);
      ctx.fillRect(14, 8, 4, 10);
      ctx.fillRect(22, 11, 4, 7);
      ctx.fillStyle = '#FDE047';
      ctx.fillRect(8, 13, 16, 6);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(7, 10, 2, 2);
      ctx.fillRect(15, 7, 2, 2);
      ctx.fillRect(23, 10, 2, 2);
      ctx.fillStyle = '#38BDF8';
      ctx.fillRect(15, 19, 2, 2);
      break;
    }
    case 'killfx': {
      badge('#F472B6', '#9D174D', '#500724');
      // Explosive starburst / impact spark
      ctx.fillStyle = '#FBCFE8';
      ctx.fillRect(15, 5, 2, 22);
      ctx.fillRect(5, 15, 22, 2);
      for (let i = 0; i < 7; i++) {
        ctx.fillRect(9 + i, 9 + i, 2, 2);
        ctx.fillRect(21 - i, 9 + i, 2, 2);
      }
      ctx.fillStyle = '#FACC15';
      ctx.fillRect(12, 12, 8, 8);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(14, 14, 4, 4);
      break;
    }
    case 'aura': {
      badge('#4ADE80', '#166534', '#052E16');
      // Swirling halo rings
      ctx.fillStyle = '#86EFAC';
      ctx.fillRect(9, 8, 14, 2);
      ctx.fillRect(9, 22, 14, 2);
      ctx.fillRect(7, 10, 2, 12);
      ctx.fillRect(23, 10, 2, 12);
      ctx.fillStyle = '#BBF7D0';
      ctx.fillRect(11, 12, 10, 2);
      ctx.fillRect(11, 18, 10, 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(14, 14, 4, 4);
      ctx.fillRect(22, 6, 3, 3);
      ctx.fillRect(6, 22, 3, 3);
      break;
    }
    case 'all_off': {
      badge('#64748B', '#1E293B', '#0F172A');
      // Muted circle with slash
      ctx.fillStyle = '#94A3B8';
      ctx.fillRect(9, 8, 14, 2);
      ctx.fillRect(9, 22, 14, 2);
      ctx.fillRect(7, 10, 2, 12);
      ctx.fillRect(23, 10, 2, 12);
      ctx.fillStyle = '#F87171';
      for (let i = 0; i < 14; i++) {
        ctx.fillRect(9 + i, 21 - i, 3, 2);
      }
      break;
    }
    case 'all_auto': {
      badge('#22D3EE', '#0E7490', '#1E1B4B');
      // Magic sparkle wand
      ctx.fillStyle = '#E0F2FE';
      for (let i = 0; i < 12; i++) {
        ctx.fillRect(8 + i, 21 - i, 3, 3);
      }
      ctx.fillStyle = '#FDE047';
      ctx.fillRect(19, 6, 2, 8);
      ctx.fillRect(16, 9, 8, 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(19, 9, 2, 2);
      ctx.fillRect(8, 8, 3, 3);
      ctx.fillRect(22, 19, 2, 2);
      break;
    }
    case 'tab_unlocked': {
      badge('#34D399', '#065F46', '#052E16');
      // Open padlock / green unlocked icon
      ctx.fillStyle = '#D1FAE5';
      ctx.fillRect(11, 7, 10, 2);
      ctx.fillRect(11, 9, 2, 6);
      ctx.fillRect(19, 9, 2, 2);
      ctx.fillStyle = '#34D399';
      ctx.fillRect(9, 14, 14, 11);
      ctx.fillStyle = '#064E3B';
      ctx.fillRect(15, 17, 2, 5);
      break;
    }
    case 'tab_locked': {
      badge('#F59E0B', '#78350F', '#1C1917');
      // Closed amber padlock
      ctx.fillStyle = '#FDE68A';
      ctx.fillRect(11, 7, 10, 2);
      ctx.fillRect(11, 9, 2, 6);
      ctx.fillRect(19, 9, 2, 6);
      ctx.fillStyle = '#F59E0B';
      ctx.fillRect(9, 14, 14, 11);
      ctx.fillStyle = '#451A03';
      ctx.fillRect(15, 17, 2, 5);
      break;
    }
    case 'tab_all': {
      badge('#38BDF8', '#0369A1', '#0F172A');
      // Clean 2x2 grid
      ctx.fillStyle = '#E0F2FE';
      ctx.fillRect(8, 8, 6, 6);
      ctx.fillRect(18, 8, 6, 6);
      ctx.fillRect(8, 18, 6, 6);
      ctx.fillRect(18, 18, 6, 6);
      ctx.fillStyle = '#7DD3FC';
      ctx.fillRect(19, 9, 4, 4);
      ctx.fillRect(9, 19, 4, 4);
      break;
    }
    case 'check': {
      badge('#22C55E', '#14532D', '#052E16');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(7, 16, 4, 3);
      ctx.fillRect(9, 18, 4, 3);
      ctx.fillRect(11, 20, 4, 3);
      ctx.fillRect(13, 18, 4, 3);
      ctx.fillRect(15, 16, 4, 3);
      ctx.fillRect(17, 14, 4, 3);
      ctx.fillRect(19, 12, 4, 3);
      ctx.fillRect(21, 10, 4, 3);
      break;
    }
    case 'custom': {
      badge('#FBBF24', '#92400E', '#451A03');
      // Pencil / quill
      ctx.fillStyle = '#FEF08A';
      for (let i = 0; i < 10; i++) {
        ctx.fillRect(10 + i, 19 - i, 4, 4);
      }
      ctx.fillStyle = '#F87171';
      ctx.fillRect(20, 8, 4, 4);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(8, 22, 3, 3);
      ctx.fillStyle = '#FDE68A';
      ctx.fillRect(10, 21, 2, 2);
      break;
    }
    case 'dummy_spawn': {
      badge('#F59E0B', '#78350F', '#1E293B');
      // Target bullseye
      ctx.fillStyle = '#FEF3C7';
      ctx.fillRect(7, 7, 18, 18);
      ctx.fillStyle = '#EF4444';
      ctx.fillRect(9, 9, 14, 14);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(12, 12, 8, 8);
      ctx.fillStyle = '#EF4444';
      ctx.fillRect(14, 14, 4, 4);
      break;
    }
    case 'dummy_clear': {
      badge('#F87171', '#7F1D1D', '#1E293B');
      // Clean trash/clear glyph
      ctx.fillStyle = '#FECACA';
      ctx.fillRect(9, 8, 14, 3);
      ctx.fillRect(13, 6, 6, 2);
      ctx.fillRect(10, 12, 12, 13);
      ctx.fillStyle = '#7F1D1D';
      ctx.fillRect(12, 14, 2, 9);
      ctx.fillRect(15, 14, 2, 9);
      ctx.fillRect(18, 14, 2, 9);
      break;
    }
    case 'lang_ja':
      drawLangGlyph(
        '#F43F5E',
        '#9F1239',
        '#1E1B4B',
        [
          '..##..##..',
          '...#.#..#.',
          '...#.####.',
          '...#.#..#.',
          '#..#.#..#.',
          '.##..#..#.',
        ],
        6,
        10,
        2,
        '#FFF1F2'
      );
      break;
    case 'lang_en':
      drawLangGlyph(
        '#38BDF8',
        '#1E3A8A',
        '#0F172A',
        [
          '####.#..#.',
          '#....##.#.',
          '###..#.##.',
          '#....#..#.',
          '#....#..#.',
          '####.#..#.',
        ],
        6,
        10,
        2,
        '#F0F9FF'
      );
      break;
    case 'lang_zh':
      drawLangGlyph(
        '#F59E0B',
        '#B91C1C',
        '#7F1D1D',
        [
          '...#...',
          '.#####.',
          '.#.#.#.',
          '.#####.',
          '...#...',
          '...#...',
        ],
        9,
        10,
        2,
        '#FEF08A'
      );
      break;
    case 'lang_ko':
      drawLangGlyph(
        '#A78BFA',
        '#4338CA',
        '#1E1B4B',
        [
          '#..#..##..',
          '#.#..#..#.',
          '##...#..#.',
          '#.#..#..#.',
          '#..#.#..#.',
          '#..#..##..',
        ],
        6,
        10,
        2,
        '#F5F3FF'
      );
      break;
    case 'lang_es':
      drawLangGlyph(
        '#FACC15',
        '#B45309',
        '#7C2D12',
        [
          '####..###.',
          '#....#....',
          '###...##..',
          '#.......#.',
          '#....#..#.',
          '####..##..',
        ],
        6,
        10,
        2,
        '#FEFCE8'
      );
      break;
  }

  return canvas;
}

/**
 * Generates the 64x64 quadrant atlas texture for the Elemental Titan Raid Boss
 * (elemental:raid_boss) matching makeBedrockUvCube UV regions:
 *   TL (0..31,0..31)   primary   — molten crimson obsidian plates
 *   TR (32..63,0..31)  secondary — royal blazing gold armor trim
 *   BL (0..31,32..63)  core      — incandescent magma/solar core energy
 *   BR (32..63,32..63) dark      — charred ancient basalt frame
 */
export function createRaidBossTextureCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const rand = seededRand(0xb05519);

  // Primary TL: crimson-obsidian beveled armor
  for (let y = 0; y < 32; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const t = (x + y) / 62;
      const n = (rand() - 0.5) * 20;
      const r = Math.min(255, Math.max(0, Math.round(135 + t * 85 + n)));
      const g = Math.min(255, Math.max(0, Math.round(20 + t * 32 + n * 0.4)));
      const b = Math.min(255, Math.max(0, Math.round(28 + t * 18 + n * 0.4)));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.strokeStyle = '#FCA5A5';
  ctx.lineWidth = 1;
  ctx.strokeRect(1.5, 1.5, 29, 29);

  // Secondary TR: blazing ancient gold trim
  for (let y = 0; y < 32; y += 2) {
    for (let x = 32; x < 64; x += 2) {
      const t = ((x - 32) + y) / 62;
      const n = (rand() - 0.5) * 18;
      const r = Math.min(255, Math.max(0, Math.round(215 + t * 40 + n)));
      const g = Math.min(255, Math.max(0, Math.round(145 + t * 75 + n)));
      const b = Math.min(255, Math.max(0, Math.round(16 + t * 38 + n * 0.5)));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.fillStyle = '#FEF08A';
  ctx.fillRect(34, 4, 28, 2);
  ctx.fillRect(34, 26, 28, 2);

  // Core BL: glowing white-orange molten energy
  for (let y = 32; y < 64; y += 2) {
    for (let x = 0; x < 32; x += 2) {
      const d = Math.hypot(x - 16, y - 48) / 22;
      ctx.fillStyle = d < 0.35 ? '#FFFFFF' : d < 0.65 ? '#FEF08A' : d < 0.9 ? '#FB923C' : '#EA580C';
      ctx.fillRect(x, y, 2, 2);
    }
  }

  // Dark BR: charred basalt stone
  for (let y = 32; y < 64; y += 2) {
    for (let x = 32; x < 64; x += 2) {
      const n = (rand() - 0.5) * 14;
      const r = Math.min(255, Math.max(0, Math.round(30 + n)));
      const g = Math.min(255, Math.max(0, Math.round(22 + n)));
      const b = Math.min(255, Math.max(0, Math.round(34 + n)));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  ctx.fillStyle = '#991B1B';
  ctx.fillRect(36, 42, 24, 2);
  ctx.fillRect(36, 54, 24, 2);

  return canvas;
}
