import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type {
  BoneMatchSummary,
  PoseStanceTag,
  ProportionIkSettings,
  RetargetMode,
} from '../types';
import {
  CORE_52_HUMANOID_KEYS,
  CORE_52_HUMANOID_SET,
  extractLeafNodeName,
  isContainerNodeKey,
  isSkippableAuxiliaryBone,
  isTwistOrIkHelperBone,
  normalizeBoneKey,
} from './BoneAliases';
import {
  applyProportionAndIkPass,
  DEFAULT_PROPORTION_IK_SETTINGS,
  measureCharacterProportionProfile,
  type CharacterProportionProfile,
  type ProportionIkJobStepRef,
} from './ProportionIkAdapter';

/**
 * Rig-Agnostic Global 3-Axis Canonical Anatomical Basis Retargeting Engine (Zero Hardcode)
 *
 * Computes all facing alignments (`Q_facingAlign`), 3-DOF orthonormal anatomical bone frames
 * (`A_s^0(b)`, `A_t^0(b)` -> `M_pose(b) = A_s^0(b) * inv(A_t^0(b))`), same-rig lossless detection,
 * and proportional `Hips` scaling dynamically at runtime purely from source & target bind-pose geometry.
 */

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;
const SAME_RIG_TOLERANCE_RAD = (2.0 * Math.PI) / 180; // 2° threshold for Same-Rig lossless fast path
const DEFAULT_CLAVICLE_DAMPENING_WEIGHT = 0.6; // ~60% weight on Shoulder, remaining 40% auto-transferred top-down to UpperArm
const UPPER_ARM_TWIST_KNEE_DEG = 55; // Smooth C¹ soft-knee onset (degrees)
const UPPER_ARM_TWIST_MAX_DEG = 75; // Asymptotic axial twist ceiling (degrees) to prevent LBS candy-wrapper collapse

const SPINE_MANDATORY_FASTPATH_KEYS: readonly string[] = [
  'hips',
  'spine',
  'spine1',
  'spine2',
];

const AXIAL_UPRIGHT_BASIS_KEYS: readonly string[] = [
  'hips',
  'spine',
  'spine1',
  'spine2',
  'spine3_aux',
  'spine4_aux',
  'neck',
  'neck2_aux',
  'head',
  'headtopend',
];

const MAJOR_LIMB_CHECK_KEYS: readonly string[] = [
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
  'rightshoulder',
  'rightarm',
  'rightforearm',
  'righthand',
  'leftupleg',
  'leftleg',
  'leftfoot',
  'rightupleg',
  'rightleg',
  'rightfoot',
];

export interface SkeletonProxy {
  root: THREE.Group;
  nodesByName: Map<string, THREE.Object3D>;
  bonesByKey: Map<string, THREE.Object3D>;
  /** Raw node names that correspond to renderable Mesh / SkinnedMesh objects (to ignore dummy mesh tracks) */
  renderableNodeNames: Set<string>;
  boneCount: number;
  /** Dynamically measured multi-SkinnedMesh Torso/Head protection capsules, limb lengths, and sole clearances */
  proportionProfile: CharacterProportionProfile;
}

export interface RetargetOptions {
  /** Lock horizontal X/Z root translation on Hips while preserving vertical Y bounce/jump */
  inPlace: boolean;
  /** `'smart'` (default): Global 3-Axis Canonical Anatomical Basis; `'direct'`: raw local track copy */
  mode?: RetargetMode;
  /** Dampen Clavicle (`LeftShoulder`/`RightShoulder`) rotation (~60%) and transfer remainder top-down to `UpperArm` (default: `true`) */
  clavicleDampening?: boolean;
  /** Optional custom clavicle weight in `[0, 1]` when `clavicleDampening` is active (default: `0.60`) */
  clavicleDampeningWeight?: number;
  /** Softly limit excessive single-frame `UpperArm` axial twist (`> 75°`) via Swing-Twist decomposition (default: `true`) */
  upperArmTwistLimit?: boolean;
  /** Universal Proportion Adaptation, Dynamic Torso/Head Capsule IK, Foot Ground IK & Joint Strain Limiter */
  proportionIk?: ProportionIkSettings;
}

export interface RetargetOutput {
  clip: THREE.AnimationClip;
  summary: BoneMatchSummary;
}

function splitTrackName(trackName: string): { node: string; property: string } {
  const bracketMatch = trackName.match(/\.bones\[([^\]]+)\]\.([a-zA-Z0-9_]+)$/);
  if (bracketMatch) {
    return { node: bracketMatch[1], property: bracketMatch[2] };
  }
  const dot = trackName.lastIndexOf('.');
  if (dot < 0) return { node: trackName, property: '' };
  return { node: trackName.slice(0, dot), property: trackName.slice(dot + 1) };
}

/**
 * Restores true bind/rest-pose via `skeleton.pose()` + `updateMatrixWorld(true)` before extracting rest frames,
 * verifying that `skeleton.pose()` preserves an upright skeleton (protecting FBX Z-rotated bindMatrix assets).
 */
function resolveCleanBindHierarchy(sourceRoot: THREE.Object3D): THREE.Object3D {
  let hasSkinned = false;
  sourceRoot.traverse((obj) => {
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh && (obj as THREE.SkinnedMesh).skeleton) {
      hasSkinned = true;
    }
  });
  if (!hasSkinned) return sourceRoot;

  try {
    const candidate = SkeletonUtils.clone(sourceRoot);
    candidate.updateMatrixWorld(true);
    candidate.traverse((obj) => {
      const sk = obj as THREE.SkinnedMesh;
      if (sk.isSkinnedMesh && sk.skeleton) {
        sk.skeleton.pose();
      }
    });
    candidate.updateMatrixWorld(true);

    let hipsObj: THREE.Object3D | null = null;
    let headObj: THREE.Object3D | null = null;
    candidate.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || !obj.name) return;
      const k = normalizeBoneKey(obj.name);
      if (k === 'hips' && !hipsObj) hipsObj = obj;
      if ((k === 'head' || k === 'spine2') && !headObj) headObj = obj;
    });

    if (hipsObj && headObj) {
      const pHips = (hipsObj as THREE.Object3D).getWorldPosition(new THREE.Vector3());
      const pHead = (headObj as THREE.Object3D).getWorldPosition(new THREE.Vector3());
      const dy = pHead.y - pHips.y;
      const dz = Math.abs(pHead.z - pHips.z);
      if (dy > 0.04 && dy > dz * 1.15) {
        return candidate;
      }
    }
  } catch {
    // Fallback to sourceRoot as-is
  }
  return sourceRoot;
}

/**
 * Captures a lightweight, mesh-free Object3D hierarchy clone of `sourceRoot` in its clean bind/rest pose.
 */
export function captureSkeletonProxy(sourceRoot: THREE.Object3D): SkeletonProxy {
  const cleanSource = resolveCleanBindHierarchy(sourceRoot);
  const proxyRoot = new THREE.Group();
  const nodesByName = new Map<string, THREE.Object3D>();
  const bonesByKey = new Map<string, THREE.Object3D>();
  const fallbackByKey = new Map<string, THREE.Object3D>();
  const renderableNodeNames = new Set<string>();

  const registerNode = (node: THREE.Object3D, isBone: boolean, isRenderable: boolean): void => {
    if (!node.name) return;
    const leaf = extractLeafNodeName(node.name);

    if (isRenderable) {
      renderableNodeNames.add(node.name);
      if (leaf) renderableNodeNames.add(leaf);
      return;
    }

    if (!nodesByName.has(node.name)) nodesByName.set(node.name, node);
    if (leaf && !nodesByName.has(leaf)) nodesByName.set(leaf, node);

    const key = normalizeBoneKey(node.name);
    if (!key || isContainerNodeKey(key)) return;

    const isTwistOrIk = isTwistOrIkHelperBone(node.name, key);
    if (isTwistOrIk) {
      if (!fallbackByKey.has(key)) fallbackByKey.set(key, node);
      return;
    }

    if (isBone) {
      if (!bonesByKey.has(key)) bonesByKey.set(key, node);
    } else if (!fallbackByKey.has(key)) {
      fallbackByKey.set(key, node);
    }
  };

  const cloneHierarchy = (src: THREE.Object3D, dstParent: THREE.Object3D): void => {
    const copy = new THREE.Object3D();
    copy.name = src.name;
    copy.position.copy(src.position);
    copy.quaternion.copy(src.quaternion);
    copy.scale.copy(src.scale);
    dstParent.add(copy);

    const isBone = Boolean((src as THREE.Bone).isBone);
    const isRenderable = Boolean(
      (src as THREE.Mesh).isMesh ||
        (src as THREE.Light).isLight ||
        (src as THREE.Camera).isCamera,
    );
    registerNode(copy, isBone, isRenderable);

    for (let i = 0; i < src.children.length; i++) {
      cloneHierarchy(src.children[i], copy);
    }
  };

  const rootCarrier = new THREE.Object3D();
  rootCarrier.name = cleanSource.name || '__sourceRoot';
  rootCarrier.position.copy(cleanSource.position);
  rootCarrier.quaternion.copy(cleanSource.quaternion);
  rootCarrier.scale.copy(cleanSource.scale);
  proxyRoot.add(rootCarrier);

  for (let i = 0; i < cleanSource.children.length; i++) {
    cloneHierarchy(cleanSource.children[i], rootCarrier);
  }

  fallbackByKey.forEach((node, key) => {
    if (!bonesByKey.has(key) && !isTwistOrIkHelperBone(node.name, key)) {
      bonesByKey.set(key, node);
    }
  });

  // Dynamic 1-indexed spine fallback: if a rig uses `Spine1, Spine2[, Spine3]` (`spine1, spine2[, spine3_aux]`)
  // WITHOUT a base `Spine` (`spine`), shift them down to canonical `spine, spine1[, spine2]`.
  if (!bonesByKey.has('spine') && bonesByKey.has('spine1')) {
    bonesByKey.set('spine', bonesByKey.get('spine1')!);
    if (bonesByKey.has('spine2')) {
      bonesByKey.set('spine1', bonesByKey.get('spine2')!);
      if (bonesByKey.has('spine3_aux')) {
        bonesByKey.set('spine2', bonesByKey.get('spine3_aux')!);
        bonesByKey.delete('spine3_aux');
      } else {
        bonesByKey.delete('spine2');
      }
    } else {
      bonesByKey.delete('spine1');
    }
  }

  proxyRoot.updateMatrixWorld(true);

  // Measure multi-SkinnedMesh Torso/Head capsules, functional leg/arm lengths & sole clearances
  // directly from `cleanSource` in bind pose (while mapped bone keys come from our normalized proxy table).
  const sourceBonesByKeyForProfile = new Map<string, THREE.Object3D>();
  const cleanNodesByName = new Map<string, THREE.Object3D>();
  cleanSource.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh || !obj.name) return;
    if (!cleanNodesByName.has(obj.name)) cleanNodesByName.set(obj.name, obj);
  });
  bonesByKey.forEach((proxyNode, key) => {
    const origNode = cleanNodesByName.get(proxyNode.name) ?? proxyNode;
    sourceBonesByKeyForProfile.set(key, origNode);
  });
  const proportionProfile = measureCharacterProportionProfile(
    cleanSource,
    sourceBonesByKeyForProfile,
  );

  return {
    root: proxyRoot,
    nodesByName,
    bonesByKey,
    renderableNodeNames,
    boneCount: bonesByKey.size,
    proportionProfile,
  };
}

