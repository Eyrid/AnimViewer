import * as THREE from 'three';
import type { ProportionIkSettings, ProportionPresetId } from '../types';
import { normalizeBoneKey } from './BoneAliases';

/**
 * Universal Rig-Agnostic Proportion Adaptation, Dynamic Multi-SkinnedMesh Torso/Head
 * Ellipsoidal Capsule Collision Avoidance, Joint Strain Limiter & Analytic Cosine-Law 2-Bone IK.
 *
 * Zero hardcode: all volumes, limb lengths, sole clearances, and bone axes are measured
 * dynamically at runtime from the loaded character's `SkinnedMesh` parts and bind-pose skeleton.
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const STUDIO_HUMAN_HEIGHT_M = 1.75;
const MAX_IK_REACH_RATIO = 0.985;
const KNEE_IK_REACH_RATIO = 0.925;

export const DEFAULT_PROPORTION_IK_SETTINGS: Readonly<ProportionIkSettings> = {
  preset: 'off',
  torsoHeadCollisionIk: false,
  capsuleMarginCm: 2.0,
  footGroundIk: false,
  jointStrainLimitPct: 0,
};

export interface ProportionPresetDefinition {
  settings: ProportionIkSettings;
  recommendedArmClearanceDeg: number;
}

export const PROPORTION_PRESET_TABLE: Readonly<
  Record<Exclude<ProportionPresetId, 'custom'>, ProportionPresetDefinition>
> = {
  off: {
    settings: {
      preset: 'off',
      torsoHeadCollisionIk: false,
      capsuleMarginCm: 2.0,
      footGroundIk: false,
      jointStrainLimitPct: 0,
    },
    recommendedArmClearanceDeg: 0,
  },
  standard: {
    settings: {
      preset: 'standard',
      torsoHeadCollisionIk: true,
      capsuleMarginCm: 1.5,
      footGroundIk: true,
      jointStrainLimitPct: 15,
    },
    recommendedArmClearanceDeg: 0,
  },
  bulky: {
    settings: {
      preset: 'bulky',
      torsoHeadCollisionIk: true,
      capsuleMarginCm: 3.5,
      footGroundIk: true,
      jointStrainLimitPct: 45,
    },
    recommendedArmClearanceDeg: 6,
  },
  chibi: {
    settings: {
      preset: 'chibi',
      torsoHeadCollisionIk: true,
      capsuleMarginCm: 4.5,
      footGroundIk: true,
      jointStrainLimitPct: 55,
    },
    recommendedArmClearanceDeg: 10,
  },
};

export interface TorsoCapsuleSpec {
  bottomBoneKey: string;
  topBoneKey: string;
  orientationBoneKey: string;
  /** Local chest forward (+Z) unit vector stored in `orientationBoneKey` local space */
  localForwardInBone: THREE.Vector3;
  /** Local chest left (+X) unit vector stored in `orientationBoneKey` local space */
  localLeftInBone: THREE.Vector3;
  /** Half-width along lateral `±X` in raw rig units */
  radiusLateralX: number;
  /** Chest/belly front depth along `+Z` from spine axis in raw rig units */
  radiusFrontZ: number;
  /** Back depth along `-Z` from spine axis in raw rig units */
  radiusBackZ: number;
  /** Forward shift `(radiusFrontZ - radiusBackZ) * 0.5` of ellipsoid center from spine segment */
  centerOffsetZ: number;
  /** Symmetric Z semi-axis `(radiusFrontZ + radiusBackZ) * 0.5` around shifted center */
  halfDepthZ: number;
  /** Bind segment length `dist(bottom, top)` in raw rig units */
  bindSegmentLength: number;
}

export interface HeadCapsuleSpec {
  headBoneKey: string;
  /** Cranium/hair/helmet geometric center expressed in `Head` bone local coordinates */
  localCenterInHead: THREE.Vector3;
  localLeftInHead: THREE.Vector3;
  localUpInHead: THREE.Vector3;
  localForwardInHead: THREE.Vector3;
  radiusX: number;
  radiusY: number;
  radiusZ: number;
}

export interface CharacterProportionProfile {
  hasSkinnedGeometry: boolean;
  skinnedMeshCount: number;
  /** Total bind-pose character height in raw model units */
  rigHeight: number;
  /** Lowest bind-pose Y coordinate (sole floor) in raw model units */
  bindFloorY: number;
  /** Bind-pose Hips height above `bindFloorY` */
  hipsHeightFromGround: number;
  /** Average functional leg length `dist(UpLeg, Leg) + dist(Leg, Foot)` */
  avgLegLength: number;
  /** Average functional arm length `dist(Arm, ForeArm) + dist(ForeArm, Hand)` */
  avgArmLength: number;
  leftAnkleClearanceY: number;
  rightAnkleClearanceY: number;
  leftToeClearanceY: number;
  rightToeClearanceY: number;
  torsoCapsule: TorsoCapsuleSpec | null;
  headCapsule: HeadCapsuleSpec | null;
}

export interface LiveEllipsoidCapsuleFrame {
  valid: boolean;
  segA: THREE.Vector3;
  segB: THREE.Vector3;
  center: THREE.Vector3;
  leftAxis: THREE.Vector3;
  upAxis: THREE.Vector3;
  forwardAxis: THREE.Vector3;
  rx: number;
  ry: number;
  rz: number;
  segmentLength: number;
}

function percentileSorted(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.floor(sortedAsc.length * p)),
  );
  return sortedAsc[idx];
}

function computeBindForwardAndLeft(
  bonesByKey: Map<string, THREE.Object3D>,
): { forward: THREE.Vector3; left: THREE.Vector3; up: THREE.Vector3 } {
  const up = new THREE.Vector3(0, 1, 0);
  const pLHip = bonesByKey.get('leftupleg')?.getWorldPosition(new THREE.Vector3());
  const pRHip = bonesByKey.get('rightupleg')?.getWorldPosition(new THREE.Vector3());
  const pLArm =
    bonesByKey.get('leftarm')?.getWorldPosition(new THREE.Vector3()) ??
    bonesByKey.get('leftshoulder')?.getWorldPosition(new THREE.Vector3());
  const pRArm =
    bonesByKey.get('rightarm')?.getWorldPosition(new THREE.Vector3()) ??
    bonesByKey.get('rightshoulder')?.getWorldPosition(new THREE.Vector3());

  const lat = new THREE.Vector3(1, 0, 0);
  if (pLHip && pRHip && pLHip.distanceToSquared(pRHip) > 1e-8) {
    lat.copy(pLHip).sub(pRHip);
    lat.y = 0;
    if (lat.lengthSq() > 1e-8) lat.normalize();
  } else if (pLArm && pRArm && pLArm.distanceToSquared(pRArm) > 1e-8) {
    lat.copy(pLArm).sub(pRArm);
    lat.y = 0;
    if (lat.lengthSq() > 1e-8) lat.normalize();
  }

  const forward = new THREE.Vector3().crossVectors(lat, up).normalize();
  const left = new THREE.Vector3().crossVectors(up, forward).normalize();
  return { forward, left, up };
}

/**
 * Measures dynamic limb lengths, sole clearances, and multi-SkinnedMesh Torso & Head protective
 * ellipsoidal capsules from a clean bind-pose character root (`cleanSourceRoot`).
 */
