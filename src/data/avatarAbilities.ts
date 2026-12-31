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
  emissive = true,
  segments = 8
): BedrockCube[] {
  const cubes: BedrockCube[] = [];
  const segLen = radiusPx * 2 * Math.tan(Math.PI / segments) * 1.03;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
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

function makeSimpleWeaponPose(t: number): BonePose {
  const s = Math.sin(clamp01(t) * Math.PI);
  return { rotation: [-42 * s, 18 * s, 0], position: [0, 2 * s, 3 * s] };
}

function makeSimpleWeaponCasterPose(t: number) {
  const s = Math.sin(clamp01(t) * Math.PI);
  return {
    body: [0, -18 * s, 0] as [number, number, number],
    rightArm: [-75 * s - 12, -14 * s, 10 * s] as [number, number, number],
    leftArm: [14 * s, 8 * s, -8 * s] as [number, number, number],
    torsoY: -0.05 * s,
  };
}

function makeSimpleWeaponFpPose(t: number) {
  const s = Math.sin(clamp01(t) * Math.PI);
  return {
    position: [-2 * s, 2 * s, 4 * s] as [number, number, number],
    rotation: [-38 * s, 24 * s, -12 * s] as [number, number, number],
  };
}

function makeMartialCasterPose(
  liftDeg: number,
  spreadDeg: number,
  phase: 'idle' | 'skill' | 'ult_charge' | 'ult_release',
  t: number
) {
  const p = clamp01(t);
  if (phase === 'idle') {
    const b = Math.sin(p * Math.PI * 2) * 4;
    return {
      leftArm: [-12 + b, 6, -12] as [number, number, number],
      rightArm: [-16 - b, -6, 12] as [number, number, number],
      torsoY: b * 0.01,
      torsoLean: 0,
    };
  }
  if (phase === 'skill') {
    const s = Math.sin(p * Math.PI);
    return {
      leftArm: [-55 * s, 18 * s, -spreadDeg * s] as [number, number, number],
      rightArm: [-88 * s, -14 * s, spreadDeg * s] as [number, number, number],
      torsoY: -0.06 * s,
      torsoLean: 12 * s,
    };
  }
  if (phase === 'ult_charge') {
    const e = easeInOutCubic(p);
    return {
      leftArm: [-liftDeg * e, 16 * e, -spreadDeg * e] as [number, number, number],
      rightArm: [-liftDeg * e, -16 * e, spreadDeg * e] as [number, number, number],
      torsoY: -0.1 * e,
      torsoLean: -10 * e,
    };
  }
  const e = easeOutCubic(p);
  return {
    leftArm: [-liftDeg + 58 * e, 10, -18] as [number, number, number],
    rightArm: [-liftDeg + 68 * e, -10, 18] as [number, number, number],
    torsoY: 0,
    torsoLean: 16 * e,
  };
}

/* ============================================================================
 * 11. 霧影の型（Mistbending — 迷魂の霧・隠密転移）
 * ============================================================================ */
const mistSkillBones: BedrockBone[] = [
  {
    name: 'mist_veil',
    pivot: [0, 20, 12],
    cubes: [
      makeBox(0, 22, 12, 18, 30, 3, 'primary', { emissive: true }),
      makeBox(-12, 18, 15, 7, 26, 4, 'secondary', {
        pivot: [-12, 18, 15],
        rotation: [0, 18, -8],
      }),
      makeBox(12, 18, 15, 7, 26, 4, 'secondary', {
        pivot: [12, 18, 15],
        rotation: [0, -18, 8],
      }),
    ],
  },
  {
    name: 'mist_ring',
    pivot: [0, 18, 14],
    cubes: makeOctRing(18, 18, 14, 2.8, 3.2, 'core', false, true),
  },
];

const mistUltBones: BedrockBone[] = [
  {
    name: 'fog_pillar_l',
    pivot: [-36, 26, 26],
    cubes: [
      makeBox(-36, 26, 26, 9, 52, 9, 'secondary'),
      makeBox(-36, 30, 26, 5, 44, 5, 'core', { emissive: true }),
    ],
  },
  {
    name: 'fog_pillar_r',
    pivot: [36, 26, 26],
    cubes: [
      makeBox(36, 26, 26, 9, 52, 9, 'secondary'),
      makeBox(36, 30, 26, 5, 44, 5, 'core', { emissive: true }),
    ],
  },
  {
    name: 'fog_lantern_ring',
    pivot: [0, 34, 26],
    cubes: [
      ...makeOctRing(38, 34, 26, 3.5, 4, 'primary', false, true),
      makeBox(-38, 40, 26, 5, 8, 5, 'core', { emissive: true }),
      makeBox(38, 40, 26, 5, 8, 5, 'core', { emissive: true }),
      makeBox(0, 40, -12, 5, 8, 5, 'core', { emissive: true }),
      makeBox(0, 40, 64, 5, 8, 5, 'core', { emissive: true }),
    ],
  },
  {
    name: 'fog_canopy',
    pivot: [0, 56, 26],
    cubes: [
      makeBox(0, 56, 26, 62, 5, 62, 'dark'),
      makeBox(0, 58, 26, 28, 3, 28, 'core', { emissive: true }),
    ],
  },
];

const mistWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      makeBox(0, 2, 0, 2.2, 7, 2.2, 'dark'),
      makeBox(0, 9, 0, 9, 8, 1.5, 'primary', { emissive: true }),
      makeBox(0, 13, 0, 11, 3.5, 1.2, 'secondary', { emissive: true }),
    ],
  },
];

