import JSZip from 'jszip';
import { ABILITIES } from '../data/abilities';
import type {
  AbilityDefinition,
  AbilityParamsMap,
  BedrockBone,
  BonePose,
  ElementId,
  WeaponExportMode,
} from '../types/addon';
import {
  UI_ICON_KINDS,
  canvasToPngBytes,
  createEntityTextureCanvas,
  createFloatingLabelTextureCanvas,
  createGachaIconCanvas,
  createItemIconCanvas,
  createPackIconCanvas,
  createRaidBossTextureCanvas,
  createRankingTextTextureCanvas,
  createScarecrowTextureCanvas,
  createTrainingDummyTextureCanvas,
  createUiIconCanvas,
  createWeaponIconCanvas,
  getRegionUvBounds,
} from './textureGenerator';
import {
  BEDROCK_LANG_CODES,
  SUPPORTED_LANGS,
  buildItemLoreMapByLang,
  buildLocalizedLangFile,
  type SupportedLang,
} from './i18nBedrock';
import {
  ULT_MODEL_SCALE,
  buildUltHitboxTrack,
  getWeaponDisplayScale,
} from './ultHitboxSync';

/** Generates a fresh RFC-4122 v4 UUID on every call */
function generateRandomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

interface PackUuids {
  bpHeader: string;
  bpDataModule: string;
  bpScriptModule: string;
  rpHeader: string;
  rpModule: string;
}

/** Creates a brand-new linked UUID set for BP & RP on each export */
function createFreshPackUuids(): PackUuids {
  return {
    bpHeader: generateRandomUuid(),
    bpDataModule: generateRandomUuid(),
    bpScriptModule: generateRandomUuid(),
    rpHeader: generateRandomUuid(),
    rpModule: generateRandomUuid(),
  };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

interface HitboxTrackPoint {
  t: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  active: boolean;
}

/**
 * Samples the exact 3D preview hitbox curve so Bedrock server hit detection
 * matches Viewport3D.tsx 1:1 across every mechanic, sway, boomerang, and scale change.
 */
function buildHitboxTrack(
  evaluator: AbilityDefinition['evaluateSkillHitboxOffset'],
  moveConfig: AbilityDefinition['skill'],
  sampleCount = 20
): HitboxTrackPoint[] {
  const pts: HitboxTrackPoint[] = [];
  for (let i = 0; i <= sampleCount; i++) {
    const t = i / sampleCount;
    const o = evaluator(t, moveConfig);
    pts.push({
      t: round3(t),
      x: round2(o.x),
      y: round2(o.y),
      z: round2(o.z),
      scale: round2(Math.max(0, o.scale)),
      active: Boolean(o.active),
    });
  }
  return pts;
}

/**
 * Converts studio preview coords (+Z = forward) into Minecraft Bedrock entity model space (-Z = forward).
 * Without this flip, Bedrock entities fire every attack backward behind the player's head!
 */
const toBedrockOrigin = (
  origin: [number, number, number],
  size: [number, number, number]
): [number, number, number] => [
  round2(origin[0]),
  round2(origin[1]),
  round2(-(origin[2] + size[2])),
];

const toBedrockVec3 = (v: [number, number, number]): [number, number, number] => [
  round2(v[0]),
  round2(v[1]),
  round2(-v[2]),
];

/**
 * Converts studio preview Euler rotation (+Z forward) to Bedrock animation Euler rotation (-Z forward).
 * Mojang's vanilla animations prove X-pitch keeps the SAME sign (e.g. rightArm -90° = forward -Z,
 * upright sword +90° = forward -Z), while Y-yaw flips under Z-reflection.
 */
const toBedrockRot = (r: [number, number, number]): [number, number, number] => [
  round2(r[0]),
  round2(-r[1]),
  round2(r[2]),
];

/**
 * Converts our shared BedrockBone array into valid Minecraft Bedrock 1.12.0 .geo.json
 * Front / Forward is strictly -Z (North in Blockbench) so spawned entities fire straight ahead.
 */
export function buildGeometryJson(
  geometryId: string,
  bones: BedrockBone[]
): string {
  const geoBones = bones.map((bone) => ({
    name: bone.name,
    ...(bone.parent ? { parent: bone.parent } : {}),
    pivot: toBedrockVec3(bone.pivot),
    cubes: bone.cubes.map((cube) => {
      const [u0, v0, u1, v1] = getRegionUvBounds(cube.region);
      const faceUv = { uv: [u0, v0], uv_size: [u1 - u0, v1 - v0] };
      return {
        origin: toBedrockOrigin(cube.origin, cube.size),
        size: cube.size.map(round2),
        ...(cube.pivot ? { pivot: toBedrockVec3(cube.pivot) } : {}),
        ...(cube.rotation ? { rotation: toBedrockRot(cube.rotation) } : {}),
        uv: {
          north: faceUv,
          east: faceUv,
          south: faceUv,
          west: faceUv,
          up: faceUv,
          down: faceUv,
        },
      };
    }),
  }));

  const geo = {
    format_version: '1.12.0',
    'minecraft:geometry': [
      {
        description: {
          identifier: geometryId,
          texture_width: 64,
          texture_height: 64,
          visible_bounds_width: 24,
          visible_bounds_height: 14,
          visible_bounds_offset: [0, 3, 0],
        },
        bones: geoBones,
      },
    ],
  };

  return JSON.stringify(geo, null, 2);
}

/**
 * Samples our exact TypeScript animation evaluator into smooth Bedrock 1.8.0 keyframe JSON
 * using catmullrom interpolation (NO particle spam — pure smooth 3D bone motion!).
 * When hideAtEnd is true, the final keyframes clamp scale strictly to [0, 0, 0] with linear
 * interpolation so the model never flashes back to frame 0 before entity removal.
 */
function samplePoseMap(
  bones: BedrockBone[],
  durationSec: number,
  sampleCount: number,
  evaluator: (boneName: string, t: number) => BonePose,
  hideAtEnd = false
) {
  const boneTracks: Record<
    string,
    {
      position: Record<string, { post: number[]; lerp_mode: string }>;
      rotation: Record<string, { post: number[]; lerp_mode: string }>;
      scale: Record<string, { post: number[]; lerp_mode: string }>;
    }
  > = {};

  for (const b of bones) {
    boneTracks[b.name] = { position: {}, rotation: {}, scale: {} };
  }

  for (let i = 0; i <= sampleCount; i++) {
    const t = i / sampleCount;
    const isFinal = hideAtEnd && i === sampleCount;
    const secKey = (t * durationSec).toFixed(3);
    for (const b of bones) {
      const pose = evaluator(b.name, t);
      const pos = pose.position ?? [0, 0, 0];
      const rot = pose.rotation ?? [0, 0, 0];
      const scl = isFinal ? [0, 0, 0] : pose.scale ?? [1, 1, 1];
      const lerpMode = isFinal ? 'linear' : 'catmullrom';
      boneTracks[b.name].position[secKey] = {
        post: toBedrockVec3(pos),
        lerp_mode: lerpMode,
      };
      boneTracks[b.name].rotation[secKey] = {
        post: toBedrockRot(rot),
        lerp_mode: lerpMode,
      };
      boneTracks[b.name].scale[secKey] = {
        post: scl.map(round2),
        lerp_mode: lerpMode,
      };
    }
  }

  // Extra zero-scale hold frame slightly past end to prevent any client extrapolation pop
  if (hideAtEnd) {
    const tailKey = (durationSec + 0.08).toFixed(3);
    for (const b of bones) {
      boneTracks[b.name].scale[tailKey] = {
        post: [0, 0, 0],
        lerp_mode: 'linear',
      };
    }
  }

  return boneTracks;
}

export function buildAnimationJson(
  ability: AbilityDefinition,
  params: AbilityParamsMap[ElementId]
): string {
  const skillDur = Math.max(0.3, params.skill.activeDurationSec);
  const chargeDur = Math.max(0.6, params.ult.castTimeSec);
  const releaseDur = Math.max(0.4, params.ult.activeDurationSec);

  const anim = {
    format_version: '1.8.0',
    animations: {
      [`animation.${ability.id}.skill_active`]: {
        // hold_on_last_frame + final [0,0,0] scale prevents flashing back to t=0 bind pose!
        loop: 'hold_on_last_frame',
        animation_length: round2(skillDur + 0.08),
        bones: samplePoseMap(
          ability.skillBones,
          skillDur,
          10,
          (name, t) => ability.evaluateSkillPose(name, t, 'skill'),
          true
        ),
      },
      [`animation.${ability.id}.ult_charge`]: {
        loop: 'hold_on_last_frame',
        animation_length: round2(chargeDur),
        bones: samplePoseMap(ability.ultBones, chargeDur, 12, (name, t) =>
          ability.evaluateUltPose(name, t, 'ult_charge')
        ),
      },
      [`animation.${ability.id}.ult_release`]: {
        // hold_on_last_frame + final [0,0,0] scale prevents ghost model after cast ends!
        loop: 'hold_on_last_frame',
        animation_length: round2(releaseDur + 0.08),
        bones: samplePoseMap(
          ability.ultBones,
          releaseDur,
          12,
          (name, t) => ability.evaluateUltPose(name, t, 'ult_release'),
          true
        ),
      },
    },
  };

  return JSON.stringify(anim, null, 2);
}

export function buildBehaviorEntityJson(
  entityId: string,
  width: number,
  height: number,
  isUlt: boolean,
  maxLifetimeSec = 12
): string {
  // Note: collision_box matches the preview hitbox width/height cleanly!
  const entity = {
    format_version: '1.20.80',
    'minecraft:entity': {
      description: {
        identifier: entityId,
        is_spawnable: false,
        is_summonable: true,
        is_experimental: false,
        properties: {
          'elemental:phase': {
            type: 'int',
            range: [0, 2],
            default: isUlt ? 1 : 0,
            client_sync: true,
          },
        },
      },
      components: {
        'minecraft:collision_box': {
          width: round2(width),
          height: round2(height),
        },
        'minecraft:physics': {
          has_collision: false,
          has_gravity: false,
        },
        'minecraft:pushable': {
          is_pushable: false,
          is_pushable_by_piston: false,
        },
        'minecraft:damage_sensor': {
          triggers: {
            cause: 'all',
            deals_damage: false,
          },
        },
        'minecraft:type_family': {
          family: ['elemental_vfx', 'inanimate'],
        },
        // ワールド終了やクラッシュでスクリプトタイマーが消えても必ず自壊する安全装置
        'minecraft:timer': {
          time: round2(Math.max(10, maxLifetimeSec)),
          looping: false,
          time_down_event: {
            event: 'elemental:despawn',
            target: 'self',
          },
        },
      },
      component_groups: {
        'elemental:despawning': {
          'minecraft:instant_despawn': {},
        },
      },
      events: {
        'elemental:start_charge': {
          set_property: { 'elemental:phase': 1 },
        },
        'elemental:start_release': {
          set_property: { 'elemental:phase': 2 },
        },
        // Instant clean despawn so the VFX entity disappears without flashing its initial pose
        'elemental:despawn': {
          add: {
            component_groups: ['elemental:despawning'],
          },
        },
      },
    },
  };
  return JSON.stringify(entity, null, 2);
}

export function buildClientEntityJson(
  ability: AbilityDefinition,
  isUlt: boolean
): string {
  const id = isUlt ? ability.entityUltId : ability.entitySkillId;
  const geoName = `geometry.elemental_${ability.id}_${isUlt ? 'ult' : 'skill'}`;
  const animShort = isUlt ? 'ult' : 'skill';

  const entity = {
    format_version: '1.10.0',
    'minecraft:client_entity': {
      description: {
        identifier: id,
        materials: {
          default: 'entity_emissive_alpha',
        },
        textures: {
          default: `textures/entity/elemental_${ability.id}`,
        },
        geometry: {
          default: geoName,
        },
        animations: isUlt
          ? {
              charge: `animation.${ability.id}.ult_charge`,
              release: `animation.${ability.id}.ult_release`,
              ctrl: `controller.animation.elemental_${ability.id}_ult`,
            }
          : {
              active: `animation.${ability.id}.skill_active`,
              ctrl: `controller.animation.elemental_${ability.id}_skill`,
            },
        scripts: isUlt
          ? {
              // Scale all ults uniformly to match Studio preview & exact hitboxTrack bounds
              scale: String(ULT_MODEL_SCALE),
              animate: ['ctrl'],
            }
          : {
              // Hide frame 0 while spawning so entity finishes aligning forward before appearing
              scale: "q.property('elemental:phase') == 2 ? 1.0 : 0.0",
              animate: ['ctrl'],
            },
        render_controllers: [`controller.render.elemental_${ability.id}_${animShort}`],
      },
    },
  };
  return JSON.stringify(entity, null, 2);
}

export function buildAnimationControllerJson(
  ability: AbilityDefinition,
  isUlt: boolean
): string {
  if (isUlt) {
    return JSON.stringify(
      {
        format_version: '1.10.0',
        animation_controllers: {
          [`controller.animation.elemental_${ability.id}_ult`]: {
            initial_state: 'charge',
            states: {
              charge: {
                animations: ['charge'],
                transitions: [
                  { release: "q.property('elemental:phase') == 2" },
                ],
              },
              release: {
                animations: ['release'],
              },
            },
          },
        },
      },
      null,
      2
    );
  }

  return JSON.stringify(
    {
      format_version: '1.10.0',
      animation_controllers: {
        [`controller.animation.elemental_${ability.id}_skill`]: {
          initial_state: 'wait',
          states: {
            wait: {
              transitions: [
                { active: "q.property('elemental:phase') == 2" },
              ],
            },
            active: {
              animations: ['active'],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildRenderControllerJson(
  ability: AbilityDefinition,
  isUlt: boolean
): string {
  const short = isUlt ? 'ult' : 'skill';
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        [`controller.render.elemental_${ability.id}_${short}`]: {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

/** Player-sized wooden training dummy geometry (0.6 x 1.9 blocks) */
const TRAINING_DUMMY_BONES: BedrockBone[] = [
  {
    name: 'root',
    pivot: [0, 0, 0],
    cubes: [
      // Dark cross-shaped wooden/iron base
      { origin: [-6, 0, -2], size: [12, 1.8, 4], region: 'dark' },
      { origin: [-2, 0, -6], size: [4, 1.8, 12], region: 'dark' },
      // Vertical center oak post
      { origin: [-1.5, 1.8, -1.5], size: [3, 23.2, 3], region: 'primary' },
      // Burlap torso
      { origin: [-4, 11.5, -2.5], size: [8, 11.5, 5], region: 'secondary' },
      // Front & back bullseye target plates
      { origin: [-3, 14, 2.5], size: [6, 6, 0.9], region: 'core' },
      { origin: [-3, 14, -3.4], size: [6, 6, 0.9], region: 'core' },
      // Outstretched crossbar arms + end iron cuffs
      { origin: [-9.5, 19.8, -1.2], size: [19, 2.4, 2.4], region: 'primary' },
      { origin: [-10.5, 19.4, -1.6], size: [2, 3.2, 3.2], region: 'dark' },
      { origin: [8.5, 19.4, -1.6], size: [2, 3.2, 3.2], region: 'dark' },
      // Burlap head & dark collar/cap
      { origin: [-3.5, 24.5, -3.5], size: [7, 7, 7], region: 'secondary' },
      { origin: [-3.8, 23.4, -3.8], size: [7.6, 1.4, 7.6], region: 'dark' },
    ],
  },
];

export function buildTrainingDummyGeometryJson(): string {
  return buildGeometryJson('geometry.elemental_training_dummy', TRAINING_DUMMY_BONES);
}

export function buildTrainingDummyBehaviorEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:entity': {
        description: {
          identifier: 'elemental:training_dummy',
          is_spawnable: false,
          is_summonable: true,
          is_experimental: false,
        },
        components: {
          'minecraft:type_family': {
            family: ['training_dummy', 'mob'],
          },
          'minecraft:collision_box': {
            width: 0.6,
            height: 1.9,
          },
          'minecraft:health': {
            value: 1024,
            max: 1024,
          },
          'minecraft:movement': {
            value: 0.0,
          },
          'minecraft:knockback_resistance': {
            value: 0.65,
          },
          'minecraft:physics': {
            has_collision: true,
            has_gravity: true,
          },
          'minecraft:pushable': {
            is_pushable: true,
            is_pushable_by_piston: true,
          },
          'minecraft:nameable': {
            always_show: true,
            allow_name_tag_renaming: false,
          },
          'minecraft:persistent': {},
          'minecraft:fire_immune': {},
        },
        component_groups: {
          'elemental:despawning': {
            'minecraft:instant_despawn': {},
          },
        },
        events: {
          'elemental:despawn': {
            add: {
              component_groups: ['elemental:despawning'],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildTrainingDummyClientEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'elemental:training_dummy',
          materials: {
            default: 'entity_alphatest',
          },
          textures: {
            default: 'textures/entity/elemental_training_dummy',
          },
          geometry: {
            default: 'geometry.elemental_training_dummy',
          },
          render_controllers: ['controller.render.elemental_training_dummy'],
        },
      },
    },
    null,
    2
  );
}

export function buildTrainingDummyRenderControllerJson(): string {
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.elemental_training_dummy': {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

/** Field blessed scarecrow geometry (0.7 x 1.9 blocks, pumpkin head + straw coat + hat) */
const SCARECROW_BONES: BedrockBone[] = [
  {
    name: 'root',
    pivot: [0, 0, 0],
    cubes: [
      // Dark wooden base & central pole
      { origin: [-4.5, 0, -4.5], size: [9, 1.5, 9], region: 'dark' },
      { origin: [-1.5, 1.5, -1.5], size: [3, 21, 3], region: 'dark' },
      // Golden straw coat torso & flared skirt
      { origin: [-4.5, 8.5, -2.8], size: [9, 12.5, 5.6], region: 'primary' },
      { origin: [-5.5, 6.2, -3.5], size: [11, 3.0, 7.0], region: 'primary' },
      // Glowing blessing charm on chest & back
      { origin: [-2.2, 13.0, 2.7], size: [4.4, 5.5, 0.8], region: 'core' },
      { origin: [-2.2, 13.0, -3.5], size: [4.4, 5.5, 0.8], region: 'core' },
      // Outstretched straw crossbar arms
      { origin: [-10.5, 17.5, -1.4], size: [21, 2.6, 2.8], region: 'primary' },
      { origin: [-12.0, 16.8, -1.8], size: [2.2, 3.6, 3.6], region: 'core' },
      { origin: [9.8, 16.8, -1.8], size: [2.2, 3.6, 3.6], region: 'core' },
      // Carved pumpkin head
      { origin: [-4.0, 21.8, -4.0], size: [8, 7.5, 8], region: 'secondary' },
      // Wide-brim dark scarecrow hat
      { origin: [-6.5, 29.2, -6.5], size: [13, 1.4, 13], region: 'dark' },
      { origin: [-4.0, 30.6, -4.0], size: [8, 3.2, 8], region: 'dark' },
      { origin: [-4.2, 30.6, -4.2], size: [8.4, 1.0, 8.4], region: 'core' },
    ],
  },
];

export function buildScarecrowGeometryJson(): string {
  return buildGeometryJson('geometry.elemental_scarecrow', SCARECROW_BONES);
}

export function buildScarecrowBehaviorEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:entity': {
        description: {
          identifier: 'elemental:scarecrow',
          is_spawnable: false,
          is_summonable: true,
          is_experimental: false,
        },
        components: {
          'minecraft:type_family': {
            family: ['scarecrow', 'mob'],
          },
          'minecraft:collision_box': {
            width: 0.7,
            height: 1.9,
          },
          'minecraft:movement': {
            value: 0.0,
          },
          'minecraft:physics': {
            has_collision: true,
            has_gravity: true,
          },
          'minecraft:nameable': {
            always_show: true,
            allow_name_tag_renaming: false,
          },
          'minecraft:persistent': {},
          'minecraft:loot': {
            table: 'loot_tables/empty.json',
          },
        },
        component_groups: {
          'elemental:normal': {
            'minecraft:health': {
              value: 20,
              max: 20,
            },
            'minecraft:knockback_resistance': {
              value: 1.0,
            },
            'minecraft:pushable': {
              is_pushable: false,
              is_pushable_by_piston: false,
            },
            'minecraft:scale': {
              value: 1.0,
            },
          },
          'elemental:golden': {
            'minecraft:health': {
              value: 120,
              max: 120,
            },
            'minecraft:knockback_resistance': {
              value: 0.0,
            },
            'minecraft:pushable': {
              is_pushable: true,
              is_pushable_by_piston: true,
            },
            'minecraft:scale': {
              value: 1.25,
            },
          },
          'elemental:despawning': {
            'minecraft:instant_despawn': {},
          },
        },
        events: {
          'minecraft:entity_spawned': {
            add: {
              component_groups: ['elemental:normal'],
            },
          },
          'elemental:make_golden': {
            remove: {
              component_groups: ['elemental:normal'],
            },
            add: {
              component_groups: ['elemental:golden'],
            },
          },
          'elemental:despawn': {
            add: {
              component_groups: ['elemental:despawning'],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildScarecrowClientEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'elemental:scarecrow',
          materials: {
            default: 'entity_alphatest',
          },
          textures: {
            default: 'textures/entity/elemental_scarecrow',
          },
          geometry: {
            default: 'geometry.elemental_scarecrow',
          },
          render_controllers: ['controller.render.elemental_scarecrow'],
        },
      },
    },
    null,
    2
  );
}

export function buildScarecrowRenderControllerJson(): string {
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.elemental_scarecrow': {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

/**
 * Builds the colossal Elemental Titan Raid Boss geometry (elemental:raid_boss)
 * using the 64x64 quadrant atlas texture from createRaidBossTextureCanvas().
 */
export function buildRaidBossGeometryJson(): string {
  const cubes = [
    // Massive pillar legs
    makeBedrockUvCube([-8, 0, -4.5], [6.5, 13, 9], 'dark'),
    makeBedrockUvCube([1.5, 0, -4.5], [6.5, 13, 9], 'dark'),
    makeBedrockUvCube([-8.6, 0, -5.1], [7.7, 3.8, 10.2], 'primary'),
    makeBedrockUvCube([0.9, 0, -5.1], [7.7, 3.8, 10.2], 'primary'),
    makeBedrockUvCube([-8.2, 8.5, -4.8], [7.0, 2.2, 9.6], 'secondary'),
    makeBedrockUvCube([1.2, 8.5, -4.8], [7.0, 2.2, 9.6], 'secondary'),
    // Heavy waist belt & core buckle
    makeBedrockUvCube([-9.2, 13, -5.5], [18.4, 3.6, 11], 'dark'),
    makeBedrockUvCube([-3.0, 12.6, 4.7], [6.0, 4.6, 1.8], 'core', [0, 14.9, 5.6], [0, 0, 45]),
    // Broad armored chestplate & blazing magma reactor core
    makeBedrockUvCube([-11.2, 16.5, -6.5], [22.4, 15.5, 13], 'primary'),
    makeBedrockUvCube([-10.2, 17.5, -7.1], [20.4, 13.5, 14.2], 'dark'),
    makeBedrockUvCube([-5.2, 20.5, 5.8], [10.4, 8.2, 2.0], 'secondary'),
    makeBedrockUvCube([-3.6, 21.8, 6.8], [7.2, 5.6, 1.6], 'core'),
    // Giant horned shoulder pauldrons
    makeBedrockUvCube([-18.5, 25.5, -7.2], [8.5, 8.5, 14.4], 'primary'),
    makeBedrockUvCube([-19.8, 30.8, -5.0], [3.6, 8.2, 5.0], 'secondary', [-18.0, 34.5, -2.5], [0, 0, -28]),
    makeBedrockUvCube([10.0, 25.5, -7.2], [8.5, 8.5, 14.4], 'primary'),
    makeBedrockUvCube([16.2, 30.8, -5.0], [3.6, 8.2, 5.0], 'secondary', [18.0, 34.5, -2.5], [0, 0, 28]),
    // Massive titan arms
    makeBedrockUvCube([-18.2, 10.0, -4.5], [7.2, 16.0, 9.0], 'dark'),
    makeBedrockUvCube([-18.8, 10.0, -5.1], [8.4, 4.4, 10.2], 'primary'),
    makeBedrockUvCube([11.0, 10.0, -4.5], [7.2, 16.0, 9.0], 'dark'),
    makeBedrockUvCube([10.4, 10.0, -5.1], [8.4, 4.4, 10.2], 'primary'),
    // Glowing giant greatsword / fist crystals
    makeBedrockUvCube([12.6, 4.5, 4.2], [4.2, 11.5, 3.0], 'core', [14.7, 10.2, 5.7], [38, 0, 0]),
    makeBedrockUvCube([-17.2, 4.5, 4.2], [4.2, 11.5, 3.0], 'core', [-15.1, 10.2, 5.7], [38, 0, 0]),
    // Crowned obsidian head & burning visor eyes
    makeBedrockUvCube([-6.5, 32.0, -6.5], [13.0, 12.0, 13.0], 'dark'),
    makeBedrockUvCube([-7.2, 36.5, -7.0], [14.4, 8.0, 14.0], 'primary'),
    makeBedrockUvCube([-5.2, 36.0, 6.2], [4.0, 2.4, 1.4], 'core'),
    makeBedrockUvCube([1.2, 36.0, 6.2], [4.0, 2.4, 1.4], 'core'),
    // Royal titan crown horns
    makeBedrockUvCube([-8.5, 42.5, -2.5], [3.0, 10.5, 4.0], 'secondary', [-7.0, 47.0, -0.5], [-16, 0, -20]),
    makeBedrockUvCube([5.5, 42.5, -2.5], [3.0, 10.5, 4.0], 'secondary', [7.0, 47.0, -0.5], [-16, 0, 20]),
    makeBedrockUvCube([-2.2, 44.8, -2.2], [4.4, 4.4, 4.4], 'core', [0, 47.0, 0], [0, 45, 45]),
    // Floating obsidian-gold halo ring behind back
    makeBedrockUvCube([-14.0, 28.0, -10.5], [28.0, 2.4, 2.2], 'secondary', [0, 29.2, -9.4], [0, 0, 18]),
    makeBedrockUvCube([-14.0, 28.0, -10.5], [28.0, 2.4, 2.2], 'secondary', [0, 29.2, -9.4], [0, 0, -18]),
  ];
  return JSON.stringify(
    {
      format_version: '1.12.0',
      'minecraft:geometry': [
        {
          description: {
            identifier: 'geometry.elemental_raid_boss',
            texture_width: 64,
            texture_height: 64,
            visible_bounds_width: 8,
            visible_bounds_height: 10,
            visible_bounds_offset: [0, 3.0, 0],
          },
          bones: [{ name: 'body', pivot: [0, 0, 0], cubes }],
        },
      ],
    },
    null,
    2
  );
}

export function buildRaidBossBehaviorEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:entity': {
        description: {
          identifier: 'elemental:raid_boss',
          is_spawnable: false,
          is_summonable: true,
          is_experimental: false,
        },
        components: {
          'minecraft:type_family': {
            family: ['raid_boss', 'mob'],
          },
          'minecraft:health': {
            value: 450,
            max: 450,
          },
          'minecraft:collision_box': {
            width: 1.5,
            height: 3.3,
          },
          'minecraft:scale': {
            value: 1.65,
          },
          'minecraft:movement': {
            value: 0.22,
          },
          'minecraft:knockback_resistance': {
            value: 0.9,
          },
          'minecraft:physics': {
            has_collision: true,
            has_gravity: true,
          },
          'minecraft:nameable': {
            always_show: true,
            allow_name_tag_renaming: false,
          },
          'minecraft:pushable': {
            is_pushable: false,
            is_pushable_by_piston: false,
          },
          'minecraft:persistent': {},
          'minecraft:loot': {
            table: 'loot_tables/empty.json',
          },
          'minecraft:fire_immune': {},
        },
        component_groups: {
          'elemental:despawning': {
            'minecraft:instant_despawn': {},
          },
        },
        events: {
          'elemental:despawn': {
            add: {
              component_groups: ['elemental:despawning'],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildRaidBossClientEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'elemental:raid_boss',
          materials: {
            default: 'entity_emissive_alpha',
          },
          textures: {
            default: 'textures/entity/elemental_raid_boss',
          },
          geometry: {
            default: 'geometry.elemental_raid_boss',
          },
          render_controllers: ['controller.render.elemental_raid_boss'],
        },
      },
    },
    null,
    2
  );
}

export function buildRaidBossRenderControllerJson(): string {
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.elemental_raid_boss': {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

/**
 * Invisible zero-cube geometry for the floating kill ranking hologram entity
 * (elemental:ranking_text). Only its always-shown nameTag renders in-world.
 */
export function buildRankingTextGeometryJson(): string {
  return JSON.stringify(
    {
      format_version: '1.12.0',
      'minecraft:geometry': [
        {
          description: {
            identifier: 'geometry.elemental_ranking_text',
            texture_width: 16,
            texture_height: 16,
            visible_bounds_width: 4,
            visible_bounds_height: 6,
            visible_bounds_offset: [0, 1.5, 0],
          },
          bones: [
            {
              name: 'root',
              pivot: [0, 0, 0],
              cubes: [],
            },
          ],
        },
      ],
    },
    null,
    2
  );
}

export function buildRankingTextBehaviorEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:entity': {
        description: {
          identifier: 'elemental:ranking_text',
          is_spawnable: false,
          is_summonable: true,
          is_experimental: false,
        },
        components: {
          'minecraft:type_family': {
            family: ['ranking_text', 'inanimate'],
          },
          'minecraft:collision_box': {
            width: 0.1,
            height: 0.1,
          },
          'minecraft:damage_sensor': {
            triggers: [
              {
                cause: 'all',
                deals_damage: false,
              },
            ],
          },
          'minecraft:physics': {
            has_collision: false,
            has_gravity: false,
          },
          'minecraft:pushable': {
            is_pushable: false,
            is_pushable_by_piston: false,
          },
          'minecraft:nameable': {
            always_show: true,
            allow_name_tag_renaming: false,
          },
          'minecraft:persistent': {},
          'minecraft:fire_immune': {},
        },
        component_groups: {
          'elemental:despawning': {
            'minecraft:instant_despawn': {},
          },
        },
        events: {
          'elemental:despawn': {
            add: {
              component_groups: ['elemental:despawning'],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildRankingTextClientEntityJson(): string {
  return JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'elemental:ranking_text',
          materials: {
            default: 'entity_alphatest',
          },
          textures: {
            default: 'textures/entity/elemental_ranking_text',
          },
          geometry: {
            default: 'geometry.elemental_ranking_text',
          },
          render_controllers: ['controller.render.elemental_ranking_text'],
        },
      },
    },
    null,
    2
  );
}

export function buildRankingTextRenderControllerJson(): string {
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        'controller.render.elemental_ranking_text': {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

const VOXEL_LABEL_GLYPHS: Record<string, string[]> = {
  P: ['####', '#..#', '####', '#...', '#...'],
  V: ['#...#', '#...#', '#...#', '.#.#.', '..#..'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###.', '...#', '.##.', '#...', '####'],
  v: ['.....', '#...#', '#...#', '.#.#.', '..#..'],
  K: ['#...#', '#..#.', '###..', '#..#.', '#...#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..'],
  L: ['#...', '#...', '#...', '#...', '####'],
  A: ['.##.', '#..#', '####', '#..#', '#..#'],
  N: ['#..#', '##.#', '#.##', '#..#', '#..#'],
  G: ['.###', '#...', '#.##', '#..#', '.###'],
  D: ['###.', '#..#', '#..#', '#..#', '###.'],
  E: ['####', '#...', '###.', '#...', '####'],
  C: ['.###', '#...', '#...', '#...', '.###'],
  O: ['.##.', '#..#', '#..#', '#..#', '.##.'],
  F: ['####', '#...', '###.', '#...', '#...'],
  B: ['###.', '#..#', '###.', '#..#', '###.'],
};

type NpcStatueKind = 'pvp' | '1v1' | '2v2' | 'kit' | 'language' | 'cosmetic' | 'kitinfo' | 'back';

function makeBedrockUvCube(
  origin: [number, number, number],
  size: [number, number, number],
  region: 'primary' | 'secondary' | 'core' | 'dark',
  pivot?: [number, number, number],
  rotation?: [number, number, number]
) {
  const [u0, v0, u1, v1] = getRegionUvBounds(region);
  const faceUv = { uv: [u0, v0], uv_size: [u1 - u0, v1 - v0] };
  return {
    origin: [round2(origin[0]), round2(origin[1]), round2(origin[2])],
    size: [round2(size[0]), round2(size[1]), round2(size[2])],
    ...(pivot ? { pivot: [round2(pivot[0]), round2(pivot[1]), round2(pivot[2])] } : {}),
    ...(rotation ? { rotation: [round2(rotation[0]), round2(rotation[1]), round2(rotation[2])] } : {}),
    uv: {
      north: faceUv,
      east: faceUv,
      south: faceUv,
      west: faceUv,
      up: faceUv,
      down: faceUv,
    },
  };
}

/**
 * Builds a double-sided, emissive, ult-style 3D voxel floating text geometry
 * directly in Bedrock space (-Z north, +Z south) so both faces read strictly
 * left-to-right during continuous 360-degree rotation.
 */
export function buildFloatingLabelGeometryJson(kind: NpcStatueKind): string {
  const labelTextMap: Record<NpcStatueKind, string> = {
    pvp: 'PVP',
    '1v1': '1v1',
    '2v2': '2v2',
    kit: 'KIT',
    language: 'LANG',
    cosmetic: 'DECO',
    kitinfo: 'INFO',
    back: 'BACK',
  };
  const labelText = labelTextMap[kind];
  const geometryId = `geometry.elemental_label_${kind}`;

  const px = labelText.length >= 4 ? 2.45 : 2.9;
  const rows = 5;
  const gapCols = 1;
  const glyphList = labelText.split('').map((ch) => VOXEL_LABEL_GLYPHS[ch]);
  const totalCols =
    glyphList.reduce((sum, g) => sum + g[0].length, 0) + gapCols * (glyphList.length - 1);

  const centerY = 14;
  const totalW = totalCols * px;
  const totalH = rows * px;
  const leftEdge = -totalW / 2;
  const bottomEdge = centerY - totalH / 2;

  const textCubes: ReturnType<typeof makeBedrockUvCube>[] = [];

  // Central dark forged backing slab + glowing top/bottom trim bars & flanking diamonds
  const platePadX = 2.6;
  const platePadY = 2.2;
  textCubes.push(
    makeBedrockUvCube(
      [leftEdge - platePadX, bottomEdge - platePadY, -1.0],
      [totalW + platePadX * 2, totalH + platePadY * 2, 2.0],
      'dark'
    )
  );
  // Top and bottom glowing accent rails
  textCubes.push(
    makeBedrockUvCube(
      [leftEdge - platePadX - 0.9, bottomEdge + totalH + platePadY, -1.35],
      [totalW + (platePadX + 0.9) * 2, 1.3, 2.7],
      'secondary'
    )
  );
  textCubes.push(
    makeBedrockUvCube(
      [leftEdge - platePadX - 0.9, bottomEdge - platePadY - 1.3, -1.35],
      [totalW + (platePadX + 0.9) * 2, 1.3, 2.7],
      'secondary'
    )
  );
  // Left & right glowing emblem end-caps
  textCubes.push(
    makeBedrockUvCube(
      [leftEdge - platePadX - 1.6, bottomEdge - 0.4, -1.25],
      [1.6, totalH + 0.8, 2.5],
      'primary'
    )
  );
  textCubes.push(
    makeBedrockUvCube(
      [leftEdge + totalW + platePadX, bottomEdge - 0.4, -1.25],
      [1.6, totalH + 0.8, 2.5],
      'primary'
    )
  );
  // Floating side crystal diamonds (rotated 45 deg around Z)
  const flankOffset = totalW / 2 + platePadX + 4.8;
  textCubes.push(
    makeBedrockUvCube(
      [-flankOffset - 1.9, centerY - 1.9, -1.9],
      [3.8, 3.8, 3.8],
      'core',
      [-flankOffset, centerY, 0],
      [0, 0, 45]
    )
  );
  textCubes.push(
    makeBedrockUvCube(
      [flankOffset - 1.9, centerY - 1.9, -1.9],
      [3.8, 3.8, 3.8],
      'core',
      [flankOffset, centerY, 0],
      [0, 0, 45]
    )
  );
  // Top crown gem above text
  textCubes.push(
    makeBedrockUvCube(
      [-2.0, bottomEdge + totalH + platePadY + 2.4, -2.0],
      [4.0, 4.0, 4.0],
      'core',
      [0, bottomEdge + totalH + platePadY + 4.4, 0],
      [0, 45, 45]
    )
  );

  // Double-sided extruded voxel letters:
  // South face (+Z, viewed from +Z looking -Z): screen-right is +X -> col increases with +X
  // North face (-Z, viewed from -Z looking +Z): screen-right is -X -> col increases with -X
  let cursorCol = 0;
  for (const glyph of glyphList) {
    const gw = glyph[0].length;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < gw; c++) {
        if (glyph[r][c] !== '#') continue;
        const colIdx = cursorCol + c;
        const y = bottomEdge + (rows - 1 - r) * px;

        // South face (+Z)
        const sx = leftEdge + colIdx * px;
        textCubes.push(makeBedrockUvCube([sx, y, 1.0], [px, px, 1.0], 'primary'));
        textCubes.push(
          makeBedrockUvCube(
            [sx + 0.22, y + 0.22, 2.0],
            [px - 0.44, px - 0.44, 0.65],
            'core'
          )
        );

        // North face (-Z) — mirrored X so reading from North stays strictly left-to-right
        const nx = leftEdge + (totalCols - 1 - colIdx) * px;
        textCubes.push(makeBedrockUvCube([nx, y, -2.0], [px, px, 1.0], 'primary'));
        textCubes.push(
          makeBedrockUvCube(
            [nx + 0.22, y + 0.22, -2.65],
            [px - 0.44, px - 0.44, 0.65],
            'core'
          )
        );
      }
    }
    cursorCol += gw + gapCols;
  }

  // Ult-style glowing octagonal halo ring orbiting around the enlarged emblem
  const haloRadius = totalW / 2 + 7.5;
  const haloCubes: ReturnType<typeof makeBedrockUvCube>[] = [];
  const segCount = 8;
  for (let i = 0; i < segCount; i++) {
    const deg = (i * 360) / segCount;
    const rad = (deg * Math.PI) / 180;
    const hx = Math.cos(rad) * haloRadius;
    const hz = Math.sin(rad) * haloRadius;
    haloCubes.push(
      makeBedrockUvCube(
        [hx - 5.2, centerY - 0.8, hz - 0.8],
        [10.4, 1.6, 1.6],
        i % 2 === 0 ? 'secondary' : 'primary',
        [hx, centerY, hz],
        [0, 90 - deg, 0]
      )
    );
  }

  // 4 orbiting crystal energy sparks around the label
  const sparkRadius = haloRadius + 3.2;
  const sparkCubes: ReturnType<typeof makeBedrockUvCube>[] = [];
  for (let i = 0; i < 4; i++) {
    const deg = i * 90 + 45;
    const rad = (deg * Math.PI) / 180;
    const sx = Math.cos(rad) * sparkRadius;
    const sz = Math.sin(rad) * sparkRadius;
    const sy = centerY + (i % 2 === 0 ? 5.8 : -5.8);
    sparkCubes.push(
      makeBedrockUvCube(
        [sx - 1.6, sy - 1.6, sz - 1.6],
        [3.2, 3.2, 3.2],
        'core',
        [sx, sy, sz],
        [45, deg, 45]
      )
    );
  }

  return JSON.stringify(
    {
      format_version: '1.12.0',
      'minecraft:geometry': [
        {
          description: {
            identifier: geometryId,
            texture_width: 64,
            texture_height: 64,
            visible_bounds_width: 14,
            visible_bounds_height: 10,
            visible_bounds_offset: [0, 1.6, 0],
          },
          bones: [
            { name: 'root', pivot: [0, 0, 0], cubes: [] },
            { name: 'text_body', parent: 'root', pivot: [0, centerY, 0], cubes: textCubes },
            { name: 'halo_ring', parent: 'root', pivot: [0, centerY, 0], cubes: haloCubes },
            { name: 'orbit_sparks', parent: 'root', pivot: [0, centerY, 0], cubes: sparkCubes },
          ],
        },
      ],
    },
    null,
    2
  );
}

export function buildFloatingLabelAnimationJson(): string {
  return JSON.stringify(
    {
      format_version: '1.8.0',
      animations: {
        'animation.elemental_label.idle': {
          loop: true,
          animation_length: 8.0,
          bones: {
            text_body: {
              position: {
                '0.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '2.0': { post: [0, 2.2, 0], lerp_mode: 'catmullrom' },
                '4.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '6.0': { post: [0, -2.2, 0], lerp_mode: 'catmullrom' },
                '8.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
              },
              rotation: {
                '0.0': [0, 0, 0],
                '8.0': [0, 360, 0],
              },
            },
            halo_ring: {
              position: {
                '0.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '2.0': { post: [0, 1.6, 0], lerp_mode: 'catmullrom' },
                '4.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '6.0': { post: [0, -1.6, 0], lerp_mode: 'catmullrom' },
                '8.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
              },
              rotation: {
                '0.0': [16, 0, 6],
                '4.0': [16, -180, -6],
                '8.0': [16, -360, 6],
              },
            },
            orbit_sparks: {
              position: {
                '0.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '2.0': { post: [0, -1.5, 0], lerp_mode: 'catmullrom' },
                '4.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '6.0': { post: [0, 1.5, 0], lerp_mode: 'catmullrom' },
                '8.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
              },
              rotation: {
                '0.0': [0, 0, 0],
                '8.0': [0, 720, 0],
              },
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildFloatingLabelBehaviorEntityJson(kind: NpcStatueKind): string {
  const id = `elemental:label_${kind}`;
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:entity': {
        description: {
          identifier: id,
          is_spawnable: false,
          is_summonable: true,
          is_experimental: false,
        },
        components: {
          'minecraft:type_family': {
            family: ['floating_label', 'inanimate'],
          },
          'minecraft:collision_box': {
            width: 0.05,
            height: 0.05,
          },
          'minecraft:damage_sensor': {
            triggers: [
              {
                cause: 'all',
                deals_damage: false,
              },
            ],
          },
          'minecraft:physics': {
            has_collision: false,
            has_gravity: false,
          },
          'minecraft:pushable': {
            is_pushable: false,
            is_pushable_by_piston: false,
          },
          'minecraft:persistent': {},
          'minecraft:fire_immune': {},
        },
        component_groups: {
          'elemental:despawning': {
            'minecraft:instant_despawn': {},
          },
        },
        events: {
          'elemental:despawn': {
            add: {
              component_groups: ['elemental:despawning'],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildFloatingLabelClientEntityJson(kind: NpcStatueKind): string {
  const suffix = kind;
  return JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: `elemental:label_${suffix}`,
          materials: {
            default: 'entity_emissive_alpha',
          },
          textures: {
            default: `textures/entity/elemental_label_${suffix}`,
          },
          geometry: {
            default: `geometry.elemental_label_${suffix}`,
          },
          animations: {
            idle: 'animation.elemental_label.idle',
          },
          scripts: {
            animate: ['idle'],
          },
          render_controllers: [`controller.render.elemental_label_${suffix}`],
        },
      },
    },
    null,
    2
  );
}

export function buildFloatingLabelRenderControllerJson(kind: NpcStatueKind): string {
  const suffix = kind;
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        [`controller.render.elemental_label_${suffix}`]: {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

/**
 * Builds large themed humanoid 3D statue geometry (~3.3-3.45 blocks tall)
 * for pvp (Crimson Warlord with dual greatswords, horns & war cape)
 * and 1v1 (Azure Duelist with energy katana, floating shield & halo fins).
 */
export function buildNpcStatueGeometryJson(kind: NpcStatueKind): string {
  const isPvp = kind === 'pvp';
  const isKit = kind === 'kit';
  const isLanguage = kind === 'language';
  const isCosmetic = kind === 'cosmetic';
  const isKitInfo = kind === 'kitinfo';
  const isBack = kind === 'back';
  const is2v2 = kind === '2v2';
  const geometryId = `geometry.elemental_statue_${kind}`;

  const pedestalCubes: ReturnType<typeof makeBedrockUvCube>[] = [
    // Stepped forged base resting cleanly on y = 0
    makeBedrockUvCube([-14, 0, -14], [28, 2, 28], 'dark'),
    makeBedrockUvCube([-12, 2, -12], [24, 1.5, 24], isPvp ? 'primary' : 'secondary'),
    makeBedrockUvCube([-10, 3.5, -10], [20, 1, 20], 'dark'),
    makeBedrockUvCube([-7, 3.6, -7], [14, 1, 14], 'core'),
    // 4 glowing corner pillars / crystals
    makeBedrockUvCube([-13.5, 2, -13.5], [3, 5, 3], 'primary'),
    makeBedrockUvCube([10.5, 2, -13.5], [3, 5, 3], 'primary'),
    makeBedrockUvCube([-13.5, 2, 10.5], [3, 5, 3], 'primary'),
    makeBedrockUvCube([10.5, 2, 10.5], [3, 5, 3], 'primary'),
    makeBedrockUvCube([-13, 7, -13], [2, 2, 2], 'core'),
    makeBedrockUvCube([11, 7, -13], [2, 2, 2], 'core'),
    makeBedrockUvCube([-13, 7, 11], [2, 2, 2], 'core'),
    makeBedrockUvCube([11, 7, 11], [2, 2, 2], 'core'),
  ];

  const ringCubes: ReturnType<typeof makeBedrockUvCube>[] = [];
  const ringR = isPvp ? 17 : 16;
  const ringY = isPvp ? 28 : 26;
  for (let i = 0; i < 8; i++) {
    const deg = (i * 360) / 8;
    const rad = (deg * Math.PI) / 180;
    const rx = Math.cos(rad) * ringR;
    const rz = Math.sin(rad) * ringR;
    ringCubes.push(
      makeBedrockUvCube(
        [rx - 3.6, ringY - 0.65, rz - 0.65],
        [7.2, 1.3, 1.3],
        i % 2 === 0 ? 'secondary' : 'core',
        [rx, ringY, rz],
        [0, 90 - deg, 0]
      )
    );
  }

  const bodyCubes: ReturnType<typeof makeBedrockUvCube>[] = [];
  const headCubes: ReturnType<typeof makeBedrockUvCube>[] = [];
  const rightArmCubes: ReturnType<typeof makeBedrockUvCube>[] = [];
  const leftArmCubes: ReturnType<typeof makeBedrockUvCube>[] = [];
  const backCubes: ReturnType<typeof makeBedrockUvCube>[] = [];

  if (isPvp) {
    // === PVP: Crimson Warlord (broad armored champion with dual greatswords & horns) ===
    // Armored legs & sabatons
    bodyCubes.push(
      makeBedrockUvCube([-7.2, 4.5, -3.8], [6.0, 15.5, 7.6], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.8], [6.0, 15.5, 7.6], 'dark'),
      makeBedrockUvCube([-7.6, 4.5, -4.4], [6.8, 3.8, 8.8], 'primary'),
      makeBedrockUvCube([0.8, 4.5, -4.4], [6.8, 3.8, 8.8], 'primary'),
      makeBedrockUvCube([-6.8, 12.0, -4.2], [5.2, 2.2, 8.4], 'secondary'),
      makeBedrockUvCube([1.6, 12.0, -4.2], [5.2, 2.2, 8.4], 'secondary'),
      // Heavy waist & glowing belt buckle
      makeBedrockUvCube([-8.0, 19.5, -4.5], [16.0, 3.6, 9.0], 'dark'),
      makeBedrockUvCube([-2.6, 19.8, 3.9], [5.2, 3.0, 1.4], 'secondary'),
      makeBedrockUvCube([-1.3, 20.4, 4.6], [2.6, 1.8, 0.9], 'core'),
      // Broad warlord chestplate
      makeBedrockUvCube([-9.0, 23.0, -5.0], [18.0, 13.5, 10.0], 'dark'),
      makeBedrockUvCube([-8.2, 24.0, -5.4], [16.4, 11.5, 10.8], 'primary'),
      // Glowing chest core & cross harness
      makeBedrockUvCube([-3.0, 27.2, 4.8], [6.0, 6.0, 1.4], 'core', [0, 30.2, 5.5], [0, 0, 45]),
      makeBedrockUvCube([-7.5, 33.5, -5.6], [15.0, 2.4, 11.2], 'secondary')
    );

    // Fierce horned helmet & crowned visor
    headCubes.push(
      makeBedrockUvCube([-6.0, 36.8, -6.0], [12.0, 11.0, 12.0], 'dark'),
      makeBedrockUvCube([-6.6, 40.5, -6.4], [13.2, 7.8, 12.8], 'primary'),
      // Glowing eyes & brow
      makeBedrockUvCube([-4.8, 41.2, 5.6], [3.6, 2.2, 1.2], 'core'),
      makeBedrockUvCube([1.2, 41.2, 5.6], [3.6, 2.2, 1.2], 'core'),
      makeBedrockUvCube([-6.4, 43.4, 5.4], [12.8, 1.8, 1.8], 'secondary'),
      // Central spiked war-crest reaching y ~ 53.5 (3.34 blocks)
      makeBedrockUvCube([-1.5, 47.8, -4.5], [3.0, 4.2, 9.5], 'secondary'),
      makeBedrockUvCube([-1.0, 51.2, -2.5], [2.0, 2.8, 5.5], 'core'),
      // Curved twin horns
      makeBedrockUvCube([-10.5, 44.5, -1.8], [4.5, 3.0, 3.0], 'secondary', [-8.5, 46, 0], [0, 0, 25]),
      makeBedrockUvCube([-12.5, 47.2, -1.2], [3.0, 6.2, 2.6], 'core', [-11, 50, 0], [0, 0, -18]),
      makeBedrockUvCube([6.0, 44.5, -1.8], [4.5, 3.0, 3.0], 'secondary', [8.5, 46, 0], [0, 0, -25]),
      makeBedrockUvCube([9.5, 47.2, -1.2], [3.0, 6.2, 2.6], 'core', [11, 50, 0], [0, 0, 18])
    );

    // Right arm + raised blazing greatsword
    rightArmCubes.push(
      makeBedrockUvCube([-16.2, 31.0, -5.6], [8.0, 7.0, 11.2], 'primary'),
      makeBedrockUvCube([-17.2, 36.8, -3.5], [3.0, 4.5, 3.0], 'core', [-15.7, 38, -2], [0, 0, 22]),
      makeBedrockUvCube([-14.8, 19.5, -3.8], [5.8, 12.2, 7.6], 'dark'),
      makeBedrockUvCube([-15.2, 19.5, -4.2], [6.6, 3.2, 8.4], 'secondary'),
      // Blazing Greatsword angled heroically up-forward
      makeBedrockUvCube([-13.8, 16.5, 2.2], [2.4, 7.5, 2.4], 'dark', [-12.6, 20.2, 3.4], [38, 0, -14]),
      makeBedrockUvCube([-17.2, 22.8, 5.2], [9.2, 2.2, 3.0], 'secondary', [-12.6, 23.9, 6.7], [38, 0, -14]),
      makeBedrockUvCube([-14.4, 24.4, 6.0], [3.6, 21.0, 1.4], 'primary', [-12.6, 34.9, 6.7], [38, 0, -14]),
      makeBedrockUvCube([-13.5, 25.4, 6.2], [1.8, 18.5, 1.9], 'core', [-12.6, 34.9, 7.1], [38, 0, -14])
    );

    // Left arm + secondary arena blade
    leftArmCubes.push(
      makeBedrockUvCube([8.2, 31.0, -5.6], [8.0, 7.0, 11.2], 'primary'),
      makeBedrockUvCube([14.2, 36.8, -3.5], [3.0, 4.5, 3.0], 'core', [15.7, 38, -2], [0, 0, -22]),
      makeBedrockUvCube([9.0, 19.5, -3.8], [5.8, 12.2, 7.6], 'dark'),
      makeBedrockUvCube([8.6, 19.5, -4.2], [6.6, 3.2, 8.4], 'secondary'),
      // Off-hand flaming war-blade angled down-forward
      makeBedrockUvCube([11.4, 16.5, 2.2], [2.4, 7.0, 2.4], 'dark', [12.6, 20.0, 3.4], [55, 0, 16]),
      makeBedrockUvCube([8.2, 22.0, 5.0], [8.8, 2.0, 2.8], 'secondary', [12.6, 23.0, 6.4], [55, 0, 16]),
      makeBedrockUvCube([10.9, 23.6, 5.8], [3.4, 18.0, 1.4], 'primary', [12.6, 32.6, 6.5], [55, 0, 16]),
      makeBedrockUvCube([11.8, 24.6, 6.0], [1.6, 15.8, 1.8], 'core', [12.6, 32.6, 6.9], [55, 0, 16])
    );

    // Flowing royal crimson war cape
    backCubes.push(
      makeBedrockUvCube([-8.6, 10.0, -7.2], [17.2, 25.0, 1.8], 'primary'),
      makeBedrockUvCube([-9.2, 8.2, -7.5], [18.4, 2.6, 2.2], 'secondary'),
      makeBedrockUvCube([-6.0, 14.0, -7.9], [12.0, 16.0, 1.0], 'dark'),
      makeBedrockUvCube([-2.2, 18.0, -8.3], [4.4, 8.0, 1.0], 'core')
    );
  } else if (isKit) {
    // === KIT: Emerald Armorer / Grand Enchanter (rune staff, glowing kit tome & weapon-rack relic wings) ===
    // Sculpted emerald greaves & armored tabard apron
    bodyCubes.push(
      makeBedrockUvCube([-6.6, 4.5, -3.5], [5.4, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.5], [5.4, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([-7.0, 4.5, -4.1], [6.2, 3.6, 8.2], 'primary'),
      makeBedrockUvCube([0.8, 4.5, -4.1], [6.2, 3.6, 8.2], 'primary'),
      makeBedrockUvCube([-6.0, 12.8, -3.9], [4.6, 2.2, 7.8], 'secondary'),
      makeBedrockUvCube([1.4, 12.8, -3.9], [4.6, 2.2, 7.8], 'secondary'),
      // Front ornate emerald tabard hanging from belt
      makeBedrockUvCube([-3.6, 8.5, 3.4], [7.2, 12.2, 1.3], 'primary'),
      makeBedrockUvCube([-2.4, 9.2, 3.9], [4.8, 10.6, 0.9], 'secondary'),
      makeBedrockUvCube([-1.2, 11.4, 4.3], [2.4, 4.0, 0.8], 'core'),
      // Broad smith belt & golden buckle
      makeBedrockUvCube([-7.4, 20.0, -4.3], [14.8, 3.6, 8.6], 'dark'),
      makeBedrockUvCube([-2.5, 20.3, 3.8], [5.0, 3.0, 1.4], 'secondary'),
      makeBedrockUvCube([-1.2, 21.0, 4.5], [2.4, 1.6, 0.8], 'core'),
      // Arcane curator armored coat/cuirass
      makeBedrockUvCube([-8.2, 23.4, -4.7], [16.4, 13.6, 9.4], 'dark'),
      makeBedrockUvCube([-7.5, 24.4, -5.1], [15.0, 11.6, 10.2], 'primary'),
      // Glowing emerald chest diamond & gold harness collar
      makeBedrockUvCube([-2.8, 27.6, 4.6], [5.6, 5.6, 1.4], 'core', [0, 30.4, 5.3], [0, 0, 45]),
      makeBedrockUvCube([-7.2, 34.0, -5.4], [14.4, 2.4, 10.8], 'secondary')
    );

    // Regal hooded crown helm with glowing eyes & floating rune-crest
    headCubes.push(
      makeBedrockUvCube([-5.8, 37.0, -5.8], [11.6, 11.0, 11.6], 'dark'),
      makeBedrockUvCube([-6.4, 39.8, -6.2], [12.8, 8.6, 12.4], 'primary'),
      // Glowing emerald eyes & gold brow band
      makeBedrockUvCube([-4.6, 41.2, 5.4], [3.2, 2.2, 1.2], 'core'),
      makeBedrockUvCube([1.4, 41.2, 5.4], [3.2, 2.2, 1.2], 'core'),
      makeBedrockUvCube([-6.6, 43.2, 5.2], [13.2, 1.8, 1.7], 'secondary'),
      // Swept hood peak & crown prongs reaching y ~ 53.5
      makeBedrockUvCube([-2.2, 48.0, -4.2], [4.4, 3.0, 8.6], 'secondary'),
      makeBedrockUvCube([-5.4, 47.6, 2.2], [2.4, 4.8, 2.4], 'secondary', [-4.2, 50.0, 3.4], [12, 0, -16]),
      makeBedrockUvCube([3.0, 47.6, 2.2], [2.4, 4.8, 2.4], 'secondary', [4.2, 50.0, 3.4], [12, 0, 16]),
      // Floating emerald prism crown gem
      makeBedrockUvCube([-1.9, 49.8, -1.9], [3.8, 3.8, 3.8], 'core', [0, 51.7, 0], [0, 45, 45])
    );

    // Right arm + grand Elemental Rune Staff with floating crystal core
    rightArmCubes.push(
      makeBedrockUvCube([-15.2, 31.4, -5.2], [7.6, 6.6, 10.4], 'primary'),
      makeBedrockUvCube([-15.8, 36.4, -3.6], [2.6, 3.6, 7.2], 'secondary', [-14.5, 38.2, 0], [0, 0, 16]),
      makeBedrockUvCube([-13.8, 20.0, -3.6], [5.4, 12.0, 7.2], 'dark'),
      makeBedrockUvCube([-14.2, 20.0, -4.0], [6.2, 3.0, 8.0], 'secondary'),
      // Grand rune staff angled forward-upward
      makeBedrockUvCube([-12.4, 10.0, 2.8], [2.2, 33.0, 2.2], 'dark', [-11.3, 26.5, 3.9], [20, 0, -8]),
      makeBedrockUvCube([-13.6, 40.2, 8.0], [4.6, 2.2, 4.6], 'secondary', [-11.3, 41.3, 10.3], [20, 0, -8]),
      makeBedrockUvCube([-15.0, 42.2, 8.2], [1.8, 6.5, 1.8], 'primary', [-11.3, 45.4, 10.3], [20, 0, -24]),
      makeBedrockUvCube([-9.4, 42.2, 8.2], [1.8, 6.5, 1.8], 'primary', [-11.3, 45.4, 10.3], [20, 0, 24]),
      // Floating emerald crystal inside the staff head
      makeBedrockUvCube([-13.5, 44.2, 8.4], [4.4, 4.4, 4.4], 'core', [-11.3, 46.4, 10.6], [20, 45, 45])
    );

    // Left arm + glowing open Kit Grimoire / Loadout Tome
    leftArmCubes.push(
      makeBedrockUvCube([7.6, 31.4, -5.2], [7.6, 6.6, 10.4], 'primary'),
      makeBedrockUvCube([13.2, 36.4, -3.6], [2.6, 3.6, 7.2], 'secondary', [14.5, 38.2, 0], [0, 0, -16]),
      makeBedrockUvCube([8.4, 20.0, -3.6], [5.4, 12.0, 7.2], 'dark'),
      makeBedrockUvCube([8.0, 20.0, -4.0], [6.2, 3.0, 8.0], 'secondary'),
      // Open gilded spellbook hovering above left gauntlet
      makeBedrockUvCube([7.4, 24.4, 5.2], [5.4, 1.4, 7.8], 'secondary', [12.4, 25.1, 9.1], [14, -18, 24]),
      makeBedrockUvCube([12.2, 24.4, 5.2], [5.4, 1.4, 7.8], 'secondary', [12.4, 25.1, 9.1], [14, -18, -24]),
      makeBedrockUvCube([8.2, 25.4, 5.9], [4.2, 1.0, 6.4], 'core', [12.4, 25.9, 9.1], [14, -18, 24]),
      makeBedrockUvCube([12.4, 25.4, 5.9], [4.2, 1.0, 6.4], 'core', [12.4, 25.9, 9.1], [14, -18, -24]),
      makeBedrockUvCube([10.9, 28.4, 7.6], [3.0, 3.0, 3.0], 'core', [12.4, 29.9, 9.1], [0, 45, 45])
    );

    // Back: crossed display blades & hovering emerald loadout shards (signals Kit Selection!)
    backCubes.push(
      makeBedrockUvCube([-1.6, 17.5, -7.8], [3.2, 26.0, 1.4], 'primary', [0, 30.5, -7.1], [0, 0, 42]),
      makeBedrockUvCube([-4.2, 21.0, -8.1], [8.4, 2.0, 2.0], 'secondary', [0, 22.0, -7.1], [0, 0, 42]),
      makeBedrockUvCube([-1.6, 17.5, -8.3], [3.2, 26.0, 1.4], 'primary', [0, 30.5, -7.6], [0, 0, -42]),
      makeBedrockUvCube([-4.2, 21.0, -8.6], [8.4, 2.0, 2.0], 'secondary', [0, 22.0, -7.6], [0, 0, -42]),
      makeBedrockUvCube([-15.8, 30.8, -8.2], [6.4, 2.4, 1.8], 'core', [-12.6, 32.0, -7.3], [0, 20, 22]),
      makeBedrockUvCube([9.4, 30.8, -8.2], [6.4, 2.4, 1.8], 'core', [12.6, 32.0, -7.3], [0, -20, -22]),
      makeBedrockUvCube([-14.6, 22.8, -8.0], [5.2, 2.0, 1.6], 'secondary', [-12.0, 23.8, -7.2], [0, 18, -16]),
      makeBedrockUvCube([9.4, 22.8, -8.0], [5.2, 2.0, 1.6], 'secondary', [12.0, 23.8, -7.2], [0, -18, 16])
    );
  } else if (isLanguage) {
    // === LANGUAGE: Polyglot Mystic (glowing celestial globe, arched halo & orbiting rune tablets) ===
    bodyCubes.push(
      makeBedrockUvCube([-6.2, 4.5, -3.5], [5.0, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.5], [5.0, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([-6.6, 4.5, -4.0], [5.8, 3.4, 8.0], 'primary'),
      makeBedrockUvCube([0.8, 4.5, -4.0], [5.8, 3.4, 8.0], 'primary'),
      makeBedrockUvCube([-4.8, 6.0, 3.2], [9.6, 14.5, 1.2], 'primary'),
      makeBedrockUvCube([-2.4, 7.0, 3.8], [4.8, 13.0, 0.9], 'secondary'),
      makeBedrockUvCube([-7.2, 20.0, -4.2], [14.4, 3.4, 8.4], 'dark'),
      makeBedrockUvCube([-1.8, 20.4, 3.9], [3.6, 2.6, 1.2], 'core'),
      makeBedrockUvCube([-7.8, 23.4, -4.5], [15.6, 13.4, 9.0], 'dark'),
      makeBedrockUvCube([-7.1, 24.4, -4.9], [14.2, 11.4, 9.8], 'primary'),
      makeBedrockUvCube([-2.4, 27.6, 4.5], [4.8, 4.8, 1.4], 'core', [0, 30.0, 5.2], [0, 0, 45]),
      makeBedrockUvCube([-6.8, 34.0, -5.2], [13.6, 2.2, 10.4], 'secondary')
    );
    headCubes.push(
      makeBedrockUvCube([-5.6, 37.0, -5.6], [11.2, 11.0, 11.2], 'dark'),
      makeBedrockUvCube([-6.2, 40.0, -6.0], [12.4, 8.4, 12.0], 'primary'),
      makeBedrockUvCube([-4.6, 41.4, 5.3], [9.2, 2.0, 1.2], 'core'),
      makeBedrockUvCube([-6.4, 43.4, 5.2], [12.8, 1.6, 1.6], 'secondary'),
      // Floating celestial halo arch above head
      makeBedrockUvCube([-7.0, 49.0, -1.0], [14.0, 1.6, 2.0], 'secondary'),
      makeBedrockUvCube([-8.6, 45.8, -1.0], [2.0, 4.2, 2.0], 'secondary', [-7.6, 47.9, 0], [0, 0, -24]),
      makeBedrockUvCube([6.6, 45.8, -1.0], [2.0, 4.2, 2.0], 'secondary', [7.6, 47.9, 0], [0, 0, 24]),
      makeBedrockUvCube([-1.8, 51.0, -1.8], [3.6, 3.6, 3.6], 'core', [0, 52.8, 0], [0, 45, 45])
    );
    // Right arm holding floating glowing globe / world orb
    rightArmCubes.push(
      makeBedrockUvCube([-14.6, 31.4, -4.9], [7.2, 6.2, 9.8], 'primary'),
      makeBedrockUvCube([-13.2, 20.4, -3.4], [5.0, 11.6, 6.8], 'dark'),
      makeBedrockUvCube([-13.6, 20.4, -3.8], [5.8, 2.6, 7.6], 'secondary'),
      // Floating layered globe
      makeBedrockUvCube([-15.8, 25.0, 5.4], [7.4, 7.4, 7.4], 'primary', [-12.1, 28.7, 9.1], [0, 22, 0]),
      makeBedrockUvCube([-14.6, 26.2, 6.6], [5.0, 5.0, 5.0], 'core', [-12.1, 28.7, 9.1], [45, 45, 0]),
      makeBedrockUvCube([-17.2, 28.0, 8.4], [10.2, 1.3, 1.3], 'secondary', [-12.1, 28.7, 9.1], [18, 0, 18])
    );
    // Left arm raising glowing speech/rune tablet
    leftArmCubes.push(
      makeBedrockUvCube([7.4, 31.4, -4.9], [7.2, 6.2, 9.8], 'primary'),
      makeBedrockUvCube([8.2, 20.4, -3.4], [5.0, 11.6, 6.8], 'dark'),
      makeBedrockUvCube([7.8, 20.4, -3.8], [5.8, 2.6, 7.6], 'secondary'),
      makeBedrockUvCube([8.4, 24.4, 5.8], [8.6, 6.2, 1.4], 'secondary', [12.7, 27.5, 6.5], [0, -18, 0]),
      makeBedrockUvCube([9.4, 25.4, 6.5], [6.6, 4.2, 1.0], 'core', [12.7, 27.5, 6.5], [0, -18, 0]),
      makeBedrockUvCube([10.0, 22.8, 5.8], [2.4, 2.4, 1.4], 'secondary', [11.2, 24.0, 6.5], [0, -18, 45])
    );
    // Back: orbiting language rune tablets
    backCubes.push(
      makeBedrockUvCube([-16.8, 30.0, -8.5], [6.8, 8.8, 1.4], 'secondary', [-13.4, 34.4, -7.8], [0, 22, -10]),
      makeBedrockUvCube([-15.8, 31.2, -9.0], [4.8, 6.4, 0.9], 'core', [-13.4, 34.4, -7.8], [0, 22, -10]),
      makeBedrockUvCube([10.0, 30.0, -8.5], [6.8, 8.8, 1.4], 'secondary', [13.4, 34.4, -7.8], [0, -22, 10]),
      makeBedrockUvCube([11.0, 31.2, -9.0], [4.8, 6.4, 0.9], 'core', [13.4, 34.4, -7.8], [0, -22, 10]),
      makeBedrockUvCube([-4.8, 22.5, -8.0], [9.6, 12.0, 1.4], 'primary')
    );
  } else if (isCosmetic) {
    // === COSMETIC: Royal Stylist (starlight ribbon wings, radiant crown scepter & floating jewels) ===
    bodyCubes.push(
      makeBedrockUvCube([-6.0, 4.5, -3.4], [4.8, 16.5, 6.8], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.4], [4.8, 16.5, 6.8], 'dark'),
      makeBedrockUvCube([-6.4, 4.5, -4.0], [5.6, 3.6, 8.0], 'primary'),
      makeBedrockUvCube([0.8, 4.5, -4.0], [5.6, 3.6, 8.0], 'primary'),
      makeBedrockUvCube([-6.6, 19.8, -4.0], [13.2, 3.4, 8.0], 'secondary'),
      makeBedrockUvCube([-2.2, 20.0, 3.6], [4.4, 3.4, 1.3], 'core', [0, 21.7, 4.2], [0, 0, 45]),
      makeBedrockUvCube([-7.6, 23.2, -4.4], [15.2, 13.6, 8.8], 'dark'),
      makeBedrockUvCube([-7.0, 24.2, -4.8], [14.0, 11.6, 9.6], 'primary'),
      makeBedrockUvCube([-3.0, 27.6, 4.5], [6.0, 6.0, 1.4], 'core', [0, 30.6, 5.2], [0, 0, 45]),
      makeBedrockUvCube([-6.8, 34.0, -5.2], [13.6, 2.2, 10.4], 'secondary')
    );
    headCubes.push(
      makeBedrockUvCube([-5.6, 37.0, -5.6], [11.2, 10.8, 11.2], 'dark'),
      makeBedrockUvCube([-6.2, 40.2, -6.0], [12.4, 8.2, 12.0], 'primary'),
      makeBedrockUvCube([-4.8, 41.2, 5.3], [3.4, 2.2, 1.2], 'core'),
      makeBedrockUvCube([1.4, 41.2, 5.3], [3.4, 2.2, 1.2], 'core'),
      // Radiant royal tiara crown
      makeBedrockUvCube([-6.8, 47.0, -6.6], [13.6, 2.2, 13.2], 'secondary'),
      makeBedrockUvCube([-5.2, 49.0, 4.6], [2.4, 4.6, 1.8], 'core'),
      makeBedrockUvCube([-1.5, 49.2, 4.8], [3.0, 6.2, 2.0], 'core'),
      makeBedrockUvCube([2.8, 49.0, 4.6], [2.4, 4.6, 1.8], 'core'),
      makeBedrockUvCube([-6.8, 49.0, -1.0], [2.2, 3.8, 2.2], 'secondary'),
      makeBedrockUvCube([4.6, 49.0, -1.0], [2.2, 3.8, 2.2], 'secondary')
    );
    // Right arm holding golden jewel scepter
    rightArmCubes.push(
      makeBedrockUvCube([-14.6, 31.6, -4.8], [7.2, 6.4, 9.6], 'primary'),
      makeBedrockUvCube([-13.2, 20.2, -3.4], [5.0, 11.8, 6.8], 'dark'),
      makeBedrockUvCube([-13.6, 20.2, -3.8], [5.8, 2.8, 7.6], 'secondary'),
      makeBedrockUvCube([-12.4, 14.0, 2.8], [2.0, 26.0, 2.0], 'secondary', [-11.4, 27.0, 3.8], [28, 0, -10]),
      makeBedrockUvCube([-13.8, 37.8, 8.2], [4.8, 4.8, 4.8], 'core', [-11.4, 40.2, 10.6], [28, 45, 45]),
      makeBedrockUvCube([-15.2, 39.2, 9.6], [7.6, 1.4, 1.4], 'secondary', [-11.4, 40.2, 10.6], [28, 0, 0])
    );
    // Left arm with orbiting aura crystal ring
    leftArmCubes.push(
      makeBedrockUvCube([7.4, 31.6, -4.8], [7.2, 6.4, 9.6], 'primary'),
      makeBedrockUvCube([8.2, 20.2, -3.4], [5.0, 11.8, 6.8], 'dark'),
      makeBedrockUvCube([7.8, 20.2, -3.8], [5.8, 2.8, 7.6], 'secondary'),
      makeBedrockUvCube([10.4, 25.4, 6.2], [4.6, 4.6, 4.6], 'core', [12.7, 27.7, 8.5], [45, 45, 0]),
      makeBedrockUvCube([8.4, 27.0, 7.8], [8.6, 1.4, 1.4], 'secondary', [12.7, 27.7, 8.5], [0, -28, 22])
    );
    // Back: radiant starlight ribbon wings
    backCubes.push(
      makeBedrockUvCube([-19.0, 30.0, -8.5], [12.5, 4.2, 1.6], 'primary', [-7.5, 32.1, -7.7], [0, 20, 28]),
      makeBedrockUvCube([-22.0, 34.0, -9.2], [11.5, 2.4, 1.2], 'core', [-7.5, 32.1, -7.7], [0, 20, 28]),
      makeBedrockUvCube([-16.0, 22.0, -8.2], [9.8, 3.0, 1.4], 'secondary', [-7.0, 23.5, -7.5], [0, 20, -14]),
      makeBedrockUvCube([6.5, 30.0, -8.5], [12.5, 4.2, 1.6], 'primary', [7.5, 32.1, -7.7], [0, -20, -28]),
      makeBedrockUvCube([10.5, 34.0, -9.2], [11.5, 2.4, 1.2], 'core', [7.5, 32.1, -7.7], [0, -20, -28]),
      makeBedrockUvCube([6.2, 22.0, -8.2], [9.8, 3.0, 1.4], 'secondary', [7.0, 23.5, -7.5], [0, -20, 14]),
      makeBedrockUvCube([-6.0, 11.0, -7.6], [12.0, 24.0, 1.6], 'primary')
    );
  } else if (isKitInfo) {
    // === KITINFO: Grand Chronicler (golden codex encyclopedia, scholar crest & twin scroll banners) ===
    bodyCubes.push(
      makeBedrockUvCube([-6.4, 4.5, -3.5], [5.2, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.5], [5.2, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([-6.8, 4.5, -4.1], [6.0, 3.6, 8.2], 'primary'),
      makeBedrockUvCube([0.8, 4.5, -4.1], [6.0, 3.6, 8.2], 'primary'),
      makeBedrockUvCube([-3.2, 9.0, 3.5], [6.4, 12.0, 1.2], 'primary'),
      makeBedrockUvCube([-1.8, 10.0, 4.1], [3.6, 10.0, 0.9], 'secondary'),
      makeBedrockUvCube([-7.4, 20.0, -4.3], [14.8, 3.4, 8.6], 'dark'),
      makeBedrockUvCube([-2.4, 20.2, 3.8], [4.8, 3.0, 1.4], 'core'),
      makeBedrockUvCube([-8.0, 23.4, -4.6], [16.0, 13.6, 9.2], 'dark'),
      makeBedrockUvCube([-7.3, 24.4, -5.0], [14.6, 11.6, 10.0], 'primary'),
      makeBedrockUvCube([-2.2, 26.8, 4.6], [4.4, 6.8, 1.3], 'core'),
      makeBedrockUvCube([-7.0, 34.0, -5.3], [14.0, 2.2, 10.6], 'secondary')
    );
    headCubes.push(
      makeBedrockUvCube([-5.7, 37.0, -5.7], [11.4, 10.8, 11.4], 'dark'),
      makeBedrockUvCube([-6.2, 40.0, -6.1], [12.4, 8.4, 12.2], 'primary'),
      makeBedrockUvCube([-4.7, 41.2, 5.4], [3.2, 2.2, 1.2], 'core'),
      makeBedrockUvCube([1.5, 41.2, 5.4], [3.2, 2.2, 1.2], 'core'),
      // Scholar mortarboard / golden crest cap
      makeBedrockUvCube([-8.6, 47.2, -8.6], [17.2, 2.0, 17.2], 'dark', [0, 48.2, 0], [0, 45, 0]),
      makeBedrockUvCube([-7.8, 48.6, -7.8], [15.6, 1.0, 15.6], 'secondary', [0, 49.1, 0], [0, 45, 0]),
      makeBedrockUvCube([-1.8, 49.8, -1.8], [3.6, 3.6, 3.6], 'core', [0, 51.6, 0], [0, 45, 45])
    );
    // Right arm raising golden lantern/quill beacon
    rightArmCubes.push(
      makeBedrockUvCube([-15.0, 31.4, -5.0], [7.4, 6.4, 10.0], 'primary'),
      makeBedrockUvCube([-13.6, 20.0, -3.5], [5.2, 11.8, 7.0], 'dark'),
      makeBedrockUvCube([-14.0, 20.0, -3.9], [6.0, 2.8, 7.8], 'secondary'),
      makeBedrockUvCube([-12.4, 15.0, 2.8], [2.0, 26.0, 2.0], 'dark', [-11.4, 28.0, 3.8], [22, 0, -8]),
      makeBedrockUvCube([-14.2, 39.2, 7.6], [5.6, 6.6, 5.6], 'secondary', [-11.4, 42.5, 10.4], [22, 0, -8]),
      makeBedrockUvCube([-13.4, 40.4, 8.4], [4.0, 4.2, 4.0], 'core', [-11.4, 42.5, 10.4], [22, 45, -8])
    );
    // Left arm cradling giant open Golden Codex encyclopedia
    leftArmCubes.push(
      makeBedrockUvCube([7.6, 31.4, -5.0], [7.4, 6.4, 10.0], 'primary'),
      makeBedrockUvCube([8.4, 20.0, -3.5], [5.2, 11.8, 7.0], 'dark'),
      makeBedrockUvCube([8.0, 20.0, -3.9], [6.0, 2.8, 7.8], 'secondary'),
      makeBedrockUvCube([6.2, 24.0, 5.2], [6.4, 1.6, 9.2], 'dark', [12.4, 24.8, 9.8], [16, -16, 20]),
      makeBedrockUvCube([12.2, 24.0, 5.2], [6.4, 1.6, 9.2], 'dark', [12.4, 24.8, 9.8], [16, -16, -20]),
      makeBedrockUvCube([7.0, 25.2, 6.0], [5.0, 1.1, 7.6], 'core', [12.4, 25.7, 9.8], [16, -16, 20]),
      makeBedrockUvCube([12.6, 25.2, 6.0], [5.0, 1.1, 7.6], 'core', [12.4, 25.7, 9.8], [16, -16, -20]),
      makeBedrockUvCube([10.9, 28.8, 8.3], [3.0, 3.0, 3.0], 'core', [12.4, 30.3, 9.8], [0, 45, 45])
    );
    // Back: twin vertical floating golden scroll banners
    backCubes.push(
      makeBedrockUvCube([-15.8, 18.0, -8.2], [5.4, 20.0, 1.4], 'primary', [-13.1, 28.0, -7.5], [0, 14, -8]),
      makeBedrockUvCube([-16.4, 37.2, -8.5], [6.6, 2.0, 2.0], 'secondary', [-13.1, 28.0, -7.5], [0, 14, -8]),
      makeBedrockUvCube([-16.4, 16.8, -8.5], [6.6, 2.0, 2.0], 'secondary', [-13.1, 28.0, -7.5], [0, 14, -8]),
      makeBedrockUvCube([10.4, 18.0, -8.2], [5.4, 20.0, 1.4], 'primary', [13.1, 28.0, -7.5], [0, -14, 8]),
      makeBedrockUvCube([9.8, 37.2, -8.5], [6.6, 2.0, 2.0], 'secondary', [13.1, 28.0, -7.5], [0, -14, 8]),
      makeBedrockUvCube([9.8, 16.8, -8.5], [6.6, 2.0, 2.0], 'secondary', [13.1, 28.0, -7.5], [0, -14, 8]),
      makeBedrockUvCube([-4.8, 22.0, -7.8], [9.6, 13.0, 1.4], 'secondary')
    );
  } else if (isBack) {
    // === BACK: Waygate Return Guardian (hooded traveler, portal beacon staff, recall rune shield & circular back gate) ===
    bodyCubes.push(
      // Sturdy traveler greaves & cyan-trimmed boots
      makeBedrockUvCube([-6.2, 4.5, -3.5], [5.0, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.5], [5.0, 16.0, 7.0], 'dark'),
      makeBedrockUvCube([-6.7, 4.5, -4.1], [6.0, 3.6, 8.2], 'primary'),
      makeBedrockUvCube([0.7, 4.5, -4.1], [6.0, 3.6, 8.2], 'primary'),
      makeBedrockUvCube([-5.9, 13.4, -3.8], [4.4, 2.0, 7.6], 'secondary'),
      makeBedrockUvCube([1.5, 13.4, -3.8], [4.4, 2.0, 7.6], 'secondary'),
      // Belt sash & diamond return sigil
      makeBedrockUvCube([-7.2, 20.0, -4.2], [14.4, 3.4, 8.4], 'dark'),
      makeBedrockUvCube([-2.2, 20.4, 3.5], [4.4, 4.4, 1.4], 'core', [0, 22.6, 4.2], [0, 0, 45]),
      // Cloaked cuirass & chest portal emblem
      makeBedrockUvCube([-7.8, 23.4, -4.5], [15.6, 13.6, 9.0], 'dark'),
      makeBedrockUvCube([-7.1, 24.4, -4.9], [14.2, 11.6, 9.8], 'primary'),
      makeBedrockUvCube([-2.4, 27.6, 4.6], [4.8, 5.2, 1.3], 'secondary'),
      makeBedrockUvCube([-1.2, 28.8, 5.2], [2.4, 2.8, 1.1], 'core'),
      // High swept mantle collar
      makeBedrockUvCube([-8.6, 35.6, -5.6], [17.2, 2.4, 11.2], 'secondary')
    );
    headCubes.push(
      // Hooded helm with glowing cyan visor eyes & twin wayfinder fins
      makeBedrockUvCube([-5.6, 37.2, -5.6], [11.2, 10.6, 11.2], 'dark'),
      makeBedrockUvCube([-6.4, 38.4, -6.4], [12.8, 10.2, 12.2], 'primary'),
      makeBedrockUvCube([-4.6, 41.4, 5.3], [3.2, 2.1, 1.2], 'core'),
      makeBedrockUvCube([1.4, 41.4, 5.3], [3.2, 2.1, 1.2], 'core'),
      makeBedrockUvCube([-2.0, 48.0, -4.2], [4.0, 4.0, 6.2], 'secondary', [0, 50.0, -1.1], [-18, 0, 0]),
      makeBedrockUvCube([-8.4, 42.4, -3.4], [2.2, 7.6, 4.4], 'secondary', [-7.3, 46.2, -1.2], [-22, 0, -24]),
      makeBedrockUvCube([6.2, 42.4, -3.4], [2.2, 7.6, 4.4], 'secondary', [7.3, 46.2, -1.2], [-22, 0, 24])
    );
    // Right arm holding Return Beacon Staff topped with a glowing floating portal diamond
    rightArmCubes.push(
      makeBedrockUvCube([-15.2, 31.4, -5.0], [7.6, 6.4, 10.0], 'primary'),
      makeBedrockUvCube([-13.8, 19.6, -3.5], [5.2, 12.2, 7.0], 'dark'),
      makeBedrockUvCube([-14.2, 19.6, -3.9], [6.0, 2.8, 7.8], 'secondary'),
      makeBedrockUvCube([-12.5, 11.0, 2.6], [2.2, 34.0, 2.2], 'dark', [-11.4, 28.0, 3.7], [16, 0, -6]),
      makeBedrockUvCube([-14.8, 43.2, 7.2], [6.8, 2.0, 6.8], 'secondary', [-11.4, 44.2, 10.6], [16, 45, -6]),
      makeBedrockUvCube([-13.6, 45.6, 8.4], [4.4, 4.4, 4.4], 'core', [-11.4, 47.8, 10.6], [16, 45, 45])
    );
    // Left arm raising a glowing Recall Compass Rune Shield
    leftArmCubes.push(
      makeBedrockUvCube([7.6, 31.4, -5.0], [7.6, 6.4, 10.0], 'primary'),
      makeBedrockUvCube([8.6, 19.6, -3.5], [5.2, 12.2, 7.0], 'dark'),
      makeBedrockUvCube([8.2, 19.6, -3.9], [6.0, 2.8, 7.8], 'secondary'),
      makeBedrockUvCube([10.4, 20.6, 6.2], [8.8, 8.8, 1.8], 'dark', [14.8, 25.0, 7.1], [10, -24, 45]),
      makeBedrockUvCube([11.4, 21.6, 6.8], [6.8, 6.8, 1.6], 'secondary', [14.8, 25.0, 7.6], [10, -24, 45]),
      makeBedrockUvCube([12.8, 23.0, 7.4], [4.0, 4.0, 1.6], 'core', [14.8, 25.0, 8.2], [10, -24, 0])
    );
    // Back: giant floating Return Waygate ring + central portal crystal + swept cloak ribbons
    for (let i = 0; i < 8; i++) {
      const deg = (i * 360) / 8;
      const rad = (deg * Math.PI) / 180;
      const rx = Math.cos(rad) * 14.5;
      const ry = 31.5 + Math.sin(rad) * 14.5;
      backCubes.push(
        makeBedrockUvCube(
          [rx - 3.6, ry - 1.3, -9.2],
          [7.2, 2.6, 2.0],
          i % 2 === 0 ? 'primary' : 'secondary',
          [rx, ry, -8.2],
          [0, 0, deg + 90]
        )
      );
    }
    backCubes.push(
      makeBedrockUvCube([-2.6, 28.9, -9.6], [5.2, 5.2, 2.0], 'core', [0, 31.5, -8.6], [0, 0, 45]),
      makeBedrockUvCube([-7.2, 10.0, -7.8], [4.6, 17.5, 1.4], 'primary', [-4.9, 18.8, -7.1], [8, 0, -10]),
      makeBedrockUvCube([2.6, 10.0, -7.8], [4.6, 17.5, 1.4], 'primary', [4.9, 18.8, -7.1], [8, 0, 10])
    );
  } else if (is2v2) {
    // === 2v2: Twin Vanguard Commander (dual-crest paladin with twin crossed blades & war banner wings) ===
    bodyCubes.push(
      makeBedrockUvCube([-6.4, 4.5, -3.6], [5.2, 16.5, 7.2], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.6], [5.2, 16.5, 7.2], 'dark'),
      makeBedrockUvCube([-6.9, 4.5, -4.2], [6.2, 3.8, 8.4], 'primary'),
      makeBedrockUvCube([0.7, 4.5, -4.2], [6.2, 3.8, 8.4], 'primary'),
      makeBedrockUvCube([-6.0, 13.5, -3.9], [4.4, 2.2, 7.8], 'secondary'),
      makeBedrockUvCube([1.6, 13.5, -3.9], [4.4, 2.2, 7.8], 'secondary'),
      makeBedrockUvCube([-7.6, 20.4, -4.3], [15.2, 3.4, 8.6], 'dark'),
      makeBedrockUvCube([-2.4, 20.6, 3.6], [4.8, 4.8, 1.5], 'core', [0, 23.0, 4.3], [0, 0, 45]),
      makeBedrockUvCube([-8.2, 23.6, -4.7], [16.4, 13.8, 9.4], 'dark'),
      makeBedrockUvCube([-7.5, 24.6, -5.1], [15.0, 11.8, 10.2], 'primary'),
      makeBedrockUvCube([-3.8, 27.6, 4.8], [3.0, 5.2, 1.3], 'secondary'),
      makeBedrockUvCube([0.8, 27.6, 4.8], [3.0, 5.2, 1.3], 'core'),
      makeBedrockUvCube([-8.4, 35.4, -5.4], [16.8, 2.3, 10.8], 'secondary')
    );
    headCubes.push(
      makeBedrockUvCube([-5.8, 37.2, -5.8], [11.6, 10.8, 11.6], 'dark'),
      makeBedrockUvCube([-6.3, 40.2, -6.2], [12.6, 8.2, 12.4], 'primary'),
      makeBedrockUvCube([-4.8, 41.4, 5.5], [3.4, 2.2, 1.2], 'core'),
      makeBedrockUvCube([1.4, 41.4, 5.5], [3.4, 2.2, 1.2], 'core'),
      makeBedrockUvCube([-9.0, 43.2, -2.5], [2.8, 10.4, 4.4], 'secondary', [-7.6, 48.0, -0.3], [-18, 0, -22]),
      makeBedrockUvCube([6.2, 43.2, -2.5], [2.8, 10.4, 4.4], 'secondary', [7.6, 48.0, -0.3], [-18, 0, 22]),
      makeBedrockUvCube([-2.0, 49.4, -2.0], [4.0, 4.0, 4.0], 'core', [0, 51.4, 0], [0, 45, 45])
    );
    rightArmCubes.push(
      makeBedrockUvCube([-15.0, 31.6, -4.9], [7.6, 6.4, 9.8], 'primary'),
      makeBedrockUvCube([-13.5, 20.2, -3.5], [5.2, 12.0, 7.0], 'dark'),
      makeBedrockUvCube([-13.9, 20.2, -3.9], [6.0, 2.8, 7.8], 'secondary'),
      makeBedrockUvCube([-12.0, 17.5, 2.8], [2.2, 6.5, 2.2], 'dark', [-10.9, 20.8, 3.9], [36, 0, -10]),
      makeBedrockUvCube([-12.2, 24.0, 6.0], [2.4, 22.0, 1.2], 'core', [-10.9, 34.5, 6.6], [36, 0, -10])
    );
    leftArmCubes.push(
      makeBedrockUvCube([7.4, 31.6, -4.9], [7.6, 6.4, 9.8], 'primary'),
      makeBedrockUvCube([8.3, 20.2, -3.5], [5.2, 12.0, 7.0], 'dark'),
      makeBedrockUvCube([7.9, 20.2, -3.9], [6.0, 2.8, 7.8], 'secondary'),
      makeBedrockUvCube([9.8, 17.5, 2.8], [2.2, 6.5, 2.2], 'dark', [10.9, 20.8, 3.9], [36, 0, 10]),
      makeBedrockUvCube([9.8, 24.0, 6.0], [2.4, 22.0, 1.2], 'core', [10.9, 34.5, 6.6], [36, 0, 10])
    );
    backCubes.push(
      makeBedrockUvCube([-15.8, 22.0, -8.8], [6.0, 21.0, 1.4], 'primary', [-12.8, 32.5, -8.1], [0, 14, -12]),
      makeBedrockUvCube([-16.4, 42.0, -9.1], [7.2, 2.0, 2.0], 'secondary', [-12.8, 32.5, -8.1], [0, 14, -12]),
      makeBedrockUvCube([9.8, 22.0, -8.8], [6.0, 21.0, 1.4], 'primary', [12.8, 32.5, -8.1], [0, -14, 12]),
      makeBedrockUvCube([9.2, 42.0, -9.1], [7.2, 2.0, 2.0], 'secondary', [12.8, 32.5, -8.1], [0, -14, 12]),
      makeBedrockUvCube([-3.0, 27.0, -9.2], [6.0, 6.0, 1.8], 'core', [0, 30.0, -8.3], [0, 0, 45])
    );
  } else {
    // === 1v1: Azure Duelist (sleek armored knight with energy blade, shield & hovering fins) ===
    // Sleek armored greaves
    bodyCubes.push(
      makeBedrockUvCube([-6.2, 4.5, -3.4], [5.0, 16.5, 6.8], 'dark'),
      makeBedrockUvCube([1.2, 4.5, -3.4], [5.0, 16.5, 6.8], 'dark'),
      makeBedrockUvCube([-6.6, 4.5, -4.0], [5.8, 3.6, 8.0], 'primary'),
      makeBedrockUvCube([0.8, 4.5, -4.0], [5.8, 3.6, 8.0], 'primary'),
      makeBedrockUvCube([-5.8, 13.5, -3.7], [4.2, 2.0, 7.4], 'secondary'),
      makeBedrockUvCube([1.6, 13.5, -3.7], [4.2, 2.0, 7.4], 'secondary'),
      // Tapered duelist waist & glowing diamond belt
      makeBedrockUvCube([-6.8, 20.5, -4.0], [13.6, 3.2, 8.0], 'dark'),
      makeBedrockUvCube([-2.1, 20.8, 3.4], [4.2, 4.2, 1.4], 'core', [0, 22.9, 4.1], [0, 0, 45]),
      // Sculpted duelist cuirass
      makeBedrockUvCube([-7.6, 23.5, -4.4], [15.2, 13.5, 8.8], 'dark'),
      makeBedrockUvCube([-7.0, 24.5, -4.8], [14.0, 11.5, 9.6], 'primary'),
      // Glowing vertical energy line & collar
      makeBedrockUvCube([-1.3, 25.0, 4.6], [2.6, 10.2, 1.2], 'core'),
      makeBedrockUvCube([-6.6, 34.4, -5.2], [13.2, 2.2, 10.4], 'secondary')
    );

    // Sleek crowned duelist helm & floating rear halo
    headCubes.push(
      makeBedrockUvCube([-5.5, 37.2, -5.5], [11.0, 10.8, 11.0], 'dark'),
      makeBedrockUvCube([-6.0, 40.5, -6.0], [12.0, 8.0, 12.0], 'primary'),
      // Glowing horizontal visor strip
      makeBedrockUvCube([-5.2, 41.2, 5.4], [10.4, 2.1, 1.3], 'core'),
      makeBedrockUvCube([-6.1, 43.3, 5.3], [12.2, 1.2, 1.5], 'secondary'),
      // Swept-back valkyrie wing crests
      makeBedrockUvCube([-8.6, 44.5, -3.0], [2.6, 9.2, 4.8], 'secondary', [-7.3, 49.0, -0.6], [-22, 0, -24]),
      makeBedrockUvCube([6.0, 44.5, -3.0], [2.6, 9.2, 4.8], 'secondary', [7.3, 49.0, -0.6], [-22, 0, 24]),
      // Crown jewel crest reaching y ~ 54 (3.38 blocks)
      makeBedrockUvCube([-1.8, 49.6, -1.8], [3.6, 3.6, 3.6], 'core', [0, 51.4, 0], [0, 45, 45])
    );

    // Right arm + long glowing energy dueling blade
    rightArmCubes.push(
      makeBedrockUvCube([-14.2, 31.8, -4.8], [7.2, 6.2, 9.6], 'primary'),
      makeBedrockUvCube([-15.0, 36.2, -3.8], [2.2, 3.6, 7.6], 'secondary', [-13.9, 38.0, 0], [0, 0, 18]),
      makeBedrockUvCube([-13.0, 20.5, -3.4], [5.0, 12.0, 6.8], 'dark'),
      makeBedrockUvCube([-13.4, 20.5, -3.8], [5.8, 2.8, 7.6], 'secondary'),
      // Sleek energy rapier / katana poised forward
      makeBedrockUvCube([-11.7, 17.5, 2.6], [2.0, 6.8, 2.0], 'dark', [-10.7, 20.9, 3.6], [42, 0, -8]),
      makeBedrockUvCube([-14.2, 23.2, 5.4], [7.0, 1.6, 2.8], 'secondary', [-10.7, 24.0, 6.8], [42, 0, -8]),
      makeBedrockUvCube([-11.8, 24.4, 6.2], [2.2, 22.5, 1.1], 'primary', [-10.7, 35.6, 6.8], [42, 0, -8]),
      makeBedrockUvCube([-11.3, 25.0, 6.4], [1.2, 21.0, 1.5], 'core', [-10.7, 35.6, 7.1], [42, 0, -8])
    );

    // Left arm + hovering energy dueling shield
    leftArmCubes.push(
      makeBedrockUvCube([7.0, 31.8, -4.8], [7.2, 6.2, 9.6], 'primary'),
      makeBedrockUvCube([12.8, 36.2, -3.8], [2.2, 3.6, 7.6], 'secondary', [13.9, 38.0, 0], [0, 0, -18]),
      makeBedrockUvCube([8.0, 20.5, -3.4], [5.0, 12.0, 6.8], 'dark'),
      makeBedrockUvCube([7.6, 20.5, -3.8], [5.8, 2.8, 7.6], 'secondary'),
      // Floating octagonal dueling shield in front of off-hand
      makeBedrockUvCube([8.2, 20.0, 5.8], [10.0, 13.0, 1.6], 'dark', [13.2, 26.5, 6.6], [0, -24, 0]),
      makeBedrockUvCube([9.0, 21.0, 6.5], [8.4, 11.0, 1.2], 'primary', [13.2, 26.5, 6.6], [0, -24, 0]),
      makeBedrockUvCube([11.2, 24.5, 7.0], [4.0, 4.0, 1.3], 'core', [13.2, 26.5, 6.6], [0, -24, 45])
    );

    // Twin pairs of hovering energy wing-fins behind back
    backCubes.push(
      makeBedrockUvCube([-15.5, 31.0, -8.5], [8.5, 2.6, 1.6], 'primary', [-7.5, 32.3, -7.7], [0, 18, 28]),
      makeBedrockUvCube([-19.0, 33.2, -9.2], [9.5, 1.6, 1.2], 'core', [-7.5, 32.3, -7.7], [0, 18, 28]),
      makeBedrockUvCube([7.0, 31.0, -8.5], [8.5, 2.6, 1.6], 'primary', [7.5, 32.3, -7.7], [0, -18, -28]),
      makeBedrockUvCube([9.5, 33.2, -9.2], [9.5, 1.6, 1.2], 'core', [7.5, 32.3, -7.7], [0, -18, -28]),
      makeBedrockUvCube([-14.0, 23.0, -8.2], [7.2, 2.2, 1.4], 'secondary', [-7.0, 24.1, -7.5], [0, 18, -14]),
      makeBedrockUvCube([6.8, 23.0, -8.2], [7.2, 2.2, 1.4], 'secondary', [7.0, 24.1, -7.5], [0, -18, 14])
    );
  }

  return JSON.stringify(
    {
      format_version: '1.12.0',
      'minecraft:geometry': [
        {
          description: {
            identifier: geometryId,
            texture_width: 64,
            texture_height: 64,
            visible_bounds_width: 6,
            visible_bounds_height: 8,
            visible_bounds_offset: [0, 2.0, 0],
          },
          bones: [
            { name: 'root', pivot: [0, 0, 0], cubes: [] },
            { name: 'pedestal', parent: 'root', pivot: [0, 0, 0], cubes: pedestalCubes },
            { name: 'aura_ring', parent: 'root', pivot: [0, ringY, 0], cubes: ringCubes },
            { name: 'upper_body', parent: 'root', pivot: [0, 20, 0], cubes: bodyCubes },
            { name: 'head', parent: 'upper_body', pivot: [0, 36.8, 0], cubes: headCubes },
            { name: 'right_arm', parent: 'upper_body', pivot: [-12, 33, 0], cubes: rightArmCubes },
            { name: 'left_arm', parent: 'upper_body', pivot: [12, 33, 0], cubes: leftArmCubes },
            { name: 'back_acc', parent: 'upper_body', pivot: [0, 33, -7], cubes: backCubes },
          ],
        },
      ],
    },
    null,
    2
  );
}

export function buildNpcStatueAnimationJson(): string {
  return JSON.stringify(
    {
      format_version: '1.8.0',
      animations: {
        'animation.elemental_statue.idle': {
          loop: true,
          animation_length: 6.0,
          bones: {
            upper_body: {
              position: {
                '0.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '1.5': { post: [0, 0.8, 0], lerp_mode: 'catmullrom' },
                '3.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '4.5': { post: [0, -0.5, 0], lerp_mode: 'catmullrom' },
                '6.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
              },
            },
            right_arm: {
              rotation: {
                '0.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '3.0': { post: [-5, 0, 3], lerp_mode: 'catmullrom' },
                '6.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
              },
            },
            left_arm: {
              rotation: {
                '0.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '3.0': { post: [4, 0, -3], lerp_mode: 'catmullrom' },
                '6.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
              },
            },
            back_acc: {
              rotation: {
                '0.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '1.5': { post: [5, 0, 0], lerp_mode: 'catmullrom' },
                '3.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
                '4.5': { post: [-4, 0, 0], lerp_mode: 'catmullrom' },
                '6.0': { post: [0, 0, 0], lerp_mode: 'catmullrom' },
              },
            },
            aura_ring: {
              rotation: {
                '0.0': [10, 0, 4],
                '3.0': [10, 180, -4],
                '6.0': [10, 360, 4],
              },
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildNpcStatueBehaviorEntityJson(kind: NpcStatueKind): string {
  const id = `elemental:statue_${kind}`;
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:entity': {
        description: {
          identifier: id,
          is_spawnable: false,
          is_summonable: true,
          is_experimental: false,
        },
        components: {
          'minecraft:type_family': {
            family: ['npc_statue', 'inanimate'],
          },
          'minecraft:collision_box': {
            width: 1.5,
            height: 3.3,
          },
          'minecraft:damage_sensor': {
            triggers: [
              {
                cause: 'all',
                deals_damage: false,
              },
            ],
          },
          'minecraft:physics': {
            has_collision: false,
            has_gravity: false,
          },
          'minecraft:pushable': {
            is_pushable: false,
            is_pushable_by_piston: false,
          },
          'minecraft:persistent': {},
          'minecraft:fire_immune': {},
        },
        component_groups: {
          'elemental:despawning': {
            'minecraft:instant_despawn': {},
          },
        },
        events: {
          'elemental:despawn': {
            add: {
              component_groups: ['elemental:despawning'],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildNpcStatueClientEntityJson(kind: NpcStatueKind): string {
  const suffix = kind;
  return JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: `elemental:statue_${suffix}`,
          materials: {
            default: 'entity_emissive_alpha',
          },
          textures: {
            default: `textures/entity/elemental_label_${suffix}`,
          },
          geometry: {
            default: `geometry.elemental_statue_${suffix}`,
          },
          animations: {
            idle: 'animation.elemental_statue.idle',
          },
          scripts: {
            animate: ['idle'],
          },
          render_controllers: [`controller.render.elemental_statue_${suffix}`],
        },
      },
    },
    null,
    2
  );
}

export function buildNpcStatueRenderControllerJson(kind: NpcStatueKind): string {
  const suffix = kind;
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        [`controller.render.elemental_statue_${suffix}`]: {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

export function buildBehaviorItemJson(
  itemId: string,
  iconName: string,
  displayName: string
): string {
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:item': {
        description: {
          identifier: itemId,
          menu_category: {
            category: 'equipment',
          },
        },
        components: {
          'minecraft:max_stack_size': 1,
          'minecraft:icon': iconName,
          'minecraft:display_name': {
            value: displayName,
          },
          'minecraft:hand_equipped': false,
          'minecraft:cooldown': {
            category: iconName,
            duration: 0.5,
          },
        },
      },
    },
    null,
    2
  );
}

/** Generates a Bedrock custom melee sword JSON (signature Avatar 3D role weapon) */
export function buildWeaponItemJson(
  itemId: string,
  iconName: string,
  displayName: string,
  damage: number,
  _swingCooldownSec: number
): string {
  return JSON.stringify(
    {
      format_version: '1.20.80',
      'minecraft:item': {
        description: {
          identifier: itemId,
          menu_category: {
            category: 'equipment',
            group: 'itemGroup.name.sword',
          },
        },
        components: {
          'minecraft:max_stack_size': 1,
          'minecraft:icon': iconName,
          'minecraft:display_name': {
            value: displayName,
          },
          'minecraft:hand_equipped': true,
          'minecraft:damage': Math.max(1, Math.min(12, Math.round(damage))),
          'minecraft:enchantable': {
            value: 14,
            slot: 'sword',
          },
          'minecraft:tags': {
            tags: ['minecraft:is_sword'],
          },
          // Same as vanilla swords: attack cleanly in creative without smashing blocks behind targets
          'minecraft:can_destroy_in_creative': false,
          // Enables q.is_using_item on right-click with no unwanted eat/bow/block pose
          'minecraft:use_animation': 'none',
          'minecraft:use_modifiers': {
            use_duration: 0.35,
            movement_modifier: 1.0,
          },
          // Ensures mid-air right-click always triggers itemUse (matching skill scrolls)
          'minecraft:cooldown': {
            category: iconName,
            duration: 0.2,
          },
        },
      },
    },
    null,
    2
  );
}

/**
 * Generates a Bedrock 1.16.0 attachable 3D weapon geometry (.geo.json) bound to the player's
 * right hand bone (`q.item_slot_to_bone_name(c.item_slot)`). Forward is strictly -Z.
 */
export function buildWeaponGeometryJson(ability: AbilityDefinition): string {
  // Minecraft Bedrock applies an internal -24 Y-position offset to bones bound via
  // `q.item_slot_to_bone_name(c.item_slot)`. Shift every weapon's grip pivot (studio Y=14)
  // UP to Y=24 so the handle cancels the -24 offset (24 - 24 = 0) and sits squarely in the fist!
  const rootBone = ability.weaponBones.find((b) => b.name === 'weapon_root');
  const rootPivotY = rootBone ? rootBone.pivot[1] : 14;
  const boundOffsetY = 24 - rootPivotY;
  const shiftY = (v: [number, number, number]): [number, number, number] => [
    v[0],
    v[1] + boundOffsetY,
    v[2],
  ];

  const geoBones = [
    {
      name: 'rightItem',
      binding: 'q.item_slot_to_bone_name(c.item_slot)',
      pivot: [0, 0, 0],
    },
    ...ability.weaponBones.map((bone) => ({
      name: bone.name,
      parent: bone.parent ?? 'rightItem',
      pivot: toBedrockVec3(shiftY(bone.pivot)),
      cubes: bone.cubes.map((cube) => {
        const [u0, v0, u1, v1] = getRegionUvBounds(cube.region);
        const faceUv = { uv: [u0, v0], uv_size: [u1 - u0, v1 - v0] };
        return {
          origin: toBedrockOrigin(shiftY(cube.origin), cube.size),
          size: cube.size.map(round2),
          ...(cube.pivot ? { pivot: toBedrockVec3(shiftY(cube.pivot)) } : {}),
          ...(cube.rotation ? { rotation: toBedrockRot(cube.rotation) } : {}),
          uv: {
            north: faceUv,
            east: faceUv,
            south: faceUv,
            west: faceUv,
            up: faceUv,
            down: faceUv,
          },
        };
      }),
    })),
  ];

  return JSON.stringify(
    {
      format_version: '1.16.0',
      'minecraft:geometry': [
        {
          description: {
            identifier: `geometry.elemental_${ability.id}_weapon`,
            texture_width: 64,
            texture_height: 64,
            visible_bounds_width: 6,
            visible_bounds_height: 6,
            visible_bounds_offset: [0, 1.5, 0],
          },
          bones: geoBones,
        },
      ],
    },
    null,
    2
  );
}

/**
 * Generates smooth 3D weapon grip + swing animation (.animation.json) matching the preview
 * wind-up delay (`swingDelaySec`) and unique strike motion for each of the 5 role weapons.
 */
export function buildWeaponAnimationJson(
  ability: AbilityDefinition,
  params: AbilityParamsMap[ElementId]
): string {
  const swingDur = round2(Math.max(0.3, params.weaponSwingDelaySec + 0.3));

  // Sample this character's UNIQUE first-person weapon swing (whip / crescent / slam / spin / thrust!)
  // Base grip rotation [52, -16, -10] is baked in so t=0 and t=1 match first_person grip identically.
  const fpPos: Record<string, { post: number[]; lerp_mode: string }> = {};
  const fpRot: Record<string, { post: number[]; lerp_mode: string }> = {};
  const sampleCount = 12;
  for (let i = 0; i <= sampleCount; i++) {
    const t = i / sampleCount;
    const key = (t * swingDur).toFixed(3);
    const pose = ability.evaluateWeaponFirstPersonPose(t);
    const dRot = toBedrockRot(pose.rotation);
    fpPos[key] = { post: toBedrockVec3(pose.position), lerp_mode: 'catmullrom' };
    fpRot[key] = {
      post: [round2(52 + dRot[0]), round2(-16 + dRot[1]), round2(-10 + dRot[2])],
      lerp_mode: 'catmullrom',
    };
  }

  const { thirdPerson: tpScale, firstPerson: fpScale } = getWeaponDisplayScale(ability);

  const tpBones = samplePoseMap(
    ability.weaponBones,
    swingDur,
    12,
    (name, t) => {
      const pose = ability.evaluateWeaponPose(name, t);
      if (name === 'weapon_root') {
        const baseRot = pose.rotation ?? [0, 0, 0];
        return {
          ...pose,
          position: [0, 0, 0],
          // Bake base third-person grip X-rotation (+72) in Bedrock space via matching studio offset
          rotation: [72 + baseRot[0], baseRot[1], baseRot[2]],
          scale: [tpScale, tpScale, tpScale],
        };
      }
      return pose;
    }
  );

  return JSON.stringify(
    {
      format_version: '1.8.0',
      animations: {
        // Third-person grip (opponents & F5 view):
        // `weapon_root` pivot is placed at Y=24 to cancel Bedrock's -24 bound-bone Y offset,
        // so position [0, 0, 0] anchors the handle directly at the player's palm socket.
        [`animation.${ability.id}_weapon.third_person`]: {
          loop: true,
          bones: {
            weapon_root: {
              position: [0, 0, 0],
              rotation: [72, 0, 0],
              scale: [tpScale, tpScale, tpScale],
            },
          },
        },
        // First-person grip (your own screen!):
        // Anchored directly at the bound hand pivot with a bold, heroic presence.
        [`animation.${ability.id}_weapon.first_person`]: {
          loop: true,
          bones: {
            weapon_root: {
              position: [0, 0, 0],
              rotation: [52, -16, -10],
              scale: [fpScale, fpScale, fpScale],
            },
          },
        },
        // Third-person articulated swing (unique per element, handle stays locked to palm!)
        [`animation.${ability.id}_weapon.swing_tp`]: {
          loop: false,
          animation_length: swingDur,
          bones: tpBones,
        },
        // First-person unique slash choreography across your own camera view!
        [`animation.${ability.id}_weapon.swing_fp`]: {
          loop: false,
          animation_length: swingDur,
          bones: {
            weapon_root: {
              position: fpPos,
              rotation: fpRot,
              scale: [fpScale, fpScale, fpScale],
            },
          },
        },
      },
    },
    null,
    2
  );
}

export function buildWeaponAnimationControllerJson(ability: AbilityDefinition): string {
  return JSON.stringify(
    {
      format_version: '1.10.0',
      animation_controllers: {
        [`controller.animation.elemental_${ability.id}_weapon`]: {
          initial_state: 'default',
          states: {
            default: {
              animations: [
                { third_person: '!c.is_first_person' },
                { first_person: 'c.is_first_person' },
              ],
              transitions: [
                {
                  swing_fp:
                    'c.is_first_person && (v.ec_attack_time > 0.0 || q.is_using_item)',
                },
                {
                  swing_tp:
                    '!c.is_first_person && (v.ec_attack_time > 0.0 || q.is_using_item)',
                },
              ],
              blend_transition: 0.06,
            },
            swing_fp: {
              animations: ['swing_fp'],
              transitions: [
                { default: 'q.all_animations_finished' },
              ],
              blend_transition: 0.06,
            },
            swing_tp: {
              animations: ['swing_tp'],
              transitions: [
                { default: 'q.all_animations_finished' },
              ],
              blend_transition: 0.06,
            },
          },
        },
      },
    },
    null,
    2
  );
}

/**
 * Generates vanilla-compatible player body animations (`animations/elemental_player.animation.json`)
 * played via `player.playAnimation(...)` on every weapon swing, skill, ult charge, and ult release!
 */
export function buildPlayerAnimationsJson(paramsMap: AbilityParamsMap): string {
  const animations: Record<string, unknown> = {};

  const sampleCasterTrack = (
    ability: AbilityDefinition,
    phase: 'skill' | 'ult_charge' | 'ult_release',
    durationSec: number,
    sampleCount = 8
  ) => {
    const bodyRot: Record<string, { post: number[]; lerp_mode: string }> = {};
    const leftArmRot: Record<string, { post: number[]; lerp_mode: string }> = {};
    const rightArmRot: Record<string, { post: number[]; lerp_mode: string }> = {};

    for (let i = 0; i <= sampleCount; i++) {
      const t = i / sampleCount;
      const key = (t * durationSec).toFixed(3);
      const pose = ability.evaluateCasterPose(phase, t);
      bodyRot[key] = {
        post: toBedrockRot([pose.torsoLean, 0, 0]),
        lerp_mode: 'catmullrom',
      };
      leftArmRot[key] = {
        post: toBedrockRot(pose.leftArm),
        lerp_mode: 'catmullrom',
      };
      rightArmRot[key] = {
        post: toBedrockRot(pose.rightArm),
        lerp_mode: 'catmullrom',
      };
    }

    return {
      loop: false,
      animation_length: round2(durationSec),
      bones: {
        body: { rotation: bodyRot },
        leftArm: { rotation: leftArmRot },
        rightArm: { rotation: rightArmRot },
      },
    };
  };

  for (const ab of ABILITIES) {
    const p = paramsMap[ab.id];
    const skillDur = Math.max(0.3, p.skill.activeDurationSec);
    const chargeDur = Math.max(0.6, p.ult.castTimeSec);
    const releaseDur = Math.max(0.4, p.ult.activeDurationSec);
    const swingDur = Math.max(0.3, p.weaponSwingDelaySec + 0.3);

    animations[`animation.elemental_player.${ab.id}_skill`] = sampleCasterTrack(
      ab,
      'skill',
      skillDur
    );
    animations[`animation.elemental_player.${ab.id}_ult_charge`] = sampleCasterTrack(
      ab,
      'ult_charge',
      chargeDur
    );
    animations[`animation.elemental_player.${ab.id}_ult_release`] = sampleCasterTrack(
      ab,
      'ult_release',
      releaseDur
    );

    // Unique player body & arm choreography matching this element's martial weapon style!
    const bodySwing: Record<string, { post: number[]; lerp_mode: string }> = {};
    const rightArmSwing: Record<string, { post: number[]; lerp_mode: string }> = {};
    const leftArmSwing: Record<string, { post: number[]; lerp_mode: string }> = {};

    const swingSamples = 12;
    for (let i = 0; i <= swingSamples; i++) {
      const t = i / swingSamples;
      const key = (t * swingDur).toFixed(3);
      const pose = ab.evaluateWeaponCasterPose(t);
      bodySwing[key] = { post: toBedrockRot(pose.body), lerp_mode: 'catmullrom' };
      rightArmSwing[key] = { post: toBedrockRot(pose.rightArm), lerp_mode: 'catmullrom' };
      leftArmSwing[key] = { post: toBedrockRot(pose.leftArm), lerp_mode: 'catmullrom' };
    }

    animations[`animation.elemental_player.${ab.id}_weapon_swing`] = {
      loop: false,
      animation_length: round2(swingDur),
      bones: {
        body: { rotation: bodySwing },
        leftArm: { rotation: leftArmSwing },
        rightArm: { rotation: rightArmSwing },
      },
    };
  }

  return JSON.stringify(
    {
      format_version: '1.8.0',
      animations,
    },
    null,
    2
  );
}

export function buildWeaponRenderControllerJson(ability: AbilityDefinition): string {
  return JSON.stringify(
    {
      format_version: '1.8.0',
      render_controllers: {
        [`controller.render.elemental_${ability.id}_weapon`]: {
          geometry: 'Geometry.default',
          materials: [{ '*': 'Material.default' }],
          textures: ['Texture.default'],
        },
      },
    },
    null,
    2
  );
}

/** Links the custom Bedrock weapon item to its 3D attachable model & vanilla-compatible grip pose */
export function buildWeaponAttachableJson(ability: AbilityDefinition): string {
  return JSON.stringify(
    {
      format_version: '1.10.0',
      'minecraft:attachable': {
        description: {
          identifier: ability.weapon.itemId,
          materials: {
            default: 'entity_emissive_alpha',
          },
          textures: {
            default: `textures/entity/elemental_${ability.id}`,
          },
          geometry: {
            default: `geometry.elemental_${ability.id}_weapon`,
          },
          animations: {
            third_person: `animation.${ability.id}_weapon.third_person`,
            first_person: `animation.${ability.id}_weapon.first_person`,
            swing_tp: `animation.${ability.id}_weapon.swing_tp`,
            swing_fp: `animation.${ability.id}_weapon.swing_fp`,
            controller: `controller.animation.elemental_${ability.id}_weapon`,
          },
          scripts: {
            // Read holder's attack_time across attachable scope to avoid unknown variable.attack_time errors
            initialize: ['v.ec_attack_time = 0.0;'],
            pre_animation: ['v.ec_attack_time = c.owning_entity->v.attack_time;'],
            // Drive idle grip + full 1P/3P weapon swing on both left-click (ec_attack_time) & right-click (is_using_item)
            animate: ['controller'],
          },
          render_controllers: [`controller.render.elemental_${ability.id}_weapon`],
        },
      },
    },
    null,
    2
  );
}

/**
 * Generates the heavily Japanese-commented Script API file (`scripts/main.js`)
 * where EVERY hitbox, cooldown, cast time, damage, and knockback directly reflects
 * the user's live configuration AND matches the 3D models 1-to-1!
 */
const EFFECT_LABEL_JA: Record<string, string> = {
  speed: '移動速度上昇',
  slowness: '鈍化',
  resistance: '耐性',
  jump_boost: '跳躍力上昇',
  weakness: '弱体化',
  poison: '毒',
  wither: '衰弱',
  blindness: '盲目',
  nausea: '吐き気',
  regeneration: '再生',
  mining_fatigue: '採掘速度低下',
  levitation: '浮遊',
  absorption: '衝撃吸収',
  fire_resistance: '火炎耐性',
};

function wrapLoreJa(text: string, maxChars = 22): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const lines: string[] = [];
  let remaining = clean;
  while (remaining.length > maxChars) {
    // Prefer breaking on Japanese punctuation when available
    let cut = maxChars;
    for (let i = maxChars; i >= Math.floor(maxChars * 0.6); i--) {
      const ch = remaining[i];
      if (ch === '、' || ch === '。' || ch === '！' || ch === '・' || ch === ' ') {
        cut = i + 1;
        break;
      }
    }
    lines.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) lines.push(remaining);
  return lines;
}

function buildItemLoreMap(paramsMap: AbilityParamsMap): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const ab of ABILITIES) {
    const p = paramsMap[ab.id];
    const effectName = ab.weapon.onHitEffectId
      ? EFFECT_LABEL_JA[ab.weapon.onHitEffectId] ?? ab.weapon.onHitEffectId
      : '';
    const effectTargetNote =
      ab.weapon.onHitEffectId === 'speed' ||
      ab.weapon.onHitEffectId === 'resistance' ||
      ab.weapon.onHitEffectId === 'jump_boost'
        ? '自分に'
        : '相手に';
    const effectLine =
      effectName && (ab.weapon.onHitDurationSec ?? 0) > 0
        ? `§e追加効果: §f${effectTargetNote}${effectName} (${ab.weapon.onHitDurationSec}秒)`
        : '';

    const weaponLines = [
      `§6【${ab.styleJa}・専用武器】 §f${ab.weapon.nameJa}`,
      `§f左クリック: §7通常攻撃 ＋ 追加効果`,
      `§f右クリック: §7固有モーションの振り攻撃`,
      `§c攻撃力: §f${Math.min(12, p.weaponDamage)}  §7|  §a間隔: §f${p.weaponSwingCooldownSec}秒`,
      ...(effectLine ? [effectLine] : []),
      ...wrapLoreJa(ab.weapon.summaryJa).map((l) => `§7${l}`),
      '§8※ドロップ不可（インベントリ固定）',
    ];
    map[ab.weapon.itemId] = weaponLines.slice(0, 18);

    const skillLines = [
      `§b【${ab.styleJa}・スキル】 §f${ab.skill.nameJa}`,
      `§e効果: §f${ab.skill.mechanicLabelJa}`,
      `§c威力: §f${p.skill.damage}  §7|  §aCT: §f${p.skill.cooldownSec}秒`,
      ...wrapLoreJa(ab.skill.mechanicDetailJa).map((l) => `§7${l}`),
      '§8※右クリックで発動 / ドロップ不可',
    ];
    map[ab.itemSkillId] = skillLines.slice(0, 18);

    const effectiveUltCastSec = (
      Math.max(12, Math.min(Math.round(p.ult.castTimeSec * 20 * 0.72), 26)) / 20
    )
      .toFixed(1)
      .replace(/\.0$/, '');
    const ultLines = [
      `§d【${ab.styleJa}・奥義】 §f${ab.ult.nameJa}`,
      `§e効果: §f${ab.ult.mechanicLabelJa}`,
      `§c威力: §f${p.ult.damage}  §7|  §aCT: §f${p.ult.cooldownSec}秒  §7|  §6待機: §f${effectiveUltCastSec}秒`,
      ...wrapLoreJa(ab.ult.mechanicDetailJa).map((l) => `§7${l}`),
      '§8※右クリックで発動 / ドロップ不可',
    ];
    map[ab.itemUltId] = ultLines.slice(0, 18);
  }
  map['elemental:gacha_scroll'] = [
    '§6§l【元素ガチャの巻物】',
    '§f右クリック: §eガチャ＆管理メニューを開く',
    '§a機能: §f1回/10連ガチャ・パッシブ装備/解除',
    '§b機能: §f解放属性の確認 ／ キル演出切替 ／ 言語切替',
    '§d天井: §f25回連続でSSR確定！ 被りはLv強化＆還元',
    '§7※コマンド: /function gacha_menu / profile',
  ];
  return map;
}

export function buildMainScriptJs(paramsMap: AbilityParamsMap): string {
  const itemLoreI18nJson = JSON.stringify(buildItemLoreMapByLang(paramsMap), null, 2);
  const roleEntries = ABILITIES.map((ab) => {
    const p = paramsMap[ab.id];
    const hpBoostAmp = Math.max(0, Math.round(p.bonusHpHearts / 2) - 1);
    return `  // 【${ab.styleJa}】コマンド: /tag @s add ${ab.roleTag}
  "${ab.roleTag}": {
    element: "${ab.id}",
    label: "${ab.styleJa}",
    nameJa: "${ab.nameJa}",
    bonusHpHearts: ${p.bonusHpHearts},          // 増加する最大ハート数（${p.bonusHpHearts * 2} HP分）
    healthBoostAmplifier: ${p.bonusHpHearts > 0 ? hpBoostAmp : -1}, // health_boostの強さ（-1なら無効）
    weaponId: "${ab.weapon.itemId}",            // 自動配布される専用3D武器ID
    weaponName: "${ab.weapon.nameJa}",
    weaponDamage: ${Math.min(12, p.weaponDamage)},            // 専用武器のダメージ（最大12）
    weaponSwingDelaySec: ${p.weaponSwingDelaySec},       // 振りかぶり待機時間（秒）
    weaponSwingCooldownSec: ${p.weaponSwingCooldownSec}, // 次の攻撃までの間隔（秒）
    weaponOnHitEffect: "${ab.weapon.onHitEffectId ?? ''}",
    weaponOnHitSec: ${ab.weapon.onHitDurationSec ?? 0},
    weaponOnHitAmp: ${ab.weapon.onHitAmplifier ?? 0},
    weaponOnHitKnockback: ${ab.weapon.onHitKnockback ?? 0},
    skillId: "${ab.itemSkillId}",               // 自動配布される通常スキル巻物ID
    skillName: "${ab.skill.nameJa}",
    skillIcon: "textures/items/elemental_${ab.id}_skill",
    ultId: "${ab.itemUltId}",                   // 自動配布されるウルト奥義巻物ID
    ultName: "${ab.ult.nameJa}"
  }`;
  }).join(',\n\n');

  const configEntries = ABILITIES.map((ab) => {
    const p = paramsMap[ab.id];
    const skillEvalCfg = {
      ...ab.skill,
      travelDistance: p.skill.travelDistance,
      hitbox: {
        ...ab.skill.hitbox,
        width: p.skill.hitboxWidth,
        height: p.skill.hitboxHeight,
        depth: p.skill.hitboxDepth,
      },
    };
    const ultEvalCfg = {
      ...ab.ult,
      travelDistance: p.ult.travelDistance,
      hitbox: {
        ...ab.ult.hitbox,
        width: p.ult.hitboxWidth,
        height: p.ult.hitboxHeight,
        depth: p.ult.hitboxDepth,
      },
    };
    const skillHitboxTrackJson = JSON.stringify(
      buildHitboxTrack(ab.evaluateSkillHitboxOffset, skillEvalCfg, 20)
    );
    const ultHitboxTrackJson = JSON.stringify(
      buildUltHitboxTrack(ab, p.ult, 20)
    );
    return `  // ------------------------------------------------------------------------
  // 【${ab.styleJa}】${ab.nameJa}（${ab.avatarMotifJa}）
  // ------------------------------------------------------------------------
  "${ab.itemSkillId}": {
    element: "${ab.id}",
    displayName: "${ab.skill.nameJa}",       // 画面に表示される技名
    isUlt: false,                            // 通常スキル
    entityId: "${ab.entitySkillId}",         // 召喚する3DモデルエンティティID
    mechanic: "${ab.skill.mechanicId}",      // この技固有のアクション種別
    mechanicLabel: "${ab.skill.mechanicLabelJa}",
    damage: ${p.skill.damage},               // 与えるダメージ（2 = ハート1個）
    cooldownSec: ${p.skill.cooldownSec},     // 再使用までの待ち時間（秒）
    castTimeSec: ${p.skill.castTimeSec},     // 発動前の待機・構え時間（秒）
    activeDurationSec: ${p.skill.activeDurationSec}, // 攻撃モデルの再生時間（秒）
    travelDistance: ${p.skill.travelDistance},       // 前方へ進む距離（ブロック）
    knockbackH: ${p.skill.knockbackHorizontal},      // 横方向の吹っ飛び強さ
    knockbackV: ${p.skill.knockbackVertical},        // 上方向の打ち上げ強さ
    effectId: "${ab.skill.effectId ?? ''}",          // 付与する状態異常（空なら無し）
    effectDurationSec: ${ab.skill.effectDurationSec ?? 0},
    effectAmplifier: ${ab.skill.effectAmplifier ?? 0},
    particleId: "${ab.skill.particleId}",            // 補助パーティクル（最小限のみ）
    particleCount: ${ab.skill.particleCount},        // 1回の発生個数
    // ▼ 発動した自分自身への反動（画面揺れ＆鈍足）
    selfShakeIntensity: ${p.skill.selfShakeIntensity},     // 画面揺れの強さ（0で無効）
    selfShakeDurationSec: ${p.skill.selfShakeDurationSec}, // 画面揺れの長さ（秒）
    selfSlowDurationSec: ${p.skill.selfSlowDurationSec},   // 自分に掛かる鈍足の秒数（0で無効）
    selfSlowAmplifier: ${p.skill.selfSlowAmplifier},       // 鈍足レベル（0=I, 1=II, 2=III...）
    followCasterDuringCharge: false,                       // 通常スキルはその場から発射
    chargeOffsetForward: 0,
    // ▼ 3Dモデルと1:1で一致する当たり判定サイズ（単位：ブロック）
    hitbox: {
      width: ${p.skill.hitboxWidth},
      height: ${p.skill.hitboxHeight},
      depth: ${p.skill.hitboxDepth},
      offsetForward: ${ab.skill.hitbox.offsetForward},
      centerY: ${ab.skill.hitbox.centerY}
    },
    hitboxTrack: ${skillHitboxTrackJson}
  },
  "${ab.itemUltId}": {
    element: "${ab.id}",
    displayName: "${ab.ult.nameJa}",         // ウルト名
    isUlt: true,                             // ウルト（待機モーションあり）
    entityId: "${ab.entityUltId}",           // 召喚するウルト3DモデルID
    mechanic: "${ab.ult.mechanicId}",        // この奥義固有のアクション種別
    mechanicLabel: "${ab.ult.mechanicLabelJa}",
    damage: ${p.ult.damage},                 // 与えるダメージ（大技）
    cooldownSec: ${p.ult.cooldownSec},       // クールタイム（秒）
    castTimeSec: ${p.ult.castTimeSec},       // 発動前の待機モーション時間（秒）★相手が見て避けられる時間
    activeDurationSec: ${p.ult.activeDurationSec}, // 攻撃の持続・アニメ時間（秒）
    travelDistance: ${p.ult.travelDistance},       // 前進距離（ブロック）
    knockbackH: ${p.ult.knockbackHorizontal},      // 横吹っ飛び
    knockbackV: ${p.ult.knockbackVertical},        // 打ち上げ
    effectId: "${ab.ult.effectId ?? ''}",
    effectDurationSec: ${ab.ult.effectDurationSec ?? 0},
    effectAmplifier: ${ab.ult.effectAmplifier ?? 0},
    particleId: "${ab.ult.particleId}",
    particleCount: ${ab.ult.particleCount},
    // ▼ ウルト発動時の自分自身への反動（画面揺れ＆重い鈍足）
    selfShakeIntensity: ${p.ult.selfShakeIntensity},
    selfShakeDurationSec: ${p.ult.selfShakeDurationSec},
    selfSlowDurationSec: ${p.ult.selfSlowDurationSec},
    selfSlowAmplifier: ${p.ult.selfSlowAmplifier},
    // ▼ 待機モーション中に術者へ追従するか（falseなら最初から前方に離れて出現！）
    followCasterDuringCharge: ${p.ultFollowCaster},
    chargeOffsetForward: ${p.ultFollowCaster ? 0 : p.ultChargeOffsetForward},
    // ▼ ウルトの3Dモデルと完全一致する当たり判定（ブロック）
    hitbox: {
      width: ${p.ult.hitboxWidth},
      height: ${p.ult.hitboxHeight},
      depth: ${p.ult.hitboxDepth},
      offsetForward: ${ab.ult.hitbox.offsetForward},
      centerY: ${ab.ult.hitbox.centerY}
    },
    hitboxTrack: ${ultHitboxTrackJson}
  }`;
  }).join(',\n\n');

  return `// ============================================================================
// Elemental Craft PvP - メインスクリプト (Minecraft Bedrock Script API)
// ============================================================================
// 【役職(tag)の使い方】
// チャット欄で以下のようにタグを付けると、専用武器・スキル・ウルトが自動配布され、
// 最大HPが増加し、画面下（アクションバー）にクールタイムが常時表示されます！
${ABILITIES.map((ab) => `//   /tag @s add ${ab.roleTag.padEnd(10)} → ${ab.styleJa}・${ab.nameJa}`).join('\n')}
//
// 【改造のヒント】
// 下の ROLE_CONFIG と ABILITY_CONFIG の数字を書き換えるだけで、
// 威力・画面揺れ・自分への鈍足・増加HP・クールタイムを自由に変更できます！
// ============================================================================

import { world, system, ItemStack, ItemLockMode, MolangVariableMap } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import * as gametest from "@minecraft/server-gametest";

// ▼ 役職(tag)ごとの自動配布・HP増加設定
const ROLE_CONFIG = {
${roleEntries}
};

// ▼ 全${ABILITIES.length}属性・合計${ABILITIES.length * 2}技の設定テーブル（ここを書き換えて改造してください）
const ABILITY_CONFIG = {
${configEntries}
};

// 全役職アイテムID集合（役職切り替え時の古いアイテム回収用）＆専用武器→役職マップ
const ROLE_TAG_LIST = Object.keys(ROLE_CONFIG);
const ROLE_TAG_SET = new Set(ROLE_TAG_LIST);
const ALL_ROLE_ITEM_IDS = new Set();
const WEAPON_ROLE_MAP = {};
for (const role of Object.values(ROLE_CONFIG)) {
  ALL_ROLE_ITEM_IDS.add(role.weaponId);
  ALL_ROLE_ITEM_IDS.add(role.skillId);
  ALL_ROLE_ITEM_IDS.add(role.ultId);
  WEAPON_ROLE_MAP[role.weaponId] = role;
}

// 全3D技モデル（VFXエンティティ）のtypeId集合（絶対に攻撃・浮遊・ノックバック対象にしないため！）
const ALL_VFX_ENTITY_IDS = new Set();
for (const cfg of Object.values(ABILITY_CONFIG)) {
  if (cfg.entityId) ALL_VFX_ENTITY_IDS.add(cfg.entityId);
}

// 現在再生中の3D技エンティティID集合（ワールド再開・チャンク再読込時の取り残し消去用）
const activeVfxIds = new Set();

// 練習用ダミー（全属性のgetEntitiesから自動ヒットするよう type_family: ["training_dummy", "mob"]）
const DUMMY_ENTITY_ID = "elemental:training_dummy";
const DUMMY_DPS_WINDOW_MS = 5000;
const DUMMY_RESET_IDLE_MS = 6000;
const dummyStatsMap = new Map();

// フィールド祝福のカカシ（1208 32 210 中心・半径100m・Y<=40の地表に常時20体前後を散らばらせて配置）
const SCARECROW_ENTITY_ID = "elemental:scarecrow";
const SCARECROW_CENTER = { x: 1208, y: 32, z: 210 };
const SCARECROW_RADIUS = 100;
const SCARECROW_MAX_Y = 40;
const SCARECROW_MIN_Y = -60;
const SCARECROW_TARGET_COUNT = 20;
const SCARECROW_SMALL_TARGET_COUNT = 15;
const SCARECROW_MIN_SPACING = 14;
const SCARECROW_SKILL_UNLOCK_CHANCE = 0.05;
const SCARECROW_TAG = "ec_field_scarecrow";
const scarecrowHitIds = new Set();

// 少人数時のステージ縮小・赤いガラス壁（対角線 1438 98 207 〜 1000 0 207）
const STAGE_WALL_MIN_X = 1000;
const STAGE_WALL_MAX_X = 1438;
const STAGE_WALL_MIN_Y = 0;
const STAGE_WALL_MAX_Y = 98;
const STAGE_WALL_Z = 207;
const STAGE_CLOSED_MIN_Z = -400;
const STAGE_WALL_SAFE_Z = 211; // 壁(z=207)より4マス内側（カカシ出現の下限Z）
const STAGE_WALL_INITIAL_MAX_PLAYERS = 25; // 初期判定: 25人未満なら常に設置
const STAGE_WALL_REMOVE_OVER_PLAYERS = 25; // 25人を超えたら除去（26人以上）
const STAGE_WALL_REACTIVATE_BELOW_PLAYERS = 20; // 再設置: 20人未満になったら設置
const STAGE_WALL_BLOCK = "red_stained_glass";
const STAGE_WALL_STRIPS = (() => {
  const strips = [];
  let x = STAGE_WALL_MIN_X;
  while (x <= STAGE_WALL_MAX_X) {
    // 16ブロックのチャンク境界に揃えることで、未ロードチャンクが隣にあってもロード済み部分だけ確実に設置/除去できる
    const chunkEnd = (Math.floor(x / 16) + 1) * 16 - 1;
    const endX = Math.min(STAGE_WALL_MAX_X, chunkEnd);
    strips.push({ minX: x, maxX: endX });
    x = endX + 1;
  }
  return strips;
})();
const STAGE_WALL_STRIP_COUNT = STAGE_WALL_STRIPS.length;
let stageWallActive = null; // null=未初期化, true=壁あり(縮小中), false=壁なし(全開放)
let stageWallCursor = 0;
const stageWallClearedStrips = new Set();
const stageWallTeleportCooldownMap = new Map();

// 突発ワールドイベント（約2分半ごと自動発生・/function event_start で即時発動可能）
const EVENT_FIRST_DELAY_MS = 60 * 1000;
const EVENT_INTERVAL_MS = 150 * 1000;
const GOLDEN_SCARECROW_TAG = "ec_golden_scarecrow";
const POWER_ORB_LABEL_TAG = "ec_power_orb_label";
const POWER_ORB_MAX_ACTIVE = 18;
const POWER_ORB_LIFETIME_MS = 25000;
const POWER_ORB_PICKUP_RADIUS = 2.4;
const WORLD_EVENT_LIST = [
  { id: "overdrive",        durationMs: 55000, title: "§b§l⚡ 雷光オーバードライブ！",     sub: "§f55秒間・全技CT半分＆移動速度UP！" },
  { id: "chaos_kb",         durationMs: 55000, title: "§d§l✦ 暴走ノックバック戦！",       sub: "§f55秒間・吹っ飛ばし2.5倍＆超跳躍！" },
  { id: "coin_fever",       durationMs: 60000, title: "§6§l★ 黄金フィーバー！",           sub: "§f60秒間・獲得コイン2倍＆強化オーブ降臨！" },
  { id: "koth",             durationMs: 60000, title: "§c§l◎ 拠点争奪戦（KOTH）！",       sub: "§f60秒間・光のリングを占領して報酬を奪え！" },
  { id: "golden_scarecrow", durationMs: 60000, title: "§e§l♛ 黄金の巨カカシ降臨！",       sub: "§f破壊で+600＆オーブ5個＆覚醒バフ＆解放抽選！" },
  { id: "meteor_shower",    durationMs: 55000, title: "§c§l☄ 流星シャワー！",             sub: "§f55秒間・赤い予兆の1.5秒後に隕石着弾！オーブ出現も！" },
  { id: "vampire_night",    durationMs: 55000, title: "§4§l☠ 吸血鬼ブラッドムーン！",     sub: "§f55秒間・命中でHP+1.5吸収＆撃破+100＆耐性！" },
  { id: "orb_rain",         durationMs: 50000, title: "§a§l✦ オーブ大暴落！",             sub: "§f50秒間・ステージに強化オーブが大量降臨！" },
  { id: "bounty_madness",   durationMs: 60000, title: "§6§l♛ 全員賞金首サバイバル！",     sub: "§f60秒間・与ダメ1.35倍＆撃破+200！首位討伐で+300！" },
  { id: "boss_raid",        durationMs: 120000, title: "§4§l☠ レイドボス降臨！",          sub: "§fPvPマップに巨神出現！トドメを刺した人に+1000＆オーブ6個＆解放抽選！" },
];
const RAID_BOSS_ENTITY_ID = "elemental:raid_boss";
const RAID_BOSS_TAG = "ec_raid_boss";
const raidBossDamageMap = new Map();
let activeRaidBossId = null;
let raidBossAttackTick = 0;

// 試合中レベルアップ（覚醒ゲージ：死亡・ロビー帰還でリセット）
const AWAKENING_LEVELS = [
  { lv: 1, xp: 0,   dmgMult: 1.00, ctMult: 1.00, absAmp: -1, label: "§7Lv.1" },
  { lv: 2, xp: 50,  dmgMult: 1.06, ctMult: 0.94, absAmp: 0,  label: "§aLv.2" },
  { lv: 3, xp: 130, dmgMult: 1.12, ctMult: 0.88, absAmp: 0,  label: "§bLv.3" },
  { lv: 4, xp: 240, dmgMult: 1.18, ctMult: 0.82, absAmp: 1,  label: "§dLv.4" },
  { lv: 5, xp: 390, dmgMult: 1.24, ctMult: 0.76, absAmp: 1,  label: "§6Lv.5" },
  { lv: 6, xp: 580, dmgMult: 1.32, ctMult: 0.70, absAmp: 2,  label: "§e§lLv.6 MAX" },
];
const awakeningXpMap = new Map();
const awakeningLevelMap = new Map();

const POWER_ORB_TYPES = [
  { id: "heal",       label: "§a§l[✦ 全回復]",     particle: "minecraft:villager_happy",       colorSound: 1.45 },
  { id: "ult_charge", label: "§b§l[◆ 奥義充填]",   particle: "minecraft:endrod",               colorSound: 1.75 },
  { id: "power",      label: "§c§l[▲ 覚醒バフ]",   particle: "minecraft:basic_flame_particle", colorSound: 1.25 },
  { id: "coins",      label: "§e§l[● 黄金袋+80]",  particle: "minecraft:totem_particle",       colorSound: 1.6  },
];
let activeWorldEvent = null; // { id, title, sub, endsAt, kothCenter, kothScores: Map, goldenIds: Set, eventKills: Map, eventLeaderId, eventTick }
let nextWorldEventAt = Date.now() + EVENT_FIRST_DELAY_MS;
let lastWorldEventId = "";
const activePowerOrbs = []; // { id, dim, loc, type, labelEnt, expiresAt, pulseTick }
const virtualDeathCooldownMap = new Map();

// 浮き文字キルランキング（非表示・無敵・当たり判定なし）
const RANKING_ENTITY_ID = "elemental:ranking_text";

// pvp / 1v1 / 2v2 / kit / language / cosmetic / kitinfo / back タグ付き防具立て用の大型人型3Dモデル＆頭上の大型3D発光浮き文字
const LABEL_PVP_ENTITY_ID = "elemental:label_pvp";
const LABEL_1V1_ENTITY_ID = "elemental:label_1v1";
const LABEL_2V2_ENTITY_ID = "elemental:label_2v2";
const LABEL_KIT_ENTITY_ID = "elemental:label_kit";
const LABEL_LANGUAGE_ENTITY_ID = "elemental:label_language";
const LABEL_COSMETIC_ENTITY_ID = "elemental:label_cosmetic";
const LABEL_KITINFO_ENTITY_ID = "elemental:label_kitinfo";
const LABEL_BACK_ENTITY_ID = "elemental:label_back";
const STATUE_PVP_ENTITY_ID = "elemental:statue_pvp";
const STATUE_1V1_ENTITY_ID = "elemental:statue_1v1";
const STATUE_2V2_ENTITY_ID = "elemental:statue_2v2";
const STATUE_KIT_ENTITY_ID = "elemental:statue_kit";
const STATUE_LANGUAGE_ENTITY_ID = "elemental:statue_language";
const STATUE_COSMETIC_ENTITY_ID = "elemental:statue_cosmetic";
const STATUE_KITINFO_ENTITY_ID = "elemental:statue_kitinfo";
const STATUE_BACK_ENTITY_ID = "elemental:statue_back";
const LABEL_OFFSET_Y = 3.95;
const LABEL_SECOND_OFFSET_Y = 6.25;
const MIN_NPC_SEPARATION = 4.6;
const statueToStandMap = new Map();
const kitStandCooldownMap = new Map();
const npcMenuCooldownMap = new Map();

// ロビー・PvP・1v1・ワープ座標と状態管理
const LOBBY_SPAWN_LOC = { x: 0, y: 70, z: 0 };
const PVP_ARENA_SPAWN_LOC = { x: 1210, y: 73, z: 210 };
const PVP_DROP_REMOVE_LOBBY_Y = 56;
const WARP_BOX_MIN_X = -134;
const WARP_BOX_MAX_X = 127;
const WARP_BOX_MIN_Y = 0;
const WARP_BOX_MAX_Y = 16;
const WARP_BOX_MIN_Z = -87;
const WARP_BOX_MAX_Z = 195;

// ロビーに戻るカウントダウン状態 ＆ 各種状態保護マップ
const lobbyReturnMap = new Map();
const lobbyReturnKillIds = new Set();
let lobbyReturnSeq = 0;
const noFallUntilMap = new Map();
const noFallImpactShieldUntilMap = new Map();
const noFallAirborneSet = new Set();
const wasPvpLobbySet = new Set();
const warpBoxCooldownMap = new Map();
const pressurePlateLaunchCooldownMap = new Map();
const LAUNCH_PLATE_BLOCK_IDS = new Set([
  "minecraft:light_weighted_pressure_plate", // 金（軽量用）感圧版
  "minecraft:heavy_weighted_pressure_plate", // 銀・鉄（重量用）感圧版
]);
const armorStandWarpCooldownMap = new Map();
const pendingResetOnSpawn = new Set();
const pendingPvpRespawnOnSpawn = new Set();
const pendingOneVOneRespawnOnSpawn = new Set();
const playerDeathEpochMap = new Map();

// 1v1 対戦フィールド・マッチング定数＆状態管理
const ONE_V_ONE_RESPAWN_LOC = { x: 0, y: 64, z: 41 };
const ONE_V_ONE_ARENA_BASE_X = -1000;
const ONE_V_ONE_ARENA_BASE_Y = 0;
const ONE_V_ONE_ARENA_BASE_Z = 0;
const ONE_V_ONE_ARENA_HALF = 20;      // 内側 41x41 (-20..+20)
const ONE_V_ONE_ARENA_HEIGHT = 20;    // 内側高さ 20 (y: 1..20, 天井バリア y: 21)
const ONE_V_ONE_ARENA_SPACING = 128;  // フィールド同士の間隔（重なり防止）
const ONE_V_ONE_WIN_BONUS_COINS = 250; // 1v1勝利ボーナス（通常キル100＋250=350）
const ONE_V_ONE_TEST_SOLO_NAME = "snowman3108";
const ONE_V_ONE_VICTORY_DELAY_TICKS = 70; // 勝利演出 約3.5秒
const oneVOneStandCooldownMap = new Map();
const oneVOneQueueAnnounceAtMap = new Map();
const lastKillerByVictimMap = new Map();
const oneVOneMatchesById = new Map();
const playerOneVOneMatchMap = new Map();
const usedOneVOneSlots = new Set();
let oneVOneMatchSeq = 0;

// 2v2 チーム戦フィールド・マッチング定数＆状態管理（1v1より大きめの 61x61 ステージ！）
const TWO_V_TWO_ARENA_BASE_X = 2200;
const TWO_V_TWO_ARENA_BASE_Y = 0;
const TWO_V_TWO_ARENA_BASE_Z = 0;
const TWO_V_TWO_ARENA_HALF = 30;      // 内側 61x61 (-30..+30) — 1v1(41x41)の2.2倍以上の広さ！
const TWO_V_TWO_ARENA_HEIGHT = 24;    // 内側高さ 24 (y: 1..24, 天井バリア y: 25)
const TWO_V_TWO_ARENA_SPACING = 160;
const TWO_V_TWO_WIN_BONUS_COINS = 250;
const TWO_V_TWO_VICTORY_DELAY_TICKS = 70;
const twoVTwoStandCooldownMap = new Map();
const twoVTwoQueueAnnounceAtMap = new Map();
const twoVTwoMatchesById = new Map();
const playerTwoVTwoMatchMap = new Map();
const pendingTwoVTwoSpectateOnSpawn = new Map();
const twoVTwoSpectatorRestoreModeMap = new Map();
const usedTwoVTwoSlots = new Set();
let twoVTwoMatchSeq = 0;

// =============================================================================
// SimulatedPlayer AIボット（Beta API / 本物の minecraft:player 判定）
// プレイヤー＋ボット合わせてワールドに常に20人維持し、PvPで人間同様に戦います！
// =============================================================================
const BOT_TAG = "ec_bot";
const TARGET_TOTAL_PLAYERS = 20;
const BOT_NAMES = [
  "Aoi", "Ren", "Sora", "Hina", "Kaito", "Yui", "Haru", "Mio", "Riku", "Mei",
  "Taku", "Nana", "Yuto", "Kana", "Shun", "Rina", "Daiki", "Airi", "Kenta", "Saki",
];
let botSystemEnabled = true;
let activeGameTestRef = null;
let botHostStarting = false;
let botHostRetryAt = 0;
let botNameSeq = 0;
const botStateMap = new Map();
const botRoleKeys = Object.keys(ROLE_CONFIG);

function isBotPlayer(player) {
  if (!player) return false;
  try {
    if (botStateMap.has(player.id)) return true;
    if (player.hasTag(BOT_TAG)) return true;
  } catch {}
  return false;
}

function getRealOnlinePlayers() {
  try {
    return world.getAllPlayers().filter((p) => p && p.isValid() && !isBotPlayer(p));
  } catch {
    return [];
  }
}

function getOnlineBots() {
  try {
    return world.getAllPlayers().filter((p) => p && p.isValid() && isBotPlayer(p));
  } catch {
    return [];
  }
}

function registerBotGameTestHost() {
  try {
    if (!gametest || typeof gametest.register !== "function") return;
    gametest
      .register("elemental", "bot_host", (test) => {
        activeGameTestRef = test;
        botHostStarting = false;
        // ホストテストを長時間維持（タイムアウト前に自動で再起動される）
        try {
          if (typeof test.runAfterDelay === "function") {
            test.runAfterDelay(20 * 60 * 50, () => {
              if (activeGameTestRef === test) activeGameTestRef = null;
            });
          }
        } catch {}
      })
      .maxTicks(20 * 60 * 60)
      .structureName("elemental:bot_anchor");
  } catch {}
}
registerBotGameTestHost();

function ensureBotGameTestHost() {
  if (activeGameTestRef) return true;
  const now = Date.now();
  if (botHostStarting && now < botHostRetryAt) return false;
  botHostStarting = true;
  botHostRetryAt = now + 4000;
  try {
    const ov = world.getDimension("minecraft:overworld");
    ov.runCommandAsync("execute positioned 0 120 0 run gametest run elemental:bot_host").catch(() => {
      botHostStarting = false;
    });
  } catch {
    botHostStarting = false;
  }
  return false;
}

function pickRandomBotRoleTag() {
  if (botRoleKeys.length === 0) return "fire";
  return botRoleKeys[Math.floor(Math.random() * botRoleKeys.length)];
}

function assignBotRoleAndEquip(bot, forcedRole = null) {
  if (!bot || !bot.isValid()) return null;
  const roleTag = forcedRole && ROLE_CONFIG[forcedRole] ? forcedRole : pickRandomBotRoleTag();
  const role = ROLE_CONFIG[roleTag];
  if (!role) return null;
  try {
    for (const k of botRoleKeys) {
      if (k !== roleTag && bot.hasTag(k)) bot.removeTag(k);
    }
    if (!bot.hasTag(roleTag)) bot.addTag(roleTag);
    if (!bot.hasTag(BOT_TAG)) bot.addTag(BOT_TAG);
    if (!bot.hasTag("pvp")) bot.addTag("pvp");
    if (bot.hasTag("lobby")) bot.removeTag("lobby");
    if (bot.hasTag("1v1")) bot.removeTag("1v1");
  } catch {}
  activeRoleMap.set(bot.id, roleTag);
  try {
    stripOtherRoleItems(bot, new Set([role.weaponId, role.skillId, role.ultId]));
  } catch {}
  ensurePlayerItem(bot, role.weaponId);
  ensurePlayerItem(bot, role.skillId);
  ensurePlayerItem(bot, role.ultId);
  if (typeof role.healthBoostAmplifier === "number" && role.healthBoostAmplifier >= 0) {
    try {
      bot.addEffect("health_boost", 20 * 600, { amplifier: role.healthBoostAmplifier, showParticles: false });
    } catch {}
  }
  ensureInfiniteWeakness(bot);
  ensureInfiniteSaturation(bot);
  fullHealPlayer(bot);
  applyPlayerNameTag(bot, getScore(bot, "ec_kills"));
  return roleTag;
}

function pickUnusedBotName() {
  const used = new Set();
  for (const p of world.getAllPlayers()) {
    if (p && p.isValid()) used.add(p.name);
  }
  for (const n of BOT_NAMES) {
    if (!used.has(n)) return n;
  }
  return "Bot" + (++botNameSeq);
}

function spawnOneBotInPvp() {
  if (!activeGameTestRef || typeof activeGameTestRef.spawnSimulatedPlayer !== "function") {
    ensureBotGameTestHost();
    return null;
  }
  let dim;
  try {
    dim = world.getDimension("minecraft:overworld");
  } catch {
    return null;
  }
  const name = pickUnusedBotName();
  let bot = null;
  try {
    bot = activeGameTestRef.spawnSimulatedPlayer({ x: 0, y: 0, z: 0 }, name);
  } catch {
    activeGameTestRef = null;
    ensureBotGameTestHost();
    return null;
  }
  if (!bot || !bot.isValid()) return null;
  const spot = pickRandomStageSpot(dim);
  try {
    bot.teleport({ x: spot.x, y: spot.y + 0.5, z: spot.z }, { dimension: dim });
  } catch {}
  const roleTag = assignBotRoleAndEquip(bot);
  try {
    bot.addEffect("resistance", 20 * 4, { amplifier: 4, showParticles: false });
  } catch {}
  noFallUntilMap.set(bot.id, Date.now() + 4500);
  botStateMap.set(bot.id, {
    name,
    roleTag,
    strafeDir: Math.random() < 0.5 ? -1 : 1,
    nextStrafeAt: Date.now() + 1200,
    nextAttackAt: Date.now() + 600,
    nextSkillAt: Date.now() + 1800 + Math.random() * 1400,
    nextUltAt: Date.now() + 6000 + Math.random() * 4000,
    nextJumpAt: Date.now() + 900,
    healMode: false,
    roamTarget: null,
    roamUntil: 0,
    lastLoc: null,
    stuckTicks: 0,
  });
  return bot;
}

function removeOneBot(bot) {
  if (!bot) return;
  const pid = bot.id;
  botStateMap.delete(pid);
  clearPlayerCombatStateMaps(pid);
  if (activeGameTestRef && typeof activeGameTestRef.removeSimulatedPlayer === "function") {
    try {
      activeGameTestRef.removeSimulatedPlayer(bot);
      return;
    } catch {}
  }
  try {
    if (typeof bot.disconnect === "function") bot.disconnect();
  } catch {}
}

function clearAllBots() {
  const bots = getOnlineBots();
  for (const b of bots) {
    removeOneBot(b);
  }
  botStateMap.clear();
}

function reconcileBotPopulation(maxSpawns = 1) {
  if (!botSystemEnabled) {
    if (getOnlineBots().length > 0) clearAllBots();
    return;
  }
  const realPlayers = getRealOnlinePlayers();
  const bots = getOnlineBots();
  if (realPlayers.length === 0) {
    if (bots.length > 0) clearAllBots();
    return;
  }
  const desiredBots = Math.max(0, TARGET_TOTAL_PLAYERS - realPlayers.length);
  if (bots.length < desiredBots) {
    const need = Math.min(maxSpawns, desiredBots - bots.length);
    if (!activeGameTestRef) {
      ensureBotGameTestHost();
      return;
    }
    for (let i = 0; i < need; i++) {
      spawnOneBotInPvp();
    }
  } else if (bots.length > desiredBots) {
    let excess = bots.length - desiredBots;
    for (let i = bots.length - 1; i >= 0 && excess > 0; i--) {
      const b = bots[i];
      if (playerOneVOneMatchMap.has(b.id) || playerTwoVTwoMatchMap.has(b.id)) continue;
      removeOneBot(b);
      excess--;
    }
    for (let i = bots.length - 1; i >= 0 && excess > 0; i--) {
      removeOneBot(bots[i]);
      excess--;
    }
  }
}

function respawnBotIntoPvp(bot) {
  if (!bot || !bot.isValid()) return;
  const pid = bot.id;
  clearPlayerCombatStateMaps(pid);
  resetAwakeningXpBar(bot);
  resetPlayerCooldowns(pid);
  let dim;
  try { dim = world.getDimension("minecraft:overworld"); } catch { return; }
  const spot = pickRandomStageSpot(dim);
  const roleTag = assignBotRoleAndEquip(bot);
  try {
    bot.extinguishFire(false);
    if (typeof bot.clearVelocity === "function") bot.clearVelocity();
    bot.addEffect("resistance", 20 * 4, { amplifier: 4, showParticles: false });
    bot.teleport({ x: spot.x, y: spot.y + 0.5, z: spot.z }, { dimension: dim });
  } catch {}
  noFallUntilMap.set(pid, Date.now() + 4500);
  const st = botStateMap.get(pid);
  if (st) {
    st.roleTag = roleTag;
    st.healMode = false;
    st.nextAttackAt = Date.now() + 650;
    st.nextSkillAt = Date.now() + 1800 + Math.random() * 1400;
    st.nextUltAt = Date.now() + 6000 + Math.random() * 4000;
    st.roamTarget = null;
    st.roamUntil = 0;
    st.stuckTicks = 0;
  } else {
    botStateMap.set(pid, {
      name: bot.name,
      roleTag,
      strafeDir: Math.random() < 0.5 ? -1 : 1,
      nextStrafeAt: Date.now() + 1200,
      nextAttackAt: Date.now() + 650,
      nextSkillAt: Date.now() + 1800 + Math.random() * 1400,
      nextUltAt: Date.now() + 6000 + Math.random() * 4000,
      nextJumpAt: Date.now() + 900,
      healMode: false,
      roamTarget: null,
      roamUntil: 0,
      lastLoc: null,
      stuckTicks: 0,
    });
  }
}

function tickBotsAI() {
  if (!botSystemEnabled) return;
  const bots = getOnlineBots();
  if (bots.length === 0) return;
  const now = Date.now();
  const allPlayers = (() => {
    try { return world.getAllPlayers().filter((p) => p && p.isValid()); } catch { return []; }
  })();
  let dim;
  try { dim = world.getDimension("minecraft:overworld"); } catch { return; }

  for (const bot of bots) {
    if (!bot || !bot.isValid()) continue;
    const pid = bot.id;
    let st = botStateMap.get(pid);
    if (!st) {
      const rTag = assignBotRoleAndEquip(bot);
      st = {
        name: bot.name,
        roleTag: rTag,
        strafeDir: Math.random() < 0.5 ? -1 : 1,
        nextStrafeAt: now + 1200,
        nextAttackAt: now + 500,
        nextSkillAt: now + 1600,
        nextUltAt: now + 6000,
        nextJumpAt: now + 800,
        healMode: false,
        roamTarget: null,
        roamUntil: 0,
        lastLoc: null,
        stuckTicks: 0,
      };
      botStateMap.set(pid, st);
    }
    if (!isEntityAlive(bot)) {
      try { if (typeof bot.respawn === "function") bot.respawn(); } catch {}
      continue;
    }
    if (isPlayerSpectatingTwoVTwo(pid)) continue;
    if (isPlayerFrozenInOneVOneCountdown(pid) || isPlayerFrozenInTwoVTwoCountdown(pid)) {
      try { if (typeof bot.stopMoving === "function") bot.stopMoving(); } catch {}
      continue;
    }
    let inLobby = false;
    try { inLobby = bot.hasTag("lobby"); } catch {}
    if (inLobby) {
      respawnBotIntoPvp(bot);
      continue;
    }

    const roleTag = st.roleTag || activeRoleMap.get(pid) || pickRandomBotRoleTag();
    const role = ROLE_CONFIG[roleTag];
    if (!role) continue;

    // 体力割合チェック（低HPなら少し下がってスニーク回復！）
    let hpRatio = 1.0;
    try {
      const hp = bot.getComponent("minecraft:health");
      if (hp && hp.effectiveMax > 0) {
        hpRatio = hp.currentValue / hp.effectiveMax;
      }
    } catch {}
    if (!st.healMode && hpRatio < 0.34) st.healMode = true;
    else if (st.healMode && hpRatio >= 0.72) st.healMode = false;

    // 最寄りの有効な敵プレイヤー（＋レイドボス）を探索
    let bestTarget = null;
    let bestDist = 9999;
    const bLoc = bot.location;
    for (const other of allPlayers) {
      if (!other || !other.isValid() || other.id === pid || !isEntityAlive(other)) continue;
      if (other.dimension && bot.dimension && other.dimension.id !== bot.dimension.id) continue;
      let oLobby = false;
      try { oLobby = other.hasTag("lobby"); } catch {}
      if (oLobby || isPlayerProtectedInOneVOnePhase(other.id) || isPlayerProtectedInTwoVTwoPhase(other.id)) continue;
      if (arePlayersSameTwoVTwoTeam(pid, other.id) || isPlayerSpectatingTwoVTwo(other.id)) continue;
      const d = Math.hypot(other.location.x - bLoc.x, other.location.z - bLoc.z);
      if (d < bestDist) {
        bestDist = d;
        bestTarget = other;
      }
    }
    if (activeRaidBossId) {
      try {
        const boss = dim.getEntities({ type: RAID_BOSS_ENTITY_ID }).find((e) => e && e.isValid() && e.id === activeRaidBossId);
        if (boss) {
          const bd = Math.hypot(boss.location.x - bLoc.x, boss.location.z - bLoc.z);
          if (bd <= 22 && bd < bestDist) {
            bestDist = bd;
            bestTarget = boss;
          }
        }
      } catch {}
    }

    // スタック検知
    if (st.lastLoc) {
      const moved = Math.hypot(bLoc.x - st.lastLoc.x, bLoc.z - st.lastLoc.z);
      if (moved < 0.22 && !st.healMode) st.stuckTicks++;
      else st.stuckTicks = 0;
    }
    st.lastLoc = { x: bLoc.x, y: bLoc.y, z: bLoc.z };

    if (!bestTarget || bestDist > 55) {
      // 近くに敵がいなければPvPステージ内を巡回
      try { bot.isSneaking = false; } catch {}
      if (!st.roamTarget || now > st.roamUntil || Math.hypot(st.roamTarget.x - bLoc.x, st.roamTarget.z - bLoc.z) < 3.0) {
        st.roamTarget = pickRandomStageSpot(dim);
        st.roamUntil = now + 5000 + Math.random() * 3000;
      }
      try {
        if (typeof bot.lookAtLocation === "function") bot.lookAtLocation(st.roamTarget);
        if (typeof bot.moveRelative === "function") bot.moveRelative(0, 1, 0.95);
        if (st.stuckTicks >= 6 && typeof bot.jump === "function") {
          bot.jump();
          st.roamTarget = pickRandomStageSpot(dim);
          st.stuckTicks = 0;
        }
      } catch {}
      continue;
    }

    // ターゲットへ視線を合わせる
    try {
      if (typeof bot.lookAtEntity === "function") bot.lookAtEntity(bestTarget);
    } catch {}

    // 低HP回復モード：少し離れてスニーク回復
    if (st.healMode && bestDist > 4.5) {
      try {
        if (typeof bot.stopMoving === "function") bot.stopMoving();
        bot.isSneaking = true;
      } catch {}
      continue;
    }
    try { bot.isSneaking = false; } catch {}

    if (now >= st.nextStrafeAt) {
      st.strafeDir = Math.random() < 0.5 ? -1 : 1;
      st.nextStrafeAt = now + 900 + Math.random() * 900;
    }

    // 移動（近づく・ストレイフ・回避ジャンプ）
    try {
      if (typeof bot.moveRelative === "function") {
        if (st.healMode) {
          bot.moveRelative(st.strafeDir, -0.85, 0.95);
        } else if (bestDist > 3.6) {
          bot.moveRelative(st.strafeDir * 0.25, 1.0, 1.0);
        } else if (bestDist < 1.8) {
          bot.moveRelative(st.strafeDir, -0.45, 0.9);
        } else {
          bot.moveRelative(st.strafeDir, 0.35, 0.92);
        }
      }
      if ((st.stuckTicks >= 5 || now >= st.nextJumpAt) && typeof bot.jump === "function") {
        if (st.stuckTicks >= 5 || (bestDist <= 5.5 && Math.random() < 0.35) || (bestDist > 6 && Math.random() < 0.16)) {
          bot.jump();
        }
        st.nextJumpAt = now + 700 + Math.random() * 900;
        if (st.stuckTicks >= 5) {
          st.strafeDir = -st.strafeDir;
          st.stuckTicks = 0;
        }
      }
    } catch {}

    // 攻撃：武器スイング＋近接攻撃
    if (bestDist <= 4.3 && now >= st.nextAttackAt && !castingPlayers.has(pid)) {
      st.nextAttackAt = now + 480 + Math.random() * 260;
      try {
        performWeaponSwingAttack(bot, role, bestTarget);
        if (typeof bot.attackEntity === "function") {
          bot.attackEntity(bestTarget);
        }
      } catch {}
    }

    // スキル発動
    if (bestDist <= 13.5 && now >= st.nextSkillAt && !castingPlayers.has(pid)) {
      const skillReadyAt = cooldownMap.get(pid + ":" + role.skillId) ?? 0;
      if (now >= skillReadyAt) {
        st.nextSkillAt = now + 1200 + Math.random() * 900;
        try {
          castAbilityByItem(bot, role.skillId);
        } catch {}
      }
    }

    // ウルト（奥義）発動
    if (bestDist <= 17.0 && !st.healMode && now >= st.nextUltAt && !castingPlayers.has(pid)) {
      const ultReadyAt = cooldownMap.get(pid + ":" + role.ultId) ?? 0;
      if (now >= ultReadyAt) {
        st.nextUltAt = now + 3500 + Math.random() * 2500;
        try {
          castAbilityByItem(bot, role.ultId);
        } catch {}
      }
    }
  }
}

// 1v1 ランダムステージテーマ（4種類・見た目が変わっても競技性は同一）
const ONE_V_ONE_THEMES = [
  {
    name: "§c炎の神殿",
    outer: "polished_blackstone",
    inner: "crimson_planks",
    border: "red_nether_brick",
    line: "gold_block",
    light: "shroomlight",
    pillar: "chiseled_polished_blackstone",
    particle: "minecraft:basic_flame_particle",
  },
  {
    name: "§b蒼氷の闘技場",
    outer: "dark_prismarine",
    inner: "prismarine",
    border: "prismarine_bricks",
    line: "quartz_block",
    light: "sea_lantern",
    pillar: "dark_prismarine",
    particle: "minecraft:snowflake_particle",
  },
  {
    name: "§e天空の聖域",
    outer: "quartz_block",
    inner: "polished_diorite",
    border: "gold_block",
    line: "chiseled_quartz_block",
    light: "glowstone",
    pillar: "quartz_pillar",
    particle: "minecraft:totem_particle",
  },
  {
    name: "§a翡翠の遺跡",
    outer: "polished_deepslate",
    inner: "moss_block",
    border: "deepslate_bricks",
    line: "emerald_block",
    light: "sea_lantern",
    pillar: "chiseled_deepslate",
    particle: "minecraft:villager_happy",
  },
];

// 各役職アイテム（武器・スキル・奥義）に自動付与する多言語Lore
const ITEM_LORE_MAP_I18N = ${itemLoreI18nJson};
const ITEM_LORE_MAP = ITEM_LORE_MAP_I18N.ja;

// プレイヤーごとのクールタイム記録 { "playerId:itemId": 解禁時刻(ms) }
const cooldownMap = new Map();

// 専用武器の命中追加効果間隔記録 { playerId: 次に効果が入る時刻(ms) }
const weaponOnHitCooldownMap = new Map();

// 専用武器の右クリック攻撃クールタイム記録 { playerId: 次に振れる時刻(ms) }
const weaponSwingCooldownMap = new Map();

// 現在チャージ中（ウルト待機モーション中）のプレイヤーID集合
const castingPlayers = new Set();

// 現在武器を振り抜いている最中のプレイヤーID集合
const swingingPlayers = new Set();

// 前回確認した役職タグ記録 { playerId: roleTag }（役職変更時のみHP全回復＆装備入れ替え）
const activeRoleMap = new Map();

// 現在ウルト演出で3人称カメラへ切り替え中のプレイヤーID集合（必ず元へ戻すため管理）
const cameraOverridePlayers = new Set();

// スニーク長押し回復の継続ステップ数 { playerId: steps(0.25秒単位) }
const sneakHoldStepsMap = new Map();

// スニーク回復の開始待ち（0.25秒 × 10 = 2.5秒）
const SNEAK_HEAL_DELAY_STEPS = 10;

// スニーク・パリィ回避（ジャストガード）管理
const prevSneakingMap = new Map();
const parryWindowUntilMap = new Map();
const parryCooldownMap = new Map();
const parryImmuneUntilMap = new Map();
const PARRY_WINDOW_MS = 200;    // スニーク開始から0.2秒間がパリィ判定
const PARRY_COOLDOWN_MS = 8000; // 連打防止クールタイム8秒（成功時は4秒に短縮）

// 属性相性（元素反応）管理
const primedElementMap = new Map();    // { targetId: { family, element, until, by } }
const reactionCooldownMap = new Map(); // { targetId: nextAllowedAtMs }
const ELEMENT_PRIME_MS = 6000;
const REACTION_COOLDOWN_MS = 1400;

const ELEMENT_FAMILY_MAP = {
  fire: "burn", magma: "burn", combustion: "burn", smoke: "burn",
  water: "wet", mist: "wet", blood: "wet",
  comet: "frost", ice: "frost",
  lightning: "shock",
  air: "wind", sonic: "wind",
  earth: "geo", metal: "geo", sand: "geo", gravity: "geo", crystal: "geo",
  plant: "nature", poison: "nature",
  mirror: "mystic", avatar: "mystic", spirit: "mystic", cosmic: "mystic", void: "mystic",
};

// 直近のPvP攻撃者記録（燃焼・毒・落下死などのキル判定用）{ victimId: { attackerId, at } }
const lastAttackerMap = new Map();

// キルされた時にリスポーン直後も相手の残り体力（回復前）を見せるための保留通知 { victimId: { text, at } }
const pendingKillerHpNoticeMap = new Map();

// アクションバーの重要通知を一定時間上書きしないための期限マップ { playerId: { text, until } }
const actionBarHoldMap = new Map();

// 死亡後リスポーン時にも確実に全役職タグ＆装備を解除するためのプレイヤーID集合
const pendingClearRoleOnSpawn = new Set();

// コンボ記録 { playerId: { count, lastAt } }（3.5秒以内の連続命中でカウント＆音程上昇）
const comboMap = new Map();
const COMBO_WINDOW_MS = 3500;

// 連続キル記録 { playerId: streak }（死亡でリセット）
const killStreakMap = new Map();

// 現在クールタイム進行中のキー集合（解禁された瞬間を検知して通知音を鳴らす）
const cooldownActiveKeys = new Set();
const activeEmberMines = [];
const mirrorTransferMap = new Map();
const MIST_REWIND_MS = 3000;
const MIST_HISTORY_MAX_MS = 4500;
const mistHistoryMap = new Map();

// オーラ演出用の軽量カウンタ
let globalAuraStep = 0;

// ホスト負荷軽減キャッシュ（スコアボードオブジェクト・カスタム称号・毎ティックのタグ一覧）
const objectiveCache = new Map();
let scoreboardsInitialized = false;
const customPrefixCache = new Map();
const playerLangCache = new Map();

function getPlayerTagSet(player) {
  try {
    if (typeof player.getTags === "function") {
      return new Set(player.getTags());
    }
  } catch {
    // 非対応環境ではnullを返しhasTagへフォールバック
  }
  return null;
}

function playerHasTagFast(player, tag, tagSet = null) {
  if (tagSet) return tagSet.has(tag);
  try {
    return player.hasTag(tag);
  } catch {
    return false;
  }
}

// 直近で誰かにダメージを与えた時刻（負けても参加ボーナスを渡すため）
const lastDealtDamageAtMap = new Map();

// ============================================================================
// ★ コイン経済・ガチャ（属性解放＆軽量パッシブ）・キル数ランク演出
// ============================================================================
const GACHA_SCROLL_ID = "elemental:gacha_scroll";
const GACHA_COST_SINGLE = 300;
const GACHA_COST_TEN = 2900;
const GACHA_PITY_MAX = 25;

const BASE_ELEMENT_SET = new Set(["fire", "water", "earth", "air", "lightning"]);
const SR_UNLOCKABLE_ELEMENTS = ["magma", "metal", "blood", "sand", "plant"];
const SSR_UNLOCKABLE_ELEMENTS = ["mist", "mirror", "sonic", "comet", "smoke"];
const SCARECROW_UNLOCKABLE_ELEMENTS = ["ice", "gravity", "void", "poison", "crystal"];
const KILL_UNLOCK_REQUIREMENTS = {
  combustion: 50,
  avatar: 100,
  spirit: 500,
  cosmic: 1000,
};
const KILL_UNLOCKABLE_ELEMENTS = Object.keys(KILL_UNLOCK_REQUIREMENTS);
const UNLOCKABLE_ELEMENTS = [
  ...SR_UNLOCKABLE_ELEMENTS,
  ...SSR_UNLOCKABLE_ELEMENTS,
  ...SCARECROW_UNLOCKABLE_ELEMENTS,
  ...KILL_UNLOCKABLE_ELEMENTS,
];

// 全24属性のランク表（UR / SSR / SR / R）
const ELEMENT_RANK_MAP = {
  fire: "R", water: "R", earth: "R", air: "R", lightning: "R",
  magma: "SR", metal: "SR", blood: "SR", sand: "SR", plant: "SR", poison: "SR",
  mist: "SSR", mirror: "SSR", sonic: "SSR", comet: "SSR", smoke: "SSR",
  combustion: "SSR", avatar: "SSR", ice: "SSR", gravity: "SSR", crystal: "SSR",
  spirit: "UR", cosmic: "UR", void: "UR",
};

function getElementRankInfo(roleTag) {
  const rank = ELEMENT_RANK_MAP[roleTag] || "SR";
  const color = rank === "UR" ? "§d" : rank === "SSR" ? "§6" : rank === "SR" ? "§b" : "§a";
  return { rank, color, badge: "[" + rank + "]" };
}

const SCORE_OBJECTIVES = [
  ["ec_coins", "ECコイン"],
  ["ec_kills", "EC累計キル"],
  ["ec_pity", "ECガチャ天井"],
  ["ec_pulls", "ECガチャ回数"],
  ["ec_1v1_wins", "EC1v1勝利"],
  ["ec_1v1_streak", "EC1v1連勝"],
  ["ec_2v2_wins", "EC2v2勝利"],
];

const MAX_PASSIVE_LEVEL = 4;

// ガチャ排出パッシブ一覧（最大Lv4 / 1つ装備可能）
const PASSIVE_LIST = [
  { id: "swift_start",   name: "疾風の初手",   rarity: "R",   desc: "スキル発動時に短時間スピードI" },
  { id: "iron_heart",    name: "鉄壁の構え",   rarity: "R",   desc: "スニーク回復の開始が少し早い" },
  { id: "combo_edge",    name: "連撃の勘",     rarity: "R",   desc: "5コンボ時のRUSH加速を延長" },
  { id: "vampiric_edge", name: "勝者の余韻",   rarity: "SR",  desc: "キル時に吸収ハート＆再生付与" },
  { id: "bounty_hunter", name: "賞金稼ぎ",     rarity: "SR",  desc: "獲得コイン量アップ(+15〜60％)" },
  { id: "ult_charger",   name: "奥義の閃き",   rarity: "SSR", desc: "5コンボごとに奥義CTを短縮" },
  { id: "crit_master",   name: "会心の極意",   rarity: "SSR", desc: "会心ヒット(CRIT)の威力アップ" },
  { id: "quick_step",    name: "瞬足の呼吸",   rarity: "SSR", desc: "キル直後にスピードIIを付与" },
];
const PASSIVE_BY_ID = {};
for (const pv of PASSIVE_LIST) {
  PASSIVE_BY_ID[pv.id] = pv;
}

// 累計キル数で解放されるランク＆初期見た目・演出
const RANK_TIERS = [
  { id: "apprentice",        minKills: 0,   label: "見習い",     tag: "§7[見習い]",     killFx: "heart",      killName: "ハート",           killParticle: "minecraft:heart_particle",       auraFx: "none",  auraParticle: null },
  { id: "challenger",        minKills: 3,   label: "挑戦者",     tag: "§a[挑戦者]",     killFx: "flame",      killName: "炎花",             killParticle: "minecraft:basic_flame_particle", auraFx: "none",  auraParticle: null },
  { id: "adept",             minKills: 8,   label: "熟練者",     tag: "§b[熟練者]",     killFx: "spark",      killName: "蒼雷スパーク",     killParticle: "minecraft:critical_hit_emitter", auraFx: "water", auraParticle: "minecraft:water_splash_particle" },
  { id: "elite",             minKills: 15,  label: "精鋭",       tag: "§d[精鋭]",       killFx: "happy",      killName: "翠閃",             killParticle: "minecraft:villager_happy",       auraFx: "flame", auraParticle: "minecraft:basic_flame_particle" },
  { id: "master",            minKills: 25,  label: "達人",       tag: "§6[達人]",       killFx: "totem",      killName: "黄金トーテム",     killParticle: "minecraft:totem_particle",       auraFx: "endrod",auraParticle: "minecraft:endrod" },
  { id: "overlord",          minKills: 40,  label: "覇王",       tag: "§c§l[覇王]",     killFx: "overlord",   killName: "覇王の光嵐",       killParticle: "minecraft:totem_particle",       auraFx: "flame", auraParticle: "minecraft:basic_flame_particle" },
  { id: "combustion_master", minKills: 50,  label: "爆炎の覇者", tag: "§4§l[爆炎の覇者]", killFx: "combustion", killName: "第三の眼・爆閃", killParticle: "minecraft:basic_flame_particle", auraFx: "flame", auraParticle: "minecraft:basic_flame_particle" },
  { id: "avatar_master",     minKills: 100,  label: "輪廻の極み", tag: "§b§l[輪廻の極み]", killFx: "endrod",     killName: "四元素・神光",     killParticle: "minecraft:endrod",               auraFx: "endrod",auraParticle: "minecraft:endrod" },
  { id: "spirit_master",     minKills: 500,  label: "霊界の導手", tag: "§d§l[霊界の導手]", killFx: "spirit",     killName: "調和の霊光",       killParticle: "minecraft:note_particle",          auraFx: "endrod",auraParticle: "minecraft:note_particle" },
  { id: "cosmic_master",     minKills: 1000, label: "星神の化身", tag: "§6§l[星神の化身]", killFx: "cosmic",     killName: "七輪の超新星",     killParticle: "minecraft:totem_particle",       auraFx: "endrod",auraParticle: "minecraft:endrod" },
];

// 自由に選べるキル演出一覧（OFF・ランク自動含む）
const KILL_EFFECT_PRESETS = [
  { id: "none",       name: "なし（OFF）",         particle: null,                                  ringParticle: null, count: 0 },
  { id: "auto",       name: "ランク自動連動",      particle: null,                                  ringParticle: null, count: 0 },
  { id: "heart",      name: "ハート",              particle: "minecraft:heart_particle",            ringParticle: null, count: 8 },
  { id: "flame",      name: "炎花",                particle: "minecraft:basic_flame_particle",      ringParticle: null, count: 8 },
  { id: "spark",      name: "蒼雷スパーク",        particle: "minecraft:critical_hit_emitter",      ringParticle: null, count: 8 },
  { id: "happy",      name: "翠閃",                particle: "minecraft:villager_happy",            ringParticle: null, count: 8 },
  { id: "totem",      name: "黄金トーテム",        particle: "minecraft:totem_particle",            ringParticle: null, count: 8 },
  { id: "overlord",   name: "覇王の光嵐",          particle: "minecraft:totem_particle",            ringParticle: "minecraft:basic_flame_particle", count: 10 },
  { id: "combustion", name: "第三の眼・爆閃",      particle: "minecraft:basic_flame_particle",      ringParticle: "minecraft:lava_particle", count: 10 },
  { id: "endrod",     name: "四元素・神光",        particle: "minecraft:endrod",                    ringParticle: "minecraft:endrod", count: 10 },
  { id: "spirit",     name: "調和の霊光",          particle: "minecraft:note_particle",             ringParticle: "minecraft:endrod", count: 10 },
  { id: "cosmic",     name: "七輪の超新星",        particle: "minecraft:totem_particle",            ringParticle: "minecraft:endrod", count: 10 },
  { id: "water",      name: "水飛沫バースト",      particle: "minecraft:water_splash_particle",     ringParticle: null, count: 10 },
  { id: "lava",       name: "マグマ飛沫",          particle: "minecraft:lava_particle",             ringParticle: null, count: 8 },
  { id: "note",       name: "音符シンフォニー",    particle: "minecraft:note_particle",             ringParticle: null, count: 8 },
  { id: "portal",     name: "星霜スパーク",        particle: "minecraft:crit_particle",             ringParticle: null, count: 8 },
];

// 自由に選べる常時オーラ（自身につくパーティクル）一覧（OFF・ランク自動含む）
const AURA_EFFECT_PRESETS = [
  { id: "none",        name: "なし（OFF）",      particle: null },
  { id: "auto",        name: "ランク自動連動",   particle: null },
  { id: "water",       name: "水しぶき",         particle: "minecraft:water_splash_particle" },
  { id: "flame",       name: "炎のオーラ",       particle: "minecraft:basic_flame_particle" },
  { id: "endrod",      name: "白光スパーク",     particle: "minecraft:endrod" },
  { id: "heart",       name: "ハート",           particle: "minecraft:heart_particle" },
  { id: "happy",       name: "翠の煌めき",       particle: "minecraft:villager_happy" },
  { id: "spark",       name: "火花スパーク",     particle: "minecraft:critical_hit_emitter" },
  { id: "lava",        name: "マグマ粒",         particle: "minecraft:lava_particle" },
  { id: "note",        name: "音符オーラ",       particle: "minecraft:note_particle" },
  { id: "smoke",       name: "灰閃オーラ",       particle: "minecraft:basic_smoke_particle" },
  { id: "white_smoke", name: "白閃オーラ",       particle: "minecraft:white_smoke_particle" },
  { id: "redstone",    name: "紅塵オーラ",       particle: "minecraft:redstone_wire_dust_particle" },
];

function ensureScoreboards() {
  if (scoreboardsInitialized && objectiveCache.size >= SCORE_OBJECTIVES.length) return;
  for (const [id, title] of SCORE_OBJECTIVES) {
    if (objectiveCache.has(id)) continue;
    try {
      let obj = world.scoreboard.getObjective(id);
      if (!obj) {
        obj = world.scoreboard.addObjective(id, title);
      }
      if (obj) objectiveCache.set(id, obj);
    } catch {
      // 既に作成済み / 非対応環境では無視
    }
  }
  if (objectiveCache.size >= SCORE_OBJECTIVES.length) {
    scoreboardsInitialized = true;
  }
}

function getOrCreateObjective(objectiveId) {
  const cached = objectiveCache.get(objectiveId);
  if (cached) return cached;
  ensureScoreboards();
  const obj = objectiveCache.get(objectiveId) || world.scoreboard.getObjective(objectiveId);
  if (obj) {
    objectiveCache.set(objectiveId, obj);
    return obj;
  }
  return null;
}

function getScore(player, objectiveId) {
  try {
    const obj = getOrCreateObjective(objectiveId);
    if (!obj || !player.scoreboardIdentity) return 0;
    const val = obj.getScore(player.scoreboardIdentity);
    return typeof val === "number" ? val : 0;
  } catch {
    objectiveCache.delete(objectiveId);
    scoreboardsInitialized = false;
    return 0;
  }
}

function setScore(player, objectiveId, value) {
  try {
    const obj = getOrCreateObjective(objectiveId);
    if (!obj) return;
    obj.setScore(player, Math.max(0, Math.round(value)));
  } catch {
    objectiveCache.delete(objectiveId);
    scoreboardsInitialized = false;
    // フォールバック：無名環境などでスコア書き込み失敗時は無視
  }
}

function addScore(player, objectiveId, delta) {
  const next = Math.max(0, getScore(player, objectiveId) + Math.round(delta));
  setScore(player, objectiveId, next);
  return next;
}

function isElementUnlocked(player, roleTag) {
  if (BASE_ELEMENT_SET.has(roleTag)) return true;
  if (KILL_UNLOCK_REQUIREMENTS[roleTag] !== undefined) {
    try {
      if (player.hasTag(roleTag + "_a") || player.hasTag("ec_u_" + roleTag)) return true;
      return getScore(player, "ec_kills") >= KILL_UNLOCK_REQUIREMENTS[roleTag];
    } catch {
      return false;
    }
  }
  try {
    return player.hasTag(roleTag + "_a") || player.hasTag("ec_u_" + roleTag);
  } catch {
    return false;
  }
}

function unlockElement(player, roleTag) {
  try {
    player.addTag(roleTag + "_a");
  } catch {
    // 無視
  }
}

/**
 * 累計キル数が解放条件に到達していれば、自動で役職解放タグ（*_a）を付与して祝福します
 */
function syncKillUnlocks(player, announce = true, tagSet = null, preloadedKills = null) {
  if (!player || !player.isValid()) return;
  const locked = KILL_UNLOCKABLE_ELEMENTS.filter(
    (roleTag) =>
      !playerHasTagFast(player, roleTag + "_a", tagSet) &&
      !playerHasTagFast(player, "ec_u_" + roleTag, tagSet)
  );
  if (locked.length === 0) return;
  const kills = preloadedKills !== null ? preloadedKills : getScore(player, "ec_kills");
  for (const roleTag of locked) {
    const req = KILL_UNLOCK_REQUIREMENTS[roleTag];
    if (kills < req || !ROLE_CONFIG[roleTag]) continue;
    unlockElement(player, roleTag);
    if (!announce) continue;
    try {
      world.sendMessage(
        "§6§l[伝説役職解放] §f" +
          player.name +
          " §eが累計 " +
          req +
          " キル達成！ 新役職【§c" +
          ROLE_CONFIG[roleTag].label +
          "・" +
          ROLE_CONFIG[roleTag].nameJa +
          "§e】が自動解放されました！"
      );
      player.playSound("random.levelup", { volume: 1.0, pitch: 1.15 });
      player.playSound("block.beacon.activate", { volume: 0.9, pitch: 1.25 });
      player.onScreenDisplay.setTitle("§6§l★ 役職解放 ★", {
        subtitle: "§e【" + ROLE_CONFIG[roleTag].label + "・" + ROLE_CONFIG[roleTag].nameJa + "】(" + req + "キル達成)",
        fadeInDuration: 3,
        stayDuration: 45,
        fadeOutDuration: 12,
      });
    } catch {
      // 無視
    }
  }
}

function getPassiveLevel(player, passiveId) {
  try {
    for (let lv = MAX_PASSIVE_LEVEL; lv >= 1; lv--) {
      if (player.hasTag("ec_p_" + passiveId + "_" + lv)) return lv;
    }
  } catch {
    // 無視
  }
  return 0;
}

function setPassiveLevel(player, passiveId, level) {
  for (let lv = 1; lv <= MAX_PASSIVE_LEVEL; lv++) {
    try {
      if (player.hasTag("ec_p_" + passiveId + "_" + lv)) {
        player.removeTag("ec_p_" + passiveId + "_" + lv);
      }
    } catch {
      // 無視
    }
  }
  if (level >= 1) {
    try {
      player.addTag("ec_p_" + passiveId + "_" + Math.min(MAX_PASSIVE_LEVEL, level));
    } catch {
      // 無視
    }
  }
}

function getEquippedPassiveId(player) {
  for (const pv of PASSIVE_LIST) {
    try {
      if (player.hasTag("ec_eq_" + pv.id) && getPassiveLevel(player, pv.id) > 0) {
        return pv.id;
      }
    } catch {
      // 無視
    }
  }
  return null;
}

function setEquippedPassiveId(player, passiveId) {
  for (const pv of PASSIVE_LIST) {
    try {
      if (player.hasTag("ec_eq_" + pv.id)) {
        player.removeTag("ec_eq_" + pv.id);
      }
    } catch {
      // 無視
    }
  }
  if (passiveId && PASSIVE_BY_ID[passiveId]) {
    try {
      player.addTag("ec_eq_" + passiveId);
    } catch {
      // 無視
    }
  }
}

function getEquippedPassiveLevel(player, passiveId) {
  return getEquippedPassiveId(player) === passiveId ? getPassiveLevel(player, passiveId) : 0;
}

function getRankTierForKills(kills) {
  let chosen = RANK_TIERS[0];
  for (const tier of RANK_TIERS) {
    if (kills >= tier.minKills) chosen = tier;
  }
  return chosen;
}

function getNextRankTierForKills(kills) {
  for (const tier of RANK_TIERS) {
    if (kills < tier.minKills) return tier;
  }
  return null;
}

function getSelectedCosmeticTier(player, kills, tagSet = null) {
  const maxTier = getRankTierForKills(kills);
  for (const tier of RANK_TIERS) {
    if (playerHasTagFast(player, "ec_cos_" + tier.id, tagSet)) return tier;
  }
  return maxTier;
}

function getCustomPrefixText(player) {
  if (customPrefixCache.has(player.id)) {
    return customPrefixCache.get(player.id);
  }
  try {
    const val = player.getDynamicProperty("ec_custom_prefix");
    const cleaned = typeof val === "string" ? val.trim().slice(0, 24) : "";
    customPrefixCache.set(player.id, cleaned);
    return cleaned;
  } catch {
    // 無視
  }
  return "";
}

function setCustomPrefixText(player, text) {
  try {
    const cleaned = String(text ?? "").replace(/[\\r\\n]+/g, "").trim().slice(0, 24);
    player.setDynamicProperty("ec_custom_prefix", cleaned);
    customPrefixCache.set(player.id, cleaned);
    return cleaned;
  } catch {
    return "";
  }
}

// ============================================================================
// ★ 多言語切替（日本語 / English / 中文 / 한국어 / Español）
// ============================================================================
const LANG_OPTIONS = [
  { id: "ja", label: "日本語 (Japanese)", short: "日本語" },
  { id: "en", label: "English", short: "English" },
  { id: "zh", label: "中文 (简体)", short: "中文" },
  { id: "ko", label: "한국어 (Korean)", short: "한국어" },
  { id: "es", label: "Español (Spanish)", short: "Español" },
];
const LANG_SET = new Set(LANG_OPTIONS.map((o) => o.id));

const I18N_UI = {
  ja: {
    mainTitle: "§6§l元素ガチャ＆管理メニュー",
    coins: "§f所持コイン: §e{v}",
    pityShort: "§fSSR天井まで: §dあと {v} 回",
    prefixRow: "§f名前の左側: §b{label} §7(累計 {kills} キル)",
    equippedPassive: "§f装備パッシブ: {v}",
    unequipped: "§7未装備",
    unlockedCount: "§f解放済み追加属性: §b{a} / {b}",
    killFxRow: "§fキル演出: §d{v}",
    auraRow: "§f粒子: §a{v}",
    langRow: "§f言語 / Language: §e{v}",
    btnPull1: "§e1回ガチャを引く §7(300コイン)",
    btnPull10: "§6§l10連ガチャを引く §7(2900コイン)",
    btnReturnLobby: "§cロビーに戻る §7(ロビー即ワープ / PvP3秒静止)",
    lobbyBlockedMsg: "§c[ロビー帰還] §f1v1対戦中は使用できません！",
    lobbyBlockedBar: "§c1v1中はロビー帰還不可！",
    lobbyAlreadyMsg: "§e[ロビー帰還] §fすでにカウントダウン中です。",
    lobbyStartMsg: "§e[ロビー帰還] §f3秒間攻撃を受けず立ち止まるとロビーへ戻ります…",
    lobbyCountdownBar: "§e§lロビー帰還まで §c{s}秒 §7(移動・被弾でキャンセル)",
    lobbyCancelHurtMsg: "§c[ロビー帰還] §f攻撃を受けたためキャンセルしました。",
    lobbyCancelHurtBar: "§c被弾によりロビー帰還キャンセル",
    lobbyCancelMoveMsg: "§c[ロビー帰還] §f動いたためキャンセルしました。",
    lobbyCancelMoveBar: "§c移動によりロビー帰還キャンセル",
    lobbyWarpInstantMsg: "§a[ロビー] §fロビーへワープしました！",
    lobbyDoneMsg: "§a[ロビー帰還] §fロビーへ戻りました。（コイン増減なし）",
    btnPassive: "§aパッシブ管理（装備・解除）",
    btnElements: "§b解放済み属性の確認",
    btnElementsLobby: "§b役職・スキルの選択 ＆ 詳細確認",
    btnSkillSelect: "§a§lスキルの選択・変更",
    btnSkillInfo: "§b§lスキル内容の確認",
    skillSelectTitle: "§a§lスキルの選択・変更",
    skillSelectHintLobby: "§a▶ 解放済みスキルを押すとその場で切り替わります",
    skillSelectHintNoLobby: "§7※スキルの変更はロビーでのみ可能です",
    elemInfoHint: "§7▶ 属性を押すと武器・スキル・奥義の詳細を確認できます",
    btnSelectRole: "§a§lこの役職・スキルに変更する",
    roleChangedMsg: "§a[役職変更] §f【{role}】を選択しました！",
    roleChangedBar: "§a役職選択: §f{role}",
    roleChangeLobbyOnlyMsg: "§c[役職変更] §fロビー滞在中のみ変更できます。",
    pvpNoRoleMsg: "§c[PvP] §f先に書物の「スキルの選択・変更」から役職を選んでください。",
    pvpNoRoleBar: "§c⚠ 先に役職を選択してください",
    lobbyHudCoins: "§6コイン §f{c}",
    lobbyHudSkill: "§eスキル §f{s}",
    lobbyHudKills: "§cキル §f{k}",
    lobbyHudNone: "§7未選択",
    lobbyHudPvpReady: "§bPvP待機",
    btnCosmetic: "§d見た目・称号・ランク管理",
    btnLanguage: "§e言語設定 / Language",
    btnClose: "§7閉じる",
    btnBack: "§7戻る",
    btnBackMain: "§7メインメニューへ戻る",
    selectedTag: "[選択中] ",
    autoSuffix: " §7(自動)",
    manualSuffix: " §7(手動)",
    noneLabel: "なし（OFF）",
    customPrefixLabel: "カスタム: ",
    langTitle: "§e§l言語設定 / Language",
    langBody: "§f現在の言語: §e{v}\\n\\n§7元素の巻物メニュー・通知・クールタイム表示の言語を切り替えます。\\n§7設定はプレイヤーごとに保存されます。",
    langSavedMsg: "§e[言語設定] §f言語を {v} に変更しました。",
    langSavedBar: "§e言語: §f{v}",
    gachaResultTitle: "§6§lガチャ結果",
    pullResultHead: "§6§l{n}連の結果:",
    afterCoins: "§f残りコイン: §e{v}",
    refund: " §7(被り還元 +{v})",
    noCoins: "§cコインが足りません！\\n§f必要: §e{cost} §f/ 所持: §e{coins}\\n§7PvPで戦ってコインを集めよう！",
    btnAgain1: "§eもう一度1回引く §7(300コイン)",
    passiveTitle: "§a§lパッシブ管理（装備・解除）",
    currentEquip: "§f現在の装備: ",
    ownedPassives: "§f所持パッシブ: §e{a} / {b}種",
    passiveHint: "§7※タップで装備 / 装備中のものをタップすると解除",
    btnUnequip: "§c✖ 装備を外す（解除）",
    equippedTag: "§a§l[装備中] §r",
    btnGoGacha: "§eガチャを引いて入手する",
    passiveUnequipMsg: "§7[パッシブ解除] 装備を外しました。",
    passiveUnequipBar: "§7パッシブ装備を解除しました",
    passiveEquipMsg: "§a[パッシブ装備] §f{name} Lv{lv}/{max} §7({desc})",
    passiveEquipBar: "§aパッシブ装備: §f{name} Lv{lv}",
    elemTitle: "§b§l解放済み属性一覧",
    curRole: "§f現在の役職: ",
    unselected: "§7未選択",
    extraUnlocked: "§f追加属性解放: §b{a} / {b}",
    secBase: "§f【基本5属性（最初から解放）】",
    secSr: "§f【SR追加5属性（ガチャSR枠60％で解放）】",
    secSsr: "§6【SSR特殊5属性（ガチャSSR枠60％で解放）】",
    secKill: "§c【キル数解放4属性（50 / 100 / 500 / 1000）】",
    inUseTag: "[使用中] ",
    unlockedTag: " §a解放済",
    lockedTag: " [未解放]",
    killLocked: " [あと{rem}キル ({cur}/{req})]",
    killDone: "{req}キル達成",
    elemFooter: "§7※下のボタンを押すと能力の詳細を確認できます（役職切替不可）",
    elemFilterUnlocked: "§a✔ 解放済のみ ({n})",
    elemFilterAll: "§b◆ 全属性を見る ({n})",
    elemFilterLocked: "§8🔒 未解放 ({n})",
    elemLobbyCanSelect: "§a▶ 属性を選んでスキルを変更できます",
    elemLobbyViewOnly: "§7※ロビーでスキルを変更できます（現在は閲覧のみ）",
    elemKillsShort: "§cキル数: §f{n}",
    elemUnlockedSummary: "§a解放済み: §f{a} / {b}",
    elemNoneInTab: "§7この区分に該当する属性はありません",
    detailHp: "§f最大HP増加: §c+{h} ♥ §7(+{hp} HP)",
    detailStatus: "§f状態: ",
    detailTierBase: "§a基本属性",
    detailTierSr: "§bSR追加属性",
    detailTierSsr: "§6SSR特殊属性",
    detailTierKill: "§cキル解放属性",
    detailTierScarecrow: "§eカカシ解放属性",
    detailUnlockCmd: "§7切替コマンド: §f/function role_{id}  §7(tag: {tag})",
    detailObtainHead: "§e§l▼ 入手方法: ",
    detailObtainBase: "§a初期解放（最初から使用可能）",
    detailObtainSr: "§b元素ガチャ（SR枠 60％で解放）",
    detailObtainSsr: "§6元素ガチャ（SSR枠 60％で解放）",
    detailObtainKill: "§c累計{req}キル達成で自動解放 §7(現在 {cur}/{req})",
    detailObtainScarecrow: "§eフィールドのカカシ破壊（確率5％で解放）\\n§7座標: (1208, 32, 210) 半径100m・Y≦40",
    detailLockedSr: "§8未解放（ガチャSR枠 60％で解放）",
    detailLockedSsr: "§8未解放（ガチャSSR枠 60％で解放）",
    detailLockedKill: "§8未解放（累計{req}キルで解放 / 現在 {cur}/{req}）",
    detailLockedScarecrow: "§8未解放（カカシ破壊 確率5％で解放）",
    detailWeaponHead: "§6§l▼ 専用武器",
    detailSkillHead: "§b§l▼ スキル",
    detailUltHead: "§d§l▼ 奥義",
    cosTitle: "§d§l見た目・称号・ランク管理",
    totalKills: "§f累計キル: §e{v} キル",
    nextRank: " §7(次ランクまであと {v} キル)",
    maxRank: " §6(最高ランク達成！)",
    prefixLine: "§f名前の左側: §b{v}",
    killFxLine: "§fキル演出: §d{v}",
    auraLine: "§f自身パーティクル: §a{v}",
    cosHint: "§7※すべてOFFや自由な組み合わせに変更できます",
    btnPref: "§b名前の左側の名前（称号）を変更",
    btnKillFx: "§dキル演出を変更",
    btnAura: "§a自身につくパーティクルを変更",
    btnAllOff: "§cすべてOFFにする（表示なし）",
    btnAllAuto: "§eすべてランク自動に戻す",
    prefTitle: "§b§l名前の左側（称号・ランク表示）",
    curSetting: "§f現在の設定: ",
    sampleDisp: "§f表示例: ",
    prefHint: "§7解放条件に関わらず自由に変更・OFFにできます。",
    btnPrefNone: "なし（OFF・表示しない）",
    btnPrefAuto: "ランク自動連動（現在のキル数に応じる）",
    btnPrefCustom: "自由入力でカスタム名を設定",
    customPrefTitle: "§b§lカスタム称号の設定",
    customPrefLabel: "§f名前の左側に付ける名前を入力\\n§7（空欄にするとOFFになります / 色コード § 例: §b[神]）",
    customPrefPlaceholder: "例: §b[元素使い]",
    killTitle: "§d§lキル演出の選択",
    killHint: "§7選ぶとすぐ試し演出が出ます。OFFや自由変更もOK！",
    auraTitle: "§a§l自身につくパーティクルの選択",
    auraHint: "§7常時まとうパーティクルを自由に選べます（OFF可）。",
    hudSkill: "スキル",
    hudUlt: "奥義",
    hudCasting: "§e技を詠唱中です…",
    hudCooldown: "§7[{name}] クールタイム中: {s}秒",
    btnDummy: "§c練習用ダミー（設置 / 撤去）",
    dummyTitle: "§c§l練習用ダミー管理",
    dummyBody: "§f目の前3mにダメージ＆DPS計測用の木製ダミーを設置できます。\\n§7・スキル / 奥義 / 武器の左・右クリックすべて対応\\n§7・HPは自動全回復（倒れません）\\n§7・6秒間攻撃しないと自動で計測リセット",
    btnDummySpawn: "§aダミーを目の前に設置",
    btnDummyClear: "§cダミーをすべて撤去",
    dummyIdleTag: "§e§l練習用ダミー\\n§7攻撃してDPS計測",
    dummyStatsTag: "§e§l練習用ダミー\\n§c直撃: {hit} §7| §6DPS: {dps} §7| §f合計: {total}",
    dummyHitBar: "§c[ダミー] §f直撃 §c{hit} §7| §6DPS {dps} §7| §f合計 {total}",
    dummySpawnMsg: "§a[練習用ダミー] §f目の前に設置しました！ §7(撤去: /function dummy_clear)",
    dummyClearMsg: "§e[練習用ダミー] §f{n} 体のダミーを撤去しました。",
    dummyNoneMsg: "§7[練習用ダミー] 撤去対象のダミーは見つかりませんでした。",
    rankingSpawnMsg: "§a[ランキング] §fキル数ランキングの浮き文字を設置しました！ §7(撤去: /function ranking_clear)",
    rankingClearMsg: "§e[ランキング] §f{n} 個のランキング表示を撤去しました。",
    rankingNoneMsg: "§7[ランキング] 撤去対象のランキング表示はありません。",
    gachaHeader: "§6§l=== 元素ガチャ結果（{n}連） ===",
    gachaSummary: "§7残りコイン: §e{coins}{refund}  §7|  SSR天井まで: §d{pity}回",
    gachaRefundInline: " §7(被り還元 +{v})",
    noCoinsChat: "§c[ガチャ] コインが足りません！（必要: {cost} / 所持: {coins}）§7PvPで戦って稼ごう！",
    noCoinsBar: "§cコイン不足！ ({coins}/{cost})",
    ssrTitle: "§6§l★ SSR GET! ★",
    newSsrElem: "§6§l[SSR NEW特殊属性解放] §e【{label}・{name}】§r§7 (tag付与: {id}_a / /function role_{id})",
    newSrElem: "§d§l[NEW属性解放] §b【{label}・{name}】§r§7 (tag付与: {id}_a / /function role_{id})",
    passiveNew: "{r} §aNEW §f{name} Lv1 §7({desc}){eq}",
    passiveAutoEq: " §e[自動装備]",
    passiveLvUp: "{r} §eLvUP! §f{name} Lv{from}→Lv{to}",
    passiveMaxRefund: "{r} §7{name} (MAX被り → +{refund}コイン還元)",
    coinsGain: "§e+{amt} コイン §7({reason} / 所持: {total})",
    coinsAdded: "§e+500 コイン付与しました！（所持: {total}）",
    reasonGoodFight: "善戦ボーナス",
    reasonJoin: "参加ボーナス",
    reasonKill: "撃破",
    reasonKillStreak: "撃破＋連勝",
    reasonKillBounty: "撃破＋賞金首討伐!",
    killMsg: "§a§l[KILL] §f{victim} §a撃破！ §e+\${coins} §7| §aHP全回復＆スキル即回復",
    bountyClaim: "§6§l[賞金首討伐] §f{killer} §eが §c{victim} §eの連勝を止め、賞金 +{bounty} を獲得！",
    bountyStart: "§c§l[賞金首発生] §f{killer} §eが3連勝！ 倒すと賞金 +150 コイン！",
    rankUpMsg: "§e§l[RANK UP!] §f{tag} §eに昇格！ 新しいキル演出『§d{fx}§e』が解放されました！",
    rankUpTitle: "§e§lRANK UP! {tag}",
    rankUpSub: "§dキル演出『{fx}』解放！",
    streakSub: "§f{victim} §aを撃破！ §e+\${coins}",
    streak5: "§e§lUNSTOPPABLE! ({n}連勝)",
  },
  en: {
    mainTitle: "§6§lElemental Gacha & Menu",
    coins: "§fCoins: §e{v}",
    pityShort: "§fSSR Pity: §d{v} left",
    prefixRow: "§fTitle Prefix: §b{label} §7({kills} Kills)",
    equippedPassive: "§fPassive: {v}",
    unequipped: "§7None",
    unlockedCount: "§fUnlocked Extras: §b{a} / {b}",
    killFxRow: "§fKill FX: §d{v}",
    auraRow: "§fAura: §a{v}",
    langRow: "§fLanguage: §e{v}",
    btnPull1: "§ePull x1 §7(300 Coins)",
    btnPull10: "§6§lPull x10 §7(2900 Coins)",
    btnReturnLobby: "§cReturn to Lobby §7(Instant in lobby / 3s still)",
    lobbyBlockedMsg: "§c[Lobby] §fCannot use during a 1v1 match!",
    lobbyBlockedBar: "§cDisabled during 1v1!",
    lobbyAlreadyMsg: "§e[Lobby] §fCountdown already in progress.",
    lobbyStartMsg: "§e[Lobby] §fStand still without taking damage for 3s to return...",
    lobbyCountdownBar: "§e§lReturning in §c{s}s §7(Move/Hit cancels)",
    lobbyCancelHurtMsg: "§c[Lobby] §fCanceled because you took damage.",
    lobbyCancelHurtBar: "§cReturn canceled (damaged)",
    lobbyCancelMoveMsg: "§c[Lobby] §fCanceled because you moved.",
    lobbyCancelMoveBar: "§cReturn canceled (moved)",
    lobbyWarpInstantMsg: "§a[Lobby] §fWarped to lobby!",
    lobbyDoneMsg: "§a[Lobby] §fReturned to lobby. (No coins awarded)",
    btnPassive: "§aPassives (Equip / Remove)",
    btnElements: "§bUnlocked Elements",
    btnElementsLobby: "§bSelect Role / Skill & Details",
    btnSkillSelect: "§a§lSelect / Switch Skill",
    btnSkillInfo: "§b§lView Skill Details",
    skillSelectTitle: "§a§lSelect / Switch Skill",
    skillSelectHintLobby: "§a▶ Tap any unlocked skill to switch immediately",
    skillSelectHintNoLobby: "§7*Skills can only be changed in the lobby",
    elemInfoHint: "§7▶ Tap any element to inspect weapon, skill, and ult",
    btnSelectRole: "§a§lSelect This Role / Skill",
    roleChangedMsg: "§a[Role] §fSelected [{role}]!",
    roleChangedBar: "§aRole: §f{role}",
    roleChangeLobbyOnlyMsg: "§c[Role] §fYou can only change roles in the lobby.",
    pvpNoRoleMsg: "§c[PvP] §fPlease select a role from the scroll first.",
    pvpNoRoleBar: "§c⚠ Select a role first",
    lobbyHudCoins: "§6Coins §f{c}",
    lobbyHudSkill: "§eSkill §f{s}",
    lobbyHudKills: "§cKills §f{k}",
    lobbyHudNone: "§7None",
    lobbyHudPvpReady: "§bPvP Ready",
    btnCosmetic: "§dCosmetics / Title / Rank",
    btnLanguage: "§eLanguage Settings",
    btnClose: "§7Close",
    btnBack: "§7Back",
    btnBackMain: "§7Back to Main Menu",
    selectedTag: "[Selected] ",
    autoSuffix: " §7(Auto)",
    manualSuffix: " §7(Manual)",
    noneLabel: "None (OFF)",
    customPrefixLabel: "Custom: ",
    langTitle: "§e§lLanguage Settings",
    langBody: "§fCurrent: §e{v}\\n\\n§7Switch the language for Elemental Scroll menus, notices, and HUD cooldowns.\\n§7Saved individually for each player.",
    langSavedMsg: "§e[Language] §fSwitched to {v}.",
    langSavedBar: "§eLanguage: §f{v}",
    gachaResultTitle: "§6§lGacha Results",
    pullResultHead: "§6§l{n}x Pull Results:",
    afterCoins: "§fRemaining Coins: §e{v}",
    refund: " §7(Dup refund +{v})",
    noCoins: "§cNot enough coins!\\n§fNeed: §e{cost} §f/ Have: §e{coins}\\n§7Play PvP to earn coins!",
    btnAgain1: "§ePull x1 Again §7(300 Coins)",
    passiveTitle: "§a§lPassives (Equip / Remove)",
    currentEquip: "§fEquipped: ",
    ownedPassives: "§fOwned Passives: §e{a} / {b}",
    passiveHint: "§7*Tap to equip / tap equipped passive to unequip",
    btnUnequip: "§c✖ Unequip Current Passive",
    equippedTag: "§a§l[Equipped] §r",
    btnGoGacha: "§ePull Gacha to Unlock",
    passiveUnequipMsg: "§7[Passive] Unequipped.",
    passiveUnequipBar: "§7Passive unequipped",
    passiveEquipMsg: "§a[Passive] §f{name} Lv{lv}/{max} §7({desc})",
    passiveEquipBar: "§aEquipped: §f{name} Lv{lv}",
    elemTitle: "§b§lUnlocked Elements",
    curRole: "§fCurrent Style: ",
    unselected: "§7None",
    extraUnlocked: "§fExtra Unlocked: §b{a} / {b}",
    secBase: "§f[Base 5 Elements (Unlocked)]",
    secSr: "§f[SR Extra 5 (60% on SR Pull)]",
    secSsr: "§6[SSR Special 5 (60% on SSR Pull)]",
    secKill: "§c[Kill Unlock 4 (50 / 100 / 500 / 1000 Kills)]",
    inUseTag: "[Active] ",
    unlockedTag: " §aUnlocked",
    lockedTag: " [Locked]",
    killLocked: " [{rem} kills left ({cur}/{req})]",
    killDone: "{req} kills",
    elemFooter: "§7*Tap any element below to view ability details (view only)",
    elemFilterUnlocked: "§a✔ Unlocked ({n})",
    elemFilterAll: "§b◆ All Elements ({n})",
    elemFilterLocked: "§8🔒 Locked ({n})",
    elemLobbyCanSelect: "§a▶ Tap any unlocked element to switch",
    elemLobbyViewOnly: "§7*Switch skills in lobby (view only here)",
    elemKillsShort: "§cKills: §f{n}",
    elemUnlockedSummary: "§aUnlocked: §f{a} / {b}",
    elemNoneInTab: "§7No elements in this tab",
    detailHp: "§fBonus HP: §c+{h} ♥ §7(+{hp} HP)",
    detailStatus: "§fStatus: ",
    detailTierBase: "§aBase Element",
    detailTierSr: "§bSR Extra",
    detailTierSsr: "§6SSR Special",
    detailTierKill: "§cKill Unlock",
    detailTierScarecrow: "§eScarecrow Unlock",
    detailUnlockCmd: "§7Switch cmd: §f/function role_{id}  §7(tag: {tag})",
    detailObtainHead: "§e§l▼ How to Obtain: ",
    detailObtainBase: "§aStarter (Unlocked by default)",
    detailObtainSr: "§bElemental Gacha (60% in SR pool)",
    detailObtainSsr: "§6Elemental Gacha (60% in SSR pool)",
    detailObtainKill: "§cReach {req} total kills §7(now {cur}/{req})",
    detailObtainScarecrow: "§eBreak field scarecrows (5% chance)\\n§7Area: (1208, 32, 210) r=100m, Y<=40",
    detailLockedSr: "§8Locked (60% chance on SR gacha pull)",
    detailLockedSsr: "§8Locked (60% chance on SSR gacha pull)",
    detailLockedKill: "§8Locked ({req} total kills / now {cur}/{req})",
    detailLockedScarecrow: "§8Locked (Break scarecrows: 5% chance)",
    detailWeaponHead: "§6§l▼ Signature Weapon",
    detailSkillHead: "§b§l▼ Skill",
    detailUltHead: "§d§l▼ Ultimate",
    cosTitle: "§d§lCosmetics / Title / Rank",
    totalKills: "§fTotal Kills: §e{v}",
    nextRank: " §7({v} to next rank)",
    maxRank: " §6(Max rank!)",
    prefixLine: "§fTitle Prefix: §b{v}",
    killFxLine: "§fKill FX: §d{v}",
    auraLine: "§fAura Particles: §a{v}",
    cosHint: "§7*All cosmetics can be customized or turned OFF",
    btnPref: "§bChange Name Prefix (Title)",
    btnKillFx: "§dChange Kill Effect",
    btnAura: "§aChange Aura Particles",
    btnAllOff: "§cTurn All OFF",
    btnAllAuto: "§eReset All to Rank Auto",
    prefTitle: "§b§lName Prefix (Title / Rank)",
    curSetting: "§fCurrent: ",
    sampleDisp: "§fPreview: ",
    prefHint: "§7Freely switch or hide regardless of rank.",
    btnPrefNone: "None (OFF)",
    btnPrefAuto: "Auto Rank (based on kills)",
    btnPrefCustom: "Enter Custom Title",
    customPrefTitle: "§b§lCustom Title",
    customPrefLabel: "§fEnter prefix text shown before your name\\n§7(Leave blank to turn OFF / Color code § e.g. §b[God])",
    customPrefPlaceholder: "e.g. §b[Bender]",
    killTitle: "§d§lSelect Kill Effect",
    killHint: "§7Selecting previews the effect immediately.",
    auraTitle: "§a§lSelect Aura Particles",
    auraHint: "§7Always shown around you (can be OFF).",
    hudSkill: "Skill",
    hudUlt: "Ult",
    hudCasting: "§eCasting ability...",
    hudCooldown: "§7[{name}] Cooldown: {s}s",
    btnDummy: "§cTraining Dummy (Spawn / Clear)",
    dummyTitle: "§c§lTraining Dummy",
    dummyBody: "§fSpawn a wooden dummy 3m ahead to measure damage & DPS.\\n§7- Works with skills, ults, melee & weapon swings\\n§7- Auto-heals to full HP (never dies)\\n§7- Stats reset automatically after 6s idle",
    btnDummySpawn: "§aSpawn Dummy Ahead",
    btnDummyClear: "§cClear All Dummies",
    dummyIdleTag: "§e§lTraining Dummy\\n§7Attack to test DPS",
    dummyStatsTag: "§e§lTraining Dummy\\n§cHit: {hit} §7| §6DPS: {dps} §7| §fTotal: {total}",
    dummyHitBar: "§c[Dummy] §fHit §c{hit} §7| §6DPS {dps} §7| §fTotal {total}",
    dummySpawnMsg: "§a[Dummy] §fSpawned ahead! §7(Clear: /function dummy_clear)",
    dummyClearMsg: "§e[Dummy] §fRemoved {n} dummy(s).",
    dummyNoneMsg: "§7[Dummy] No training dummies found.",
    rankingSpawnMsg: "§a[Ranking] §fKill ranking hologram placed! §7(Clear: /function ranking_clear)",
    rankingClearMsg: "§e[Ranking] §fRemoved {n} ranking display(s).",
    rankingNoneMsg: "§7[Ranking] No ranking displays found.",
    gachaHeader: "§6§l=== Elemental Gacha Results (x{n}) ===",
    gachaSummary: "§7Coins: §e{coins}{refund}  §7|  SSR Pity: §d{pity} left",
    gachaRefundInline: " §7(Refund +{v})",
    noCoinsChat: "§c[Gacha] Not enough coins! (Need: {cost} / Have: {coins}) §7Earn coins in PvP!",
    noCoinsBar: "§cNot enough coins! ({coins}/{cost})",
    ssrTitle: "§6§l★ SSR GET! ★",
    newSsrElem: "§6§l[SSR NEW ELEMENT] §e[{label} - {name}]§r§7 (tag: {id}_a / /function role_{id})",
    newSrElem: "§d§l[NEW ELEMENT] §b[{label} - {name}]§r§7 (tag: {id}_a / /function role_{id})",
    passiveNew: "{r} §aNEW §f{name} Lv1 §7({desc}){eq}",
    passiveAutoEq: " §e[Auto-Equipped]",
    passiveLvUp: "{r} §eLvUP! §f{name} Lv{from}→Lv{to}",
    passiveMaxRefund: "{r} §7{name} (MAX dup → +{refund} coins)",
    coinsGain: "§e+{amt} Coins §7({reason} / Total: {total})",
    coinsAdded: "§e+500 coins added! (Total: {total})",
    reasonGoodFight: "Good Fight Bonus",
    reasonJoin: "Match Bonus",
    reasonKill: "Elimination",
    reasonKillStreak: "Elim + Streak",
    reasonKillBounty: "Elim + Bounty!",
    killMsg: "§a§l[KILL] §f{victim} §aeliminated! §e+\${coins} §7| §aFull HP & Skill reset",
    bountyClaim: "§6§l[BOUNTY] §f{killer} §eended §c{victim}§e's streak for +{bounty} coins!",
    bountyStart: "§c§l[BOUNTY] §f{killer} §eis on a 3-kill streak! (+150 coin bounty)",
    rankUpMsg: "§e§l[RANK UP!] §f{tag} §e! Unlocked kill FX '{fx}'!",
    rankUpTitle: "§e§lRANK UP! {tag}",
    rankUpSub: "§dUnlocked FX: {fx}",
    streakSub: "§fEliminated {victim}! §e+\${coins}",
    streak5: "§e§lUNSTOPPABLE! ({n} Streak)",
  },
  zh: {
    mainTitle: "§6§l元素扭蛋与管理菜单",
    coins: "§f持有金币: §e{v}",
    pityShort: "§f距SSR保底: §d还差 {v} 次",
    prefixRow: "§f称号前缀: §b{label} §7(累计 {kills} 击杀)",
    equippedPassive: "§f已装被动: {v}",
    unequipped: "§7未装备",
    unlockedCount: "§f已解锁追加属性: §b{a} / {b}",
    killFxRow: "§f击杀特效: §d{v}",
    auraRow: "§f光环粒子: §a{v}",
    langRow: "§f语言 / Language: §e{v}",
    btnPull1: "§e单抽扭蛋 §7(300金币)",
    btnPull10: "§6§l十连扭蛋 §7(2900金币)",
    btnReturnLobby: "§c返回大厅 §7(大厅瞬移 / PvP静止3秒)",
    lobbyBlockedMsg: "§c[返回大厅] §f1v1对战中无法使用！",
    lobbyBlockedBar: "§c1v1中无法返回大厅！",
    lobbyAlreadyMsg: "§e[返回大厅] §f已在倒计时中。",
    lobbyStartMsg: "§e[返回大厅] §f原地静止且3秒内不受攻击将返回大厅…",
    lobbyCountdownBar: "§e§l返回大厅倒计时 §c{s}秒 §7(移动或受伤取消)",
    lobbyCancelHurtMsg: "§c[返回大厅] §f因受到攻击已取消。",
    lobbyCancelHurtBar: "§c受伤已取消返回大厅",
    lobbyCancelMoveMsg: "§c[返回大厅] §f因移动已取消。",
    lobbyCancelMoveBar: "§c移动已取消返回大厅",
    lobbyWarpInstantMsg: "§a[大厅] §f已传送回大厅！",
    lobbyDoneMsg: "§a[返回大厅] §f已返回大厅。（无金币奖励）",
    btnPassive: "§a被动管理（装备/卸下）",
    btnElements: "§b查看已解锁属性",
    btnElementsLobby: "§b选择职业・技能与详情",
    btnSkillSelect: "§a§l选择・切换技能",
    btnSkillInfo: "§b§l查看技能详情",
    skillSelectTitle: "§a§l选择・切换技能",
    skillSelectHintLobby: "§a▶ 点击已解锁技能即可立即切换",
    skillSelectHintNoLobby: "§7※仅可在大厅切换技能",
    elemInfoHint: "§7▶ 点击属性可查看武器・技能・奥义详情",
    btnSelectRole: "§a§l切换为此职业・技能",
    roleChangedMsg: "§a[职业切换] §f已选择【{role}】！",
    roleChangedBar: "§a职业: §f{role}",
    roleChangeLobbyOnlyMsg: "§c[职业切换] §f仅在大厅中可以切换职业。",
    pvpNoRoleMsg: "§c[PvP] §f请先在书本中选择一个职业。",
    pvpNoRoleBar: "§c⚠ 请先选择职业",
    lobbyHudCoins: "§6金币 §f{c}",
    lobbyHudSkill: "§e技能 §f{s}",
    lobbyHudKills: "§c击杀 §f{k}",
    lobbyHudNone: "§7未选",
    lobbyHudPvpReady: "§bPvP待机",
    btnCosmetic: "§d外观・称号・段位管理",
    btnLanguage: "§e语言设置 / Language",
    btnClose: "§7关闭",
    btnBack: "§7返回",
    btnBackMain: "§7返回主菜单",
    selectedTag: "[已选择] ",
    autoSuffix: " §7(自动)",
    manualSuffix: " §7(手动)",
    noneLabel: "无（OFF）",
    customPrefixLabel: "自定义: ",
    langTitle: "§e§l语言设置 / Language",
    langBody: "§f当前语言: §e{v}\\n\\n§7切换元素卷轴菜单、提示与冷却显示的语言。\\n§7每位玩家可独立保存。",
    langSavedMsg: "§e[语言设置] §f已切换为 {v}。",
    langSavedBar: "§e语言: §f{v}",
    gachaResultTitle: "§6§l扭蛋结果",
    pullResultHead: "§6§l{n}连结果:",
    afterCoins: "§f剩余金币: §e{v}",
    refund: " §7(重复返还 +{v})",
    noCoins: "§c金币不足！\\n§f需要: §e{cost} §f/ 持有: §e{coins}\\n§7参与PvP赚取金币吧！",
    btnAgain1: "§e再抽1次 §7(300金币)",
    passiveTitle: "§a§l被动管理（装备/卸下）",
    currentEquip: "§f当前装备: ",
    ownedPassives: "§f持有被动: §e{a} / {b}种",
    passiveHint: "§7※点击装备 / 点击已装备项可卸下",
    btnUnequip: "§c✖ 卸下当前被动",
    equippedTag: "§a§l[装备中] §r",
    btnGoGacha: "§e前往扭蛋获取",
    passiveUnequipMsg: "§7[被动] 已卸下。",
    passiveUnequipBar: "§7已卸下被动",
    passiveEquipMsg: "§a[被动装备] §f{name} Lv{lv}/{max} §7({desc})",
    passiveEquipBar: "§a已装备: §f{name} Lv{lv}",
    elemTitle: "§b§l已解锁属性一览",
    curRole: "§f当前流派: ",
    unselected: "§7未选择",
    extraUnlocked: "§f追加属性解锁: §b{a} / {b}",
    secBase: "§f【基础5属性（默认解锁）】",
    secSr: "§f【SR追加5属性（扭蛋SR 60%解锁）】",
    secSsr: "§6【SSR特殊5属性（扭蛋SSR 60%解锁）】",
    secKill: "§c【击杀解锁4属性（50 / 100 / 500 / 1000）】",
    inUseTag: "[使用中] ",
    unlockedTag: " §a已解锁",
    lockedTag: " [未解锁]",
    killLocked: " [还差{rem}击杀 ({cur}/{req})]",
    killDone: "达成{req}击杀",
    elemFooter: "§7※点击下方属性按钮可查看能力详情（仅查看）",
    elemFilterUnlocked: "§a✔ 已解锁 ({n})",
    elemFilterAll: "§b◆ 全部属性 ({n})",
    elemFilterLocked: "§8🔒 未解锁 ({n})",
    elemLobbyCanSelect: "§a▶ 点击已解锁属性即可切换",
    elemLobbyViewOnly: "§7※在大厅可切换技能（当前仅查看）",
    elemKillsShort: "§c击杀: §f{n}",
    elemUnlockedSummary: "§a已解锁: §f{a} / {b}",
    elemNoneInTab: "§7此分类暂无属性",
    detailHp: "§f最大HP加成: §c+{h} ♥ §7(+{hp} HP)",
    detailStatus: "§f状态: ",
    detailTierBase: "§a基础属性",
    detailTierSr: "§bSR追加属性",
    detailTierSsr: "§6SSR特殊属性",
    detailTierKill: "§c击杀解锁属性",
    detailTierScarecrow: "§e稻草人解锁属性",
    detailUnlockCmd: "§7切换指令: §f/function role_{id}  §7(tag: {tag})",
    detailObtainHead: "§e§l▼ 获取方式: ",
    detailObtainBase: "§a初始解锁（默认可用）",
    detailObtainSr: "§b元素扭蛋（SR池 60%解锁）",
    detailObtainSsr: "§6元素扭蛋（SSR池 60%解锁）",
    detailObtainKill: "§c累计{req}击杀自动解锁 §7(当前 {cur}/{req})",
    detailObtainScarecrow: "§e破坏野外稻草人（5%概率解锁）\\n§7范围: (1208, 32, 210) 半径100m・Y≦40",
    detailLockedSr: "§8未解锁（扭蛋SR 60%概率解锁）",
    detailLockedSsr: "§8未解锁（扭蛋SSR 60%概率解锁）",
    detailLockedKill: "§8未解锁（累计{req}击杀 / 当前 {cur}/{req}）",
    detailLockedScarecrow: "§8未解锁（破坏稻草人 5%概率）",
    detailWeaponHead: "§6§l▼ 专属武器",
    detailSkillHead: "§b§l▼ 技能",
    detailUltHead: "§d§l▼ 奥义",
    cosTitle: "§d§l外观・称号・段位管理",
    totalKills: "§f累计击杀: §e{v}",
    nextRank: " §7(距下一段位还差 {v})",
    maxRank: " §6(已达最高段位！)",
    prefixLine: "§f称号前缀: §b{v}",
    killFxLine: "§f击杀特效: §d{v}",
    auraLine: "§f自身粒子: §a{v}",
    cosHint: "§7※可自由组合或全部关闭",
    btnPref: "§b修改称号前缀",
    btnKillFx: "§d修改击杀特效",
    btnAura: "§a修改自身粒子",
    btnAllOff: "§c全部关闭（OFF）",
    btnAllAuto: "§e全部恢复段位自动",
    prefTitle: "§b§l称号前缀设置",
    curSetting: "§f当前设置: ",
    sampleDisp: "§f预览效果: ",
    prefHint: "§7无视解锁条件自由切换或关闭。",
    btnPrefNone: "无（关闭）",
    btnPrefAuto: "段位自动（按击杀数）",
    btnPrefCustom: "自定义称号文本",
    customPrefTitle: "§b§l自定义称号",
    customPrefLabel: "§f输入显示在名字左侧的称号\\n§7（留空则关闭 / 颜色代码 § 例: §b[神]）",
    customPrefPlaceholder: "例: §b[元素使]",
    killTitle: "§d§l选择击杀特效",
    killHint: "§7选择时会立即预览效果。",
    auraTitle: "§a§l选择自身光环粒子",
    auraHint: "§7常驻显示在身旁（可关闭）。",
    hudSkill: "技能",
    hudUlt: "奥义",
    hudCasting: "§e技能吟唱中…",
    hudCooldown: "§7[{name}] 冷却中: {s}秒",
    btnDummy: "§c训练假人（放置 / 清除）",
    dummyTitle: "§c§l训练假人管理",
    dummyBody: "§f在前方3m放置用于测试伤害与DPS的木制假人。\\n§7・支持技能 / 奥义 / 武器左右键全部攻击\\n§7・自动回满生命值（不会死亡）\\n§7・6秒未攻击自动重置统计",
    btnDummySpawn: "§a在前方放置假人",
    btnDummyClear: "§c清除所有假人",
    dummyIdleTag: "§e§l训练假人\\n§7攻击以测试DPS",
    dummyStatsTag: "§e§l训练假人\\n§c单次: {hit} §7| §6DPS: {dps} §7| §f总计: {total}",
    dummyHitBar: "§c[假人] §f单次 §c{hit} §7| §6DPS {dps} §7| §f总计 {total}",
    dummySpawnMsg: "§a[训练假人] §f已在前方放置！ §7(清除: /function dummy_clear)",
    dummyClearMsg: "§e[训练假人] §f已清除 {n} 个假人。",
    dummyNoneMsg: "§7[训练假人] 未找到可清除的假人。",
    rankingSpawnMsg: "§a[排行榜] §f已放置击杀排行榜浮空文字！ §7(清除: /function ranking_clear)",
    rankingClearMsg: "§e[排行榜] §f已清除 {n} 个排行榜显示。",
    rankingNoneMsg: "§7[排行榜] 未找到排行榜显示。",
    gachaHeader: "§6§l=== 元素扭蛋结果（{n}连） ===",
    gachaSummary: "§7剩余金币: §e{coins}{refund}  §7|  SSR保底: §d还差{pity}次",
    gachaRefundInline: " §7(重复返还 +{v})",
    noCoinsChat: "§c[扭蛋] 金币不足！（需要: {cost} / 持有: {coins}）§7参与PvP赚取金币吧！",
    noCoinsBar: "§c金币不足！ ({coins}/{cost})",
    ssrTitle: "§6§l★ SSR GET! ★",
    newSsrElem: "§6§l[SSR 新特殊属性] §e【{label}・{name}】§r§7 (tag: {id}_a / /function role_{id})",
    newSrElem: "§d§l[新属性解锁] §b【{label}・{name}】§r§7 (tag: {id}_a / /function role_{id})",
    passiveNew: "{r} §aNEW §f{name} Lv1 §7({desc}){eq}",
    passiveAutoEq: " §e[自动装备]",
    passiveLvUp: "{r} §e升级! §f{name} Lv{from}→Lv{to}",
    passiveMaxRefund: "{r} §7{name} (满级重复 → +{refund}金币)",
    coinsGain: "§e+{amt} 金币 §7({reason} / 持有: {total})",
    coinsAdded: "§e已发放 +500 金币！（持有: {total}）",
    reasonGoodFight: "鏖战奖励",
    reasonJoin: "参与奖励",
    reasonKill: "击杀",
    reasonKillStreak: "击杀＋连胜",
    reasonKillBounty: "击杀＋终结赏金!",
    killMsg: "§a§l[KILL] §f击杀 {victim}！ §e+\${coins} §7| §a回满HP＆技能重置",
    bountyClaim: "§6§l[赏金终结] §f{killer} §e终结了 §c{victim} §e的连胜，获得 +{bounty} 赏金！",
    bountyStart: "§c§l[赏金目标] §f{killer} §e已达成3连胜！击杀可获 +150 金币！",
    rankUpMsg: "§e§l[段位晋升!] §f{tag} §e！解锁击杀特效『§d{fx}§e』！",
    rankUpTitle: "§e§lRANK UP! {tag}",
    rankUpSub: "§d解锁特效『{fx}』！",
    streakSub: "§f击杀 {victim}！ §e+\${coins}",
    streak5: "§e§lUNSTOPPABLE! ({n}连胜)",
  },
  ko: {
    mainTitle: "§6§l원소 가챠 및 관리 메뉴",
    coins: "§f보유 코인: §e{v}",
    pityShort: "§fSSR 천장까지: §d{v}회 남음",
    prefixRow: "§f칭호 접두사: §b{label} §7(누적 {kills}킬)",
    equippedPassive: "§f장착 패시브: {v}",
    unequipped: "§7미장착",
    unlockedCount: "§f해금된 추가 속성: §b{a} / {b}",
    killFxRow: "§f킬 이펙트: §d{v}",
    auraRow: "§f오라 입자: §a{v}",
    langRow: "§f언어 / Language: §e{v}",
    btnPull1: "§e1회 가챠 §7(300코인)",
    btnPull10: "§6§l10연 가챠 §7(2900코인)",
    btnReturnLobby: "§c로비로 돌아가기 §7(로비 즉시 / PvP 3초 정지)",
    lobbyBlockedMsg: "§c[로비 복귀] §f1v1 대전 중에는 사용할 수 없습니다!",
    lobbyBlockedBar: "§c1v1 중 로비 복귀 불가!",
    lobbyAlreadyMsg: "§e[로비 복귀] §f이미 카운트다운 중입니다.",
    lobbyStartMsg: "§e[로비 복귀] §f3초간 움직이지 않고 공격받지 않으면 돌아갑니다…",
    lobbyCountdownBar: "§e§l로비 복귀까지 §c{s}초 §7(이동/피격 시 취소)",
    lobbyCancelHurtMsg: "§c[로비 복귀] §f공격을 받아 취소되었습니다.",
    lobbyCancelHurtBar: "§c피격으로 로비 복귀 취소",
    lobbyCancelMoveMsg: "§c[로비 복귀] §f움직여서 취소되었습니다.",
    lobbyCancelMoveBar: "§c이동으로 로비 복귀 취소",
    lobbyWarpInstantMsg: "§a[로비] §f로비로 이동했습니다!",
    lobbyDoneMsg: "§a[로비 복귀] §f로비로 돌아왔습니다. (코인 미지급)",
    btnPassive: "§a패시브 관리 (장착/해제)",
    btnElements: "§b해금된 속성 확인",
    btnElementsLobby: "§b직업・스킬 선택 및 상세",
    btnSkillSelect: "§a§l스킬 선택・변경",
    btnSkillInfo: "§b§l스킬 내용 확인",
    skillSelectTitle: "§a§l스킬 선택・변경",
    skillSelectHintLobby: "§a▶ 해금된 스킬을 누르면 즉시 변경됩니다",
    skillSelectHintNoLobby: "§7※스킬 변경은 로비에서만 가능합니다",
    elemInfoHint: "§7▶ 속성을 눌러 무기・스킬・궁극기 상세 확인",
    btnSelectRole: "§a§l이 직업・스킬로 변경",
    roleChangedMsg: "§a[직업 변경] §f[{role}]을(를) 선택했습니다!",
    roleChangedBar: "§a직업: §f{role}",
    roleChangeLobbyOnlyMsg: "§c[직업 변경] §f로비에서만 변경할 수 있습니다.",
    pvpNoRoleMsg: "§c[PvP] §f먼저 책에서 직업을 선택해 주세요.",
    pvpNoRoleBar: "§c⚠ 먼저 직업을 선택하세요",
    lobbyHudCoins: "§6코인 §f{c}",
    lobbyHudSkill: "§e스킬 §f{s}",
    lobbyHudKills: "§c킬 §f{k}",
    lobbyHudNone: "§7미선택",
    lobbyHudPvpReady: "§bPvP대기",
    btnCosmetic: "§d외형・칭호・랭크 관리",
    btnLanguage: "§e언어 설정 / Language",
    btnClose: "§7닫기",
    btnBack: "§7뒤로",
    btnBackMain: "§7메인 메뉴로 돌아가기",
    selectedTag: "[선택됨] ",
    autoSuffix: " §7(자동)",
    manualSuffix: " §7(수동)",
    noneLabel: "없음 (OFF)",
    customPrefixLabel: "커스텀: ",
    langTitle: "§e§l언어 설정 / Language",
    langBody: "§f현재 언어: §e{v}\\n\\n§7원소 두루마리 메뉴, 알림, 쿨타임 표시 언어를 변경합니다.\\n§7설정은 플레이어별로 저장됩니다.",
    langSavedMsg: "§e[언어 설정] §f{v}(으)로 변경했습니다.",
    langSavedBar: "§e언어: §f{v}",
    gachaResultTitle: "§6§l가챠 결과",
    pullResultHead: "§6§l{n}연 결과:",
    afterCoins: "§f남은 코인: §e{v}",
    refund: " §7(중복 환급 +{v})",
    noCoins: "§c코인이 부족합니다!\\n§f필요: §e{cost} §f/ 보유: §e{coins}\\n§7PvP로 코인을 모아보세요!",
    btnAgain1: "§e1회 더 뽑기 §7(300코인)",
    passiveTitle: "§a§l패시브 관리 (장착/해제)",
    currentEquip: "§f현재 장착: ",
    ownedPassives: "§f보유 패시브: §e{a} / {b}종",
    passiveHint: "§7※탭하여 장착 / 장착 중인 항목 탭 시 해제",
    btnUnequip: "§c✖ 장착 해제",
    equippedTag: "§a§l[장착중] §r",
    btnGoGacha: "§e가챠 뽑아서 획득",
    passiveUnequipMsg: "§7[패시브] 장착을 해제했습니다.",
    passiveUnequipBar: "§7패시브 장착 해제",
    passiveEquipMsg: "§a[패시브 장착] §f{name} Lv{lv}/{max} §7({desc})",
    passiveEquipBar: "§a패시브 장착: §f{name} Lv{lv}",
    elemTitle: "§b§l해금된 속성 목록",
    curRole: "§f현재 속성: ",
    unselected: "§7미선택",
    extraUnlocked: "§f추가 속성 해금: §b{a} / {b}",
    secBase: "§f【기본 5속성 (기본 해금)】",
    secSr: "§f【SR 추가 5속성 (가챠 SR 60% 해금)】",
    secSsr: "§6【SSR 특수 5속성 (가챠 SSR 60% 해금)】",
    secKill: "§c【킬 해금 4속성 (50 / 100 / 500 / 1000)】",
    inUseTag: "[사용중] ",
    unlockedTag: " §a해금됨",
    lockedTag: " [잠김]",
    killLocked: " [{rem}킬 남음 ({cur}/{req})]",
    killDone: "{req}킬 달성",
    elemFooter: "§7※아래 속성 버튼을 눌러 능력 상세를 확인하세요 (보기 전용)",
    elemFilterUnlocked: "§a✔ 해금됨 ({n})",
    elemFilterAll: "§b◆ 전체 보기 ({n})",
    elemFilterLocked: "§8🔒 잠김 ({n})",
    elemLobbyCanSelect: "§a▶ 해금된 속성을 눌러 변경하세요",
    elemLobbyViewOnly: "§7※로비에서 스킬 변경 가능 (현재 보기 전용)",
    elemKillsShort: "§c킬: §f{n}",
    elemUnlockedSummary: "§a해금: §f{a} / {b}",
    elemNoneInTab: "§7이 탭에 해당하는 속성이 없습니다",
    detailHp: "§f최대 HP 증가: §c+{h} ♥ §7(+{hp} HP)",
    detailStatus: "§f상태: ",
    detailTierBase: "§a기본 속성",
    detailTierSr: "§bSR 추가 속성",
    detailTierSsr: "§6SSR 특수 속성",
    detailTierKill: "§c킬 해금 속성",
    detailTierScarecrow: "§e허수아비 해금 속성",
    detailUnlockCmd: "§7전환 명령어: §f/function role_{id}  §7(tag: {tag})",
    detailObtainHead: "§e§l▼ 획득 방법: ",
    detailObtainBase: "§a기본 해금 (처음부터 사용 가능)",
    detailObtainSr: "§b원소 가챠 (SR 60% 확률 해금)",
    detailObtainSsr: "§6원소 가챠 (SSR 60% 확률 해금)",
    detailObtainKill: "§c누적 {req}킬 달성 시 자동 해금 §7(현재 {cur}/{req})",
    detailObtainScarecrow: "§e필드 허수아비 파괴 (5% 확률 해금)\\n§7위치: (1208, 32, 210) 반경100m・Y≦40",
    detailLockedSr: "§8잠김 (가챠 SR 60% 확률 해금)",
    detailLockedSsr: "§8잠김 (가챠 SSR 60% 확률 해금)",
    detailLockedKill: "§8잠김 (누적 {req}킬 / 현재 {cur}/{req})",
    detailLockedScarecrow: "§8잠김 (허수아비 파괴 5% 확률)",
    detailWeaponHead: "§6§l▼ 전용 무기",
    detailSkillHead: "§b§l▼ 스킬",
    detailUltHead: "§d§l▼ 궁극기",
    cosTitle: "§d§l외형・칭호・랭크 관리",
    totalKills: "§f누적 킬: §e{v}",
    nextRank: " §7(다음 랭크까지 {v}킬)",
    maxRank: " §6(최고 랭크 달성!)",
    prefixLine: "§f칭호 접두사: §b{v}",
    killFxLine: "§f킬 이펙트: §d{v}",
    auraLine: "§f오라 입자: §a{v}",
    cosHint: "§7※모두 OFF 또는 자유롭게 조합 가능",
    btnPref: "§b칭호 접두사 변경",
    btnKillFx: "§d킬 이펙트 변경",
    btnAura: "§a오라 입자 변경",
    btnAllOff: "§c모두 OFF",
    btnAllAuto: "§e모두 랭크 자동으로 초기화",
    prefTitle: "§b§l칭호 접두사 설정",
    curSetting: "§f현재 설정: ",
    sampleDisp: "§f미리보기: ",
    prefHint: "§7해금 조건과 관계없이 자유 변경・OFF 가능",
    btnPrefNone: "없음 (OFF)",
    btnPrefAuto: "랭크 자동 연동 (킬 수 기준)",
    btnPrefCustom: "커스텀 칭호 직접 입력",
    customPrefTitle: "§b§l커스텀 칭호 설정",
    customPrefLabel: "§f이름 왼쪽에 표시할 텍스트 입력\\n§7(비우면 OFF / 색상 코드 § 예: §b[신])",
    customPrefPlaceholder: "예: §b[원소술사]",
    killTitle: "§d§l킬 이펙트 선택",
    killHint: "§7선택 즉시 미리보기 효과가 출력됩니다.",
    auraTitle: "§a§l오라 입자 선택",
    auraHint: "§7항상 주변에 표시됩니다 (OFF 가능).",
    hudSkill: "스킬",
    hudUlt: "궁극기",
    hudCasting: "§e스킬 시전 중…",
    hudCooldown: "§7[{name}] 쿨타임: {s}초",
    btnDummy: "§c연습용 허수아비 (설치 / 제거)",
    dummyTitle: "§c§l연습용 허수아비 관리",
    dummyBody: "§f전방 3m에 피해량과 DPS를 측정하는 허수아비를 설치합니다.\\n§7・스킬 / 궁극기 / 무기 좌・우클릭 모두 대응\\n§7・체력 자동 회복 (죽지 않음)\\n§7・6초간 공격 없으면 자동 초기화",
    btnDummySpawn: "§a전방에 허수아비 설치",
    btnDummyClear: "§c모든 허수아비 제거",
    dummyIdleTag: "§e§l연습용 허수아비\\n§7공격하여 DPS 측정",
    dummyStatsTag: "§e§l연습용 허수아비\\n§c타격: {hit} §7| §6DPS: {dps} §7| §f누적: {total}",
    dummyHitBar: "§c[허수아비] §f타격 §c{hit} §7| §6DPS {dps} §7| §f누적 {total}",
    dummySpawnMsg: "§a[허수아비] §f전방에 설치했습니다! §7(제거: /function dummy_clear)",
    dummyClearMsg: "§e[허수아비] §f{n}개를 제거했습니다.",
    dummyNoneMsg: "§7[허수아비] 제거할 허수아비가 없습니다.",
    rankingSpawnMsg: "§a[랭킹] §f킬 랭킹 홀로그램을 설치했습니다! §7(제거: /function ranking_clear)",
    rankingClearMsg: "§e[랭킹] §f{n}개의 랭킹 표시를 제거했습니다.",
    rankingNoneMsg: "§7[랭킹] 제거할 랭킹 표시가 없습니다.",
    gachaHeader: "§6§l=== 원소 가챠 결과 ({n}연) ===",
    gachaSummary: "§7남은 코인: §e{coins}{refund}  §7|  SSR 천장: §d{pity}회 남음",
    gachaRefundInline: " §7(중복 환급 +{v})",
    noCoinsChat: "§c[가챠] 코인이 부족합니다! (필요: {cost} / 보유: {coins}) §7PvP로 코인을 모아보세요!",
    noCoinsBar: "§c코인 부족! ({coins}/{cost})",
    ssrTitle: "§6§l★ SSR GET! ★",
    newSsrElem: "§6§l[SSR 새 특수 속성] §e【{label}・{name}】§r§7 (tag: {id}_a / /function role_{id})",
    newSrElem: "§d§l[새 속성 해금] §b【{label}・{name}】§r§7 (tag: {id}_a / /function role_{id})",
    passiveNew: "{r} §aNEW §f{name} Lv1 §7({desc}){eq}",
    passiveAutoEq: " §e[자동 장착]",
    passiveLvUp: "{r} §eLvUP! §f{name} Lv{from}→Lv{to}",
    passiveMaxRefund: "{r} §7{name} (최대 레벨 중복 → +{refund} 코인)",
    coinsGain: "§e+{amt} 코인 §7({reason} / 보유: {total})",
    coinsAdded: "§e+500 코인 지급! (보유: {total})",
    reasonGoodFight: "선전 보너스",
    reasonJoin: "참가 보너스",
    reasonKill: "처치",
    reasonKillStreak: "처치＋연승",
    reasonKillBounty: "처치＋현상금!",
    killMsg: "§a§l[KILL] §f{victim} §a처치! §e+\${coins} §7| §aHP 회복＆스킬 초기화",
    bountyClaim: "§6§l[현상금 처치] §f{killer}§e님이 §c{victim}§e님의 연승을 저지하고 +{bounty} 획득!",
    bountyStart: "§c§l[현상금 발생] §f{killer}§e님 3연승! 처치 시 +150 코인!",
    rankUpMsg: "§e§l[RANK UP!] §f{tag} §e승급! 새 킬 이펙트『§d{fx}§e』해금!",
    rankUpTitle: "§e§lRANK UP! {tag}",
    rankUpSub: "§d킬 이펙트『{fx}』해금!",
    streakSub: "§f{victim} §a처치! §e+\${coins}",
    streak5: "§e§lUNSTOPPABLE! ({n}연승)",
  },
  es: {
    mainTitle: "§6§lGacha Elemental y Menú",
    coins: "§fMonedas: §e{v}",
    pityShort: "§fSSR asegurado en: §d{v}",
    prefixRow: "§fTítulo: §b{label} §7({kills} Bajas)",
    equippedPassive: "§fPasiva: {v}",
    unequipped: "§7Ninguna",
    unlockedCount: "§fExtras desbloqueados: §b{a} / {b}",
    killFxRow: "§fEfecto baja: §d{v}",
    auraRow: "§fAura: §a{v}",
    langRow: "§fIdioma / Language: §e{v}",
    btnPull1: "§eTirar x1 §7(300 monedas)",
    btnPull10: "§6§lTirar x10 §7(2900 monedas)",
    btnReturnLobby: "§cVolver al Lobby §7(Instante / PvP 3s quieto)",
    lobbyBlockedMsg: "§c[Lobby] §f¡No disponible durante un 1v1!",
    lobbyBlockedBar: "§c¡Bloqueado en 1v1!",
    lobbyAlreadyMsg: "§e[Lobby] §fYa hay una cuenta regresiva.",
    lobbyStartMsg: "§e[Lobby] §fQuédate quieto sin recibir daño 3s para volver...",
    lobbyCountdownBar: "§e§lVolviendo en §c{s}s §7(Mover/Daño cancela)",
    lobbyCancelHurtMsg: "§c[Lobby] §fCancelado por recibir daño.",
    lobbyCancelHurtBar: "§cRegreso cancelado (daño)",
    lobbyCancelMoveMsg: "§c[Lobby] §fCancelado por moverte.",
    lobbyCancelMoveBar: "§cRegreso cancelado (movimiento)",
    lobbyWarpInstantMsg: "§a[Lobby] §f¡Teletransportado al lobby!",
    lobbyDoneMsg: "§a[Lobby] §fRegresaste al lobby. (Sin monedas)",
    btnPassive: "§aPasivas (Equipar / Quitar)",
    btnElements: "§bElementos Desbloqueados",
    btnElementsLobby: "§bElegir Rol / Habilidad",
    btnSkillSelect: "§a§lElegir / Cambiar Habilidad",
    btnSkillInfo: "§b§lVer Detalles de Habilidades",
    skillSelectTitle: "§a§lElegir / Cambiar Habilidad",
    skillSelectHintLobby: "§a▶ Toca una habilidad desbloqueada para cambiar",
    skillSelectHintNoLobby: "§7*Solo puedes cambiar habilidades en el lobby",
    elemInfoHint: "§7▶ Toca un elemento para ver arma, habilidad y ulti",
    btnSelectRole: "§a§lElegir Este Rol / Habilidad",
    roleChangedMsg: "§a[Rol] §f¡Elegiste [{role}]!",
    roleChangedBar: "§aRol: §f{role}",
    roleChangeLobbyOnlyMsg: "§c[Rol] §fSolo puedes cambiar en el lobby.",
    pvpNoRoleMsg: "§c[PvP] §fPrimero elige un rol desde el pergamino.",
    pvpNoRoleBar: "§c⚠ Primero elige un rol",
    lobbyHudCoins: "§6Monedas §f{c}",
    lobbyHudSkill: "§eHabilidad §f{s}",
    lobbyHudKills: "§cBajas §f{k}",
    lobbyHudNone: "§7Ninguno",
    lobbyHudPvpReady: "§bPvP Listo",
    btnCosmetic: "§dEstética / Título / Rango",
    btnLanguage: "§eIdioma / Language",
    btnClose: "§7Cerrar",
    btnBack: "§7Volver",
    btnBackMain: "§7Volver al Menú Principal",
    selectedTag: "[Activo] ",
    autoSuffix: " §7(Auto)",
    manualSuffix: " §7(Manual)",
    noneLabel: "Ninguno (OFF)",
    customPrefixLabel: "Personal: ",
    langTitle: "§e§lIdioma / Language",
    langBody: "§fIdioma actual: §e{v}\\n\\n§7Cambia el idioma de los menús del Pergamino Elemental, avisos y enfriamientos.\\n§7Se guarda por jugador.",
    langSavedMsg: "§e[Idioma] §fCambiado a {v}.",
    langSavedBar: "§eIdioma: §f{v}",
    gachaResultTitle: "§6§lResultados del Gacha",
    pullResultHead: "§6§lResultados x{n}:",
    afterCoins: "§fMonedas restantes: §e{v}",
    refund: " §7(Reembolso +{v})",
    noCoins: "§c¡Monedas insuficientes!\\n§fNecesitas: §e{cost} §f/ Tienes: §e{coins}\\n§7¡Juega PvP para ganar monedas!",
    btnAgain1: "§eTirar x1 otra vez §7(300 monedas)",
    passiveTitle: "§a§lPasivas (Equipar / Quitar)",
    currentEquip: "§fEquipada: ",
    ownedPassives: "§fPasivas obtenidas: §e{a} / {b}",
    passiveHint: "§7*Toca para equipar / toca la equipada para quitar",
    btnUnequip: "§c✖ Quitar pasiva actual",
    equippedTag: "§a§l[Equipada] §r",
    btnGoGacha: "§eIr al Gacha",
    passiveUnequipMsg: "§7[Pasiva] Quitada.",
    passiveUnequipBar: "§7Pasiva quitada",
    passiveEquipMsg: "§a[Pasiva] §f{name} Nv{lv}/{max} §7({desc})",
    passiveEquipBar: "§aEquipada: §f{name} Nv{lv}",
    elemTitle: "§b§lElementos Desbloqueados",
    curRole: "§fEstilo actual: ",
    unselected: "§7Ninguno",
    extraUnlocked: "§fExtras: §b{a} / {b}",
    secBase: "§f[5 Elementos Base (Desbloqueados)]",
    secSr: "§f[5 Extras SR (60% en SR)]",
    secSsr: "§6[5 Especiales SSR (60% en SSR)]",
    secKill: "§c[4 por Bajas (50 / 100 / 500 / 1000)]",
    inUseTag: "[En uso] ",
    unlockedTag: " §aDesbloqueado",
    lockedTag: " [Bloqueado]",
    killLocked: " [Faltan {rem} ({cur}/{req})]",
    killDone: "{req} bajas",
    elemFooter: "§7*Toca un elemento para ver sus detalles (solo lectura)",
    elemFilterUnlocked: "§a✔ Desbloqueados ({n})",
    elemFilterAll: "§b◆ Ver Todos ({n})",
    elemFilterLocked: "§8🔒 Bloqueados ({n})",
    elemLobbyCanSelect: "§a▶ Toca un elemento para cambiar",
    elemLobbyViewOnly: "§7*Cambia en el lobby (solo lectura)",
    elemKillsShort: "§cBajas: §f{n}",
    elemUnlockedSummary: "§aDesbloqueados: §f{a} / {b}",
    elemNoneInTab: "§7No hay elementos en esta pestaña",
    detailHp: "§fHP extra: §c+{h} ♥ §7(+{hp} HP)",
    detailStatus: "§fEstado: ",
    detailTierBase: "§aElemento Base",
    detailTierSr: "§bExtra SR",
    detailTierSsr: "§6Especial SSR",
    detailTierKill: "§cDesbloqueo por Bajas",
    detailTierScarecrow: "§eDesbloqueo Espantapájaros",
    detailUnlockCmd: "§7Comando: §f/function role_{id}  §7(tag: {tag})",
    detailObtainHead: "§e§l▼ Cómo obtener: ",
    detailObtainBase: "§aInicial (desbloqueado por defecto)",
    detailObtainSr: "§bGacha Elemental (60% en SR)",
    detailObtainSsr: "§6Gacha Elemental (60% en SSR)",
    detailObtainKill: "§cAlcanzar {req} bajas totales §7(actual {cur}/{req})",
    detailObtainScarecrow: "§eRomper espantapájaros (5% prob.)\\n§7Zona: (1208, 32, 210) radio 100m, Y<=40",
    detailLockedSr: "§8Bloqueado (60% en tirada SR)",
    detailLockedSsr: "§8Bloqueado (60% en tirada SSR)",
    detailLockedKill: "§8Bloqueado ({req} bajas / actual {cur}/{req})",
    detailLockedScarecrow: "§8Bloqueado (espantapájaros 5%)",
    detailWeaponHead: "§6§l▼ Arma Especial",
    detailSkillHead: "§b§l▼ Habilidad",
    detailUltHead: "§d§l▼ Definitiva",
    cosTitle: "§d§lEstética / Título / Rango",
    totalKills: "§fBajas totales: §e{v}",
    nextRank: " §7({v} para el siguiente)",
    maxRank: " §6(¡Rango máximo!)",
    prefixLine: "§fTítulo: §b{v}",
    killFxLine: "§fEfecto baja: §d{v}",
    auraLine: "§fAura: §a{v}",
    cosHint: "§7*Todo se puede personalizar o desactivar",
    btnPref: "§bCambiar Título",
    btnKillFx: "§dCambiar Efecto de Baja",
    btnAura: "§aCambiar Partículas de Aura",
    btnAllOff: "§cDesactivar Todo (OFF)",
    btnAllAuto: "§eRestablecer a Automático",
    prefTitle: "§b§lTítulo / Rango",
    curSetting: "§fActual: ",
    sampleDisp: "§fVista previa: ",
    prefHint: "§7Cambia u oculta libremente.",
    btnPrefNone: "Ninguno (OFF)",
    btnPrefAuto: "Rango Automático (por bajas)",
    btnPrefCustom: "Escribir Título Personalizado",
    customPrefTitle: "§b§lTítulo Personalizado",
    customPrefLabel: "§fEscribe el texto antes de tu nombre\\n§7(Vacío = OFF / Código § ej: §b[Dios])",
    customPrefPlaceholder: "Ej: §b[Maestro]",
    killTitle: "§d§lElegir Efecto de Baja",
    killHint: "§7Al elegir se muestra una vista previa.",
    auraTitle: "§a§lElegir Partículas de Aura",
    auraHint: "§7Visibles alrededor tuyo (OFF opcional).",
    hudSkill: "Habilidad",
    hudUlt: "Definitiva",
    hudCasting: "§eConjurando técnica...",
    hudCooldown: "§7[{name}] Espera: {s}s",
    btnDummy: "§cMuñeco de Práctica (Poner / Quitar)",
    dummyTitle: "§c§lMuñeco de Práctica",
    dummyBody: "§fColoca un muñeco 3m al frente para medir daño y DPS.\\n§7- Funciona con habilidades, ultis y armas\\n§7- Se cura al máximo (nunca muere)\\n§7- Reinicia stats tras 6s sin golpes",
    btnDummySpawn: "§aColocar Muñeco",
    btnDummyClear: "§cEliminar Muñecos",
    dummyIdleTag: "§e§lMuñeco de Práctica\\n§7Ataca para medir DPS",
    dummyStatsTag: "§e§lMuñeco de Práctica\\n§cGolpe: {hit} §7| §6DPS: {dps} §7| §fTotal: {total}",
    dummyHitBar: "§c[Muñeco] §fGolpe §c{hit} §7| §6DPS {dps} §7| §fTotal {total}",
    dummySpawnMsg: "§a[Muñeco] §f¡Colocado al frente! §7(Quitar: /function dummy_clear)",
    dummyClearMsg: "§e[Muñeco] §fSe eliminaron {n} muñeco(s).",
    dummyNoneMsg: "§7[Muñeco] No se encontraron muñecos.",
    rankingSpawnMsg: "§a[Ranking] §f¡Holograma de ranking colocado! §7(Quitar: /function ranking_clear)",
    rankingClearMsg: "§e[Ranking] §fSe eliminaron {n} ranking(s).",
    rankingNoneMsg: "§7[Ranking] No se encontraron rankings.",
    gachaHeader: "§6§l=== Resultados Gacha (x{n}) ===",
    gachaSummary: "§7Monedas: §e{coins}{refund}  §7|  SSR asegurado: §d{pity}",
    gachaRefundInline: " §7(Reembolso +{v})",
    noCoinsChat: "§c[Gacha] ¡Monedas insuficientes! (Necesitas: {cost} / Tienes: {coins})",
    noCoinsBar: "§c¡Faltan monedas! ({coins}/{cost})",
    ssrTitle: "§6§l★ SSR GET! ★",
    newSsrElem: "§6§l[SSR NUEVO ELEMENTO] §e[{label} - {name}]§r§7 (tag: {id}_a / /function role_{id})",
    newSrElem: "§d§l[NUEVO ELEMENTO] §b[{label} - {name}]§r§7 (tag: {id}_a / /function role_{id})",
    passiveNew: "{r} §aNUEVA §f{name} Nv1 §7({desc}){eq}",
    passiveAutoEq: " §e[Equipada]",
    passiveLvUp: "{r} §e¡NvUP! §f{name} Nv{from}→Nv{to}",
    passiveMaxRefund: "{r} §7{name} (MAX dup → +{refund} monedas)",
    coinsGain: "§e+{amt} Monedas §7({reason} / Total: {total})",
    coinsAdded: "§e¡+500 monedas añadidas! (Total: {total})",
    reasonGoodFight: "Buen Combate",
    reasonJoin: "Participación",
    reasonKill: "Baja",
    reasonKillStreak: "Baja + Racha",
    reasonKillBounty: "Baja + ¡Recompensa!",
    killMsg: "§a§l[KILL] §f¡{victim} §aeliminado! §e+\${coins} §7| §aHP y Habilidad restaurados",
    bountyClaim: "§6§l[RECOMPENSA] §f{killer} §edetuvo la racha de §c{victim} §epor +{bounty}!",
    bountyStart: "§c§l[RECOMPENSA] §f¡{killer} §elleva 3 bajas! (+150 monedas)",
    rankUpMsg: "§e§l[¡RANGO SUBIDO!] §f{tag} §e! Efecto '{fx}' desbloqueado!",
    rankUpTitle: "§e§lRANK UP! {tag}",
    rankUpSub: "§dEfecto: {fx}",
    streakSub: "§f¡{victim} eliminado! §e+\${coins}",
    streak5: "§e§lUNSTOPPABLE! (Racha {n})",
  },
};

const PASSIVE_I18N = {
  swift_start:   { en: ["Swift Start", "Brief Speed I on skill cast"], zh: ["疾风起手", "释放技能时获得短暂速度I"], ko: ["질풍의 시작", "스킬 시전 시 짧은 속도 I"], es: ["Inicio Veloz", "Velocidad I breve al usar habilidad"] },
  iron_heart:    { en: ["Iron Guard", "Faster sneak-heal startup"], zh: ["铁壁架势", "潜行回血启动更快"], ko: ["철벽의 태세", "웅크리기 회복 시작 단축"], es: ["Guardia Férrea", "Curación al agacharse más rápida"] },
  combo_edge:    { en: ["Combo Instinct", "Longer RUSH speed on 5-combo"], zh: ["连击直觉", "5连击RUSH加速延长"], ko: ["연격의 감각", "5콤보 RUSH 가속 연장"], es: ["Instinto Combo", "RUSH más largo en 5 combos"] },
  vampiric_edge: { en: ["Victor's Surge", "Absorption & Regen on kill"], zh: ["胜者余韵", "击杀获得吸收心与再生"], ko: ["승자의 여운", "처치 시 흡수 하트 및 재생"], es: ["Ímpetu Victorioso", "Absorción y regeneración al eliminar"] },
  bounty_hunter: { en: ["Bounty Hunter", "More coins (+15–60%)"], zh: ["赏金猎人", "获得金币提升(+15~60%)"], ko: ["현상금 사냥꾼", "코인 획득량 증가(+15~60%)"], es: ["Cazarrecompensas", "Más monedas (+15–60%)"] },
  ult_charger:   { en: ["Ult Insight", "5-combo reduces Ult CD"], zh: ["奥义灵感", "每5连击缩短奥义CD"], ko: ["궁극기의 섬광", "5콤보마다 궁극기 쿨 감소"], es: ["Visión Definitiva", "5 combos reducen enfriamiento Ult"] },
  crit_master:   { en: ["Crit Mastery", "Stronger CRIT hits"], zh: ["会心极意", "暴击伤害提升"], ko: ["치명의 극의", "치명타(CRIT) 피해 증가"], es: ["Maestría Crítica", "Golpes CRIT más fuertes"] },
  quick_step:    { en: ["Fleet Breath", "Speed II right after a kill"], zh: ["瞬步呼吸", "击杀后立即获得速度II"], ko: ["순보의 호흡", "처치 직후 속도 II 부여"], es: ["Paso Ligero", "Velocidad II tras eliminar"] },
};

const RANK_I18N = {
  apprentice:        { en: ["Apprentice", "§7[Apprentice]"], zh: ["见习", "§7[见习]"], ko: ["견습", "§7[견습]"], es: ["Aprendiz", "§7[Aprendiz]"] },
  challenger:        { en: ["Challenger", "§a[Challenger]"], zh: ["挑战者", "§a[挑战者]"], ko: ["도전자", "§a[도전자]"], es: ["Retador", "§a[Retador]"] },
  adept:             { en: ["Adept", "§b[Adept]"], zh: ["熟练者", "§b[熟练者]"], ko: ["숙련자", "§b[숙련자]"], es: ["Adepto", "§b[Adepto]"] },
  elite:             { en: ["Elite", "§d[Elite]"], zh: ["精锐", "§d[精锐]"], ko: ["정예", "§d[정예]"], es: ["Élite", "§d[Élite]"] },
  master:            { en: ["Master", "§6[Master]"], zh: ["大师", "§6[大师]"], ko: ["달인", "§6[달인]"], es: ["Maestro", "§6[Maestro]"] },
  overlord:          { en: ["Overlord", "§c§l[Overlord]"], zh: ["霸王", "§c§l[霸王]"], ko: ["패왕", "§c§l[패왕]"], es: ["Soberano", "§c§l[Soberano]"] },
  combustion_master: { en: ["Combustion Lord", "§4§l[Combustion]"], zh: ["爆炎霸主", "§4§l[爆炎霸主]"], ko: ["폭염의 패자", "§4§l[폭염의 패자]"], es: ["Señor Explosivo", "§4§l[Explosión]"] },
  avatar_master:     { en: ["Avatar Apex", "§b§l[Avatar]"], zh: ["轮回之极", "§b§l[轮回之极]"], ko: ["윤회의 극의", "§b§l[윤회의 극의]"], es: ["Cima Avatar", "§b§l[Avatar]"] },
  spirit_master:     { en: ["Spirit Guide", "§d§l[Spirit]"], zh: ["灵界导师", "§d§l[灵界导师]"], ko: ["영계의 인도자", "§d§l[영계의 인도자]"], es: ["Guía Espiritual", "§d§l[Espíritu]"] },
  cosmic_master:     { en: ["Cosmic God", "§6§l[Cosmic]"], zh: ["星神化身", "§6§l[星神化身]"], ko: ["성신의 화신", "§6§l[성신의 화신]"], es: ["Dios Cósmico", "§6§l[Cósmico]"] },
};

const KILL_FX_I18N = {
  none:       { en: "None (OFF)", zh: "无（OFF）", ko: "없음 (OFF)", es: "Ninguno (OFF)" },
  auto:       { en: "Rank Auto", zh: "段位自动", ko: "랭크 자동", es: "Automático" },
  heart:      { en: "Hearts", zh: "爱心", ko: "하트", es: "Corazones" },
  flame:      { en: "Flame Bloom", zh: "炎花", ko: "불꽃", es: "Llama" },
  spark:      { en: "Azure Spark", zh: "苍雷火花", ko: "청뢰 스파크", es: "Chispa Azul" },
  happy:      { en: "Emerald Gleam", zh: "翠闪", ko: "비취 섬광", es: "Destello Verde" },
  totem:      { en: "Golden Totem", zh: "黄金图腾", ko: "황금 토템", es: "Tótem Dorado" },
  overlord:   { en: "Overlord Burst", zh: "霸王光岚", ko: "패왕의 광풍", es: "Tormenta Soberana" },
  combustion: { en: "Combustion Flash", zh: "第三只眼爆闪", ko: "폭염 섬광", es: "Destello Ígneo" },
  endrod:     { en: "Avatar Radiance", zh: "四元素神光", ko: "사원소 신광", es: "Luz Elemental" },
  spirit:     { en: "Spirit Harmony", zh: "和谐灵光", ko: "조화의 영광", es: "Luz Armónica" },
  cosmic:     { en: "Cosmic Supernova", zh: "七轮超新星", ko: "칠륜 초신성", es: "Supernova Cósmica" },
  water:      { en: "Water Splash", zh: "水花爆发", ko: "물보라", es: "Salpicadura" },
  lava:       { en: "Lava Burst", zh: "岩浆飞溅", ko: "용암 튀김", es: "Lava" },
  note:       { en: "Note Symphony", zh: "音符交响", ko: "음표 교향곡", es: "Notas" },
  portal:     { en: "Eclipse Portal", zh: "星霜传送门", ko: "성상 포털", es: "Portal Eclipse" },
};

const AURA_FX_I18N = {
  none:        { en: "None (OFF)", zh: "无（OFF）", ko: "없음 (OFF)", es: "Ninguno (OFF)" },
  auto:        { en: "Rank Auto", zh: "段位自动", ko: "랭크 자동", es: "Automático" },
  water:       { en: "Water Splash", zh: "水花", ko: "물보라", es: "Agua" },
  flame:       { en: "Flame Aura", zh: "火焰光环", ko: "화염 오라", es: "Aura de Fuego" },
  endrod:      { en: "Starlight", zh: "白光星屑", ko: "별빛", es: "Luz Estelar" },
  heart:       { en: "Hearts", zh: "爱心", ko: "하트", es: "Corazones" },
  happy:       { en: "Emerald Sparkle", zh: "翠光", ko: "비취 반짝임", es: "Brillo Verde" },
  spark:       { en: "Sparks", zh: "火花", ko: "스파크", es: "Chispas" },
  lava:        { en: "Lava Ember", zh: "岩浆粒", ko: "용암 불티", es: "Brasas" },
  note:        { en: "Music Notes", zh: "音符光环", ko: "음표 오라", es: "Notas Musicales" },
  smoke:       { en: "Mist Smoke", zh: "雾烟", ko: "안개 연기", es: "Humo" },
  white_smoke: { en: "White Mist", zh: "白雾", ko: "백무 오라", es: "Niebla Blanca" },
  redstone:    { en: "Crimson Dust", zh: "红尘", ko: "홍진 오라", es: "Polvo Carmesí" },
};

const ELEMENT_I18N = {
  fire:       { en: ["Fire", "Blazing Array"], zh: ["火", "烈火阵"], ko: ["화", "열화의 진"], es: ["Fuego", "Matriz Ígnea"] },
  water:      { en: ["Water", "Frost Vortex"], zh: ["水", "苍冰涡"], ko: ["수", "창빙의 소용돌이"], es: ["Agua", "Vórtice Helado"] },
  earth:      { en: ["Earth", "Ironstone Fist"], zh: ["土", "岩钢拳"], ko: ["토", "암강의 주먹"], es: ["Tierra", "Puño de Roca"] },
  air:        { en: ["Air", "Cyclone Dance"], zh: ["风", "旋风舞"], ko: ["풍", "선풍의 춤"], es: ["Aire", "Danza Ciclón"] },
  lightning:  { en: ["Lightning", "Violet Lance"], zh: ["雷", "紫电枪"], ko: ["뇌", "자전의 창"], es: ["Rayo", "Lanza Violeta"] },
  magma:      { en: ["Magma", "Lava Flow"], zh: ["熔岩", "炽焰流"], ko: ["용암", "용암류"], es: ["Magma", "Flujo de Lava"] },
  metal:      { en: ["Metal", "Steel Thread"], zh: ["钢铁", "钢丝阵"], ko: ["강철", "강사의 진"], es: ["Metal", "Hilos de Acero"] },
  blood:      { en: ["Blood", "Crimson Tide"], zh: ["血潮", "猩红阵"], ko: ["혈조", "적월의 진"], es: ["Sangre", "Marea Carmesí"] },
  sand:       { en: ["Sand", "Yellow Sand"], zh: ["砂尘", "黄砂涡"], ko: ["모래", "황사의 소용돌이"], es: ["Arena", "Arena Dorada"] },
  plant:      { en: ["Plant", "Forest Cage"], zh: ["翠藤", "森罗槛"], ko: ["초목", "삼라의 우리"], es: ["Planta", "Jaula Viva"] },
  mist:       { en: ["Mist", "Mist Shadow"], zh: ["雾影", "雾影"], ko: ["무영", "안개 그림자"], es: ["Niebla", "Sombra Niebla"] },
  mirror:     { en: ["Mirror", "Mirror Ward"], zh: ["镜反", "镜反"], ko: ["경반", "거울 반사"], es: ["Espejo", "Reflejo"] },
  sonic:      { en: ["Sonic", "Echo Pulse"], zh: ["音响", "音响"], ko: ["음향", "음향"], es: ["Sónico", "Pulso Eco"] },
  comet:      { en: ["Comet", "Eclipse"], zh: ["星霜", "星霜"], ko: ["성상", "성상"], es: ["Cometa", "Eclipse"] },
  smoke:      { en: ["Sun", "Heat Haze"], zh: ["阳炎", "阳炎"], ko: ["양염", "양염"], es: ["Sol", "Espejismo"] },
  combustion: { en: ["Combustion", "Third Eye"], zh: ["爆炎", "爆炎"], ko: ["폭염", "폭염"], es: ["Explosión", "Tercer Ojo"] },
  avatar:     { en: ["Avatar", "Cycle Apex"], zh: ["轮回", "轮回"], ko: ["윤회", "윤회"], es: ["Avatar", "Cima Elemental"] },
  spirit:     { en: ["Spirit", "Harmonic"], zh: ["灵界", "灵界"], ko: ["영계", "영계"], es: ["Espíritu", "Armonía"] },
  cosmic:     { en: ["Cosmic", "Star God"], zh: ["宇宙", "宇宙"], ko: ["우주", "우주"], es: ["Cósmico", "Estelar"] },
  ice:        { en: ["Ice", "Frost Crystal"], zh: ["冰结", "冰晶"], ko: ["빙결", "빙정"], es: ["Hielo", "Cristal Helado"] },
  gravity:    { en: ["Gravity", "Black Star"], zh: ["重力", "黑星"], ko: ["중력", "흑성"], es: ["Gravedad", "Estrella Negra"] },
  void:       { en: ["Void", "Event Horizon"], zh: ["虚空", "虚无"], ko: ["공허", "사건의 지평선"], es: ["Vacío", "Horizonte"] },
  poison:     { en: ["Poison", "Venom Mist"], zh: ["瘴气", "剧毒"], ko: ["장기", "맹독"], es: ["Veneno", "Niebla Tóxica"] },
  crystal:    { en: ["Crystal", "Prism"], zh: ["晶辉", "万华晶"], ko: ["정휘", "만화정"], es: ["Cristal", "Prisma"] },
};

function getPlayerLang(player) {
  if (!player) return "ja";
  if (playerLangCache.has(player.id)) {
    return playerLangCache.get(player.id);
  }
  try {
    const val = player.getDynamicProperty("ec_lang");
    if (typeof val === "string" && LANG_SET.has(val)) {
      playerLangCache.set(player.id, val);
      return val;
    }
  } catch {
    // 無視
  }
  playerLangCache.set(player.id, "ja");
  return "ja";
}

function setPlayerLang(player, langId) {
  const safe = LANG_SET.has(langId) ? langId : "ja";
  playerLangCache.set(player.id, safe);
  try {
    player.setDynamicProperty("ec_lang", safe);
  } catch {
    // 無視
  }
  refreshPlayerItemLores(player, safe);
  const opt = LANG_OPTIONS.find((o) => o.id === safe) || LANG_OPTIONS[0];
  try {
    player.playSound("random.orb", { volume: 0.6, pitch: 1.45 });
    player.sendMessage(tr(safe, "langSavedMsg", { v: opt.label }));
  } catch {
    // 無視
  }
  setHeldActionBar(player, tr(safe, "langSavedBar", { v: opt.short }), 1800, 2);
}

function getLangLabel(langId) {
  const opt = LANG_OPTIONS.find((o) => o.id === langId);
  return opt ? opt.short : "日本語";
}

function tr(lang, key, vars) {
  const dict = I18N_UI[lang] || I18N_UI.ja;
  let out = dict[key] ?? I18N_UI.ja[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      out = out.split("{" + k + "}").join(String(v));
    }
  }
  return out;
}

function localizePassive(pv, lang) {
  if (!pv) return { name: "", desc: "" };
  const row = PASSIVE_I18N[pv.id] && PASSIVE_I18N[pv.id][lang];
  if (row) return { name: row[0], desc: row[1] };
  return { name: pv.name, desc: pv.desc };
}

function localizeRank(tier, lang) {
  if (!tier) return { label: "", tag: "" };
  const row = RANK_I18N[tier.id] && RANK_I18N[tier.id][lang];
  if (row) return { label: row[0], tag: row[1] };
  return { label: tier.label, tag: tier.tag };
}

function localizePresetName(table, preset, lang) {
  if (!preset) return "";
  const row = table[preset.id] && table[preset.id][lang];
  return row || preset.name;
}

function localizeElement(roleTag, role, lang) {
  const row = ELEMENT_I18N[roleTag] && ELEMENT_I18N[roleTag][lang];
  if (row) return { label: row[0], nameJa: row[1] };
  return { label: role ? role.label : roleTag, nameJa: role ? role.nameJa : roleTag };
}

function getLocalizedPrefixLabel(pref, lang) {
  if (!pref) return tr(lang, "noneLabel");
  if (pref.mode === "none") return tr(lang, "noneLabel");
  if (pref.mode === "custom") return pref.label;
  if (pref.mode.startsWith("tier:")) {
    const id = pref.mode.slice(5);
    const tier = RANK_TIERS.find((t) => t.id === id);
    if (tier) return localizeRank(tier, lang).tag + tr(lang, "manualSuffix");
  }
  const matched = RANK_TIERS.find((t) => t.tag === pref.text);
  if (matched) return localizeRank(matched, lang).tag + tr(lang, "autoSuffix");
  return pref.label;
}

function getLocalizedKillFxLabel(info, lang) {
  if (!info || !info.preset) return tr(lang, "noneLabel");
  const name = localizePresetName(KILL_FX_I18N, info.preset, lang);
  return info.mode === "auto" ? name + tr(lang, "autoSuffix") : name;
}

function getLocalizedAuraFxLabel(info, lang) {
  if (!info || !info.preset) return tr(lang, "noneLabel");
  const name = localizePresetName(AURA_FX_I18N, info.preset, lang);
  return info.mode === "auto" ? name + tr(lang, "autoSuffix") : name;
}

function getPrefixModeInfo(player, kills, tagSet = null) {
  if (playerHasTagFast(player, "ec_pref_none", tagSet)) {
    return { mode: "none", label: "なし（OFF）", text: "" };
  }
  if (playerHasTagFast(player, "ec_pref_custom", tagSet)) {
    const custom = getCustomPrefixText(player);
    if (custom) {
      return { mode: "custom", label: "カスタム: " + custom, text: custom };
    }
    return { mode: "none", label: "なし（OFF）", text: "" };
  }
  for (const tier of RANK_TIERS) {
    if (playerHasTagFast(player, "ec_pref_tier_" + tier.id, tagSet)) {
      return { mode: "tier:" + tier.id, label: tier.tag + " §7(手動)", text: tier.tag };
    }
  }
  const autoTier = getRankTierForKills(kills);
  return { mode: "auto", label: autoTier.tag + " §7(自動)", text: autoTier.tag };
}

function clearPrefixTags(player) {
  for (const tag of ["ec_pref_none", "ec_pref_auto", "ec_pref_custom"]) {
    try {
      if (player.hasTag(tag)) player.removeTag(tag);
    } catch {}
  }
  for (const tier of RANK_TIERS) {
    try {
      if (player.hasTag("ec_pref_tier_" + tier.id)) player.removeTag("ec_pref_tier_" + tier.id);
    } catch {}
  }
}

function applyPlayerNameTag(player, kills, tagSet = null) {
  if (!player || !player.isValid()) return;
  const info = getPrefixModeInfo(player, kills, tagSet);
  const desired = info.text ? info.text + " §r" + player.name : player.name;
  try {
    if (player.nameTag !== desired) {
      player.nameTag = desired;
    }
  } catch {
    // 無視
  }
}

function setPrefixMode(player, mode, customText = "") {
  clearPrefixTags(player);
  try {
    if (mode === "none") {
      player.addTag("ec_pref_none");
    } else if (mode === "auto") {
      player.addTag("ec_pref_auto");
    } else if (mode === "custom") {
      const cleaned = setCustomPrefixText(player, customText);
      if (cleaned) {
        player.addTag("ec_pref_custom");
      } else {
        player.addTag("ec_pref_none");
      }
    } else if (mode.startsWith("tier:")) {
      player.addTag("ec_pref_tier_" + mode.slice(5));
    }
  } catch {
    // 無視
  }
  const kills = getScore(player, "ec_kills");
  applyPlayerNameTag(player, kills);
  const info = getPrefixModeInfo(player, kills);
  try {
    player.playSound("random.orb", { volume: 0.55, pitch: 1.35 });
    player.sendMessage("§b[称号設定] §f" + (info.text ? info.text + " " + player.name : player.name + " §7(称号なし)"));
  } catch {}
  setHeldActionBar(player, "§b称号: §f" + info.label, 1800, 2);
}

function getSelectedKillEffectInfo(player, kills) {
  for (const preset of KILL_EFFECT_PRESETS) {
    if (preset.id === "auto") continue;
    try {
      if (player.hasTag("ec_killfx_" + preset.id)) {
        return { mode: preset.id, label: preset.name, preset };
      }
    } catch {}
  }
  const autoTier = getSelectedCosmeticTier(player, kills);
  const autoPreset =
    KILL_EFFECT_PRESETS.find((p) => p.id === autoTier.killFx) || KILL_EFFECT_PRESETS[2];
  return { mode: "auto", label: autoPreset.name + " §7(自動)", preset: autoPreset };
}

function setKillEffectMode(player, presetId) {
  for (const preset of KILL_EFFECT_PRESETS) {
    try {
      if (player.hasTag("ec_killfx_" + preset.id)) player.removeTag("ec_killfx_" + preset.id);
    } catch {}
  }
  for (const t of RANK_TIERS) {
    try {
      if (player.hasTag("ec_cos_" + t.id)) player.removeTag("ec_cos_" + t.id);
    } catch {}
  }
  try {
    if (presetId !== "auto") {
      player.addTag("ec_killfx_" + presetId);
    }
  } catch {}
  const kills = getScore(player, "ec_kills");
  const info = getSelectedKillEffectInfo(player, kills);
  if (info.preset && info.preset.particle) {
    spawnKillEffectPreset(player, info.preset, 0.7);
  }
  try {
    player.playSound("random.orb", { volume: 0.55, pitch: 1.35 });
    player.sendMessage("§d[キル演出] §f" + info.label);
  } catch {}
  setHeldActionBar(player, "§dキル演出: §f" + info.label, 1800, 2);
}

function getSelectedAuraEffectInfo(player, kills, tagSet = null) {
  for (const preset of AURA_EFFECT_PRESETS) {
    if (preset.id === "auto") continue;
    if (playerHasTagFast(player, "ec_aura_" + preset.id, tagSet)) {
      return { mode: preset.id, label: preset.name, preset };
    }
  }
  const autoTier = getSelectedCosmeticTier(player, kills, tagSet);
  const autoPreset =
    AURA_EFFECT_PRESETS.find((p) => p.id === autoTier.auraFx) || AURA_EFFECT_PRESETS[0];
  return { mode: "auto", label: autoPreset.name + " §7(自動)", preset: autoPreset };
}

function setAuraEffectMode(player, presetId) {
  for (const preset of AURA_EFFECT_PRESETS) {
    try {
      if (player.hasTag("ec_aura_" + preset.id)) player.removeTag("ec_aura_" + preset.id);
    } catch {}
  }
  try {
    if (presetId !== "auto") {
      player.addTag("ec_aura_" + presetId);
    }
  } catch {}
  const kills = getScore(player, "ec_kills");
  const info = getSelectedAuraEffectInfo(player, kills);
  if (info.preset && info.preset.particle) {
    for (let i = 0; i < 4; i++) {
      spawnParticleBudgeted(player.dimension, info.preset.particle, {
        x: player.location.x + (Math.random() - 0.5) * 0.9,
        y: player.location.y + 0.3 + Math.random() * 0.9,
        z: player.location.z + (Math.random() - 0.5) * 0.9,
      });
    }
  }
  try {
    player.playSound("random.orb", { volume: 0.55, pitch: 1.4 });
    player.sendMessage("§a[自身パーティクル] §f" + info.label);
  } catch {}
  setHeldActionBar(player, "§a自身パーティクル: §f" + info.label, 1800, 2);
}

function grantCoins(player, baseAmount, reason = "") {
  if (!player || !player.isValid() || baseAmount <= 0) return 0;
  const bhLv = getEquippedPassiveLevel(player, "bounty_hunter");
  const feverMult = activeWorldEvent && activeWorldEvent.id === "coin_fever" ? 2 : 1;
  const mult = (1 + bhLv * 0.15) * feverMult;
  const amount = Math.round(baseAmount * mult);
  const total = addScore(player, "ec_coins", amount);
  if (reason) {
    const lang = getPlayerLang(player);
    try {
      const displayReason = feverMult > 1 ? reason + " §6(×2!)" : reason;
      player.sendMessage(tr(lang, "coinsGain", { amt: amount, reason: displayReason, total }));
    } catch {
      // 無視
    }
  }
  return amount;
}

function spawnKillEffectPreset(killer, preset, scale = 1.0) {
  if (!killer || !killer.isValid() || !preset || !preset.particle || preset.count <= 0) return;
  const count = Math.min(8, Math.max(4, Math.round(preset.count * scale)));
  for (let i = 0; i < count; i++) {
    spawnParticleBudgeted(killer.dimension, preset.particle, {
      x: killer.location.x + (Math.random() - 0.5) * 1.6,
      y: killer.location.y + 1.0 + Math.random() * 1.2,
      z: killer.location.z + (Math.random() - 0.5) * 1.6,
    });
  }
  if (preset.ringParticle) {
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      spawnParticleBudgeted(killer.dimension, preset.ringParticle, {
        x: killer.location.x + Math.cos(ang) * 1.6,
        y: killer.location.y + 0.6,
        z: killer.location.z + Math.sin(ang) * 1.6,
      });
    }
  }
}

function spawnRankKillEffect(killer, kills) {
  const info = getSelectedKillEffectInfo(killer, kills);
  if (!info || !info.preset || info.preset.id === "none" || !info.preset.particle) return;
  spawnKillEffectPreset(killer, info.preset, 1.0);
}

function pickOneGachaReward(player, lang = "ja") {
  const pity = getScore(player, "ec_pity");
  let rarity = "R";
  if (pity >= GACHA_PITY_MAX - 1) {
    rarity = "SSR";
  } else {
    // 全体的にレア排出率をやや抑えめ調整: SSR 5% / SR 20% / R 75%
    const roll = Math.random();
    if (roll < 0.05) rarity = "SSR";
    else if (roll < 0.25) rarity = "SR";
    else rarity = "R";
  }

  addScore(player, "ec_pulls", 1);
  if (rarity === "SSR") {
    setScore(player, "ec_pity", 0);
  } else {
    addScore(player, "ec_pity", 1);
  }

  // SSR枠では未解放の特殊5属性（霧影・鏡反・音響・星霜・陽炎）を60%で排出！
  if (rarity === "SSR") {
    const lockedSsr = SSR_UNLOCKABLE_ELEMENTS.filter((id) => !isElementUnlocked(player, id));
    if (lockedSsr.length > 0 && Math.random() < 0.6) {
      const pickedId = lockedSsr[Math.floor(Math.random() * lockedSsr.length)];
      unlockElement(player, pickedId);
      const role = ROLE_CONFIG[pickedId];
      const eLoc = localizeElement(pickedId, role, lang);
      return {
        rarity: "SSR",
        isNewElement: true,
        refund: 0,
        line: tr(lang, "newSsrElem", { label: eLoc.label, name: eLoc.nameJa, id: pickedId }),
      };
    }
  }

  // SR枠では未解放の追加5属性を60%で排出！
  if (rarity === "SR") {
    const lockedElems = SR_UNLOCKABLE_ELEMENTS.filter((id) => !isElementUnlocked(player, id));
    if (lockedElems.length > 0 && Math.random() < 0.6) {
      const pickedId = lockedElems[Math.floor(Math.random() * lockedElems.length)];
      unlockElement(player, pickedId);
      const role = ROLE_CONFIG[pickedId];
      const eLoc = localizeElement(pickedId, role, lang);
      return {
        rarity: "SR",
        isNewElement: true,
        refund: 0,
        line: tr(lang, "newSrElem", { label: eLoc.label, name: eLoc.nameJa, id: pickedId }),
      };
    }
  }

  // パッシブ抽選
  const pool = PASSIVE_LIST.filter((pv) => pv.rarity === rarity);
  const picked = pool[Math.floor(Math.random() * pool.length)];
  const pLoc = localizePassive(picked, lang);
  const curLv = getPassiveLevel(player, picked.id);

  if (curLv === 0) {
    setPassiveLevel(player, picked.id, 1);
    const autoEq = !getEquippedPassiveId(player);
    if (autoEq) {
      setEquippedPassiveId(player, picked.id);
    }
    const rTag = rarity === "SSR" ? "§6§l[SSR]" : rarity === "SR" ? "§b[SR]" : "§7[R]";
    return {
      rarity,
      isNewElement: false,
      refund: 0,
      line: tr(lang, "passiveNew", {
        r: rTag,
        name: pLoc.name,
        desc: pLoc.desc,
        eq: autoEq ? tr(lang, "passiveAutoEq") : "",
      }),
    };
  }
  if (curLv < MAX_PASSIVE_LEVEL) {
    const nextLv = curLv + 1;
    setPassiveLevel(player, picked.id, nextLv);
    const rTag = rarity === "SSR" ? "§6§l[SSR]" : rarity === "SR" ? "§b[SR]" : "§7[R]";
    return {
      rarity,
      isNewElement: false,
      refund: 0,
      line: tr(lang, "passiveLvUp", { r: rTag, name: pLoc.name, from: curLv, to: nextLv }),
    };
  }

  const refund = rarity === "SSR" ? 100 : rarity === "SR" ? 60 : 35;
  addScore(player, "ec_coins", refund);
  const rTag = rarity === "SSR" ? "§6§l[SSR]" : rarity === "SR" ? "§b[SR]" : "§7[R]";
  return {
    rarity,
    isNewElement: false,
    refund,
    line: tr(lang, "passiveMaxRefund", { r: rTag, name: pLoc.name, refund }),
  };
}

function runGachaPull(player, count = 1) {
  if (!player || !player.isValid()) return { ok: false, reason: "invalid" };
  const lang = getPlayerLang(player);
  const cost = count === 10 ? GACHA_COST_TEN : GACHA_COST_SINGLE * count;
  const coins = getScore(player, "ec_coins");
  if (coins < cost) {
    try {
      player.playSound("note.bass", { volume: 0.6, pitch: 0.7 });
      player.sendMessage(tr(lang, "noCoinsChat", { cost, coins }));
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "noCoinsBar", { coins, cost }), 1600, 3);
    return { ok: false, reason: "coins", cost, coins };
  }

  setScore(player, "ec_coins", coins - cost);
  const results = [];
  let hasSsr = false;
  let hasSrOrNew = false;
  let totalRefund = 0;
  for (let i = 0; i < count; i++) {
    const res = pickOneGachaReward(player, lang);
    results.push(res);
    if (res.rarity === "SSR") hasSsr = true;
    if (res.rarity === "SR" || res.isNewElement) hasSrOrNew = true;
    totalRefund += res.refund;
  }

  const afterCoins = getScore(player, "ec_coins");
  const afterPity = getScore(player, "ec_pity");
  try {
    player.sendMessage(tr(lang, "gachaHeader", { n: count }));
    for (const r of results) {
      player.sendMessage(" " + r.line);
    }
    player.sendMessage(
      tr(lang, "gachaSummary", {
        coins: afterCoins,
        refund: totalRefund > 0 ? tr(lang, "gachaRefundInline", { v: totalRefund }) : "",
        pity: GACHA_PITY_MAX - afterPity,
      })
    );
  } catch {
    // 無視
  }

  if (hasSsr) {
    try {
      player.playSound("random.levelup", { volume: 0.95, pitch: 1.4 });
      player.onScreenDisplay.setTitle(tr(lang, "ssrTitle"), {
        subtitle: results.find((r) => r.rarity === "SSR")?.line ?? "",
        fadeInDuration: 3,
        stayDuration: 30,
        fadeOutDuration: 10,
      });
    } catch {
      // 無視
    }
    for (let i = 0; i < 8; i++) {
      spawnParticleBudgeted(player.dimension, "minecraft:totem_particle", {
        x: player.location.x + (Math.random() - 0.5) * 1.8,
        y: player.location.y + 1.0 + Math.random() * 1.2,
        z: player.location.z + (Math.random() - 0.5) * 1.8,
      });
    }
  } else if (hasSrOrNew) {
    try {
      player.playSound("note.pling", { volume: 0.75, pitch: 1.45 });
    } catch {
      // 無視
    }
    setHeldActionBar(player, results.find((r) => r.isNewElement || r.rarity === "SR").line, 2600, 3);
  } else {
    try {
      player.playSound("random.orb", { volume: 0.6, pitch: 1.25 });
    } catch {
      // 無視
    }
    setHeldActionBar(player, results[0].line, 2000, 3);
  }
  return { ok: true, count, results, afterCoins, afterPity, totalRefund };
}

function showPlayerProfile(player) {
  if (!player || !player.isValid()) return;
  syncKillUnlocks(player, true);
  const coins = getScore(player, "ec_coins");
  const kills = getScore(player, "ec_kills");
  const pity = getScore(player, "ec_pity");
  const rank = getRankTierForKills(kills);
  const nextRank = getNextRankTierForKills(kills);
  const pref = getPrefixModeInfo(player, kills);
  const killFx = getSelectedKillEffectInfo(player, kills);
  const auraFx = getSelectedAuraEffectInfo(player, kills);
  const eqId = getEquippedPassiveId(player);
  const eqLv = eqId ? getPassiveLevel(player, eqId) : 0;
  const unlockedExtras = UNLOCKABLE_ELEMENTS.filter((id) => isElementUnlocked(player, id))
    .map((id) => ROLE_CONFIG[id]?.label ?? id);

  try {
    player.sendMessage("§e§l=== 戦績＆育成プロフィール ===");
    player.sendMessage("§fランク: " + rank.tag + " §7(累計 " + kills + " キル" + (nextRank ? " / 次まであと " + (nextRank.minKills - kills) + " キル" : " / 最高ランク!") + ")");
    player.sendMessage("§f名前の左側（称号）: §b" + pref.label);
    player.sendMessage("§f所持コイン: §e" + coins + "  §7|  SSR天井まで: §d" + (GACHA_PITY_MAX - pity) + "回");
    player.sendMessage("§f解放済み追加属性: §b" + (unlockedExtras.length > 0 ? unlockedExtras.join(" / ") : "なし（ガチャで解放！）"));
    player.sendMessage("§f装備パッシブ: §a" + (eqId ? PASSIVE_BY_ID[eqId].name + " Lv" + eqLv + "/" + MAX_PASSIVE_LEVEL + " (" + PASSIVE_BY_ID[eqId].desc + ")" : "未装備（ガチャで入手！）"));
    player.sendMessage("§fキル演出: §d" + killFx.label + "  §7|  §f自身パーティクル: §a" + auraFx.label);
    player.sendMessage("§7ガチャ: /function gacha_menu  |  見た目・称号設定: /function cosmetic_menu");
  } catch {
    // 無視
  }
}

function cycleEquippedPassive(player) {
  const owned = PASSIVE_LIST.filter((pv) => getPassiveLevel(player, pv.id) > 0);
  if (owned.length === 0) {
    try {
      player.sendMessage("§cまだパッシブを持っていません！ /function gacha で入手しよう！");
    } catch {
      // 無視
    }
    return;
  }
  const curId = getEquippedPassiveId(player);
  const curIdx = owned.findIndex((pv) => pv.id === curId);
  const next = owned[(curIdx + 1) % owned.length];
  const lv = getPassiveLevel(player, next.id);
  setEquippedPassiveId(player, next.id);
  try {
    player.playSound("random.orb", { volume: 0.55, pitch: 1.5 });
    player.sendMessage("§a[パッシブ切替] §f" + next.name + " Lv" + lv + "/" + MAX_PASSIVE_LEVEL + " §7(" + next.desc + ")");
  } catch {
    // 無視
  }
  setHeldActionBar(player, "§aパッシブ: §f" + next.name + " Lv" + lv, 1800, 2);
}

function cycleCosmeticTier(player) {
  const kills = getScore(player, "ec_kills");
  const cur = getSelectedKillEffectInfo(player, kills);
  const curIdx = KILL_EFFECT_PRESETS.findIndex((p) => p.id === cur.mode);
  const next = KILL_EFFECT_PRESETS[(curIdx + 1) % KILL_EFFECT_PRESETS.length];
  setKillEffectMode(player, next.id);
}

function unlockAllElementsForPlayer(player) {
  for (const id of UNLOCKABLE_ELEMENTS) {
    unlockElement(player, id);
  }
  try {
    player.playSound("random.levelup", { volume: 0.75, pitch: 1.3 });
    player.sendMessage("§b[全属性解放] 追加19属性（SR5・SSR5・カカシ5・キル解放4）をすべて解放しました！（tag: *_a 付与）");
  } catch {
    // 無視
  }
}

/**
 * ActionFormData を安全に表示します（UserBusy時は数ティック待って自動リトライ）
 */
function showFormSafe(player, form, onSubmit, attempt = 0) {
  if (!player || !player.isValid()) return;
  try {
    form.show(player).then((res) => {
      if (!player.isValid()) return;
      if (res.canceled) {
        if (res.cancelationReason === "UserBusy" && attempt < 3) {
          system.runTimeout(() => showFormSafe(player, form, onSubmit, attempt + 1), 4);
        }
        return;
      }
      if (typeof res.selection === "number") {
        onSubmit(res.selection);
      }
    }).catch(() => {
      // 非対応環境・フォーム閉じ時などは無視
    });
  } catch {
    // 無視
  }
}

function showModalFormSafe(player, form, onSubmit, attempt = 0) {
  if (!player || !player.isValid()) return;
  try {
    form.show(player).then((res) => {
      if (!player.isValid()) return;
      if (res.canceled) {
        if (res.cancelationReason === "UserBusy" && attempt < 3) {
          system.runTimeout(() => showModalFormSafe(player, form, onSubmit, attempt + 1), 4);
        }
        return;
      }
      if (Array.isArray(res.formValues)) {
        onSubmit(res.formValues);
      }
    }).catch(() => {
      // 無視
    });
  } catch {
    // 無視
  }
}

function setCosmeticTierById(player, tierId) {
  const target = RANK_TIERS.find((t) => t.id === tierId);
  if (!target) return;
  setKillEffectMode(player, target.killFx);
}

function openLanguageMenu(player) {
  if (!player || !player.isValid()) return;
  const curLang = getPlayerLang(player);
  const curOpt = LANG_OPTIONS.find((o) => o.id === curLang) || LANG_OPTIONS[0];
  const form = new ActionFormData()
    .title(tr(curLang, "langTitle"))
    .body(tr(curLang, "langBody", { v: curOpt.label }));

  for (const opt of LANG_OPTIONS) {
    const isCur = opt.id === curLang;
    const langIcon = "textures/ui/ec_icon_lang_" + opt.id;
    form.button((isCur ? "§e§l" + tr(curLang, "selectedTag") : "§f") + opt.label, langIcon);
  }
  const closeText =
    curLang === "en"
      ? "§7Close"
      : curLang === "zh"
      ? "§7关闭"
      : curLang === "ko"
      ? "§7닫기"
      : curLang === "es"
      ? "§7Cerrar"
      : "§7閉じる";
  form.button(closeText, "textures/ui/ec_icon_close");

  showFormSafe(player, form, (sel) => {
    if (sel >= 0 && sel < LANG_OPTIONS.length) {
      setPlayerLang(player, LANG_OPTIONS[sel].id);
      openLanguageMenu(player);
    }
  });
}

function openGachaResultMenu(player, pullOutcome, notice = "") {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const coins = getScore(player, "ec_coins");
  const pity = getScore(player, "ec_pity");
  let body = "";
  if (notice) {
    body += notice + "\\n\\n";
  } else if (pullOutcome && pullOutcome.ok) {
    body += tr(lang, "pullResultHead", { n: pullOutcome.count }) + "\\n";
    for (const r of pullOutcome.results) {
      body += "・" + r.line + "\\n";
    }
    body += "\\n" + tr(lang, "afterCoins", { v: pullOutcome.afterCoins });
    if (pullOutcome.totalRefund > 0) {
      body += tr(lang, "refund", { v: pullOutcome.totalRefund });
    }
    body += "\\n" + tr(lang, "pityShort", { v: GACHA_PITY_MAX - pullOutcome.afterPity });
  } else if (pullOutcome && pullOutcome.reason === "coins") {
    body += tr(lang, "noCoins", { cost: pullOutcome.cost, coins: pullOutcome.coins });
  } else {
    body += tr(lang, "coins", { v: coins }) + "\\n" + tr(lang, "pityShort", { v: GACHA_PITY_MAX - pity });
  }

  const form = new ActionFormData()
    .title(tr(lang, "gachaResultTitle"))
    .body(body)
    .button(tr(lang, "btnAgain1"), "textures/ui/ec_icon_pull1")
    .button(tr(lang, "btnPull10"), "textures/ui/ec_icon_pull10")
    .button(tr(lang, "btnPassive"), "textures/ui/ec_icon_passive")
    .button(tr(lang, "btnBackMain"), "textures/ui/ec_icon_back");

  showFormSafe(player, form, (sel) => {
    if (sel === 0) {
      openGachaResultMenu(player, runGachaPull(player, 1));
    } else if (sel === 1) {
      openGachaResultMenu(player, runGachaPull(player, 10));
    } else if (sel === 2) {
      openPassiveMenu(player);
    } else {
      openGachaMenu(player);
    }
  });
}

function openPassiveMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const eqId = getEquippedPassiveId(player);
  const eqLv = eqId ? getPassiveLevel(player, eqId) : 0;
  const owned = PASSIVE_LIST.filter((pv) => getPassiveLevel(player, pv.id) > 0);

  let body = tr(lang, "currentEquip");
  if (eqId && PASSIVE_BY_ID[eqId]) {
    const loc = localizePassive(PASSIVE_BY_ID[eqId], lang);
    body += "§a" + loc.name + " Lv" + eqLv + "/" + MAX_PASSIVE_LEVEL + "\\n§7" + loc.desc;
  } else {
    body += tr(lang, "unequipped");
  }
  body += "\\n" + tr(lang, "ownedPassives", { a: owned.length, b: PASSIVE_LIST.length });
  body += "\\n" + tr(lang, "passiveHint");

  const form = new ActionFormData()
    .title(tr(lang, "passiveTitle"))
    .body(body);

  const actions = [];
  if (eqId) {
    form.button(tr(lang, "btnUnequip"), "textures/ui/ec_icon_all_off");
    actions.push({ type: "unequip" });
  }

  for (const pv of owned) {
    const lv = getPassiveLevel(player, pv.id);
    const isEq = pv.id === eqId;
    const loc = localizePassive(pv, lang);
    const rTag = pv.rarity === "SSR" ? "§6[SSR]" : pv.rarity === "SR" ? "§b[SR]" : "§7[R]";
    const pvIcon = isEq
      ? "textures/ui/ec_icon_check"
      : pv.rarity === "SSR"
      ? "textures/ui/ec_icon_pull10"
      : pv.rarity === "SR"
      ? "textures/ui/ec_icon_pull1"
      : "textures/ui/ec_icon_passive";
    const label = isEq
      ? tr(lang, "equippedTag") + rTag + " §f" + loc.name + " Lv" + lv + "/" + MAX_PASSIVE_LEVEL + "\\n§7" + loc.desc
      : rTag + " §f" + loc.name + " Lv" + lv + "/" + MAX_PASSIVE_LEVEL + "\\n§7" + loc.desc;
    form.button(label, pvIcon);
    actions.push({ type: isEq ? "unequip" : "equip", passive: pv, lv });
  }

  if (owned.length === 0) {
    form.button(tr(lang, "btnGoGacha"), "textures/ui/ec_icon_pull1");
    actions.push({ type: "goto_gacha" });
  }

  form.button(tr(lang, "btnBack"), "textures/ui/ec_icon_back");
  actions.push({ type: "back" });

  showFormSafe(player, form, (sel) => {
    const act = actions[sel];
    if (!act || act.type === "back") {
      openGachaMenu(player);
      return;
    }
    if (act.type === "goto_gacha") {
      openGachaResultMenu(player, runGachaPull(player, 1));
      return;
    }
    if (act.type === "unequip") {
      setEquippedPassiveId(player, null);
      try {
        player.playSound("random.click", { volume: 0.6, pitch: 0.9 });
        player.sendMessage(tr(lang, "passiveUnequipMsg"));
      } catch {
        // 無視
      }
      setHeldActionBar(player, tr(lang, "passiveUnequipBar"), 1500, 2);
      openPassiveMenu(player);
      return;
    }
    if (act.type === "equip") {
      setEquippedPassiveId(player, act.passive.id);
      const loc = localizePassive(act.passive, lang);
      try {
        player.playSound("random.orb", { volume: 0.6, pitch: 1.5 });
        player.sendMessage(tr(lang, "passiveEquipMsg", { name: loc.name, lv: act.lv, max: MAX_PASSIVE_LEVEL, desc: loc.desc }));
      } catch {
        // 無視
      }
      setHeldActionBar(player, tr(lang, "passiveEquipBar", { name: loc.name, lv: act.lv }), 1800, 2);
      openPassiveMenu(player);
    }
  });
}

/**
 * スキル選択・変更専用画面（解放済み属性のみをアイコン付きで表示し、1タップで即変更）
 */
function openSkillSelectMenu(player, returnToGacha = true) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  syncKillUnlocks(player, true);
  const inLobby = player.hasTag("lobby");
  const curRole = resolvePlayerRoleTag(player, activeRoleMap.get(player.id) || null);
  const orderedTags = [
    ...Object.keys(ROLE_CONFIG).filter((t) => BASE_ELEMENT_SET.has(t)),
    ...SR_UNLOCKABLE_ELEMENTS,
    ...SSR_UNLOCKABLE_ELEMENTS,
    ...SCARECROW_UNLOCKABLE_ELEMENTS,
    ...KILL_UNLOCKABLE_ELEMENTS,
  ];
  const uniqueTags = orderedTags.filter((t, idx) => ROLE_CONFIG[t] && orderedTags.indexOf(t) === idx);
  const unlockedTags = uniqueTags.filter((t) => isElementUnlocked(player, t));
  const sortedList = [...unlockedTags].sort((a, b) => (a === curRole ? -1 : b === curRole ? 1 : 0));

  const curLoc = curRole && ROLE_CONFIG[curRole] ? localizeElement(curRole, ROLE_CONFIG[curRole], lang) : null;
  const body =
    tr(lang, "curRole") + (curLoc ? "§e§l" + curLoc.label + " §f" + curLoc.nameJa : tr(lang, "unselected")) + "\\n" +
    tr(lang, "elemUnlockedSummary", { a: unlockedTags.length, b: uniqueTags.length }) + "\\n" +
    (inLobby ? tr(lang, "skillSelectHintLobby") : tr(lang, "skillSelectHintNoLobby"));

  const formTitle = returnToGacha
    ? tr(lang, "skillSelectTitle")
    : lang === "en"
    ? "§a§lKIT SELECT"
    : lang === "zh"
    ? "§a§l职业套装选择 (KIT)"
    : lang === "ko"
    ? "§a§l키트 선택 (KIT)"
    : lang === "es"
    ? "§a§lSELECCIÓN DE KIT"
    : "§a§lキット選択 (KIT)";

  const form = new ActionFormData()
    .title(formTitle)
    .body(body);

  for (const roleTag of sortedList) {
    const role = ROLE_CONFIG[roleTag];
    if (!role) continue;
    const loc = localizeElement(roleTag, role, lang);
    const isCur = curRole === roleTag;
    const rInfo = getElementRankInfo(roleTag);
    const line1 = isCur
      ? "§a§l✔ " + rInfo.color + rInfo.badge + " §f" + loc.label + " " + loc.nameJa
      : rInfo.color + "● " + rInfo.badge + " §f§l" + loc.label + " §7" + loc.nameJa;
    const line2 = isCur
      ? "§a" + tr(lang, "inUseTag").trim() + " §7| §c+" + role.bonusHpHearts + "♥ §7| §f" + role.skillName
      : "§c+" + role.bonusHpHearts + "♥ §7| §f" + role.skillName;
    form.button(line1 + "\\n" + line2, role.skillIcon);
  }
  const closeLabel = returnToGacha
    ? tr(lang, "btnBack")
    : lang === "en"
    ? "§7Close"
    : lang === "zh"
    ? "§7关闭"
    : lang === "ko"
    ? "§7닫기"
    : lang === "es"
    ? "§7Cerrar"
    : "§7閉じる";
  form.button(closeLabel, returnToGacha ? "textures/ui/ec_icon_back" : "textures/ui/ec_icon_close");

  showFormSafe(player, form, (sel) => {
    if (sel < 0 || sel >= sortedList.length) {
      if (returnToGacha) openGachaMenu(player);
      return;
    }
    const targetTag = sortedList[sel];
    const targetRole = ROLE_CONFIG[targetTag];
    if (!targetRole) {
      openSkillSelectMenu(player, returnToGacha);
      return;
    }
    if (!player.hasTag("lobby")) {
      try {
        player.playSound("note.bass", { volume: 0.65, pitch: 0.75 });
        player.sendMessage(tr(lang, "roleChangeLobbyOnlyMsg"));
      } catch {
        // 無視
      }
      openSkillSelectMenu(player, returnToGacha);
      return;
    }
    if (curRole === targetTag) {
      if (returnToGacha) openSkillSelectMenu(player, returnToGacha);
      return;
    }
    for (const oldTag of ROLE_TAG_LIST) {
      try {
        if (player.hasTag(oldTag)) player.removeTag(oldTag);
      } catch {
        // 無視
      }
    }
    try {
      player.addTag(targetTag);
    } catch {
      // 無視
    }
    activeRoleMap.delete(player.id);
    const tLoc = localizeElement(targetTag, targetRole, lang);
    const roleDisp = tLoc.label + "・" + tLoc.nameJa;
    try {
      player.playSound("random.orb", { volume: 0.75, pitch: 1.35 });
      player.sendMessage(tr(lang, "roleChangedMsg", { role: roleDisp }));
      if (!returnToGacha) {
        player.onScreenDisplay.setTitle("§a§lKIT EQUIPPED", {
          subtitle: "§e" + roleDisp,
          fadeInDuration: 3,
          stayDuration: 28,
          fadeOutDuration: 10,
        });
      }
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "roleChangedBar", { role: roleDisp }), 1800, 3);
    if (returnToGacha) {
      openSkillSelectMenu(player, true);
    }
  });
}

/**
 * スキル内容・詳細確認専用画面（役職切替は別画面 openSkillSelectMenu に分離）
 */
function openElementDetailMenu(player, roleTag, returnTab = "all") {
  if (!player || !player.isValid()) return;
  const role = ROLE_CONFIG[roleTag];
  if (!role) {
    openElementMenu(player, returnTab);
    return;
  }
  const lang = getPlayerLang(player);
  const loc = localizeElement(roleTag, role, lang);
  const unlocked = isElementUnlocked(player, roleTag);
  const curRole = resolvePlayerRoleTag(player, activeRoleMap.get(player.id) || null);
  const isCur = curRole === roleTag;
  const curKills = getScore(player, "ec_kills");
  const isBase = BASE_ELEMENT_SET.has(roleTag);
  const isSr = SR_UNLOCKABLE_ELEMENTS.includes(roleTag);
  const isSsr = SSR_UNLOCKABLE_ELEMENTS.includes(roleTag);
  const isScarecrow = SCARECROW_UNLOCKABLE_ELEMENTS.includes(roleTag);
  const killReq = KILL_UNLOCK_REQUIREMENTS[roleTag];
  const rInfo = getElementRankInfo(roleTag);

  const tierLabel = isBase
    ? tr(lang, "detailTierBase")
    : isSr
    ? tr(lang, "detailTierSr")
    : isSsr
    ? tr(lang, "detailTierSsr")
    : isScarecrow
    ? tr(lang, "detailTierScarecrow")
    : tr(lang, "detailTierKill");

  const obtainLine = isBase
    ? tr(lang, "detailObtainBase")
    : isSr
    ? tr(lang, "detailObtainSr")
    : isSsr
    ? tr(lang, "detailObtainSsr")
    : isScarecrow
    ? tr(lang, "detailObtainScarecrow")
    : tr(lang, "detailObtainKill", { req: killReq, cur: curKills });

  const statusLine = unlocked
    ? (isCur ? "§a§l✔ " + tr(lang, "inUseTag") : "§a● " + tr(lang, "unlockedTag").trim())
    : killReq !== undefined
    ? tr(lang, "detailLockedKill", { req: killReq, cur: curKills })
    : isScarecrow
    ? tr(lang, "detailLockedScarecrow")
    : isSsr
    ? tr(lang, "detailLockedSsr")
    : tr(lang, "detailLockedSr");

  const divider = "§8────────────────";
  let body =
    rInfo.color + "§l" + rInfo.badge + " §r" + tierLabel + "  §7|  " + statusLine + "\\n" +
    tr(lang, "detailObtainHead") + obtainLine + "\\n" +
    tr(lang, "detailHp", { h: role.bonusHpHearts, hp: role.bonusHpHearts * 2 }) + "\\n" +
    divider;

  const loreDict = ITEM_LORE_MAP_I18N[lang] || ITEM_LORE_MAP_I18N.ja;
  const cleanLore = (itemId) => {
    const lines = loreDict[itemId] || ITEM_LORE_MAP_I18N.ja[itemId] || [];
    return lines.filter((line) => !line.startsWith("§8")).join("\\n");
  };

  body += "\\n" + tr(lang, "detailWeaponHead") + "\\n" + cleanLore(role.weaponId);
  body += "\\n" + divider;
  body += "\\n" + tr(lang, "detailSkillHead") + "\\n" + cleanLore(role.skillId);
  body += "\\n" + divider;
  body += "\\n" + tr(lang, "detailUltHead") + "\\n" + cleanLore(role.ultId);
  if (unlocked) {
    const tagHint = isBase || killReq !== undefined ? roleTag : roleTag + "_a";
    body += "\\n" + divider + "\\n" + tr(lang, "detailUnlockCmd", { id: roleTag, tag: tagHint });
  }

  const form = new ActionFormData()
    .title("§e§l" + loc.label + " §f" + loc.nameJa)
    .body(body)
    .button(tr(lang, "btnBack"), "textures/ui/ec_icon_back");

  showFormSafe(player, form, () => {
    openElementMenu(player, returnTab);
  });
}

function openElementMenu(player, tab = "all") {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  syncKillUnlocks(player, true);
  const curRole = resolvePlayerRoleTag(player, activeRoleMap.get(player.id) || null);
  const curKills = getScore(player, "ec_kills");
  const orderedTags = [
    ...Object.keys(ROLE_CONFIG).filter((t) => BASE_ELEMENT_SET.has(t)),
    ...SR_UNLOCKABLE_ELEMENTS,
    ...SSR_UNLOCKABLE_ELEMENTS,
    ...SCARECROW_UNLOCKABLE_ELEMENTS,
    ...KILL_UNLOCKABLE_ELEMENTS,
  ];
  const uniqueTags = orderedTags.filter((t, idx) => ROLE_CONFIG[t] && orderedTags.indexOf(t) === idx);
  const unlockedTags = uniqueTags.filter((t) => isElementUnlocked(player, t));
  const lockedTags = uniqueTags.filter((t) => !isElementUnlocked(player, t));

  const curLoc = curRole && ROLE_CONFIG[curRole] ? localizeElement(curRole, ROLE_CONFIG[curRole], lang) : null;
  let body =
    tr(lang, "curRole") + (curLoc ? "§e§l" + curLoc.label + " §f" + curLoc.nameJa : tr(lang, "unselected")) + "\\n" +
    tr(lang, "elemUnlockedSummary", { a: unlockedTags.length, b: uniqueTags.length }) +
    "  §7|  " + tr(lang, "elemKillsShort", { n: curKills }) + "\\n" +
    tr(lang, "elemInfoHint");

  const activeList = tab === "all" ? uniqueTags : tab === "locked" ? lockedTags : unlockedTags;
  if (activeList.length === 0) {
    body += "\\n\\n" + tr(lang, "elemNoneInTab");
  }

  // 使用中の属性を先頭へ並べて探しやすくする
  const sortedList = [...activeList].sort((a, b) => (a === curRole ? -1 : b === curRole ? 1 : 0));

  const form = new ActionFormData()
    .title(tr(lang, "elemTitle"))
    .body(body);

  const actions = [];
  for (const roleTag of sortedList) {
    const role = ROLE_CONFIG[roleTag];
    if (!role) continue;
    const loc = localizeElement(roleTag, role, lang);
    const unlocked = isElementUnlocked(player, roleTag);
    const isCur = curRole === roleTag;
    const isScarecrow = SCARECROW_UNLOCKABLE_ELEMENTS.includes(roleTag);
    const killReq = KILL_UNLOCK_REQUIREMENTS[roleTag];
    const rInfo = getElementRankInfo(roleTag);

    const srcHint = BASE_ELEMENT_SET.has(roleTag)
      ? "初期"
      : isScarecrow
      ? "カカシ5％"
      : killReq !== undefined
      ? killReq + "K"
      : "ガチャ";

    let line1 = "";
    let line2 = "";
    if (isCur) {
      line1 = "§a§l✔ " + rInfo.color + rInfo.badge + " §f" + loc.label + " " + loc.nameJa;
      line2 = "§a" + tr(lang, "inUseTag").trim() + " §7| §e" + srcHint + " §7| §c+" + role.bonusHpHearts + "♥";
    } else if (unlocked) {
      line1 = rInfo.color + "● " + rInfo.badge + " §f§l" + loc.label + " §7" + loc.nameJa;
      line2 = "§e" + srcHint + " §7| §c+" + role.bonusHpHearts + "♥ §7| §f" + role.skillName;
    } else if (killReq !== undefined) {
      line1 = "§7🔒 " + rInfo.color + rInfo.badge + " §f" + loc.label + " §7" + loc.nameJa;
      line2 = "§7" + curKills + "/" + killReq + "K  |  +" + role.bonusHpHearts + "♥";
    } else {
      line1 = "§7🔒 " + rInfo.color + rInfo.badge + " §f" + loc.label + " §7" + loc.nameJa;
      line2 = "§7" + srcHint + tr(lang, "lockedTag");
    }

    form.button(line1 + "\\n" + line2, role.skillIcon);
    actions.push({ kind: "role", roleTag });
  }

  // 下部にシンプルなタブ切替ボタンを配置（1タップで切替）
  if (tab !== "unlocked") {
    form.button(tr(lang, "elemFilterUnlocked", { n: unlockedTags.length }), "textures/ui/ec_icon_tab_unlocked");
    actions.push({ kind: "tab", tab: "unlocked" });
  }
  if (tab !== "locked" && lockedTags.length > 0) {
    form.button(tr(lang, "elemFilterLocked", { n: lockedTags.length }), "textures/ui/ec_icon_tab_locked");
    actions.push({ kind: "tab", tab: "locked" });
  }
  if (tab !== "all") {
    form.button(tr(lang, "elemFilterAll", { n: uniqueTags.length }), "textures/ui/ec_icon_tab_all");
    actions.push({ kind: "tab", tab: "all" });
  }
  const closeText =
    lang === "en"
      ? "§7Close"
      : lang === "zh"
      ? "§7关闭"
      : lang === "ko"
      ? "§7닫기"
      : lang === "es"
      ? "§7Cerrar"
      : "§7閉じる";
  form.button(closeText, "textures/ui/ec_icon_close");
  actions.push({ kind: "back" });

  showFormSafe(player, form, (sel) => {
    const act = actions[sel];
    if (!act || act.kind === "back") {
      return;
    }
    if (act.kind === "tab") {
      openElementMenu(player, act.tab);
      return;
    }
    openElementDetailMenu(player, act.roleTag, tab);
  });
}

function openCustomPrefixModal(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const current = getCustomPrefixText(player);
  const form = new ModalFormData()
    .title(tr(lang, "customPrefTitle"))
    .textField(
      tr(lang, "customPrefLabel"),
      tr(lang, "customPrefPlaceholder"),
      current
    );

  showModalFormSafe(player, form, (values) => {
    const input = typeof values[0] === "string" ? values[0] : "";
    if (!input.trim()) {
      setPrefixMode(player, "none");
    } else {
      setPrefixMode(player, "custom", input);
    }
    openPrefixMenu(player);
  });
}

function openPrefixMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const kills = getScore(player, "ec_kills");
  const cur = getPrefixModeInfo(player, kills);
  const curLabel = getLocalizedPrefixLabel(cur, lang);
  const form = new ActionFormData()
    .title(tr(lang, "prefTitle"))
    .body(tr(lang, "curSetting") + curLabel + "\\n" + tr(lang, "sampleDisp") + (cur.text ? cur.text + " §r" + player.name : player.name) + "\\n\\n" + tr(lang, "prefHint"));

  const actions = [];
  form.button((cur.mode === "none" ? "§b§l" + tr(lang, "selectedTag") : "§7") + tr(lang, "btnPrefNone"), "textures/ui/ec_icon_all_off");
  actions.push({ type: "mode", mode: "none" });

  form.button((cur.mode === "auto" ? "§b§l" + tr(lang, "selectedTag") : "§a") + tr(lang, "btnPrefAuto"), "textures/ui/ec_icon_all_auto");
  actions.push({ type: "mode", mode: "auto" });

  form.button((cur.mode === "custom" ? "§b§l" + tr(lang, "selectedTag") : "§e") + tr(lang, "btnPrefCustom"), "textures/ui/ec_icon_custom");
  actions.push({ type: "custom" });

  for (const tier of RANK_TIERS) {
    const key = "tier:" + tier.id;
    const loc = localizeRank(tier, lang);
    const isSel = cur.mode === key;
    form.button((isSel ? "§b§l" + tr(lang, "selectedTag") : "§f") + loc.tag + " §7(" + loc.label + ")", isSel ? "textures/ui/ec_icon_check" : "textures/ui/ec_icon_prefix");
    actions.push({ type: "mode", mode: key });
  }

  form.button(tr(lang, "btnBack"), "textures/ui/ec_icon_back");
  actions.push({ type: "back" });

  showFormSafe(player, form, (sel) => {
    const act = actions[sel];
    if (!act || act.type === "back") {
      openCosmeticMenu(player);
      return;
    }
    if (act.type === "custom") {
      openCustomPrefixModal(player);
      return;
    }
    setPrefixMode(player, act.mode);
    openPrefixMenu(player);
  });
}

function openKillEffectMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const kills = getScore(player, "ec_kills");
  const cur = getSelectedKillEffectInfo(player, kills);
  const form = new ActionFormData()
    .title(tr(lang, "killTitle"))
    .body(tr(lang, "curSetting") + "§d" + getLocalizedKillFxLabel(cur, lang) + "\\n" + tr(lang, "killHint"));

  const actions = [];
  for (const preset of KILL_EFFECT_PRESETS) {
    const isCur = cur.mode === preset.id;
    const fxIcon =
      preset.id === "none"
        ? "textures/ui/ec_icon_all_off"
        : preset.id === "auto"
        ? "textures/ui/ec_icon_all_auto"
        : isCur
        ? "textures/ui/ec_icon_check"
        : "textures/ui/ec_icon_killfx";
    form.button((isCur ? "§d§l" + tr(lang, "selectedTag") : preset.id === "none" ? "§7" : "§f") + localizePresetName(KILL_FX_I18N, preset, lang), fxIcon);
    actions.push(preset.id);
  }
  form.button(tr(lang, "btnBack"), "textures/ui/ec_icon_back");
  actions.push("__back");

  showFormSafe(player, form, (sel) => {
    const id = actions[sel];
    if (!id || id === "__back") {
      openCosmeticMenu(player);
      return;
    }
    setKillEffectMode(player, id);
    openKillEffectMenu(player);
  });
}

function openAuraEffectMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const kills = getScore(player, "ec_kills");
  const cur = getSelectedAuraEffectInfo(player, kills);
  const form = new ActionFormData()
    .title(tr(lang, "auraTitle"))
    .body(tr(lang, "curSetting") + "§a" + getLocalizedAuraFxLabel(cur, lang) + "\\n" + tr(lang, "auraHint"));

  const actions = [];
  for (const preset of AURA_EFFECT_PRESETS) {
    const isCur = cur.mode === preset.id;
    const auraIcon =
      preset.id === "none"
        ? "textures/ui/ec_icon_all_off"
        : preset.id === "auto"
        ? "textures/ui/ec_icon_all_auto"
        : isCur
        ? "textures/ui/ec_icon_check"
        : "textures/ui/ec_icon_aura";
    form.button((isCur ? "§a§l" + tr(lang, "selectedTag") : preset.id === "none" ? "§7" : "§f") + localizePresetName(AURA_FX_I18N, preset, lang), auraIcon);
    actions.push(preset.id);
  }
  form.button(tr(lang, "btnBack"), "textures/ui/ec_icon_back");
  actions.push("__back");

  showFormSafe(player, form, (sel) => {
    const id = actions[sel];
    if (!id || id === "__back") {
      openCosmeticMenu(player);
      return;
    }
    setAuraEffectMode(player, id);
    openAuraEffectMenu(player);
  });
}

function openCosmeticMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  syncKillUnlocks(player, true);
  const kills = getScore(player, "ec_kills");
  const pref = getPrefixModeInfo(player, kills);
  const killFx = getSelectedKillEffectInfo(player, kills);
  const auraFx = getSelectedAuraEffectInfo(player, kills);
  const nextRank = getNextRankTierForKills(kills);

  let body = tr(lang, "totalKills", { v: kills });
  body += nextRank ? tr(lang, "nextRank", { v: nextRank.minKills - kills }) : tr(lang, "maxRank");
  body += "\\n" + tr(lang, "prefixLine", { v: getLocalizedPrefixLabel(pref, lang) });
  body += "\\n" + tr(lang, "killFxLine", { v: getLocalizedKillFxLabel(killFx, lang) });
  body += "\\n" + tr(lang, "auraLine", { v: getLocalizedAuraFxLabel(auraFx, lang) });
  body += "\\n\\n" + tr(lang, "cosHint");

  const closeText =
    lang === "en"
      ? "§7Close"
      : lang === "zh"
      ? "§7关闭"
      : lang === "ko"
      ? "§7닫기"
      : lang === "es"
      ? "§7Cerrar"
      : "§7閉じる";

  const form = new ActionFormData()
    .title(tr(lang, "cosTitle"))
    .body(body)
    .button(tr(lang, "btnPref"), "textures/ui/ec_icon_prefix")
    .button(tr(lang, "btnKillFx"), "textures/ui/ec_icon_killfx")
    .button(tr(lang, "btnAura"), "textures/ui/ec_icon_aura")
    .button(tr(lang, "btnAllOff"), "textures/ui/ec_icon_all_off")
    .button(tr(lang, "btnAllAuto"), "textures/ui/ec_icon_all_auto")
    .button(closeText, "textures/ui/ec_icon_close");

  showFormSafe(player, form, (sel) => {
    if (sel === 0) {
      openPrefixMenu(player);
    } else if (sel === 1) {
      openKillEffectMenu(player);
    } else if (sel === 2) {
      openAuraEffectMenu(player);
    } else if (sel === 3) {
      setPrefixMode(player, "none");
      setKillEffectMode(player, "none");
      setAuraEffectMode(player, "none");
      openCosmeticMenu(player);
    } else if (sel === 4) {
      setPrefixMode(player, "auto");
      setKillEffectMode(player, "auto");
      setAuraEffectMode(player, "auto");
      openCosmeticMenu(player);
    }
  });
}

function resetDummyHealth(dummy) {
  if (!dummy || !dummy.isValid()) return;
  try {
    const hp = dummy.getComponent("minecraft:health");
    if (hp) {
      if (typeof hp.resetToMaxValue === "function") {
        hp.resetToMaxValue();
      } else if (typeof hp.effectiveMax === "number") {
        hp.setCurrentValue(hp.effectiveMax);
      }
    }
  } catch {
    // 無視
  }
}

function formatDummyDmg(n) {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function spawnTrainingDummy(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const { yawDeg, forward } = getPlayerForwardAndYaw(player);
  const dim = player.dimension;
  const rawX = player.location.x + forward.x * 3.0;
  const rawZ = player.location.z + forward.z * 3.0;
  const groundY = findGroundY(dim, rawX, player.location.y + 1.5, rawZ, 12);
  const facingPlayerYaw = normalizeYawDeg(yawDeg + 180);
  try {
    let dummy;
    try {
      dummy = dim.spawnEntity(DUMMY_ENTITY_ID, { x: rawX, y: groundY, z: rawZ }, { initialRotation: facingPlayerYaw });
    } catch {
      dummy = dim.spawnEntity(DUMMY_ENTITY_ID, { x: rawX, y: groundY, z: rawZ });
    }
    if (dummy && dummy.isValid()) {
      try {
        dummy.addTag("ec_training_dummy");
        dummy.nameTag = tr(lang, "dummyIdleTag");
        dummy.setRotation({ x: 0, y: facingPlayerYaw });
      } catch {
        // 無視
      }
      resetDummyHealth(dummy);
    }
    player.playSound("dig.wood", { volume: 0.85, pitch: 1.0 });
    player.sendMessage(tr(lang, "dummySpawnMsg"));
  } catch {
    // 無視
  }
}

function clearTrainingDummies(player) {
  const lang = player ? getPlayerLang(player) : "ja";
  let removed = 0;
  for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
    try {
      const dim = world.getDimension(dimId);
      const list = dim.getEntities({ type: DUMMY_ENTITY_ID });
      for (const d of list) {
        if (!d || !d.isValid()) continue;
        dummyStatsMap.delete(d.id);
        try {
          d.triggerEvent("elemental:despawn");
        } catch {
          // 無視
        }
        try {
          d.remove();
        } catch {
          // 無視
        }
        removed++;
      }
    } catch {
      // 未ロードディメンションは無視
    }
  }
  if (player && player.isValid()) {
    try {
      player.playSound("random.pop", { volume: 0.7, pitch: removed > 0 ? 1.2 : 0.7 });
      player.sendMessage(
        removed > 0 ? tr(lang, "dummyClearMsg", { n: removed }) : tr(lang, "dummyNoneMsg")
      );
    } catch {
      // 無視
    }
  }
}

// ===== フィールド祝福のカカシ（1208 32 210・半径100m・Y<=40・常時20体前後） =====
function isScarecrowNonSolid(typeId) {
  return (
    typeId === "minecraft:air" ||
    typeId === "minecraft:short_grass" ||
    typeId === "minecraft:tallgrass" ||
    typeId === "minecraft:fern" ||
    typeId === "minecraft:large_fern" ||
    typeId === "minecraft:deadbush" ||
    typeId === "minecraft:snow_layer" ||
    typeId.includes("flower") ||
    typeId.includes("sapling") ||
    typeId.includes("vine") ||
    typeId.includes("tulip") ||
    typeId.includes("poppy") ||
    typeId.includes("dandelion") ||
    typeId.includes("cornflower") ||
    typeId.includes("lily_of_the_valley")
  );
}

function isScarecrowLiquid(typeId) {
  return typeId.includes("water") || typeId.includes("lava") || typeId.includes("bubble_column");
}

function findScarecrowSurfaceY(dim, x, z) {
  try {
    for (let y = SCARECROW_MAX_Y; y >= SCARECROW_MIN_Y; y--) {
      const b = dim.getBlock({ x, y, z });
      if (!b) return null; // 未ロードチャンク
      const id = b.typeId || "";
      if (isScarecrowNonSolid(id) || isScarecrowLiquid(id)) continue;
      // 固体ブロックの上2マスが空洞・非液体か確認
      const above1 = dim.getBlock({ x, y: y + 1, z });
      const above2 = dim.getBlock({ x, y: y + 2, z });
      if (!above1 || !above2) return null;
      if (
        !isScarecrowNonSolid(above1.typeId || "") ||
        isScarecrowLiquid(above1.typeId || "") ||
        !isScarecrowNonSolid(above2.typeId || "") ||
        isScarecrowLiquid(above2.typeId || "")
      ) {
        continue;
      }
      if (y + 1 <= SCARECROW_MAX_Y) {
        return y + 1;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function isStageShrunk() {
  if (stageWallActive !== null) return stageWallActive;
  try {
    return world.getAllPlayers().length < STAGE_WALL_INITIAL_MAX_PLAYERS;
  } catch {
    return true;
  }
}

function isPlayerInClosedStageZone(player, includeWallSlice = false) {
  if (!player || !player.isValid()) return false;
  if (playerOneVOneMatchMap.has(player.id) || playerTwoVTwoMatchMap.has(player.id)) return false;
  try {
    if (player.dimension && player.dimension.id !== "minecraft:overworld") return false;
    if (player.hasTag("1v1") || player.hasTag("2v2")) return false;
    const loc = player.location;
    if (!loc) return false;
    const zLimit = includeWallSlice ? STAGE_WALL_Z + 1 : STAGE_WALL_Z;
    return (
      loc.x >= STAGE_WALL_MIN_X - 10 &&
      loc.x <= STAGE_WALL_MAX_X + 10 &&
      loc.z >= STAGE_CLOSED_MIN_Z &&
      loc.z < zLimit
    );
  } catch {
    return false;
  }
}

function teleportPlayerOutOfClosedStage(player, now = Date.now()) {
  if (!player || !player.isValid()) return false;
  const pid = player.id;
  if (now - (stageWallTeleportCooldownMap.get(pid) ?? 0) < 400) return false;
  stageWallTeleportCooldownMap.set(pid, now);
  noFallUntilMap.set(pid, Math.max(noFallUntilMap.get(pid) ?? 0, now + 3000));
  noFallAirborneSet.delete(pid);
  teleportToPvpSpawn(player);
  try {
    player.playSound("mob.endermen.portal", { volume: 0.75, pitch: 1.15 });
  } catch {
    // 無視
  }
  setHeldActionBar(player, "§c[ステージ縮小中] §f人数が少ないため z=207 より奥は入れません", 1500, 3);
  return true;
}

function teleportPlayersOutOfClosedStage(includeWallSlice = false) {
  const now = Date.now();
  let moved = 0;
  try {
    for (const p of world.getAllPlayers()) {
      if (!isPlayerInClosedStageZone(p, includeWallSlice)) continue;
      if (teleportPlayerOutOfClosedStage(p, now)) moved++;
    }
  } catch {
    // 無視
  }
  return moved;
}

function isWallStripLoaded(dim, strip) {
  try {
    const midX = Math.floor((strip.minX + strip.maxX) / 2);
    const b = dim.getBlock({ x: midX, y: 70, z: STAGE_WALL_Z });
    return Boolean(b);
  } catch {
    return false;
  }
}

function applyStageWallStrip(dim, strip) {
  if (!isWallStripLoaded(dim, strip)) return false;
  // air のみ置換するため既存地形は一切壊さない
  const cmd =
    "fill " +
    strip.minX + " " + STAGE_WALL_MIN_Y + " " + STAGE_WALL_Z + " " +
    strip.maxX + " " + STAGE_WALL_MAX_Y + " " + STAGE_WALL_Z + " " +
    STAGE_WALL_BLOCK + " replace air";
  runDimCmdSafe(dim, cmd);
  return true;
}

function removeStageWallStrip(dim, strip, idx) {
  if (!isWallStripLoaded(dim, strip)) return false;
  // 赤いガラスのみ air に戻すため既存地形は一切壊さない
  const cmd =
    "fill " +
    strip.minX + " " + STAGE_WALL_MIN_Y + " " + STAGE_WALL_Z + " " +
    strip.maxX + " " + STAGE_WALL_MAX_Y + " " + STAGE_WALL_Z + " " +
    "air replace " + STAGE_WALL_BLOCK;
  runDimCmdSafe(dim, cmd);
  stageWallClearedStrips.add(idx);
  return true;
}

function syncStageWallBlocks(sweepAllLoaded = false) {
  let dim;
  try {
    dim = world.getDimension("minecraft:overworld");
  } catch {
    return;
  }
  if (!dim) return;

  const active = stageWallActive === true;
  if (!active && stageWallClearedStrips.size >= STAGE_WALL_STRIP_COUNT) return;

  if (sweepAllLoaded) {
    for (let i = 0; i < STAGE_WALL_STRIP_COUNT; i++) {
      const strip = STAGE_WALL_STRIPS[i];
      if (active) {
        applyStageWallStrip(dim, strip);
      } else if (!stageWallClearedStrips.has(i)) {
        removeStageWallStrip(dim, strip, i);
      }
    }
    return;
  }

  // 定期維持は1回あたり最大7チャンク分を巡回して負荷を抑える
  const batch = Math.min(7, STAGE_WALL_STRIP_COUNT);
  for (let n = 0; n < batch; n++) {
    const idx = stageWallCursor % STAGE_WALL_STRIP_COUNT;
    stageWallCursor = (stageWallCursor + 1) % STAGE_WALL_STRIP_COUNT;
    const strip = STAGE_WALL_STRIPS[idx];
    if (active) {
      applyStageWallStrip(dim, strip);
    } else if (!stageWallClearedStrips.has(idx)) {
      removeStageWallStrip(dim, strip, idx);
    }
  }
}

function updateStageWallState() {
  let playerCount = 0;
  try {
    playerCount = world.getAllPlayers().length;
  } catch {
    return;
  }

  const prev = stageWallActive;
  let next = prev;
  if (prev === null) {
    next = playerCount < STAGE_WALL_INITIAL_MAX_PLAYERS;
  } else if (prev === true) {
    if (playerCount > STAGE_WALL_REMOVE_OVER_PLAYERS) {
      next = false;
    }
  } else if (playerCount < STAGE_WALL_REACTIVATE_BELOW_PLAYERS) {
    next = true;
  }

  if (next !== prev) {
    stageWallActive = next;
    stageWallClearedStrips.clear();
    stageWallCursor = 0;
    if (next === true) {
      syncStageWallBlocks(true);
      teleportPlayersOutOfClosedStage(true);
      maintainFieldScarecrows(false);
      if (prev === false) {
        try {
          world.sendMessage("§c[ステージ縮小] §f接続人数が20人未満になったため、z=207に赤いガラスの壁を設置しました。（カカシ上限15体）");
        } catch {
          // 無視
        }
      }
    } else {
      syncStageWallBlocks(true);
      maintainFieldScarecrows(false);
      if (prev === true) {
        try {
          world.sendMessage("§a[ステージ開放] §f接続人数が25人を超えたため、赤いガラスの壁を解除し全ステージを開放しました！（カカシ上限20体）");
        } catch {
          // 無視
        }
      }
    }
    return;
  }

  syncStageWallBlocks(false);
  if (stageWallActive === true) {
    teleportPlayersOutOfClosedStage(false);
  }
}

function maintainFieldScarecrows(forceAnnounce = false) {
  let dim;
  try {
    dim = world.getDimension("minecraft:overworld");
  } catch {
    return 0;
  }
  const smallStage = isStageShrunk();
  const targetCount = smallStage ? SCARECROW_SMALL_TARGET_COUNT : SCARECROW_TARGET_COUNT;

  let allFound = [];
  try {
    allFound = dim
      .getEntities({
        type: SCARECROW_ENTITY_ID,
        location: SCARECROW_CENTER,
        maxDistance: SCARECROW_RADIUS + 40,
      })
      .filter((e) => e && e.isValid());
  } catch {
    return 0;
  }

  // 縮小ステージ中は赤いガラス壁より奥・壁際(z < 211)のカカシを除去し、さらに15体を超えた分も間引く
  // ※イベント用の黄金カカシ(ec_golden_scarecrow)は通常上限カウントから除外する
  const existing = [];
  let trimmed = 0;
  for (const e of allFound) {
    try {
      if (e.hasTag(GOLDEN_SCARECROW_TAG)) continue;
    } catch {
      // 無視
    }
    if (smallStage && e.location.z < STAGE_WALL_SAFE_Z) {
      try { e.triggerEvent("elemental:despawn"); } catch {}
      try { e.remove(); } catch {}
      trimmed++;
      continue;
    }
    updateScarecrowHpTag(e);
    existing.push(e);
  }
  if (smallStage && existing.length > targetCount) {
    // 壁に近い側（Z座標が小さい順）から余分なカカシを撤去し、ステージ内に広く残す
    existing.sort((a, b) => a.location.z - b.location.z);
    while (existing.length > targetCount) {
      const rem = existing.shift();
      if (!rem || !rem.isValid()) continue;
      try { rem.triggerEvent("elemental:despawn"); } catch {}
      try { rem.remove(); } catch {}
      trimmed++;
    }
  }

  const positions = existing.map((e) => ({ x: e.location.x, z: e.location.z }));
  const needed = targetCount - existing.length;
  if (needed <= 0) {
    if (forceAnnounce && trimmed > 0) {
      try {
        world.sendMessage(
          "§e[カカシ調整] §f現在のステージ上限(" + targetCount + "体)に合わせて §c-" + trimmed + "体 §f調整しました。(現在 " + existing.length + "体)"
        );
      } catch {
        // 無視
      }
    }
    return 0;
  }

  let spawned = 0;
  const maxAttempts = needed * 22;
  const smallZSpan = Math.max(20, SCARECROW_CENTER.z + SCARECROW_RADIUS - STAGE_WALL_SAFE_Z);
  for (let i = 0; i < maxAttempts && spawned < needed; i++) {
    let x;
    let z;
    if (smallStage) {
      // 縮小時は z=211〜310 の開放側半円内に分布させる
      const r = Math.sqrt(Math.random());
      const theta = Math.random() * Math.PI;
      x = Math.floor(SCARECROW_CENTER.x + Math.cos(theta) * r * SCARECROW_RADIUS);
      x = Math.max(STAGE_WALL_MIN_X + 6, Math.min(STAGE_WALL_MAX_X - 6, x));
      z = Math.floor(STAGE_WALL_SAFE_Z + Math.sin(theta) * r * smallZSpan);
      if (z < STAGE_WALL_SAFE_Z) continue;
    } else {
      const r = Math.sqrt(Math.random()) * SCARECROW_RADIUS;
      const theta = Math.random() * Math.PI * 2;
      x = Math.floor(SCARECROW_CENTER.x + Math.cos(theta) * r);
      z = Math.floor(SCARECROW_CENTER.z + Math.sin(theta) * r);
    }

    const minSpacing = i < maxAttempts * 0.65 ? SCARECROW_MIN_SPACING : Math.max(8, SCARECROW_MIN_SPACING * 0.6);
    let tooClose = false;
    for (const p of positions) {
      if (Math.hypot(p.x - (x + 0.5), p.z - (z + 0.5)) < minSpacing) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const surfaceY = findScarecrowSurfaceY(dim, x, z);
    if (surfaceY === null) continue;

    try {
      const yaw = Math.floor(Math.random() * 360);
      let ent;
      try {
        ent = dim.spawnEntity(SCARECROW_ENTITY_ID, { x: x + 0.5, y: surfaceY, z: z + 0.5 }, { initialRotation: yaw });
      } catch {
        ent = dim.spawnEntity(SCARECROW_ENTITY_ID, { x: x + 0.5, y: surfaceY, z: z + 0.5 });
      }
      if (ent && ent.isValid()) {
        try {
          ent.addTag(SCARECROW_TAG);
          ent.setRotation({ x: 0, y: yaw });
          updateScarecrowHpTag(ent);
        } catch {
          // 無視
        }
        positions.push({ x: x + 0.5, z: z + 0.5 });
        spawned++;
      }
    } catch {
      // 未ロードなど失敗時は次候補へ
    }
  }

  if (forceAnnounce && spawned > 0) {
    try {
      const modeLabel = smallStage ? "縮小ステージ(z≧211・上限15体)" : "通常ステージ(上限20体)";
      world.sendMessage("§e[カカシ配置] §f" + modeLabel + "に祝福のカカシを §a+" + spawned + "体 §f配置しました！(現在 " + (existing.length + spawned) + "体)");
    } catch {
      // 無視
    }
  }
  return spawned;
}

function clearFieldScarecrows(player) {
  let removed = 0;
  try {
    const dim = world.getDimension("minecraft:overworld");
    const list = dim.getEntities({ type: SCARECROW_ENTITY_ID });
    for (const e of list) {
      if (!e || !e.isValid()) continue;
      try { e.triggerEvent("elemental:despawn"); } catch {}
      try { e.remove(); } catch {}
      removed++;
    }
  } catch {
    // 無視
  }
  if (player && player.isValid()) {
    try {
      player.sendMessage("§e[カカシ撤去] §f" + removed + "体のカカシを撤去しました。");
    } catch {
      // 無視
    }
  }
  return removed;
}

function applyRandomScarecrowBuff(player) {
  const buffs = [
    { id: "speed", amp: 1, sec: 15, label: "§b移動速度上昇II (15秒)" },
    { id: "regeneration", amp: 1, sec: 12, label: "§d再生II (12秒)" },
    { id: "absorption", amp: 1, sec: 20, label: "§e衝撃吸収II (20秒)" },
    { id: "resistance", amp: 0, sec: 15, label: "§7耐性I (15秒)" },
    { id: "jump_boost", amp: 1, sec: 15, label: "§a跳躍力上昇II (15秒)" },
  ];
  const pick = buffs[Math.floor(Math.random() * buffs.length)];
  applyEffectSafe(player, pick.id, pick.sec, pick.amp);
  return pick;
}

function updateScarecrowHpTag(ent, overrideDamage = 0, forceShowHp = false) {
  if (!ent || !ent.isValid()) return null;
  let isGolden = false;
  try {
    isGolden = ent.hasTag(GOLDEN_SCARECROW_TAG);
  } catch {
    isGolden = false;
  }
  let cur = isGolden ? 120 : 20;
  let max = isGolden ? 120 : 20;
  try {
    const hp = ent.getComponent("minecraft:health");
    if (hp && typeof hp.effectiveMax === "number" && hp.effectiveMax > 0) {
      max = Math.max(1, Math.round(hp.effectiveMax));
    }
    if (hp && typeof hp.currentValue === "number") {
      cur = Math.max(0, Math.min(max, Math.ceil(hp.currentValue)));
    }
  } catch {
    // 取得不可時はデフォルト値で表示
  }
  if (overrideDamage > 0 && cur >= max) {
    cur = Math.max(0, Math.min(max, Math.ceil(max - overrideDamage)));
  }
  if (forceShowHp || cur < max || overrideDamage > 0) {
    scarecrowHitIds.add(ent.id);
  }
  const showHp = isGolden || cur < max || scarecrowHitIds.has(ent.id);
  const ratio = max > 0 ? cur / max : 0;
  const filled = Math.max(cur > 0 ? 1 : 0, Math.min(10, Math.round(ratio * 10)));
  const barColor =
    ratio <= 0.3 ? "§c" : ratio <= 0.6 ? "§e" : isGolden ? "§6" : "§a";
  const bar = barColor + "█".repeat(filled) + "§8" + "░".repeat(10 - filled);
  const title = isGolden
    ? "§6§l♛ 黄金の巨カカシ §e[+600＆オーブ5個]"
    : "§6§l祝福のカカシ §e[破壊で報酬]";
  const nextTag = showHp
    ? title + "\\n§7[" + bar + "§7] §f" + cur + "/" + max + " HP"
    : title;
  try {
    if (ent.nameTag !== nextTag) {
      ent.nameTag = nextTag;
    }
  } catch {
    // 無視
  }
  return { isGolden, cur, max, bar, barColor };
}

function showScarecrowHpToAttacker(scarecrow, attacker, damage = 0) {
  if (!scarecrow || !scarecrow.isValid()) return;
  const info = updateScarecrowHpTag(scarecrow, damage, true);
  if (info && attacker && attacker.typeId === "minecraft:player" && attacker.isValid()) {
    const label = info.isGolden ? "§6§l♛ 黄金カカシ" : "§6祝福のカカシ";
    const dmgSuffix = damage > 0 ? " §7(-" + Math.max(1, Math.round(damage)) + ")" : "";
    setHeldActionBar(
      attacker,
      label + " §7[" + info.bar + "§7] §f" + info.cur + "/" + info.max + " HP" + dmgSuffix,
      2200,
      3
    );
  }
  system.run(() => {
    if (!scarecrow || !scarecrow.isValid()) return;
    const synced = updateScarecrowHpTag(scarecrow, 0, true);
    if (synced && attacker && attacker.typeId === "minecraft:player" && attacker.isValid()) {
      const label = synced.isGolden ? "§6§l♛ 黄金カカシ" : "§6祝福のカカシ";
      const dmgSuffix = damage > 0 ? " §7(-" + Math.max(1, Math.round(damage)) + ")" : "";
      setHeldActionBar(
        attacker,
        label + " §7[" + synced.bar + "§7] §f" + synced.cur + "/" + synced.max + " HP" + dmgSuffix,
        2200,
        3
      );
    }
  });
}

function handleScarecrowBroken(victim, killer) {
  if (victim) {
    scarecrowHitIds.delete(victim.id);
  }
  let isGolden = false;
  try {
    isGolden = Boolean(victim && victim.hasTag(GOLDEN_SCARECROW_TAG));
  } catch {
    isGolden = false;
  }
  const pos = victim && victim.location ? { x: victim.location.x, y: victim.location.y + 1.0, z: victim.location.z } : null;
  const dim = victim ? victim.dimension : null;
  if (dim && pos) {
    spawnCircleParticles(dim, pos, isGolden ? 3.2 : 1.5, isGolden ? 14 : 8, "minecraft:totem_particle", 0.45);
    playSoundSafe(dim, isGolden ? "random.explode" : "dig.wood", pos, 0.95, isGolden ? 1.15 : 0.85);
    playSoundSafe(dim, isGolden ? "ambient.weather.thunder" : "random.break", pos, 0.85, 1.1);
  }

  if (isGolden) {
    if (activeWorldEvent && activeWorldEvent.id === "golden_scarecrow" && victim) {
      activeWorldEvent.goldenIds.delete(victim.id);
    }
    if (dim && pos) {
      const goldenOrbs = ["ult_charge", "power", "coins", "heal", "coins"];
      for (let i = 0; i < goldenOrbs.length; i++) {
        const ang = (i / goldenOrbs.length) * Math.PI * 2 + Math.random() * 0.35;
        const ox = pos.x + Math.cos(ang) * 2.5;
        const oz = pos.z + Math.sin(ang) * 2.5;
        spawnPowerOrb(dim, { x: ox, y: pos.y + 0.5, z: oz }, goldenOrbs[i]);
      }
    }
    if (killer && killer.typeId === "minecraft:player" && killer.isValid()) {
      const gained = grantCoins(killer, 600, "黄金カカシ討伐!");
      resetPlayerCooldowns(killer.id);
      fullHealPlayer(killer);
      grantAwakeningXp(killer, 60);
      applyEffectSafe(killer, "absorption", 20, 1);
      applyEffectSafe(killer, "speed", 20, 1);
      applyEffectSafe(killer, "strength", 15, 0);
      applyEffectSafe(killer, "resistance", 15, 0);
      let unlockMsg = "";
      if (Math.random() < 0.15) {
        const lockedNew = SCARECROW_UNLOCKABLE_ELEMENTS.filter((id) => !isElementUnlocked(killer, id));
        if (lockedNew.length > 0) {
          const pickedId = lockedNew[Math.floor(Math.random() * lockedNew.length)];
          unlockElement(killer, pickedId);
          const role = ROLE_CONFIG[pickedId];
          const rInfo = getElementRankInfo(pickedId);
          const roleLabel = role ? rInfo.color + rInfo.badge + " §f" + role.label + "・" + role.nameJa : pickedId;
          unlockMsg = " §dさらに新スキル " + roleLabel + " §dを解放！(15％)";
          try {
            killer.playSound("random.levelup", { volume: 1.0, pitch: 1.3 });
          } catch {}
        }
      }
      try {
        killer.playSound("ui.toast.challenge_complete", { volume: 1.0, pitch: 1.0 });
        for (const p of world.getAllPlayers()) {
          if (!p || !p.isValid()) continue;
          try {
            p.sendMessage("§6§l[黄金カカシ討伐！] §f" + killer.name + " §eが黄金の巨カカシを撃破！ §6+" + gained + "コイン＆強化オーブ5個散布！" + unlockMsg);
            p.onScreenDisplay.setTitle("§6§l★ 黄金カカシ撃破！", {
              subtitle: "§f" + killer.name + " §eが豪華報酬＆覚醒バフを獲得！",
              fadeInDuration: 3,
              stayDuration: 34,
              fadeOutDuration: 10,
            });
          } catch {}
        }
      } catch {}
    }
    return;
  }

  // 一定数維持のため少し後に補充
  system.runTimeout(() => maintainFieldScarecrows(false), 60);

  if (!killer || killer.typeId !== "minecraft:player" || !killer.isValid()) return;
  grantAwakeningXp(killer, 25);

  // 通常カカシ破壊時35%で強化オーブをその場にドロップ
  if (dim && pos && Math.random() < 0.35) {
    spawnPowerOrb(dim, pos);
  }

  const roll = Math.random();
  if (roll < SCARECROW_SKILL_UNLOCK_CHANCE) {
    const lockedNew = SCARECROW_UNLOCKABLE_ELEMENTS.filter((id) => !isElementUnlocked(killer, id));
    if (lockedNew.length > 0) {
      const pickedId = lockedNew[Math.floor(Math.random() * lockedNew.length)];
      unlockElement(killer, pickedId);
      const role = ROLE_CONFIG[pickedId];
      const rInfo = getElementRankInfo(pickedId);
      const roleLabel = role ? rInfo.color + rInfo.badge + " §f" + role.label + "・" + role.nameJa : pickedId;
      try {
        killer.playSound("random.levelup", { volume: 1.0, pitch: 1.25 });
        killer.playSound("ui.toast.challenge_complete", { volume: 0.9, pitch: 1.05 });
        world.sendMessage("§6§l[カカシ大当たり！] §f" + killer.name + " §eが新スキル " + roleLabel + " §eを解放しました！(確率5％)");
      } catch {
        // 無視
      }
      setHeldActionBar(killer, "§6§l★ 新スキル解放！ " + roleLabel, 3200, 5);
      return;
    }
    // すでに新スキル5種すべて解放済みの場合は豪華ボーナス
    const bonusCoins = 150;
    grantCoins(killer, bonusCoins, "カカシ大当たり(全解放済)");
    const buff = applyRandomScarecrowBuff(killer);
    try {
      killer.playSound("random.levelup", { volume: 0.85, pitch: 1.4 });
      killer.sendMessage("§e[カカシ報酬] §f新スキル全解放済み！ ボーナス " + bonusCoins + "コイン＆" + buff.label);
    } catch {
      // 無視
    }
    return;
  }

  if (Math.random() < 0.5) {
    const coins = 40 + Math.floor(Math.random() * 61); // 40〜100コイン
    grantCoins(killer, coins, "カカシ破壊");
    try {
      killer.playSound("random.orb", { volume: 0.85, pitch: 1.35 });
    } catch {
      // 無視
    }
    setHeldActionBar(killer, "§e§l[カカシ報酬] §f+" + coins + " コイン獲得！", 2000, 3);
  } else {
    const buff = applyRandomScarecrowBuff(killer);
    try {
      killer.playSound("random.levelup", { volume: 0.7, pitch: 1.5 });
      killer.sendMessage("§a[カカシ報酬] §fバフ効果: " + buff.label);
    } catch {
      // 無視
    }
    setHeldActionBar(killer, "§a§l[カカシ報酬] §f" + buff.label, 2200, 3);
  }
}

// =============================================================================
// 浮き文字キル数ランキング（elemental:ranking_text）
// =============================================================================
function buildKillRankingText() {
  ensureScoreboards();
  const lines = ["§6§l=== KILL RANKING ==="];
  let entries = [];
  try {
    const obj = objectiveCache.get("ec_kills") || world.scoreboard.getObjective("ec_kills");
    if (obj && typeof obj.getScores === "function") {
      const scores = obj.getScores();
      for (const s of scores) {
        const scoreVal = typeof s.score === "number" ? s.score : 0;
        if (scoreVal <= 0) continue;
        let name = "";
        try {
          name = s.participant ? String(s.participant.displayName || "") : "";
        } catch {
          name = "";
        }
        if (!name || name.startsWith("commands.scoreboard.")) continue;
        entries.push({ name, kills: scoreVal });
      }
    }
  } catch {
    // 無視
  }
  entries.sort((a, b) => b.kills - a.kills);
  if (entries.length === 0) {
    lines.push("§7No kills recorded yet");
  } else {
    const top = entries.slice(0, 10);
    for (let i = 0; i < top.length; i++) {
      const rank = i + 1;
      const color = rank === 1 ? "§e§l" : rank === 2 ? "§f§l" : rank === 3 ? "§c§l" : "§7";
      lines.push(color + "#" + rank + " §f" + top[i].name + " §7- §6" + top[i].kills + " §ekills");
    }
  }
  return lines.join("\\n");
}

function updateAllKillRankingEntities() {
  let text = null;
  for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
    try {
      const dim = world.getDimension(dimId);
      const list = dim.getEntities({ type: RANKING_ENTITY_ID });
      if (!list || list.length === 0) continue;
      if (text === null) text = buildKillRankingText();
      for (const ent of list) {
        if (!ent || !ent.isValid()) continue;
        try {
          if (ent.hasTag(POWER_ORB_LABEL_TAG)) continue;
        } catch {}
        try {
          if (ent.nameTag !== text) ent.nameTag = text;
        } catch {
          // 無視
        }
      }
    } catch {
      // 未ロードディメンションは無視
    }
  }
}

function spawnKillRankingEntity(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const { forward } = getPlayerForwardAndYaw(player);
  const dim = player.dimension;
  const loc = {
    x: player.location.x + forward.x * 2.5,
    y: player.location.y + 1.8,
    z: player.location.z + forward.z * 2.5,
  };
  try {
    const ent = dim.spawnEntity(RANKING_ENTITY_ID, loc);
    if (ent && ent.isValid()) {
      try {
        ent.addTag("ec_ranking_text");
        ent.nameTag = buildKillRankingText();
      } catch {
        // 無視
      }
    }
    player.playSound("random.orb", { volume: 0.75, pitch: 1.35 });
    player.sendMessage(tr(lang, "rankingSpawnMsg"));
  } catch {
    // 無視
  }
}

function clearKillRankingEntities(player) {
  const lang = player ? getPlayerLang(player) : "ja";
  let removed = 0;
  for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
    try {
      const dim = world.getDimension(dimId);
      const list = dim.getEntities({ type: RANKING_ENTITY_ID });
      for (const ent of list) {
        if (!ent || !ent.isValid()) continue;
        try {
          if (ent.hasTag(POWER_ORB_LABEL_TAG)) continue;
        } catch {}
        try {
          ent.triggerEvent("elemental:despawn");
        } catch {
          // 無視
        }
        try {
          ent.remove();
        } catch {
          // 無視
        }
        removed++;
      }
    } catch {
      // 未ロードディメンションは無視
    }
  }
  if (player && player.isValid()) {
    try {
      player.playSound("random.pop", { volume: 0.7, pitch: removed > 0 ? 1.2 : 0.7 });
      player.sendMessage(
        removed > 0 ? tr(lang, "rankingClearMsg", { n: removed }) : tr(lang, "rankingNoneMsg")
      );
    } catch {
      // 無視
    }
  }
}

function recordDummyDamage(dummy, rawDamage, attacker) {
  if (!dummy || !dummy.isValid()) return;
  resetDummyHealth(dummy);
  const dmg = Math.max(0, Number(rawDamage) || 0);
  if (dmg <= 0) return;
  const now = Date.now();
  let st = dummyStatsMap.get(dummy.id);
  if (!st || now - st.lastAt > DUMMY_RESET_IDLE_MS) {
    st = { total: 0, lastHit: 0, hits: [], lastAt: now, resetSeq: 0 };
    dummyStatsMap.set(dummy.id, st);
  }
  st.total += dmg;
  st.lastHit = dmg;
  st.lastAt = now;
  st.resetSeq += 1;
  st.hits.push({ at: now, dmg });
  const cutoff = now - DUMMY_DPS_WINDOW_MS;
  while (st.hits.length > 0 && st.hits[0].at < cutoff) {
    st.hits.shift();
  }
  let sumWindow = 0;
  for (const h of st.hits) sumWindow += h.dmg;
  const spanSec =
    st.hits.length >= 2
      ? Math.max(1.0, (now - st.hits[0].at) / 1000)
      : 1.0;
  const dps = sumWindow / spanSec;
  const hitTxt = formatDummyDmg(st.lastHit);
  const dpsTxt = formatDummyDmg(dps);
  const totalTxt = formatDummyDmg(st.total);
  const lang = attacker && attacker.typeId === "minecraft:player" ? getPlayerLang(attacker) : "ja";
  try {
    dummy.nameTag = tr(lang, "dummyStatsTag", { hit: hitTxt, dps: dpsTxt, total: totalTxt });
  } catch {
    // 無視
  }
  if (attacker && attacker.typeId === "minecraft:player" && attacker.isValid()) {
    setHeldActionBar(
      attacker,
      tr(lang, "dummyHitBar", { hit: hitTxt, dps: dpsTxt, total: totalTxt }),
      2200,
      3
    );
  }
  const mySeq = st.resetSeq;
  system.runTimeout(() => {
    const cur = dummyStatsMap.get(dummy.id);
    if (!cur || cur.resetSeq !== mySeq) return;
    dummyStatsMap.delete(dummy.id);
    if (dummy.isValid()) {
      try {
        dummy.nameTag = tr(lang, "dummyIdleTag");
      } catch {
        // 無視
      }
      resetDummyHealth(dummy);
    }
  }, Math.round((DUMMY_RESET_IDLE_MS / 1000) * 20));
}

function openDummyMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const form = new ActionFormData()
    .title(tr(lang, "dummyTitle"))
    .body(tr(lang, "dummyBody"))
    .button(tr(lang, "btnDummySpawn"), "textures/ui/ec_icon_dummy_spawn")
    .button(tr(lang, "btnDummyClear"), "textures/ui/ec_icon_dummy_clear")
    .button(tr(lang, "btnBack"), "textures/ui/ec_icon_back");

  showFormSafe(player, form, (sel) => {
    if (sel === 0) {
      spawnTrainingDummy(player);
    } else if (sel === 1) {
      clearTrainingDummies(player);
    } else {
      openGachaMenu(player);
    }
  });
}

const RESPAWN_SETTLE_TICKS = 10;

function isNearLocation(player, targetLoc, maxDist = 4.0) {
  if (!player || !player.isValid() || !targetLoc) return false;
  try {
    const loc = player.location;
    const dx = loc.x - targetLoc.x;
    const dy = loc.y - targetLoc.y;
    const dz = loc.z - targetLoc.z;
    return dx * dx + dy * dy + dz * dz <= maxDist * maxDist;
  } catch {
    return false;
  }
}

function setPlayerNativeSpawnPoint(player, targetLoc) {
  if (!player || !player.isValid() || !targetLoc) return;
  try {
    if (typeof player.setSpawnPoint === "function") {
      const dim = world.getDimension("minecraft:overworld");
      player.setSpawnPoint({
        dimension: dim,
        x: Math.floor(targetLoc.x),
        y: Math.floor(targetLoc.y),
        z: Math.floor(targetLoc.z),
      });
    }
  } catch {
    // 非対応環境や未ロードチャンクは無視
  }
}

/**
 * 同一ディメンションでは dimension オプションを渡さずにワープする。
 * Bedrock の不要なディメンション遷移ハンドシェイクによるリスポーン同期ズレ（硬直・ネームタグ低下・当たり判定消失）を軽減します。
 */
function safeTeleportPlayer(player, targetLoc, yaw = null) {
  if (!player || !player.isValid() || !targetLoc) return;
  let needDimChange = false;
  let targetDim = null;
  try {
    targetDim = world.getDimension("minecraft:overworld");
    needDimChange = !player.dimension || player.dimension.id !== targetDim.id;
  } catch {
    needDimChange = false;
  }
  const opts = {};
  if (needDimChange && targetDim) opts.dimension = targetDim;
  if (yaw !== null) opts.rotation = { x: 0, y: yaw };
  try {
    if (Object.keys(opts).length > 0) {
      player.teleport(targetLoc, opts);
    } else {
      player.teleport(targetLoc);
    }
  } catch {
    try {
      player.teleport(targetLoc);
    } catch {
      // 無視
    }
  }
  if (yaw !== null) {
    try {
      if (typeof player.setRotation === "function") {
        player.setRotation({ x: 0, y: yaw });
      }
    } catch {
      // 無視
    }
  }
}

function teleportToLobbySpawn(player) {
  if (!player || !player.isValid()) return;
  setPlayerNativeSpawnPoint(player, LOBBY_SPAWN_LOC);
  safeTeleportPlayer(player, LOBBY_SPAWN_LOC, 0);
}

function teleportToPvpSpawn(player) {
  if (!player || !player.isValid()) return;
  setPlayerNativeSpawnPoint(player, PVP_ARENA_SPAWN_LOC);
  safeTeleportPlayer(player, PVP_ARENA_SPAWN_LOC, null);
}

function unstickPlayer(player) {
  if (!player || !player.isValid()) return;
  const pid = player.id;
  pendingResetOnSpawn.delete(pid);
  pendingClearRoleOnSpawn.delete(pid);
  pendingPvpRespawnOnSpawn.delete(pid);
  pendingOneVOneRespawnOnSpawn.delete(pid);
  virtualDeathCooldownMap.delete(pid);
  clearPlayerCombatStateMaps(pid);
  pendingTwoVTwoSpectateOnSpawn.delete(pid);
  restoreTwoVTwoSpectatorGameMode(player);
  resetAwakeningXpBar(player);
  clearTransientCombatEffects(player);
  try {
    lockPlayerMovementAndJump(player, false);
    setThirdPersonCamera(player, false, true);
  } catch {
    // 無視
  }
  try {
    if (player.hasTag("1v1")) player.removeTag("1v1");
    if (player.hasTag("pvp")) player.removeTag("pvp");
    if (!player.hasTag("lobby")) player.addTag("lobby");
  } catch {
    // 無視
  }
  teleportToLobbySpawn(player);
  try {
    player.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
  } catch {
    // 無視
  }
  fullHealPlayer(player);
  ensureInfiniteWeakness(player);
  ensureInfiniteSaturation(player);
  ensurePlayerItem(player, GACHA_SCROLL_ID);
  try {
    player.playSound("random.orb", { volume: 0.7, pitch: 1.3 });
    player.sendMessage("§a[復旧] §f位置・視点・操作ロックを解除しロビーへ戻しました。（治らない場合は一度ワールドへ入り直してください）");
  } catch {
    // 無視
  }
}

const TRANSIENT_COMBAT_EFFECTS = [
  "health_boost",
  "levitation",
  "slow_falling",
  "slowness",
  "blindness",
  "darkness",
  "nausea",
  "poison",
  "wither",
  "invisibility",
  "night_vision",
  "jump_boost",
  "speed",
  "strength",
  "fire_resistance",
  "absorption",
  "regeneration",
  "mining_fatigue",
];

function isEntityAlive(entity) {
  if (!entity || !entity.isValid()) return false;
  try {
    const hp = entity.getComponent("minecraft:health");
    if (hp && typeof hp.currentValue === "number") {
      return hp.currentValue > 0;
    }
  } catch {
    return false;
  }
  return true;
}

function clearTransientCombatEffects(player) {
  if (!player || !player.isValid()) return;
  for (const eff of TRANSIENT_COMBAT_EFFECTS) {
    try {
      player.removeEffect(eff);
    } catch {
      // 無視
    }
  }
  try {
    player.extinguishFire(false);
  } catch {
    // 無視
  }
}

function clearPlayerCombatStateMaps(pid) {
  lobbyReturnMap.delete(pid);
  lastAttackerMap.delete(pid);
  lastDealtDamageAtMap.delete(pid);
  sneakHoldStepsMap.delete(pid);
  prevSneakingMap.delete(pid);
  parryWindowUntilMap.delete(pid);
  parryCooldownMap.delete(pid);
  parryImmuneUntilMap.delete(pid);
  primedElementMap.delete(pid);
  reactionCooldownMap.delete(pid);
  comboMap.delete(pid);
  killStreakMap.delete(pid);
  mistHistoryMap.delete(pid);
  noFallUntilMap.delete(pid);
  noFallImpactShieldUntilMap.delete(pid);
  noFallAirborneSet.delete(pid);
  castingPlayers.delete(pid);
  swingingPlayers.delete(pid);
  activeRoleMap.delete(pid);
  awakeningXpMap.delete(pid);
  awakeningLevelMap.delete(pid);
}

function performLobbyReset(player, teleportToLobby = false, keepPvp = false) {
  if (!player || !player.isValid()) return;
  const pid = player.id;
  clearPlayerCombatStateMaps(pid);
  pendingTwoVTwoSpectateOnSpawn.delete(pid);
  restoreTwoVTwoSpectatorGameMode(player);
  resetAwakeningXpBar(player);
  try {
    stripOtherRoleItems(player, new Set());
  } catch {
    // 無視
  }
  clearTransientCombatEffects(player);
  try {
    lockPlayerMovementAndJump(player, false);
    setThirdPersonCamera(player, false);
  } catch {
    // 無視
  }
  try {
    if (player.hasTag("1v1")) player.removeTag("1v1");
  } catch {
    // 無視
  }
  if (keepPvp) {
    try {
      if (!player.hasTag("pvp")) player.addTag("pvp");
    } catch {
      // 無視
    }
  } else {
    try {
      if (player.hasTag("pvp")) player.removeTag("pvp");
    } catch {
      // 無視
    }
  }
  try {
    if (!player.hasTag("lobby")) player.addTag("lobby");
  } catch {
    // 無視
  }
  if (keepPvp) {
    wasPvpLobbySet.add(pid);
  }
  if (teleportToLobby) {
    const dest = keepPvp ? PVP_ARENA_SPAWN_LOC : LOBBY_SPAWN_LOC;
    setPlayerNativeSpawnPoint(player, dest);
    if (!isNearLocation(player, dest, 3.5)) {
      if (keepPvp) {
        teleportToPvpSpawn(player);
      } else {
        teleportToLobbySpawn(player);
      }
    }
    try {
      player.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
    } catch {
      // 無視
    }
    if (isEntityAlive(player)) {
      fullHealPlayer(player);
    }
  }
}

function ensureInfiniteWeakness(player) {
  if (!player || !player.isValid()) return;
  try {
    const cur = player.getEffect("weakness");
    if (cur && cur.amplifier >= 255 && (cur.duration === -1 || cur.duration >= 20 * 60 * 60)) {
      return;
    }
  } catch {
    // 取得失敗時はそのまま付与を試行
  }
  try {
    player.runCommandAsync("effect @s weakness infinite 255 true").catch(() => {
      try {
        player.addEffect("weakness", 20000000, {
          amplifier: 255,
          showParticles: false,
        });
      } catch {
        // 無視
      }
    });
  } catch {
    try {
      player.addEffect("weakness", 20000000, {
        amplifier: 255,
        showParticles: false,
      });
    } catch {
      // 無視
    }
  }
}

function ensureInfiniteSaturation(player) {
  if (!player || !player.isValid()) return;
  try {
    const cur = player.getEffect("saturation");
    if (cur && (cur.duration === -1 || cur.duration >= 20 * 60 * 60)) {
      return;
    }
  } catch {
    // 取得失敗時はそのまま付与を試行
  }
  try {
    player.runCommandAsync("effect @s saturation infinite 0 true").catch(() => {
      try {
        player.addEffect("saturation", 20000000, {
          amplifier: 0,
          showParticles: false,
        });
      } catch {
        // 無視
      }
    });
  } catch {
    try {
      player.addEffect("saturation", 20000000, {
        amplifier: 0,
        showParticles: false,
      });
    } catch {
      // 無視
    }
  }
}

function teleportToOneVOneRespawn(player) {
  if (!player || !player.isValid()) return;
  setPlayerNativeSpawnPoint(player, ONE_V_ONE_RESPAWN_LOC);
  safeTeleportPlayer(player, ONE_V_ONE_RESPAWN_LOC, 0);
}

function allocateOneVOneArenaSlot() {
  let slot = 0;
  while (usedOneVOneSlots.has(slot)) {
    slot++;
  }
  usedOneVOneSlots.add(slot);
  const col = slot % 8;
  const row = Math.floor(slot / 8);
  return {
    slot,
    cx: ONE_V_ONE_ARENA_BASE_X - col * ONE_V_ONE_ARENA_SPACING,
    cy: ONE_V_ONE_ARENA_BASE_Y,
    cz: ONE_V_ONE_ARENA_BASE_Z + row * ONE_V_ONE_ARENA_SPACING,
  };
}

function runDimCmdSafe(dim, cmd) {
  if (!dim || !cmd) return;
  try {
    if (typeof dim.runCommandAsync === "function") {
      dim.runCommandAsync(cmd).catch(() => {});
    } else if (typeof dim.runCommand === "function") {
      dim.runCommand(cmd);
    }
  } catch {
    // 未ロードチャンク等は無視（リトライ側で補完）
  }
}

function resetPlayerCooldowns(playerId) {
  if (!playerId) return;
  const prefix = playerId + ":";
  for (const key of Array.from(cooldownMap.keys())) {
    if (key.startsWith(prefix)) cooldownMap.delete(key);
  }
  for (const key of Array.from(cooldownActiveKeys)) {
    if (key.startsWith(prefix)) cooldownActiveKeys.delete(key);
  }
  weaponSwingCooldownMap.delete(playerId);
  weaponOnHitCooldownMap.delete(playerId);
}

function buildOneVOneArena(dim, cx, cy, cz, theme = ONE_V_ONE_THEMES[0]) {
  if (!dim) return;
  const t = theme || ONE_V_ONE_THEMES[0];
  const r = ONE_V_ONE_ARENA_HALF;
  const w = r + 1; // 外側バリア壁（±21）
  const h = ONE_V_ONE_ARENA_HEIGHT;
  const topY = cy + h + 1; // 天井バリア（y: 21）
  const xMin = cx - r;
  const xMax = cx + r;
  const zMin = cz - r;
  const zMax = cz + r;
  const wxMin = cx - w;
  const wxMax = cx + w;
  const wzMin = cz - w;
  const wzMax = cz + w;
  const cmds = [
    // 床下バリア（万が一の突き抜け防止）
    \`fill \${wxMin} \${cy - 1} \${wzMin} \${wxMax} \${cy - 1} \${wzMax} barrier\`,
    // 外枠・バリア境界が見える縁フロア
    \`fill \${xMin} \${cy} \${zMin} \${xMax} \${cy} \${zMax} \${t.outer}\`,
    // 内側縁取りライン（見えない壁との境界がひと目でわかる）
    \`fill \${xMin + 1} \${cy} \${zMin + 1} \${xMax - 1} \${cy} \${zMax - 1} \${t.border}\`,
    // 内側アリーナ床
    \`fill \${cx - (r - 2)} \${cy} \${cz - (r - 2)} \${cx + (r - 2)} \${cy} \${cz + (r - 2)} \${t.inner}\`,
    // 中央ライン＆中央リング光源
    \`fill \${cx - (r - 2)} \${cy} \${cz} \${cx + (r - 2)} \${cy} \${cz} \${t.line}\`,
    \`setblock \${cx} \${cy} \${cz} \${t.light}\`,
    // 四隅＆中間ライト（夜の暗さ対策＋端の視認性向上）
    \`setblock \${xMin + 1} \${cy} \${zMin + 1} \${t.light}\`,
    \`setblock \${xMax - 1} \${cy} \${zMin + 1} \${t.light}\`,
    \`setblock \${xMin + 1} \${cy} \${zMax - 1} \${t.light}\`,
    \`setblock \${xMax - 1} \${cy} \${zMax - 1} \${t.light}\`,
    \`setblock \${cx} \${cy} \${zMin + 1} \${t.light}\`,
    \`setblock \${cx} \${cy} \${zMax - 1} \${t.light}\`,
    \`setblock \${xMin + 1} \${cy} \${cz} \${t.light}\`,
    \`setblock \${xMax - 1} \${cy} \${cz} \${t.light}\`,
    // スポーン目印（エメラルド側 / レッドストーン側）
    \`setblock \${cx} \${cy} \${cz - 14} emerald_block\`,
    \`setblock \${cx} \${cy} \${cz + 14} redstone_block\`,
    // 内部空間を2分割してairでクリア（fill上限32,768未満: 各16,810ブロック）
    \`fill \${xMin} \${cy + 1} \${zMin} \${xMax} \${cy + 10} \${zMax} air\`,
    \`fill \${xMin} \${cy + 11} \${zMin} \${xMax} \${cy + h} \${zMax} air\`,
    // 四隅の装飾ピラー＆ビーコン風ライト（移動の邪魔にならない角1マス）
    \`fill \${xMin} \${cy + 1} \${zMin} \${xMin} \${cy + 4} \${zMin} \${t.pillar}\`,
    \`setblock \${xMin} \${cy + 5} \${zMin} \${t.light}\`,
    \`fill \${xMax} \${cy + 1} \${zMin} \${xMax} \${cy + 4} \${zMin} \${t.pillar}\`,
    \`setblock \${xMax} \${cy + 5} \${zMin} \${t.light}\`,
    \`fill \${xMin} \${cy + 1} \${zMax} \${xMin} \${cy + 4} \${zMax} \${t.pillar}\`,
    \`setblock \${xMin} \${cy + 5} \${zMax} \${t.light}\`,
    \`fill \${xMax} \${cy + 1} \${zMax} \${xMax} \${cy + 4} \${zMax} \${t.pillar}\`,
    \`setblock \${xMax} \${cy + 5} \${zMax} \${t.light}\`,
    // 4面のバリア壁（y: 0..21）
    \`fill \${wxMin} \${cy} \${wzMin} \${wxMin} \${topY} \${wzMax} barrier\`,
    \`fill \${wxMax} \${cy} \${wzMin} \${wxMax} \${topY} \${wzMax} barrier\`,
    \`fill \${wxMin} \${cy} \${wzMin} \${wxMax} \${topY} \${wzMin} barrier\`,
    \`fill \${wxMin} \${cy} \${wzMax} \${wxMax} \${topY} \${wzMax} barrier\`,
    // 天井バリア（y: 21）
    \`fill \${wxMin} \${topY} \${wzMin} \${wxMax} \${topY} \${wzMax} barrier\`,
  ];
  for (const cmd of cmds) {
    runDimCmdSafe(dim, cmd);
  }
}

function getOneVOneMatchForPlayer(playerId) {
  const mid = playerOneVOneMatchMap.get(playerId);
  if (!mid) return null;
  return oneVOneMatchesById.get(mid) ?? null;
}

function isPlayerProtectedInOneVOnePhase(playerId) {
  const m = getOneVOneMatchForPlayer(playerId);
  if (!m) return false;
  return m.state === "building" || m.state === "countdown" || m.state === "ending";
}

function isPlayerFrozenInOneVOneCountdown(playerId) {
  const m = getOneVOneMatchForPlayer(playerId);
  if (!m) return false;
  return m.state === "building" || m.state === "countdown";
}

function clearOneVOneMatchTimers(match) {
  if (!match || !Array.isArray(match.timers)) return;
  for (const tid of match.timers) {
    try {
      system.clearRun(tid);
    } catch {
      // 無視
    }
  }
  match.timers.length = 0;
}

function releaseOneVOneMatch(match) {
  if (!match) return;
  clearOneVOneMatchTimers(match);
  for (const pid of match.playerIds) {
    const p = findOnlinePlayerById(pid);
    if (p) {
      lockPlayerMovementAndJump(p, false);
    }
    if (playerOneVOneMatchMap.get(pid) === match.id) {
      playerOneVOneMatchMap.delete(pid);
    }
  }
  oneVOneMatchesById.delete(match.id);
  usedOneVOneSlots.delete(match.slot);
}

function resetPlayerToOneVOneRespawn(player, teleportNow = true) {
  if (!player || !player.isValid()) return;
  const pid = player.id;
  clearPlayerCombatStateMaps(pid);
  pendingTwoVTwoSpectateOnSpawn.delete(pid);
  restoreTwoVTwoSpectatorGameMode(player);
  resetAwakeningXpBar(player);
  pendingPvpRespawnOnSpawn.delete(pid);
  try {
    stripOtherRoleItems(player, new Set());
  } catch {
    // 無視
  }
  clearTransientCombatEffects(player);
  try {
    lockPlayerMovementAndJump(player, false);
    setThirdPersonCamera(player, false);
  } catch {
    // 無視
  }
  try {
    if (player.hasTag("1v1")) player.removeTag("1v1");
    if (player.hasTag("2v2")) player.removeTag("2v2");
    if (player.hasTag("team_red")) player.removeTag("team_red");
    if (player.hasTag("team_blue")) player.removeTag("team_blue");
  } catch {
    // 無視
  }
  try {
    if (player.hasTag("pvp")) player.removeTag("pvp");
  } catch {
    // 無視
  }
  try {
    if (!player.hasTag("lobby")) player.addTag("lobby");
  } catch {
    // 無視
  }
  try {
    player.extinguishFire(false);
  } catch {
    // 無視
  }
  if (teleportNow) {
    setPlayerNativeSpawnPoint(player, ONE_V_ONE_RESPAWN_LOC);
    if (!isNearLocation(player, ONE_V_ONE_RESPAWN_LOC, 3.5)) {
      teleportToOneVOneRespawn(player);
    }
    try {
      player.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
    } catch {
      // 無視
    }
    if (isEntityAlive(player)) {
      fullHealPlayer(player);
    }
  }
  ensureInfiniteWeakness(player);
  ensureInfiniteSaturation(player);
}

function findOnlinePlayerById(pid) {
  for (const p of world.getAllPlayers()) {
    if (p && p.isValid() && p.id === pid) return p;
  }
  return null;
}

function teleportPlayerToOneVOneSpawn(player, loc, yaw) {
  if (!player || !player.isValid()) return;
  safeTeleportPlayer(player, loc, yaw);
}

function equipPlayerForOneVOne(player) {
  if (!player || !player.isValid()) return;
  const roleTag = resolvePlayerRoleTag(player, null);
  if (!roleTag) return;
  const role = ROLE_CONFIG[roleTag];
  if (!role) return;
  activeRoleMap.set(player.id, roleTag);
  ensurePlayerItem(player, role.weaponId);
  ensurePlayerItem(player, role.skillId);
  ensurePlayerItem(player, role.ultId);
  fullHealPlayer(player);
}

function startOneVOneMatch(players) {
  if (!Array.isArray(players) || players.length === 0) return;
  const isSolo = players.length === 1;
  const dim = (() => {
    try {
      return world.getDimension("minecraft:overworld");
    } catch {
      return players[0].dimension;
    }
  })();
  const { slot, cx, cy, cz } = allocateOneVOneArenaSlot();
  const matchId = "1v1_" + (++oneVOneMatchSeq);
  const spawnLocs = {};
  const playerIds = [];
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    playerIds.push(p.id);
    const zOffset = i === 0 ? -14 : 14;
    const yaw = i === 0 ? 0 : 180;
    spawnLocs[p.id] = { x: cx + 0.5, y: cy + 1.05, z: cz + zOffset + 0.5, yaw };
  }
  const theme = ONE_V_ONE_THEMES[Math.floor(Math.random() * ONE_V_ONE_THEMES.length)];
  const match = {
    id: matchId,
    slot,
    dimId: dim.id,
    cx,
    cy,
    cz,
    theme,
    playerIds,
    isSolo,
    state: "building",
    createdAt: Date.now(),
    fightStartedAt: 0,
    winnerId: null,
    loserId: null,
    spawnLocs,
    timers: [],
  };
  oneVOneMatchesById.set(matchId, match);
  for (const pid of playerIds) {
    playerOneVOneMatchMap.set(pid, matchId);
  }

  const getRoleShort = (pl) => {
    const rt = resolvePlayerRoleTag(pl, null);
    if (!rt || !ROLE_CONFIG[rt]) return "未選択";
    return ROLE_CONFIG[rt].label;
  };
  const vsLine =
    players.length === 2
      ? "§b" + players[0].name + " §7[" + getRoleShort(players[0]) + "] §fVS §c" + players[1].name + " §7[" + getRoleShort(players[1]) + "]"
      : "§dソロテスト §7[" + getRoleShort(players[0]) + "]";

  for (const p of players) {
    lobbyReturnMap.delete(p.id);
    castingPlayers.delete(p.id);
    swingingPlayers.delete(p.id);
    comboMap.delete(p.id);
    lastAttackerMap.delete(p.id);
    // 試合開始時に全クールタイムを即リセットして公平な状態で開幕！
    resetPlayerCooldowns(p.id);
    try {
      if (p.hasTag("lobby")) p.removeTag("lobby");
      if (p.hasTag("pvp")) p.removeTag("pvp");
      if (!p.hasTag("1v1")) p.addTag("1v1");
    } catch {
      // 無視
    }
    try {
      p.extinguishFire(false);
      p.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
      p.addEffect("slow_falling", 20 * 3, { amplifier: 0, showParticles: false });
    } catch {
      // 無視
    }
    equipPlayerForOneVOne(p);
    const sp = spawnLocs[p.id];
    teleportPlayerToOneVOneSpawn(p, { x: sp.x, y: sp.y + 1, z: sp.z }, sp.yaw);
    lockPlayerMovementAndJump(p, true);
    try {
      p.playSound("mob.endermen.portal", { volume: 0.85, pitch: 1.0 });
      p.sendMessage(
        isSolo
          ? "§d[1v1テスト] §fステージ " + theme.name + " §fを生成中… (" + cx + ", " + cy + ", " + cz + ")"
          : "§d[1v1] §f" + vsLine + " §8| §fステージ: " + theme.name
      );
    } catch {
      // 無視
    }
  }

  // チャンク読み込み後に確実にビルド（即1回＋6tick後＋14tick後に再同期）
  buildOneVOneArena(dim, cx, cy, cz, theme);
  const tBuild1 = system.runTimeout(() => {
    if (match.state !== "building") return;
    buildOneVOneArena(dim, cx, cy, cz, theme);
    for (const pid of match.playerIds) {
      const p = findOnlinePlayerById(pid);
      const sp = match.spawnLocs[pid];
      if (p && sp) {
        teleportPlayerToOneVOneSpawn(p, { x: sp.x, y: sp.y, z: sp.z }, sp.yaw);
        lockPlayerMovementAndJump(p, true);
      }
    }
  }, 6);
  match.timers.push(tBuild1);

  const tBuild2 = system.runTimeout(() => {
    if (match.state !== "building") return;
    buildOneVOneArena(dim, cx, cy, cz, theme);
    match.state = "countdown";
    for (const pid of match.playerIds) {
      const p = findOnlinePlayerById(pid);
      const sp = match.spawnLocs[pid];
      if (!p || !sp) continue;
      teleportPlayerToOneVOneSpawn(p, { x: sp.x, y: sp.y, z: sp.z }, sp.yaw);
      equipPlayerForOneVOne(p);
      resetPlayerCooldowns(pid);
      try {
        p.removeEffect("slow_falling");
      } catch {
        // 無視
      }
      ensureInfiniteWeakness(p);
      ensureInfiniteSaturation(p);
      lockPlayerMovementAndJump(p, true);
    }

    const steps = [
      { delay: 0, title: "§e§l3", sub: match.isSolo ? theme.name + " §7(ソロテスト)" : vsLine, pitch: 1.0 },
      { delay: 20, title: "§6§l2", sub: theme.name, pitch: 1.15 },
      { delay: 40, title: "§c§l1", sub: theme.name, pitch: 1.3 },
    ];
    for (const st of steps) {
      const tid = system.runTimeout(() => {
        if (match.state !== "countdown") return;
        for (const pid of match.playerIds) {
          const p = findOnlinePlayerById(pid);
          if (!p) continue;
          try {
            p.onScreenDisplay.setTitle(st.title, {
              subtitle: st.sub,
              fadeInDuration: 2,
              stayDuration: 16,
              fadeOutDuration: 4,
            });
            p.playSound("note.pling", { volume: 0.85, pitch: st.pitch });
            spawnCircleParticles(p.dimension, p.location, 1.4, 8, theme.particle, 0.9);
          } catch {
            // 無視
          }
        }
      }, st.delay);
      match.timers.push(tid);
    }

    const tStart = system.runTimeout(() => {
      if (match.state !== "countdown") return;
      match.state = "active";
      match.fightStartedAt = Date.now();
      for (const pid of match.playerIds) {
        const p = findOnlinePlayerById(pid);
        if (!p) continue;
        try {
          const res = p.getEffect("resistance");
          if (res && res.amplifier >= 4) p.removeEffect("resistance");
        } catch {
          // 無視
        }
        fullHealPlayer(p);
        resetPlayerCooldowns(pid);
        lockPlayerMovementAndJump(p, false);
        ensureInfiniteWeakness(p);
        ensureInfiniteSaturation(p);
        try {
          p.onScreenDisplay.setTitle(match.isSolo ? "§a§lSTART!" : "§c§lFIGHT!", {
            subtitle: match.isSolo ? "§7テスト確認後は「ロビーに戻る」または /kill で退出" : theme.name + " §f— 相手を倒せ！",
            fadeInDuration: 2,
            stayDuration: 22,
            fadeOutDuration: 10,
          });
          p.playSound("random.orb", { volume: 0.9, pitch: 1.5 });
          p.playSound("mob.enderdragon.growl", { volume: 0.45, pitch: 1.35 });
          spawnCircleParticles(p.dimension, p.location, 2.0, 14, theme.particle, 1.1);
        } catch {
          // 無視
        }
      }
    }, 60);
    match.timers.push(tStart);
  }, 14);
  match.timers.push(tBuild2);
}

function triggerOneVOneVictory(match, winnerId, grantKillBaseCoin = false) {
  if (!match || match.state === "ending") return;
  match.state = "ending";
  match.winnerId = winnerId;
  clearOneVOneMatchTimers(match);

  const winner = findOnlinePlayerById(winnerId);
  if (!winner) {
    releaseOneVOneMatch(match);
    return;
  }

  const prevWins = getScore(winner, "ec_1v1_wins");
  const prevStreak = getScore(winner, "ec_1v1_streak");
  const newWins = prevWins + 1;
  const newStreak = prevStreak + 1;
  setScore(winner, "ec_1v1_wins", newWins);
  setScore(winner, "ec_1v1_streak", newStreak);
  const loserPlayer = match.loserId ? findOnlinePlayerById(match.loserId) : null;
  if (loserPlayer) {
    setScore(loserPlayer, "ec_1v1_streak", 0);
  }
  const streakBonus = Math.min(250, Math.max(0, (newStreak - 1) * 50));
  const bonusCoins = ONE_V_ONE_WIN_BONUS_COINS + streakBonus + (grantKillBaseCoin ? 100 : 0);
  try {
    winner.extinguishFire(false);
    winner.removeEffect("poison");
    winner.removeEffect("wither");
    winner.removeEffect("slowness");
    winner.removeEffect("blindness");
    winner.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
  } catch {
    // 無視
  }
  fullHealPlayer(winner);
  resetPlayerCooldowns(winner.id);
  lockPlayerMovementAndJump(winner, false);
  setThirdPersonCamera(winner, false);
  castingPlayers.delete(winner.id);
  swingingPlayers.delete(winner.id);

  const earned = grantCoins(winner, bonusCoins, newStreak >= 2 ? "1v1勝利(" + newStreak + "連勝!)" : "1v1勝利ボーナス");
  const streakNote = newStreak >= 2 ? " §6(" + newStreak + "連勝!)" : "";
  try {
    winner.onScreenDisplay.setTitle("§6§lVICTORY!", {
      subtitle: "§e+" + earned + " コイン" + streakNote + " §7| 通算" + newWins + "勝",
      fadeInDuration: 5,
      stayDuration: 55,
      fadeOutDuration: 15,
    });
    winner.sendMessage(
      "§6§l[1v1勝利!] §f通算 §b" + newWins + "勝" + streakNote + " §f/ ボーナス §e+" + earned + "コイン §f獲得！"
    );
    winner.playSound("ui.toast.challenge_complete", { volume: 0.9, pitch: 1.0 });
    winner.playSound("random.levelup", { volume: 0.85, pitch: 1.1 });
    if (newStreak >= 3) {
      for (const p of world.getAllPlayers()) {
        if (!p || !p.isValid()) continue;
        try {
          p.sendMessage("§6§l[1v1連勝] §e" + winner.name + " §fが1v1で §c§l" + newStreak + "連勝 §fを達成中！");
        } catch {}
      }
    }
  } catch {
    // 無視
  }

  // 勝利演出（花火パーティクル＋サウンドを数回再生してから0 64 41へ帰還）
  const fxOffsets = [0, 15, 30, 45, 60];
  for (let i = 0; i < fxOffsets.length; i++) {
    const tid = system.runTimeout(() => {
      const wp = findOnlinePlayerById(winnerId);
      if (!wp) return;
      try {
        const wloc = wp.location;
        spawnCircleParticles(wp.dimension, wloc, 1.8, 8, "minecraft:totem_particle", 1.2 + (i % 2) * 0.6);
        spawnCircleParticles(wp.dimension, wloc, 1.2, 6, "minecraft:endrod", 2.0);
        if (i % 2 === 0) {
          wp.playSound("firework.launch", { volume: 0.65, pitch: 1.0 + i * 0.08 });
        } else {
          wp.playSound("firework.twinkle", { volume: 0.6, pitch: 1.2 });
        }
      } catch {
        // 無視
      }
    }, fxOffsets[i]);
    match.timers.push(tid);
  }

  const tEnd = system.runTimeout(() => {
    const wp = findOnlinePlayerById(winnerId);
    releaseOneVOneMatch(match);
    if (wp) {
      resetPlayerToOneVOneRespawn(wp, true);
      try {
        wp.playSound("mob.endermen.portal", { volume: 0.75, pitch: 1.2 });
      } catch {
        // 無視
      }
    }
  }, ONE_V_ONE_VICTORY_DELAY_TICKS);
  match.timers.push(tEnd);
}

function handleOneVOnePlayerFinished(loserId, explicitKillerId = null, reason = "death") {
  const match = getOneVOneMatchForPlayer(loserId);
  if (!match) return false;
  if (match.isSolo) {
    releaseOneVOneMatch(match);
    return true;
  }
  if (match.state === "ending") {
    return true;
  }
  match.loserId = loserId;
  let winnerId = null;
  for (const pid of match.playerIds) {
    if (pid !== loserId) {
      winnerId = pid;
      break;
    }
  }
  if (!winnerId) {
    releaseOneVOneMatch(match);
    return true;
  }
  const grantKillBaseCoin = reason !== "kill" || explicitKillerId !== winnerId;
  triggerOneVOneVictory(match, winnerId, grantKillBaseCoin);
  return true;
}

function tryStartOneVOneMatchmaking() {
  const allPlayers = world.getAllPlayers().filter((p) => p && p.isValid());
  const queued = [];
  for (const p of allPlayers) {
    if (playerOneVOneMatchMap.has(p.id)) continue;
    try {
      if (p.hasTag("1v1") && p.hasTag("lobby")) {
        if (!resolvePlayerRoleTag(p, null)) {
          p.removeTag("1v1");
          p.sendMessage("§c[1v1] §fスキルを装備していないため待機が解除されました。");
          continue;
        }
        queued.push(p);
      }
    } catch {
      // 無視
    }
  }
  while (queued.length >= 2) {
    const p1 = queued.shift();
    const p2 = queued.shift();
    if (p1 && p2) {
      startOneVOneMatch([p1, p2]);
    }
  }
  // プレイヤーが snowman3108 しかいない場合は1人でもテストマッチを成立させる
  if (
    queued.length === 1 &&
    allPlayers.length === 1 &&
    String(queued[0].name || "").toLowerCase() === ONE_V_ONE_TEST_SOLO_NAME
  ) {
    startOneVOneMatch([queued[0]]);
  }
}

function handleOneVOneArmorStandTrigger(player, entity) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (!entity || entity.typeId !== "minecraft:armor_stand" || !entity.isValid()) return;
  try {
    if (!entity.hasTag("1v1")) return;
  } catch {
    return;
  }
  const now = Date.now();
  if (now - (oneVOneStandCooldownMap.get(player.id) ?? 0) < 600) return;
  oneVOneStandCooldownMap.set(player.id, now);

  // 既に1v1試合中なら無視
  if (playerOneVOneMatchMap.has(player.id)) return;

  // 既に1v1タグが付いていればキャンセル
  let has1v1 = false;
  try {
    has1v1 = player.hasTag("1v1");
  } catch {
    return;
  }
  if (has1v1) {
    try {
      player.removeTag("1v1");
      player.playSound("note.bass", { volume: 0.75, pitch: 0.85 });
      player.sendMessage("§e[1v1] §f1v1の参加待機をキャンセルしました。");
    } catch {
      // 無視
    }
    setHeldActionBar(player, "§e1v1待機をキャンセルしました", 1600, 3);
    return;
  }

  // スキル（役職）未装備では1v1に行けない
  const roleTag = resolvePlayerRoleTag(player, null);
  if (!roleTag) {
    const lang = getPlayerLang(player);
    try {
      player.playSound("note.bass", { volume: 0.7, pitch: 0.75 });
      player.sendMessage("§c[1v1] §f先に書物の「スキルの選択・変更」からスキルを装備してください。");
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "pvpNoRoleBar"), 1800, 3);
    return;
  }

  lobbyReturnMap.delete(player.id);
  try {
    if (player.hasTag("pvp")) player.removeTag("pvp");
    if (!player.hasTag("lobby")) player.addTag("lobby");
    if (!player.hasTag("1v1")) player.addTag("1v1");
    player.playSound("note.pling", { volume: 0.85, pitch: 1.25 });
    player.sendMessage("§d[1v1] §f1v1に参加登録しました！ §7(もう一度殴るか右クリックでキャンセル)");
  } catch {
    // 無視
  }
  const allNow = world.getAllPlayers();
  if (allNow.length < 10) {
    setHeldActionBar(player, "§d§l1v1 待機中… §7(再入力でキャンセル)", 2200, 3);
  }
  tryStartOneVOneMatchmaking();
  // マッチ成立前＆ワールド人数10人未満なら他のプレイヤーへ控えめに対戦募集を通知（連打スパム防止8秒）
  if (!playerOneVOneMatchMap.has(player.id) && world.getAllPlayers().length < 10) {
    const lastAnnounce = oneVOneQueueAnnounceAtMap.get(player.id) ?? 0;
    if (now - lastAnnounce >= 8000) {
      oneVOneQueueAnnounceAtMap.set(player.id, now);
      let qCount = 0;
      const curPlayers = world.getAllPlayers();
      for (const pl of curPlayers) {
        if (!pl || !pl.isValid() || playerOneVOneMatchMap.has(pl.id)) continue;
        try {
          if (pl.hasTag("1v1") && pl.hasTag("lobby")) qCount++;
        } catch {}
      }
      for (const pl of curPlayers) {
        if (!pl || !pl.isValid() || pl.id === player.id) continue;
        try {
          pl.sendMessage(
            "§d[1v1募集] §f" + player.name + " が対戦相手を待っています！ §7(現在 " + qCount + "/2人)"
          );
          pl.playSound("note.pling", { volume: 0.4, pitch: 1.4 });
        } catch {}
      }
    }
  }
}

// =============================================================================
// 試合中レベルアップ（覚醒ゲージ：Lv.1〜Lv.6・死亡やロビー帰還でリセット）
// =============================================================================
function getAwakeningLevelInfo(xp) {
  let info = AWAKENING_LEVELS[0];
  for (let i = 0; i < AWAKENING_LEVELS.length; i++) {
    if (xp >= AWAKENING_LEVELS[i].xp) info = AWAKENING_LEVELS[i];
  }
  return info;
}

function getAwakeningDmgMult(playerId) {
  if (!playerId) return 1.0;
  const lv = awakeningLevelMap.get(playerId) ?? 1;
  return (AWAKENING_LEVELS[lv - 1] || AWAKENING_LEVELS[0]).dmgMult;
}

function getAwakeningCtMult(playerId) {
  if (!playerId) return 1.0;
  const lv = awakeningLevelMap.get(playerId) ?? 1;
  return (AWAKENING_LEVELS[lv - 1] || AWAKENING_LEVELS[0]).ctMult;
}

function resetAwakeningXpBar(player) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  try {
    if ((player.level ?? 0) !== 0 || (player.xpEarnedAtCurrentLevel ?? 0) !== 0) {
      player.resetLevel();
    }
  } catch {}
}

function syncAwakeningXpBar(player) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  let inLobby = false;
  try {
    inLobby = player.hasTag("lobby");
  } catch {
    return;
  }
  try {
    if (inLobby) {
      if ((player.level ?? 0) !== 0 || (player.xpEarnedAtCurrentLevel ?? 0) !== 0) {
        player.resetLevel();
      }
      return;
    }
    const xp = awakeningXpMap.get(player.id) ?? 0;
    const info = getAwakeningLevelInfo(xp);
    const targetLv = info.lv;
    const maxLv = AWAKENING_LEVELS[AWAKENING_LEVELS.length - 1].lv;
    if (player.level !== targetLv) {
      player.resetLevel();
      player.addLevels(targetLv);
    }
    const needed = Math.max(1, player.totalXpNeededForNextLevel ?? 7);
    let targetBarXp = 0;
    if (targetLv >= maxLv) {
      targetBarXp = Math.max(0, needed - 1);
    } else {
      const curBase = AWAKENING_LEVELS[targetLv - 1].xp;
      const nextBase = AWAKENING_LEVELS[targetLv].xp;
      const ratio = Math.max(0, Math.min(0.9999, (xp - curBase) / Math.max(1, nextBase - curBase)));
      targetBarXp = Math.min(needed - 1, Math.max(0, Math.floor(ratio * needed)));
    }
    const curBarXp = player.xpEarnedAtCurrentLevel ?? 0;
    if (curBarXp > targetBarXp) {
      player.resetLevel();
      player.addLevels(targetLv);
      if (targetBarXp > 0) player.addExperience(targetBarXp);
    } else if (targetBarXp > curBarXp) {
      player.addExperience(targetBarXp - curBarXp);
    }
  } catch {}
}

function grantAwakeningXp(player, amount) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid() || amount <= 0) return;
  try {
    if (player.hasTag("lobby")) return;
  } catch {
    return;
  }
  const pid = player.id;
  const prevXp = awakeningXpMap.get(pid) ?? 0;
  const prevLv = awakeningLevelMap.get(pid) ?? 1;
  const nextXp = prevXp + amount;
  awakeningXpMap.set(pid, nextXp);
  const info = getAwakeningLevelInfo(nextXp);
  awakeningLevelMap.set(pid, info.lv);
  syncAwakeningXpBar(player);
  if (info.lv > prevLv) {
    const dmgPct = Math.round((info.dmgMult - 1) * 100);
    const ctPct = Math.round((1 - info.ctMult) * 100);
    if (info.absAmp >= 0) {
      applyEffectSafe(player, "absorption", 30, info.absAmp);
    }
    applyEffectSafe(player, "regeneration", 3.0, 0);
    applyEffectSafe(player, "speed", 2.5, 0);
    try {
      spawnCircleParticles(player.dimension, { x: player.location.x, y: player.location.y + 0.5, z: player.location.z }, 1.8, 12, "minecraft:totem_particle", 0.5);
      player.playSound("random.levelup", { volume: 0.9, pitch: 1.0 + info.lv * 0.12 });
      player.sendMessage("§e§l[覚醒] §f" + info.label + " §fに到達！ §c火力+" + dmgPct + "％ §bCT-" + ctPct + "％ §6吸収ハート付与！");
      setHeldActionBar(player, "§e§l▲ 覚醒 " + info.label + " §f(火力+" + dmgPct + "％ / CT-" + ctPct + "％)", 2600, 4);
    } catch {}
  }
}

// =============================================================================
// 全員協力レイドボス（PvPマップ出現・トドメを刺した人が豪華報酬！）
// =============================================================================
function clearRaidBosses() {
  activeRaidBossId = null;
  raidBossDamageMap.clear();
  try {
    const dim = world.getDimension("minecraft:overworld");
    for (const ent of dim.getEntities({ type: RAID_BOSS_ENTITY_ID })) {
      if (!ent || !ent.isValid()) continue;
      try { ent.triggerEvent("elemental:despawn"); } catch {}
      try { ent.remove(); } catch {}
    }
  } catch {}
}

function updateRaidBossHpTag(boss, overrideDamage = 0) {
  if (!boss || !boss.isValid()) return null;
  let cur = 450;
  let max = 450;
  try {
    const hp = boss.getComponent("minecraft:health");
    if (hp && typeof hp.effectiveMax === "number" && hp.effectiveMax > 0) {
      max = Math.max(1, Math.round(hp.effectiveMax));
    }
    if (hp && typeof hp.currentValue === "number") {
      cur = Math.max(0, Math.min(max, Math.ceil(hp.currentValue)));
    }
  } catch {}
  if (overrideDamage > 0 && cur >= max) {
    cur = Math.max(0, Math.min(max, Math.ceil(max - overrideDamage)));
  }
  const ratio = max > 0 ? cur / max : 0;
  const filled = Math.max(cur > 0 ? 1 : 0, Math.min(12, Math.round(ratio * 12)));
  const barColor = ratio <= 0.3 ? "§c" : ratio <= 0.6 ? "§e" : "§4";
  const bar = barColor + "█".repeat(filled) + "§8" + "░".repeat(12 - filled);
  const nextTag = "§4§l☠ エレメンタル・タイタン §e[撃破:+1000＆オーブ6個]\\n§7[" + bar + "§7] §f" + cur + "/" + max + " HP";
  try {
    if (boss.nameTag !== nextTag) boss.nameTag = nextTag;
  } catch {}
  return { cur, max, bar };
}

function showRaidBossHpToAttacker(boss, attacker, damage = 0) {
  if (!boss || !boss.isValid()) return;
  if (attacker && attacker.typeId === "minecraft:player" && attacker.isValid() && damage > 0) {
    raidBossDamageMap.set(attacker.id, (raidBossDamageMap.get(attacker.id) ?? 0) + damage);
    grantAwakeningXp(attacker, 10);
  }
  const info = updateRaidBossHpTag(boss, damage);
  if (info && attacker && attacker.typeId === "minecraft:player" && attacker.isValid()) {
    const dmgSuffix = damage > 0 ? " §7(-" + Math.max(1, Math.round(damage)) + ")" : "";
    setHeldActionBar(attacker, "§4§l☠ レイドボス §7[" + info.bar + "§7] §f" + info.cur + "/" + info.max + " HP" + dmgSuffix, 2400, 4);
  }
  system.run(() => {
    if (!boss || !boss.isValid()) return;
    const synced = updateRaidBossHpTag(boss, 0);
    if (synced && attacker && attacker.typeId === "minecraft:player" && attacker.isValid()) {
      const dmgSuffix = damage > 0 ? " §7(-" + Math.max(1, Math.round(damage)) + ")" : "";
      setHeldActionBar(attacker, "§4§l☠ レイドボス §7[" + synced.bar + "§7] §f" + synced.cur + "/" + synced.max + " HP" + dmgSuffix, 2400, 4);
    }
  });
}

function spawnRaidBossOnStage(dim = null) {
  let targetDim = dim;
  if (!targetDim) {
    try { targetDim = world.getDimension("minecraft:overworld"); } catch { return null; }
  }
  clearRaidBosses();
  const spot = pickRandomStageSpot(targetDim);
  try {
    const boss = targetDim.spawnEntity(RAID_BOSS_ENTITY_ID, spot);
    if (!boss || !boss.isValid()) return null;
    boss.addTag(RAID_BOSS_TAG);
    activeRaidBossId = boss.id;
    raidBossAttackTick = 0;
    updateRaidBossHpTag(boss, 0);
    spawnCircleParticles(targetDim, { x: spot.x, y: spot.y + 1.0, z: spot.z }, 4.5, 18, "minecraft:huge_explosion_emitter", 0.5);
    playSoundSafe(targetDim, "mob.wither.spawn", spot, 1.0, 0.75);
    broadcastEventTitle(
      "§4§l☠ レイドボス降臨！",
      "§fPvPマップ §7(" + Math.floor(spot.x) + ", " + Math.floor(spot.z) + ") §eトドメ報酬+1000＆オーブ6個！",
      "mob.wither.spawn",
      0.75
    );
    return boss;
  } catch {
    return null;
  }
}

function handleRaidBossBroken(victim, directKiller) {
  let pos = null;
  let dim = null;
  try {
    pos = victim && victim.location ? { x: victim.location.x, y: victim.location.y + 1.0, z: victim.location.z } : null;
    dim = victim ? victim.dimension : null;
  } catch {}

  let topId = null;
  let topDmg = 0;
  for (const [pid, dmg] of raidBossDamageMap.entries()) {
    if (dmg > topDmg) {
      topDmg = dmg;
      topId = pid;
    }
  }
  let topDealer = topId ? findOnlinePlayerById(topId) : null;
  let rewardWinner =
    directKiller && directKiller.typeId === "minecraft:player" && directKiller.isValid()
      ? directKiller
      : topDealer;

  activeRaidBossId = null;
  raidBossDamageMap.clear();
  if (activeWorldEvent && activeWorldEvent.id === "boss_raid") {
    endActiveWorldEvent(false);
  }

  if (dim && pos) {
    spawnCircleParticles(dim, pos, 5.0, 22, "minecraft:totem_particle", 0.6);
    spawnCircleParticles(dim, pos, 3.6, 16, "minecraft:huge_explosion_emitter", 0.4);
    playSoundSafe(dim, "random.explode", pos, 1.0, 0.8);
    playSoundSafe(dim, "ui.toast.challenge_complete", pos, 1.0, 1.0);
    const bossOrbs = ["ult_charge", "power", "heal", "coins", "coins", "ult_charge"];
    for (let i = 0; i < bossOrbs.length; i++) {
      const ang = (i / bossOrbs.length) * Math.PI * 2;
      spawnPowerOrb(dim, { x: pos.x + Math.cos(ang) * 3.0, y: pos.y + 0.5, z: pos.z + Math.sin(ang) * 3.0 }, bossOrbs[i]);
    }
  }

  if (rewardWinner && rewardWinner.isValid()) {
    const gained = grantCoins(rewardWinner, 1000, "レイドボス討伐!");
    resetPlayerCooldowns(rewardWinner.id);
    fullHealPlayer(rewardWinner);
    grantAwakeningXp(rewardWinner, 100);
    applyEffectSafe(rewardWinner, "absorption", 25, 2);
    applyEffectSafe(rewardWinner, "strength", 20, 1);
    applyEffectSafe(rewardWinner, "speed", 20, 1);
    applyEffectSafe(rewardWinner, "resistance", 20, 0);
    let unlockMsg = "";
    if (Math.random() < 0.30) {
      const lockedNew = SCARECROW_UNLOCKABLE_ELEMENTS.filter((id) => !isElementUnlocked(rewardWinner, id));
      if (lockedNew.length > 0) {
        const pickedId = lockedNew[Math.floor(Math.random() * lockedNew.length)];
        unlockElement(rewardWinner, pickedId);
        const role = ROLE_CONFIG[pickedId];
        const rInfo = getElementRankInfo(pickedId);
        const roleLabel = role ? rInfo.color + rInfo.badge + " §f" + role.label + "・" + role.nameJa : pickedId;
        unlockMsg = " §dさらに新スキル " + roleLabel + " §dを解放！(30％)";
        try { rewardWinner.playSound("random.levelup", { volume: 1.0, pitch: 1.35 }); } catch {}
      }
    }
    const mvpNote =
      topDealer && topDealer.id !== rewardWinner.id
        ? " §7(最多ダメ: " + topDealer.name + " " + Math.round(topDmg) + "dmg)"
        : "";
    try {
      rewardWinner.playSound("ui.toast.challenge_complete", { volume: 1.0, pitch: 1.0 });
      for (const p of world.getAllPlayers()) {
        if (!p || !p.isValid()) continue;
        try {
          p.sendMessage("§6§l[レイドボス討伐！] §f" + rewardWinner.name + " §eがトドメを刺した！ §6+" + gained + "コイン＆オーブ6個＆最強バフ！" + unlockMsg + mvpNote);
          p.onScreenDisplay.setTitle("§6§l★ レイドボス撃破！", {
            subtitle: "§f" + rewardWinner.name + " §eが討伐報酬を獲得！",
            fadeInDuration: 3,
            stayDuration: 42,
            fadeOutDuration: 12,
          });
        } catch {}
      }
    } catch {}
  }
}

function tickRaidBoss() {
  if (!activeRaidBossId) return;
  let dim;
  try { dim = world.getDimension("minecraft:overworld"); } catch { return; }
  let boss = null;
  try {
    boss = dim.getEntities({ type: RAID_BOSS_ENTITY_ID }).find((e) => e && e.isValid() && e.id === activeRaidBossId) || null;
  } catch {
    boss = null;
  }
  if (!boss) return;
  raidBossAttackTick++;
  updateRaidBossHpTag(boss, 0);
  const bLoc = boss.location;
  spawnCircleParticles(dim, { x: bLoc.x, y: bLoc.y + 0.4, z: bLoc.z }, 2.6, 8, "minecraft:basic_flame_particle", 0.15);

  const arenaPlayers = [];
  for (const p of world.getAllPlayers()) {
    if (!p || !p.isValid() || !isEntityAlive(p)) continue;
    if (p.dimension && p.dimension.id !== dim.id) continue;
    if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
    try { if (p.hasTag("lobby")) continue; } catch {}
    arenaPlayers.push(p);
  }
  if (arenaPlayers.length === 0) return;

  let nearest = null;
  let nearestDist = Infinity;
  for (const p of arenaPlayers) {
    const d = Math.hypot(p.location.x - bLoc.x, p.location.z - bLoc.z);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = p;
    }
  }
  if (nearest && nearestDist > 3.5 && nearestDist < 70) {
    const dx = nearest.location.x - bLoc.x;
    const dz = nearest.location.z - bLoc.z;
    try {
      const yawDeg = (Math.atan2(-dx, dz) * 180) / Math.PI;
      boss.setRotation({ x: 0, y: yawDeg });
    } catch {}
    if (raidBossAttackTick % 2 === 0) {
      applyImpulseSafe(boss, dx, dz, 0.55, 0.25);
    }
  }

  // 4秒ごとに予兆リング → 1.5秒後に衝撃波スタンプ攻撃！
  if (raidBossAttackTick % 4 === 0) {
    const slamSpot = { x: bLoc.x, y: bLoc.y, z: bLoc.z };
    const bossRefId = boss.id;
    spawnCircleParticles(dim, { x: slamSpot.x, y: slamSpot.y + 0.35, z: slamSpot.z }, 6.5, 16, "minecraft:basic_flame_particle", 0.25);
    playSoundSafe(dim, "mob.ravager.roar", slamSpot, 0.9, 0.65);
    system.runTimeout(() => {
      if (activeRaidBossId !== bossRefId) return;
      try {
        spawnCircleParticles(dim, { x: slamSpot.x, y: slamSpot.y + 0.6, z: slamSpot.z }, 6.5, 20, "minecraft:lava_particle", 0.5);
        playSoundSafe(dim, "random.explode", slamSpot, 0.95, 0.75);
        for (const p of world.getAllPlayers()) {
          if (!p || !p.isValid() || !isEntityAlive(p)) continue;
          if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
          try { if (p.hasTag("lobby")) continue; } catch {}
          const dx = p.location.x - slamSpot.x;
          const dz = p.location.z - slamSpot.z;
          const dist = Math.hypot(dx, dz);
          if (dist <= 6.5 && Math.abs(p.location.y - slamSpot.y) <= 4.5) {
            dealFinalDamageOrVirtualDeath(p, 10, null, "entityExplosion");
            if (isEntityAlive(p)) {
              applyImpulseSafe(p, dx, dz, 1.8, 0.7);
            }
          }
        }
      } catch {}
    }, 30);
  }
}

// =============================================================================
// 2v2 チーム戦システム（1v1より大きめの 61x61 ステージ・フレンドリーファイア無効）
// =============================================================================
function allocateTwoVTwoArenaSlot() {
  let slot = 0;
  while (usedTwoVTwoSlots.has(slot)) slot++;
  usedTwoVTwoSlots.add(slot);
  const col = slot % 8;
  const row = Math.floor(slot / 8);
  return {
    slot,
    cx: TWO_V_TWO_ARENA_BASE_X + col * TWO_V_TWO_ARENA_SPACING,
    cy: TWO_V_TWO_ARENA_BASE_Y,
    cz: TWO_V_TWO_ARENA_BASE_Z + row * TWO_V_TWO_ARENA_SPACING,
  };
}

function buildTwoVTwoArena(dim, cx, cy, cz, theme = ONE_V_ONE_THEMES[0]) {
  if (!dim) return;
  const t = theme || ONE_V_ONE_THEMES[0];
  const r = TWO_V_TWO_ARENA_HALF; // 30 -> 61x61
  const w = r + 1; // 31 -> 63x63 barrier
  const h = TWO_V_TWO_ARENA_HEIGHT; // 24
  const topY = cy + h + 1; // 25
  const xMin = cx - r;
  const xMax = cx + r;
  const zMin = cz - r;
  const zMax = cz + r;
  const wxMin = cx - w;
  const wxMax = cx + w;
  const wzMin = cz - w;
  const wzMax = cz + w;
  const cmds = [
    "fill " + wxMin + " " + (cy - 1) + " " + wzMin + " " + wxMax + " " + (cy - 1) + " " + wzMax + " barrier",
    "fill " + xMin + " " + cy + " " + zMin + " " + xMax + " " + cy + " " + zMax + " " + t.outer,
    "fill " + (xMin + 1) + " " + cy + " " + (zMin + 1) + " " + (xMax - 1) + " " + cy + " " + (zMax - 1) + " " + t.border,
    "fill " + (cx - (r - 2)) + " " + cy + " " + (cz - (r - 2)) + " " + (cx + (r - 2)) + " " + cy + " " + (cz + (r - 2)) + " " + t.inner,
    "fill " + (cx - (r - 2)) + " " + cy + " " + cz + " " + (cx + (r - 2)) + " " + cy + " " + cz + " " + t.line,
    "setblock " + cx + " " + cy + " " + cz + " " + t.light,
    // 赤チーム側フロア装飾（北: z - 22）
    "fill " + (cx - 10) + " " + cy + " " + (cz - 25) + " " + (cx + 10) + " " + cy + " " + (cz - 19) + " red_terracotta",
    "setblock " + (cx - 6) + " " + cy + " " + (cz - 22) + " redstone_block",
    "setblock " + (cx + 6) + " " + cy + " " + (cz - 22) + " redstone_block",
    // 青チーム側フロア装飾（南: z + 22）
    "fill " + (cx - 10) + " " + cy + " " + (cz + 19) + " " + (cx + 10) + " " + cy + " " + (cz + 25) + " blue_terracotta",
    "setblock " + (cx - 6) + " " + cy + " " + (cz + 22) + " lapis_block",
    "setblock " + (cx + 6) + " " + cy + " " + (cz + 22) + " lapis_block",
    // 内部空間を4分割して air クリア（各 61x6x61 = 22,326 < 32,768）
    "fill " + xMin + " " + (cy + 1) + " " + zMin + " " + xMax + " " + (cy + 6) + " " + zMax + " air",
    "fill " + xMin + " " + (cy + 7) + " " + zMin + " " + xMax + " " + (cy + 12) + " " + zMax + " air",
    "fill " + xMin + " " + (cy + 13) + " " + zMin + " " + xMax + " " + (cy + 18) + " " + zMax + " air",
    "fill " + xMin + " " + (cy + 19) + " " + zMin + " " + xMax + " " + (cy + h) + " " + zMax + " air",
    // 戦術カバーピラー4本（チーム戦ならではの遮蔽・連携用！）
    "fill " + (cx - 13) + " " + (cy + 1) + " " + (cz - 10) + " " + (cx - 12) + " " + (cy + 5) + " " + (cz - 9) + " " + t.pillar,
    "fill " + (cx + 12) + " " + (cy + 1) + " " + (cz - 10) + " " + (cx + 13) + " " + (cy + 5) + " " + (cz - 9) + " " + t.pillar,
    "fill " + (cx - 13) + " " + (cy + 1) + " " + (cz + 9) + " " + (cx - 12) + " " + (cy + 5) + " " + (cz + 10) + " " + t.pillar,
    "fill " + (cx + 12) + " " + (cy + 1) + " " + (cz + 9) + " " + (cx + 13) + " " + (cy + 5) + " " + (cz + 10) + " " + t.pillar,
    "setblock " + (cx - 13) + " " + (cy + 6) + " " + (cz - 10) + " " + t.light,
    "setblock " + (cx + 13) + " " + (cy + 6) + " " + (cz - 10) + " " + t.light,
    "setblock " + (cx - 13) + " " + (cy + 6) + " " + (cz + 10) + " " + t.light,
    "setblock " + (cx + 13) + " " + (cy + 6) + " " + (cz + 10) + " " + t.light,
    // 四隅ライト
    "setblock " + (xMin + 1) + " " + cy + " " + (zMin + 1) + " " + t.light,
    "setblock " + (xMax - 1) + " " + cy + " " + (zMin + 1) + " " + t.light,
    "setblock " + (xMin + 1) + " " + cy + " " + (zMax - 1) + " " + t.light,
    "setblock " + (xMax - 1) + " " + cy + " " + (zMax - 1) + " " + t.light,
    // 4面のバリア壁＋天井バリア
    "fill " + wxMin + " " + cy + " " + wzMin + " " + wxMin + " " + topY + " " + wzMax + " barrier",
    "fill " + wxMax + " " + cy + " " + wzMin + " " + wxMax + " " + topY + " " + wzMax + " barrier",
    "fill " + wxMin + " " + cy + " " + wzMin + " " + wxMax + " " + topY + " " + wzMin + " barrier",
    "fill " + wxMin + " " + cy + " " + wzMax + " " + wxMax + " " + topY + " " + wzMax + " barrier",
    "fill " + wxMin + " " + topY + " " + wzMin + " " + wxMax + " " + topY + " " + wzMax + " barrier",
  ];
  for (const cmd of cmds) runDimCmdSafe(dim, cmd);
}

function getTwoVTwoMatchForPlayer(playerId) {
  const mid = playerTwoVTwoMatchMap.get(playerId);
  if (!mid) return null;
  return twoVTwoMatchesById.get(mid) ?? null;
}

function setPlayerGameModeSafe(player, modeName) {
  if (!player || !player.isValid()) return;
  try {
    if (typeof player.setGameMode === "function") {
      player.setGameMode(modeName);
      return;
    }
  } catch {}
  try {
    player.runCommandAsync("gamemode " + modeName + " @s").catch(() => {});
  } catch {}
}

function getPlayerGameModeSafe(player) {
  if (!player || !player.isValid()) return "survival";
  try {
    if (typeof player.getGameMode === "function") {
      const gm = String(player.getGameMode() || "").toLowerCase();
      if (gm && gm !== "spectator") return gm;
    }
  } catch {}
  return "survival";
}

function restoreTwoVTwoSpectatorGameMode(player, fallbackMode = null) {
  if (!player || !player.isValid()) return;
  const pid = player.id;
  const savedMode = twoVTwoSpectatorRestoreModeMap.get(pid);
  let curMode = "";
  try {
    if (typeof player.getGameMode === "function") {
      curMode = String(player.getGameMode() || "").toLowerCase();
    }
  } catch {}
  if (savedMode || curMode === "spectator") {
    const restoreTo = savedMode || fallbackMode || "survival";
    twoVTwoSpectatorRestoreModeMap.delete(pid);
    setPlayerGameModeSafe(player, restoreTo);
  }
}

function isPlayerSpectatingTwoVTwo(playerId) {
  const m = getTwoVTwoMatchForPlayer(playerId);
  if (!m || !m.spectatorIds) return false;
  return m.spectatorIds.has(playerId);
}

function getTwoVTwoSpectatorSpawnLoc(match) {
  return {
    x: match.cx + 0.5,
    y: match.cy + 10.0,
    z: match.cz + 0.5,
  };
}

function enterTwoVTwoSpectator(player, match, showTitle = true) {
  if (!player || !player.isValid() || !match) return;
  const pid = player.id;
  if (!match.spectatorIds) match.spectatorIds = new Set();
  if (!match.prevGameModeByPlayer) match.prevGameModeByPlayer = {};
  if (!twoVTwoSpectatorRestoreModeMap.has(pid)) {
    const prev = match.prevGameModeByPlayer[pid] || getPlayerGameModeSafe(player);
    match.prevGameModeByPlayer[pid] = prev;
    twoVTwoSpectatorRestoreModeMap.set(pid, prev);
  }
  match.spectatorIds.add(pid);
  pendingTwoVTwoSpectateOnSpawn.delete(pid);
  try {
    if (player.hasTag("lobby")) player.removeTag("lobby");
    if (player.hasTag("pvp")) player.removeTag("pvp");
    if (player.hasTag("1v1")) player.removeTag("1v1");
    if (!player.hasTag("2v2")) player.addTag("2v2");
  } catch {}
  try {
    stripOtherRoleItems(player, new Set());
  } catch {}
  clearTransientCombatEffects(player);
  lockPlayerMovementAndJump(player, false);
  setThirdPersonCamera(player, false, true);
  try {
    if (typeof player.clearVelocity === "function") player.clearVelocity();
  } catch {}
  fullHealPlayer(player);
  const specPos = getTwoVTwoSpectatorSpawnLoc(match);
  setPlayerNativeSpawnPoint(player, specPos);
  setPlayerGameModeSafe(player, "spectator");
  safeTeleportPlayer(player, specPos, 0);
  if (showTitle) {
    try {
      player.onScreenDisplay.setTitle("§c§lELIMINATED", {
        subtitle: "§7試合終了までスペクテイターで観戦中…",
        fadeInDuration: 2,
        stayDuration: 36,
        fadeOutDuration: 12,
      });
      player.sendMessage("§b[2v2観戦] §f試合が終了すると自動で戻ります。");
    } catch {}
  }
}

function isPlayerProtectedInTwoVTwoPhase(playerId) {
  const m = getTwoVTwoMatchForPlayer(playerId);
  if (!m) return false;
  if (m.spectatorIds && m.spectatorIds.has(playerId)) return true;
  return m.state === "building" || m.state === "countdown" || m.state === "ending";
}

function isPlayerFrozenInTwoVTwoCountdown(playerId) {
  const m = getTwoVTwoMatchForPlayer(playerId);
  if (!m) return false;
  if (m.spectatorIds && m.spectatorIds.has(playerId)) return false;
  return m.state === "building" || m.state === "countdown";
}

function arePlayersSameTwoVTwoTeam(idA, idB) {
  if (!idA || !idB || idA === idB) return false;
  const mA = getTwoVTwoMatchForPlayer(idA);
  if (!mA) return false;
  const mB = getTwoVTwoMatchForPlayer(idB);
  if (!mB || mA.id !== mB.id) return false;
  return (mA.teamByPlayer[idA] || "") !== "" && mA.teamByPlayer[idA] === mA.teamByPlayer[idB];
}

function releaseTwoVTwoMatch(match) {
  if (!match) return;
  clearOneVOneMatchTimers(match);
  for (const pid of match.playerIds) {
    pendingTwoVTwoSpectateOnSpawn.delete(pid);
    const p = findOnlinePlayerById(pid);
    if (p) {
      lockPlayerMovementAndJump(p, false);
      const savedMode = (match.prevGameModeByPlayer && match.prevGameModeByPlayer[pid]) || null;
      if ((match.spectatorIds && match.spectatorIds.has(pid)) || twoVTwoSpectatorRestoreModeMap.has(pid)) {
        restoreTwoVTwoSpectatorGameMode(p, savedMode);
      }
      try {
        if (p.hasTag("2v2")) p.removeTag("2v2");
        if (p.hasTag("team_red")) p.removeTag("team_red");
        if (p.hasTag("team_blue")) p.removeTag("team_blue");
      } catch {}
    } else {
      twoVTwoSpectatorRestoreModeMap.delete(pid);
    }
    if (playerTwoVTwoMatchMap.get(pid) === match.id) {
      playerTwoVTwoMatchMap.delete(pid);
    }
  }
  if (match.spectatorIds) match.spectatorIds.clear();
  twoVTwoMatchesById.delete(match.id);
  usedTwoVTwoSlots.delete(match.slot);
}

function startTwoVTwoMatch(players) {
  if (!Array.isArray(players) || players.length === 0) return;
  const isSolo = players.length === 1;
  const dim = (() => {
    try { return world.getDimension("minecraft:overworld"); } catch { return players[0].dimension; }
  })();
  const { slot, cx, cy, cz } = allocateTwoVTwoArenaSlot();
  const matchId = "2v2_" + (++twoVTwoMatchSeq);
  const redIds = [];
  const blueIds = [];
  const teamByPlayer = {};
  const spawnLocs = {};
  const playerIds = [];
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    playerIds.push(p.id);
    const isRed = i < 2;
    teamByPlayer[p.id] = isRed ? "red" : "blue";
    if (isRed) redIds.push(p.id);
    else blueIds.push(p.id);
    const laneIdx = isRed ? redIds.length - 1 : blueIds.length - 1;
    const xOff = laneIdx === 0 ? -6 : 6;
    const zOff = isRed ? -22 : 22;
    const yaw = isRed ? 0 : 180;
    spawnLocs[p.id] = { x: cx + xOff + 0.5, y: cy + 1.05, z: cz + zOff + 0.5, yaw };
  }
  const prevGameModeByPlayer = {};
  for (const p of players) {
    prevGameModeByPlayer[p.id] = getPlayerGameModeSafe(p);
  }
  const theme = ONE_V_ONE_THEMES[Math.floor(Math.random() * ONE_V_ONE_THEMES.length)];
  const match = {
    id: matchId,
    slot,
    dimId: dim.id,
    cx,
    cy,
    cz,
    theme,
    playerIds,
    redIds,
    blueIds,
    aliveRed: new Set(redIds),
    aliveBlue: new Set(blueIds),
    spectatorIds: new Set(),
    prevGameModeByPlayer,
    teamByPlayer,
    isSolo,
    state: "building",
    createdAt: Date.now(),
    spawnLocs,
    timers: [],
  };
  twoVTwoMatchesById.set(matchId, match);
  for (const pid of playerIds) {
    playerTwoVTwoMatchMap.set(pid, matchId);
  }

  for (const p of players) {
    const isRed = teamByPlayer[p.id] === "red";
    lobbyReturnMap.delete(p.id);
    castingPlayers.delete(p.id);
    swingingPlayers.delete(p.id);
    comboMap.delete(p.id);
    lastAttackerMap.delete(p.id);
    resetPlayerCooldowns(p.id);
    try {
      if (p.hasTag("lobby")) p.removeTag("lobby");
      if (p.hasTag("pvp")) p.removeTag("pvp");
      if (p.hasTag("1v1")) p.removeTag("1v1");
      if (!p.hasTag("2v2")) p.addTag("2v2");
      if (isRed) {
        if (p.hasTag("team_blue")) p.removeTag("team_blue");
        if (!p.hasTag("team_red")) p.addTag("team_red");
      } else {
        if (p.hasTag("team_red")) p.removeTag("team_red");
        if (!p.hasTag("team_blue")) p.addTag("team_blue");
      }
      p.extinguishFire(false);
      p.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
      p.addEffect("slow_falling", 20 * 3, { amplifier: 0, showParticles: false });
    } catch {}
    equipPlayerForOneVOne(p);
    const sp = spawnLocs[p.id];
    safeTeleportPlayer(p, { x: sp.x, y: sp.y + 1, z: sp.z }, sp.yaw);
    lockPlayerMovementAndJump(p, true);
    try {
      p.playSound("mob.endermen.portal", { volume: 0.85, pitch: 1.0 });
      p.sendMessage(
        isSolo
          ? "§b[2v2テスト] §f大アリーナ " + theme.name + " §fを生成中… (" + cx + ", " + cy + ", " + cz + ")"
          : "§b[2v2チーム戦] §fあなたは " + (isRed ? "§c§l赤チーム" : "§9§l青チーム") + " §fです！ §8| §fステージ: " + theme.name
      );
    } catch {}
  }

  buildTwoVTwoArena(dim, cx, cy, cz, theme);
  match.timers.push(
    system.runTimeout(() => {
      if (match.state !== "building") return;
      buildTwoVTwoArena(dim, cx, cy, cz, theme);
      for (const pid of match.playerIds) {
        const p = findOnlinePlayerById(pid);
        const sp = match.spawnLocs[pid];
        if (p && sp) {
          safeTeleportPlayer(p, { x: sp.x, y: sp.y, z: sp.z }, sp.yaw);
          lockPlayerMovementAndJump(p, true);
        }
      }
    }, 6)
  );
  match.timers.push(
    system.runTimeout(() => {
      if (match.state !== "building") return;
      buildTwoVTwoArena(dim, cx, cy, cz, theme);
      match.state = "countdown";
      for (const pid of match.playerIds) {
        const p = findOnlinePlayerById(pid);
        const sp = match.spawnLocs[pid];
        if (!p || !sp) continue;
        safeTeleportPlayer(p, { x: sp.x, y: sp.y, z: sp.z }, sp.yaw);
        equipPlayerForOneVOne(p);
        resetPlayerCooldowns(pid);
        try { p.removeEffect("slow_falling"); } catch {}
        ensureInfiniteWeakness(p);
        ensureInfiniteSaturation(p);
        lockPlayerMovementAndJump(p, true);
      }
      const steps = [
        { delay: 0, title: "§e§l3", pitch: 1.0 },
        { delay: 20, title: "§6§l2", pitch: 1.15 },
        { delay: 40, title: "§c§l1", pitch: 1.3 },
      ];
      for (const st of steps) {
        match.timers.push(
          system.runTimeout(() => {
            if (match.state !== "countdown") return;
            for (const pid of match.playerIds) {
              const p = findOnlinePlayerById(pid);
              if (!p) continue;
              const isRed = match.teamByPlayer[pid] === "red";
              try {
                p.onScreenDisplay.setTitle(st.title, {
                  subtitle: (isRed ? "§c§lRED TEAM" : "§9§lBLUE TEAM") + " §7| " + theme.name,
                  fadeInDuration: 2,
                  stayDuration: 16,
                  fadeOutDuration: 4,
                });
                p.playSound("note.pling", { volume: 0.85, pitch: st.pitch });
              } catch {}
            }
          }, st.delay)
        );
      }
      match.timers.push(
        system.runTimeout(() => {
          if (match.state !== "countdown") return;
          match.state = "active";
          for (const pid of match.playerIds) {
            const p = findOnlinePlayerById(pid);
            if (!p) continue;
            try {
              const res = p.getEffect("resistance");
              if (res && res.amplifier >= 4) p.removeEffect("resistance");
            } catch {}
            fullHealPlayer(p);
            resetPlayerCooldowns(pid);
            lockPlayerMovementAndJump(p, false);
            ensureInfiniteWeakness(p);
            ensureInfiniteSaturation(p);
            try {
              p.onScreenDisplay.setTitle(match.isSolo ? "§a§lSTART!" : "§c§lFIGHT! (2v2)", {
                subtitle: match.isSolo ? "§7テスト確認後は /unstick 等で退出" : "§f味方と連携して敵チームを全滅させろ！",
                fadeInDuration: 2,
                stayDuration: 22,
                fadeOutDuration: 10,
              });
              p.playSound("random.orb", { volume: 0.9, pitch: 1.5 });
              p.playSound("mob.enderdragon.growl", { volume: 0.45, pitch: 1.35 });
            } catch {}
          }
        }, 60)
      );
    }, 14)
  );
}

function triggerTwoVTwoVictory(match, winningTeam) {
  if (!match || match.state === "ending") return;
  match.state = "ending";
  clearOneVOneMatchTimers(match);
  const winIds = winningTeam === "red" ? match.redIds : match.blueIds;
  const winLabel = winningTeam === "red" ? "§c§lRED TEAM VICTORY!" : "§9§lBLUE TEAM VICTORY!";
  for (const pid of winIds) {
    const wp = findOnlinePlayerById(pid);
    if (!wp) continue;
    setScore(wp, "ec_2v2_wins", getScore(wp, "ec_2v2_wins") + 1);
    const earned = grantCoins(wp, TWO_V_TWO_WIN_BONUS_COINS, "2v2チーム勝利!");
    fullHealPlayer(wp);
    resetPlayerCooldowns(pid);
    lockPlayerMovementAndJump(wp, false);
    setThirdPersonCamera(wp, false, true);
    try {
      wp.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
      wp.onScreenDisplay.setTitle(winLabel, {
        subtitle: "§e+" + earned + " コイン §7| 勝利おめでとう！",
        fadeInDuration: 5,
        stayDuration: 55,
        fadeOutDuration: 15,
      });
      wp.sendMessage("§6§l[2v2勝利！] §fチーム勝利ボーナス §e+" + earned + "コイン §f獲得！");
      wp.playSound("ui.toast.challenge_complete", { volume: 0.95, pitch: 1.0 });
    } catch {}
  }
  match.timers.push(
    system.runTimeout(() => {
      const stillIds = Array.from(match.playerIds);
      releaseTwoVTwoMatch(match);
      for (const pid of stillIds) {
        const p = findOnlinePlayerById(pid);
        if (p) {
          resetPlayerToOneVOneRespawn(p, true);
          try { p.playSound("mob.endermen.portal", { volume: 0.75, pitch: 1.2 }); } catch {}
        }
      }
    }, TWO_V_TWO_VICTORY_DELAY_TICKS)
  );
}

function handleTwoVTwoPlayerFinished(loserId, _explicitKillerId = null, _reason = "death") {
  const match = getTwoVTwoMatchForPlayer(loserId);
  if (!match) return false;
  if (match.isSolo) {
    releaseTwoVTwoMatch(match);
    return true;
  }
  if (match.state === "ending") return true;
  const team = match.teamByPlayer[loserId];
  const wasAlive = team === "red" ? match.aliveRed.delete(loserId) : team === "blue" ? match.aliveBlue.delete(loserId) : false;
  if (!wasAlive) return true;

  for (const pid of match.playerIds) {
    const p = findOnlinePlayerById(pid);
    if (!p) continue;
    try {
      p.sendMessage(
        "§b[2v2] §c赤残り " + match.aliveRed.size + "人 §7/ §9青残り " + match.aliveBlue.size + "人"
      );
    } catch {}
  }
  if (match.aliveRed.size === 0) {
    triggerTwoVTwoVictory(match, "blue");
  } else if (match.aliveBlue.size === 0) {
    triggerTwoVTwoVictory(match, "red");
  }
  return true;
}

function tryStartTwoVTwoMatchmaking() {
  const allPlayers = world.getAllPlayers().filter((p) => p && p.isValid());
  const queued = [];
  for (const p of allPlayers) {
    if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
    try {
      if (p.hasTag("2v2") && p.hasTag("lobby")) {
        if (!resolvePlayerRoleTag(p, null)) {
          p.removeTag("2v2");
          p.sendMessage("§c[2v2] §fスキルを装備していないため待機が解除されました。");
          continue;
        }
        queued.push(p);
      }
    } catch {}
  }
  while (queued.length >= 4) {
    const group = queued.splice(0, 4);
    startTwoVTwoMatch(group);
  }
  if (
    queued.length === 1 &&
    allPlayers.length === 1 &&
    String(queued[0].name || "").toLowerCase() === ONE_V_ONE_TEST_SOLO_NAME
  ) {
    startTwoVTwoMatch([queued[0]]);
  }
}

function handleTwoVTwoArmorStandTrigger(player, entity) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (!entity || entity.typeId !== "minecraft:armor_stand" || !entity.isValid()) return;
  try {
    if (!entity.hasTag("2v2")) return;
  } catch {
    return;
  }
  const now = Date.now();
  if (now - (twoVTwoStandCooldownMap.get(player.id) ?? 0) < 600) return;
  twoVTwoStandCooldownMap.set(player.id, now);
  if (playerOneVOneMatchMap.has(player.id) || playerTwoVTwoMatchMap.has(player.id)) return;

  let has2v2 = false;
  try { has2v2 = player.hasTag("2v2"); } catch { return; }
  if (has2v2) {
    try {
      player.removeTag("2v2");
      player.playSound("note.bass", { volume: 0.75, pitch: 0.85 });
      player.sendMessage("§e[2v2] §f2v2チーム戦の待機をキャンセルしました。");
    } catch {}
    setHeldActionBar(player, "§e2v2待機をキャンセルしました", 1600, 3);
    return;
  }

  const roleTag = resolvePlayerRoleTag(player, null);
  if (!roleTag) {
    try {
      player.playSound("note.bass", { volume: 0.7, pitch: 0.75 });
      player.sendMessage("§c[2v2] §f先に書物の「スキルの選択・変更」からスキルを装備してください。");
    } catch {}
    return;
  }

  lobbyReturnMap.delete(player.id);
  try {
    if (player.hasTag("pvp")) player.removeTag("pvp");
    if (player.hasTag("1v1")) player.removeTag("1v1");
    if (!player.hasTag("lobby")) player.addTag("lobby");
    if (!player.hasTag("2v2")) player.addTag("2v2");
    player.playSound("note.pling", { volume: 0.85, pitch: 1.3 });
    player.sendMessage("§b[2v2] §f2v2チーム戦に参加登録しました！ §7(4人揃うと開始／再入力でキャンセル)");
  } catch {}
  tryStartTwoVTwoMatchmaking();

  if (!playerTwoVTwoMatchMap.has(player.id) && world.getAllPlayers().length < 10) {
    const lastAnnounce = twoVTwoQueueAnnounceAtMap.get(player.id) ?? 0;
    if (now - lastAnnounce >= 8000) {
      twoVTwoQueueAnnounceAtMap.set(player.id, now);
      let qCount = 0;
      const curPlayers = world.getAllPlayers();
      for (const pl of curPlayers) {
        if (!pl || !pl.isValid() || playerTwoVTwoMatchMap.has(pl.id)) continue;
        try { if (pl.hasTag("2v2") && pl.hasTag("lobby")) qCount++; } catch {}
      }
      for (const pl of curPlayers) {
        if (!pl || !pl.isValid() || pl.id === player.id) continue;
        try {
          pl.sendMessage("§b[2v2募集] §f" + player.name + " がチーム戦を募集中！ §7(現在 " + qCount + "/4人)");
          pl.playSound("note.pling", { volume: 0.4, pitch: 1.35 });
        } catch {}
      }
    }
  }
}

function handleKitArmorStandTrigger(player, entity) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (!entity || entity.typeId !== "minecraft:armor_stand" || !entity.isValid()) return;
  try {
    if (!entity.hasTag("kit")) return;
  } catch {
    return;
  }
  const now = Date.now();
  if (now - (kitStandCooldownMap.get(player.id) ?? 0) < 500) return;
  kitStandCooldownMap.set(player.id, now);
  try {
    player.playSound("random.orb", { volume: 0.7, pitch: 1.25 });
  } catch {
    // 無視
  }
  system.runTimeout(() => {
    if (player && player.isValid()) {
      openSkillSelectMenu(player, false);
    }
  }, 1);
}

function handleTaggedMenuArmorStandTrigger(player, entity, tag, opener) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (!entity || entity.typeId !== "minecraft:armor_stand" || !entity.isValid()) return;
  try {
    if (!entity.hasTag(tag)) return;
  } catch {
    return;
  }
  const now = Date.now();
  const key = player.id + ":" + tag;
  if (now - (npcMenuCooldownMap.get(key) ?? 0) < 500) return;
  npcMenuCooldownMap.set(key, now);
  try {
    player.playSound("random.orb", { volume: 0.7, pitch: 1.2 });
  } catch {
    // 無視
  }
  system.runTimeout(() => {
    if (player && player.isValid()) {
      opener(player);
    }
  }, 1);
}

function handleLanguageArmorStandTrigger(player, entity) {
  handleTaggedMenuArmorStandTrigger(player, entity, "language", openLanguageMenu);
}

function handleCosmeticArmorStandTrigger(player, entity) {
  handleTaggedMenuArmorStandTrigger(player, entity, "cosmetic", openCosmeticMenu);
}

function handleKitInfoArmorStandTrigger(player, entity) {
  handleTaggedMenuArmorStandTrigger(player, entity, "kitinfo", (p) => openElementMenu(p, "all"));
}

function handleBackArmorStandTrigger(player, entity) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (!entity || entity.typeId !== "minecraft:armor_stand" || !entity.isValid()) return;
  try {
    if (!entity.hasTag("back")) return;
  } catch {
    return;
  }
  const now = Date.now();
  if (now - (armorStandWarpCooldownMap.get(player.id) ?? 0) < 600) return;
  armorStandWarpCooldownMap.set(player.id, now);
  if (playerOneVOneMatchMap.has(player.id) || playerTwoVTwoMatchMap.has(player.id)) {
    try {
      player.playSound("note.bass", { volume: 0.7, pitch: 0.75 });
      player.sendMessage("§d[試合中] §f1v1 / 2v2 対戦中は使用できません。");
    } catch {
      // 無視
    }
    return;
  }
  lobbyReturnMap.delete(player.id);
  wasPvpLobbySet.delete(player.id);
  noFallUntilMap.delete(player.id);
  noFallImpactShieldUntilMap.delete(player.id);
  noFallAirborneSet.delete(player.id);
  try {
    if (player.hasTag("pvp")) player.removeTag("pvp");
  } catch {
    // 無視
  }
  try {
    if (!player.hasTag("lobby")) player.addTag("lobby");
  } catch {
    // 無視
  }
  try {
    player.extinguishFire(false);
  } catch {
    // 無視
  }
  teleportToOneVOneRespawn(player);
  try {
    player.playSound("mob.endermen.portal", { volume: 0.85, pitch: 1.25 });
    player.onScreenDisplay.setTitle("§b§lRETURN", {
      subtitle: "§7ロビーへ帰還しました",
      fadeInDuration: 3,
      stayDuration: 24,
      fadeOutDuration: 10,
    });
    spawnCircleParticles(player.dimension, ONE_V_ONE_RESPAWN_LOC, 1.5, 14, "minecraft:portal_reverse_particle", 0.6);
  } catch {
    // 無視
  }
}

function handlePvpArmorStandTrigger(player, entity) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (!entity || entity.typeId !== "minecraft:armor_stand" || !entity.isValid()) return;
  try {
    if (!entity.hasTag("pvp")) return;
  } catch {
    return;
  }
  const now = Date.now();
  if (now - (armorStandWarpCooldownMap.get(player.id) ?? 0) < 600) return;
  armorStandWarpCooldownMap.set(player.id, now);
  // 1v1に参加希望中または対戦中のプレイヤーはPvPアリーナへワープ不可
  let in1v1Queue = false;
  try {
    in1v1Queue = player.hasTag("1v1") || playerOneVOneMatchMap.has(player.id);
  } catch {
    in1v1Queue = playerOneVOneMatchMap.has(player.id);
  }
  if (in1v1Queue) {
    try {
      player.playSound("note.bass", { volume: 0.7, pitch: 0.75 });
      player.sendMessage("§d[1v1] §f1v1に参加希望中のためPvPアリーナへは行けません。先に1v1待機をキャンセルしてください。");
    } catch {
      // 無視
    }
    setHeldActionBar(player, "§d§l1v1参加待機中のためPvP不可 §7(先にキャンセル)", 1800, 3);
    return;
  }
  // 何らかの役職タグが付いていないプレイヤーはPvPへワープ不可
  const roleTag = resolvePlayerRoleTag(player, null);
  if (!roleTag) {
    const lang = getPlayerLang(player);
    try {
      player.playSound("note.bass", { volume: 0.7, pitch: 0.75 });
      player.sendMessage(tr(lang, "pvpNoRoleMsg"));
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "pvpNoRoleBar"), 1800, 3);
    return;
  }
  lobbyReturnMap.delete(player.id);
  try {
    if (!player.hasTag("lobby")) player.addTag("lobby");
  } catch {
    // 無視
  }
  try {
    if (!player.hasTag("pvp")) player.addTag("pvp");
  } catch {
    // 無視
  }
  wasPvpLobbySet.add(player.id);
  try {
    player.teleport(PVP_ARENA_SPAWN_LOC, { dimension: player.dimension });
  } catch {
    try {
      player.teleport(PVP_ARENA_SPAWN_LOC);
    } catch {
      // 無視
    }
  }
  try {
    player.playSound("mob.endermen.portal", { volume: 0.8, pitch: 1.15 });
    player.onScreenDisplay.setTitle("§c§lPvP ARENA", {
      subtitle: "§7下に降りるとバトル開始！",
      fadeInDuration: 3,
      stayDuration: 28,
      fadeOutDuration: 10,
    });
    spawnCircleParticles(player.dimension, PVP_ARENA_SPAWN_LOC, 1.5, 12, "minecraft:basic_flame_particle", 0.6);
  } catch {
    // 無視
  }
}

function launchPlayerForward30(player) {
  if (!player || !player.isValid()) return;
  let vx = 0;
  let vy = 0;
  let vz = 1;
  try {
    const dir = player.getViewDirection();
    vx = dir.x;
    vy = dir.y;
    vz = dir.z;
  } catch {
    // 無視
  }
  const hLen = Math.hypot(vx, vz) || 1;
  const hx = vx / hLen;
  const hz = vz / hLen;
  noFallUntilMap.set(player.id, Math.max(noFallUntilMap.get(player.id) ?? 0, Date.now() + 8000));
  noFallAirborneSet.delete(player.id);
  const bursts = [
    { delay: 0, h: 3.3, v: Math.max(0.55, Math.min(1.05, vy * 1.1 + 0.52)) },
    { delay: 3, h: 2.6, v: Math.max(0.18, Math.min(0.65, vy * 0.6 + 0.16)) },
    { delay: 6, h: 2.1, v: Math.max(0.1, Math.min(0.45, vy * 0.45 + 0.1)) },
  ];
  for (const b of bursts) {
    const run = () => {
      if (!player || !player.isValid()) return;
      try {
        player.applyKnockback(hx, hz, b.h, b.v);
      } catch {
        // 無視
      }
    };
    if (b.delay === 0) run();
    else system.runTimeout(run, b.delay);
  }
  try {
    player.playSound("mob.phantom.flap", { volume: 0.9, pitch: 1.3 });
    player.playSound("item.trident.riptide_2", { volume: 0.7, pitch: 1.1 });
  } catch {
    // 無視
  }
}

function tryTriggerLaunchPressurePlate(player, blockTypeId) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (!LAUNCH_PLATE_BLOCK_IDS.has(blockTypeId)) return;
  const now = Date.now();
  if (now - (pressurePlateLaunchCooldownMap.get(player.id) ?? 0) < 900) return;
  pressurePlateLaunchCooldownMap.set(player.id, now);
  launchPlayerForward30(player);
}

function isReturnToLobbyBlocked(player) {
  if (!player || !player.isValid()) return true;
  const match = getOneVOneMatchForPlayer(player.id);
  if (match && match.isSolo) return false;
  try {
    return player.hasTag("1v1") && !player.hasTag("lobby");
  } catch {
    return false;
  }
}

function cancelReturnToLobby(player, reason) {
  if (!player) return;
  if (!lobbyReturnMap.has(player.id)) return;
  lobbyReturnMap.delete(player.id);
  const lang = getPlayerLang(player);
  if (reason === "hurt") {
    try {
      player.playSound("note.bass", { volume: 0.75, pitch: 0.7 });
      player.sendMessage(tr(lang, "lobbyCancelHurtMsg"));
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "lobbyCancelHurtBar"), 1600, 3);
  } else if (reason === "move") {
    try {
      player.playSound("note.bass", { volume: 0.75, pitch: 0.7 });
      player.sendMessage(tr(lang, "lobbyCancelMoveMsg"));
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "lobbyCancelMoveBar"), 1600, 3);
  } else if (reason === "blocked") {
    try {
      player.playSound("note.bass", { volume: 0.75, pitch: 0.7 });
      player.sendMessage(tr(lang, "lobbyBlockedMsg"));
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "lobbyBlockedBar"), 1600, 3);
  }
}

function startReturnToLobby(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  // ロビー滞在中は一瞬で 0 70 0 にワープ！
  try {
    if (player.hasTag("lobby")) {
      lobbyReturnMap.delete(player.id);
      teleportToLobbySpawn(player);
      try {
        player.playSound("mob.endermen.portal", { volume: 0.75, pitch: 1.25 });
        player.sendMessage(tr(lang, "lobbyWarpInstantMsg"));
      } catch {
        // 無視
      }
      return;
    }
  } catch {
    // 無視
  }
  if (isReturnToLobbyBlocked(player)) {
    try {
      player.playSound("note.bass", { volume: 0.75, pitch: 0.7 });
      player.sendMessage(tr(lang, "lobbyBlockedMsg"));
    } catch {
      // 無視
    }
    setHeldActionBar(player, tr(lang, "lobbyBlockedBar"), 1600, 3);
    return;
  }
  if (lobbyReturnMap.has(player.id)) {
    try {
      player.sendMessage(tr(lang, "lobbyAlreadyMsg"));
    } catch {
      // 無視
    }
    return;
  }
  const pid = player.id;
  const token = ++lobbyReturnSeq;
  const startLoc = player.location;
  lobbyReturnMap.set(pid, {
    token,
    startedAt: Date.now(),
    lastShownSec: 3,
    startPos: { x: startLoc.x, y: startLoc.y, z: startLoc.z },
  });
  try {
    player.playSound("random.orb", { volume: 0.65, pitch: 1.0 });
    player.sendMessage(tr(lang, "lobbyStartMsg"));
  } catch {
    // 無視
  }
  setHeldActionBar(player, tr(lang, "lobbyCountdownBar", { s: "3" }), 1050, 3);
}

function openBasicControlsMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  const title =
    lang === "en"
      ? "§b§lBasic Controls"
      : lang === "zh"
      ? "§b§l基本操作"
      : lang === "ko"
      ? "§b§l기본 조작"
      : lang === "es"
      ? "§b§lControles básicos"
      : "§b§l基本操作";
  const body =
    lang === "en"
      ? "§e▸ Right-Click Attack: §fRight-click with your weapon (air, block, or enemy) for a custom attack §7(Left-click works too)\\n\\n" +
        "§b▸ Skills & Ults: §fRight-click each ability scroll to trigger §bSkills §fand §6Ultimates\\n\\n" +
        "§a▸ Sneak to Heal: §fHold Sneak (crouch) to recover HP §7(stops when hit or attacking)\\n\\n" +
        "§d▸ Lobby NPCs: §fInteract with the 3D statues for §cPVP§f, §b1v1§f, §aKIT§f, §6INFO§f, §dDECO §f& §5LANG"
      : lang === "zh"
      ? "§e▸ 右键攻击：§f手持专属武器右键（空中/方块/敌人）即可发动固有攻击 §7（左键也可用）\\n\\n" +
        "§b▸ 技能与奥义：§f右键各属性卷轴发动§b技能§f与§6奥义（大招）\\n\\n" +
        "§a▸ 潜行回血：§f长按潜行恢复生命值 §7（攻击或受击会中断）\\n\\n" +
        "§d▸ 大厅NPC：§f点击或攻击3D雕像可使用 §cPVP§f / §b1v1§f / §aKIT§f / §6INFO§f / §dDECO§f / §5LANG"
      : lang === "ko"
      ? "§e▸ 우클릭 공격: §f전용 무기로 우클릭(공중/블록/적)하면 고유 공격 §7(좌클릭도 가능)\\n\\n" +
        "§b▸ 스킬 & 궁극기: §f각 주문서를 우클릭해 §b스킬§f과 §6궁극기(울트)§f 발동\\n\\n" +
        "§a▸ 웅크리기 회복: §f웅크리기를 길게 누르면 HP 회복 §7(공격/피격 시 중단)\\n\\n" +
        "§d▸ 로비 NPC: §f3D 동상을 클릭/타격해 §cPVP§f / §b1v1§f / §aKIT§f / §6INFO§f / §dDECO§f / §5LANG 이용"
      : lang === "es"
      ? "§e▸ Clic derecho (ataque): §fUsa clic derecho con tu arma (aire, bloque o enemigo) §7(clic izquierdo también funciona)\\n\\n" +
        "§b▸ Habilidades y Ults: §fUsa clic derecho en los pergaminos para §bhabilidades §fy §6definitivas\\n\\n" +
        "§a▸ Agacharse para curar: §fMantén agachado para recuperar HP §7(se interrumpe al golpear o recibir daño)\\n\\n" +
        "§d▸ NPCs del lobby: §fInteractúa con las estatuas §cPVP§f, §b1v1§f, §aKIT§f, §6INFO§f, §dDECO §fy §5LANG"
      : "§e▸ 右クリックで攻撃：§f専用武器で右クリック（空中・ブロック・敵）すると固有モーションで攻撃！ §7(左クリックでもOK)\\n\\n" +
        "§b▸ スキル＆ウルト：§f各属性の巻物を右クリックして §bスキル §fや §6ウルト（奥義） §fを発動！\\n\\n" +
        "§a▸ スニークで回復：§fスニークを長押しするとHPが回復！ §7(攻撃する・受けると中断)\\n\\n" +
        "§d▸ ロビーの3D NPC：§f右クリックか殴ると各機能が開きます\\n" +
        "§7  §cPVP§7（自由対戦） / §b1v1§7（タイマン） / §aKIT§7（装備選択）\\n" +
        "§7  §6INFO§7（能力説明） / §dDECO§7（自分の装飾） / §5LANG§7（言語切替）";

  const form = new ActionFormData()
    .title(title)
    .body(body)
    .button(tr(lang, "btnBack"), "textures/ui/ec_icon_back");

  showFormSafe(player, form, () => {
    openGachaMenu(player);
  });
}

function openGachaMenu(player) {
  if (!player || !player.isValid()) return;
  const lang = getPlayerLang(player);
  syncKillUnlocks(player, true);
  const coins = getScore(player, "ec_coins");
  const pity = getScore(player, "ec_pity");
  const eqId = getEquippedPassiveId(player);
  const eqLv = eqId ? getPassiveLevel(player, eqId) : 0;
  const unlockedExtras = UNLOCKABLE_ELEMENTS.filter((id) => isElementUnlocked(player, id)).length;
  const eqLoc = eqId && PASSIVE_BY_ID[eqId] ? localizePassive(PASSIVE_BY_ID[eqId], lang) : null;

  const body =
    tr(lang, "coins", { v: coins }) + "  §7|  " + tr(lang, "pityShort", { v: GACHA_PITY_MAX - pity }) + "\\n" +
    tr(lang, "equippedPassive", { v: eqLoc ? "§a" + eqLoc.name + " Lv" + eqLv + "/" + MAX_PASSIVE_LEVEL : tr(lang, "unequipped") }) + "\\n" +
    tr(lang, "unlockedCount", { a: unlockedExtras, b: UNLOCKABLE_ELEMENTS.length });

  const controlsBtnLabel =
    lang === "en"
      ? "§b§lBasic Controls"
      : lang === "zh"
      ? "§b§l基本操作"
      : lang === "ko"
      ? "§b§l기본 조작"
      : lang === "es"
      ? "§b§lControles básicos"
      : "§b§l基本操作";

  const form = new ActionFormData()
    .title(tr(lang, "mainTitle"))
    .body(body)
    .button(tr(lang, "btnPull1"), "textures/ui/ec_icon_pull1")
    .button(tr(lang, "btnPull10"), "textures/ui/ec_icon_pull10")
    .button(tr(lang, "btnReturnLobby"), "textures/ui/ec_icon_lobby")
    .button(tr(lang, "btnSkillSelect"), "textures/ui/ec_icon_kit")
    .button(tr(lang, "btnPassive"), "textures/ui/ec_icon_passive")
    .button(controlsBtnLabel, "textures/ui/ec_icon_controls")
    .button(tr(lang, "btnClose"), "textures/ui/ec_icon_close");

  showFormSafe(player, form, (sel) => {
    if (sel === 0) {
      openGachaResultMenu(player, runGachaPull(player, 1));
    } else if (sel === 1) {
      openGachaResultMenu(player, runGachaPull(player, 10));
    } else if (sel === 2) {
      startReturnToLobby(player);
    } else if (sel === 3) {
      openSkillSelectMenu(player);
    } else if (sel === 4) {
      openPassiveMenu(player);
    } else if (sel === 5) {
      openBasicControlsMenu(player);
    }
  });
}

// ▼ 一部ウルト発動時の演出（3人称カメラ切り替えのみ・浮遊なし）
//   thirdPerson: true ならウルト中だけ自動で3人称視点になり、終了時に自動で元へ戻ります
const ULT_CINEMATIC = {
  fire:      { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  water:     { thirdPerson: false, levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  earth:     { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  air:       { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  lightning: { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  metal:      { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  blood:      { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  smoke:      { thirdPerson: true,  levitateSec: 1.5, levitateAmp: 1, safeFallSec: 4.5 },
  sonic:      { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  mirror:     { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  combustion: { thirdPerson: true,  levitateSec: 0, levitateAmp: 0, safeFallSec: 0 },
  avatar:     { thirdPerson: true,  levitateSec: 2.2, levitateAmp: 1, safeFallSec: 6.0 },
  spirit:     { thirdPerson: true,  levitateSec: 2.0, levitateAmp: 1, safeFallSec: 5.5 },
  cosmic:     { thirdPerson: true,  levitateSec: 2.4, levitateAmp: 1, safeFallSec: 6.5 },
  ice:        { thirdPerson: true,  levitateSec: 0,   levitateAmp: 0, safeFallSec: 0 },
  gravity:    { thirdPerson: true,  levitateSec: 0,   levitateAmp: 0, safeFallSec: 0 },
  void:       { thirdPerson: true,  levitateSec: 0,   levitateAmp: 0, safeFallSec: 0 },
  poison:     { thirdPerson: false, levitateSec: 0,   levitateAmp: 0, safeFallSec: 0 },
  crystal:    { thirdPerson: true,  levitateSec: 0,   levitateAmp: 0, safeFallSec: 0 },
};

// ▼ 属性ごとの既存マイクラ効果音テーブル（お好みでサウンドID・音程を変更できます）
const ELEMENT_SOUNDS = {
  fire: {
    charge: [["mob.blaze.breathe", 0.9, 0.75], ["fire.ignite", 0.8, 0.9]],
    skillCast: [["mob.blaze.shoot", 0.9, 1.25]],
    ultRelease: [["mob.enderdragon.growl", 0.85, 1.1], ["mob.ghast.fireball", 0.9, 0.9]],
    hit: [["fire.fire", 0.7, 1.25]],
    swing: [["mob.blaze.shoot", 0.5, 1.45]],
  },
  water: {
    charge: [["liquid.water", 0.9, 0.8], ["random.swim", 0.75, 0.75]],
    skillCast: [["random.splash", 0.95, 0.95]],
    ultRelease: [["mob.elderguardian.curse", 0.75, 1.15], ["random.splash", 1.0, 0.65]],
    hit: [["random.swim", 0.75, 1.2]],
    swing: [["random.splash", 0.55, 1.35]],
  },
  earth: {
    charge: [["dig.stone", 0.9, 0.6], ["mob.irongolem.walk", 0.85, 0.7]],
    skillCast: [["mob.irongolem.hit", 0.9, 0.75]],
    ultRelease: [["mob.ravager.roar", 0.85, 0.8], ["dig.stone", 1.0, 0.55]],
    hit: [["dig.stone", 0.85, 0.8]],
    swing: [["mob.irongolem.throw", 0.6, 0.85]],
  },
  air: {
    charge: [["mob.phantom.flap", 0.9, 1.25], ["random.bow", 0.55, 0.8]],
    skillCast: [["random.bow", 0.9, 1.5]],
    ultRelease: [["mob.enderdragon.flap", 0.95, 1.1], ["random.bow", 0.8, 0.75]],
    hit: [["mob.phantom.swoop", 0.75, 1.4]],
    swing: [["random.bow", 0.55, 1.65]],
  },
  lightning: {
    charge: [["block.beacon.power", 0.8, 1.45], ["random.orb", 0.7, 0.8]],
    skillCast: [["ambient.weather.thunder", 0.75, 1.7]],
    ultRelease: [["ambient.weather.thunder", 1.0, 0.9], ["random.explode", 0.65, 1.45]],
    hit: [["random.orb", 0.7, 1.9]],
    swing: [["random.fizz", 0.5, 1.8]],
  },
  magma: {
    charge: [["liquid.lavapop", 0.95, 0.7], ["mob.ghast.charge", 0.75, 0.75]],
    skillCast: [["mob.ghast.fireball", 0.9, 0.85]],
    ultRelease: [["random.explode", 1.0, 0.65], ["mob.blaze.shoot", 0.9, 0.6]],
    hit: [["random.fizz", 0.8, 0.75]],
    swing: [["mob.blaze.shoot", 0.55, 0.85]],
  },
  metal: {
    charge: [["random.anvil_use", 0.8, 0.75]],
    skillCast: [["random.anvil_use", 0.9, 1.3]],
    ultRelease: [["random.anvil_land", 0.95, 0.65], ["random.orb", 0.65, 0.6]],
    hit: [["random.anvil_land", 0.7, 1.55]],
    swing: [["random.anvil_use", 0.45, 1.6]],
  },
  blood: {
    charge: [["mob.wither.spawn", 0.55, 1.45]],
    skillCast: [["mob.evocation_illager.cast_spell", 0.9, 0.85]],
    ultRelease: [["mob.wither.shoot", 0.9, 0.75], ["mob.enderdragon.growl", 0.6, 0.65]],
    hit: [["random.drink", 0.75, 1.3]],
    swing: [["mob.phantom.bite", 0.55, 1.25]],
  },
  sand: {
    charge: [["dig.sand", 0.95, 0.75], ["mob.husk.ambient", 0.75, 0.9]],
    skillCast: [["dig.sand", 1.0, 1.2]],
    ultRelease: [["mob.phantom.swoop", 0.9, 0.7], ["dig.sand", 1.0, 0.65]],
    hit: [["dig.sand", 0.8, 1.0]],
    swing: [["dig.sand", 0.6, 1.4]],
  },
  plant: {
    charge: [["dig.grass", 0.95, 0.75], ["random.levelup", 0.5, 0.7]],
    skillCast: [["dig.grass", 1.0, 1.1]],
    ultRelease: [["mob.evocation_illager.prepare_summon", 0.9, 1.0], ["random.levelup", 0.65, 0.8]],
    hit: [["dig.grass", 0.8, 0.9]],
    swing: [["dig.grass", 0.6, 1.35]],
  },
  mist: {
    charge: [["mob.phantom.flap", 0.85, 0.7], ["random.fizz", 0.5, 0.6]],
    skillCast: [["mob.endermen.portal", 0.9, 1.25]],
    ultRelease: [["mob.wither.spawn", 0.65, 0.75], ["mob.phantom.swoop", 0.9, 0.65]],
    hit: [["mob.phantom.bite", 0.7, 0.85]],
    swing: [["mob.phantom.flap", 0.55, 1.3]],
  },
  mirror: {
    charge: [["block.beacon.power", 0.85, 1.55], ["random.glass", 0.6, 1.4]],
    skillCast: [["random.anvil_use", 0.75, 1.65]],
    ultRelease: [["block.beacon.activate", 1.0, 1.2], ["ambient.weather.thunder", 0.8, 1.35]],
    hit: [["random.glass", 0.8, 1.5]],
    swing: [["random.glass", 0.55, 1.85]],
  },
  sonic: {
    charge: [["note.bass", 0.9, 0.75], ["note.chime", 0.7, 1.2]],
    skillCast: [["note.chime", 1.0, 1.5]],
    ultRelease: [["mob.ravager.roar", 0.9, 0.95], ["note.bass", 1.0, 0.6]],
    hit: [["note.pling", 0.8, 1.4]],
    swing: [["note.chime", 0.55, 1.65]],
  },
  comet: {
    charge: [["mob.endermen.portal", 0.8, 0.65], ["block.beacon.power", 0.75, 0.75]],
    skillCast: [["mob.endermen.portal", 1.0, 1.5]],
    ultRelease: [["mob.wither.spawn", 0.85, 0.55], ["block.beacon.activate", 0.9, 0.6]],
    hit: [["mob.endermen.hit", 0.75, 0.8]],
    swing: [["mob.endermen.portal", 0.5, 1.7]],
  },
  smoke: {
    charge: [["mob.blaze.breathe", 0.9, 0.95], ["mob.enderdragon.flap", 0.85, 1.1]],
    skillCast: [["random.fizz", 0.95, 1.1]],
    ultRelease: [["mob.enderdragon.growl", 0.95, 1.15], ["mob.enderdragon.flap", 1.0, 1.25]],
    hit: [["fire.ignite", 0.85, 1.2]],
    swing: [["mob.blaze.shoot", 0.6, 1.35]],
  },
  combustion: {
    charge: [["mob.blaze.breathe", 0.95, 0.65], ["random.fuse", 0.9, 0.85]],
    skillCast: [["mob.ghast.fireball", 0.9, 1.25]],
    ultRelease: [["random.explode", 1.0, 0.7], ["ambient.weather.thunder", 0.85, 0.95]],
    hit: [["random.explode", 0.75, 1.3]],
    swing: [["mob.blaze.shoot", 0.65, 0.9]],
  },
  avatar: {
    charge: [["block.beacon.power", 0.95, 1.1], ["mob.enderdragon.flap", 0.85, 0.95]],
    skillCast: [["note.chime", 0.9, 1.35], ["mob.blaze.shoot", 0.65, 1.25]],
    ultRelease: [["block.beacon.activate", 1.0, 1.0], ["ambient.weather.thunder", 0.9, 1.15]],
    hit: [["random.orb", 0.85, 1.35]],
    swing: [["mob.phantom.flap", 0.6, 1.5]],
  },
  spirit: {
    charge: [["block.beacon.power", 0.9, 1.35], ["note.chime", 0.85, 1.1]],
    skillCast: [["note.chime", 0.95, 1.55], ["random.orb", 0.7, 1.25]],
    ultRelease: [["block.beacon.activate", 1.0, 1.25], ["mob.endermen.portal", 0.85, 0.85]],
    hit: [["note.pling", 0.8, 1.65]],
    swing: [["note.chime", 0.55, 1.75]],
  },
  cosmic: {
    charge: [["block.beacon.power", 1.0, 0.85], ["mob.wither.spawn", 0.6, 0.75]],
    skillCast: [["ambient.weather.thunder", 0.8, 1.45], ["note.chime", 0.9, 1.6]],
    ultRelease: [["block.beacon.activate", 1.0, 0.85], ["random.explode", 0.95, 0.75], ["ambient.weather.thunder", 0.95, 1.0]],
    hit: [["random.orb", 0.9, 1.75]],
    swing: [["block.beacon.power", 0.55, 1.5]],
  },
  ice: {
    charge: [["random.glass", 0.8, 1.5], ["block.beacon.power", 0.7, 1.6]],
    skillCast: [["random.glass", 0.95, 1.35]],
    ultRelease: [["random.glass", 1.0, 0.8], ["mob.elderguardian.curse", 0.75, 1.4]],
    hit: [["random.glass", 0.85, 1.7]],
    swing: [["random.glass", 0.55, 1.85]],
  },
  gravity: {
    charge: [["mob.wither.spawn", 0.65, 0.55], ["block.beacon.deactivate", 0.8, 0.7]],
    skillCast: [["mob.irongolem.hit", 0.95, 0.6]],
    ultRelease: [["random.explode", 1.0, 0.55], ["mob.ravager.roar", 0.9, 0.6]],
    hit: [["dig.stone", 0.9, 0.6]],
    swing: [["mob.irongolem.throw", 0.65, 0.65]],
  },
  void: {
    charge: [["mob.endermen.portal", 0.95, 0.55], ["mob.wither.spawn", 0.6, 0.8]],
    skillCast: [["mob.endermen.portal", 1.0, 1.35]],
    ultRelease: [["mob.endermen.portal", 1.0, 0.55], ["mob.wither.shoot", 0.9, 0.7]],
    hit: [["mob.endermen.hit", 0.85, 0.75]],
    swing: [["mob.endermen.portal", 0.55, 1.6]],
  },
  poison: {
    charge: [["random.fizz", 0.85, 0.7], ["mob.slime.big", 0.75, 0.8]],
    skillCast: [["random.splash", 0.85, 0.75], ["random.fizz", 0.8, 0.9]],
    ultRelease: [["mob.evocation_illager.cast_spell", 0.95, 0.65], ["random.fizz", 0.95, 0.6]],
    hit: [["mob.slime.squish", 0.8, 1.1]],
    swing: [["random.fizz", 0.5, 1.15]],
  },
  crystal: {
    charge: [["note.chime", 0.9, 1.5], ["block.beacon.power", 0.85, 1.4]],
    skillCast: [["random.glass", 0.9, 1.75], ["note.pling", 0.75, 1.8]],
    ultRelease: [["block.beacon.activate", 1.0, 1.3], ["random.glass", 1.0, 1.1]],
    hit: [["note.chime", 0.85, 1.85]],
    swing: [["random.glass", 0.6, 1.65]],
  },
};

/**
 * プレイヤーが現在持つ役職タグを返します。
 * 新しい役職タグが追加されて複数ある場合は、それ以外の古い役職タグを自動で削除します！
 */
function resolvePlayerRoleTag(player, prevTag, tagSet = null) {
  const activeTags = [];
  if (tagSet) {
    for (const tag of tagSet) {
      if (ROLE_TAG_SET.has(tag)) activeTags.push(tag);
    }
  } else {
    for (const tag of ROLE_TAG_LIST) {
      if (player.hasTag(tag)) activeTags.push(tag);
    }
  }
  if (activeTags.length === 0) return null;
  let chosen = activeTags[0];
  if (activeTags.length > 1) {
    // 直前と異なる「新しく付けられた役職タグ」を優先して残す
    chosen = activeTags.find((t) => t !== prevTag) ?? activeTags[activeTags.length - 1];
    for (const tag of activeTags) {
      if (tag === chosen) continue;
      try {
        player.removeTag(tag);
      } catch {
        // 無視
      }
    }
  }
  // キル数解放またはガチャ未解放の追加属性だった場合は案内してタグを外す
  if (!isElementUnlocked(player, chosen)) {
    const reqKills = KILL_UNLOCK_REQUIREMENTS[chosen];
    if (reqKills !== undefined) {
      const curKills = getScore(player, "ec_kills");
      try {
        player.removeTag(chosen);
        player.playSound("note.bass", { volume: 0.6, pitch: 0.7 });
        player.sendMessage(
          "§c🔒 【" +
            ROLE_CONFIG[chosen].label +
            "・" +
            ROLE_CONFIG[chosen].nameJa +
            "】は累計 " +
            reqKills +
            " キルで解放されます！ §7(現在 " +
            curKills +
            "/" +
            reqKills +
            " キル)"
        );
      } catch {
        // 無視
      }
      setHeldActionBar(
        player,
        "§c🔒 " + ROLE_CONFIG[chosen].label + "は" + reqKills + "キル解放！ (" + curKills + "/" + reqKills + ")",
        2200,
        3
      );
      return prevTag && isElementUnlocked(player, prevTag) ? prevTag : null;
    }
    try {
      player.removeTag(chosen);
      player.playSound("note.bass", { volume: 0.6, pitch: 0.75 });
      player.sendMessage(
        "§c🔒 【" +
          ROLE_CONFIG[chosen].label +
          "・" +
          ROLE_CONFIG[chosen].nameJa +
          "】はガチャで解放されます！ §7(/function gacha で300コイン / 全解放: /function unlock_all)"
      );
    } catch {
      // 無視
    }
    setHeldActionBar(
      player,
      "§c🔒 " + ROLE_CONFIG[chosen].label + "はガチャ未解放！",
      2200,
      3
    );
    return prevTag && isElementUnlocked(player, prevTag) ? prevTag : null;
  }
  return chosen;
}

/**
 * プレイヤーのすべての役職タグを削除し、役職装備とHPブーストも解除します
 */
function clearAllRoleTags(player) {
  if (!player || !player.isValid()) return;
  for (const tag of ROLE_TAG_LIST) {
    try {
      if (player.hasTag(tag)) {
        player.removeTag(tag);
      }
    } catch {
      // 無視
    }
  }
  activeRoleMap.delete(player.id);
  try {
    stripOtherRoleItems(player, new Set());
  } catch {
    // 無視
  }
  try {
    player.removeEffect("health_boost");
  } catch {
    // 無視
  }
}

/**
 * 役職アイテム（武器・スキル・奥義）をインベントリにロックし、効果・説明（Lore）を付与します
 */
function lockRoleItem(stack) {
  try {
    if (ItemLockMode && ItemLockMode.inventory !== undefined) {
      stack.lockMode = ItemLockMode.inventory;
    }
  } catch {
    // 非対応環境ではスキップ
  }
  try {
    if (typeof stack.keepOnDeath === "boolean") {
      stack.keepOnDeath = true;
    }
  } catch {
    // 非対応環境ではスキップ
  }
}

function applyRoleItemLore(stack, itemId, lang = "ja") {
  const dict = ITEM_LORE_MAP_I18N[lang] || ITEM_LORE_MAP_I18N.ja;
  const lore = dict[itemId] || ITEM_LORE_MAP_I18N.ja[itemId];
  if (!lore || lore.length === 0) return false;
  try {
    const cur = typeof stack.getLore === "function" ? stack.getLore() : [];
    const same =
      Array.isArray(cur) &&
      cur.length === lore.length &&
      lore.every((line, idx) => cur[idx] === line);
    if (!same && typeof stack.setLore === "function") {
      stack.setLore(lore);
      return true;
    }
  } catch {
    // 非対応環境ではスキップ
  }
  return false;
}

function refreshPlayerItemLores(player, langOverride = null) {
  if (!player || !player.isValid()) return;
  const lang = langOverride || getPlayerLang(player);
  const invComp = player.getComponent("minecraft:inventory");
  if (!invComp || !invComp.container) return;
  const container = invComp.container;
  for (let i = 0; i < container.size; i++) {
    const slot = container.getItem(i);
    if (!slot) continue;
    if (ALL_ROLE_ITEM_IDS.has(slot.typeId) || slot.typeId === GACHA_SCROLL_ID) {
      if (applyRoleItemLore(slot, slot.typeId, lang)) {
        try {
          container.setItem(i, slot);
        } catch {
          // 無視
        }
      }
    }
  }
}

/**
 * カーソル上（インベントリ内で掴んでいる／ホールド中）やオフハンドのアイテムを安全に取得します
 * （container.getItem() に映らないため、未チェックだと無限複製される原因になります）
 */
function getPlayerCursorItem(player) {
  try {
    const cursorComp = player.getComponent("minecraft:cursor_inventory");
    if (cursorComp && cursorComp.item) return cursorComp.item;
  } catch {
    // 非対応環境ではスキップ
  }
  return null;
}

function getPlayerOffhandItem(player) {
  try {
    const eqComp = player.getComponent("minecraft:equippable");
    if (eqComp && typeof eqComp.getEquipment === "function") {
      return eqComp.getEquipment("Offhand") || null;
    }
  } catch {
    // 非対応環境ではスキップ
  }
  return null;
}

function enforceSingleLockedStack(slot, itemId, lang) {
  let changed = false;
  try {
    if (ItemLockMode && ItemLockMode.inventory !== undefined && slot.lockMode !== ItemLockMode.inventory) {
      slot.lockMode = ItemLockMode.inventory;
      changed = true;
    }
  } catch {
    // 無視
  }
  try {
    if (typeof slot.keepOnDeath === "boolean" && !slot.keepOnDeath) {
      slot.keepOnDeath = true;
      changed = true;
    }
  } catch {
    // 無視
  }
  try {
    if (typeof slot.amount === "number" && slot.amount > 1) {
      slot.amount = 1;
      changed = true;
    }
  } catch {
    // 無視
  }
  if (applyRoleItemLore(slot, itemId, lang)) {
    changed = true;
  }
  return changed;
}

/**
 * インベントリ内に指定アイテムがあるか確認し、なければ効果説明＆ロック付きで自動配布します。
 * カーソル保持中・オフハンド所持中も「所持済み」とみなし、余剰コピーがあれば自動で1個に整理します！
 */
function ensurePlayerItem(player, itemId) {
  const invComp = player.getComponent("minecraft:inventory");
  if (!invComp || !invComp.container) return;
  const container = invComp.container;
  const lang = getPlayerLang(player);
  let found = false;

  const cursorItem = getPlayerCursorItem(player);
  if (cursorItem && cursorItem.typeId === itemId) {
    found = true;
  }

  const offhandItem = getPlayerOffhandItem(player);
  if (offhandItem && offhandItem.typeId === itemId) {
    if (found) {
      try {
        const eqComp = player.getComponent("minecraft:equippable");
        if (eqComp) eqComp.setEquipment("Offhand", undefined);
      } catch {
        // 無視
      }
    } else {
      found = true;
      if (enforceSingleLockedStack(offhandItem, itemId, lang)) {
        try {
          const eqComp = player.getComponent("minecraft:equippable");
          if (eqComp) eqComp.setEquipment("Offhand", offhandItem);
        } catch {
          // 無視
        }
      }
    }
  }

  for (let i = 0; i < container.size; i++) {
    const slot = container.getItem(i);
    if (!slot || slot.typeId !== itemId) continue;
    if (found) {
      // 重複していたら余剰コピーを即削除
      try {
        container.setItem(i, undefined);
      } catch {
        // 無視
      }
      continue;
    }
    found = true;
    if (enforceSingleLockedStack(slot, itemId, lang)) {
      try {
        container.setItem(i, slot);
      } catch {
        // 無視
      }
    }
  }

  if (found) return;

  try {
    const stack = new ItemStack(itemId, 1);
    lockRoleItem(stack);
    applyRoleItemLore(stack, itemId, lang);
    container.addItem(stack);
  } catch {
    // 満杯なら足元へドロップさせずスキップ
  }
}

/**
 * 現在の役職以外の専用武器・巻物をインベントリ（カーソル・オフハンド含む）から整理します
 */
function stripOtherRoleItems(player, allowedIds) {
  const invComp = player.getComponent("minecraft:inventory");
  if (invComp && invComp.container) {
    const container = invComp.container;
    for (let i = 0; i < container.size; i++) {
      const slot = container.getItem(i);
      if (slot && ALL_ROLE_ITEM_IDS.has(slot.typeId) && !allowedIds.has(slot.typeId)) {
        try {
          container.setItem(i, undefined);
        } catch {
          // 無視
        }
      }
    }
  }
  const cursorItem = getPlayerCursorItem(player);
  if (cursorItem && ALL_ROLE_ITEM_IDS.has(cursorItem.typeId) && !allowedIds.has(cursorItem.typeId)) {
    try {
      const cursorComp = player.getComponent("minecraft:cursor_inventory");
      if (cursorComp && typeof cursorComp.clear === "function") cursorComp.clear();
    } catch {
      // 無視
    }
  }
  const offhandItem = getPlayerOffhandItem(player);
  if (offhandItem && ALL_ROLE_ITEM_IDS.has(offhandItem.typeId) && !allowedIds.has(offhandItem.typeId)) {
    try {
      const eqComp = player.getComponent("minecraft:equippable");
      if (eqComp) eqComp.setEquipment("Offhand", undefined);
    } catch {
      // 無視
    }
  }
}

/**
 * 1回のインベントリ走査で「他役職アイテム回収・重複除去・ロック＆説明文維持・欠品補充」をまとめて実行
 * （カーソル保持中・オフハンド所持中もカウントして複製を完全防止）
 */
function syncRoleInventory(player, role, allowedIds) {
  const invComp = player.getComponent("minecraft:inventory");
  if (!invComp || !invComp.container) return;
  const container = invComp.container;
  const lang = getPlayerLang(player);
  const foundIds = new Set();

  const cursorItem = getPlayerCursorItem(player);
  if (cursorItem && ALL_ROLE_ITEM_IDS.has(cursorItem.typeId)) {
    if (!allowedIds.has(cursorItem.typeId)) {
      try {
        const cursorComp = player.getComponent("minecraft:cursor_inventory");
        if (cursorComp && typeof cursorComp.clear === "function") cursorComp.clear();
      } catch {
        // 無視
      }
    } else {
      foundIds.add(cursorItem.typeId);
    }
  }

  const offhandItem = getPlayerOffhandItem(player);
  if (offhandItem && ALL_ROLE_ITEM_IDS.has(offhandItem.typeId)) {
    const oType = offhandItem.typeId;
    if (!allowedIds.has(oType) || foundIds.has(oType)) {
      try {
        const eqComp = player.getComponent("minecraft:equippable");
        if (eqComp) eqComp.setEquipment("Offhand", undefined);
      } catch {
        // 無視
      }
    } else {
      foundIds.add(oType);
      if (enforceSingleLockedStack(offhandItem, oType, lang)) {
        try {
          const eqComp = player.getComponent("minecraft:equippable");
          if (eqComp) eqComp.setEquipment("Offhand", offhandItem);
        } catch {
          // 無視
        }
      }
    }
  }

  for (let i = 0; i < container.size; i++) {
    const slot = container.getItem(i);
    if (!slot) continue;
    const typeId = slot.typeId;
    if (!ALL_ROLE_ITEM_IDS.has(typeId)) continue;
    if (!allowedIds.has(typeId)) {
      try {
        container.setItem(i, undefined);
      } catch {
        // 無視
      }
      continue;
    }
    if (foundIds.has(typeId)) {
      // 余剰コピーがあれば即削除
      try {
        container.setItem(i, undefined);
      } catch {
        // 無視
      }
      continue;
    }
    foundIds.add(typeId);
    if (enforceSingleLockedStack(slot, typeId, lang)) {
      try {
        container.setItem(i, slot);
      } catch {
        // 無視
      }
    }
  }
  for (const reqId of [role.weaponId, role.skillId, role.ultId]) {
    if (foundIds.has(reqId)) continue;
    try {
      const stack = new ItemStack(reqId, 1);
      lockRoleItem(stack);
      applyRoleItemLore(stack, reqId, lang);
      container.addItem(stack);
    } catch {
      // 満杯なら足元へドロップさせずスキップ
    }
  }
}

/**
 * 攻撃を受けた・攻撃したときにスニーク回復を即中断し、開始タイマーを最初からリセットします
 */
function interruptSneakHeal(player) {
  if (!player || player.typeId !== "minecraft:player") return;
  sneakHoldStepsMap.delete(player.id);
}

/**
 * スニーク開始直後のパリィ回避判定（成功時はダメージ無効化のみ＋成功後CTを4秒へ短縮）
 * 戻り値 true の場合は呼び出し元のダメージ処理をスキップする
 */
function tryTriggerSneakParry(target, attacker) {
  if (!target || target.typeId !== "minecraft:player" || !target.isValid()) return false;
  if (attacker && attacker.id === target.id) return false;
  try {
    if (target.hasTag("lobby")) return false;
  } catch {
    // 無視
  }
  const now = Date.now();
  const windowUntil = parryWindowUntilMap.get(target.id) ?? 0;
  if (now >= windowUntil) {
    return false;
  }
  // パリィ成功：その攻撃のダメージのみ無効化し、次のパリィCTを4秒に短縮（＋演出のみ）
  parryWindowUntilMap.delete(target.id);
  parryCooldownMap.set(target.id, now + 4000);

  // パリィ成功の爽快なサウンド演出（金属音＋盾ガード＋高音チャイム）
  playSoundSafe(target.dimension, "item.shield.block", target.location, 1.0, 1.2);
  playSoundSafe(target.dimension, "random.anvil_land", target.location, 0.4, 1.95);
  playSoundSafe(target.dimension, "random.orb", target.location, 0.55, 1.85);

  // 白光リング＋黄金スパークの二重演出（すぐ消える軽量小バースト）
  spawnCircleParticles(target.dimension, target.location, 1.05, 6, "minecraft:endrod", 1.05);
  spawnCircleParticles(target.dimension, target.location, 0.75, 4, "minecraft:critical_hit_emitter", 1.15);
  spawnParticleBudgeted(target.dimension, "minecraft:totem_particle", {
    x: target.location.x,
    y: target.location.y + 1.15,
    z: target.location.z,
  });
  const parryCenter = { x: target.location.x, y: target.location.y, z: target.location.z };
  const parryDim = target.dimension;
  system.runTimeout(() => {
    spawnCircleParticles(parryDim, parryCenter, 1.75, 6, "minecraft:endrod", 0.95);
    spawnCircleParticles(parryDim, parryCenter, 1.35, 4, "minecraft:totem_particle", 1.2);
  }, 2);

  // 軽いカメラ揺れ＋控えめなサブタイトル＆アクションバー演出
  try {
    target.runCommandAsync("camerashake add @s 0.18 0.18 positional").catch(() => {});
  } catch {
    // 無視
  }
  try {
    target.onScreenDisplay.setTitle(" ", {
      subtitle: "§b§l✦ PARRY! §f無効化",
      fadeInDuration: 0,
      stayDuration: 12,
      fadeOutDuration: 6,
    });
  } catch {
    // 無視
  }
  setHeldActionBar(target, "§b§l✦ パリィ回避！ §fダメージ無効（CT 4s）", 1100, 3);

  if (attacker && attacker.isValid() && attacker.typeId === "minecraft:player") {
    try {
      attacker.runCommandAsync("camerashake add @s 0.1 0.12 positional").catch(() => {});
    } catch {
      // 無視
    }
    setHeldActionBar(attacker, "§e⚠ パリィされた！", 1000, 2);
    playSoundSafe(attacker.dimension, "note.bass", attacker.location, 0.55, 0.8);
  }
  return true;
}

/**
 * 周囲への元素反応スプラッシュ（再帰防止のため raw applyDamage を使用）
 */
function applyReactionSplashDamage(centerEnt, radius, damage, attacker, burnSec = 0) {
  if (!centerEnt || !centerEnt.isValid() || damage <= 0) return;
  const selfAttackerId = attacker && attacker.isValid() ? attacker.id : "";
  try {
    const list = centerEnt.dimension.getEntities({
      location: centerEnt.location,
      maxDistance: radius,
      excludeFamilies: ["elemental_vfx", "inanimate"],
      excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"],
    });
    for (const e of list) {
      if (!e || !e.isValid() || e.id === centerEnt.id) continue;
      if (!isValidCombatTarget(e, selfAttackerId)) continue;
      dealFinalDamageOrVirtualDeath(e, damage, attacker, "entityAttack");
      if (burnSec > 0) applyBurnSafe(e, burnSec);
    }
  } catch {
    // 無視
  }
}

/**
 * 全19属性の相性（元素反応）を判定・発動し、反応後のダメージを返します
 */
function resolveElementalReaction(target, baseAmount, attacker, explicitElement = null) {
  if (!target || !target.isValid() || baseAmount <= 0) return baseAmount;
  const elem =
    explicitElement ||
    (attacker && attacker.typeId === "minecraft:player" ? activeRoleMap.get(attacker.id) : null);
  if (!elem) return baseAmount;
  const fam = ELEMENT_FAMILY_MAP[elem];
  if (!fam) return baseAmount;

  const now = Date.now();
  const prev = primedElementMap.get(target.id);
  const cdUntil = reactionCooldownMap.get(target.id) ?? 0;

  if (!prev || now > prev.until || prev.family === fam || now < cdUntil) {
    primedElementMap.set(target.id, {
      family: fam,
      element: elem,
      until: now + ELEMENT_PRIME_MS,
      by: attacker ? attacker.id : "",
    });
    return baseAmount;
  }

  // 反応成立！
  const a = prev.family;
  const b = fam;
  const pairHas = (x, y) => (a === x && b === y) || (a === y && b === x);

  let label = "";
  let finalAmount = baseAmount;
  let particleId = "minecraft:crit_particle";
  let soundId = "random.orb";
  let pitch = 1.4;

  if (pairHas("burn", "wet")) {
    label = "§6【蒸発】×1.35";
    finalAmount = Math.ceil(baseAmount * 1.35);
    particleId = "minecraft:crit_particle";
    soundId = "random.fizz";
    pitch = 1.1;
  } else if (pairHas("burn", "frost")) {
    label = "§c【融解】×1.45";
    finalAmount = Math.ceil(baseAmount * 1.45);
    particleId = "minecraft:basic_flame_particle";
    soundId = "random.fizz";
    pitch = 1.45;
  } else if (pairHas("burn", "nature")) {
    label = "§c【燃焼拡散】+3＆延焼";
    finalAmount = baseAmount + 3;
    particleId = "minecraft:lava_particle";
    soundId = "mob.blaze.shoot";
    pitch = 1.1;
    applyBurnSafe(target, 4);
    applyReactionSplashDamage(target, 3.2, 2, attacker, 2);
  } else if (pairHas("burn", "shock")) {
    label = "§e【過負荷】+4＆爆散";
    finalAmount = baseAmount + 4;
    particleId = "minecraft:lava_particle";
    soundId = "random.explode";
    pitch = 1.35;
    if (attacker && attacker.isValid()) {
      const dx = target.location.x - attacker.location.x;
      const dz = target.location.z - attacker.location.z;
      const len = Math.hypot(dx, dz) || 1;
      applyImpulseSafe(target, dx / len, dz / len, 1.15, 0.45);
    }
  } else if (pairHas("wet", "shock")) {
    label = "§b【感電】+3＆連鎖";
    finalAmount = baseAmount + 3;
    particleId = "minecraft:critical_hit_emitter";
    soundId = "ambient.weather.thunder";
    pitch = 1.65;
    applyEffectSafe(target, "slowness", 1.5, 1);
    applyReactionSplashDamage(target, 4.0, 2, attacker, 0);
  } else if (pairHas("wet", "frost")) {
    label = "§b【凍結】+2＆拘束";
    finalAmount = baseAmount + 2;
    particleId = "minecraft:water_splash_particle";
    soundId = "random.glass";
    pitch = 1.35;
    applyEffectSafe(target, "slowness", 1.6, 3);
  } else if (pairHas("burn", "wind")) {
    label = "§6【烈風拡散】+2＆拡散";
    finalAmount = baseAmount + 2;
    particleId = "minecraft:basic_flame_particle";
    soundId = "mob.enderdragon.flap";
    pitch = 1.4;
    applyReactionSplashDamage(target, 4.0, 2, attacker, 2);
  } else if ((a === "wind" && (b === "wet" || b === "frost" || b === "shock")) || (b === "wind" && (a === "wet" || a === "frost" || a === "shock"))) {
    label = "§f【元素拡散】+2＆範囲";
    finalAmount = baseAmount + 2;
    particleId = "minecraft:crit_particle";
    soundId = "mob.phantom.flap";
    pitch = 1.5;
    applyReactionSplashDamage(target, 4.2, 2, attacker, 0);
  } else if ((a === "geo" && (b === "burn" || b === "wet" || b === "frost" || b === "shock")) || (b === "geo" && (a === "burn" || a === "wet" || a === "frost" || a === "shock"))) {
    label = "§e【結晶化】+1＆護盾";
    finalAmount = baseAmount + 1;
    particleId = "minecraft:totem_particle";
    soundId = "random.orb";
    pitch = 1.8;
    if (attacker && attacker.isValid() && attacker.typeId === "minecraft:player") {
      applyEffectSafe(attacker, "resistance", 3.0, 0);
      applyEffectSafe(attacker, "absorption", 3.0, 0);
    }
  } else if (pairHas("nature", "wet")) {
    label = "§a【繁茂開花】+2＆回復";
    finalAmount = baseAmount + 2;
    particleId = "minecraft:villager_happy";
    soundId = "random.levelup";
    pitch = 1.7;
    if (attacker && attacker.isValid() && attacker.typeId === "minecraft:player") {
      try {
        const hp = attacker.getComponent("minecraft:health");
        if (hp && hp.currentValue > 0) {
          hp.setCurrentValue(Math.min(hp.effectiveMax, hp.currentValue + 2));
        }
      } catch {
        // 無視
      }
    }
  } else if (pairHas("nature", "shock")) {
    label = "§a【超開花】+3＆加速";
    finalAmount = baseAmount + 3;
    particleId = "minecraft:villager_happy";
    soundId = "random.anvil_land";
    pitch = 1.9;
    if (attacker && attacker.isValid() && attacker.typeId === "minecraft:player") {
      applyEffectSafe(attacker, "speed", 2.0, 1);
    }
  } else if (a === "mystic" || b === "mystic") {
    label = "§d【霊共鳴】×1.25＆CT短縮";
    finalAmount = Math.ceil(baseAmount * 1.25);
    particleId = "minecraft:note_particle";
    soundId = "random.orb";
    pitch = 1.35;
    if (attacker && attacker.isValid() && attacker.typeId === "minecraft:player") {
      const aRole = activeRoleMap.get(attacker.id);
      if (aRole && ROLE_CONFIG[aRole]) {
        const sKey = attacker.id + ":" + ROLE_CONFIG[aRole].skillId;
        const curReady = cooldownMap.get(sKey) ?? 0;
        if (curReady > now) {
          cooldownMap.set(sKey, Math.max(now, curReady - 600));
        }
      }
    }
  } else {
    primedElementMap.set(target.id, {
      family: fam,
      element: elem,
      until: now + ELEMENT_PRIME_MS,
      by: attacker ? attacker.id : "",
    });
    return baseAmount;
  }

  primedElementMap.delete(target.id);
  reactionCooldownMap.set(target.id, now + REACTION_COOLDOWN_MS);
  spawnCircleParticles(target.dimension, target.location, 1.35, 8, particleId, 1.0);
  playSoundSafe(target.dimension, soundId, target.location, 0.7, pitch);
  if (attacker && attacker.isValid() && attacker.typeId === "minecraft:player") {
    setHeldActionBar(attacker, label, 1100, 2);
  }
  return Math.max(1, Math.min(18, finalAmount));
}

/**
 * 自分自身の画面揺れと鈍足（技の反動・硬直）を適用します
 */
function applySelfCastFeedback(player, cfg, isReleasePhase) {
  // カメラ揺れ（ウルトは待機開始時と発射時の両方で軽く揺らして迫力アップ）
  if (cfg.selfShakeIntensity > 0 && cfg.selfShakeDurationSec > 0) {
    const intensity = isReleasePhase
      ? cfg.selfShakeIntensity
      : Math.max(0.12, cfg.selfShakeIntensity * 0.45);
    const dur = isReleasePhase
      ? cfg.selfShakeDurationSec
      : Math.max(0.2, Math.min(0.45, cfg.selfShakeDurationSec));
    try {
      player
        .runCommandAsync(
          "camerashake add @s " + intensity.toFixed(2) + " " + dur.toFixed(2) + " positional"
        )
        .catch(() => {});
    } catch {
      // camerashake未許可環境でも処理を止めない
    }
  }

  // 自分への鈍足効果（技の溜め・反動を体感しやすくする）
  if (!isReleasePhase && cfg.selfSlowDurationSec > 0) {
    try {
      player.addEffect("slowness", Math.max(1, Math.round(cfg.selfSlowDurationSec * 20)), {
        amplifier: Math.max(0, cfg.selfSlowAmplifier),
        showParticles: false,
      });
    } catch {
      // エフェクト失敗時は無視
    }
  }
}

/**
 * 優先度付きでアクションバー通知を保持します（キル通知や奥義警告を低い通知で上書きしない）
 */
function setHeldActionBar(player, text, durationMs, priority = 1) {
  if (!player || !player.isValid()) return;
  const now = Date.now();
  const cur = actionBarHoldMap.get(player.id);
  if (cur && now < cur.until && (cur.priority ?? 1) > priority) {
    return;
  }
  actionBarHoldMap.set(player.id, { text, until: now + durationMs, priority });
  try {
    player.onScreenDisplay.setActionBar(text);
  } catch {
    // 無視
  }
}

/**
 * 連続命中（コンボ）を記録し、音程が上がるヒット確認音＆火花パーティクルで爽快感を演出します
 * ※プレイヤー以外のエンティティ（モブ・防具立て等）ではコンボやコインは発生しません
 */
function registerComboHit(attacker, target, isCrit = false, allowCoins = true) {
  if (!attacker || attacker.typeId !== "minecraft:player" || !attacker.isValid()) return 0;
  if (!target || target.typeId !== "minecraft:player" || !target.isValid() || target.id === attacker.id) return 0;

  const now = Date.now();
  const prev = comboMap.get(attacker.id);
  const count = prev && now - prev.lastAt <= COMBO_WINDOW_MS ? prev.count + 1 : 1;
  comboMap.set(attacker.id, { count, lastAt: now });

  // ヒット確認音（コンボが増えるほど音が少しずつ高くなり気持ちいい！）
  const pitch = Math.min(2.0, 1.0 + Math.min(count - 1, 9) * 0.1);
  try {
    attacker.playSound("random.orb", { volume: isCrit ? 0.55 : 0.35, pitch });
  } catch {
    playSoundSafe(attacker.dimension, "random.orb", attacker.location, 0.35, pitch);
  }

  // 2コンボ以上または会心時に火花パーティクルを表示
  if (count >= 2 || isCrit) {
    spawnParticleBudgeted(target.dimension, "minecraft:critical_hit_emitter", {
      x: target.location.x,
      y: target.location.y + 1.1,
      z: target.location.z,
    });
  }

  // 5コンボごとに短い加速ボーナス（＋左クリック以外のみコイン）＋奥義CT短縮パッシブ！
  if (count >= 5 && count % 5 === 0) {
    const rushBonus = getEquippedPassiveLevel(attacker, "combo_edge") * 0.4;
    applyEffectSafe(attacker, "speed", 1.2 + rushBonus, 0);
    if (allowCoins) {
      grantCoins(attacker, 20, count + "コンボボーナス");
    }
    const ucLv = getEquippedPassiveLevel(attacker, "ult_charger");
    if (ucLv > 0) {
      const aRoleTag = activeRoleMap.get(attacker.id);
      if (aRoleTag && ROLE_CONFIG[aRoleTag]) {
        const uKey = attacker.id + ":" + ROLE_CONFIG[aRoleTag].ultId;
        const uReady = cooldownMap.get(uKey) ?? 0;
        const reduceMs = (ucLv === 1 ? 1.5 : ucLv === 2 ? 2.5 : ucLv === 3 ? 3.5 : 4.5) * 1000;
        if (uReady > Date.now()) {
          cooldownMap.set(uKey, Math.max(Date.now(), uReady - reduceMs));
        }
      }
    }
    setHeldActionBar(
      attacker,
      allowCoins
        ? "§e§l⚡ " + count + " HIT RUSH! §a加速＋コインGET"
        : "§e§l⚡ " + count + " HIT RUSH! §a加速ボーナス",
      1400,
      2
    );
  } else if (isCrit) {
    setHeldActionBar(
      attacker,
      "§e§lCRIT! §6" + (count >= 2 ? count + " HIT" : "会心の一撃！"),
      1100,
      2
    );
  } else if (count >= 2) {
    setHeldActionBar(attacker, "§6§l" + count + " HIT! §eコンボ継続中", 1000, 2);
  }
  return count;
}

/**
 * 奥義の構え開始を周囲のプレイヤーへ音と警告バーで知らせ、駆け引きを盛り上げます
 */
function broadcastUltAlert(caster, cfg) {
  if (!caster || !caster.isValid()) return;
  const cLoc = caster.location;
  for (const other of world.getAllPlayers()) {
    if (!other.isValid() || other.id === caster.id) continue;
    if (other.dimension.id !== caster.dimension.id) continue;
    const dx = other.location.x - cLoc.x;
    const dy = other.location.y - cLoc.y;
    const dz = other.location.z - cLoc.z;
    if (dx * dx + dy * dy + dz * dz > 18 * 18) continue;
    const isCustomCue =
      cfg.element === "mist" ||
      cfg.element === "mirror" ||
      cfg.element === "sonic" ||
      cfg.element === "comet" ||
      cfg.element === "smoke" ||
      cfg.element === "combustion" ||
      cfg.element === "avatar" ||
      cfg.element === "spirit" ||
      cfg.element === "cosmic" ||
      cfg.element === "ice" ||
      cfg.element === "gravity" ||
      cfg.element === "void" ||
      cfg.element === "poison" ||
      cfg.element === "crystal";
    if (isCustomCue) {
      // 属性ごとに聞き分けられる予兆音＋奥義構えの報告を表示する
      if (cfg.element === "mist") {
        playTargetCue(other, "mob.phantom.flap", 0.95, 0.7);
        playTargetCue(other, "mob.endermen.portal", 0.65, 0.75);
      } else if (cfg.element === "mirror") {
        playTargetCue(other, "block.beacon.power", 0.9, 1.55);
        playTargetCue(other, "random.glass", 0.75, 1.35);
      } else if (cfg.element === "sonic") {
        playTargetCue(other, "note.bass", 0.95, 0.7);
        playTargetCue(other, "note.chime", 0.85, 1.25);
      } else if (cfg.element === "comet") {
        playTargetCue(other, "mob.endermen.portal", 0.9, 0.6);
        playTargetCue(other, "block.beacon.deactivate", 0.85, 0.65);
      } else if (cfg.element === "smoke") {
        playTargetCue(other, "mob.enderdragon.flap", 0.95, 1.15);
        playTargetCue(other, "mob.blaze.breathe", 0.85, 0.95);
      } else if (cfg.element === "combustion") {
        playTargetCue(other, "random.fuse", 1.0, 0.8);
        playTargetCue(other, "mob.blaze.breathe", 0.95, 0.65);
      } else if (cfg.element === "avatar") {
        playTargetCue(other, "block.beacon.power", 1.0, 1.05);
        playTargetCue(other, "ambient.weather.thunder", 0.75, 1.35);
      } else if (cfg.element === "spirit") {
        playTargetCue(other, "block.beacon.power", 0.95, 1.35);
        playTargetCue(other, "note.chime", 0.9, 1.2);
      } else if (cfg.element === "cosmic") {
        playTargetCue(other, "block.beacon.activate", 1.0, 0.85);
        playTargetCue(other, "ambient.weather.thunder", 0.85, 0.95);
      } else if (cfg.element === "ice") {
        playTargetCue(other, "random.glass", 0.95, 1.45);
        playTargetCue(other, "mob.elderguardian.curse", 0.6, 1.5);
      } else if (cfg.element === "gravity") {
        playTargetCue(other, "mob.wither.spawn", 0.75, 0.55);
        playTargetCue(other, "block.beacon.deactivate", 0.85, 0.65);
      } else if (cfg.element === "void") {
        playTargetCue(other, "mob.endermen.portal", 0.95, 0.55);
        playTargetCue(other, "mob.wither.spawn", 0.65, 0.85);
      } else if (cfg.element === "poison") {
        playTargetCue(other, "random.fizz", 0.9, 0.7);
        playTargetCue(other, "mob.evocation_illager.cast_spell", 0.75, 0.8);
      } else if (cfg.element === "crystal") {
        playTargetCue(other, "note.chime", 0.95, 1.55);
        playTargetCue(other, "random.glass", 0.8, 1.45);
      }
    } else {
      try {
        other.playSound("note.pling", { volume: 0.55, pitch: 0.65 });
      } catch {
        // 無視
      }
    }
    setHeldActionBar(
      other,
      "§6§l⚠ §f" + caster.name + " §eが【" + cfg.displayName + "】を構えた！",
      1500,
      3
    );
  }
}

/**
 * 奥義発動の瞬間に足元へ8方向の軽量リングパーティクルを放ちます
 */
let particleBudgetTick = -1;
let particleBudgetUsed = 0;
const MAX_PARTICLES_PER_TICK = 18;
// 残留性が極端に長いドラゴンブレス系パーティクルのみ軽量粒へ強制変換（白い粒・エンドロッド・雪・不死のトーテム等は保持）
const LINGERING_PARTICLE_FALLBACK = {
  "minecraft:dragon_breath_trail": "minecraft:crit_particle",
  "minecraft:dragon_breath_fire": "minecraft:basic_flame_particle",
  "minecraft:dragon_breath_lingering": "minecraft:crit_particle",
  "minecraft:happy_villager": "minecraft:villager_happy",
};

function sanitizeParticleId(particleId) {
  if (!particleId) return "minecraft:crit_particle";
  return LINGERING_PARTICLE_FALLBACK[particleId] || particleId;
}

// 一部のバニラパーティクルが要求するMolang変数（未指定だとコンテンツログにエラーが出る）をキャッシュして渡す
const particleMolangCache = new Map();
function getParticleMolangVars(pid) {
  if (particleMolangCache.has(pid)) return particleMolangCache.get(pid);
  let vars = null;
  try {
    if (typeof MolangVariableMap === "function") {
      if (pid === "minecraft:note_particle") {
        vars = new MolangVariableMap();
        vars.setColorRGB("variable.note_color", { red: 0.25, green: 0.92, blue: 0.85 });
      } else if (pid === "minecraft:water_splash_particle") {
        vars = new MolangVariableMap();
        vars.setVector3("variable.direction", { x: 0, y: 0.65, z: 0 });
      } else if (pid === "minecraft:redstone_wire_dust_particle") {
        vars = new MolangVariableMap();
        vars.setColorRGB("variable.color", { red: 0.92, green: 0.14, blue: 0.24 });
      } else if (pid === "minecraft:falling_dust_sand_particle") {
        vars = new MolangVariableMap();
        vars.setColorRGB("variable.color", { red: 0.86, green: 0.78, blue: 0.54 });
      }
    }
  } catch {
    vars = null;
  }
  particleMolangCache.set(pid, vars);
  return vars;
}

function spawnParticleBudgeted(dim, particleId, loc) {
  const curTick = typeof system.currentTick === "number" ? system.currentTick : -1;
  if (curTick !== particleBudgetTick) {
    particleBudgetTick = curTick;
    particleBudgetUsed = 0;
  }
  if (particleBudgetUsed >= MAX_PARTICLES_PER_TICK) return false;
  const pid = sanitizeParticleId(particleId);
  const molang = getParticleMolangVars(pid);
  try {
    if (molang) {
      dim.spawnParticle(pid, loc, molang);
    } else {
      dim.spawnParticle(pid, loc);
    }
    particleBudgetUsed++;
    return true;
  } catch {
    return false;
  }
}

function spawnUltReleaseRing(dim, origin, particleId) {
  const pid = sanitizeParticleId(particleId || "minecraft:critical_hit_emitter");
  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2;
    spawnParticleBudgeted(dim, pid, {
      x: origin.x + Math.cos(ang) * 2.1,
      y: origin.y + 0.65,
      z: origin.z + Math.sin(ang) * 2.1,
    });
  }
}

/**
 * 範囲や帰還地点を敵・味方双方へ直感的に見せる軽量円周パーティクル（負荷軽減上限付き）
 */
function spawnCircleParticles(dim, center, radius, count, particleId, yOffset = 0.35) {
  const pid = sanitizeParticleId(particleId || "minecraft:crit_particle");
  const n = Math.min(8, Math.max(4, Math.round(count * 0.55)));
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2;
    if (
      !spawnParticleBudgeted(dim, pid, {
        x: center.x + Math.cos(ang) * radius,
        y: center.y + yOffset,
        z: center.z + Math.sin(ang) * radius,
      })
    ) {
      break;
    }
  }
}

/**
 * 2点間を結ぶ軽量ラインパーティクル（負荷軽減上限付き）
 */
function spawnLineParticles(dim, from, to, steps, particleId) {
  const pid = sanitizeParticleId(particleId || "minecraft:crit_particle");
  const s = Math.min(4, Math.max(2, Math.round(steps * 0.6)));
  for (let i = 0; i <= s; i++) {
    const t = i / s;
    if (
      !spawnParticleBudgeted(dim, pid, {
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t + 0.9,
        z: from.z + (to.z - from.z) * t,
      })
    ) {
      break;
    }
  }
}

/**
 * 照準を遮らない控えめなサブタイトル＋アクションバーで術者へ即通知
 */
function notifyPlayerStatus(player, subtitle, actionBarText, durationMs = 1500, priority = 3) {
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (actionBarText) {
    setHeldActionBar(player, actionBarText, durationMs, priority);
  }
  if (subtitle) {
    try {
      player.onScreenDisplay.setTitle("§r", {
        subtitle,
        fadeInDuration: 1,
        stayDuration: 20,
        fadeOutDuration: 6,
      });
    } catch {
      // 無視
    }
  }
}

/**
 * 相手プレイヤーの耳元へ技固有の効果音を直接鳴らし、文字なしで即座に気づかせる
 */
function playTargetCue(target, soundId, volume = 0.9, pitch = 1.0) {
  if (!target || target.typeId !== "minecraft:player" || !target.isValid()) return;
  try {
    target.playSound(soundId, { volume, pitch });
  } catch {
    // 無視
  }
}

/**
 * 遠距離弾が壁や地面へ着弾したかを安全に判定します
 */
function isSolidBlockAt(dim, loc) {
  try {
    const b = dim.getBlock({ x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) });
    if (!b) return false;
    return !b.isAir && !b.isLiquid;
  } catch {
    return false;
  }
}

/**
 * 飛行の移動判定用：草・花・雪層・カーペットなど通り抜け可能な非固体ブロックを壁扱いしない
 */
function isSolidBlockForFlight(dim, loc) {
  try {
    const b = dim.getBlock({ x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) });
    if (!b || b.isAir || b.isLiquid) return false;
    if (typeof b.isSolid === "boolean" && !b.isSolid) return false;
    const id = b.typeId || "";
    if (
      /short_grass|tall_grass|tallgrass|double_plant|fern|flower|dandelion|poppy|tulip|orchid|allium|bluets|cornflower|lily|rose|sunflower|lilac|peony|snow_layer|carpet|vine|torch|sapling|rail|pressure_plate|button|sign|banner|deadbush|sugar_cane|reeds|wheat|carrot|potato|beetroot|web|moss_carpet|petals|seagrass|kelp/.test(id)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * プレイヤーを視点方向へ確実に飛行移動させる（checkForBlocksによる引っかかり防止＋多段フォールバック）
 */
function movePlayerFlightStep(player, target) {
  if (!player || !player.isValid() || !target) return false;
  try {
    player.teleport(target, { checkForBlocks: false, keepVelocity: false });
    return true;
  } catch {}
  try {
    if (typeof player.tryTeleport === "function") {
      if (player.tryTeleport(target, { checkForBlocks: false, keepVelocity: false })) {
        return true;
      }
    }
  } catch {}
  try {
    player.teleport(target);
    return true;
  } catch {}
  try {
    player
      .runCommandAsync(
        "tp @s " + target.x.toFixed(2) + " " + target.y.toFixed(2) + " " + target.z.toFixed(2)
      )
      .catch(() => {});
    return true;
  } catch {}
  return false;
}

/**
 * 役職タグの残りクールタイムをわかりやすい文字列に整形します
 */
function formatCooldownLabel(playerId, itemId, label) {
  const readyAt = cooldownMap.get(playerId + ":" + itemId) ?? 0;
  const remainMs = readyAt - Date.now();
  if (remainMs <= 0) {
    return "§a" + label + ":OK";
  }
  return "§c" + label + ":" + (remainMs / 1000).toFixed(1) + "s";
}

// 切断時にプレイヤーごとのキャッシュを掃除してホストのメモリ増加を防ぐ
if (world.afterEvents.playerLeave) {
  world.afterEvents.playerLeave.subscribe((ev) => {
    const pid = ev && ev.playerId;
    if (!pid) return;
    botStateMap.delete(pid);
    system.runTimeout(() => reconcileBotPopulation(2), 10);
    activeRoleMap.delete(pid);
    sneakHoldStepsMap.delete(pid);
    prevSneakingMap.delete(pid);
    parryWindowUntilMap.delete(pid);
    parryCooldownMap.delete(pid);
    parryImmuneUntilMap.delete(pid);
    primedElementMap.delete(pid);
    reactionCooldownMap.delete(pid);
    comboMap.delete(pid);
    lastAttackerMap.delete(pid);
    pendingKillerHpNoticeMap.delete(pid);
    actionBarHoldMap.delete(pid);
    castingPlayers.delete(pid);
    swingingPlayers.delete(pid);
    cameraOverridePlayers.delete(pid);
    lastDealtDamageAtMap.delete(pid);
    customPrefixCache.delete(pid);
    playerLangCache.delete(pid);
    pendingClearRoleOnSpawn.delete(pid);
    pendingResetOnSpawn.delete(pid);
    stageWallTeleportCooldownMap.delete(pid);
    system.runTimeout(() => updateStageWallState(), 5);
    pendingPvpRespawnOnSpawn.delete(pid);
    pendingOneVOneRespawnOnSpawn.delete(pid);
    oneVOneStandCooldownMap.delete(pid);
    kitStandCooldownMap.delete(pid);
    for (const k of Array.from(npcMenuCooldownMap.keys())) {
      if (k.startsWith(pid + ":")) npcMenuCooldownMap.delete(k);
    }
    oneVOneQueueAnnounceAtMap.delete(pid);
    twoVTwoStandCooldownMap.delete(pid);
    twoVTwoQueueAnnounceAtMap.delete(pid);
    awakeningXpMap.delete(pid);
    awakeningLevelMap.delete(pid);
    raidBossDamageMap.delete(pid);
    lastKillerByVictimMap.delete(pid);
    handleOneVOnePlayerFinished(pid, null, "leave");
    handleTwoVTwoPlayerFinished(pid, null, "leave");
    pendingTwoVTwoSpectateOnSpawn.delete(pid);
    twoVTwoSpectatorRestoreModeMap.delete(pid);
    mistHistoryMap.delete(pid);
    lobbyReturnMap.delete(pid);
    lobbyReturnKillIds.delete(pid);
    noFallUntilMap.delete(pid);
    noFallImpactShieldUntilMap.delete(pid);
    noFallAirborneSet.delete(pid);
    wasPvpLobbySet.delete(pid);
    warpBoxCooldownMap.delete(pid);
    pressurePlateLaunchCooldownMap.delete(pid);
    armorStandWarpCooldownMap.delete(pid);
    playerDeathEpochMap.delete(pid);
  });
}

function recordMistHistory(player, nowMs) {
  if (!player || !player.isValid()) return;
  let hpVal = null;
  try {
    const hp = player.getComponent("minecraft:health");
    if (hp && typeof hp.currentValue === "number" && hp.currentValue > 0) {
      hpVal = hp.currentValue;
    }
  } catch {
    return;
  }
  if (hpVal === null) return;
  let rot = null;
  try {
    const r = player.getRotation ? player.getRotation() : null;
    if (r && Number.isFinite(r.x) && Number.isFinite(r.y)) {
      rot = { x: r.x, y: r.y };
    }
  } catch {}
  let facingLoc = null;
  if (!rot) {
    try {
      const f = player.getViewDirection ? player.getViewDirection() : null;
      if (f && Number.isFinite(f.x) && Number.isFinite(f.z)) {
        facingLoc = {
          x: player.location.x + f.x * 10,
          y: player.location.y + 1.62 + (f.y || 0) * 10,
          z: player.location.z + f.z * 10,
        };
      }
    } catch {}
  }
  const snap = {
    at: nowMs,
    dimId: player.dimension ? player.dimension.id : "minecraft:overworld",
    loc: { x: player.location.x, y: player.location.y, z: player.location.z },
    rot,
    facingLoc,
    hp: hpVal,
  };
  let list = mistHistoryMap.get(player.id);
  if (!list) {
    list = [];
    mistHistoryMap.set(player.id, list);
  }
  list.push(snap);
  const cutoff = nowMs - MIST_HISTORY_MAX_MS;
  while (list.length > 0 && list[0].at < cutoff) {
    list.shift();
  }
}

function getMistRewindSnapshot(player, nowMs) {
  const list = mistHistoryMap.get(player.id);
  if (!list || list.length === 0) return null;
  const targetAt = nowMs - MIST_REWIND_MS;
  let best = list[0];
  let bestDiff = Math.abs(best.at - targetAt);
  for (let i = 1; i < list.length; i++) {
    const diff = Math.abs(list[i].at - targetAt);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = list[i];
    }
  }
  return best;
}

// ============================================================================
// ★ 定期処理：tag監視・装備自動配布・最大HP増加・クールタイムHUD表示
// ============================================================================
// スニーク押下の立ち上がり（1tick間隔）を軽量検出してパリィ回避ウィンドウを開く
system.runInterval(() => {
  const now = Date.now();
  for (const player of world.getAllPlayers()) {
    if (!player || !player.isValid()) continue;
    const pid = player.id;
    let sneaking = false;
    try {
      sneaking = !!player.isSneaking;
    } catch {
      continue;
    }
    const wasSneaking = prevSneakingMap.get(pid) ?? false;
    prevSneakingMap.set(pid, sneaking);
    if (sneaking && !wasSneaking) {
      let inLobby = false;
      try {
        inLobby = player.hasTag("lobby");
      } catch {
        inLobby = false;
      }
      if (inLobby || isPlayerFrozenInOneVOneCountdown(pid) || isPlayerFrozenInTwoVTwoCountdown(pid)) continue;
      const cdUntil = parryCooldownMap.get(pid) ?? 0;
      if (now >= cdUntil) {
        parryWindowUntilMap.set(pid, now + PARRY_WINDOW_MS);
        parryCooldownMap.set(pid, now + PARRY_COOLDOWN_MS);
        playSoundSafe(player.dimension, "item.shield.block", player.location, 0.25, 1.7);
        spawnParticleBudgeted(player.dimension, "minecraft:crit_particle", {
          x: player.location.x,
          y: player.location.y + 1.0,
          z: player.location.z,
        });
        setHeldActionBar(player, "§b§l✦ パリィ構え", 200, 1);
      }
    }
  }
}, 1);

system.runInterval(() => {
  // 陽炎スキルの設置型炎機雷（7秒持続・警告リング・短時間起爆カウント・誘爆連鎖）
  if (activeEmberMines.length > 0) {
    const nowMine = Date.now();
    for (let i = activeEmberMines.length - 1; i >= 0; i--) {
      const m = activeEmberMines[i];
      if (nowMine >= m.expiresAt) {
        activeEmberMines.splice(i, 1);
        continue;
      }
      const isFused = m.fuseUntil && m.fuseUntil > 0;
      m.pulseTick = (m.pulseTick || 0) + 1;
      try {
        // 敵からも機雷の位置＆危険範囲が分かる軽量炎リング（1秒ごとに間引き）
        if (m.pulseTick % 4 === 0) {
          spawnCircleParticles(
            m.dim,
            m.loc,
            isFused ? 2.4 : 1.7,
            isFused ? 6 : 4,
            isFused ? "minecraft:crit_particle" : "minecraft:basic_flame_particle",
            0.12
          );
        }
      } catch {}
      try {
        if (!isFused) {
          if (m.pulseTick % 2 !== 0) continue;
          const near = m.dim.getEntities({ location: m.loc, maxDistance: 2.1, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let spottedTarget = null;
          for (const t of near) {
            if (!isValidCombatTarget(t, m.ownerId)) continue;
            spottedTarget = t;
            break;
          }
          if (spottedTarget) {
            // 0.25秒の短い起爆カウントで2連警報音を鳴らし、文字なしで反応を即知らせる
            m.fuseUntil = nowMine + 250;
            playSoundSafe(m.dim, "note.pling", m.loc, 1.0, 1.85);
            playTargetCue(spottedTarget, "note.pling", 1.0, 1.85);
            system.runTimeout(() => {
              if (spottedTarget.isValid()) {
                playTargetCue(spottedTarget, "note.pling", 1.0, 2.2);
              }
            }, 2);
          }
        } else if (nowMine >= m.fuseUntil) {
          playSoundSafe(m.dim, "random.explode", m.loc, 0.95, 1.15);
          spawnCircleParticles(m.dim, m.loc, 2.8, 10, "minecraft:basic_flame_particle", 0.35);
          spawnCircleParticles(m.dim, m.loc, 2.0, 8, "minecraft:critical_hit_emitter", 0.7);
          const blast = m.dim.getEntities({ location: m.loc, maxDistance: 3.3, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let hitCount = 0;
          for (const t of blast) {
            if (!isValidCombatTarget(t, m.ownerId)) continue;
            hitCount++;
            applyDamageSafe(t, m.damage, m.owner);
            applyBurnSafe(t, 3);
            applyImpulseSafe(t, t.location.x - m.loc.x, t.location.z - m.loc.z, m.kbH, m.kbV);
            playTargetCue(t, "random.explode", 0.9, 1.2);
            playTargetCue(t, "fire.ignite", 0.85, 1.1);
          }
          // 近くにある他の機雷も誘爆させて気持ちいい連鎖爆発に！
          for (let j = 0; j < activeEmberMines.length; j++) {
            if (j === i) continue;
            const other = activeEmberMines[j];
            if (other.ownerId !== m.ownerId || other.fuseUntil) continue;
            const dx = other.loc.x - m.loc.x;
            const dz = other.loc.z - m.loc.z;
            if (dx * dx + dz * dz <= 3.1 * 3.1) {
              other.fuseUntil = nowMine + 180;
              playSoundSafe(other.dim, "note.pling", other.loc, 0.9, 2.0);
            }
          }
          if (hitCount > 0 && m.owner && m.owner.isValid()) {
            try { m.owner.playSound("random.orb", { volume: 0.75, pitch: 1.4 }); } catch {}
            setHeldActionBar(m.owner, "§6§l★ 機雷起爆！ §e" + hitCount + "体 HIT！", 1400, 2);
          }
          activeEmberMines.splice(i, 1);
        }
      } catch {
        activeEmberMines.splice(i, 1);
      }
    }
  }
  const allPlayers = world.getAllPlayers();
  const isSlowSyncStep = globalAuraStep % 8 === 0; // 2.0秒ごと（インベントリ・称号・HPブースト維持・解放判定）
  const isAuraStep = globalAuraStep % 4 === 0; // 1.0秒ごと（自身パーティクル）
  const isHudStep = globalAuraStep % 2 === 0; // 0.5秒ごと（通常時アクションバー更新）
  const nowMsTick = Date.now();
  if (isSlowSyncStep) {
    updateAllKillRankingEntities();
    syncArmorStandFloatingLabels(allPlayers);
  }

  for (const player of allPlayers) {
    if (!player.isValid() || !isEntityAlive(player) || pendingResetOnSpawn.has(player.id)) continue;

    // 1回のgetTags()で役職・解放・称号・オーラ判定をまとめて高速化
    const tagSet = getPlayerTagSet(player);
    let cachedKills = null;
    const getKillsOnce = () => {
      if (cachedKills === null) cachedKills = getScore(player, "ec_kills");
      return cachedKills;
    };

    // キル数達成の自動スキル解放（2秒ごと・既に全解放済みならタグ確認のみで超軽量）
    if (isSlowSyncStep) {
      syncKillUnlocks(player, true, tagSet, null);
      // 頭上・タブリストの称号（名前の左側）を差分がある場合だけ軽量同期（2秒ごと）
      applyPlayerNameTag(player, getKillsOnce(), tagSet);
      // 全員に捨てられない書物（gacha_scroll）を未所持なら自動配布＆ロック維持
      ensurePlayerItem(player, GACHA_SCROLL_ID);
      // 全員に弱体化レベル255（無限）と満腹（無限）を維持
      ensureInfiniteWeakness(player);
      ensureInfiniteSaturation(player);
    }
    // 自身につくパーティクル（ロビー中も表示 / OFF設定時は出さない / 1.0秒ごと1粒）
    if (isAuraStep) {
      const auraInfo = getSelectedAuraEffectInfo(player, getKillsOnce(), tagSet);
      if (auraInfo && auraInfo.preset && auraInfo.preset.particle) {
        spawnParticleBudgeted(player.dimension, auraInfo.preset.particle, {
          x: player.location.x + (Math.random() - 0.5) * 0.7,
          y: player.location.y + 0.25,
          z: player.location.z + (Math.random() - 0.5) * 0.7,
        });
      }
    }

    const prevTag = activeRoleMap.get(player.id) ?? null;
    const roleTag = resolvePlayerRoleTag(player, prevTag, tagSet);
    if (roleTag === "mist") {
      recordMistHistory(player, nowMsTick);
    } else if (mistHistoryMap.has(player.id)) {
      mistHistoryMap.delete(player.id);
    }

    // 0) スニーク長押し回復（スニークしていない時はhealthコンポーネント取得をスキップして軽量化）
    let healActionText = null;
    if (player.isSneaking) {
      try {
        const hp = player.getComponent("minecraft:health");
        if (hp && hp.currentValue > 0) {
          const steps = (sneakHoldStepsMap.get(player.id) ?? 0) + 1;
          sneakHoldStepsMap.set(player.id, steps);
          const ironLv = getEquippedPassiveLevel(player, "iron_heart");
          const delaySteps = Math.max(4, SNEAK_HEAL_DELAY_STEPS - ironLv);
          if (hp.currentValue < hp.effectiveMax) {
            if (steps >= delaySteps) {
              // 0.25秒ごとに +1 HP（= 毎秒ハート2個ペースで回復）
              const nextHp = Math.min(hp.effectiveMax, hp.currentValue + 1);
              hp.setCurrentValue(nextHp);
              const curH = (Math.round(nextHp) / 2).toFixed(1).replace(/\\.0$/, "");
              const maxH = (Math.round(hp.effectiveMax) / 2).toFixed(1).replace(/\\.0$/, "");
              healActionText = "§a❤ スニーク回復中… §f♥ " + curH + "/" + maxH;
              if (steps % 2 === 0) {
                spawnParticleBudgeted(player.dimension, "minecraft:heart_particle", {
                  x: player.location.x,
                  y: player.location.y + 1.4,
                  z: player.location.z,
                });
              }
              if (steps % 4 === 0) {
                playSoundSafe(player.dimension, "random.orb", player.location, 0.35, 1.5);
              }
            } else {
              const remain = ((delaySteps - steps) * 0.25).toFixed(1);
              healActionText = "§a回復まで §f" + remain + "s";
            }
          } else if (steps >= delaySteps) {
            healActionText = "§a❤ 体力満タン";
          }
        } else {
          sneakHoldStepsMap.delete(player.id);
        }
      } catch {
        sneakHoldStepsMap.delete(player.id);
      }
    } else if (sneakHoldStepsMap.has(player.id)) {
      sneakHoldStepsMap.delete(player.id);
    }

    const hasLobby = tagSet.has("lobby");
    const hasPvp = tagSet.has("pvp");

    // 重要通知（キル時の相手残り体力など）が表示中なら上書きしない
    const heldNotice = actionBarHoldMap.get(player.id);
    const hasHeldNotice = heldNotice && nowMsTick < heldNotice.until;
    if (heldNotice && !hasHeldNotice) {
      actionBarHoldMap.delete(player.id);
    }

    // ロビー滞在中は無敵（resistance Lv5）＆専用装備を回収＆スキルアクションバー非表示
    if (hasLobby) {
      if (isSlowSyncStep) {
        stripOtherRoleItems(player, new Set());
      } else if (prevTag !== null) {
        stripOtherRoleItems(player, new Set());
      }
      if (prevTag !== null) {
        activeRoleMap.delete(player.id);
        try {
          player.removeEffect("health_boost");
        } catch {
          // 無視
        }
      }
      try {
        const res = player.getEffect("resistance");
        if (!res || res.amplifier < 4 || res.duration < 60) {
          player.addEffect("resistance", 20 * 10, {
            amplifier: 4,
            showParticles: false,
          });
        }
      } catch {
        // 無視
      }
      if (hasHeldNotice) {
        player.onScreenDisplay.setActionBar(heldNotice.text);
      } else if (isHudStep) {
        const lang = getPlayerLang(player);
        const coins = getScore(player, "ec_coins");
        const kills = getKillsOnce();
        const lobbyRoleTag = resolvePlayerRoleTag(player, null, tagSet);
        const lobbyRole = lobbyRoleTag ? ROLE_CONFIG[lobbyRoleTag] : null;
        const skillText = lobbyRole
          ? localizeElement(lobbyRoleTag, lobbyRole, lang).label
          : tr(lang, "lobbyHudNone");
        const parts = [
          tr(lang, "lobbyHudCoins", { c: coins }),
          tr(lang, "lobbyHudSkill", { s: skillText }),
          tr(lang, "lobbyHudKills", { k: kills }),
        ];
        const eqId = getEquippedPassiveId(player);
        if (eqId && PASSIVE_BY_ID[eqId]) {
          const eqLv = getPassiveLevel(player, eqId);
          const eqLoc = localizePassive(PASSIVE_BY_ID[eqId], lang);
          parts.push("§a" + eqLoc.name + " Lv" + eqLv);
        }
        if (hasPvp) {
          parts.push(tr(lang, "lobbyHudPvpReady"));
        }
        if (tagSet.has("1v1") && allPlayers.length < 10) {
          let qCount = 0;
          for (const qp of allPlayers) {
            if (!qp || !qp.isValid() || playerOneVOneMatchMap.has(qp.id)) continue;
            try {
              if (qp.hasTag("1v1") && qp.hasTag("lobby")) qCount++;
            } catch {}
          }
          parts.push("§d1v1待機 (" + Math.max(1, qCount) + "/2)");
        }
        try {
          player.onScreenDisplay.setActionBar(parts.join(" §8| "));
        } catch {
          // 無視
        }
      }
      continue;
    }

    // ロビー外へ出たらロビー無敵用のresistance(>=4)を解除（落下保護シールド中・1v1準備/勝利演出中を除く）
    if (
      nowMsTick >= (noFallImpactShieldUntilMap.get(player.id) ?? 0) &&
      !isPlayerProtectedInOneVOnePhase(player.id)
    ) {
      try {
        const res = player.getEffect("resistance");
        if (res && res.amplifier >= 4) {
          player.removeEffect("resistance");
        }
      } catch {
        // 無視
      }
    }

    if (!roleTag) {
      // タグが外れたらHPブーストを解除して記録クリア
      if (prevTag !== null) {
        activeRoleMap.delete(player.id);
        stripOtherRoleItems(player, new Set());
        try {
          player.removeEffect("health_boost");
        } catch {
          // 無視
        }
      }
      if (hasHeldNotice) {
        player.onScreenDisplay.setActionBar(heldNotice.text);
      } else if (healActionText) {
        player.onScreenDisplay.setActionBar(healActionText);
      }
      continue;
    }

    const role = ROLE_CONFIG[roleTag];
    const allowed = new Set([role.weaponId, role.skillId, role.ultId]);

    // 1) 役職が新しく付いた / 切り替わった時の初期化（即時実行）
    if (prevTag !== roleTag) {
      activeRoleMap.set(player.id, roleTag);
      syncRoleInventory(player, role, allowed);
      if (role.healthBoostAmplifier >= 0) {
        try {
          player.addEffect("health_boost", 20 * 60 * 10, {
            amplifier: role.healthBoostAmplifier,
            showParticles: false,
          });
          player.addEffect("instant_health", 1, {
            amplifier: 5,
            showParticles: false,
          });
        } catch {
          // 無視
        }
      }
      player.onScreenDisplay.setActionBar(
        "§e§l【" + role.label + "・" + role.nameJa + "】装備配布 ＆ HP+" + role.bonusHpHearts * 2
      );
      continue;
    }

    // 2) 常時（2秒ごと1パス走査に間引き）：欠けている専用装備の補充＆HPブースト維持
    if (isSlowSyncStep) {
      syncRoleInventory(player, role, allowed);
      if (role.healthBoostAmplifier >= 0) {
        const existing = player.getEffect("health_boost");
        if (!existing || existing.duration < 200) {
          try {
            player.addEffect("health_boost", 20 * 60 * 10, {
              amplifier: role.healthBoostAmplifier,
              showParticles: false,
            });
          } catch {
            // 無視
          }
        }
      }
    }

    // 2.5) スキル・奥義のクールタイムが解禁された瞬間に音＋アクションバーで爽快にお知らせ！
    const skillCdKey = player.id + ":" + role.skillId;
    const ultCdKey = player.id + ":" + role.ultId;
    if (cooldownActiveKeys.has(skillCdKey) && nowMsTick >= (cooldownMap.get(skillCdKey) ?? 0)) {
      cooldownActiveKeys.delete(skillCdKey);
      try {
        player.playSound("random.orb", { volume: 0.45, pitch: 1.65 });
      } catch {
        // 無視
      }
      setHeldActionBar(player, "§a✦ スキル【" + role.skillName + "】準備完了！", 1200, 1);
    }
    if (cooldownActiveKeys.has(ultCdKey) && nowMsTick >= (cooldownMap.get(ultCdKey) ?? 0)) {
      cooldownActiveKeys.delete(ultCdKey);
      try {
        player.playSound("note.pling", { volume: 0.55, pitch: 1.35 });
      } catch {
        // 無視
      }
      setHeldActionBar(player, "§6§l★ 奥義【" + role.ultName + "】発動可能！", 1600, 2);
    }

    // 3) 詠唱中・攻撃中でなければアクションバーに通知 / 回復状況 / 称号・コイン・CTを表示！
    if (hasHeldNotice) {
      player.onScreenDisplay.setActionBar(heldNotice.text);
    } else if (!castingPlayers.has(player.id) && !swingingPlayers.has(player.id)) {
      if (healActionText) {
        const pLang = getPlayerLang(player);
        const skillText = formatCooldownLabel(player.id, role.skillId, tr(pLang, "hudSkill"));
        const ultText = formatCooldownLabel(player.id, role.ultId, tr(pLang, "hudUlt"));
        player.onScreenDisplay.setActionBar(
          healActionText + "  §7|  " + skillText + "  §7|  " + ultText
        );
      } else if (isHudStep) {
        const pLang = getPlayerLang(player);
        const pCoins = getScore(player, "ec_coins");
        const pPref = getPrefixModeInfo(player, getKillsOnce(), tagSet);
        const roleLoc = localizeElement(roleTag, role, pLang);
        const skillText = formatCooldownLabel(player.id, role.skillId, tr(pLang, "hudSkill"));
        const ultText = formatCooldownLabel(player.id, role.ultId, tr(pLang, "hudUlt"));
        const duelMatch = getOneVOneMatchForPlayer(player.id);
        let hudPrefix = (pPref.text ? pPref.text + " " : "") + "§e$" + pCoins + " §f[" + roleLoc.label + "]";
        if (duelMatch && duelMatch.state === "active") {
          const sec = Math.max(0, Math.floor((Date.now() - (duelMatch.fightStartedAt || duelMatch.createdAt)) / 1000));
          const mm = Math.floor(sec / 60);
          const ss = String(sec % 60).padStart(2, "0");
          let oppInfo = "";
          for (const oid of duelMatch.playerIds) {
            if (oid === player.id) continue;
            const opp = findOnlinePlayerById(oid);
            if (opp) {
              try {
                const ohp = opp.getComponent("minecraft:health");
                if (ohp && typeof ohp.currentValue === "number" && typeof ohp.effectiveMax === "number") {
                  oppInfo = " §7| §c相手 " + formatHpSummary(ohp.currentValue, ohp.effectiveMax).hearts;
                }
              } catch {}
            }
          }
          hudPrefix = "§d1v1 §f" + mm + ":" + ss + oppInfo;
        }
        player.onScreenDisplay.setActionBar(
          hudPrefix + "  |  " + skillText + "  §7|  " + ultText
        );
      }
    }
  }
  // 30秒ごとにプレイヤーが居るディメンションの取り残し3D技エンティティのみ自動掃除
  if (globalAuraStep % 120 === 0) {
    cleanupAllDimensionsOrphanVfx(allPlayers);
  }
  globalAuraStep++;
}, 5); // 0.25秒ごとに更新（重い処理は段階的に間引きしてホスト負荷を大幅軽減）

// リスポーン時にもHP増加＆回復を掛け直し、万が一残ったジャンプ禁止や攻撃中フラグも解除する
world.afterEvents.playerSpawn.subscribe((ev) => {
  const player = ev.player;
  if (!player || !player.isValid()) return;
  const pid = player.id;
  // tick 0 では JS 側フラグのみ掃除し、teleport / camera / inputPermissions 等の同期衝突を避ける
  swingingPlayers.delete(pid);
  castingPlayers.delete(pid);
  sneakHoldStepsMap.delete(pid);
  comboMap.delete(pid);
  lastAttackerMap.delete(pid);

  // ワールド参加・再ログイン時は死亡時と同じリセット処理をして初期場所（0 70 0）へワープ
  if (ev.initialSpawn === true) {
    if (isBotPlayer(player)) {
      system.runTimeout(() => {
        if (!player || !player.isValid()) return;
        respawnBotIntoPvp(player);
      }, 6);
      return;
    }
    system.runTimeout(() => updateStageWallState(), 5);
    system.runTimeout(() => reconcileBotPopulation(1), 15);
    pendingResetOnSpawn.delete(pid);
    pendingPvpRespawnOnSpawn.delete(pid);
    pendingOneVOneRespawnOnSpawn.delete(pid);
    pendingClearRoleOnSpawn.delete(pid);
    system.runTimeout(() => {
      if (!player || !player.isValid()) return;
      cleanupOrphanVfxEntities(player.dimension);
      syncKillUnlocks(player, true);
      applyPlayerNameTag(player, getScore(player, "ec_kills"));
      ensurePlayerItem(player, GACHA_SCROLL_ID);
      ensureInfiniteWeakness(player);
      ensureInfiniteSaturation(player);
      lockPlayerMovementAndJump(player, false);
      if (cameraOverridePlayers.has(pid)) {
        setThirdPersonCamera(player, false, true);
      }
      performLobbyReset(player, true);
    }, RESPAWN_SETTLE_TICKS);
    system.runTimeout(() => {
      if (!player || !player.isValid()) return;
      if (!isNearLocation(player, LOBBY_SPAWN_LOC, 4.0)) {
        teleportToLobbySpawn(player);
      }
    }, RESPAWN_SETTLE_TICKS + 12);
    system.runTimeout(() => {
      if (!player || !player.isValid()) return;
      const lang = getPlayerLang(player);
      try {
        player.playSound("random.orb", { volume: 0.75, pitch: 1.15 });
      } catch {
        // 無視
      }
      if (lang === "en") {
        try {
          player.onScreenDisplay.setTitle("§b§lELEMENTAL CRAFT", {
            subtitle: "§fCheck chat for basic controls!",
            fadeInDuration: 6,
            stayDuration: 55,
            fadeOutDuration: 15,
          });
        } catch {}
        player.sendMessage(
          "§b§l━━━ Welcome to Elemental Craft ━━━\\n" +
            "§e▸ Right-Click Attack: §fRight-click with your weapon for a custom swing attack §7(Left-click works too)\\n" +
            "§b▸ Skills & Ults: §fRight-click each ability scroll to unleash §bSkills §fand powerful §6Ultimates\\n" +
            "§a▸ Sneak to Heal: §fHold Sneak (crouch) to recover HP §7(interrupted by dealing/taking hits)\\n" +
            "§d▸ Menu: §fRight-click the Gacha Scroll for abilities, settings & PvP/1v1 tips\\n" +
            "§b§l━━━━━━━━━━━━━━━━━━━━━━━━"
        );
      } else if (lang === "zh") {
        try {
          player.onScreenDisplay.setTitle("§b§lELEMENTAL CRAFT", {
            subtitle: "§f请查看聊天栏的基本操作指南",
            fadeInDuration: 6,
            stayDuration: 55,
            fadeOutDuration: 15,
          });
        } catch {}
        player.sendMessage(
          "§b§l━━━ 欢迎来到 Elemental Craft ━━━\\n" +
            "§e▸ 右键攻击：§f手持专属武器右键可发动固有挥击 §7（左键普攻也可用）\\n" +
            "§b▸ 技能与奥义：§f右键使用各属性卷轴即可发动§b技能§f与强力§6奥义（大招）\\n" +
            "§a▸ 潜行回血：§f长按潜行即可恢复生命值 §7（攻击或受击会中断）\\n" +
            "§d▸ 菜单：§f右键元素扭蛋卷轴可打开抽卡与管理菜单\\n" +
            "§b§l━━━━━━━━━━━━━━━━━━━━━━━━"
        );
      } else if (lang === "ko") {
        try {
          player.onScreenDisplay.setTitle("§b§lELEMENTAL CRAFT", {
            subtitle: "§f채팅에서 기본 조작법을 확인하세요!",
            fadeInDuration: 6,
            stayDuration: 55,
            fadeOutDuration: 15,
          });
        } catch {}
        player.sendMessage(
          "§b§l━━━ Elemental Craft에 오신 것을 환영합니다 ━━━\\n" +
            "§e▸ 우클릭 공격: §f전용 무기로 우클릭하면 고유 모션 공격 §7(좌클릭 일반 공격도 가능)\\n" +
            "§b▸ 스킬 & 궁극기: §f각 주문서를 우클릭하여 §b스킬§f과 강력한 §6궁극기(울트)§f 발동\\n" +
            "§a▸ 웅크리기 회복: §f웅크리기를 길게 누르면 체력 회복 §7(공격/피격 시 중단)\\n" +
            "§d▸ 메뉴: §f원소 가챠 주문서를 우클릭해 뽑기 및 관리 메뉴 열기\\n" +
            "§b§l━━━━━━━━━━━━━━━━━━━━━━━━"
        );
      } else if (lang === "es") {
        try {
          player.onScreenDisplay.setTitle("§b§lELEMENTAL CRAFT", {
            subtitle: "§fMira el chat para ver los controles!",
            fadeInDuration: 6,
            stayDuration: 55,
            fadeOutDuration: 15,
          });
        } catch {}
        player.sendMessage(
          "§b§l━━━ Bienvenido a Elemental Craft ━━━\\n" +
            "§e▸ Ataque con clic derecho: §fUsa clic derecho con tu arma para atacar §7(clic izquierdo también funciona)\\n" +
            "§b▸ Habilidades y Definitivas: §fUsa clic derecho en los pergaminos para §bhabilidades §fy §6definitivas (ults)\\n" +
            "§a▸ Agacharse para curar: §fMantén agachado para recuperar vida §7(se interrumpe al atacar o recibir golpes)\\n" +
            "§d▸ Menú: §fUsa clic derecho en el Pergamino Gacha para abrir el menú\\n" +
            "§b§l━━━━━━━━━━━━━━━━━━━━━━━━"
        );
      } else {
        try {
          player.onScreenDisplay.setTitle("§b§lELEMENTAL CRAFT", {
            subtitle: "§fチャットで基本操作を確認しよう！",
            fadeInDuration: 6,
            stayDuration: 55,
            fadeOutDuration: 15,
          });
        } catch {}
        player.sendMessage(
          "§b§l━━━ Elemental Craft へようこそ！ ━━━\\n" +
            "§e▸ 右クリックで攻撃：§f専用武器を右クリックすると固有モーションで攻撃！ §7(左クリックの通常攻撃もOK)\\n" +
            "§b▸ スキル＆ウルト：§f各属性の巻物を右クリックすると §bスキル §fや強力な §6ウルト（奥義） §fが使える！\\n" +
            "§a▸ スニークで回復：§fスニークを長押しするとHPが回復！ §7(攻撃する・受けると中断)\\n" +
            "§d▸ メニュー：§f元素ガチャの巻物を右クリックでガチャ・装備管理を開けます\\n" +
            "§b§l━━━━━━━━━━━━━━━━━━━━━━━━"
        );
      }
    }, 35);
    return;
  }

  if (isBotPlayer(player)) {
    system.runTimeout(() => {
      if (!player || !player.isValid()) return;
      respawnBotIntoPvp(player);
    }, 6);
    return;
  }

  // キルされた直後のリスポーン時に、相手の残り体力（回復前）を見逃さないよう再表示！
  const pendingNotice = pendingKillerHpNoticeMap.get(player.id);
  if (pendingNotice) {
    pendingKillerHpNoticeMap.delete(player.id);
    if (Date.now() - pendingNotice.at < 30000) {
      setHeldActionBar(player, pendingNotice.text, 4500, 4);
    }
  }

  // 2v2脱落後のリスポーン時は、試合が継続中ならアリーナ内でスペクテイター観戦へ
  const pendingSpecMatchId = pendingTwoVTwoSpectateOnSpawn.get(pid);
  if (pendingSpecMatchId) {
    pendingTwoVTwoSpectateOnSpawn.delete(pid);
    pendingResetOnSpawn.delete(pid);
    pendingClearRoleOnSpawn.delete(pid);
    pendingPvpRespawnOnSpawn.delete(pid);
    resetPlayerCooldowns(pid);
    system.runTimeout(() => {
      if (!player || !player.isValid() || !isEntityAlive(player)) return;
      const specMatch = twoVTwoMatchesById.get(pendingSpecMatchId);
      if (specMatch && specMatch.state !== "ending" && !specMatch.isSolo) {
        enterTwoVTwoSpectator(player, specMatch, true);
      } else if (!specMatch) {
        resetPlayerToOneVOneRespawn(player, true);
      }
    }, RESPAWN_SETTLE_TICKS);
    return;
  }

  // 1v1死亡後のリスポーン時は、クライアント復帰待ち後に1v1解除＋lobby付与で 0 64 41（視点 0,0）へ復活
  if (pendingOneVOneRespawnOnSpawn.delete(pid)) {
    const needCameraClear = cameraOverridePlayers.has(pid);
    pendingClearRoleOnSpawn.delete(pid);
    pendingPvpRespawnOnSpawn.delete(pid);
    resetPlayerCooldowns(pid);
    try {
      player.onScreenDisplay.setTitle("§c§lDEFEAT…", {
        subtitle: "§71v1で敗北 — 次の決闘でリベンジしよう！",
        fadeInDuration: 3,
        stayDuration: 36,
        fadeOutDuration: 12,
      });
    } catch {}
    system.runTimeout(() => {
      pendingResetOnSpawn.delete(pid);
      if (!player || !player.isValid() || !isEntityAlive(player)) return;
      cleanupOrphanVfxEntities(player.dimension);
      syncKillUnlocks(player, true);
      applyPlayerNameTag(player, getScore(player, "ec_kills"));
      ensurePlayerItem(player, GACHA_SCROLL_ID);
      ensureInfiniteWeakness(player);
      ensureInfiniteSaturation(player);
      lockPlayerMovementAndJump(player, false);
      if (needCameraClear || cameraOverridePlayers.has(pid)) {
        setThirdPersonCamera(player, false, true);
      }
      resetPlayerToOneVOneRespawn(player, true);
    }, RESPAWN_SETTLE_TICKS);
    system.runTimeout(() => {
      if (!player || !player.isValid() || !isEntityAlive(player)) return;
      if (!isNearLocation(player, ONE_V_ONE_RESPAWN_LOC, 4.0) && player.hasTag("lobby")) {
        teleportToOneVOneRespawn(player);
      }
    }, RESPAWN_SETTLE_TICKS + 12);
    return;
  }

  // 死亡直後のリスポーン時は、クライアント復帰待ち後に（必要なら）pvp維持＋lobby付与で1210 73 210／それ以外は0 70 0へ
  if (pendingResetOnSpawn.has(pid) || pendingClearRoleOnSpawn.has(pid)) {
    let hasPvpNow = false;
    try {
      hasPvpNow = player.hasTag("pvp");
    } catch {
      // 無視
    }
    const keepPvp = pendingPvpRespawnOnSpawn.delete(pid) || hasPvpNow;
    const needCameraClear = cameraOverridePlayers.has(pid);
    pendingClearRoleOnSpawn.delete(pid);
    resetPlayerCooldowns(pid);
    if (keepPvp) {
      try {
        player.onScreenDisplay.setTitle("§c§lRESPAWN", {
          subtitle: "§7下に降りてすぐ再挑戦しよう！",
          fadeInDuration: 2,
          stayDuration: 26,
          fadeOutDuration: 10,
        });
      } catch {}
    }
    const dest = keepPvp ? PVP_ARENA_SPAWN_LOC : LOBBY_SPAWN_LOC;
    system.runTimeout(() => {
      pendingResetOnSpawn.delete(pid);
      if (!player || !player.isValid() || !isEntityAlive(player)) return;
      cleanupOrphanVfxEntities(player.dimension);
      syncKillUnlocks(player, true);
      applyPlayerNameTag(player, getScore(player, "ec_kills"));
      ensurePlayerItem(player, GACHA_SCROLL_ID);
      ensureInfiniteWeakness(player);
      ensureInfiniteSaturation(player);
      lockPlayerMovementAndJump(player, false);
      if (needCameraClear || cameraOverridePlayers.has(pid)) {
        setThirdPersonCamera(player, false, true);
      }
      performLobbyReset(player, true, keepPvp);
    }, RESPAWN_SETTLE_TICKS);
    system.runTimeout(() => {
      if (!player || !player.isValid() || !isEntityAlive(player)) return;
      let stillInLobby = false;
      try {
        stillInLobby = player.hasTag("lobby");
      } catch {
        stillInLobby = false;
      }
      if (!stillInLobby) return;
      if (!isNearLocation(player, dest, 4.0)) {
        safeTeleportPlayer(player, dest, keepPvp ? null : 0);
      }
    }, RESPAWN_SETTLE_TICKS + 12);
    return;
  }

  // 通常リスポーン（フラグなし）も 6 ティック後に軽量同期
  system.runTimeout(() => {
    if (!player || !player.isValid() || !isEntityAlive(player)) return;
    lockPlayerMovementAndJump(player, false);
    if (cameraOverridePlayers.has(pid)) {
      setThirdPersonCamera(player, false, true);
    }
    cleanupOrphanVfxEntities(player.dimension);
    syncKillUnlocks(player, true);
    applyPlayerNameTag(player, getScore(player, "ec_kills"));
    ensurePlayerItem(player, GACHA_SCROLL_ID);
    ensureInfiniteWeakness(player);
    ensureInfiniteSaturation(player);
  }, RESPAWN_SETTLE_TICKS);

  // lobby滞在中はアイテムを渡さない
  if (player.hasTag("lobby")) {
    activeRoleMap.delete(player.id);
    stripOtherRoleItems(player, new Set());
    try {
      player.removeEffect("health_boost");
    } catch {
      // 無視
    }
    return;
  }

  const roleTag = resolvePlayerRoleTag(player, activeRoleMap.get(player.id) ?? null);
  if (!roleTag) return;
  const role = ROLE_CONFIG[roleTag];
  activeRoleMap.delete(player.id); // 次ティックで再付与＆全回復
  ensurePlayerItem(player, role.weaponId);
  ensurePlayerItem(player, role.skillId);
  ensurePlayerItem(player, role.ultId);
});

// 高応答2ティックループ（対角ワープ領域・PvP落下lobby解除・8秒落下無効ガード・帰還静止判定）
system.runInterval(() => {
  const now = Date.now();
  for (const player of world.getAllPlayers()) {
    if (!player || !player.isValid()) continue;
    const pid = player.id;
    if (!isEntityAlive(player) || pendingResetOnSpawn.has(pid)) continue;
    const loc = player.location;

    // 1) 対角線領域 (-134 16 195) 〜 (127 0 -87) に入ったら 0 70 0 へワープ
    if (
      loc.x >= WARP_BOX_MIN_X &&
      loc.x <= WARP_BOX_MAX_X &&
      loc.y >= WARP_BOX_MIN_Y &&
      loc.y <= WARP_BOX_MAX_Y &&
      loc.z >= WARP_BOX_MIN_Z &&
      loc.z <= WARP_BOX_MAX_Z
    ) {
      if (now - (warpBoxCooldownMap.get(pid) ?? 0) >= 500) {
        warpBoxCooldownMap.set(pid, now);
        teleportToLobbySpawn(player);
        try {
          player.playSound("mob.endermen.portal", { volume: 0.7, pitch: 1.2 });
        } catch {
          // 無視
        }
        continue;
      }
    }

    // 1.2) 少人数縮小ステージ中、z=207より奥のステージ内にいるプレイヤーを 1210 73 210 へ即戻す
    if (stageWallActive === true && isPlayerInClosedStageZone(player, false)) {
      if (teleportPlayerOutOfClosedStage(player, now)) {
        continue;
      }
    }

    // 1.5) 金（軽量）・銀/鉄（重量）の感圧版を踏んだら目線方向へ約30マスジャンプ
    if (now - (pressurePlateLaunchCooldownMap.get(pid) ?? 0) >= 900) {
      try {
        const bx = Math.floor(loc.x);
        const bz = Math.floor(loc.z);
        const feetY = Math.floor(loc.y + 0.08);
        const belowY = Math.floor(loc.y - 0.15);
        const bFeet = player.dimension.getBlock({ x: bx, y: feetY, z: bz });
        if (bFeet && LAUNCH_PLATE_BLOCK_IDS.has(bFeet.typeId)) {
          tryTriggerLaunchPressurePlate(player, bFeet.typeId);
        } else if (belowY !== feetY) {
          const bBelow = player.dimension.getBlock({ x: bx, y: belowY, z: bz });
          if (bBelow && LAUNCH_PLATE_BLOCK_IDS.has(bBelow.typeId)) {
            tryTriggerLaunchPressurePlate(player, bBelow.typeId);
          }
        }
      } catch {
        // 未ロードチャンク等は無視
      }
    }

    let hasLobby = false;
    let hasPvp = false;
    try {
      hasLobby = player.hasTag("lobby");
      hasPvp = player.hasTag("pvp");
    } catch {
      continue;
    }

    // 2) pvpとlobbyの両方がある状態で y <= 56 に入ったら lobby 解除 ＋ 8秒落下ダメージ無効
    if (hasPvp && hasLobby) {
      wasPvpLobbySet.add(pid);
      if (loc.y <= PVP_DROP_REMOVE_LOBBY_Y) {
        try {
          player.removeTag("lobby");
        } catch {
          // 無視
        }
        hasLobby = false;
        syncAwakeningXpBar(player);
        noFallUntilMap.set(pid, Math.max(noFallUntilMap.get(pid) ?? 0, now + 8000));
        noFallAirborneSet.delete(pid);
        wasPvpLobbySet.delete(pid);
        // 落下中に耐性を先に剥がすと直後の着地で即死するため、まず着地シールド判定を先に実行する
        if (!applyNoFallImpactShield(player, now)) {
          try {
            const res = player.getEffect("resistance");
            if (res && res.amplifier >= 4) player.removeEffect("resistance");
          } catch {
            // 無視
          }
        }
      }
    } else if (wasPvpLobbySet.has(pid)) {
      wasPvpLobbySet.delete(pid);
      if (hasPvp && !hasLobby) {
        noFallUntilMap.set(pid, Math.max(noFallUntilMap.get(pid) ?? 0, now + 8000));
        noFallAirborneSet.delete(pid);
        applyNoFallImpactShield(player, now);
      }
    }

    // 3) 8秒落下ダメージ無効中の着地保護（1ティック側でも常時監視、期限切れのみ掃除）
    const noFallUntil = noFallUntilMap.get(pid) ?? 0;
    if (noFallUntil > now) {
      applyNoFallImpactShield(player, now);
    } else if (noFallUntil > 0) {
      noFallUntilMap.delete(pid);
      noFallImpactShieldUntilMap.delete(pid);
      noFallAirborneSet.delete(pid);
    }

    // 4) PvP帰還カウントダウン中の静止・進行チェック
    const ret = lobbyReturnMap.get(pid);
    if (ret) {
      if (hasLobby) {
        lobbyReturnMap.delete(pid);
        teleportToLobbySpawn(player);
        continue;
      }
      if (isReturnToLobbyBlocked(player)) {
        cancelReturnToLobby(player, "blocked");
        continue;
      }
      const dx = loc.x - ret.startPos.x;
      const dy = loc.y - ret.startPos.y;
      const dz = loc.z - ret.startPos.z;
      if (dx * dx + dy * dy + dz * dz > 0.18 * 0.18) {
        cancelReturnToLobby(player, "move");
        continue;
      }
      const elapsed = now - ret.startedAt;
      if (elapsed >= 3000) {
        lobbyReturnMap.delete(pid);
        const soloMatch = getOneVOneMatchForPlayer(pid);
        if (soloMatch && soloMatch.isSolo) {
          releaseOneVOneMatch(soloMatch);
          resetPlayerToOneVOneRespawn(player, true);
        } else {
          performLobbyReset(player, true);
        }
        try {
          player.playSound("mob.endermen.portal", { volume: 0.75, pitch: 1.2 });
          player.sendMessage(tr(getPlayerLang(player), "lobbyDoneMsg"));
        } catch {
          // 無視
        }
        continue;
      }
      const remainSec = Math.ceil((3000 - elapsed) / 1000);
      if (remainSec < ret.lastShownSec && remainSec >= 1) {
        ret.lastShownSec = remainSec;
        const curLang = getPlayerLang(player);
        try {
          player.playSound("note.pling", { volume: 0.55, pitch: remainSec === 1 ? 1.4 : 1.1 });
        } catch {
          // 無視
        }
        setHeldActionBar(player, tr(curLang, "lobbyCountdownBar", { s: String(remainSec) }), 1050, 3);
      }
    }

    // 5) 1v1フィールド外への落下・すり抜け防止ガード＋カウントダウン中の移動固定
    const activeMatch = getOneVOneMatchForPlayer(pid);
    if (activeMatch && activeMatch.state !== "ending") {
      if (isPlayerFrozenInOneVOneCountdown(pid)) {
        const sp = activeMatch.spawnLocs && activeMatch.spawnLocs[pid];
        if (sp) {
          const dx = loc.x - sp.x;
          const dz = loc.z - sp.z;
          if (dx * dx + dz * dz > 0.04 || Math.abs(loc.y - sp.y) > 0.6) {
            teleportPlayerToOneVOneSpawn(player, { x: sp.x, y: sp.y, z: sp.z }, sp.yaw);
            lockPlayerMovementAndJump(player, true);
          }
        }
      } else {
        // バリア壁の内側面は中心(cx+0.5, cz+0.5)から±20.5、外側面は±21.5。
        // 壁際ではバリアブロックで止め、バリア外へさらに出た場合のみ中央へワープする。
        const centerX = activeMatch.cx + 0.5;
        const centerZ = activeMatch.cz + 0.5;
        const warpLim = ONE_V_ONE_ARENA_HALF + 2.0; // ±22.5（バリア壁の外側1ブロック先）
        if (
          Math.abs(loc.x - centerX) > warpLim ||
          Math.abs(loc.z - centerZ) > warpLim ||
          loc.y < activeMatch.cy - 1.0 ||
          loc.y > activeMatch.cy + ONE_V_ONE_ARENA_HEIGHT + 2.5
        ) {
          teleportPlayerToOneVOneSpawn(
            player,
            { x: centerX, y: activeMatch.cy + 1.1, z: centerZ },
            0
          );
        }
      }
    }
    // 6) 2v2フィールド外への落下・すり抜け防止ガード＋カウントダウン中の移動固定
    const active2v2Match = getTwoVTwoMatchForPlayer(pid);
    if (active2v2Match && active2v2Match.state !== "ending") {
      if (isPlayerFrozenInTwoVTwoCountdown(pid)) {
        const sp = active2v2Match.spawnLocs && active2v2Match.spawnLocs[pid];
        if (sp) {
          const dx = loc.x - sp.x;
          const dz = loc.z - sp.z;
          if (dx * dx + dz * dz > 0.04 || Math.abs(loc.y - sp.y) > 0.6) {
            safeTeleportPlayer(player, { x: sp.x, y: sp.y, z: sp.z }, sp.yaw);
            lockPlayerMovementAndJump(player, true);
          }
        }
      } else {
        const centerX = active2v2Match.cx + 0.5;
        const centerZ = active2v2Match.cz + 0.5;
        const warpLim = TWO_V_TWO_ARENA_HALF + 2.0;
        if (
          Math.abs(loc.x - centerX) > warpLim ||
          Math.abs(loc.z - centerZ) > warpLim ||
          loc.y < active2v2Match.cy - 1.0 ||
          loc.y > active2v2Match.cy + TWO_V_TWO_ARENA_HEIGHT + 2.5
        ) {
          safeTeleportPlayer(player, { x: centerX, y: active2v2Match.cy + 1.1, z: centerZ }, 0);
        }
      }
    }
  }
  // 1v1 / 2v2 待機中の自動マッチング（コマンド等で手動タグ付与された場合も対応）
  tryStartOneVOneMatchmaking();
  tryStartTwoVTwoMatchmaking();
}, 2);

/**
 * 落下ダメージ無効期間中（8秒等）に、速度に応じた先読み距離＋足元四隅＋水平進行先で着地を検知し、
 * ダメージ判定より前に必ず Resistance V を張ります（致死落下・角着地・高速落下を完全防止）
 */
function clearNoFallProtectionAndShield(player) {
  if (!player) return;
  const pid = player.id;
  noFallUntilMap.delete(pid);
  noFallImpactShieldUntilMap.delete(pid);
  noFallAirborneSet.delete(pid);
  if (!player.isValid()) return;
  try {
    if (player.hasTag("lobby") || isPlayerProtectedInOneVOnePhase(pid)) return;
    const res = player.getEffect("resistance");
    if (res && res.amplifier >= 4) {
      player.removeEffect("resistance");
    }
  } catch {
    // 無視
  }
}

/**
 * 落下ダメージ無効期間中、通常のジャンプ落下では発動せず（vel.y <= -0.68 の高速落下のみ）、
 * 着地直前だけ短時間（6ティック）Resistance V を張り、着地した瞬間に保護と耐性を即解除します。
 */
function applyNoFallImpactShield(player, now) {
  if (!player || !player.isValid()) return false;
  const pid = player.id;
  if (now >= (noFallUntilMap.get(pid) ?? 0)) return false;
  try {
    const onGround = Boolean(player.isOnGround);
    const vel = player.getVelocity();
    if (!onGround) {
      noFallAirborneSet.add(pid);
    } else if (noFallAirborneSet.has(pid)) {
      // 落下後に着地したら即座に落下保護＆無敵耐性を解除し、その後のジャンプで無敵が付かないようにする
      clearNoFallProtectionAndShield(player);
      return false;
    }
    if (!vel || vel.y > -0.68) return false;
    const loc = player.location;
    const dim = player.dimension;
    const by = Math.floor(loc.y);
    const maxLook = Math.max(4, Math.min(14, Math.ceil(Math.abs(vel.y) * 5) + 3));
    const sampleCoords = [
      [loc.x, loc.z],
      [loc.x - 0.35, loc.z - 0.35],
      [loc.x + 0.35, loc.z - 0.35],
      [loc.x - 0.35, loc.z + 0.35],
      [loc.x + 0.35, loc.z + 0.35],
      [loc.x + vel.x * 1.2, loc.z + vel.z * 1.2],
    ];
    const seenCols = new Set();
    let nearGround = false;
    for (const [sx, sz] of sampleCoords) {
      const bx = Math.floor(sx);
      const bz = Math.floor(sz);
      const key = bx + ":" + bz;
      if (seenCols.has(key)) continue;
      seenCols.add(key);
      for (let dy = 0; dy <= maxLook; dy++) {
        const blk = dim.getBlock({ x: bx, y: by - dy, z: bz });
        if (blk && !blk.isAir && !blk.isLiquid) {
          nearGround = true;
          break;
        }
      }
      if (nearGround) break;
    }
    if (nearGround) {
      noFallImpactShieldUntilMap.set(pid, Math.max(noFallImpactShieldUntilMap.get(pid) ?? 0, now + 300));
      player.addEffect("resistance", 6, { amplifier: 4, showParticles: false });
      return true;
    }
  } catch {
    // 無視
  }
  return false;
}

// 落下保護中のプレイヤーだけ毎ティック（1ティック）高速先読み監視（空なら即終了で軽量）
system.runInterval(() => {
  if (noFallUntilMap.size === 0) return;
  const now = Date.now();
  for (const [pid, until] of Array.from(noFallUntilMap.entries())) {
    if (now >= until) {
      noFallUntilMap.delete(pid);
      noFallImpactShieldUntilMap.delete(pid);
      noFallAirborneSet.delete(pid);
      continue;
    }
    let player = null;
    for (const p of world.getAllPlayers()) {
      if (p && p.id === pid && p.isValid()) {
        player = p;
        break;
      }
    }
    if (!player) {
      noFallUntilMap.delete(pid);
      noFallImpactShieldUntilMap.delete(pid);
      noFallAirborneSet.delete(pid);
      continue;
    }
    applyNoFallImpactShield(player, now);
  }
}, 1);

function resolveArmorStandForEntity(entity) {
  if (!entity || !entity.isValid()) return null;
  if (entity.typeId === "minecraft:armor_stand") return entity;
  const statueTagMap = {
    [STATUE_PVP_ENTITY_ID]: "pvp",
    [STATUE_1V1_ENTITY_ID]: "1v1",
    [STATUE_2V2_ENTITY_ID]: "2v2",
    [STATUE_KIT_ENTITY_ID]: "kit",
    [STATUE_LANGUAGE_ENTITY_ID]: "language",
    [STATUE_COSMETIC_ENTITY_ID]: "cosmetic",
    [STATUE_KITINFO_ENTITY_ID]: "kitinfo",
    [STATUE_BACK_ENTITY_ID]: "back",
  };
  const requiredTag = statueTagMap[entity.typeId];
  if (!requiredTag) return null;
  const mappedId = statueToStandMap.get(entity.id);
  try {
    const stands = entity.dimension.getEntities({ type: "minecraft:armor_stand" });
    if (mappedId) {
      for (const s of stands) {
        if (s && s.isValid() && s.id === mappedId) return s;
      }
    }
    let best = null;
    let bestDistSq = 36.0;
    const el = entity.location;
    for (const s of stands) {
      if (!s || !s.isValid()) continue;
      let matchTag = false;
      try {
        matchTag = s.hasTag(requiredTag);
      } catch {
        continue;
      }
      if (!matchTag) continue;
      const sl = s.location;
      const dx = sl.x - el.x;
      const dy = sl.y - el.y;
      const dz = sl.z - el.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = s;
      }
    }
    return best;
  } catch {
    return null;
  }
}

// pvp / 1v1 タグ付き防具立て・大型人型3Dモデルの右クリックを完全ブロック（装備崩し・破壊防止＋pvpならワープ／1v1なら参加・キャンセル）
// さらに専用武器で敵プレイヤー・モブ・ダミーを右クリックしたときも、左クリック同様に攻撃を発動！
function getWeaponRoleFromPlayer(player, explicitItem = null) {
  if (explicitItem && WEAPON_ROLE_MAP[explicitItem.typeId]) {
    return WEAPON_ROLE_MAP[explicitItem.typeId];
  }
  try {
    const invComp = player.getComponent("minecraft:inventory");
    if (invComp && invComp.container) {
      const held = invComp.container.getItem(player.selectedSlotIndex);
      if (held && WEAPON_ROLE_MAP[held.typeId]) {
        return WEAPON_ROLE_MAP[held.typeId];
      }
    }
  } catch {
    // 無視
  }
  return null;
}

try {
  if (world.beforeEvents && world.beforeEvents.playerInteractWithEntity) {
    world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
      const target = ev.target;
      const player = ev.player;
      if (!target || !player) return;
      const isStatuePvp = target.typeId === STATUE_PVP_ENTITY_ID;
      const isStatue1v1 = target.typeId === STATUE_1V1_ENTITY_ID;
      const isStatue2v2 = target.typeId === STATUE_2V2_ENTITY_ID;
      const isStatueKit = target.typeId === STATUE_KIT_ENTITY_ID;
      const isStatueLanguage = target.typeId === STATUE_LANGUAGE_ENTITY_ID;
      const isStatueCosmetic = target.typeId === STATUE_COSMETIC_ENTITY_ID;
      const isStatueKitInfo = target.typeId === STATUE_KITINFO_ENTITY_ID;
      const isStatueBack = target.typeId === STATUE_BACK_ENTITY_ID;
      const isStand = target.typeId === "minecraft:armor_stand";
      if (
        isStand ||
        isStatuePvp ||
        isStatue1v1 ||
        isStatue2v2 ||
        isStatueKit ||
        isStatueLanguage ||
        isStatueCosmetic ||
        isStatueKitInfo ||
        isStatueBack
      ) {
        let is1v1 = isStatue1v1;
        let is2v2 = isStatue2v2;
        let isPvp = isStatuePvp;
        let isKit = isStatueKit;
        let isLanguage = isStatueLanguage;
        let isCosmetic = isStatueCosmetic;
        let isKitInfo = isStatueKitInfo;
        let isBack = isStatueBack;
        if (isStand) {
          try {
            is1v1 = target.hasTag("1v1");
            is2v2 = target.hasTag("2v2");
            isPvp = target.hasTag("pvp");
            isKit = target.hasTag("kit");
            isLanguage = target.hasTag("language");
            isCosmetic = target.hasTag("cosmetic");
            isKitInfo = target.hasTag("kitinfo");
            isBack = target.hasTag("back");
          } catch {
            return;
          }
        }
        if (is1v1 || is2v2 || isPvp || isKit || isLanguage || isCosmetic || isKitInfo || isBack) {
          try {
            ev.cancel = true;
          } catch {
            // 無視
          }
          if (isBack) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handleBackArmorStandTrigger(player, stand);
            });
          } else if (isLanguage) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handleLanguageArmorStandTrigger(player, stand);
            });
          } else if (isCosmetic) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handleCosmeticArmorStandTrigger(player, stand);
            });
          } else if (isKitInfo) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handleKitInfoArmorStandTrigger(player, stand);
            });
          } else if (isKit) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handleKitArmorStandTrigger(player, stand);
            });
          } else if (isPvp) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handlePvpArmorStandTrigger(player, stand);
            });
          } else if (is2v2) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handleTwoVTwoArmorStandTrigger(player, stand);
            });
          } else if (is1v1) {
            system.run(() => {
              const stand = resolveArmorStandForEntity(target);
              if (stand) handleOneVOneArmorStandTrigger(player, stand);
            });
          }
          return;
        }
      }
      // 専用武器で対象エンティティを右クリック → 右クリック攻撃＆振る動作を即発動！
      // ※プレイヤー／練習ダミーにはバニラの右クリックUIがないため cancel せず、
      //   クライアント側の1人称・3人称の武器振りアニメーション（q.is_using_item）もそのまま発動させる！
      const weaponRole = getWeaponRoleFromPlayer(player, ev.itemStack);
      if (weaponRole && isValidCombatTarget(target, player.id)) {
        system.run(() => {
          if (player.isValid()) {
            performWeaponSwingAttack(player, weaponRole, target);
          }
        });
      }
    });
  } else if (world.afterEvents && world.afterEvents.playerInteractWithEntity) {
    world.afterEvents.playerInteractWithEntity.subscribe((ev) => {
      const stand = resolveArmorStandForEntity(ev.target);
      if (stand) {
        const tid = ev.target ? ev.target.typeId : "";
        if (tid === STATUE_BACK_ENTITY_ID) {
          handleBackArmorStandTrigger(ev.player, stand);
        } else if (tid === STATUE_LANGUAGE_ENTITY_ID) {
          handleLanguageArmorStandTrigger(ev.player, stand);
        } else if (tid === STATUE_COSMETIC_ENTITY_ID) {
          handleCosmeticArmorStandTrigger(ev.player, stand);
        } else if (tid === STATUE_KITINFO_ENTITY_ID) {
          handleKitInfoArmorStandTrigger(ev.player, stand);
        } else if (tid === STATUE_KIT_ENTITY_ID) {
          handleKitArmorStandTrigger(ev.player, stand);
        } else if (tid === STATUE_PVP_ENTITY_ID) {
          handlePvpArmorStandTrigger(ev.player, stand);
        } else if (tid === STATUE_2V2_ENTITY_ID) {
          handleTwoVTwoArmorStandTrigger(ev.player, stand);
        } else if (tid === STATUE_1V1_ENTITY_ID) {
          handleOneVOneArmorStandTrigger(ev.player, stand);
        } else {
          handleBackArmorStandTrigger(ev.player, stand);
          handleLanguageArmorStandTrigger(ev.player, stand);
          handleCosmeticArmorStandTrigger(ev.player, stand);
          handleKitInfoArmorStandTrigger(ev.player, stand);
          handleKitArmorStandTrigger(ev.player, stand);
          handlePvpArmorStandTrigger(ev.player, stand);
          handleTwoVTwoArmorStandTrigger(ev.player, stand);
          handleOneVOneArmorStandTrigger(ev.player, stand);
        }
        return;
      }
      const weaponRole = getWeaponRoleFromPlayer(ev.player, ev.itemStack);
      if (weaponRole && ev.target && isValidCombatTarget(ev.target, ev.player.id)) {
        performWeaponSwingAttack(ev.player, weaponRole, ev.target);
      }
    });
  }
} catch {
  // 非対応環境ではスキップ
}

// ブロックに向かって専用武器を右クリックした場合も、空中同様に攻撃を発動！
try {
  if (world.afterEvents && world.afterEvents.itemUseOn) {
    world.afterEvents.itemUseOn.subscribe((ev) => {
      const player = ev.source;
      const item = ev.itemStack;
      if (!player || player.typeId !== "minecraft:player" || !item) return;
      const weaponRole = WEAPON_ROLE_MAP[item.typeId];
      if (!weaponRole) return;
      performWeaponSwingAttack(player, weaponRole);
    });
  }
} catch {
  // 非対応環境ではスキップ
}

// 空中で専用武器を右クリックし始めた瞬間にも確実に振り攻撃を発動！
// （swingingPlayers / クールタイムで二重発動を防止。cancel しないため 1P/3P の振りモーションも維持）
try {
  if (world.beforeEvents && world.beforeEvents.itemUse) {
    world.beforeEvents.itemUse.subscribe((ev) => {
      const player = ev.source;
      const item = ev.itemStack;
      if (!player || player.typeId !== "minecraft:player" || !item) return;
      const weaponRole = WEAPON_ROLE_MAP[item.typeId];
      if (!weaponRole) return;
      system.run(() => {
        if (player.isValid()) {
          performWeaponSwingAttack(player, weaponRole);
        }
      });
    });
  }
} catch {
  // 非対応環境ではスキップ
}

// use_modifiers 付きの専用武器を右クリックし始めた瞬間にも即座に振り攻撃を発動！
// （swingingPlayers / クールタイムで二重発動を防止）
try {
  if (world.afterEvents && world.afterEvents.itemStartUse) {
    world.afterEvents.itemStartUse.subscribe((ev) => {
      const player = ev.source;
      const item = ev.itemStack;
      if (!player || player.typeId !== "minecraft:player" || !item) return;
      const weaponRole = WEAPON_ROLE_MAP[item.typeId];
      if (!weaponRole) return;
      performWeaponSwingAttack(player, weaponRole);
    });
  }
} catch {
  // 非対応環境ではスキップ
}

// 右クリック短押しを離した瞬間（itemReleaseUse）にも取りこぼしなく発動
try {
  if (world.afterEvents && world.afterEvents.itemReleaseUse) {
    world.afterEvents.itemReleaseUse.subscribe((ev) => {
      const player = ev.source;
      const item = ev.itemStack;
      if (!player || player.typeId !== "minecraft:player" || !item) return;
      const weaponRole = WEAPON_ROLE_MAP[item.typeId];
      if (!weaponRole) return;
      performWeaponSwingAttack(player, weaponRole);
    });
  }
} catch {
  // 非対応環境ではスキップ
}

// 金（軽量）・銀/鉄（重量）の感圧版を押した瞬間の即時反応
try {
  if (world.afterEvents && world.afterEvents.pressurePlatePush) {
    world.afterEvents.pressurePlatePush.subscribe((ev) => {
      const src = ev.source;
      const blk = ev.block;
      if (!src || src.typeId !== "minecraft:player" || !blk) return;
      tryTriggerLaunchPressurePlate(src, blk.typeId);
    });
  }
} catch {
  // 非対応環境では2ティック判定にフォールバック
}

// 万が一、専用武器・スキル・奥義・書物が地面へドロップされたら即消去する（本人の手元には自動再配布）
// また、保護中の pvp / 1v1 防具立てが破損しかけてドロップした防具立てアイテムも即消去する
world.afterEvents.entitySpawn.subscribe((ev) => {
  const entity = ev.entity;
  if (!entity || !entity.isValid() || entity.typeId !== "minecraft:item") return;
  try {
    const itemComp = entity.getComponent("minecraft:item");
    const typeId = itemComp && itemComp.itemStack ? itemComp.itemStack.typeId : "";
    if (ALL_ROLE_ITEM_IDS.has(typeId) || typeId === GACHA_SCROLL_ID) {
      entity.remove();
      return;
    }
    if (typeId === "minecraft:armor_stand" && isNearRecentProtectedStandDrop(entity.dimension, entity.location)) {
      entity.remove();
    }
  } catch {
    // 無視
  }
});

// ダメージを受けたり与えたりしたらスニーク回復を中断！ ＆ ロビー無敵・8秒落下無効・練習用ダミー計測・防具立て保護！
world.afterEvents.entityHurt.subscribe((ev) => {
  const hurt = ev.hurtEntity;
  const attacker = ev.damageSource && ev.damageSource.damagingEntity;
  if (hurt && hurt.typeId === DUMMY_ENTITY_ID) {
    recordDummyDamage(hurt, ev.damage, attacker);
    return;
  }
  if (hurt && hurt.typeId === SCARECROW_ENTITY_ID) {
    showScarecrowHpToAttacker(hurt, attacker, typeof ev.damage === "number" ? ev.damage : 0);
    return;
  }
  if (hurt && hurt.typeId === RAID_BOSS_ENTITY_ID) {
    showRaidBossHpToAttacker(hurt, attacker, typeof ev.damage === "number" ? ev.damage : 0);
    return;
  }
  if (hurt && isProtectedArmorStand(hurt)) {
    protectArmorStandNow(hurt);
    return;
  }
  if (hurt && hurt.typeId === "minecraft:player") {
    let inLobby = false;
    try {
      inLobby = hurt.hasTag("lobby");
    } catch {
      inLobby = false;
    }
    const cause = ev.damageSource && ev.damageSource.cause;
    const isFallNoDmg =
      String(cause || "").toLowerCase() === "fall" &&
      Date.now() < (noFallUntilMap.get(hurt.id) ?? 0);
    const isSame2v2Team =
      attacker &&
      attacker.typeId === "minecraft:player" &&
      arePlayersSameTwoVTwoTeam(attacker.id, hurt.id);
    const isSpec2v2 = isPlayerSpectatingTwoVTwo(hurt.id);
    if (inLobby || isFallNoDmg || isSame2v2Team || isSpec2v2) {
      try {
        const hp = hurt.getComponent("minecraft:health");
        if (hp && hp.currentValue > 0 && typeof ev.damage === "number" && ev.damage > 0) {
          hp.setCurrentValue(Math.min(hp.effectiveMax, hp.currentValue + ev.damage));
        }
      } catch {
        // 無視
      }
      if (isFallNoDmg) {
        clearNoFallProtectionAndShield(hurt);
      }
      return;
    }
    // スニーク・パリィ回避判定（バニラ直撃がここへ届いた場合の保険）
    if (tryTriggerSneakParry(hurt, attacker)) {
      try {
        const hp = hurt.getComponent("minecraft:health");
        if (hp && hp.currentValue > 0 && typeof ev.damage === "number" && ev.damage > 0) {
          hp.setCurrentValue(Math.min(hp.effectiveMax, hp.currentValue + ev.damage));
        }
      } catch {
        // 無視
      }
      return;
    }
    interruptSneakHeal(hurt);
    if (typeof ev.damage !== "number" || ev.damage > 0) {
      cancelReturnToLobby(hurt, "hurt");
    }
  }
  if (attacker && attacker.typeId === "minecraft:player") {
    interruptSneakHeal(attacker);
  }
});

/**
 * プレイヤー自身の全身アニメーションを専用コントローラで再生します
 * （自分・相手のどちらから見ても確実に腕や体が動くように分離！）
 */
function playPlayerAnim(player, animName, blendOut = 0.12) {
  if (!player || !player.isValid()) return;
  try {
    player.playAnimation(animName, {
      blendOutTime: blendOut,
      controller: "controller.animation.elemental_action",
    });
    return;
  } catch {
    // 非対応環境ではplayanimationコマンドへフォールバック
  }
  try {
    player
      .runCommandAsync(
        'playanimation @s ' +
          animName +
          ' default ' +
          blendOut.toFixed(2) +
          ' "" controller.animation.elemental_action'
      )
      .catch(() => {});
  } catch {
    // 無視
  }
}

/**
 * スキル・ウルト発動中のジャンプだけを完全に無効化／解除します
 * ※ジャンプ力上昇(jump_boost)は一切使わず、公式の inputpermission で制御します！
 */
function lockPlayerJump(player, locked, _maxTicks = 40) {
  if (!player || !player.isValid()) return;
  let usedNative = false;
  try {
    if (
      player.inputPermissions &&
      typeof player.inputPermissions.setPermissionCategory === "function"
    ) {
      player.inputPermissions.setPermissionCategory("Jump", !locked);
      usedNative = true;
    }
  } catch {
    // 古いバージョンではコマンドにフォールバック
  }
  if (!usedNative || !locked) {
    try {
      player
        .runCommandAsync(
          "inputpermission set @s jump " + (locked ? "disabled" : "enabled")
        )
        .catch(() => {});
    } catch {
      // 無視
    }
  }
  // 安全策：以前付いてしまったjump_boostがあれば念のため除去
  if (locked) {
    try {
      player.removeEffect("jump_boost");
    } catch {
      // 無視
    }
  }
}

/**
 * 1v1カウントダウン中などに、移動・ジャンプを完全に無効化／解除します
 */
function lockPlayerMovementAndJump(player, locked) {
  if (!player || !player.isValid()) return;
  let usedNative = false;
  try {
    if (
      player.inputPermissions &&
      typeof player.inputPermissions.setPermissionCategory === "function"
    ) {
      player.inputPermissions.setPermissionCategory("Movement", !locked);
      usedNative = true;
    }
  } catch {
    // 古いバージョンではコマンドにフォールバック
  }
  if (!usedNative || !locked) {
    try {
      player
        .runCommandAsync(
          "inputpermission set @s movement " + (locked ? "disabled" : "enabled")
        )
        .catch(() => {});
    } catch {
      // 無視
    }
  }
  lockPlayerJump(player, locked, 0);
  try {
    if (locked) {
      player.addEffect("slowness", 20 * 6, { amplifier: 255, showParticles: false });
    } else {
      const sl = player.getEffect("slowness");
      if (sl && sl.amplifier >= 255) {
        player.removeEffect("slowness");
      }
    }
  } catch {
    // 無視
  }
}

// 専用武器での通常攻撃（左クリック）時に追加効果を発動
// ※腕を振るアニメーションや基本ダメージはマイクラ標準の通常攻撃をそのまま使うため、
//   一人称・三人称・空振り・モブ攻撃・ブロック叩きのすべてで通常武器どおり快適に振れます！
world.afterEvents.entityHitEntity.subscribe((ev) => {
  const attacker = ev.damagingEntity;
  const target = ev.hitEntity;
  if (!attacker || attacker.typeId !== "minecraft:player" || !target || !target.isValid()) return;

  if (
    target.typeId === "minecraft:armor_stand" ||
    target.typeId === STATUE_PVP_ENTITY_ID ||
    target.typeId === STATUE_1V1_ENTITY_ID ||
    target.typeId === STATUE_2V2_ENTITY_ID ||
    target.typeId === STATUE_KIT_ENTITY_ID ||
    target.typeId === STATUE_LANGUAGE_ENTITY_ID ||
    target.typeId === STATUE_COSMETIC_ENTITY_ID ||
    target.typeId === STATUE_KITINFO_ENTITY_ID ||
    target.typeId === STATUE_BACK_ENTITY_ID
  ) {
    const stand = resolveArmorStandForEntity(target);
    if (stand) {
      if (target.typeId === STATUE_BACK_ENTITY_ID) {
        handleBackArmorStandTrigger(attacker, stand);
      } else if (target.typeId === STATUE_LANGUAGE_ENTITY_ID) {
        handleLanguageArmorStandTrigger(attacker, stand);
      } else if (target.typeId === STATUE_COSMETIC_ENTITY_ID) {
        handleCosmeticArmorStandTrigger(attacker, stand);
      } else if (target.typeId === STATUE_KITINFO_ENTITY_ID) {
        handleKitInfoArmorStandTrigger(attacker, stand);
      } else if (target.typeId === STATUE_KIT_ENTITY_ID) {
        handleKitArmorStandTrigger(attacker, stand);
      } else if (target.typeId === STATUE_PVP_ENTITY_ID) {
        handlePvpArmorStandTrigger(attacker, stand);
      } else if (target.typeId === STATUE_2V2_ENTITY_ID) {
        handleTwoVTwoArmorStandTrigger(attacker, stand);
      } else if (target.typeId === STATUE_1V1_ENTITY_ID) {
        handleOneVOneArmorStandTrigger(attacker, stand);
      } else {
        handleBackArmorStandTrigger(attacker, stand);
        handleLanguageArmorStandTrigger(attacker, stand);
        handleCosmeticArmorStandTrigger(attacker, stand);
        handleKitInfoArmorStandTrigger(attacker, stand);
        handleKitArmorStandTrigger(attacker, stand);
        handlePvpArmorStandTrigger(attacker, stand);
        handleTwoVTwoArmorStandTrigger(attacker, stand);
        handleOneVOneArmorStandTrigger(attacker, stand);
      }
      if (isProtectedArmorStand(stand)) {
        protectArmorStandNow(stand);
      }
    }
    return;
  }

  if (target.typeId === RAID_BOSS_ENTITY_ID) {
    showRaidBossHpToAttacker(target, attacker, 0);
  }

  if (isPlayerSpectatingTwoVTwo(attacker.id)) {
    return;
  }
  if (
    target.typeId === "minecraft:player" &&
    (isPlayerSpectatingTwoVTwo(target.id) || arePlayersSameTwoVTwoTeam(attacker.id, target.id))
  ) {
    return;
  }

  if (isPlayerFrozenInOneVOneCountdown(attacker.id) || isPlayerFrozenInTwoVTwoCountdown(attacker.id)) {
    try {
      attacker.onScreenDisplay.setActionBar("§eカウントダウン中は攻撃できません");
      attacker.playSound("note.bass", { volume: 0.6, pitch: 0.85 });
    } catch {
      // 無視
    }
    return;
  }

  interruptSneakHeal(attacker);
  interruptSneakHeal(target);
  recordAttacker(target, attacker);

  if (target.typeId === SCARECROW_ENTITY_ID) {
    showScarecrowHpToAttacker(target, attacker, 0);
  }

  const invComp = attacker.getComponent("minecraft:inventory");
  if (!invComp || !invComp.container) return;
  const held = invComp.container.getItem(attacker.selectedSlotIndex);
  if (!held) return;

  for (const role of Object.values(ROLE_CONFIG)) {
    if (held.typeId !== role.weaponId) continue;

    // 左クリックでも右クリックと完全に同じ振りモーション・前方攻撃判定・クリティカル・
    // ダメージ（弱体化255を貫通）・ノックバック・追加効果を発動！
    performWeaponSwingAttack(attacker, role, target);
    break;
  }
});

// ブロックを左クリックした時にも、右クリックと同じ前方攻撃判定＆振り攻撃を発動！
try {
  if (world.afterEvents && world.afterEvents.entityHitBlock) {
    world.afterEvents.entityHitBlock.subscribe((ev) => {
      const attacker = ev.damagingEntity;
      if (!attacker || attacker.typeId !== "minecraft:player") return;
      const weaponRole = getWeaponRoleFromPlayer(attacker);
      if (!weaponRole) return;
      performWeaponSwingAttack(attacker, weaponRole);
    });
  }
} catch {
  // 非対応環境ではスキップ
}

// 空中で左クリックした時（対応バージョンのみ）も、右クリックと同じ前方攻撃判定＆振り攻撃を発動！
try {
  if (world.afterEvents && world.afterEvents.playerSwingStart) {
    world.afterEvents.playerSwingStart.subscribe((ev) => {
      const player = ev.player;
      if (!player || !player.isValid()) return;
      const weaponRole = getWeaponRoleFromPlayer(player, ev.heldItemStack);
      if (!weaponRole) return;
      performWeaponSwingAttack(player, weaponRole);
    });
  }
} catch {
  // 非対応環境ではスキップ
}

/**
 * 専用武器の命中時効果（状態異常・ノックバック・軽い手応えの画面揺れ）を適用
 */
function applyWeaponOnHitEffects(attacker, target, role, includeShake = true) {
  if (role.weaponOnHitEffect && role.weaponOnHitSec > 0) {
    const effectTarget =
      role.weaponOnHitEffect === "speed" ||
      role.weaponOnHitEffect === "resistance" ||
      role.weaponOnHitEffect === "jump_boost"
        ? attacker
        : target;
    if (!(role.weaponOnHitEffect === "weakness" && effectTarget.typeId === "minecraft:player")) {
      try {
        effectTarget.addEffect(
          role.weaponOnHitEffect,
          Math.max(1, Math.round(role.weaponOnHitSec * 20)),
          {
          amplifier: role.weaponOnHitAmp,
          showParticles: false,
        });
      } catch {
        // 無視
      }
    }
  }

  if (role.weaponOnHitKnockback > 0) {
    const fwd = getFlatForwardVector(attacker.getViewDirection());
    try {
      target.applyKnockback(fwd.x, fwd.z, role.weaponOnHitKnockback, 0.25);
    } catch {
      // 無視
    }
  }

  if (includeShake) {
    try {
      attacker.runCommandAsync("camerashake add @s 0.12 0.18 positional").catch(() => {});
    } catch {
      // 無視
    }
  }
}

/**
 * 専用武器を右クリックしたときに固有モーションで振って前方を攻撃します
 * （スキル・ウルトはそれぞれの巻物アイテムから発動します）
 */
function performWeaponSwingAttack(player, role, preferredTarget = null) {
  if (isPlayerSpectatingTwoVTwo(player.id)) return;
  if (isPlayerFrozenInOneVOneCountdown(player.id) || isPlayerFrozenInTwoVTwoCountdown(player.id)) {
    try {
      player.onScreenDisplay.setActionBar("§eカウントダウン中は武器を振れません");
      player.playSound("note.bass", { volume: 0.6, pitch: 0.85 });
    } catch {
      // 無視
    }
    return;
  }
  if (castingPlayers.has(player.id)) {
    player.onScreenDisplay.setActionBar("§e技を詠唱中です…");
    return;
  }

  const now = Date.now();
  const readyAt = weaponSwingCooldownMap.get(player.id) ?? 0;
  if (now < readyAt || swingingPlayers.has(player.id)) {
    return;
  }

  const cooldownSec = Math.max(0.2, role.weaponSwingCooldownSec);
  const delayTicks = Math.max(1, Math.round(role.weaponSwingDelaySec * 20));
  weaponSwingCooldownMap.set(player.id, now + cooldownSec * 1000);
  swingingPlayers.add(player.id);

  // 武器固有の全身スイングアニメーション＆振りかぶり音を再生
  playPlayerAnim(player, "animation.elemental_player." + role.element + "_weapon_swing", 0.12);
  playElementSound(player.dimension, role.element, "swing", player.location, 1.0);

  // 振りかぶり待機後に前方範囲の敵を斬撃判定
  const swingEpoch = playerDeathEpochMap.get(player.id) ?? 0;
  system.runTimeout(() => {
    if (!player.isValid()) {
      swingingPlayers.delete(player.id);
      return;
    }
    let inLobbyNow = false;
    try {
      inLobbyNow = player.hasTag("lobby");
    } catch {
      inLobbyNow = false;
    }
    if ((playerDeathEpochMap.get(player.id) ?? 0) !== swingEpoch || !isEntityAlive(player) || inLobbyNow) {
      swingingPlayers.delete(player.id);
      return;
    }

    const aim = getPlayerForwardAndYaw(player);
    const forward = aim.forward;
    const right = aim.right;
    const boxCenter = {
      x: player.location.x + forward.x * 2.2,
      y: player.location.y + 1.15,
      z: player.location.z + forward.z * 2.2,
    };
    // プレビュー画面の武器当たり判定（2.6 × 2.1 × 3.2m）と1:1同期
    const weaponHitbox = { width: 2.6, height: 2.1, depth: 3.2 };

    try {
      player.dimension.playSound("game.player.attack.strong", boxCenter, {
        volume: 0.7,
        pitch: 1.0,
      });
    } catch {
      try {
        player.runCommandAsync("playsound game.player.attack.strong @s").catch(() => {});
      } catch {
        // 無視
      }
    }

    try {
      player.runCommandAsync("camerashake add @s 0.12 0.16 positional").catch(() => {});
    } catch {
      // 無視
    }

    const candidates = player.dimension.getEntities({
      location: boxCenter,
      maxDistance: 4.5,
      excludeFamilies: ["elemental_vfx", "inanimate"],
      excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"],
    });

    let airborneCrit = false;
    try {
      const vel = player.getVelocity();
      if (vel && typeof vel.y === "number" && vel.y < -0.08) {
        airborneCrit = true;
      }
    } catch {
      // 無視
    }

    const hitTargets = new Map();
    const addHitTarget = (ent) => {
      if (!ent || !ent.isValid()) return;
      if (!isValidCombatTarget(ent, player.id)) return;
      hitTargets.set(ent.id, ent);
    };

    // 1) 右クリックで直接狙った対象（左クリック同様に確実に命中・5m以内）
    if (preferredTarget && preferredTarget.isValid()) {
      try {
        const dx = preferredTarget.location.x - player.location.x;
        const dy = preferredTarget.location.y - player.location.y;
        const dz = preferredTarget.location.z - player.location.z;
        if (dx * dx + dy * dy + dz * dz <= 25.0) {
          addHitTarget(preferredTarget);
        }
      } catch {
        // 無視
      }
    }

    // 2) 照準（クロスヘア）直線上の対象（上下にずれた敵も左クリック同様に命中）
    try {
      if (typeof player.getEntitiesFromViewDirection === "function") {
        const viewHits = player.getEntitiesFromViewDirection({
          maxDistance: 3.8,
          excludeFamilies: ["elemental_vfx", "inanimate"],
          excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"],
        });
        for (const vh of viewHits) {
          if (vh && vh.entity) addHitTarget(vh.entity);
        }
      }
    } catch {
      // 非対応環境では前方ボックス判定のみ使用
    }

    // 3) 既存の前方振りボックス判定（2.6 × 2.1 × 3.2m）
    for (const candidate of candidates) {
      if (!isValidCombatTarget(candidate, player.id)) continue;
      const targetCenter = {
        x: candidate.location.x,
        y: candidate.location.y + 0.9,
        z: candidate.location.z,
      };
      if (!isInsideOrientedHitbox(targetCenter, boxCenter, forward, right, weaponHitbox)) {
        continue;
      }
      addHitTarget(candidate);
    }

    for (const target of hitTargets.values()) {
      interruptSneakHeal(player);
      recordAttacker(target, player);

      // パリィ回避判定（成功時はダメージ・効果・コンボを無効化！）
      if (tryTriggerSneakParry(target, player)) {
        continue;
      }
      interruptSneakHeal(target);

      const isPlayerTarget = target.typeId === "minecraft:player" && target.id !== player.id;
      const prevCombo = isPlayerTarget ? comboMap.get(player.id) : null;
      const nextComboCount = isPlayerTarget
        ? prevCombo && Date.now() - prevCombo.lastAt <= COMBO_WINDOW_MS
          ? prevCombo.count + 1
          : 1
        : 0;
      const isCrit =
        airborneCrit || (isPlayerTarget && nextComboCount >= 3 && nextComboCount % 3 === 0);
      const critMasterLv = getEquippedPassiveLevel(player, "crit_master");
      const baseSwingDamage = Math.min(
        12,
        isCrit ? role.weaponDamage + 2 + critMasterLv : role.weaponDamage
      );
      const swingDamage = resolveElementalReaction(target, baseSwingDamage, player, role.element);

      dealFinalDamageOrVirtualDeath(target, swingDamage, player, "entityAttack");
      if (isCrit) {
        playSoundSafe(player.dimension, "random.anvil_land", target.location, 0.35, 1.85);
      }
      registerComboHit(player, target, isCrit);
      applyWeaponOnHitEffects(player, target, role, false);
    }

    system.runTimeout(() => {
      swingingPlayers.delete(player.id);
    }, 4);
  }, delayTicks);
}

/**
 * 角度（度）を [-180, 180] に正規化します
 */
function normalizeYawDeg(yawDeg) {
  let y = yawDeg % 360;
  if (y > 180) y -= 360;
  if (y < -180) y += 360;
  return y;
}

/**
 * プレイヤーの視線ベクトル（クロスヘア方向）から正面ベクトル・右ベクトル・Bedrock用yawを算出します
 * ※3Dモデルと当たり判定が必ず同じ正面方向を向きます！真上・真下時のみ回転角へフォールバック。
 */
function getPlayerForwardAndYaw(player) {
  let yawDeg = 0;
  let resolved = false;
  try {
    const v = player.getViewDirection();
    const len = Math.hypot(v.x, v.z);
    if (len > 0.08) {
      yawDeg = normalizeYawDeg((Math.atan2(-v.x, v.z) * 180) / Math.PI);
      resolved = true;
    }
  } catch {
    // 非対応環境ではgetRotationへフォールバック
  }

  if (!resolved) {
    try {
      const rot = player.getRotation();
      if (rot && typeof rot.y === "number" && Number.isFinite(rot.y)) {
        yawDeg = normalizeYawDeg(rot.y);
      }
    } catch {
      yawDeg = 0;
    }
  }

  // forward/rightは3Dモデルへ渡すyawDegと厳密に同じ角度から生成してズレを防止
  const yawRad = (yawDeg * Math.PI) / 180;
  const forward = { x: -Math.sin(yawRad), y: 0, z: Math.cos(yawRad) };
  const right = { x: -forward.z, y: 0, z: forward.x };
  return { yawDeg, forward, right };
}

/**
 * 水平方向（XZ平面）の単位ベクトルを計算します
 */
function getFlatForwardVector(viewDir) {
  const len = Math.hypot(viewDir.x, viewDir.z) || 1;
  return { x: viewDir.x / len, y: 0, z: viewDir.z / len };
}

/**
 * 初期向き（initialRotation）付きで3Dモデルエンティティを正面向きに召喚します
 */
function spawnVfxEntity(dim, entityId, loc, yawDeg) {
  const normYaw = normalizeYawDeg(yawDeg);
  let entity;
  try {
    entity = dim.spawnEntity(entityId, loc, { initialRotation: normYaw });
  } catch {
    entity = dim.spawnEntity(entityId, loc);
  }
  if (entity && entity.id) {
    activeVfxIds.add(entity.id);
  }
  alignVfxEntity(entity, loc, normYaw);
  return entity;
}

/**
 * 3Dモデルエンティティを管理集合から外しつつ、残像なしで即消去します
 */
function removeVfxEntitySafe(entity) {
  if (!entity) return;
  try {
    if (entity.id) activeVfxIds.delete(entity.id);
  } catch {
    // 無視
  }
  try {
    if (!entity.isValid()) return;
  } catch {
    return;
  }
  try {
    entity.triggerEvent("elemental:despawn");
  } catch {
    // 非対応時は通常のremoveで消去
  }
  try {
    entity.remove();
  } catch {
    // 既に消去済みなら無視
  }
}

/**
 * 厳密に本アドオンの3D技エンティティ（アイテム・矢・XP等は除外）かを判定します
 */
function isElementalVfxModelEntity(entity) {
  if (!entity) return false;
  try {
    const tid = entity.typeId;
    if (
      tid === DUMMY_ENTITY_ID ||
      tid === SCARECROW_ENTITY_ID ||
      tid === RAID_BOSS_ENTITY_ID ||
      tid === RANKING_ENTITY_ID ||
      tid === LABEL_PVP_ENTITY_ID ||
      tid === LABEL_1V1_ENTITY_ID ||
      tid === LABEL_2V2_ENTITY_ID ||
      tid === LABEL_KIT_ENTITY_ID ||
      tid === LABEL_LANGUAGE_ENTITY_ID ||
      tid === LABEL_COSMETIC_ENTITY_ID ||
      tid === LABEL_KITINFO_ENTITY_ID ||
      tid === LABEL_BACK_ENTITY_ID ||
      tid === STATUE_PVP_ENTITY_ID ||
      tid === STATUE_1V1_ENTITY_ID ||
      tid === STATUE_2V2_ENTITY_ID ||
      tid === STATUE_KIT_ENTITY_ID ||
      tid === STATUE_LANGUAGE_ENTITY_ID ||
      tid === STATUE_COSMETIC_ENTITY_ID ||
      tid === STATUE_KITINFO_ENTITY_ID ||
      tid === STATUE_BACK_ENTITY_ID
    ) {
      return false;
    }
    if (typeof tid === "string" && (ALL_VFX_ENTITY_IDS.has(tid) || tid.startsWith("elemental:"))) {
      return true;
    }
    const fam = entity.getComponent("minecraft:type_family");
    if (fam && typeof fam.hasTypeFamily === "function" && fam.hasTypeFamily("elemental_vfx")) {
      return true;
    }
  } catch {
    // 無視
  }
  return false;
}

/**
 * 指定ディメンションに残った再生中でない透明な3D技エンティティを一括消去します
 */
function cleanupOrphanVfxEntities(dim) {
  if (!dim) return;
  try {
    const entities = dim.getEntities({ families: ["elemental_vfx"] });
    for (const ent of entities) {
      if (!ent || !ent.isValid()) continue;
      if (!activeVfxIds.has(ent.id)) {
        removeVfxEntitySafe(ent);
      }
    }
  } catch {
    // 未ロードディメンション等は無視
  }
}

function cleanupAllDimensionsOrphanVfx(activePlayers = null) {
  if (Array.isArray(activePlayers)) {
    const seen = new Set();
    for (const p of activePlayers) {
      if (!p || !p.isValid() || !p.dimension) continue;
      const dimId = p.dimension.id;
      if (seen.has(dimId)) continue;
      seen.add(dimId);
      cleanupOrphanVfxEntities(p.dimension);
    }
    return;
  }
  for (const dimId of ["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]) {
    try {
      cleanupOrphanVfxEntities(world.getDimension(dimId));
    } catch {
      // 無視
    }
  }
}

/**
 * pvp / 1v1 タグ付き防具立ての破壊防止・装備バックアップ・自動復元
 */
const protectedStandMap = new Map();
const recentProtectedStandDrops = [];
const EQUIP_SLOT_NAMES = ["Head", "Chest", "Legs", "Feet", "Mainhand", "Offhand"];

function isProtectedArmorStand(entity) {
  if (!entity || entity.typeId !== "minecraft:armor_stand") return false;
  try {
    if (entity.isValid()) {
      if (
        entity.hasTag("pvp") ||
        entity.hasTag("1v1") ||
        entity.hasTag("2v2") ||
        entity.hasTag("kit") ||
        entity.hasTag("language") ||
        entity.hasTag("cosmetic") ||
        entity.hasTag("kitinfo") ||
        entity.hasTag("back")
      ) {
        return true;
      }
    }
  } catch {
    // 破壊直後はキャッシュ側で判定
  }
  try {
    return protectedStandMap.has(entity.id);
  } catch {
    return false;
  }
}

function markProtectedStandDropGuard(dimId, loc, durationMs = 2500) {
  const now = Date.now();
  for (let i = recentProtectedStandDrops.length - 1; i >= 0; i--) {
    if (now >= recentProtectedStandDrops[i].until) {
      recentProtectedStandDrops.splice(i, 1);
    }
  }
  recentProtectedStandDrops.push({
    dimId,
    x: loc.x,
    y: loc.y,
    z: loc.z,
    until: now + durationMs,
  });
}

function isNearRecentProtectedStandDrop(dim, loc) {
  if (!dim || !loc) return false;
  const now = Date.now();
  for (let i = recentProtectedStandDrops.length - 1; i >= 0; i--) {
    const g = recentProtectedStandDrops[i];
    if (now >= g.until) {
      recentProtectedStandDrops.splice(i, 1);
      continue;
    }
    if (g.dimId !== dim.id) continue;
    const dx = loc.x - g.x;
    const dy = loc.y - g.y;
    const dz = loc.z - g.z;
    if (dx * dx + dy * dy + dz * dz <= 9.0) return true;
  }
  return false;
}

function cleanupDroppedStandItemsNear(dim, loc) {
  try {
    const items = dim.getEntities({ type: "minecraft:item", location: loc, maxDistance: 3.0 });
    for (const it of items) {
      if (!it || !it.isValid()) continue;
      const ic = it.getComponent("minecraft:item");
      if (ic && ic.itemStack && ic.itemStack.typeId === "minecraft:armor_stand") {
        it.remove();
      }
    }
  } catch {
    // 無視
  }
}

function snapshotArmorStand(stand) {
  if (!stand || !stand.isValid() || stand.typeId !== "minecraft:armor_stand") return null;
  try {
    const equip = {};
    try {
      const eqComp = stand.getComponent("minecraft:equippable");
      if (eqComp) {
        for (const slotName of EQUIP_SLOT_NAMES) {
          const item = eqComp.getEquipment(slotName);
          if (item && typeof item.clone === "function") {
            equip[slotName] = item.clone();
          }
        }
      }
    } catch {
      // 無視
    }
    return {
      dimId: stand.dimension.id,
      x: stand.location.x,
      y: stand.location.y,
      z: stand.location.z,
      rot: stand.getRotation ? stand.getRotation() : { x: 0, y: 0 },
      tags: stand.getTags ? stand.getTags() : [],
      nameTag: typeof stand.nameTag === "string" ? stand.nameTag : "",
      equip,
    };
  } catch {
    return null;
  }
}

function restoreArmorStandFromSnapshot(snap, dimOverride = null) {
  if (!snap) return null;
  let dim = dimOverride;
  if (!dim) {
    try {
      dim = world.getDimension(snap.dimId);
    } catch {
      return null;
    }
  }
  try {
    if (!dim.getBlock({ x: Math.floor(snap.x), y: Math.floor(snap.y), z: Math.floor(snap.z) })) {
      return null;
    }
  } catch {
    return null;
  }
  markProtectedStandDropGuard(dim.id, snap, 2500);
  cleanupDroppedStandItemsNear(dim, snap);
  try {
    const restored = dim.spawnEntity("minecraft:armor_stand", { x: snap.x, y: snap.y, z: snap.z });
    try {
      if (snap.rot && typeof restored.setRotation === "function") {
        restored.setRotation(snap.rot);
      }
    } catch {
      // 無視
    }
    try {
      if (snap.nameTag) restored.nameTag = snap.nameTag;
    } catch {
      // 無視
    }
    if (Array.isArray(snap.tags)) {
      for (const tg of snap.tags) {
        try {
          restored.addTag(tg);
        } catch {
          // 無視
        }
      }
    }
    try {
      const eqComp = restored.getComponent("minecraft:equippable");
      if (eqComp && snap.equip) {
        for (const [slotName, item] of Object.entries(snap.equip)) {
          if (item && typeof item.clone === "function") {
            eqComp.setEquipment(slotName, item.clone());
          }
        }
      }
    } catch {
      // 無視
    }
    protectedStandMap.set(restored.id, snap);
    return restored;
  } catch {
    return null;
  }
}

function protectArmorStandNow(stand) {
  if (!stand || stand.typeId !== "minecraft:armor_stand") return;
  let standId = null;
  try {
    standId = stand.id;
  } catch {
    return;
  }
  if (!standId) return;
  let snap = protectedStandMap.get(standId) || null;
  if (stand.isValid()) {
    const fresh = snapshotArmorStand(stand);
    if (fresh) {
      snap = fresh;
      protectedStandMap.set(standId, snap);
    }
    markProtectedStandDropGuard(stand.dimension.id, stand.location, 2500);
    try {
      const hp = stand.getComponent("minecraft:health");
      if (hp && hp.currentValue < hp.effectiveMax) {
        hp.setCurrentValue(hp.effectiveMax);
      }
    } catch {
      // 無視
    }
    if (snap) {
      try {
        stand.teleport(
          { x: snap.x, y: snap.y, z: snap.z },
          { dimension: stand.dimension, rotation: snap.rot }
        );
      } catch {
        // 無視
      }
    }
  }
  if (!snap) return;
  const savedSnap = snap;
  system.runTimeout(() => {
    try {
      const dim = world.getDimension(savedSnap.dimId);
      cleanupDroppedStandItemsNear(dim, savedSnap);
      if (!stand.isValid()) {
        if (protectedStandMap.has(standId)) {
          protectedStandMap.delete(standId);
          restoreArmorStandFromSnapshot(savedSnap, dim);
        }
      } else {
        const hp = stand.getComponent("minecraft:health");
        if (hp && hp.currentValue < hp.effectiveMax) {
          hp.setCurrentValue(hp.effectiveMax);
        }
      }
    } catch {
      // 無視
    }
  }, 2);
}

/**
 * pvp / 1v1 タグ付きの防具立てを走査し、頭上に発光3D浮き文字エンティティを自動同期します
 * （既存エンティティを再利用し、防具立ての保護スナップショット更新・削除防止も実施）
 */
function syncArmorStandFloatingLabels(allPlayers) {
  const dims = [];
  const seenDimIds = new Set();
  if (Array.isArray(allPlayers)) {
    for (const p of allPlayers) {
      if (!p || !p.isValid() || !p.dimension) continue;
      try {
        const dimId = p.dimension.id;
        if (!seenDimIds.has(dimId)) {
          seenDimIds.add(dimId);
          dims.push(p.dimension);
        }
      } catch {
        // 無視
      }
    }
  }
  if (!seenDimIds.has("minecraft:overworld")) {
    try {
      dims.push(world.getDimension("minecraft:overworld"));
    } catch {
      // 無視
    }
  }

  for (const dim of dims) {
    let stands = [];
    try {
      stands = dim.getEntities({ type: "minecraft:armor_stand" });
    } catch {
      continue;
    }

    const aliveProtectedIds = new Set();
    const aliveUnprotectedIds = new Set();
    const npcEntries = [];

    const pushStandEntries = (standId, loc, yaw, tagFlags) => {
      const safeYaw = Number.isFinite(yaw) ? yaw : 0;
      const rad = (safeYaw * Math.PI) / 180;
      const rightX = Math.cos(rad);
      const rightZ = Math.sin(rad);
      const defs = [];
      if (tagFlags.kit) defs.push({ statueType: STATUE_KIT_ENTITY_ID, labelType: LABEL_KIT_ENTITY_ID });
      if (tagFlags.kitinfo) defs.push({ statueType: STATUE_KITINFO_ENTITY_ID, labelType: LABEL_KITINFO_ENTITY_ID });
      if (tagFlags.back) defs.push({ statueType: STATUE_BACK_ENTITY_ID, labelType: LABEL_BACK_ENTITY_ID });
      if (tagFlags.cosmetic) defs.push({ statueType: STATUE_COSMETIC_ENTITY_ID, labelType: LABEL_COSMETIC_ENTITY_ID });
      if (tagFlags.language) defs.push({ statueType: STATUE_LANGUAGE_ENTITY_ID, labelType: LABEL_LANGUAGE_ENTITY_ID });
      if (tagFlags.twoVTwo) defs.push({ statueType: STATUE_2V2_ENTITY_ID, labelType: LABEL_2V2_ENTITY_ID });
      if (tagFlags.oneVOne) defs.push({ statueType: STATUE_1V1_ENTITY_ID, labelType: LABEL_1V1_ENTITY_ID });
      if (tagFlags.pvp) defs.push({ statueType: STATUE_PVP_ENTITY_ID, labelType: LABEL_PVP_ENTITY_ID });
      const count = defs.length;
      if (count === 0) return;
      for (let i = 0; i < count; i++) {
        const offset = (i - (count - 1) / 2) * MIN_NPC_SEPARATION;
        npcEntries.push({
          standId,
          statueType: defs[i].statueType,
          labelType: defs[i].labelType,
          x: loc.x + rightX * offset,
          y: loc.y,
          z: loc.z + rightZ * offset,
          yaw: safeYaw,
        });
      }
    };

    for (const stand of stands) {
      if (!stand || !stand.isValid()) continue;
      const tagFlags = { pvp: false, oneVOne: false, twoVTwo: false, kit: false, language: false, cosmetic: false, kitinfo: false, back: false };
      try {
        tagFlags.pvp = stand.hasTag("pvp");
        tagFlags.oneVOne = stand.hasTag("1v1");
        tagFlags.twoVTwo = stand.hasTag("2v2");
        tagFlags.kit = stand.hasTag("kit");
        tagFlags.language = stand.hasTag("language");
        tagFlags.cosmetic = stand.hasTag("cosmetic");
        tagFlags.kitinfo = stand.hasTag("kitinfo");
        tagFlags.back = stand.hasTag("back");
      } catch {
        continue;
      }
      if (!tagFlags.pvp && !tagFlags.oneVOne && !tagFlags.twoVTwo && !tagFlags.kit && !tagFlags.language && !tagFlags.cosmetic && !tagFlags.kitinfo && !tagFlags.back) {
        aliveUnprotectedIds.add(stand.id);
        continue;
      }
      aliveProtectedIds.add(stand.id);
      const snap = snapshotArmorStand(stand);
      if (snap) protectedStandMap.set(stand.id, snap);

      // 元の木の防具立てを非表示にして大型3D人型モデルだけを見せる（当たり判定・タグはそのまま維持）
      try {
        const inv = stand.getEffect("invisibility");
        if (!inv || inv.duration < 200) {
          stand.addEffect("invisibility", 20 * 600, { amplifier: 0, showParticles: false });
        }
      } catch {
        // 無視
      }

      let standYaw = 0;
      try {
        const rot = stand.getRotation();
        if (rot && typeof rot.y === "number") standYaw = rot.y;
      } catch {
        standYaw = 0;
      }
      pushStandEntries(stand.id, stand.location, standYaw, tagFlags);
    }

    // タグが外された防具立ては保護解除し、ロード済みチャンク内で消えたものは即復元
    for (const [trackedId, snap] of Array.from(protectedStandMap.entries())) {
      if (snap.dimId !== dim.id) continue;
      if (aliveUnprotectedIds.has(trackedId)) {
        protectedStandMap.delete(trackedId);
        continue;
      }
      if (!aliveProtectedIds.has(trackedId)) {
        const restored = restoreArmorStandFromSnapshot(snap, dim);
        if (restored) {
          protectedStandMap.delete(trackedId);
          try {
            restored.addEffect("invisibility", 20 * 600, { amplifier: 0, showParticles: false });
          } catch {}
          const stags = Array.isArray(snap.tags) ? snap.tags : [];
          const rFlags = {
            pvp: stags.includes("pvp"),
            oneVOne: stags.includes("1v1"),
            twoVTwo: stags.includes("2v2"),
            kit: stags.includes("kit"),
            language: stags.includes("language"),
            cosmetic: stags.includes("cosmetic"),
            kitinfo: stags.includes("kitinfo"),
            back: stags.includes("back"),
          };
          let rYaw = 0;
          try {
            const rRot = restored.getRotation();
            if (rRot && typeof rRot.y === "number") rYaw = rRot.y;
          } catch {}
          if (rFlags.pvp || rFlags.oneVOne || rFlags.twoVTwo || rFlags.kit || rFlags.language || rFlags.cosmetic || rFlags.kitinfo || rFlags.back) {
            pushStandEntries(restored.id, restored.location, rYaw, rFlags);
          }
        }
      }
    }

    // 近接した防具立ての大型3Dモデル＆大型文字同士が絶対に被らないよう水平間隔を自動補正
    for (let iter = 0; iter < 8; iter++) {
      let moved = false;
      for (let i = 0; i < npcEntries.length; i++) {
        for (let j = i + 1; j < npcEntries.length; j++) {
          const a = npcEntries[i];
          const b = npcEntries[j];
          if (Math.abs(a.y - b.y) >= 4.5) continue;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const dist = Math.hypot(dx, dz);
          if (dist < MIN_NPC_SEPARATION) {
            const push = (MIN_NPC_SEPARATION - dist) * 0.5 + 0.01;
            const nx = dist > 0.001 ? dx / dist : 1;
            const nz = dist > 0.001 ? dz / dist : 0;
            a.x -= nx * push;
            a.z -= nz * push;
            b.x += nx * push;
            b.z += nz * push;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }

    const targets = [];
    for (const e of npcEntries) {
      targets.push({
        typeId: e.statueType,
        standId: e.standId,
        isStatue: true,
        x: e.x,
        y: e.y,
        z: e.z,
        yaw: e.yaw,
      });
      targets.push({
        typeId: e.labelType,
        standId: e.standId,
        isStatue: false,
        x: e.x,
        y: e.y + LABEL_OFFSET_Y,
        z: e.z,
        yaw: 0,
      });
    }

    const poolByType = new Map();
    const allManagedTypes = [
      STATUE_PVP_ENTITY_ID,
      STATUE_1V1_ENTITY_ID,
      STATUE_2V2_ENTITY_ID,
      STATUE_KIT_ENTITY_ID,
      STATUE_LANGUAGE_ENTITY_ID,
      STATUE_COSMETIC_ENTITY_ID,
      STATUE_KITINFO_ENTITY_ID,
      STATUE_BACK_ENTITY_ID,
      LABEL_PVP_ENTITY_ID,
      LABEL_1V1_ENTITY_ID,
      LABEL_2V2_ENTITY_ID,
      LABEL_KIT_ENTITY_ID,
      LABEL_LANGUAGE_ENTITY_ID,
      LABEL_COSMETIC_ENTITY_ID,
      LABEL_KITINFO_ENTITY_ID,
      LABEL_BACK_ENTITY_ID,
    ];
    for (const managedType of allManagedTypes) {
      let existing = [];
      try {
        existing = dim.getEntities({ type: managedType });
      } catch {
        existing = [];
      }
      poolByType.set(managedType, existing);
    }

    const claimedIds = new Set();

    for (const target of targets) {
      const candidates = poolByType.get(target.typeId) || [];
      let best = null;
      let bestDistSq = 16.0; // 4.0ブロック以内なら同一防具立ての既存モデルとして再利用
      for (const ent of candidates) {
        if (!ent || !ent.isValid() || claimedIds.has(ent.id)) continue;
        if (target.isStatue && statueToStandMap.get(ent.id) === target.standId) {
          best = ent;
          bestDistSq = 0;
          try {
            const el = ent.location;
            bestDistSq = (el.x - target.x) ** 2 + (el.y - target.y) ** 2 + (el.z - target.z) ** 2;
          } catch {}
          break;
        }
        try {
          const el = ent.location;
          const dx = el.x - target.x;
          const dy = el.y - target.y;
          const dz = el.z - target.z;
          const dSq = dx * dx + dy * dy + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            best = ent;
          }
        } catch {
          // 無視
        }
      }

      if (best) {
        claimedIds.add(best.id);
        if (target.isStatue) {
          statueToStandMap.set(best.id, target.standId);
        }
        if (bestDistSq > 0.04) {
          try {
            const tpOpts = target.isStatue
              ? { dimension: dim, rotation: { x: 0, y: target.yaw } }
              : { dimension: dim };
            best.teleport({ x: target.x, y: target.y, z: target.z }, tpOpts);
          } catch {
            // 無視
          }
        } else if (target.isStatue) {
          try {
            const curRot = best.getRotation();
            if (!curRot || Math.abs(curRot.y - target.yaw) > 2) {
              best.setRotation({ x: 0, y: target.yaw });
            }
          } catch {
            // 無視
          }
        }
      } else {
        try {
          const spawned = dim.spawnEntity(target.typeId, { x: target.x, y: target.y, z: target.z });
          if (spawned && spawned.id) {
            claimedIds.add(spawned.id);
            if (target.isStatue) {
              statueToStandMap.set(spawned.id, target.standId);
              try {
                spawned.setRotation({ x: 0, y: target.yaw });
              } catch {}
            }
          }
        } catch {
          // 未ロードチャンク等は次回再試行
        }
      }
    }

    // 対応する防具立てが無くなった余剰モデル・ラベルを掃除
    for (const [, candidates] of poolByType) {
      for (const ent of candidates) {
        if (!ent || !ent.isValid() || claimedIds.has(ent.id)) continue;
        statueToStandMap.delete(ent.id);
        try {
          ent.triggerEvent("elemental:despawn");
        } catch {
          try {
            ent.remove();
          } catch {
            // 無視
          }
        }
      }
    }
  }
}

/**
 * 3Dモデルエンティティの位置と水平向き（-Z正面）を確実に揃えます
 */
function alignVfxEntity(entity, loc, yawDeg) {
  if (!entity || !entity.isValid()) return;
  const normYaw = normalizeYawDeg(yawDeg);
  try {
    entity.teleport(loc, { rotation: { x: 0, y: normYaw }, keepVelocity: false });
  } catch {
    try {
      entity.teleport(loc, { rotation: { x: 0, y: normYaw } });
    } catch {
      try {
        const rad = (normYaw * Math.PI) / 180;
        entity.teleport(loc, {
          facingLocation: {
            x: loc.x - Math.sin(rad) * 10,
            y: loc.y,
            z: loc.z + Math.cos(rad) * 10,
          },
        });
      } catch {
        // 無視
      }
    }
  }
  try {
    entity.setRotation({ x: 0, y: normYaw });
  } catch {
    // 無視
  }
}

/**
 * 3Dモデルの実際の見た目と同じ「回転付きボックス（OBB）」で
 * ターゲットが当たり判定の中に入っているか厳密に判定します
 *
 * @param {object} targetPos ターゲットの中心座標
 * @param {object} boxCenter 3Dモデルの現在の中心座標
 * @param {object} forward   技が進む正面方向の単位ベクトル
 * @param {object} right     技の右方向の単位ベクトル
 * @param {object} hitbox    { width, height, depth }（単位：ブロック）
 * @returns {boolean}        当たっていれば true
 */
function isInsideOrientedHitbox(targetPos, boxCenter, forward, right, hitbox) {
  const dx = targetPos.x - boxCenter.x;
  const dy = targetPos.y - boxCenter.y;
  const dz = targetPos.z - boxCenter.z;

  // ローカル座標（左右 / 上下 / 前後）へ射影
  const localX = dx * right.x + dz * right.z;
  const localY = dy;
  const localZ = dx * forward.x + dz * forward.z;

  // プレイヤー本体の太さ（半径約0.3ブロック）と胴体高さを最小限だけ考慮した厳密チェック
  const halfW = hitbox.width * 0.5 + 0.3;
  const halfH = hitbox.height * 0.5 + 0.45;
  const halfD = hitbox.depth * 0.5 + 0.3;

  return (
    Math.abs(localX) <= halfW &&
    Math.abs(localY) <= halfH &&
    Math.abs(localZ) <= halfD
  );
}

/**
 * 3Dプレビューと同一の軌道データ（hitboxTrack）から現在progressの座標・倍率・有効判定を補間します
 */
function sampleHitboxTrack(cfg, progress) {
  const track = cfg.hitboxTrack;
  if (!track || track.length === 0) {
    return {
      x: 0,
      y: cfg.hitbox.centerY,
      z: cfg.hitbox.offsetForward + cfg.travelDistance * easeOutCubic(progress),
      scale: 1,
      active: true,
    };
  }
  const p = Math.max(0, Math.min(1, progress));
  if (p <= track[0].t) return track[0];
  const last = track[track.length - 1];
  if (p >= last.t) return last;
  for (let i = 0; i < track.length - 1; i++) {
    const a = track[i];
    const b = track[i + 1];
    if (p >= a.t && p <= b.t) {
      const span = b.t - a.t || 1;
      const f = (p - a.t) / span;
      const out = {
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        z: a.z + (b.z - a.z) * f,
        scale: a.scale + (b.scale - a.scale) * f,
        active: f < 0.5 ? a.active : b.active,
      };
      if (typeof a.w === "number" && typeof b.w === "number") {
        out.w = a.w + (b.w - a.w) * f;
        out.h = a.h + (b.h - a.h) * f;
        out.d = a.d + (b.d - a.d) * f;
      }
      return out;
    }
  }
  return last;
}

/**
 * イージング関数（急激すぎず、目で追える滑らかな動きにする）
 */
function easeOutCubic(t) {
  const x = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(t) {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * 技の3Dモデル（VFXエンティティ）かどうかを厳密に判定します
 * （これが攻撃・ノックバック・浮遊の対象になるとモデルが空中へ飛んでしまうため完全除外！）
 */
function isVfxEntity(entity) {
  if (!entity) return false;
  const tid = entity.typeId;
  if (tid === DUMMY_ENTITY_ID || tid === SCARECROW_ENTITY_ID || tid === RAID_BOSS_ENTITY_ID) return false;
  if (
    tid === RANKING_ENTITY_ID ||
    tid === LABEL_PVP_ENTITY_ID ||
    tid === LABEL_1V1_ENTITY_ID ||
    tid === LABEL_2V2_ENTITY_ID ||
    tid === LABEL_KIT_ENTITY_ID ||
    tid === LABEL_LANGUAGE_ENTITY_ID ||
    tid === LABEL_COSMETIC_ENTITY_ID ||
    tid === LABEL_KITINFO_ENTITY_ID ||
    tid === LABEL_BACK_ENTITY_ID ||
    tid === STATUE_PVP_ENTITY_ID ||
    tid === STATUE_1V1_ENTITY_ID ||
    tid === STATUE_2V2_ENTITY_ID ||
    tid === STATUE_KIT_ENTITY_ID ||
    tid === STATUE_LANGUAGE_ENTITY_ID ||
    tid === STATUE_COSMETIC_ENTITY_ID ||
    tid === STATUE_KITINFO_ENTITY_ID ||
    tid === STATUE_BACK_ENTITY_ID
  ) {
    return true;
  }
  if (typeof tid === "string") {
    if (ALL_VFX_ENTITY_IDS.has(tid) || tid.startsWith("elemental:")) return true;
    if (tid === "minecraft:item" || tid === "minecraft:xp_orb" || tid === "minecraft:arrow") return true;
  }
  try {
    const fam = entity.getComponent("minecraft:type_family");
    if (fam && typeof fam.hasTypeFamily === "function") {
      if (fam.hasTypeFamily("elemental_vfx") || fam.hasTypeFamily("inanimate")) {
        return true;
      }
    }
  } catch {
    // 無視
  }
  return false;
}

function isValidCombatTarget(entity, selfId) {
  if (!entity || !entity.isValid()) return false;
  if (entity.id === selfId) return false;
  if (entity.typeId === "minecraft:player") {
    if (arePlayersSameTwoVTwoTeam(selfId, entity.id)) return false;
    if (isPlayerSpectatingTwoVTwo(entity.id) || isPlayerSpectatingTwoVTwo(selfId)) return false;
  }
  return !isVfxEntity(entity);
}

/**
 * 共通アクション補助（各属性の個性を安全に実行するためのユーティリティ）
 */
function applyEffectSafe(entity, effectId, durationSec, amplifier = 0) {
  if (!entity || !entity.isValid() || isVfxEntity(entity) || !effectId || durationSec <= 0) return;
  // 全プレイヤー常時付与の弱体化Lv255（無限）を上書きしない
  if (effectId === "weakness" && entity.typeId === "minecraft:player") return;
  try {
    entity.addEffect(effectId, Math.max(1, Math.round(durationSec * 20)), {
      amplifier: Math.max(0, Math.round(amplifier)),
      showParticles: false,
    });
  } catch {
    // 非対応エフェクトでも処理を止めない
  }
}

function applyBurnSafe(entity, seconds) {
  if (!entity || !entity.isValid() || isVfxEntity(entity) || seconds <= 0) return;
  try {
    entity.setOnFire(seconds, true);
  } catch {
    // 無視
  }
}

function healEntityHp(entity, amount) {
  if (!entity || !entity.isValid() || isVfxEntity(entity) || amount <= 0) return;
  try {
    const hp = entity.getComponent("minecraft:health");
    if (hp && typeof hp.currentValue === "number" && typeof hp.effectiveMax === "number") {
      hp.setCurrentValue(Math.min(hp.effectiveMax, hp.currentValue + amount));
      return;
    }
  } catch {
    // フォールバック
  }
  applyEffectSafe(entity, "instant_health", 0.1, 0);
}

function applyImpulseSafe(entity, dirX, dirZ, strengthH, strengthV) {
  if (!entity || !entity.isValid() || isVfxEntity(entity)) return;
  const len = Math.hypot(dirX, dirZ);
  const nx = len > 0.001 ? dirX / len : 0;
  const nz = len > 0.001 ? dirZ / len : 0;
  const kbMult = activeWorldEvent && activeWorldEvent.id === "chaos_kb" ? 2.5 : 1.0;
  const vMult = activeWorldEvent && activeWorldEvent.id === "chaos_kb" && strengthV > 0 ? 1.45 : 1.0;
  try {
    entity.applyKnockback(nx, nz, strengthH * kbMult, strengthV * vMult);
  } catch {
    // ノックバック非対応エンティティは無視
  }
}

function pullTowardPoint(target, center, strengthH, liftV) {
  if (!target || !target.isValid() || isVfxEntity(target)) return;
  const dx = center.x - target.location.x;
  const dz = center.z - target.location.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.35) {
    if (liftV > 0) applyImpulseSafe(target, 0, 0, 0, liftV);
    return;
  }
  applyImpulseSafe(target, dx, dz, Math.min(strengthH, dist * 0.55), liftV);
}

function playSoundSafe(dim, soundId, loc, volume = 0.8, pitch = 1.0) {
  try {
    dim.playSound(soundId, loc, { volume, pitch });
  } catch {
    // 未対応サウンドでも処理を止めない
  }
}

/**
 * 属性ごとの既存マイクラ効果音セット（charge / skillCast / ultRelease / hit / swing）を再生します
 */
function playElementSound(dim, element, phase, loc, volScale = 1.0) {
  const pack = ELEMENT_SOUNDS[element];
  if (!pack) return;
  const entries = pack[phase];
  if (!entries) return;
  for (const [soundId, volume, pitch] of entries) {
    playSoundSafe(dim, soundId, loc, volume * volScale, pitch);
  }
}

/**
 * 一部ウルト中だけ自動で3人称視点へ切り替え、終了時は必ず元の視点へ戻します
 */
function setThirdPersonCamera(player, enabled, forceClear = false) {
  if (!player || !player.isValid()) return;
  if (enabled) {
    cameraOverridePlayers.add(player.id);
    try {
      player.runCommandAsync("camera @s set minecraft:third_person").catch(() => {});
    } catch {
      // 未対応環境ではそのまま継続
    }
  } else if (forceClear || cameraOverridePlayers.has(player.id)) {
    cameraOverridePlayers.delete(player.id);
    try {
      player.runCommandAsync("camera @s clear").catch(() => {});
    } catch {
      // 無視
    }
  }
}

function recordAttacker(target, attacker) {
  if (
    !target ||
    !attacker ||
    target.typeId !== "minecraft:player" ||
    attacker.typeId !== "minecraft:player" ||
    target.id === attacker.id
  ) {
    return;
  }
  if (arePlayersSameTwoVTwoTeam(attacker.id, target.id)) return;
  if (isPlayerSpectatingTwoVTwo(attacker.id) || isPlayerSpectatingTwoVTwo(target.id)) return;
  lastAttackerMap.set(target.id, { attackerId: attacker.id, at: Date.now() });
  if (attacker && attacker.typeId === "minecraft:player") {
    lastDealtDamageAtMap.set(attacker.id, Date.now());
  }
}

function fullHealPlayer(player) {
  if (!player || !player.isValid()) return;
  try {
    const hp = player.getComponent("minecraft:health");
    if (hp) {
      if (typeof hp.resetToMaxValue === "function") {
        hp.resetToMaxValue();
        return;
      }
      if (typeof hp.effectiveMax === "number") {
        hp.setCurrentValue(hp.effectiveMax);
        return;
      }
    }
  } catch {
    // フォールバック
  }
  applyEffectSafe(player, "instant_health", 0.2, 10);
}

function formatHpSummary(curHp, maxHp) {
  const safeMax = Math.max(1, Math.round(maxHp));
  const safeCur = Math.max(0, Math.min(safeMax, curHp));
  const curHpInt = Math.round(safeCur * 10) / 10;
  const curHpText = Number.isInteger(curHpInt) ? String(curHpInt) : (Math.round(safeCur * 2) / 2).toFixed(1);
  const curHearts = (Math.round(safeCur) / 2).toFixed(1).replace(/\\.0$/, "");
  const maxHearts = (safeMax / 2).toFixed(1).replace(/\\.0$/, "");
  return {
    hearts: "♥ " + curHearts + "/" + maxHearts,
    hp: curHpText + "/" + safeMax + " HP",
  };
}

/**
 * 致死ダメージを Bedrock の死亡パケット発生前に横取りし、
 * 死体ポーズ／ネームタグ沈下／操作不能／当たり判定消失の同期ズレを根本回避する仮想デス処理。
 */
function dealFinalDamageOrVirtualDeath(target, amount, attacker = null, cause = "entityAttack") {
  if (!target || !target.isValid() || isVfxEntity(target) || amount <= 0) return;

  let scaledAmount = amount;
  if (attacker && attacker.typeId === "minecraft:player" && attacker.id !== target.id) {
    if (isPlayerSpectatingTwoVTwo(attacker.id)) return;
    if (target.typeId === "minecraft:player" && (arePlayersSameTwoVTwoTeam(attacker.id, target.id) || isPlayerSpectatingTwoVTwo(target.id))) {
      return;
    }
    scaledAmount *= getAwakeningDmgMult(attacker.id);
    if (target.typeId === RAID_BOSS_ENTITY_ID) {
      grantAwakeningXp(attacker, 10);
      raidBossDamageMap.set(attacker.id, (raidBossDamageMap.get(attacker.id) ?? 0) + scaledAmount);
    }
  }
  if (target.typeId === "minecraft:player") {
    if (!isEntityAlive(target)) return;
    let inLobby = false;
    try {
      inLobby = target.hasTag("lobby");
    } catch {
      inLobby = false;
    }
    if (inLobby || isPlayerProtectedInOneVOnePhase(target.id) || isPlayerProtectedInTwoVTwoPhase(target.id)) return;
    if (attacker && attacker.typeId === "minecraft:player" && attacker.id !== target.id) {
      grantAwakeningXp(attacker, 8);
    }
    if (
      activeWorldEvent &&
      activeWorldEvent.id === "bounty_madness" &&
      attacker &&
      attacker.typeId === "minecraft:player" &&
      attacker.id !== target.id
    ) {
      scaledAmount *= 1.35;
    }
    if (
      activeWorldEvent &&
      activeWorldEvent.id === "vampire_night" &&
      attacker &&
      attacker.typeId === "minecraft:player" &&
      attacker.id !== target.id &&
      isEntityAlive(attacker)
    ) {
      healEntityHp(attacker, 1.5);
    }

    let effectiveDmg = scaledAmount;
    try {
      const resEff = target.getEffect("resistance");
      if (resEff) {
        if (resEff.amplifier >= 4) return;
        effectiveDmg *= Math.max(0.2, 1 - 0.2 * (resEff.amplifier + 1));
      }
    } catch {}

    let absBuffer = 0;
    try {
      const absEff = target.getEffect("absorption");
      if (absEff) {
        absBuffer = Math.max(0, (absEff.amplifier + 1) * 4);
      }
    } catch {}

    try {
      const hp = target.getComponent("minecraft:health");
      if (hp && typeof hp.currentValue === "number") {
        if (hp.currentValue <= 0 || effectiveDmg >= hp.currentValue + absBuffer) {
          handleVirtualPlayerDeath(target, attacker);
          return;
        }
      }
    } catch {}
  }

  try {
    target.applyDamage(scaledAmount, {
      damagingEntity: attacker && attacker.isValid() ? attacker : undefined,
      cause,
    });
  } catch {
    // 無視
  }
}

function applyDamageSafe(target, amount, attacker, explicitElement = null) {
  if (!target || !target.isValid() || isVfxEntity(target) || amount <= 0) return;
  if (attacker && attacker.typeId === "minecraft:player" && isPlayerSpectatingTwoVTwo(attacker.id)) return;
  if (target.typeId === "minecraft:player") {
    let inLobby = false;
    try {
      inLobby = target.hasTag("lobby");
    } catch {}
    if (inLobby || isPlayerProtectedInOneVOnePhase(target.id) || isPlayerProtectedInTwoVTwoPhase(target.id)) return;
    if (attacker && attacker.typeId === "minecraft:player" && arePlayersSameTwoVTwoTeam(attacker.id, target.id)) return;
  }
  interruptSneakHeal(attacker);
  recordAttacker(target, attacker);
  if (tryTriggerSneakParry(target, attacker)) {
    return;
  }
  interruptSneakHeal(target);
  const finalAmount = resolveElementalReaction(target, amount, attacker, explicitElement);
  dealFinalDamageOrVirtualDeath(target, finalAmount, attacker, "entityAttack");
  registerComboHit(attacker, target, false);
}

function handleVirtualPlayerDeath(victim, attacker = null) {
  if (!victim || !victim.isValid() || victim.typeId !== "minecraft:player") return;
  const victimId = victim.id;
  const now = Date.now();
  if (now - (virtualDeathCooldownMap.get(victimId) ?? 0) < 800) return;
  virtualDeathCooldownMap.set(victimId, now);

  playerDeathEpochMap.set(victimId, (playerDeathEpochMap.get(victimId) ?? 0) + 1);
  const victimStreak = killStreakMap.get(victimId) ?? 0;
  const lastHitAt = lastDealtDamageAtMap.get(victimId) ?? 0;
  const prevLastAttacker = lastAttackerMap.get(victimId);
  const activeOneVOneMatch = getOneVOneMatchForPlayer(victimId);
  const activeTwoVTwoMatch = getTwoVTwoMatchForPlayer(victimId);
  let victimPos = null;
  let victimDim = null;
  try {
    victimPos = { x: victim.location.x, y: victim.location.y, z: victim.location.z };
    victimDim = victim.dimension;
  } catch {}

  let killer = null;
  if (attacker && attacker.typeId === "minecraft:player" && attacker.id !== victimId && isEntityAlive(attacker)) {
    killer = attacker;
  } else if (prevLastAttacker && now - prevLastAttacker.at <= 10000) {
    for (const p of world.getAllPlayers()) {
      if (p.id === prevLastAttacker.attackerId && p.id !== victimId && isEntityAlive(p)) {
        killer = p;
        break;
      }
    }
  }

  let victimHasPvp = false;
  try {
    victimHasPvp = victim.hasTag("pvp");
  } catch {}

  clearPlayerCombatStateMaps(victimId);
  resetAwakeningXpBar(victim);
  pendingResetOnSpawn.delete(victimId);
  pendingClearRoleOnSpawn.delete(victimId);
  pendingPvpRespawnOnSpawn.delete(victimId);
  pendingOneVOneRespawnOnSpawn.delete(victimId);
  resetPlayerCooldowns(victimId);

  try {
    stripOtherRoleItems(victim, new Set());
  } catch {}
  clearTransientCombatEffects(victim);
  lockPlayerMovementAndJump(victim, false);
  setThirdPersonCamera(victim, false, true);
  try {
    if (typeof victim.clearVelocity === "function") victim.clearVelocity();
  } catch {}

  // キルされた側にも毎回30コイン付与
  const vLang = getPlayerLang(victim);
  grantCoins(victim, 30, tr(vLang, now - lastHitAt <= 10000 ? "reasonGoodFight" : "reasonJoin"));

  // ボットはロビーに待機せず、即座に新しい属性でPvPステージへ復帰！
  if (isBotPlayer(victim)) {
    try {
      if (victimDim && victimPos) {
        spawnCircleParticles(victimDim, { x: victimPos.x, y: victimPos.y + 0.9, z: victimPos.z }, 1.6, 10, "minecraft:critical_hit_emitter", 0.35);
        playSoundSafe(victimDim, "random.break", victimPos, 0.7, 0.85);
      }
    } catch {}
    respawnBotIntoPvp(victim);
    if (killer) {
      processPlayerKillRewards(victim, killer, victimStreak, activeOneVOneMatch, victimPos, victimDim, activeTwoVTwoMatch);
    }
    return;
  }

  if (activeTwoVTwoMatch && !activeTwoVTwoMatch.isSolo && activeTwoVTwoMatch.state !== "ending") {
    try {
      if (victimDim && victimPos) {
        spawnCircleParticles(victimDim, { x: victimPos.x, y: victimPos.y + 0.9, z: victimPos.z }, 1.6, 10, "minecraft:critical_hit_emitter", 0.35);
        playSoundSafe(victimDim, "random.break", victimPos, 0.7, 0.85);
      }
    } catch {}
    enterTwoVTwoSpectator(victim, activeTwoVTwoMatch, true);
    const specMatchRef = activeTwoVTwoMatch;
    for (const delay of [3, 10]) {
      system.runTimeout(() => {
        if (!victim || !victim.isValid() || !isEntityAlive(victim)) return;
        if (specMatchRef.state === "ending" || !specMatchRef.spectatorIds || !specMatchRef.spectatorIds.has(victimId)) return;
        setPlayerGameModeSafe(victim, "spectator");
      }, delay);
    }
    if (killer) {
      processPlayerKillRewards(victim, killer, victimStreak, activeOneVOneMatch, victimPos, victimDim, activeTwoVTwoMatch);
    } else {
      handleTwoVTwoPlayerFinished(victimId, null, "env");
    }
    return;
  }

  let dest = LOBBY_SPAWN_LOC;
  let yaw = 0;
  let titleText = "§c§lDEFEATED";
  let subText = "§7ロビーへ戻りました";
  if (activeTwoVTwoMatch) {
    dest = ONE_V_ONE_RESPAWN_LOC;
    yaw = 0;
    titleText = "§c§lELIMINATED";
    subText = "§72v2テストを終了しました";
    try {
      if (victim.hasTag("2v2")) victim.removeTag("2v2");
      if (victim.hasTag("team_red")) victim.removeTag("team_red");
      if (victim.hasTag("team_blue")) victim.removeTag("team_blue");
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("pvp")) victim.removeTag("pvp");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {}
  } else if (activeOneVOneMatch) {
    dest = ONE_V_ONE_RESPAWN_LOC;
    yaw = 0;
    titleText = "§c§lDEFEAT…";
    subText = "§71v1で敗北 — 次の決闘でリベンジしよう！";
    try {
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("pvp")) victim.removeTag("pvp");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {}
  } else if (victimHasPvp) {
    dest = PVP_ARENA_SPAWN_LOC;
    yaw = null;
    titleText = "§c§lRESPAWN";
    subText = "§7下に降りてすぐ再挑戦しよう！";
    wasPvpLobbySet.add(victimId);
    try {
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("2v2")) victim.removeTag("2v2");
      if (victim.hasTag("team_red")) victim.removeTag("team_red");
      if (victim.hasTag("team_blue")) victim.removeTag("team_blue");
      if (!victim.hasTag("pvp")) victim.addTag("pvp");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {}
  } else {
    try {
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("2v2")) victim.removeTag("2v2");
      if (victim.hasTag("team_red")) victim.removeTag("team_red");
      if (victim.hasTag("team_blue")) victim.removeTag("team_blue");
      if (victim.hasTag("pvp")) victim.removeTag("pvp");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {}
  }

  setPlayerNativeSpawnPoint(victim, dest);
  fullHealPlayer(victim);
  try {
    victim.addEffect("resistance", 20 * 10, { amplifier: 4, showParticles: false });
  } catch {}
  safeTeleportPlayer(victim, dest, yaw);
  ensureInfiniteWeakness(victim);
  ensureInfiniteSaturation(victim);
  ensurePlayerItem(victim, GACHA_SCROLL_ID);
  applyPlayerNameTag(victim, getScore(victim, "ec_kills"));

  try {
    if (victimDim && victimPos) {
      spawnCircleParticles(victimDim, { x: victimPos.x, y: victimPos.y + 0.9, z: victimPos.z }, 1.6, 10, "minecraft:critical_hit_emitter", 0.35);
      playSoundSafe(victimDim, "random.break", victimPos, 0.7, 0.85);
    }
    victim.onScreenDisplay.setTitle(titleText, {
      subtitle: subText,
      fadeInDuration: 2,
      stayDuration: 28,
      fadeOutDuration: 10,
    });
  } catch {}

  const expectedDest = dest;
  const expectedYaw = yaw;
  for (const delay of [3, 10]) {
    system.runTimeout(() => {
      if (!victim || !victim.isValid() || !isEntityAlive(victim)) return;
      let stillLobby = false;
      try {
        stillLobby = victim.hasTag("lobby");
      } catch {}
      if (!stillLobby) return;
      lockPlayerMovementAndJump(victim, false);
      if (cameraOverridePlayers.has(victimId)) {
        setThirdPersonCamera(victim, false, true);
      }
      if (!isNearLocation(victim, expectedDest, 4.0)) {
        safeTeleportPlayer(victim, expectedDest, expectedYaw);
      }
    }, delay);
  }

  if (killer) {
    processPlayerKillRewards(victim, killer, victimStreak, activeOneVOneMatch, victimPos, victimDim, activeTwoVTwoMatch);
  } else if (activeTwoVTwoMatch) {
    handleTwoVTwoPlayerFinished(victimId, null, "env");
  } else if (activeOneVOneMatch) {
    handleOneVOnePlayerFinished(victimId, null, "env");
  }
}

function processPlayerKillRewards(victim, killer, victimStreak, activeOneVOneMatch, victimPos = null, victimDim = null, activeTwoVTwoMatch = null) {
  if (!victim || !killer || !killer.isValid() || !isEntityAlive(killer)) return;

  // 1) 満タン回復の前に「相手の残り体力」を取得して保存！
  let hpInfo = { hearts: "♥ ?/?", hp: "?/? HP" };
  try {
    const killerHp = killer.getComponent("minecraft:health");
    if (killerHp && typeof killerHp.currentValue === "number" && typeof killerHp.effectiveMax === "number") {
      hpInfo = formatHpSummary(killerHp.currentValue, killerHp.effectiveMax);
    }
  } catch {
    // 無視
  }

  // 2) キルされた側へ相手の残り体力（回復前）をチャット＋リスポーン時アクションバーで通知！
  const victimNotice =
    "§c[キル情報] §f" + killer.name + " §7の残り体力（回復前）: §c§l" + hpInfo.hearts + " §7(" + hpInfo.hp + ")";
  pendingKillerHpNoticeMap.set(victim.id, { text: victimNotice, at: Date.now() });
  try {
    victim.sendMessage(victimNotice);
  } catch {
    // 無視
  }

  // 3) キルした側の体力を満タンに回復＆連勝演出＆スキルCT即リセット・奥義CT30%短縮！
  fullHealPlayer(killer);
  const streak = (killStreakMap.get(killer.id) ?? 0) + 1;
  killStreakMap.set(killer.id, streak);

  // パッシブ：勝者の余韻（吸収・再生）／瞬足の呼吸（スピードII）
  const vampLv = getEquippedPassiveLevel(killer, "vampiric_edge");
  if (vampLv > 0) {
    applyEffectSafe(killer, "absorption", vampLv === 1 ? 1.5 : vampLv === 2 ? 2.5 : vampLv === 3 ? 3.0 : 4.0, 0);
    if (vampLv >= 3) applyEffectSafe(killer, "regeneration", vampLv >= 4 ? 2.5 : 1.5, 0);
  }
  const qsLv = getEquippedPassiveLevel(killer, "quick_step");
  if (qsLv > 0) {
    applyEffectSafe(killer, "speed", 1.4 + qsLv * 0.6, 1);
  }

  // イベント連動キルボーナス（吸血鬼・賞金首サバイバル）
  let eventKillBonus = 0;
  if (activeWorldEvent && activeWorldEvent.id === "vampire_night") {
    eventKillBonus += 100;
    applyEffectSafe(killer, "resistance", 6, 0);
    try {
      killer.sendMessage("§4§l[ブラッドムーン] §f吸血撃破！ §e+100コイン＆耐性I(6秒)");
    } catch {}
  } else if (activeWorldEvent && activeWorldEvent.id === "bounty_madness") {
    eventKillBonus += 200;
    const prevEventLeaderId = activeWorldEvent.eventLeaderId;
    const prevLeaderKills = prevEventLeaderId ? (activeWorldEvent.eventKills.get(prevEventLeaderId) ?? 0) : 0;
    if (prevEventLeaderId === victim.id && prevLeaderKills >= 1) {
      eventKillBonus += 300;
      try {
        world.sendMessage("§6§l[首位討伐！] §f" + killer.name + " §eが賞金首イベント首位 §c" + victim.name + " §eを討伐！ §6+300ボーナス！");
      } catch {}
    }
    const nextEK = (activeWorldEvent.eventKills.get(killer.id) ?? 0) + 1;
    activeWorldEvent.eventKills.set(killer.id, nextEK);
    let topId = null;
    let topSc = 0;
    for (const [pid, sc] of activeWorldEvent.eventKills.entries()) {
      if (sc > topSc) {
        topSc = sc;
        topId = pid;
      }
    }
    activeWorldEvent.eventLeaderId = topId;
  }

  // 4) コイン付与（基本100＋連勝ボーナス＋累進賞金首ボーナス＋リベンジ＋イベントボーナス！）
  const streakCoinBonus =
    streak >= 10 ? 280 : streak >= 8 ? 220 : streak >= 5 ? 140 : streak === 4 ? 95 : streak === 3 ? 65 : streak === 2 ? 30 : 0;
  const bountyBonus = getBountyForStreak(victimStreak);
  const isRevenge = lastKillerByVictimMap.get(killer.id) === victim.id;
  if (isRevenge) lastKillerByVictimMap.delete(killer.id);
  lastKillerByVictimMap.set(victim.id, killer.id);
  const revengeBonus = isRevenge ? 50 : 0;
  const kLang = getPlayerLang(killer);
  const earnedCoins = grantCoins(
    killer,
    100 + streakCoinBonus + bountyBonus + revengeBonus + eventKillBonus,
    isRevenge
      ? "リベンジ達成!"
      : tr(
          kLang,
          bountyBonus > 0 ? "reasonKillBounty" : streakCoinBonus > 0 ? "reasonKillStreak" : "reasonKill"
        )
  );
  if (isRevenge) {
    try {
      killer.sendMessage("§6§l[REVENGE!] §f" + victim.name + " にリベンジ成功！ §e+50コイン");
      killer.playSound("note.chime", { volume: 0.9, pitch: 1.5 });
    } catch {}
  }

  // 倒した位置に強化オーブをドロップ（5連勝以上のボス討伐は2個、通常撃破は1個！）
  try {
    const dim = victimDim || victim.dimension;
    const loc = victimPos || victim.location;
    if (dim && loc) {
      const dropPos = { x: loc.x, y: loc.y + 0.8, z: loc.z };
      spawnCircleParticles(dim, dropPos, 2.2, 10, "minecraft:critical_hit_emitter", 0.5);
      if (victimStreak >= 5) {
        spawnPowerOrb(dim, { x: dropPos.x - 1.3, y: dropPos.y, z: dropPos.z }, "ult_charge");
        spawnPowerOrb(dim, { x: dropPos.x + 1.3, y: dropPos.y, z: dropPos.z });
      } else if (!activeOneVOneMatch && !activeTwoVTwoMatch) {
        spawnPowerOrb(dim, dropPos);
      }
    }
  } catch {}
  grantAwakeningXp(killer, 60);

  // 撃破時の爽快スピードバースト
  applyEffectSafe(killer, "speed", 2.0, 1);

  // 5) 累計キル加算＆ランクアップ判定！
  const prevKills = getScore(killer, "ec_kills");
  const prevRank = getRankTierForKills(prevKills);
  const newKills = prevKills + 1;
  setScore(killer, "ec_kills", newKills);
  const newRank = getRankTierForKills(newKills);
  const rankedUp = newRank.id !== prevRank.id;

  // 50/100/500/1000キル到達時に自動で解放＆祝福演出！
  syncKillUnlocks(killer, true);
  applyPlayerNameTag(killer, newKills);
  updateAllKillRankingEntities();

  const killerRoleTag = activeRoleMap.get(killer.id);
  if (killerRoleTag && ROLE_CONFIG[killerRoleTag]) {
    const kRole = ROLE_CONFIG[killerRoleTag];
    const kSkillKey = killer.id + ":" + kRole.skillId;
    cooldownMap.delete(kSkillKey);
    cooldownActiveKeys.delete(kSkillKey);
    const kUltKey = killer.id + ":" + kRole.ultId;
    // 5連勝以上の賞金首ボスを討伐したらウルトCTも即全回復！
    if (victimStreak >= 5) {
      cooldownMap.delete(kUltKey);
      cooldownActiveKeys.delete(kUltKey);
    } else {
      const ultReadyAt = cooldownMap.get(kUltKey) ?? 0;
      const remainUlt = ultReadyAt - Date.now();
      if (remainUlt > 0) {
        cooldownMap.set(kUltKey, Date.now() + Math.round(remainUlt * 0.7));
      }
    }
  }

  const streakTier = getStreakTierInfo(streak);
  const streakLabel =
    streak >= 10
      ? "§4§l☠ IMMORTAL! (" + streak + "連勝)"
      : streak >= 8
      ? "§5§l✦ CALAMITY! (" + streak + "連勝)"
      : streak >= 5
      ? tr(kLang, "streak5", { n: streak })
      : streak === 4
      ? "§d§lMEGA KILL!"
      : streak === 3
      ? "§c§lTRIPLE KILL!"
      : streak === 2
      ? "§6§lDOUBLE KILL!"
      : "";

  const killerMsg = tr(kLang, "killMsg", { victim: victim.name, coins: earnedCoins });
  setHeldActionBar(killer, killerMsg, 3200, 4);
  try {
    killer.sendMessage(streakLabel ? streakLabel + " §r" + killerMsg : killerMsg);
    if (bountyBonus > 0) {
      const isMajorBoss = victimStreak >= 5;
      for (const p of world.getAllPlayers()) {
        if (!p || !p.isValid()) continue;
        try {
          p.sendMessage(
            isMajorBoss
              ? "§6§l[★ 賞金首ボス討伐！] §f" + killer.name + " §eが §c" + victim.name + " §eの §l" + victimStreak + "連勝 §r§eを止め、大賞金 §6+" + bountyBonus + " §e＆オーブ2個を獲得！"
              : tr(getPlayerLang(p), "bountyClaim", {
                  killer: killer.name,
                  victim: victim.name,
                  bounty: bountyBonus,
                })
          );
          if (isMajorBoss) {
            p.playSound("ambient.weather.thunder", { volume: 0.75, pitch: 1.0 });
            p.onScreenDisplay.setTitle("§6§l★ 討伐成功！", {
              subtitle: "§f" + killer.name + " §eが " + victim.name + " の" + victimStreak + "連勝を阻止！",
              fadeInDuration: 3,
              stayDuration: 32,
              fadeOutDuration: 12,
            });
          }
        } catch {}
      }
    } else if (streak === 3 || streak === 5 || streak === 8 || streak === 10) {
      const nextBounty = getBountyForStreak(streak);
      const tierBadge = streakTier ? streakTier.badge : "§c[賞金首]";
      for (const p of world.getAllPlayers()) {
        if (!p || !p.isValid()) continue;
        try {
          p.sendMessage(
            streak === 3
              ? tr(getPlayerLang(p), "bountyStart", { killer: killer.name })
              : tierBadge + " §f" + killer.name + " §eが §c§l" + streak + "連勝 §r§eに到達！ 倒すと賞金 §6+" + nextBounty + "コイン！"
          );
          if (streak >= 5) {
            p.playSound(streak >= 8 ? "mob.wither.spawn" : "ambient.weather.thunder", { volume: 0.65, pitch: streak >= 10 ? 0.75 : 1.0 });
            if (p.id !== killer.id) {
              p.onScreenDisplay.setTitle(tierBadge + " 出現！", {
                subtitle: "§f" + killer.name + " §7(" + streak + "連勝・賞金 +" + nextBounty + ")",
                fadeInDuration: 3,
                stayDuration: 28,
                fadeOutDuration: 10,
              });
            }
          }
        } catch {}
      }
    }
    if (rankedUp) {
      const rLoc = localizeRank(newRank, kLang);
      const fxLoc = KILL_FX_I18N[newRank.killFx]?.[kLang] || newRank.killName;
      killer.sendMessage(tr(kLang, "rankUpMsg", { tag: rLoc.tag, fx: fxLoc }));
      killer.onScreenDisplay.setTitle(tr(kLang, "rankUpTitle", { tag: rLoc.tag }), {
        subtitle: tr(kLang, "rankUpSub", { fx: fxLoc }),
        fadeInDuration: 3,
        stayDuration: 34,
        fadeOutDuration: 12,
      });
    } else if (streakLabel) {
      killer.onScreenDisplay.setTitle(streakLabel, {
        subtitle: tr(kLang, "streakSub", { victim: victim.name, coins: earnedCoins }),
        fadeInDuration: 3,
        stayDuration: 24,
        fadeOutDuration: 10,
      });
    }
  } catch {
    // 無視
  }
  playSoundSafe(killer.dimension, "random.levelup", killer.location, 0.9, rankedUp ? 1.5 : streak >= 5 ? 1.45 : streak >= 2 ? 1.35 : 1.15);
  spawnRankKillEffect(killer, newKills);
  // 1v1/2v2勝利演出・ボーナス付与は相手の残り体力保存とランクアップ/連勝タイトルの後に実行して上書きを防止
  if (activeTwoVTwoMatch) {
    handleTwoVTwoPlayerFinished(victim.id, killer.id, "kill");
  } else if (activeOneVOneMatch) {
    handleOneVOnePlayerFinished(victim.id, killer.id, "kill");
  }
}

// フォールバック：/kill・奈落・落下・吸収貫通等の実際の死亡時の処理
world.afterEvents.entityDie.subscribe((ev) => {
  const victim = ev.deadEntity;
  if (!victim) return;
  if (victim.typeId === SCARECROW_ENTITY_ID) {
    const directAttacker = ev.damageSource && ev.damageSource.damagingEntity;
    handleScarecrowBroken(victim, directAttacker);
    return;
  }
  if (victim.typeId === RAID_BOSS_ENTITY_ID) {
    const directAttacker = ev.damageSource && ev.damageSource.damagingEntity;
    handleRaidBossBroken(victim, directAttacker);
    return;
  }
  if (victim.typeId === "minecraft:armor_stand") {
    const snap = protectedStandMap.get(victim.id);
    if (snap) {
      protectedStandMap.delete(victim.id);
      system.run(() => {
        restoreArmorStandFromSnapshot(snap);
      });
    }
    return;
  }
  if (victim.typeId !== "minecraft:player") return;

  const victimId = victim.id;
  playerDeathEpochMap.set(victimId, (playerDeathEpochMap.get(victimId) ?? 0) + 1);
  const isLobbyReturn = lobbyReturnKillIds.delete(victimId);
  const victimStreak = killStreakMap.get(victimId) ?? 0;
  const lastHitAt = lastDealtDamageAtMap.get(victimId) ?? 0;
  const prevLastAttacker = lastAttackerMap.get(victimId);
  let victimPos = null;
  let victimDim = null;
  try {
    victimPos = { x: victim.location.x, y: victim.location.y, z: victim.location.z };
    victimDim = victim.dimension;
  } catch {}
  clearPlayerCombatStateMaps(victimId);
  if (isLobbyReturn) {
    const soloMatch = getOneVOneMatchForPlayer(victimId);
    if (soloMatch && soloMatch.isSolo) {
      releaseOneVOneMatch(soloMatch);
      pendingOneVOneRespawnOnSpawn.add(victimId);
    }
    const solo2v2Match = getTwoVTwoMatchForPlayer(victimId);
    if (solo2v2Match) {
      if (solo2v2Match.isSolo) {
        releaseTwoVTwoMatch(solo2v2Match);
        pendingOneVOneRespawnOnSpawn.add(victimId);
      } else {
        handleTwoVTwoPlayerFinished(victimId, null, "lobby");
      }
    }
    pendingPvpRespawnOnSpawn.delete(victimId);
    pendingResetOnSpawn.add(victimId);
    try {
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("2v2")) victim.removeTag("2v2");
      if (victim.hasTag("team_red")) victim.removeTag("team_red");
      if (victim.hasTag("team_blue")) victim.removeTag("team_blue");
      if (victim.hasTag("pvp")) victim.removeTag("pvp");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {
      // 無視
    }
    try {
      victim.sendMessage(tr(getPlayerLang(victim), "lobbyDoneMsg"));
    } catch {
      // 無視
    }
    return;
  }
  // 1v1 / 2v2 対戦中の死亡判定（先にkillerを特定してから勝敗・リスポーン処理）
  const activeOneVOneMatch = getOneVOneMatchForPlayer(victimId);
  const activeTwoVTwoMatch = getTwoVTwoMatchForPlayer(victimId);
  let killer = null;
  const direct = ev.damageSource && ev.damageSource.damagingEntity;
  if (direct && direct.typeId === "minecraft:player" && direct.id !== victimId && isEntityAlive(direct)) {
    killer = direct;
  } else {
    const rec = prevLastAttacker;
    if (rec && Date.now() - rec.at <= 10000) {
      for (const p of world.getAllPlayers()) {
        if (p.id === rec.attackerId && p.id !== victimId && isEntityAlive(p)) {
          killer = p;
          break;
        }
      }
    }
  }

  // キルされた側にも毎回30コイン付与（直近10秒以内に攻撃していたら善戦ボーナス表記）
  const vLang = getPlayerLang(victim);
  grantCoins(victim, 30, tr(vLang, Date.now() - lastHitAt <= 10000 ? "reasonGoodFight" : "reasonJoin"));

  if (isBotPlayer(victim)) {
    if (killer) {
      processPlayerKillRewards(victim, killer, victimStreak, activeOneVOneMatch, victimPos, victimDim, activeTwoVTwoMatch);
    }
    return;
  }

  if (activeTwoVTwoMatch && !activeTwoVTwoMatch.isSolo && activeTwoVTwoMatch.state !== "ending") {
    pendingTwoVTwoSpectateOnSpawn.set(victimId, activeTwoVTwoMatch.id);
    pendingPvpRespawnOnSpawn.delete(victimId);
    pendingOneVOneRespawnOnSpawn.delete(victimId);
    if (!activeTwoVTwoMatch.prevGameModeByPlayer) activeTwoVTwoMatch.prevGameModeByPlayer = {};
    if (!twoVTwoSpectatorRestoreModeMap.has(victimId)) {
      const prev = activeTwoVTwoMatch.prevGameModeByPlayer[victimId] || getPlayerGameModeSafe(victim);
      activeTwoVTwoMatch.prevGameModeByPlayer[victimId] = prev;
      twoVTwoSpectatorRestoreModeMap.set(victimId, prev);
    }
    setPlayerNativeSpawnPoint(victim, getTwoVTwoSpectatorSpawnLoc(activeTwoVTwoMatch));
    if (!killer) {
      handleTwoVTwoPlayerFinished(victimId, null, "env");
      return;
    }
  } else if (activeTwoVTwoMatch) {
    pendingOneVOneRespawnOnSpawn.add(victimId);
    pendingPvpRespawnOnSpawn.delete(victimId);
    pendingResetOnSpawn.add(victimId);
    try {
      if (victim.hasTag("2v2")) victim.removeTag("2v2");
      if (victim.hasTag("team_red")) victim.removeTag("team_red");
      if (victim.hasTag("team_blue")) victim.removeTag("team_blue");
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("pvp")) victim.removeTag("pvp");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {}
    setPlayerNativeSpawnPoint(victim, ONE_V_ONE_RESPAWN_LOC);
    if (!killer) {
      handleTwoVTwoPlayerFinished(victimId, null, "env");
      return;
    }
  } else if (activeOneVOneMatch) {
    pendingOneVOneRespawnOnSpawn.add(victimId);
    pendingPvpRespawnOnSpawn.delete(victimId);
    pendingResetOnSpawn.add(victimId);
    try {
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("pvp")) victim.removeTag("pvp");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {
      // 無視
    }
    setPlayerNativeSpawnPoint(victim, ONE_V_ONE_RESPAWN_LOC);
    // killerがいない場合（落下・/kill・ソロテスト死亡等）はここで即勝敗処理
    if (!killer) {
      handleOneVOnePlayerFinished(victimId, null, "env");
      return;
    }
  } else {
    // 死亡したら役職タグは残したままlobby付与、1v1解除。pvp保持者はpvpを残して1210 73 210で復活
    let victimHasPvp = false;
    try {
      victimHasPvp = victim.hasTag("pvp");
    } catch {
      // 無視
    }
    if (victimHasPvp) {
      pendingPvpRespawnOnSpawn.add(victimId);
      setPlayerNativeSpawnPoint(victim, PVP_ARENA_SPAWN_LOC);
    } else {
      pendingPvpRespawnOnSpawn.delete(victimId);
      setPlayerNativeSpawnPoint(victim, LOBBY_SPAWN_LOC);
    }
    pendingResetOnSpawn.add(victimId);
    try {
      if (victim.hasTag("1v1")) victim.removeTag("1v1");
      if (victim.hasTag("2v2")) victim.removeTag("2v2");
      if (victim.hasTag("team_red")) victim.removeTag("team_red");
      if (victim.hasTag("team_blue")) victim.removeTag("team_blue");
      if (!victim.hasTag("lobby")) victim.addTag("lobby");
    } catch {
      // 無視
    }
  }
  if (!killer) return;
  processPlayerKillRewards(victim, killer, victimStreak, activeOneVOneMatch, victimPos, victimDim, activeTwoVTwoMatch);
});

/**
 * 浮遊中・ジャンプ中でも技が空中へズレないよう、足元の地面Y座標を探します
 */
function findGroundY(dim, x, startY, z, maxDrop = 14) {
  const bx = Math.floor(x);
  const bz = Math.floor(z);
  const baseY = Math.floor(startY);
  try {
    for (let dy = 0; dy <= maxDrop; dy++) {
      const checkY = baseY - dy;
      const block = dim.getBlock({ x: bx, y: checkY, z: bz });
      if (block && !block.isAir && !block.isLiquid) {
        return checkY + 1;
      }
    }
  } catch {
    // 未読み込みチャンクや非対応時は発動時の高さを維持
  }
  return startY;
}

/**
 * 技アイテムを使用したときのメイン処理
 */
world.afterEvents.itemUse.subscribe((ev) => {
  const player = ev.source;
  const item = ev.itemStack;
  if (!player || player.typeId !== "minecraft:player" || !item) return;

  // 元素ガチャの巻物を右クリック → ガチャ＆装備管理メニューUIを開く！
  if (item.typeId === GACHA_SCROLL_ID) {
    if (isBotPlayer(player)) return;
    system.runTimeout(() => {
      openGachaMenu(player);
    }, 1);
    return;
  }

  // 専用武器を右クリック → スキル・ウルトは発動せず、武器を振って前方範囲を攻撃！
  // ※左クリックでも通常どおり剣の近接攻撃＆追加効果が入ります。
  const weaponRole = WEAPON_ROLE_MAP[item.typeId];
  if (weaponRole) {
    performWeaponSwingAttack(player, weaponRole);
    return;
  }

  castAbilityByItem(player, item.typeId);
});

function castAbilityByItem(player, itemTypeId) {
  if (!player || !player.isValid() || !itemTypeId) return;
  const cfg = ABILITY_CONFIG[itemTypeId];
  if (!cfg) return; // このアドオンの技アイテム（巻物）でなければ無視

  if (isPlayerSpectatingTwoVTwo(player.id)) return;
  if (isPlayerFrozenInOneVOneCountdown(player.id) || isPlayerFrozenInTwoVTwoCountdown(player.id)) {
    try {
      player.onScreenDisplay.setActionBar("§eカウントダウン中はスキル・ウルトを使えません");
      player.playSound("note.bass", { volume: 0.6, pitch: 0.85 });
    } catch {
      // 無視
    }
    return;
  }

  // 1) すでにウルト待機モーション中なら二重発動を防ぐ
  const useLang = getPlayerLang(player);
  if (castingPlayers.has(player.id)) {
    player.onScreenDisplay.setActionBar(tr(useLang, "hudCasting"));
    return;
  }

  // 2) クールタイムチェック
  const now = Date.now();
  const cdKey = player.id + ":" + itemTypeId;
  const readyAt = cooldownMap.get(cdKey) ?? 0;
  if (now < readyAt) {
    const remain = ((readyAt - now) / 1000).toFixed(1);
    player.onScreenDisplay.setActionBar(tr(useLang, "hudCooldown", { name: cfg.displayName, s: remain }));
    return;
  }

  // クールタイム開始（雷光オーバードライブ中は全技CT半分＋覚醒レベルでCT短縮！）
  const cdMult = (activeWorldEvent && activeWorldEvent.id === "overdrive" ? 0.5 : 1.0) * getAwakeningCtMult(player.id);
  cooldownMap.set(cdKey, now + Math.round(cfg.cooldownSec * 1000 * cdMult));
  cooldownActiveKeys.add(cdKey);

  // 発動時の基準座標・プレイヤーの正確な水平向き（yaw）を取得
  // ※浮遊するウルトやジャンプ中でも技が地上から出て敵へ確実に当たるよう、地面のY座標を記録します！
  const dim = player.dimension;
  let groundY = findGroundY(dim, player.location.x, player.location.y, player.location.z, 14);
  let origin = {
    x: player.location.x,
    y: groundY,
    z: player.location.z,
  };
  let aim = getPlayerForwardAndYaw(player);
  let yawDeg = aim.yawDeg;
  let forward = aim.forward;
  let right = aim.right;

  // 紫電の槍など「最初から離れて出るウルト」は、待機中も術者の前方に固定出現させる
  const detachedStart = cfg.isUlt && !cfg.followCasterDuringCharge && cfg.chargeOffsetForward > 0;
  if (detachedStart) {
    const detX = origin.x + forward.x * cfg.chargeOffsetForward;
    const detZ = origin.z + forward.z * cfg.chargeOffsetForward;
    origin = {
      x: detX,
      y: findGroundY(dim, detX, groundY + 2.0, detZ, 14),
      z: detZ,
    };
  }

  // 3) 3Dモデルエンティティを初期向き付きで召喚し、正確なyawで「正面(-Z)」を自分の向きへ固定！
  const vfxEntity = spawnVfxEntity(dim, cfg.entityId, origin, yawDeg);

  // ウルトはPvPで逃げ切られにくいよう発動待ち時間を少し短縮（0.6〜1.3秒に最適化）
  // 通常スキルは1ティック待機で向きを完全同期してからアニメ＆当たり判定を同時に開始！
  const chargeTicks = cfg.isUlt
    ? Math.max(12, Math.min(Math.round(cfg.castTimeSec * 20 * 0.72), 26))
    : 1;
  const activeTicks = Math.max(1, Math.round(cfg.activeDurationSec * 20));

  // ウルトの発動準備中（chargeTicks）だけジャンプを無効化し、準備終了と同時に解除！
  // （通常スキルは準備時間がないためジャンプ禁止をかけません）
  const castEpoch = playerDeathEpochMap.get(player.id) ?? 0;
  const lockedForCharge = cfg.isUlt && chargeTicks > 1;
  let chargeJumpReleased = !lockedForCharge;
  if (lockedForCharge) {
    lockPlayerJump(player, true, chargeTicks + 4);
    system.runTimeout(() => {
      if (
        !chargeJumpReleased &&
        player.isValid() &&
        (playerDeathEpochMap.get(player.id) ?? 0) === castEpoch &&
        !castingPlayers.has(player.id)
      ) {
        chargeJumpReleased = true;
        lockPlayerJump(player, false, 0);
      }
    }, chargeTicks + 4);
  }
  system.runTimeout(() => {
    if (
      player.isValid() &&
      (playerDeathEpochMap.get(player.id) ?? 0) === castEpoch &&
      !castingPlayers.has(player.id)
    ) {
      setThirdPersonCamera(player, false);
    }
  }, chargeTicks + activeTicks + 12);

  // 発動時の自分自身への反動（画面揺れ＆鈍足）を即適用！
  applySelfCastFeedback(player, cfg, false);

  // 自分自身の体術アニメーション＆属性効果音＆一部ウルト演出（浮遊／3人称カメラ）を再生！
  if (cfg.isUlt) {
    castingPlayers.add(player.id);
    playPlayerAnim(player, "animation.elemental_player." + cfg.element + "_ult_charge", 0.14);
    playElementSound(dim, cfg.element, "charge", origin, 1.0);
    const cine = ULT_CINEMATIC[cfg.element];
    if (cine) {
      if (cine.thirdPerson) {
        setThirdPersonCamera(player, true);
      }
      if (cine.levitateSec > 0) {
        applyEffectSafe(player, "levitation", cine.levitateSec, cine.levitateAmp);
        if (cine.safeFallSec > 0) {
          applyEffectSafe(player, "slow_falling", cine.safeFallSec, 0);
        }
      }
    }
    vfxEntity.triggerEvent("elemental:start_charge");
    broadcastUltAlert(player, cfg);
    setHeldActionBar(
      player,
      "§6§l≪ " + cfg.displayName + " ≫ §e" + cfg.mechanicLabel + " 準備中…",
      1400,
      3
    );
  } else {
    playPlayerAnim(player, "animation.elemental_player." + cfg.element + "_skill", 0.14);
    playElementSound(dim, cfg.element, "skillCast", origin, 1.0);
    const ssLv = getEquippedPassiveLevel(player, "swift_start");
    if (ssLv > 0) {
      applyEffectSafe(player, "speed", 0.6 + ssLv * 0.4, 0);
    }
    setHeldActionBar(
      player,
      "§f[" + cfg.displayName + "] §e" + cfg.mechanicLabel,
      900,
      1
    );
  }

  let tick = 0;
  let releaseEffectsDone = false;
  let finalBurstDone = false;
  let rangedState = null;
  let lastEruptStep = -1;
  let lastPulseStep = -1;

  // 各技の多段・往復・連鎖用トラッキング
  const hitEntityIds = new Set();
  const secondaryHitIds = new Set();
  const multiHitCounts = new Map();
  const lastHitTickMap = new Map();
  const stasisLockedPlayers = new Map();
  let lastDetBx = Math.floor(origin.x);
  let lastDetBz = Math.floor(origin.z);
  let lastDetGroundY = origin.y;
  let lastAlignedX = origin.x;
  let lastAlignedY = origin.y;
  let lastAlignedZ = origin.z;
  let lastAlignedYaw = yawDeg;

  // 4) 毎ティック(0.05秒ごと)の進行ループ
  const runId = system.runInterval(() => {
    tick++;

    // 術者が死亡・切断・ロビー帰還した場合は、進行中の技・演出・カメラ固定・相手拘束を即座に安全解除！
    const casterDeadOrInvalid =
      !player.isValid() ||
      (playerDeathEpochMap.get(player.id) ?? 0) !== castEpoch ||
      !isEntityAlive(player);
    if (casterDeadOrInvalid) {
      system.clearRun(runId);
      castingPlayers.delete(player.id);
      if (stasisLockedPlayers.size > 0) {
        for (const tPlayer of stasisLockedPlayers.values()) {
          if (tPlayer && tPlayer.isValid()) {
            lockPlayerJump(tPlayer, false, 0);
          }
        }
        stasisLockedPlayers.clear();
      }
      removeVfxEntitySafe(vfxEntity);
      return;
    }

    // スポーン直後の1〜2ティック目にも向きを再同期して、クライアント側で南を向くズレを防止
    if ((tick === 1 || tick === 2) && vfxEntity.isValid()) {
      alignVfxEntity(vfxEntity, origin, yawDeg);
    }

    // --- フェーズA: 待機モーション中（当たり判定はまだ発生しない） ---
    if (tick <= chargeTicks) {
      if (vfxEntity.isValid() && player.isValid() && (cfg.followCasterDuringCharge || cfg.isUlt)) {
        const pLoc = player.location;
        const pAim = getPlayerForwardAndYaw(player);
        // 浮遊して上昇しても高さ(Y)は地面に固定し、段差から降りた場合のみ低い地面へ合わせる！
        if (pLoc.y < groundY - 0.5) {
          groundY = findGroundY(dim, pLoc.x, pLoc.y, pLoc.z, 14);
        }
        yawDeg = pAim.yawDeg;
        forward = pAim.forward;
        right = pAim.right;
        if (cfg.followCasterDuringCharge) {
          origin = { x: pLoc.x, y: groundY, z: pLoc.z };
        } else {
          // 前方固定出現のウルトも、発射直前までプレイヤーの向きへ追従（同じブロック列ではfindGroundYを再実行しない）
          const detX = pLoc.x + forward.x * cfg.chargeOffsetForward;
          const detZ = pLoc.z + forward.z * cfg.chargeOffsetForward;
          const detBx = Math.floor(detX);
          const detBz = Math.floor(detZ);
          if (detBx !== lastDetBx || detBz !== lastDetBz) {
            lastDetBx = detBx;
            lastDetBz = detBz;
            lastDetGroundY = findGroundY(dim, detX, Math.min(pLoc.y, groundY + 1.5) + 2.0, detZ, 14);
          }
          origin = { x: detX, y: lastDetGroundY, z: detZ };
        }
        if (
          Math.abs(origin.x - lastAlignedX) > 0.05 ||
          Math.abs(origin.y - lastAlignedY) > 0.05 ||
          Math.abs(origin.z - lastAlignedZ) > 0.05 ||
          Math.abs(yawDeg - lastAlignedYaw) > 0.8
        ) {
          lastAlignedX = origin.x;
          lastAlignedY = origin.y;
          lastAlignedZ = origin.z;
          lastAlignedYaw = yawDeg;
          alignVfxEntity(vfxEntity, origin, yawDeg);
        }
      }
      if (tick === chargeTicks) {
        castingPlayers.delete(player.id);
        // 発動準備が終わった瞬間に術者のジャンプ禁止を即解除！
        if (!chargeJumpReleased && player.isValid()) {
          chargeJumpReleased = true;
          lockPlayerJump(player, false, 0);
        }
        if (player.isValid()) {
          // 発射直前の向きと座標を必ず最新化して、正面方向と3Dモデルの向きを完全一致させる！
          const pLoc = player.location;
          groundY = findGroundY(dim, pLoc.x, Math.min(pLoc.y, groundY + 1.5), pLoc.z, 14);
          aim = getPlayerForwardAndYaw(player);
          yawDeg = aim.yawDeg;
          forward = aim.forward;
          right = aim.right;
          if (detachedStart) {
            const detX = pLoc.x + forward.x * cfg.chargeOffsetForward;
            const detZ = pLoc.z + forward.z * cfg.chargeOffsetForward;
            origin = {
              x: detX,
              y: findGroundY(dim, detX, groundY + 2.0, detZ, 14),
              z: detZ,
            };
          } else {
            origin = {
              x: pLoc.x,
              y: groundY,
              z: pLoc.z,
            };
          }
          if (cfg.isUlt) {
            playPlayerAnim(player, "animation.elemental_player." + cfg.element + "_ult_release", 0.16);
            playElementSound(dim, cfg.element, "ultRelease", origin, 1.0);
            spawnUltReleaseRing(dim, origin, cfg.particleId);
          }
          applySelfCastFeedback(player, cfg, true);
        }
        if (vfxEntity.isValid()) {
          alignVfxEntity(vfxEntity, origin, yawDeg);
          if (cfg.particleId && cfg.particleCount > 0) {
            const pCount = Math.min(4, cfg.particleCount);
            for (let i = 0; i < pCount; i++) {
              spawnParticleBudgeted(dim, cfg.particleId, {
                x: origin.x + forward.x * 1.4,
                y: origin.y + 1.2,
                z: origin.z + forward.z * 1.4,
              });
            }
          }
          vfxEntity.triggerEvent("elemental:start_release");
        }
        setHeldActionBar(
          player,
          "§f§l" + cfg.displayName + "！ §7(" + cfg.mechanicLabel + ")",
          1100,
          cfg.isUlt ? 3 : 1
        );
      }
      return;
    }

    // --- フェーズB: 各技固有の個性的なメカニクス実行 ---
    const activeStep = tick - chargeTicks;
    const progress = Math.min(1, activeStep / activeTicks);
    const eased = easeOutCubic(progress);
    const mech = cfg.mechanic;

    // 発動中も位置・向きを固定（陽炎の双竜飛行の翼だけは飛行処理内で移動と一緒に1回だけ更新して負荷軽減！）
    if (vfxEntity.isValid() && mech !== "dragon_dance_flight") {
      if (activeStep === 1 || activeStep === 3 || (mech !== "eclipse_stasis" && activeStep % 4 === 0)) {
        alignVfxEntity(vfxEntity, origin, yawDeg);
      }
    }

    // 発動開始時の術者自身への移動・バフ（1回のみ）
    if (!releaseEffectsDone && player.isValid()) {
      releaseEffectsDone = true;
      if (mech === "dash_cross") {
        // 火スキル：前方へ鋭く踏み込む
        applyImpulseSafe(player, forward.x, forward.z, 1.35, 0.16);
      } else if (mech === "tsunami_push") {
        // 水ウルト：波と一緒に攻める加速バフ
        applyEffectSafe(player, "speed", 3.5, 1);
      } else if (mech === "shield_ram") {
        // 土スキル：耐性II＋吸収シールドで鉄壁突進
        applyEffectSafe(player, "resistance", 2.5, 1);
        applyEffectSafe(player, "absorption", 3.0, 0);
      } else if (mech === "boomerang_return") {
        // 風スキル：軽快な跳躍＋加速
        applyEffectSafe(player, "speed", 2.5, 1);
        applyEffectSafe(player, "jump_boost", 2.5, 1);
      } else if (mech === "sand_blind_retreat") {
        // 砂スキル：撃った瞬間に後方へバックステップ離脱！
        applyImpulseSafe(player, -forward.x, -forward.z, 1.45, 0.34);
        applyEffectSafe(player, "speed", 2.2, 0);
      } else if (mech === "iron_crush") {
        // 鋼鉄ウルト：挟み潰し中は耐性IIアーマー（弱体化調整済み）
        applyEffectSafe(player, "resistance", 1.8, 1);
      } else if (mech === "dragon_dance_flight") {
        // 陽炎ウルト：最初は常に浮遊状態（テレポートなし）で滑空し、最後の急降下で地面へ叩きつける！
        applyEffectSafe(player, "fire_resistance", cfg.activeDurationSec + 1.0, 0);
        applyEffectSafe(player, "levitation", Math.max(0.8, cfg.activeDurationSec * 0.84), 0);
        applyEffectSafe(player, "speed", Math.max(0.8, cfg.activeDurationSec * 0.84), 1);
        try { player.removeEffect("slowness"); } catch {}
        try { player.removeEffect("slow_falling"); } catch {}
      } else if (mech === "eclipse_stasis") {
        // 星霜ウルト：発動開始時に術者へ超加速を1回だけ付与（毎秒再付与しない）
        applyEffectSafe(player, "speed", Math.max(1.5, cfg.activeDurationSec * 0.9), 2);
        applyEffectSafe(player, "jump_boost", Math.max(1.5, cfg.activeDurationSec * 0.9), 1);
      } else if (mech === "fog_of_lost_souls") {
        // 霧影ウルト：透明・暗視・加速を開始時に1回だけ付与
        applyEffectSafe(player, "invisibility", cfg.activeDurationSec, 0);
        applyEffectSafe(player, "night_vision", cfg.activeDurationSec + 1.5, 0);
        applyEffectSafe(player, "speed", cfg.activeDurationSec, 1);
      }
    }

    // 3Dモデルの現在の位置・スケール・アクティブ判定をhitboxTrackから1:1取得
    // ※Bedrockエンティティ座標系では model +X が術者の左手側(-right)に対応
    const tr = sampleHitboxTrack(cfg, progress);
    const left = { x: -right.x, y: 0, z: -right.z };
    const boxCenter = {
      x: origin.x + left.x * tr.x + forward.x * tr.z,
      y: origin.y + tr.y,
      z: origin.z + left.z * tr.x + forward.z * tr.z,
    };
    const activeHitbox =
      typeof tr.w === "number"
        ? {
            width: Math.max(0, tr.w),
            height: Math.max(0, tr.h),
            depth: Math.max(0, tr.d),
          }
        : {
            width: Math.max(0, cfg.hitbox.width * tr.scale),
            height: Math.max(0, cfg.hitbox.height * tr.scale),
            depth: Math.max(0, cfg.hitbox.depth * tr.scale),
          };

    const getTargetsInBox = (center, hitbox, radiusPad = 0.8) => {
      if (!hitbox || hitbox.width <= 0.05 || hitbox.height <= 0.05 || hitbox.depth <= 0.05) {
        return [];
      }
      const searchR = Math.max(hitbox.width, hitbox.depth, hitbox.height) * 0.75 + radiusPad;
      const resultMap = new Map();
      const list = dim.getEntities({
        location: center,
        maxDistance: searchR,
        excludeFamilies: ["elemental_vfx", "inanimate"],
        excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"],
      });
      for (const target of list) {
        if (!isValidCombatTarget(target, player.id)) continue;
        const tc = { x: target.location.x, y: target.location.y + 0.9, z: target.location.z };
        if (isInsideOrientedHitbox(tc, center, forward, right, hitbox)) {
          resultMap.set(target.id, target);
        }
      }
      return Array.from(resultMap.values());
    };

    // ----- 1. 火・スキル：踏み込み突進＋2連X斬り・炎上 -----
    if (mech === "dash_cross") {
      if (tr.active) {
        const isCrossPhase = progress >= 0.38;
        const usedSet = isCrossPhase ? secondaryHitIds : hitEntityIds;
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (usedSet.has(target.id)) continue;
          usedSet.add(target.id);
          applyDamageSafe(target, isCrossPhase ? Math.ceil(cfg.damage * 1.2) : cfg.damage, player);
          applyBurnSafe(target, 4);
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH * (isCrossPhase ? 1.15 : 0.6), cfg.knockbackV);
          playElementSound(dim, cfg.element, "hit", target.location, isCrossPhase ? 1.1 : 0.85);
        }
      }
    }
    // ----- 2. 火・ウルト：螺旋3連続炎上＋終点爆発 -----
    else if (mech === "fire_helix_dragon") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          const hits = multiHitCounts.get(target.id) ?? 0;
          const lastTick = lastHitTickMap.get(target.id) ?? -99;
          if (hits >= 3 || activeStep - lastTick < 6) continue;
          multiHitCounts.set(target.id, hits + 1);
          lastHitTickMap.set(target.id, activeStep);
          applyDamageSafe(target, cfg.damage, player);
          applyBurnSafe(target, 6);
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH * 0.65, 0.32);
        }
      }
      if (!finalBurstDone && progress >= 0.85) {
        finalBurstDone = true;
        playSoundSafe(dim, "random.explode", boxCenter, 0.9, 1.0);
        const blastR = Math.max(activeHitbox.width, activeHitbox.depth) * 0.5 + 1.5;
        const blast = dim.getEntities({ location: boxCenter, maxDistance: blastR, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of blast) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, Math.max(4, Math.round(cfg.damage * 0.85)), player);
          applyBurnSafe(t, 5);
          applyImpulseSafe(t, t.location.x - boxCenter.x, t.location.z - boxCenter.z, 1.85, 0.68);
        }
      }
    }
    // ----- 3. 水・スキル：周囲から渦の中心へ引き寄せて凍結足止め -----
    else if (mech === "pull_freeze") {
      if (tr.active && activeStep % 3 === 0) {
        const pullR = Math.max(activeHitbox.width, activeHitbox.depth) * 0.5 + 2.0;
        const pullList = dim.getEntities({ location: boxCenter, maxDistance: pullR, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of pullList) {
          if (!isValidCombatTarget(t, player.id)) continue;
          pullTowardPoint(t, boxCenter, 0.95, 0.1);
        }
      }
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          pullTowardPoint(target, boxCenter, 0.7, 0.45);
          applyEffectSafe(target, "slowness", 3.5, 3);
          applyEffectSafe(target, "mining_fatigue", 3.0, 1);
          playElementSound(dim, cfg.element, "hit", target.location, 1.0);
        }
      }
    }
    // ----- 4. 水・ウルト：津波壁で最大3回連続押し流し -----
    else if (mech === "tsunami_push") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          const hits = multiHitCounts.get(target.id) ?? 0;
          const lastTick = lastHitTickMap.get(target.id) ?? -99;
          if (hits >= 3 || activeStep - lastTick < 7) continue;
          multiHitCounts.set(target.id, hits + 1);
          lastHitTickMap.set(target.id, activeStep);
          applyDamageSafe(target, cfg.damage, player);
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH * 0.9, 0.35);
          applyEffectSafe(target, "slowness", cfg.effectDurationSec, cfg.effectAmplifier);
        }
      }
    }
    // ----- 5. 土・スキル：耐性シールド突進＋連続押し出し -----
    else if (mech === "shield_ram") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH * 1.25, 0.42);
          applyEffectSafe(target, "slowness", 2.0, 2);
          playSoundSafe(dim, "mob.irongolem.hit", target.location, 0.9, 0.7);
        }
      }
    }
    // ----- 6. 土・ウルト：高高度打ち上げ＋全方位360°衝撃波 -----
    else if (mech === "meteor_slam") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyImpulseSafe(target, forward.x, forward.z, 1.2, 1.28);
          applyEffectSafe(target, "mining_fatigue", 4.0, 2);
          applyEffectSafe(target, "slowness", 3.0, 2);
        }
      }
      if (!finalBurstDone && progress >= 0.35) {
        finalBurstDone = true;
        playSoundSafe(dim, "random.explode", boxCenter, 1.0, 0.65);
        const shockR = Math.max(activeHitbox.width, activeHitbox.depth) * 0.5 + 2.2;
        const shock = dim.getEntities({ location: boxCenter, maxDistance: shockR, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of shock) {
          if (!isValidCombatTarget(t, player.id)) continue;
          const dx = t.location.x - boxCenter.x;
          const dz = t.location.z - boxCenter.z;
          applyImpulseSafe(t, dx, dz, 2.1, 0.88);
          if (!hitEntityIds.has(t.id)) {
            hitEntityIds.add(t.id);
            applyDamageSafe(t, Math.round(cfg.damage * 0.55), player);
            applyEffectSafe(t, "slowness", 2.5, 1);
          }
        }
      }
    }
    // ----- 7. 風・スキル：行きと帰りの2回ヒット・往復ブーメラン -----
    else if (mech === "boomerang_return") {
      if (tr.active) {
        const returning = progress > 0.5;
        const usedSet = returning ? secondaryHitIds : hitEntityIds;
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (usedSet.has(target.id)) continue;
          usedSet.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          if (returning) {
            // 復路は術者側へ引き戻す！
            pullTowardPoint(target, player.location, 1.35, 0.45);
          } else {
            applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH, cfg.knockbackV);
          }
          playElementSound(dim, cfg.element, "hit", target.location, returning ? 1.1 : 0.9);
        }
      }
    }
    // ----- 8. 風・ウルト：継続吸引＆空中浮遊ジャングル -----
    else if (mech === "cyclone_vortex") {
      if (tr.active && activeStep % 4 === 0) {
        const swirlR = Math.max(activeHitbox.width, activeHitbox.depth) * 0.5 + 2.5;
        const swirlList = dim.getEntities({ location: boxCenter, maxDistance: swirlR, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of swirlList) {
          if (!isValidCombatTarget(t, player.id)) continue;
          pullTowardPoint(t, boxCenter, 0.9, 0.42);
        }
      }
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          const hits = multiHitCounts.get(target.id) ?? 0;
          const lastTick = lastHitTickMap.get(target.id) ?? -99;
          if (hits >= 3 || activeStep - lastTick < 9) continue;
          multiHitCounts.set(target.id, hits + 1);
          lastHitTickMap.set(target.id, activeStep);
          applyDamageSafe(target, cfg.damage, player);
          applyEffectSafe(target, "levitation", 1.8, 1);
          pullTowardPoint(target, boxCenter, 0.6, 0.55);
        }
      }
    }
    // ----- 9. 雷・スキル：連鎖チェインライトニング（周囲2体へ跳躍） -----
    else if (mech === "chain_tesla") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyEffectSafe(target, "slowness", 1.6, 3);
          applyEffectSafe(target, "weakness", 2.0, 0);
          playSoundSafe(dim, "ambient.weather.thunder", target.location, 0.6, 1.5);
          // 周囲5.5m以内の敵へ最大2体チェイン連鎖！
          const chainTargets = dim.getEntities({ location: target.location, maxDistance: 5.5, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let jumps = 0;
          for (const chained of chainTargets) {
            if (jumps >= 2) break;
            if (!isValidCombatTarget(chained, player.id) || chained.id === target.id || hitEntityIds.has(chained.id)) continue;
            jumps++;
            hitEntityIds.add(chained.id);
            applyDamageSafe(chained, Math.max(3, Math.round(cfg.damage * 0.7)), player);
            applyEffectSafe(chained, "slowness", 1.4, 3);
            applyEffectSafe(chained, "weakness", 1.6, 0);
            playSoundSafe(dim, "ambient.weather.thunder", chained.location, 0.55, 1.8);
          }
        }
      }
    }
    // ----- 10. 雷・ウルト：3Dモデル軌道と1:1で一致する直線レールガン雷槍 -----
    else if (mech === "railgun_beam") {
      if (tr.active) {
        if (!secondaryHitIds.has("__railgun_sfx")) {
          secondaryHitIds.add("__railgun_sfx");
          playSoundSafe(dim, "ambient.weather.thunder", boxCenter, 1.0, 0.9);
        }
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH * 1.15, 0.45);
          applyEffectSafe(target, "slowness", 2.0, 3);
        }
      }
    }
    // ----- 11. 溶岩・スキル：4段階の時間差連鎖噴火＋炎上 -----
    else if (mech === "erupt_line") {
      if (tr.active) {
        const stepIdx = Math.min(3, Math.floor(progress * 4));
        if (stepIdx > lastEruptStep) {
          lastEruptStep = stepIdx;
          playSoundSafe(dim, "random.fizz", boxCenter, 0.85, 0.7);
          for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
            applyDamageSafe(target, cfg.damage, player);
            applyBurnSafe(target, 3);
            applyImpulseSafe(target, forward.x, forward.z, 0.65, 0.68);
          }
        }
      }
    }
    // ----- 12. 溶岩・ウルト：火口持続4回脈動＋最後の大噴火 -----
    else if (mech === "caldera_zone") {
      if (tr.active) {
        const pulseIdx = Math.min(3, Math.floor(progress * 4));
        if (pulseIdx > lastPulseStep) {
          lastPulseStep = pulseIdx;
          playSoundSafe(dim, "random.fizz", boxCenter, 0.9, 0.6);
          for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
            applyDamageSafe(target, cfg.damage, player);
            applyBurnSafe(target, 4);
            applyImpulseSafe(target, 0, 0, 0, 0.35);
          }
        }
      }
      if (!finalBurstDone && progress >= 0.82) {
        finalBurstDone = true;
        playSoundSafe(dim, "random.explode", boxCenter, 1.0, 0.75);
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          applyDamageSafe(target, Math.max(4, cfg.damage), player);
          applyBurnSafe(target, 5);
          applyImpulseSafe(target, target.location.x - boxCenter.x, target.location.z - boxCenter.z, 2.2, 0.92);
        }
      }
    }
    // ----- 13. 鋼鉄・スキル：ワイヤーで術者の目の前へ引き戻し（弱体化調整済み） -----
    else if (mech === "grapple_pull") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          const pullSpot = {
            x: player.location.x + forward.x * 1.6,
            y: player.location.y,
            z: player.location.z + forward.z * 1.6,
          };
          pullTowardPoint(target, pullSpot, 1.65, 0.25);
          applyEffectSafe(target, "slowness", 1.3, 0);
          playSoundSafe(dim, "random.anvil_use", target.location, 0.7, 1.4);
        }
      }
    }
    // ----- 14. 鋼鉄・ウルト：左右の巨壁で中央へ挟み潰し（弱体化調整済み） -----
    else if (mech === "iron_crush") {
      if (tr.active) {
        if (progress >= 0.15 && progress <= 0.6 && activeStep % 4 === 0) {
          for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
            // 中央ライン（forward軸）へ向かって横方向に挟み潰す
            const dx = target.location.x - boxCenter.x;
            const dz = target.location.z - boxCenter.z;
            const sideOffset = dx * right.x + dz * right.z;
            if (Math.abs(sideOffset) > 0.25) {
              const sign = sideOffset > 0 ? -1 : 1;
              applyImpulseSafe(target, right.x * sign, right.z * sign, 0.85, 0.1);
            }
          }
        }
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyEffectSafe(target, "slowness", 2.0, 1);
          playSoundSafe(dim, "random.anvil_land", boxCenter, 0.9, 0.8);
        }
      }
    }
    // ----- 15. 血潮・スキル：吸血ドレイン（+3HP回復）＋衰弱 -----
    else if (mech === "lifesteal_tendril") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyEffectSafe(target, "wither", 3.0, 0);
          applyEffectSafe(target, "weakness", 3.0, 0);
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH * 0.65, 0.25);
          healEntityHp(player, 3);
          playSoundSafe(dim, "random.drink", player.location, 0.65, 1.4);
        }
      }
    }
    // ----- 16. 血潮・ウルト：傀儡引き寄せ浮かせ＋大量吸血（+4HP/体） -----
    else if (mech === "blood_puppet") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          pullTowardPoint(target, boxCenter, 1.25, 0.72);
          applyEffectSafe(target, "wither", 4.0, 1);
          applyEffectSafe(target, "weakness", 4.0, 1);
          applyEffectSafe(target, "blindness", 0.8, 0);
          healEntityHp(player, 4);
          playSoundSafe(dim, "mob.wither.shoot", target.location, 0.7, 0.9);
        }
      }
    }
    // ----- 17. 砂塵・スキル：後方離脱しながら盲目煙幕 -----
    else if (mech === "sand_blind_retreat") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyEffectSafe(target, "blindness", 1.2, 0);
          applyEffectSafe(target, "slowness", 2.0, 0);
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH, cfg.knockbackV);
          playElementSound(dim, cfg.element, "hit", target.location, 1.0);
        }
      }
    }
    // ----- 18. 砂塵・ウルト：旋回砂嵐（接線方向へ振り回す＋控えめな盲目） -----
    else if (mech === "sandstorm_disorient") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          const hits = multiHitCounts.get(target.id) ?? 0;
          const lastTick = lastHitTickMap.get(target.id) ?? -99;
          if (hits >= 3 || activeStep - lastTick < 8) continue;
          multiHitCounts.set(target.id, hits + 1);
          lastHitTickMap.set(target.id, activeStep);
          applyDamageSafe(target, cfg.damage, player);
          if (hits === 0) {
            applyEffectSafe(target, "blindness", 1.2, 0);
          }
          applyEffectSafe(target, "slowness", 1.5, 0);
          // 中心からの接線方向へぐるぐる振り回す！
          const dx = target.location.x - boxCenter.x;
          const dz = target.location.z - boxCenter.z;
          applyImpulseSafe(target, -dz, dx, 1.35, 0.42);
        }
      }
    }
    // ----- 19. 翠蔦・スキル：完全足止め（根縛＆ジャンプ封じ）＋毒＋自分再生 -----
    else if (mech === "root_snare") {
      if (tr.active) {
        for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          applyDamageSafe(target, cfg.damage, player);
          applyEffectSafe(target, "poison", 2.0, 0);
          applyEffectSafe(target, "slowness", 1.5, 2);
          if (target.typeId === "minecraft:player") {
            lockPlayerJump(target, true, 16);
            system.runTimeout(() => {
              if (target.isValid() && !castingPlayers.has(target.id)) {
                lockPlayerJump(target, false, 0);
              }
            }, 16);
          }
          applyEffectSafe(player, "regeneration", 2.0, 0);
          playElementSound(dim, cfg.element, "hit", target.location, 1.0);
        }
      }
    }
    // ----- 20. 翠蔦・ウルト：逃走阻止の巨根檻＋聖域再生 -----
    else if (mech === "sanctuary_cage") {
      if (tr.active) {
        if (activeStep % 4 === 0) {
          const cageRadius = Math.max(2.0, activeHitbox.width * 0.5);
          const insideList = dim.getEntities({ location: boxCenter, maxDistance: cageRadius + 0.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          for (const t of insideList) {
            if (!isValidCombatTarget(t, player.id)) continue;
            const dist = Math.hypot(t.location.x - boxCenter.x, t.location.z - boxCenter.z);
            if (dist >= cageRadius * 0.65) {
              pullTowardPoint(t, boxCenter, 0.8, 0.1);
            }
          }
          if (player.isValid()) {
            const pDist = Math.hypot(player.location.x - boxCenter.x, player.location.z - boxCenter.z);
            if (pDist <= cageRadius + 2.5) {
              applyEffectSafe(player, "regeneration", 1.2, 0);
              applyEffectSafe(player, "resistance", 1.2, 0);
            }
          }
        }
        const pulseIdx = Math.min(3, Math.floor(progress * 4));
        if (pulseIdx > lastPulseStep) {
          lastPulseStep = pulseIdx;
          for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
            applyDamageSafe(target, cfg.damage, player);
            applyEffectSafe(target, "poison", 2.5, 0);
            applyEffectSafe(target, "slowness", 1.4, 1);
          }
        }
      }
    }
    // ----- 21. 霧影・スキル：HP・位置・目線を3秒前に戻す時間逆行 -----
    else if (mech === "phantom_blink") {
      if (!secondaryHitIds.has("__mist_blink")) {
        secondaryHitIds.add("__mist_blink");
        const nowRewind = Date.now();
        const snap = getMistRewindSnapshot(player, nowRewind);
        if (!snap) {
          setHeldActionBar(player, "§7✦ 3秒前の記録を準備中…", 1000, 2);
          try { player.playSound("note.bass", { volume: 0.5, pitch: 0.9 }); } catch {}
        } else {
          const departLoc = { x: player.location.x, y: player.location.y, z: player.location.z };
          let curHpText = "?";
          let nextHpText = "?";
          let curHpComp = null;
          try {
            curHpComp = player.getComponent("minecraft:health");
            if (curHpComp && typeof curHpComp.currentValue === "number") {
              curHpText = (Math.round(curHpComp.currentValue * 2) / 2).toFixed(1).replace(/\\.0$/, "");
            }
          } catch {}
          spawnCircleParticles(dim, departLoc, 1.3, 6, "minecraft:crit_particle", 0.55);
          spawnCircleParticles(dim, departLoc, 0.9, 4, "minecraft:crit_particle", 0.9);
          playSoundSafe(dim, "mob.endermen.portal", departLoc, 0.85, 0.9);
          let destDim = dim;
          const sameDim = !snap.dimId || snap.dimId === dim.id;
          if (!sameDim) {
            try { destDim = world.getDimension(snap.dimId); } catch { destDim = dim; }
          }
          if (sameDim) {
            spawnLineParticles(dim, departLoc, snap.loc, 5, "minecraft:crit_particle");
          }
          const tpOpts = {
            checkForBlocks: false,
            keepVelocity: false,
            dimension: destDim,
            ...(snap.rot
              ? { rotation: snap.rot }
              : snap.facingLoc
                ? { facingLocation: snap.facingLoc }
                : {}),
          };
          try {
            player.teleport(snap.loc, tpOpts);
          } catch {
            try {
              player.tryTeleport(
                snap.loc,
                snap.rot
                  ? { checkForBlocks: false, rotation: snap.rot }
                  : { checkForBlocks: false }
              );
            } catch {
              try { player.tryTeleport(snap.loc, { checkForBlocks: false }); } catch {}
            }
          }
          if (snap.rot && typeof player.setRotation === "function") {
            try { player.setRotation(snap.rot); } catch {}
          }
          try {
            if (!curHpComp) curHpComp = player.getComponent("minecraft:health");
            if (curHpComp && typeof curHpComp.effectiveMax === "number") {
              const targetHp = Math.max(1, Math.min(curHpComp.effectiveMax, snap.hp));
              curHpComp.setCurrentValue(targetHp);
              nextHpText = (Math.round(targetHp * 2) / 2).toFixed(1).replace(/\\.0$/, "");
            }
          } catch {}
          spawnCircleParticles(destDim, snap.loc, 1.4, 6, "minecraft:crit_particle", 0.7);
          playSoundSafe(destDim, "mob.endermen.portal", snap.loc, 0.95, 1.4);
          playSoundSafe(destDim, "note.chime", snap.loc, 0.85, 1.65);
          try {
            const nearFoes = destDim.getEntities({ location: snap.loc, maxDistance: 6.0, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
            for (const f of nearFoes) {
              if (!isValidCombatTarget(f, player.id)) continue;
              playTargetCue(f, "mob.endermen.portal", 0.8, 1.45);
            }
          } catch {}
          const secAgo = Math.max(0.1, (nowRewind - snap.at) / 1000).toFixed(1);
          setHeldActionBar(
            player,
            "§b§l✦ " + secAgo + "秒前へ逆行！ §fHP " + curHpText + " → §a" + nextHpText,
            1800,
            3
          );
          mistHistoryMap.delete(player.id);
        }
      }
    }
    // ----- 22. 霧影・ウルト：迷魂の濃霧（境界リング表示＋透明領域＋短時間撹乱） -----
    else if (mech === "fog_of_lost_souls") {
      if (tr.active) {
        const remSec = Math.max(0, ((activeTicks - activeStep) / 20)).toFixed(1);
        if (activeStep % 12 === 1) {
          spawnCircleParticles(dim, boxCenter, 4.4, 6, "minecraft:crit_particle", 0.45);
        }
        if (player.isValid() && activeStep % 16 === 1) {
          setHeldActionBar(player, "§3§l☁ 迷魂の濃霧 §f(透明＆高速中) §7残り " + remSec + "s", 900, 2);
        }
        if (activeStep % 18 === 1 && progress < 0.9) {
          for (const target of getTargetsInBox(boxCenter, activeHitbox, 1.2)) {
            applyDamageSafe(target, cfg.damage, player);
            applyEffectSafe(target, "darkness", 0.9, 0);
            applyEffectSafe(target, "nausea", 1.2, 0);
            const randAng = Math.random() * Math.PI * 2;
            applyImpulseSafe(target, Math.cos(randAng), Math.sin(randAng), cfg.knockbackH, cfg.knockbackV);
            spawnCircleParticles(dim, target.location, 1.0, 5, "minecraft:crit_particle", 0.8);
            playSoundSafe(dim, "mob.endermen.portal", target.location, 0.75, 0.85);
            playTargetCue(target, "mob.phantom.ambient", 0.85, 0.65);
            playTargetCue(target, "mob.endermen.portal", 0.75, 0.75);
          }
        }
        if (!finalBurstDone && progress >= 0.92) {
          finalBurstDone = true;
          playSoundSafe(dim, "mob.phantom.swoop", boxCenter, 0.95, 0.65);
          for (const target of getTargetsInBox(boxCenter, activeHitbox, 1.4)) {
            applyImpulseSafe(target, target.location.x - boxCenter.x, target.location.z - boxCenter.z, cfg.knockbackH * 1.15, 0.42);
          }
        }
      }
    }
    // ----- 23. 鏡反・スキル：パリィ結界＋デバフ全解除＋2.2倍カウンター＆HP回復 -----
    else if (mech === "chi_parry") {
      if (!secondaryHitIds.has("__parry_cleanse")) {
        secondaryHitIds.add("__parry_cleanse");
        const debuffs = ["poison", "wither", "slowness", "blindness", "mining_fatigue", "nausea", "darkness"];
        let cleansed = 0;
        for (const eff of debuffs) {
          try {
            const act = player.getEffect(eff);
            if (act && act.duration > 0) cleansed++;
            player.removeEffect(eff);
          } catch {}
        }
        try { player.extinguishFire(false); } catch {}
        applyEffectSafe(player, "resistance", cfg.activeDurationSec + 0.5, 3);
        applyEffectSafe(player, "absorption", 5.0, 1);
        setHeldActionBar(
          player,
          "§e§l◇ 鏡の構え！ §f攻撃を受けると2.2倍反撃" + (cleansed > 0 ? " §a(浄化" + cleansed + "個)" : ""),
          1400,
          2
        );
      }
      if (tr.active) {
        if (activeStep % 4 === 1 && player.isValid()) {
          spawnCircleParticles(dim, player.location, 1.45, 6, "minecraft:crit_particle", 1.05);
        }
        for (const target of getTargetsInBox(boxCenter, activeHitbox, 1.1)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          const recent = lastAttackerMap.get(player.id);
          const isCounter = recent && recent.attackerId === target.id && Date.now() - recent.at < 2800;
          const mult = isCounter ? 2.2 : 1.5;
          const finalDmg = Math.round(cfg.damage * mult);
          applyDamageSafe(target, finalDmg, player);
          applyImpulseSafe(target, target.location.x - player.location.x, target.location.z - player.location.z, cfg.knockbackH, cfg.knockbackV);
          applyEffectSafe(target, "weakness", 0.8, 1);
          spawnCircleParticles(dim, target.location, isCounter ? 2.0 : 1.2, isCounter ? 8 : 5, "minecraft:crit_particle", 1.1);
          playSoundSafe(dim, "random.anvil_land", target.location, isCounter ? 1.0 : 0.85, isCounter ? 1.65 : 1.45);
          if (isCounter) {
            healEntityHp(player, 3);
            applyEffectSafe(player, "speed", 2.0, 0);
            try { player.playSound("note.chime", { volume: 0.9, pitch: 1.55 }); } catch {}
            notifyPlayerStatus(
              player,
              "§6§l受け流し成功！",
              "§6§l★ PERFECT PARRY! §e2.2倍反撃 (" + finalDmg + "dmg)＋HP回復！",
              1600,
              3
            );
            playTargetCue(target, "random.anvil_land", 1.0, 1.65);
            playTargetCue(target, "random.glass", 0.9, 1.45);
            playTargetCue(target, "note.chime", 0.85, 1.8);
          } else {
            setHeldActionBar(player, "§e§l◇ 鏡弾き HIT! §f1.5倍反撃 (" + finalDmg + "dmg)", 1100, 2);
            playTargetCue(target, "random.anvil_land", 0.85, 1.45);
            playTargetCue(target, "random.glass", 0.75, 1.2);
          }
        }
      }
      if (activeStep >= activeTicks - 2 && hitEntityIds.size === 0 && player.isValid()) {
        playSoundSafe(dim, "random.glass", player.location, 0.55, 1.35);
      }
    }
    // ----- 24. 鏡反・ウルト：状態異常を敵へ転写＋減少HP比例の逆転砲 -----
    else if (mech === "redirect_judgment") {
      if (!secondaryHitIds.has("__mirror_transfer")) {
        secondaryHitIds.add("__mirror_transfer");
        const transferList = [];
        const debuffs = ["poison", "wither", "slowness", "blindness", "mining_fatigue", "nausea", "darkness"];
        for (const eff of debuffs) {
          try {
            const active = player.getEffect(eff);
            if (active && active.duration > 0) {
              transferList.push([eff, Math.min(1.5, Math.max(0.6, active.duration / 20)), active.amplifier ?? 0]);
              player.removeEffect(eff);
            }
          } catch {}
        }
        try { player.extinguishFire(false); } catch {}
        applyEffectSafe(player, "resistance", 2.0, 3);
        const hpComp = (() => { try { return player.getComponent("minecraft:health"); } catch { return null; } })();
        const missingHp = hpComp ? Math.max(0, hpComp.effectiveMax - hpComp.currentValue) : 0;
        const bonusDmg = Math.round(missingHp * 0.8);
        mirrorTransferMap.set(player.id, { list: transferList, bonus: bonusDmg });
        setHeldActionBar(
          player,
          "§e§l☀ 雷光反転！ §f逆転ボーナス +" + bonusDmg + "dmg" + (transferList.length > 0 ? " / 転写" + transferList.length + "種" : ""),
          1500,
          3
        );
      }
      if (tr.active) {
        if (activeStep % 3 === 1) {
          spawnLineParticles(dim, origin, boxCenter, 4, "minecraft:crit_particle");
        }
        const stored = mirrorTransferMap.get(player.id) || { list: [], bonus: 0 };
        const tList = stored.list;
        const bDmg = stored.bonus;
        for (const target of getTargetsInBox(boxCenter, activeHitbox, 1.0)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          const totalDmg = cfg.damage + bDmg;
          applyDamageSafe(target, totalDmg, player);
          applyEffectSafe(target, "weakness", 1.0, 1);
          for (const [effId, durSec, amp] of tList) {
            applyEffectSafe(target, effId, durSec, amp);
          }
          applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH, cfg.knockbackV);
          spawnCircleParticles(dim, target.location, 1.8, 8, "minecraft:crit_particle", 1.0);
          playSoundSafe(dim, "ambient.weather.thunder", target.location, 0.9, 1.35);
          playTargetCue(target, "ambient.weather.thunder", 0.95, 1.3);
          playTargetCue(target, "block.beacon.deactivate", 0.85, 1.45);
          if (tList.length > 0) {
            playTargetCue(target, "mob.evocation_illager.cast_spell", 0.9, 1.4);
          }
        }
      }
    }
    // ----- 25. 音響・スキル：慣性停止＋詠唱妨害＋発動中CTを+1.5秒延長 -----
    else if (mech === "echo_disarm") {
      if (tr.active) {
        if (activeStep % 2 === 1) {
          spawnCircleParticles(dim, boxCenter, 2.2, 6, "minecraft:note_particle", 0.35);
        }
        for (const target of getTargetsInBox(boxCenter, activeHitbox, 0.9)) {
          if (hitEntityIds.has(target.id)) continue;
          hitEntityIds.add(target.id);
          const interrupted = castingPlayers.has(target.id);
          applyDamageSafe(target, cfg.damage + (interrupted ? 2 : 0), player);
          try { target.applyKnockback(0, 0, 0, 0); } catch {}
          applyEffectSafe(target, "mining_fatigue", 0.8, 1);
          applyEffectSafe(target, "slowness", 0.5, 1);
          let extendedCount = 0;
          if (target.typeId === "minecraft:player") {
            const prefix = target.id + ":";
            for (const cdKey of Array.from(cooldownActiveKeys)) {
              if (cdKey.startsWith(prefix)) {
                const curReady = cooldownMap.get(cdKey) ?? 0;
                if (curReady > Date.now()) {
                  cooldownMap.set(cdKey, curReady + 1500);
                  extendedCount++;
                }
              }
            }
          }
          spawnCircleParticles(dim, target.location, 1.4, 6, "minecraft:note_particle", 1.1);
          playSoundSafe(dim, "note.chime", target.location, 0.95, 1.0);
          system.runTimeout(() => { if (target.isValid()) playSoundSafe(dim, "note.chime", target.location, 0.85, 1.35); }, 3);
          system.runTimeout(() => { if (target.isValid()) playSoundSafe(dim, "note.chime", target.location, 0.8, 1.7); }, 6);
          if (interrupted) {
            setHeldActionBar(player, "§a§l♪ 詠唱妨害 HIT！ §e+2dmg" + (extendedCount > 0 ? "＆CT +1.5秒" : ""), 1400, 3);
            playTargetCue(target, "random.anvil_land", 0.9, 0.9);
            playTargetCue(target, "note.bass", 0.95, 0.55);
          } else if (extendedCount > 0) {
            setHeldActionBar(player, "§3§l♪ 破音 HIT！ §b相手の技CTを +1.5秒延長！", 1400, 2);
            playTargetCue(target, "note.hat", 0.95, 1.8);
            system.runTimeout(() => {
              if (target.isValid()) playTargetCue(target, "note.chime", 0.95, 0.75);
            }, 3);
          } else {
            setHeldActionBar(player, "§3§l♪ 破音 HIT！ §f移動停止！", 1100, 2);
            playTargetCue(target, "note.chime", 0.9, 1.0);
          }
        }
      }
    }
    // ----- 26. 音響・ウルト：矢消去(9m)＋術者滑空＋3拍子バウンス（①打上→②吹飛→③叩落） -----
    else if (mech === "sky_bison_roar") {
      if (tr.active) {
        if (activeStep % 4 === 1) {
          applyEffectSafe(player, "slow_falling", 1.6, 0);
          const arrows = dim.getEntities({ location: boxCenter, maxDistance: 9.0, type: "minecraft:arrow" });
          let blocked = 0;
          for (const ar of arrows) {
            try {
              spawnParticleBudgeted(dim, "minecraft:crit_particle", ar.location);
              ar.remove();
              blocked++;
            } catch {}
          }
          if (blocked > 0) {
            playSoundSafe(dim, "note.pling", boxCenter, 0.85, 1.8);
            setHeldActionBar(player, "§a§l♪ 矢を音波で " + blocked + "本 弾いた！", 900, 2);
          }
        }
        const beatIdx = Math.min(5, Math.floor(progress * 6));
        if (beatIdx > lastPulseStep) {
          lastPulseStep = beatIdx;
          const phase3 = beatIdx % 3;
          const beatCasterLabel =
            phase3 === 0 ? "§e♪ 轟咆 ① 打上！ (UP)" : phase3 === 1 ? "§b♪ 轟咆 ② 吹飛！ (OUT)" : "§c♪ 轟咆 ③ 叩落！ (SLAM)";
          playSoundSafe(dim, phase3 === 0 ? "note.bass" : phase3 === 1 ? "note.pling" : "mob.ravager.roar", boxCenter, 0.9, phase3 === 0 ? 0.8 : phase3 === 1 ? 1.2 : 0.65);
          spawnCircleParticles(dim, boxCenter, phase3 === 1 ? 6.0 : 4.2, 8, "minecraft:note_particle", phase3 === 0 ? 0.35 : phase3 === 2 ? 2.1 : 1.1);
          setHeldActionBar(player, beatCasterLabel, 900, 2);
          for (const target of getTargetsInBox(boxCenter, activeHitbox, 1.0)) {
            applyDamageSafe(target, cfg.damage, player);
            applyEffectSafe(target, "mining_fatigue", 0.6, 1);
            if (phase3 === 0) applyImpulseSafe(target, 0, 0, 0, 0.78);
            else if (phase3 === 1) applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH, 0.22);
            else applyImpulseSafe(target, 0, 0, 0, -0.85);
            playTargetCue(target, phase3 === 0 ? "note.bass" : phase3 === 1 ? "note.pling" : "mob.ravager.roar", 0.95, phase3 === 0 ? 0.8 : phase3 === 1 ? 1.25 : 0.65);
          }
        }
      }
    }
    // ----- 27. 星霜・スキル：敵と術者の位置を入替＋軌道表示（自動帰還なし・超軽量） -----
    else if (mech === "meteor_tether") {
      if (tr.active && !secondaryHitIds.has("__swapped")) {
        const hitList = getTargetsInBox(boxCenter, activeHitbox, 1.0);
        if (hitList.length > 0) {
          secondaryHitIds.add("__swapped");
          const foe = hitList[0];
          const pLoc = { x: player.location.x, y: player.location.y, z: player.location.z };
          const fLoc = { x: foe.location.x, y: foe.location.y, z: foe.location.z };
          spawnLineParticles(dim, pLoc, fLoc, 4, "minecraft:crit_particle");
          spawnCircleParticles(dim, pLoc, 1.2, 5, "minecraft:crit_particle", 0.5);
          spawnCircleParticles(dim, fLoc, 1.2, 5, "minecraft:crit_particle", 0.5);
          try { player.tryTeleport(fLoc, { checkForBlocks: true }); } catch {}
          try { foe.tryTeleport(pLoc, { checkForBlocks: true }); } catch {}
          applyDamageSafe(foe, cfg.damage, player);
          applyEffectSafe(foe, "slowness", 0.6, 2);
          applyImpulseSafe(foe, 0, 0, 0, -0.95);
          applyEffectSafe(player, "jump_boost", 3.0, 1);
          applyEffectSafe(player, "slow_falling", 3.0, 0);
          playSoundSafe(dim, "mob.endermen.portal", pLoc, 1.0, 1.4);
          playSoundSafe(dim, "mob.endermen.portal", fLoc, 1.0, 1.1);
          setHeldActionBar(player, "§d§l⇄ 位置入替成功！", 1100, 2);
          playTargetCue(foe, "mob.endermen.portal", 1.0, 1.45);
          playTargetCue(foe, "block.beacon.power", 0.85, 1.7);
        }
      }
    }
    // ----- 28. 星霜・ウルト：黒太陽の日食（超軽量版：単一スキャン・endrod最小演出・コマンド連打ゼロ） -----
    else if (mech === "eclipse_stasis") {
      if (tr.active) {
        const collapseTick = Math.floor(activeTicks * 0.86);
        const remToCollapse = Math.max(0, (collapseTick - activeStep) / 20).toFixed(1);
        // ボーダー（境界）パーティクルは非表示
        if (progress < 0.86) {
          if (activeStep % 10 === 1) {
            if (player.isValid()) {
              setHeldActionBar(player, "§6§l◉ 日食の時停 §e(超加速中) §7→ 崩壊まで " + remToCollapse + "s", 900, 2);
            }
            if (progress >= 0.62) {
              playSoundSafe(dim, "note.hat", boxCenter, 0.85, 0.9 + (progress - 0.62) * 3.0);
            }
            // 矢の停止と敵の凍結を1回のgetEntitiesスキャンに統合（負荷を大幅削減・コマンド連打なし）
            const nearEntities = dim.getEntities({
              location: boxCenter,
              maxDistance: 10.2,
              excludeFamilies: ["elemental_vfx", "inanimate"],
              excludeTypes: ["minecraft:item", "minecraft:xp_orb"],
            });
            let stoppedArrows = 0;
            for (const ent of nearEntities) {
              if (!ent || !ent.isValid()) continue;
              if (ent.typeId === "minecraft:arrow") {
                try {
                  ent.remove();
                  stoppedArrows++;
                } catch {}
                continue;
              }
              if (!isValidCombatTarget(ent, player.id)) continue;
              const tc = { x: ent.location.x, y: ent.location.y + 0.9, z: ent.location.z };
              if (!isInsideOrientedHitbox(tc, boxCenter, forward, right, activeHitbox)) continue;
              try { ent.applyKnockback(0, 0, 0, 0); } catch {}
              applyEffectSafe(ent, "slowness", 1.1, 10);
              applyEffectSafe(ent, "mining_fatigue", 1.1, 4);
              if (ent.typeId === "minecraft:player" && activeStep % 20 === 1) {
                playTargetCue(ent, "block.beacon.deactivate", 0.65, 0.55);
              }
            }
            if (stoppedArrows > 0 && player.isValid()) {
              setHeldActionBar(player, "§e§l◉ 矢 " + stoppedArrows + "本 を時停で停止！", 800, 2);
            }
          }
        } else if (!finalBurstDone) {
          finalBurstDone = true;
          playSoundSafe(dim, "random.explode", boxCenter, 1.0, 0.5);
          playSoundSafe(dim, "ambient.weather.thunder", boxCenter, 0.9, 1.15);
          spawnCircleParticles(dim, boxCenter, 6.7, 8, "minecraft:endrod", 1.0);
          spawnCircleParticles(dim, boxCenter, 4.8, 8, "minecraft:critical_hit_emitter", 1.4);
          let burstHits = 0;
          for (const target of getTargetsInBox(boxCenter, activeHitbox, 1.5)) {
            burstHits++;
            applyDamageSafe(target, cfg.damage, player);
            applyImpulseSafe(target, target.location.x - boxCenter.x, target.location.z - boxCenter.z, cfg.knockbackH, cfg.knockbackV);
          }
          if (player.isValid()) {
            setHeldActionBar(player, "§6§l★ 日食崩壊！" + (burstHits > 0 ? " §e" + burstHits + "体 HIT!" : ""), 1400, 3);
          }
        }
      }
    }
    // ----- 29. 陽炎・スキル：7秒間フィールドに残る接近起爆・誘爆連鎖式の炎機雷×3 -----
    else if (mech === "ember_mines") {
      if (!secondaryHitIds.has("__mines_planted") && progress >= 0.22) {
        secondaryHitIds.add("__mines_planted");
        const offsets = [
          { x: -right.x * 2.1 + forward.x * 2.4, z: -right.z * 2.1 + forward.z * 2.4 },
          { x: forward.x * 3.8, z: forward.z * 3.8 },
          { x: right.x * 2.1 + forward.x * 2.4, z: right.z * 2.1 + forward.z * 2.4 },
        ];
        const expiresAt = Date.now() + 5500;
        for (const off of offsets) {
          const mineLoc = { x: origin.x + off.x, y: origin.y + 0.35, z: origin.z + off.z };
          activeEmberMines.push({
            dim,
            ownerId: player.id,
            owner: player,
            loc: mineLoc,
            damage: cfg.damage,
            kbH: cfg.knockbackH,
            kbV: cfg.knockbackV,
            expiresAt,
            fuseUntil: 0,
            pulseTick: 0,
          });
          spawnCircleParticles(dim, mineLoc, 1.5, 6, "minecraft:basic_flame_particle", 0.2);
        }
        playSoundSafe(dim, "random.fizz", origin, 0.85, 1.2);
        setHeldActionBar(player, "§c§l● 陽炎の機雷×3 設置！ §7(5.5秒間・近づいた敵が起爆＆誘爆)", 1400, 2);
      }
    }
    // ----- 30. 陽炎・ウルト：最初は常に浮遊（テレポートなし）＆炎跡＋終着急降下爆撃 -----
    else if (mech === "dragon_dance_flight") {
      if (progress < 0.84) {
        const diveTick = Math.floor(activeTicks * 0.84);
        const remToDive = Math.max(0, (diveTick - activeStep) / 20).toFixed(1);
        if (player.isValid()) {
          const flyAim = getPlayerForwardAndYaw(player);
          yawDeg = flyAim.yawDeg;
          forward = flyAim.forward;
          right = flyAim.right;
          const cur = player.location;
          const look = player.getViewDirection ? player.getViewDirection() : forward;
          const hLen = Math.hypot(look.x, look.z);
          const hx = hLen > 0.05 ? look.x / hLen : forward.x;
          const hz = hLen > 0.05 ? look.z / hLen : forward.z;
          // プレイヤー自身はテレポートさせず、常に浮遊エフェクトで浮かせて移動キーで自然に滑空させる
          origin = { x: cur.x - hx * 0.18, y: cur.y, z: cur.z - hz * 0.18 };
          if (vfxEntity.isValid() && (activeStep === 1 || activeStep % 2 === 1)) {
            alignVfxEntity(vfxEntity, origin, yawDeg);
          }
          // 急降下直前まで途切れず浮遊を維持
          if (activeStep % 10 === 1) {
            const remFloatSec = Math.max(0.45, Math.min(1.0, (diveTick - activeStep) / 20 + 0.15));
            applyEffectSafe(player, "levitation", remFloatSec, 0);
          }
          if (activeStep % 6 === 1) {
            spawnParticleBudgeted(dim, "minecraft:basic_flame_particle", cur);
            spawnParticleBudgeted(dim, "minecraft:crit_particle", {
              x: cur.x - hx * 0.9,
              y: cur.y + 0.8,
              z: cur.z - hz * 0.9,
            });
          }
        }
        if (activeStep % 8 === 1 && player.isValid()) {
          if (progress >= 0.68) {
            setHeldActionBar(player, "§e§l⬇ 急降下爆撃チャージ！ §cまもなく叩きつけ (" + remToDive + "s)", 850, 2);
            playSoundSafe(dim, "note.pling", player.location, 0.65, 1.3 + (progress - 0.68) * 3.0);
          } else {
            setHeldActionBar(player, "§c§l❖ 双竜浮遊中！ §e移動キーで滑空 §7(急降下まで " + remToDive + "s)", 850, 2);
          }
        }
        if (tr.active && activeStep % 4 === 1) {
          for (const target of getTargetsInBox(player.location, activeHitbox, 0.8)) {
            const hits = multiHitCounts.get(target.id) ?? 0;
            const lastTick = lastHitTickMap.get(target.id) ?? -99;
            if (hits >= 3 || activeStep - lastTick < 12) continue;
            multiHitCounts.set(target.id, hits + 1);
            lastHitTickMap.set(target.id, activeStep);
            applyDamageSafe(target, cfg.damage, player);
            applyBurnSafe(target, 2);
            applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH * 0.65, 0.48);
            playTargetCue(target, "mob.blaze.shoot", 0.9, 1.35);
            playTargetCue(target, "mob.enderdragon.flap", 0.85, 1.3);
          }
        }
      } else if (!finalBurstDone) {
        // 急降下開始：浮遊・低速落下・加速を即解除して落下ダメージ軽減を付与し、地面まで一気に落下！
        if (player.isValid()) {
          if (!secondaryHitIds.has("__dive_started")) {
            secondaryHitIds.add("__dive_started");
            try { player.removeEffect("levitation"); } catch {}
            try { player.removeEffect("slow_falling"); } catch {}
            try { player.removeEffect("speed"); } catch {}
            applyEffectSafe(player, "resistance", 1.5, 4);
            playSoundSafe(dim, "mob.enderdragon.flap", player.location, 0.95, 0.65);
          }
          const pLoc = player.location;
          const gY = findGroundY(dim, pLoc.x, pLoc.y + 0.5, pLoc.z, 40);
          const dropGap = pLoc.y - gY;
          if (dropGap > 1.1 && activeStep < activeTicks - 2) {
            const stepDown = Math.min(dropGap, 2.4);
            const nextLoc = { x: pLoc.x, y: pLoc.y - stepDown, z: pLoc.z };
            movePlayerFlightStep(player, nextLoc);
            if (vfxEntity.isValid()) {
              alignVfxEntity(vfxEntity, nextLoc, yawDeg);
            }
            spawnParticleBudgeted(dim, "minecraft:basic_flame_particle", { x: nextLoc.x, y: nextLoc.y + 0.4, z: nextLoc.z });
            spawnParticleBudgeted(dim, "minecraft:crit_particle", { x: nextLoc.x, y: nextLoc.y + 0.6, z: nextLoc.z });
            return;
          }
        }
        finalBurstDone = true;
        try { if (player.isValid()) { player.removeEffect("levitation"); player.removeEffect("slow_falling"); } } catch {}
        if (vfxEntity.isValid() && player.isValid()) {
          alignVfxEntity(vfxEntity, player.location, yawDeg);
        }
        playSoundSafe(dim, "random.explode", player.location, 1.0, 0.7);
        spawnCircleParticles(dim, player.location, 4.6, 12, "minecraft:basic_flame_particle", 0.35);
        spawnCircleParticles(dim, player.location, 3.0, 8, "minecraft:critical_hit_emitter", 0.9);
        const diveHits = dim.getEntities({ location: player.location, maxDistance: 5.0, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        let diveCount = 0;
        for (const t of diveHits) {
          if (!isValidCombatTarget(t, player.id)) continue;
          diveCount++;
          applyDamageSafe(t, 20, player);
          applyBurnSafe(t, 2);
          applyImpulseSafe(t, t.location.x - player.location.x, t.location.z - player.location.z, cfg.knockbackH, 0.75);
          playTargetCue(t, "mob.enderdragon.growl", 0.95, 1.1);
          playTargetCue(t, "random.explode", 1.0, 0.7);
        }
        if (player.isValid()) {
          setHeldActionBar(player, "§6§l★ 急降下爆轟！" + (diveCount > 0 ? " §e" + diveCount + "体 HIT!" : ""), 1400, 3);
        }
      }
    }
    // ----- 31. 爆炎・スキル：照準方向へ13.5m飛ぶ燃焼光球（着弾爆破） -----
    else if (mech === "spark_shot") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.45, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 1.45, z: player.location.z },
          detonated: false,
        };
      }
      if (rangedState && !rangedState.detonated) {
        const dist = cfg.travelDistance * eased;
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        spawnLineParticles(dim, rangedState.pos, nextPos, 3, "minecraft:basic_flame_particle");
        rangedState.pos = nextPos;
        let hitTrigger = isSolidBlockAt(dim, nextPos) || progress >= 0.94;
        if (!hitTrigger) {
          const near = dim.getEntities({ location: nextPos, maxDistance: 2.1, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          for (const e of near) {
            if (isValidCombatTarget(e, player.id)) {
              hitTrigger = true;
              break;
            }
          }
        }
        if (hitTrigger) {
          rangedState.detonated = true;
          playSoundSafe(dim, "random.explode", nextPos, 0.95, 1.25);
          spawnCircleParticles(dim, nextPos, 2.8, 10, "minecraft:basic_flame_particle", 0.1);
          spawnCircleParticles(dim, nextPos, 1.8, 8, "minecraft:critical_hit_emitter", 0.35);
          const blast = dim.getEntities({ location: nextPos, maxDistance: 3.3, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let count = 0;
          for (const t of blast) {
            if (!isValidCombatTarget(t, player.id)) continue;
            count++;
            applyDamageSafe(t, cfg.damage, player);
            applyBurnSafe(t, 3);
            applyImpulseSafe(t, t.location.x - nextPos.x, t.location.z - nextPos.z, cfg.knockbackH, cfg.knockbackV);
            playTargetCue(t, "random.explode", 0.85, 1.3);
            playTargetCue(t, "fire.ignite", 0.8, 1.2);
          }
          if (count > 0 && player.isValid()) {
            setHeldActionBar(player, "§c§l✦ 焦熱脈動 HIT! §e" + count + "体", 1000, 2);
          }
        }
      }
    }
    // ----- 32. 爆炎・ウルト：第三の眼・破滅光（24m超遠距離・着弾大爆発） -----
    else if (mech === "third_eye_blast") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.85, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 1.85, z: player.location.z },
          detonated: false,
        };
      }
      if (rangedState && !rangedState.detonated) {
        const dist = cfg.travelDistance * easeOutCubic(Math.min(1, progress * 1.08));
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        spawnLineParticles(dim, rangedState.pos, nextPos, 4, "minecraft:basic_flame_particle");
        if (activeStep % 4 === 0) {
          spawnCircleParticles(dim, nextPos, 1.6, 6, "minecraft:crit_particle", 0);
        }
        rangedState.pos = nextPos;
        let hitTrigger = isSolidBlockAt(dim, nextPos) || progress >= 0.92;
        if (!hitTrigger && activeStep >= 2) {
          const near = dim.getEntities({ location: nextPos, maxDistance: 2.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          for (const e of near) {
            if (isValidCombatTarget(e, player.id)) {
              hitTrigger = true;
              break;
            }
          }
        }
        if (hitTrigger) {
          rangedState.detonated = true;
          playSoundSafe(dim, "random.explode", nextPos, 1.0, 0.55);
          playSoundSafe(dim, "ambient.weather.thunder", nextPos, 0.9, 0.95);
          spawnCircleParticles(dim, nextPos, 4.8, 10, "minecraft:basic_flame_particle", 0.2);
          spawnCircleParticles(dim, nextPos, 3.6, 8, "minecraft:crit_particle", 0.5);
          spawnCircleParticles(dim, nextPos, 2.5, 10, "minecraft:critical_hit_emitter", 0.8);
          const blast = dim.getEntities({ location: nextPos, maxDistance: 5.2, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let count = 0;
          for (const t of blast) {
            if (!isValidCombatTarget(t, player.id)) continue;
            count++;
            applyDamageSafe(t, cfg.damage, player);
            applyBurnSafe(t, 3);
            applyImpulseSafe(t, t.location.x - nextPos.x, t.location.z - nextPos.z, cfg.knockbackH, cfg.knockbackV);
            playTargetCue(t, "random.explode", 1.0, 0.55);
            playTargetCue(t, "ambient.weather.thunder", 0.95, 0.9);
          }
          if (player.isValid()) {
            const dMeters = Math.round(Math.hypot(nextPos.x - rangedState.start.x, nextPos.y - rangedState.start.y, nextPos.z - rangedState.start.z));
            setHeldActionBar(player, "§4§l★ 第三の眼・爆閃！ §e" + dMeters + "m先" + (count > 0 ? " / " + count + "体 HIT!" : ""), 1600, 3);
          }
        }
      }
    }
    // ----- 33. 輪廻・スキル：照準方向へ16m飛ぶ火→水→風の3連元素弾 -----
    else if (mech === "element_triad") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.45, z: player.location.z },
          fired: [false, false, false],
          bolts: [],
        };
      }
      if (rangedState) {
        const fireAt = [0.02, 0.24, 0.46];
        const boltTypes = [
          { id: "fire", particle: "minecraft:basic_flame_particle", sound: "mob.blaze.shoot", pitch: 1.25 },
          { id: "water", particle: "minecraft:water_splash_particle", sound: "random.splash", pitch: 1.15 },
          { id: "air", particle: "minecraft:crit_particle", sound: "mob.phantom.flap", pitch: 1.6 },
        ];
        for (let b = 0; b < 3; b++) {
          if (!rangedState.fired[b] && progress >= fireAt[b]) {
            rangedState.fired[b] = true;
            rangedState.bolts.push({
              idx: b,
              type: boltTypes[b],
              pos: { ...rangedState.start },
              step: 0,
              alive: true,
            });
            playSoundSafe(dim, boltTypes[b].sound, rangedState.start, 0.85, boltTypes[b].pitch);
          }
        }
        for (const bolt of rangedState.bolts) {
          if (!bolt.alive) continue;
          bolt.step++;
          const dist = Math.min(cfg.travelDistance, bolt.step * 2.1);
          const nextPos = {
            x: rangedState.start.x + rangedState.dir.x * dist,
            y: rangedState.start.y + rangedState.dir.y * dist,
            z: rangedState.start.z + rangedState.dir.z * dist,
          };
          spawnLineParticles(dim, bolt.pos, nextPos, 2, bolt.type.particle);
          bolt.pos = nextPos;
          if (isSolidBlockAt(dim, nextPos) || dist >= cfg.travelDistance) {
            bolt.alive = false;
            continue;
          }
          const near = dim.getEntities({ location: nextPos, maxDistance: 2.3, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          for (const t of near) {
            if (!isValidCombatTarget(t, player.id)) continue;
            applyDamageSafe(t, cfg.damage, player);
            if (bolt.type.id === "fire") {
              applyBurnSafe(t, 2);
              applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH * 0.65, 0.25);
            } else if (bolt.type.id === "water") {
              applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH * 1.15, 0.3);
            } else {
              applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH * 0.7, cfg.knockbackV + 0.32);
            }
            playTargetCue(t, bolt.type.sound, 0.85, bolt.type.pitch);
            bolt.alive = false;
            break;
          }
        }
      }
    }
    // ----- 34. 輪廻・ウルト：四元素浮遊＋28m貫通神光ランス＆終点聖爆発 -----
    else if (mech === "avatar_state_lance") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.85, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 1.85, z: player.location.z },
          ended: false,
          hitCount: 0,
        };
        applyEffectSafe(player, "resistance", 2.6, 0);
        applyEffectSafe(player, "speed", 2.6, 0);
        applyEffectSafe(player, "slow_falling", 3.5, 0);
      }
      if (rangedState && !rangedState.ended) {
        const dist = cfg.travelDistance * easeOutCubic(Math.min(1, progress * 1.1));
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        // 四元素の輝く軌跡（神光＋炎＋水滴）
        spawnLineParticles(dim, rangedState.pos, nextPos, 3, "minecraft:endrod");
        if (activeStep % 4 === 0) {
          spawnCircleParticles(dim, nextPos, 2.2, 6, activeStep % 8 === 0 ? "minecraft:basic_flame_particle" : "minecraft:water_splash_particle", 0);
        }
        rangedState.pos = nextPos;
        // 軌道上のすべての敵を貫通ヒット！
        const near = dim.getEntities({ location: nextPos, maxDistance: 3.1, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          rangedState.hitCount++;
          applyDamageSafe(t, cfg.damage, player);
          applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH * 0.9, cfg.knockbackV);
          spawnCircleParticles(dim, t.location, 1.8, 6, "minecraft:endrod", 1.0);
          playTargetCue(t, "block.beacon.activate", 0.9, 1.4);
          playTargetCue(t, "random.orb", 0.85, 1.6);
        }
        // 壁着弾 or 終点で四元素の神光爆発（12dmg）
        if (isSolidBlockAt(dim, nextPos) || progress >= 0.88) {
          rangedState.ended = true;
          playSoundSafe(dim, "random.explode", nextPos, 1.0, 0.75);
          playSoundSafe(dim, "block.beacon.activate", nextPos, 1.0, 1.0);
          playSoundSafe(dim, "ambient.weather.thunder", nextPos, 0.95, 1.15);
          spawnCircleParticles(dim, nextPos, 5.2, 10, "minecraft:endrod", 0.25);
          spawnCircleParticles(dim, nextPos, 4.0, 12, "minecraft:basic_flame_particle", 0.6);
          spawnCircleParticles(dim, nextPos, 3.0, 10, "minecraft:critical_hit_emitter", 1.0);
          const novaHits = dim.getEntities({ location: nextPos, maxDistance: 5.5, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let novaCount = 0;
          for (const t of novaHits) {
            if (!isValidCombatTarget(t, player.id)) continue;
            novaCount++;
            applyDamageSafe(t, 12, player);
            applyImpulseSafe(t, t.location.x - nextPos.x, t.location.z - nextPos.z, cfg.knockbackH, 0.95);
            playTargetCue(t, "random.explode", 0.95, 0.75);
            playTargetCue(t, "ambient.weather.thunder", 0.95, 1.2);
          }
          if (player.isValid()) {
            const dMeters = Math.round(Math.hypot(nextPos.x - rangedState.start.x, nextPos.y - rangedState.start.y, nextPos.z - rangedState.start.z));
            setHeldActionBar(player, "§b§l★ 神域・四元素破！ §e" + dMeters + "m貫通 / 爆発" + novaCount + "体 HIT!", 1700, 3);
          }
        }
      }
    }
    // ----- 35. 霊界・スキル：遠距離霊波パルス＋鈍化＆自己回復(17m) -----
    else if (mech === "spirit_purify") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.45, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 1.45, z: player.location.z },
          ended: false,
          healed: false,
        };
        healEntityHp(player, 3);
        applyEffectSafe(player, "regeneration", 3.0, 0);
        rangedState.healed = true;
        spawnCircleParticles(dim, player.location, 1.8, 6, "minecraft:note_particle", 0.9);
      }
      if (rangedState && !rangedState.ended) {
        const dist = cfg.travelDistance * easeOutCubic(progress);
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        spawnLineParticles(dim, rangedState.pos, nextPos, 3, "minecraft:note_particle");
        if (activeStep % 4 === 0) {
          spawnCircleParticles(dim, nextPos, 1.9, 6, "minecraft:crit_particle", 0);
        }
        rangedState.pos = nextPos;
        const near = dim.getEntities({ location: nextPos, maxDistance: 2.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, cfg.effectId, cfg.effectDurationSec, cfg.effectAmplifier);
          applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH, cfg.knockbackV);
          playTargetCue(t, "note.chime", 0.85, 1.5);
        }
        if (isSolidBlockAt(dim, nextPos) || dist >= cfg.travelDistance) {
          rangedState.ended = true;
        }
      }
    }
    // ----- 36. 霊界・ウルト：双霊環浮遊＋30m貫通調和ビーム＆終点霊爆 -----
    else if (mech === "harmonic_convergence") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.9, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 1.9, z: player.location.z },
          ended: false,
          hitCount: 0,
        };
        applyEffectSafe(player, "regeneration", 5.0, 1);
        applyEffectSafe(player, "resistance", 2.8, 0);
        applyEffectSafe(player, "slow_falling", 4.0, 0);
      }
      if (rangedState && !rangedState.ended) {
        const dist = cfg.travelDistance * easeOutCubic(Math.min(1, progress * 1.1));
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        spawnLineParticles(dim, rangedState.pos, nextPos, 3, "minecraft:note_particle");
        if (activeStep % 4 === 0) {
          spawnCircleParticles(dim, nextPos, 2.5, 6, "minecraft:crit_particle", 0);
        }
        rangedState.pos = nextPos;
        const near = dim.getEntities({ location: nextPos, maxDistance: 3.4, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          rangedState.hitCount++;
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, cfg.effectId, cfg.effectDurationSec, cfg.effectAmplifier);
          applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH * 0.9, cfg.knockbackV);
          spawnCircleParticles(dim, t.location, 2.0, 6, "minecraft:note_particle", 1.0);
          playTargetCue(t, "block.beacon.activate", 0.9, 1.35);
        }
        if (isSolidBlockAt(dim, nextPos) || progress >= 0.88) {
          rangedState.ended = true;
          playSoundSafe(dim, "block.beacon.activate", nextPos, 1.0, 1.2);
          playSoundSafe(dim, "random.explode", nextPos, 0.95, 0.9);
          spawnCircleParticles(dim, nextPos, 5.6, 10, "minecraft:note_particle", 0.3);
          spawnCircleParticles(dim, nextPos, 4.4, 8, "minecraft:crit_particle", 0.8);
          const novaHits = dim.getEntities({ location: nextPos, maxDistance: 6.0, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let novaCount = 0;
          for (const t of novaHits) {
            if (!isValidCombatTarget(t, player.id)) continue;
            novaCount++;
            applyDamageSafe(t, 13, player);
            applyEffectSafe(t, "slowness", 3.5, 1);
            applyImpulseSafe(t, t.location.x - nextPos.x, t.location.z - nextPos.z, cfg.knockbackH, 1.0);
            playTargetCue(t, "mob.endermen.portal", 0.9, 0.85);
          }
          if (player.isValid()) {
            const dMeters = Math.round(Math.hypot(nextPos.x - rangedState.start.x, nextPos.y - rangedState.start.y, nextPos.z - rangedState.start.z));
            setHeldActionBar(player, "§d§l✦ 調和の収束！ §e" + dMeters + "m貫通 / 爆発" + novaCount + "体 HIT!", 1700, 3);
          }
        }
      }
    }
    // ----- 37. 宇宙・スキル：貫通7輪レーザー(20m)＋加速 -----
    else if (mech === "chakra_beam") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.5, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 1.5, z: player.location.z },
          ended: false,
        };
        applyEffectSafe(player, cfg.effectId, cfg.effectDurationSec, cfg.effectAmplifier);
      }
      if (rangedState && !rangedState.ended) {
        const dist = cfg.travelDistance * easeOutCubic(progress);
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        spawnLineParticles(dim, rangedState.pos, nextPos, 3, "minecraft:basic_flame_particle");
        if (activeStep % 4 === 0) {
          spawnCircleParticles(dim, nextPos, 1.8, 6, "minecraft:totem_particle", 0);
        }
        rangedState.pos = nextPos;
        const near = dim.getEntities({ location: nextPos, maxDistance: 2.7, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          applyDamageSafe(t, cfg.damage, player);
          applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH, cfg.knockbackV);
          playTargetCue(t, "ambient.weather.thunder", 0.75, 1.6);
        }
        if (isSolidBlockAt(dim, nextPos) || dist >= cfg.travelDistance) {
          rangedState.ended = true;
        }
      }
    }
    // ----- 38. 宇宙・ウルト：星神浮遊＋34m破滅光柱＆吸収II・再生 -----
    else if (mech === "cosmic_avatar") {
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 2.05, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 2.05, z: player.location.z },
          ended: false,
          hitCount: 0,
        };
        applyEffectSafe(player, "absorption", 8.0, 1);
        applyEffectSafe(player, "regeneration", 5.0, 1);
        applyEffectSafe(player, "resistance", 3.0, 1);
        applyEffectSafe(player, "slow_falling", 4.5, 0);
      }
      if (rangedState && !rangedState.ended) {
        const dist = cfg.travelDistance * easeOutCubic(Math.min(1, progress * 1.1));
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        spawnLineParticles(dim, rangedState.pos, nextPos, 3, "minecraft:basic_flame_particle");
        if (activeStep % 4 === 0) {
          spawnCircleParticles(dim, nextPos, 2.8, 6, "minecraft:totem_particle", 0);
        }
        rangedState.pos = nextPos;
        const near = dim.getEntities({ location: nextPos, maxDistance: 3.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          rangedState.hitCount++;
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, "blindness", 2.0, 0);
          applyEffectSafe(t, "slowness", 3.0, 1);
          applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH, cfg.knockbackV);
          spawnCircleParticles(dim, t.location, 2.2, 6, "minecraft:totem_particle", 1.0);
          playTargetCue(t, "block.beacon.activate", 1.0, 0.85);
          playTargetCue(t, "random.orb", 0.9, 1.8);
        }
        if (isSolidBlockAt(dim, nextPos) || progress >= 0.86) {
          rangedState.ended = true;
          playSoundSafe(dim, "random.explode", nextPos, 1.0, 0.65);
          playSoundSafe(dim, "block.beacon.activate", nextPos, 1.0, 0.8);
          playSoundSafe(dim, "ambient.weather.thunder", nextPos, 1.0, 1.0);
          spawnCircleParticles(dim, nextPos, 6.2, 10, "minecraft:totem_particle", 0.3);
          spawnCircleParticles(dim, nextPos, 4.8, 8, "minecraft:crit_particle", 0.9);
          const novaHits = dim.getEntities({ location: nextPos, maxDistance: 6.5, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          let novaCount = 0;
          for (const t of novaHits) {
            if (!isValidCombatTarget(t, player.id)) continue;
            novaCount++;
            applyDamageSafe(t, 15, player);
            applyEffectSafe(t, "blindness", 2.5, 0);
            applyImpulseSafe(t, t.location.x - nextPos.x, t.location.z - nextPos.z, cfg.knockbackH, 1.15);
            playTargetCue(t, "random.explode", 1.0, 0.65);
            playTargetCue(t, "ambient.weather.thunder", 0.95, 1.0);
          }
          if (player.isValid()) {
            const dMeters = Math.round(Math.hypot(nextPos.x - rangedState.start.x, nextPos.y - rangedState.start.y, nextPos.z - rangedState.start.z));
            setHeldActionBar(player, "§6§l★ 星神の覚醒！ §e" + dMeters + "m貫通 / 超新星" + novaCount + "体 HIT!", 1800, 3);
          }
        }
      }
    }
    // ----- 39. 氷結・スキル：氷槍連撃＋氷滑走ダッシュ（前方高速スライド＋直線貫通・鈍化II） -----
    else if (mech === "ice_lance_barrage") {
      if (activeStep === 1 && player.isValid()) {
        applyImpulseSafe(player, forward.x, forward.z, 1.75, 0.14);
        applyEffectSafe(player, "speed", 3.0, 1);
        playSoundSafe(dim, "random.glass", player.location, 0.8, 1.55);
      }
      if (player.isValid() && activeStep % 4 === 0) {
        spawnCircleParticles(dim, player.location, 1.0, 5, "minecraft:water_splash_particle", 0.25);
      }
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: raw.y / len, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 1.4, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 1.4, z: player.location.z },
          ended: false,
        };
      }
      if (rangedState && !rangedState.ended) {
        const dist = cfg.travelDistance * easeOutCubic(Math.min(1, progress * 1.25));
        const nextPos = {
          x: rangedState.start.x + rangedState.dir.x * dist,
          y: rangedState.start.y + rangedState.dir.y * dist,
          z: rangedState.start.z + rangedState.dir.z * dist,
        };
        spawnLineParticles(dim, rangedState.pos, nextPos, 3, "minecraft:water_splash_particle");
        rangedState.pos = nextPos;
        const near = dim.getEntities({ location: nextPos, maxDistance: 2.6, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, "slowness", 3.5, 1);
          applyEffectSafe(t, "weakness", 2.5, 0);
          applyImpulseSafe(t, rangedState.dir.x, rangedState.dir.z, cfg.knockbackH, cfg.knockbackV);
          spawnCircleParticles(dim, t.location, 1.4, 6, "minecraft:water_splash_particle", 0.4);
          playTargetCue(t, "random.glass", 0.9, 1.6);
        }
        if (isSolidBlockAt(dim, nextPos) || dist >= cfg.travelDistance) {
          rangedState.ended = true;
          spawnCircleParticles(dim, nextPos, 2.2, 6, "minecraft:water_splash_particle", 0.3);
        }
      }
    }
    // ----- 40. 氷結・ウルト：絶対零度の氷牢（凍結閉じ込め＋最後の大破砕） -----
    else if (mech === "absolute_zero_prison") {
      if (activeStep % 6 === 0) {
        spawnCircleParticles(dim, boxCenter, 5.2, 8, "minecraft:water_splash_particle", 0.4);
      }
      if (activeStep % 4 === 0) {
        const near = dim.getEntities({ location: boxCenter, maxDistance: 5.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, Math.max(2, Math.round(cfg.damage * 0.25)), player);
          applyEffectSafe(t, "slowness", 1.8, 3);
          applyEffectSafe(t, "mining_fatigue", 2.0, 1);
          applyImpulseSafe(t, boxCenter.x - t.location.x, boxCenter.z - t.location.z, 0.2, 0.05);
        }
      }
      if (activeStep === activeTicks - 3) {
        playSoundSafe(dim, "random.glass", boxCenter, 1.0, 0.7);
        spawnCircleParticles(dim, boxCenter, 6.2, 10, "minecraft:water_splash_particle", 0.8);
        const burst = dim.getEntities({ location: boxCenter, maxDistance: 6.4, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of burst) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, "slowness", 4.0, 2);
          applyImpulseSafe(t, t.location.x - boxCenter.x, t.location.z - boxCenter.z, cfg.knockbackH, cfg.knockbackV);
          playTargetCue(t, "random.glass", 1.0, 0.8);
        }
      }
    }
    // ----- 41. 重力・スキル：重力墜撃（低重力跳躍→急降下スラム＆周囲吸引） -----
    else if (mech === "gravity_slam") {
      const slamStep = Math.floor(activeTicks * 0.55);
      if (activeStep === 1 && player.isValid()) {
        applyImpulseSafe(player, forward.x, forward.z, 1.15, 0.95);
        applyEffectSafe(player, "slow_falling", 1.8, 0);
        playSoundSafe(dim, "mob.wither.spawn", player.location, 0.5, 1.4);
        spawnCircleParticles(dim, player.location, 1.8, 6, "minecraft:crit_particle", 0.35);
      }
      if (activeStep === slamStep && player.isValid()) {
        applyImpulseSafe(player, forward.x, forward.z, 0.35, -0.75);
      }
      const center = player.isValid() && activeStep >= slamStep ? player.location : boxCenter;
      if (activeStep % 6 === 0) {
        spawnCircleParticles(dim, center, 4.5, 6, "minecraft:crit_particle", 0.2);
      }
      if (activeStep === 2 || activeStep === slamStep) {
        playSoundSafe(dim, "mob.irongolem.hit", center, 0.95, 0.6);
        const near = dim.getEntities({ location: center, maxDistance: 5.5, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyImpulseSafe(t, center.x - t.location.x, center.z - t.location.z, 0.75, -0.35);
          if (activeStep >= slamStep) {
            applyDamageSafe(t, cfg.damage, player);
            applyEffectSafe(t, "slowness", 3.0, 1);
            playTargetCue(t, "dig.stone", 0.9, 0.6);
          }
        }
      }
    }
    // ----- 42. 重力・ウルト：黒星引力の渦（継続吸引＋崩壊爆発） -----
    else if (mech === "black_star_singularity") {
      if (activeStep % 6 === 0) {
        spawnCircleParticles(dim, boxCenter, 6.2, 8, "minecraft:crit_particle", 0.6);
      }
      if (activeStep % 4 === 0) {
        const near = dim.getEntities({ location: boxCenter, maxDistance: 8.5, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, Math.max(2, Math.round(cfg.damage * 0.18)), player);
          applyEffectSafe(t, "slowness", 1.5, 2);
          applyImpulseSafe(t, boxCenter.x - t.location.x, boxCenter.z - t.location.z, 0.8, 0.08);
        }
      }
      if (activeStep === activeTicks - 3) {
        playSoundSafe(dim, "random.explode", boxCenter, 1.0, 0.55);
        spawnCircleParticles(dim, boxCenter, 7.2, 8, "minecraft:crit_particle", 0.9);
        const burst = dim.getEntities({ location: boxCenter, maxDistance: 7.5, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of burst) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, cfg.damage, player);
          applyImpulseSafe(t, t.location.x - boxCenter.x, t.location.z - boxCenter.z, cfg.knockbackH, cfg.knockbackV);
          playTargetCue(t, "random.explode", 0.95, 0.6);
        }
      }
    }
    // ----- 43. 虚空・スキル：空間断層（壁判定付き瞬間ブリンク移動＆通過線斬撃） -----
    else if (mech === "void_rift_dash") {
      if (activeStep === 1 && player.isValid()) {
        const startLoc = { x: player.location.x, y: player.location.y, z: player.location.z };
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const hLen = Math.hypot(raw.x, raw.z) || 1;
        const dirX = raw.x / hLen;
        const dirZ = raw.z / hLen;
        const maxBlink = Math.min(8.5, Math.max(5.5, cfg.travelDistance * 0.8));
        let dest = startLoc;
        const stepSize = 0.5;
        const maxSteps = Math.floor(maxBlink / stepSize);
        for (let s = 1; s <= maxSteps; s++) {
          const probe = {
            x: startLoc.x + dirX * (s * stepSize),
            y: startLoc.y + 0.1,
            z: startLoc.z + dirZ * (s * stepSize),
          };
          const headProbe = { x: probe.x, y: probe.y + 1.1, z: probe.z };
          if (isSolidBlockForFlight(dim, probe) || isSolidBlockForFlight(dim, headProbe)) break;
          dest = { x: probe.x, y: startLoc.y + 0.15, z: probe.z };
        }
        spawnCircleParticles(dim, startLoc, 1.4, 6, "minecraft:crit_particle", 0.8);
        spawnLineParticles(dim, { x: startLoc.x, y: startLoc.y + 1.0, z: startLoc.z }, { x: dest.x, y: dest.y + 1.0, z: dest.z }, 4, "minecraft:crit_particle");
        try {
          player.teleport(dest, { checkForBlocks: false, keepVelocity: false });
        } catch {
          try { player.teleport(dest); } catch {}
        }
        playSoundSafe(dim, "mob.endermen.portal", dest, 0.9, 1.35);
        applyImpulseSafe(player, dirX, dirZ, 0.95, 0.16);
        applyEffectSafe(player, "speed", 2.5, 1);
        // 通過ライン上の敵すべてに斬撃
        const blinkLen = Math.hypot(dest.x - startLoc.x, dest.z - startLoc.z);
        const samples = Math.max(2, Math.ceil(blinkLen / 1.5));
        for (let i = 0; i <= samples; i++) {
          const frac = i / samples;
          const pt = {
            x: startLoc.x + (dest.x - startLoc.x) * frac,
            y: startLoc.y + 1.0,
            z: startLoc.z + (dest.z - startLoc.z) * frac,
          };
          const along = dim.getEntities({ location: pt, maxDistance: 2.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
          for (const t of along) {
            if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
            hitEntityIds.add(t.id);
            applyDamageSafe(t, cfg.damage, player);
            applyEffectSafe(t, "wither", 3.5, 1);
            applyEffectSafe(t, "blindness", 1.2, 0);
            applyImpulseSafe(t, dirX, dirZ, cfg.knockbackH, cfg.knockbackV);
            playTargetCue(t, "mob.endermen.hit", 0.9, 0.75);
          }
        }
      }
      if (player.isValid() && activeStep % 4 === 0) {
        spawnCircleParticles(dim, player.location, 1.4, 4, "minecraft:crit_particle", 0.6);
      }
    }
    // ----- 44. 虚空・ウルト：虚無の事象地平（軽量化済み：吸引・盲目・衰弱＋終焉爆発） -----
    else if (mech === "event_horizon") {
      if (activeStep % 8 === 0) {
        spawnCircleParticles(dim, boxCenter, 6.2, 6, "minecraft:crit_particle", 0.6);
      }
      if (activeStep % 10 === 0) {
        const near = dim.getEntities({ location: boxCenter, maxDistance: 7.5, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, Math.max(4, Math.round(cfg.damage * 0.45)), player);
          applyEffectSafe(t, "blindness", 1.8, 0);
          applyEffectSafe(t, "wither", 3.0, 1);
          applyImpulseSafe(t, boxCenter.x - t.location.x, boxCenter.z - t.location.z, 0.55, 0.12);
        }
      }
      if (activeStep === activeTicks - 3) {
        playSoundSafe(dim, "mob.endermen.portal", boxCenter, 1.0, 0.5);
        playSoundSafe(dim, "random.explode", boxCenter, 1.0, 0.65);
        spawnCircleParticles(dim, boxCenter, 7.5, 8, "minecraft:crit_particle", 0.9);
        const burst = dim.getEntities({ location: boxCenter, maxDistance: 8.0, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of burst) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, "wither", 4.5, 1);
          applyImpulseSafe(t, t.location.x - boxCenter.x, t.location.z - boxCenter.z, cfg.knockbackH, cfg.knockbackV);
        }
      }
    }
    // ----- 45. 瘴気・スキル：毒霧の波＋回避バックステップ＆短時間透明化 -----
    else if (mech === "venom_mist") {
      if (activeStep === 1 && player.isValid()) {
        applyImpulseSafe(player, -forward.x, -forward.z, 1.45, 0.42);
        applyEffectSafe(player, "speed", 2.5, 0);
        applyEffectSafe(player, "invisibility", 1.2, 0);
        playSoundSafe(dim, "mob.phantom.flap", player.location, 0.75, 1.3);
        spawnCircleParticles(dim, player.location, 1.6, 10, "minecraft:villager_happy", 0.4);
      }
      if (activeStep % 2 === 0) {
        const rad = 1.6 + progress * 4.0;
        spawnCircleParticles(dim, boxCenter, rad, 14, "minecraft:villager_happy", 0.35);
      }
      if (activeStep % 4 === 0) {
        const near = dim.getEntities({ location: boxCenter, maxDistance: 5.2, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, "poison", 5.0, 1);
          applyEffectSafe(t, "slowness", 3.0, 0);
          playTargetCue(t, "mob.slime.squish", 0.85, 1.0);
        }
      }
    }
    // ----- 46. 瘴気・ウルト：蠱毒の霧園（広範囲毒III＋自身再生） -----
    else if (mech === "plague_garden") {
      if (activeStep === 1 && player.isValid()) {
        applyEffectSafe(player, "regeneration", 5.0, 1);
      }
      if (activeStep % 3 === 0) {
        spawnCircleParticles(dim, boxCenter, 6.4, 18, "minecraft:villager_happy", 0.45);
      }
      if (activeStep % 6 === 0) {
        const near = dim.getEntities({ location: boxCenter, maxDistance: 7.2, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, Math.max(3, Math.round(cfg.damage * 0.28)), player);
          applyEffectSafe(t, "poison", 5.5, 2);
          applyEffectSafe(t, "weakness", 3.0, 1);
          applyEffectSafe(t, "slowness", 2.2, 1);
          playTargetCue(t, "random.fizz", 0.8, 0.75);
        }
      }
    }
    // ----- 47. 晶輝・スキル：晶棘突貫（結晶ジェット前方跳躍＋直線スパイク貫通＆吸収） -----
    else if (mech === "crystal_spike_rush") {
      if (activeStep === 1 && player.isValid()) {
        applyImpulseSafe(player, forward.x, forward.z, 1.65, 0.32);
        applyEffectSafe(player, "absorption", 4.0, 0);
        applyEffectSafe(player, "jump_boost", 3.0, 0);
        playSoundSafe(dim, "note.chime", player.location, 0.85, 1.7);
      } else if (activeStep === 4 && player.isValid()) {
        applyImpulseSafe(player, forward.x, forward.z, 0.95, 0.12);
      }
      if (!rangedState && player.isValid()) {
        const raw = player.getViewDirection ? player.getViewDirection() : forward;
        const len = Math.hypot(raw.x, raw.y, raw.z) || 1;
        rangedState = {
          dir: { x: raw.x / len, y: 0, z: raw.z / len },
          start: { x: player.location.x, y: player.location.y + 0.8, z: player.location.z },
          pos: { x: player.location.x, y: player.location.y + 0.8, z: player.location.z },
          ended: false,
        };
      }
      if (rangedState && !rangedState.ended) {
        const dlen = Math.hypot(rangedState.dir.x, rangedState.dir.z) || 1;
        const dx = rangedState.dir.x / dlen;
        const dz = rangedState.dir.z / dlen;
        const dist = cfg.travelDistance * easeOutCubic(Math.min(1, progress * 1.2));
        const nextPos = { x: rangedState.start.x + dx * dist, y: rangedState.start.y, z: rangedState.start.z + dz * dist };
        spawnCircleParticles(dim, nextPos, 1.5, 6, "minecraft:totem_particle", 0.6);
        rangedState.pos = nextPos;
        const near = dim.getEntities({ location: nextPos, maxDistance: 2.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of near) {
          if (!isValidCombatTarget(t, player.id) || hitEntityIds.has(t.id)) continue;
          hitEntityIds.add(t.id);
          applyDamageSafe(t, cfg.damage, player);
          applyImpulseSafe(t, dx, dz, cfg.knockbackH, Math.max(0.45, cfg.knockbackV));
          playTargetCue(t, "note.chime", 0.9, 1.8);
          playTargetCue(t, "random.glass", 0.8, 1.6);
        }
        if (dist >= cfg.travelDistance) rangedState.ended = true;
      }
    }
    // ----- 48. 晶輝・ウルト：万華晶の聖域（結晶リング＋自己回復＆大爆破） -----
    else if (mech === "prism_sanctuary") {
      if (activeStep === 1 && player.isValid()) {
        applyEffectSafe(player, "regeneration", 6.0, 1);
        applyEffectSafe(player, "absorption", 8.0, 0);
      }
      if (activeStep % 6 === 0) {
        spawnCircleParticles(dim, boxCenter, 5.8, 8, "minecraft:totem_particle", 0.5);
        spawnCircleParticles(dim, boxCenter, 3.6, 6, "minecraft:crit_particle", 0.8);
      }
      if (activeStep === activeTicks - 3) {
        playSoundSafe(dim, "block.beacon.activate", boxCenter, 1.0, 1.25);
        playSoundSafe(dim, "random.glass", boxCenter, 1.0, 1.0);
        const burst = dim.getEntities({ location: boxCenter, maxDistance: 6.8, excludeFamilies: ["elemental_vfx", "inanimate"], excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:arrow"] });
        for (const t of burst) {
          if (!isValidCombatTarget(t, player.id)) continue;
          applyDamageSafe(t, cfg.damage, player);
          applyEffectSafe(t, "blindness", 1.8, 0);
          applyImpulseSafe(t, t.location.x - boxCenter.x, t.location.z - boxCenter.z, cfg.knockbackH, cfg.knockbackV);
          playTargetCue(t, "note.chime", 0.95, 1.9);
        }
      }
    }
    // ----- フォールバック（将来の追加技用） -----
    else if (tr.active) {
      for (const target of getTargetsInBox(boxCenter, activeHitbox)) {
        if (hitEntityIds.has(target.id)) continue;
        hitEntityIds.add(target.id);
        applyDamageSafe(target, cfg.damage, player);
        applyImpulseSafe(target, forward.x, forward.z, cfg.knockbackH, cfg.knockbackV);
        applyEffectSafe(target, cfg.effectId, cfg.effectDurationSec, cfg.effectAmplifier);
      }
    }

    // 終了1ティック前からinstant_despawnで即消去し、最初のポーズが一瞬映り込むのを完全防止！
    if (activeStep >= activeTicks - 1) {
      system.clearRun(runId);
      castingPlayers.delete(player.id);
      if (stasisLockedPlayers.size > 0) {
        for (const tPlayer of stasisLockedPlayers.values()) {
          if (tPlayer && tPlayer.isValid()) {
            lockPlayerJump(tPlayer, false, 0);
          }
        }
        stasisLockedPlayers.clear();
      }
      if (mech === "dragon_dance_flight" && player.isValid()) {
        try { player.removeEffect("levitation"); } catch {}
      }
      setThirdPersonCamera(player, false);
      removeVfxEntitySafe(vfxEntity);
    }
  }, 1);
}

// ワールド再開・チャンク再読込時に残っていた透明な3D技エンティティを即消去
try {
  if (world.afterEvents.entityLoad) {
    world.afterEvents.entityLoad.subscribe((ev) => {
      const entity = ev.entity;
      if (!entity || !entity.isValid()) return;
      if (isElementalVfxModelEntity(entity) && !activeVfxIds.has(entity.id)) {
        removeVfxEntitySafe(entity);
      }
    });
  }
} catch {
  // 非対応環境ではタイマー＋定期スイープで自動消去
}

// .mcfunction 経由で呼べるガチャ・戦績・パッシブ・演出コマンド
system.afterEvents.scriptEventReceive.subscribe((ev) => {
  const player = ev.sourceEntity;
  if (!player || player.typeId !== "minecraft:player" || !player.isValid()) return;
  if (ev.id === "elemental:gacha_menu") {
    openGachaMenu(player);
  } else if (ev.id === "elemental:gacha") {
    runGachaPull(player, 1);
  } else if (ev.id === "elemental:gacha10") {
    runGachaPull(player, 10);
  } else if (ev.id === "elemental:profile") {
    showPlayerProfile(player);
  } else if (ev.id === "elemental:passive_next") {
    cycleEquippedPassive(player);
  } else if (ev.id === "elemental:cosmetic_menu") {
    openCosmeticMenu(player);
  } else if (ev.id === "elemental:cosmetic_next") {
    cycleCosmeticTier(player);
  } else if (ev.id === "elemental:coins_add") {
    addScore(player, "ec_coins", 500);
    const cLang = getPlayerLang(player);
    try {
      player.playSound("random.orb", { volume: 0.65, pitch: 1.5 });
      player.sendMessage(tr(cLang, "coinsAdded", { total: getScore(player, "ec_coins") }));
    } catch {
      // 無視
    }
  } else if (ev.id === "elemental:unlock_all") {
    unlockAllElementsForPlayer(player);
  } else if (ev.id === "elemental:dummy_spawn") {
    spawnTrainingDummy(player);
  } else if (ev.id === "elemental:dummy_clear") {
    clearTrainingDummies(player);
  } else if (ev.id === "elemental:scarecrow_spawn") {
    maintainFieldScarecrows(true);
  } else if (ev.id === "elemental:scarecrow_clear") {
    clearFieldScarecrows(player);
  } else if (ev.id === "elemental:ranking_spawn") {
    spawnKillRankingEntity(player);
  } else if (ev.id === "elemental:ranking_clear") {
    clearKillRankingEntities(player);
  } else if (ev.id === "elemental:dash_30") {
    launchPlayerForward30(player);
  } else if (ev.id === "elemental:event_start") {
    startRandomWorldEvent(true);
  } else if (ev.id === "elemental:event_stop") {
    endActiveWorldEvent(true);
  } else if (ev.id === "elemental:boss_spawn") {
    spawnRaidBossOnStage(player.dimension);
  } else if (ev.id === "elemental:boss_clear") {
    clearRaidBosses();
  } else if (ev.id === "elemental:bot_on") {
    botSystemEnabled = true;
    ensureBotGameTestHost();
    reconcileBotPopulation(2);
    try {
      player.sendMessage("§a[Bot] §f常時20人AIボット自動補充を §lON §r§fにしました（人間退出時は即補充）。");
    } catch {}
  } else if (ev.id === "elemental:bot_off") {
    botSystemEnabled = false;
    clearAllBots();
    try {
      player.sendMessage("§c[Bot] §fAIボット自動補充を §lOFF §r§fにし、全ボットを退出させました。");
    } catch {}
  } else if (ev.id === "elemental:bot_status") {
    const reals = getRealOnlinePlayers().length;
    const bots = getOnlineBots().length;
    try {
      player.sendMessage(
        "§b[Bot状況] §f状態:" + (botSystemEnabled ? "§aON" : "§cOFF") +
          " §7| §f人間:" + reals + "人 §7/ §fBot:" + bots + "人 §7/ §f合計:" + (reals + bots) + "/" + TARGET_TOTAL_PLAYERS +
          " §7| §fHost:" + (activeGameTestRef ? "§a接続済" : "§e待機中")
      );
    } catch {}
  } else if (ev.id === "elemental:unstick") {
    unstickPlayer(player);
  }
});

// =============================================================================
// 突発ワールドイベント ＆ 連勝ボスオーラ ＆ 強化オーブ（ドロップ＆取得）
// =============================================================================
function getBountyForStreak(streak) {
  if (streak < 3) return 0;
  if (streak === 3) return 150;
  if (streak === 4) return 220;
  if (streak === 5) return 320;
  if (streak === 6) return 400;
  return Math.min(1000, 500 + (streak - 7) * 80);
}

function getStreakTierInfo(streak) {
  if (streak >= 10) return { badge: "§4§l[魔王]", particle: "minecraft:basic_flame_particle", ring: "minecraft:endrod" };
  if (streak >= 8)  return { badge: "§5§l[厄災]", particle: "minecraft:totem_particle",       ring: "minecraft:crit_particle" };
  if (streak >= 5)  return { badge: "§6§l[暴君]", particle: "minecraft:basic_flame_particle", ring: "minecraft:totem_particle" };
  if (streak >= 3)  return { badge: "§c§l[賞金首]", particle: "minecraft:basic_flame_particle", ring: null };
  return null;
}

function removePowerOrbAt(idx) {
  const orb = activePowerOrbs[idx];
  if (!orb) return;
  if (orb.labelEnt && orb.labelEnt.isValid()) {
    try { orb.labelEnt.triggerEvent("elemental:despawn"); } catch {}
    try { orb.labelEnt.remove(); } catch {}
  }
  activePowerOrbs.splice(idx, 1);
}

function clearAllPowerOrbs() {
  while (activePowerOrbs.length > 0) {
    removePowerOrbAt(activePowerOrbs.length - 1);
  }
  try {
    const dim = world.getDimension("minecraft:overworld");
    for (const ent of dim.getEntities({ type: RANKING_ENTITY_ID })) {
      if (!ent || !ent.isValid()) continue;
      try {
        if (ent.hasTag(POWER_ORB_LABEL_TAG)) {
          try { ent.triggerEvent("elemental:despawn"); } catch {}
          try { ent.remove(); } catch {}
        }
      } catch {}
    }
  } catch {}
}

function clearGoldenScarecrows() {
  try {
    const dim = world.getDimension("minecraft:overworld");
    for (const ent of dim.getEntities({ type: SCARECROW_ENTITY_ID })) {
      if (!ent || !ent.isValid()) continue;
      try {
        if (ent.hasTag(GOLDEN_SCARECROW_TAG)) {
          try { ent.triggerEvent("elemental:despawn"); } catch {}
          try { ent.remove(); } catch {}
        }
      } catch {}
    }
  } catch {}
}

function pickRandomStageSpot(dim) {
  const small = isStageShrunk();
  const minZ = small ? STAGE_WALL_SAFE_Z + 4 : SCARECROW_CENTER.z - 65;
  const maxZ = SCARECROW_CENTER.z + 75;
  for (let i = 0; i < 24; i++) {
    const x = Math.floor(SCARECROW_CENTER.x + (Math.random() - 0.5) * 140);
    const z = Math.floor(minZ + Math.random() * Math.max(20, maxZ - minZ));
    const cx = Math.max(STAGE_WALL_MIN_X + 12, Math.min(STAGE_WALL_MAX_X - 12, x));
    const y = findScarecrowSurfaceY(dim, cx, z);
    if (y !== null) {
      return { x: cx + 0.5, y, z: z + 0.5 };
    }
  }
  return { x: PVP_ARENA_SPAWN_LOC.x, y: PVP_ARENA_SPAWN_LOC.y, z: PVP_ARENA_SPAWN_LOC.z + 18 };
}

function spawnPowerOrb(dim, rawLoc, forcedTypeId = null) {
  if (!dim || !rawLoc) return;
  while (activePowerOrbs.length >= POWER_ORB_MAX_ACTIVE) {
    removePowerOrbAt(0);
  }
  const type =
    (forcedTypeId && POWER_ORB_TYPES.find((t) => t.id === forcedTypeId)) ||
    POWER_ORB_TYPES[Math.floor(Math.random() * POWER_ORB_TYPES.length)];
  const gy = findGroundY(dim, rawLoc.x, rawLoc.y + 1.5, rawLoc.z, 12);
  const loc = { x: rawLoc.x, y: gy + 0.5, z: rawLoc.z };
  let labelEnt = null;
  try {
    labelEnt = dim.spawnEntity(RANKING_ENTITY_ID, { x: loc.x, y: loc.y + 1.25, z: loc.z });
    if (labelEnt && labelEnt.isValid()) {
      labelEnt.addTag(POWER_ORB_LABEL_TAG);
      labelEnt.nameTag = type.label;
    }
  } catch {
    labelEnt = null;
  }
  activePowerOrbs.push({
    dim,
    loc,
    type,
    labelEnt,
    expiresAt: Date.now() + POWER_ORB_LIFETIME_MS,
    pulseTick: 0,
  });
  try {
    spawnCircleParticles(dim, loc, 1.3, 8, type.particle, 0.35);
    playSoundSafe(dim, "note.chime", loc, 0.55, type.colorSound);
  } catch {}
}

function applyPowerOrbPickup(player, orb) {
  const t = orb.type;
  try {
    spawnCircleParticles(player.dimension, player.location, 1.8, 10, t.particle, 0.6);
    player.playSound("random.orb", { volume: 0.9, pitch: t.colorSound });
  } catch {}
  if (t.id === "heal") {
    fullHealPlayer(player);
    applyEffectSafe(player, "absorption", 12, 0);
    setHeldActionBar(player, "§a§l✦ 全回復オーブ取得！ §fHP全回復＆吸収ハート", 2200, 3);
  } else if (t.id === "ult_charge") {
    resetPlayerCooldowns(player.id);
    setHeldActionBar(player, "§b§l◆ 奥義充填オーブ取得！ §f全技CTリセット！", 2200, 3);
  } else if (t.id === "power") {
    applyEffectSafe(player, "strength", 12, 0);
    applyEffectSafe(player, "speed", 12, 1);
    applyEffectSafe(player, "resistance", 8, 0);
    setHeldActionBar(player, "§c§l▲ 覚醒オーブ取得！ §f攻撃UP・速度II・耐性！", 2200, 3);
  } else {
    const gained = grantCoins(player, 80, "強化オーブ");
    setHeldActionBar(player, "§e§l● 黄金袋取得！ §f+" + gained + " コイン！", 2200, 3);
  }
}

function tickPowerOrbs() {
  if (activePowerOrbs.length === 0) return;
  const now = Date.now();
  const players = (() => {
    try { return world.getAllPlayers().filter((p) => p && p.isValid()); } catch { return []; }
  })();
  for (let i = activePowerOrbs.length - 1; i >= 0; i--) {
    const orb = activePowerOrbs[i];
    if (!orb || now >= orb.expiresAt) {
      removePowerOrbAt(i);
      continue;
    }
    let picked = false;
    for (const p of players) {
      if (p.dimension && orb.dim && p.dimension.id !== orb.dim.id) continue;
      if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
      const dist = Math.hypot(p.location.x - orb.loc.x, p.location.z - orb.loc.z);
      const dy = Math.abs(p.location.y - orb.loc.y);
      if (dist <= POWER_ORB_PICKUP_RADIUS && dy <= 2.8) {
        applyPowerOrbPickup(p, orb);
        removePowerOrbAt(i);
        picked = true;
        break;
      }
    }
    if (picked) continue;
    orb.pulseTick++;
    if (orb.pulseTick % 2 === 0) {
      try {
        spawnCircleParticles(orb.dim, orb.loc, 1.0, 5, orb.type.particle, 0.25);
        spawnParticleBudgeted(orb.dim, orb.type.particle, { x: orb.loc.x, y: orb.loc.y + 0.9, z: orb.loc.z });
      } catch {}
    }
  }
}

function broadcastEventTitle(title, sub, soundId = "mob.enderdragon.growl", pitch = 1.0) {
  try {
    for (const p of world.getAllPlayers()) {
      if (!p || !p.isValid()) continue;
      try {
        p.sendMessage("§8━━━━━━━━━━━━━━");
        p.sendMessage(title);
        p.sendMessage(sub);
        p.sendMessage("§8━━━━━━━━━━━━━━");
        p.playSound(soundId, { volume: 0.75, pitch });
        p.onScreenDisplay.setTitle(title, {
          subtitle: sub,
          fadeInDuration: 4,
          stayDuration: 48,
          fadeOutDuration: 12,
        });
      } catch {}
    }
  } catch {}
}

function endActiveWorldEvent(announced = true) {
  if (!activeWorldEvent) return;
  const ev = activeWorldEvent;
  activeWorldEvent = null;
  nextWorldEventAt = Date.now() + EVENT_INTERVAL_MS;

  if (ev.id === "vampire_night") {
    try {
      for (const p of world.getAllPlayers()) {
        if (!p || !p.isValid()) continue;
        try { p.removeEffect("night_vision"); } catch {}
      }
    } catch {}
  } else if (ev.id === "koth") {
    let bestId = null;
    let bestScore = 0;
    for (const [pid, sc] of ev.kothScores.entries()) {
      if (sc > bestScore) {
        bestScore = sc;
        bestId = pid;
      }
    }
    if (bestId && bestScore >= 3) {
      try {
        const winner = world.getAllPlayers().find((p) => p && p.isValid() && p.id === bestId);
        if (winner) {
          const gained = grantCoins(winner, 250, "拠点争奪戦 優勝!");
          resetPlayerCooldowns(winner.id);
          broadcastEventTitle("§c§l◎ 拠点争奪戦 決着！", "§f" + winner.name + " §eが制圧優勝！ (+" + gained + "コイン)", "ui.toast.challenge_complete", 1.1);
          return;
        }
      } catch {}
    }
  } else if (ev.id === "bounty_madness") {
    let bestId = null;
    let bestKills = 0;
    for (const [pid, sc] of ev.eventKills.entries()) {
      if (sc > bestKills) {
        bestKills = sc;
        bestId = pid;
      }
    }
    if (bestId && bestKills >= 1) {
      try {
        const winner = world.getAllPlayers().find((p) => p && p.isValid() && p.id === bestId);
        if (winner) {
          const gained = grantCoins(winner, 300, "賞金首サバイバル優勝!");
          resetPlayerCooldowns(winner.id);
          broadcastEventTitle("§6§l♛ 賞金首サバイバル決着！", "§f" + winner.name + " §eが最多" + bestKills + "キルで優勝！ (+" + gained + "コイン)", "ui.toast.challenge_complete", 1.15);
          return;
        }
      } catch {}
    }
  } else if (ev.id === "golden_scarecrow") {
    clearGoldenScarecrows();
  } else if (ev.id === "boss_raid") {
    clearRaidBosses();
  }

  if (announced) {
    try {
      world.sendMessage("§7[イベント終了] §f" + ev.title + " §r§7が終了しました。（次回まで約2分半）");
    } catch {}
  }
}

function scheduleEventMeteor(dim, spot, evRef) {
  spawnCircleParticles(dim, spot, 3.6, 12, "minecraft:basic_flame_particle", 0.25);
  playSoundSafe(dim, "note.bass", spot, 0.75, 1.5);
  for (const warnTick of [10, 20]) {
    system.runTimeout(() => {
      if (activeWorldEvent !== evRef) return;
      spawnCircleParticles(dim, spot, 3.6, 10, "minecraft:basic_flame_particle", 0.3);
      spawnParticleBudgeted(dim, "minecraft:endrod", { x: spot.x, y: spot.y + 8 - warnTick * 0.25, z: spot.z });
    }, warnTick);
  }
  system.runTimeout(() => {
    if (activeWorldEvent !== evRef) return;
    try {
      spawnCircleParticles(dim, spot, 3.8, 16, "minecraft:lava_particle", 0.6);
      spawnCircleParticles(dim, { x: spot.x, y: spot.y + 0.5, z: spot.z }, 2.6, 12, "minecraft:huge_explosion_emitter", 0.4);
      playSoundSafe(dim, "random.explode", spot, 0.95, 0.85);
      for (const p of world.getAllPlayers()) {
        if (!p || !p.isValid() || !isEntityAlive(p)) continue;
        if (p.dimension && p.dimension.id !== dim.id) continue;
        let inLobby = false;
        try { inLobby = p.hasTag("lobby"); } catch {}
        if (inLobby || playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
        const dx = p.location.x - spot.x;
        const dz = p.location.z - spot.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= 3.8 && Math.abs(p.location.y - spot.y) <= 4.5) {
          dealFinalDamageOrVirtualDeath(p, 8, null, "entityExplosion");
          if (isEntityAlive(p)) {
            applyImpulseSafe(p, dx, dz, 1.6, 0.75);
          }
        }
      }
      if (Math.random() < 0.30 && activePowerOrbs.length < POWER_ORB_MAX_ACTIVE) {
        spawnPowerOrb(dim, { x: spot.x, y: spot.y + 0.4, z: spot.z });
      }
    } catch {}
  }, 30);
}

function startRandomWorldEvent(force = false) {
  let players = [];
  try { players = world.getAllPlayers().filter((p) => p && p.isValid()); } catch {}
  if (!force && players.length === 0) {
    nextWorldEventAt = Date.now() + 30000;
    return;
  }
  if (activeWorldEvent) endActiveWorldEvent(false);

  const pool = WORLD_EVENT_LIST.filter((e) => e.id !== lastWorldEventId);
  const picked = pool[Math.floor(Math.random() * pool.length)] || WORLD_EVENT_LIST[0];
  lastWorldEventId = picked.id;

  let dim;
  try { dim = world.getDimension("minecraft:overworld"); } catch { return; }

  const state = {
    id: picked.id,
    title: picked.title,
    sub: picked.sub,
    endsAt: Date.now() + picked.durationMs,
    kothCenter: null,
    kothScores: new Map(),
    goldenIds: new Set(),
    eventKills: new Map(),
    eventLeaderId: null,
    eventTick: 0,
  };
  activeWorldEvent = state;

  if (picked.id === "coin_fever") {
    for (let i = 0; i < 5; i++) {
      const spot = pickRandomStageSpot(dim);
      spawnPowerOrb(dim, spot, i === 0 ? "ult_charge" : i % 2 === 0 ? "coins" : null);
    }
    broadcastEventTitle(picked.title, picked.sub, "random.levelup", 1.25);
  } else if (picked.id === "orb_rain") {
    const startOrbs = ["ult_charge", "power", "heal", "coins", "coins", "power"];
    for (let i = 0; i < startOrbs.length; i++) {
      spawnPowerOrb(dim, pickRandomStageSpot(dim), startOrbs[i]);
    }
    broadcastEventTitle(picked.title, picked.sub, "random.levelup", 1.45);
  } else if (picked.id === "koth") {
    state.kothCenter = pickRandomStageSpot(dim);
    broadcastEventTitle(
      picked.title,
      picked.sub + " §7(" + Math.floor(state.kothCenter.x) + ", " + Math.floor(state.kothCenter.z) + ")",
      "block.beacon.activate",
      1.15
    );
  } else if (picked.id === "golden_scarecrow") {
    clearGoldenScarecrows();
    const count = isStageShrunk() ? 1 : 2;
    const spots = [];
    for (let i = 0; i < count; i++) {
      const sp = pickRandomStageSpot(dim);
      spots.push(Math.floor(sp.x) + "," + Math.floor(sp.z));
      try {
        const ent = dim.spawnEntity(SCARECROW_ENTITY_ID, sp);
        if (ent && ent.isValid()) {
          ent.addTag(GOLDEN_SCARECROW_TAG);
          ent.addTag(SCARECROW_TAG);
          try {
            ent.triggerEvent("elemental:make_golden");
          } catch {}
          updateScarecrowHpTag(ent);
          system.run(() => {
            if (!ent || !ent.isValid()) return;
            try {
              const hp = ent.getComponent("minecraft:health");
              if (hp && typeof hp.effectiveMax === "number") {
                hp.setCurrentValue(hp.effectiveMax);
              }
            } catch {}
            updateScarecrowHpTag(ent);
          });
          state.goldenIds.add(ent.id);
        }
      } catch {}
    }
    broadcastEventTitle(picked.title, picked.sub + " §7(" + spots.join(" / ") + ")", "mob.wither.spawn", 1.2);
  } else if (picked.id === "overdrive") {
    broadcastEventTitle(picked.title, picked.sub, "ambient.weather.thunder", 1.35);
  } else if (picked.id === "meteor_shower") {
    broadcastEventTitle(picked.title, picked.sub, "mob.ghast.scream", 0.75);
  } else if (picked.id === "vampire_night") {
    broadcastEventTitle(picked.title, picked.sub, "mob.wither.ambient", 0.7);
  } else if (picked.id === "bounty_madness") {
    broadcastEventTitle(picked.title, picked.sub, "mob.enderdragon.growl", 1.15);
  } else if (picked.id === "boss_raid") {
    spawnRaidBossOnStage(dim);
  } else {
    broadcastEventTitle(picked.title, picked.sub, "mob.ravager.roar", 0.9);
  }
}

function tickWorldEvents() {
  const now = Date.now();
  if (!activeWorldEvent) {
    if (now >= nextWorldEventAt) {
      startRandomWorldEvent(false);
    }
    return;
  }
  const ev = activeWorldEvent;
  if (now >= ev.endsAt) {
    endActiveWorldEvent(true);
    return;
  }
  ev.eventTick++;
  const remSec = Math.max(0, Math.ceil((ev.endsAt - now) / 1000));
  let dim;
  try { dim = world.getDimension("minecraft:overworld"); } catch { return; }

  const players = (() => {
    try { return world.getAllPlayers().filter((p) => p && p.isValid()); } catch { return []; }
  })();

  if (ev.id === "overdrive") {
    for (const p of players) {
      if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
      applyEffectSafe(p, "speed", 2.0, 0);
      if (remSec % 5 === 0 || remSec <= 5) {
        setHeldActionBar(p, "§b§l⚡ CT半減中！ §7残り " + remSec + "秒", 1100, 1);
      }
    }
  } else if (ev.id === "chaos_kb") {
    for (const p of players) {
      if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
      applyEffectSafe(p, "jump_boost", 2.0, 1);
      noFallUntilMap.set(p.id, Math.max(noFallUntilMap.get(p.id) ?? 0, now + 2200));
      if (remSec % 5 === 0 || remSec <= 5) {
        setHeldActionBar(p, "§d§l✦ 吹飛2.5倍＆超跳躍！ §7残り " + remSec + "秒", 1100, 1);
      }
    }
  } else if (ev.id === "coin_fever") {
    if (remSec % 15 === 0 && activePowerOrbs.length < POWER_ORB_MAX_ACTIVE - 2) {
      spawnPowerOrb(dim, pickRandomStageSpot(dim));
    }
    if (remSec % 5 === 0 || remSec <= 5) {
      for (const p of players) {
        setHeldActionBar(p, "§6§l★ コイン2倍中！ §7残り " + remSec + "秒", 1100, 1);
      }
    }
  } else if (ev.id === "orb_rain") {
    if (ev.eventTick % 6 === 0) {
      for (let i = 0; i < 2; i++) {
        if (activePowerOrbs.length < POWER_ORB_MAX_ACTIVE) {
          spawnPowerOrb(dim, pickRandomStageSpot(dim));
        }
      }
    }
    if (remSec % 5 === 0 || remSec <= 5) {
      for (const p of players) {
        setHeldActionBar(p, "§a§l✦ オーブ大暴落中！ §7残り " + remSec + "秒", 1100, 1);
      }
    }
  } else if (ev.id === "meteor_shower") {
    if (ev.eventTick % 3 === 0) {
      for (let i = 0; i < 2; i++) {
        scheduleEventMeteor(dim, pickRandomStageSpot(dim), ev);
      }
    }
    if (remSec % 5 === 0 || remSec <= 5) {
      for (const p of players) {
        setHeldActionBar(p, "§c§l☄ 流星シャワー中！ §7残り " + remSec + "秒", 1100, 1);
      }
    }
  } else if (ev.id === "vampire_night") {
    for (const p of players) {
      if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
      applyEffectSafe(p, "night_vision", 3.0, 0);
      let inLobby = false;
      try { inLobby = p.hasTag("lobby"); } catch {}
      if (!inLobby) {
        spawnParticleBudgeted(p.dimension, "minecraft:redstone_ore_dust_particle", {
          x: p.location.x + (Math.random() - 0.5) * 1.1,
          y: p.location.y + 1.0 + Math.random() * 0.9,
          z: p.location.z + (Math.random() - 0.5) * 1.1,
        });
      }
      if (remSec % 5 === 0 || remSec <= 5) {
        setHeldActionBar(p, "§4§l☠ 吸血鬼モード中！ §7残り " + remSec + "秒", 1100, 1);
      }
    }
  } else if (ev.id === "bounty_madness") {
    for (const p of players) {
      if (ev.eventLeaderId && p.id === ev.eventLeaderId && (ev.eventKills.get(p.id) ?? 0) >= 1) {
        applyEffectSafe(p, "speed", 2.0, 0);
        spawnCircleParticles(p.dimension, { x: p.location.x, y: p.location.y + 0.4, z: p.location.z }, 1.2, 6, "minecraft:totem_particle", 0);
      }
      if (remSec % 5 === 0 || remSec <= 5) {
        setHeldActionBar(p, "§6§l♛ 与ダメ1.35倍＆撃破+200！ §7残り " + remSec + "秒", 1100, 1);
      }
    }
  } else if (ev.id === "koth" && ev.kothCenter) {
    const c = ev.kothCenter;
    spawnCircleParticles(dim, c, 6.0, 12, "minecraft:totem_particle", 0.35);
    spawnParticleBudgeted(dim, "minecraft:endrod", { x: c.x, y: c.y + 4.5, z: c.z });
    spawnParticleBudgeted(dim, "minecraft:endrod", { x: c.x, y: c.y + 9.0, z: c.z });
    const inside = [];
    for (const p of players) {
      if (p.dimension && p.dimension.id !== "minecraft:overworld") continue;
      if (playerOneVOneMatchMap.has(p.id) || playerTwoVTwoMatchMap.has(p.id)) continue;
      const dist = Math.hypot(p.location.x - c.x, p.location.z - c.z);
      if (dist <= 6.2 && Math.abs(p.location.y - c.y) <= 5.5) {
        inside.push(p);
      }
    }
    const solo = inside.length === 1;
    for (const p of inside) {
      const prev = ev.kothScores.get(p.id) ?? 0;
      ev.kothScores.set(p.id, prev + (solo ? 2 : 1));
      grantCoins(p, solo ? 25 : 15);
      if (solo) applyEffectSafe(p, "regeneration", 1.8, 0);
      const roleTag = activeRoleMap.get(p.id);
      if (roleTag && ROLE_CONFIG[roleTag]) {
        const kUltKey = p.id + ":" + ROLE_CONFIG[roleTag].ultId;
        const readyAt = cooldownMap.get(kUltKey) ?? 0;
        if (readyAt > now) {
          cooldownMap.set(kUltKey, Math.max(now, readyAt - 1200));
        }
      }
      setHeldActionBar(p, (solo ? "§6§l◎ 単独制圧中! +25コイン " : "§c§l◎ 争奪中! +15コイン ") + "§7(残り" + remSec + "s)", 1100, 2);
    }
  } else if (ev.id === "golden_scarecrow") {
    if (ev.goldenIds.size === 0) {
      endActiveWorldEvent(false);
      return;
    }
    for (const gid of Array.from(ev.goldenIds)) {
      try {
        const ent = dim.getEntities({ type: SCARECROW_ENTITY_ID }).find((e) => e && e.isValid() && e.id === gid);
        if (!ent) {
          ev.goldenIds.delete(gid);
          continue;
        }
        updateScarecrowHpTag(ent);
        spawnCircleParticles(dim, { x: ent.location.x, y: ent.location.y + 0.6, z: ent.location.z }, 2.2, 8, "minecraft:totem_particle", 0.45);
        spawnParticleBudgeted(dim, "minecraft:endrod", { x: ent.location.x, y: ent.location.y + 4.5, z: ent.location.z });
      } catch {}
    }
  } else if (ev.id === "boss_raid") {
    if (!activeRaidBossId) {
      endActiveWorldEvent(false);
      return;
    }
  }
}

function maintainStreakAuras() {
  try {
    for (const p of world.getAllPlayers()) {
      if (!p || !p.isValid()) continue;
      syncAwakeningXpBar(p);
      if ((awakeningLevelMap.get(p.id) ?? 1) >= 6) {
        spawnParticleBudgeted(p.dimension, "minecraft:totem_particle", {
          x: p.location.x + (Math.random() - 0.5) * 1.1,
          y: p.location.y + 0.5 + Math.random() * 1.4,
          z: p.location.z + (Math.random() - 0.5) * 1.1,
        });
      }
      const st = killStreakMap.get(p.id) ?? 0;
      const tier = getStreakTierInfo(st);
      if (!tier) continue;
      spawnParticleBudgeted(p.dimension, tier.particle, {
        x: p.location.x + (Math.random() - 0.5) * 0.9,
        y: p.location.y + 1.1 + Math.random() * 1.1,
        z: p.location.z + (Math.random() - 0.5) * 0.9,
      });
      if (tier.ring) {
        spawnCircleParticles(p.dimension, { x: p.location.x, y: p.location.y + 0.35, z: p.location.z }, 1.1, 6, tier.ring, 0);
      }
      if (st >= 5) {
        applyEffectSafe(p, "speed", 2.0, 0);
      }
    }
  } catch {}
}

// 強化オーブの取得判定＆演出（4ティックごと・超軽量）
system.runInterval(() => {
  tickPowerOrbs();
}, 4);

// 突発ワールドイベント進行＆レイドボスAI＆連勝ボスオーラ（毎秒）
system.runInterval(() => {
  tickWorldEvents();
  tickRaidBoss();
  maintainStreakAuras();
}, 20);

// 少人数ステージ縮小壁（z=207）＆人数判定（毎秒チェック・ロード済みチャンクを順次維持/解除）
system.runInterval(() => {
  updateStageWallState();
}, 20);

// フィールド祝福のカカシを定期補充（約5秒ごと、通常20体／縮小ステージ時15体）
system.runInterval(() => {
  maintainFieldScarecrows(false);
}, 100);

// AIボットの戦闘思考ループ（4ティックごと・軽量）
system.runInterval(() => {
  tickBotsAI();
}, 4);

// ワールド常時20人維持（プレイヤー退出でボット自動補充／参加で自動調整・毎秒）
system.runInterval(() => {
  reconcileBotPopulation(1);
}, 20);

// ワールド開始時のお知らせログ＆スコアボード初期化＆リスポーン安定化ルール設定
world.afterEvents.worldInitialize.subscribe(() => {
  ensureScoreboards();
  try {
    const ov = world.getDimension("minecraft:overworld");
    ov.runCommandAsync("gamerule doimmediaterespawn true").catch(() => {});
    ov.runCommandAsync("gamerule spawnradius 0").catch(() => {});
    ov.runCommandAsync("gamerule keepinventory true").catch(() => {});
  } catch {}
  system.runTimeout(() => cleanupAllDimensionsOrphanVfx(), 20);
  system.runTimeout(() => clearAllPowerOrbs(), 25);
  system.runTimeout(() => clearGoldenScarecrows(), 30);
  system.runTimeout(() => clearRaidBosses(), 32);
  system.runTimeout(() => updateStageWallState(), 40);
  system.runTimeout(() => maintainFieldScarecrows(false), 60);
  system.runTimeout(() => ensureBotGameTestHost(), 50);
  console.info("[Elemental Craft PvP] ${ABILITIES.length}属性・${ABILITIES.length * 2}技＋仮想デス同期ズレ対策＋コイン＆ガチャ＆ランク解放＋カカシ報酬＋10種突発イベント＋レイドボス＋覚醒レベル＋2v2チーム戦＋常時20人AIボット(SimulatedPlayer)を読み込みました！");
});
`;
}

export function buildLangFile(lang: SupportedLang = 'ja'): string {
  return buildLocalizedLangFile(lang);
}

export function buildReadmeGuide(): string {
  return `================================================================
Elemental Craft PvP（統合版アドオン） 改造ガイド
================================================================

【導入方法】
1. ダウンロードした .mcaddon ファイルをダブルクリック（またはスマホで開く）
2. マインクラフト統合版が起動し、自動でビヘイビアー＆リソースパックがインポートされます
3. 実験的機能（ホリデークリエイター機能など）は基本オン不要です（安定版 @minecraft/server 1.14.0 で動作します）。もし古いバージョンでスクリプトが動かない場合のみ「ベータ API（Beta APIs）」をオンにしてください
4. ワールド内でチャット欄に次のタグコマンドを入力すると役職に就けます：
${ABILITIES.map((ab) => `   /tag @s add ${ab.roleTag}   → ${ab.styleJa}・${ab.nameJa}（武器: ${ab.weapon.nameJa} / HP+${ab.bonusHpHearts * 2}）`).join('\n')}
   ※タグを付けるだけで武器・スキル・ウルトが自動配布され、HPが増加し、
     画面下にスキルとウルトのクールタイムが常時表示されます！

【全アイテム一括取得コマンド】
   /function give_all

【役職切り替えコマンド】
${ABILITIES.map((ab) => `   /function role_${ab.roleTag}`).join('\n')}

【改造しやすいファイル構成】
■ ElementalPvP_BP（ビヘイビアーパック / 能力と当たり判定）
  - scripts/main.js
      → ROLE_CONFIG（役職タグ・HP増加・専用武器効果）と
        ABILITY_CONFIG（技威力・画面揺れ・自分への鈍足・当たり判定）を日本語コメント付きで集約。
  - items/*.json
      → 専用武器${ABILITIES.length}種＋技アイテム（巻物）${ABILITIES.length * 2}種の定義。
  - entities/*.json
      → 技の3Dモデルエンティティのcollision_box定義。

■ ElementalPvP_RP（リソースパック / 3Dモデルとテクスチャ）
  - models/entity/*.geo.json
      → 技＆専用3D武器モデルの立方体（Cube）とボーン座標。Blockbenchでそのまま開いて編集可能！
  - attachables/*.json
      → プレイヤーの右手に持たせる専用3D武器のアタッチャブル定義。
  - animations/*.animation.json
      → スキル・ウルト待機・ウルト発動・専用武器の振りかぶりスイングアニメーション。
  - textures/entity/*.png
      → 64x64ドットのテクスチャ画像（左上:メイン / 右上:サブ / 左下:発光芯 / 右下:暗部）。
   - texts/ja_JP.lang (en_US / zh_CN / ko_KR / es_ES も同梱)
       → ゲーム内の技名・アイテム名・練習用ダミー名。

【このアドオンの設計ポイント】
・全${ABILITIES.length}属性・${ABILITIES.length * 2}技に固有の挙動と役職ごとの出現時間（瞬発0.60秒〜長時間領域2.95秒）を実装
・パーティクルを大量に使わず、滑らかな3Dモデルのアニメーションで派手さを演出
・専用武器は左クリック＝通常攻撃、右クリック＝固有モーションの振り攻撃（スキル・奥義は各巻物アイテムで発動）
・技終了時は scale:[0,0,0] 保持と instant_despawn で残像・初期モデルの一瞬表示を完全防止
・すべてのウルトに1.4〜2.3秒の個性的な待機モーションがあり、何の技か事前に視認可能
・3Dモデルとスクリプト側のOBB当たり判定を完全同期
・PvPがもっと熱くなる演出：連続ヒットコンボ（音程上昇＆5ヒットで短時間加速）、ジャンプ落下／3連撃の会心ヒット（CRIT +2 dmg）、キル時のスキルCT即回復＆奥義CT30%短縮＆連勝演出、奥義構え時の周囲警告＆解放リング、スキル／奥義の解禁チャイム通知
・スニーク・パリィ回避：スニークを押した瞬間から0.2秒間がパリィ判定（クールタイム8秒・成功時は4秒に短縮）。成功すると攻撃ダメージ無効化のみ（そのまま長押しで従来のスニーク回復も使えます）
・属性相性（元素反応）：炎×水【蒸発 ×1.35】／炎×氷【融解 ×1.45】／炎×草【燃焼拡散】／炎×雷【過負荷】／水×雷【感電＆連鎖】／水×氷【凍結】／炎×風【烈風拡散】／風×(水/氷/雷)【元素拡散】／地鋼砂×元素【結晶化シールド】／草×水【繁茂開花回復】／草×雷【超開花加速】／霊鏡宇宙×他元素【霊共鳴＆CT短縮】
・コイン経済＆ガチャ＆ランク解放：
   排出率：SSR 5%（うち60%で特殊5属性解放）/ SR 20%（うち60%で追加5属性解放）/ R 75%（25回天井SSR確定）
   元素ガチャの巻物を右クリック → ガチャ（1回/10連）・パッシブ装備/解除・解放属性の確認・練習用ダミー・キル演出・言語切替UIが開きます！
   /function gacha_menu    → 同じ管理UIを開く
   /function gacha         → 300コインで1回ガチャ
   /function gacha_10      → 2900コインで10連ガチャ（100コインお得）
   /function profile       → 所持コイン・累計キル・ランク・解放属性・装備パッシブ・天井を確認
   /function passive_next  → 解放済みパッシブを切り替え装備
   /function cosmetic_menu → 称号（名前の左側）・キル演出・自身パーティクルを自由変更/OFF
   /function cosmetic_next → キル演出を順番に切り替え（OFF含む）
   /function dummy_spawn   → 目の前にDPS計測用の練習用ダミーを設置
   /function dummy_clear   → すべての練習用ダミーを撤去
   /function scarecrow_spawn → 1208,32,210 周辺(半径100m・Y≦40)のカカシを即補充（常時20体前後）
   /function scarecrow_clear → フィールドのカカシをすべて撤去
   /function ranking_spawn → 目の前にキル数ランキングの浮き文字を設置（自動更新）
   /function ranking_clear → すべてのキル数ランキング表示を撤去
   /function coins_add     → テスト用 +500 コイン付与
   /function unlock_all    → テスト用 追加19属性（SR5＋SSR5＋カカシ5＋キル解放4）を全解放
・祝福のカカシ＆新5属性：
   1208, 32, 210 中心・半径100m・Y≦40の地表に常時20体前後が分散出現。
   壊すとコイン(40〜100)／ランダムバフ／新5属性（氷・重力・虚空・瘴気・晶輝、確率5%）を獲得！
・スキルランク＆入手方法：
   全24属性を UR / SSR / SR / R にランク付けし、スキル詳細画面から入手方法を確認可能。
`;
}

function buildBotAnchorStructureBytes(): Uint8Array {
  // Minimal valid uncompressed little-endian NBT .mcstructure (1x1x1 minecraft:air)
  // used by GameTest elemental:bot_host to spawn SimulatedPlayer bots.
  const out: number[] = [];
  const pushU8 = (v: number) => out.push(v & 0xff);
  const pushI32 = (v: number) => {
    out.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  };
  const pushStr = (s: string) => {
    const bytes = new TextEncoder().encode(s);
    out.push(bytes.length & 0xff, (bytes.length >> 8) & 0xff);
    for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
  };
  const pushTag = (type: number, name: string) => {
    pushU8(type);
    pushStr(name);
  };
  const TAG_END = 0;
  const TAG_INT = 3;
  const TAG_STRING = 8;
  const TAG_LIST = 9;
  const TAG_COMPOUND = 10;

  pushTag(TAG_COMPOUND, '');
  pushTag(TAG_INT, 'format_version');
  pushI32(1);

  pushTag(TAG_LIST, 'size');
  pushU8(TAG_INT);
  pushI32(3);
  pushI32(1);
  pushI32(1);
  pushI32(1);

  pushTag(TAG_COMPOUND, 'structure');

  pushTag(TAG_LIST, 'block_indices');
  pushU8(TAG_LIST);
  pushI32(2);
  // Layer 0
  pushU8(TAG_INT);
  pushI32(1);
  pushI32(0);
  // Layer 1
  pushU8(TAG_INT);
  pushI32(1);
  pushI32(-1);

  pushTag(TAG_LIST, 'entities');
  pushU8(TAG_COMPOUND);
  pushI32(0);

  pushTag(TAG_COMPOUND, 'palette');
  pushTag(TAG_COMPOUND, 'default');

  pushTag(TAG_LIST, 'block_palette');
  pushU8(TAG_COMPOUND);
  pushI32(1);
  pushTag(TAG_STRING, 'name');
  pushStr('minecraft:air');
  pushTag(TAG_COMPOUND, 'states');
  pushU8(TAG_END);
  pushTag(TAG_INT, 'version');
  pushI32(18090528);
  pushU8(TAG_END);

  pushTag(TAG_COMPOUND, 'block_position_data');
  pushU8(TAG_END);

  pushU8(TAG_END); // default
  pushU8(TAG_END); // palette
  pushU8(TAG_END); // structure

  pushTag(TAG_LIST, 'structure_world_origin');
  pushU8(TAG_INT);
  pushI32(3);
  pushI32(0);
  pushI32(0);
  pushI32(0);

  pushU8(TAG_END); // root
  return new Uint8Array(out);
}

export function buildManifestBp(uuids: PackUuids = createFreshPackUuids()): string {
  return JSON.stringify(
    {
      format_version: 2,
      header: {
        name: 'Elemental Craft PvP [BP]',
        description: `アバター元素モチーフの${ABILITIES.length}属性PvP能力（日本語コメント付き・改造しやすい設計）`,
        uuid: uuids.bpHeader,
        version: [1, 0, 0],
        min_engine_version: [1, 20, 80],
      },
      modules: [
        {
          type: 'data',
          uuid: uuids.bpDataModule,
          version: [1, 0, 0],
        },
        {
          type: 'script',
          language: 'javascript',
          uuid: uuids.bpScriptModule,
          version: [1, 0, 0],
          entry: 'scripts/main.js',
        },
      ],
      dependencies: [
        {
          uuid: uuids.rpHeader,
          version: [1, 0, 0],
        },
        {
          module_name: '@minecraft/server',
          version: '1.14.0',
        },
        {
          module_name: '@minecraft/server-ui',
          version: '1.3.0',
        },
        {
          module_name: '@minecraft/server-gametest',
          version: '1.0.0-beta',
        },
      ],
    },
    null,
    2
  );
}

export function buildManifestRp(uuids: PackUuids = createFreshPackUuids()): string {
  return JSON.stringify(
    {
      format_version: 2,
      header: {
        name: 'Elemental Craft PvP [RP / テクスチャ]',
        description: `${ABILITIES.length}属性の3Dモデル・滑らかなアニメーション・独自ピクセルテクスチャパック`,
        uuid: uuids.rpHeader,
        version: [1, 0, 0],
        min_engine_version: [1, 20, 80],
      },
      modules: [
        {
          type: 'resources',
          uuid: uuids.rpModule,
          version: [1, 0, 0],
        },
      ],
    },
    null,
    2
  );
}

function populateBehaviorPack(
  folder: JSZip,
  paramsMap: AbilityParamsMap,
  iconBytes: Uint8Array,
  uuids: PackUuids
) {
  folder.file('manifest.json', buildManifestBp(uuids));
  folder.file('pack_icon.png', iconBytes);
  folder.file('scripts/main.js', buildMainScriptJs(paramsMap));
  folder.file('README_改造ガイド.txt', buildReadmeGuide());

  const giveLines: string[] = [];

  for (const ab of ABILITIES) {
    const p = paramsMap[ab.id];
    const skillIcon = `elemental_${ab.id}_skill`;
    const ultIcon = `elemental_${ab.id}_ult`;

    folder.file(
      `items/${ab.id}_weapon.json`,
      buildWeaponItemJson(
        ab.weapon.itemId,
        ab.weapon.iconName,
        `[${ab.styleJa}・武器] ${ab.weapon.nameJa}`,
        p.weaponDamage,
        p.weaponSwingCooldownSec
      )
    );
    folder.file(
      `items/${ab.id}_skill.json`,
      buildBehaviorItemJson(ab.itemSkillId, skillIcon, `[${ab.styleJa}] ${ab.skill.nameJa}`)
    );
    folder.file(
      `items/${ab.id}_ult.json`,
      buildBehaviorItemJson(ab.itemUltId, ultIcon, `[${ab.styleJa}・奥義] ${ab.ult.nameJa}`)
    );

    folder.file(
      `entities/${ab.id}_skill.json`,
      buildBehaviorEntityJson(
        ab.entitySkillId,
        p.skill.hitboxWidth,
        p.skill.hitboxHeight,
        false,
        Math.max(10, (p.skill.castTimeSec + p.skill.activeDurationSec) * 2 + 4)
      )
    );
    folder.file(
      `entities/${ab.id}_ult.json`,
      buildBehaviorEntityJson(
        ab.entityUltId,
        p.ult.hitboxWidth * ULT_MODEL_SCALE,
        p.ult.hitboxHeight * ULT_MODEL_SCALE,
        true,
        Math.max(10, (p.ult.castTimeSec + p.ult.activeDurationSec) * 2 + 4)
      )
    );

    // Role switch helper function (strips other role tags & adds this role tag)
    const removeLines = ABILITIES.filter((other) => other.id !== ab.id).map(
      (other) => `tag @s remove ${other.roleTag}`
    );
    folder.file(
      `functions/role_${ab.roleTag}.mcfunction`,
      [...removeLines, `tag @s add ${ab.roleTag}`].join('\n') + '\n'
    );

    giveLines.push(`give @s ${ab.weapon.itemId}`);
    giveLines.push(`give @s ${ab.itemSkillId}`);
    giveLines.push(`give @s ${ab.itemUltId}`);
  }

  giveLines.push('give @s elemental:gacha_scroll');
  folder.file(
    'items/gacha_scroll.json',
    buildBehaviorItemJson('elemental:gacha_scroll', 'elemental_gacha_scroll', '§6元素ガチャの巻物')
  );
  folder.file('functions/gacha_menu.mcfunction', 'scriptevent elemental:gacha_menu open\n');
  folder.file('functions/gacha.mcfunction', 'scriptevent elemental:gacha pull\n');
  folder.file('functions/gacha_10.mcfunction', 'scriptevent elemental:gacha10 pull\n');
  folder.file('functions/profile.mcfunction', 'scriptevent elemental:profile show\n');
  folder.file('functions/passive_next.mcfunction', 'scriptevent elemental:passive_next next\n');
  folder.file('functions/cosmetic_menu.mcfunction', 'scriptevent elemental:cosmetic_menu open\n');
  folder.file('functions/cosmetic_next.mcfunction', 'scriptevent elemental:cosmetic_next next\n');
  folder.file('entities/training_dummy.json', buildTrainingDummyBehaviorEntityJson());
  folder.file('functions/dummy_spawn.mcfunction', 'scriptevent elemental:dummy_spawn spawn\n');
  folder.file('functions/dummy_clear.mcfunction', 'scriptevent elemental:dummy_clear clear\n');
  folder.file('entities/scarecrow.json', buildScarecrowBehaviorEntityJson());
  folder.file('loot_tables/empty.json', JSON.stringify({ pools: [] }, null, 2));
  folder.file('functions/scarecrow_spawn.mcfunction', 'scriptevent elemental:scarecrow_spawn spawn\n');
  folder.file('functions/scarecrow_clear.mcfunction', 'scriptevent elemental:scarecrow_clear clear\n');
  folder.file('entities/ranking_text.json', buildRankingTextBehaviorEntityJson());
  folder.file('functions/ranking_spawn.mcfunction', 'scriptevent elemental:ranking_spawn spawn\n');
  folder.file('functions/ranking_clear.mcfunction', 'scriptevent elemental:ranking_clear clear\n');
  for (const kind of ['pvp', '1v1', '2v2', 'kit', 'language', 'cosmetic', 'kitinfo', 'back'] as const) {
    folder.file(`entities/label_${kind}.json`, buildFloatingLabelBehaviorEntityJson(kind));
    folder.file(`entities/statue_${kind}.json`, buildNpcStatueBehaviorEntityJson(kind));
  }
  folder.file('entities/raid_boss.json', buildRaidBossBehaviorEntityJson());
  folder.file('functions/boss_spawn.mcfunction', 'scriptevent elemental:boss_spawn go\n');
  folder.file('functions/boss_clear.mcfunction', 'scriptevent elemental:boss_clear go\n');
  folder.file('functions/bot_on.mcfunction', 'scriptevent elemental:bot_on on\n');
  folder.file('functions/bot_off.mcfunction', 'scriptevent elemental:bot_off off\n');
  folder.file('functions/bot_status.mcfunction', 'scriptevent elemental:bot_status status\n');
  folder.file('structures/elemental/bot_anchor.mcstructure', buildBotAnchorStructureBytes());
  folder.file('functions/dash_30.mcfunction', 'scriptevent elemental:dash_30 go\n');
  folder.file('functions/event_start.mcfunction', 'scriptevent elemental:event_start go\n');
  folder.file('functions/event_stop.mcfunction', 'scriptevent elemental:event_stop stop\n');
  folder.file('functions/unstick.mcfunction', 'scriptevent elemental:unstick fix\n');
  folder.file('functions/coins_add.mcfunction', 'scriptevent elemental:coins_add add\n');
  folder.file('functions/unlock_all.mcfunction', 'scriptevent elemental:unlock_all all\n');
  folder.file('functions/give_all.mcfunction', giveLines.join('\n') + '\n');
}

async function populateResourcePack(
  folder: JSZip,
  paramsMap: AbilityParamsMap,
  iconBytes: Uint8Array,
  uuids: PackUuids,
  weaponMode: WeaponExportMode = '3d'
) {
  folder.file('manifest.json', buildManifestRp(uuids));
  folder.file('pack_icon.png', iconBytes);
  for (const lang of SUPPORTED_LANGS) {
    const code = BEDROCK_LANG_CODES[lang];
    folder.file(`texts/${code}.lang`, buildLangFile(lang));
  }
  folder.file(
    'texts/languages.json',
    JSON.stringify(
      SUPPORTED_LANGS.map((l) => BEDROCK_LANG_CODES[l]),
      null,
      2
    )
  );

  const itemTextureData: Record<string, { textures: string }> = {};

  for (const ab of ABILITIES) {
    const p = paramsMap[ab.id];

    // 3D Geometry files (.geo.json)
    folder.file(
      `models/entity/elemental_${ab.id}_skill.geo.json`,
      buildGeometryJson(`geometry.elemental_${ab.id}_skill`, ab.skillBones)
    );
    folder.file(
      `models/entity/elemental_${ab.id}_ult.geo.json`,
      buildGeometryJson(`geometry.elemental_${ab.id}_ult`, ab.ultBones)
    );

    // Smooth Animations (.animation.json)
    folder.file(
      `animations/elemental_${ab.id}.animation.json`,
      buildAnimationJson(ab, p)
    );

    // Animation Controllers
    folder.file(
      `animation_controllers/elemental_${ab.id}_skill.animation_controller.json`,
      buildAnimationControllerJson(ab, false)
    );
    folder.file(
      `animation_controllers/elemental_${ab.id}_ult.animation_controller.json`,
      buildAnimationControllerJson(ab, true)
    );

    // Render Controllers
    folder.file(
      `render_controllers/elemental_${ab.id}_skill.render_controller.json`,
      buildRenderControllerJson(ab, false)
    );
    folder.file(
      `render_controllers/elemental_${ab.id}_ult.render_controller.json`,
      buildRenderControllerJson(ab, true)
    );

    // Client Entity JSONs
    folder.file(
      `entity/${ab.id}_skill.entity.json`,
      buildClientEntityJson(ab, false)
    );
    folder.file(
      `entity/${ab.id}_ult.entity.json`,
      buildClientEntityJson(ab, true)
    );

    // 3D Signature Weapon Attachable (always exported for every role in enlarged 3D)
    void weaponMode;
    folder.file(
      `models/entity/elemental_${ab.id}_weapon.geo.json`,
      buildWeaponGeometryJson(ab)
    );
    folder.file(
      `animations/elemental_${ab.id}_weapon.animation.json`,
      buildWeaponAnimationJson(ab, p)
    );
    folder.file(
      `animation_controllers/elemental_${ab.id}_weapon.animation_controller.json`,
      buildWeaponAnimationControllerJson(ab)
    );
    folder.file(
      `render_controllers/elemental_${ab.id}_weapon.render_controller.json`,
      buildWeaponRenderControllerJson(ab)
    );
    folder.file(
      `attachables/${ab.id}_weapon.json`,
      buildWeaponAttachableJson(ab)
    );

    // Procedural Minecraft PNG entity atlas texture (64x64)
    const entityBytes = await canvasToPngBytes(createEntityTextureCanvas(ab));
    folder.file(`textures/entity/elemental_${ab.id}.png`, entityBytes);

    // Procedural 16x16 weapon & item scroll textures
    const weaponIconBytes = await canvasToPngBytes(createWeaponIconCanvas(ab));
    const skillIconBytes = await canvasToPngBytes(createItemIconCanvas(ab, false));
    const ultIconBytes = await canvasToPngBytes(createItemIconCanvas(ab, true));
    folder.file(`textures/items/${ab.weapon.iconName}.png`, weaponIconBytes);
    folder.file(`textures/items/elemental_${ab.id}_skill.png`, skillIconBytes);
    folder.file(`textures/items/elemental_${ab.id}_ult.png`, ultIconBytes);

    itemTextureData[ab.weapon.iconName] = {
      textures: `textures/items/${ab.weapon.iconName}`,
    };
    itemTextureData[`elemental_${ab.id}_skill`] = {
      textures: `textures/items/elemental_${ab.id}_skill`,
    };
    itemTextureData[`elemental_${ab.id}_ult`] = {
      textures: `textures/items/elemental_${ab.id}_ult`,
    };
  }

  const gachaIconBytes = await canvasToPngBytes(createGachaIconCanvas());
  folder.file('textures/items/elemental_gacha_scroll.png', gachaIconBytes);
  itemTextureData['elemental_gacha_scroll'] = {
    textures: 'textures/items/elemental_gacha_scroll',
  };

  // Training dummy RP assets
  folder.file(
    'models/entity/elemental_training_dummy.geo.json',
    buildTrainingDummyGeometryJson()
  );
  folder.file(
    'render_controllers/elemental_training_dummy.render_controller.json',
    buildTrainingDummyRenderControllerJson()
  );
  folder.file(
    'entity/training_dummy.entity.json',
    buildTrainingDummyClientEntityJson()
  );
  const dummyBytes = await canvasToPngBytes(createTrainingDummyTextureCanvas());
  folder.file('textures/entity/elemental_training_dummy.png', dummyBytes);

  // Field scarecrow RP assets
  folder.file(
    'models/entity/elemental_scarecrow.geo.json',
    buildScarecrowGeometryJson()
  );
  folder.file(
    'render_controllers/elemental_scarecrow.render_controller.json',
    buildScarecrowRenderControllerJson()
  );
  folder.file(
    'entity/scarecrow.entity.json',
    buildScarecrowClientEntityJson()
  );
  const scarecrowBytes = await canvasToPngBytes(createScarecrowTextureCanvas());
  folder.file('textures/entity/elemental_scarecrow.png', scarecrowBytes);

  // Raid Boss RP assets
  folder.file(
    'models/entity/elemental_raid_boss.geo.json',
    buildRaidBossGeometryJson()
  );
  folder.file(
    'render_controllers/elemental_raid_boss.render_controller.json',
    buildRaidBossRenderControllerJson()
  );
  folder.file(
    'entity/raid_boss.entity.json',
    buildRaidBossClientEntityJson()
  );
  const raidBossBytes = await canvasToPngBytes(createRaidBossTextureCanvas());
  folder.file('textures/entity/elemental_raid_boss.png', raidBossBytes);

  // Floating kill ranking hologram RP assets
  folder.file(
    'models/entity/elemental_ranking_text.geo.json',
    buildRankingTextGeometryJson()
  );
  folder.file(
    'render_controllers/elemental_ranking_text.render_controller.json',
    buildRankingTextRenderControllerJson()
  );
  folder.file(
    'entity/ranking_text.entity.json',
    buildRankingTextClientEntityJson()
  );
  const rankingTexBytes = await canvasToPngBytes(createRankingTextTextureCanvas());
  folder.file('textures/entity/elemental_ranking_text.png', rankingTexBytes);

  // Hide vanilla yellow/red item-lock borders for locked (undroppable) items
  folder.file('textures/ui/item_lock_yellow.png', rankingTexBytes);
  folder.file('textures/ui/item_lock_red.png', rankingTexBytes);

  // Crisp 32x32 custom icons for ActionFormData menu buttons
  // (Uses native Bedrock server_form layout so menus always render reliably across versions.)
  for (const iconKind of UI_ICON_KINDS) {
    const iconTexBytes = await canvasToPngBytes(createUiIconCanvas(iconKind));
    folder.file(`textures/ui/ec_icon_${iconKind}.png`, iconTexBytes);
  }

  // 3D voxel emissive floating labels & large humanoid NPC statues for pvp / 1v1 armor stands
  folder.file(
    'animations/elemental_label.animation.json',
    buildFloatingLabelAnimationJson()
  );
  folder.file(
    'animations/elemental_statue.animation.json',
    buildNpcStatueAnimationJson()
  );
  for (const kind of ['pvp', '1v1', '2v2', 'kit', 'language', 'cosmetic', 'kitinfo', 'back'] as const) {
    folder.file(
      `models/entity/elemental_label_${kind}.geo.json`,
      buildFloatingLabelGeometryJson(kind)
    );
    folder.file(
      `render_controllers/elemental_label_${kind}.render_controller.json`,
      buildFloatingLabelRenderControllerJson(kind)
    );
    folder.file(
      `entity/label_${kind}.entity.json`,
      buildFloatingLabelClientEntityJson(kind)
    );
    folder.file(
      `models/entity/elemental_statue_${kind}.geo.json`,
      buildNpcStatueGeometryJson(kind)
    );
    folder.file(
      `render_controllers/elemental_statue_${kind}.render_controller.json`,
      buildNpcStatueRenderControllerJson(kind)
    );
    folder.file(
      `entity/statue_${kind}.entity.json`,
      buildNpcStatueClientEntityJson(kind)
    );
    const labelTexBytes = await canvasToPngBytes(createFloatingLabelTextureCanvas(kind));
    folder.file(`textures/entity/elemental_label_${kind}.png`, labelTexBytes);
  }

  folder.file(
    'animations/elemental_player.animation.json',
    buildPlayerAnimationsJson(paramsMap)
  );

  folder.file(
    'textures/item_texture.json',
    JSON.stringify(
      {
        resource_pack_name: 'Elemental Craft PvP',
        texture_name: 'atlas.items',
        texture_data: itemTextureData,
      },
      null,
      2
    )
  );
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

export async function downloadMcAddon(
  paramsMap: AbilityParamsMap,
  weaponMode: WeaponExportMode = '3d'
): Promise<void> {
  const uuids = createFreshPackUuids();
  const iconBytes = await canvasToPngBytes(createPackIconCanvas());
  const root = new JSZip();
  const bpFolder = root.folder('ElementalPvP_BP')!;
  const rpFolder = root.folder('ElementalPvP_RP')!;

  populateBehaviorPack(bpFolder, paramsMap, iconBytes, uuids);
  await populateResourcePack(rpFolder, paramsMap, iconBytes, uuids, weaponMode);

  const blob = await root.generateAsync({ type: 'blob' });
  triggerBlobDownload(blob, 'ElementalCraft_PvP.mcaddon');
}

export async function downloadBehaviorPack(paramsMap: AbilityParamsMap): Promise<void> {
  const uuids = createFreshPackUuids();
  const iconBytes = await canvasToPngBytes(createPackIconCanvas());
  const bpZip = new JSZip();
  populateBehaviorPack(bpZip, paramsMap, iconBytes, uuids);
  const blob = await bpZip.generateAsync({ type: 'blob' });
  triggerBlobDownload(blob, 'ElementalCraft_BP.mcpack');
}

export async function downloadResourcePack(
  paramsMap: AbilityParamsMap,
  weaponMode: WeaponExportMode = '3d'
): Promise<void> {
  const uuids = createFreshPackUuids();
  const iconBytes = await canvasToPngBytes(createPackIconCanvas());
  const rpZip = new JSZip();
  await populateResourcePack(rpZip, paramsMap, iconBytes, uuids, weaponMode);
  const blob = await rpZip.generateAsync({ type: 'blob' });
  triggerBlobDownload(blob, 'ElementalCraft_RP_Texture.mcpack');
}

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, filename);
}
