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
      leftArm: [-65 * s, 14 * s, -spreadDeg * s * 0.65] as [number, number, number],
      rightArm: [-95 * s, -10 * s, spreadDeg * s * 0.65] as [number, number, number],
      torsoY: -0.04 * s,
      torsoLean: 12 * s,
    };
  }
  if (phase === 'ult_charge') {
    const e = easeInOutCubic(p);
    return {
      leftArm: [-liftDeg * e, 20 * e, -spreadDeg * e] as [number, number, number],
      rightArm: [-liftDeg * e, -20 * e, spreadDeg * e] as [number, number, number],
      torsoY: -0.08 * e,
      torsoLean: -10 * e,
    };
  }
  const e = easeOutCubic(p);
  return {
    leftArm: [-liftDeg + 50 * e, 8, -14] as [number, number, number],
    rightArm: [-liftDeg + 50 * e, -8, 14] as [number, number, number],
    torsoY: 0,
    torsoLean: 16 * e,
  };
}

function makeStandardWeaponSwing(t: number, windZ = -18, slashX = 68) {
  const p = clamp01(t);
  const w = p < 0.3 ? -easeOutCubic(p / 0.3) : easeOutCubic((p - 0.3) / 0.7) * 2 - 1;
  return {
    body: [0, w * 26, 0] as [number, number, number],
    rightArm: [-24 - w * slashX, w * 18, windZ * w * -0.5] as [number, number, number],
    leftArm: [-18 + w * 22, -w * 12, -16] as [number, number, number],
    torsoY: p < 0.3 ? -0.04 : 0,
  };
}

function makeStandardWeaponFp(t: number) {
  const p = clamp01(t);
  const s = Math.sin(p * Math.PI);
  return {
    position: [-s * 3.5, s * 1.6, -s * 2.5] as [number, number, number],
    rotation: [-s * 34, s * 22, -s * 18] as [number, number, number],
  };
}

/* ============================================================================
 * 20. 氷結の型（Frost — 氷槍連撃 / 絶対零度の氷牢 — カカシ解放 5%）
 * ============================================================================ */
const iceSkillBones: BedrockBone[] = [
  {
    name: 'ice_spear_main',
    pivot: [0, 18, 14],
    cubes: [
      makeBox(0, 18, 14, 4, 4, 34, 'core', { emissive: true }),
      makeBox(0, 18, 30, 8, 8, 8, 'primary', { emissive: true }),
      makeBox(-9, 22, 10, 3, 3, 24, 'secondary', { emissive: true }),
      makeBox(9, 22, 10, 3, 3, 24, 'secondary', { emissive: true }),
    ],
  },
];

const iceUltBones: BedrockBone[] = [
  {
    name: 'ice_prison_ring',
    pivot: [0, 2, 18],
    cubes: [
      ...makeOctRing(38, 20, 18, 5, 36, 'primary', false, true),
      ...makeOctRing(30, 4, 18, 4, 5, 'core', false, true),
      ...makeOctRing(42, 42, 18, 4, 5, 'secondary', false, true),
    ],
  },
  {
    name: 'ice_core_spire',
    pivot: [0, 18, 18],
    cubes: [
      makeBox(0, 24, 18, 12, 44, 12, 'core', { emissive: true }),
      makeBox(0, 24, 18, 20, 6, 20, 'secondary', { emissive: true }),
    ],
  },
];

const iceWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 14, 0],
    cubes: [
      makeBox(0, 14, 0, 2.5, 16, 2.5, 'dark'),
      makeBox(0, 22, 0, 10, 2.8, 3.2, 'secondary', { emissive: true }),
      makeBox(0, 37, 0, 4.2, 28, 1.8, 'primary', { emissive: true }),
      makeBox(0, 39, 0, 2.2, 24, 2.4, 'core', { emissive: true }),
      makeBox(0, 52, 0, 2.6, 5, 1.6, 'core', { emissive: true }),
    ],
  },
];