const mistAbility: AbilityDefinition = {
  id: 'mist',
  entitySkillId: 'elemental:mist_blink',
  entityUltId: 'elemental:mist_fog',
  itemSkillId: 'elemental:mist_skill_scroll',
  itemUltId: 'elemental:mist_ult_scroll',
  nameJa: '霧影',
  styleJa: '霧影の型',
  avatarMotifJa: '迷魂の霧・隠密転移（SSR伝説）',
  descriptionJa:
    '攻撃の代わりに敵の背後へ瞬間転移し透明化する隠密アサシン型。ウルトは視界を奪い方向感覚を狂わせる「迷魂の濃霧」を4.6秒展開する。',
  accentHex: '#64748B',
  secondaryHex: '#38BDF8',
  coreHex: '#E0F2FE',
  darkHex: '#0F172A',
  ambientTintHex: '#0D1B2A',
  roleTag: 'mist',
  bonusHpHearts: 11,
  weapon: {
    itemId: 'elemental:mist_weapon',
    iconName: 'elemental_mist_weapon',
    nameJa: '霧隠の扇刃',
    summaryJa: '命中時に短い加速を得て間合いを外す蒼霧の双扇。',
    attackDamage: 8,
    swingDelaySec: 0.14,
    swingCooldownSec: 0.54,
    onHitEffectId: 'speed',
    onHitDurationSec: 2,
    onHitAmplifier: 0,
    onHitKnockback: 0.4,
  },
  telegraphCueJa: '蒼白い霧の柱が左右に立ち上がり、頭上を暗雲と灯籠環が覆い始める',
  skill: {
    id: 'mist_blink',
    nameJa: '幻霧の転移',
    summaryJa: 'HP・位置・目線を3秒前の状態へ即座に巻き戻す。',
    mechanicId: 'phantom_blink',
    mechanicLabelJa: 'HP・位置・目線を3秒前へ逆行',
    mechanicDetailJa: '常時0.25秒おきに記録している自身のHP・座標・視点向きを、発動時に3秒前の状態へそのまま巻き戻す。',
    damage: 0,
    cooldownSec: 11.0,
    castTimeSec: 0.15,
    activeDurationSec: 0.75,
    travelDistance: 8.5,
    knockbackHorizontal: 0.4,
    knockbackVertical: 0.15,
    effectId: 'blindness',
    effectDurationSec: 0.7,
    effectAmplifier: 0,
    hitbox: { width: 3.4, height: 2.2, depth: 3.2, offsetForward: 1.8, centerY: 1.2 },
    particleId: 'minecraft:crit_particle',
    particleCount: 4,
    selfShakeIntensity: 0.2,
    selfShakeDurationSec: 0.2,
    selfSlowDurationSec: 0.2,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'mist_fog',
    nameJa: '迷魂の濃霧',
    summaryJa: '4.6秒間、境界リング付きの迷魂の霧を展開。術者は透明＆高速、敵は短時間撹乱＆弾き飛ばし＋締めの拡散波。',
    mechanicId: 'fog_of_lost_souls',
    mechanicLabelJa: '透明領域＋境界明示の撹乱霧',
    mechanicDetailJa: '霧の境界が光で可視化され、内の敵へ短い暗闇(0.9秒)・吐き気(1.2秒)と弾き飛ばし＆終了時の拡散波を放つ。',
    damage: 4,
    cooldownSec: 34,
    castTimeSec: 1.75,
    activeDurationSec: 4.6,
    travelDistance: 0,
    knockbackHorizontal: 1.35,
    knockbackVertical: 0.28,
    effectId: 'nausea',
    effectDurationSec: 1.2,
    effectAmplifier: 0,
    hitbox: { width: 5.8, height: 4.0, depth: 5.8, offsetForward: 1.8, centerY: 2.0 },
    particleId: 'minecraft:crit_particle',
    particleCount: 4,
    selfShakeIntensity: 0.3,
    selfShakeDurationSec: 0.5,
    selfSlowDurationSec: 0.4,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: false,
    chargeOffsetForward: 1.8,
  },
  skillBones: mistSkillBones,
  ultBones: mistUltBones,
  weaponBones: mistWeaponBones,
  evaluateWeaponPose: (_bone, t) => makeSimpleWeaponPose(t),
  evaluateWeaponCasterPose: makeSimpleWeaponCasterPose,
  evaluateWeaponFirstPersonPose: makeSimpleWeaponFpPose,
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(102, 26, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const p = easeOutCubic(t);
    const fade = t < 0.72 ? 1 : Math.max(0, (1 - t) / 0.28);
    if (boneName === 'mist_veil') {
      return {
        position: [0, p * 4, p * 12],
        rotation: [0, p * 35, 0],
        scale: [1 + p * 0.6, fade, 1 + p * 0.5],
      };
    }
    return {
      position: [0, 0, p * 18],
      rotation: [0, t * 320, 0],
      scale: [0.5 + p * 1.4, fade, 0.5 + p * 1.4],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      if (boneName === 'fog_canopy') {
        return { position: [0, (1 - p) * 24, 0], scale: [0.4 + p * 0.6, p, 0.4 + p * 0.6] };
      }
      return { position: [0, -14 + p * 14, 0], rotation: [0, p * 140, 0], scale: [0.5 + p * 0.5, p, 0.5 + p * 0.5] };
    }
    const fade = t < 0.85 ? 1 : Math.max(0, (1 - t) / 0.15);
    if (boneName === 'fog_lantern_ring') {
      return {
        position: [0, Math.sin(t * Math.PI * 4) * 4, 0],
        rotation: [0, t * 420, 0],
        scale: [1.0 + Math.sin(t * Math.PI) * 0.18, fade, 1.0 + Math.sin(t * Math.PI) * 0.18],
      };
    }
    if (boneName === 'fog_pillar_l') {
      return {
        position: [Math.sin(t * Math.PI * 3) * 8, 0, Math.cos(t * Math.PI * 3) * 8],
        rotation: [0, t * 260, 0],
        scale: [fade, fade, fade],
      };
    }
    if (boneName === 'fog_pillar_r') {
      return {
        position: [-Math.sin(t * Math.PI * 3) * 8, 0, -Math.cos(t * Math.PI * 3) * 8],
        rotation: [0, -t * 260, 0],
        scale: [fade, fade, fade],
      };
    }
    return {
      position: [0, Math.sin(t * Math.PI * 2) * 3, 0],
      rotation: [0, t * 120, 0],
      scale: [1.1 * fade, fade, 1.1 * fade],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(Math.min(1, t * 1.15)),
      scale: t < 0.85 ? 1 : 0.6,
      active: t >= 0.05 && t <= 0.9,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward,
      scale: 1,
      active: t >= 0.04 && t <= 0.96,
    };
  },
};