function cloneProxy(src: SkeletonProxy): SkeletonProxy {
  const root = new THREE.Group();
  const nodesByName = new Map<string, THREE.Object3D>();
  const bonesByKey = new Map<string, THREE.Object3D>();

  const keyOfOrig = new Map<THREE.Object3D, string>();
  src.bonesByKey.forEach((node, key) => keyOfOrig.set(node, key));

  const walk = (orig: THREE.Object3D, parent: THREE.Object3D): void => {
    const copy = new THREE.Object3D();
    copy.name = orig.name;
    copy.position.copy(orig.position);
    copy.quaternion.copy(orig.quaternion);
    copy.scale.copy(orig.scale);
    parent.add(copy);

    if (copy.name && !src.renderableNodeNames.has(copy.name)) {
      if (!nodesByName.has(copy.name)) nodesByName.set(copy.name, copy);
      const leaf = extractLeafNodeName(copy.name);
      if (leaf && !nodesByName.has(leaf)) nodesByName.set(leaf, copy);
    }
    const key = keyOfOrig.get(orig);
    if (key) bonesByKey.set(key, copy);

    for (let i = 0; i < orig.children.length; i++) {
      walk(orig.children[i], copy);
    }
  };

  for (let i = 0; i < src.root.children.length; i++) {
    walk(src.root.children[i], root);
  }
  root.updateMatrixWorld(true);
  return {
    root,
    nodesByName,
    bonesByKey,
    renderableNodeNames: new Set(src.renderableNodeNames),
    boneCount: bonesByKey.size,
    proportionProfile: src.proportionProfile,
  };
}

/** Enforces quaternion hemisphere continuity (`dot(qPrev, qCurr) < 0 -> -qCurr`) across all keyframes. */
export function enforceQuaternionTrackContinuity(
  track: THREE.QuaternionKeyframeTrack,
): THREE.QuaternionKeyframeTrack {
  const vals = track.values;
  const count = track.times.length;
  if (count <= 1 || vals.length < 8) return track;

  let px = vals[0];
  let py = vals[1];
  let pz = vals[2];
  let pw = vals[3];
  const len0 = Math.hypot(px, py, pz, pw);
  if (len0 > 1e-8) {
    px /= len0;
    py /= len0;
    pz /= len0;
    pw /= len0;
    vals[0] = px;
    vals[1] = py;
    vals[2] = pz;
    vals[3] = pw;
  }

  for (let k = 1; k < count; k++) {
    const o = k * 4;
    let cx = vals[o];
    let cy = vals[o + 1];
    let cz = vals[o + 2];
    let cw = vals[o + 3];
    const len = Math.hypot(cx, cy, cz, cw);
    if (len > 1e-8) {
      cx /= len;
      cy /= len;
      cz /= len;
      cw /= len;
    }
    if (px * cx + py * cy + pz * cz + pw * cw < 0) {
      cx = -cx;
      cy = -cy;
      cz = -cz;
      cw = -cw;
    }
    vals[o] = cx;
    vals[o + 1] = cy;
    vals[o + 2] = cz;
    vals[o + 3] = cw;
    px = cx;
    py = cy;
    pz = cz;
    pw = cw;
  }
  return track;
}

function eulerTrackToQuaternionTrack(
  track: THREE.KeyframeTrack,
  nodeName: string,
): THREE.QuaternionKeyframeTrack | null {
  if (track.getValueSize() !== 3) return null;
  const times = track.times;
  const vals = track.values;
  const out = new Float32Array(times.length * 4);
  const euler = new THREE.Euler(0, 0, 0, 'XYZ');
  const quat = new THREE.Quaternion();
  for (let i = 0; i < times.length; i++) {
    const o3 = i * 3;
    const o4 = i * 4;
    euler.set(vals[o3], vals[o3 + 1], vals[o3 + 2], 'XYZ');
    quat.setFromEuler(euler);
    out[o4] = quat.x;
    out[o4 + 1] = quat.y;
    out[o4 + 2] = quat.z;
    out[o4 + 3] = quat.w;
  }
  return enforceQuaternionTrackContinuity(
    new THREE.QuaternionKeyframeTrack(`${nodeName}.quaternion`, Array.from(times), Array.from(out)),
  );
}

// ================= STAGE 1: GLOBAL 3-AXIS CANONICAL ANATOMICAL BASIS ENGINE =================

function getBoneWorldPos(proxy: SkeletonProxy, key: string): THREE.Vector3 | null {
  const node = proxy.bonesByKey.get(key);
  return node ? node.getWorldPosition(new THREE.Vector3()) : null;
}

/**
 * Computes character's rest-pose horizontal forward vector dynamically from hip line
 * (`normalize((pos(LeftUpLeg) - pos(RightUpLeg)) x worldUp)`), with shoulder line fallback.
 */
function computeRigRestForward(proxy: SkeletonProxy): THREE.Vector3 {
  const pLHip = getBoneWorldPos(proxy, 'leftupleg');
  const pRHip = getBoneWorldPos(proxy, 'rightupleg');
  if (pLHip && pRHip) {
    const hipLat = pLHip.sub(pRHip);
    hipLat.y = 0;
    if (hipLat.lengthSq() > 1e-7) {
      hipLat.normalize();
      return new THREE.Vector3().crossVectors(hipLat, WORLD_UP).normalize();
    }
  }

  const pLArm = getBoneWorldPos(proxy, 'leftarm') ?? getBoneWorldPos(proxy, 'leftshoulder');
  const pRArm = getBoneWorldPos(proxy, 'rightarm') ?? getBoneWorldPos(proxy, 'rightshoulder');
  if (pLArm && pRArm) {
    const shLat = pLArm.sub(pRArm);
    shLat.y = 0;
    if (shLat.lengthSq() > 1e-7) {
      shLat.normalize();
      return new THREE.Vector3().crossVectors(shLat, WORLD_UP).normalize();
    }
  }

  return new THREE.Vector3(0, 0, 1);
}

/**
 * Measures average upper-arm downward angle from horizontal lateral T-pose axis (`0°` = T-Pose, `~35-58°` = A-Pose).
 */
function measureArmElevationAngleFromTPose(proxy: SkeletonProxy): {
  angleDeg: number;
  tag: PoseStanceTag;
} {
  const samples: number[] = [];
  const fwd = computeRigRestForward(proxy);
  // Left lateral axis = worldUp x fwd (+X when fwd = +Z); Right lateral axis = -Left
  const leftLat = new THREE.Vector3().crossVectors(WORLD_UP, fwd).normalize();

  const pLA = getBoneWorldPos(proxy, 'leftarm');
  const pLF = getBoneWorldPos(proxy, 'leftforearm');
  if (pLA && pLF && pLF.distanceToSquared(pLA) > 1e-8) {
    const dir = pLF.sub(pLA).normalize();
    samples.push(dir.angleTo(leftLat) * RAD2DEG);
  }

  const pRA = getBoneWorldPos(proxy, 'rightarm');
  const pRF = getBoneWorldPos(proxy, 'rightforearm');
  if (pRA && pRF && pRF.distanceToSquared(pRA) > 1e-8) {
    const dir = pRF.sub(pRA).normalize();
    const rightLat = leftLat.clone().negate();
    samples.push(dir.angleTo(rightLat) * RAD2DEG);
  }

  const avg =
    samples.length > 0 ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
  const tag: PoseStanceTag = avg <= 13 ? 'T-Pose' : avg <= 64 ? 'A-Pose' : 'Relaxed';
  return { angleDeg: avg, tag };
}

/**
 * Compensates raw Z-up skeletons without a wrapper AND aligns `sourceProxy` world-Y facing
 * (`Q_facingAlign`) to match `targetProxy`'s forward direction. Returns `facingDiffDeg` (`0°..180°`).
 */
function alignSourceFacingToTarget(
  sourceProxy: SkeletonProxy,
  targetProxy: SkeletonProxy,
): number {
  sourceProxy.root.updateMatrixWorld(true);
  targetProxy.root.updateMatrixWorld(true);

  // 1. Auto-compensate unrotated Z-up source skeletons (`Head - Hips` along Z instead of Y)
  const srcHips = getBoneWorldPos(sourceProxy, 'hips');
  const srcTop =
    getBoneWorldPos(sourceProxy, 'head') ??
    getBoneWorldPos(sourceProxy, 'neck') ??
    getBoneWorldPos(sourceProxy, 'spine2');
  if (srcHips && srcTop) {
    const vVert = srcTop.sub(srcHips);
    if (Math.abs(vVert.z) > Math.abs(vVert.y) * 1.4 && Math.abs(vVert.z) > 0.04) {
      const rx = vVert.z > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
      sourceProxy.root.quaternion.premultiply(
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rx),
      );
      sourceProxy.root.updateMatrixWorld(true);
    }
  }

  // 2. Compute `Q_facingAlign` around world-Y from hip/shoulder forward vectors
  const fwdSrc = computeRigRestForward(sourceProxy);
  const fwdTgt = computeRigRestForward(targetProxy);
  const yawSrc = Math.atan2(fwdSrc.x, fwdSrc.z);
  const yawTgt = Math.atan2(fwdTgt.x, fwdTgt.z);
  let yawDiff = yawTgt - yawSrc;
  while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
  while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;

  const facingDiffDeg = Math.round(Math.abs(yawDiff * RAD2DEG));

  if (Math.abs(yawDiff) > 1e-4) {
    const qFacingAlign = new THREE.Quaternion().setFromAxisAngle(WORLD_UP, yawDiff);
    sourceProxy.root.quaternion.premultiply(qFacingAlign);
    sourceProxy.root.updateMatrixWorld(true);
  }

  return facingDiffDeg;
}

/**
 * Gram-Schmidt orthonormal basis builder:
 * `e1 = normalize(primary)`, `e2 = normalize(secondary - (secondary·e1)*e1)`, `e3 = e1 x e2`.
 */
function buildGramSchmidtBasis(
  primary: THREE.Vector3,
  secondary: THREE.Vector3,
  fallbackSecondary?: THREE.Vector3,
): { quat: THREE.Quaternion; e1: THREE.Vector3; e2: THREE.Vector3; e3: THREE.Vector3 } | null {
  if (primary.lengthSq() < 1e-10) return null;
  const e1 = primary.clone().normalize();

  let e2 = secondary.clone().addScaledVector(e1, -secondary.dot(e1));
  if (e2.lengthSq() < 1e-4 && fallbackSecondary) {
    e2 = fallbackSecondary.clone().addScaledVector(e1, -fallbackSecondary.dot(e1));
  }
  if (e2.lengthSq() < 1e-6) return null;
  e2.normalize();

  const e3 = new THREE.Vector3().crossVectors(e1, e2).normalize();
  const mat = new THREE.Matrix4().makeBasis(e1, e2, e3);
  const quat = new THREE.Quaternion().setFromRotationMatrix(mat).normalize();
  return { quat, e1, e2, e3 };
}

/**
 * Orthonormal basis builder from a primary bone direction `primary` and a desired plane normal `planeNormal` (`e3`):
 * `e1 = normalize(primary)`, `e2 = normalize(planeNormal x e1)`, `e3 = e1 x e2` (orthogonal projection of `planeNormal`).
 * Guarantees identical chirality (`e3` = medial hinge / inward palm normal) across `UpperArm -> ForeArm -> Hand`.
 */
function buildBasisFromPlaneNormal(
  primary: THREE.Vector3,
  planeNormal: THREE.Vector3,
  fallbackSecondary?: THREE.Vector3,
): { quat: THREE.Quaternion; e1: THREE.Vector3; e2: THREE.Vector3; e3: THREE.Vector3 } | null {
  if (primary.lengthSq() < 1e-10) return null;
  const e1 = primary.clone().normalize();

  let e2 = new THREE.Vector3().crossVectors(planeNormal, e1);
  if (e2.lengthSq() < 1e-4 && fallbackSecondary) {
    e2 = fallbackSecondary.clone().addScaledVector(e1, -fallbackSecondary.dot(e1));
  }
  if (e2.lengthSq() < 1e-6) {
    const emergency = Math.abs(e1.y) < 0.9 ? WORLD_UP : new THREE.Vector3(1, 0, 0);
    e2 = new THREE.Vector3().crossVectors(emergency, e1);
  }
  if (e2.lengthSq() < 1e-8) return null;
  e2.normalize();

  const e3 = new THREE.Vector3().crossVectors(e1, e2).normalize();
  const mat = new THREE.Matrix4().makeBasis(e1, e2, e3);
  const quat = new THREE.Quaternion().setFromRotationMatrix(mat).normalize();
  return { quat, e1, e2, e3 };
}

