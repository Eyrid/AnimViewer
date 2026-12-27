import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type {
  BoneEulerOffset,
  BoneKeyframeEntry,
  FixerLayerMode,
  GlbExportMode,
  GlbExportStats,
  GlbOptimizeOptions,
  GlbTextureMaxSize,
  HipsRootOffset,
  KeyframeInterpolationMode,
  ProportionIkSettings,
} from '../types';
import { extractLeafNodeName, isContainerNodeKey, normalizeBoneKey } from '../retarget/BoneAliases';
import { enforceQuaternionTrackContinuity } from '../retarget/SmartRetargeter';
import { i18n } from '../i18n/translations';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EPS = 1e-4;
const QUAT_IDENTITY_EPS = 1e-6;

function roundHalfDeg(deg: number): number {
  const r = Math.round(deg * 2) / 2;
  return Object.is(r, -0) ? 0 : r;
}

export interface FingerAnatomicalAxes {
  /** World-space hinge axis in +Z-aligned bind pose where +angle curls finger INTO palm */
  curlAxisW: THREE.Vector3;
  /** World-space axis along phalanx bone (for longitudinal twist) */
  twistAxisW: THREE.Vector3;
  /** World-space lateral spread axis (mirrored sign on Right hand) */
  spreadAxisW: THREE.Vector3;
  isRightHand: boolean;
}

export interface BoundRigBone {
  key: string;
  rawName: string;
  label: string;
  node: THREE.Object3D;
  bindLocalQuat: THREE.Quaternion;
  bindLocalPos: THREE.Vector3;
  bindLocalScale: THREE.Vector3;
  /** Bone world quaternion inside +Z-aligned, +Y-up unscaled modelRoot bind pose */
  bindWorldQuat: THREE.Quaternion;
  bindWorldQuatInv: THREE.Quaternion;
  /** Present for finger phalanges (`lefthandindex1..3`, `righthandthumb1..3`, etc.) */
  fingerAxes: FingerAnatomicalAxes | null;
}

export interface BoundHipsInfo {
  bone: BoundRigBone;
  parentModelQuat: THREE.Quaternion;
  parentModelQuatInv: THREE.Quaternion;
  parentModelMat: THREE.Matrix4;
  parentModelMatInv: THREE.Matrix4;
  bindModelPos: THREE.Vector3;
}

export interface RigFixerBinding {
  modelRoot: THREE.Object3D;
  normScale: number;
  bonesList: BoundRigBone[];
  bonesByKey: Map<string, BoundRigBone>;
  bonesByRawName: Map<string, BoundRigBone>;
  hips: BoundHipsInfo | null;
}

interface CompiledKeyframe {
  frame: number;
  rx: number;
  ry: number;
  rz: number;
  localQuat: THREE.Quaternion;
}

interface CompiledBoneKeyframeTrack {
  bone: BoundRigBone;
  keys: CompiledKeyframe[];
}

const FINGER_KEY_RE = /^(left|right)hand(thumb|index|middle|ring|pinky)([1-4])$/;

/** Anatomical curl profile (degrees at +100% fist clench) for [phalanx1, phalanx2, phalanx3]. */
export const FINGER_GRIP_PROFILE: Readonly<
  Record<'thumb' | 'index' | 'middle' | 'ring' | 'pinky', readonly [number, number, number]>
> = {
  thumb: [34, 46, 48],
  index: [66, 82, 58],
  middle: [70, 86, 62],
  ring: [73, 86, 64],
  pinky: [76, 86, 65],
};

export function getHandFingerBoneKeys(side: 'left' | 'right'): string[] {
  const keys: string[] = [];
  for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
    for (const phalanx of [1, 2, 3] as const) {
      keys.push(`${side}hand${finger}${phalanx}`);
    }
  }
  return keys;
}

export function isNonZeroEuler(o: BoneEulerOffset | undefined): boolean {
  if (!o) return false;
  return (
    Math.abs(o.pitchDeg) > EPS ||
    Math.abs(o.yawDeg) > EPS ||
    Math.abs(o.rollDeg) > EPS
  );
}

export function isNonZeroKeyframeEntry(k: { rx: number; ry: number; rz: number }): boolean {
  return Math.abs(k.rx) > EPS || Math.abs(k.ry) > EPS || Math.abs(k.rz) > EPS;
}

export function isNonZeroHipsRoot(h: HipsRootOffset): boolean {
  return Math.abs(h.offsetYMeters) > EPS || Math.abs(h.yawDeg) > EPS;
}

function isNearIdentityQuat(q: THREE.Quaternion): boolean {
  return (
    Math.abs(q.x) < QUAT_IDENTITY_EPS &&
    Math.abs(q.y) < QUAT_IDENTITY_EPS &&
    Math.abs(q.z) < QUAT_IDENTITY_EPS
  );
}

/** Returns the symmetric Left <-> Right canonical bone key if `key` is a sided bone. */
export function getMirroredBoneKey(key: string): string | null {
  if (key.startsWith('left')) {
    return `right${key.slice(4)}`;
  }
  if (key.startsWith('right')) {
    return `left${key.slice(5)}`;
  }
  return null;
}

/**
 * Mirrors canonical anatomical angles across the character's sagittal YZ plane (`X -> -X`):
 * - `pitchDeg` (forward swing / finger palm curl): same sign
 * - `yawDeg` (horizontal sweep / longitudinal twist): opposite sign
 * - `rollDeg` (lateral abduction / finger spread): opposite sign
 */
export function mirrorEulerOffset(src: BoneEulerOffset): BoneEulerOffset {
  return {
    pitchDeg: src.pitchDeg,
    yawDeg: -src.yawDeg || 0,
    rollDeg: -src.rollDeg || 0,
  };
}

/**
 * Computes anatomical palm-curl axes for all 5 fingers of Left & Right hands directly from
 * bind-pose joint geometry, so `+pitchDeg` curls fingers cleanly into a fist on both A-pose and T-pose rigs.
 */
function buildHandFingerAxes(
  bonesByKey: Map<string, BoundRigBone>,
  qAlignPlusZ: THREE.Quaternion,
): void {
  const getAlignedWorldPos = (bone: BoundRigBone): THREE.Vector3 =>
    bone.node.getWorldPosition(new THREE.Vector3()).applyQuaternion(qAlignPlusZ);

  for (const side of ['left', 'right'] as const) {
    const isRight = side === 'right';
    const idx1 = bonesByKey.get(`${side}handindex1`);
    const pnk1 = bonesByKey.get(`${side}handpinky1`);
    const mid1 = bonesByKey.get(`${side}handmiddle1`);
    const mid2 = bonesByKey.get(`${side}handmiddle2`);

    if (!idx1 || !pnk1 || !mid1 || !mid2) continue;

    const pIdx = getAlignedWorldPos(idx1);
    const pPnk = getAlignedWorldPos(pnk1);
    const pMid1 = getAlignedWorldPos(mid1);
    const pMid2 = getAlignedWorldPos(mid2);

    const vKnuckle = pPnk.clone().sub(pIdx);
    const vMidDir = pMid2.clone().sub(pMid1);
    if (vKnuckle.lengthSq() < 1e-8 || vMidDir.lengthSq() < 1e-8) continue;
    vKnuckle.normalize();
    vMidDir.normalize();

    // Vector pointing straight INTO the palm on both Left and Right hands
    const vPalm = (
      side === 'left'
        ? new THREE.Vector3().crossVectors(vKnuckle, vMidDir)
        : new THREE.Vector3().crossVectors(vMidDir, vKnuckle)
    );
    if (vPalm.lengthSq() < 1e-8) continue;
    vPalm.normalize();

    for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
      for (const phalanx of [1, 2, 3, 4] as const) {
        const bone = bonesByKey.get(`${side}hand${finger}${phalanx}`);
        if (!bone) continue;

        const pBone = getAlignedWorldPos(bone);
        const nextBone =
          phalanx < 4 ? bonesByKey.get(`${side}hand${finger}${phalanx + 1}`) : undefined;
        let vDir: THREE.Vector3;

        if (nextBone) {
          vDir = getAlignedWorldPos(nextBone).sub(pBone);
        } else if (bone.node.children.length > 0) {
          const childW = bone.node.children[0]
            .getWorldPosition(new THREE.Vector3())
            .applyQuaternion(qAlignPlusZ);
          vDir = childW.sub(pBone);
        } else {
          vDir = vMidDir.clone();
        }

        if (vDir.lengthSq() < 1e-8) {
          vDir.copy(vMidDir);
        } else {
          vDir.normalize();
        }

        let curlAxisW: THREE.Vector3;
        if (finger === 'thumb') {
          // Thumb curls across toward Middle1 knuckle + palm interior
          const vThumbTarget = pMid1
            .clone()
            .sub(pBone)
            .normalize()
            .addScaledVector(vPalm, 0.55)
            .normalize();
          curlAxisW = new THREE.Vector3().crossVectors(vDir, vThumbTarget);
        } else {
          curlAxisW = new THREE.Vector3().crossVectors(vDir, vPalm);
        }

        if (curlAxisW.lengthSq() < 1e-8) {
          curlAxisW = vKnuckle.clone();
        } else {
          curlAxisW.normalize();
        }

        const spreadAxisW = new THREE.Vector3().crossVectors(curlAxisW, vDir).normalize();

        bone.fingerAxes = {
          curlAxisW,
          twistAxisW: vDir,
          spreadAxisW,
          isRightHand: isRight,
        };
      }
    }
  }
}

/**
 * Builds a complete bind-pose reference table for `modelRoot` in its unscaled bind state.
 */
export function createRigFixerBinding(
  modelRoot: THREE.Object3D,
  normScale: number,
): RigFixerBinding {
  const savedParent = modelRoot.parent;
  const tempIdentityRoot = new THREE.Group();
  tempIdentityRoot.add(modelRoot);
  tempIdentityRoot.updateMatrixWorld(true);

  const bonesList: BoundRigBone[] = [];
  const bonesByKey = new Map<string, BoundRigBone>();
  const bonesByRawName = new Map<string, BoundRigBone>();

  let leftRef: THREE.Object3D | null = null;
  let rightRef: THREE.Object3D | null = null;
  modelRoot.traverse((obj) => {
    if (obj === modelRoot || (obj as THREE.Mesh).isMesh) return;
    const key = normalizeBoneKey(obj.name);
    if (key === 'leftarm' && !leftRef) leftRef = obj;
    if (key === 'rightarm' && !rightRef) rightRef = obj;
  });
  if (!leftRef || !rightRef) {
    modelRoot.traverse((obj) => {
      if (obj === modelRoot || (obj as THREE.Mesh).isMesh) return;
      const key = normalizeBoneKey(obj.name);
      if (key === 'leftupleg' && !leftRef) leftRef = obj;
      if (key === 'rightupleg' && !rightRef) rightRef = obj;
    });
  }

  const qAlignPlusZ = new THREE.Quaternion();
  if (leftRef && rightRef) {
    const pL = (leftRef as THREE.Object3D).getWorldPosition(new THREE.Vector3());
    const pR = (rightRef as THREE.Object3D).getWorldPosition(new THREE.Vector3());
    const rightToLeft = pL.sub(pR);
    rightToLeft.y = 0;
    if (rightToLeft.lengthSq() > 1e-8) {
      rightToLeft.normalize();
      const fwd = new THREE.Vector3().crossVectors(rightToLeft, new THREE.Vector3(0, 1, 0)).normalize();
      const angle = Math.atan2(fwd.x, fwd.z);
      if (Math.abs(angle) > 0.08) {
        qAlignPlusZ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -angle);
      }
    }
  }

  modelRoot.traverse((obj) => {
    if (obj === modelRoot) return;
    if (
      (obj as THREE.Mesh).isMesh ||
      (obj as THREE.Light).isLight ||
      (obj as THREE.Camera).isCamera
    ) {
      return;
    }
    if (!obj.name) return;
    const key = normalizeBoneKey(obj.name);
    if (!key || isContainerNodeKey(key)) return;

    const rawWorldQuat = obj.getWorldQuaternion(new THREE.Quaternion());
    const bindWorldQuat = qAlignPlusZ.clone().multiply(rawWorldQuat).normalize();
    const bindWorldQuatInv = bindWorldQuat.clone().invert();

    const label = i18n.formatFriendlyBoneLabel(key, obj.name);

    const entry: BoundRigBone = {
      key,
      rawName: obj.name,
      label,
      node: obj,
      bindLocalQuat: obj.quaternion.clone(),
      bindLocalPos: obj.position.clone(),
      bindLocalScale: obj.scale.clone(),
      bindWorldQuat,
      bindWorldQuatInv,
      fingerAxes: null,
    };

    bonesList.push(entry);
    if (!bonesByKey.has(key) || (obj as THREE.Bone).isBone) {
      bonesByKey.set(key, entry);
    }
    if (!bonesByRawName.has(obj.name)) {
      bonesByRawName.set(obj.name, entry);
    }
  });

  // Compute palm-aware finger curl/spread/twist axes across both hands
  buildHandFingerAxes(bonesByKey, qAlignPlusZ);

  let hipsInfo: BoundHipsInfo | null = null;
  const hipsBone = bonesByKey.get('hips') ?? null;
  if (hipsBone) {
    const parentObj = hipsBone.node.parent ?? modelRoot;
    const parentModelQuat = parentObj.getWorldQuaternion(new THREE.Quaternion());
    const parentModelQuatInv = parentModelQuat.clone().invert();
    const parentModelMat = parentObj.matrixWorld.clone();
    const parentModelMatInv = parentModelMat.clone().invert();
    const bindModelPos = hipsBone.node.getWorldPosition(new THREE.Vector3());

    hipsInfo = {
      bone: hipsBone,
      parentModelQuat,
      parentModelQuatInv,
      parentModelMat,
      parentModelMatInv,
      bindModelPos,
    };
  }

  if (savedParent) {
    savedParent.add(modelRoot);
    savedParent.updateMatrixWorld(true);
  }

  return {
    modelRoot,
    normScale: normScale > 1e-5 ? normScale : 1.0,
    bonesList,
    bonesByKey,
    bonesByRawName,
    hips: hipsInfo,
  };
}