/* ============================================================================
 * 12. 鏡反の型（Mirror / Redirect — 気流の受け流し＆反転反撃）
 * ============================================================================ */
const mirrorSkillBones: BedrockBone[] = [
  {
    name: 'parry_outer',
    pivot: [0, 22, 16],
    cubes: makeOctRing(20, 22, 16, 3.2, 3.6, 'secondary', true, true),
  },
  {
    name: 'parry_inner',
    pivot: [0, 22, 18],
    cubes: [
      ...makeOctRing(12, 22, 18, 2.5, 2.5, 'core', true, true),
      makeBox(0, 22, 18, 12, 12, 2, 'primary', { emissive: true }),
    ],
  },
];

const mirrorUltBones: BedrockBone[] = [
  {
    name: 'taiji_halo',
    pivot: [0, 28, -4],
    cubes: [
      ...makeOctRing(30, 28, -4, 4, 4, 'secondary', true, true),
      makeBox(-9, 28, -4, 16, 16, 3, 'primary', { emissive: true }),
      makeBox(9, 28, -4, 16, 16, 3, 'core', { emissive: true }),
    ],
  },
  {
    name: 'mirror_arc_beam',
    pivot: [0, 22, 16],
    cubes: [
      makeBox(0, 22, 36, 12, 10, 44, 'core', { emissive: true }),
      makeBox(-12, 22, 32, 6, 14, 34, 'secondary', {
        pivot: [-12, 22, 32],
        rotation: [0, 12, 0],
        emissive: true,
      }),
      makeBox(12, 22, 32, 6, 14, 34, 'secondary', {
        pivot: [12, 22, 32],
        rotation: [0, -12, 0],
        emissive: true,
      }),
    ],
  },
];

const mirrorWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      makeBox(0, 2, 0, 2.2, 6, 2.2, 'dark'),
      ...makeOctRing(6.5, 11, 0, 1.8, 1.8, 'secondary', true, true),
      makeBox(0, 11, 0, 4, 4, 1.4, 'core', { emissive: true }),
    ],
  },
];