/**
 * Smooth C¹ Swing-Twist axial twist soft-limiter around `localAimAxis` (unit child bone direction in local bone space):
 * Decomposes `qDelta = inv(qRestLocal) * qTgtLocal` into `qSwing * qTwist` around `localAimAxis`,
 * unwraps the signed twist angle continuously across frames (`prevUnwrappedTwist`) to avoid `±180°` branch flips,
 * softly compresses `|twist| > 55°` asymptotically to `<= 75°` via `tanh`, and leaves `qSwing` (3D limb aim) 100% untouched.
 */
function applyUpperArmSwingTwistSoftLimit(
  qRestLocal: THREE.Quaternion,
  qTgtLocal: THREE.Quaternion,
  localAimAxis: THREE.Vector3,
  frameIndex: number,
  prevUnwrappedTwistRef: { value: number },
  outQuat: THREE.Quaternion,
): THREE.Quaternion {
  // qDelta = inv(qRestLocal) * qTgtLocal
  const qx0 = -qRestLocal.x;
  const qy0 = -qRestLocal.y;
  const qz0 = -qRestLocal.z;
  const qw0 = qRestLocal.w;

  let dx = qw0 * qTgtLocal.x + qx0 * qTgtLocal.w + qy0 * qTgtLocal.z - qz0 * qTgtLocal.y;
  let dy = qw0 * qTgtLocal.y - qx0 * qTgtLocal.z + qy0 * qTgtLocal.w + qz0 * qTgtLocal.x;
  let dz = qw0 * qTgtLocal.z + qx0 * qTgtLocal.y - qy0 * qTgtLocal.x + qz0 * qTgtLocal.w;
  let dw = qw0 * qTgtLocal.w - qx0 * qTgtLocal.x - qy0 * qTgtLocal.y - qz0 * qTgtLocal.z;

  if (dw < 0) {
    dx = -dx;
    dy = -dy;
    dz = -dz;
    dw = -dw;
  }

  // Project vector part of qDelta onto localAimAxis
  const proj = dx * localAimAxis.x + dy * localAimAxis.y + dz * localAimAxis.z;
  const vx = localAimAxis.x * proj;
  const vy = localAimAxis.y * proj;
  const vz = localAimAxis.z * proj;
  const twistLen = Math.hypot(vx, vy, vz, dw);

  if (twistLen < 1e-8) {
    prevUnwrappedTwistRef.value = 0;
    return outQuat.copy(qTgtLocal);
  }

  let tx = vx / twistLen;
  let ty = vy / twistLen;
  let tz = vz / twistLen;
  let tw = dw / twistLen;
  if (tw < 0) {
    tx = -tx;
    ty = -ty;
    tz = -tz;
    tw = -tw;
  }

  const sinHalf = Math.hypot(tx, ty, tz);
  const sign = tx * localAimAxis.x + ty * localAimAxis.y + tz * localAimAxis.z >= 0 ? 1 : -1;
  const rawTwistRad = sign * 2 * Math.atan2(sinHalf, tw);

  let unwrappedRad = rawTwistRad;
  if (frameIndex > 0) {
    while (unwrappedRad - prevUnwrappedTwistRef.value > Math.PI) unwrappedRad -= Math.PI * 2;
    while (unwrappedRad - prevUnwrappedTwistRef.value < -Math.PI) unwrappedRad += Math.PI * 2;
  }
  prevUnwrappedTwistRef.value = unwrappedRad;

  const absDeg = Math.abs(unwrappedRad) * RAD2DEG;
  if (absDeg <= UPPER_ARM_TWIST_KNEE_DEG) {
    return outQuat.copy(qTgtLocal);
  }

  // Smooth C¹ soft-knee saturation: derivative = 1 at 55°, smoothly approaches 75° ceiling
  const spanDeg = UPPER_ARM_TWIST_MAX_DEG - UPPER_ARM_TWIST_KNEE_DEG;
  const clampedDeg =
    UPPER_ARM_TWIST_KNEE_DEG + spanDeg * Math.tanh((absDeg - UPPER_ARM_TWIST_KNEE_DEG) / spanDeg);
  const clampedRad = (unwrappedRad >= 0 ? 1 : -1) * (clampedDeg * DEG2RAD);

  // qSwing = qDelta * inv(qTwist)
  const qDelta = new THREE.Quaternion(dx, dy, dz, dw);
  const qTwistInv = new THREE.Quaternion(-tx, -ty, -tz, tw);
  const qSwing = qDelta.multiply(qTwistInv).normalize();
  const qTwistClamped = new THREE.Quaternion().setFromAxisAngle(localAimAxis, clampedRad);

  // Reconstruct qTgtLocal = qRestLocal * qSwing * qTwistClamped (0.0000° swing deviation!)
  return outQuat
    .copy(qRestLocal)
    .multiply(qSwing)
    .multiply(qTwistClamped)
    .normalize();
}

/**
 * Builds the complete map of dynamic 3-axis orthonormal Canonical Anatomical Basis frames `A^0(b)`
 * for every matched humanoid bone on `proxy`, completely independent of internal bone-roll conventions:
 * - Hips / Spine / Neck / Head: `primary` = up to next vertebra/head (tip -> `+Y`), `secondary` = `charForward`
 * - Shoulder (Clavicle): `primary` = `Shoulder -> UpperArm`, `secondary` = `charForward`
 * - Hand: `primary` = `Hand -> Middle1` (fallback: finger-root centroid), `secondary` = palm width (`Index1 <-> Pinky1` with consistent L/R sign so `e3` is inward palm normal)
 * - UpperArm & ForeArm (Coherent Arm-Chain Plane): derives a unified plane normal (`e3`) from the rest-pose elbow flexion plane (`vUpper x vFore` on Left, `vFore x vUpper` on Right) and `Hand`'s `handPalmNormal` (propagating `handPalmNormal` upward when the rest elbow is straight so `UpperArm -> ForeArm -> Hand` share a continuous twist-free roll plane)
 * - Fingers (1-3 / 4): `primary` = phalanx direction, `secondary` = parent Hand's inward palm normal (inheriting parent phalanx frame on leaf/collinear tips)
 * - UpLeg / Leg: `primary` = downward (`UpLeg -> Leg`, `Leg -> Foot`), `secondary` = `charForward`
 * - Foot / ToeBase: `primary` = `Foot -> ToeBase` (forward), `secondary` = `worldUp` (`+Y`)
 */