/**
 * Converts canonical anatomical Pitch/Yaw/Roll degrees into the bone's local `offsetQuaternion`.
 * For finger phalanges, uses the hand's geometric palm-curl axes so `+pitchDeg` curls into a fist on any rig.
 */
export function computeLocalBoneOffsetQuaternion(
  bone: BoundRigBone,
  angles: BoneEulerOffset,
  out = new THREE.Quaternion(),
): THREE.Quaternion {
  if (!isNonZeroEuler(angles)) {
    return out.identity();
  }

  if (bone.fingerAxes && FINGER_KEY_RE.test(bone.key)) {
    const fa = bone.fingerAxes;
    const qAnatW = new THREE.Quaternion();
    const qAxis = new THREE.Quaternion();

    if (Math.abs(angles.pitchDeg) > EPS) {
      qAxis.setFromAxisAngle(fa.curlAxisW, angles.pitchDeg * DEG2RAD);
      qAnatW.multiply(qAxis);
    }
    if (Math.abs(angles.rollDeg) > EPS) {
      qAxis.setFromAxisAngle(fa.spreadAxisW, angles.rollDeg * DEG2RAD);
      qAnatW.multiply(qAxis);
    }
    if (Math.abs(angles.yawDeg) > EPS) {
      qAxis.setFromAxisAngle(fa.twistAxisW, angles.yawDeg * DEG2RAD);
      qAnatW.multiply(qAxis);
    }

    return out
      .copy(bone.bindWorldQuatInv)
      .multiply(qAnatW)
      .multiply(bone.bindWorldQuat)
      .normalize();
  }

  const euler = new THREE.Euler(
    -angles.pitchDeg * DEG2RAD,
    angles.yawDeg * DEG2RAD,
    angles.rollDeg * DEG2RAD,
    'YXZ',
  );
  const qAnatWorld = new THREE.Quaternion().setFromEuler(euler);
  return out
    .copy(bone.bindWorldQuatInv)
    .multiply(qAnatWorld)
    .multiply(bone.bindWorldQuat)
    .normalize();
}

/**
 * Exact analytic inverse of `computeLocalBoneOffsetQuaternion`:
 * Converts a bone's local additive `offsetQuaternion` back into `{ pitchDeg, yawDeg, rollDeg }`
 * rounded cleanly to `0.5°` steps so 3D Gizmo rotations drive Right Panel sliders 1:1.
 */
export function invertLocalBoneOffsetToEuler(
  bone: BoundRigBone,
  localOffsetQuat: THREE.Quaternion,
): BoneEulerOffset {
  if (isNearIdentityQuat(localOffsetQuat)) {
    return { pitchDeg: 0, yawDeg: 0, rollDeg: 0 };
  }

  const qAnatWorld = new THREE.Quaternion()
    .copy(bone.bindWorldQuat)
    .multiply(localOffsetQuat)
    .multiply(bone.bindWorldQuatInv)
    .normalize();

  if (bone.fingerAxes && FINGER_KEY_RE.test(bone.key)) {
    const fa = bone.fingerAxes;
    const basisMat = new THREE.Matrix4().makeBasis(
      fa.curlAxisW,
      fa.twistAxisW,
      fa.spreadAxisW,
    );
    const qBasis = new THREE.Quaternion().setFromRotationMatrix(basisMat);
    const qBasisInv = qBasis.clone().invert();
    const qInFingerFrame = qBasisInv.multiply(qAnatWorld).multiply(qBasis).normalize();
    const euler = new THREE.Euler().setFromQuaternion(qInFingerFrame, 'XZY');
    return {
      pitchDeg: roundHalfDeg(euler.x * RAD2DEG),
      yawDeg: roundHalfDeg(euler.y * RAD2DEG),
      rollDeg: roundHalfDeg(euler.z * RAD2DEG),
    };
  }

  const euler = new THREE.Euler().setFromQuaternion(qAnatWorld, 'YXZ');
  return {
    pitchDeg: roundHalfDeg(-euler.x * RAD2DEG),
    yawDeg: roundHalfDeg(euler.y * RAD2DEG),
    rollDeg: roundHalfDeg(euler.z * RAD2DEG),
  };
}

function sampleSourceQuatTrack(
  track: THREE.KeyframeTrack,
  time: number,
  out: THREE.Quaternion,
  qA: THREE.Quaternion,
  qB: THREE.Quaternion,
): THREE.Quaternion {
  const times = track.times;
  const values = track.values;
  const count = times.length;
  if (count === 0) return out.identity();
  if (count === 1 || time <= times[0]) {
    return out.set(values[0], values[1], values[2], values[3]).normalize();
  }
  const last = count - 1;
  if (time >= times[last]) {
    const o = last * 4;
    return out.set(values[o], values[o + 1], values[o + 2], values[o + 3]).normalize();
  }

  let hi = 1;
  while (hi < last && times[hi] < time) hi += 1;
  const lo = hi - 1;
  const span = times[hi] - times[lo];
  const alpha = span > 1e-6 ? (time - times[lo]) / span : 0;
  const o0 = lo * 4;
  const o1 = hi * 4;
  qA.set(values[o0], values[o0 + 1], values[o0 + 2], values[o0 + 3]).normalize();
  qB.set(values[o1], values[o1 + 1], values[o1 + 2], values[o1 + 3]).normalize();
  return out.slerpQuaternions(qA, qB, alpha).normalize();
}

/**
 * Two-Layer Additive Bone Fixer:
 * Layer 1 (`global`): Constant clip-wide bone offsets + Hips Y/Yaw alignment.
 * Layer 2 (`keyframe`): Frame-indexed per-bone keyframe curves with SLERP or Step interpolation.
 * Composition: `finalOffset(bone, t) = globalOffset(bone) * interpolatedKeyframeOffset(bone, t)`.
 */
export class AdditiveBoneFixer {
  private layerMode: FixerLayerMode = 'global';
  private interpolationMode: KeyframeInterpolationMode = 'slerp';

  // Layer 1: Global constant offsets across entire clip + symmetric Wide-Torso Arm Clearance (0°..25°)
  private readonly globalOffsets = new Map<string, BoneEulerOffset>();
  private armClearanceDeg = 0;
  private hipsRoot: HipsRootOffset = { offsetYMeters: 0, yawDeg: 0 };

  // Layer 2: Frame-indexed keyframe offsets per canonical bone key (sorted ascending by `frame`)
  private readonly keyframeOffsets = new Map<string, BoneKeyframeEntry[]>();

  private bypassOriginalMode = false;

  // Compiled tables rebuilt ONLY on user edits or rig change (zero per-frame allocations / Euler trig!)
  private binding: RigFixerBinding | null = null;
  private readonly compiledGlobalQuats = new Map<string, THREE.Quaternion>();
  private readonly compiledKeyframeTracks = new Map<string, CompiledBoneKeyframeTrack>();
  /** Union of all bone keys that have either a Global offset or at least 1 Keyframe */
  private compiledTargetBones: BoundRigBone[] = [];

  private hasHipsPreYaw = false;
  private readonly hipsPreYawLocalQuat = new THREE.Quaternion();
  private readonly hipsWorldYawQuat = new THREE.Quaternion();
  private hasHipsYOffset = false;
  private readonly hipsLocalYDelta = new THREE.Vector3();

  // Frame-0 model-space Hips position of active clip
  private readonly clipFrame0HipsModelPos = new THREE.Vector3();
  private hasClipFrame0HipsPos = false;

  // Zero-allocation pre-offset pose snapshot pool
  private readonly appliedQuatNodes: THREE.Object3D[] = [];
  private readonly appliedQuatPool: THREE.Quaternion[] = [];
  private appliedQuatCount = 0;
  private hasAppliedHipsPosBackup = false;
  private readonly appliedHipsCleanPos = new THREE.Vector3();

  // Scratch quaternions & vectors for zero-allocation 60-FPS evaluation
  private readonly scratchVec = new THREE.Vector3();
  private readonly scratchKfQuat = new THREE.Quaternion();
  private readonly scratchFinalQuat = new THREE.Quaternion();
  private readonly IdentityQuat = new THREE.Quaternion();

  // Track last edited bone keys (single bone, twin, or 15 hand finger keys) for instant `±3 Kareye 0° Çapa`
  private lastFocusedBoneKeys: string[] = ['head'];

  // ================= LAYER & INTERPOLATION MODE =================

  public getLayerMode(): FixerLayerMode {
    return this.layerMode;
  }

  public setLayerMode(mode: FixerLayerMode): void {
    this.layerMode = mode;
  }

  public getInterpolationMode(): KeyframeInterpolationMode {
    return this.interpolationMode;
  }

  public setInterpolationMode(mode: KeyframeInterpolationMode): void {
    this.interpolationMode = mode;
  }

  public setFocusedBoneKeys(keys: string[]): void {
    if (keys.length > 0) {
      this.lastFocusedBoneKeys = [...keys];
    }
  }

  public getFocusedBoneKeys(): readonly string[] {
    return this.lastFocusedBoneKeys;
  }

  // ================= RIG BINDING =================

  public setRigBinding(binding: RigFixerBinding | null): void {
    this.clearAppliedSnapshot();
    this.binding = binding;
    this.hasClipFrame0HipsPos = false;
    this.rebuildCompiledOffsets();
  }

  public getRigBinding(): RigFixerBinding | null {
    return this.binding;
  }

  /** Rebuilds human-friendly localized bone labels in-place without resetting rig or offsets. */
  public refreshRigBindingLabels(): void {
    if (!this.binding) return;
    for (const b of this.binding.bonesList) {
      b.label = i18n.formatFriendlyBoneLabel(b.key, b.rawName);
    }
  }

  public notifyActiveClipChanged(clip: THREE.AnimationClip | null): void {
    this.hasClipFrame0HipsPos = false;
    if (!clip || !this.binding?.hips) return;

    const hipsName = this.binding.hips.bone.rawName;
    for (let i = 0; i < clip.tracks.length; i++) {
      const t = clip.tracks[i];
      if (!t.name.endsWith('.position') || t.values.length < 3) continue;
      const dot = t.name.lastIndexOf('.');
      const nodePart = extractLeafNodeName(t.name.slice(0, dot));
      if (nodePart === hipsName || normalizeBoneKey(nodePart) === 'hips') {
        this.clipFrame0HipsModelPos
          .set(t.values[0], t.values[1], t.values[2])
          .applyMatrix4(this.binding.hips.parentModelMat);
        this.hasClipFrame0HipsPos = true;
        break;
      }
    }
  }

  public setBypassOriginalMode(showOriginal: boolean): void {
    this.bypassOriginalMode = showOriginal;
  }

  public isBypassOriginalMode(): boolean {
    return this.bypassOriginalMode;
  }

  public getEffectiveHipsOffsetYMeters(): number {
    if (this.bypassOriginalMode) return 0;
    return this.hipsRoot.offsetYMeters;
  }

  // ================= LAYER-AWARE BONE GETTERS & SETTERS =================

  /** Gets global constant offset for `boneKey`. */
  public getGlobalBoneOffset(boneKey: string): BoneEulerOffset {
    const found = this.globalOffsets.get(boneKey);
    return found
      ? { pitchDeg: found.pitchDeg, yawDeg: found.yawDeg, rollDeg: found.rollDeg }
      : { pitchDeg: 0, yawDeg: 0, rollDeg: 0 };
  }

  /** Gets evaluated keyframe layer angles at `frame` (exact keyframe or interpolated display angles). */
  public getKeyframeBoneOffsetAtFrame(boneKey: string, frame: number): BoneEulerOffset {
    const list = this.keyframeOffsets.get(boneKey);
    if (!list || list.length === 0) {
      return { pitchDeg: 0, yawDeg: 0, rollDeg: 0 };
    }
    if (list.length === 1 || frame <= list[0].frame) {
      return { pitchDeg: list[0].rx, yawDeg: list[0].ry, rollDeg: list[0].rz };
    }
    const last = list[list.length - 1];
    if (frame >= last.frame) {
      return { pitchDeg: last.rx, yawDeg: last.ry, rollDeg: last.rz };
    }

    for (let i = 0; i < list.length; i++) {
      if (list[i].frame === frame) {
        return { pitchDeg: list[i].rx, yawDeg: list[i].ry, rollDeg: list[i].rz };
      }
    }

    let hi = 1;
    while (hi < list.length - 1 && list[hi].frame < frame) hi += 1;
    const lo = hi - 1;
    const k0 = list[lo];
    const k1 = list[hi];

    if (this.interpolationMode === 'step') {
      return { pitchDeg: k0.rx, yawDeg: k0.ry, rollDeg: k0.rz };
    }

    const span = k1.frame - k0.frame;
    const alpha = span > 0 ? (frame - k0.frame) / span : 0;
    return {
      pitchDeg: k0.rx + (k1.rx - k0.rx) * alpha,
      yawDeg: k0.ry + (k1.ry - k0.ry) * alpha,
      rollDeg: k0.rz + (k1.rz - k0.rz) * alpha,
    };
  }

  /** Gets the offset for the currently active edit layer (`global` vs `keyframe` at `currentFrame`). */
  public getActiveLayerBoneOffset(boneKey: string, currentFrame = 0): BoneEulerOffset {
    if (this.layerMode === 'keyframe') {
      return this.getKeyframeBoneOffsetAtFrame(boneKey, Math.round(currentFrame));
    }
    return this.getGlobalBoneOffset(boneKey);
  }

  /** Writes an offset into the currently active layer (`global` or `keyframe` at `currentFrame`). */
  public setActiveLayerBoneOffset(
    boneKey: string,
    offset: BoneEulerOffset,
    mirrorLR = false,
    currentFrame = 0,
  ): void {
    const focusKeys = [boneKey];
    if (mirrorLR) {
      const twin = getMirroredBoneKey(boneKey);
      if (twin) focusKeys.push(twin);
    }
    this.lastFocusedBoneKeys = focusKeys;

    if (this.layerMode === 'keyframe') {
      this.upsertBoneKeyframe(boneKey, Math.round(currentFrame), offset, mirrorLR);
    } else {
      this.setGlobalBoneOffset(boneKey, offset, mirrorLR);
    }
  }