const iceAbility: AbilityDefinition = {
  id: 'ice',
  entitySkillId: 'elemental:ice_skill',
  entityUltId: 'elemental:ice_ult',
  itemSkillId: 'elemental:ice_skill_scroll',
  itemUltId: 'elemental:ice_ult_scroll',
  nameJa: '絶対零度の氷牢',
  styleJa: '氷結の型',
  avatarMotifJa: 'カカシ限定・氷霜',
  descriptionJa: '凍てつく三連氷槍で貫き、絶対零度の氷柱陣で周囲の敵を凍結拘束する。',
  accentHex: '#38BDF8',
  secondaryHex: '#E0F2FE',
  coreHex: '#F0F9FF',
  darkHex: '#0C4A6E',
  ambientTintHex: '#0C2B40',
  roleTag: 'ice',
  bonusHpHearts: 4,
  weapon: {
    itemId: 'elemental:ice_weapon',
    iconName: 'elemental_ice_weapon',
    nameJa: '氷晶の大剣',
    summaryJa: '命中時に短い凍結鈍足を与える氷晶の大剣。',
    attackDamage: 10,
    swingDelaySec: 0.16,
    swingCooldownSec: 0.62,
    onHitEffectId: 'slowness',
    onHitDurationSec: 1.4,
    onHitAmplifier: 1,
    onHitKnockback: 0.45,
  },
  telegraphCueJa: '蒼白の氷柱8本が円環にせり上がり、中央に巨大氷槍が結晶化する',
  skill: {
    id: 'ice_lance_barrage',
    nameJa: '氷槍連撃',
    summaryJa: '氷滑走ダッシュしながら正面14mへ貫通氷槍を射出し、当たった敵を凍結鈍足にする。',
    mechanicId: 'ice_lance_barrage',
    mechanicLabelJa: '氷滑走ダッシュ＋貫通氷槍',
    mechanicDetailJa: '自身を前方へ高速スライド＋速度II付与しつつ、直線14mを貫通して鈍足（凍結）を与える。',
    damage: 11,
    cooldownSec: 7.5,
    castTimeSec: 0.25,
    activeDurationSec: 0.7,
    travelDistance: 14,
    knockbackHorizontal: 0.65,
    knockbackVertical: 0.2,
    effectId: 'slowness',
    effectDurationSec: 2.2,
    effectAmplifier: 2,
    hitbox: { width: 2.6, height: 2.2, depth: 3.4, offsetForward: 2.2, centerY: 1.2 },
    particleId: 'minecraft:water_splash_particle',
    particleCount: 2,
    selfShakeIntensity: 0.18,
    selfShakeDurationSec: 0.18,
    selfSlowDurationSec: 0,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'absolute_zero_prison',
    nameJa: '絶対零度の氷牢',
    summaryJa: '巨大な氷柱牢を展開し、範囲内の敵を凍てつかせて持続ダメージと強拘束を与える。',
    mechanicId: 'absolute_zero_prison',
    mechanicLabelJa: '氷柱牢拘束＋持続凍結',
    mechanicDetailJa: '周囲6.5mの敵を強い鈍足で縛りながら3回連続で氷結ダメージを与える。',
    damage: 8,
    cooldownSec: 32,
    castTimeSec: 1.5,
    activeDurationSec: 2.4,
    travelDistance: 2,
    knockbackHorizontal: 0.25,
    knockbackVertical: 0.55,
    effectId: 'slowness',
    effectDurationSec: 3.0,
    effectAmplifier: 4,
    hitbox: { width: 6.5, height: 4.5, depth: 6.5, offsetForward: 2.0, centerY: 2.0 },
    particleId: 'minecraft:water_splash_particle',
    particleCount: 3,
    selfShakeIntensity: 0.42,
    selfShakeDurationSec: 0.38,
    selfSlowDurationSec: 1.2,
    selfSlowAmplifier: 1,
    followCasterDuringCharge: false,
    chargeOffsetForward: 2.0,
  },
  skillBones: iceSkillBones,
  ultBones: iceUltBones,
  weaponBones: iceWeaponBones,
  evaluateWeaponPose: (_bone, t) => ({
    rotation: [Math.sin(clamp01(t) * Math.PI) * 58, 0, 0],
  }),
  evaluateWeaponCasterPose: (t) => makeStandardWeaponSwing(t, -18, 72),
  evaluateWeaponFirstPersonPose: (t) => makeStandardWeaponFp(t),
  evaluateSkillPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { position: [0, Math.sin(t * Math.PI * 2) * 1.5, 0], scale: [1, 1, 1] };
    const e = easeOutCubic(t);
    return { position: [0, 0, e * 140], scale: [1, 1, 0.9 + 0.4 * Math.sin(t * Math.PI)] };
  },
  evaluateUltPose: (boneName, t, phase): BonePose => {
    if (phase === 'idle') return { scale: [1, 1, 1] };
    if (phase === 'ult_charge') {
      const e = easeInOutCubic(t);
      if (boneName === 'ice_prison_ring') {
        return { scale: [0.35 + 0.65 * e, 0.1 + 0.9 * e, 0.35 + 0.65 * e], rotation: [0, e * 180, 0] };
      }
      return { scale: [0.2 + 0.8 * e, 0.1 + 0.9 * e, 0.2 + 0.8 * e] };
    }
    const e = easeOutCubic(t);
    return {
      rotation: [0, e * 120, 0],
      scale: [1.05 + e * 0.15, 1 + 0.25 * Math.sin(t * Math.PI), 1.05 + e * 0.15],
    };
  },
  evaluateSkillHitboxOffset: (t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward + easeOutCubic(t) * cfg.travelDistance,
    scale: 1,
    active: t >= 0.05 && t <= 0.95,
  }),
  evaluateUltHitboxOffset: (_t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward,
    scale: 1,
    active: true,
  }),
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(120, 32, phase, t),
};