function buildCanonicalAnatomicalBases(proxy: SkeletonProxy): Map<string, THREE.Quaternion> {
  proxy.root.updateMatrixWorld(true);
  const bases = new Map<string, THREE.Quaternion>();
  const charForward = computeRigRestForward(proxy);
  const charLeft = new THREE.Vector3().crossVectors(WORLD_UP, charForward).normalize();

  const dirBetween = (fromKey: string, toKey: string): THREE.Vector3 | null => {
    const a = getBoneWorldPos(proxy, fromKey);
    const b = getBoneWorldPos(proxy, toKey);
    if (!a || !b) return null;
    const d = b.sub(a);
    return d.lengthSq() > 1e-9 ? d.normalize() : null;
  };

  // 1. Axial Torso, Pelvis, Neck & Head (`Hips`, `Spine`, `Spine1`, `Spine2`, `Neck`, `Head`):
  //    Build from the shared canonical upright orthogonal frame (`primary = worldUp (+Y)`, `secondary = charForward`)
  //    rather than individual curved `pos(child) - pos(bone)` vectors. This preserves the target character's
  //    natural ribcage/spine rest posture (`M_pose_spine = Q_facingAlign`) and prevents cross-rig pivot differences
  //    from injecting artificial thoracic hyperextension ("Pectus Carinatum" chest thrust) or gooseneck kinks.
  const axialUprightFrame = buildGramSchmidtBasis(WORLD_UP, charForward, charLeft);
  if (axialUprightFrame) {
    for (const key of AXIAL_UPRIGHT_BASIS_KEYS) {
      if (proxy.bonesByKey.has(key)) {
        bases.set(key, axialUprightFrame.quat.clone());
      }
    }
  }

  // 2. Clavicle (`Shoulder`), Coherent Arm Chain (`Hand` -> `ForeArm` -> `UpperArm`), and `Fingers` (Left & Right)
  for (const side of ['left', 'right'] as const) {
    const sideSign = side === 'left' ? 1 : -1;
    const fallbackOutward = charLeft.clone().multiplyScalar(sideSign);
    const negUp = new THREE.Vector3(0, -1, 0);

    // 2a. Clavicle (`Shoulder`) keeps torso-relative forward reference
    const shoulderKey = `${side}shoulder`;
    const armKey = `${side}arm`;
    const foreArmKey = `${side}forearm`;
    const handKey = `${side}hand`;

    if (proxy.bonesByKey.has(shoulderKey)) {
      const shPrimary = dirBetween(shoulderKey, armKey) ?? fallbackOutward;
      const shFrame = buildGramSchmidtBasis(shPrimary, charForward, negUp);
      if (shFrame) bases.set(shoulderKey, shFrame.quat);
    }

    const vUpper = dirBetween(armKey, foreArmKey);
    const vFore = dirBetween(foreArmKey, handKey);

    // 2b. Compute `Hand` FIRST so its inward `handPalmNormal` (`e3`) is available to propagate up the arm chain
    const pHand = getBoneWorldPos(proxy, handKey);
    let handPalmNormal = new THREE.Vector3(0, -1, 0);
    let handFrameQuat: THREE.Quaternion | null = null;
    let hasValidPalm = false;

    if (pHand) {
      let handPrimary = dirBetween(handKey, `${side}handmiddle1`);
      if (!handPrimary) {
        const centroid = new THREE.Vector3();
        let count = 0;
        for (const fg of ['index', 'middle', 'ring', 'pinky'] as const) {
          const pf = getBoneWorldPos(proxy, `${side}hand${fg}1`);
          if (pf) {
            centroid.add(pf);
            count += 1;
          }
        }
        if (count > 0) {
          const vAvg = centroid.multiplyScalar(1 / count).sub(pHand);
          if (vAvg.lengthSq() > 1e-9) handPrimary = vAvg.normalize();
        }
      }
      if (!handPrimary) {
        handPrimary = vFore ?? fallbackOutward;
      }

      const pIdx = getBoneWorldPos(proxy, `${side}handindex1`);
      const pPnk = getBoneWorldPos(proxy, `${side}handpinky1`);
      const pThb = getBoneWorldPos(proxy, `${side}handthumb1`);
      const pMid = getBoneWorldPos(proxy, `${side}handmiddle1`);

      let widthVec: THREE.Vector3;
      if (pIdx && pPnk && pIdx.distanceToSquared(pPnk) > 1e-9) {
        // Consistent L/R sign so `e3 = e1 x e2` ALWAYS points straight INTO THE PALM (`handPalmNormal`)!
        widthVec =
          side === 'left'
            ? pIdx.clone().sub(pPnk).normalize()
            : pPnk.clone().sub(pIdx).normalize();
        hasValidPalm = true;
      } else if (pThb && pMid && pThb.distanceToSquared(pMid) > 1e-9) {
        widthVec =
          side === 'left'
            ? pThb.clone().sub(pMid).normalize()
            : pMid.clone().sub(pThb).normalize();
        hasValidPalm = true;
      } else {
        widthVec = charForward.clone().multiplyScalar(sideSign);
      }

      const handBasis = buildGramSchmidtBasis(handPrimary, widthVec, charForward);
      if (handBasis) {
        handFrameQuat = handBasis.quat;
        handPalmNormal = handBasis.e3.clone(); // Inward palm normal on both Left and Right hands!
        bases.set(handKey, handBasis.quat);
      }
    }

    // 2c. Coherent Arm-Chain Plane for `UpperArm` & `ForeArm`:
    //     - Measure rest-pose elbow flexion normal (`vUpper x vFore` on Left, `vFore x vUpper` on Right),
    //       which matches `handPalmNormal`'s inward/downward hemisphere in anatomical flexion.
    //     - If rest elbow is straight (`<= 15°`, `sinBend <= 0.26`) and `hasValidPalm` is true, propagate
    //       `handPalmNormal` directly upward to `ForeArm` and `UpperArm`.
    //     - If rest elbow is bent (`>= 20°`, `sinBend >= 0.34`), align `UpperArm` to the elbow flexion plane
    //       and blend `ForeArm` smoothly (`50/50`) between elbow flexion plane and `handPalmNormal` so axial
    //       pronation distributes naturally without `45°–90°` roll jumps.
    const elbowCross =
      vUpper && vFore
        ? side === 'left'
          ? new THREE.Vector3().crossVectors(vUpper, vFore)
          : new THREE.Vector3().crossVectors(vFore, vUpper)
        : new THREE.Vector3();
    const sinBend = elbowCross.length();
    const hasValidElbowPlane = sinBend >= 0.15;
    const elbowPlaneNormal =
      sinBend > 1e-4 ? elbowCross.clone().divideScalar(sinBend) : handPalmNormal.clone();

    if (hasValidPalm && hasValidElbowPlane && elbowPlaneNormal.dot(handPalmNormal) < 0) {
      elbowPlaneNormal.negate();
    }

    const computeFallbackHingeNormal = (limbDir: THREE.Vector3): THREE.Vector3 => {
      const c =
        side === 'left'
          ? new THREE.Vector3().crossVectors(limbDir, charForward)
          : new THREE.Vector3().crossVectors(charForward, limbDir);
      return c.lengthSq() > 1e-4 ? c.normalize() : negUp.clone();
    };

    const upperPrimary = vUpper ?? fallbackOutward;
    const forePrimary = vFore ?? upperPrimary;

    let upperPlaneNormal: THREE.Vector3;
    let forePlaneNormal: THREE.Vector3;

    if (hasValidPalm && hasValidElbowPlane) {
      const wElbow = Math.max(0, Math.min(1, (sinBend - 0.26) / 0.08));
      upperPlaneNormal = handPalmNormal.clone().lerp(elbowPlaneNormal, wElbow).normalize();
      forePlaneNormal = handPalmNormal.clone().lerp(elbowPlaneNormal, wElbow * 0.5).normalize();
    } else if (hasValidPalm) {
      upperPlaneNormal = handPalmNormal.clone();
      forePlaneNormal = handPalmNormal.clone();
    } else if (hasValidElbowPlane) {
      upperPlaneNormal = elbowPlaneNormal.clone();
      forePlaneNormal = elbowPlaneNormal.clone();
    } else {
      upperPlaneNormal = computeFallbackHingeNormal(upperPrimary);
      forePlaneNormal = computeFallbackHingeNormal(forePrimary);
    }

    if (proxy.bonesByKey.has(armKey)) {
      const upperBasis = buildBasisFromPlaneNormal(upperPrimary, upperPlaneNormal, charForward);
      if (upperBasis) bases.set(armKey, upperBasis.quat);
    }
    if (proxy.bonesByKey.has(foreArmKey)) {
      const foreBasis = buildBasisFromPlaneNormal(forePrimary, forePlaneNormal, charForward);
      if (foreBasis) bases.set(foreArmKey, foreBasis.quat);
    }

    // Fingers (`Thumb/Index/Middle/Ring/Pinky 1..3` + leaf `4`):
    // `primary` = phalanx direction, `secondary` = parent Hand's `handPalmNormal`
    // (inheriting upper phalanx hinge/frame on leaf tips or >80°-curled distal phalanges)
    for (const fg of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
      let prevQuat: THREE.Quaternion | null = handFrameQuat;
      let prevHingeE3: THREE.Vector3 | null = null;

      for (const digit of [1, 2, 3, 4] as const) {
        const fKey = `${side}hand${fg}${digit}`;
        if (!proxy.bonesByKey.has(fKey)) continue;

        const nextKey = `${side}hand${fg}${digit + 1}`;
        const primary = digit < 4 ? dirBetween(fKey, nextKey) : null;

        if (!primary) {
          // Tip phalanx without child bone -> inherit parent phalanx frame cleanly
          if (prevQuat) {
            bases.set(fKey, prevQuat.clone());
          }
          continue;
        }

        // For Thumb, slightly bias secondary normal across palm toward index/middle plane for natural opposition
        let secNormal = handPalmNormal;
        if (fg === 'thumb' && pHand) {
          const pMid1 = getBoneWorldPos(proxy, `${side}handmiddle1`);
          const pThb1 = getBoneWorldPos(proxy, `${side}handthumb1`);
          if (pMid1 && pThb1 && pMid1.distanceToSquared(pThb1) > 1e-8) {
            secNormal = pMid1
              .sub(pThb1)
              .normalize()
              .addScaledVector(handPalmNormal, 0.7)
              .normalize();
          }
        }

        // If phalanx in a posed rest rig is curled nearly parallel to `secNormal` (`|dot| > 0.88`) and we have
        // the parent phalanx's invariant curl hinge `prevHingeE3`, recover `secondary = prevHingeE3 x primary`!
        let effectiveSecondary = secNormal;
        if (Math.abs(primary.dot(secNormal)) > 0.88 && prevHingeE3) {
          const recovered = new THREE.Vector3().crossVectors(prevHingeE3, primary);
          if (recovered.lengthSq() > 1e-5) {
            effectiveSecondary = recovered.normalize();
          }
        }

        const fBasis = buildGramSchmidtBasis(primary, effectiveSecondary, charForward);
        if (fBasis) {
          bases.set(fKey, fBasis.quat);
          prevQuat = fBasis.quat;
          prevHingeE3 = fBasis.e3;
        } else if (prevQuat) {
          bases.set(fKey, prevQuat.clone());
        }
      }
    }

    // 3. Legs (`UpLeg`, `Leg`: `primary` = downward, `secondary` = `charForward`)
    for (const [legKey, childKey] of [
      [`${side}upleg`, `${side}leg`],
      [`${side}leg`, `${side}foot`],
    ] as const) {
      if (!proxy.bonesByKey.has(legKey)) continue;
      const primary = dirBetween(legKey, childKey) ?? new THREE.Vector3(0, -1, 0);
      const frame = buildGramSchmidtBasis(primary, charForward, charLeft);
      if (frame) bases.set(legKey, frame.quat);
    }

    // 4. Foot & ToeBase (`primary` = `Foot -> ToeBase` forward, `secondary` = `worldUp` `+Y`)
    const footKey = `${side}foot`;
    const toeKey = `${side}toebase`;
    const toeEndKey = `${side}toeend`;
    const footToToe = dirBetween(footKey, toeKey) ?? charForward.clone();

    let footQuat: THREE.Quaternion | null = null;
    if (proxy.bonesByKey.has(footKey)) {
      const fFrame = buildGramSchmidtBasis(footToToe, WORLD_UP, charForward);
      if (fFrame) {
        footQuat = fFrame.quat;
        bases.set(footKey, fFrame.quat);
      }
    }

    if (proxy.bonesByKey.has(toeKey)) {
      const toeDir = dirBetween(toeKey, toeEndKey) ?? footToToe;
      const tFrame = buildGramSchmidtBasis(toeDir, WORLD_UP, charForward);
      if (tFrame) {
        bases.set(toeKey, tFrame.quat);
        if (proxy.bonesByKey.has(toeEndKey)) {
          bases.set(toeEndKey, tFrame.quat.clone());
        }
      } else if (footQuat) {
        bases.set(toeKey, footQuat.clone());
      }
    }
  }

  return bases;
}

/**
 * Checks if Source and Target share virtually identical anatomical limb poses (`angleTo(A_s^0, A_t^0) < 2°`),
 * rest-pose world orientations (`angleTo(R_s^0, R_t^0) < 2°`), AND rest-pose local bone orientations
 * (`angleTo(q_s_local^0, q_t_local^0) < 2°`) across ALL spine bones (`Hips`, `Spine`, `Spine1`, `Spine2`)
 * and major limbs — never triggering merely because bone names or counts match.
 */
function detectSameRigFastPath(
  facingDiffDeg: number,
  basesSrc: Map<string, THREE.Quaternion>,
  basesTgt: Map<string, THREE.Quaternion>,
  restQuatSrc: Map<string, THREE.Quaternion>,
  restQuatTgt: Map<string, THREE.Quaternion>,
  sourceProxy: SkeletonProxy,
  targetProxy: SkeletonProxy,
): boolean {
  if (facingDiffDeg > 2) return false;

  // Mandatory strict check across the entire spine chain (`Hips`, `Spine`, `Spine1`, `Spine2`)
  let checkedSpine = 0;
  for (const spKey of SPINE_MANDATORY_FASTPATH_KEYS) {
    const srcNode = sourceProxy.bonesByKey.get(spKey);
    const tgtNode = targetProxy.bonesByKey.get(spKey);
    if (Boolean(srcNode) !== Boolean(tgtNode)) return false;
    if (!srcNode || !tgtNode) continue;

    const rS = restQuatSrc.get(spKey);
    const rT = restQuatTgt.get(spKey);
    if (!rS || !rT) return false;
    if (rS.angleTo(rT) > SAME_RIG_TOLERANCE_RAD) return false;
    if (srcNode.quaternion.angleTo(tgtNode.quaternion) > SAME_RIG_TOLERANCE_RAD) return false;
    checkedSpine += 1;
  }
  if (checkedSpine < 2) return false;

  let checked = 0;
  let availableSharedMajor = 0;
  for (const key of MAJOR_LIMB_CHECK_KEYS) {
    const srcNode = sourceProxy.bonesByKey.get(key);
    const tgtNode = targetProxy.bonesByKey.get(key);
    if (Boolean(srcNode) !== Boolean(tgtNode)) return false;
    if (!srcNode || !tgtNode) continue;

    const rS = restQuatSrc.get(key);
    const rT = restQuatTgt.get(key);
    if (!rS || !rT) return false;
    availableSharedMajor += 1;

    if (rS.angleTo(rT) > SAME_RIG_TOLERANCE_RAD) return false;
    if (srcNode.quaternion.angleTo(tgtNode.quaternion) > SAME_RIG_TOLERANCE_RAD) return false;

    const aS = basesSrc.get(key);
    const aT = basesTgt.get(key);
    if (aS && aT && aS.angleTo(aT) > SAME_RIG_TOLERANCE_RAD) return false;
    checked += 1;
  }
  return checked >= Math.min(10, availableSharedMajor) && checked >= 6;
}

/**
 * Builds a clean, synchronized sample time grid across `[0, duration]` by merging all source
 * keyframe timestamps with a uniform 60Hz grid (deduplicated within 0.5ms).
 * Guarantees zero parent-child timestamp skew AND zero fast-motion LERP peak loss (e.g. 360° backflips).
 */
function buildConsistentTimeGrid(clip: THREE.AnimationClip): number[] {
  const duration = Math.max(0, clip.duration);
  if (duration <= 1e-5) return [0, 0.0333];

  const candidates: number[] = [0, duration];

  // 1. Include uniform grid samples so asynchronous tracks always have synchronized intermediate samples
  const uniformSteps = Math.min(600, Math.max(2, Math.ceil(duration * 60)));
  for (let s = 1; s < uniformSteps; s++) {
    candidates.push((s / uniformSteps) * duration);
  }

  // 2. Merge exact source keyframe timestamps so fast acrobatics hit exact extrema
  for (let i = 0; i < clip.tracks.length; i++) {
    const ts = clip.tracks[i].times;
    for (let k = 0; k < ts.length; k++) {
      const t = ts[k];
      if (t >= 0 && t <= duration + 1e-4) {
        candidates.push(Math.min(duration, t));
      }
    }
  }

  candidates.sort((a, b) => a - b);
  const grid: number[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const t = candidates[i];
    if (grid.length === 0 || t - grid[grid.length - 1] > 5e-4) {
      grid.push(t);
    }
  }

  if (grid[grid.length - 1] < duration - 1e-5) {
    grid.push(duration);
  } else {
    grid[grid.length - 1] = duration;
  }

  // Cap ultra-long mocap clips (> 900 samples) to clean 60Hz uniform grid
  if (grid.length > 900) {
    const cappedSteps = 900;
    const uniformOnly: number[] = new Array(cappedSteps + 1);
    for (let s = 0; s < cappedSteps; s++) {
      uniformOnly[s] = (s / cappedSteps) * duration;
    }
    uniformOnly[cappedSteps] = duration;
    return uniformOnly;
  }

  return grid;
}