  public setGlobalBoneOffset(
    boneKey: string,
    offset: BoneEulerOffset,
    mirrorLR = false,
  ): void {
    const clean: BoneEulerOffset = {
      pitchDeg: Number.isFinite(offset.pitchDeg) ? offset.pitchDeg : 0,
      yawDeg: Number.isFinite(offset.yawDeg) ? offset.yawDeg : 0,
      rollDeg: Number.isFinite(offset.rollDeg) ? offset.rollDeg : 0,
    };

    if (isNonZeroEuler(clean)) {
      this.globalOffsets.set(boneKey, clean);
    } else {
      this.globalOffsets.delete(boneKey);
    }

    if (mirrorLR) {
      const twinKey = getMirroredBoneKey(boneKey);
      if (twinKey) {
        const mirrored = mirrorEulerOffset(clean);
        if (isNonZeroEuler(mirrored)) {
          this.globalOffsets.set(twinKey, mirrored);
        } else {
          this.globalOffsets.delete(twinKey);
        }
      }
    }

    this.rebuildCompiledOffsets();
  }

  /**
   * Batch-applies proportional Fist Grip/Curl (`gripPercent` in `-30 .. +100`)
   * across all 15 phalanges of `side` hand (and mirrored hand if `mirrorLR` is true)
   * in the currently active layer (`global` or `keyframe` at `currentFrame`).
   */
  public applyHandGripCurl(
    side: 'left' | 'right',
    gripPercent: number,
    mirrorLR: boolean,
    currentFrame: number,
  ): void {
    const factor = Math.max(-0.4, Math.min(1.2, gripPercent / 100));
    const sides: Array<'left' | 'right'> = mirrorLR
      ? ['left', 'right']
      : [side];

    const affectedKeys: string[] = [];
    const intFrame = Math.round(currentFrame);

    for (const s of sides) {
      for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky'] as const) {
        const profile = FINGER_GRIP_PROFILE[finger];
        for (const pIdx of [0, 1, 2] as const) {
          const boneKey = `${s}hand${finger}${pIdx + 1}`;
          affectedKeys.push(boneKey);
          const existing =
            this.layerMode === 'keyframe'
              ? this.getKeyframeBoneOffsetAtFrame(boneKey, intFrame)
              : this.getGlobalBoneOffset(boneKey);

          const nextOffset: BoneEulerOffset = {
            pitchDeg: +(profile[pIdx] * factor).toFixed(2),
            yawDeg: existing.yawDeg,
            rollDeg: existing.rollDeg,
          };

          if (this.layerMode === 'keyframe') {
            this.setSingleBoneKeyframeInternal(boneKey, intFrame, nextOffset);
          } else {
            if (isNonZeroEuler(nextOffset)) {
              this.globalOffsets.set(boneKey, nextOffset);
            } else {
              this.globalOffsets.delete(boneKey);
            }
          }
        }
      }
    }

