/**
 * Universal Humanoid Bone Name Normalizer & Twist/Helper Classifier (Zero Hardcode)
 *
 * Dynamically maps Mixamo (`mixamorigHips`, `mixamorig:Hips`),
 * Blender/Rigify (`Hips`, `UpperArm.L`, `DEF-upper_arm.L`, `ORG-`, `DEF-spine..006`, `UpperArmL`),
 * `RIG_YS_V1` (`RIG_YS_V1:Hips`, `RIG_YS_V1_LeftArm`),
 * Unreal / Mesh2Motion UE4 & UE5 (`pelvis`, `spine_01..05`, `clavicle_l/r`, `upperarm_l/r`,
 * `lowerarm_l/r`, `hand_l/r`, `thigh_l/r`, `calf_l/r`, `shin_l/r`, `foot_l/r`, `ball_l/r`,
 * `toe_l/r`, `thumb/index/middle/ring/pinky_01..03_l/r` + `.L`/`.R` / `_L`/`_R`),
 * Unity Humanoid (`UpperChest`, `Chest`, `LeftUpperArm`, `LeftLowerArm`, `LeftToes`, `LeftIndexProximal`..),
 * Maya HumanIK (`Spine3`, `LeftArmRoll`, `LeftForeArmRoll`, `LeftToeBaseEnd`),
 * 3ds Max Biped (`Bip01 L UpperArm`), Character Creator (`CC_Base_L_Upperarm`), and VRM (`J_Bip_L_UpperArm`)
 * to canonical humanoid bone keys (`hips`, `spine`, `leftarm`, `leftupleg`, etc.).
 */

/** Standard 52 core functional humanoid deform bones (6 torso/head + 8 arms + 30 fingers + 8 legs). */
export const CORE_52_HUMANOID_KEYS: readonly string[] = [
  'hips',
  'spine',
  'spine1',
  'spine2',
  'neck',
  'head',

  'leftshoulder',
  'leftarm',
  'leftforearm',
  'lefthand',
  'lefthandthumb1',
  'lefthandthumb2',
  'lefthandthumb3',
  'lefthandindex1',
  'lefthandindex2',
  'lefthandindex3',
  'lefthandmiddle1',
  'lefthandmiddle2',
  'lefthandmiddle3',
  'lefthandring1',
  'lefthandring2',
  'lefthandring3',
  'lefthandpinky1',
  'lefthandpinky2',
  'lefthandpinky3',

  'rightshoulder',
  'rightarm',
  'rightforearm',
  'righthand',
  'righthandthumb1',
  'righthandthumb2',
  'righthandthumb3',
  'righthandindex1',
  'righthandindex2',
  'righthandindex3',
  'righthandmiddle1',
  'righthandmiddle2',
  'righthandmiddle3',
  'righthandring1',
  'righthandring2',
  'righthandring3',
  'righthandpinky1',
  'righthandpinky2',
  'righthandpinky3',

  'leftupleg',
  'leftleg',
  'leftfoot',
  'lefttoebase',

  'rightupleg',
  'rightleg',
  'rightfoot',
  'righttoebase',
];

export const CORE_52_HUMANOID_SET: ReadonlySet<string> = new Set(CORE_52_HUMANOID_KEYS);

const CONTAINER_NODE_KEYS = new Set<string>([
  'root',
  'rootnode',
  'armature',
  'scene',
  'skeleton',
  'rig',
  'rigysv1',
  'character',
  'metarig',
  'skinnedmesh',
  'skinnedmesh0',
  'master',
  'origin',
  'reference',
  'bip01',
  'bip001',
]);

const CENTER_BONE_ALIASES: Readonly<Record<string, string>> = {
  hips: 'hips',
  hip: 'hips',
  pelvis: 'hips',
  pelvis01: 'hips',
  waist: 'hips',
  chips: 'hips',
  cog: 'hips',
  centerofgravity: 'hips',

  spine: 'spine',
  spine0: 'spine',
  spine01: 'spine',
  abdomen: 'spine',
  lowerback: 'spine',
  torso: 'spine',
  cspine: 'spine',

  spine1: 'spine1',
  spine02: 'spine1',
  chest: 'spine1',
  midspine: 'spine1',
  middleback: 'spine1',
  ribcage: 'spine1',
  cchest: 'spine1',

  spine2: 'spine2',
  spine03: 'spine2',
  upperchest: 'spine2',
  cupperchest: 'spine2',
  thorax: 'spine2',
  upperback: 'spine2',

  // Extra 4th/5th spine vertebrae (`Spine3` in Maya HumanIK, `spine_04`/`spine_05` in UE5 Manny)
  spine3: 'spine3_aux',
  spine04: 'spine3_aux',
  spine4: 'spine3_aux',
  spine05: 'spine4_aux',
  spine5: 'spine4_aux',

  neck: 'neck',
  neck01: 'neck',
  neck1: 'neck',
  cneck: 'neck',

  // Extra upper neck segment (`neck_02` in UE5 / Rigify `.005`)
  neck02: 'neck2_aux',
  neck2: 'neck2_aux',

  head: 'head',
  head01: 'head',
  chead: 'head',

  headtopend: 'headtopend',
  headend: 'headtopend',
  headleaf: 'headtopend',
  headtop: 'headtopend',

  jaw: 'jaw_aux',
};