function computeTargetCoreCoverage(
  targetProxy: SkeletonProxy,
  matchedKeys: ReadonlySet<string>,
): {
  matchedCoreTargetBones: number;
  totalCoreTargetBones: number;
  unmatchedTargetCoreBones: string[];
} {
  let totalCore = 0;
  let matchedCore = 0;
  const unmatchedCoreNames: string[] = [];

  for (const coreKey of CORE_52_HUMANOID_KEYS) {
    const targetNode = targetProxy.bonesByKey.get(coreKey);
    if (!targetNode) continue;
    totalCore += 1;
    if (matchedKeys.has(coreKey)) {
      matchedCore += 1;
    } else {
      unmatchedCoreNames.push(targetNode.name);
    }
  }

  return {
    matchedCoreTargetBones: matchedCore,
    totalCoreTargetBones: totalCore,
    unmatchedTargetCoreBones: unmatchedCoreNames,
  };
}

/**
 * Simple / Direct mode (`mode === 'direct'`):
 * Matches bone names via universal dictionary and copies raw local quaternion & Hips position tracks
 * directly onto target bones without rest-pose delta compensation (for 1-click visual comparison).
 */
function retargetDirectSimpleMode(
  sourceClip: THREE.AnimationClip,
  sourceProxyOriginal: SkeletonProxy,
  targetProxyOriginal: SkeletonProxy,
  options: RetargetOptions,
): RetargetOutput {
  const outTracks: THREE.KeyframeTrack[] = [];
  const matchedBoneNamesSet = new Set<string>();
  const matchedSourceKeys = new Set<string>();
  const allAnimSourceKeys = new Set<string>();
  const unmatchedTracksSet = new Set<string>();
  let skippedHelperBones = 0;

  const srcStance = measureArmElevationAngleFromTPose(sourceProxyOriginal);
  const tgtStance = measureArmElevationAngleFromTPose(targetProxyOriginal);
  const armPoseDiffDeg = Math.round(Math.abs(srcStance.angleDeg - tgtStance.angleDeg));
  const facingProbe = cloneProxy(sourceProxyOriginal);
  const facingDiffDeg = alignSourceFacingToTarget(facingProbe, targetProxyOriginal);

  for (let i = 0; i < sourceClip.tracks.length; i++) {
    let track = sourceClip.tracks[i];
    let { node, property } = splitTrackName(track.name);
    const leafNode = extractLeafNodeName(node);
    if (
      sourceProxyOriginal.renderableNodeNames.has(node) ||
      sourceProxyOriginal.renderableNodeNames.has(leafNode)
    ) {
      continue;
    }
    const key = normalizeBoneKey(leafNode);

    if (property === 'rotation') {
      const converted = eulerTrackToQuaternionTrack(track, node);
      if (converted) {
        track = converted;
        property = 'quaternion';
      }
    }

    if (!key || isContainerNodeKey(key)) continue;

    const targetBone = targetProxyOriginal.bonesByKey.get(key);
    if (!targetBone) {
      if (isSkippableAuxiliaryBone(leafNode, key)) {
        skippedHelperBones += 1;
      } else if (property === 'quaternion' || (property === 'position' && key === 'hips')) {
        allAnimSourceKeys.add(key);
        unmatchedTracksSet.add(leafNode || track.name);
      }
      continue;
    }

    if (property === 'position') {
      if (key !== 'hips') continue;
      allAnimSourceKeys.add('hips');

      const vals = track.values;
      const dst = new Float32Array(vals.length);
      const x0 = vals[0] ?? 0;
      const z0 = vals[2] ?? 0;

      for (let k = 0; k < track.times.length; k++) {
        const o = k * 3;
        dst[o] = options.inPlace ? x0 : vals[o];
        dst[o + 1] = vals[o + 1];
        dst[o + 2] = options.inPlace ? z0 : vals[o + 2];
      }

      outTracks.push(
        new THREE.VectorKeyframeTrack(
          `${targetBone.name}.position`,
          Array.from(track.times),
          Array.from(dst),
        ),
      );
      matchedBoneNamesSet.add(targetBone.name);
      matchedSourceKeys.add('hips');
      continue;
    }

    if (property === 'quaternion') {
      allAnimSourceKeys.add(key);
      outTracks.push(
        enforceQuaternionTrackContinuity(
          new THREE.QuaternionKeyframeTrack(
            `${targetBone.name}.quaternion`,
            Array.from(track.times),
            Array.from(track.values),
          ),
        ),
      );
      matchedBoneNamesSet.add(targetBone.name);
      matchedSourceKeys.add(key);
    }
  }

  const coreCov = computeTargetCoreCoverage(targetProxyOriginal, matchedSourceKeys);

  return {
    clip: new THREE.AnimationClip(sourceClip.name || 'Clip', sourceClip.duration, outTracks),
    summary: {
      matchedBones: matchedSourceKeys.size,
      totalAnimBones: Math.max(matchedSourceKeys.size, allAnimSourceKeys.size),
      targetRigBones: targetProxyOriginal.boneCount,
      ...coreCov,
      calibratedLimbs: 0,
      absorbedRootTracks: 0,
      skippedHelperBones,
      facingDiffDeg,
      armPoseDiffDeg,
      sourcePoseTag: srcStance.tag,
      targetPoseTag: tgtStance.tag,
      isSameRigFastPath: false,
      clavicleDampeningActive: false,
      matchedBoneNames: Array.from(matchedBoneNamesSet).sort(),
      unmatchedTracks: Array.from(unmatchedTracksSet).sort(),
      mode: 'retarget',
      retargetMode: 'direct',
    },
  };
}

/**
 * Retargets `sourceClip` from `sourceProxyOriginal` onto `targetProxyOriginal` using the
 * Global 3-Axis Canonical Anatomical Basis Engine (`mode: 'smart'`) or Direct Local Copy (`mode: 'direct'`).
 */