    this.lastFocusedBoneKeys = affectedKeys;
    this.rebuildCompiledOffsets();
  }

  /** Estimates current hand grip percentage (`-30 .. 100`) from `Middle1` curl angle in the active layer. */
  public estimateHandGripPercent(side: 'left' | 'right', currentFrame: number): number {
    const midKey = `${side}handmiddle1`;
    const cur = this.getActiveLayerBoneOffset(midKey, currentFrame);
    const refDeg = FINGER_GRIP_PROFILE.middle[0];
    return Math.round((cur.pitchDeg / refDeg) * 100);
  }

  public resetHandFingers(
    side: 'left' | 'right',
    mirrorLR: boolean,
    currentFrame: number,
  ): void {
    const sides: Array<'left' | 'right'> = mirrorLR ? ['left', 'right'] : [side];
    const intFrame = Math.round(currentFrame);

    for (const s of sides) {
      for (const k of getHandFingerBoneKeys(s)) {
        if (this.layerMode === 'keyframe') {
          this.deleteSingleBoneKeyframeInternal(k, intFrame);
        } else {
          this.globalOffsets.delete(k);
        }
      }
    }
    this.rebuildCompiledOffsets();
  }

  // ================= KEYFRAME CRUD & ±3 FRAME 0° ANCHOR ISOLATION =================

  private setSingleBoneKeyframeInternal(
    boneKey: string,
    frame: number,
    offset: BoneEulerOffset,
  ): void {
    const intFrame = Math.max(0, Math.round(frame));
    const entry: BoneKeyframeEntry = {
      frame: intFrame,
      rx: Number.isFinite(offset.pitchDeg) ? +offset.pitchDeg.toFixed(2) : 0,
      ry: Number.isFinite(offset.yawDeg) ? +offset.yawDeg.toFixed(2) : 0,
      rz: Number.isFinite(offset.rollDeg) ? +offset.rollDeg.toFixed(2) : 0,
    };

    let arr = this.keyframeOffsets.get(boneKey);
    if (!arr) {
      arr = [];
      this.keyframeOffsets.set(boneKey, arr);
    }

    const idx = arr.findIndex((k) => k.frame === intFrame);
    if (idx >= 0) {
      arr[idx] = entry;
    } else {
      arr.push(entry);
      arr.sort((a, b) => a.frame - b.frame);
    }
  }

  private deleteSingleBoneKeyframeInternal(boneKey: string, frame: number): void {
    const arr = this.keyframeOffsets.get(boneKey);
    if (!arr) return;
    const intFrame = Math.round(frame);
    const next = arr.filter((k) => k.frame !== intFrame);
    if (next.length === 0) {
      this.keyframeOffsets.delete(boneKey);
    } else {
      this.keyframeOffsets.set(boneKey, next);
    }
  }

  /** Inserts or updates a keyframe at `frame` (note: explicit `0°, 0°, 0°` anchor keyframes ARE preserved!). */
  public upsertBoneKeyframe(
    boneKey: string,
    frame: number,
    offset: BoneEulerOffset,
    mirrorLR = false,
  ): void {
    this.setSingleBoneKeyframeInternal(boneKey, frame, offset);
    if (mirrorLR) {
      const twin = getMirroredBoneKey(boneKey);
      if (twin) {
        this.setSingleBoneKeyframeInternal(twin, frame, mirrorEulerOffset(offset));
      }
    }
    this.rebuildCompiledOffsets();
  }

  /** Pins a keyframe at `frame` for `targetKeys` using their current evaluated keyframe layer angles. */
  public addExplicitKeyframeAtFrame(
    targetKeys: readonly string[],
    frame: number,
  ): void {
    const intFrame = Math.max(0, Math.round(frame));
    for (const key of targetKeys) {
      const cur = this.getKeyframeBoneOffsetAtFrame(key, intFrame);
      this.setSingleBoneKeyframeInternal(key, intFrame, cur);
    }
    this.rebuildCompiledOffsets();
  }

  /** Deletes keyframes at `frame` for `targetKeys`. */
  public deleteKeyframeAtFrame(
    targetKeys: readonly string[],
    frame: number,
  ): void {
    const intFrame = Math.round(frame);
    for (const key of targetKeys) {
      this.deleteSingleBoneKeyframeInternal(key, intFrame);
    }
    this.rebuildCompiledOffsets();
  }

  /**
   * `±3 Kareye 0° Çapa At` (Isolate Interval):
   * Inserts `0°, 0°, 0°` anchor keyframes at `currentFrame - radius` and `currentFrame + radius`
   * (and pins `currentFrame` itself) across `targetKeys` so adjustments stay isolated to `[F-3 .. F+3]`.
   */
  public insertZeroAnchorsAroundFrame(
    targetKeys: readonly string[],
    currentFrame: number,
    totalFrames: number,
    radiusFrames = 3,
  ): void {
    const center = Math.max(0, Math.round(currentFrame));
    const maxF = Math.max(center, Math.round(totalFrames));
    const leftAnchor = Math.max(0, center - radiusFrames);
    const rightAnchor = Math.min(maxF, center + radiusFrames);
    const zero: BoneEulerOffset = { pitchDeg: 0, yawDeg: 0, rollDeg: 0 };

    for (const key of targetKeys) {
      const centerAngles = this.getKeyframeBoneOffsetAtFrame(key, center);
      this.setSingleBoneKeyframeInternal(key, center, centerAngles);
      if (leftAnchor < center) {
        this.setSingleBoneKeyframeInternal(key, leftAnchor, zero);
      }
      if (rightAnchor > center) {
        this.setSingleBoneKeyframeInternal(key, rightAnchor, zero);
      }
    }

    this.rebuildCompiledOffsets();
  }

  public hasExplicitKeyframeAtFrame(boneKey: string, frame: number): boolean {
    const arr = this.keyframeOffsets.get(boneKey);
    if (!arr) return false;
    const intFrame = Math.round(frame);
    return arr.some((k) => k.frame === intFrame);
  }

  public getBoneKeyframeList(boneKey: string): readonly BoneKeyframeEntry[] {
    return this.keyframeOffsets.get(boneKey) ?? [];
  }

  /**
   * Returns sorted unique keyframe markers across ALL bones for timeline `◆` diamonds & `[` / `]` navigation.
   */
  public getTimelineKeyframeSummary(focusedKeys: readonly string[]): Array<{
    frame: number;
    boneKeys: string[];
    isFocusedBone: boolean;
  }> {
    const byFrame = new Map<number, Set<string>>();
    const focusSet = new Set(focusedKeys);

    this.keyframeOffsets.forEach((entries, boneKey) => {
      for (const e of entries) {
        let set = byFrame.get(e.frame);
        if (!set) {
          set = new Set<string>();
          byFrame.set(e.frame, set);
        }
        set.add(boneKey);
      }
    });

    return Array.from(byFrame.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([frame, set]) => {
        const boneKeys = Array.from(set);
        const isFocusedBone = boneKeys.some((k) => focusSet.has(k));
        return { frame, boneKeys, isFocusedBone };
      });
  }

  public resetBoneInActiveLayer(
    boneKey: string,
    mirrorLR = false,
    currentFrame = 0,
    clearAllKeyframesForBone = false,
  ): void {
    const keys = [boneKey];
    if (mirrorLR) {
      const twin = getMirroredBoneKey(boneKey);
      if (twin) keys.push(twin);
    }

    for (const k of keys) {
      if (this.layerMode === 'keyframe') {
        if (clearAllKeyframesForBone) {
          this.keyframeOffsets.delete(k);
        } else {
          this.deleteSingleBoneKeyframeInternal(k, currentFrame);
        }
      } else {
        this.globalOffsets.delete(k);
      }
    }
    this.rebuildCompiledOffsets();
  }

  public getHipsRootOffset(): HipsRootOffset {
    return { ...this.hipsRoot };
  }

  public setHipsRootOffset(next: Partial<HipsRootOffset>): void {
    if (next.offsetYMeters !== undefined && Number.isFinite(next.offsetYMeters)) {
      this.hipsRoot.offsetYMeters = Math.max(-0.5, Math.min(0.5, next.offsetYMeters));
    }
    if (next.yawDeg !== undefined && Number.isFinite(next.yawDeg)) {
      this.hipsRoot.yawDeg = Math.max(-180, Math.min(180, next.yawDeg));
    }
    this.rebuildCompiledOffsets();
  }

  public resetHipsRoot(): void {
    this.hipsRoot = { offsetYMeters: 0, yawDeg: 0 };
    this.rebuildCompiledOffsets();
  }

  public getArmClearanceDeg(): number {
    return this.armClearanceDeg;
  }

  public setArmClearanceDeg(deg: number): void {
    if (!Number.isFinite(deg)) return;
    this.armClearanceDeg = Math.max(0, Math.min(25, roundHalfDeg(deg)));
    this.rebuildCompiledOffsets();
  }

  public resetArmClearance(): void {
    this.armClearanceDeg = 0;
    this.rebuildCompiledOffsets();
  }

  public resetAll(): void {
    this.globalOffsets.clear();
    this.keyframeOffsets.clear();
    this.armClearanceDeg = 0;
    this.hipsRoot = { offsetYMeters: 0, yawDeg: 0 };
    this.bypassOriginalMode = false;
    this.rebuildCompiledOffsets();
  }

  public clearAllKeyframesOnly(): void {
    this.keyframeOffsets.clear();
    this.rebuildCompiledOffsets();
  }

  public getGlobalModifiedBoneCount(): number {
    const keys = new Set<string>(this.globalOffsets.keys());
    if (this.armClearanceDeg > EPS) {
      keys.add('leftarm');
      keys.add('rightarm');
    }
    let c = keys.size;
    if (isNonZeroHipsRoot(this.hipsRoot)) c += 1;
    return c;
  }

  public getTotalKeyframeCount(): number {
    let total = 0;
    this.keyframeOffsets.forEach((arr) => {
      total += arr.length;
    });
    return total;
  }

  public getModifiedCount(): number {
    const uniqueBones = new Set<string>();
    this.globalOffsets.forEach((_, k) => uniqueBones.add(k));
    if (this.armClearanceDeg > EPS) {
      uniqueBones.add('leftarm');
      uniqueBones.add('rightarm');
    }
    this.keyframeOffsets.forEach((arr, k) => {
      if (arr.length > 0) uniqueBones.add(k);
    });
    let count = uniqueBones.size;
    if (isNonZeroHipsRoot(this.hipsRoot)) count += 1;
    return count;
  }

  public hasAnyOffset(): boolean {
    return this.getModifiedCount() > 0;
  }

  public hasGlobalBoneOffset(boneKey: string): boolean {
    if ((boneKey === 'leftarm' || boneKey === 'rightarm') && this.armClearanceDeg > EPS) {
      return true;
    }
    return isNonZeroEuler(this.globalOffsets.get(boneKey));
  }

  public hasKeyframeBoneOffset(boneKey: string): boolean {
    const arr = this.keyframeOffsets.get(boneKey);
    return Boolean(arr && arr.length > 0);
  }

  public hasBoneOffset(boneKey: string): boolean {
    return this.hasGlobalBoneOffset(boneKey) || this.hasKeyframeBoneOffset(boneKey);
  }

  // ================= COMPILED FAST-PATH TABLE & ZERO-JITTER EVALUATION =================

  private rebuildCompiledOffsets(): void {
    this.compiledGlobalQuats.clear();
    this.compiledKeyframeTracks.clear();
    this.compiledTargetBones = [];
    this.hasHipsPreYaw = false;
    this.hasHipsYOffset = false;
    this.hipsPreYawLocalQuat.identity();
    this.hipsWorldYawQuat.identity();
    this.hipsLocalYDelta.set(0, 0, 0);

    if (!this.binding) return;

    const targetBoneSet = new Set<BoundRigBone>();

    // Merge per-bone Global offsets with symmetric Wide-Torso Arm Clearance (`leftarm: +deg`, `rightarm: -deg`)
    const effectiveGlobal = new Map<string, BoneEulerOffset>();
    this.globalOffsets.forEach((angles, key) => {
      effectiveGlobal.set(key, { ...angles });
    });
    if (this.armClearanceDeg > EPS) {
      const lCur = effectiveGlobal.get('leftarm') ?? { pitchDeg: 0, yawDeg: 0, rollDeg: 0 };
      lCur.rollDeg += this.armClearanceDeg;
      effectiveGlobal.set('leftarm', lCur);

      const rCur = effectiveGlobal.get('rightarm') ?? { pitchDeg: 0, yawDeg: 0, rollDeg: 0 };
      rCur.rollDeg -= this.armClearanceDeg;
      effectiveGlobal.set('rightarm', rCur);
    }

    effectiveGlobal.forEach((angles, key) => {
      if (!isNonZeroEuler(angles)) return;
      const bound =
        this.binding!.bonesByKey.get(key) ??
        this.binding!.bonesByRawName.get(key);
      if (!bound) return;

      const localQuat = computeLocalBoneOffsetQuaternion(bound, angles);
      if (!isNearIdentityQuat(localQuat)) {
        this.compiledGlobalQuats.set(bound.key, localQuat);
        targetBoneSet.add(bound);
      }
    });

    this.keyframeOffsets.forEach((entries, key) => {
      if (!entries || entries.length === 0) return;
      const bound =
        this.binding!.bonesByKey.get(key) ??
        this.binding!.bonesByRawName.get(key);
      if (!bound) return;

      const compiledKeys: CompiledKeyframe[] = entries.map((e) => ({
        frame: e.frame,
        rx: e.rx,
        ry: e.ry,
        rz: e.rz,
        localQuat: computeLocalBoneOffsetQuaternion(bound, {
          pitchDeg: e.rx,
          yawDeg: e.ry,
          rollDeg: e.rz,
        }),
      }));

      this.compiledKeyframeTracks.set(bound.key, {
        bone: bound,
        keys: compiledKeys,
      });
      targetBoneSet.add(bound);
    });

    this.compiledTargetBones = Array.from(targetBoneSet);

    const hips = this.binding.hips;
    if (hips) {
      if (Math.abs(this.hipsRoot.yawDeg) > EPS) {
        this.hasHipsPreYaw = true;
        this.hipsWorldYawQuat.setFromAxisAngle(
          new THREE.Vector3(0, 1, 0),
          this.hipsRoot.yawDeg * DEG2RAD,
        );
        this.hipsPreYawLocalQuat
          .copy(hips.parentModelQuatInv)
          .multiply(this.hipsWorldYawQuat)
          .multiply(hips.parentModelQuat)
          .normalize();
      }

      if (Math.abs(this.hipsRoot.offsetYMeters) > EPS) {
        this.hasHipsYOffset = true;
        const modelDeltaY = this.hipsRoot.offsetYMeters / this.binding.normScale;
        const pZero = new THREE.Vector3(0, 0, 0).applyMatrix4(hips.parentModelMatInv);
        const pUp = new THREE.Vector3(0, modelDeltaY, 0).applyMatrix4(hips.parentModelMatInv);
        this.hipsLocalYDelta.subVectors(pUp, pZero);
      }
    }
  }

  /** Evaluates `interpolatedKeyframeOffset(bone, floatFrame)` with zero heap allocations. */
  private evaluateKeyframeQuatAtFloatFrame(
    boneKey: string,
    floatFrame: number,
    out: THREE.Quaternion,
  ): THREE.Quaternion {
    const track = this.compiledKeyframeTracks.get(boneKey);
    if (!track || track.keys.length === 0) {
      return out.identity();
    }

    const keys = track.keys;
    if (keys.length === 1 || floatFrame <= keys[0].frame) {
      return out.copy(keys[0].localQuat);
    }

    const last = keys[keys.length - 1];
    if (floatFrame >= last.frame) {
      return out.copy(last.localQuat);
    }

    let hi = 1;
    while (hi < keys.length - 1 && keys[hi].frame < floatFrame) {
      hi += 1;
    }
    const lo = hi - 1;
    const k0 = keys[lo];
    const k1 = keys[hi];

    if (this.interpolationMode === 'step') {
      return out.copy(floatFrame >= k1.frame - 1e-4 ? k1.localQuat : k0.localQuat);
    }

    const span = k1.frame - k0.frame;
    const alpha = span > 1e-6 ? (floatFrame - k0.frame) / span : 0;
    return out.slerpQuaternions(k0.localQuat, k1.localQuat, alpha).normalize();
  }

  /**
   * Evaluates combined two-layer local offset quaternion:
   * `finalOffset(bone, t) = globalOffset(bone) * interpolatedKeyframeOffset(bone, t)`.
   */
  public evaluateCombinedBoneLocalQuat(
    boneKey: string,
    floatFrame: number,
    out: THREE.Quaternion,
  ): THREE.Quaternion {
    const qGlobal = this.compiledGlobalQuats.get(boneKey) ?? this.IdentityQuat;
    const hasKf = this.compiledKeyframeTracks.has(boneKey);

    if (!hasKf) {
      return out.copy(qGlobal);
    }

    this.evaluateKeyframeQuatAtFloatFrame(boneKey, floatFrame, this.scratchKfQuat);
    if (qGlobal === this.IdentityQuat) {
      return out.copy(this.scratchKfQuat);
    }
    return out.multiplyQuaternions(qGlobal, this.scratchKfQuat).normalize();
  }

  public isEffectivelyActive(): boolean {
    if (!this.binding || this.bypassOriginalMode) return false;
    return (
      this.compiledTargetBones.length > 0 ||
      this.hasHipsPreYaw ||
      this.hasHipsYOffset
    );
  }

  public clearAppliedSnapshot(): void {
    this.appliedQuatCount = 0;
    this.hasAppliedHipsPosBackup = false;
  }

  private pushQuatBackup(node: THREE.Object3D): void {
    const idx = this.appliedQuatCount;
    this.appliedQuatNodes[idx] = node;
    let slot = this.appliedQuatPool[idx];
    if (!slot) {
      slot = new THREE.Quaternion();
      this.appliedQuatPool[idx] = slot;
    }
    slot.copy(node.quaternion);
    this.appliedQuatCount = idx + 1;
  }

  public resetAllBonesToBindPose(): void {
    this.clearAppliedSnapshot();
    if (!this.binding) return;
    const list = this.binding.bonesList;
    for (let i = 0; i < list.length; i++) {
      list[i].node.quaternion.copy(list[i].bindLocalQuat);
      list[i].node.position.copy(list[i].bindLocalPos);
      list[i].node.scale.copy(list[i].bindLocalScale);
    }
  }

  /** Reverts ONLY the bones modified on the previous frame back to their clean mixer pose. */
  public undoLastAppliedOffsets(): void {
    if (this.appliedQuatCount === 0 && !this.hasAppliedHipsPosBackup) {
      return;
    }
    for (let i = 0; i < this.appliedQuatCount; i++) {
      this.appliedQuatNodes[i].quaternion.copy(this.appliedQuatPool[i]);
    }
    this.appliedQuatCount = 0;

    if (this.hasAppliedHipsPosBackup && this.binding?.hips) {
      this.binding.hips.bone.node.position.copy(this.appliedHipsCleanPos);
      this.hasAppliedHipsPosBackup = false;
    }
  }

  /**
   * Runs immediately AFTER `mixer.update(dt)`:
   * Applies `globalOffset(bone) * interpolatedKeyframeOffset(bone, currentFloatFrame)`.
   * Never touches any bone whose effective combined offset on this frame is 0°!
   */
  public applyPostMixerOffsets(inPlaceEnabled: boolean, currentFloatFrame = 0): void {
    if (!this.isEffectivelyActive() || !this.binding) {
      return;
    }

    const hips = this.binding.hips;
    let hipsQuatBackedUp = false;

    if (hips) {
      if (this.hasHipsPreYaw) {
        this.pushQuatBackup(hips.bone.node);
        hipsQuatBackedUp = true;
        hips.bone.node.quaternion.premultiply(this.hipsPreYawLocalQuat).normalize();

        if (!inPlaceEnabled) {
          if (!this.hasAppliedHipsPosBackup) {
            this.appliedHipsCleanPos.copy(hips.bone.node.position);
            this.hasAppliedHipsPosBackup = true;
          }
          const refPos = this.hasClipFrame0HipsPos
            ? this.clipFrame0HipsModelPos
            : hips.bindModelPos;
          this.scratchVec.copy(hips.bone.node.position).applyMatrix4(hips.parentModelMat);
          const dx = this.scratchVec.x - refPos.x;
          const dz = this.scratchVec.z - refPos.z;
          const cosY = Math.cos(this.hipsRoot.yawDeg * DEG2RAD);
          const sinY = Math.sin(this.hipsRoot.yawDeg * DEG2RAD);
          this.scratchVec.x = refPos.x + (dx * cosY + dz * sinY);
          this.scratchVec.z = refPos.z + (-dx * sinY + dz * cosY);
          this.scratchVec.applyMatrix4(hips.parentModelMatInv);
          hips.bone.node.position.copy(this.scratchVec);
        }
      }

      if (this.hasHipsYOffset) {
        if (!this.hasAppliedHipsPosBackup) {
          this.appliedHipsCleanPos.copy(hips.bone.node.position);
          this.hasAppliedHipsPosBackup = true;
        }
        hips.bone.node.position.add(this.hipsLocalYDelta);
      }
    }

    for (let i = 0; i < this.compiledTargetBones.length; i++) {
      const bone = this.compiledTargetBones[i];
      this.evaluateCombinedBoneLocalQuat(bone.key, currentFloatFrame, this.scratchFinalQuat);

      // Skip bone completely if combined (global * keyframe) offset at this frame is 0°!
      if (isNearIdentityQuat(this.scratchFinalQuat)) {
        continue;
      }

      if (!(hips && bone.node === hips.bone.node && hipsQuatBackedUp)) {
        this.pushQuatBackup(bone.node);
      }
      bone.node.quaternion.multiply(this.scratchFinalQuat).normalize();
    }
  }

  /**
   * Returns the clean un-offset local quaternion of `bone` on the current frame
   * (reads from `appliedQuatPool` if an offset is currently applied on `bone.node`, otherwise `bone.node.quaternion`).
   */
  public getCleanBaseLocalQuat(bone: BoundRigBone, out = new THREE.Quaternion()): THREE.Quaternion {
    for (let i = 0; i < this.appliedQuatCount; i++) {
      if (this.appliedQuatNodes[i] === bone.node) {
        return out.copy(this.appliedQuatPool[i]);
      }
    }
    return out.copy(bone.node.quaternion);
  }

  /**
   * Given a desired new world quaternion `targetBoneWorldQuat` from the 3D `gizmoProxy`,
   * strips the parent world rotation, clean base mixer pose, and the *other* layer's offset,
   * returning ONLY the active layer's (`global` or `keyframe`) `{ pitchDeg, yawDeg, rollDeg }`.
   */
  public solveActiveLayerEulerFromWorldQuat(
    boneKey: string,
    targetBoneWorldQuat: THREE.Quaternion,
    currentFloatFrame: number,
  ): BoneEulerOffset | null {
    if (!this.binding) return null;
    const bone =
      this.binding.bonesByKey.get(boneKey) ??
      this.binding.bonesByRawName.get(boneKey);
    if (!bone) return null;

    const qParentWorld = bone.node.parent
      ? bone.node.parent.getWorldQuaternion(new THREE.Quaternion())
      : new THREE.Quaternion();
    const qDesiredFinalLocal = qParentWorld
      .invert()
      .multiply(targetBoneWorldQuat)
      .normalize();

    const qBaseLocal = this.getCleanBaseLocalQuat(bone, new THREE.Quaternion());
    if (this.binding.hips && bone.node === this.binding.hips.bone.node && this.hasHipsPreYaw) {
      qBaseLocal.premultiply(this.hipsPreYawLocalQuat).normalize();
    }

    const qActiveLayerLocal = new THREE.Quaternion();

    if (this.layerMode === 'global') {
      // Q_final = Q_base * Q_global * Q_kf  =>  Q_global = Q_base^-1 * Q_final * Q_kf^-1
      const qKf = this.evaluateKeyframeQuatAtFloatFrame(
        bone.key,
        currentFloatFrame,
        new THREE.Quaternion(),
      );
      qActiveLayerLocal
        .copy(qBaseLocal)
        .invert()
        .multiply(qDesiredFinalLocal)
        .multiply(qKf.invert())
        .normalize();
    } else {
      // Q_final = Q_base * Q_global * Q_kf  =>  Q_kf = (Q_base * Q_global)^-1 * Q_final
      const qGlobal = this.compiledGlobalQuats.get(bone.key) ?? this.IdentityQuat;
      const qBasePlusGlobal = qBaseLocal.clone().multiply(qGlobal);
      qActiveLayerLocal
        .copy(qBasePlusGlobal)
        .invert()
        .multiply(qDesiredFinalLocal)
        .normalize();
    }

    const solved = invertLocalBoneOffsetToEuler(bone, qActiveLayerLocal);
    if (this.layerMode === 'global' && this.armClearanceDeg > EPS) {
      if (bone.key === 'leftarm') {
        solved.rollDeg = roundHalfDeg(solved.rollDeg - this.armClearanceDeg);
      } else if (bone.key === 'rightarm') {
        solved.rollDeg = roundHalfDeg(solved.rollDeg + this.armClearanceDeg);
      }
    }
    return solved;
  }

  // ================= TWO-LAYER BAKE & .GLB EXPORT + JSON =================

  /**
   * Bakes BOTH Global constant offsets AND Frame-indexed Keyframe curves (`global * interpolatedKeyframe(t)`),
   * Hips Y/Yaw adjustments, and In-Place X/Z lock directly into a cloned `THREE.AnimationClip`.
   * Synthesizes new `QuaternionKeyframeTrack`s for modified bones (such as fingers/toes) missing from `sourceClip`.
   */
  public bakeIntoClip(
    sourceClip: THREE.AnimationClip,
    inPlaceEnabled: boolean,
    clipFps = 30,
    bakedClipName?: string,
  ): THREE.AnimationClip {
    if (!this.binding) {
      return sourceClip.clone();
    }

    const safeFps = clipFps > 0 ? clipFps : 30;
    const duration = Math.max(sourceClip.duration, 1 / safeFps);
    const outTracks: THREE.KeyframeTrack[] = [];

    const hips = this.binding.hips;

    // Collect all bones needing rotation baking (Global, Keyframe, or Hips World Yaw)
    const modifiedBonesByRawName = new Map<string, BoundRigBone>();
    const modifiedBonesByKey = new Map<string, BoundRigBone>();
    for (const bone of this.compiledTargetBones) {
      modifiedBonesByRawName.set(bone.rawName, bone);
      modifiedBonesByKey.set(bone.key, bone);
    }
    if (hips && this.hasHipsPreYaw) {
      modifiedBonesByRawName.set(hips.bone.rawName, hips.bone);
      modifiedBonesByKey.set(hips.bone.key, hips.bone);
    }

    // Index existing source quaternion tracks by bone rawName
    const sourceQuatTrackByBoneName = new Map<string, THREE.KeyframeTrack>();
    let handledHipsPosition = false;

    const vWork = new THREE.Vector3();
    const vFrame0Model = new THREE.Vector3();
    const tmpEuler = new THREE.Euler(0, 0, 0, 'XYZ');
    const tmpEulerQuat = new THREE.Quaternion();

    for (let i = 0; i < sourceClip.tracks.length; i++) {
      let track = sourceClip.tracks[i];
      const dot = track.name.lastIndexOf('.');
      const rawNode = dot >= 0 ? track.name.slice(0, dot) : track.name;
      const leafNode = extractLeafNodeName(rawNode);
      let prop = dot >= 0 ? track.name.slice(dot + 1) : '';

      if (prop === 'rotation' && track.getValueSize() === 3) {
        const qArr = new Float32Array(track.times.length * 4);
        for (let k = 0; k < track.times.length; k++) {
          const o3 = k * 3;
          const o4 = k * 4;
          tmpEuler.set(track.values[o3], track.values[o3 + 1], track.values[o3 + 2], 'XYZ');
          tmpEulerQuat.setFromEuler(tmpEuler);
          qArr[o4] = tmpEulerQuat.x;
          qArr[o4 + 1] = tmpEulerQuat.y;
          qArr[o4 + 2] = tmpEulerQuat.z;
          qArr[o4 + 3] = tmpEulerQuat.w;
        }
        track = enforceQuaternionTrackContinuity(
          new THREE.QuaternionKeyframeTrack(
            `${rawNode}.quaternion`,
            Array.from(track.times),
            Array.from(qArr),
          ),
        );
        prop = 'quaternion';
      }

      if (prop === 'quaternion') {
        const boneKey = normalizeBoneKey(leafNode);
        const modBone =
          modifiedBonesByRawName.get(rawNode) ??
          modifiedBonesByRawName.get(leafNode) ??
          (boneKey ? modifiedBonesByKey.get(boneKey) : undefined);
        if (modBone) {
          sourceQuatTrackByBoneName.set(modBone.rawName, track);
          continue;
        }

        const targetBound =
          this.binding.bonesByRawName.get(rawNode) ??
          this.binding.bonesByRawName.get(leafNode) ??
          (boneKey ? this.binding.bonesByKey.get(boneKey) : undefined);
        const outNodeName = targetBound ? targetBound.rawName : rawNode;

        outTracks.push(
          enforceQuaternionTrackContinuity(
            new THREE.QuaternionKeyframeTrack(
              `${outNodeName}.quaternion`,
              Array.from(track.times),
              Array.from(track.values),
            ),
          ),
        );
        continue;
      }

      if (
        prop === 'position' &&
        hips &&
        (rawNode === hips.bone.rawName ||
          leafNode === hips.bone.rawName ||
          normalizeBoneKey(leafNode) === 'hips')
      ) {
        handledHipsPosition = true;
        const times = track.times;
        const srcVals = track.values;
        if (times.length === 0) {
          outTracks.push(track.clone());
          continue;
        }

        const dstVals = new Float32Array(srcVals.length);
        vFrame0Model
          .set(srcVals[0], srcVals[1], srcVals[2])
          .applyMatrix4(hips.parentModelMat);

        const modelDeltaY = this.hipsRoot.offsetYMeters / this.binding.normScale;
        const cosY = Math.cos(this.hipsRoot.yawDeg * DEG2RAD);
        const sinY = Math.sin(this.hipsRoot.yawDeg * DEG2RAD);

        for (let k = 0; k < times.length; k++) {
          const o = k * 3;
          vWork
            .set(srcVals[o], srcVals[o + 1], srcVals[o + 2])
            .applyMatrix4(hips.parentModelMat);

          if (inPlaceEnabled) {
            vWork.x = vFrame0Model.x;
            vWork.z = vFrame0Model.z;
          } else if (this.hasHipsPreYaw) {
            const dx = vWork.x - vFrame0Model.x;
            const dz = vWork.z - vFrame0Model.z;
            vWork.x = vFrame0Model.x + (dx * cosY + dz * sinY);
            vWork.z = vFrame0Model.z + (-dx * sinY + dz * cosY);
          }

          vWork.y += modelDeltaY;
          vWork.applyMatrix4(hips.parentModelMatInv);

          dstVals[o] = vWork.x;
          dstVals[o + 1] = vWork.y;
          dstVals[o + 2] = vWork.z;
        }

        outTracks.push(
          new THREE.VectorKeyframeTrack(
            `${hips.bone.rawName}.position`,
            Array.from(times),
            Array.from(dstVals),
          ),
        );
        continue;
      }

      outTracks.push(track.clone());
    }

    // Bake all modified rotation bones (merging original sample timestamps + user keyframe timestamps + FPS grid)
    const qBase = new THREE.Quaternion();
    const qSampleA = new THREE.Quaternion();
    const qSampleB = new THREE.Quaternion();
    const qCombinedOffset = new THREE.Quaternion();

    modifiedBonesByRawName.forEach((bone, boneRawName) => {
      const srcTrack = sourceQuatTrackByBoneName.get(boneRawName) ?? null;
      const kfTrack = this.compiledKeyframeTracks.get(bone.key) ?? null;
      const isHipsWithPreYaw = Boolean(hips && bone.node === hips.bone.node && this.hasHipsPreYaw);

      // Build sorted deduplicated bake timestamps
      const timeCandidates: number[] = [];
      if (srcTrack && srcTrack.times.length > 0) {
        for (let i = 0; i < srcTrack.times.length; i++) {
          timeCandidates.push(srcTrack.times[i]);
        }
      } else {
        timeCandidates.push(0, duration);
      }

      if (kfTrack && kfTrack.keys.length > 0) {
        // Sample at full clip FPS + exact keyframe timestamps (plus tight pre-step pins in Step mode)
        const totalFrames = Math.max(1, Math.round(duration * safeFps));
        for (let f = 0; f <= totalFrames; f++) {
          timeCandidates.push(Math.min(duration, f / safeFps));
        }
        for (const k of kfTrack.keys) {
          const tk = Math.max(0, Math.min(duration, k.frame / safeFps));
          timeCandidates.push(tk);
          if (this.interpolationMode === 'step' && tk > 0.0004) {
            timeCandidates.push(tk - 0.0002);
          }
        }
      }

      timeCandidates.sort((a, b) => a - b);
      const bakeTimes: number[] = [];
      for (let i = 0; i < timeCandidates.length; i++) {
        const t = timeCandidates[i];
        if (bakeTimes.length === 0 || t - bakeTimes[bakeTimes.length - 1] > 5e-5) {
          bakeTimes.push(t);
        }
      }

      const dstVals = new Float32Array(bakeTimes.length * 4);

      for (let i = 0; i < bakeTimes.length; i++) {
        const t = bakeTimes[i];
        if (srcTrack) {
          sampleSourceQuatTrack(srcTrack, t, qBase, qSampleA, qSampleB);
        } else {
          qBase.copy(bone.bindLocalQuat);
        }

        if (isHipsWithPreYaw) {
          qBase.premultiply(this.hipsPreYawLocalQuat);
        }

        this.evaluateCombinedBoneLocalQuat(bone.key, t * safeFps, qCombinedOffset);
        if (!isNearIdentityQuat(qCombinedOffset)) {
          qBase.multiply(qCombinedOffset);
        }
        qBase.normalize();

        const o = i * 4;
        dstVals[o] = qBase.x;
        dstVals[o + 1] = qBase.y;
        dstVals[o + 2] = qBase.z;
        dstVals[o + 3] = qBase.w;
      }

      outTracks.push(
        enforceQuaternionTrackContinuity(
          new THREE.QuaternionKeyframeTrack(
            `${boneRawName}.quaternion`,
            bakeTimes,
            Array.from(dstVals),
          ),
        ),
      );
    });

    if (!handledHipsPosition && hips && this.hasHipsYOffset) {
      const pConst = hips.bone.bindLocalPos.clone().add(this.hipsLocalYDelta);
      outTracks.push(
        new THREE.VectorKeyframeTrack(
          `${hips.bone.rawName}.position`,
          [0, duration],
          [pConst.x, pConst.y, pConst.z, pConst.x, pConst.y, pConst.z],
        ),
      );
    }

    return new THREE.AnimationClip(
      bakedClipName || sourceClip.name || 'FixedClip',
      sourceClip.duration,
      outTracks,
    );
  }

  public async exportBakedGlbBuffer(
    cleanCharacterClone: THREE.Object3D,
    bakedClip: THREE.AnimationClip | null,
    mode: GlbExportMode,
    optimizeOpts: GlbOptimizeOptions = {
      enabled: true,
      maxTextureSize: 1024,
      jpegQuality: 0.85,
    },
  ): Promise<{ buffer: ArrayBuffer; stats: GlbExportStats }> {
    // Strictly reset skeleton hierarchy to pristine bind/rest pose (`position`, `quaternion`, `scale`)
    // BEFORE stripping SkinnedMeshes or running GLTFExporter so live animation frames never leak into rest pose!
    restoreHierarchyToCleanBindPose(cleanCharacterClone, this.binding);

    let exportRoot: THREE.Object3D;
    let savedSkinBytes = 0;
    let savedTexDownscaleEstimate = 0;

    if (mode === 'anim_only') {
      exportRoot = cloneSkeletonOnlyHierarchy(cleanCharacterClone);
    } else {
      cleanCharacterClone.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (m && 'wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = false;
          }
        }
      });
      exportRoot = cleanCharacterClone;

      if (optimizeOpts.enabled) {
        savedSkinBytes = packCloneSkinAttributesCoreGltf2(exportRoot);
        savedTexDownscaleEstimate = prepareCloneTexturesForOptimize(
          exportRoot,
          optimizeOpts.maxTextureSize,
        );
      }
    }

    let clipToExport = mode === 'char_only' ? null : bakedClip;
    if (clipToExport) {
      exportRoot.userData = {
        ...exportRoot.userData,
        animViewerBaked: {
          version: 1,
          mode,
        },
      };
    }

    exportRoot.updateMatrixWorld(true);

    let keyframesBefore = 0;
    let keyframesAfter = 0;
    let removedScaleTracks = 0;

    if (clipToExport) {
      if (optimizeOpts.enabled) {
        const pruned = pruneAnimationClipForExport(clipToExport, exportRoot);
        clipToExport = pruned.clip;
        keyframesBefore = pruned.keyframesBefore;
        keyframesAfter = pruned.keyframesAfter;
        removedScaleTracks = pruned.removedScaleTracks;
      } else {
        for (let i = 0; i < clipToExport.tracks.length; i++) {
          keyframesBefore += clipToExport.tracks[i].times.length;
        }
        keyframesAfter = keyframesBefore;
      }
    }

    const exportAnimations = clipToExport ? [clipToExport] : [];

    const exporter = new GLTFExporter();
    const result = await exporter.parseAsync(exportRoot, {
      binary: true,
      trs: true,
      onlyVisible: false,
      animations: exportAnimations,
    });

    if (!(result instanceof ArrayBuffer)) {
      throw new Error('GLTFExporter ikili (ArrayBuffer) çıktı üretmedi.');
    }

    let finalBuffer = result;
    let texturesRepacked = 0;
    let jpegTextures = 0;
    let pngTextures = 0;
    let nonImageAndNewBytes = result.byteLength;
    let rawPngEstimateBytes = result.byteLength;

    if (optimizeOpts.enabled && mode !== 'anim_only') {
      const repacked = await repackGlbBinaryImages(
        result,
        optimizeOpts.maxTextureSize,
        optimizeOpts.jpegQuality ?? 0.85,
      );
      finalBuffer = repacked.buffer;
      texturesRepacked = repacked.texturesRepacked;
      jpegTextures = repacked.jpegTextures;
      pngTextures = repacked.pngTextures;
      nonImageAndNewBytes = finalBuffer.byteLength - repacked.newImgByteTotal;
      rawPngEstimateBytes = repacked.estimatedSourceBytes;
    }

    const savedKfBytes = Math.max(0, keyframesBefore - keyframesAfter) * 20;
    const baseWithoutImgs = Math.max(0, nonImageAndNewBytes);
    const unoptimizedImgBase =
      savedTexDownscaleEstimate > 0
        ? savedTexDownscaleEstimate
        : Math.max(0, rawPngEstimateBytes - baseWithoutImgs);
    const unoptimizedByteEstimate = optimizeOpts.enabled
      ? Math.max(
          finalBuffer.byteLength,
          baseWithoutImgs + unoptimizedImgBase + savedSkinBytes + savedKfBytes,
        )
      : finalBuffer.byteLength;

    return {
      buffer: finalBuffer,
      stats: {
        byteLength: finalBuffer.byteLength,
        unoptimizedByteEstimate,
        optimized: optimizeOpts.enabled,
        texturesRepacked,
        jpegTextures,
        pngTextures,
        keyframesBefore,
        keyframesAfter,
        removedScaleTracks,
      },
    };
  }

  /** Serializes BOTH `global` and `keyframes` offset maps + optional `proportionIk` config into clean JSON. */
  public toCleanJsonObject(meta: {
    clipName: string;
    fileName: string;
    characterName: string;
    inPlace: boolean;
    fps: number;
    proportionIk?: ProportionIkSettings;
    clavicleDampening?: boolean;
  }): Record<string, unknown> {
    const globalBonesOut: Record<string, unknown> = {};
    for (const key of Array.from(this.globalOffsets.keys()).sort()) {
      const angles = this.globalOffsets.get(key);
      if (!angles || !isNonZeroEuler(angles)) continue;
      const bound =
        this.binding?.bonesByKey.get(key) ??
        this.binding?.bonesByRawName.get(key);

      const entryObj: Record<string, unknown> = {
        pitchDeg: +angles.pitchDeg.toFixed(2),
        yawDeg: +angles.yawDeg.toFixed(2),
        rollDeg: +angles.rollDeg.toFixed(2),
      };
      if (bound) {
        const q = computeLocalBoneOffsetQuaternion(bound, angles);
        entryObj.boneName = bound.rawName;
        entryObj.localQuaternion = [
          +q.x.toFixed(6),
          +q.y.toFixed(6),
          +q.z.toFixed(6),
          +q.w.toFixed(6),
        ];
      }
      globalBonesOut[key] = entryObj;
    }

    const keyframeBonesOut: Record<string, unknown> = {};
    for (const key of Array.from(this.keyframeOffsets.keys()).sort()) {
      const list = this.keyframeOffsets.get(key);
      if (!list || list.length === 0) continue;
      const bound =
        this.binding?.bonesByKey.get(key) ??
        this.binding?.bonesByRawName.get(key);

      keyframeBonesOut[key] = {
        boneName: bound?.rawName ?? key,
        keyframes: list.map((k) => ({
          frame: k.frame,
          rx: +k.rx.toFixed(2),
          ry: +k.ry.toFixed(2),
          rz: +k.rz.toFixed(2),
        })),
      };
    }

    const globalSection: Record<string, unknown> = {
      bones: globalBonesOut,
    };
    if (this.armClearanceDeg > EPS) {
      globalSection.armClearanceDeg = +this.armClearanceDeg.toFixed(2);
    }
    if (isNonZeroHipsRoot(this.hipsRoot)) {
      globalSection.hips = {
        offsetYMeters: +this.hipsRoot.offsetYMeters.toFixed(3),
        yawDeg: +this.hipsRoot.yawDeg.toFixed(2),
      };
    }

    const outJson: Record<string, unknown> = {
      clip: meta.clipName,
      sourceFile: meta.fileName,
      character: meta.characterName,
      inPlace: meta.inPlace,
      fps: meta.fps,
      global: globalSection,
      keyframes: {
        interpolationMode: this.interpolationMode,
        bones: keyframeBonesOut,
      },
    };

    if (meta.proportionIk) {
      outJson.proportionIk = {
        preset: meta.proportionIk.preset,
        torsoHeadCollisionIk: meta.proportionIk.torsoHeadCollisionIk,
        capsuleMarginCm: +meta.proportionIk.capsuleMarginCm.toFixed(2),
        footGroundIk: meta.proportionIk.footGroundIk,
        jointStrainLimitPct: Math.round(meta.proportionIk.jointStrainLimitPct),
        clavicleDampening: meta.clavicleDampening ?? true,
      };
    }

    return outJson;
  }
}

