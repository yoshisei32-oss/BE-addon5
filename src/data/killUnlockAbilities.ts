import type {
  AbilityDefinition,
  BedrockBone,
  BedrockCube,
  BonePose,
} from '../types/addon';

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
const easeInOutCubic = (t: number): number => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};

function makeBox(
  cx: number,
  cy: number,
  cz: number,
  w: number,
  h: number,
  d: number,
  region: BedrockCube['region'],
  opts?: Partial<Pick<BedrockCube, 'pivot' | 'rotation' | 'emissive'>>
): BedrockCube {
  return {
    origin: [cx - w / 2, cy - h / 2, cz - d / 2],
    size: [w, h, d],
    region,
    ...opts,
  };
}

function makeOctRing(
  radiusPx: number,
  yPx: number,
  zPx: number,
  thickPx: number,
  heightPx: number,
  region: BedrockCube['region'],
  vertical = false,
  emissive = true
): BedrockCube[] {
  const cubes: BedrockCube[] = [];
  const segLen = radiusPx * 0.86;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    if (vertical) {
      const x = Math.cos(a) * radiusPx;
      const y = yPx + Math.sin(a) * radiusPx;
      const deg = (a * 180) / Math.PI;
      cubes.push(
        makeBox(x, y, zPx, thickPx, segLen, heightPx, region, {
          pivot: [x, y, zPx],
          rotation: [0, 0, deg],
          emissive,
        })
      );
    } else {
      const x = Math.cos(a) * radiusPx;
      const z = zPx + Math.sin(a) * radiusPx;
      const deg = (-a * 180) / Math.PI;
      cubes.push(
        makeBox(x, yPx, z, thickPx, heightPx, segLen, region, {
          pivot: [x, yPx, z],
          rotation: [0, deg, 0],
          emissive,
        })
      );
    }
  }
  return cubes;
}

function makeMartialCasterPose(
  liftDeg: number,
  spreadDeg: number,
  phase: 'idle' | 'skill' | 'ult_charge' | 'ult_release',
  t: number
) {
  const p = clamp01(t);
  if (phase === 'idle') {
    const b = Math.sin(p * Math.PI * 2) * 3.5;
    return {
      leftArm: [-10 + b, 6, -12] as [number, number, number],
      rightArm: [-14 - b, -6, 12] as [number, number, number],
      torsoY: b * 0.01,
      torsoLean: 0,
    };
  }
  if (phase === 'skill') {
    const s = Math.sin(p * Math.PI);
    return {
      leftArm: [-62 * s, 14 * s, -spreadDeg * s * 0.65] as [number, number, number],
      rightArm: [-92 * s, -10 * s, spreadDeg * s * 0.65] as [number, number, number],
      torsoY: -0.05 * s,
      torsoLean: 10 * s,
    };
  }
  if (phase === 'ult_charge') {
    const e = easeInOutCubic(p);
    return {
      leftArm: [-liftDeg * e, 18 * e, -spreadDeg * e] as [number, number, number],
      rightArm: [-liftDeg * e, -18 * e, spreadDeg * e] as [number, number, number],
      torsoY: -0.08 * e,
      torsoLean: -12 * e,
    };
  }
  const e = easeOutCubic(p);
  return {
    leftArm: [-liftDeg + 52 * e, 8, -16] as [number, number, number],
    rightArm: [-liftDeg + 52 * e, -8, 16] as [number, number, number],
    torsoY: 0,
    torsoLean: 18 * e,
  };
}

/* ============================================================================
 * 16. 爆炎の型（Combustionbending — 第三の眼・超遠距離爆閃 / 50キル解放）
 * ============================================================================ */
const combustionSkillBones: BedrockBone[] = [
  {
    name: 'spark_orb',
    pivot: [0, 22, 16],
    cubes: [
      makeBox(0, 22, 16, 10, 10, 10, 'core', { emissive: true }),
      makeBox(0, 22, 16, 14, 4, 4, 'secondary', {
        pivot: [0, 22, 16],
        rotation: [0, 0, 45],
        emissive: true,
      }),
      makeBox(0, 22, 16, 14, 4, 4, 'secondary', {
        pivot: [0, 22, 16],
        rotation: [0, 0, -45],
        emissive: true,
      }),
    ],
  },
  {
    name: 'spark_ring',
    pivot: [0, 22, 16],
    cubes: makeOctRing(14, 22, 16, 2.8, 3.0, 'primary', true, true),
  },
];

const combustionUltBones: BedrockBone[] = [
  {
    // アバター伝説の「燃焼の第三の眼」の額紋＆瞳
    name: 'third_eye_seal',
    pivot: [0, 44, 18],
    cubes: [
      // 外枠（ひし形の額印）
      makeBox(0, 56, 18, 8, 8, 3, 'primary', {
        pivot: [0, 56, 18],
        rotation: [0, 0, 45],
        emissive: true,
      }),
      makeBox(0, 32, 18, 8, 8, 3, 'primary', {
        pivot: [0, 32, 18],
        rotation: [0, 0, 45],
        emissive: true,
      }),
      makeBox(-14, 44, 18, 12, 5, 3, 'dark', {
        pivot: [-14, 44, 18],
        rotation: [0, 0, 22],
      }),
      makeBox(14, 44, 18, 12, 5, 3, 'dark', {
        pivot: [14, 44, 18],
        rotation: [0, 0, -22],
      }),
      // 光る紅金の瞳と白熱核
      makeBox(0, 44, 18, 18, 9, 4, 'secondary', { emissive: true }),
      makeBox(0, 44, 19, 8, 8, 4.5, 'core', {
        pivot: [0, 44, 19],
        rotation: [0, 0, 45],
        emissive: true,
      }),
      makeBox(0, 44, 20.5, 4, 4, 2, 'dark'),
    ],
  },
  {
    name: 'eye_halo_outer',
    pivot: [0, 44, 22],
    cubes: makeOctRing(28, 44, 22, 3.6, 4.0, 'primary', true, true),
  },
  {
    name: 'eye_halo_inner',
    pivot: [0, 44, 26],
    cubes: makeOctRing(18, 44, 26, 2.8, 3.2, 'core', true, true),
  },
  {
    // 遠距離を貫く爆閃弾＋衝撃波カラー×3
    name: 'combustion_beam',
    pivot: [0, 24, 34],
    cubes: [
      makeBox(0, 24, 38, 12, 12, 32, 'core', { emissive: true }),
      ...makeOctRing(16, 24, 26, 3.2, 3.4, 'secondary', true, true),
      ...makeOctRing(22, 24, 42, 3.4, 3.6, 'primary', true, true),
      ...makeOctRing(13, 24, 58, 2.8, 3.0, 'core', true, true),
    ],
  },
];

const combustionWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      // 爆印の鉄甲（燃焼の第三の眼を刻んだ紅金の籠手爪）
      makeBox(0, 4, 0, 5.5, 8, 5.5, 'dark'),
      makeBox(0, 5.5, 2.8, 4, 4, 1.5, 'secondary', { emissive: true }),
      makeBox(0, 5.5, 3.4, 2, 2, 1.2, 'core', {
        pivot: [0, 5.5, 3.4],
        rotation: [0, 0, 45],
        emissive: true,
      }),
      makeBox(-2, 11.5, 0.5, 1.6, 9, 2.2, 'primary', { emissive: true }),
      makeBox(0, 12.5, 0.8, 1.8, 11, 2.4, 'core', { emissive: true }),
      makeBox(2, 11.5, 0.5, 1.6, 9, 2.2, 'primary', { emissive: true }),
    ],
  },
];

const combustionAbility: AbilityDefinition = {
  id: 'combustion',
  entitySkillId: 'elemental:combustion_pulse',
  entityUltId: 'elemental:combustion_beam',
  itemSkillId: 'elemental:combustion_skill_scroll',
  itemUltId: 'elemental:combustion_ult_scroll',
  nameJa: '爆炎',
  styleJa: '燃焼の型',
  avatarMotifJa: '第三の眼・遠距離爆閃（50キル解放）',
  descriptionJa:
    '累計50キルで解放される遠距離砲撃型。アバター伝説「燃焼の型」の第三の眼を頭上に開き、最大24m先の敵や着弾点を一気に吹き飛ばす。',
  accentHex: '#DC2626',
  secondaryHex: '#F97316',
  coreHex: '#FEF08A',
  darkHex: '#2B0A0A',
  ambientTintHex: '#1F0B0B',
  roleTag: 'combustion',
  bonusHpHearts: 13,
  weapon: {
    itemId: 'elemental:combustion_weapon',
    iconName: 'elemental_combustion_weapon',
    nameJa: '爆印の鉄甲',
    summaryJa: '第三の眼を宿した紅金の鉄甲。命中時に短い加速で間合いを整える。',
    attackDamage: 6,
    swingDelaySec: 0.15,
    swingCooldownSec: 0.55,
    onHitEffectId: 'speed',
    onHitDurationSec: 1.5,
    onHitAmplifier: 0,
    onHitKnockback: 0.55,
  },
  telegraphCueJa: '頭上に紅金の「第三の眼」と二重環が開き、空気が低く鳴り響く',
  skill: {
    id: 'combustion_pulse',
    nameJa: '焦熱の脈動',
    summaryJa: '照準方向へ13.5m飛ぶ燃焼光球を射出！ 着弾または命中地点で小爆発を起こして炎上(3秒)＆吹飛。',
    mechanicId: 'spark_shot',
    mechanicLabelJa: '遠距離・着弾爆散光球(13.5m)',
    mechanicDetailJa: '視点方向へ高速で飛び、敵かブロック接触で範囲爆破(半径3.2m)＆3秒炎上。',
    damage: 6,
    cooldownSec: 7.0,
    castTimeSec: 0.16,
    activeDurationSec: 0.72,
    travelDistance: 13.5,
    knockbackHorizontal: 1.45,
    knockbackVertical: 0.42,
    effectId: 'fire_resistance',
    effectDurationSec: 0,
    effectAmplifier: 0,
    hitbox: { width: 2.8, height: 2.4, depth: 2.8, offsetForward: 1.8, centerY: 1.4 },
    particleId: 'minecraft:basic_flame_particle',
    particleCount: 5,
    selfShakeIntensity: 0.25,
    selfShakeDurationSec: 0.2,
    selfSlowDurationSec: 0.2,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'combustion_beam',
    nameJa: '第三の眼・破滅光',
    summaryJa: '額の第三の眼から最大24m先まで飛ぶ超遠距離の爆閃弾を発射！ 命中地点・壁・終点で半径5mの大爆発。',
    mechanicId: 'third_eye_blast',
    mechanicLabelJa: '超遠距離・第三の眼爆閃(24m)',
    mechanicDetailJa: '照準(上下含む)に沿って24m直進し、初弾命中や着弾点で16dmg＆大衝撃波を叩き込む。',
    damage: 13,
    cooldownSec: 34,
    castTimeSec: 1.85,
    activeDurationSec: 1.35,
    travelDistance: 24.0,
    knockbackHorizontal: 2.6,
    knockbackVertical: 0.85,
    effectId: 'fire_resistance',
    effectDurationSec: 0,
    effectAmplifier: 0,
    hitbox: { width: 4.0, height: 3.4, depth: 4.4, offsetForward: 2.2, centerY: 1.8 },
    particleId: 'minecraft:basic_flame_particle',
    particleCount: 6,
    selfShakeIntensity: 0.42,
    selfShakeDurationSec: 0.5,
    selfSlowDurationSec: 0.4,
    selfSlowAmplifier: 1,
    followCasterDuringCharge: true,
    chargeOffsetForward: 0,
  },
  skillBones: combustionSkillBones,
  ultBones: combustionUltBones,
  weaponBones: combustionWeaponBones,
  evaluateWeaponPose: (_bone, t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return { rotation: [-46 * s, 14 * s, 0], position: [0, 1.5 * s, 4.5 * s] };
  },
  evaluateWeaponCasterPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      body: [0, -24 * s, 0],
      rightArm: [-88 * s - 10, -8 * s, 8 * s],
      leftArm: [18 * s, 10 * s, -12 * s],
      torsoY: -0.05 * s,
    };
  },
  evaluateWeaponFirstPersonPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      position: [-1.5 * s, 1.5 * s, 5 * s],
      rotation: [-32 * s, 16 * s, -8 * s],
    };
  },
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(120, 26, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const p = easeOutCubic(t);
    const fade = t < 0.84 ? 1 : Math.max(0, (1 - t) / 0.16);
    if (boneName === 'spark_orb') {
      return {
        position: [0, 0, p * 78],
        rotation: [t * 480, t * 320, 0],
        scale: [(0.9 + p * 0.45) * fade, (0.9 + p * 0.45) * fade, (0.9 + p * 0.45) * fade],
      };
    }
    return {
      position: [0, 0, p * 78],
      rotation: [0, 0, -t * 540],
      scale: [(0.75 + p * 0.9) * fade, (0.75 + p * 0.9) * fade, fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      if (boneName === 'third_eye_seal') {
        return {
          position: [0, (1 - p) * 14, 0],
          scale: [0.35 + p * 0.75, 0.35 + p * 0.75, 1],
        };
      }
      if (boneName === 'eye_halo_outer') {
        return {
          rotation: [0, 0, p * 280],
          scale: [1.4 - p * 0.45, 1.4 - p * 0.45, 1],
        };
      }
      if (boneName === 'eye_halo_inner') {
        return {
          rotation: [0, 0, -p * 360],
          scale: [1.3 - p * 0.35, 1.3 - p * 0.35, 1],
        };
      }
      return { scale: [0.01, 0.01, 0.01] };
    }
    const p = easeOutCubic(Math.min(1, t * 1.15));
    const fade = t < 0.88 ? 1 : Math.max(0, (1 - t) / 0.12);
    if (boneName === 'third_eye_seal') {
      return {
        scale: [1.15 * fade, 1.15 * fade, fade],
      };
    }
    if (boneName === 'eye_halo_outer') {
      return {
        rotation: [0, 0, t * 520],
        scale: [(1.0 + p * 0.65) * fade, (1.0 + p * 0.65) * fade, fade],
      };
    }
    if (boneName === 'eye_halo_inner') {
      return {
        rotation: [0, 0, -t * 720],
        scale: [(1.0 + p * 0.5) * fade, (1.0 + p * 0.5) * fade, fade],
      };
    }
    return {
      position: [0, 4, p * 140],
      rotation: [0, 0, t * 420],
      scale: [(0.95 + p * 0.65) * fade, (0.95 + p * 0.65) * fade, (0.9 + p * 0.4) * fade],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(t),
      scale: t < 0.86 ? 1 : 1.35,
      active: t >= 0.04 && t <= 0.96,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(Math.min(1, t * 1.08)),
      scale: t >= 0.78 ? 1.55 : 1.0,
      active: t >= 0.04 && t <= 0.96,
    };
  },
};