const SIDED_BONE_ALIASES: Readonly<Record<string, string>> = {
  shoulder: 'shoulder',
  clavicle: 'shoulder',
  collar: 'shoulder',
  collarbone: 'shoulder',
  scapula: 'shoulder',

  arm: 'arm',
  upperarm: 'arm',
  uparm: 'arm',
  humerus: 'arm',
  shldr: 'arm',

  forearm: 'forearm',
  lowerarm: 'forearm',
  lowarm: 'forearm',
  elbow: 'forearm',
  ulna: 'forearm',
  radius: 'forearm',

  hand: 'hand',
  wrist: 'hand',
  palm: 'hand',

  upleg: 'upleg',
  upperleg: 'upleg',
  thigh: 'upleg',
  hipjoint: 'upleg',
  femur: 'upleg',

  leg: 'leg',
  lowerleg: 'leg',
  lowleg: 'leg',
  calf: 'leg',
  shin: 'leg',
  knee: 'leg',
  tibia: 'leg',

  foot: 'foot',
  ankle: 'foot',

  toebase: 'toebase',
  toe: 'toebase',
  toes: 'toebase',
  toe0: 'toebase',
  toe01: 'toebase',
  toe1: 'toebase',
  ball: 'toebase',
  football: 'toebase',
  forefoot: 'toebase',

  toeend: 'toeend',
  toebaseend: 'toeend',
  toetip: 'toeend',
  toeleaf: 'toeend',
  ballleaf: 'toeend',
  ballend: 'toeend',
  toe02: 'toeend',

  eye: 'eye_aux',
};

const FINGER_NAMES: Readonly<Record<string, string>> = {
  thumb: 'handthumb',
  pollex: 'handthumb',
  index: 'handindex',
  pointer: 'handindex',
  forefinger: 'handindex',
  middle: 'handmiddle',
  mid: 'handmiddle',
  ring: 'handring',
  third: 'handring',
  pinky: 'handpinky',
  little: 'handpinky',
  small: 'handpinky',
};

const PHALANX_WORD_TO_DIGIT: Readonly<Record<string, string>> = {
  proximal: '1',
  prox: '1',
  a: '1',
  intermediate: '2',
  middle: '2',
  mid: '2',
  b: '2',
  distal: '3',
  dist: '3',
  c: '3',
};

/** Optional leaf-tip, extra vertebra, facial, or metacarpal keys that 52-bone rigs may omit. */
const OPTIONAL_HELPER_KEYS = new Set<string>([
  'headtopend',
  'lefttoeend',
  'righttoeend',
  'spine3_aux',
  'spine4_aux',
  'neck2_aux',
  'jaw_aux',
  'lefteye_aux',
  'righteye_aux',
  'lefthandthumb4',
  'lefthandindex4',
  'lefthandmiddle4',
  'lefthandring4',
  'lefthandpinky4',
  'righthandthumb4',
  'righthandindex4',
  'righthandmiddle4',
  'righthandring4',
  'righthandpinky4',
  'lefthandthumb0',
  'lefthandindex0',
  'lefthandmiddle0',
  'lefthandring0',
  'lefthandpinky0',
  'righthandthumb0',
  'righthandindex0',
  'righthandmiddle0',
  'righthandring0',
  'righthandpinky0',
]);

/** Strips hierarchy paths (`Armature|mixamorig:Hips` -> `mixamorig:Hips`). */
export function extractLeafNodeName(rawTrackOrNodeName: string): string {
  const leaf = rawTrackOrNodeName.split(/[\/|]/).pop() ?? rawTrackOrNodeName;
  return leaf.trim();
}

export function isContainerNodeKey(key: string): boolean {
  if (CONTAINER_NODE_KEYS.has(key)) return true;
  // Non-skeleton auto-generated mesh container nodes (e.g. `tripo_node_<uuid>`, `skinnedmesh_0`)
  if (/^(triponode|skinnedmesh|geometrynode)/.test(key)) return true;
  return false;
}