const mirrorAbility: AbilityDefinition = {
  id: 'mirror',
  entitySkillId: 'elemental:mirror_parry',
  entityUltId: 'elemental:mirror_redirect',
  itemSkillId: 'elemental:mirror_skill_scroll',
  itemUltId: 'elemental:mirror_ult_scroll',
  nameJa: '鏡反',
  styleJa: '鏡反の型',
  avatarMotifJa: '雷光受け流し・鏡水反撃（SSR伝説）',
  descriptionJa:
    '攻撃を受ける前提で構え、デバフを解除＆相手の攻撃を倍返しにする唯一のカウンター型。ウルトは自分の状態異常を敵へ転写し減少HPに比例した逆転光撃を放つ。',
  accentHex: '#0EA5E9',
  secondaryHex: '#FBBF24',
  coreHex: '#FEF9C3',
  darkHex: '#0C4A6E',
  ambientTintHex: '#0A2239',
  roleTag: 'mirror',
  bonusHpHearts: 13,
  weapon: {
    itemId: 'elemental:mirror_weapon',
    iconName: 'elemental_mirror_weapon',
    nameJa: '円鏡の護輪',
    summaryJa: '受け流しに長けた金蒼の護輪。命中時に短時間の吸収を得る。',
    attackDamage: 5,
    swingDelaySec: 0.16,
    swingCooldownSec: 0.6,
    onHitEffectId: 'absorption',
    onHitDurationSec: 3,
    onHitAmplifier: 0,
    onHitKnockback: 0.5,
  },
  telegraphCueJa: '術者の背後に金蒼の太極鏡輪が浮かび、光を受け流す構えに入る',
  skill: {
    id: 'mirror_parry',
    nameJa: '気流の受け流し',
    summaryJa: '1.55秒間、光の結界でデバフ解除＆耐性IV。直前の攻撃者を受け流すと2.2倍反撃＋HP回復＆加速！',
    mechanicId: 'chi_parry',
    mechanicLabelJa: 'パリィ2.2倍反撃＋HP回復',
    mechanicDetailJa: '構え中は光の輪で明示され、直前の攻撃者へ2.2倍の痛快カウンター＋HP3回復＋加速（通常接触は1.5倍）。',
    damage: 5,
    cooldownSec: 8.5,
    castTimeSec: 0.12,
    activeDurationSec: 1.55,
    travelDistance: 0.8,
    knockbackHorizontal: 2.35,
    knockbackVertical: 0.55,
    effectId: 'weakness',
    effectDurationSec: 0.8,
    effectAmplifier: 1,
    hitbox: { width: 3.6, height: 2.6, depth: 2.4, offsetForward: 1.2, centerY: 1.35 },
    particleId: 'minecraft:crit_particle',
    particleCount: 3,
    selfShakeIntensity: 0.18,
    selfShakeDurationSec: 0.25,
    selfSlowDurationSec: 0.7,
    selfSlowAmplifier: 1,
  },
  ult: {
    id: 'mirror_redirect',
    nameJa: '雷光反転の儀',
    summaryJa: '自身の全デバフを剥がして敵へ転写し、減少HPに比例した逆転光撃を放つ。被弾者には雷鳴と呪文音で合図する。',
    mechanicId: 'redirect_judgment',
    mechanicLabelJa: '状態異常転写＋低HP逆転砲',
    mechanicDetailJa: '自分のデバフを敵へ短時間(最大1.5秒)押し付け、減少HP×0.8を上乗せした光のライン付き大反撃ビームで貫く。',
    damage: 11,
    cooldownSec: 34,
    castTimeSec: 1.9,
    activeDurationSec: 1.85,
    travelDistance: 7.5,
    knockbackHorizontal: 2.5,
    knockbackVertical: 0.65,
    effectId: 'weakness',
    effectDurationSec: 1,
    effectAmplifier: 1,
    hitbox: { width: 3.8, height: 2.4, depth: 6.2, offsetForward: 3.2, centerY: 1.45 },
    particleId: 'minecraft:crit_particle',
    particleCount: 4,
    selfShakeIntensity: 0.34,
    selfShakeDurationSec: 0.45,
    selfSlowDurationSec: 0.8,
    selfSlowAmplifier: 1,
    followCasterDuringCharge: true,
    chargeOffsetForward: 0,
  },
  skillBones: mirrorSkillBones,
  ultBones: mirrorUltBones,
  weaponBones: mirrorWeaponBones,
  evaluateWeaponPose: (_bone, t) => makeSimpleWeaponPose(t),
  evaluateWeaponCasterPose: makeSimpleWeaponCasterPose,
  evaluateWeaponFirstPersonPose: makeSimpleWeaponFpPose,
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(110, 32, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const fade = t < 0.82 ? 1 : Math.max(0, (1 - t) / 0.18);
    if (boneName === 'parry_outer') {
      return {
        rotation: [0, 0, t * 240],
        scale: [0.6 + Math.min(0.45, t * 1.6), 0.6 + Math.min(0.45, t * 1.6), fade],
      };
    }
    return {
      rotation: [0, 0, -t * 360],
      scale: [0.7 + Math.sin(t * Math.PI * 3) * 0.15, 0.7 + Math.sin(t * Math.PI * 3) * 0.15, fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      if (boneName === 'taiji_halo') {
        return { rotation: [0, 0, p * 360], scale: [0.35 + p * 0.7, 0.35 + p * 0.7, 1] };
      }
      return { scale: [0.01, 0.01, 0.01] };
    }
    const fade = t < 0.84 ? 1 : Math.max(0, (1 - t) / 0.16);
    if (boneName === 'taiji_halo') {
      return { rotation: [0, 0, t * 540], scale: [1.15 * fade, 1.15 * fade, 1] };
    }
    const p = easeOutCubic(Math.min(1, t * 1.5));
    return {
      position: [0, 0, p * 26],
      scale: [0.8 + p * 0.5, fade, 0.4 + p * 0.9],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward,
      scale: t < 0.85 ? 1 : 0.7,
      active: t >= 0.03 && t <= 0.94,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    const p = easeOutCubic(Math.min(1, t * 1.4));
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + p * cfg.travelDistance * 0.45,
      scale: 1,
      active: t >= 0.08 && t <= 0.92,
    };
  },
};

/* ============================================================================
 * 13. 音響の型（Sonic / Echo — 飛牛の轟咆・CT阻害＆矢無効）
 * ============================================================================ */
const sonicSkillBones: BedrockBone[] = [
  { name: 'ring_1', pivot: [0, 28, 16], cubes: makeOctRing(11, 28, 16, 3.4, 3.4, 'core', true, true) },
  { name: 'ring_2', pivot: [0, 28, 25], cubes: makeOctRing(19, 28, 25, 3.5, 3.5, 'secondary', true, true) },
  { name: 'ring_3', pivot: [0, 28, 36], cubes: makeOctRing(27, 28, 36, 3.8, 3.8, 'primary', true, true) },
  { name: 'ring_4', pivot: [0, 28, 48], cubes: makeOctRing(35, 28, 48, 3.8, 3.8, 'core', true, true) },
];

const sonicUltBones: BedrockBone[] = [
  {
    name: 'megaphone_a',
    pivot: [0, 34, 24],
    cubes: makeOctRing(35, 34, 24, 5.6, 6.0, 'secondary', true, true),
  },
  {
    name: 'megaphone_b',
    pivot: [0, 34, 48],
    cubes: makeOctRing(54, 34, 48, 6.4, 6.6, 'primary', true, true),
  },
  {
    name: 'megaphone_c',
    pivot: [0, 34, 74],
    cubes: makeOctRing(70, 34, 74, 6.6, 6.6, 'core', true, true),
  },
  {
    name: 'horn_wings',
    pivot: [0, 34, 26],
    cubes: [
      makeBox(-45, 40, 26, 22, 9.5, 50, 'dark', { pivot: [-45, 40, 26], rotation: [0, -18, 22] }),
      makeBox(45, 40, 26, 22, 9.5, 50, 'dark', { pivot: [45, 40, 26], rotation: [0, 18, -22] }),
    ],
  },
];

const sonicWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      makeBox(0, 6, 0, 2, 16, 2, 'dark'),
      makeBox(0, 15, 0, 5, 4, 5, 'primary', { emissive: true }),
      makeBox(0, 19, 0, 2.4, 6, 2.4, 'core', { emissive: true }),
    ],
  },
];