/* ============================================================================
 * 17. 輪廻の型（Avatar State — 四元素オービット＆超遠距離神光砲 / 100キル解放）
 * ============================================================================ */
const avatarSkillBones: BedrockBone[] = [
  {
    name: 'triad_fire',
    pivot: [-10, 24, 16],
    cubes: [
      makeBox(-10, 24, 16, 9, 9, 9, 'secondary', { emissive: true }),
      makeBox(-10, 24, 16, 5, 5, 5, 'core', { emissive: true }),
    ],
  },
  {
    name: 'triad_water',
    pivot: [10, 22, 22],
    cubes: makeOctRing(9, 22, 22, 2.5, 2.8, 'primary', true, true),
  },
  {
    name: 'triad_air',
    pivot: [0, 26, 28],
    cubes: makeOctRing(12, 26, 28, 2.4, 2.8, 'core', false, true),
  },
];

const avatarUltBones: BedrockBone[] = [
  {
    // アバター状態・火の環（赤金傾斜リング）
    name: 'ring_fire',
    pivot: [0, 26, 0],
    cubes: makeOctRing(30, 26, 0, 3.2, 3.4, 'secondary', false, true),
  },
  {
    // アバター状態・水の環（蒼水縦リング）
    name: 'ring_water',
    pivot: [0, 26, 0],
    cubes: makeOctRing(32, 26, 0, 3.2, 3.4, 'primary', true, true),
  },
  {
    // アバター状態・土の環（浮遊岩塊オービット）
    name: 'ring_earth',
    pivot: [0, 26, 0],
    cubes: [
      makeBox(-34, 26, 0, 8, 8, 8, 'dark'),
      makeBox(34, 26, 0, 8, 8, 8, 'dark'),
      makeBox(0, 26, -34, 8, 8, 8, 'secondary', { emissive: true }),
      makeBox(0, 26, 34, 8, 8, 8, 'dark'),
      makeBox(-24, 34, 24, 6, 6, 6, 'secondary', { emissive: true }),
      makeBox(24, 18, -24, 6, 6, 6, 'primary', { emissive: true }),
    ],
  },
  {
    // アバター状態・風の環（純白神光リング）
    name: 'ring_air',
    pivot: [0, 26, 0],
    cubes: makeOctRing(25, 26, 0, 2.8, 3.0, 'core', true, true),
  },
  {
    // 解放時の「蒼白の矢」＝遠距離貫通・神光ランス
    name: 'spirit_arrow_lance',
    pivot: [0, 26, 26],
    cubes: [
      makeBox(0, 26, 40, 11, 11, 56, 'core', { emissive: true }),
      // 先端の矢じり（アバターの額の矢モチーフ！）
      makeBox(0, 26, 74, 22, 6, 18, 'primary', { emissive: true }),
      makeBox(-12, 26, 66, 8, 5, 18, 'primary', {
        pivot: [-12, 26, 66],
        rotation: [0, -28, 0],
        emissive: true,
      }),
      makeBox(12, 26, 66, 8, 5, 18, 'primary', {
        pivot: [12, 26, 66],
        rotation: [0, 28, 0],
        emissive: true,
      }),
      ...makeOctRing(18, 26, 34, 3.2, 3.6, 'secondary', true, true),
    ],
  },
];

const avatarWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      // 四元の大杖（アバターの滑空杖＆蒼白コア）
      makeBox(0, 10, 0, 2.2, 24, 2.2, 'dark'),
      makeBox(-5.5, 17, 0, 9, 2.2, 1.4, 'secondary', {
        pivot: [-5.5, 17, 0],
        rotation: [0, 0, -18],
        emissive: true,
      }),
      makeBox(5.5, 17, 0, 9, 2.2, 1.4, 'secondary', {
        pivot: [5.5, 17, 0],
        rotation: [0, 0, 18],
        emissive: true,
      }),
      makeBox(0, 22, 0, 5.2, 5.2, 5.2, 'primary', { emissive: true }),
      makeBox(0, 22, 0, 3.2, 3.2, 3.2, 'core', {
        pivot: [0, 22, 0],
        rotation: [0, 45, 45],
        emissive: true,
      }),
    ],
  },
];

const avatarAbility: AbilityDefinition = {
  id: 'avatar',
  entitySkillId: 'elemental:avatar_triad',
  entityUltId: 'elemental:avatar_convergence',
  itemSkillId: 'elemental:avatar_skill_scroll',
  itemUltId: 'elemental:avatar_ult_scroll',
  nameJa: '輪廻',
  styleJa: '輪廻の型',
  avatarMotifJa: 'アバター状態・四元素神光（100キル解放）',
  descriptionJa:
    '累計100キルで解放される伝説の最終役職。浮遊しながら火・水・土・風の四元素環を纏い、最大28m先まで貫く蒼白の神光ランスを放つ。',
  accentHex: '#38BDF8',
  secondaryHex: '#F59E0B',
  coreHex: '#F0F9FF',
  darkHex: '#0F172A',
  ambientTintHex: '#0B1A2E',
  roleTag: 'avatar',
  bonusHpHearts: 15,
  weapon: {
    itemId: 'elemental:avatar_weapon',
    iconName: 'elemental_avatar_weapon',
    nameJa: '四元の大杖',
    summaryJa: '滑空杖を模した輪廻の大杖。命中時に短い跳躍上昇を宿す。',
    attackDamage: 5,
    swingDelaySec: 0.15,
    swingCooldownSec: 0.54,
    onHitEffectId: 'jump_boost',
    onHitDurationSec: 2,
    onHitAmplifier: 1,
    onHitKnockback: 0.55,
  },
  telegraphCueJa: '術者が静かに浮遊し、火・水・土・風の四元素の環が身体を包み回転する',
  skill: {
    id: 'avatar_triad',
    nameJa: '四元の連弾',
    summaryJa: '最大16m先へ火→水→風の3連元素弾を連続射出！ 炎上・吹飛・打上の3連続コンボで遠距離から制圧する。',
    mechanicId: 'element_triad',
    mechanicLabelJa: '遠距離・3連元素弾(16m)',
    mechanicDetailJa: '照準方向へ①火弾(2秒炎上)→②水弾(押出)→③風弾(打上)を高速連射する。',
    damage: 3,
    cooldownSec: 7.5,
    castTimeSec: 0.14,
    activeDurationSec: 0.92,
    travelDistance: 16.0,
    knockbackHorizontal: 1.25,
    knockbackVertical: 0.62,
    effectId: 'speed',
    effectDurationSec: 0,
    effectAmplifier: 0,
    hitbox: { width: 2.6, height: 2.2, depth: 2.8, offsetForward: 1.8, centerY: 1.45 },
    particleId: 'minecraft:endrod',
    particleCount: 5,
    selfShakeIntensity: 0.2,
    selfShakeDurationSec: 0.22,
    selfSlowDurationSec: 0.15,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'avatar_convergence',
    nameJa: '神域・四元素破',
    summaryJa: '四元素の環を纏って浮遊後、照準方向へ28m貫通する蒼白の神光ランスを発射！ 終着点で全方位の聖爆発を起こす。',
    mechanicId: 'avatar_state_lance',
    mechanicLabelJa: '四元素浮遊＋28m貫通神光砲',
    mechanicDetailJa: '照準(上下含む)へ28m貫通し軌道上の敵を全弾ヒット＆打上。着弾/終点で12dmgの神光爆発。',
    damage: 7,
    cooldownSec: 36,
    castTimeSec: 2.0,
    activeDurationSec: 1.9,
    travelDistance: 28.0,
    knockbackHorizontal: 2.4,
    knockbackVertical: 0.95,
    effectId: 'speed',
    effectDurationSec: 0,
    effectAmplifier: 0,
    hitbox: { width: 4.4, height: 3.6, depth: 5.5, offsetForward: 2.4, centerY: 1.85 },
    particleId: 'minecraft:endrod',
    particleCount: 6,
    selfShakeIntensity: 0.38,
    selfShakeDurationSec: 0.55,
    selfSlowDurationSec: 0.25,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: true,
    chargeOffsetForward: 0,
  },
  skillBones: avatarSkillBones,
  ultBones: avatarUltBones,
  weaponBones: avatarWeaponBones,
  evaluateWeaponPose: (_bone, t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return { rotation: [-40 * s, 26 * s, 10 * s], position: [0, 2 * s, 3 * s] };
  },
  evaluateWeaponCasterPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      body: [0, -20 * s, 0],
      rightArm: [-78 * s - 12, -16 * s, 12 * s],
      leftArm: [-24 * s, 14 * s, -18 * s],
      torsoY: -0.04 * s,
    };
  },
  evaluateWeaponFirstPersonPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      position: [-2 * s, 2.5 * s, 4 * s],
      rotation: [-34 * s, 28 * s, -14 * s],
    };
  },
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(118, 38, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const delay = boneName === 'triad_fire' ? 0 : boneName === 'triad_water' ? 0.18 : 0.36;
    const lt = clamp01((t - delay) / 0.62);
    const fade = lt > 0.02 && lt < 0.96 ? 1 : 0.04;
    const p = easeOutCubic(lt);
    return {
      position: [
        boneName === 'triad_fire' ? (1 - p) * 10 : boneName === 'triad_water' ? -(1 - p) * 10 : 0,
        Math.sin(lt * Math.PI) * 5,
        p * 90,
      ],
      rotation: [lt * 420, lt * 360, lt * 240],
      scale: [fade, fade, fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      const scaleIn = 0.4 + p * 0.72;
      if (boneName === 'ring_fire') {
        return { rotation: [24, p * 420, 12], scale: [scaleIn, scaleIn, scaleIn] };
      }
      if (boneName === 'ring_water') {
        return { rotation: [-18, p * 360, p * 260], scale: [scaleIn, scaleIn, scaleIn] };
      }
      if (boneName === 'ring_earth') {
        return { rotation: [p * 180, -p * 320, 16], scale: [scaleIn, scaleIn, scaleIn] };
      }
      if (boneName === 'ring_air') {
        return { rotation: [35, p * 520, -p * 340], scale: [scaleIn, scaleIn, scaleIn] };
      }
      return { scale: [0.01, 0.01, 0.01] };
    }
    const fade = t < 0.88 ? 1 : Math.max(0, (1 - t) / 0.12);
    const p = easeOutCubic(Math.min(1, t * 1.12));
    if (boneName === 'ring_fire') {
      return { rotation: [24, t * 620, 12], scale: [1.12 * fade, 1.12 * fade, 1.12 * fade] };
    }
    if (boneName === 'ring_water') {
      return { rotation: [-18, t * 520, t * 380], scale: [1.12 * fade, 1.12 * fade, 1.12 * fade] };
    }
    if (boneName === 'ring_earth') {
      return { rotation: [t * 240, -t * 480, 16], scale: [1.12 * fade, 1.12 * fade, 1.12 * fade] };
    }
    if (boneName === 'ring_air') {
      return { rotation: [35, t * 720, -t * 480], scale: [1.12 * fade, 1.12 * fade, 1.12 * fade] };
    }
    return {
      position: [0, 0, p * 165],
      rotation: [0, 0, t * 360],
      scale: [(0.95 + p * 0.45) * fade, (0.95 + p * 0.45) * fade, (1.0 + p * 0.35) * fade],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    const boltIdx = Math.min(2, Math.floor(t * 3));
    const boltT = (t * 3) - boltIdx;
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(boltT),
      scale: 1,
      active: t >= 0.03 && t <= 0.96,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(Math.min(1, t * 1.08)),
      scale: t >= 0.84 ? 1.55 : 1.05,
      active: t >= 0.04 && t <= 0.96,
    };
  },
};