export function measureCharacterProportionProfile(
  cleanSourceRoot: THREE.Object3D,
  bonesByKey: Map<string, THREE.Object3D>,
): CharacterProportionProfile {
  cleanSourceRoot.updateMatrixWorld(true);
  const invRootMat = cleanSourceRoot.matrixWorld.clone().invert();
  const qInvRoot = cleanSourceRoot.getWorldQuaternion(new THREE.Quaternion()).invert();

  const getBoneRootPos = (key: string): THREE.Vector3 | null => {
    const b = bonesByKey.get(key);
    return b ? b.getWorldPosition(new THREE.Vector3()).applyMatrix4(invRootMat) : null;
  };

  const { forward: worldFwd, left: worldLeft } = computeBindForwardAndLeft(bonesByKey);
  const rootFwd = worldFwd.clone().applyQuaternion(qInvRoot).normalize();
  const rootLeft = worldLeft.clone().applyQuaternion(qInvRoot).normalize();

  // Collect all valid character SkinnedMesh parts (supporting multi-mesh body/jacket/armor/hair rigs,
  // excluding invisible, unweighted, or detached weapon/prop meshes bound solely to Hand/Weapon sockets).
  const validMeshes: THREE.SkinnedMesh[] = [];
  const torsoKeys = new Set([
    'hips',
    'spine',
    'spine1',
    'spine2',
    'spine3_aux',
    'spine4_aux',
  ]);
  const headKeys = new Set([
    'head',
    'headtopend',
    'jaw_aux',
    'lefteye_aux',
    'righteye_aux',
  ]);
  const coreHumanoidPrefixRe =
    /^(hips|spine|neck|head|jaw|lefteye|righteye|leftshoulder|rightshoulder|leftarm|rightarm|leftforearm|rightforearm|lefthand|righthand|leftupleg|rightupleg|leftleg|rightleg|leftfoot|rightfoot|lefttoe|righttoe)/;

  let minMeshY = Infinity;
  let maxMeshY = -Infinity;
  const torsoSamplePoints: THREE.Vector3[] = [];
  const headSamplePoints: THREE.Vector3[] = [];

  const vWork = new THREE.Vector3();
  const mMeshToRoot = new THREE.Matrix4();

  cleanSourceRoot.traverse((obj) => {
    const sk = obj as THREE.SkinnedMesh;
    if (!sk.isSkinnedMesh || sk.visible === false || !sk.geometry || !sk.skeleton) {
      return;
    }
    const posAttr = sk.geometry.getAttribute('position');
    const siAttr = sk.geometry.getAttribute('skinIndex');
    const swAttr = sk.geometry.getAttribute('skinWeight');
    if (!posAttr || !siAttr || !swAttr || posAttr.count === 0) return;

    const bones = sk.skeleton.bones;
    if (bones.length === 0) return;
    const boneCanonicalKeys = bones.map((b) => normalizeBoneKey(b?.name ?? ''));

    // Check if mesh carries meaningful body/head/clothing weights (exclude detached pure-weapon prop meshes)
    let humanoidWeightedVerts = 0;
    let handOnlyPropVerts = 0;
    const probeStep = Math.max(1, Math.floor(posAttr.count / 400));
    let probed = 0;
    for (let i = 0; i < posAttr.count; i += probeStep) {
      probed += 1;
      let humW = 0;
      let handRootW = 0;
      for (let c = 0; c < 4; c++) {
        const w = swAttr.getComponent(i, c);
        if (w <= 0.01) continue;
        const k = boneCanonicalKeys[siAttr.getComponent(i, c)] ?? '';
        if (coreHumanoidPrefixRe.test(k)) humW += w;
        if (k === 'lefthand' || k === 'righthand' || k.endsWith('_ik')) handRootW += w;
      }
      if (humW > 0.15) humanoidWeightedVerts += 1;
      if (handRootW > 0.92 && humW <= handRootW + 0.01) handOnlyPropVerts += 1;
    }
    if (probed > 0 && humanoidWeightedVerts === 0) return;
    // Detached rigid prop mesh weighted ~100% to wrist/socket bone(s) (even when sharing the full character Skeleton)
    if (probed >= 8 && handOnlyPropVerts >= probed * 0.94) return;

    validMeshes.push(sk);
    mMeshToRoot.multiplyMatrices(invRootMat, sk.matrixWorld);

    for (let i = 0; i < posAttr.count; i++) {
      vWork.fromBufferAttribute(posAttr, i).applyMatrix4(mMeshToRoot);
      if (!Number.isFinite(vWork.y)) continue;
      if (vWork.y < minMeshY) minMeshY = vWork.y;
      if (vWork.y > maxMeshY) maxMeshY = vWork.y;

      let torsoW = 0;
      let headW = 0;
      let armOrLegW = 0;
      for (let c = 0; c < 4; c++) {
        const w = swAttr.getComponent(i, c);
        if (w <= 0.005) continue;
        const bIdx = siAttr.getComponent(i, c);
        const k = boneCanonicalKeys[bIdx] ?? '';
        if (torsoKeys.has(k)) torsoW += w;
        else if (headKeys.has(k)) headW += w;
        else if (
          k.includes('arm') ||
          k.includes('hand') ||
          k.includes('leg') ||
          k.includes('foot') ||
          k.includes('toe')
        ) {
          armOrLegW += w;
        }
      }

      if (torsoW >= 0.48 && torsoW > armOrLegW) {
        torsoSamplePoints.push(vWork.clone());
      }
      if (headW >= 0.45) {
        headSamplePoints.push(vWork.clone());
      }
    }
  });

  // Fallback bounds from skeleton joints when asset has no SkinnedMesh (e.g. animation-only skeleton)
  let minJointY = Infinity;
  let maxJointY = -Infinity;
  bonesByKey.forEach((node) => {
    const p = node.getWorldPosition(vWork).applyMatrix4(invRootMat);
    if (Number.isFinite(p.y)) {
      if (p.y < minJointY) minJointY = p.y;
      if (p.y > maxJointY) maxJointY = p.y;
    }
  });

  const hasSkinnedGeometry = validMeshes.length > 0 && Number.isFinite(minMeshY);
  const bindFloorY = hasSkinnedGeometry
    ? minMeshY
    : Number.isFinite(minJointY)
      ? minJointY
      : 0;
  const topY = hasSkinnedGeometry
    ? maxMeshY
    : Number.isFinite(maxJointY)
      ? maxJointY * 1.05
      : STUDIO_HUMAN_HEIGHT_M;
  const rigHeight = Math.max(1e-3, topY - bindFloorY);

  const pHips = getBoneRootPos('hips');
  const hipsHeightFromGround = pHips
    ? Math.max(0.1 * rigHeight, pHips.y - bindFloorY)
    : 0.52 * rigHeight;

  // Measure Left & Right functional leg lengths: dist(UpLeg, Leg) + dist(Leg, Foot)
  const legLengths: number[] = [];
  for (const side of ['left', 'right'] as const) {
    const pUp = getBoneRootPos(`${side}upleg`);
    const pKnee = getBoneRootPos(`${side}leg`);
    const pFoot = getBoneRootPos(`${side}foot`);
    if (pUp && pKnee && pFoot) {
      const len = pUp.distanceTo(pKnee) + pKnee.distanceTo(pFoot);
      if (len > 1e-4) legLengths.push(len);
    }
  }
  const avgLegLength =
    legLengths.length > 0
      ? legLengths.reduce((a, b) => a + b, 0) / legLengths.length
      : hipsHeightFromGround * 0.9;

  // Measure Left & Right functional arm lengths: dist(Arm, ForeArm) + dist(ForeArm, Hand)
  const armLengths: number[] = [];
  for (const side of ['left', 'right'] as const) {
    const pArm = getBoneRootPos(`${side}arm`);
    const pFore = getBoneRootPos(`${side}forearm`);
    const pHand = getBoneRootPos(`${side}hand`);
    if (pArm && pFore && pHand) {
      const len = pArm.distanceTo(pFore) + pFore.distanceTo(pHand);
      if (len > 1e-4) armLengths.push(len);
    }
  }
  const avgArmLength =
    armLengths.length > 0
      ? armLengths.reduce((a, b) => a + b, 0) / armLengths.length
      : rigHeight * 0.32;

  // Measure bind-pose ankle & toe vertical clearances above `bindFloorY`
  const measureClearance = (key: string, fallbackFrac: number): number => {
    const p = getBoneRootPos(key);
    if (!p) return fallbackFrac * rigHeight;
    return Math.max(0.002 * rigHeight, Math.min(0.16 * rigHeight, p.y - bindFloorY));
  };
  const leftAnkleClearanceY = measureClearance('leftfoot', 0.045);
  const rightAnkleClearanceY = measureClearance('rightfoot', 0.045);
  const leftToeClearanceY = measureClearance('lefttoebase', 0.016);
  const rightToeClearanceY = measureClearance('righttoebase', 0.016);

  // 1. Build Dynamic Torso Ellipsoidal Capsule (`Hips -> Neck / Spine2`)
  let torsoCapsule: TorsoCapsuleSpec | null = null;
  const bottomBoneKey = bonesByKey.has('hips')
    ? 'hips'
    : bonesByKey.has('spine')
      ? 'spine'
      : '';
  const topBoneKey = bonesByKey.has('neck')
    ? 'neck'
    : bonesByKey.has('spine2')
      ? 'spine2'
      : bonesByKey.has('spine1')
        ? 'spine1'
        : '';
  const orientationBoneKey = bonesByKey.has('spine2')
    ? 'spine2'
    : bonesByKey.has('spine1')
      ? 'spine1'
      : bonesByKey.has('spine')
        ? 'spine'
        : bottomBoneKey;

  if (bottomBoneKey && topBoneKey && orientationBoneKey) {
    const pBot = getBoneRootPos(bottomBoneKey)!;
    const pTop = getBoneRootPos(topBoneKey)!;
    const segVec = pTop.clone().sub(pBot);
    const segLen = segVec.length();

    if (segLen > 1e-4) {
      const orientNode = bonesByKey.get(orientationBoneKey)!;
      const qOrientRoot = orientNode
        .getWorldQuaternion(new THREE.Quaternion())
        .premultiply(qInvRoot);
      const qOrientInv = qOrientRoot.clone().invert();

      const localForwardInBone = rootFwd.clone().applyQuaternion(qOrientInv).normalize();
      const localLeftInBone = rootLeft.clone().applyQuaternion(qOrientInv).normalize();

      const pLArm = getBoneRootPos('leftarm');
      const pRArm = getBoneRootPos('rightarm');
      const shoulderHalfSpan =
        pLArm && pRArm
          ? Math.max(0.08 * rigHeight, pLArm.distanceTo(pRArm) * 0.5)
          : 0.14 * rigHeight;

      let radiusLateralX = shoulderHalfSpan * 0.82;
      let radiusFrontZ = shoulderHalfSpan * 0.72;
      let radiusBackZ = shoulderHalfSpan * 0.58;

      if (torsoSamplePoints.length >= 24) {
        const latSamples: number[] = [];
        const frontSamples: number[] = [];
        const backSamples: number[] = [];
        const segLenSq = segLen * segLen;

        for (let i = 0; i < torsoSamplePoints.length; i++) {
          const pt = torsoSamplePoints[i];
          const rel = pt.clone().sub(pBot);
          const s = rel.dot(segVec) / segLenSq;
          // Exclude trailing coat-tails far below hips or collar spikes above neck
          if (s < -0.18 || s > 1.08) continue;
          const clampedS = Math.max(0, Math.min(1, s));
          const axisPt = pBot.clone().addScaledVector(segVec, clampedS);
          const delta = pt.clone().sub(axisPt);

          const xAbs = Math.abs(delta.dot(rootLeft));
          const zSigned = delta.dot(rootFwd);

          // Cap lateral samples near shoulder joint span so wide cape/sleeve wings don't distort ribcage width
          if (xAbs <= shoulderHalfSpan * 1.25) {
            latSamples.push(xAbs);
          }
          if (zSigned > 0 && zSigned <= 0.45 * rigHeight) {
            frontSamples.push(zSigned);
          } else if (zSigned < 0 && -zSigned <= 0.45 * rigHeight) {
            backSamples.push(-zSigned);
          }
        }

        latSamples.sort((a, b) => a - b);
        frontSamples.sort((a, b) => a - b);
        backSamples.sort((a, b) => a - b);

        if (latSamples.length >= 8) {
          radiusLateralX = Math.max(
            0.05 * rigHeight,
            percentileSorted(latSamples, 0.97),
          );
        }
        if (frontSamples.length >= 8) {
          radiusFrontZ = Math.max(
            0.05 * rigHeight,
            percentileSorted(frontSamples, 0.975),
          );
        }
        if (backSamples.length >= 8) {
          radiusBackZ = Math.max(
            0.04 * rigHeight,
            percentileSorted(backSamples, 0.96),
          );
        }
      }

      const centerOffsetZ = 0.5 * (radiusFrontZ - radiusBackZ);
      const halfDepthZ = 0.5 * (radiusFrontZ + radiusBackZ);

      torsoCapsule = {
        bottomBoneKey,
        topBoneKey,
        orientationBoneKey,
        localForwardInBone,
        localLeftInBone,
        radiusLateralX,
        radiusFrontZ,
        radiusBackZ,
        centerOffsetZ,
        halfDepthZ,
        bindSegmentLength: segLen,
      };
    }
  }

  // 2. Build Dynamic Head Ellipsoidal Capsule (`Head` bone + hair/beard/helmet/headphones volume)
  let headCapsule: HeadCapsuleSpec | null = null;
  if (bonesByKey.has('head')) {
    const headNode = bonesByKey.get('head')!;
    const pHead = getBoneRootPos('head')!;
    const qHeadRoot = headNode
      .getWorldQuaternion(new THREE.Quaternion())
      .premultiply(qInvRoot);
    const qHeadInv = qHeadRoot.clone().invert();
    const rootUp = new THREE.Vector3(0, 1, 0);

    const localLeftInHead = rootLeft.clone().applyQuaternion(qHeadInv).normalize();
    const localUpInHead = rootUp.clone().applyQuaternion(qHeadInv).normalize();
    const localForwardInHead = rootFwd.clone().applyQuaternion(qHeadInv).normalize();

    let centerRoot = pHead.clone().addScaledVector(rootUp, 0.055 * rigHeight);
    let radiusX = 0.075 * rigHeight;
    let radiusY = 0.085 * rigHeight;
    let radiusZ = 0.08 * rigHeight;

    if (headSamplePoints.length >= 16) {
      const xs: number[] = [];
      const ys: number[] = [];
      const zs: number[] = [];
      for (let i = 0; i < headSamplePoints.length; i++) {
        const pt = headSamplePoints[i];
        const rel = pt.clone().sub(pHead);
        // Guard against long waist-length hair tails skewing cranium center downward
        const dy = rel.dot(rootUp);
        if (dy < -0.09 * rigHeight || dy > 0.36 * rigHeight) continue;
        xs.push(rel.dot(rootLeft));
        ys.push(dy);
        zs.push(rel.dot(rootFwd));
      }

      if (xs.length >= 12) {
        xs.sort((a, b) => a - b);
        ys.sort((a, b) => a - b);
        zs.sort((a, b) => a - b);

        const xLo = percentileSorted(xs, 0.03);
        const xHi = percentileSorted(xs, 0.97);
        const yLo = percentileSorted(ys, 0.04);
        const yHi = percentileSorted(ys, 0.97);
        const zLo = percentileSorted(zs, 0.04);
        const zHi = percentileSorted(zs, 0.975);

        const cx = 0.5 * (xLo + xHi);
        const cy = 0.5 * (yLo + yHi);
        const cz = 0.5 * (zLo + zHi);

        centerRoot = pHead
          .clone()
          .addScaledVector(rootLeft, cx)
          .addScaledVector(rootUp, cy)
          .addScaledVector(rootFwd, cz);

        radiusX = Math.max(0.045 * rigHeight, 0.5 * (xHi - xLo));
        radiusY = Math.max(0.05 * rigHeight, 0.5 * (yHi - yLo));
        radiusZ = Math.max(0.045 * rigHeight, 0.5 * (zHi - zLo));
      }
    }

    const localCenterInHead = centerRoot
      .clone()
      .sub(pHead)
      .applyQuaternion(qHeadInv);

    headCapsule = {
      headBoneKey: 'head',
      localCenterInHead,
      localLeftInHead,
      localUpInHead,
      localForwardInHead,
      radiusX,
      radiusY,
      radiusZ,
    };
  }

  return {
    hasSkinnedGeometry,
    skinnedMeshCount: validMeshes.length,
    rigHeight,
    bindFloorY,
    hipsHeightFromGround,
    avgLegLength,
    avgArmLength,
    leftAnkleClearanceY,
    rightAnkleClearanceY,
    leftToeClearanceY,
    rightToeClearanceY,
    torsoCapsule,
    headCapsule,
  };
}