/**
 * Restores `root` to its true upright bind/rest pose (`position`, `quaternion`, `scale`) and updates `matrixWorld`:
 * 1. Runs `skeleton.pose()` across all `SkinnedMesh` skeletons while validating upright posture (guarding FBX Z-bindMatrix assets).
 * 2. When `root` has no `SkinnedMesh` (e.g. skinless native skeleton) and `fallbackBinding` matches `root`'s hierarchy,
 *    explicitly restores `bindLocalPos`, `bindLocalQuat`, and `bindLocalScale` from `fallbackBinding`.
 * 3. Normalizes bone quaternions and cleans float32 near-unit scale drift (`|s - 1| < 1e-5 -> 1`).
 */
export function restoreHierarchyToCleanBindPose(
  root: THREE.Object3D,
  fallbackBinding?: RigFixerBinding | null,
): void {
  const snapshots: Array<{
    node: THREE.Object3D;
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    scale: THREE.Vector3;
  }> = [];
  const skinnedList: THREE.SkinnedMesh[] = [];

  root.traverse((obj) => {
    const sk = obj as THREE.SkinnedMesh;
    if (sk.isSkinnedMesh && sk.skeleton) {
      skinnedList.push(sk);
    }
    if (obj !== root && !(obj as THREE.Mesh).isMesh) {
      snapshots.push({
        node: obj,
        pos: obj.position.clone(),
        quat: obj.quaternion.clone(),
        scale: obj.scale.clone(),
      });
    }
  });

  let appliedSkinnedPose = false;
  if (skinnedList.length > 0) {
    root.updateMatrixWorld(true);
    for (let i = 0; i < skinnedList.length; i++) {
      skinnedList[i].skeleton.pose();
    }
    root.updateMatrixWorld(true);

    let hipsObj: THREE.Object3D | null = null;
    let headObj: THREE.Object3D | null = null;
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || !obj.name) return;
      const k = normalizeBoneKey(obj.name);
      if (k === 'hips' && !hipsObj) hipsObj = obj;
      if ((k === 'head' || k === 'spine2') && !headObj) headObj = obj;
    });

    let uprightOk = true;
    if (hipsObj && headObj) {
      const pHips = (hipsObj as THREE.Object3D).getWorldPosition(new THREE.Vector3());
      const pHead = (headObj as THREE.Object3D).getWorldPosition(new THREE.Vector3());
      const dy = pHead.y - pHips.y;
      const dz = Math.abs(pHead.z - pHips.z);
      uprightOk = dy > 0.04 && dy > dz * 1.15;
    }

    if (uprightOk) {
      appliedSkinnedPose = true;
    } else {
      for (let i = 0; i < snapshots.length; i++) {
        const s = snapshots[i];
        s.node.position.copy(s.pos);
        s.node.quaternion.copy(s.quat);
        s.node.scale.copy(s.scale);
      }
      root.updateMatrixWorld(true);
    }
  }

  if (!appliedSkinnedPose && fallbackBinding && fallbackBinding.bonesList.length > 0) {
    const nodesByRaw = new Map<string, THREE.Object3D>();
    root.traverse((obj) => {
      if (obj !== root && !(obj as THREE.Mesh).isMesh && obj.name && !nodesByRaw.has(obj.name)) {
        nodesByRaw.set(obj.name, obj);
      }
    });
    let matchedCount = 0;
    for (let i = 0; i < fallbackBinding.bonesList.length; i++) {
      if (nodesByRaw.has(fallbackBinding.bonesList[i].rawName)) {
        matchedCount += 1;
      }
    }
    if (matchedCount >= Math.min(4, fallbackBinding.bonesList.length)) {
      for (let i = 0; i < fallbackBinding.bonesList.length; i++) {
        const b = fallbackBinding.bonesList[i];
        const dst = nodesByRaw.get(b.rawName);
        if (dst) {
          dst.position.copy(b.bindLocalPos);
          dst.quaternion.copy(b.bindLocalQuat);
          dst.scale.copy(b.bindLocalScale);
        }
      }
    }
  }

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) return;
    const qLen = obj.quaternion.length();
    if (qLen > 1e-8 && Math.abs(qLen - 1) > 1e-6) {
      obj.quaternion.normalize();
    }
    if (
      Math.abs(obj.scale.x - 1) < 1e-5 &&
      Math.abs(obj.scale.y - 1) < 1e-5 &&
      Math.abs(obj.scale.z - 1) < 1e-5
    ) {
      obj.scale.set(1, 1, 1);
    }
  });

  root.updateMatrixWorld(true);
}