// =============================================================================
// 500キル解放：霊界（ラーヴァ＆ヴァートゥ・調和の収束）
// =============================================================================
const spiritSkillBones: BedrockBone[] = [
  {
    name: 'spirit_wave_outer',
    pivot: [0, 22, 14],
    cubes: makeOctRing(18, 22, 14, 3.4, 3.8, 'primary', true, true),
  },
  {
    name: 'spirit_wave_inner',
    pivot: [0, 22, 14],
    cubes: [
      ...makeOctRing(11, 22, 14, 2.8, 3.0, 'secondary', true, true),
      makeBox(0, 22, 14, 6, 6, 12, 'core', { emissive: true }),
    ],
  },
];

const spiritUltBones: BedrockBone[] = [
  {
    // ラーヴァ（蒼白光）の霊環
    name: 'raava_ring',
    pivot: [0, 26, 0],
    cubes: [
      ...makeOctRing(30, 26, 0, 3.8, 4.0, 'secondary', true, true),
      makeBox(-28, 26, 0, 7, 7, 14, 'core', { emissive: true }),
      makeBox(28, 26, 0, 7, 7, 14, 'core', { emissive: true }),
    ],
  },
  {
    // ヴァートゥ（紫宵闇）の霊環
    name: 'vaatu_ring',
    pivot: [0, 26, 0],
    cubes: [
      ...makeOctRing(34, 26, 0, 3.6, 3.8, 'primary', false, true),
      makeBox(0, 26, -32, 7, 7, 10, 'dark', { emissive: true }),
      makeBox(0, 26, 32, 7, 7, 10, 'primary', { emissive: true }),
    ],
  },
  {
    // 調和の収束・双極霊光ビーム
    name: 'spirit_beam',
    pivot: [0, 26, 22],
    cubes: [
      makeBox(0, 26, 44, 12, 12, 64, 'core', { emissive: true }),
      makeBox(-9, 26, 42, 5, 5, 56, 'secondary', {
        pivot: [-9, 26, 42],
        rotation: [0, 0, 22],
        emissive: true,
      }),
      makeBox(9, 26, 42, 5, 5, 56, 'primary', {
        pivot: [9, 26, 42],
        rotation: [0, 0, -22],
        emissive: true,
      }),
      ...makeOctRing(20, 26, 62, 3.6, 4.0, 'secondary', true, true),
      ...makeOctRing(26, 26, 36, 3.4, 3.6, 'primary', true, true),
    ],
  },
];

const spiritWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      // 霊界の双灯扇
      makeBox(0, 8, 0, 2.0, 16, 2.0, 'dark'),
      makeBox(-5.5, 16, 0, 10, 10, 1.4, 'primary', {
        pivot: [-5.5, 16, 0],
        rotation: [0, 0, 22],
        emissive: true,
      }),
      makeBox(5.5, 16, 0, 10, 10, 1.4, 'secondary', {
        pivot: [5.5, 16, 0],
        rotation: [0, 0, -22],
        emissive: true,
      }),
      makeBox(0, 19, 0, 4.8, 4.8, 4.8, 'core', {
        pivot: [0, 19, 0],
        rotation: [45, 45, 0],
        emissive: true,
      }),
    ],
  },
];