export function retargetAnimationClip(
  sourceClip: THREE.AnimationClip,
  sourceProxyOriginal: SkeletonProxy,
  targetProxyOriginal: SkeletonProxy,
  options: RetargetOptions,
): RetargetOutput {
  const retargetMode: RetargetMode = options.mode ?? 'smart';
  if (retargetMode === 'direct') {
    return retargetDirectSimpleMode(sourceClip, sourceProxyOriginal, targetProxyOriginal, options);
  }

  // 1. Clean Bind-Pose Extraction & Automatic World-Y Facing Alignment (`Q_facingAlign`)
  const sourceEval = cloneProxy(sourceProxyOriginal);
  const targetLive = cloneProxy(targetProxyOriginal);

  const facingDiffDeg = alignSourceFacingToTarget(sourceEval, targetLive);
  sourceEval.root.updateMatrixWorld(true);
  targetLive.root.updateMatrixWorld(true);

  const srcStance = measureArmElevationAngleFromTPose(sourceEval);
  const tgtStance = measureArmElevationAngleFromTPose(targetLive);
  const armPoseDiffDeg = Math.round(Math.abs(srcStance.angleDeg - tgtStance.angleDeg));

  // 2. Capture Rest-Pose World Quaternions (`R_s^0`, `R_t^0`) & Dynamic 3-Axis Anatomical Bases (`A_s^0`, `A_t^0`)
  const restWorldQuatSrc = new Map<string, THREE.Quaternion>();
  const restWorldQuatTgt = new Map<string, THREE.Quaternion>();

  sourceEval.bonesByKey.forEach((node, key) => {
    restWorldQuatSrc.set(key, node.getWorldQuaternion(new THREE.Quaternion()));
  });
  targetLive.bonesByKey.forEach((node, key) => {
    restWorldQuatTgt.set(key, node.getWorldQuaternion(new THREE.Quaternion()));
  });

  const basesSrc = buildCanonicalAnatomicalBases(sourceEval);
  const basesTgt = buildCanonicalAnatomicalBases(targetLive);

  // Same-Rig Fast-Path check (`angleTo < 2°` on world rest quats, local rest quats & limb bases across all spine + limb bones)
  const isSameRigFastPath = detectSameRigFastPath(
    facingDiffDeg,
    basesSrc,
    basesTgt,
    restWorldQuatSrc,
    restWorldQuatTgt,
    sourceEval,
    targetLive,
  );

  /**
   * Precompute constant right-hand bone conjugation offset `R_right(b)`:
   * `R_tgt_desired_world(b, t) = R_src_world(b, t) * [ inv(R_src_rest_world(b)) * M_pose(b) * R_tgt_rest_world(b) ]`
   * where `M_pose(b) = Identity` when `isSameRigFastPath` is true, else `A_s^0(b) * inv(A_t^0(b))`.
   */
  const rightConjugationByKey = new Map<string, THREE.Quaternion>();
  let calibratedLimbs = 0;

  targetLive.bonesByKey.forEach((_tgtNode, key) => {
    const rS0 = restWorldQuatSrc.get(key);
    const rT0 = restWorldQuatTgt.get(key);
    if (!rS0 || !rT0) return;

    const mPose = new THREE.Quaternion();
    if (!isSameRigFastPath) {
      const aS0 = basesSrc.get(key);
      const aT0 = basesTgt.get(key);
      if (aS0 && aT0) {
        mPose.copy(aS0).multiply(aT0.clone().invert()).normalize();
        if (CORE_52_HUMANOID_SET.has(key)) {
          calibratedLimbs += 1;
        }
      }
    }

    const rRight = rS0.clone().invert().multiply(mPose).multiply(rT0).normalize();
    rightConjugationByKey.set(key, rRight);
  });

  // 3. Classify Source Tracks & Prepare `sourceMixer`
  const evalSourceTracks: THREE.KeyframeTrack[] = [];
  const animatedSourceKeys = new Set<string>();
  const allPrimaryAnimKeys = new Set<string>();
  const unmatchedTracksSet = new Set<string>();
  const skippedHelperKeys = new Set<string>();
  let absorbedRootTracks = 0;
  let hasSourceHipsOrRootPosition = false;
  let hasAnySourceHierarchyMatch = false;

  const sourceHipsNode = sourceEval.bonesByKey.get('hips') ?? null;
  const hipsAncestorNames = new Set<string>();
  if (sourceHipsNode) {
    let cur = sourceHipsNode.parent;
    while (cur && cur !== sourceEval.root) {
      if (cur.name) {
        hipsAncestorNames.add(cur.name);
        hipsAncestorNames.add(extractLeafNodeName(cur.name));
      }
      cur = cur.parent;
    }
  }

  for (let i = 0; i < sourceClip.tracks.length; i++) {
    let track = sourceClip.tracks[i];
    let { node, property } = splitTrackName(track.name);
    const leafNode = extractLeafNodeName(node);

    // Ignore dummy tracks attached directly to Mesh / SkinnedMesh renderable nodes (e.g. Cascadeur mesh nodes)
    if (
      sourceEval.renderableNodeNames.has(node) ||
      sourceEval.renderableNodeNames.has(leafNode)
    ) {
      continue;
    }

    const key = normalizeBoneKey(leafNode);

    if (property === 'rotation') {
      const converted = eulerTrackToQuaternionTrack(track, node);
      if (converted) {
        track = converted;
        property = 'quaternion';
      }
    }

    const srcNode =
      sourceEval.nodesByName.get(node) ??
      sourceEval.nodesByName.get(leafNode) ??
      (key ? sourceEval.bonesByKey.get(key) : undefined);

    if (srcNode) {
      hasAnySourceHierarchyMatch = true;
      const isRootOrHipsPos =
        property === 'position' &&
        (key === 'hips' || hipsAncestorNames.has(node) || hipsAncestorNames.has(leafNode));
      if (property === 'quaternion' || isRootOrHipsPos) {
        if (track.name.startsWith(`${srcNode.name}.`)) {
          evalSourceTracks.push(track);
        } else {
          const Cls =
            property === 'quaternion' ? THREE.QuaternionKeyframeTrack : THREE.VectorKeyframeTrack;
          evalSourceTracks.push(
            new Cls(`${srcNode.name}.${property}`, Array.from(track.times), Array.from(track.values)),
          );
        }
      }
    }

    const isRootAncestor =
      hipsAncestorNames.has(node) ||
      hipsAncestorNames.has(leafNode) ||
      (key !== '' && isContainerNodeKey(key));

    if (isRootAncestor) {
      if (property === 'quaternion') absorbedRootTracks += 1;
      if (property === 'position') hasSourceHipsOrRootPosition = true;
      continue;
    }

    if (property === 'position') {
      if (key === 'hips') {
        hasSourceHipsOrRootPosition = true;
        allPrimaryAnimKeys.add('hips');
        if (!targetProxyOriginal.bonesByKey.has('hips')) {
          unmatchedTracksSet.add(`${leafNode}.position`);
        }
      }
      continue;
    }

    if (property !== 'quaternion') continue;
    if (!key) continue;

    if (targetProxyOriginal.bonesByKey.has(key)) {
      allPrimaryAnimKeys.add(key);
      animatedSourceKeys.add(key);
    } else if (isSkippableAuxiliaryBone(leafNode, key)) {
      skippedHelperKeys.add(key);
    } else {
      allPrimaryAnimKeys.add(key);
      unmatchedTracksSet.add(leafNode || track.name);
    }
  }

  if (!hasAnySourceHierarchyMatch) {
    return retargetDirectSimpleMode(sourceClip, sourceProxyOriginal, targetProxyOriginal, options);
  }

  const propSettings = options.proportionIk ?? DEFAULT_PROPORTION_IK_SETTINGS;
  const hasActivePropIk = Boolean(
    propSettings.torsoHeadCollisionIk ||
      propSettings.footGroundIk ||
      (propSettings.jointStrainLimitPct ?? 0) > 0.2,
  );

  // When Source & Target rest poses differ (`!isSameRigFastPath`) OR active Proportion/IK passes
  // need full chain tracks (Shoulder/Arm/ForeArm/Hand/UpLeg/Leg/Foot), drive all shared core humanoid bones!
  if (!isSameRigFastPath || hasActivePropIk) {
    targetLive.bonesByKey.forEach((_tgtNode, key) => {
      if (sourceEval.bonesByKey.has(key) && CORE_52_HUMANOID_SET.has(key)) {
        animatedSourceKeys.add(key);
      }
    });
  }

  // 4. Prepare Strict Top-Down Pre-Order Traversal over `targetLive`
  const sampleTimes =
    isSameRigFastPath && !hasActivePropIk
      ? collectUnionSampleTimesFast(sourceClip)
      : buildConsistentTimeGrid(sourceClip);
  const frameCount = sampleTimes.length;

  const useClavicleDampening =
    !isSameRigFastPath && (options.clavicleDampening ?? true);
  const clavicleWeight = useClavicleDampening
    ? Math.max(0, Math.min(1, options.clavicleDampeningWeight ?? DEFAULT_CLAVICLE_DAMPENING_WEIGHT))
    : 1.0;
  const useUpperArmTwistLimit =
    !isSameRigFastPath && (options.upperArmTwistLimit ?? true);

  interface TopDownBoneJob {
    key: string;
    targetNode: THREE.Object3D;
    sourceNode: THREE.Object3D;
    rRight: THREE.Quaternion;
    isClavicle: boolean;
    upperArmLocalAimAxis: THREE.Vector3 | null;
    prevUnwrappedTwistRef: { value: number };
    values: Float32Array;
    prevQuat: THREE.Quaternion;
  }

  interface TopDownStep {
    node: THREE.Object3D;
    restLocalQuat: THREE.Quaternion;
    job: TopDownBoneJob | null;
  }

  const orderedSteps: TopDownStep[] = [];
  const matchedBoneNamesSet = new Set<string>();
  const matchedSourceKeys = new Set<string>();

  const targetKeyByLiveNode = new Map<THREE.Object3D, string>();
  targetLive.bonesByKey.forEach((node, key) => targetKeyByLiveNode.set(node, key));

  const resolveUpperArmLocalAimAxis = (
    key: string,
    armNode: THREE.Object3D,
  ): THREE.Vector3 | null => {
    if (!useUpperArmTwistLimit || (key !== 'leftarm' && key !== 'rightarm')) {
      return null;
    }
    const foreKey = key === 'leftarm' ? 'leftforearm' : 'rightforearm';
    const foreNode = targetLive.bonesByKey.get(foreKey);
    if (foreNode && foreNode.parent === armNode && foreNode.position.lengthSq() > 1e-10) {
      return foreNode.position.clone().normalize();
    }
    for (let i = 0; i < armNode.children.length; i++) {
      if (armNode.children[i].position.lengthSq() > 1e-10) {
        return armNode.children[i].position.clone().normalize();
      }
    }
    return null;
  };

  const buildTopDownOrder = (node: THREE.Object3D): void => {
    if (node !== targetLive.root) {
      const key = targetKeyByLiveNode.get(node);
      let job: TopDownBoneJob | null = null;
      if (key && animatedSourceKeys.has(key)) {
        const sourceNode = sourceEval.bonesByKey.get(key);
        const rRight = rightConjugationByKey.get(key);
        if (sourceNode && rRight) {
          job = {
            key,
            targetNode: node,
            sourceNode,
            rRight,
            isClavicle:
              useClavicleDampening &&
              clavicleWeight < 0.999 &&
              (key === 'leftshoulder' || key === 'rightshoulder'),
            upperArmLocalAimAxis: resolveUpperArmLocalAimAxis(key, node),
            prevUnwrappedTwistRef: { value: 0 },
            values: new Float32Array(frameCount * 4),
            prevQuat: new THREE.Quaternion(),
          };
          matchedBoneNamesSet.add(node.name);
          matchedSourceKeys.add(key);
        }
      }
      orderedSteps.push({
        node,
        restLocalQuat: node.quaternion.clone(),
        job,
      });
    }
    for (let i = 0; i < node.children.length; i++) {
      buildTopDownOrder(node.children[i]);
    }
  };
  buildTopDownOrder(targetLive.root);

  // 5. Bidirectional Proportion `Hips.position` Scaling:
  //    - Vertical (`Y`) displacement scaled by Hips height ratio (`tgtHipsHeight / srcHipsHeight`)
  //    - Horizontal (`X, Z`) stride displacement scaled by functional leg-length ratio (`L_tgt_leg / L_src_leg`)
  //      so Tall -> Short and Short -> Tall retargeting both preserve natural stride without foot skating!
  const targetHipsLive = targetLive.bonesByKey.get('hips') ?? null;
  const doHipsPosition = Boolean(hasSourceHipsOrRootPosition && sourceHipsNode && targetHipsLive);
  const hipsPosValues = doHipsPosition ? new Float32Array(frameCount * 3) : null;

  const srcHipsRestWorld = sourceHipsNode
    ? sourceHipsNode.getWorldPosition(new THREE.Vector3())
    : new THREE.Vector3();
  const tgtHipsRestWorld = targetHipsLive
    ? targetHipsLive.getWorldPosition(new THREE.Vector3())
    : new THREE.Vector3();

  const evalClip = new THREE.AnimationClip('__eval', sourceClip.duration, evalSourceTracks);
  const sourceMixer = new THREE.AnimationMixer(sourceEval.root);
  const sourceAction = sourceMixer.clipAction(evalClip);
  sourceAction.setLoop(THREE.LoopOnce, 1);
  sourceAction.clampWhenFinished = true;
  sourceAction.play();

  // Probe t=0 for horizontal start anchor and unit-mismatch check
  sourceMixer.setTime(sampleTimes[0]);
  sourceEval.root.updateMatrixWorld(true);
  const srcFrame0HipsWorld = sourceHipsNode
    ? sourceHipsNode.getWorldPosition(new THREE.Vector3())
    : new THREE.Vector3();

  let srcHipsRefY = srcHipsRestWorld.y;
  if (Math.abs(srcHipsRefY) <= 0.02 && Math.abs(srcFrame0HipsWorld.y) > 0.02) {
    srcHipsRefY = srcFrame0HipsWorld.y;
  } else if (Math.abs(srcFrame0HipsWorld.y) > 20 && Math.abs(srcHipsRefY) < 5) {
    srcHipsRefY = srcFrame0HipsWorld.y;
  }

  const tgtHipsRestY = tgtHipsRestWorld.y;
  const hipVerticalScale =
    Math.abs(srcHipsRefY) > 1e-3 && Math.abs(tgtHipsRestY) > 1e-3
      ? Math.abs(tgtHipsRestY / srcHipsRefY)
      : 1.0;

  // Measure live facing-aligned source leg length `dist(UpLeg, Leg) + dist(Leg, Foot)` (handles cm/m unit differences automatically)
  const measureProxyLegLen = (px: SkeletonProxy): number => {
    const lens: number[] = [];
    for (const side of ['left', 'right'] as const) {
      const u = getBoneWorldPos(px, `${side}upleg`);
      const l = getBoneWorldPos(px, `${side}leg`);
      const ft = getBoneWorldPos(px, `${side}foot`);
      if (u && l && ft) {
        const d = u.distanceTo(l) + l.distanceTo(ft);
        if (d > 1e-4) lens.push(d);
      }
    }
    return lens.length > 0 ? lens.reduce((a, b) => a + b, 0) / lens.length : 0;
  };
  const srcLegLen = measureProxyLegLen(sourceEval);
  const tgtLegLen =
    targetLive.proportionProfile.avgLegLength > 1e-4
      ? targetLive.proportionProfile.avgLegLength
      : measureProxyLegLen(targetLive);
  const legStrideScale =
    !isSameRigFastPath &&
    srcLegLen > 1e-3 &&
    tgtLegLen > 1e-3 &&
    hipVerticalScale > 1e-5
      ? hipVerticalScale *
        Math.max(0.35, Math.min(2.8, tgtLegLen / srcLegLen / hipVerticalScale))
      : hipVerticalScale;

  // 6. Strict Top-Down Frame-by-Frame World Propagation
  //    Track `worldQuatByTargetNode` directly (`R_tgt_world(b,t) = R_tgt_parent_world(b,t) * q_tgt_local(b,t)`)
  //    for exact quaternion composition without matrix-decompose drift!
  const worldQuatByTargetNode = new Map<THREE.Object3D, THREE.Quaternion>();
  worldQuatByTargetNode.set(targetLive.root, new THREE.Quaternion());
  for (let s = 0; s < orderedSteps.length; s++) {
    worldQuatByTargetNode.set(orderedSteps[s].node, new THREE.Quaternion());
  }

  // Precompute arc-length spine chain parameterization (`Spine -> Spine1 -> Spine2`) from clean REST pose
  // (using `restWorldQuatSrc` / `restWorldQuatTgt`, BEFORE `sourceMixer.setTime` mutates `sourceEval`!).
  const measureSpineCumulativeArc = (
    px: SkeletonProxy,
    restQuatMap: Map<string, THREE.Quaternion>,
    orderedKeys: readonly string[],
  ): { keys: string[]; nodes: THREE.Object3D[]; restQuats: THREE.Quaternion[]; cumU: number[] } => {
    const keys: string[] = [];
    const nodes: THREE.Object3D[] = [];
    const restQuats: THREE.Quaternion[] = [];
    for (const k of orderedKeys) {
      const n = px.bonesByKey.get(k);
      const rQ = restQuatMap.get(k);
      if (n && rQ) {
        keys.push(k);
        nodes.push(n);
        restQuats.push(rQ.clone());
      }
    }
    if (keys.length === 0) {
      return { keys, nodes, restQuats, cumU: [] };
    }
    const rawLens: number[] = [];
    const neckOrHeadPos = getBoneWorldPos(px, 'neck') ?? getBoneWorldPos(px, 'head');
    for (let i = 0; i < keys.length; i++) {
      const pCur = nodes[i].getWorldPosition(new THREE.Vector3());
      const pNext =
        i + 1 < keys.length
          ? nodes[i + 1].getWorldPosition(new THREE.Vector3())
          : neckOrHeadPos;
      const d = pNext ? pCur.distanceTo(pNext) : 0;
      rawLens.push(d > 1e-4 ? d : 0.1);
    }
    const sumRaw = rawLens.reduce((a, b) => a + b, 0) || 1;
    const minShare = Math.min(0.22, 0.55 / keys.length);
    const clampedWeights = rawLens.map((l) => Math.max(minShare, l / sumRaw));
    const sumWeights = clampedWeights.reduce((a, b) => a + b, 0) || 1;
    const cumU: number[] = [];
    let acc = 0;
    for (let i = 0; i < clampedWeights.length; i++) {
      acc += clampedWeights[i] / sumWeights;
      cumU.push(i === clampedWeights.length - 1 ? 1.0 : acc);
    }
    return { keys, nodes, restQuats, cumU };
  };

  const srcSpineArc = !isSameRigFastPath
    ? measureSpineCumulativeArc(
        sourceEval,
        restWorldQuatSrc,
        ['spine', 'spine1', 'spine2', 'spine3_aux', 'spine4_aux'],
      )
    : null;
  const tgtSpineArc = !isSameRigFastPath
    ? measureSpineCumulativeArc(targetLive, restWorldQuatTgt, ['spine', 'spine1', 'spine2'])
    : null;
  const useSpineArcDistribution = Boolean(
    srcSpineArc &&
      tgtSpineArc &&
      srcSpineArc.keys.length >= 1 &&
      tgtSpineArc.keys.length >= 2,
  );
  const srcHipsRestWorldQuat =
    restWorldQuatSrc.get('hips')?.clone() ?? new THREE.Quaternion();
  const balancedSpineDesiredWorldByKey = new Map<string, THREE.Quaternion>();
  if (useSpineArcDistribution && tgtSpineArc) {
    for (const k of tgtSpineArc.keys) {
      balancedSpineDesiredWorldByKey.set(k, new THREE.Quaternion());
    }
  }

  const vSrcHipsLive = new THREE.Vector3();
  const vTgtHipsDesired = new THREE.Vector3();
  const matParentWorldInv = new THREE.Matrix4();
  const qSrcWorld = new THREE.Quaternion();
  const qTgtDesiredWorld = new THREE.Quaternion();
  const qTgtLocal = new THREE.Quaternion();
  const qClavicleScratch = new THREE.Quaternion();
  const qTwistLimited = new THREE.Quaternion();
  const identityQuat = new THREE.Quaternion();
  const qHipsSrcDelta = new THREE.Quaternion();
  const srcSpineDeltas: THREE.Quaternion[] = srcSpineArc
    ? srcSpineArc.keys.map(() => new THREE.Quaternion())
    : [];
  const tgtArcDeltas: THREE.Quaternion[] = tgtSpineArc
    ? tgtSpineArc.keys.map(() => new THREE.Quaternion())
    : [];
  const qUniformScratch = new THREE.Quaternion();

  for (let f = 0; f < frameCount; f++) {
    sourceMixer.setTime(sampleTimes[f]);
    sourceEval.root.updateMatrixWorld(true);

    // Compute balanced world-space target spine orientations (`Spine -> Spine1 -> Spine2`) for frame `f`
    if (useSpineArcDistribution && srcSpineArc && tgtSpineArc) {
      if (sourceHipsNode) {
        sourceHipsNode.getWorldQuaternion(qHipsSrcDelta);
        qHipsSrcDelta.multiply(srcHipsRestWorldQuat.clone().invert()).normalize();
      } else {
        qHipsSrcDelta.identity();
      }

      const M = srcSpineArc.keys.length;
      const N = tgtSpineArc.keys.length;
      for (let j = 0; j < M; j++) {
        srcSpineArc.nodes[j].getWorldQuaternion(srcSpineDeltas[j]);
        srcSpineDeltas[j]
          .multiply(srcSpineArc.restQuats[j].clone().invert())
          .normalize();
        const prevD = j === 0 ? qHipsSrcDelta : srcSpineDeltas[j - 1];
        if (prevD.dot(srcSpineDeltas[j]) < 0) {
          srcSpineDeltas[j].set(
            -srcSpineDeltas[j].x,
            -srcSpineDeltas[j].y,
            -srcSpineDeltas[j].z,
            -srcSpineDeltas[j].w,
          );
        }
      }

      // 1. Piecewise arc-length resampling from source spine cumulative fractions onto target spine fractions
      for (let i = 0; i < N; i++) {
        const uT = tgtSpineArc.cumU[i];
        if (i === N - 1) {
          tgtArcDeltas[i].copy(srcSpineDeltas[M - 1]);
          continue;
        }
        let segIdx = 0;
        while (segIdx < M - 1 && srcSpineArc.cumU[segIdx] < uT) {
          segIdx += 1;
        }
        const uLo = segIdx === 0 ? 0 : srcSpineArc.cumU[segIdx - 1];
        const uHi = srcSpineArc.cumU[segIdx];
        const qLo = segIdx === 0 ? qHipsSrcDelta : srcSpineDeltas[segIdx - 1];
        const qHi = srcSpineDeltas[segIdx];
        const alpha = uHi - uLo > 1e-6 ? Math.max(0, Math.min(1, (uT - uLo) / (uHi - uLo))) : 1;
        tgtArcDeltas[i].copy(qLo).slerp(qHi, alpha).normalize();
      }

      // 2. Soft concentration balancing when a single spine joint takes an outlier sharp kink (> 22° and > 1.45x mean)
      let maxStepDeg = 0;
      let sumStepDeg = 0;
      for (let i = 0; i < N; i++) {
        const qPrev = i === 0 ? qHipsSrcDelta : tgtArcDeltas[i - 1];
        const stepDeg = qPrev.angleTo(tgtArcDeltas[i]) * RAD2DEG;
        if (stepDeg > maxStepDeg) maxStepDeg = stepDeg;
        sumStepDeg += stepDeg;
      }
      const meanStepDeg = sumStepDeg / N;
      const concRatio = maxStepDeg / Math.max(10, meanStepDeg);

      if (maxStepDeg > 22 && concRatio > 1.45) {
        const beta =
          0.42 *
          Math.tanh((maxStepDeg - 22) / 18) *
          Math.tanh((concRatio - 1.45) / 0.65);
        const qTop = srcSpineDeltas[M - 1];
        for (let i = 0; i < N - 1; i++) {
          qUniformScratch.copy(qHipsSrcDelta).slerp(qTop, tgtSpineArc.cumU[i]).normalize();
          if (tgtArcDeltas[i].dot(qUniformScratch) < 0) {
            qUniformScratch.set(
              -qUniformScratch.x,
              -qUniformScratch.y,
              -qUniformScratch.z,
              -qUniformScratch.w,
            );
          }
          tgtArcDeltas[i].slerp(qUniformScratch, beta).normalize();
        }
      }

      for (let i = 0; i < N; i++) {
        const outQ = balancedSpineDesiredWorldByKey.get(tgtSpineArc.keys[i])!;
        outQ.multiplyQuaternions(tgtArcDeltas[i], tgtSpineArc.restQuats[i]).normalize();
      }
    }

    if (doHipsPosition && sourceHipsNode && targetHipsLive && hipsPosValues) {
      // Note: `sourceEval.root` already incorporates `Q_facingAlign`, so `vSrcHipsLive` is in facing-aligned world space!
      sourceHipsNode.getWorldPosition(vSrcHipsLive);
      const dy = (vSrcHipsLive.y - srcHipsRefY) * hipVerticalScale;
      const dx = isSameRigFastPath
        ? ((options.inPlace ? srcFrame0HipsWorld.x : vSrcHipsLive.x) - srcHipsRestWorld.x) *
          hipVerticalScale
        : options.inPlace
          ? 0
          : (vSrcHipsLive.x - srcFrame0HipsWorld.x) * legStrideScale;
      const dz = isSameRigFastPath
        ? ((options.inPlace ? srcFrame0HipsWorld.z : vSrcHipsLive.z) - srcHipsRestWorld.z) *
          hipVerticalScale
        : options.inPlace
          ? 0
          : (vSrcHipsLive.z - srcFrame0HipsWorld.z) * legStrideScale;

      vTgtHipsDesired.set(
        tgtHipsRestWorld.x + dx,
        tgtHipsRestWorld.y + dy,
        tgtHipsRestWorld.z + dz,
      );

      const parentMat = targetHipsLive.parent
        ? targetHipsLive.parent.matrixWorld
        : targetLive.root.matrixWorld;
      matParentWorldInv.copy(parentMat).invert();
      vTgtHipsDesired.applyMatrix4(matParentWorldInv);

      const o3 = f * 3;
      hipsPosValues[o3] = vTgtHipsDesired.x;
      hipsPosValues[o3 + 1] = vTgtHipsDesired.y;
      hipsPosValues[o3 + 2] = vTgtHipsDesired.z;
    }

    for (let s = 0; s < orderedSteps.length; s++) {
      const step = orderedSteps[s];
      const node = step.node;
      const parentWorldQuat =
        (node.parent ? worldQuatByTargetNode.get(node.parent) : undefined) ?? identityQuat;
      const outNodeWorldQuat = worldQuatByTargetNode.get(node)!;

      if (step.job) {
        const job = step.job;
        const balancedSpineWorld = balancedSpineDesiredWorldByKey.get(job.key);
        if (balancedSpineWorld) {
          qTgtDesiredWorld.copy(balancedSpineWorld);
        } else {
          job.sourceNode.getWorldQuaternion(qSrcWorld);
          // 1. R_tgt_desired_world(b, t) = R_src_world(b, t) * inv(R_src_rest_world(b)) * M_pose(b) * R_tgt_rest_world(b)
          qTgtDesiredWorld.multiplyQuaternions(qSrcWorld, job.rRight);
        }

        // 2. q_tgt_local(b, t) = inv(R_tgt_parent_world(b, t)) * R_tgt_desired_world(b, t)
        qTgtLocal.copy(parentWorldQuat).invert().multiply(qTgtDesiredWorld).normalize();

        // 2a. Clavicle Dampening (~60%): apply balanced fraction to Shoulder; top-down solver automatically transfers remainder to UpperArm
        if (job.isClavicle) {
          if (step.restLocalQuat.dot(qTgtLocal) < 0) {
            qTgtLocal.set(-qTgtLocal.x, -qTgtLocal.y, -qTgtLocal.z, -qTgtLocal.w);
          }
          qClavicleScratch.copy(step.restLocalQuat).slerp(qTgtLocal, clavicleWeight).normalize();
          qTgtLocal.copy(qClavicleScratch);
        } else if (job.upperArmLocalAimAxis) {
          // 2b. UpperArm Swing-Twist Soft Limiter (> 75°): smoothly cap excessive axial twist while keeping 3D swing aim untouched
          applyUpperArmSwingTwistSoftLimit(
            step.restLocalQuat,
            qTgtLocal,
            job.upperArmLocalAimAxis,
            f,
            job.prevUnwrappedTwistRef,
            qTwistLimited,
          );
          qTgtLocal.copy(qTwistLimited);
        }

        // Hemisphere sign continuity (`dot(qPrev, qCurr) < 0 -> -qCurr`)
        if (f > 0 && job.prevQuat.dot(qTgtLocal) < 0) {
          qTgtLocal.set(-qTgtLocal.x, -qTgtLocal.y, -qTgtLocal.z, -qTgtLocal.w);
        }
        job.prevQuat.copy(qTgtLocal);

        const o4 = f * 4;
        job.values[o4] = qTgtLocal.x;
        job.values[o4 + 1] = qTgtLocal.y;
        job.values[o4 + 2] = qTgtLocal.z;
        job.values[o4 + 3] = qTgtLocal.w;

        // 3. R_tgt_world(b, t) = R_tgt_parent_world(b, t) * q_tgt_local(b, t)
        outNodeWorldQuat.multiplyQuaternions(parentWorldQuat, qTgtLocal).normalize();
      } else {
        // Unmatched intermediate target bone `u`:
        // R_tgt_world(u, t) = R_tgt_parent_world(u, t) * q_tgt_rest_local(u)
        outNodeWorldQuat.multiplyQuaternions(parentWorldQuat, step.restLocalQuat).normalize();
      }
    }
  }

  sourceAction.stop();
  sourceMixer.uncacheRoot(sourceEval.root);

  // 6b. Universal Proportion Adaptation, Dynamic Torso/Head Capsule IK, Foot Ground IK & Joint Strain Limiter
  if (hasActivePropIk) {
    const stepsByKey = new Map<string, ProportionIkJobStepRef>();
    for (let s = 0; s < orderedSteps.length; s++) {
      const st = orderedSteps[s];
      if (st.job) {
        // Resolve UpperArm local aim axis even if `upperArmTwistLimit` was custom
        let aimAxis = st.job.upperArmLocalAimAxis;
        if (!aimAxis && (st.job.key === 'leftarm' || st.job.key === 'rightarm')) {
          const foreK = st.job.key === 'leftarm' ? 'leftforearm' : 'rightforearm';
          const foreN = targetLive.bonesByKey.get(foreK);
          if (foreN && foreN.parent === st.node && foreN.position.lengthSq() > 1e-10) {
            aimAxis = foreN.position.clone().normalize();
          }
        }
        stepsByKey.set(st.job.key, {
          key: st.job.key,
          node: st.node,
          restLocalQuat: st.restLocalQuat,
          values: st.job.values,
          upperArmLocalAimAxis: aimAxis,
        });
      }
    }

    applyProportionAndIkPass({
      targetRoot: targetLive.root,
      bonesByKey: targetLive.bonesByKey,
      profile: targetLive.proportionProfile,
      settings: propSettings,
      frameCount,
      hipsPosValues,
      stepsByKey,
    });
  }

  // 7. Build Output AnimationClip & Diagnostics Summary
  const outTracks: THREE.KeyframeTrack[] = [];
  if (doHipsPosition && targetHipsLive && hipsPosValues) {
    outTracks.push(
      new THREE.VectorKeyframeTrack(
        `${targetHipsLive.name}.position`,
        sampleTimes,
        Array.from(hipsPosValues),
      ),
    );
    matchedBoneNamesSet.add(targetHipsLive.name);
    matchedSourceKeys.add('hips');
  }

  for (let s = 0; s < orderedSteps.length; s++) {
    const job = orderedSteps[s].job;
    if (!job) continue;
    outTracks.push(
      enforceQuaternionTrackContinuity(
        new THREE.QuaternionKeyframeTrack(
          `${job.targetNode.name}.quaternion`,
          sampleTimes,
          Array.from(job.values),
        ),
      ),
    );
  }

  // On Same-Rig Fast Path, preserve any extra non-renderable, non-container bone quaternion tracks
  // (e.g. twist/accessory/facial bones adjusted in Live Bone Fixer) that weren't in `bonesByKey`.
  if (isSameRigFastPath) {
    for (let i = 0; i < sourceClip.tracks.length; i++) {
      let tr = sourceClip.tracks[i];
      let { node, property } = splitTrackName(tr.name);
      const leaf = extractLeafNodeName(node);
      if (
        sourceEval.renderableNodeNames.has(node) ||
        sourceEval.renderableNodeNames.has(leaf) ||
        hipsAncestorNames.has(node) ||
        hipsAncestorNames.has(leaf)
      ) {
        continue;
      }
      if (property === 'rotation') {
        const conv = eulerTrackToQuaternionTrack(tr, leaf || node);
        if (conv) {
          tr = conv;
          property = 'quaternion';
        }
      }
      if (property !== 'quaternion') continue;
      const k = normalizeBoneKey(leaf);
      if (k && isContainerNodeKey(k)) continue;
      const tgtExtra =
        targetProxyOriginal.nodesByName.get(node) ??
        targetProxyOriginal.nodesByName.get(leaf);
      if (!tgtExtra || matchedBoneNamesSet.has(tgtExtra.name)) continue;

      outTracks.push(
        enforceQuaternionTrackContinuity(
          new THREE.QuaternionKeyframeTrack(
            `${tgtExtra.name}.quaternion`,
            Array.from(tr.times),
            Array.from(tr.values),
          ),
        ),
      );
      matchedBoneNamesSet.add(tgtExtra.name);
      if (k) matchedSourceKeys.add(k);
    }
  }

  // Strict Hips-only translation & rotation isolation in retarget mode:
  // Never copy non-Hips `.position` or `.scale` tracks (especially on Spine/Spine1/Spine2/Shoulder) from source.
  const coreCov = computeTargetCoreCoverage(targetProxyOriginal, matchedSourceKeys);

  return {
    clip: new THREE.AnimationClip(sourceClip.name || 'Clip', sourceClip.duration, outTracks),
    summary: {
      matchedBones: matchedSourceKeys.size,
      totalAnimBones: Math.max(matchedSourceKeys.size, allPrimaryAnimKeys.size),
      targetRigBones: targetProxyOriginal.boneCount,
      ...coreCov,
      calibratedLimbs,
      absorbedRootTracks,
      skippedHelperBones: skippedHelperKeys.size,
      facingDiffDeg,
      armPoseDiffDeg,
      sourcePoseTag: srcStance.tag,
      targetPoseTag: tgtStance.tag,
      isSameRigFastPath,
      clavicleDampeningActive: useClavicleDampening,
      matchedBoneNames: Array.from(matchedBoneNamesSet).sort(),
      unmatchedTracks: Array.from(unmatchedTracksSet).sort(),
      mode: 'retarget',
      retargetMode: 'smart',
    },
  };
}