/* ============================================================================
 * 21. 重力の型（Gravity — 重力圧壊 / 黒星引力の渦 — カカシ解放 5%）
 * ============================================================================ */
const gravitySkillBones: BedrockBone[] = [
  {
    name: 'grav_sphere',
    pivot: [0, 20, 20],
    cubes: [
      makeBox(0, 20, 20, 14, 14, 14, 'dark'),
      ...makeOctRing(18, 20, 20, 3, 3, 'core', false, true),
      ...makeOctRing(18, 20, 20, 3, 3, 'secondary', true, true),
    ],
  },
];

const gravityUltBones: BedrockBone[] = [
  {
    name: 'black_hole_core',
    pivot: [0, 24, 24],
    cubes: [
      makeBox(0, 24, 24, 22, 22, 22, 'dark'),
      ...makeOctRing(32, 24, 24, 5, 5, 'core', false, true),
      ...makeOctRing(40, 24, 24, 4, 4, 'primary', true, true),
    ],
  },
];

const gravityWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 14, 0],
    cubes: [
      makeBox(0, 18, 0, 2.8, 28, 2.8, 'dark'),
      makeBox(0, 32, 0, 12, 10, 10, 'primary'),
      makeBox(0, 32, 0, 6, 12, 12, 'core', { emissive: true }),
      makeBox(0, 32, 0, 15, 3, 3, 'secondary', { emissive: true }),
    ],
  },
];

const gravityAbility: AbilityDefinition = {
  id: 'gravity',
  entitySkillId: 'elemental:gravity_skill',
  entityUltId: 'elemental:gravity_ult',
  itemSkillId: 'elemental:gravity_skill_scroll',
  itemUltId: 'elemental:gravity_ult_scroll',
  nameJa: '黒星引力の渦',
  styleJa: '重力の型',
  avatarMotifJa: 'カカシ限定・星引力',
  descriptionJa: '高密度の重力球で敵を叩き落とし、黒星の渦へ強引に引き寄せて圧壊する。',
  accentHex: '#A855F7',
  secondaryHex: '#C084FC',
  coreHex: '#F3E8FF',
  darkHex: '#1E1B4B',
  ambientTintHex: '#180B29',
  roleTag: 'gravity',
  bonusHpHearts: 5,
  weapon: {
    itemId: 'elemental:gravity_weapon',
    iconName: 'elemental_gravity_weapon',
    nameJa: '星引の戦鎚',
    summaryJa: '命中時に重圧で鈍足と弱体を与える戦鎚。',
    attackDamage: 9,
    swingDelaySec: 0.24,
    swingCooldownSec: 0.82,
    onHitEffectId: 'slowness',
    onHitDurationSec: 1.5,
    onHitAmplifier: 1,
    onHitKnockback: 0.7,
  },
  telegraphCueJa: '漆黒の特異点球が膨張し、周囲の紫光リングが猛回転して引き込む',
  skill: {
    id: 'gravity_slam',
    nameJa: '重力圧壊',
    summaryJa: '低重力跳躍で大きく飛び込み、急降下スラムで敵を引き寄せて叩き落とす。',
    mechanicId: 'gravity_slam',
    mechanicLabelJa: '低重力跳躍＋急降下スラム',
    mechanicDetailJa: '前方上空へ跳躍して着地時に急降下し、周囲の敵を引き寄せて圧壊ダメージ＋鈍足を与える。',
    damage: 12,
    cooldownSec: 8.5,
    castTimeSec: 0.3,
    activeDurationSec: 0.85,
    travelDistance: 6,
    knockbackHorizontal: 0.25,
    knockbackVertical: -0.9,
    effectId: 'slowness',
    effectDurationSec: 2.0,
    effectAmplifier: 2,
    hitbox: { width: 4.5, height: 3.5, depth: 4.5, offsetForward: 3.0, centerY: 1.8 },
    particleId: 'minecraft:crit_particle',
    particleCount: 2,
    selfShakeIntensity: 0.28,
    selfShakeDurationSec: 0.24,
    selfSlowDurationSec: 0,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'black_star_singularity',
    nameJa: '黒星引力の渦',
    summaryJa: '特異点ブラックホールを展開し、周囲8mの敵を吸引し続けて最後に大爆発する。',
    mechanicId: 'black_star_singularity',
    mechanicLabelJa: 'ブラックホール吸引＋終焉爆発',
    mechanicDetailJa: '持続的に敵を中央へ吸い込み、終了時に吹き飛ばし大ダメージを与える。',
    damage: 7,
    cooldownSec: 36,
    castTimeSec: 1.7,
    activeDurationSec: 2.8,
    travelDistance: 4,
    knockbackHorizontal: 1.8,
    knockbackVertical: 0.85,
    effectId: 'levitation',
    effectDurationSec: 0.8,
    effectAmplifier: 0,
    hitbox: { width: 8.0, height: 5.5, depth: 8.0, offsetForward: 3.2, centerY: 2.2 },
    particleId: 'minecraft:crit_particle',
    particleCount: 3,
    selfShakeIntensity: 0.55,
    selfShakeDurationSec: 0.45,
    selfSlowDurationSec: 1.4,
    selfSlowAmplifier: 1,
    followCasterDuringCharge: false,
    chargeOffsetForward: 3.2,
  },
  skillBones: gravitySkillBones,
  ultBones: gravityUltBones,
  weaponBones: gravityWeaponBones,
  evaluateWeaponPose: (_bone, t) => ({
    rotation: [Math.sin(clamp01(t) * Math.PI) * 65, 0, 0],
  }),
  evaluateWeaponCasterPose: (t) => makeStandardWeaponSwing(t, -22, 78),
  evaluateWeaponFirstPersonPose: (t) => makeStandardWeaponFp(t),
  evaluateSkillPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { rotation: [0, t * 360, 0] };
    const e = easeOutCubic(t);
    return { rotation: [e * 180, e * 360, 0], scale: [1 + 0.4 * Math.sin(t * Math.PI), 1, 1 + 0.4 * Math.sin(t * Math.PI)] };
  },
  evaluateUltPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { rotation: [0, t * 360, 0] };
    if (phase === 'ult_charge') {
      const e = easeInOutCubic(t);
      return { scale: [0.3 + 0.8 * e, 0.3 + 0.8 * e, 0.3 + 0.8 * e], rotation: [e * 90, e * 360, 0] };
    }
    return { rotation: [t * 240, t * 540, 0], scale: [1.1 + 0.35 * Math.sin(t * Math.PI), 1.1 + 0.35 * Math.sin(t * Math.PI), 1.1 + 0.35 * Math.sin(t * Math.PI)] };
  },
  evaluateSkillHitboxOffset: (_t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward,
    scale: 1,
    active: true,
  }),
  evaluateUltHitboxOffset: (_t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward,
    scale: 1,
    active: true,
  }),
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(135, 38, phase, t),
};