const spiritAbility: AbilityDefinition = {
  id: 'spirit',
  entitySkillId: 'elemental:spirit_wave',
  entityUltId: 'elemental:spirit_portal',
  itemSkillId: 'elemental:spirit_skill_scroll',
  itemUltId: 'elemental:spirit_ult_scroll',
  nameJa: '霊界',
  styleJa: '霊界の型',
  avatarMotifJa: 'ラーヴァ＆ヴァートゥ・調和の収束（500キル解放）',
  descriptionJa:
    '累計500キルで解放される霊界の上位役職。ラーヴァとヴァートゥの光闇の霊波を操り、味方自身を癒やしながら敵の魂を鎮める。',
  accentHex: '#A78BFA',
  secondaryHex: '#22D3EE',
  coreHex: '#F5F3FF',
  darkHex: '#1E1B4B',
  ambientTintHex: '#141132',
  roleTag: 'spirit',
  bonusHpHearts: 18,
  weapon: {
    itemId: 'elemental:spirit_weapon',
    iconName: 'elemental_spirit_weapon',
    nameJa: '霊界の双灯扇',
    summaryJa: '光と闇の霊力を宿した双扇。命中時に再生を自身へ付与する。',
    attackDamage: 5,
    swingDelaySec: 0.14,
    swingCooldownSec: 0.53,
    onHitEffectId: 'regeneration',
    onHitDurationSec: 3,
    onHitAmplifier: 0,
    onHitKnockback: 0.55,
  },
  telegraphCueJa: '術者が静かに浮上し、蒼白と紫宵の双環が交差して霊門を開く',
  skill: {
    id: 'spirit_wave',
    nameJa: '霊波の浄化',
    summaryJa: '最大17m先まで浄化の霊波パルスを放ち、軌道上の敵を鈍化＆吹飛ばしながら自身のHPを回復する。',
    mechanicId: 'spirit_purify',
    mechanicLabelJa: '遠距離霊波＋鈍化＆自己回復(17m)',
    mechanicDetailJa: '照準方向へ17mの霊環パルスを射出し、敵に鈍化＆吹飛＋術者のHPを3回復＆再生付与。',
    damage: 3,
    cooldownSec: 7.0,
    castTimeSec: 0.14,
    activeDurationSec: 0.9,
    travelDistance: 17.0,
    knockbackHorizontal: 1.35,
    knockbackVertical: 0.55,
    effectId: 'slowness',
    effectDurationSec: 3,
    effectAmplifier: 1,
    hitbox: { width: 3.4, height: 2.6, depth: 3.0, offsetForward: 1.8, centerY: 1.5 },
    particleId: 'minecraft:note_particle',
    particleCount: 6,
    selfShakeIntensity: 0.18,
    selfShakeDurationSec: 0.2,
    selfSlowDurationSec: 0.12,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'spirit_portal',
    nameJa: '調和の収束',
    summaryJa: 'ラーヴァとヴァートゥの双霊環を展開して浮遊後、30m貫通する光闇の調和ビームを放ち、再生と衝撃波を生む。',
    mechanicId: 'harmonic_convergence',
    mechanicLabelJa: '双霊環浮遊＋30m貫通調和砲',
    mechanicDetailJa: '照準へ30m貫通し全敵へヒット＆鈍化。自身に再生付与、終着点で全方位の霊界爆発(13dmg)。',
    damage: 7,
    cooldownSec: 34,
    castTimeSec: 1.9,
    activeDurationSec: 1.95,
    travelDistance: 30.0,
    knockbackHorizontal: 2.6,
    knockbackVertical: 1.0,
    effectId: 'slowness',
    effectDurationSec: 4,
    effectAmplifier: 1,
    hitbox: { width: 4.8, height: 3.8, depth: 6.0, offsetForward: 2.4, centerY: 1.9 },
    particleId: 'minecraft:note_particle',
    particleCount: 7,
    selfShakeIntensity: 0.36,
    selfShakeDurationSec: 0.55,
    selfSlowDurationSec: 0.22,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: true,
    chargeOffsetForward: 0,
  },
  skillBones: spiritSkillBones,
  ultBones: spiritUltBones,
  weaponBones: spiritWeaponBones,
  evaluateWeaponPose: (_bone, t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return { rotation: [-34 * s, 42 * s, 18 * s], position: [0, 2.2 * s, 3 * s] };
  },
  evaluateWeaponCasterPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      body: [0, -24 * s, 0],
      rightArm: [-72 * s - 12, -20 * s, 16 * s],
      leftArm: [-30 * s, 18 * s, -22 * s],
      torsoY: -0.03 * s,
    };
  },
  evaluateWeaponFirstPersonPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      position: [-2 * s, 2.4 * s, 3.8 * s],
      rotation: [-28 * s, 38 * s, -16 * s],
    };
  },
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(122, 42, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const p = easeOutCubic(clamp01(t));
    const fade = t > 0.02 && t < 0.94 ? 1 : 0.05;
    const grow = 0.8 + p * 0.7;
    if (boneName === 'spirit_wave_outer') {
      return {
        position: [0, 0, p * 92],
        rotation: [0, 0, t * 420],
        scale: [grow * fade, grow * fade, fade],
      };
    }
    return {
      position: [0, 0, p * 96],
      rotation: [0, 0, -t * 540],
      scale: [(0.7 + p * 0.55) * fade, (0.7 + p * 0.55) * fade, fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      const sc = 0.45 + p * 0.72;
      if (boneName === 'raava_ring') {
        return { rotation: [18, p * 440, p * 220], scale: [sc, sc, sc] };
      }
      if (boneName === 'vaatu_ring') {
        return { rotation: [-22, -p * 460, -p * 180], scale: [sc, sc, sc] };
      }
      return { scale: [0.01, 0.01, 0.01] };
    }
    const fade = t < 0.88 ? 1 : Math.max(0, (1 - t) / 0.12);
    const p = easeOutCubic(Math.min(1, t * 1.1));
    if (boneName === 'raava_ring') {
      return { rotation: [18, t * 680, t * 340], scale: [1.18 * fade, 1.18 * fade, 1.18 * fade] };
    }
    if (boneName === 'vaatu_ring') {
      return { rotation: [-22, -t * 720, -t * 280], scale: [1.18 * fade, 1.18 * fade, 1.18 * fade] };
    }
    return {
      position: [0, 0, p * 175],
      rotation: [0, 0, t * 480],
      scale: [(1.0 + p * 0.5) * fade, (1.0 + p * 0.5) * fade, (1.05 + p * 0.4) * fade],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(t),
      scale: 1 + t * 0.25,
      active: t >= 0.03 && t <= 0.95,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(Math.min(1, t * 1.08)),
      scale: t >= 0.84 ? 1.65 : 1.08,
      active: t >= 0.04 && t <= 0.96,
    };
  },
};