/**
 * Evaluates live world-space Torso & Head ellipsoidal capsule frames at the current skeleton pose.
 * Used identically by both the 2-Bone IK collision solver and the 3D Debug Capsule Wireframe overlay.
 */
export function evaluateLiveProtectionCapsules(
  profile: CharacterProportionProfile,
  getBoneByKey: (key: string) => THREE.Object3D | undefined,
  capsuleMarginCm: number,
  worldScaleFactor = 1.0,
  outTorso?: LiveEllipsoidCapsuleFrame,
  outHead?: LiveEllipsoidCapsuleFrame,
): { torso: LiveEllipsoidCapsuleFrame; head: LiveEllipsoidCapsuleFrame } {
  const marginRigUnits =
    Math.max(0, capsuleMarginCm * 0.01) *
    (profile.rigHeight / STUDIO_HUMAN_HEIGHT_M) *
    worldScaleFactor;

  const torso: LiveEllipsoidCapsuleFrame = outTorso ?? {
    valid: false,
    segA: new THREE.Vector3(),
    segB: new THREE.Vector3(),
    center: new THREE.Vector3(),
    leftAxis: new THREE.Vector3(1, 0, 0),
    upAxis: new THREE.Vector3(0, 1, 0),
    forwardAxis: new THREE.Vector3(0, 0, 1),
    rx: 0.1,
    ry: 0.1,
    rz: 0.1,
    segmentLength: 0.2,
  };
  torso.valid = false;

  const head: LiveEllipsoidCapsuleFrame = outHead ?? {
    valid: false,
    segA: new THREE.Vector3(),
    segB: new THREE.Vector3(),
    center: new THREE.Vector3(),
    leftAxis: new THREE.Vector3(1, 0, 0),
    upAxis: new THREE.Vector3(0, 1, 0),
    forwardAxis: new THREE.Vector3(0, 0, 1),
    rx: 0.08,
    ry: 0.08,
    rz: 0.08,
    segmentLength: 0,
  };
  head.valid = false;

  const qBoneW = new THREE.Quaternion();

  if (profile.torsoCapsule) {
    const tc = profile.torsoCapsule;
    const bBot = getBoneByKey(tc.bottomBoneKey);
    const bTop = getBoneByKey(tc.topBoneKey);
    const bOri = getBoneByKey(tc.orientationBoneKey);
    if (bBot && bTop && bOri) {
      bBot.getWorldPosition(torso.segA);
      bTop.getWorldPosition(torso.segB);
      bOri.getWorldQuaternion(qBoneW);

      torso.upAxis.subVectors(torso.segB, torso.segA);
      const liveSegLen = torso.upAxis.length();
      if (liveSegLen > 1e-5) {
        torso.upAxis.multiplyScalar(1 / liveSegLen);
        torso.forwardAxis
          .copy(tc.localForwardInBone)
          .applyQuaternion(qBoneW)
          .addScaledVector(
            torso.upAxis,
            -tc.localForwardInBone.clone().applyQuaternion(qBoneW).dot(torso.upAxis),
          );
        if (torso.forwardAxis.lengthSq() < 1e-6) {
          torso.forwardAxis.set(0, 0, 1);
        } else {
          torso.forwardAxis.normalize();
        }
        torso.leftAxis.crossVectors(torso.upAxis, torso.forwardAxis).normalize();
        torso.forwardAxis.crossVectors(torso.leftAxis, torso.upAxis).normalize();

        const shiftZ = tc.centerOffsetZ * worldScaleFactor;
        torso.segA.addScaledVector(torso.forwardAxis, shiftZ);
        torso.segB.addScaledVector(torso.forwardAxis, shiftZ);
        torso.center.addVectors(torso.segA, torso.segB).multiplyScalar(0.5);

        torso.rx = tc.radiusLateralX * worldScaleFactor + marginRigUnits;
        torso.rz = tc.halfDepthZ * worldScaleFactor + marginRigUnits;
        torso.ry = 0.55 * Math.min(torso.rx, torso.rz);
        torso.segmentLength = liveSegLen;
        torso.valid = true;
      }
    }
  }

  if (profile.headCapsule) {
    const hc = profile.headCapsule;
    const bHead = getBoneByKey(hc.headBoneKey);
    if (bHead) {
      const pHeadW = bHead.getWorldPosition(new THREE.Vector3());
      bHead.getWorldQuaternion(qBoneW);

      const offsetW = hc.localCenterInHead
        .clone()
        .multiplyScalar(worldScaleFactor)
        .applyQuaternion(qBoneW);
      head.center.addVectors(pHeadW, offsetW);
      head.segA.copy(head.center);
      head.segB.copy(head.center);

      head.leftAxis.copy(hc.localLeftInHead).applyQuaternion(qBoneW).normalize();
      head.upAxis.copy(hc.localUpInHead).applyQuaternion(qBoneW).normalize();
      head.forwardAxis.copy(hc.localForwardInHead).applyQuaternion(qBoneW).normalize();

      head.rx = hc.radiusX * worldScaleFactor + marginRigUnits;
      head.ry = hc.radiusY * worldScaleFactor + marginRigUnits;
      head.rz = hc.radiusZ * worldScaleFactor + marginRigUnits;
      head.segmentLength = 0;
      head.valid = true;
    }
  }

  return { torso, head };
}

/**
 * C¹ Smooth surface push-out against a live ellipsoidal capsule/ellipsoid:
 * - Returns `false` (`outPoint === point`) when normalized ellipsoidal radius `rho >= 1.09` (zero modification).
 * - Smoothly eases in on `1.00 < rho < 1.09` and pushes all interior points `rho <= 1.00` strictly
 *   outside the surface (`rhoOut >= 1.004`), prioritizing `+Z` forward & outward exit on chest collisions!
 */