/* ============================================================================
 * 22. 虚空の型（Void — 空間断層 / 虚無の事象地平 — カカシ解放 5% / UR）
 * ============================================================================ */
const voidSkillBones: BedrockBone[] = [
  {
    name: 'void_slash_arc',
    pivot: [0, 20, 14],
    cubes: [
      makeBox(0, 20, 14, 34, 4, 8, 'core', { emissive: true }),
      makeBox(0, 20, 16, 26, 12, 4, 'primary', { pivot: [0, 20, 16], rotation: [0, 0, 25], emissive: true }),
      makeBox(0, 20, 16, 26, 12, 4, 'dark', { pivot: [0, 20, 16], rotation: [0, 0, -25] }),
    ],
  },
];

const voidUltBones: BedrockBone[] = [
  {
    name: 'void_horizon',
    pivot: [0, 22, 16],
    cubes: [
      ...makeOctRing(44, 22, 16, 6, 8, 'primary', false, true),
      ...makeOctRing(32, 22, 16, 4, 28, 'dark', true, false),
      makeBox(0, 22, 16, 18, 42, 4, 'core', { emissive: true }),
    ],
  },
];

const voidWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 14, 0],
    cubes: [
      makeBox(0, 14, 0, 2.2, 15, 2.2, 'dark'),
      makeBox(0, 22, 0, 9, 2.4, 3, 'primary', { emissive: true }),
      makeBox(0, 38, 0, 3.8, 30, 1.4, 'dark'),
      makeBox(1.5, 39, 0, 1.6, 28, 1.8, 'core', { emissive: true }),
      makeBox(-1.5, 37, 0, 1.4, 22, 1.8, 'secondary', { emissive: true }),
    ],
  },
];