const sonicAbility: AbilityDefinition = {
  id: 'sonic',
  entitySkillId: 'elemental:sonic_disarm',
  entityUltId: 'elemental:sonic_roar',
  itemSkillId: 'elemental:sonic_skill_scroll',
  itemUltId: 'elemental:sonic_ult_scroll',
  nameJa: '音響',
  styleJa: '音響の型',
  avatarMotifJa: '飛牛の轟咆・音波共鳴（SSR伝説）',
  descriptionJa:
    '相手の技CTを強制的に+1.5秒遅延させ慣性も止める妨害特化型。ウルトは飛び道具の矢を消去しながら術者が低空滑空し、敵を「上→外→叩きつけ」の3拍子で翻弄する。',
  accentHex: '#14B8A6',
  secondaryHex: '#E0F2FE',
  coreHex: '#FEF3C7',
  darkHex: '#134E4A',
  ambientTintHex: '#0A2524',
  roleTag: 'sonic',
  bonusHpHearts: 12,
  weapon: {
    itemId: 'elemental:sonic_weapon',
    iconName: 'elemental_sonic_weapon',
    nameJa: '鳴弦の笛戟',
    summaryJa: '命中時に短い共鳴で相手の攻撃テンポを乱す音槍。',
    attackDamage: 5,
    swingDelaySec: 0.16,
    swingCooldownSec: 0.72,
    onHitEffectId: 'mining_fatigue',
    onHitDurationSec: 0.6,
    onHitAmplifier: 0,
    onHitKnockback: 0.35,
  },
  telegraphCueJa: '巨大な音の輪が術者の前方で3重に広がり、空気が低く震え始める',
  skill: {
    id: 'sonic_disarm',
    nameJa: '反響の破音',
    summaryJa: '光の音波リングで敵の勢いを停止＆全技CTを+1.5秒延長！ 詠唱中の敵へ当てると+2dmgの妨害ボーナス。',
    mechanicId: 'echo_disarm',
    mechanicLabelJa: 'CT延長＋詠唱妨害ボーナス',
    mechanicDetailJa: '敵の移動勢いをリセットし技CTを+1.5秒延長。技の詠唱を止めると追加2ダメージ＆固有の破音で合図。',
    damage: 5,
    cooldownSec: 11.0,
    castTimeSec: 0.2,
    activeDurationSec: 0.58,
    travelDistance: 8.0,
    knockbackHorizontal: 0.1,
    knockbackVertical: 0.05,
    effectId: 'mining_fatigue',
    effectDurationSec: 0.8,
    effectAmplifier: 1,
    hitbox: { width: 4.2, height: 3.0, depth: 4.6, offsetForward: 2.3, centerY: 1.7 },
    particleId: 'minecraft:note_particle',
    particleCount: 4,
    selfShakeIntensity: 0.24,
    selfShakeDurationSec: 0.2,
    selfSlowDurationSec: 0.35,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'sonic_roar',
    nameJa: '飛牛の轟咆',
    summaryJa: '3.35秒間、低空滑空しつつ周囲9mの矢を弾く。「打上→吹飛→叩落」の3拍子リズム音と衝撃波で翻弄する。',
    mechanicId: 'sky_bison_roar',
    mechanicLabelJa: '矢消去＋3拍子コンボ音',
    mechanicDetailJa: '飛来する矢を弾き続け、敵へ①低音打上・②高音吹飛・③咆哮叩落の3拍子衝撃波を放つ。',
    damage: 4,
    cooldownSec: 40,
    castTimeSec: 1.9,
    activeDurationSec: 3.35,
    travelDistance: 4.8,
    knockbackHorizontal: 1.45,
    knockbackVertical: 0.72,
    effectId: 'mining_fatigue',
    effectDurationSec: 0.6,
    effectAmplifier: 1,
    hitbox: { width: 6.8, height: 4.6, depth: 7.2, offsetForward: 3.8, centerY: 2.2 },
    particleId: 'minecraft:note_particle',
    particleCount: 5,
    selfShakeIntensity: 0.36,
    selfShakeDurationSec: 0.55,
    selfSlowDurationSec: 0.35,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: true,
    chargeOffsetForward: 1.0,
  },
  skillBones: sonicSkillBones,
  ultBones: sonicUltBones,
  weaponBones: sonicWeaponBones,
  evaluateWeaponPose: (_bone, t) => makeSimpleWeaponPose(t),
  evaluateWeaponCasterPose: makeSimpleWeaponCasterPose,
  evaluateWeaponFirstPersonPose: makeSimpleWeaponFpPose,
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(95, 22, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const idx = boneName === 'ring_1' ? 0 : boneName === 'ring_2' ? 1 : boneName === 'ring_3' ? 2 : 3;
    const lt = clamp01((t - idx * 0.12) / 0.65);
    const s = 0.35 + easeOutCubic(lt) * 1.15;
    const fade = lt > 0 && t < 0.92 ? 1 : 0.05;
    return {
      position: [0, 0, easeOutCubic(lt) * 44],
      scale: [s * fade, s * fade, fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      return {
        scale: [0.3 + p * 0.7, 0.3 + p * 0.7, 0.4 + p * 0.6],
        rotation: [0, 0, boneName === 'horn_wings' ? 0 : p * 90],
      };
    }
    const pulse = 1 + Math.sin(t * Math.PI * 6) * 0.18;
    const fade = t < 0.88 ? 1 : Math.max(0, (1 - t) / 0.12);
    if (boneName === 'horn_wings') {
      return {
        rotation: [Math.sin(t * Math.PI * 4) * 8, 0, 0],
        scale: [fade, fade, fade],
      };
    }
    const zShift = ((t * 2.2) % 1) * 28;
    return {
      position: [0, 0, zShift],
      scale: [pulse * fade, pulse * fade, fade],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(t),
      scale: 1,
      active: t >= 0.04 && t <= 0.92,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + Math.sin(t * Math.PI * 3) * 0.8,
      scale: 1,
      active: t >= 0.04 && t <= 0.95,
    };
  },
};

/* ============================================================================
 * 14. 星霜の型（Comet / Stasis — 黒太陽の日食・位置入替＆時間停滞）
 * ============================================================================ */
const cometSkillBones: BedrockBone[] = [
  {
    name: 'tether_ring',
    pivot: [0, 22, 18],
    cubes: makeOctRing(14, 22, 18, 2.8, 3.0, 'secondary', false, true),
  },
  {
    name: 'tether_orb',
    pivot: [0, 22, 18],
    cubes: [
      makeBox(0, 22, 18, 9, 9, 9, 'core', { emissive: true }),
      makeBox(0, 22, 18, 16, 2, 2, 'primary', { pivot: [0, 22, 18], rotation: [0, 0, 45], emissive: true }),
      makeBox(0, 22, 18, 16, 2, 2, 'primary', { pivot: [0, 22, 18], rotation: [0, 0, -45], emissive: true }),
    ],
  },
];

const cometUltBones: BedrockBone[] = [
  {
    name: 'black_sun',
    pivot: [0, 66, 20],
    cubes: [
      makeBox(0, 66, 20, 34, 34, 34, 'dark'),
      ...makeOctRing(28, 66, 20, 3.6, 3.8, 'secondary', true, true, 6),
      ...makeOctRing(36, 66, 20, 2.6, 2.6, 'core', false, true, 6),
    ],
  },
  {
    name: 'stasis_cage',
    pivot: [0, 20, 20],
    cubes: [
      ...makeOctRing(62, 6, 20, 3.2, 3.4, 'primary', false, true, 6),
      ...makeOctRing(62, 34, 20, 2.8, 2.8, 'secondary', false, true, 6),
      makeBox(-62, 24, 20, 3.0, 42, 3.0, 'core', { emissive: true }),
      makeBox(62, 24, 20, 3.0, 42, 3.0, 'core', { emissive: true }),
      makeBox(0, 24, -42, 3.0, 42, 3.0, 'core', { emissive: true }),
      makeBox(0, 24, 82, 3.0, 42, 3.0, 'core', { emissive: true }),
    ],
  },
];

const cometWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      makeBox(0, 6, 0, 2, 16, 2, 'dark'),
      makeBox(0, 16, 0, 6, 6, 6, 'secondary', { emissive: true }),
      makeBox(0, 16, 0, 3.6, 3.6, 3.6, 'dark'),
      makeBox(0, 20, 0, 2.5, 2.5, 2.5, 'core', { emissive: true }),
    ],
  },
];