// =============================================================================
// 1000キル解放：宇宙（七つのチャクラ・星神の覚醒）
// =============================================================================
const cosmicSkillBones: BedrockBone[] = [
  {
    name: 'chakra_lance',
    pivot: [0, 24, 16],
    cubes: [
      makeBox(0, 24, 42, 7, 7, 56, 'core', { emissive: true }),
      makeBox(0, 24, 44, 11, 11, 48, 'secondary', { emissive: true }),
    ],
  },
  {
    name: 'chakra_rings',
    pivot: [0, 24, 16],
    cubes: [
      ...makeOctRing(12, 24, 20, 2.2, 2.4, 'primary', true, true),
      ...makeOctRing(14, 24, 34, 2.2, 2.4, 'secondary', true, true),
      ...makeOctRing(16, 24, 48, 2.4, 2.6, 'primary', true, true),
      ...makeOctRing(14, 24, 62, 2.2, 2.4, 'core', true, true),
    ],
  },
];

const cosmicUltBones: BedrockBone[] = [
  {
    // 星神の黄金チャクラ光輪（7連イメージの上下リング）
    name: 'cosmic_halo_lower',
    pivot: [0, 28, 0],
    cubes: [
      ...makeOctRing(38, 18, 0, 3.6, 4.0, 'secondary', false, true),
      ...makeOctRing(32, 34, 0, 3.2, 3.6, 'primary', false, true),
    ],
  },
  {
    // 頭上の巨大な星冠
    name: 'cosmic_crown',
    pivot: [0, 42, 0],
    cubes: [
      ...makeOctRing(26, 48, 0, 4.0, 4.4, 'primary', true, true),
      makeBox(0, 62, 0, 12, 12, 12, 'core', {
        pivot: [0, 62, 0],
        rotation: [45, 45, 0],
        emissive: true,
      }),
      makeBox(-20, 56, 0, 6, 6, 6, 'secondary', { emissive: true }),
      makeBox(20, 56, 0, 6, 6, 6, 'secondary', { emissive: true }),
      makeBox(0, 56, -20, 6, 6, 6, 'primary', { emissive: true }),
      makeBox(0, 56, 20, 6, 6, 6, 'primary', { emissive: true }),
    ],
  },
  {
    // 前方へ降り注ぐ星神の破滅光柱
    name: 'cosmic_nova_pillar',
    pivot: [0, 28, 24],
    cubes: [
      makeBox(0, 28, 50, 16, 16, 72, 'core', { emissive: true }),
      makeBox(0, 28, 50, 22, 22, 64, 'secondary', {
        pivot: [0, 28, 50],
        rotation: [0, 0, 45],
        emissive: true,
      }),
      ...makeOctRing(24, 28, 30, 4.0, 4.2, 'primary', true, true),
      ...makeOctRing(28, 28, 54, 4.2, 4.4, 'core', true, true),
      ...makeOctRing(24, 28, 76, 4.0, 4.2, 'primary', true, true),
    ],
  },
];

const cosmicWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      // 星環の聖杖
      makeBox(0, 11, 0, 2.2, 26, 2.2, 'dark'),
      makeBox(0, 24, 0, 5.4, 5.4, 5.4, 'core', {
        pivot: [0, 24, 0],
        rotation: [45, 45, 0],
        emissive: true,
      }),
      ...makeOctRing(7.5, 24, 0, 1.5, 1.6, 'primary', true, true),
      makeBox(-6, 16, 0, 5, 2.2, 2.0, 'secondary', {
        pivot: [-6, 16, 0],
        rotation: [0, 0, -24],
        emissive: true,
      }),
      makeBox(6, 16, 0, 5, 2.2, 2.0, 'secondary', {
        pivot: [6, 16, 0],
        rotation: [0, 0, 24],
        emissive: true,
      }),
    ],
  },
];