/**
 * Returns true if `rawName` / `canonicalKey` is a twist, roll, IK, pole, virtual,
 * corrective, or metacarpal/palm helper bone (e.g. `upperarm_twist_01_l`, `LeftArmRoll`,
 * `LeftForeArmRoll`, `DEF-upper_arm.L.001`, `ik_foot_l`, `ik_hand_gun`, `clavicle_out_l`).
 */
export function isTwistOrIkHelperBone(rawName: string, canonicalKey?: string): boolean {
  if (!rawName) return false;
  const leaf = extractLeafNodeName(rawName);
  const key = canonicalKey ?? normalizeBoneKey(leaf);
  if (key.endsWith('_twist') || key.endsWith('_ik') || key.endsWith('_aux_skip')) {
    return true;
  }

  // Character Creator primary neck deform bones (`CC_Base_NeckTwist01`, `CC_Base_NeckTwist02`)
  // are actual spine->head neck vertebrae rather than auxiliary limb roll helpers.
  if (/(?:^|[:_.\-\s])neck[_.\-\s]*twist0*[12]$/i.test(leaf)) {
    return false;
  }

  // CamelCase HumanIK/Maya Roll & Twist suffixes (`LeftArmRoll`, `RightForeArmRoll`, `LeftUpLegRoll`)
  if (/[a-z](Roll|Twist)\d*$/.test(leaf)) {
    return true;
  }

  // Separated twist / roll / split deform bones (`upperarm_twist_01_l`, `forearm_twist`, `thigh_roll`, etc.)
  if (/(twist|rollbone|roll_?\d|split_?\d|corrective|pectoral|glute|breast)/i.test(leaf)) {
    return true;
  }

  // IK, virtual bones, pole targets, footsteps, weapon sockets (`ik_foot_l`, `ik_hand_gun`, `VB ...`)
  if (/^(ik|vb|mch|ctrl|tgt)[:_.\-\s]/i.test(leaf)) {
    return true;
  }
  if (/[:_.\-\s](ik|pole|target|goal|ctrl|footsteps|weapon|gun)$/i.test(leaf)) {
    return true;
  }

  // UE5 Manny corrective & procedural joints (`clavicle_out_l`, `clavicle_scap_l`, `wrist_inner_l`, `ankle_fwd_l`)
  if (/(clavicle[_.]?(out|scap)|wrist[_.]?(inner|outer)|ankle[_.]?(fwd|bck))/i.test(leaf)) {
    return true;
  }

  // Rigify lateral hip plates (`DEF-pelvis.L` / `DEF-pelvis.R` / `DEF-pelvisL`)
  if (/^(def|org)[-_.\s]*pelvis([._\-]?[lr]|[LR])$/i.test(leaf)) {
    return true;
  }

  return false;
}

/**
 * Returns true if `canonicalKey` (or `rawName`) is either a twist/IK helper bone OR an optional
 * leaf-tip / extra vertebra / metacarpal bone (`*4`, `*_End`, `Spine3`/`spine_04`, `neck_02`, `metacarpal`)
 * that can be safely omitted when the target rig lacks that bone.
 */
export function isSkippableAuxiliaryBone(rawName: string, canonicalKey: string): boolean {
  if (isTwistOrIkHelperBone(rawName, canonicalKey)) return true;
  if (OPTIONAL_HELPER_KEYS.has(canonicalKey) || canonicalKey.endsWith('_aux')) return true;
  if (/metacarpal|carpal|^palm0?\d/i.test(extractLeafNodeName(rawName))) return true;
  return false;
}