function pushPointOutOfEllipsoidCapsule(
  point: THREE.Vector3,
  cap: LiveEllipsoidCapsuleFrame,
  sideSign: 1 | -1,
  hardFloorOnly: boolean,
  outPoint: THREE.Vector3,
): boolean {
  if (!cap.valid) {
    outPoint.copy(point);
    return false;
  }

  // Project onto segment [segA, segB]
  let closestX = cap.center.x;
  let closestY = cap.center.y;
  let closestZ = cap.center.z;

  if (cap.segmentLength > 1e-5) {
    const abx = cap.segB.x - cap.segA.x;
    const aby = cap.segB.y - cap.segA.y;
    const abz = cap.segB.z - cap.segA.z;
    const apx = point.x - cap.segA.x;
    const apy = point.y - cap.segA.y;
    const apz = point.z - cap.segA.z;
    const lenSq = abx * abx + aby * aby + abz * abz;
    const s = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / lenSq));
    closestX = cap.segA.x + abx * s;
    closestY = cap.segA.y + aby * s;
    closestZ = cap.segA.z + abz * s;
  }

  const dxW = point.x - closestX;
  const dyW = point.y - closestY;
  const dzW = point.z - closestZ;

  let lx = dxW * cap.leftAxis.x + dyW * cap.leftAxis.y + dzW * cap.leftAxis.z;
  let ly = dxW * cap.upAxis.x + dyW * cap.upAxis.y + dzW * cap.upAxis.z;
  let lz = dxW * cap.forwardAxis.x + dyW * cap.forwardAxis.y + dzW * cap.forwardAxis.z;

  const rx = Math.max(1e-4, cap.rx);
  const ry = Math.max(1e-4, cap.ry);
  const rz = Math.max(1e-4, cap.rz);

  const nx = lx / rx;
  const ny = cap.segmentLength > 1e-5 && Math.abs(ly) < 1e-4 ? 0 : ly / ry;
  const nz = lz / rz;
  const rho = Math.hypot(nx, ny, nz);

  const outerFeather = hardFloorOnly ? 1.003 : 1.085;
  if (rho >= outerFeather) {
    outPoint.copy(point);
    return false;
  }

  // Smooth C¹ ramp mapping rho -> rhoOut >= 1.004 (strictly >= 1.004 for all rho <= 1.0!)
  const minSurfaceRho = 1.004;
  let rhoTarget: number;
  if (hardFloorOnly) {
    rhoTarget = minSurfaceRho;
  } else {
    const h = outerFeather - minSurfaceRho; // 0.081
    const low = minSurfaceRho - h; // 0.923
    if (rho <= low) {
      rhoTarget = minSurfaceRho;
    } else {
      const u = rho - low;
      rhoTarget = minSurfaceRho + (u * u) / (4 * h);
    }
  }

  // Compute outward exit direction in local ellipsoid frame:
  // If deeply buried near spine center (`rho < 0.28`), bias cleanly toward +Z chest front & arm's own lateral side!
  let dirX: number;
  let dirY: number;
  let dirZ: number;

  if (rho < 0.25) {
    dirX = Math.abs(nx) > 0.05 ? nx : 0.35 * sideSign;
    dirY = ny * 0.4;
    dirZ = nz >= -0.15 ? Math.max(0.75, nz) : nz;
  } else {
    // Outward ellipsoid surface gradient blended smoothly with radial ray so front chest points push +Z forward & outward
    const gx = nx / rx;
    const gy = ny / ry;
    const gz = (nz >= -0.05 ? Math.max(nz, 0.12 * (1 - Math.min(1, rho))) : nz) / rz;
    dirX = 0.55 * nx + 0.45 * gx * rx;
    dirY = 0.55 * ny + 0.45 * gy * ry;
    dirZ = 0.45 * nz + 0.55 * gz * rz;
  }

  const dirNorm = Math.hypot(dirX, dirY, dirZ);
  if (dirNorm < 1e-6) {
    dirX = 0.25 * sideSign;
    dirY = 0;
    dirZ = 0.968;
  } else {
    dirX /= dirNorm;
    dirY /= dirNorm;
    dirZ /= dirNorm;
  }

  const newLx = dirX * rx * rhoTarget;
  const newLy = dirY * ry * rhoTarget;
  const newLz = dirZ * rz * rhoTarget;

  outPoint.set(
    closestX +
      cap.leftAxis.x * newLx +
      cap.upAxis.x * newLy +
      cap.forwardAxis.x * newLz,
    closestY +
      cap.leftAxis.y * newLx +
      cap.upAxis.y * newLy +
      cap.forwardAxis.y * newLz,
    closestZ +
      cap.leftAxis.z * newLx +
      cap.upAxis.z * newLy +
      cap.forwardAxis.z * newLz,
  );
  return true;
}

/**
 * Closed-form Analytic Cosine-Law 2-Bone IK Solver (`root -> mid -> end`):
 * - Preserves exact segment lengths `L1 = dist(root, mid)` and `L2 = dist(mid, end)`
 * - Soft-clamps maximum extension asymptotically at `0.985 * (L1 + L2)` via `C¹ tanh` (zero hyper-extension pop)
 * - Preserves the original FK bend plane (pole vector) + optional outward pole bias
 * - Updates `root`, `mid`, and `end` world quaternions with minimal swing rotations (zero axial twist corruption!)
 */