const EXPORT_INTERNAL_HELPER_RE =
  /^(__DebugProtectionCapsules|__BoneGizmoProxy|__JointDots|__ReferencePropGroup)/i;

function isRenderableOrDebugNode(obj: THREE.Object3D): boolean {
  if (EXPORT_INTERNAL_HELPER_RE.test(obj.name || '')) return true;
  return Boolean(
    (obj as THREE.Mesh).isMesh ||
      (obj as THREE.Light).isLight ||
      (obj as THREE.Camera).isCamera ||
      (obj as THREE.Line).isLine ||
      (obj as THREE.Points).isPoints ||
      (obj as THREE.Sprite).isSprite,
  );
}

function cloneSkeletonOnlyHierarchy(sourceRoot: THREE.Object3D): THREE.Scene {
  const hasNonRenderableDescendant = (obj: THREE.Object3D): boolean => {
    if (EXPORT_INTERNAL_HELPER_RE.test(obj.name || '')) return false;
    for (let i = 0; i < obj.children.length; i++) {
      const c = obj.children[i];
      const isRend = isRenderableOrDebugNode(c);
      if (!isRend || hasNonRenderableDescendant(c)) return true;
    }
    return false;
  };

  const cloneNode = (src: THREE.Object3D): THREE.Object3D | null => {
    if (EXPORT_INTERNAL_HELPER_RE.test(src.name || '')) {
      return null;
    }
    const isRend = isRenderableOrDebugNode(src);
    if (isRend && !hasNonRenderableDescendant(src)) {
      return null;
    }

    const dst = new THREE.Object3D();
    dst.name = src.name;
    dst.position.copy(src.position);
    dst.quaternion.copy(src.quaternion).normalize();
    dst.scale.copy(src.scale);

    for (let i = 0; i < src.children.length; i++) {
      const childClone = cloneNode(src.children[i]);
      if (childClone) dst.add(childClone);
    }
    return dst;
  };

  const outScene = new THREE.Scene();
  outScene.name = sourceRoot.name || 'Scene';

  const rootHasNonIdentityTrs =
    sourceRoot.position.lengthSq() > 1e-10 ||
    1 - Math.abs(sourceRoot.quaternion.w) > 1e-6 ||
    Math.abs(sourceRoot.scale.x - 1) > 1e-5 ||
    Math.abs(sourceRoot.scale.y - 1) > 1e-5 ||
    Math.abs(sourceRoot.scale.z - 1) > 1e-5;

  const targetContainer: THREE.Object3D = rootHasNonIdentityTrs
    ? (() => {
        const carrier = new THREE.Object3D();
        carrier.name = sourceRoot.name || 'ArmatureRoot';
        carrier.position.copy(sourceRoot.position);
        carrier.quaternion.copy(sourceRoot.quaternion).normalize();
        carrier.scale.copy(sourceRoot.scale);
        outScene.add(carrier);
        return carrier;
      })()
    : outScene;

  for (let i = 0; i < sourceRoot.children.length; i++) {
    const child = cloneNode(sourceRoot.children[i]);
    if (child) targetContainer.add(child);
  }
  outScene.updateMatrixWorld(true);
  return outScene;
}

// ================= SMART .GLB SIZE OPTIMIZER (TEXTURES + CORE SKIN + KEYFRAME PRUNING) =================

const MATERIAL_TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
  'clearcoatMap',
  'clearcoatRoughnessMap',
  'clearcoatNormalMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularIntensityMap',
  'specularColorMap',
  'transmissionMap',
  'thicknessMap',
  'iridescenceMap',
  'anisotropyMap',
] as const;

/**
 * Packs `JOINTS_0` (`Uint8Array` when max joint <= 255) and `WEIGHTS_0` (`Uint16Array` normalized, exact sum = 65535)
 * strictly using 100% Core glTF 2.0 Specification types (zero extensions required; opens natively in Blender, Unity, Unreal, Three.js).
 * Operates ONLY on the disposable `exportRoot` clone.
 */
function packCloneSkinAttributesCoreGltf2(exportRoot: THREE.Object3D): number {
  let savedBytes = 0;

  exportRoot.traverse((obj) => {
    const sk = obj as THREE.SkinnedMesh;
    if (!sk.isSkinnedMesh || !sk.geometry) return;
    const geo = sk.geometry;

    const siAttr = geo.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
    const swAttr = geo.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    if (!siAttr || !swAttr || siAttr.itemSize !== 4 || swAttr.itemSize !== 4) return;

    const vCount = siAttr.count;

    // 1. Pack JOINTS_0 from Uint16 (8B/vert) -> Uint8 (4B/vert) when max bone index <= 255
    if (!(siAttr.array instanceof Uint8Array)) {
      let maxJoint = 0;
      for (let i = 0; i < siAttr.array.length; i++) {
        if (siAttr.array[i] > maxJoint) maxJoint = siAttr.array[i];
      }
      if (maxJoint <= 255) {
        const u8 = new Uint8Array(vCount * 4);
        for (let i = 0; i < u8.length; i++) {
          u8[i] = Math.max(0, Math.min(255, Math.round(siAttr.array[i])));
        }
        savedBytes += Math.max(0, siAttr.array.byteLength - u8.byteLength);
        geo.setAttribute('skinIndex', new THREE.BufferAttribute(u8, 4, false));
      }
    }

    // 2. Pack WEIGHTS_0 from Float32 (16B/vert) -> Uint16 normalized (8B/vert, exact sum = 65535 per vertex)
    if (swAttr.array instanceof Float32Array) {
      const f32 = swAttr.array;
      const u16 = new Uint16Array(vCount * 4);

      for (let v = 0; v < vCount; v++) {
        const o = v * 4;
        const w0 = Math.max(0, f32[o]);
        const w1 = Math.max(0, f32[o + 1]);
        const w2 = Math.max(0, f32[o + 2]);
        const w3 = Math.max(0, f32[o + 3]);
        const sum = w0 + w1 + w2 + w3;

        if (sum <= 1e-7) {
          u16[o] = 65535;
          u16[o + 1] = 0;
          u16[o + 2] = 0;
          u16[o + 3] = 0;
          continue;
        }

        const n0 = w0 / sum;
        const n1 = w1 / sum;
        const n2 = w2 / sum;
        const n3 = w3 / sum;
        const norms = [n0, n1, n2, n3];

        let domK = 0;
        for (let k = 1; k < 4; k++) {
          if (norms[k] > norms[domK]) domK = k;
        }

        let secSum = 0;
        for (let k = 0; k < 4; k++) {
          if (k === domK) continue;
          const q = Math.max(0, Math.min(65535, Math.round(norms[k] * 65535)));
          u16[o + k] = q;
          secSum += q;
        }
        u16[o + domK] = Math.max(0, 65535 - secSum);
      }

      savedBytes += Math.max(0, f32.byteLength - u16.byteLength);
      geo.setAttribute('skinWeight', new THREE.BufferAttribute(u16, 4, true));
    }
  });

  return savedBytes;
}