const cosmicAbility: AbilityDefinition = {
  id: 'cosmic',
  entitySkillId: 'elemental:cosmic_chakra',
  entityUltId: 'elemental:cosmic_giant',
  itemSkillId: 'elemental:cosmic_skill_scroll',
  itemUltId: 'elemental:cosmic_ult_scroll',
  nameJa: '宇宙',
  styleJa: '宇宙の型',
  avatarMotifJa: '七つのチャクラ・巨大星神（1000キル解放）',
  descriptionJa:
    '累計1000キルを達成した伝説の頂点役職。七つのチャクラを完全に開放し、星神の黄金光輪を背負って宇宙の閃光ですべてを撃ち抜く。',
  accentHex: '#FBBF24',
  secondaryHex: '#6366F1',
  coreHex: '#FEFCE8',
  darkHex: '#090920',
  ambientTintHex: '#090A24',
  roleTag: 'cosmic',
  bonusHpHearts: 20,
  weapon: {
    itemId: 'elemental:cosmic_weapon',
    iconName: 'elemental_cosmic_weapon',
    nameJa: '星環の聖杖',
    summaryJa: '七輪の星環を戴く頂点の聖杖。命中時に自身へ吸収シールドを宿す。',
    attackDamage: 4,
    swingDelaySec: 0.14,
    swingCooldownSec: 0.5,
    onHitEffectId: 'absorption',
    onHitDurationSec: 4,
    onHitAmplifier: 0,
    onHitKnockback: 0.7,
  },
  telegraphCueJa: '術者が天空へ浮上し、黄金の七輪と星冠が眩く展開される',
  skill: {
    id: 'cosmic_chakra',
    nameJa: '七輪の閃光',
    summaryJa: '七つのチャクラの光を一直線に解放！ 最大20mを貫く星光レーザーで敵を撃ち抜き、自身を加速する。',
    mechanicId: 'chakra_beam',
    mechanicLabelJa: '貫通7輪レーザー(20m)＋加速',
    mechanicDetailJa: '照準(上下含む)へ20m貫通の7段星光レーザー。軌道上の全敵に大ダメージ＆吹飛、自身に俊敏付与。',
    damage: 4,
    cooldownSec: 7.0,
    castTimeSec: 0.12,
    activeDurationSec: 0.85,
    travelDistance: 20.0,
    knockbackHorizontal: 1.65,
    knockbackVertical: 0.72,
    effectId: 'speed',
    effectDurationSec: 2,
    effectAmplifier: 1,
    hitbox: { width: 3.0, height: 2.6, depth: 3.6, offsetForward: 1.8, centerY: 1.55 },
    particleId: 'minecraft:basic_flame_particle',
    particleCount: 7,
    selfShakeIntensity: 0.24,
    selfShakeDurationSec: 0.25,
    selfSlowDurationSec: 0.1,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'cosmic_giant',
    nameJa: '星神の覚醒',
    summaryJa: '黄金の星冠と七輪のチャクラを展開して降臨後、34m貫通する宇宙の破滅光柱を叩きつけ、吸収＆再生を得る。',
    mechanicId: 'cosmic_avatar',
    mechanicLabelJa: '星神浮遊＋34m破滅光柱＆吸収',
    mechanicDetailJa: '照準へ34m貫通＆盲目・鈍化。終着点で15dmgの超新星爆発！自身に吸収II＆再生を付与。',
    damage: 8,
    cooldownSec: 36,
    castTimeSec: 2.0,
    activeDurationSec: 2.0,
    travelDistance: 34.0,
    knockbackHorizontal: 3.0,
    knockbackVertical: 1.15,
    effectId: 'blindness',
    effectDurationSec: 2,
    effectAmplifier: 0,
    hitbox: { width: 5.4, height: 4.4, depth: 6.8, offsetForward: 2.6, centerY: 2.1 },
    particleId: 'minecraft:basic_flame_particle',
    particleCount: 8,
    selfShakeIntensity: 0.44,
    selfShakeDurationSec: 0.65,
    selfSlowDurationSec: 0.22,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: true,
    chargeOffsetForward: 0,
  },
  skillBones: cosmicSkillBones,
  ultBones: cosmicUltBones,
  weaponBones: cosmicWeaponBones,
  evaluateWeaponPose: (_bone, t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return { rotation: [-46 * s, 28 * s, 14 * s], position: [0, 2.5 * s, 3.5 * s] };
  },
  evaluateWeaponCasterPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      body: [0, -26 * s, 0],
      rightArm: [-84 * s - 12, -18 * s, 14 * s],
      leftArm: [-28 * s, 16 * s, -22 * s],
      torsoY: -0.04 * s,
    };
  },
  evaluateWeaponFirstPersonPose: (t) => {
    const s = Math.sin(clamp01(t) * Math.PI);
    return {
      position: [-2 * s, 2.6 * s, 4.2 * s],
      rotation: [-38 * s, 30 * s, -16 * s],
    };
  },
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(128, 46, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const p = easeOutCubic(clamp01(t));
    const fade = t > 0.02 && t < 0.94 ? 1 : 0.04;
    if (boneName === 'chakra_lance') {
      return {
        position: [0, 0, p * 98],
        rotation: [0, 0, t * 520],
        scale: [fade * (0.9 + p * 0.35), fade * (0.9 + p * 0.35), fade * (0.85 + p * 0.45)],
      };
    }
    return {
      position: [0, 0, p * 84],
      rotation: [0, 0, -t * 620],
      scale: [fade * (0.9 + p * 0.35), fade * (0.9 + p * 0.35), fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      const sc = 0.45 + p * 0.8;
      if (boneName === 'cosmic_halo_lower') {
        return { rotation: [0, p * 420, 0], scale: [sc, sc, sc] };
      }
      if (boneName === 'cosmic_crown') {
        return { rotation: [0, -p * 320, p * 120], scale: [sc, sc, sc] };
      }
      return { scale: [0.01, 0.01, 0.01] };
    }
    const fade = t < 0.88 ? 1 : Math.max(0, (1 - t) / 0.12);
    const p = easeOutCubic(Math.min(1, t * 1.1));
    if (boneName === 'cosmic_halo_lower') {
      return { rotation: [0, t * 620, 0], scale: [1.28 * fade, 1.28 * fade, 1.28 * fade] };
    }
    if (boneName === 'cosmic_crown') {
      return { rotation: [0, -t * 480, t * 180], scale: [1.25 * fade, 1.25 * fade, 1.25 * fade] };
    }
    return {
      position: [0, 0, p * 190],
      rotation: [0, 0, t * 540],
      scale: [(1.05 + p * 0.55) * fade, (1.05 + p * 0.55) * fade, (1.1 + p * 0.4) * fade],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(t),
      scale: 1,
      active: t >= 0.02 && t <= 0.94,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(Math.min(1, t * 1.08)),
      scale: t >= 0.82 ? 1.75 : 1.12,
      active: t >= 0.04 && t <= 0.96,
    };
  },
};

export const KILL_UNLOCK_ABILITIES: AbilityDefinition[] = [
  combustionAbility,
  avatarAbility,
  spiritAbility,
  cosmicAbility,
];