function solveAnalyticTwoBoneIk(
  pRoot: THREE.Vector3,
  pMidFk: THREE.Vector3,
  pEndFk: THREE.Vector3,
  targetEndPos: THREE.Vector3,
  fallbackBendDirWorld: THREE.Vector3,
  poleBiasWorld: THREE.Vector3 | null,
  endOrientationFollowWeight: number,
  qRootFkWorld: THREE.Quaternion,
  qMidFkWorld: THREE.Quaternion,
  qEndFkWorld: THREE.Quaternion,
  outQRootWorld: THREE.Quaternion,
  outQMidWorld: THREE.Quaternion,
  outQEndWorld: THREE.Quaternion,
): boolean {
  if (pEndFk.distanceToSquared(targetEndPos) < 1e-10) {
    outQRootWorld.copy(qRootFkWorld);
    outQMidWorld.copy(qMidFkWorld);
    outQEndWorld.copy(qEndFkWorld);
    return false;
  }

  const vUpperFk = new THREE.Vector3().subVectors(pMidFk, pRoot);
  const vLowerFk = new THREE.Vector3().subVectors(pEndFk, pMidFk);
  const L1 = vUpperFk.length();
  const L2 = vLowerFk.length();
  const totalLen = L1 + L2;
  if (L1 < 1e-5 || L2 < 1e-5) {
    outQRootWorld.copy(qRootFkWorld);
    outQMidWorld.copy(qMidFkWorld);
    outQEndWorld.copy(qEndFkWorld);
    return false;
  }

  const vTarget = new THREE.Vector3().subVectors(targetEndPos, pRoot);
  const dRaw = vTarget.length();
  if (dRaw < 1e-6) {
    outQRootWorld.copy(qRootFkWorld);
    outQMidWorld.copy(qMidFkWorld);
    outQEndWorld.copy(qEndFkWorld);
    return false;
  }

  const dirTarget = vTarget.clone().multiplyScalar(1 / dRaw);

  // Soft C¹ reach clamping so extension never snaps at straight-arm/leg boundary
  const dMin = Math.max(0.08 * totalLen, Math.abs(L1 - L2) + 0.018 * totalLen);
  const dKnee = KNEE_IK_REACH_RATIO * totalLen;
  const dMax = MAX_IK_REACH_RATIO * totalLen;
  let D = Math.max(dMin, dRaw);
  if (D > dKnee) {
    const span = dMax - dKnee;
    D = dKnee + span * Math.tanh((D - dKnee) / span);
  }

  // Carry the original FK bend triangle onto the new target chord to preserve natural elbow/knee pole plane
  const vChordFk = new THREE.Vector3().subVectors(pEndFk, pRoot);
  const chordFkLen = vChordFk.length();
  const qChordAlign = new THREE.Quaternion();
  if (chordFkLen > 1e-5) {
    vChordFk.multiplyScalar(1 / chordFkLen);
    if (vChordFk.dot(dirTarget) > -0.9995) {
      qChordAlign.setFromUnitVectors(vChordFk, dirTarget);
    }
  }

  const carriedMid = vUpperFk.clone().applyQuaternion(qChordAlign);
  if (poleBiasWorld) {
    carriedMid.add(poleBiasWorld);
  }

  // Orthogonalize against `dirTarget` to obtain unit pole vector `polePerp`
  const polePerp = carriedMid
    .clone()
    .addScaledVector(dirTarget, -carriedMid.dot(dirTarget));
  if (polePerp.lengthSq() < 1e-6) {
    polePerp
      .copy(fallbackBendDirWorld)
      .addScaledVector(dirTarget, -fallbackBendDirWorld.dot(dirTarget));
  }
  if (polePerp.lengthSq() < 1e-7) {
    const emergency =
      Math.abs(dirTarget.y) < 0.9
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(1, 0, 0);
    polePerp.crossVectors(dirTarget, emergency);
  }
  polePerp.normalize();

  // Law of Cosines for angle `alpha` at root joint between `dirTarget` and `UpperBone`
  const cosAlpha = Math.max(
    -1,
    Math.min(1, (L1 * L1 + D * D - L2 * L2) / (2 * L1 * D)),
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  const pMidIk = pRoot
    .clone()
    .addScaledVector(dirTarget, L1 * cosAlpha)
    .addScaledVector(polePerp, L1 * sinAlpha);
  const pEndIk = pRoot.clone().addScaledVector(dirTarget, D);

  // 1. Minimal swing rotation for Upper Bone (`UpperArm` / `UpLeg`)
  const dirUpperFk = vUpperFk.clone().multiplyScalar(1 / L1);
  const dirUpperIk = pMidIk.clone().sub(pRoot).normalize();
  const qSwing1 = new THREE.Quaternion().setFromUnitVectors(dirUpperFk, dirUpperIk);
  outQRootWorld.multiplyQuaternions(qSwing1, qRootFkWorld).normalize();

  // 2. Minimal swing rotation for Lower Bone (`ForeArm` / `Leg`) from rigid-carried Upper Bone frame
  const dirLowerCarried = vLowerFk
    .clone()
    .multiplyScalar(1 / L2)
    .applyQuaternion(qSwing1)
    .normalize();
  const dirLowerIk = pEndIk.clone().sub(pMidIk).normalize();
  const qSwing2 = new THREE.Quaternion().setFromUnitVectors(
    dirLowerCarried,
    dirLowerIk,
  );
  const qTotalLowerSwing = new THREE.Quaternion().multiplyQuaternions(
    qSwing2,
    qSwing1,
  );
  outQMidWorld.multiplyQuaternions(qTotalLowerSwing, qMidFkWorld).normalize();

  // 3. End Bone (`Hand` / `Foot`) world orientation
  if (endOrientationFollowWeight <= 1e-4) {
    outQEndWorld.copy(qEndFkWorld);
  } else {
    const qEndCarried = new THREE.Quaternion()
      .multiplyQuaternions(qTotalLowerSwing, qEndFkWorld)
      .normalize();
    if (qEndFkWorld.dot(qEndCarried) < 0) {
      qEndCarried.set(
        -qEndCarried.x,
        -qEndCarried.y,
        -qEndCarried.z,
        -qEndCarried.w,
      );
    }
    outQEndWorld
      .copy(qEndFkWorld)
      .slerp(qEndCarried, endOrientationFollowWeight)
      .normalize();
  }

  return true;
}

export interface ProportionIkJobStepRef {
  key: string;
  node: THREE.Object3D;
  restLocalQuat: THREE.Quaternion;
  values: Float32Array;
  upperArmLocalAimAxis: THREE.Vector3 | null;
}

/**
 * Applies precomputed Post-FK Proportion Adaptation across all sampled frames of a retargeted clip:
 * 1. Universal Joint Strain Limiter (`0%..100%` soft horizontal adduction & twist limiter + clavicle load sharing)
 * 2. Dynamic Torso & Head Ellipsoidal Capsule Collision Push-Out + Zero-Phase Smooth + Analytic 2-Bone Arm IK
 * 3. Analytic 2-Bone Foot Ground Lock IK (`UpLeg -> Leg -> Foot`)
 */
export function applyProportionAndIkPass(params: {
  targetRoot: THREE.Object3D;
  bonesByKey: Map<string, THREE.Object3D>;
  profile: CharacterProportionProfile;
  settings: ProportionIkSettings;
  frameCount: number;
  hipsPosValues: Float32Array | null;
  stepsByKey: Map<string, ProportionIkJobStepRef>;
}): void {
  const {
    targetRoot,
    bonesByKey,
    profile,
    settings,
    frameCount,
    hipsPosValues,
    stepsByKey,
  } = params;

  const strainStrength = Math.max(
    0,
    Math.min(1, (settings.jointStrainLimitPct ?? 0) / 100),
  );
  const doStrain = strainStrength > 0.002;
  const doArmCollisionIk = Boolean(
    settings.torsoHeadCollisionIk && (profile.torsoCapsule || profile.headCapsule),
  );
  const doFootGroundIk = Boolean(settings.footGroundIk);

  if (!doStrain && !doArmCollisionIk && !doFootGroundIk) {
    return;
  }

  const hipsNode = bonesByKey.get('hips') ?? null;

  // Bind-pose local bone-to-child vectors so we can reconstruct exact live poses from quaternion buffers
  const applyFramePoseToHierarchy = (f: number): void => {
    if (hipsNode && hipsPosValues) {
      const o3 = f * 3;
      hipsNode.position.set(
        hipsPosValues[o3],
        hipsPosValues[o3 + 1],
        hipsPosValues[o3 + 2],
      );
    }
    const o4 = f * 4;
    stepsByKey.forEach((step) => {
      step.node.quaternion.set(
        step.values[o4],
        step.values[o4 + 1],
        step.values[o4 + 2],
        step.values[o4 + 3],
      );
    });
    targetRoot.updateMatrixWorld(true);
  };

  const writeStepLocalQuat = (
    step: ProportionIkJobStepRef,
    f: number,
    qLocal: THREE.Quaternion,
  ): void => {
    step.node.quaternion.copy(qLocal);
    const o4 = f * 4;
    step.values[o4] = qLocal.x;
    step.values[o4 + 1] = qLocal.y;
    step.values[o4 + 2] = qLocal.z;
    step.values[o4 + 3] = qLocal.w;
  };

  // ---------------- PASS 1: UNIVERSAL JOINT STRAIN LIMITER (`0%..100%`) ----------------
  if (doStrain) {
    const qParentW = new THREE.Quaternion();
    const qArmW = new THREE.Quaternion();
    const qShW = new THREE.Quaternion();
    const qStrainWorld = new THREE.Quaternion();
    const qClavicleShare = new THREE.Quaternion();
    const qIdentity = new THREE.Quaternion();
    const pArm = new THREE.Vector3();
    const pFore = new THREE.Vector3();
    const vArmDir = new THREE.Vector3();
    const vClampedDir = new THREE.Vector3();
    const vBindWorld = new THREE.Vector3();

    // 1. Measure dynamic bind-pose UpperArm direction in the character's own Torso frame (zero hardcode)
    stepsByKey.forEach((step) => {
      step.node.quaternion.copy(step.restLocalQuat);
    });
    targetRoot.updateMatrixWorld(true);

    const liveTorso = evaluateLiveProtectionCapsules(
      profile,
      (k) => bonesByKey.get(k),
      0,
    ).torso;

    // Capture bind-pose local sagittal pitch axis (`leftAxis`: +angle = forward flexion, -angle = thoracic backward hyperextension)
    // for each present spine joint (`Spine`, `Spine1`, `Spine2`) so `Joint Strain Limiter` softly clamps thoracic hyperextension
    // without touching natural forward boxing/athletic flexion (e.g. `punch_cross`).
    const bindCharAxes = computeBindForwardAndLeft(bonesByKey);
    const spinePitchAxisByKey = new Map<string, THREE.Vector3>();
    const prevSpinePitchRadByKey = new Map<string, number>();
    for (const spKey of ['spine', 'spine1', 'spine2'] as const) {
      const spStep = stepsByKey.get(spKey);
      if (!spStep) continue;
      const qBindW = spStep.node.getWorldQuaternion(new THREE.Quaternion());
      const localLeftAxis = bindCharAxes.left
        .clone()
        .applyQuaternion(qBindW.invert())
        .normalize();
      if (localLeftAxis.lengthSq() > 0.5) {
        spinePitchAxisByKey.set(spKey, localLeftAxis);
        prevSpinePitchRadByKey.set(spKey, 0);
      }
    }

    const bindArmTorsoCoords: Record<
      'left' | 'right',
      { xOut: number; yUp: number; zFwd: number; horizDeg: number }
    > = {
      left: { xOut: 0.96, yUp: -0.25, zFwd: 0.05, horizDeg: 3.0 },
      right: { xOut: 0.96, yUp: -0.25, zFwd: 0.05, horizDeg: 3.0 },
    };

    if (liveTorso.valid) {
      for (const side of ['left', 'right'] as const) {
        const sideSign: 1 | -1 = side === 'left' ? 1 : -1;
        const armN = bonesByKey.get(`${side}arm`);
        const foreN = bonesByKey.get(`${side}forearm`);
        if (!armN || !foreN) continue;
        armN.getWorldPosition(pArm);
        foreN.getWorldPosition(pFore);
        vArmDir.subVectors(pFore, pArm);
        if (vArmDir.lengthSq() > 1e-8) {
          vArmDir.normalize();
          const bx = sideSign * vArmDir.dot(liveTorso.leftAxis);
          const by = vArmDir.dot(liveTorso.upAxis);
          const bz = vArmDir.dot(liveTorso.forwardAxis);
          bindArmTorsoCoords[side] = {
            xOut: bx,
            yUp: by,
            zFwd: bz,
            horizDeg: Math.atan2(bz, Math.max(0.15, bx)) * RAD2DEG,
          };
        }
      }
    }

    // Smooth C¹ soft-clamp helper (`tanh` saturation above `kneeDeg` toward `maxDeg` with proportional gain)
    const softClampSignedDeg = (
      deg: number,
      gain: number,
      kneeDeg: number,
      maxDeg: number,
    ): number => {
      const sgn = deg >= 0 ? 1 : -1;
      const scaledAbs = Math.abs(deg) * gain;
      if (scaledAbs <= kneeDeg) return sgn * scaledAbs;
      const span = Math.max(3, maxDeg - kneeDeg);
      return sgn * (kneeDeg + span * Math.tanh((scaledAbs - kneeDeg) / span));
    };

    // Progressive thresholds scaling monotonically with `strainStrength` (0% -> 100%)
    const excursionGain = 1 - 0.54 * strainStrength;
    const fwdHorizKneeDeg = 22 - 15 * strainStrength; // 22° -> 14.5° (50%) -> 7° (100%)
    const fwdHorizMaxDeg = 48 - 30 * strainStrength; // 48° -> 33° (50%) -> 18° (100%)
    const backHorizKneeDeg = 15 - 11 * strainStrength; // 15° -> 9.5° (50%) -> 4° (100%)
    const backHorizMaxDeg = 34 - 20 * strainStrength; // 34° -> 24° (50%) -> 14° (100%)

    // 3D Torso-relative cone excursion limits (handles extreme overhead & steep downward poses like Burpee / Confused)
    const coneGain = 1 - 0.48 * strainStrength;
    const coneKneeDeg = 38 - 22 * strainStrength; // 38° -> 27° (50%) -> 16° (100%)
    const coneMaxDeg = 70 - 36 * strainStrength; // 70° -> 52° (50%) -> 34° (100%)

    // Clavicle (`Shoulder`) socket shear limits
    const shGain = 1 - 0.48 * strainStrength;
    const shKneeDeg = 18 - 12 * strainStrength; // 18° -> 12° (50%) -> 6° (100%)
    const shMaxDeg = 34 - 20 * strainStrength; // 34° -> 24° (50%) -> 14° (100%)

    // Local `UpperArm` socket swing & axial twist limits
    const localSwingGain = 1 - 0.54 * strainStrength;
    const localSwingKneeDeg = 25 - 16 * strainStrength; // 25° -> 17° (50%) -> 9° (100%)
    const localSwingMaxDeg = 54 - 28 * strainStrength; // 54° -> 40° (50%) -> 26° (100%)

    const twistGain = 1 - 0.48 * strainStrength;
    const twistKneeDeg = 34 - 22 * strainStrength; // 34° -> 23° (50%) -> 12° (100%)
    const twistMaxDeg = 58 - 34 * strainStrength; // 58° -> 41° (50%) -> 24° (100%)

    // Thoracic backward hyperextension (`Spine -> Spine1 -> Spine2`) C¹ soft-knee ceiling:
    // Leaves normal upright/archer extension (`<= kneeDeg`) 100% untouched (`gain = 1.0`, C¹ derivative = 1 at knee)
    // and smoothly saturates excessive single-joint backward chest-thrust (`> kneeDeg`) via `tanh`, while never touching forward flexion (`>= 0°`).
    const spineHyperExtKneeDeg = 14 - 6 * strainStrength; // 14° -> 11° (50%) -> 8° (100%) per single vertebra
    const spineHyperExtMaxDeg = 22 - 9 * strainStrength; // 22° -> 17.5° (50%) -> 13° (100%) per single vertebra

    const prevTwistBySide = { left: 0, right: 0 };

    for (let f = 0; f < frameCount; f++) {
      applyFramePoseToHierarchy(f);

      // 1-pre. Softly clamp excessive single-joint thoracic backward hyperextension (`pitch < -spineHyperExtKneeDeg`)
      //        across `Spine -> Spine1 -> Spine2` via C¹ `tanh` Swing-Twist saturation.
      if (spinePitchAxisByKey.size > 0) {
        let modifiedAnySpine = false;
        for (const spKey of ['spine', 'spine1', 'spine2'] as const) {
          const spStep = stepsByKey.get(spKey);
          const pitchAxis = spinePitchAxisByKey.get(spKey);
          if (!spStep || !pitchAxis) continue;

          const qRest = spStep.restLocalQuat;
          const qDelta = qRest.clone().invert().multiply(spStep.node.quaternion).normalize();
          if (qDelta.w < 0) {
            qDelta.set(-qDelta.x, -qDelta.y, -qDelta.z, -qDelta.w);
          }

          const proj =
            qDelta.x * pitchAxis.x + qDelta.y * pitchAxis.y + qDelta.z * pitchAxis.z;
          const vx = pitchAxis.x * proj;
          const vy = pitchAxis.y * proj;
          const vz = pitchAxis.z * proj;
          const pLen = Math.hypot(vx, vy, vz, qDelta.w);
          if (pLen < 1e-8) continue;

          let tx = vx / pLen;
          let ty = vy / pLen;
          let tz = vz / pLen;
          let tw = qDelta.w / pLen;
          if (tw < 0) {
            tx = -tx;
            ty = -ty;
            tz = -tz;
            tw = -tw;
          }

          const sinHalf = Math.hypot(tx, ty, tz);
          const sgn =
            tx * pitchAxis.x + ty * pitchAxis.y + tz * pitchAxis.z >= 0 ? 1 : -1;
          let pitchRad = sgn * 2 * Math.atan2(sinHalf, tw);
          const prevRad = prevSpinePitchRadByKey.get(spKey) ?? 0;
          if (f > 0) {
            while (pitchRad - prevRad > Math.PI) pitchRad -= Math.PI * 2;
            while (pitchRad - prevRad < -Math.PI) pitchRad += Math.PI * 2;
          }
          prevSpinePitchRadByKey.set(spKey, pitchRad);

          const pitchDeg = pitchRad * RAD2DEG;
          // Negative pitchDeg around +Left axis = backward thoracic hyperextension (chest thrust out)
          if (pitchDeg < -spineHyperExtKneeDeg) {
            const hyperExtDeg = -pitchDeg;
            const spanDeg = Math.max(3, spineHyperExtMaxDeg - spineHyperExtKneeDeg);
            const clampedExtDeg =
              spineHyperExtKneeDeg +
              spanDeg * Math.tanh((hyperExtDeg - spineHyperExtKneeDeg) / spanDeg);
            if (clampedExtDeg < hyperExtDeg - 0.02) {
              const qPitchInv = new THREE.Quaternion(-tx, -ty, -tz, tw);
              const qNonPitch = qDelta.clone().multiply(qPitchInv).normalize();
              const qPitchClamped = new THREE.Quaternion().setFromAxisAngle(
                pitchAxis,
                -clampedExtDeg * DEG2RAD,
              );
              const qSpLocalNew = qRest
                .clone()
                .multiply(qNonPitch)
                .multiply(qPitchClamped)
                .normalize();
              writeStepLocalQuat(spStep, f, qSpLocalNew);
              modifiedAnySpine = true;
            }
          }
        }
        if (modifiedAnySpine) {
          targetRoot.updateMatrixWorld(true);
        }
      }

      evaluateLiveProtectionCapsules(
        profile,
        (k) => bonesByKey.get(k),
        0,
        1.0,
        liveTorso,
      );
      if (!liveTorso.valid) continue;

      for (const side of ['left', 'right'] as const) {
        const sideSign: 1 | -1 = side === 'left' ? 1 : -1;
        const bindRef = bindArmTorsoCoords[side];
        const shStep = stepsByKey.get(`${side}shoulder`);
        const armStep = stepsByKey.get(`${side}arm`);
        const foreNode = bonesByKey.get(`${side}forearm`);
        if (!armStep || !foreNode) continue;

        // Capture raw pre-limiter UpperArm world orientation & aim vector
        armStep.node.getWorldQuaternion(qArmW);
        armStep.node.getWorldPosition(pArm);
        foreNode.getWorldPosition(pFore);
        vArmDir.subVectors(pFore, pArm);
        const armSegLen = vArmDir.length();
        if (armSegLen < 1e-5) continue;
        vArmDir.multiplyScalar(1 / armSegLen);

        // Bind arm direction reconstructed in the live upper-torso frame
        vBindWorld
          .set(0, 0, 0)
          .addScaledVector(liveTorso.leftAxis, sideSign * bindRef.xOut)
          .addScaledVector(liveTorso.upAxis, bindRef.yUp)
          .addScaledVector(liveTorso.forwardAxis, bindRef.zFwd)
          .normalize();

        // Coordinates in live upper-torso anatomical frame:
        // `xOut > 0` = outward away from torso, `xOut < 0` = crossed inward across chest
        const xOut = sideSign * vArmDir.dot(liveTorso.leftAxis);
        const yUp = vArmDir.dot(liveTorso.upAxis);
        const zFwd = vArmDir.dot(liveTorso.forwardAxis);

        let newXOut = xOut;
        let newYUp = yUp;
        let newZFwd = zFwd;

        // 1a. Soft-clamp horizontal forward chest-folding (`+zFwd` / `-xOut`) & posterior hyper-extension (`-zFwd`)
        const horizMag = Math.hypot(newXOut, newZFwd);
        if (horizMag > 0.14) {
          const curHorizDeg = Math.atan2(newZFwd, newXOut) * RAD2DEG;
          const deltaHorizDeg = curHorizDeg - bindRef.horizDeg;
          const clampedDeltaDeg =
            deltaHorizDeg >= 0
              ? softClampSignedDeg(
                  deltaHorizDeg,
                  excursionGain,
                  fwdHorizKneeDeg,
                  fwdHorizMaxDeg,
                )
              : softClampSignedDeg(
                  deltaHorizDeg,
                  excursionGain,
                  backHorizKneeDeg,
                  backHorizMaxDeg,
                );
          const newHorizRad = (bindRef.horizDeg + clampedDeltaDeg) * DEG2RAD;
          newXOut = horizMag * Math.cos(newHorizRad);
          newZFwd = horizMag * Math.sin(newHorizRad);
        }

        // 1b. Soft underarm ribcage clearance when arm folds downward toward torso (`yUp < -0.25`)
        if (newYUp < -0.25) {
          const downWeight = Math.min(1, (-newYUp - 0.25) / 0.65);
          const targetOut = (0.14 + 0.30 * strainStrength) * downWeight;
          if (newXOut < targetOut) {
            const deficit = targetOut - newXOut;
            newXOut = targetOut - 0.06 * Math.tanh(deficit / 0.06);
            const remSq = Math.max(0.04, 1 - newXOut * newXOut);
            const curYz = Math.max(1e-5, Math.hypot(newYUp, newZFwd));
            const sYz = Math.sqrt(remSq) / curYz;
            newYUp *= sYz;
            newZFwd *= sYz;
          }
        }

        vClampedDir
          .set(0, 0, 0)
          .addScaledVector(liveTorso.leftAxis, sideSign * newXOut)
          .addScaledVector(liveTorso.upAxis, newYUp)
          .addScaledVector(liveTorso.forwardAxis, newZFwd)
          .normalize();

        // 1c. 3D Torso-relative cone excursion soft-clamp (cushions extreme overhead/contorted swings)
        const coneAngleDeg = vBindWorld.angleTo(vClampedDir) * RAD2DEG;
        if (coneAngleDeg > 1e-3) {
          const clampedConeDeg = softClampSignedDeg(
            coneAngleDeg,
            coneGain,
            coneKneeDeg,
            coneMaxDeg,
          );
          if (clampedConeDeg < coneAngleDeg - 0.05) {
            const keepFrac = clampedConeDeg / coneAngleDeg;
            const qCone = new THREE.Quaternion().setFromUnitVectors(
              vBindWorld,
              vClampedDir,
            );
            qIdentity.identity().slerp(qCone, keepFrac);
            vClampedDir.copy(vBindWorld).applyQuaternion(qIdentity).normalize();
          }
        }

        qStrainWorld.setFromUnitVectors(vArmDir, vClampedDir);

        // 1d. Clavicle (`Shoulder`) ergonomic load sharing + local socket shear soft-clamp:
        //     Share a harmonious portion (`25% * strainStrength`) of the relieving rotation `qStrainWorld`
        //     onto `Shoulder` AND soft-clamp excessive clavicle socket shear relative to `Spine2`.
        if (shStep && shStep.node.parent) {
          shStep.node.getWorldQuaternion(qShW);
          qIdentity.identity();
          qClavicleShare
            .copy(qIdentity)
            .slerp(qStrainWorld, 0.25 * strainStrength)
            .normalize();
          const qShNewW = qClavicleShare.multiply(qShW).normalize();
          shStep.node.parent.getWorldQuaternion(qParentW);
          const qShLocal = qParentW.invert().multiply(qShNewW).normalize();

          const qShRest = shStep.restLocalQuat;
          const qShDelta = qShRest.clone().invert().multiply(qShLocal).normalize();
          if (qShDelta.w < 0) {
            qShDelta.set(-qShDelta.x, -qShDelta.y, -qShDelta.z, -qShDelta.w);
          }
          const shDeg = 2 * Math.acos(Math.min(1, qShDelta.w)) * RAD2DEG;
          if (shDeg > 0.1) {
            const clampedShDeg = softClampSignedDeg(
              shDeg,
              shGain,
              shKneeDeg,
              shMaxDeg,
            );
            qIdentity.identity().slerp(qShDelta, clampedShDeg / shDeg);
            qShLocal.copy(qShRest).multiply(qIdentity).normalize();
          }

          writeStepLocalQuat(shStep, f, qShLocal);
          shStep.node.updateMatrixWorld(true);
        }

        // Apply world relief onto `UpperArm`
        qArmW.premultiply(qStrainWorld).normalize();

        // 1e. Convert desired `qArmW` to `UpperArm` local quaternion (automatically deducting `Shoulder`'s contribution)
        //     and apply C¹ Swing-Twist soft-clamps on BOTH local socket swing AND axial twist!
        if (armStep.node.parent) {
          armStep.node.parent.getWorldQuaternion(qParentW);
          const qArmLocal = qParentW.invert().multiply(qArmW).normalize();

          if (armStep.upperArmLocalAimAxis) {
            const axis = armStep.upperArmLocalAimAxis;
            const qRest = armStep.restLocalQuat;
            const qDelta = qRest.clone().invert().multiply(qArmLocal).normalize();
            if (qDelta.w < 0) {
              qDelta.set(-qDelta.x, -qDelta.y, -qDelta.z, -qDelta.w);
            }
            const proj =
              qDelta.x * axis.x + qDelta.y * axis.y + qDelta.z * axis.z;
            const vx = axis.x * proj;
            const vy = axis.y * proj;
            const vz = axis.z * proj;
            const tLen = Math.hypot(vx, vy, vz, qDelta.w);

            if (tLen > 1e-8) {
              let tx = vx / tLen;
              let ty = vy / tLen;
              let tz = vz / tLen;
              let tw = qDelta.w / tLen;
              if (tw < 0) {
                tx = -tx;
                ty = -ty;
                tz = -tz;
                tw = -tw;
              }
              const sinHalf = Math.hypot(tx, ty, tz);
              const sgn =
                tx * axis.x + ty * axis.y + tz * axis.z >= 0 ? 1 : -1;
              let twRad = sgn * 2 * Math.atan2(sinHalf, tw);
              if (f > 0) {
                while (twRad - prevTwistBySide[side] > Math.PI)
                  twRad -= Math.PI * 2;
                while (twRad - prevTwistBySide[side] < -Math.PI)
                  twRad += Math.PI * 2;
              }
              prevTwistBySide[side] = twRad;

              const qTwistInv = new THREE.Quaternion(-tx, -ty, -tz, tw);
              const qSwing = qDelta.clone().multiply(qTwistInv).normalize();
              if (qSwing.w < 0) {
                qSwing.set(-qSwing.x, -qSwing.y, -qSwing.z, -qSwing.w);
              }

              // Soft-clamp local socket swing angle
              const swingDeg = 2 * Math.acos(Math.min(1, qSwing.w)) * RAD2DEG;
              if (swingDeg > 0.1) {
                const clampedSwingDeg = softClampSignedDeg(
                  swingDeg,
                  localSwingGain,
                  localSwingKneeDeg,
                  localSwingMaxDeg,
                );
                qIdentity.identity().slerp(qSwing, clampedSwingDeg / swingDeg);
                qSwing.copy(qIdentity).normalize();
              }

              // Soft-clamp unwrapped axial twist angle
              const clampedTwistDeg = softClampSignedDeg(
                twRad * RAD2DEG,
                twistGain,
                twistKneeDeg,
                twistMaxDeg,
              );
              const qTwistNew = new THREE.Quaternion().setFromAxisAngle(
                axis,
                clampedTwistDeg * DEG2RAD,
              );

              qArmLocal
                .copy(qRest)
                .multiply(qSwing)
                .multiply(qTwistNew)
                .normalize();
            }
          }

          writeStepLocalQuat(armStep, f, qArmLocal);
          armStep.node.updateMatrixWorld(true);
        }
      }
    }
  }

  // ---------------- PASS 2: DYNAMIC TORSO & HEAD CAPSULE PUSH-OUT + 2-BONE ARM IK ----------------
  if (doArmCollisionIk) {
    const rawDeltaL = new Float32Array(frameCount * 3);
    const rawDeltaR = new Float32Array(frameCount * 3);
    const rawPoleL = new Float32Array(frameCount * 3);
    const rawPoleR = new Float32Array(frameCount * 3);
    let anyArmCollision = false;

    const liveTorso: LiveEllipsoidCapsuleFrame = {
      valid: false,
      segA: new THREE.Vector3(),
      segB: new THREE.Vector3(),
      center: new THREE.Vector3(),
      leftAxis: new THREE.Vector3(),
      upAxis: new THREE.Vector3(),
      forwardAxis: new THREE.Vector3(),
      rx: 0.1,
      ry: 0.1,
      rz: 0.1,
      segmentLength: 0.2,
    };
    const liveHead: LiveEllipsoidCapsuleFrame = {
      ...liveTorso,
      segA: new THREE.Vector3(),
      segB: new THREE.Vector3(),
      center: new THREE.Vector3(),
      leftAxis: new THREE.Vector3(),
      upAxis: new THREE.Vector3(),
      forwardAxis: new THREE.Vector3(),
    };

    const pArm = new THREE.Vector3();
    const pFore = new THREE.Vector3();
    const pHand = new THREE.Vector3();
    const pPalm = new THREE.Vector3();
    const pForeMid = new THREE.Vector3();
    const pCandidate = new THREE.Vector3();
    const pPushed = new THREE.Vector3();

    // 2a. Measure per-frame smooth surface push-out vectors for Left & Right arms
    for (let f = 0; f < frameCount; f++) {
      applyFramePoseToHierarchy(f);
      evaluateLiveProtectionCapsules(
        profile,
        (k) => bonesByKey.get(k),
        settings.capsuleMarginCm,
        1.0,
        liveTorso,
        liveHead,
      );

      for (const side of ['left', 'right'] as const) {
        const sideSign: 1 | -1 = side === 'left' ? 1 : -1;
        const deltaArr = side === 'left' ? rawDeltaL : rawDeltaR;
        const poleArr = side === 'left' ? rawPoleL : rawPoleR;

        const armNode = bonesByKey.get(`${side}arm`);
        const foreNode = bonesByKey.get(`${side}forearm`);
        const handNode = bonesByKey.get(`${side}hand`);
        if (!armNode || !foreNode || !handNode) continue;

        armNode.getWorldPosition(pArm);
        foreNode.getWorldPosition(pFore);
        handNode.getWorldPosition(pHand);

        const midFingerNode =
          bonesByKey.get(`${side}handmiddle1`) ??
          bonesByKey.get(`${side}handindex1`);
        if (midFingerNode) {
          midFingerNode.getWorldPosition(pPalm);
        } else {
          pPalm
            .subVectors(pHand, pFore)
            .multiplyScalar(0.32)
            .add(pHand);
        }
        const palmOffset = pPalm.clone().sub(pHand);

        const tipFingerNode =
          bonesByKey.get(`${side}handmiddle3`) ??
          bonesByKey.get(`${side}handmiddle2`) ??
          bonesByKey.get(`${side}handthumb3`);
        const fingerTipOffset = tipFingerNode
          ? tipFingerNode.getWorldPosition(new THREE.Vector3()).sub(pHand)
          : palmOffset.clone().multiplyScalar(1.65);

        pCandidate.copy(pHand);
        let collided = false;

        // Push Hand wrist out of Torso & Head capsules
        if (
          pushPointOutOfEllipsoidCapsule(
            pCandidate,
            liveTorso,
            sideSign,
            false,
            pPushed,
          )
        ) {
          pCandidate.copy(pPushed);
          collided = true;
        }
        if (
          pushPointOutOfEllipsoidCapsule(
            pCandidate,
            liveHead,
            sideSign,
            false,
            pPushed,
          )
        ) {
          pCandidate.copy(pPushed);
          collided = true;
        }

        // Check Palm/Knuckle base AND curled Finger/Fist distal tip so archer draw fists or chest salutes never sink into chest/face
        for (const extraOffset of [palmOffset, fingerTipOffset]) {
          const pShifted = pCandidate.clone().add(extraOffset);
          if (
            pushPointOutOfEllipsoidCapsule(
              pShifted,
              liveTorso,
              sideSign,
              false,
              pPushed,
            )
          ) {
            pCandidate.add(pPushed.sub(pShifted));
            collided = true;
          }
          const pShiftedHead = pCandidate.clone().add(extraOffset);
          if (
            pushPointOutOfEllipsoidCapsule(
              pShiftedHead,
              liveHead,
              sideSign,
              false,
              pPushed,
            )
          ) {
            pCandidate.add(pPushed.sub(pShiftedHead));
            collided = true;
          }
        }

        // Check ForeArm midpoint so forearm shaft doesn't slice through wide chest/armor
        pForeMid.addVectors(pFore, pCandidate).multiplyScalar(0.5);
        if (
          pushPointOutOfEllipsoidCapsule(
            pForeMid,
            liveTorso,
            sideSign,
            false,
            pPushed,
          )
        ) {
          const midPush = pPushed.clone().sub(pForeMid);
          pCandidate.addScaledVector(midPush, 0.72);
          const o3 = f * 3;
          poleArr[o3] = midPush.x * 1.15;
          poleArr[o3 + 1] = midPush.y * 1.15;
          poleArr[o3 + 2] = midPush.z * 1.15;
          collided = true;
        }

        // Final safety check on wrist against Torso after palm/forearm adjustments
        if (collided) {
          if (
            pushPointOutOfEllipsoidCapsule(
              pCandidate,
              liveTorso,
              sideSign,
              true,
              pPushed,
            )
          ) {
            pCandidate.copy(pPushed);
          }
          if (
            pushPointOutOfEllipsoidCapsule(
              pCandidate,
              liveHead,
              sideSign,
              true,
              pPushed,
            )
          ) {
            pCandidate.copy(pPushed);
          }

          const o3 = f * 3;
          deltaArr[o3] = pCandidate.x - pHand.x;
          deltaArr[o3 + 1] = pCandidate.y - pHand.y;
          deltaArr[o3 + 2] = pCandidate.z - pHand.z;
          anyArmCollision = true;
        }
      }
    }

    if (anyArmCollision) {
      // 2b. Zero-phase temporal Gaussian smoothing `[0.22, 0.56, 0.22]` on wrist & pole offsets
      const smoothVecBuffer = (src: Float32Array): Float32Array => {
        if (frameCount < 3) return src;
        const pass1 = new Float32Array(src.length);
        const out = new Float32Array(src.length);
        for (let pass = 0; pass < 2; pass++) {
          const inp = pass === 0 ? src : pass1;
          const dst = pass === 0 ? pass1 : out;
          for (let f = 0; f < frameCount; f++) {
            const fm = Math.max(0, f - 1) * 3;
            const fc = f * 3;
            const fp = Math.min(frameCount - 1, f + 1) * 3;
            dst[fc] = 0.22 * inp[fm] + 0.56 * inp[fc] + 0.22 * inp[fp];
            dst[fc + 1] =
              0.22 * inp[fm + 1] + 0.56 * inp[fc + 1] + 0.22 * inp[fp + 1];
            dst[fc + 2] =
              0.22 * inp[fm + 2] + 0.56 * inp[fc + 2] + 0.22 * inp[fp + 2];
          }
        }
        return out;
      };

      const smoothDeltaL = smoothVecBuffer(rawDeltaL);
      const smoothDeltaR = smoothVecBuffer(rawDeltaR);
      const smoothPoleL = smoothVecBuffer(rawPoleL);
      const smoothPoleR = smoothVecBuffer(rawPoleR);

      // 2c. Solve Analytic 2-Bone Arm IK (`UpperArm -> ForeArm -> Hand`) on collided frames
      const qRootFk = new THREE.Quaternion();
      const qMidFk = new THREE.Quaternion();
      const qEndFk = new THREE.Quaternion();
      const qRootIk = new THREE.Quaternion();
      const qMidIk = new THREE.Quaternion();
      const qEndIk = new THREE.Quaternion();
      const qParentInv = new THREE.Quaternion();
      const vTargetHand = new THREE.Vector3();
      const vPoleBias = new THREE.Vector3();
      const vFallbackElbow = new THREE.Vector3();

      for (let f = 0; f < frameCount; f++) {
        const o3 = f * 3;
        const magL = Math.hypot(
          smoothDeltaL[o3],
          smoothDeltaL[o3 + 1],
          smoothDeltaL[o3 + 2],
        );
        const magR = Math.hypot(
          smoothDeltaR[o3],
          smoothDeltaR[o3 + 1],
          smoothDeltaR[o3 + 2],
        );
        if (magL < 1e-6 && magR < 1e-6) continue;

        applyFramePoseToHierarchy(f);
        evaluateLiveProtectionCapsules(
          profile,
          (k) => bonesByKey.get(k),
          settings.capsuleMarginCm,
          1.0,
          liveTorso,
          liveHead,
        );

        for (const side of ['left', 'right'] as const) {
          const sideSign: 1 | -1 = side === 'left' ? 1 : -1;
          const dArr = side === 'left' ? smoothDeltaL : smoothDeltaR;
          const pArr = side === 'left' ? smoothPoleL : smoothPoleR;
          if (
            Math.hypot(dArr[o3], dArr[o3 + 1], dArr[o3 + 2]) < 1e-6 &&
            Math.hypot(pArr[o3], pArr[o3 + 1], pArr[o3 + 2]) < 1e-6
          ) {
            continue;
          }

          const armStep = stepsByKey.get(`${side}arm`);
          const foreStep = stepsByKey.get(`${side}forearm`);
          const handStep = stepsByKey.get(`${side}hand`);
          if (!armStep || !foreStep || !handStep) continue;

          armStep.node.getWorldPosition(pArm);
          foreStep.node.getWorldPosition(pFore);
          handStep.node.getWorldPosition(pHand);

          vTargetHand.set(
            pHand.x + dArr[o3],
            pHand.y + dArr[o3 + 1],
            pHand.z + dArr[o3 + 2],
          );

          // Re-verify post-smoothing wrist, palm & finger-fist tip never dip back inside hard Torso or Head capsule!
          const midFNode =
            bonesByKey.get(`${side}handmiddle1`) ??
            bonesByKey.get(`${side}handindex1`);
          const tipFNode =
            bonesByKey.get(`${side}handmiddle3`) ??
            bonesByKey.get(`${side}handmiddle2`) ??
            bonesByKey.get(`${side}handthumb3`);
          const checkOffsets = [new THREE.Vector3(0, 0, 0)];
          if (midFNode) {
            checkOffsets.push(
              midFNode.getWorldPosition(new THREE.Vector3()).sub(pHand),
            );
          }
          if (tipFNode) {
            checkOffsets.push(
              tipFNode.getWorldPosition(new THREE.Vector3()).sub(pHand),
            );
          }
          for (const off of checkOffsets) {
            const pTest = vTargetHand.clone().add(off);
            if (
              pushPointOutOfEllipsoidCapsule(
                pTest,
                liveTorso,
                sideSign,
                true,
                pPushed,
              )
            ) {
              vTargetHand.add(pPushed.sub(pTest));
            }
            const pTestHead = vTargetHand.clone().add(off);
            if (
              pushPointOutOfEllipsoidCapsule(
                pTestHead,
                liveHead,
                sideSign,
                true,
                pPushed,
              )
            ) {
              vTargetHand.add(pPushed.sub(pTestHead));
            }
          }

          armStep.node.getWorldQuaternion(qRootFk);
          foreStep.node.getWorldQuaternion(qMidFk);
          handStep.node.getWorldQuaternion(qEndFk);

          vPoleBias.set(pArr[o3], pArr[o3 + 1], pArr[o3 + 2]);
          // Natural anatomical elbow fallback pole: backward & slightly outward relative to live torso
          vFallbackElbow
            .copy(liveTorso.forwardAxis)
            .multiplyScalar(-0.85)
            .addScaledVector(liveTorso.leftAxis, 0.52 * sideSign)
            .normalize();

          const solved = solveAnalyticTwoBoneIk(
            pArm,
            pFore,
            pHand,
            vTargetHand,
            vFallbackElbow,
            vPoleBias.lengthSq() > 1e-10 ? vPoleBias : null,
            0.25,
            qRootFk,
            qMidFk,
            qEndFk,
            qRootIk,
            qMidIk,
            qEndIk,
          );

          if (solved) {
            if (armStep.node.parent) {
              armStep.node.parent.getWorldQuaternion(qParentInv).invert();
            } else {
              qParentInv.identity();
            }
            const qArmLoc = qParentInv.multiply(qRootIk).normalize();
            writeStepLocalQuat(armStep, f, qArmLoc);

            const qForeLoc = qRootIk.clone().invert().multiply(qMidIk).normalize();
            writeStepLocalQuat(foreStep, f, qForeLoc);

            const qHandLoc = qMidIk.clone().invert().multiply(qEndIk).normalize();
            writeStepLocalQuat(handStep, f, qHandLoc);
          }
        }
      }
    }
  }

  // ---------------- PASS 3: ANALYTIC 2-BONE FOOT GROUND LOCK IK (`UpLeg -> Leg -> Foot`) ----------------
  if (doFootGroundIk) {
    const liftL = new Float32Array(frameCount);
    const liftR = new Float32Array(frameCount);
    let anyFootPenetration = false;

    const pFoot = new THREE.Vector3();
    const pToe = new THREE.Vector3();
    const floorY = profile.bindFloorY;

    for (let f = 0; f < frameCount; f++) {
      applyFramePoseToHierarchy(f);

      for (const side of ['left', 'right'] as const) {
        const footNode = bonesByKey.get(`${side}foot`);
        if (!footNode) continue;
        footNode.getWorldPosition(pFoot);

        const ankleClear =
          (side === 'left'
            ? profile.leftAnkleClearanceY
            : profile.rightAnkleClearanceY) * 0.9;
        const toeClear =
          (side === 'left'
            ? profile.leftToeClearanceY
            : profile.rightToeClearanceY) * 0.88;

        let minSoleY = pFoot.y - ankleClear;
        const toeNode = bonesByKey.get(`${side}toebase`);
        if (toeNode) {
          toeNode.getWorldPosition(pToe);
          minSoleY = Math.min(minSoleY, pToe.y - toeClear);
        }

        const penY = floorY - minSoleY;
        if (penY > 1e-4) {
          if (side === 'left') liftL[f] = penY;
          else liftR[f] = penY;
          anyFootPenetration = true;
        }
      }
    }

    if (anyFootPenetration) {
      // Smooth vertical lift slightly while keeping `>= rawLift` so soles never dip below `floorY`
      const smoothFloorLift = (raw: Float32Array): Float32Array => {
        if (frameCount < 3) return raw;
        const out = new Float32Array(frameCount);
        for (let f = 0; f < frameCount; f++) {
          const prev = raw[Math.max(0, f - 1)];
          const cur = raw[f];
          const next = raw[Math.min(frameCount - 1, f + 1)];
          out[f] = Math.max(cur, 0.2 * prev + 0.6 * cur + 0.2 * next);
        }
        return out;
      };

      const smoothL = smoothFloorLift(liftL);
      const smoothR = smoothFloorLift(liftR);

      const pUpLeg = new THREE.Vector3();
      const pLeg = new THREE.Vector3();
      const vTargetFoot = new THREE.Vector3();
      const vFallbackKnee = new THREE.Vector3(0, 0, 1);
      const qUpFk = new THREE.Quaternion();
      const qLegFk = new THREE.Quaternion();
      const qFootFk = new THREE.Quaternion();
      const qUpIk = new THREE.Quaternion();
      const qLegIk = new THREE.Quaternion();
      const qFootIk = new THREE.Quaternion();
      const qParentInv = new THREE.Quaternion();
      const liveTorso = evaluateLiveProtectionCapsules(
        profile,
        (k) => bonesByKey.get(k),
        0,
      ).torso;

      for (let f = 0; f < frameCount; f++) {
        if (smoothL[f] <= 1e-5 && smoothR[f] <= 1e-5) continue;

        applyFramePoseToHierarchy(f);
        evaluateLiveProtectionCapsules(
          profile,
          (k) => bonesByKey.get(k),
          0,
          1.0,
          liveTorso,
        );
        if (liveTorso.valid) {
          vFallbackKnee.copy(liveTorso.forwardAxis);
        } else {
          vFallbackKnee.set(0, 0, 1);
        }

        for (const side of ['left', 'right'] as const) {
          const dyLift = side === 'left' ? smoothL[f] : smoothR[f];
          if (dyLift <= 1e-5) continue;

          const upStep = stepsByKey.get(`${side}upleg`);
          const legStep = stepsByKey.get(`${side}leg`);
          const footStep = stepsByKey.get(`${side}foot`);
          if (!upStep || !legStep || !footStep) continue;

          upStep.node.getWorldPosition(pUpLeg);
          legStep.node.getWorldPosition(pLeg);
          footStep.node.getWorldPosition(pFoot);

          vTargetFoot.set(pFoot.x, pFoot.y + dyLift, pFoot.z);

          upStep.node.getWorldQuaternion(qUpFk);
          legStep.node.getWorldQuaternion(qLegFk);
          footStep.node.getWorldQuaternion(qFootFk);

          const solved = solveAnalyticTwoBoneIk(
            pUpLeg,
            pLeg,
            pFoot,
            vTargetFoot,
            vFallbackKnee,
            null,
            0.0, // Keep Foot world pitch/yaw level with ground!
            qUpFk,
            qLegFk,
            qFootFk,
            qUpIk,
            qLegIk,
            qFootIk,
          );

          if (solved) {
            if (upStep.node.parent) {
              upStep.node.parent.getWorldQuaternion(qParentInv).invert();
            } else {
              qParentInv.identity();
            }
            const qUpLoc = qParentInv.multiply(qUpIk).normalize();
            writeStepLocalQuat(upStep, f, qUpLoc);

            const qLegLoc = qUpIk.clone().invert().multiply(qLegIk).normalize();
            writeStepLocalQuat(legStep, f, qLegLoc);

            const qFootLoc = qLegIk.clone().invert().multiply(qFootIk).normalize();
            writeStepLocalQuat(footStep, f, qFootLoc);
          }
        }
      }
    }
  }
}