/** Preserves original exact track timestamps on Same-Rig lossless fast path. */
function collectUnionSampleTimesFast(clip: THREE.AnimationClip): number[] {
  const duration = Math.max(0, clip.duration);
  const raw: number[] = [0];
  if (duration > 1e-5) raw.push(duration);

  for (let i = 0; i < clip.tracks.length; i++) {
    const times = clip.tracks[i].times;
    for (let k = 0; k < times.length; k++) {
      const t = times[k];
      if (t >= 0 && t <= duration + 1e-4) raw.push(Math.min(duration, t));
    }
  }
  raw.sort((a, b) => a - b);
  const unique: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    if (unique.length === 0 || t - unique[unique.length - 1] > 1e-4) unique.push(t);
  }
  if (unique.length > 900 && duration > 0) {
    return buildConsistentTimeGrid(clip);
  }
  if (unique.length === 1) unique.push(Math.max(0.0333, duration));
  return unique;
}

/**
 * Prepares a clip for playback directly on its own native source skeleton
 * ("Show Native Rig" mode), still honoring In-Place toggle.
 */
export function prepareNativeSkeletonClip(
  sourceClip: THREE.AnimationClip,
  sourceProxy: SkeletonProxy,
  options: RetargetOptions,
): RetargetOutput {
  const propSettings = options.proportionIk ?? DEFAULT_PROPORTION_IK_SETTINGS;
  const hasActivePropIk = Boolean(
    propSettings.torsoHeadCollisionIk ||
      propSettings.footGroundIk ||
      (propSettings.jointStrainLimitPct ?? 0) > 0.2,
  );
  if (hasActivePropIk) {
    const adapted = retargetAnimationClip(sourceClip, sourceProxy, sourceProxy, {
      ...options,
      mode: 'smart',
      clavicleDampening: false,
      upperArmTwistLimit: false,
      proportionIk: propSettings,
    });
    return {
      clip: adapted.clip,
      summary: {
        ...adapted.summary,
        mode: 'native',
      },
    };
  }

  const animBoneKeys = new Set<string>();
  const tracks: THREE.KeyframeTrack[] = [];

  sourceProxy.root.updateMatrixWorld(true);
  const srcHips = sourceProxy.bonesByKey.get('hips');

  for (let i = 0; i < sourceClip.tracks.length; i++) {
    let track = sourceClip.tracks[i];
    let { node, property } = splitTrackName(track.name);
    const leaf = extractLeafNodeName(node);
    const key = normalizeBoneKey(leaf);
    if (sourceProxy.renderableNodeNames.has(node) || sourceProxy.renderableNodeNames.has(leaf)) {
      continue;
    }

    const matchedNode =
      sourceProxy.nodesByName.get(node) ??
      sourceProxy.nodesByName.get(leaf) ??
      (key ? sourceProxy.bonesByKey.get(key) : undefined);
    const targetTrackNode = matchedNode ? matchedNode.name : node;

    if (property === 'rotation') {
      const converted = eulerTrackToQuaternionTrack(track, targetTrackNode);
      if (converted) {
        track = converted;
        property = 'quaternion';
      }
    }

    if (key && !isContainerNodeKey(key)) {
      animBoneKeys.add(key);
    }

    if (options.inPlace && property === 'position' && key === 'hips' && track.times.length > 0) {
      const vals = track.values;
      const dst = new Float32Array(vals.length);

      const parentMat =
        srcHips && srcHips.parent ? srcHips.parent.matrixWorld : sourceProxy.root.matrixWorld;
      const parentInv = parentMat.clone().invert();
      const frame0W = new THREE.Vector3(vals[0], vals[1], vals[2]).applyMatrix4(parentMat);
      const vWork = new THREE.Vector3();

      for (let k = 0; k < track.times.length; k++) {
        const o = k * 3;
        vWork.set(vals[o], vals[o + 1], vals[o + 2]).applyMatrix4(parentMat);
        vWork.set(frame0W.x, vWork.y, frame0W.z).applyMatrix4(parentInv);
        dst[o] = vWork.x;
        dst[o + 1] = vWork.y;
        dst[o + 2] = vWork.z;
      }

      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${targetTrackNode}.position`,
          Array.from(track.times),
          Array.from(dst),
        ),
      );
      continue;
    }

    if (property === 'quaternion') {
      tracks.push(
        enforceQuaternionTrackContinuity(
          new THREE.QuaternionKeyframeTrack(
            `${targetTrackNode}.quaternion`,
            Array.from(track.times),
            Array.from(track.values),
          ),
        ),
      );
      continue;
    }

    if (property === 'position' && key === 'hips') {
      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${targetTrackNode}.position`,
          Array.from(track.times),
          Array.from(track.values),
        ),
      );
      continue;
    }

    tracks.push(track);
  }

  const coreCov = computeTargetCoreCoverage(sourceProxy, animBoneKeys);
  const stance = measureArmElevationAngleFromTPose(sourceProxy);

  return {
    clip: new THREE.AnimationClip(sourceClip.name || 'Clip', sourceClip.duration, tracks),
    summary: {
      matchedBones: animBoneKeys.size,
      totalAnimBones: animBoneKeys.size,
      targetRigBones: sourceProxy.boneCount,
      ...coreCov,
      calibratedLimbs: 0,
      absorbedRootTracks: 0,
      skippedHelperBones: 0,
      facingDiffDeg: 0,
      armPoseDiffDeg: 0,
      sourcePoseTag: stance.tag,
      targetPoseTag: stance.tag,
      isSameRigFastPath: true,
      matchedBoneNames: Array.from(animBoneKeys),
      unmatchedTracks: [],
      mode: 'native',
    },
  };
}