function measureDrawableSize(
  img: unknown,
): { width: number; height: number; drawable: CanvasImageSource } | null {
  if (!img || typeof img !== 'object') return null;
  const anyImg = img as {
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
    width?: number;
    height?: number;
  };
  const w = anyImg.naturalWidth || anyImg.videoWidth || anyImg.width || 0;
  const h = anyImg.naturalHeight || anyImg.videoHeight || anyImg.height || 0;
  if (w <= 0 || h <= 0) return null;

  const isDrawable =
    (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement) ||
    (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) ||
    (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) ||
    (typeof OffscreenCanvas !== 'undefined' && img instanceof OffscreenCanvas);

  if (!isDrawable) return null;
  return { width: w, height: h, drawable: img as CanvasImageSource };
}

/**
 * Clones and aspect-ratio-downscales textures strictly on the temporary `exportRoot` clone
 * so the live 3D viewport's `THREE.Texture` instances and GPU sources are NEVER mutated.
 */
function prepareCloneTexturesForOptimize(
  exportRoot: THREE.Object3D,
  maxTextureSize: GlbTextureMaxSize,
): number {
  const texCloneMap = new Map<THREE.Texture, THREE.Texture>();
  const maxDim = maxTextureSize === 'original' ? Infinity : maxTextureSize;
  let estimatedDownscaleSavedBytes = 0;

  exportRoot.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

    for (const mat of mats) {
      if (!mat) continue;
      const matRec = mat as unknown as Record<string, unknown>;

      for (const slot of MATERIAL_TEXTURE_SLOTS) {
        const origTex = matRec[slot] as THREE.Texture | null | undefined;
        if (!origTex || !origTex.isTexture) continue;

        let cloned = texCloneMap.get(origTex);
        if (!cloned) {
          cloned = origTex.clone();
          const measured = measureDrawableSize(origTex.image);

          if (measured && Math.max(measured.width, measured.height) > maxDim) {
            const scale = maxDim / Math.max(measured.width, measured.height);
            const dstW = Math.max(1, Math.round(measured.width * scale));
            const dstH = Math.max(1, Math.round(measured.height * scale));

            const canvas = document.createElement('canvas');
            canvas.width = dstW;
            canvas.height = dstH;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(measured.drawable, 0, 0, dstW, dstH);
              cloned.source = new THREE.Source(canvas);
            }
          }

          const origMime = String(origTex.userData?.mimeType || '');
          const origPixels = measured ? measured.width * measured.height : 0;
          if (origMime === 'image/jpeg' && origPixels > 0) {
            estimatedDownscaleSavedBytes += Math.round(origPixels * 0.125);
          }

          // Request lossless intermediate PNG from GLTFExporter so repackGlbBinaryImages
          // encodes once cleanly to JPEG (quality: 0.85) or PNG without double-JPEG artifacts!
          cloned.userData = {
            ...origTex.userData,
            mimeType: 'image/png',
          };
          texCloneMap.set(origTex, cloned);
        }

        matRec[slot] = cloned;
      }
    }
  });

  return estimatedDownscaleSavedBytes;
}

function encodeCanvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/jpeg' | 'image/png',
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`Canvas toBlob failed for ${mimeType}`));
      },
      mimeType,
      quality,
    );
  });
}

async function decodeImageBytesToCanvas(
  bytes: Uint8Array,
  mimeType: string,
  maxDim: number,
): Promise<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; srcPixels: number } | null> {
  const safeSlice = bytes.slice();
  const blob = new Blob([safeSlice.buffer], { type: mimeType || 'image/png' });
  let srcW = 0;
  let srcH = 0;
  let drawable: CanvasImageSource | null = null;
  let bitmapToClose: ImageBitmap | null = null;

  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      srcW = bmp.width;
      srcH = bmp.height;
      drawable = bmp;
      bitmapToClose = bmp;
    } catch {
      drawable = null;
    }
  }

  if (!drawable) {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = url;
      });
      srcW = img.naturalWidth || img.width;
      srcH = img.naturalHeight || img.height;
      drawable = img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  if (!drawable || srcW <= 0 || srcH <= 0) {
    bitmapToClose?.close();
    return null;
  }

  const scale = Math.max(srcW, srcH) > maxDim ? maxDim / Math.max(srcW, srcH) : 1;
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmapToClose?.close();
    return null;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(drawable, 0, 0, dstW, dstH);
  bitmapToClose?.close();

  return { canvas, ctx, srcPixels: srcW * srcH };
}

/**
 * Post-processes embedded `gltf.images` inside a binary `.glb` buffer:
 * - Scales any merged/remaining textures exceeding `maxTextureSize` while preserving aspect ratio,
 * - Detects actual alpha channel usage (`alpha < 250` on alpha-capable slots) -> keeps resized PNG for transparent textures,
 * - Encodes opaque textures as standard glTF 2.0 `image/jpeg` (`quality: 0.85`),
 * - Rebuilds 4-byte-aligned glTF 2.0 `bufferViews` and `BIN` + `JSON` chunks cleanly.
 */
async function repackGlbBinaryImages(
  glbBuffer: ArrayBuffer,
  maxTextureSize: GlbTextureMaxSize,
  jpegQuality = 0.85,
): Promise<{
  buffer: ArrayBuffer;
  texturesRepacked: number;
  jpegTextures: number;
  pngTextures: number;
  newImgByteTotal: number;
  estimatedSourceBytes: number;
}> {
  if (glbBuffer.byteLength < 28) {
    return {
      buffer: glbBuffer,
      texturesRepacked: 0,
      jpegTextures: 0,
      pngTextures: 0,
      newImgByteTotal: 0,
      estimatedSourceBytes: glbBuffer.byteLength,
    };
  }

  const view = new DataView(glbBuffer);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const jsonChunkLen = view.getUint32(12, true);
  const jsonChunkType = view.getUint32(16, true);

  if (magic !== 0x46546c67 || version !== 2 || jsonChunkType !== 0x4e4f534a) {
    return {
      buffer: glbBuffer,
      texturesRepacked: 0,
      jpegTextures: 0,
      pngTextures: 0,
      newImgByteTotal: 0,
      estimatedSourceBytes: glbBuffer.byteLength,
    };
  }

  const binHeaderOffset = 20 + jsonChunkLen;
  if (binHeaderOffset + 8 > glbBuffer.byteLength) {
    return {
      buffer: glbBuffer,
      texturesRepacked: 0,
      jpegTextures: 0,
      pngTextures: 0,
      newImgByteTotal: 0,
      estimatedSourceBytes: glbBuffer.byteLength,
    };
  }

  const binChunkLen = view.getUint32(binHeaderOffset, true);
  const binChunkType = view.getUint32(binHeaderOffset + 4, true);
  if (binChunkType !== 0x004e4942) {
    return {
      buffer: glbBuffer,
      texturesRepacked: 0,
      jpegTextures: 0,
      pngTextures: 0,
      newImgByteTotal: 0,
      estimatedSourceBytes: glbBuffer.byteLength,
    };
  }

  const jsonBytes = new Uint8Array(glbBuffer, 20, jsonChunkLen);
  const gltf = JSON.parse(new TextDecoder().decode(jsonBytes)) as {
    buffers?: Array<{ byteLength: number }>;
    bufferViews?: Array<{
      buffer: number;
      byteOffset?: number;
      byteLength: number;
      byteStride?: number;
      target?: number;
    }>;
    images?: Array<{ bufferView?: number; mimeType?: string; name?: string }>;
    textures?: Array<{ source?: number }>;
    materials?: Array<{
      alphaMode?: string;
      pbrMetallicRoughness?: {
        baseColorTexture?: { index: number };
      };
    }>;
  };

  const images = gltf.images ?? [];
  const bufferViews = gltf.bufferViews ?? [];
  if (images.length === 0 || bufferViews.length === 0) {
    return {
      buffer: glbBuffer,
      texturesRepacked: 0,
      jpegTextures: 0,
      pngTextures: 0,
      newImgByteTotal: 0,
      estimatedSourceBytes: glbBuffer.byteLength,
    };
  }

  // Identify which image indices are referenced as baseColorTexture on MASK or BLEND materials
  const alphaMaterialImageIndices = new Set<number>();
  const textures = gltf.textures ?? [];
  for (const mat of gltf.materials ?? []) {
    if (mat.alphaMode === 'BLEND' || mat.alphaMode === 'MASK') {
      const texIdx = mat.pbrMetallicRoughness?.baseColorTexture?.index;
      if (texIdx !== undefined && textures[texIdx]?.source !== undefined) {
        alphaMaterialImageIndices.add(textures[texIdx].source!);
      }
    }
  }

  const origBin = new Uint8Array(glbBuffer, binHeaderOffset + 8, binChunkLen);
  const maxDim = maxTextureSize === 'original' ? Infinity : maxTextureSize;
  const replacementByBv = new Map<number, Uint8Array>();

  let texturesRepacked = 0;
  let jpegTextures = 0;
  let pngTextures = 0;
  let rawPngByteTotal = 0;
  let newImgByteTotal = 0;

  for (let imgIdx = 0; imgIdx < images.length; imgIdx++) {
    const imgDef = images[imgIdx];
    const bvIdx = imgDef.bufferView;
    if (bvIdx === undefined || !bufferViews[bvIdx]) continue;
    const bv = bufferViews[bvIdx];
    const byteOff = bv.byteOffset ?? 0;
    const srcSlice = origBin.subarray(byteOff, byteOff + bv.byteLength);
    rawPngByteTotal += srcSlice.byteLength;

    const decoded = await decodeImageBytesToCanvas(
      srcSlice,
      imgDef.mimeType || 'image/png',
      maxDim,
    );
    if (!decoded) continue;

    const { canvas, ctx } = decoded;
    const pixelData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let hasTransparentPixels = false;
    for (let p = 3; p < pixelData.length; p += 4) {
      if (pixelData[p] < 250) {
        hasTransparentPixels = true;
        break;
      }
    }

    const keepPng = hasTransparentPixels || alphaMaterialImageIndices.has(imgIdx);
    const targetMime: 'image/png' | 'image/jpeg' = keepPng ? 'image/png' : 'image/jpeg';
    const outBlob = await encodeCanvasToBlob(
      canvas,
      targetMime,
      keepPng ? undefined : jpegQuality,
    );
    const outBytes = new Uint8Array(await outBlob.arrayBuffer());

    replacementByBv.set(bvIdx, outBytes);
    imgDef.mimeType = targetMime;
    texturesRepacked += 1;
    if (keepPng) pngTextures += 1;
    else jpegTextures += 1;
    newImgByteTotal += outBytes.byteLength;
  }

  if (replacementByBv.size === 0) {
    return {
      buffer: glbBuffer,
      texturesRepacked: 0,
      jpegTextures: 0,
      pngTextures: 0,
      newImgByteTotal: 0,
      estimatedSourceBytes: glbBuffer.byteLength,
    };
  }

  // Rebuild 4-byte-aligned binary chunk across all bufferViews
  const chunks: Uint8Array[] = new Array(bufferViews.length);
  let totalBinBytes = 0;

  for (let v = 0; v < bufferViews.length; v++) {
    const bv = bufferViews[v];
    const rep = replacementByBv.get(v);
    const slice = rep
      ? rep
      : origBin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);

    chunks[v] = slice;
    bv.byteOffset = totalBinBytes;
    bv.byteLength = slice.byteLength;
    totalBinBytes += Math.ceil(slice.byteLength / 4) * 4;
  }

  if (gltf.buffers && gltf.buffers.length > 0) {
    gltf.buffers[0].byteLength = totalBinBytes;
  }

  const newBinBytes = new Uint8Array(totalBinBytes);
  for (let v = 0; v < bufferViews.length; v++) {
    newBinBytes.set(chunks[v], bufferViews[v].byteOffset ?? 0);
  }

  const rawJsonOut = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedJsonLen = Math.ceil(rawJsonOut.byteLength / 4) * 4;
  const paddedJsonBytes = new Uint8Array(paddedJsonLen);
  paddedJsonBytes.fill(0x20); // glTF 2.0 JSON chunk padding = ASCII space
  paddedJsonBytes.set(rawJsonOut, 0);

  const totalGlbLength = 12 + 8 + paddedJsonLen + 8 + totalBinBytes;
  const outGlb = new ArrayBuffer(totalGlbLength);
  const outView = new DataView(outGlb);
  const outU8 = new Uint8Array(outGlb);

  // 12-byte GLB header
  outView.setUint32(0, 0x46546c67, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalGlbLength, true);

  // Chunk 0: JSON
  outView.setUint32(12, paddedJsonLen, true);
  outView.setUint32(16, 0x4e4f534a, true);
  outU8.set(paddedJsonBytes, 20);

  // Chunk 1: BIN
  const outBinHeaderOff = 20 + paddedJsonLen;
  outView.setUint32(outBinHeaderOff, totalBinBytes, true);
  outView.setUint32(outBinHeaderOff + 4, 0x004e4942, true);
  outU8.set(newBinBytes, outBinHeaderOff + 8);

  return {
    buffer: outGlb,
    texturesRepacked,
    jpegTextures,
    pngTextures,
    newImgByteTotal,
    estimatedSourceBytes:
      glbBuffer.byteLength - newImgByteTotal + Math.max(rawPngByteTotal, newImgByteTotal),
  };
}