function tryResolveFingerToken(cleanWithoutSide: string, side: 'left' | 'right'): string | null {
  if (cleanWithoutSide.includes('metacarpal') || /^palm0*[1-5]$/.test(cleanWithoutSide)) {
    for (const [rawFinger, canonicalFinger] of Object.entries(FINGER_NAMES)) {
      if (cleanWithoutSide.includes(rawFinger)) {
        return `${side}${canonicalFinger}0`;
      }
    }
    return `${side}palm_aux_skip`;
  }

  // 3ds Max Biped numbered fingers (`Bip01 L Finger0`, `Finger01`, `Finger02` .. `Finger42`, `Finger0Nub`)
  const bipedFingerMatch = cleanWithoutSide.match(/^finger([0-4])([1-3]|nub|end|tip)?$/);
  if (bipedFingerMatch) {
    const bipedMap = ['handthumb', 'handindex', 'handmiddle', 'handring', 'handpinky'] as const;
    const canonicalFinger = bipedMap[Number(bipedFingerMatch[1])];
    const sub = bipedFingerMatch[2] ?? '';
    const phalanx =
      sub === '' ? '1' : sub === '1' ? '2' : sub === '2' ? '3' : '4';
    return `${side}${canonicalFinger}${phalanx}`;
  }

  const strippedHandPrefix = cleanWithoutSide
    .replace(/^hand/, '')
    .replace(/^finger/, '')
    .replace(/^f(?=(thumb|pollex|index|pointer|middle|mid|ring|pinky|little|small))/, '');

  for (const [rawFinger, canonicalFinger] of Object.entries(FINGER_NAMES)) {
    if (strippedHandPrefix.startsWith(rawFinger)) {
      const rest = strippedHandPrefix.slice(rawFinger.length);
      const digitMatch = rest.match(/^0*([0-4])/);
      if (digitMatch) {
        return `${side}${canonicalFinger}${digitMatch[1]}`;
      }
      if (rest.includes('end') || rest.includes('tip') || rest.includes('leaf')) {
        return `${side}${canonicalFinger}4`;
      }
      if (rest in PHALANX_WORD_TO_DIGIT) {
        return `${side}${canonicalFinger}${PHALANX_WORD_TO_DIGIT[rest]}`;
      }
      const trailingDigit = rest.match(/0*([1-4])$/);
      if (trailingDigit) {
        return `${side}${canonicalFinger}${trailingDigit[1]}`;
      }
      if (rest === '') {
        return `${side}${canonicalFinger}1`;
      }
    }
  }
  return null;
}