const voidAbility: AbilityDefinition = {
  id: 'void',
  entitySkillId: 'elemental:void_skill',
  entityUltId: 'elemental:void_ult',
  itemSkillId: 'elemental:void_skill_scroll',
  itemUltId: 'elemental:void_ult_scroll',
  nameJa: '虚無の事象地平',
  styleJa: '虚空の型',
  avatarMotifJa: 'カカシ限定・UR空間裂',
  descriptionJa: '空間を切り裂いて高速前進し、虚無の亀裂で周囲の敵に盲目と特大斬撃を与える。',
  accentHex: '#E879F9',
  secondaryHex: '#818CF8',
  coreHex: '#FDF4FF',
  darkHex: '#09090B',
  ambientTintHex: '#12051F',
  roleTag: 'void',
  bonusHpHearts: 5,
  weapon: {
    itemId: 'elemental:void_weapon',
    iconName: 'elemental_void_weapon',
    nameJa: '虚空の裂刃',
    summaryJa: '命中時に短い加速と暗闇を宿す裂刃。',
    attackDamage: 9,
    swingDelaySec: 0.14,
    swingCooldownSec: 0.56,
    onHitEffectId: 'speed',
    onHitDurationSec: 1.8,
    onHitAmplifier: 0,
    onHitKnockback: 0.5,
  },
  telegraphCueJa: '空間に紫黒の亀裂が走り、閃光の斬撃弧が一直線に広がる',
  skill: {
    id: 'void_rift_dash',
    nameJa: '空間断層',
    summaryJa: '前方へ最大8.5mの瞬間空間ブリンクを行い、通過線上の敵を一閃する。',
    mechanicId: 'void_rift_dash',
    mechanicLabelJa: '瞬間ブリンク移動＋空間斬撃',
    mechanicDetailJa: '壁手前まで安全に瞬間移動しつつ通過線上の敵に斬撃ダメージ＋衰弱II・盲目を与え、自身は速度II。',
    damage: 13,
    cooldownSec: 7.5,
    castTimeSec: 0.18,
    activeDurationSec: 0.55,
    travelDistance: 10,
    knockbackHorizontal: 0.9,
    knockbackVertical: 0.25,
    effectId: 'blindness',
    effectDurationSec: 1.2,
    effectAmplifier: 0,
    hitbox: { width: 3.6, height: 2.6, depth: 4.0, offsetForward: 2.0, centerY: 1.25 },
    particleId: 'minecraft:crit_particle',
    particleCount: 2,
    selfShakeIntensity: 0.22,
    selfShakeDurationSec: 0.18,
    selfSlowDurationSec: 0,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'event_horizon',
    nameJa: '虚無の事象地平',
    summaryJa: '虚無の亀裂リングを広げ、周囲8mの敵を盲目・衰弱させつつ連続空間斬撃で引き裂く。',
    mechanicId: 'event_horizon',
    mechanicLabelJa: '虚無領域＋空間連斬',
    mechanicDetailJa: '広範囲に盲目・ウィザーと3連撃を放ち、術者に短時間耐性・加速を付与する。',
    damage: 9,
    cooldownSec: 36,
    castTimeSec: 1.6,
    activeDurationSec: 2.4,
    travelDistance: 3,
    knockbackHorizontal: 1.1,
    knockbackVertical: 0.4,
    effectId: 'wither',
    effectDurationSec: 3.0,
    effectAmplifier: 1,
    hitbox: { width: 8.2, height: 4.8, depth: 8.2, offsetForward: 1.8, centerY: 2.0 },
    particleId: 'minecraft:crit_particle',
    particleCount: 1,
    selfShakeIntensity: 0.5,
    selfShakeDurationSec: 0.42,
    selfSlowDurationSec: 0.9,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: false,
    chargeOffsetForward: 1.8,
  },
  skillBones: voidSkillBones,
  ultBones: voidUltBones,
  weaponBones: voidWeaponBones,
  evaluateWeaponPose: (_bone, t) => ({
    rotation: [Math.sin(clamp01(t) * Math.PI) * 52, Math.sin(clamp01(t) * Math.PI) * 28, 0],
  }),
  evaluateWeaponCasterPose: (t) => makeStandardWeaponSwing(t, -20, 68),
  evaluateWeaponFirstPersonPose: (t) => makeStandardWeaponFp(t),
  evaluateSkillPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { scale: [1, 1, 1] };
    const e = easeOutCubic(t);
    return { position: [0, 0, e * 100], rotation: [0, 0, e * 120] };
  },
  evaluateUltPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { rotation: [0, t * 180, 0] };
    if (phase === 'ult_charge') {
      const e = easeInOutCubic(t);
      return { scale: [0.3 + 0.7 * e, 0.2 + 0.8 * e, 0.3 + 0.7 * e], rotation: [0, e * 240, 0] };
    }
    return { rotation: [0, t * 360, t * 90], scale: [1.15, 1.15, 1.15] };
  },
  evaluateSkillHitboxOffset: (t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward + easeOutCubic(t) * cfg.travelDistance * 0.8,
    scale: 1,
    active: true,
  }),
  evaluateUltHitboxOffset: (_t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward,
    scale: 1,
    active: true,
  }),
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(128, 36, phase, t),
};

/* ============================================================================
 * 23. 瘴気の型（Poison — 瘴気噴射 / 蠱毒の霧園 — カカシ解放 5%）
 * ============================================================================ */