/**
 * Antipodal-Safe Smart AnimationClip Keyframe Pruner:
 * 1. Strips unchanging redundant `.scale` tracks (preserving dynamic scale animations if any exist).
 * 2. Aligns consecutive quaternions into a consistent hemisphere (`dot(q0, q1) < 0 -> -q1`) and runs
 *    Ramer–Douglas–Peucker (RDP) pruning using true angular SLERP + glTF-NLERP error
 *    (`2 * acos(clamp(|dot(qInterp, qActual)|, 0, 1)) < quatAngleEpsRad`, `<= 0.002 rad ≈ 0.11°`).
 * 3. NEVER deletes constant-offset bone tracks (tracks whose rotation differs from rest-pose but remains
 *    constant over the clip); guarantees at least 2 keyframes (`t = 0` and `t = duration`).
 */
export function pruneAnimationClipForExport(
  sourceClip: THREE.AnimationClip,
  exportRoot?: THREE.Object3D | null,
  quatAngleEpsRad = 0.001,
  posErrorEps = 0.0005,
): {
  clip: THREE.AnimationClip;
  keyframesBefore: number;
  keyframesAfter: number;
  removedScaleTracks: number;
} {
  let keyframesBefore = 0;
  let keyframesAfter = 0;
  let removedScaleTracks = 0;

  const effectiveQuatTolRad = Math.min(0.002, Math.max(1e-5, quatAngleEpsRad));
  const safeDuration = Math.max(sourceClip.duration, 1 / 30);

  const nodeScaleByName = new Map<string, THREE.Vector3>();
  if (exportRoot) {
    exportRoot.traverse((o) => {
      if (o.name && !nodeScaleByName.has(o.name)) {
        nodeScaleByName.set(o.name, o.scale);
      }
    });
  }

  const prunedTracks: THREE.KeyframeTrack[] = [];
  const qStart = new THREE.Quaternion();
  const qEnd = new THREE.Quaternion();
  const qSlerp = new THREE.Quaternion();

  for (let tIdx = 0; tIdx < sourceClip.tracks.length; tIdx++) {
    const track = sourceClip.tracks[tIdx];
    const times = track.times;
    const values = track.values;
    const nFrames = times.length;
    keyframesBefore += nFrames;

    const dot = track.name.lastIndexOf('.');
    const rawNode = dot >= 0 ? track.name.slice(0, dot) : track.name;
    const leafNode = extractLeafNodeName(rawNode);
    const prop = dot >= 0 ? track.name.slice(dot + 1) : '';
    const itemSize = track.getValueSize();

    // 1. Strip unchanging `.scale` tracks that match identity (1,1,1) or the target node's resting scale
    if (prop === 'scale' && itemSize === 3) {
      if (nFrames === 0) {
        removedScaleTracks += 1;
        continue;
      }
      const s0x = values[0];
      const s0y = values[1];
      const s0z = values[2];
      let isConstantScale = true;
      for (let k = 1; k < nFrames; k++) {
        const o = k * 3;
        if (
          Math.abs(values[o] - s0x) > 1e-4 ||
          Math.abs(values[o + 1] - s0y) > 1e-4 ||
          Math.abs(values[o + 2] - s0z) > 1e-4
        ) {
          isConstantScale = false;
          break;
        }
      }
      if (isConstantScale) {
        const nodeScale =
          nodeScaleByName.get(rawNode) ?? nodeScaleByName.get(leafNode);
        const matchesNodeOrUnit = nodeScale
          ? Math.abs(s0x - nodeScale.x) < 5e-4 &&
            Math.abs(s0y - nodeScale.y) < 5e-4 &&
            Math.abs(s0z - nodeScale.z) < 5e-4
          : Math.abs(s0x - 1) < 5e-4 &&
            Math.abs(s0y - 1) < 5e-4 &&
            Math.abs(s0z - 1) < 5e-4;
        if (matchesNodeOrUnit) {
          removedScaleTracks += 1;
          continue;
        }
      }
    }

    if (nFrames === 0 || (itemSize !== 3 && itemSize !== 4)) {
      if (nFrames > 0) {
        prunedTracks.push(track.clone());
        keyframesAfter += nFrames;
      }
      continue;
    }

    if (prop === 'quaternion' && itemSize === 4) {
      // Step A: Unit-normalize and align consecutive quaternions into the same hemisphere (`dot(q0, q1) < 0 -> -q1`)
      const qVals = new Float32Array(nFrames * 4);
      for (let k = 0; k < nFrames; k++) {
        const o = k * 4;
        let x = values[o];
        let y = values[o + 1];
        let z = values[o + 2];
        let w = values[o + 3];
        const len = Math.hypot(x, y, z, w);
        if (len > 1e-8) {
          x /= len;
          y /= len;
          z /= len;
          w /= len;
        } else {
          x = 0;
          y = 0;
          z = 0;
          w = 1;
        }
        if (k > 0) {
          const p = (k - 1) * 4;
          if (x * qVals[p] + y * qVals[p + 1] + z * qVals[p + 2] + w * qVals[p + 3] < 0) {
            x = -x;
            y = -y;
            z = -z;
            w = -w;
          }
        }
        qVals[o] = x;
        qVals[o + 1] = y;
        qVals[o + 2] = z;
        qVals[o + 3] = w;
      }

      // Step B: Never drop constant-offset tracks; guarantee at least 2 keyframes (`t = 0` and `t = duration`)
      if (nFrames === 1) {
        const tEnd = Math.max(times[0] + 1e-4, safeDuration);
        const outTimes = new Float32Array([0, tEnd]);
        const outVals = new Float32Array([
          qVals[0], qVals[1], qVals[2], qVals[3],
          qVals[0], qVals[1], qVals[2], qVals[3],
        ]);
        prunedTracks.push(new THREE.QuaternionKeyframeTrack(track.name, outTimes, outVals));
        keyframesAfter += 2;
        continue;
      }

      if (nFrames === 2) {
        const dot01 = Math.min(
          1,
          Math.max(
            0,
            Math.abs(
              qVals[0] * qVals[4] +
                qVals[1] * qVals[5] +
                qVals[2] * qVals[6] +
                qVals[3] * qVals[7],
            ),
          ),
        );
        const isConstPair = 2 * Math.acos(dot01) < 1e-4;
        const outTimes = isConstPair
          ? new Float32Array([Math.min(0, times[0]), Math.max(times[1], safeDuration)])
          : new Float32Array([times[0], times[1]]);
        prunedTracks.push(new THREE.QuaternionKeyframeTrack(track.name, outTimes, qVals));
        keyframesAfter += 2;
        continue;
      }

      // Step C: Antipodal-safe RDP pruning using true angular difference `2 * acos(clamp(|dot(qInterp, qActual)|, 0, 1))`
      const keep = new Uint8Array(nFrames);
      keep[0] = 1;
      keep[nFrames - 1] = 1;

      const stack: Array<[number, number]> = [[0, nFrames - 1]];
      while (stack.length > 0) {
        const [i0, i1] = stack.pop()!;
        if (i1 - i0 < 2) continue;

        const t0 = times[i0];
        const span = times[i1] - t0;
        const o0 = i0 * 4;
        const o1 = i1 * 4;
        qStart.set(qVals[o0], qVals[o0 + 1], qVals[o0 + 2], qVals[o0 + 3]);
        qEnd.set(qVals[o1], qVals[o1 + 1], qVals[o1 + 2], qVals[o1 + 3]);

        // Split spans exceeding 90° (`cos(45°) = 0.70710678`) or negative hemisphere wrap after >180° continuous turn
        const spanDot =
          qStart.x * qEnd.x + qStart.y * qEnd.y + qStart.z * qEnd.z + qStart.w * qEnd.w;

        let maxErrRad = -1;
        let worstIdx = -1;

        if (spanDot < 0.70710678) {
          worstIdx = (i0 + i1) >> 1;
          maxErrRad = Math.PI;
        } else {
          for (let k = i0 + 1; k < i1; k++) {
            const alpha = span > 1e-8 ? (times[k] - t0) / span : 0;
            qSlerp.slerpQuaternions(qStart, qEnd, alpha);

            const ok = k * 4;
            const ax = qVals[ok];
            const ay = qVals[ok + 1];
            const az = qVals[ok + 2];
            const aw = qVals[ok + 3];

            const dotSlerp = Math.min(
              1,
              Math.max(
                0,
                Math.abs(
                  qSlerp.x * ax + qSlerp.y * ay + qSlerp.z * az + qSlerp.w * aw,
                ),
              ),
            );
            const slerpErrRad = 2 * Math.acos(dotSlerp);

            // Also verify glTF 2.0 LINEAR sampler NLERP angular accuracy
            let nlx = qStart.x + (qEnd.x - qStart.x) * alpha;
            let nly = qStart.y + (qEnd.y - qStart.y) * alpha;
            let nlz = qStart.z + (qEnd.z - qStart.z) * alpha;
            let nlw = qStart.w + (qEnd.w - qStart.w) * alpha;
            const nlLen = Math.hypot(nlx, nly, nlz, nlw) || 1;
            nlx /= nlLen;
            nly /= nlLen;
            nlz /= nlLen;
            nlw /= nlLen;

            const dotNlerp = Math.min(
              1,
              Math.max(0, Math.abs(nlx * ax + nly * ay + nlz * az + nlw * aw)),
            );
            const nlerpErrRad = 2 * Math.acos(dotNlerp);
            const errRad = Math.max(slerpErrRad, nlerpErrRad);

            if (errRad > maxErrRad) {
              maxErrRad = errRad;
              worstIdx = k;
            }
          }
        }

        if (maxErrRad >= effectiveQuatTolRad && worstIdx > i0 && worstIdx < i1) {
          keep[worstIdx] = 1;
          stack.push([worstIdx, i1], [i0, worstIdx]);
        }
      }

      let keptCount = 0;
      for (let k = 0; k < nFrames; k++) if (keep[k]) keptCount += 1;
      const outTimes = new Float32Array(keptCount);
      const outVals = new Float32Array(keptCount * 4);
      let wPtr = 0;
      for (let k = 0; k < nFrames; k++) {
        if (!keep[k]) continue;
        outTimes[wPtr] = times[k];
        const sOff = k * 4;
        const dOff = wPtr * 4;
        outVals[dOff] = qVals[sOff];
        outVals[dOff + 1] = qVals[sOff + 1];
        outVals[dOff + 2] = qVals[sOff + 2];
        outVals[dOff + 3] = qVals[sOff + 3];
        wPtr += 1;
      }

      prunedTracks.push(
        enforceQuaternionTrackContinuity(
          new THREE.QuaternionKeyframeTrack(track.name, outTimes, outVals),
        ),
      );
      keyframesAfter += keptCount;
    } else if (itemSize === 3) {
      if (nFrames === 1) {
        const tEnd = Math.max(times[0] + 1e-4, safeDuration);
        const outTimes = new Float32Array([0, tEnd]);
        const outVals = new Float32Array([
          values[0], values[1], values[2],
          values[0], values[1], values[2],
        ]);
        prunedTracks.push(new THREE.VectorKeyframeTrack(track.name, outTimes, outVals));
        keyframesAfter += 2;
        continue;
      }

      if (nFrames === 2) {
        prunedTracks.push(track.clone());
        keyframesAfter += 2;
        continue;
      }

      const keep = new Uint8Array(nFrames);
      keep[0] = 1;
      keep[nFrames - 1] = 1;
      const eps = posErrorEps;
      const stack: Array<[number, number]> = [[0, nFrames - 1]];
      while (stack.length > 0) {
        const [i0, i1] = stack.pop()!;
        if (i1 - i0 < 2) continue;

        const t0 = times[i0];
        const span = times[i1] - t0;
        const o0 = i0 * 3;
        const o1 = i1 * 3;
        const x0 = values[o0], y0 = values[o0 + 1], z0 = values[o0 + 2];
        const dx = values[o1] - x0, dy = values[o1 + 1] - y0, dz = values[o1 + 2] - z0;

        let maxErr = -1;
        let worstIdx = -1;
        for (let k = i0 + 1; k < i1; k++) {
          const alpha = span > 1e-8 ? (times[k] - t0) / span : 0;
          const ok = k * 3;
          const err = Math.hypot(
            values[ok] - (x0 + dx * alpha),
            values[ok + 1] - (y0 + dy * alpha),
            values[ok + 2] - (z0 + dz * alpha),
          );
          if (err > maxErr) {
            maxErr = err;
            worstIdx = k;
          }
        }

        if (maxErr >= eps && worstIdx > i0 && worstIdx < i1) {
          keep[worstIdx] = 1;
          stack.push([worstIdx, i1], [i0, worstIdx]);
        }
      }

      let keptCount = 0;
      for (let k = 0; k < nFrames; k++) if (keep[k]) keptCount += 1;
      const outTimes = new Float32Array(keptCount);
      const outVals = new Float32Array(keptCount * 3);
      let wPtr = 0;
      for (let k = 0; k < nFrames; k++) {
        if (!keep[k]) continue;
        outTimes[wPtr] = times[k];
        const sOff = k * 3;
        const dOff = wPtr * 3;
        outVals[dOff] = values[sOff];
        outVals[dOff + 1] = values[sOff + 1];
        outVals[dOff + 2] = values[sOff + 2];
        wPtr += 1;
      }

      prunedTracks.push(new THREE.VectorKeyframeTrack(track.name, outTimes, outVals));
      keyframesAfter += keptCount;
    }
  }

  return {
    clip: new THREE.AnimationClip(sourceClip.name, sourceClip.duration, prunedTracks),
    keyframesBefore,
    keyframesAfter,
    removedScaleTracks,
  };
}