export function normalizeBoneKey(rawName: string): string {
  if (!rawName) return '';

  let s = extractLeafNodeName(rawName);

  // 1. Blender Rigify center spine-to-head chain (`DEF-spine` = Hips, `.001`..`.006` = Spine..Head)
  const rigifySpineMatch = s.match(/^(?:def|org)[-_.\s]*spine(?:\.?00([1-6]))?$/i);
  if (rigifySpineMatch) {
    const idx = rigifySpineMatch[1] ?? '0';
    switch (idx) {
      case '0':
        return 'hips';
      case '1':
        return 'spine';
      case '2':
        return 'spine1';
      case '3':
        return 'spine2';
      case '4':
        return 'neck';
      case '5':
        return 'neck2_aux';
      case '6':
        return 'head';
    }
  }

  // 2. Rigify numbered limb twist split bones (`DEF-upper_arm.L.001` / `DEF-upper_armL001`)
  if (
    /^(?:def|org)[-_.\s]*(upper_?arm|forearm|lower_?arm|thigh|shin|calf)(?:\.[lLrR]\.00[1-9]|[lLrR]00[1-9])$/i.test(
      s,
    )
  ) {
    const isLeft = /(?:\.[lL]\.00|[lL]00)[1-9]$/i.test(s);
    const stem = s
      .replace(/^(?:def|org)[-_.\s]*/i, '')
      .replace(/(?:\.[lLrR]\.00[1-9]|[lLrR]00[1-9])$/i, '')
      .toLowerCase()
      .replace(/[^a-z]/g, '');
    return `${isLeft ? 'left' : 'right'}${SIDED_BONE_ALIASES[stem] ?? stem}_twist`;
  }

  // 3. Strip Maya / glTF joint suffixes (`_jnt`, `_joint`, `_bone`, `_bn`, `_jnt.5`) and Blender `.001` duplicate suffixes
  s = s.replace(/[_.\-\s]+(?:jnt|joint|bone|bn)(?:\.?\d+)?$/i, '');
  s = s.replace(/\.\d{3}$/, '');

  // 4. Strip known rig namespace prefixes (case-insensitive)
  s = s
    .replace(/^mixamorig\d*[:_.\-\s]*/i, '')
    .replace(/^rig[_\-.\s]*ys[_\-.\s]*v\d+[:_.\-\s]*/i, '')
    .replace(/^cc[_\-.\s]*base[_\-.\s]*/i, '')
    .replace(/^rl[_\-.\s]+/i, '')
    .replace(/^j[_\-.\s]*bip[_\-.\s]*/i, '')
    .replace(/^bip0*\d+[:_.\-\s]*/i, '')
    .replace(/^(def|org|mch|ctrl|tgt)[:_.\-\s]+/i, '')
    .replace(/^character\d*[:_.\-\s]+/i, '');

  if (s.includes(':')) {
    const afterColon = s.split(':').pop()?.trim();
    if (afterColon) s = afterColon;
  }

  // Strip VRM center marker `C_`
  s = s.replace(/^[cC][:_.\-\s]+/, '');

  // Character Creator primary neck vertebrae (`CC_Base_NeckTwist01` -> `neck`, `CC_Base_NeckTwist02` -> `neck2_aux`)
  if (/^neck[_.\-\s]*twist0*1$/i.test(s)) {
    return 'neck';
  }
  if (/^neck[_.\-\s]*twist0*2$/i.test(s)) {
    return 'neck2_aux';
  }

  // 5. Early CamelCase or separated Twist / Roll / IK detection (e.g. `LeftArmRoll`, `upperarm_twist_01_l`, `ik_foot_l`)
  const hasCamelRollOrTwist = /[a-z](Roll|Twist)\d*$/.test(s);
  const hasTwistToken =
    hasCamelRollOrTwist || /(?:^|[_.\-\s])(twist|roll)\d*(?:$|[_.\-\s]|[lLrR]$)/i.test(s);
  const hasIkToken = /^(ik|vb)[_.\-\s]|[_.\-\s]ik(?:$|[_.\-\s])/i.test(s);

  // 6. Detect Left / Right side markers reliably before stripping separators
  let side: 'left' | 'right' | null = null;

  if (/^left/i.test(s)) {
    side = 'left';
    s = s.replace(/^left[:_.\-\s]*/i, '');
  } else if (/^right/i.test(s)) {
    side = 'right';
    s = s.replace(/^right[:_.\-\s]*/i, '');
  } else if (/[:_.\-\s]left$/i.test(s)) {
    side = 'left';
    s = s.replace(/[:_.\-\s]left$/i, '');
  } else if (/[:_.\-\s]right$/i.test(s)) {
    side = 'right';
    s = s.replace(/[:_.\-\s]right$/i, '');
  } else if (/^[lL][:_.\-\s]+/.test(s)) {
    side = 'left';
    s = s.replace(/^[lL][:_.\-\s]+/, '');
  } else if (/^[rR][:_.\-\s]+/.test(s)) {
    side = 'right';
    s = s.replace(/^[rR][:_.\-\s]+/, '');
  } else if (/[:_.\-\s][lL]$/.test(s)) {
    side = 'left';
    s = s.replace(/[:_.\-\s][lL]$/, '');
  } else if (/[:_.\-\s][rR]$/.test(s)) {
    side = 'right';
    s = s.replace(/[:_.\-\s][rR]$/, '');
  } else if (/[:_.\-\s][lL][:_.\-\s]/.test(s)) {
    side = 'left';
    s = s.replace(/[:_.\-\s][lL](?=[:_.\-\s])/, '');
  } else if (/[:_.\-\s][rR][:_.\-\s]/.test(s)) {
    side = 'right';
    s = s.replace(/[:_.\-\s][rR](?=[:_.\-\s])/, '');
  } else if (/[a-z0-9]L$/.test(s)) {
    side = 'left';
    s = s.slice(0, -1);
  } else if (/[a-z0-9]R$/.test(s)) {
    side = 'right';
    s = s.slice(0, -1);
  }

  if (!side) {
    if (/left/i.test(s)) {
      side = 'left';
      s = s.replace(/left/i, '');
    } else if (/right/i.test(s)) {
      side = 'right';
      s = s.replace(/right/i, '');
    }
  }

  let clean = s.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!clean) return side ?? '';

  // GLTFLoader-sanitized lowercase `.l` / `.r` (`upper_arm.l` -> `upper_arml`, `index.01.l` -> `index01l`)
  if (
    !side &&
    clean.length > 3 &&
    (clean.endsWith('l') || clean.endsWith('r')) &&
    !(clean in CENTER_BONE_ALIASES)
  ) {
    const candidateSide: 'left' | 'right' = clean.endsWith('l') ? 'left' : 'right';
    const stem = clean.slice(0, -1);
    if (stem in SIDED_BONE_ALIASES || tryResolveFingerToken(stem, candidateSide) !== null) {
      side = candidateSide;
      clean = stem;
    }
  }

  if (hasIkToken) {
    return `${side ?? ''}${clean}_ik`;
  }
  if (hasTwistToken) {
    return `${side ?? ''}${clean}_twist`;
  }

  if (!side) {
    return CENTER_BONE_ALIASES[clean] ?? clean;
  }

  const fingerResolved = tryResolveFingerToken(clean, side);
  if (fingerResolved) {
    return fingerResolved;
  }

  const mappedLimb = SIDED_BONE_ALIASES[clean];
  if (mappedLimb) {
    return `${side}${mappedLimb}`;
  }

  return `${side}${clean}`;
}