const poisonSkillBones: BedrockBone[] = [
  {
    name: 'venom_cloud',
    pivot: [0, 18, 18],
    cubes: [
      makeBox(0, 18, 18, 20, 14, 24, 'primary', { emissive: true }),
      makeBox(-10, 22, 22, 12, 12, 14, 'secondary', { emissive: true }),
      makeBox(10, 16, 14, 12, 10, 14, 'core', { emissive: true }),
    ],
  },
];

const poisonUltBones: BedrockBone[] = [
  {
    name: 'plague_dome',
    pivot: [0, 12, 16],
    cubes: [
      ...makeOctRing(42, 10, 16, 6, 14, 'primary', false, true),
      ...makeOctRing(28, 24, 16, 5, 10, 'core', false, true),
      makeBox(0, 20, 16, 14, 28, 14, 'secondary', { emissive: true }),
    ],
  },
];

const poisonWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 14, 0],
    cubes: [
      makeBox(0, 17, 0, 2.2, 24, 2.2, 'dark'),
      makeBox(0, 29, 8, 2.2, 4, 18, 'primary', { emissive: true }),
      makeBox(0, 27, 15, 2.0, 9, 4, 'core', { emissive: true }),
      makeBox(0, 31, 4, 3.6, 3.6, 6, 'secondary'),
    ],
  },
];

const poisonAbility: AbilityDefinition = {
  id: 'poison',
  entitySkillId: 'elemental:poison_skill',
  entityUltId: 'elemental:poison_ult',
  itemSkillId: 'elemental:poison_skill_scroll',
  itemUltId: 'elemental:poison_ult_scroll',
  nameJa: '蠱毒の霧園',
  styleJa: '瘴気の型',
  avatarMotifJa: 'カカシ限定・劇毒',
  descriptionJa: '毒霧を前方に吹き付けて衰弱させ、広大な毒園領域で敵をじわじわ削り倒す。',
  accentHex: '#84CC16',
  secondaryHex: '#A3E635',
  coreHex: '#ECFCCB',
  darkHex: '#1A2E05',
  ambientTintHex: '#152208',
  roleTag: 'poison',
  bonusHpHearts: 4,
  weapon: {
    itemId: 'elemental:poison_weapon',
    iconName: 'elemental_poison_weapon',
    nameJa: '毒蛇の曲鎌',
    summaryJa: '命中時に毒を与える軽量な曲鎌。',
    attackDamage: 9,
    swingDelaySec: 0.14,
    swingCooldownSec: 0.58,
    onHitEffectId: 'poison',
    onHitDurationSec: 3.0,
    onHitAmplifier: 0,
    onHitKnockback: 0.35,
  },
  telegraphCueJa: '毒緑の瘴気球が地面を這い広がり、円形の霧園へと膨張する',
  skill: {
    id: 'venom_mist',
    nameJa: '瘴気噴射',
    summaryJa: '毒霧を前方へ撒きながら後方へ回避跳躍し、短時間の透明化で離脱する。',
    mechanicId: 'venom_mist',
    mechanicLabelJa: '毒霧噴射＋回避バックステップ',
    mechanicDetailJa: '前方7mに毒II・鈍足を撒き、自身は後方ジャンプ＋速度I・短時間透明化で素早く離脱する。',
    damage: 9,
    cooldownSec: 7.0,
    castTimeSec: 0.2,
    activeDurationSec: 0.75,
    travelDistance: 7,
    knockbackHorizontal: 0.55,
    knockbackVertical: 0.15,
    effectId: 'poison',
    effectDurationSec: 4.5,
    effectAmplifier: 1,
    hitbox: { width: 3.8, height: 2.4, depth: 4.2, offsetForward: 2.6, centerY: 1.2 },
    particleId: 'minecraft:villager_happy',
    particleCount: 2,
    selfShakeIntensity: 0.14,
    selfShakeDurationSec: 0.16,
    selfSlowDurationSec: 0,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'plague_garden',
    nameJa: '蠱毒の霧園',
    summaryJa: '半径7.5mの毒園領域を展開し、範囲内の敵を毒・ウィザー・吐き気で圧倒する。',
    mechanicId: 'plague_garden',
    mechanicLabelJa: '持続毒園領域＋ウィザー',
    mechanicDetailJa: '範囲内の敵へ毒＆ウィザーを付与しつつ継続ダメージを与える。',
    damage: 7,
    cooldownSec: 31,
    castTimeSec: 1.4,
    activeDurationSec: 3.2,
    travelDistance: 2,
    knockbackHorizontal: 0.45,
    knockbackVertical: 0.2,
    effectId: 'poison',
    effectDurationSec: 5.5,
    effectAmplifier: 1,
    hitbox: { width: 7.5, height: 3.6, depth: 7.5, offsetForward: 1.8, centerY: 1.5 },
    particleId: 'minecraft:villager_happy',
    particleCount: 3,
    selfShakeIntensity: 0.32,
    selfShakeDurationSec: 0.3,
    selfSlowDurationSec: 0.8,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: false,
    chargeOffsetForward: 1.8,
  },
  skillBones: poisonSkillBones,
  ultBones: poisonUltBones,
  weaponBones: poisonWeaponBones,
  evaluateWeaponPose: (_bone, t) => ({
    rotation: [Math.sin(clamp01(t) * Math.PI) * 55, 0, 0],
  }),
  evaluateWeaponCasterPose: (t) => makeStandardWeaponSwing(t, -16, 64),
  evaluateWeaponFirstPersonPose: (t) => makeStandardWeaponFp(t),
  evaluateSkillPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { scale: [1, 1, 1] };
    const e = easeOutCubic(t);
    return { position: [0, 0, e * 65], scale: [1 + e * 0.6, 1 + e * 0.2, 1 + e * 0.4] };
  },
  evaluateUltPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { rotation: [0, t * 120, 0] };
    if (phase === 'ult_charge') {
      const e = easeInOutCubic(t);
      return { scale: [0.35 + 0.65 * e, 0.2 + 0.8 * e, 0.35 + 0.65 * e], rotation: [0, e * 120, 0] };
    }
    return { rotation: [0, t * 180, 0], scale: [1 + 0.25 * Math.sin(t * Math.PI * 2), 1, 1 + 0.25 * Math.sin(t * Math.PI * 2)] };
  },
  evaluateSkillHitboxOffset: (t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward + easeOutCubic(t) * cfg.travelDistance * 0.6,
    scale: 1,
    active: true,
  }),
  evaluateUltHitboxOffset: (_t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward,
    scale: 1,
    active: true,
  }),
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(110, 34, phase, t),
};