const cometAbility: AbilityDefinition = {
  id: 'comet',
  entitySkillId: 'elemental:comet_swap',
  entityUltId: 'elemental:comet_eclipse',
  itemSkillId: 'elemental:comet_skill_scroll',
  itemUltId: 'elemental:comet_ult_scroll',
  nameJa: '星霜',
  styleJa: '星霜の型',
  avatarMotifJa: '日食の時停・彗星引力（SSR伝説）',
  descriptionJa:
    '敵と自分の立ち位置を丸ごと入れ替えるトリッキーな空間操作型。ウルトは黒太陽（日食）で4.4秒間、敵と矢を完全停滞させ術者だけが超加速で動ける。',
  accentHex: '#6366F1',
  secondaryHex: '#F97316',
  coreHex: '#FEF08A',
  darkHex: '#09090B',
  ambientTintHex: '#130E24',
  roleTag: 'comet',
  bonusHpHearts: 12,
  weapon: {
    itemId: 'elemental:comet_weapon',
    iconName: 'elemental_comet_weapon',
    nameJa: '彗星の星杖',
    summaryJa: '命中時に短い跳躍上昇を得る漆黒と金の星杖。',
    attackDamage: 7,
    swingDelaySec: 0.17,
    swingCooldownSec: 0.6,
    onHitEffectId: 'jump_boost',
    onHitDurationSec: 2,
    onHitAmplifier: 1,
    onHitKnockback: 0.5,
  },
  telegraphCueJa: '頭上に漆黒の太陽（日食）が昇り、紅金のコロナ環が空間を縛り始める',
  skill: {
    id: 'comet_swap',
    nameJa: '流星の位置入替',
    summaryJa: '命中した敵と光の線で位置を入替えて叩き落とす（元の場所には戻らない）。',
    mechanicId: 'meteor_tether',
    mechanicLabelJa: '位置入替スワップ（帰還なし）',
    mechanicDetailJa: '最初に命中した敵と光のラインで位置を入替えて転移音で合図し、叩き落とし＆短い鈍化を与える。',
    damage: 6,
    cooldownSec: 9.0,
    castTimeSec: 0.18,
    activeDurationSec: 1.1,
    travelDistance: 10.5,
    knockbackHorizontal: 0.2,
    knockbackVertical: -0.9,
    effectId: 'slowness',
    effectDurationSec: 0.6,
    effectAmplifier: 0,
    hitbox: { width: 3.0, height: 2.4, depth: 3.0, offsetForward: 2.0, centerY: 1.3 },
    particleId: 'minecraft:crit_particle',
    particleCount: 4,
    selfShakeIntensity: 0.22,
    selfShakeDurationSec: 0.22,
    selfSlowDurationSec: 0.25,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'comet_eclipse',
    nameJa: '日食の時停',
    summaryJa: '4.4秒間、境界リング内で敵と矢の時間を完全停止！ 崩壊までのカウントダウン後に12dmgの重力爆発。',
    mechanicId: 'eclipse_stasis',
    mechanicLabelJa: 'カウント付き時停＋崩壊爆発',
    mechanicDetailJa: '敵・矢を凍結し術者のみ超加速。時停音と時計のカウント音を響かせ、終了直前に12dmgの崩壊爆発。',
    damage: 12,
    cooldownSec: 38,
    castTimeSec: 2.1,
    activeDurationSec: 4.4,
    travelDistance: 0,
    knockbackHorizontal: 2.0,
    knockbackVertical: 0.9,
    effectId: 'slowness',
    effectDurationSec: 0.4,
    effectAmplifier: 10,
    hitbox: { width: 8.4, height: 4.8, depth: 8.4, offsetForward: 1.4, centerY: 2.2 },
    particleId: 'minecraft:crit_particle',
    particleCount: 3,
    selfShakeIntensity: 0.38,
    selfShakeDurationSec: 0.55,
    selfSlowDurationSec: 0.25,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: false,
    chargeOffsetForward: 1.4,
  },
  skillBones: cometSkillBones,
  ultBones: cometUltBones,
  weaponBones: cometWeaponBones,
  evaluateWeaponPose: (_bone, t) => makeSimpleWeaponPose(t),
  evaluateWeaponCasterPose: makeSimpleWeaponCasterPose,
  evaluateWeaponFirstPersonPose: makeSimpleWeaponFpPose,
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(125, 28, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const p = easeOutCubic(t);
    const fade = t < 0.78 ? 1 : Math.max(0, (1 - t) / 0.22);
    if (boneName === 'tether_ring') {
      return {
        position: [0, 0, p * 44],
        rotation: [0, t * 480, 0],
        scale: [0.5 + p * 0.9, fade, 0.5 + p * 0.9],
      };
    }
    return {
      position: [0, Math.sin(t * Math.PI) * 8, p * 44],
      rotation: [t * 360, t * 540, 0],
      scale: [fade, fade, fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      if (boneName === 'black_sun') {
        return { position: [0, (1 - p) * 28, 0], rotation: [0, p * 180, 0], scale: [0.3 + p * 0.8, 0.3 + p * 0.8, 0.3 + p * 0.8] };
      }
      return { position: [0, -18 + p * 18, 0], scale: [0.5 + p * 0.5, p, 0.5 + p * 0.5] };
    }
    const drop = t >= 0.86 ? easeOutCubic((t - 0.86) / 0.14) : 0;
    const fade = t < 0.95 ? 1 : Math.max(0, (1 - t) / 0.05);
    if (boneName === 'black_sun') {
      return {
        position: [0, -drop * 42, 0],
        rotation: [0, t * 180, Math.sin(t * Math.PI * 2) * 10],
        scale: [(1 + drop * 0.5) * fade, (1 + drop * 0.5) * fade, (1 + drop * 0.5) * fade],
      };
    }
    return {
      rotation: [0, t * 45, 0],
      scale: [1.02 * fade, fade, 1.02 * fade],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(t),
      scale: 1,
      active: t >= 0.06 && t <= 0.92,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward,
      scale: 1,
      active: t >= 0.03 && t <= 0.97,
    };
  },
};

/* ============================================================================
 * 15. 陽炎の型（Smoke / Sun Warrior — 設置機雷＆双竜飛行）
 * ============================================================================ */
const smokeSkillBones: BedrockBone[] = [
  {
    name: 'mine_l',
    pivot: [-16, 4, 24],
    cubes: [
      makeBox(-16, 3, 24, 12, 3, 12, 'dark'),
      makeBox(-16, 6, 24, 7, 4, 7, 'primary', { emissive: true }),
      makeBox(-16, 9, 24, 3, 4, 3, 'core', { emissive: true }),
    ],
  },
  {
    name: 'mine_c',
    pivot: [0, 4, 34],
    cubes: [
      makeBox(0, 3, 34, 12, 3, 12, 'dark'),
      makeBox(0, 6, 34, 7, 4, 7, 'secondary', { emissive: true }),
      makeBox(0, 9, 34, 3, 4, 3, 'core', { emissive: true }),
    ],
  },
  {
    name: 'mine_r',
    pivot: [16, 4, 24],
    cubes: [
      makeBox(16, 3, 24, 12, 3, 12, 'dark'),
      makeBox(16, 6, 24, 7, 4, 7, 'primary', { emissive: true }),
      makeBox(16, 9, 24, 3, 4, 3, 'core', { emissive: true }),
    ],
  },
];

const smokeUltBones: BedrockBone[] = [
  {
    name: 'wing_l',
    pivot: [-10, 24, 4],
    cubes: [
      makeBox(-24, 28, 0, 28, 4, 16, 'primary', { pivot: [-10, 24, 4], rotation: [8, 12, -16], emissive: true }),
      makeBox(-36, 32, -8, 22, 3, 12, 'secondary', { pivot: [-24, 28, 0], rotation: [10, 20, -24], emissive: true }),
      makeBox(-18, 26, 8, 16, 3, 8, 'core', { emissive: true }),
    ],
  },
  {
    name: 'wing_r',
    pivot: [10, 24, 4],
    cubes: [
      makeBox(24, 28, 0, 28, 4, 16, 'secondary', { pivot: [10, 24, 4], rotation: [8, -12, 16], emissive: true }),
      makeBox(36, 32, -8, 22, 3, 12, 'primary', { pivot: [24, 28, 0], rotation: [10, -20, 24], emissive: true }),
      makeBox(18, 26, 8, 16, 3, 8, 'core', { emissive: true }),
    ],
  },
  {
    name: 'tail_plume',
    pivot: [0, 20, -14],
    cubes: [
      makeBox(0, 20, -20, 12, 6, 26, 'core', { emissive: true }),
      makeBox(0, 22, -38, 7, 5, 22, 'primary', { emissive: true }),
    ],
  },
];

const smokeWeaponBones: BedrockBone[] = [
  {
    name: 'weapon_root',
    pivot: [0, 0, 0],
    cubes: [
      makeBox(0, 2, 0, 2, 5, 2, 'dark'),
      ...makeOctRing(5.5, 10, 0, 1.8, 1.8, 'primary', true, true),
      makeBox(0, 10, 0, 3.5, 3.5, 1.5, 'secondary', { emissive: true }),
    ],
  },
];

const smokeAbility: AbilityDefinition = {
  id: 'smoke',
  entitySkillId: 'elemental:smoke_mines',
  entityUltId: 'elemental:smoke_flight',
  itemSkillId: 'elemental:smoke_skill_scroll',
  itemUltId: 'elemental:smoke_ult_scroll',
  nameJa: '陽炎',
  styleJa: '陽炎の型',
  avatarMotifJa: '太陽戦士の双竜舞・機雷術（SSR伝説）',
  descriptionJa:
    'フィールドに7秒間残る接近起爆型の炎機雷を設置できるトラッパー＆空中機動型。ウルトは自分の視点方向へ実際に飛行し炎の軌跡を残して突撃する。',
  accentHex: '#F43F5E',
  secondaryHex: '#06B6D4',
  coreHex: '#FDE047',
  darkHex: '#3B0764',
  ambientTintHex: '#250D1E',
  roleTag: 'smoke',
  bonusHpHearts: 9,
  weapon: {
    itemId: 'elemental:smoke_weapon',
    iconName: 'elemental_smoke_weapon',
    nameJa: '焔舞の双環',
    summaryJa: '命中時に短い加速を宿す太陽戦士の踊り環。',
    attackDamage: 8,
    swingDelaySec: 0.14,
    swingCooldownSec: 0.53,
    onHitEffectId: 'speed',
    onHitDurationSec: 1.5,
    onHitAmplifier: 0,
    onHitKnockback: 0.45,
  },
  telegraphCueJa: '蒼・紅・金の竜翼が術者の背中に広がり、上昇気流が巻き起こる',
  skill: {
    id: 'smoke_mines',
    nameJa: '陽炎の機雷',
    summaryJa: '警告リング付きの炎機雷を3基設置！ 5.5秒間残り、接近すると一瞬の警報後に起爆＆周囲の機雷と誘爆連鎖する。',
    mechanicId: 'ember_mines',
    mechanicLabelJa: '警告リング＆誘爆機雷×3',
    mechanicDetailJa: '5.5秒間残る視認しやすい炎リング罠×3。敵の接近で警報音→0.25秒後に起爆＆隣接機雷へ誘爆連鎖（炎上3秒）。',
    damage: 8,
    cooldownSec: 10.0,
    castTimeSec: 0.2,
    activeDurationSec: 1.15,
    travelDistance: 4.5,
    knockbackHorizontal: 1.6,
    knockbackVertical: 0.85,
    effectId: 'fire_resistance',
    effectDurationSec: 0,
    effectAmplifier: 0,
    hitbox: { width: 4.2, height: 1.6, depth: 3.4, offsetForward: 2.2, centerY: 0.7 },
    particleId: 'minecraft:basic_flame_particle',
    particleCount: 4,
    selfShakeIntensity: 0.2,
    selfShakeDurationSec: 0.2,
    selfSlowDurationSec: 0.2,
    selfSlowAmplifier: 0,
  },
  ult: {
    id: 'smoke_flight',
    nameJa: '双竜の空中舞',
    summaryJa: '4.0秒間、翼を背負って常時浮遊！ 急降下予告カウント後に地面へ落下し全方位20dmgの爆轟を叩き込む。',
    mechanicId: 'dragon_dance_flight',
    mechanicLabelJa: '常時浮遊＋急降下爆轟',
    mechanicDetailJa: '蒼紅金の翼が飛行中も背中に追従し、テレポートなしで常時浮遊しながら滑空した後に全方位20dmgの急降下爆撃。',
    damage: 7,
    cooldownSec: 38,
    castTimeSec: 1.65,
    activeDurationSec: 4.0,
    travelDistance: 12.0,
    knockbackHorizontal: 1.9,
    knockbackVertical: 0.65,
    effectId: 'fire_resistance',
    effectDurationSec: 0,
    effectAmplifier: 0,
    hitbox: { width: 4.4, height: 2.8, depth: 3.8, offsetForward: 0.5, centerY: 1.5 },
    particleId: 'minecraft:basic_flame_particle',
    particleCount: 5,
    selfShakeIntensity: 0.34,
    selfShakeDurationSec: 0.45,
    selfSlowDurationSec: 0.15,
    selfSlowAmplifier: 0,
    followCasterDuringCharge: true,
    chargeOffsetForward: 0,
  },
  skillBones: smokeSkillBones,
  ultBones: smokeUltBones,
  weaponBones: smokeWeaponBones,
  evaluateWeaponPose: (_bone, t) => makeSimpleWeaponPose(t),
  evaluateWeaponCasterPose: makeSimpleWeaponCasterPose,
  evaluateWeaponFirstPersonPose: makeSimpleWeaponFpPose,
  evaluateCasterPose: (phase, t) => makeMartialCasterPose(108, 36, phase, t),
  evaluateSkillPose(boneName, t): BonePose {
    const p = easeOutCubic(Math.min(1, t * 1.4));
    const pulse = 1 + Math.sin(t * Math.PI * 6) * 0.15;
    const fade = t < 0.85 ? 1 : Math.max(0, (1 - t) / 0.15);
    const delay = boneName === 'mine_l' ? 0 : boneName === 'mine_c' ? 0.12 : 0.24;
    const drop = easeOutCubic(clamp01((t - delay) / 0.4));
    return {
      position: [0, (1 - drop) * 14, p * 4],
      rotation: [0, t * 240, 0],
      scale: [pulse * fade, fade, pulse * fade],
    };
  },
  evaluateUltPose(boneName, t, phase): BonePose {
    if (phase === 'ult_charge') {
      const p = easeInOutCubic(t);
      const flap = boneName === 'wing_l' ? -18 * p : boneName === 'wing_r' ? 18 * p : 0;
      return { rotation: [0, 0, flap], scale: [0.3 + p * 0.7, 0.3 + p * 0.7, 0.3 + p * 0.7] };
    }
    const flapAngle = Math.sin(t * Math.PI * 10) * 24;
    const fade = t < 0.9 ? 1 : Math.max(0, (1 - t) / 0.1);
    if (boneName === 'wing_l') {
      return { rotation: [8, 0, -flapAngle], scale: [fade, fade, fade] };
    }
    if (boneName === 'wing_r') {
      return { rotation: [8, 0, flapAngle], scale: [fade, fade, fade] };
    }
    return {
      position: [0, Math.sin(t * Math.PI * 8) * 3, 0],
      scale: [fade, fade, 1 + Math.sin(t * Math.PI * 12) * 0.25],
    };
  },
  evaluateSkillHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward,
      scale: 1,
      active: t >= 0.2 && t <= 0.95,
    };
  },
  evaluateUltHitboxOffset(t, cfg) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + Math.sin(t * Math.PI) * 1.2,
      scale: 1,
      active: t >= 0.04 && t <= 0.96,
    };
  },
};

export const AVATAR_ABILITIES: AbilityDefinition[] = [
  mistAbility,
  mirrorAbility,
  sonicAbility,
  cometAbility,
  smokeAbility,
];