/* ============================================================================
 * 24. 晶輝の型（Crystal — 晶棘突貫 / 万華晶の聖域 — カカシ解放 5%）
 * ============================================================================ */
const crystalSkillBones: BedrockBone[] = [
  {
    name: 'crystal_spikes',
    pivot: [0, 6, 18],
    cubes: [
      makeBox(0, 14, 18, 8, 28, 8, 'core', { emissive: true }),
      makeBox(-12, 10, 14, 6, 20, 6, 'primary', { pivot: [-12, 0, 14], rotation: [0, 0, -18], emissive: true }),
      makeBox(12, 10, 14, 6, 20, 6, 'primary', { pivot: [12, 0, 14], rotation: [0, 0, 18], emissive: true }),
      makeBox(0, 12, 32, 7, 24, 7, 'secondary', { pivot: [0, 0, 32], rotation: [22, 0, 0], emissive: true }),
    ],
  },
];

const crystalUltBones: BedrockBone[] = [
  {
    name: 'prism_ring',
    pivot: [0, 16, 18],
    cubes: [
      ...makeOctRing(38, 16, 18, 6, 28, 'primary', false, true),
      ...makeOctRing(24, 30, 18, 4, 12, 'core', false, true),
      makeBox(0, 26, 18, 10, 44, 10, 'core', { emissive: true }),
    ],
  },
];

const crystalWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 14, 0],
    cubes: [
      makeBox(0, 16, 0, 2.2, 22, 2.2, 'dark'),
      makeBox(0, 28, 0, 6, 4, 6, 'secondary', { emissive: true }),
      makeBox(0, 41, 0, 4.4, 24, 4.4, 'primary', { emissive: true }),
      makeBox(0, 48, 0, 2.4, 18, 2.4, 'core', { emissive: true }),
    ],
  },
];

const crystalAbility: AbilityDefinition = {
  id: 'crystal',
  entitySkillId: 'elemental:crystal_skill',
  entityUltId: 'elemental:crystal_ult',
  itemSkillId: 'elemental:crystal_skill_scroll',
  itemUltId: 'elemental:crystal_ult_scroll',
  nameJa: '万華晶の聖域',
  styleJa: '晶輝の型',
  avatarMotifJa: 'カカシ限定・鉱晶',
  descriptionJa: '紅晶の棘を地面から連鎖突き上げし、万華鏡の結晶陣で守りながら敵を撃ち抜く。',
  accentHex: '#FB7185',
  secondaryHex: '#FDA4AF',
  coreHex: '#FFF1F2',
  darkHex: '#4C0519',
  ambientTintHex: '#2B0915',
  roleTag: 'crystal',
  bonusHpHearts: 5,
  weapon: {
    itemId: 'elemental:crystal_weapon',
    iconName: 'elemental_crystal_weapon',
    nameJa: '紅晶の刺槍',
    summaryJa: '命中時に自身へ結晶吸収シールドを与える刺槍。',
    attackDamage: 9,
    swingDelaySec: 0.16,
    swingCooldownSec: 0.65,
    onHitEffectId: 'absorption',
    onHitDurationSec: 3.0,
    onHitAmplifier: 0,
    onHitKnockback: 0.5,
  },
  telegraphCueJa: '紅桃色の結晶柱が八方に咲き開き、中心の巨晶が眩く脈動する',
  skill: {
    id: 'crystal_spike_rush',
    nameJa: '晶棘突貫',
    summaryJa: '紅晶の棘に沿って前方へ二段突進しながら敵を打ち上げ、シールドを得る。',
    mechanicId: 'crystal_spike_rush',
    mechanicLabelJa: '結晶ジェット突貫＋シールド',
    mechanicDetailJa: '自身を前方へ2段加速＋跳躍I・吸収シールド付与しながら、直線上の敵を打ち上げて吹き飛ばす。',
    damage: 11,
    cooldownSec: 8.0,
    castTimeSec: 0.22,
    activeDurationSec: 0.72,
    travelDistance: 8,
    knockbackHorizontal: 0.75,
    knockbackVertical: 0.65,
    effectId: 'absorption',
    effectDurationSec: 4.0,
    effectAmplifier: 0,
    hitbox: { width: 3.4, height: 2.8, depth: 5.5, offsetForward: 2.8, centerY: 1.4 },
    particleId: 'minecraft:totem_particle',
    particleCount: 2,
    selfShakeIntensity: 0.2,
    selfShakeDurationSec: 0.2,
    selfSlowDurationSec: 0,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'prism_sanctuary',
    nameJa: '万華晶の聖域',
    summaryJa: '輝く結晶の聖域を展開し、自身に耐性＆吸収を付与しつつ周囲の敵を弾き返す。',
    mechanicId: 'prism_sanctuary',
    mechanicLabelJa: '結晶聖域＋護盾反撃',
    mechanicDetailJa: '自身へ耐性II・吸収II・再生を付与し、周囲7mの敵へ結晶衝撃波を放つ。',
    damage: 10,
    cooldownSec: 34,
    castTimeSec: 1.45,
    activeDurationSec: 2.6,
    travelDistance: 2,
    knockbackHorizontal: 1.25,
    knockbackVertical: 0.55,
    effectId: 'resistance',
    effectDurationSec: 4.0,
    effectAmplifier: 1,
    hitbox: { width: 7.0, height: 4.2, depth: 7.0, offsetForward: 1.8, centerY: 1.8 },
    particleId: 'minecraft:totem_particle',
    particleCount: 3,
    selfShakeIntensity: 0.4,
    selfShakeDurationSec: 0.35,
    selfSlowDurationSec: 0.7,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: false,
    chargeOffsetForward: 1.8,
  },
  skillBones: crystalSkillBones,
  ultBones: crystalUltBones,
  weaponBones: crystalWeaponBones,
  evaluateWeaponPose: (_bone, t) => ({
    rotation: [Math.sin(clamp01(t) * Math.PI) * 56, 0, 0],
  }),
  evaluateWeaponCasterPose: (t) => makeStandardWeaponSwing(t, -18, 66),
  evaluateWeaponFirstPersonPose: (t) => makeStandardWeaponFp(t),
  evaluateSkillPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { scale: [1, 1, 1] };
    const e = easeOutCubic(t);
    return { position: [0, -10 + e * 12, e * 55], scale: [1, 0.3 + 0.85 * Math.sin(t * Math.PI), 1] };
  },
  evaluateUltPose: (_bone, t, phase): BonePose => {
    if (phase === 'idle') return { rotation: [0, t * 180, 0] };
    if (phase === 'ult_charge') {
      const e = easeInOutCubic(t);
      return { scale: [0.3 + 0.7 * e, 0.1 + 0.9 * e, 0.3 + 0.7 * e], rotation: [0, e * 210, 0] };
    }
    return { rotation: [0, t * 240, 0], scale: [1 + 0.2 * Math.sin(t * Math.PI), 1 + 0.15 * Math.sin(t * Math.PI), 1 + 0.2 * Math.sin(t * Math.PI)] };
  },
  evaluateSkillHitboxOffset: (t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward + easeOutCubic(t) * cfg.travelDistance * 0.55,
    scale: 1,
    active: true,
  }),
  evaluateUltHitboxOffset: (_t, cfg) => ({
    x: 0,
    y: cfg.hitbox.centerY,
    z: cfg.hitbox.offsetForward,
    scale: 1,
    active: true,
  }),
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(122, 34, phase, t),
};

export const SCARECROW_ABILITIES: AbilityDefinition[] = [
  iceAbility,
  gravityAbility,
  voidAbility,
  poisonAbility,
  crystalAbility,
];
