import * as THREE from 'three';
import type {
  HoleFillResult,
  SeamAndHoleRepairResult,
  SeamPolishResult,
  SeamWeightSyncResult,
  SkinWeightDiagnosticsReport,
  WeightCleanResult,
  WeightSmoothResult,
  WeightSmoothScope,
} from '../types';
import type { RigFixerBinding } from '../fixer/BoneFixer';
import { extractLeafNodeName, normalizeBoneKey } from '../retarget/BoneAliases';

/**
 * Rig-Agnostic Weight X-Ray (Heatmap), Tearing/Topology Diagnostics,
 * Seam Weight Sync (`epsilon <= 1e-4`), 3D Hole Fill (UV/Normal/Weight Interpolated Patching),
 * Live Cross-Bleed Cleaner & Position-Welded (`epsilon <= 1e-5`) UV-Seam-Safe Laplacian Smoother.
 *
 * Strictly event-driven (zero work inside the 60 FPS `requestAnimationFrame` loop) and zero hardcode.
 */

const STRETCH_RATIO_THRESHOLD = 2.2;
const WELD_BASE_EPSILON = 1e-5;
const SEAM_SYNC_BASE_EPSILON = 1e-4;
const MAX_HOLE_LOOP_EDGES = 64;
const MAX_UNDO_SNAPSHOTS = 12;

type AnatomicalRegion =
  | 'lowerTorso'
  | 'upperTorso'
  | 'neckHead'
  | 'clavicle'
  | 'upperArm'
  | 'distalArm'
  | 'leg'
  | 'other';

type AnatomicalSide = 'left' | 'right' | 'center';

interface ClassifiedSkeletonBone {
  index: number;
  node: THREE.Bone;
  rawName: string;
  shortName: string;
  key: string;
  region: AnatomicalRegion;
  side: AnatomicalSide;
  /** Bind-pose joint position in `modelRoot` space */
  bindPos: THREE.Vector3;
}

interface BoneCapsuleSegment {
  boneIndex: number;
  region: AnatomicalRegion;
  side: AnatomicalSide;
  key: string;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  lengthSq: number;
}

interface PositionWeldedGraph {
  weldedCount: number;
  /** Length = vertexCount; maps raw split vertex `v` -> welded node `u` in `[0, weldedCount)` */
  vertToWelded: Int32Array;
  /** CSR offsets (length = weldedCount + 1) into `weldedToVertsFlat` */
  weldedToVertsOffsets: Int32Array;
  /** Flat array of raw vertex indices grouped by welded node */
  weldedToVertsFlat: Int32Array;
  /** CSR offsets (length = weldedCount + 1) into `adjNeighbors` */
  adjOffsets: Int32Array;
  /** Deduplicated undirected neighbor welded-node indices */
  adjNeighbors: Int32Array;
}

interface MeshGeometrySnapshot {
  vertexCount: number;
  attributes: Map<string, THREE.BufferAttribute>;
  morphAttributes: Record<string, THREE.BufferAttribute[]>;
  originalColorCopy: THREE.BufferAttribute | null;
  indexCopy: THREE.BufferAttribute | null;
  groupsCopy: Array<{ start: number; count: number; materialIndex?: number }>;
  restModelPositionsCopy: Float32Array;
}

interface ManagedSkinnedMesh {
  mesh: THREE.SkinnedMesh;
  geometry: THREE.BufferGeometry;
  skinIndexAttr: THREE.BufferAttribute;
  skinWeightAttr: THREE.BufferAttribute;
  originalMaterial: THREE.Material | THREE.Material[];
  originalColorAttr: THREE.BufferAttribute | null;
  xrayMaterial: THREE.MeshLambertMaterial;
  xrayColorAttr: THREE.BufferAttribute;

  /** Immutable initial vertex count, topology & skin backups for 1-click "Restore Original" & export matching */
  originalVertexCount: number;
  originalTopologyBackup: MeshGeometrySnapshot;
  originalSkinIndexBackup: Uint16Array | Uint8Array;
  originalSkinWeightBackup: Float32Array;
  /** Exact bind-pose bone palette (`numBones * 16`) in `modelRoot` space captured at load time */
  bindBonePalette: Float32Array;

  /** Bind-pose vertex positions in unscaled `modelRoot` space (length = vertCount * 3) */
  restModelPositions: Float32Array;
  /** Reusable scratch buffer for live-pose deformed vertex positions in `modelRoot` space */
  liveModelPositions: Float32Array;

  bonesInfo: ClassifiedSkeletonBone[];
  boneIndicesByKey: Map<string, number[]>;
  boneIndexByNode: Map<THREE.Object3D, number>;
  boneIndexByRawName: Map<string, number>;
  capsules: BoneCapsuleSegment[];

  rigHeight: number;
  sagittalOrigin: THREE.Vector3;
  sagittalLeftAxis: THREE.Vector3;
  sagittalUpAxis: THREE.Vector3;
  hipsBindPos: THREE.Vector3;
  leftShoulderBindPos: THREE.Vector3 | null;
  rightShoulderBindPos: THREE.Vector3 | null;
  leftElbowBindPos: THREE.Vector3 | null;
  rightElbowBindPos: THREE.Vector3 | null;

  weldedGraph: PositionWeldedGraph | null;
}

interface SkinUndoEntry {
  perMesh: Array<{
    skinIndexCopy: Uint16Array | Uint8Array;
    skinWeightCopy: Float32Array;
    geometrySnap?: MeshGeometrySnapshot;
  }>;
}

/**
 * Precomputed 256-entry linear-RGB lookup table for standard 5-stop weight heatmap:
 * `0.00`: Dark Navy (`#0e1742`)
 * `0.25`: Cyan (`#00d4ff`)
 * `0.50`: Green (`#22e160`)
 * `0.75`: Yellow (`#ffe020`)
 * `1.00`: Bright Red (`#ff2424`)
 */
const HEATMAP_LUT_LINEAR: Float32Array = (() => {
  const stops: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.0, 14 / 255, 23 / 255, 66 / 255],
    [0.25, 0 / 255, 212 / 255, 255 / 255],
    [0.5, 34 / 255, 225 / 255, 96 / 255],
    [0.75, 255 / 255, 224 / 255, 32 / 255],
    [1.0, 255 / 255, 36 / 255, 36 / 255],
  ];

  const lut = new Float32Array(256 * 3);
  const c = new THREE.Color();

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const span = s1[0] - s0[0];
    const u = span > 1e-6 ? (t - s0[0]) / span : 0;
    const sr = s0[1] + (s1[1] - s0[1]) * u;
    const sg = s0[2] + (s1[2] - s0[2]) * u;
    const sb = s0[3] + (s1[3] - s0[3]) * u;

    c.setRGB(sr, sg, sb, THREE.SRGBColorSpace);
    lut[i * 3] = c.r;
    lut[i * 3 + 1] = c.g;
    lut[i * 3 + 2] = c.b;
  }
  return lut;
})();

function classifyCanonicalBone(key: string): {
  region: AnatomicalRegion;
  side: AnatomicalSide;
} {
  if (!key) return { region: 'other', side: 'center' };

  const side: AnatomicalSide = key.startsWith('left')
    ? 'left'
    : key.startsWith('right')
      ? 'right'
      : 'center';

  if (key === 'hips' || key === 'spine' || key === 'spine1') {
    return { region: 'lowerTorso', side: 'center' };
  }
  if (key === 'spine2' || key.startsWith('spine3') || key.startsWith('spine4')) {
    return { region: 'upperTorso', side: 'center' };
  }
  if (
    key === 'neck' ||
    key.startsWith('neck') ||
    key === 'head' ||
    key === 'headtopend' ||
    key.startsWith('jaw') ||
    key.includes('eye')
  ) {
    return { region: 'neckHead', side: 'center' };
  }
  if (key === 'leftshoulder' || key === 'rightshoulder' || (side !== 'center' && key.includes('clavicle'))) {
    return { region: 'clavicle', side };
  }
  if (
    key === 'leftarm' ||
    key === 'rightarm' ||
    (side !== 'center' &&
      (key.startsWith('leftarm') ||
        key.startsWith('rightarm') ||
        key.includes('upperarm')))
  ) {
    return { region: 'upperArm', side };
  }
  if (key.includes('forearm') || key.includes('lowerarm') || key.includes('hand') || key.includes('wrist')) {
    return { region: 'distalArm', side };
  }
  if (
    key.includes('upleg') ||
    key.includes('thigh') ||
    key.includes('calf') ||
    key.includes('shin') ||
    key === 'leftleg' ||
    key === 'rightleg' ||
    key.startsWith('leftleg') ||
    key.startsWith('rightleg') ||
    key.includes('foot') ||
    key.includes('ankle') ||
    key.includes('toe')
  ) {
    return { region: 'leg', side };
  }

  return { region: 'other', side };
}

/**
 * Ensures `skinIndex` (as `Uint8Array` or `Uint16Array`) and `skinWeight` (as `Float32Array`)
 * are standalone mutable 4-component `THREE.BufferAttribute`s (de-interleaving if needed and
 * converting `FBXLoader` `Float32Array` joint indices into glTF-compliant `Uint16Array`).
 */
function ensureMutableSkinAttributes(
  geometry: THREE.BufferGeometry,
  boneCount: number,
): { skinIndex: THREE.BufferAttribute; skinWeight: THREE.BufferAttribute } | null {
  const rawIndex = geometry.getAttribute('skinIndex');
  const rawWeight = geometry.getAttribute('skinWeight');
  if (!rawIndex || !rawWeight || rawIndex.count !== rawWeight.count) {
    return null;
  }

  const count = rawIndex.count;
  const isInterleavedIdx = Boolean((rawIndex as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute);
  const isInterleavedWgt = Boolean((rawWeight as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute);

  let skinIndexAttr: THREE.BufferAttribute;
  const needsU16 = boneCount > 255 || rawIndex.array instanceof Uint16Array || rawIndex.array instanceof Uint32Array || rawIndex.array instanceof Float32Array;
  const validTypedIdx =
    !isInterleavedIdx &&
    rawIndex.itemSize === 4 &&
    ((!needsU16 && rawIndex.array instanceof Uint8Array) ||
      (needsU16 && rawIndex.array instanceof Uint16Array));

  if (validTypedIdx) {
    skinIndexAttr = rawIndex as THREE.BufferAttribute;
  } else {
    const idxArr = needsU16 ? new Uint16Array(count * 4) : new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      idxArr[o] = Math.max(0, Math.round(rawIndex.getX(i)));
      idxArr[o + 1] = Math.max(0, Math.round(rawIndex.getY(i)));
      idxArr[o + 2] = Math.max(0, Math.round(rawIndex.getZ(i)));
      idxArr[o + 3] = Math.max(0, Math.round(rawIndex.getW(i)));
    }
    skinIndexAttr = new THREE.BufferAttribute(idxArr, 4);
    geometry.setAttribute('skinIndex', skinIndexAttr);
  }

  let skinWeightAttr: THREE.BufferAttribute;
  if (!isInterleavedWgt && rawWeight.itemSize === 4 && rawWeight.array instanceof Float32Array) {
    skinWeightAttr = rawWeight as THREE.BufferAttribute;
  } else {
    const wgtArr = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      wgtArr[o] = rawWeight.getX(i);
      wgtArr[o + 1] = rawWeight.getY(i);
      wgtArr[o + 2] = rawWeight.getZ(i);
      wgtArr[o + 3] = rawWeight.getW(i);
    }
    skinWeightAttr = new THREE.BufferAttribute(wgtArr, 4);
    geometry.setAttribute('skinWeight', skinWeightAttr);
  }

  return { skinIndex: skinIndexAttr, skinWeight: skinWeightAttr };
}

function pointToSegmentDistanceSq(
  px: number,
  py: number,
  pz: number,
  seg: BoneCapsuleSegment,
): number {
  const vx = seg.bx - seg.ax;
  const vy = seg.by - seg.ay;
  const vz = seg.bz - seg.az;
  const wx = px - seg.ax;
  const wy = py - seg.ay;
  const wz = pz - seg.az;

  if (seg.lengthSq <= 1e-10) {
    return wx * wx + wy * wy + wz * wz;
  }

  let t = (wx * vx + wy * vy + wz * vz) / seg.lengthSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;

  const dx = px - (seg.ax + t * vx);
  const dy = py - (seg.ay + t * vy);
  const dz = pz - (seg.az + t * vz);
  return dx * dx + dy * dy + dz * dz;
}

function minCapsuleDistance(
  px: number,
  py: number,
  pz: number,
  capsules: readonly BoneCapsuleSegment[],
  predicate: (seg: BoneCapsuleSegment) => boolean,
): number {
  let bestSq = Infinity;
  for (let i = 0; i < capsules.length; i++) {
    const seg = capsules[i];
    if (!predicate(seg)) continue;
    const dSq = pointToSegmentDistanceSq(px, py, pz, seg);
    if (dSq < bestSq) bestSq = dSq;
  }
  return bestSq < Infinity ? Math.sqrt(bestSq) : Infinity;
}

/**
 * Evaluates exact LBS skinned vertex positions in `modelRoot`-local space (`invModelRootWorld * bone.matrixWorld * boneInverse * bindMatrix * pos`),
 * completely invariant to viewport `normalizedPivot` scaling or stage ground offsets.
 */
function evaluateModelSpaceSkinnedVertices(
  mesh: THREE.SkinnedMesh,
  skinIndexAttr: THREE.BufferAttribute,
  skinWeightAttr: THREE.BufferAttribute,
  invModelRootWorld: THREE.Matrix4,
  outPositions: Float32Array,
): void {
  const posAttr = mesh.geometry.getAttribute('position');
  if (!posAttr) return;

  const bones = mesh.skeleton.bones;
  const boneInverses = mesh.skeleton.boneInverses;
  const numBones = bones.length;

  // Precompute `M_j = invModelRootWorld * bone_j.matrixWorld * boneInverses[j] * bindMatrix`
  const bonePalette: Float32Array = new Float32Array(numBones * 16);
  const mWork = new THREE.Matrix4();
  const bindMat = mesh.bindMatrix;

  for (let j = 0; j < numBones; j++) {
    const bone = bones[j];
    const invBind = boneInverses[j];
    if (bone && invBind) {
      mWork
        .copy(invModelRootWorld)
        .multiply(bone.matrixWorld)
        .multiply(invBind)
        .multiply(bindMat);
    } else {
      mWork.copy(bindMat);
    }
    mWork.toArray(bonePalette, j * 16);
  }

  const siArr = skinIndexAttr.array;
  const swArr = skinWeightAttr.array;
  const vCount = posAttr.count;

  for (let v = 0; v < vCount; v++) {
    const lx = posAttr.getX(v);
    const ly = posAttr.getY(v);
    const lz = posAttr.getZ(v);

    const o4 = v * 4;
    let ox = 0;
    let oy = 0;
    let oz = 0;
    let wSum = 0;

    for (let k = 0; k < 4; k++) {
      const w = swArr[o4 + k];
      if (w <= 1e-7) continue;
      const bIdx = siArr[o4 + k];
      if (bIdx < 0 || bIdx >= numBones) continue;

      wSum += w;
      const m = bIdx * 16;
      ox += w * (bonePalette[m] * lx + bonePalette[m + 4] * ly + bonePalette[m + 8] * lz + bonePalette[m + 12]);
      oy += w * (bonePalette[m + 1] * lx + bonePalette[m + 5] * ly + bonePalette[m + 9] * lz + bonePalette[m + 13]);
      oz += w * (bonePalette[m + 2] * lx + bonePalette[m + 6] * ly + bonePalette[m + 10] * lz + bonePalette[m + 14]);
    }

    if (wSum <= 1e-7) {
      // Unweighted fallback -> un-deformed bind position
      mWork.copy(bindMat);
      const e = mWork.elements;
      ox = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
      oy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
      oz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
    }

    const o3 = v * 3;
    outPositions[o3] = ox;
    outPositions[o3 + 1] = oy;
    outPositions[o3 + 2] = oz;
  }
}

/**
 * Builds an exact Euclidean position-welded (`epsilon <= 1e-5`, auto-scaled for non-meter FBX units)
 * vertex adjacency graph so UV-seam split vertices are unified into shared topological nodes.
 */
function buildPositionWeldedGraph(geometry: THREE.BufferGeometry): PositionWeldedGraph {
  const posAttr = geometry.getAttribute('position');
  const vCount = posAttr ? posAttr.count : 0;
  if (vCount === 0) {
    return {
      weldedCount: 0,
      vertToWelded: new Int32Array(0),
      weldedToVertsOffsets: new Int32Array(1),
      weldedToVertsFlat: new Int32Array(0),
      adjOffsets: new Int32Array(1),
      adjNeighbors: new Int32Array(0),
    };
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  // For standard meter-scale .glb files (diag ~ 1.8m), diag * 4e-6 = 7.2e-6 <= 1e-5 -> uses exact 1e-5!
  // For 180-unit centimeter FBX files, scales proportionally so float32 ULP jitter at UV seams still welds cleanly.
  const eps = Math.max(WELD_BASE_EPSILON, diag * 4e-6);
  const epsSq = eps * eps;
  const invCell = 1 / (eps * 2);

  const vertToWelded = new Int32Array(vCount);
  const repX: number[] = [];
  const repY: number[] = [];
  const repZ: number[] = [];
  const gridBuckets = new Map<string, number[]>();

  for (let v = 0; v < vCount; v++) {
    const x = posAttr.getX(v);
    const y = posAttr.getY(v);
    const z = posAttr.getZ(v);

    const cx = Math.floor(x * invCell);
    const cy = Math.floor(y * invCell);
    const cz = Math.floor(z * invCell);

    // Only need to inspect the 8 cells touching `(x, y, z)` within radius `eps` (since cell width = 2 * eps)
    const ox = x * invCell - cx < 0.5 ? -1 : 1;
    const oy = y * invCell - cy < 0.5 ? -1 : 1;
    const oz = z * invCell - cz < 0.5 ? -1 : 1;

    let foundWelded = -1;
    for (let dx = 0; dx !== ox * 2; dx += ox) {
      for (let dy = 0; dy !== oy * 2; dy += oy) {
        for (let dz = 0; dz !== oz * 2; dz += oz) {
          const bucket = gridBuckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const cand = bucket[b];
            const ddx = x - repX[cand];
            const ddy = y - repY[cand];
            const ddz = z - repZ[cand];
            if (ddx * ddx + ddy * ddy + ddz * ddz <= epsSq) {
              foundWelded = cand;
              break;
            }
          }
          if (foundWelded >= 0) break;
        }
        if (foundWelded >= 0) break;
      }
      if (foundWelded >= 0) break;
    }

    if (foundWelded >= 0) {
      vertToWelded[v] = foundWelded;
    } else {
      const newId = repX.length;
      repX.push(x);
      repY.push(y);
      repZ.push(z);
      vertToWelded[v] = newId;
      const cellKey = `${cx},${cy},${cz}`;
      let bucket = gridBuckets.get(cellKey);
      if (!bucket) {
        bucket = [];
        gridBuckets.set(cellKey, bucket);
      }
      bucket.push(newId);
    }
  }

  const weldedCount = repX.length;

  // Build CSR `weldedToVerts`
  const counts = new Int32Array(weldedCount);
  for (let v = 0; v < vCount; v++) {
    counts[vertToWelded[v]] += 1;
  }
  const weldedToVertsOffsets = new Int32Array(weldedCount + 1);
  for (let u = 0; u < weldedCount; u++) {
    weldedToVertsOffsets[u + 1] = weldedToVertsOffsets[u] + counts[u];
  }
  const weldedToVertsFlat = new Int32Array(vCount);
  const writeCursor = new Int32Array(weldedToVertsOffsets.subarray(0, weldedCount));
  for (let v = 0; v < vCount; v++) {
    const u = vertToWelded[v];
    weldedToVertsFlat[writeCursor[u]++] = v;
  }

  // Build deduplicated undirected adjacency graph on welded nodes
  const neighborSets: Array<Set<number>> = new Array(weldedCount);
  for (let u = 0; u < weldedCount; u++) {
    neighborSets[u] = new Set<number>();
  }

  const indexAttr = geometry.getIndex();
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(vCount / 3);

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const i0 = indexAttr ? indexAttr.getX(base) : base;
    const i1 = indexAttr ? indexAttr.getX(base + 1) : base + 1;
    const i2 = indexAttr ? indexAttr.getX(base + 2) : base + 2;

    const u0 = vertToWelded[i0];
    const u1 = vertToWelded[i1];
    const u2 = vertToWelded[i2];

    if (u0 !== u1) {
      neighborSets[u0].add(u1);
      neighborSets[u1].add(u0);
    }
    if (u1 !== u2) {
      neighborSets[u1].add(u2);
      neighborSets[u2].add(u1);
    }
    if (u2 !== u0) {
      neighborSets[u2].add(u0);
      neighborSets[u0].add(u2);
    }
  }

  let totalHalfEdges = 0;
  for (let u = 0; u < weldedCount; u++) {
    totalHalfEdges += neighborSets[u].size;
  }

  const adjOffsets = new Int32Array(weldedCount + 1);
  const adjNeighbors = new Int32Array(totalHalfEdges);
  let edgePtr = 0;
  for (let u = 0; u < weldedCount; u++) {
    adjOffsets[u] = edgePtr;
    neighborSets[u].forEach((nb) => {
      adjNeighbors[edgePtr++] = nb;
    });
  }
  adjOffsets[weldedCount] = edgePtr;

  return {
    weldedCount,
    vertToWelded,
    weldedToVertsOffsets,
    weldedToVertsFlat,
    adjOffsets,
    adjNeighbors,
  };
}

function writeNormalizedTop4Slot(
  pairs: Array<{ boneIdx: number; weight: number }>,
  outIdxArr: Uint16Array | Uint8Array,
  outWgtArr: Float32Array,
  offset4: number,
  fallbackBoneIdx: number,
): void {
  pairs.sort((a, b) => b.weight - a.weight);

  let count = 0;
  let sum = 0;
  for (let i = 0; i < pairs.length && count < 4; i++) {
    if (pairs[i].weight > 1e-6) {
      sum += pairs[i].weight;
      count += 1;
    }
  }

  if (count === 0 || sum <= 1e-7) {
    outIdxArr[offset4] = fallbackBoneIdx;
    outIdxArr[offset4 + 1] = 0;
    outIdxArr[offset4 + 2] = 0;
    outIdxArr[offset4 + 3] = 0;
    outWgtArr[offset4] = 1.0;
    outWgtArr[offset4 + 1] = 0;
    outWgtArr[offset4 + 2] = 0;
    outWgtArr[offset4 + 3] = 0;
    return;
  }

  let runningSum = 0;
  for (let k = 0; k < 4; k++) {
    if (k < count) {
      outIdxArr[offset4 + k] = pairs[k].boneIdx;
      const wNorm = pairs[k].weight / sum;
      outWgtArr[offset4 + k] = wNorm;
      if (k > 0) runningSum += wNorm;
    } else {
      outIdxArr[offset4 + k] = 0;
      outWgtArr[offset4 + k] = 0;
    }
  }
  // Guarantee exact floating-point sum === 1.0 on dominant slot
  outWgtArr[offset4] = Math.max(0, 1.0 - runningSum);
}

export class SkinWeightDoctor {
  private modelRoot: THREE.Object3D | null = null;
  private rigBinding: RigFixerBinding | null = null;
  private meshes: ManagedSkinnedMesh[] = [];
  private undoStack: SkinUndoEntry[] = [];
  private isModified = false;

  private xrayEnabled = false;
  private xraySuspendedForExport = false;
  private wireframeEnabled = false;
  private doubleSideEnabled = false;
  private readonly originalMaterialSides = new Map<THREE.Material, THREE.Side>();
  private activeBoneKey = 'head';

  private lastDiagnostics: SkinWeightDiagnosticsReport | null = null;

  /** Binds to the newly mounted character on stage (called once per character load in clean bind pose). */
  public bindToRig(
    modelRoot: THREE.Object3D | null,
    rigBinding: RigFixerBinding | null,
  ): void {
    // Restore previous meshes cleanly before detaching
    if (this.xrayEnabled && !this.xraySuspendedForExport) {
      this.applyXRayMaterialState(false);
    }
    if (this.doubleSideEnabled) {
      this.applyDoubleSideMaterialState(false);
    }
    this.originalMaterialSides.clear();

    this.modelRoot = modelRoot;
    this.rigBinding = rigBinding;
    this.meshes = [];
    this.undoStack = [];
    this.isModified = false;
    this.lastDiagnostics = null;

    if (!modelRoot) return;

    modelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (mat && !this.originalMaterialSides.has(mat)) {
          this.originalMaterialSides.set(mat, mat.side);
        }
      }
    });

    modelRoot.updateMatrixWorld(true);
    const invModelRootWorld = modelRoot.matrixWorld.clone().invert();

    modelRoot.traverse((obj) => {
      const skinned = obj as THREE.SkinnedMesh;
      if (!skinned.isSkinnedMesh || !skinned.geometry || !skinned.skeleton) return;
      if (skinned.visible === false || skinned.skeleton.bones.length === 0) return;
      const posAttr = skinned.geometry.getAttribute('position');
      if (!posAttr || posAttr.count === 0) return;

      const mutable = ensureMutableSkinAttributes(
        skinned.geometry,
        skinned.skeleton.bones.length,
      );
      if (!mutable) return;

      // Exclude unweighted / zero-sum dummy or detached prop meshes lacking valid skin weights
      const swCheck = mutable.skinWeight.array;
      let nonZeroVerts = 0;
      for (let v = 0; v < posAttr.count; v++) {
        const o4 = v * 4;
        if (swCheck[o4] + swCheck[o4 + 1] + swCheck[o4 + 2] + swCheck[o4 + 3] > 0.05) {
          nonZeroVerts += 1;
        }
      }
      if (nonZeroVerts === 0) return;

      const existingColor = skinned.geometry.getAttribute('color');
      let originalColorAttr: THREE.BufferAttribute | null = null;
      if (existingColor) {
        if ((existingColor as THREE.BufferAttribute).isBufferAttribute) {
          originalColorAttr = (existingColor as THREE.BufferAttribute).clone();
        } else {
          const cArr = new Float32Array(existingColor.count * 3);
          for (let i = 0; i < existingColor.count; i++) {
            cArr[i * 3] = existingColor.getX(i);
            cArr[i * 3 + 1] = existingColor.getY(i);
            cArr[i * 3 + 2] = existingColor.getZ(i);
          }
          originalColorAttr = new THREE.BufferAttribute(cArr, 3);
        }
      }

      const xrayColorAttr = new THREE.BufferAttribute(
        new Float32Array(posAttr.count * 3),
        3,
      );
      const xrayMaterial = new THREE.MeshLambertMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        wireframe: this.wireframeEnabled,
      });

      const siArr = mutable.skinIndex.array;
      const originalSkinIndexBackup =
        siArr instanceof Uint16Array
          ? new Uint16Array(siArr)
          : new Uint8Array(siArr as Uint8Array);
      const originalSkinWeightBackup = new Float32Array(
        mutable.skinWeight.array as Float32Array,
      );

      const restModelPositions = new Float32Array(posAttr.count * 3);
      const liveModelPositions = new Float32Array(posAttr.count * 3);
      evaluateModelSpaceSkinnedVertices(
        skinned,
        mutable.skinIndex,
        mutable.skinWeight,
        invModelRootWorld,
        restModelPositions,
      );

      // Capture immutable bind-pose bone palette (`invModelRootWorld * bone.matrixWorld * boneInverse * bindMatrix`)
      const bindBones = skinned.skeleton.bones;
      const bindInvs = skinned.skeleton.boneInverses;
      const bindBonePalette = new Float32Array(bindBones.length * 16);
      const mBindWork = new THREE.Matrix4();
      for (let j = 0; j < bindBones.length; j++) {
        const b = bindBones[j];
        const invB = bindInvs[j];
        if (b && invB) {
          mBindWork
            .copy(invModelRootWorld)
            .multiply(b.matrixWorld)
            .multiply(invB)
            .multiply(skinned.bindMatrix);
        } else {
          mBindWork.copy(skinned.bindMatrix);
        }
        mBindWork.toArray(bindBonePalette, j * 16);
      }

      const initialAttributes = new Map<string, THREE.BufferAttribute>();
      for (const attrName of Object.keys(skinned.geometry.attributes)) {
        if (attrName === 'color') continue;
        const a = skinned.geometry.getAttribute(attrName);
        if ((a as THREE.BufferAttribute).isBufferAttribute) {
          initialAttributes.set(attrName, (a as THREE.BufferAttribute).clone());
        }
      }
      const initialMorphAttributes: Record<string, THREE.BufferAttribute[]> = {};
      for (const [mKey, mList] of Object.entries(skinned.geometry.morphAttributes)) {
        initialMorphAttributes[mKey] = mList
          .filter((a): a is THREE.BufferAttribute => Boolean((a as THREE.BufferAttribute).isBufferAttribute))
          .map((a) => a.clone());
      }
      const rawIdxAttr = skinned.geometry.getIndex();
      const originalTopologyBackup: MeshGeometrySnapshot = {
        vertexCount: posAttr.count,
        attributes: initialAttributes,
        morphAttributes: initialMorphAttributes,
        originalColorCopy: originalColorAttr ? originalColorAttr.clone() : null,
        indexCopy: rawIdxAttr ? rawIdxAttr.clone() : null,
        groupsCopy: skinned.geometry.groups.map((g) => ({ ...g })),
        restModelPositionsCopy: new Float32Array(restModelPositions),
      };

      // Classify skeleton bones & compute bind-pose joint positions in `modelRoot` space
      const bones = skinned.skeleton.bones;
      const boneIndicesByKey = new Map<string, number[]>();
      const boneIndexByNode = new Map<THREE.Object3D, number>();
      const boneIndexByRawName = new Map<string, number>();
      const bonesInfo: ClassifiedSkeletonBone[] = new Array(bones.length);

      for (let j = 0; j < bones.length; j++) {
        const b = bones[j];
        const rawName = b?.name ?? `bone_${j}`;
        const leaf = extractLeafNodeName(rawName);
        const key = normalizeBoneKey(leaf);
        const cls = classifyCanonicalBone(key);
        const shortName = leaf.replace(/^mixamorig\d*[:_.\-\s]*/i, '') || rawName;

        const bindPos = b
          ? b.getWorldPosition(new THREE.Vector3()).applyMatrix4(invModelRootWorld)
          : new THREE.Vector3();

        bonesInfo[j] = {
          index: j,
          node: b,
          rawName,
          shortName,
          key,
          region: cls.region,
          side: cls.side,
          bindPos,
        };

        if (b) boneIndexByNode.set(b, j);
        if (!boneIndexByRawName.has(rawName)) boneIndexByRawName.set(rawName, j);
        if (leaf && !boneIndexByRawName.has(leaf)) boneIndexByRawName.set(leaf, j);
        if (key) {
          let list = boneIndicesByKey.get(key);
          if (!list) {
            list = [];
            boneIndicesByKey.set(key, list);
          }
          list.push(j);
        }
      }

      // Build bone-to-child capsule segments in `modelRoot` bind space
      const capsules: BoneCapsuleSegment[] = [];
      for (let j = 0; j < bonesInfo.length; j++) {
        const info = bonesInfo[j];
        if (!info.node || info.region === 'other') continue;

        let addedChildSeg = false;
        for (let c = 0; c < info.node.children.length; c++) {
          const childIdx = boneIndexByNode.get(info.node.children[c]);
          if (childIdx === undefined) continue;
          const childInfo = bonesInfo[childIdx];
          const dx = childInfo.bindPos.x - info.bindPos.x;
          const dy = childInfo.bindPos.y - info.bindPos.y;
          const dz = childInfo.bindPos.z - info.bindPos.z;
          const lenSq = dx * dx + dy * dy + dz * dz;
          if (lenSq > 1e-10) {
            capsules.push({
              boneIndex: j,
              region: info.region,
              side: info.side,
              key: info.key,
              ax: info.bindPos.x,
              ay: info.bindPos.y,
              az: info.bindPos.z,
              bx: childInfo.bindPos.x,
              by: childInfo.bindPos.y,
              bz: childInfo.bindPos.z,
              lengthSq: lenSq,
            });
            addedChildSeg = true;
          }
        }

        if (!addedChildSeg) {
          capsules.push({
            boneIndex: j,
            region: info.region,
            side: info.side,
            key: info.key,
            ax: info.bindPos.x,
            ay: info.bindPos.y,
            az: info.bindPos.z,
            bx: info.bindPos.x,
            by: info.bindPos.y,
            bz: info.bindPos.z,
            lengthSq: 0,
          });
        }
      }

      // Measure dynamic rigHeight & sagittal midplane in `modelRoot` space
      let minY = Infinity;
      let maxY = -Infinity;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let v = 0; v < posAttr.count; v++) {
        const x = restModelPositions[v * 3];
        const y = restModelPositions[v * 3 + 1];
        const z = restModelPositions[v * 3 + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }

      const findPrimaryBonePos = (k: string): THREE.Vector3 | null => {
        const arr = boneIndicesByKey.get(k);
        if (!arr || arr.length === 0) return null;
        return bonesInfo[arr[0]].bindPos.clone();
      };

      const pHips =
        findPrimaryBonePos('hips') ??
        new THREE.Vector3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      const pHead = findPrimaryBonePos('head') ?? findPrimaryBonePos('neck');

      const sagittalUpAxis = new THREE.Vector3(0, 1, 0);
      if (pHead && pHead.distanceToSquared(pHips) > 1e-6) {
        const upCand = pHead.clone().sub(pHips);
        if (upCand.lengthSq() > 1e-6) sagittalUpAxis.copy(upCand).normalize();
      }

      const rigHeight = Math.max(1e-3, maxY - minY);

      const pLThigh = findPrimaryBonePos('leftupleg');
      const pRThigh = findPrimaryBonePos('rightupleg');
      const pLArm = findPrimaryBonePos('leftarm') ?? findPrimaryBonePos('leftshoulder');
      const pRArm = findPrimaryBonePos('rightarm') ?? findPrimaryBonePos('rightshoulder');

      const sagittalLeftAxis = new THREE.Vector3(1, 0, 0);
      if (pLThigh && pRThigh && pLThigh.distanceToSquared(pRThigh) > 1e-7) {
        sagittalLeftAxis
          .copy(pLThigh)
          .sub(pRThigh)
          .addScaledVector(sagittalUpAxis, -pLThigh.clone().sub(pRThigh).dot(sagittalUpAxis))
          .normalize();
      } else if (pLArm && pRArm && pLArm.distanceToSquared(pRArm) > 1e-7) {
        sagittalLeftAxis
          .copy(pLArm)
          .sub(pRArm)
          .addScaledVector(sagittalUpAxis, -pLArm.clone().sub(pRArm).dot(sagittalUpAxis))
          .normalize();
      }

      const sagittalOrigin =
        pLThigh && pRThigh
          ? pLThigh.clone().add(pRThigh).multiplyScalar(0.5)
          : pHips.clone();

      this.meshes.push({
        mesh: skinned,
        geometry: skinned.geometry,
        skinIndexAttr: mutable.skinIndex,
        skinWeightAttr: mutable.skinWeight,
        originalMaterial: skinned.material,
        originalColorAttr,
        xrayMaterial,
        xrayColorAttr,
        originalVertexCount: posAttr.count,
        originalTopologyBackup,
        originalSkinIndexBackup,
        originalSkinWeightBackup,
        bindBonePalette,
        restModelPositions,
        liveModelPositions,
        bonesInfo,
        boneIndicesByKey,
        boneIndexByNode,
        boneIndexByRawName,
        capsules,
        rigHeight,
        sagittalOrigin,
        sagittalLeftAxis,
        sagittalUpAxis,
        hipsBindPos: pHips,
        leftShoulderBindPos: findPrimaryBonePos('leftarm') ?? findPrimaryBonePos('leftshoulder'),
        rightShoulderBindPos: findPrimaryBonePos('rightarm') ?? findPrimaryBonePos('rightshoulder'),
        leftElbowBindPos: findPrimaryBonePos('leftforearm'),
        rightElbowBindPos: findPrimaryBonePos('rightforearm'),
        weldedGraph: null,
      });
    });

    if (this.doubleSideEnabled) {
      this.applyDoubleSideMaterialState(true);
    }
    if (this.xrayEnabled && !this.xraySuspendedForExport && this.meshes.length > 0) {
      this.applyXRayMaterialState(true);
      this.refreshXRayHeatmap();
    }
  }

  public isDoubleSideEnabled(): boolean {
    return this.doubleSideEnabled;
  }

  public setDoubleSideEnabled(enabled: boolean): void {
    if (this.doubleSideEnabled === enabled) return;
    this.doubleSideEnabled = enabled;
    this.applyDoubleSideMaterialState(enabled);
  }

  public toggleDoubleSide(): boolean {
    this.setDoubleSideEnabled(!this.doubleSideEnabled);
    return this.doubleSideEnabled;
  }

  private applyDoubleSideMaterialState(enableDoubleSide: boolean): void {
    this.originalMaterialSides.forEach((origSide, mat) => {
      const nextSide = enableDoubleSide ? THREE.DoubleSide : origSide;
      if (mat.side !== nextSide) {
        mat.side = nextSide;
        mat.needsUpdate = true;
      }
    });
  }

  public hasSkinnedMeshes(): boolean {
    return this.meshes.length > 0;
  }

  public isXRayEnabled(): boolean {
    return this.xrayEnabled;
  }

  public setXRayEnabled(enabled: boolean): void {
    if (this.xrayEnabled === enabled) return;
    this.xrayEnabled = enabled;
    if (!this.xraySuspendedForExport) {
      this.applyXRayMaterialState(enabled);
      if (enabled) {
        this.refreshXRayHeatmap();
      }
    }
  }

  public toggleXRay(): boolean {
    this.setXRayEnabled(!this.xrayEnabled);
    return this.xrayEnabled;
  }

  public setWireframeState(wireframe: boolean): void {
    this.wireframeEnabled = wireframe;
    for (let i = 0; i < this.meshes.length; i++) {
      this.meshes[i].xrayMaterial.wireframe = wireframe;
      const orig = this.meshes[i].originalMaterial;
      const mats = Array.isArray(orig) ? orig : [orig];
      for (const m of mats) {
        if (m && 'wireframe' in m) {
          (m as THREE.MeshStandardMaterial).wireframe = wireframe;
        }
      }
    }
  }

  public getActiveBoneKey(): string {
    return this.activeBoneKey;
  }

  /** Updates the selected bone for the Weight X-Ray heatmap and repaints immediately if X-Ray is on. */
  public setActiveBoneKey(boneKey: string): void {
    if (!boneKey) return;
    this.activeBoneKey = boneKey;
    if (this.xrayEnabled && !this.xraySuspendedForExport) {
      this.refreshXRayHeatmap();
    }
  }

  public getUndoCount(): number {
    return this.undoStack.length;
  }

  public hasWeightModifications(): boolean {
    return this.isModified;
  }

  /** Temporarily restores original PBR materials & vertex color attributes before `.glb` export. */
  public suspendXRayForExport(): void {
    if (this.xraySuspendedForExport) return;
    this.xraySuspendedForExport = true;
    if (this.xrayEnabled) {
      this.applyXRayMaterialState(false);
    }
  }

  /** Restores Weight X-Ray heatmap view after `.glb` export completes. */
  public resumeXRayAfterExport(): void {
    if (!this.xraySuspendedForExport) return;
    this.xraySuspendedForExport = false;
    if (this.xrayEnabled) {
      this.applyXRayMaterialState(true);
      this.refreshXRayHeatmap();
    }
  }

  /**
   * Copies current repaired geometry (including 3D Hole Fill triangles & interpolated UVs/normals)
   * and locked/smoothed `skinIndex` / `skinWeight` buffers onto a clean bind-pose export clone,
   * guaranteeing original PBR materials and zero heatmap `color` (`COLOR_0`) leakage in `.glb` output.
   */
  public copyCurrentSkinAttributesToClone(cleanClone: THREE.Object3D): void {
    if (this.meshes.length === 0) return;

    const cloneSkinnedMeshes: THREE.SkinnedMesh[] = [];
    cleanClone.traverse((obj) => {
      const sk = obj as THREE.SkinnedMesh;
      if (sk.isSkinnedMesh && sk.geometry) {
        cloneSkinnedMeshes.push(sk);
      }
    });

    for (let i = 0; i < this.meshes.length; i++) {
      const src = this.meshes[i];
      // Match against `src.originalVertexCount` so hole-patched meshes match the unpatched source clone 1:1
      let dst =
        cloneSkinnedMeshes.find(
          (m) =>
            m.name === src.mesh.name &&
            m.geometry.getAttribute('position')?.count === src.originalVertexCount,
        ) ?? cloneSkinnedMeshes[i];

      if (!dst || !dst.geometry) continue;

      const curVertCount = src.skinWeightAttr.count;
      const topologyExpanded = curVertCount !== src.originalVertexCount;

      if (!topologyExpanded) {
        const dstPos = dst.geometry.getAttribute('position');
        if (!dstPos || dstPos.count !== curVertCount) continue;
        dst.geometry = dst.geometry.clone();

        const srcPos = src.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (srcPos && srcPos.isBufferAttribute && srcPos.count === curVertCount) {
          dst.geometry.setAttribute('position', srcPos.clone());
        }
        const srcNorm = src.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
        if (srcNorm && srcNorm.isBufferAttribute && srcNorm.count === curVertCount) {
          dst.geometry.setAttribute('normal', srcNorm.clone());
        }

        const siCopy =
          src.skinIndexAttr.array instanceof Uint16Array
            ? new Uint16Array(src.skinIndexAttr.array)
            : new Uint8Array(src.skinIndexAttr.array as Uint8Array);
        const swCopy = new Float32Array(src.skinWeightAttr.array as Float32Array);

        dst.geometry.setAttribute('skinIndex', new THREE.BufferAttribute(siCopy, 4));
        dst.geometry.setAttribute('skinWeight', new THREE.BufferAttribute(swCopy, 4));

        if (src.originalColorAttr) {
          dst.geometry.setAttribute('color', src.originalColorAttr.clone());
        } else {
          dst.geometry.deleteAttribute('color');
        }
        dst.geometry.computeBoundingBox();
        dst.geometry.computeBoundingSphere();
      } else {
        // Export full patched geometry (positions, normals, UVs, tangents, patched indices & skin weights)
        const exportedGeo = new THREE.BufferGeometry();
        for (const attrName of Object.keys(src.geometry.attributes)) {
          if (attrName === 'color') continue;
          const attr = src.geometry.getAttribute(attrName);
          if ((attr as THREE.BufferAttribute).isBufferAttribute) {
            exportedGeo.setAttribute(attrName, (attr as THREE.BufferAttribute).clone());
          }
        }
        if (src.originalColorAttr) {
          exportedGeo.setAttribute('color', src.originalColorAttr.clone());
        }
        const srcIndex = src.geometry.getIndex();
        if (srcIndex) {
          exportedGeo.setIndex(srcIndex.clone());
        }
        for (const grp of src.geometry.groups) {
          exportedGeo.addGroup(grp.start, grp.count, grp.materialIndex);
        }
        for (const [mKey, mList] of Object.entries(src.geometry.morphAttributes)) {
          exportedGeo.morphAttributes[mKey] = mList.map((a) => a.clone());
        }
        exportedGeo.morphTargetsRelative = src.geometry.morphTargetsRelative;
        exportedGeo.computeBoundingBox();
        exportedGeo.computeBoundingSphere();
        dst.geometry = exportedGeo;
      }
    }

    // When `Çift Yüzey (DoubleSide)` toggle is active, apply `THREE.DoubleSide` onto export clone
    // so `GLTFExporter` serializes `"doubleSided": true` into the exported `.glb` materials.
    if (this.doubleSideEnabled) {
      cleanClone.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (m) {
            m.side = THREE.DoubleSide;
            m.needsUpdate = true;
          }
        }
      });
    }
  }

  private applyXRayMaterialState(enableXRay: boolean): void {
    for (let i = 0; i < this.meshes.length; i++) {
      const entry = this.meshes[i];
      if (enableXRay) {
        entry.xrayMaterial.wireframe = this.wireframeEnabled;
        entry.geometry.setAttribute('color', entry.xrayColorAttr);
        entry.mesh.material = entry.xrayMaterial;
        entry.xrayMaterial.needsUpdate = true;
      } else {
        if (entry.originalColorAttr) {
          entry.geometry.setAttribute('color', entry.originalColorAttr.clone());
        } else {
          entry.geometry.deleteAttribute('color');
        }
        entry.mesh.material = entry.originalMaterial;
        const mats = Array.isArray(entry.originalMaterial)
          ? entry.originalMaterial
          : [entry.originalMaterial];
        for (const m of mats) {
          if (m) {
            if ('wireframe' in m) {
              (m as THREE.MeshStandardMaterial).wireframe = this.wireframeEnabled;
            }
            m.side = this.doubleSideEnabled
              ? THREE.DoubleSide
              : (this.originalMaterialSides.get(m) ?? m.side);
            m.needsUpdate = true;
          }
        }
      }
    }
  }

  private resolveTargetBoneIndicesForMesh(
    entry: ManagedSkinnedMesh,
    boneKey: string,
  ): Set<number> {
    const indices = new Set<number>();
    const bound =
      this.rigBinding?.bonesByKey.get(boneKey) ??
      this.rigBinding?.bonesByRawName.get(boneKey);

    if (bound) {
      const exactByNode = entry.boneIndexByNode.get(bound.node);
      if (exactByNode !== undefined) {
        indices.add(exactByNode);
        return indices;
      }
      const exactByName = entry.boneIndexByRawName.get(bound.rawName);
      if (exactByName !== undefined) {
        indices.add(exactByName);
        return indices;
      }
    }

    const byKey = entry.boneIndicesByKey.get(boneKey);
    if (byKey) {
      for (let i = 0; i < byKey.length; i++) indices.add(byKey[i]);
    }
    const byRaw = entry.boneIndexByRawName.get(boneKey);
    if (byRaw !== undefined) indices.add(byRaw);

    return indices;
  }

  /** Repaints `geometry.attributes.color` across all SkinnedMeshes for `this.activeBoneKey` (`< 0.2 ms`). */
  public refreshXRayHeatmap(): void {
    if (!this.xrayEnabled || this.xraySuspendedForExport) return;

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const targetBoneIndices = this.resolveTargetBoneIndicesForMesh(
        entry,
        this.activeBoneKey,
      );
      const hasSingleIdx = targetBoneIndices.size === 1;
      const singleTargetIdx = hasSingleIdx
        ? targetBoneIndices.values().next().value!
        : -1;

      const siArr = entry.skinIndexAttr.array;
      const swArr = entry.skinWeightAttr.array;
      const colArr = entry.xrayColorAttr.array as Float32Array;
      const vCount = entry.skinWeightAttr.count;

      for (let v = 0; v < vCount; v++) {
        const o4 = v * 4;
        let wTotal = 0;

        if (targetBoneIndices.size > 0) {
          for (let k = 0; k < 4; k++) {
            const w = swArr[o4 + k];
            if (w <= 0) continue;
            const bIdx = siArr[o4 + k];
            const matches = hasSingleIdx
              ? bIdx === singleTargetIdx
              : targetBoneIndices.has(bIdx);
            if (matches) wTotal += w;
          }
        }

        const lutBin =
          wTotal <= 0 ? 0 : wTotal >= 1 ? 255 : Math.round(wTotal * 255);
        const lutOffset = lutBin * 3;
        const o3 = v * 3;
        colArr[o3] = HEATMAP_LUT_LINEAR[lutOffset];
        colArr[o3 + 1] = HEATMAP_LUT_LINEAR[lutOffset + 1];
        colArr[o3 + 2] = HEATMAP_LUT_LINEAR[lutOffset + 2];
      }

      entry.xrayColorAttr.needsUpdate = true;
    }
  }

  private getOrBuildWeldedGraph(entry: ManagedSkinnedMesh): PositionWeldedGraph {
    if (!entry.weldedGraph) {
      entry.weldedGraph = buildPositionWeldedGraph(entry.geometry);
    }
    return entry.weldedGraph;
  }

  private captureMeshGeometrySnapshot(entry: ManagedSkinnedMesh): MeshGeometrySnapshot {
    const attributes = new Map<string, THREE.BufferAttribute>();
    for (const attrName of Object.keys(entry.geometry.attributes)) {
      if (attrName === 'color') continue;
      const a = entry.geometry.getAttribute(attrName);
      if ((a as THREE.BufferAttribute).isBufferAttribute) {
        attributes.set(attrName, (a as THREE.BufferAttribute).clone());
      }
    }
    const morphAttributes: Record<string, THREE.BufferAttribute[]> = {};
    for (const [mKey, mList] of Object.entries(entry.geometry.morphAttributes)) {
      morphAttributes[mKey] = mList
        .filter((a): a is THREE.BufferAttribute => Boolean((a as THREE.BufferAttribute).isBufferAttribute))
        .map((a) => a.clone());
    }
    const idx = entry.geometry.getIndex();
    return {
      vertexCount: entry.skinWeightAttr.count,
      attributes,
      morphAttributes,
      originalColorCopy: entry.originalColorAttr ? entry.originalColorAttr.clone() : null,
      indexCopy: idx ? idx.clone() : null,
      groupsCopy: entry.geometry.groups.map((g) => ({ ...g })),
      restModelPositionsCopy: new Float32Array(entry.restModelPositions),
    };
  }

  private restoreMeshGeometrySnapshot(
    entry: ManagedSkinnedMesh,
    snap: MeshGeometrySnapshot,
  ): void {
    for (const existingName of Object.keys(entry.geometry.attributes)) {
      if (existingName !== 'color' && !snap.attributes.has(existingName)) {
        entry.geometry.deleteAttribute(existingName);
      }
    }
    snap.attributes.forEach((attr, attrName) => {
      entry.geometry.setAttribute(attrName, attr.clone());
    });
    for (const [mKey, mList] of Object.entries(snap.morphAttributes)) {
      entry.geometry.morphAttributes[mKey] = mList.map((a) => a.clone());
    }

    entry.skinIndexAttr = entry.geometry.getAttribute('skinIndex') as THREE.BufferAttribute;
    entry.skinWeightAttr = entry.geometry.getAttribute('skinWeight') as THREE.BufferAttribute;
    entry.originalColorAttr = snap.originalColorCopy
      ? snap.originalColorCopy.clone()
      : null;

    entry.geometry.setIndex(snap.indexCopy ? snap.indexCopy.clone() : null);
    entry.geometry.clearGroups();
    for (const g of snap.groupsCopy) {
      entry.geometry.addGroup(g.start, g.count, g.materialIndex);
    }

    entry.restModelPositions = new Float32Array(snap.restModelPositionsCopy);
    entry.liveModelPositions = new Float32Array(snap.vertexCount * 3);
    entry.xrayColorAttr = new THREE.BufferAttribute(
      new Float32Array(snap.vertexCount * 3),
      3,
    );

    if (this.xrayEnabled && !this.xraySuspendedForExport) {
      entry.geometry.setAttribute('color', entry.xrayColorAttr);
    } else if (entry.originalColorAttr) {
      entry.geometry.setAttribute('color', entry.originalColorAttr.clone());
    } else {
      entry.geometry.deleteAttribute('color');
    }

    entry.weldedGraph = null;
    entry.geometry.computeBoundingBox();
    entry.geometry.computeBoundingSphere();
  }

  private pushUndoSnapshot(includeGeometry = false): void {
    if (this.meshes.length === 0) return;
    const snap: SkinUndoEntry = {
      perMesh: this.meshes.map((entry) => ({
        skinIndexCopy:
          entry.skinIndexAttr.array instanceof Uint16Array
            ? new Uint16Array(entry.skinIndexAttr.array)
            : new Uint8Array(entry.skinIndexAttr.array as Uint8Array),
        skinWeightCopy: new Float32Array(
          entry.skinWeightAttr.array as Float32Array,
        ),
        geometrySnap: includeGeometry
          ? this.captureMeshGeometrySnapshot(entry)
          : undefined,
      })),
    };
    this.undoStack.push(snap);
    if (this.undoStack.length > MAX_UNDO_SNAPSHOTS) {
      this.undoStack.shift();
    }
  }

  /** Reverts the last weight cleaning, smoothing, seam-locking, or 3D hole-filling operation. */
  public undoLastOperation(): boolean {
    const snap = this.undoStack.pop();
    if (!snap || snap.perMesh.length !== this.meshes.length) return false;

    for (let i = 0; i < this.meshes.length; i++) {
      const entry = this.meshes[i];
      const saved = snap.perMesh[i];
      if (saved.geometrySnap) {
        this.restoreMeshGeometrySnapshot(entry, saved.geometrySnap);
      } else {
        (entry.skinIndexAttr.array as Uint16Array | Uint8Array).set(saved.skinIndexCopy);
        (entry.skinWeightAttr.array as Float32Array).set(saved.skinWeightCopy);
        entry.skinIndexAttr.needsUpdate = true;
        entry.skinWeightAttr.needsUpdate = true;
      }
    }

    this.isModified = this.undoStack.length > 0;
    if (this.xrayEnabled && !this.xraySuspendedForExport) {
      this.refreshXRayHeatmap();
    }
    return true;
  }

  /** Restores the exact immutable initial geometry, `skinIndex`, and `skinWeight` buffers from load time. */
  public restoreOriginalWeights(): boolean {
    if (this.meshes.length === 0) return false;

    for (let i = 0; i < this.meshes.length; i++) {
      const entry = this.meshes[i];
      this.restoreMeshGeometrySnapshot(entry, entry.originalTopologyBackup);
    }

    this.undoStack = [];
    this.isModified = false;
    if (this.xrayEnabled && !this.xraySuspendedForExport) {
      this.refreshXRayHeatmap();
    }
    return true;
  }

  public getLastDiagnostics(): SkinWeightDiagnosticsReport | null {
    return this.lastDiagnostics;
  }

  /**
   * Runs the 3-metric diagnostic analysis on the active character & current animation frame:
   * 1. Cross-Bleed (Torso↔Arm distal/remote bleed + Left↔Right opposite limb bleed)
   * 2. Active-Pose High Stretch / Tearing (`liveEdge / restEdge > 2.2x` + dominant bone transition hotspot)
   * 3. Physical Mesh Fusion / Topology Bridge Warning (direct triangles bridging arm shaft/forearm/hand to torso/hips/legs)
   */
  public diagnoseCurrentState(): SkinWeightDiagnosticsReport {
    if (!this.modelRoot || this.meshes.length === 0) {
      const empty: SkinWeightDiagnosticsReport = {
        hasSkinnedMesh: false,
        meshCount: 0,
        totalVertices: 0,
        weldedVertices: 0,
        uvSeamSplitVertices: 0,
        totalTriangles: 0,
        torsoArmBleedVertices: 0,
        oppositeSideBleedVertices: 0,
        totalCrossBleedVertices: 0,
        stretchedTriangles: 0,
        topStretchBonePair: null,
        topStretchPairCount: 0,
        topologyBridgeTriangles: 0,
        unweldedSeamVertices: 0,
        openHoleLoops: 0,
        openBoundaryEdges: 0,
      };
      this.lastDiagnostics = empty;
      return empty;
    }

    this.modelRoot.updateMatrixWorld(true);
    const invModelRootWorld = this.modelRoot.matrixWorld.clone().invert();

    let totalVertices = 0;
    let weldedVertices = 0;
    let totalTriangles = 0;
    let torsoArmBleedVertices = 0;
    let oppositeSideBleedVertices = 0;
    let totalCrossBleedVertices = 0;
    let stretchedTriangles = 0;
    let topologyBridgeTriangles = 0;
    const stretchPairCounts = new Map<string, number>();

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const graph = this.getOrBuildWeldedGraph(entry);
      const vCount = entry.skinWeightAttr.count;
      totalVertices += vCount;
      weldedVertices += graph.weldedCount;

      const siArr = entry.skinIndexAttr.array;
      const swArr = entry.skinWeightAttr.array;
      const bonesInfo = entry.bonesInfo;
      const numBones = bonesInfo.length;
      const restPos = entry.restModelPositions;
      const livePos = entry.liveModelPositions;
      const h = entry.rigHeight;

      evaluateModelSpaceSkinnedVertices(
        entry.mesh,
        entry.skinIndexAttr,
        entry.skinWeightAttr,
        invModelRootWorld,
        livePos,
      );

      const domBoneByVert = new Int32Array(vCount);
      const humerusTByVert = new Float32Array(vCount);
      const belowHipsNormByVert = new Float32Array(vCount);

      for (let v = 0; v < vCount; v++) {
        const o4 = v * 4;
        let bestW = -1;
        let bestB = 0;
        for (let k = 0; k < 4; k++) {
          const w = swArr[o4 + k];
          if (w > bestW) {
            bestW = w;
            bestB = siArr[o4 + k];
          }
        }
        if (bestB < 0 || bestB >= numBones) bestB = 0;
        domBoneByVert[v] = bestB;

        const px = restPos[v * 3];
        const py = restPos[v * 3 + 1];
        const pz = restPos[v * 3 + 2];

        const dom = bonesInfo[bestB];
        // Fractional projection along humerus (0 = shoulder socket, 1 = elbow) for topology-bridge test
        if (dom.region === 'upperArm') {
          const shPos =
            dom.side === 'left'
              ? entry.leftShoulderBindPos
              : entry.rightShoulderBindPos;
          const elPos =
            dom.side === 'left' ? entry.leftElbowBindPos : entry.rightElbowBindPos;
          if (shPos && elPos) {
            const ux = elPos.x - shPos.x;
            const uy = elPos.y - shPos.y;
            const uz = elPos.z - shPos.z;
            const lenSq = ux * ux + uy * uy + uz * uz;
            if (lenSq > 1e-8) {
              humerusTByVert[v] =
                ((px - shPos.x) * ux + (py - shPos.y) * uy + (pz - shPos.z) * uz) /
                lenSq;
            }
          }
        }

        belowHipsNormByVert[v] =
          -((px - entry.hipsBindPos.x) * entry.sagittalUpAxis.x +
            (py - entry.hipsBindPos.y) * entry.sagittalUpAxis.y +
            (pz - entry.hipsBindPos.z) * entry.sagittalUpAxis.z) /
          h;

        const relX = px - entry.sagittalOrigin.x;
        const relY = py - entry.sagittalOrigin.y;
        const relZ = pz - entry.sagittalOrigin.z;
        const latNorm =
          (relX * entry.sagittalLeftAxis.x +
            relY * entry.sagittalLeftAxis.y +
            relZ * entry.sagittalLeftAxis.z) /
          h;

        let hasTorsoArm = false;
        let hasOppSide = false;

        for (let k = 0; k < 4; k++) {
          const w = swArr[o4 + k];
          if (w < 0.005) continue;
          const bIdx = siArr[o4 + k];
          if (bIdx < 0 || bIdx >= numBones) continue;
          const inf = bonesInfo[bIdx];

          // 1a. Opposite Left <-> Right side limb bleed
          if (
            (dom.side === 'left' && inf.side === 'right' && latNorm > 0.006) ||
            (dom.side === 'right' && inf.side === 'left' && latNorm < -0.006)
          ) {
            hasOppSide = true;
          } else if (
            dom.side === 'center' &&
            ((latNorm > 0.022 && inf.side === 'right') ||
              (latNorm < -0.022 && inf.side === 'left'))
          ) {
            hasOppSide = true;
          }

          // 1b. Torso/Pelvis/Leg <-> Arm cross-bleed
          if (
            (dom.region === 'lowerTorso' ||
              dom.region === 'upperTorso' ||
              dom.region === 'clavicle' ||
              dom.region === 'leg' ||
              dom.region === 'neckHead') &&
            inf.region === 'distalArm'
          ) {
            hasTorsoArm = true;
          } else if (
            dom.region === 'distalArm' &&
            (inf.region === 'lowerTorso' ||
              inf.region === 'upperTorso' ||
              inf.region === 'leg' ||
              inf.region === 'neckHead')
          ) {
            hasTorsoArm = true;
          } else if (
            (dom.key === 'hips' ||
              dom.region === 'leg' ||
              dom.region === 'neckHead') &&
            inf.region === 'upperArm'
          ) {
            hasTorsoArm = true;
          } else if (
            dom.region === 'upperArm' &&
            (inf.key === 'hips' ||
              inf.region === 'leg' ||
              inf.region === 'neckHead')
          ) {
            hasTorsoArm = true;
          } else if (
            (dom.key === 'spine' ||
              dom.key === 'spine1' ||
              dom.region === 'upperTorso') &&
            inf.region === 'upperArm'
          ) {
            const dArm = minCapsuleDistance(
              px,
              py,
              pz,
              entry.capsules,
              (s) => s.region === 'upperArm' && s.side === inf.side,
            );
            // Only flag UpperArm bleed outside the natural armpit/ribcage sleeve transition zone
            if (dArm > 0.25 * h || belowHipsNormByVert[v] > 0.0) {
              hasTorsoArm = true;
            }
          } else if (
            dom.region === 'upperArm' &&
            (inf.key === 'spine' || inf.key === 'spine1' || inf.region === 'upperTorso')
          ) {
            const dTorsoHere = minCapsuleDistance(
              px,
              py,
              pz,
              entry.capsules,
              (s) => s.region === 'lowerTorso' || s.region === 'upperTorso',
            );
            if (humerusTByVert[v] > 0.65 || dTorsoHere > 0.26 * h) {
              hasTorsoArm = true;
            }
          }
        }

        if (hasTorsoArm) torsoArmBleedVertices += 1;
        if (hasOppSide) oppositeSideBleedVertices += 1;
        if (hasTorsoArm || hasOppSide) totalCrossBleedVertices += 1;
      }

      // 2 & 3. Triangle loop: Active-pose >2.2x stretch hotspot + Physical mesh topology bridge
      const indexAttr = entry.geometry.getIndex();
      const triCount = indexAttr
        ? Math.floor(indexAttr.count / 3)
        : Math.floor(vCount / 3);
      totalTriangles += triCount;

      const resolveEdgeTransitionPair = (u: number, w: number): string => {
        const bA = domBoneByVert[u];
        let bB = domBoneByVert[w];
        if (bA === bB) {
          // Find secondary bone with largest differential weight across (u, w)
          let maxDiff = 0.01;
          const ou = u * 4;
          const ow = w * 4;
          for (let k = 0; k < 4; k++) {
            const bu = siArr[ou + k];
            const wu = swArr[ou + k];
            if (bu !== bA && wu > 0.01) {
              let wwMatch = 0;
              for (let j = 0; j < 4; j++) {
                if (siArr[ow + j] === bu) wwMatch += swArr[ow + j];
              }
              const diff = Math.abs(wu - wwMatch);
              if (diff > maxDiff) {
                maxDiff = diff;
                bB = bu;
              }
            }
            const bw = siArr[ow + k];
            const ww = swArr[ow + k];
            if (bw !== bA && ww > 0.01) {
              let wuMatch = 0;
              for (let j = 0; j < 4; j++) {
                if (siArr[ou + j] === bw) wuMatch += swArr[ou + j];
              }
              const diff = Math.abs(ww - wuMatch);
              if (diff > maxDiff) {
                maxDiff = diff;
                bB = bw;
              }
            }
          }
        }
        const nA = bonesInfo[bA]?.shortName ?? 'Bone';
        const nB = bonesInfo[bB]?.shortName ?? 'Bone';
        if (nA === nB) return nA;
        return nA < nB ? `${nA} ↔ ${nB}` : `${nB} ↔ ${nA}`;
      };

      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const i0 = indexAttr ? indexAttr.getX(base) : base;
        const i1 = indexAttr ? indexAttr.getX(base + 1) : base + 1;
        const i2 = indexAttr ? indexAttr.getX(base + 2) : base + 2;

        // Check abnormal physical topology bridges *outside* natural joint sockets:
        // - Forearm / Hand / Fingers (`distalArm`) fused directly to Torso or Leg
        // - UpperArm fused directly to Pelvis (`hips`) or Leg
        // - Left lower-leg/foot (`calf`/`foot`/`toebase`) fused directly to Right lower-leg/foot
        // - Left Arm fused directly to Right Arm
        // (Normal single-piece clothing seams at the armpit `UpperArm <-> Spine*` and pants inseam `LeftUpLeg <-> RightUpLeg` are NOT flagged!)
        const d0 = bonesInfo[domBoneByVert[i0]];
        const d1 = bonesInfo[domBoneByVert[i1]];
        const d2 = bonesInfo[domBoneByVert[i2]];

        const hasDistalArm =
          d0.region === 'distalArm' ||
          d1.region === 'distalArm' ||
          d2.region === 'distalArm';
        const hasAnyArm =
          hasDistalArm ||
          d0.region === 'upperArm' ||
          d1.region === 'upperArm' ||
          d2.region === 'upperArm';

        const hasAnyTorsoOrLeg =
          d0.region === 'lowerTorso' ||
          d0.region === 'upperTorso' ||
          d0.region === 'leg' ||
          d1.region === 'lowerTorso' ||
          d1.region === 'upperTorso' ||
          d1.region === 'leg' ||
          d2.region === 'lowerTorso' ||
          d2.region === 'upperTorso' ||
          d2.region === 'leg';
        const hasPelvisOrLeg =
          d0.key === 'hips' ||
          d0.region === 'leg' ||
          d1.key === 'hips' ||
          d1.region === 'leg' ||
          d2.key === 'hips' ||
          d2.region === 'leg';

        const isLowerLeg = (d: ClassifiedSkeletonBone): boolean =>
          d.region === 'leg' && d.key !== 'leftupleg' && d.key !== 'rightupleg';
        const hasLeftLowerLeg =
          (isLowerLeg(d0) && d0.side === 'left') ||
          (isLowerLeg(d1) && d1.side === 'left') ||
          (isLowerLeg(d2) && d2.side === 'left');
        const hasRightLowerLeg =
          (isLowerLeg(d0) && d0.side === 'right') ||
          (isLowerLeg(d1) && d1.side === 'right') ||
          (isLowerLeg(d2) && d2.side === 'right');

        const hasLeftArm =
          ((d0.region === 'upperArm' || d0.region === 'distalArm') && d0.side === 'left') ||
          ((d1.region === 'upperArm' || d1.region === 'distalArm') && d1.side === 'left') ||
          ((d2.region === 'upperArm' || d2.region === 'distalArm') && d2.side === 'left');
        const hasRightArm =
          ((d0.region === 'upperArm' || d0.region === 'distalArm') && d0.side === 'right') ||
          ((d1.region === 'upperArm' || d1.region === 'distalArm') && d1.side === 'right') ||
          ((d2.region === 'upperArm' || d2.region === 'distalArm') && d2.side === 'right');

        if (
          (hasDistalArm && hasAnyTorsoOrLeg) ||
          (hasAnyArm && hasPelvisOrLeg) ||
          (hasLeftLowerLeg && hasRightLowerLeg) ||
          (hasLeftArm && hasRightArm)
        ) {
          topologyBridgeTriangles += 1;
        }

        // Check active-pose > 2.2x edge stretch
        let maxRatio = 0;
        let worstU = i0;
        let worstW = i1;

        for (let e = 0; e < 3; e++) {
          const u = e === 0 ? i0 : e === 1 ? i1 : i2;
          const w = e === 0 ? i1 : e === 1 ? i2 : i0;
          const u3 = u * 3;
          const w3 = w * 3;

          const rdx = restPos[u3] - restPos[w3];
          const rdy = restPos[u3 + 1] - restPos[w3 + 1];
          const rdz = restPos[u3 + 2] - restPos[w3 + 2];
          const rLen = Math.hypot(rdx, rdy, rdz);
          if (rLen <= 1e-6) continue;

          const ldx = livePos[u3] - livePos[w3];
          const ldy = livePos[u3 + 1] - livePos[w3 + 1];
          const ldz = livePos[u3 + 2] - livePos[w3 + 2];
          const ratio = Math.hypot(ldx, ldy, ldz) / rLen;

          if (ratio > maxRatio) {
            maxRatio = ratio;
            worstU = u;
            worstW = w;
          }
        }

        if (maxRatio > STRETCH_RATIO_THRESHOLD) {
          stretchedTriangles += 1;
          const pairLabel = resolveEdgeTransitionPair(worstU, worstW);
          stretchPairCounts.set(
            pairLabel,
            (stretchPairCounts.get(pairLabel) ?? 0) + 1,
          );
        }
      }
    }

    let topStretchBonePair: string | null = null;
    let topStretchPairCount = 0;
    stretchPairCounts.forEach((cnt, pair) => {
      if (cnt > topStretchPairCount) {
        topStretchPairCount = cnt;
        topStretchBonePair = pair;
      }
    });

    const seamStats = this.measureSeamWeightMismatches();
    let openHoleLoops = 0;
    let openBoundaryEdges = 0;
    for (let m = 0; m < this.meshes.length; m++) {
      const loops = this.extractFillableHoleLoops(this.meshes[m]);
      openHoleLoops += loops.length;
      for (let l = 0; l < loops.length; l++) {
        openBoundaryEdges += loops[l].edges.length;
      }
    }

    const report: SkinWeightDiagnosticsReport = {
      hasSkinnedMesh: true,
      meshCount: this.meshes.length,
      totalVertices,
      weldedVertices,
      uvSeamSplitVertices: Math.max(0, totalVertices - weldedVertices),
      totalTriangles,
      torsoArmBleedVertices,
      oppositeSideBleedVertices,
      totalCrossBleedVertices,
      stretchedTriangles,
      topStretchBonePair,
      topStretchPairCount,
      topologyBridgeTriangles,
      unweldedSeamVertices: seamStats.mismatchedSeamVertices,
      openHoleLoops,
      openBoundaryEdges,
    };
    this.lastDiagnostics = report;
    return report;
  }

  /**
   * Live Cross-Bleed Cleaner:
   * - Saves undo snapshot
   * - Isolates Left <-> Right opposite-side limbs (legs & arms)
   * - Isolates Torso / Pelvis / Legs <-> ForeArm / Hand / remote UpperArm bleed using bind-pose bone capsules
   * - Preserves top-4 bone limit with exact `sum === 1.0` normalization and UV-seam consistency
   */
  public cleanCrossBleed(): WeightCleanResult {
    if (this.meshes.length === 0) {
      return { cleanedVertices: 0, totalVertices: 0 };
    }

    this.pushUndoSnapshot();

    let cleanedVertices = 0;
    let totalVertices = 0;

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const graph = this.getOrBuildWeldedGraph(entry);
      const siArr = entry.skinIndexAttr.array as Uint16Array | Uint8Array;
      const swArr = entry.skinWeightAttr.array as Float32Array;
      const bonesInfo = entry.bonesInfo;
      const numBones = bonesInfo.length;
      const restPos = entry.restModelPositions;
      const h = entry.rigHeight;
      const vCount = entry.skinWeightAttr.count;
      totalVertices += vCount;

      let meshChanged = false;

      // Process per welded 3D node so split UV seam vertices stay 100% locked together
      for (let u = 0; u < graph.weldedCount; u++) {
        const vStart = graph.weldedToVertsOffsets[u];
        const vEnd = graph.weldedToVertsOffsets[u + 1];
        if (vStart >= vEnd) continue;

        const repV = graph.weldedToVertsFlat[vStart];
        const px = restPos[repV * 3];
        const py = restPos[repV * 3 + 1];
        const pz = restPos[repV * 3 + 2];

        // Aggregate current influences across split vertices at this 3D point
        const influenceMap = new Map<number, number>();
        const splitCount = vEnd - vStart;
        for (let s = vStart; s < vEnd; s++) {
          const v = graph.weldedToVertsFlat[s];
          const o4 = v * 4;
          for (let k = 0; k < 4; k++) {
            const w = swArr[o4 + k];
            if (w <= 1e-7) continue;
            const bIdx = siArr[o4 + k];
            if (bIdx < 0 || bIdx >= numBones) continue;
            influenceMap.set(bIdx, (influenceMap.get(bIdx) ?? 0) + w / splitCount);
          }
        }

        if (influenceMap.size === 0) continue;

        let domIdx = 0;
        let domWeight = -1;
        influenceMap.forEach((w, bIdx) => {
          if (w > domWeight) {
            domWeight = w;
            domIdx = bIdx;
          }
        });
        const dom = bonesInfo[domIdx];

        const relX = px - entry.sagittalOrigin.x;
        const relY = py - entry.sagittalOrigin.y;
        const relZ = pz - entry.sagittalOrigin.z;
        const latNorm =
          (relX * entry.sagittalLeftAxis.x +
            relY * entry.sagittalLeftAxis.y +
            relZ * entry.sagittalLeftAxis.z) /
          h;
        const belowHipsNorm =
          -((px - entry.hipsBindPos.x) * entry.sagittalUpAxis.x +
            (py - entry.hipsBindPos.y) * entry.sagittalUpAxis.y +
            (pz - entry.hipsBindPos.z) * entry.sagittalUpAxis.z) /
          h;

        let humerusT = 0;
        if (dom.region === 'upperArm') {
          const shPos =
            dom.side === 'left'
              ? entry.leftShoulderBindPos
              : entry.rightShoulderBindPos;
          const elPos =
            dom.side === 'left' ? entry.leftElbowBindPos : entry.rightElbowBindPos;
          if (shPos && elPos) {
            const ux = elPos.x - shPos.x;
            const uy = elPos.y - shPos.y;
            const uz = elPos.z - shPos.z;
            const lenSq = ux * ux + uy * uy + uz * uz;
            if (lenSq > 1e-8) {
              humerusT =
                ((px - shPos.x) * ux + (py - shPos.y) * uy + (pz - shPos.z) * uz) /
                lenSq;
            }
          }
        }

        const dLLeg = minCapsuleDistance(
          px,
          py,
          pz,
          entry.capsules,
          (s) => s.region === 'leg' && s.side === 'left',
        );
        const dRLeg = minCapsuleDistance(
          px,
          py,
          pz,
          entry.capsules,
          (s) => s.region === 'leg' && s.side === 'right',
        );
        const dLArm = minCapsuleDistance(
          px,
          py,
          pz,
          entry.capsules,
          (s) =>
            (s.region === 'upperArm' || s.region === 'distalArm') &&
            s.side === 'left',
        );
        const dRArm = minCapsuleDistance(
          px,
          py,
          pz,
          entry.capsules,
          (s) =>
            (s.region === 'upperArm' || s.region === 'distalArm') &&
            s.side === 'right',
        );
        const dTorso = minCapsuleDistance(
          px,
          py,
          pz,
          entry.capsules,
          (s) => s.region === 'lowerTorso' || s.region === 'upperTorso',
        );

        const isLeftOwned =
          (dom.side === 'left' && latNorm > 0.004) ||
          (latNorm > 0.016 &&
            Math.min(dLArm, dLLeg) + 0.008 * h < Math.min(dRArm, dRLeg)) ||
          (belowHipsNorm > 0.055 && latNorm > 0.002 && dLLeg + 0.004 * h < dRLeg);

        const isRightOwned =
          (dom.side === 'right' && latNorm < -0.004) ||
          (latNorm < -0.016 &&
            Math.min(dRArm, dRLeg) + 0.008 * h < Math.min(dLArm, dLLeg)) ||
          (belowHipsNorm > 0.055 && latNorm < -0.002 && dRLeg + 0.004 * h < dLLeg);

        const keptPairs: Array<{ boneIdx: number; weight: number }> = [];
        let nodeStrippedAny = false;

        influenceMap.forEach((w, bIdx) => {
          const inf = bonesInfo[bIdx];
          let strip = false;

          // 1. Left / Right Limb Isolation
          if (isLeftOwned && inf.side === 'right') {
            strip = true;
          } else if (isRightOwned && inf.side === 'left') {
            strip = true;
          }

          // 2. Torso / Pelvis / Leg <-> Arm Isolation
          if (!strip) {
            if (
              (dom.region === 'lowerTorso' ||
                dom.region === 'upperTorso' ||
                dom.region === 'clavicle' ||
                dom.region === 'leg' ||
                dom.region === 'neckHead') &&
              inf.region === 'distalArm'
            ) {
              strip = true;
            } else if (
              dom.region === 'distalArm' &&
              (inf.region === 'lowerTorso' ||
                inf.region === 'upperTorso' ||
                inf.region === 'leg' ||
                inf.region === 'neckHead')
            ) {
              strip = true;
            } else if (
              (dom.key === 'hips' ||
                dom.region === 'leg' ||
                dom.region === 'neckHead') &&
              inf.region === 'upperArm'
            ) {
              strip = true;
            } else if (
              dom.region === 'upperArm' &&
              (inf.key === 'hips' ||
                inf.region === 'leg' ||
                inf.region === 'neckHead')
            ) {
              strip = true;
            } else if (
              (dom.key === 'spine' ||
                dom.key === 'spine1' ||
                dom.region === 'upperTorso') &&
              inf.region === 'upperArm'
            ) {
              const dSameUpperArm = minCapsuleDistance(
                px,
                py,
                pz,
                entry.capsules,
                (s) => s.region === 'upperArm' && s.side === inf.side,
              );
              if (dSameUpperArm > 0.25 * h || belowHipsNorm > 0.0) {
                strip = true;
              }
            } else if (
              dom.region === 'upperArm' &&
              (inf.key === 'spine' || inf.key === 'spine1' || inf.region === 'upperTorso')
            ) {
              if (humerusT > 0.65 || dTorso > 0.26 * h) {
                strip = true;
              }
            }
          }

          if (strip) {
            nodeStrippedAny = true;
          } else {
            keptPairs.push({ boneIdx: bIdx, weight: w });
          }
        });

        if (!nodeStrippedAny) continue;

        // Fallback bone if all influences were illegal cross-bleed
        let fallbackIdx = domIdx;
        if (keptPairs.length === 0) {
          let bestDistSq = Infinity;
          for (let c = 0; c < entry.capsules.length; c++) {
            const seg = entry.capsules[c];
            if (isLeftOwned && seg.side === 'right') continue;
            if (isRightOwned && seg.side === 'left') continue;
            const dSq = pointToSegmentDistanceSq(px, py, pz, seg);
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              fallbackIdx = seg.boneIndex;
            }
          }
        }

        // Write normalized top-4 identically across all UV-split vertices at welded node `u`
        for (let s = vStart; s < vEnd; s++) {
          const v = graph.weldedToVertsFlat[s];
          writeNormalizedTop4Slot(keptPairs, siArr, swArr, v * 4, fallbackIdx);
        }

        cleanedVertices += splitCount;
        meshChanged = true;
      }

      if (meshChanged) {
        entry.skinIndexAttr.needsUpdate = true;
        entry.skinWeightAttr.needsUpdate = true;
      }
    }

    if (cleanedVertices > 0) {
      this.isModified = true;
      if (this.xrayEnabled && !this.xraySuspendedForExport) {
        this.refreshXRayHeatmap();
      }
    } else {
      // Nothing needed modification — pop redundant undo snapshot
      this.undoStack.pop();
    }

    return { cleanedVertices, totalVertices };
  }

  /**
   * UV-Seam-Safe Position-Welded (`epsilon <= 1e-5`) Laplacian Skin Weight Smoother:
   * - Builds adjacency on welded 3D positions so split UV vertices form unified graph nodes
   * - Blends sparse neighbor bone-weight distributions by `strength` over `iterations`
   * - Clamps to top-4 bones with exact `sum === 1.0` normalization
   * - Writes identical weights back to every split UV vertex sharing the same 3D coordinate
   */
  public smoothWeights(options: {
    scope: WeightSmoothScope;
    iterations: number;
    strength: number;
  }): WeightSmoothResult {
    const iterations = Math.max(1, Math.min(8, Math.round(options.iterations)));
    const strength = Math.max(0.05, Math.min(1.0, options.strength));

    if (this.meshes.length === 0) {
      return {
        smoothedWeldedNodes: 0,
        updatedSplitVertices: 0,
        iterations,
        strength,
      };
    }

    this.pushUndoSnapshot();

    let smoothedWeldedNodes = 0;
    let updatedSplitVertices = 0;

    const shoulderArmCoreKeys = new Set([
      'leftshoulder',
      'rightshoulder',
      'leftarm',
      'rightarm',
    ]);
    const shoulderArmTorsoKeys = new Set([
      'leftshoulder',
      'rightshoulder',
      'leftarm',
      'rightarm',
      'spine',
      'spine1',
      'spine2',
      'spine3_aux',
      'spine4_aux',
    ]);

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const graph = this.getOrBuildWeldedGraph(entry);
      const W = graph.weldedCount;
      if (W === 0) continue;

      const siArr = entry.skinIndexAttr.array as Uint16Array | Uint8Array;
      const swArr = entry.skinWeightAttr.array as Float32Array;
      const numBones = entry.bonesInfo.length;

      // 1. Initialize welded node weights by averaging across split UV vertices at each 3D point
      let curIdx = new Uint16Array(W * 4);
      let curWgt = new Float32Array(W * 4);
      let nextIdx = new Uint16Array(W * 4);
      let nextWgt = new Float32Array(W * 4);

      const scratchAccum = new Float32Array(numBones);
      const touchedFlag = new Uint8Array(numBones);
      const touchedList = new Int32Array(numBones);
      const tempPairs: Array<{ boneIdx: number; weight: number }> = [];

      for (let u = 0; u < W; u++) {
        const vStart = graph.weldedToVertsOffsets[u];
        const vEnd = graph.weldedToVertsOffsets[u + 1];
        const splitCount = Math.max(1, vEnd - vStart);
        let touchedCount = 0;
        let fallbackBone = 0;

        for (let s = vStart; s < vEnd; s++) {
          const v = graph.weldedToVertsFlat[s];
          const o4 = v * 4;
          if (s === vStart) fallbackBone = siArr[o4] ?? 0;
          for (let k = 0; k < 4; k++) {
            const w = swArr[o4 + k];
            if (w <= 1e-7) continue;
            const b = siArr[o4 + k];
            if (b < 0 || b >= numBones) continue;
            if (!touchedFlag[b]) {
              touchedFlag[b] = 1;
              touchedList[touchedCount++] = b;
            }
            scratchAccum[b] += w / splitCount;
          }
        }

        tempPairs.length = 0;
        for (let i = 0; i < touchedCount; i++) {
          const b = touchedList[i];
          tempPairs.push({ boneIdx: b, weight: scratchAccum[b] });
          scratchAccum[b] = 0;
          touchedFlag[b] = 0;
        }
        writeNormalizedTop4Slot(tempPairs, curIdx, curWgt, u * 4, fallbackBone);
      }

      // 2. Build Scope Mask (`activeMask`) over welded nodes
      const activeMask = new Uint8Array(W);

      if (options.scope === 'whole_model') {
        activeMask.fill(1);
      } else if (options.scope === 'selected_bone') {
        const selIndices = this.resolveTargetBoneIndicesForMesh(
          entry,
          this.activeBoneKey,
        );
        const seedMask = new Uint8Array(W);
        for (let u = 0; u < W; u++) {
          const o4 = u * 4;
          for (let k = 0; k < 4; k++) {
            if (curWgt[o4 + k] > 0.01 && selIndices.has(curIdx[o4 + k])) {
              seedMask[u] = 1;
              break;
            }
          }
        }
        // Expand by 2 welded neighbor rings so sharp 0->1 bone boundaries smooth seamlessly
        let frontier = seedMask;
        for (let ring = 0; ring < 2; ring++) {
          const expanded = new Uint8Array(frontier);
          for (let u = 0; u < W; u++) {
            if (!frontier[u]) continue;
            const eStart = graph.adjOffsets[u];
            const eEnd = graph.adjOffsets[u + 1];
            for (let e = eStart; e < eEnd; e++) {
              expanded[graph.adjNeighbors[e]] = 1;
            }
          }
          frontier = expanded;
        }
        activeMask.set(frontier);
      } else {
        // Default: `shoulder_armpit` (`Shoulder`, `UpperArm`, `Spine2`, `Spine1`, and armpit-height `Spine` boundary + 2-ring topological neighbors)
        const armSeedBoneIndices = new Set<number>();
        const torsoRibcageBoneIndices = new Set<number>();
        for (let j = 0; j < numBones; j++) {
          const info = entry.bonesInfo[j];
          if (
            shoulderArmCoreKeys.has(info.key) ||
            info.region === 'clavicle' ||
            info.region === 'upperArm'
          ) {
            armSeedBoneIndices.add(j);
          } else if (
            shoulderArmTorsoKeys.has(info.key) ||
            info.region === 'upperTorso'
          ) {
            torsoRibcageBoneIndices.add(j);
          }
        }

        // Compute armpit height threshold dynamically from bind hips -> shoulder vertical span
        const shRef = entry.leftShoulderBindPos ?? entry.rightShoulderBindPos;
        const hipsToShoulderSpan = shRef
          ? Math.max(
              0.05 * entry.rigHeight,
              (shRef.x - entry.hipsBindPos.x) * entry.sagittalUpAxis.x +
                (shRef.y - entry.hipsBindPos.y) * entry.sagittalUpAxis.y +
                (shRef.z - entry.hipsBindPos.z) * entry.sagittalUpAxis.z,
            )
          : 0.25 * entry.rigHeight;
        const minRibcageAboveHips = 0.12 * hipsToShoulderSpan;

        const hasArmWeight = new Uint8Array(W);
        const isEligibleRibcageOrArm = new Uint8Array(W);

        for (let u = 0; u < W; u++) {
          const vStart = graph.weldedToVertsOffsets[u];
          const repV = graph.weldedToVertsFlat[vStart];
          const px = entry.restModelPositions[repV * 3];
          const py = entry.restModelPositions[repV * 3 + 1];
          const pz = entry.restModelPositions[repV * 3 + 2];
          const aboveHips =
            (px - entry.hipsBindPos.x) * entry.sagittalUpAxis.x +
            (py - entry.hipsBindPos.y) * entry.sagittalUpAxis.y +
            (pz - entry.hipsBindPos.z) * entry.sagittalUpAxis.z;

          const o4 = u * 4;
          let armW = 0;
          let torsoW = 0;
          for (let k = 0; k < 4; k++) {
            const w = curWgt[o4 + k];
            if (w <= 0.01) continue;
            const b = curIdx[o4 + k];
            if (armSeedBoneIndices.has(b)) armW += w;
            if (torsoRibcageBoneIndices.has(b)) torsoW += w;
          }

          if (armW >= 0.02) {
            hasArmWeight[u] = 1;
            isEligibleRibcageOrArm[u] = 1;
          } else if (torsoW >= 0.05 && aboveHips >= minRibcageAboveHips) {
            isEligibleRibcageOrArm[u] = 1;
          }
        }

        // Seed includes all Shoulder/UpperArm nodes PLUS any Spine/Spine1/Spine2 boundary node directly adjacent to them
        const seedMask = new Uint8Array(hasArmWeight);
        for (let u = 0; u < W; u++) {
          if (!hasArmWeight[u]) continue;
          const eStart = graph.adjOffsets[u];
          const eEnd = graph.adjOffsets[u + 1];
          for (let e = eStart; e < eEnd; e++) {
            const nb = graph.adjNeighbors[e];
            if (isEligibleRibcageOrArm[nb]) {
              seedMask[nb] = 1;
            }
          }
        }

        // Expand 2 full topological neighbor rings across the shoulder/armpit/ribcage zone (`LeftArm <-> Spine/Spine1/Spine2`)
        let frontier = seedMask;
        for (let ring = 0; ring < 2; ring++) {
          const expanded = new Uint8Array(frontier);
          for (let u = 0; u < W; u++) {
            if (!frontier[u]) continue;
            const eStart = graph.adjOffsets[u];
            const eEnd = graph.adjOffsets[u + 1];
            for (let e = eStart; e < eEnd; e++) {
              const nb = graph.adjNeighbors[e];
              if (isEligibleRibcageOrArm[nb]) {
                expanded[nb] = 1;
              }
            }
          }
          frontier = expanded;
        }
        activeMask.set(frontier);
      }

      // Precompute 3D position & sagittal lateral coord per welded node + inverse-edge-length weights
      const nodePos = new Float32Array(W * 3);
      const nodeLatNorm = new Float32Array(W);
      const invH = 1 / Math.max(1e-5, entry.rigHeight);
      for (let u = 0; u < W; u++) {
        const repV = graph.weldedToVertsFlat[graph.weldedToVertsOffsets[u]];
        const px = entry.restModelPositions[repV * 3];
        const py = entry.restModelPositions[repV * 3 + 1];
        const pz = entry.restModelPositions[repV * 3 + 2];
        nodePos[u * 3] = px;
        nodePos[u * 3 + 1] = py;
        nodePos[u * 3 + 2] = pz;
        nodeLatNorm[u] =
          ((px - entry.sagittalOrigin.x) * entry.sagittalLeftAxis.x +
            (py - entry.sagittalOrigin.y) * entry.sagittalLeftAxis.y +
            (pz - entry.sagittalOrigin.z) * entry.sagittalLeftAxis.z) *
          invH;
      }

      const edgeInvWeights = new Float32Array(graph.adjNeighbors.length);
      const minEdgeClamp = 0.0025 * entry.rigHeight;
      for (let u = 0; u < W; u++) {
        const eStart = graph.adjOffsets[u];
        const eEnd = graph.adjOffsets[u + 1];
        const ux = nodePos[u * 3];
        const uy = nodePos[u * 3 + 1];
        const uz = nodePos[u * 3 + 2];
        let wSum = 0;
        for (let e = eStart; e < eEnd; e++) {
          const nb = graph.adjNeighbors[e];
          const d = Math.hypot(
            ux - nodePos[nb * 3],
            uy - nodePos[nb * 3 + 1],
            uz - nodePos[nb * 3 + 2],
          );
          // Inverse-distance weighting equalizes short creased armpit edges without over-pulling wide quads
          const invD = 1 / Math.max(minEdgeClamp, d);
          edgeInvWeights[e] = invD;
          wSum += invD;
        }
        if (wSum > 1e-9) {
          for (let e = eStart; e < eEnd; e++) {
            edgeInvWeights[e] /= wSum;
          }
        }
      }

      // 3. Run Sparse Inverse-Distance Laplacian Smoothing Iterations (with Cross-Bleed Diffusion Guard)
      for (let iter = 0; iter < iterations; iter++) {
        for (let u = 0; u < W; u++) {
          const o4 = u * 4;
          const eStart = graph.adjOffsets[u];
          const eEnd = graph.adjOffsets[u + 1];
          const deg = eEnd - eStart;

          if (!activeMask[u] || deg === 0) {
            nextIdx[o4] = curIdx[o4];
            nextIdx[o4 + 1] = curIdx[o4 + 1];
            nextIdx[o4 + 2] = curIdx[o4 + 2];
            nextIdx[o4 + 3] = curIdx[o4 + 3];
            nextWgt[o4] = curWgt[o4];
            nextWgt[o4 + 1] = curWgt[o4 + 1];
            nextWgt[o4 + 2] = curWgt[o4 + 2];
            nextWgt[o4 + 3] = curWgt[o4 + 3];
            continue;
          }

          const domBone = entry.bonesInfo[curIdx[o4]];
          const latN = nodeLatNorm[u];

          const isIllegalDiffusionBone = (b: number): boolean => {
            const inf = entry.bonesInfo[b];
            if (!inf || !domBone) return false;
            if (
              (domBone.side === 'left' && inf.side === 'right' && latN > 0.006) ||
              (domBone.side === 'right' && inf.side === 'left' && latN < -0.006) ||
              (domBone.side === 'center' &&
                ((latN > 0.022 && inf.side === 'right') ||
                  (latN < -0.022 && inf.side === 'left')))
            ) {
              return true;
            }
            if (
              (domBone.region === 'lowerTorso' ||
                domBone.region === 'upperTorso' ||
                domBone.region === 'clavicle' ||
                domBone.region === 'leg' ||
                domBone.region === 'neckHead') &&
              inf.region === 'distalArm'
            ) {
              return true;
            }
            if (
              domBone.region === 'distalArm' &&
              (inf.region === 'lowerTorso' ||
                inf.region === 'upperTorso' ||
                inf.region === 'leg' ||
                inf.region === 'neckHead')
            ) {
              return true;
            }
            if (
              (domBone.key === 'hips' ||
                domBone.region === 'leg' ||
                domBone.region === 'neckHead') &&
              inf.region === 'upperArm'
            ) {
              return true;
            }
            if (
              domBone.region === 'upperArm' &&
              (inf.key === 'hips' ||
                inf.region === 'leg' ||
                inf.region === 'neckHead')
            ) {
              return true;
            }
            return false;
          };

          let touchedCount = 0;
          let acceptedNeighborMass = 0;
          for (let e = eStart; e < eEnd; e++) {
            const edgeW = edgeInvWeights[e];
            const nb4 = graph.adjNeighbors[e] * 4;
            for (let k = 0; k < 4; k++) {
              const w = curWgt[nb4 + k];
              if (w <= 1e-7) continue;
              const b = curIdx[nb4 + k];
              if (isIllegalDiffusionBone(b)) continue;
              if (!touchedFlag[b]) {
                touchedFlag[b] = 1;
                touchedList[touchedCount++] = b;
              }
              const contrib = strength * edgeW * w;
              scratchAccum[b] += contrib;
              acceptedNeighborMass += contrib;
            }
          }

          const dynamicSelfFactor = Math.max(0, 1.0 - acceptedNeighborMass);
          for (let k = 0; k < 4; k++) {
            const w = curWgt[o4 + k];
            if (w <= 1e-7) continue;
            const b = curIdx[o4 + k];
            if (!touchedFlag[b]) {
              touchedFlag[b] = 1;
              touchedList[touchedCount++] = b;
            }
            scratchAccum[b] += dynamicSelfFactor * w;
          }

          tempPairs.length = 0;
          for (let i = 0; i < touchedCount; i++) {
            const b = touchedList[i];
            tempPairs.push({ boneIdx: b, weight: scratchAccum[b] });
            scratchAccum[b] = 0;
            touchedFlag[b] = 0;
          }

          writeNormalizedTop4Slot(
            tempPairs,
            nextIdx,
            nextWgt,
            o4,
            curIdx[o4],
          );
        }

        // Swap ping-pong buffers
        const swapIdx = curIdx;
        curIdx = nextIdx;
        nextIdx = swapIdx;

        const swapWgt = curWgt;
        curWgt = nextWgt;
        nextWgt = swapWgt;
      }

      // 4. Broadcast smoothed weights identically to ALL split UV vertices at each welded 3D point!
      let meshUpdatedAny = false;
      for (let u = 0; u < W; u++) {
        if (!activeMask[u]) continue;
        const eStart = graph.adjOffsets[u];
        const eEnd = graph.adjOffsets[u + 1];
        if (eEnd <= eStart) continue;

        smoothedWeldedNodes += 1;
        const o4 = u * 4;
        const b0 = curIdx[o4];
        const b1 = curIdx[o4 + 1];
        const b2 = curIdx[o4 + 2];
        const b3 = curIdx[o4 + 3];
        const w0 = curWgt[o4];
        const w1 = curWgt[o4 + 1];
        const w2 = curWgt[o4 + 2];
        const w3 = curWgt[o4 + 3];

        const vStart = graph.weldedToVertsOffsets[u];
        const vEnd = graph.weldedToVertsOffsets[u + 1];
        for (let s = vStart; s < vEnd; s++) {
          const vo4 = graph.weldedToVertsFlat[s] * 4;
          siArr[vo4] = b0;
          siArr[vo4 + 1] = b1;
          siArr[vo4 + 2] = b2;
          siArr[vo4 + 3] = b3;
          swArr[vo4] = w0;
          swArr[vo4 + 1] = w1;
          swArr[vo4 + 2] = w2;
          swArr[vo4 + 3] = w3;
          updatedSplitVertices += 1;
        }
        meshUpdatedAny = true;
      }

      if (meshUpdatedAny) {
        entry.skinIndexAttr.needsUpdate = true;
        entry.skinWeightAttr.needsUpdate = true;
      }
    }

    if (updatedSplitVertices > 0) {
      this.isModified = true;
      if (this.xrayEnabled && !this.xraySuspendedForExport) {
        this.refreshXRayHeatmap();
      }
    } else {
      this.undoStack.pop();
    }

    return {
      smoothedWeldedNodes,
      updatedSplitVertices,
      iterations,
      strength,
    };
  }

  // ================= SEAM WEIGHT SYNC (`epsilon <= 1e-4`) & 3D HOLE FILL =================

  private resolveSeamEpsilon(): number {
    let maxRigH = 0;
    for (let m = 0; m < this.meshes.length; m++) {
      if (this.meshes[m].rigHeight > maxRigH) {
        maxRigH = this.meshes[m].rigHeight;
      }
    }
    // Exact 1e-4 on standard meter-scale `.glb` assets; proportionally scaled only on >5-unit (cm) FBX rigs
    return maxRigH > 5 ? SEAM_SYNC_BASE_EPSILON * (maxRigH / 1.75) : SEAM_SYNC_BASE_EPSILON;
  }

  /**
   * Clusters coincident 3D rest-pose vertices (`epsilon <= 1e-4`) across ALL `SkinnedMesh` parts
   * in `modelRoot` space so both intra-mesh UV seams and inter-mesh garment/limb seams are unified.
   */
  private buildGlobalSeamClusters(eps: number): Array<Array<{ meshIdx: number; vertIdx: number }>> {
    const epsSq = eps * eps;
    const invCell = 1 / (eps * 2);
    const repX: number[] = [];
    const repY: number[] = [];
    const repZ: number[] = [];
    const clusters: Array<Array<{ meshIdx: number; vertIdx: number }>> = [];
    const buckets = new Map<string, number[]>();

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const restPos = entry.restModelPositions;
      const vCount = entry.skinWeightAttr.count;

      for (let v = 0; v < vCount; v++) {
        const x = restPos[v * 3];
        const y = restPos[v * 3 + 1];
        const z = restPos[v * 3 + 2];

        const cx = Math.floor(x * invCell);
        const cy = Math.floor(y * invCell);
        const cz = Math.floor(z * invCell);
        const ox = x * invCell - cx < 0.5 ? -1 : 1;
        const oy = y * invCell - cy < 0.5 ? -1 : 1;
        const oz = z * invCell - cz < 0.5 ? -1 : 1;

        let foundCluster = -1;
        for (let dx = 0; dx !== ox * 2; dx += ox) {
          for (let dy = 0; dy !== oy * 2; dy += oy) {
            for (let dz = 0; dz !== oz * 2; dz += oz) {
              const b = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
              if (!b) continue;
              for (let k = 0; k < b.length; k++) {
                const cand = b[k];
                const ddx = x - repX[cand];
                const ddy = y - repY[cand];
                const ddz = z - repZ[cand];
                if (ddx * ddx + ddy * ddy + ddz * ddz <= epsSq) {
                  foundCluster = cand;
                  break;
                }
              }
              if (foundCluster >= 0) break;
            }
            if (foundCluster >= 0) break;
          }
          if (foundCluster >= 0) break;
        }

        if (foundCluster >= 0) {
          clusters[foundCluster].push({ meshIdx: m, vertIdx: v });
        } else {
          const newId = repX.length;
          repX.push(x);
          repY.push(y);
          repZ.push(z);
          clusters.push([{ meshIdx: m, vertIdx: v }]);
          const cellKey = `${cx},${cy},${cz}`;
          let b = buckets.get(cellKey);
          if (!b) {
            b = [];
            buckets.set(cellKey, b);
          }
          b.push(newId);
        }
      }
    }

    return clusters.filter((c) => c.length >= 2);
  }

  private clusterHasWeightMismatch(
    cluster: ReadonlyArray<{ meshIdx: number; vertIdx: number }>,
  ): boolean {
    if (cluster.length < 2) return false;
    const first = cluster[0];
    const e0 = this.meshes[first.meshIdx];
    const si0 = e0.skinIndexAttr.array;
    const sw0 = e0.skinWeightAttr.array;
    const o0 = first.vertIdx * 4;

    // Build reference map keyed by Bone Object3D identity (or canonical key/rawName across multi-skeleton parts)
    const refWeights = new Map<THREE.Object3D | string, number>();
    for (let k = 0; k < 4; k++) {
      const w = sw0[o0 + k];
      if (w <= 1e-6) continue;
      const info = e0.bonesInfo[si0[o0 + k]];
      if (!info) continue;
      const idKey: THREE.Object3D | string = info.node ?? (info.key || info.rawName);
      refWeights.set(idKey, (refWeights.get(idKey) ?? 0) + w);
    }

    for (let i = 1; i < cluster.length; i++) {
      const item = cluster[i];
      const em = this.meshes[item.meshIdx];
      const sim = em.skinIndexAttr.array;
      const swm = em.skinWeightAttr.array;
      const om = item.vertIdx * 4;

      // Fast slot-by-slot check when in the same SkinnedMesh
      if (item.meshIdx === first.meshIdx) {
        let exactSlots = true;
        for (let k = 0; k < 4; k++) {
          const wA = sw0[o0 + k];
          const wB = swm[om + k];
          if (Math.abs(wA - wB) > 1e-5) {
            exactSlots = false;
            break;
          }
          if (wA > 1e-6 && si0[o0 + k] !== sim[om + k]) {
            exactSlots = false;
            break;
          }
        }
        if (exactSlots) continue;
      }

      const curWeights = new Map<THREE.Object3D | string, number>();
      for (let k = 0; k < 4; k++) {
        const w = swm[om + k];
        if (w <= 1e-6) continue;
        const info = em.bonesInfo[sim[om + k]];
        if (!info) continue;
        const idKey: THREE.Object3D | string = info.node ?? (info.key || info.rawName);
        curWeights.set(idKey, (curWeights.get(idKey) ?? 0) + w);
      }

      if (curWeights.size !== refWeights.size) return true;
      for (const [idKey, wRef] of refWeights) {
        const wCur = curWeights.get(idKey) ?? 0;
        if (Math.abs(wRef - wCur) > 1e-5) return true;
      }
    }

    return false;
  }

  private resolveAdaptiveBoundaryEpsilon(): number {
    let maxRigH = 0;
    for (let m = 0; m < this.meshes.length; m++) {
      if (this.meshes[m].rigHeight > maxRigH) {
        maxRigH = this.meshes[m].rigHeight;
      }
    }
    if (maxRigH <= 1e-5) maxRigH = 1.75;
    const unitScale = maxRigH > 5 ? maxRigH / 1.75 : 1;
    // Adaptive open-boundary tolerance: clamp(modelHeight * 0.0018, 0.0005, 0.0035) (unit-scaled only on cm FBX > 5)
    return Math.max(
      0.0005 * unitScale,
      Math.min(0.0035 * unitScale, maxRigH * 0.0018),
    );
  }

  /**
   * Maps a target 3D rest-pose point `(mx, my, mz)` in `modelRoot` space back into `entry.geometry.attributes.position`
   * local space using the vertex's exact bind-pose LBS matrix (`sum_k w_k * bindBonePalette[b_k]`).
   */
  private setVertexModelRestPosition(
    entry: ManagedSkinnedMesh,
    vertIdx: number,
    mx: number,
    my: number,
    mz: number,
    scratchMat: THREE.Matrix4,
    scratchVec: THREE.Vector3,
  ): boolean {
    const restPos = entry.restModelPositions;
    const o3 = vertIdx * 3;
    const dx = mx - restPos[o3];
    const dy = my - restPos[o3 + 1];
    const dz = mz - restPos[o3 + 2];
    if (dx * dx + dy * dy + dz * dz <= 1e-16) {
      return false;
    }

    const posAttr = entry.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!posAttr) return false;

    const si = entry.skinIndexAttr.array;
    const sw = entry.skinWeightAttr.array;
    const pal = entry.bindBonePalette;
    const numBones = entry.bonesInfo.length;
    const o4 = vertIdx * 4;
    const elems = scratchMat.elements;
    for (let e = 0; e < 16; e++) elems[e] = 0;

    let wSum = 0;
    for (let k = 0; k < 4; k++) {
      const w = sw[o4 + k];
      if (w <= 1e-7) continue;
      const bIdx = si[o4 + k];
      if (bIdx < 0 || bIdx >= numBones) continue;
      wSum += w;
      const mOff = bIdx * 16;
      for (let e = 0; e < 16; e++) {
        elems[e] += w * pal[mOff + e];
      }
    }

    if (wSum > 1e-6 && Math.abs(scratchMat.determinant()) > 1e-12) {
      scratchMat.invert();
      scratchVec.set(mx, my, mz).applyMatrix4(scratchMat);
      posAttr.setXYZ(vertIdx, scratchVec.x, scratchVec.y, scratchVec.z);
    } else {
      posAttr.setXYZ(
        vertIdx,
        posAttr.getX(vertIdx) + dx,
        posAttr.getY(vertIdx) + dy,
        posAttr.getZ(vertIdx) + dz,
      );
    }

    restPos[o3] = mx;
    restPos[o3 + 1] = my;
    restPos[o3 + 2] = mz;
    return true;
  }

  /**
   * Extracts exact (`<= 1e-4`) open boundary nodes and open boundary edges across all `SkinnedMesh` parts,
   * along with per-mesh triangle incidence sets so adaptive boundary snapping never collapses an existing triangle.
   */
  private extractGlobalOpenBoundaryState(exactEps: number): {
    gNodes: Array<{
      gId: number;
      meshIdx: number;
      localU: number;
      x: number;
      y: number;
      z: number;
      rawVerts: number[];
      tris: Set<number>;
    }>;
    openEdges: Array<{
      meshIdx: number;
      gA: number;
      gB: number;
      localUA: number;
      localUB: number;
      localOppU: number;
    }>;
  } {
    const epsSq = exactEps * exactEps;
    const invCell = 1 / (exactEps * 2);

    const gNodes: Array<{
      gId: number;
      meshIdx: number;
      localU: number;
      x: number;
      y: number;
      z: number;
      rawVerts: number[];
      tris: Set<number>;
    }> = [];
    const openEdges: Array<{
      meshIdx: number;
      gA: number;
      gB: number;
      localUA: number;
      localUB: number;
      localOppU: number;
    }> = [];

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const vCount = entry.skinWeightAttr.count;
      if (vCount < 3) continue;
      const restPos = entry.restModelPositions;

      const vertToW = new Int32Array(vCount);
      const repX: number[] = [];
      const repY: number[] = [];
      const repZ: number[] = [];
      const wToVerts: number[][] = [];
      const buckets = new Map<string, number[]>();

      for (let v = 0; v < vCount; v++) {
        const x = restPos[v * 3];
        const y = restPos[v * 3 + 1];
        const z = restPos[v * 3 + 2];
        const cx = Math.floor(x * invCell);
        const cy = Math.floor(y * invCell);
        const cz = Math.floor(z * invCell);
        const ox = x * invCell - cx < 0.5 ? -1 : 1;
        const oy = y * invCell - cy < 0.5 ? -1 : 1;
        const oz = z * invCell - cz < 0.5 ? -1 : 1;

        let found = -1;
        for (let dx = 0; dx !== ox * 2; dx += ox) {
          for (let dy = 0; dy !== oy * 2; dy += oy) {
            for (let dz = 0; dz !== oz * 2; dz += oz) {
              const b = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
              if (!b) continue;
              for (let k = 0; k < b.length; k++) {
                const cand = b[k];
                const ddx = x - repX[cand];
                const ddy = y - repY[cand];
                const ddz = z - repZ[cand];
                if (ddx * ddx + ddy * ddy + ddz * ddz <= epsSq) {
                  found = cand;
                  break;
                }
              }
              if (found >= 0) break;
            }
            if (found >= 0) break;
          }
          if (found >= 0) break;
        }

        if (found >= 0) {
          vertToW[v] = found;
          wToVerts[found].push(v);
        } else {
          const newId = repX.length;
          repX.push(x);
          repY.push(y);
          repZ.push(z);
          wToVerts.push([v]);
          vertToW[v] = newId;
          const ck = `${cx},${cy},${cz}`;
          let b = buckets.get(ck);
          if (!b) {
            b = [];
            buckets.set(ck, b);
          }
          b.push(newId);
        }
      }

      const W = repX.length;
      const trisOfU: Array<Set<number>> = new Array(W);
      for (let u = 0; u < W; u++) trisOfU[u] = new Set<number>();

      const indexAttr = entry.geometry.getIndex();
      const triCount = indexAttr
        ? Math.floor(indexAttr.count / 3)
        : Math.floor(vCount / 3);

      interface LocalEdgeOcc {
        uA: number;
        uB: number;
        oppU: number;
        count: number;
      }
      const edgeMap = new Map<string, LocalEdgeOcc>();

      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const r0 = indexAttr ? indexAttr.getX(base) : base;
        const r1 = indexAttr ? indexAttr.getX(base + 1) : base + 1;
        const r2 = indexAttr ? indexAttr.getX(base + 2) : base + 2;
        const u0 = vertToW[r0];
        const u1 = vertToW[r1];
        const u2 = vertToW[r2];
        if (u0 === u1 || u1 === u2 || u2 === u0) continue;

        trisOfU[u0].add(t);
        trisOfU[u1].add(t);
        trisOfU[u2].add(t);

        const eList: ReadonlyArray<readonly [number, number, number]> = [
          [u0, u1, u2],
          [u1, u2, u0],
          [u2, u0, u1],
        ];
        for (let e = 0; e < 3; e++) {
          const [a, b, opp] = eList[e];
          const key = a < b ? `${a}_${b}` : `${b}_${a}`;
          const prev = edgeMap.get(key);
          if (prev) {
            prev.count += 1;
          } else {
            edgeMap.set(key, { uA: a, uB: b, oppU: opp, count: 1 });
          }
        }
      }

      const localToGlobal = new Int32Array(W).fill(-1);
      const ensureGlobalNode = (u: number): number => {
        if (localToGlobal[u] >= 0) return localToGlobal[u];
        const gId = gNodes.length;
        localToGlobal[u] = gId;
        gNodes.push({
          gId,
          meshIdx: m,
          localU: u,
          x: repX[u],
          y: repY[u],
          z: repZ[u],
          rawVerts: wToVerts[u],
          tris: trisOfU[u],
        });
        return gId;
      };

      edgeMap.forEach((occ) => {
        if (occ.count !== 1) return;
        const gA = ensureGlobalNode(occ.uA);
        const gB = ensureGlobalNode(occ.uB);
        openEdges.push({
          meshIdx: m,
          gA,
          gB,
          localUA: occ.uA,
          localUB: occ.uB,
          localOppU: occ.oppU,
        });
      });
    }

    return { gNodes, openEdges };
  }

  private findAdaptiveBoundaryClusters(
    gNodes: ReadonlyArray<{
      gId: number;
      meshIdx: number;
      localU: number;
      x: number;
      y: number;
      z: number;
      rawVerts: number[];
      tris: Set<number>;
    }>,
    adaptiveEps: number,
  ): number[][] {
    const G = gNodes.length;
    if (G < 2) return [];

    const epsSq = adaptiveEps * adaptiveEps;
    const invCell = 1 / (adaptiveEps * 2);
    const cellMap = new Map<string, number[]>();

    for (let i = 0; i < G; i++) {
      const n = gNodes[i];
      const ck = `${Math.floor(n.x * invCell)},${Math.floor(n.y * invCell)},${Math.floor(n.z * invCell)}`;
      let b = cellMap.get(ck);
      if (!b) {
        b = [];
        cellMap.set(ck, b);
      }
      b.push(i);
    }

    const pairs: Array<{ a: number; b: number; dSq: number }> = [];
    for (let i = 0; i < G; i++) {
      const n = gNodes[i];
      const cx = Math.floor(n.x * invCell);
      const cy = Math.floor(n.y * invCell);
      const cz = Math.floor(n.z * invCell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const b = cellMap.get(`${cx + dx},${cy + dy},${cz + dz}`);
            if (!b) continue;
            for (let k = 0; k < b.length; k++) {
              const j = b[k];
              if (j <= i) continue;
              const nj = gNodes[j];
              const dSq =
                (n.x - nj.x) ** 2 + (n.y - nj.y) ** 2 + (n.z - nj.z) ** 2;
              if (dSq <= epsSq) {
                pairs.push({ a: i, b: j, dSq });
              }
            }
          }
        }
      }
    }

    if (pairs.length === 0) return [];
    pairs.sort((p, q) => p.dSq - q.dSq);

    const parent = new Int32Array(G);
    const members: number[][] = new Array(G);
    for (let i = 0; i < G; i++) {
      parent[i] = i;
      members[i] = [i];
    }
    const findRoot = (x: number): number => {
      let r = x;
      while (parent[r] !== r) r = parent[r];
      let c = x;
      while (c !== r) {
        const nxt = parent[c];
        parent[c] = r;
        c = nxt;
      }
      return r;
    };

    for (let p = 0; p < pairs.length; p++) {
      const rA = findRoot(pairs[p].a);
      const rB = findRoot(pairs[p].b);
      if (rA === rB) continue;

      const listA = members[rA];
      const listB = members[rB];

      // Guard 1: Never merge two open boundary vertices that belong to the same existing triangle
      // AND Guard 2: Enforce bounded cluster diameter `<= adaptiveEps` (prevents chaining drift)
      let illegal = false;
      for (let ia = 0; ia < listA.length && !illegal; ia++) {
        const nA = gNodes[listA[ia]];
        for (let ib = 0; ib < listB.length; ib++) {
          const nB = gNodes[listB[ib]];
          const dSq =
            (nA.x - nB.x) ** 2 + (nA.y - nB.y) ** 2 + (nA.z - nB.z) ** 2;
          if (dSq > epsSq) {
            illegal = true;
            break;
          }
          if (nA.meshIdx === nB.meshIdx) {
            const smaller = nA.tris.size <= nB.tris.size ? nA.tris : nB.tris;
            const larger = nA.tris.size <= nB.tris.size ? nB.tris : nA.tris;
            for (const tri of smaller) {
              if (larger.has(tri)) {
                illegal = true;
                break;
              }
            }
            if (illegal) break;
          }
        }
      }

      if (illegal) continue;
      parent[rB] = rA;
      for (let ib = 0; ib < listB.length; ib++) {
        members[rA].push(listB[ib]);
      }
      members[rB] = [];
    }

    return members.filter((c) => c.length >= 2);
  }

  private findOpenBoundaryTJunctions(
    openState: ReturnType<SkinWeightDoctor['extractGlobalOpenBoundaryState']>,
    adaptiveEps: number,
  ): Array<{
    gM: number;
    gA: number;
    gB: number;
    t: number;
    projX: number;
    projY: number;
    projZ: number;
    perpDist: number;
  }> {
    const { gNodes, openEdges } = openState;
    if (gNodes.length === 0 || openEdges.length === 0) return [];

    const epsSq = adaptiveEps * adaptiveEps;
    const cellSize = Math.max(1e-4, adaptiveEps * 3);
    const invCell = 1 / cellSize;
    const edgeGrid = new Map<string, number[]>();

    for (let eIdx = 0; eIdx < openEdges.length; eIdx++) {
      const e = openEdges[eIdx];
      const nA = gNodes[e.gA];
      const nB = gNodes[e.gB];
      const x0 = Math.floor((Math.min(nA.x, nB.x) - adaptiveEps) * invCell);
      const x1 = Math.floor((Math.max(nA.x, nB.x) + adaptiveEps) * invCell);
      const y0 = Math.floor((Math.min(nA.y, nB.y) - adaptiveEps) * invCell);
      const y1 = Math.floor((Math.max(nA.y, nB.y) + adaptiveEps) * invCell);
      const z0 = Math.floor((Math.min(nA.z, nB.z) - adaptiveEps) * invCell);
      const z1 = Math.floor((Math.max(nA.z, nB.z) + adaptiveEps) * invCell);
      // Cap ultra-long garment hem edges from spamming hundreds of fine grid buckets
      if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 216) continue;
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          for (let cz = z0; cz <= z1; cz++) {
            const ck = `${cx},${cy},${cz}`;
            let b = edgeGrid.get(ck);
            if (!b) {
              b = [];
              edgeGrid.set(ck, b);
            }
            b.push(eIdx);
          }
        }
      }
    }

    const matches: Array<{
      gM: number;
      gA: number;
      gB: number;
      t: number;
      projX: number;
      projY: number;
      projZ: number;
      perpDist: number;
    }> = [];

    for (let gM = 0; gM < gNodes.length; gM++) {
      const nM = gNodes[gM];
      const ck = `${Math.floor(nM.x * invCell)},${Math.floor(nM.y * invCell)},${Math.floor(nM.z * invCell)}`;
      const candEdges = edgeGrid.get(ck);
      if (!candEdges) continue;

      let bestDistSq = epsSq + 1e-18;
      let bestEdgeIdx = -1;
      let bestT = 0;
      let bestPx = 0;
      let bestPy = 0;
      let bestPz = 0;

      for (let c = 0; c < candEdges.length; c++) {
        const eIdx = candEdges[c];
        const e = openEdges[eIdx];
        if (e.gA === gM || e.gB === gM) continue;
        if (e.meshIdx === nM.meshIdx && e.localOppU === nM.localU) continue;

        const nA = gNodes[e.gA];
        const nB = gNodes[e.gB];
        const vx = nB.x - nA.x;
        const vy = nB.y - nA.y;
        const vz = nB.z - nA.z;
        const lenSq = vx * vx + vy * vy + vz * vz;
        if (lenSq <= 1e-12) continue;

        const t =
          ((nM.x - nA.x) * vx + (nM.y - nA.y) * vy + (nM.z - nA.z) * vz) / lenSq;
        if (t < 0.02 || t > 0.98) continue;

        const px = nA.x + t * vx;
        const py = nA.y + t * vy;
        const pz = nA.z + t * vz;
        const dSq = (nM.x - px) ** 2 + (nM.y - py) ** 2 + (nM.z - pz) ** 2;
        if (dSq > epsSq || dSq >= bestDistSq) continue;

        // Guard against crushing any existing triangle that shares nM and either endpoint
        if (e.meshIdx === nM.meshIdx) {
          let sharesTriWithBoth = false;
          for (const tri of nM.tris) {
            if (nA.tris.has(tri) && nB.tris.has(tri)) {
              sharesTriWithBoth = true;
              break;
            }
          }
          if (sharesTriWithBoth) continue;
        }

        bestDistSq = dSq;
        bestEdgeIdx = eIdx;
        bestT = t;
        bestPx = px;
        bestPy = py;
        bestPz = pz;
      }

      if (bestEdgeIdx >= 0) {
        const chosen = openEdges[bestEdgeIdx];
        matches.push({
          gM,
          gA: chosen.gA,
          gB: chosen.gB,
          t: bestT,
          projX: bestPx,
          projY: bestPy,
          projZ: bestPz,
          perpDist: Math.sqrt(bestDistSq),
        });
      }
    }

    return matches;
  }

  private measureSeamWeightMismatches(): {
    mismatchedSeamVertices: number;
    totalSeamVertices: number;
  } {
    if (this.meshes.length === 0) {
      return { mismatchedSeamVertices: 0, totalSeamVertices: 0 };
    }
    const exactEps = this.resolveSeamEpsilon();
    const adaptiveEps = this.resolveAdaptiveBoundaryEpsilon();

    const clusters = this.buildGlobalSeamClusters(exactEps);
    const allSeamSet = new Set<string>();
    const mismatchSet = new Set<string>();

    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      const hasMis = this.clusterHasWeightMismatch(c);
      for (let k = 0; k < c.length; k++) {
        const key = `${c[k].meshIdx}:${c[k].vertIdx}`;
        allSeamSet.add(key);
        if (hasMis) mismatchSet.add(key);
      }
    }

    // Check adaptive open-boundary pairs & T-junctions within `adaptiveEps`
    const openState = this.extractGlobalOpenBoundaryState(exactEps);
    const adapClusters = this.findAdaptiveBoundaryClusters(
      openState.gNodes,
      adaptiveEps,
    );
    for (let i = 0; i < adapClusters.length; i++) {
      const gList = adapClusters[i];
      const flatVerts: Array<{ meshIdx: number; vertIdx: number }> = [];
      for (let j = 0; j < gList.length; j++) {
        const gn = openState.gNodes[gList[j]];
        for (let r = 0; r < gn.rawVerts.length; r++) {
          flatVerts.push({ meshIdx: gn.meshIdx, vertIdx: gn.rawVerts[r] });
        }
      }
      // Since distinct gNodes in `openState` are separated by `> exactEps`, they have an unclosed micro-gap or weight mismatch
      for (let k = 0; k < flatVerts.length; k++) {
        const key = `${flatVerts[k].meshIdx}:${flatVerts[k].vertIdx}`;
        allSeamSet.add(key);
        mismatchSet.add(key);
      }
    }

    const tJuncs = this.findOpenBoundaryTJunctions(openState, adaptiveEps);
    for (let i = 0; i < tJuncs.length; i++) {
      const tj = tJuncs[i];
      const nM = openState.gNodes[tj.gM];
      const nA = openState.gNodes[tj.gA];
      const nB = openState.gNodes[tj.gB];

      // Compare nM weights against `(1 - t) * W(nA) + t * W(nB)` AND perpendicular gap `> exactEps * 0.25`
      let needsSync = tj.perpDist > exactEps * 0.25;
      if (!needsSync) {
        const targetWeights = new Map<THREE.Object3D | string, number>();
        const addNodeContrib = (
          gn: typeof nA,
          factor: number,
        ): void => {
          const em = this.meshes[gn.meshIdx];
          const si = em.skinIndexAttr.array;
          const sw = em.skinWeightAttr.array;
          const scale = factor / Math.max(1, gn.rawVerts.length);
          for (let r = 0; r < gn.rawVerts.length; r++) {
            const o4 = gn.rawVerts[r] * 4;
            for (let k = 0; k < 4; k++) {
              const w = sw[o4 + k];
              if (w <= 1e-6) continue;
              const info = em.bonesInfo[si[o4 + k]];
              if (!info) continue;
              const idKey: THREE.Object3D | string =
                info.node ?? (info.key || info.rawName);
              targetWeights.set(idKey, (targetWeights.get(idKey) ?? 0) + w * scale);
            }
          }
        };
        addNodeContrib(nA, 1 - tj.t);
        addNodeContrib(nB, tj.t);

        // Keep top 4 normalized target weights
        const top4 = Array.from(targetWeights.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4);
        const topSum = top4.reduce((acc, x) => acc + x[1], 0) || 1;
        const normTarget = new Map<THREE.Object3D | string, number>();
        for (const [kId, val] of top4) normTarget.set(kId, val / topSum);

        const emM = this.meshes[nM.meshIdx];
        const siM = emM.skinIndexAttr.array;
        const swM = emM.skinWeightAttr.array;
        const curM = new Map<THREE.Object3D | string, number>();
        const o4 = nM.rawVerts[0] * 4;
        for (let k = 0; k < 4; k++) {
          const w = swM[o4 + k];
          if (w <= 1e-6) continue;
          const info = emM.bonesInfo[siM[o4 + k]];
          if (!info) continue;
          const idKey: THREE.Object3D | string =
            info.node ?? (info.key || info.rawName);
          curM.set(idKey, (curM.get(idKey) ?? 0) + w);
        }
        for (const [kId, wT] of normTarget) {
          if (Math.abs((curM.get(kId) ?? 0) - wT) > 5e-4) {
            needsSync = true;
            break;
          }
        }
      }

      for (let r = 0; r < nM.rawVerts.length; r++) {
        const key = `${nM.meshIdx}:${nM.rawVerts[r]}`;
        allSeamSet.add(key);
        if (needsSync) mismatchSet.add(key);
      }
    }

    return {
      mismatchedSeamVertices: mismatchSet.size,
      totalSeamVertices: allSeamSet.size,
    };
  }

  private syncSeamWeightsInternal(): SeamWeightSyncResult {
    if (this.meshes.length === 0) {
      return { lockedSeamVertices: 0, lockedSeamClusters: 0, totalSeamVertices: 0 };
    }

    const exactEps = this.resolveSeamEpsilon();
    const adaptiveEps = this.resolveAdaptiveBoundaryEpsilon();
    const lockedVertKeys = new Set<string>();
    let lockedSeamClusters = 0;
    const allSeamVertKeys = new Set<string>();
    const dirtyWeightMeshes = new Set<number>();
    const dirtyPosMeshes = new Set<number>();
    const scratchMat = new THREE.Matrix4();
    const scratchVec = new THREE.Vector3();

    interface SharedBoneAccum {
      node: THREE.Object3D | null;
      key: string;
      rawName: string;
      weightSum: number;
    }

    const writeSharedWeightsToVertices = (
      targets: ReadonlyArray<{ meshIdx: number; vertIdx: number }>,
      sharedList: ReadonlyArray<SharedBoneAccum>,
    ): void => {
      for (let i = 0; i < targets.length; i++) {
        const { meshIdx, vertIdx } = targets[i];
        const entry = this.meshes[meshIdx];
        const siArr = entry.skinIndexAttr.array as Uint16Array | Uint8Array;
        const swArr = entry.skinWeightAttr.array as Float32Array;

        const meshPairs: Array<{ boneIdx: number; weight: number }> = [];
        const usedBoneIdx = new Set<number>();

        for (let s = 0; s < sharedList.length; s++) {
          const item = sharedList[s];
          let resolvedIdx: number | undefined;
          if (item.node) {
            resolvedIdx = entry.boneIndexByNode.get(item.node);
          }
          if (resolvedIdx === undefined && item.rawName) {
            resolvedIdx = entry.boneIndexByRawName.get(item.rawName);
          }
          if (resolvedIdx === undefined && item.key) {
            const byKey = entry.boneIndicesByKey.get(item.key);
            if (byKey && byKey.length > 0) resolvedIdx = byKey[0];
          }
          if (resolvedIdx !== undefined && !usedBoneIdx.has(resolvedIdx)) {
            usedBoneIdx.add(resolvedIdx);
            meshPairs.push({ boneIdx: resolvedIdx, weight: item.weightSum });
          }
        }

        const fallbackBone = siArr[vertIdx * 4] ?? 0;
        writeNormalizedTop4Slot(meshPairs, siArr, swArr, vertIdx * 4, fallbackBone);
        dirtyWeightMeshes.add(meshIdx);
      }
    };

    const syncExactCoincidentClusters = (): void => {
      const clusters = this.buildGlobalSeamClusters(exactEps);
      for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
        const cluster = clusters[cIdx];
        for (let i = 0; i < cluster.length; i++) {
          allSeamVertKeys.add(`${cluster[i].meshIdx}:${cluster[i].vertIdx}`);
        }

        const hadMismatch = this.clusterHasWeightMismatch(cluster);

        const accumMap = new Map<THREE.Object3D | string, SharedBoneAccum>();
        let mx = 0;
        let my = 0;
        let mz = 0;
        for (let i = 0; i < cluster.length; i++) {
          const { meshIdx, vertIdx } = cluster[i];
          const entry = this.meshes[meshIdx];
          const si = entry.skinIndexAttr.array;
          const sw = entry.skinWeightAttr.array;
          const o4 = vertIdx * 4;
          const o3 = vertIdx * 3;
          mx += entry.restModelPositions[o3] / cluster.length;
          my += entry.restModelPositions[o3 + 1] / cluster.length;
          mz += entry.restModelPositions[o3 + 2] / cluster.length;

          for (let k = 0; k < 4; k++) {
            const w = sw[o4 + k];
            if (w <= 1e-7) continue;
            const bIdx = si[o4 + k];
            const info = entry.bonesInfo[bIdx];
            if (!info) continue;
            const idKey: THREE.Object3D | string =
              info.node ?? (info.key || info.rawName);
            let acc = accumMap.get(idKey);
            if (!acc) {
              acc = {
                node: info.node ?? null,
                key: info.key,
                rawName: info.rawName,
                weightSum: 0,
              };
              accumMap.set(idKey, acc);
            }
            acc.weightSum += w / cluster.length;
          }
        }

        if (accumMap.size === 0) continue;
        const sharedList = Array.from(accumMap.values()).sort(
          (a, b) => b.weightSum - a.weightSum,
        );
        writeSharedWeightsToVertices(cluster, sharedList);

        let movedAny = false;
        for (let i = 0; i < cluster.length; i++) {
          const { meshIdx, vertIdx } = cluster[i];
          if (
            this.setVertexModelRestPosition(
              this.meshes[meshIdx],
              vertIdx,
              mx,
              my,
              mz,
              scratchMat,
              scratchVec,
            )
          ) {
            dirtyPosMeshes.add(meshIdx);
            movedAny = true;
          }
        }

        if (hadMismatch || movedAny) {
          lockedSeamClusters += 1;
          for (let i = 0; i < cluster.length; i++) {
            lockedVertKeys.add(`${cluster[i].meshIdx}:${cluster[i].vertIdx}`);
          }
        }
      }
    };

    // 1. Exact (`<= 1e-4`) UV/material seam unification
    syncExactCoincidentClusters();

    // 2. Adaptive Open-Boundary Seam Snapping + Non-Overlapping T-Junction Locking (`<= clamp(modelHeight * 0.0018, 0.0005, 0.0035)`)
    for (let round = 0; round < 8; round++) {
      let changedInRound = false;

      // 2a. Mutually close open-boundary vertex pairs (`dist <= adaptiveEps`) -> lock weights & snap to midpoint
      const openState1 = this.extractGlobalOpenBoundaryState(exactEps);
      const adapClusters = this.findAdaptiveBoundaryClusters(
        openState1.gNodes,
        adaptiveEps,
      );

      for (let c = 0; c < adapClusters.length; c++) {
        const gIds = adapClusters[c];
        const clusterVerts: Array<{ meshIdx: number; vertIdx: number }> = [];
        let mx = 0;
        let my = 0;
        let mz = 0;

        for (let j = 0; j < gIds.length; j++) {
          const gn = openState1.gNodes[gIds[j]];
          mx += gn.x / gIds.length;
          my += gn.y / gIds.length;
          mz += gn.z / gIds.length;
          for (let r = 0; r < gn.rawVerts.length; r++) {
            clusterVerts.push({ meshIdx: gn.meshIdx, vertIdx: gn.rawVerts[r] });
          }
        }

        if (clusterVerts.length < 2) continue;

        const accumMap = new Map<THREE.Object3D | string, SharedBoneAccum>();
        for (let i = 0; i < clusterVerts.length; i++) {
          const { meshIdx, vertIdx } = clusterVerts[i];
          allSeamVertKeys.add(`${meshIdx}:${vertIdx}`);
          const entry = this.meshes[meshIdx];
          const si = entry.skinIndexAttr.array;
          const sw = entry.skinWeightAttr.array;
          const o4 = vertIdx * 4;
          for (let k = 0; k < 4; k++) {
            const w = sw[o4 + k];
            if (w <= 1e-7) continue;
            const info = entry.bonesInfo[si[o4 + k]];
            if (!info) continue;
            const idKey: THREE.Object3D | string =
              info.node ?? (info.key || info.rawName);
            let acc = accumMap.get(idKey);
            if (!acc) {
              acc = {
                node: info.node ?? null,
                key: info.key,
                rawName: info.rawName,
                weightSum: 0,
              };
              accumMap.set(idKey, acc);
            }
            acc.weightSum += w / clusterVerts.length;
          }
        }

        if (accumMap.size > 0) {
          const sharedList = Array.from(accumMap.values()).sort(
            (a, b) => b.weightSum - a.weightSum,
          );
          writeSharedWeightsToVertices(clusterVerts, sharedList);
        }

        for (let i = 0; i < clusterVerts.length; i++) {
          const { meshIdx, vertIdx } = clusterVerts[i];
          if (
            this.setVertexModelRestPosition(
              this.meshes[meshIdx],
              vertIdx,
              mx,
              my,
              mz,
              scratchMat,
              scratchVec,
            )
          ) {
            dirtyPosMeshes.add(meshIdx);
          }
          lockedVertKeys.add(`${meshIdx}:${vertIdx}`);
        }
        lockedSeamClusters += 1;
        changedInRound = true;
      }

      if (changedInRound) {
        syncExactCoincidentClusters();
      }

      // 2b. Open-boundary T-junction vertices (`d_perp <= adaptiveEps` to open boundary edge) -> interpolate weights by `t` & project onto edge.
      //     Sort by ascending `perpDist` and freeze participating endpoints per round to prevent mutual T-junction ping-pong!
      const openState2 = this.extractGlobalOpenBoundaryState(exactEps);
      const tJuncs = this.findOpenBoundaryTJunctions(openState2, adaptiveEps);
      tJuncs.sort((a, b) => a.perpDist - b.perpDist);
      const movedNodesInRound = new Set<number>();

      for (let i = 0; i < tJuncs.length; i++) {
        const tj = tJuncs[i];
        if (movedNodesInRound.has(tj.gM)) continue;

        const nM = openState2.gNodes[tj.gM];
        const nA = openState2.gNodes[tj.gA];
        const nB = openState2.gNodes[tj.gB];

        const accumMap = new Map<THREE.Object3D | string, SharedBoneAccum>();
        const addEndpointContrib = (gn: typeof nA, factor: number): void => {
          const entry = this.meshes[gn.meshIdx];
          const si = entry.skinIndexAttr.array;
          const sw = entry.skinWeightAttr.array;
          const scale = factor / Math.max(1, gn.rawVerts.length);
          for (let r = 0; r < gn.rawVerts.length; r++) {
            const o4 = gn.rawVerts[r] * 4;
            for (let k = 0; k < 4; k++) {
              const w = sw[o4 + k];
              if (w <= 1e-7) continue;
              const info = entry.bonesInfo[si[o4 + k]];
              if (!info) continue;
              const idKey: THREE.Object3D | string =
                info.node ?? (info.key || info.rawName);
              let acc = accumMap.get(idKey);
              if (!acc) {
                acc = {
                  node: info.node ?? null,
                  key: info.key,
                  rawName: info.rawName,
                  weightSum: 0,
                };
                accumMap.set(idKey, acc);
              }
              acc.weightSum += w * scale;
            }
          }
        };
        addEndpointContrib(nA, 1 - tj.t);
        addEndpointContrib(nB, tj.t);

        const targetVerts = nM.rawVerts.map((v) => ({
          meshIdx: nM.meshIdx,
          vertIdx: v,
        }));
        const hadWeightDiff = (() => {
          if (accumMap.size === 0) return false;
          const em = this.meshes[nM.meshIdx];
          const si = em.skinIndexAttr.array;
          const sw = em.skinWeightAttr.array;
          const o4 = nM.rawVerts[0] * 4;
          const curMap = new Map<THREE.Object3D | string, number>();
          for (let k = 0; k < 4; k++) {
            const w = sw[o4 + k];
            if (w <= 1e-6) continue;
            const info = em.bonesInfo[si[o4 + k]];
            if (!info) continue;
            const idKey: THREE.Object3D | string =
              info.node ?? (info.key || info.rawName);
            curMap.set(idKey, (curMap.get(idKey) ?? 0) + w);
          }
          const top4 = Array.from(accumMap.entries())
            .sort((a, b) => b[1].weightSum - a[1].weightSum)
            .slice(0, 4);
          const sum4 = top4.reduce((s, x) => s + x[1].weightSum, 0) || 1;
          for (const [kId, item] of top4) {
            if (Math.abs((curMap.get(kId) ?? 0) - item.weightSum / sum4) > 5e-4) {
              return true;
            }
          }
          return false;
        })();

        const needsPosSnap = tj.perpDist > exactEps * 0.25;
        for (let r = 0; r < nM.rawVerts.length; r++) {
          allSeamVertKeys.add(`${nM.meshIdx}:${nM.rawVerts[r]}`);
        }
        if (!needsPosSnap && !hadWeightDiff) {
          continue;
        }

        // Only defer if endpoints A or B actually moved in this T-junction pass
        if (needsPosSnap && (movedNodesInRound.has(tj.gA) || movedNodesInRound.has(tj.gB))) {
          continue;
        }

        if (accumMap.size > 0) {
          const sharedList = Array.from(accumMap.values()).sort(
            (a, b) => b.weightSum - a.weightSum,
          );
          writeSharedWeightsToVertices(targetVerts, sharedList);
        }

        let movedM = false;
        if (needsPosSnap) {
          for (let r = 0; r < nM.rawVerts.length; r++) {
            const v = nM.rawVerts[r];
            if (
              this.setVertexModelRestPosition(
                this.meshes[nM.meshIdx],
                v,
                tj.projX,
                tj.projY,
                tj.projZ,
                scratchMat,
                scratchVec,
              )
            ) {
              dirtyPosMeshes.add(nM.meshIdx);
              movedM = true;
            }
          }
        }

        if (movedM) {
          movedNodesInRound.add(tj.gM);
          movedNodesInRound.add(tj.gA);
          movedNodesInRound.add(tj.gB);
        }

        if (movedM || hadWeightDiff) {
          lockedSeamClusters += 1;
          for (let r = 0; r < nM.rawVerts.length; r++) {
            lockedVertKeys.add(`${nM.meshIdx}:${nM.rawVerts[r]}`);
          }
          changedInRound = true;
        }
      }

      if (!changedInRound) break;
      syncExactCoincidentClusters();
    }

    dirtyWeightMeshes.forEach((mIdx) => {
      this.meshes[mIdx].skinIndexAttr.needsUpdate = true;
      this.meshes[mIdx].skinWeightAttr.needsUpdate = true;
    });
    dirtyPosMeshes.forEach((mIdx) => {
      const entry = this.meshes[mIdx];
      const posAttr = entry.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (posAttr) posAttr.needsUpdate = true;
      entry.weldedGraph = null;
      entry.geometry.computeBoundingBox();
      entry.geometry.computeBoundingSphere();
    });

    return {
      lockedSeamVertices: lockedVertKeys.size,
      lockedSeamClusters,
      totalSeamVertices: Math.max(allSeamVertKeys.size, lockedVertKeys.size),
    };
  }

  /**
   * **A) Dikiş Yırtığını Kilitle (`syncSeamWeights` v2):**
   * Unifies exact coincident 3D UV/material seam vertices (`epsilon <= 1e-4`), locks and snaps
   * mutually close open-boundary micro-slit vertices (`adaptiveEps = clamp(modelHeight * 0.0018, 0.0005, 0.0035)`)
   * to their shared midpoint, and projects/interpolates open-boundary T-junction vertices onto opposing boundary edges.
   */
  public syncSeamWeights(): SeamWeightSyncResult {
    if (this.meshes.length === 0) {
      return { lockedSeamVertices: 0, lockedSeamClusters: 0, totalSeamVertices: 0 };
    }

    this.pushUndoSnapshot(true);
    const res = this.syncSeamWeightsInternal();

    if (res.lockedSeamVertices > 0) {
      this.isModified = true;
      if (this.xrayEnabled && !this.xraySuspendedForExport) {
        this.refreshXRayHeatmap();
      }
    } else {
      this.undoStack.pop();
    }
    return res;
  }

  /**
   * Extracts closed 3D boundary hole loops (`3 <= edges <= 64`, excluding oversized open skirt/garment hems)
   * on a `ManagedSkinnedMesh` in position-welded 3D rest space (`epsilon <= 1e-4`).
   */
  private extractFillableHoleLoops(entry: ManagedSkinnedMesh): Array<{
    edges: Array<{
      uStart: number;
      uEnd: number;
      rawStart: number;
      rawEnd: number;
      rawOpp: number;
      materialIndex: number;
      edgeLen: number;
    }>;
    perimeter: number;
  }> {
    const posAttr = entry.geometry.getAttribute('position');
    const vCount = posAttr ? posAttr.count : 0;
    if (vCount < 3) return [];

    const eps =
      entry.rigHeight > 5
        ? SEAM_SYNC_BASE_EPSILON * (entry.rigHeight / 1.75)
        : SEAM_SYNC_BASE_EPSILON;
    const epsSq = eps * eps;
    const invCell = 1 / (eps * 2);

    const restPos = entry.restModelPositions;
    const vertToW = new Int32Array(vCount);
    const repX: number[] = [];
    const repY: number[] = [];
    const repZ: number[] = [];
    const buckets = new Map<string, number[]>();

    for (let v = 0; v < vCount; v++) {
      const x = restPos[v * 3];
      const y = restPos[v * 3 + 1];
      const z = restPos[v * 3 + 2];
      const cx = Math.floor(x * invCell);
      const cy = Math.floor(y * invCell);
      const cz = Math.floor(z * invCell);
      const ox = x * invCell - cx < 0.5 ? -1 : 1;
      const oy = y * invCell - cy < 0.5 ? -1 : 1;
      const oz = z * invCell - cz < 0.5 ? -1 : 1;

      let found = -1;
      for (let dx = 0; dx !== ox * 2; dx += ox) {
        for (let dy = 0; dy !== oy * 2; dy += oy) {
          for (let dz = 0; dz !== oz * 2; dz += oz) {
            const b = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
            if (!b) continue;
            for (let k = 0; k < b.length; k++) {
              const cand = b[k];
              const ddx = x - repX[cand];
              const ddy = y - repY[cand];
              const ddz = z - repZ[cand];
              if (ddx * ddx + ddy * ddy + ddz * ddz <= epsSq) {
                found = cand;
                break;
              }
            }
            if (found >= 0) break;
          }
          if (found >= 0) break;
        }
        if (found >= 0) break;
      }

      if (found >= 0) {
        vertToW[v] = found;
      } else {
        const newId = repX.length;
        repX.push(x);
        repY.push(y);
        repZ.push(z);
        vertToW[v] = newId;
        const ck = `${cx},${cy},${cz}`;
        let b = buckets.get(ck);
        if (!b) {
          b = [];
          buckets.set(ck, b);
        }
        b.push(newId);
      }
    }

    const indexAttr = entry.geometry.getIndex();
    const triCount = indexAttr
      ? Math.floor(indexAttr.count / 3)
      : Math.floor(vCount / 3);
    const groups = entry.geometry.groups;

    const resolveTriMaterialIndex = (triIdx: number): number => {
      if (groups.length === 0) return 0;
      const idxOffset = triIdx * 3;
      for (let g = 0; g < groups.length; g++) {
        const grp = groups[g];
        if (idxOffset >= grp.start && idxOffset < grp.start + grp.count) {
          return grp.materialIndex ?? 0;
        }
      }
      return groups[0].materialIndex ?? 0;
    };

    interface HalfEdgeOcc {
      uFrom: number;
      uTo: number;
      rawFrom: number;
      rawTo: number;
      rawOpp: number;
      materialIndex: number;
    }

    const undirectedEdges = new Map<string, HalfEdgeOcc[]>();

    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const r0 = indexAttr ? indexAttr.getX(base) : base;
      const r1 = indexAttr ? indexAttr.getX(base + 1) : base + 1;
      const r2 = indexAttr ? indexAttr.getX(base + 2) : base + 2;
      const u0 = vertToW[r0];
      const u1 = vertToW[r1];
      const u2 = vertToW[r2];
      if (u0 === u1 || u1 === u2 || u2 === u0) continue;

      const matIdx = resolveTriMaterialIndex(t);
      const triEdges: ReadonlyArray<readonly [number, number, number, number, number]> = [
        [u0, u1, r0, r1, r2],
        [u1, u2, r1, r2, r0],
        [u2, u0, r2, r0, r1],
      ];

      for (let e = 0; e < 3; e++) {
        const [uA, uB, rA, rB, rOpp] = triEdges[e];
        const key = uA < uB ? `${uA}_${uB}` : `${uB}_${uA}`;
        let list = undirectedEdges.get(key);
        if (!list) {
          list = [];
          undirectedEdges.set(key, list);
        }
        list.push({
          uFrom: uA,
          uTo: uB,
          rawFrom: rA,
          rawTo: rB,
          rawOpp: rOpp,
          materialIndex: matIdx,
        });
      }
    }

    interface HoleEdge {
      id: number;
      uStart: number;
      uEnd: number;
      rawStart: number;
      rawEnd: number;
      rawOpp: number;
      materialIndex: number;
      edgeLen: number;
    }

    // Reverse each single-triangle boundary half-edge (`uTo -> uFrom`) so the hole patch winds outward CCW
    const holeEdges: HoleEdge[] = [];
    const outgoingByNode = new Map<number, HoleEdge[]>();

    undirectedEdges.forEach((list) => {
      if (list.length !== 1) return;
      const occ = list[0];
      const dx = repX[occ.uFrom] - repX[occ.uTo];
      const dy = repY[occ.uFrom] - repY[occ.uTo];
      const dz = repZ[occ.uFrom] - repZ[occ.uTo];
      const edgeLen = Math.hypot(dx, dy, dz);
      if (edgeLen <= 1e-8) return;

      const he: HoleEdge = {
        id: holeEdges.length,
        uStart: occ.uTo,
        uEnd: occ.uFrom,
        rawStart: occ.rawTo,
        rawEnd: occ.rawFrom,
        rawOpp: occ.rawOpp,
        materialIndex: occ.materialIndex,
        edgeLen,
      };
      holeEdges.push(he);
      let out = outgoingByNode.get(he.uStart);
      if (!out) {
        out = [];
        outgoingByNode.set(he.uStart, out);
      }
      out.push(he);
    });

    if (holeEdges.length < 3) return [];

    const usedEdge = new Uint8Array(holeEdges.length);
    const maxAllowedSpan = 0.28 * entry.rigHeight;
    const maxAllowedPerim = 0.85 * entry.rigHeight;
    const minAreaMag = 1e-11 * entry.rigHeight * entry.rigHeight;

    const validLoops: Array<{
      edges: Array<{
        uStart: number;
        uEnd: number;
        rawStart: number;
        rawEnd: number;
        rawOpp: number;
        materialIndex: number;
        edgeLen: number;
      }>;
      perimeter: number;
    }> = [];

    for (let i = 0; i < holeEdges.length; i++) {
      const startEdge = holeEdges[i];
      if (usedEdge[startEdge.id]) continue;

      const walk: HoleEdge[] = [startEdge];
      usedEdge[startEdge.id] = 1;
      const visitIndexByNode = new Map<number, number>();
      visitIndexByNode.set(startEdge.uStart, 0);

      let curNode = startEdge.uEnd;
      let prevNode = startEdge.uStart;
      let safety = 0;

      while (!visitIndexByNode.has(curNode) && safety < 512) {
        safety += 1;
        const cands = outgoingByNode.get(curNode);
        if (!cands || cands.length === 0) break;

        let chosen: HoleEdge | null = null;
        for (let c = 0; c < cands.length; c++) {
          const cand = cands[c];
          if (usedEdge[cand.id]) continue;
          if (cand.uEnd !== prevNode) {
            chosen = cand;
            break;
          }
          if (!chosen) chosen = cand;
        }

        if (!chosen) break;
        visitIndexByNode.set(curNode, walk.length);
        walk.push(chosen);
        usedEdge[chosen.id] = 1;
        prevNode = curNode;
        curNode = chosen.uEnd;
      }

      if (!visitIndexByNode.has(curNode)) continue;
      const cycleStartIdx = visitIndexByNode.get(curNode)!;
      if (cycleStartIdx > 0) {
        // Release prefix edges before the pinch vertex; since `cycle` stays marked `usedEdge = 1`,
        // `usedEdge` count strictly increases by `cycle.length >= 1` so `i -= 1` always terminates!
        for (let p = 0; p < cycleStartIdx; p++) {
          usedEdge[walk[p].id] = 0;
        }
        i -= 1;
      }
      const cycle = walk.slice(cycleStartIdx);
      const L = cycle.length;
      if (L < 3 || L > MAX_HOLE_LOOP_EDGES) continue;

      // Measure bounding diameter, perimeter, and Newell area in `modelRoot` rest space
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let perim = 0;
      let nx = 0, ny = 0, nz = 0;

      for (let k = 0; k < L; k++) {
        const e = cycle[k];
        const ax = repX[e.uStart], ay = repY[e.uStart], az = repZ[e.uStart];
        const bx = repX[e.uEnd], by = repY[e.uEnd], bz = repZ[e.uEnd];
        if (ax < minX) minX = ax;
        if (ax > maxX) maxX = ax;
        if (ay < minY) minY = ay;
        if (ay > maxY) maxY = ay;
        if (az < minZ) minZ = az;
        if (az > maxZ) maxZ = az;
        perim += e.edgeLen;

        // Newell polygon normal accumulation
        nx += (ay - by) * (az + bz);
        ny += (az - bz) * (ax + bx);
        nz += (ax - bx) * (ay + by);
      }

      const maxSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
      const areaMag = 0.5 * Math.hypot(nx, ny, nz);
      // Exclude oversized open garment hems AND already-snapped zero-width collinear T-junction slits
      const isCollinearZeroWidthSlit =
        areaMag < 2.5e-8 * entry.rigHeight * entry.rigHeight ||
        areaMag / Math.max(1e-12, perim * perim) < 1.5e-4;
      if (
        maxSpan > maxAllowedSpan ||
        perim > maxAllowedPerim ||
        areaMag < minAreaMag ||
        isCollinearZeroWidthSlit
      ) {
        continue;
      }

      validLoops.push({
        edges: cycle.map((e) => ({
          uStart: e.uStart,
          uEnd: e.uEnd,
          rawStart: e.rawStart,
          rawEnd: e.rawEnd,
          rawOpp: e.rawOpp,
          materialIndex: e.materialIndex,
          edgeLen: e.edgeLen,
        })),
        perimeter: perim,
      });
    }

    return validLoops;
  }

  private fillOpenHolesInternal(): HoleFillResult {
    if (this.meshes.length === 0) {
      return { filledHoles: 0, addedTriangles: 0, addedVertices: 0 };
    }

    let grandFilledHoles = 0;
    let grandAddedTriangles = 0;
    let grandAddedVertices = 0;

    // Multi-pass closure (up to 4 passes) so pinched figure-8 boundary complexes close completely down to 0 holes
    for (let pass = 0; pass < 4; pass++) {
      const passRes = this.fillOpenHolesSinglePass();
      if (passRes.filledHoles === 0) break;
      grandFilledHoles += passRes.filledHoles;
      grandAddedTriangles += passRes.addedTriangles;
      grandAddedVertices += passRes.addedVertices;
    }

    return {
      filledHoles: grandFilledHoles,
      addedTriangles: grandAddedTriangles,
      addedVertices: grandAddedVertices,
    };
  }

  private fillOpenHolesSinglePass(): HoleFillResult {
    if (this.meshes.length === 0) {
      return { filledHoles: 0, addedTriangles: 0, addedVertices: 0 };
    }

    let totalFilledHoles = 0;
    let totalAddedTriangles = 0;
    let totalAddedVertices = 0;

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const loops = this.extractFillableHoleLoops(entry);
      if (loops.length === 0) continue;

      const geo = entry.geometry;
      const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
      const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
      const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
      const uv1Attr = geo.getAttribute('uv1') as THREE.BufferAttribute | undefined;
      const uv2Attr = geo.getAttribute('uv2') as THREE.BufferAttribute | undefined;
      const tanAttr = geo.getAttribute('tangent') as THREE.BufferAttribute | undefined;

      const oldVCount = posAttr.count;
      const siArrOld = entry.skinIndexAttr.array as Uint16Array | Uint8Array;
      const swArrOld = entry.skinWeightAttr.array as Float32Array;
      const numBones = entry.bonesInfo.length;

      interface NewPatchVertex {
        px: number;
        py: number;
        pz: number;
        nx: number;
        ny: number;
        nz: number;
        u: number;
        v: number;
        u1: number;
        v1: number;
        u2: number;
        v2: number;
        tx: number;
        ty: number;
        tz: number;
        tw: number;
        cr: number;
        cg: number;
        cb: number;
        ca: number;
        si: [number, number, number, number];
        sw: [number, number, number, number];
        templateRawIdx: number;
      }

      const newVerts: NewPatchVertex[] = [];
      const newTris: Array<{ a: number; b: number; c: number; materialIndex: number }> = [];

      const siSlotScratch = new Uint16Array(4);
      const swSlotScratch = new Float32Array(4);

      for (let lIdx = 0; lIdx < loops.length; lIdx++) {
        const loop = loops[lIdx];
        const edges = loop.edges;
        const L = edges.length;
        const weightDenom = Math.max(1e-8, loop.perimeter);

        // 1. Compute perimeter-weighted 3D centroid, Newell normal, rim vertex normal & adjacent face normals
        let cx = 0, cy = 0, cz = 0;
        let bnx = 0, bny = 0, bnz = 0;
        let adjFaceNx = 0, adjFaceNy = 0, adjFaceNz = 0;
        let newellX = 0, newellY = 0, newellZ = 0;
        const boneWeightAccum = new Map<number, number>();

        for (let k = 0; k < L; k++) {
          const e = edges[k];
          const ax = posAttr.getX(e.rawStart);
          const ay = posAttr.getY(e.rawStart);
          const az = posAttr.getZ(e.rawStart);
          const bx = posAttr.getX(e.rawEnd);
          const by = posAttr.getY(e.rawEnd);
          const bz = posAttr.getZ(e.rawEnd);
          const ox = posAttr.getX(e.rawOpp);
          const oy = posAttr.getY(e.rawOpp);
          const oz = posAttr.getZ(e.rawOpp);

          const wEdge = e.edgeLen / weightDenom;
          cx += 0.5 * (ax + bx) * wEdge;
          cy += 0.5 * (ay + by) * wEdge;
          cz += 0.5 * (az + bz) * wEdge;

          newellX += (ay - by) * (az + bz);
          newellY += (az - bz) * (ax + bx);
          newellZ += (ax - bx) * (ay + by);

          // Existing triangle had winding `(rawEnd -> rawStart -> rawOpp)` (`u -> v -> opp`),
          // so `(P(rawStart) - P(rawEnd)) x (P(rawOpp) - P(rawEnd))` is its outward geometric face normal!
          const e1x = ax - bx, e1y = ay - by, e1z = az - bz;
          const e2x = ox - bx, e2y = oy - by, e2z = oz - bz;
          const fnAdjX = e1y * e2z - e1z * e2y;
          const fnAdjY = e1z * e2x - e1x * e2z;
          const fnAdjZ = e1x * e2y - e1y * e2x;
          const fnAdjLen = Math.hypot(fnAdjX, fnAdjY, fnAdjZ);
          if (fnAdjLen > 1e-11) {
            adjFaceNx += (fnAdjX / fnAdjLen) * wEdge;
            adjFaceNy += (fnAdjY / fnAdjLen) * wEdge;
            adjFaceNz += (fnAdjZ / fnAdjLen) * wEdge;
          }

          if (normAttr) {
            bnx += 0.5 * (normAttr.getX(e.rawStart) + normAttr.getX(e.rawEnd)) * wEdge;
            bny += 0.5 * (normAttr.getY(e.rawStart) + normAttr.getY(e.rawEnd)) * wEdge;
            bnz += 0.5 * (normAttr.getZ(e.rawStart) + normAttr.getZ(e.rawEnd)) * wEdge;
          }

          for (const rv of [e.rawStart, e.rawEnd]) {
            const o4 = rv * 4;
            for (let s = 0; s < 4; s++) {
              const swVal = swArrOld[o4 + s];
              if (swVal <= 1e-7) continue;
              const bIdx = siArrOld[o4 + s];
              if (bIdx < 0 || bIdx >= numBones) continue;
              boneWeightAccum.set(
                bIdx,
                (boneWeightAccum.get(bIdx) ?? 0) + 0.5 * swVal * wEdge,
              );
            }
          }
        }

        // Resolve true outward reference normal `refNx, refNy, refNz`
        const newellLen = Math.hypot(newellX, newellY, newellZ);
        if (newellLen > 1e-9) {
          newellX /= newellLen;
          newellY /= newellLen;
          newellZ /= newellLen;
        }
        const bnLen = Math.hypot(bnx, bny, bnz);
        const adjLen = Math.hypot(adjFaceNx, adjFaceNy, adjFaceNz);

        let refNx = newellX;
        let refNy = newellY;
        let refNz = newellZ;
        if (bnLen > 1e-6) {
          bnx /= bnLen;
          bny /= bnLen;
          bnz /= bnLen;
          if (newellX * bnx + newellY * bny + newellZ * bnz < 0) {
            newellX = -newellX;
            newellY = -newellY;
            newellZ = -newellZ;
          }
          refNx = 0.72 * bnx + 0.28 * newellX;
          refNy = 0.72 * bny + 0.28 * newellY;
          refNz = 0.72 * bnz + 0.28 * newellZ;
        } else if (adjLen > 1e-6) {
          adjFaceNx /= adjLen;
          adjFaceNy /= adjLen;
          adjFaceNz /= adjLen;
          if (newellX * adjFaceNx + newellY * adjFaceNy + newellZ * adjFaceNz < 0) {
            newellX = -newellX;
            newellY = -newellY;
            newellZ = -newellZ;
          }
          refNx = 0.7 * adjFaceNx + 0.3 * newellX;
          refNy = 0.7 * adjFaceNy + 0.3 * newellY;
          refNz = 0.7 * adjFaceNz + 0.3 * newellZ;
        }
        const refLen = Math.hypot(refNx, refNy, refNz);
        if (refLen > 1e-8) {
          refNx /= refLen;
          refNy /= refLen;
          refNz /= refLen;
        } else {
          refNx = 0;
          refNy = 1;
          refNz = 0;
        }

        // 2. Single UV Island Rule (`uvDist < 0.08`, bounded island diameter `<= 0.135 <= 0.15`):
        //    Group boundary raw vertices into UV islands, select the dominant UV island, and NEVER average across islands!
        const uniqueRawList: number[] = [];
        const rawToLocalIdx = new Map<number, number>();
        const matByRaw = new Map<number, number>();
        for (let k = 0; k < L; k++) {
          const e = edges[k];
          for (const rv of [e.rawStart, e.rawEnd]) {
            if (!rawToLocalIdx.has(rv)) {
              rawToLocalIdx.set(rv, uniqueRawList.length);
              uniqueRawList.push(rv);
              matByRaw.set(rv, e.materialIndex);
            }
          }
        }

        const R = uniqueRawList.length;
        const dominantRawSet = new Set<number>();
        let domMaterialIndex = edges[0].materialIndex;

        if (!uvAttr || R === 0) {
          for (let i = 0; i < R; i++) dominantRawSet.add(uniqueRawList[i]);
        } else {
          const uvParent = new Int32Array(R);
          const uvMembers: number[][] = new Array(R);
          for (let i = 0; i < R; i++) {
            uvParent[i] = i;
            uvMembers[i] = [i];
          }
          const findUvRoot = (x: number): number => {
            let r = x;
            while (uvParent[r] !== r) r = uvParent[r];
            return r;
          };

          const uvPairs: Array<{ a: number; b: number; d: number }> = [];
          for (let i = 0; i < R; i++) {
            const rA = uniqueRawList[i];
            const uA = uvAttr.getX(rA);
            const vA = uvAttr.getY(rA);
            const mA = matByRaw.get(rA) ?? 0;
            for (let j = i + 1; j < R; j++) {
              const rB = uniqueRawList[j];
              if ((matByRaw.get(rB) ?? 0) !== mA) continue;
              const d = Math.hypot(uA - uvAttr.getX(rB), vA - uvAttr.getY(rB));
              if (d < 0.08) {
                uvPairs.push({ a: i, b: j, d });
              }
            }
          }
          uvPairs.sort((p, q) => p.d - q.d);

          const MAX_ISLAND_UV_DIAMETER = 0.135;
          for (let p = 0; p < uvPairs.length; p++) {
            const cA = findUvRoot(uvPairs[p].a);
            const cB = findUvRoot(uvPairs[p].b);
            if (cA === cB) continue;

            // Prevent single-linkage chaining from exceeding 0.135 UV span (guarantees all triangle UV edges <= 0.135 <= 0.15!)
            let exceedsDiam = false;
            for (let ia = 0; ia < uvMembers[cA].length && !exceedsDiam; ia++) {
              const r1 = uniqueRawList[uvMembers[cA][ia]];
              const u1 = uvAttr.getX(r1);
              const v1 = uvAttr.getY(r1);
              for (let ib = 0; ib < uvMembers[cB].length; ib++) {
                const r2 = uniqueRawList[uvMembers[cB][ib]];
                if (
                  Math.hypot(u1 - uvAttr.getX(r2), v1 - uvAttr.getY(r2)) >
                  MAX_ISLAND_UV_DIAMETER
                ) {
                  exceedsDiam = true;
                  break;
                }
              }
            }
            if (exceedsDiam) continue;

            uvParent[cB] = cA;
            for (let ib = 0; ib < uvMembers[cB].length; ib++) {
              uvMembers[cA].push(uvMembers[cB][ib]);
            }
            uvMembers[cB] = [];
          }

          // Score each UV island by covered 3D boundary edge length (favoring contiguous dominant edges)
          let bestClusterRoot = 0;
          let bestScore = -1;
          for (let i = 0; i < R; i++) {
            if (uvMembers[i].length === 0) continue;
            const memberRawSet = new Set(uvMembers[i].map((idx) => uniqueRawList[idx]));
            let score = memberRawSet.size * 1e-6;
            for (let k = 0; k < L; k++) {
              const e = edges[k];
              const hasS = memberRawSet.has(e.rawStart);
              const hasE = memberRawSet.has(e.rawEnd);
              if (hasS && hasE) score += e.edgeLen * 1.25;
              else if (hasS || hasE) score += e.edgeLen * 0.5;
            }
            if (score > bestScore) {
              bestScore = score;
              bestClusterRoot = i;
            }
          }

          for (const localIdx of uvMembers[bestClusterRoot]) {
            dominantRawSet.add(uniqueRawList[localIdx]);
          }
          const firstDomRaw = uvMembers[bestClusterRoot][0];
          if (firstDomRaw !== undefined) {
            domMaterialIndex = matByRaw.get(uniqueRawList[firstDomRaw]) ?? domMaterialIndex;
          }
        }

        const dominantRawArr = Array.from(dominantRawSet);

        // Helper to read vertex position & normal for both original (`< oldVCount`) and newly appended (`>= oldVCount`) vertices
        const getVertPos = (vIdx: number, out: [number, number, number]): void => {
          if (vIdx < oldVCount) {
            out[0] = posAttr.getX(vIdx);
            out[1] = posAttr.getY(vIdx);
            out[2] = posAttr.getZ(vIdx);
          } else {
            const pv = newVerts[vIdx - oldVCount];
            out[0] = pv.px;
            out[1] = pv.py;
            out[2] = pv.pz;
          }
        };
        const getVertNorm = (vIdx: number, out: [number, number, number]): void => {
          if (vIdx < oldVCount) {
            if (normAttr) {
              out[0] = normAttr.getX(vIdx);
              out[1] = normAttr.getY(vIdx);
              out[2] = normAttr.getZ(vIdx);
            } else {
              out[0] = refNx;
              out[1] = refNy;
              out[2] = refNz;
            }
          } else {
            const pv = newVerts[vIdx - oldVCount];
            out[0] = pv.nx;
            out[1] = pv.ny;
            out[2] = pv.nz;
          }
        };

        // 3. Resolve clean corner vertices `cornerVerts[0 .. L-1]` strictly inside `dominantRawSet`:
        //    - Reuse existing raw corner (`rOut` or coincident `rIn`) if it already belongs to `dominantRawSet`.
        //    - Otherwise synthesize a clean seam vertex at the exact 3D position & locked skin weights of `rOut`,
        //      with smoothed boundary normal and UV copied from the 3D-nearest vertex in `dominantRawSet`!
        const rawCornerNormals: Array<[number, number, number]> = new Array(L);
        for (let k = 0; k < L; k++) {
          const rv = edges[k].rawStart;
          if (normAttr) {
            let nx = normAttr.getX(rv);
            let ny = normAttr.getY(rv);
            let nz = normAttr.getZ(rv);
            const len = Math.hypot(nx, ny, nz);
            if (len > 1e-8) {
              nx /= len;
              ny /= len;
              nz /= len;
            } else {
              nx = refNx;
              ny = refNy;
              nz = refNz;
            }
            rawCornerNormals[k] = [nx, ny, nz];
          } else {
            rawCornerNormals[k] = [refNx, refNy, refNz];
          }
        }

        const polyVerts: number[] = [];
        const seamDupCache = new Map<string, number>();

        for (let k = 0; k < L; k++) {
          const prevE = edges[(k - 1 + L) % L];
          const curE = edges[k];
          const rOut = curE.rawStart;
          const rIn = prevE.rawEnd;

          let chosenIdx = -1;
          if (dominantRawSet.has(rOut)) {
            chosenIdx = rOut;
          } else if (dominantRawSet.has(rIn)) {
            const dx = posAttr.getX(rOut) - posAttr.getX(rIn);
            const dy = posAttr.getY(rOut) - posAttr.getY(rIn);
            const dz = posAttr.getZ(rOut) - posAttr.getZ(rIn);
            if (dx * dx + dy * dy + dz * dz <= 1e-8) {
              chosenIdx = rIn;
            }
          }

          if (chosenIdx < 0) {
            const px = posAttr.getX(rOut);
            const py = posAttr.getY(rOut);
            const pz = posAttr.getZ(rOut);

            // Find 3D-nearest boundary vertex in the dominant UV island
            let nearestDom = dominantRawArr[0] ?? rOut;
            let bestDSq = Infinity;
            for (let d = 0; d < dominantRawArr.length; d++) {
              const cand = dominantRawArr[d];
              const dSq =
                (px - posAttr.getX(cand)) ** 2 +
                (py - posAttr.getY(cand)) ** 2 +
                (pz - posAttr.getZ(cand)) ** 2;
              if (dSq < bestDSq) {
                bestDSq = dSq;
                nearestDom = cand;
              }
            }

            const cacheKey = `${rOut}_${nearestDom}`;
            const cached = seamDupCache.get(cacheKey);
            if (cached !== undefined) {
              chosenIdx = cached;
            } else {
              // Smoothed boundary normal blending corner `k` with neighbors `k-1` and `k+1` + outward reference
              const nPrev = rawCornerNormals[(k - 1 + L) % L];
              const nCur = rawCornerNormals[k];
              const nNext = rawCornerNormals[(k + 1) % L];
              let snx = 0.55 * nCur[0] + 0.175 * nPrev[0] + 0.175 * nNext[0] + 0.1 * refNx;
              let sny = 0.55 * nCur[1] + 0.175 * nPrev[1] + 0.175 * nNext[1] + 0.1 * refNy;
              let snz = 0.55 * nCur[2] + 0.175 * nPrev[2] + 0.175 * nNext[2] + 0.1 * refNz;
              const sLen = Math.hypot(snx, sny, snz);
              if (sLen > 1e-8) {
                snx /= sLen;
                sny /= sLen;
                snz /= sLen;
              } else {
                snx = refNx;
                sny = refNy;
                snz = refNz;
              }

              const o4 = rOut * 4;
              const cAttr = entry.originalColorAttr;
              const dupIdx = oldVCount + newVerts.length;
              newVerts.push({
                px,
                py,
                pz,
                nx: snx,
                ny: sny,
                nz: snz,
                u: uvAttr ? uvAttr.getX(nearestDom) : 0,
                v: uvAttr ? uvAttr.getY(nearestDom) : 0,
                u1: uv1Attr ? uv1Attr.getX(nearestDom) : 0,
                v1: uv1Attr ? uv1Attr.getY(nearestDom) : 0,
                u2: uv2Attr ? uv2Attr.getX(nearestDom) : 0,
                v2: uv2Attr ? uv2Attr.getY(nearestDom) : 0,
                tx: tanAttr ? tanAttr.getX(nearestDom) : 1,
                ty: tanAttr ? tanAttr.getY(nearestDom) : 0,
                tz: tanAttr ? tanAttr.getZ(nearestDom) : 0,
                tw: tanAttr ? tanAttr.getW(nearestDom) || 1 : 1,
                cr: cAttr ? cAttr.getX(nearestDom) : 1,
                cg: cAttr ? cAttr.getY(nearestDom) : 1,
                cb: cAttr ? cAttr.getZ(nearestDom) : 1,
                ca: cAttr && cAttr.itemSize >= 4 ? cAttr.getW(nearestDom) : 1,
                si: [
                  siArrOld[o4],
                  siArrOld[o4 + 1],
                  siArrOld[o4 + 2],
                  siArrOld[o4 + 3],
                ],
                sw: [
                  swArrOld[o4],
                  swArrOld[o4 + 1],
                  swArrOld[o4 + 2],
                  swArrOld[o4 + 3],
                ],
                templateRawIdx: nearestDom,
              });
              seamDupCache.set(cacheKey, dupIdx);
              chosenIdx = dupIdx;
            }
          }

          // Deduplicate consecutive identical indices
          if (polyVerts.length === 0 || polyVerts[polyVerts.length - 1] !== chosenIdx) {
            polyVerts.push(chosenIdx);
          }
        }
        if (polyVerts.length >= 2 && polyVerts[0] === polyVerts[polyVerts.length - 1]) {
          polyVerts.pop();
        }

        const P = polyVerts.length;
        if (P < 3) continue;

        const polyPos: Array<[number, number, number]> = new Array(P);
        const polyNorm: Array<[number, number, number]> = new Array(P);
        for (let i = 0; i < P; i++) {
          const p: [number, number, number] = [0, 0, 0];
          const n: [number, number, number] = [0, 0, 0];
          getVertPos(polyVerts[i], p);
          getVertNorm(polyVerts[i], n);
          polyPos[i] = p;
          polyNorm[i] = n;
        }

        // 4. 3D Minimum-Area Outward-Constrained Dynamic Programming Triangulation (`O(P^3)`):
        //    Boundary edges already wind `v -> u` (opposite existing mesh triangle's `u -> v`).
        let candidateLoopTris: Array<[number, number, number]> = [];
        let worstDpCos = 1;

        if (P === 3) {
          candidateLoopTris.push([polyVerts[0], polyVerts[1], polyVerts[2]]);
        } else {
          const dp = new Float64Array(P * P);
          const choice = new Int32Array(P * P).fill(-1);
          const areaScale = Math.max(1e-6, (loop.perimeter / P) ** 2);

          const evalSubTriCost = (i: number, mid: number, j: number): { cost: number; cosPhi: number } => {
            if (
              polyVerts[i] === polyVerts[mid] ||
              polyVerts[mid] === polyVerts[j] ||
              polyVerts[i] === polyVerts[j]
            ) {
              return { cost: 1e24, cosPhi: -1 };
            }
            const pA = polyPos[i];
            const pB = polyPos[mid];
            const pC = polyPos[j];
            const ux = pB[0] - pA[0], uy = pB[1] - pA[1], uz = pB[2] - pA[2];
            const vx = pC[0] - pA[0], vy = pC[1] - pA[1], vz = pC[2] - pA[2];
            const wx = pC[0] - pB[0], wy = pC[1] - pB[1], wz = pC[2] - pB[2];

            const fx = uy * vz - uz * vy;
            const fy = uz * vx - ux * vz;
            const fz = ux * vy - uy * vx;
            const area2 = Math.hypot(fx, fy, fz);
            const area = 0.5 * area2;

            let lnx = polyNorm[i][0] + polyNorm[mid][0] + polyNorm[j][0];
            let lny = polyNorm[i][1] + polyNorm[mid][1] + polyNorm[j][1];
            let lnz = polyNorm[i][2] + polyNorm[mid][2] + polyNorm[j][2];
            const lnLen = Math.hypot(lnx, lny, lnz);
            if (lnLen > 1e-8) {
              lnx /= lnLen;
              lny /= lnLen;
              lnz /= lnLen;
            } else {
              lnx = refNx;
              lny = refNy;
              lnz = refNz;
            }

            const cosPhi =
              area2 > 1e-12 ? (fx * lnx + fy * lny + fz * lnz) / area2 : -1;
            const perimSq =
              ux * ux + uy * uy + uz * uz +
              vx * vx + vy * vy + vz * vz +
              wx * wx + wy * wy + wz * wz;

            let foldPenalty = 0;
            if (cosPhi < 0.15) {
              foldPenalty = (0.15 - cosPhi) * areaScale * 40;
            }
            return {
              cost: area + 0.015 * perimSq + foldPenalty,
              cosPhi,
            };
          };

          for (let span = 2; span < P; span++) {
            for (let i = 0; i + span < P; i++) {
              const j = i + span;
              let bestCost = Infinity;
              let bestMid = i + 1;
              for (let mid = i + 1; mid < j; mid++) {
                const { cost: triC } = evalSubTriCost(i, mid, j);
                const totalC = dp[i * P + mid] + dp[mid * P + j] + triC;
                if (totalC < bestCost) {
                  bestCost = totalC;
                  bestMid = mid;
                }
              }
              dp[i * P + j] = bestCost;
              choice[i * P + j] = bestMid;
            }
          }

          const stack: Array<[number, number]> = [[0, P - 1]];
          while (stack.length > 0) {
            const [i, j] = stack.pop()!;
            if (j - i < 2) continue;
            const mid = choice[i * P + j];
            if (mid <= i || mid >= j) continue;
            const { cosPhi } = evalSubTriCost(i, mid, j);
            if (cosPhi < worstDpCos) worstDpCos = cosPhi;
            candidateLoopTris.push([polyVerts[i], polyVerts[mid], polyVerts[j]]);
            stack.push([mid, j], [i, mid]);
          }
        }

        // Optional Dominant-Island Centroid Fan fallback ONLY when `P >= 8` and boundary-only DP had a folded chord
        // while a 3D centroid fan is cleanly star-shaped (`minFanCos > 0.05`). Centroid UVs average STRICTLY from `dominantRawArr`!
        if (P >= 8 && worstDpCos < -0.05 && dominantRawArr.length > 0) {
          let minFanCos = 1;
          for (let i = 0; i < P; i++) {
            const pA = polyPos[i];
            const pB = polyPos[(i + 1) % P];
            const ux = pB[0] - pA[0], uy = pB[1] - pA[1], uz = pB[2] - pA[2];
            const vx = cx - pA[0], vy = cy - pA[1], vz = cz - pA[2];
            const fx = uy * vz - uz * vy;
            const fy = uz * vx - ux * vz;
            const fz = ux * vy - uy * vx;
            const fLen = Math.hypot(fx, fy, fz);
            const cPhi =
              fLen > 1e-12 ? (fx * refNx + fy * refNy + fz * refNz) / fLen : -1;
            if (cPhi < minFanCos) minFanCos = cPhi;
          }

          if (minFanCos > 0.05) {
            let domU = 0, domV = 0;
            let domU1 = 0, domV1 = 0;
            let domU2 = 0, domV2 = 0;
            let domTx = 0, domTy = 0, domTz = 0, domTw = 1;
            let domCr = 0, domCg = 0, domCb = 0, domCa = 0;
            const invDom = 1 / dominantRawArr.length;
            const cAttr = entry.originalColorAttr;

            for (let d = 0; d < dominantRawArr.length; d++) {
              const rv = dominantRawArr[d];
              if (uvAttr) {
                domU += uvAttr.getX(rv) * invDom;
                domV += uvAttr.getY(rv) * invDom;
              }
              if (uv1Attr) {
                domU1 += uv1Attr.getX(rv) * invDom;
                domV1 += uv1Attr.getY(rv) * invDom;
              }
              if (uv2Attr) {
                domU2 += uv2Attr.getX(rv) * invDom;
                domV2 += uv2Attr.getY(rv) * invDom;
              }
              if (tanAttr) {
                domTx += tanAttr.getX(rv) * invDom;
                domTy += tanAttr.getY(rv) * invDom;
                domTz += tanAttr.getZ(rv) * invDom;
                domTw = tanAttr.getW(rv) || 1;
              }
              if (cAttr) {
                domCr += cAttr.getX(rv) * invDom;
                domCg += cAttr.getY(rv) * invDom;
                domCb += cAttr.getZ(rv) * invDom;
                if (cAttr.itemSize >= 4) domCa += cAttr.getW(rv) * invDom;
              }
            }
            if (!cAttr) {
              domCr = 1; domCg = 1; domCb = 1; domCa = 1;
            }
            const tLen = Math.hypot(domTx, domTy, domTz);
            if (tLen > 1e-8) {
              domTx /= tLen; domTy /= tLen; domTz /= tLen;
            } else {
              domTx = 1; domTy = 0; domTz = 0;
            }

            const weightPairs: Array<{ boneIdx: number; weight: number }> = [];
            boneWeightAccum.forEach((weight, boneIdx) => {
              weightPairs.push({ boneIdx, weight });
            });
            const fallbackBone = siArrOld[dominantRawArr[0] * 4] ?? 0;
            writeNormalizedTop4Slot(weightPairs, siSlotScratch, swSlotScratch, 0, fallbackBone);

            const centerVertIdx = oldVCount + newVerts.length;
            newVerts.push({
              px: cx,
              py: cy,
              pz: cz,
              nx: refNx,
              ny: refNy,
              nz: refNz,
              u: domU,
              v: domV,
              u1: domU1,
              v1: domV1,
              u2: domU2,
              v2: domV2,
              tx: domTx,
              ty: domTy,
              tz: domTz,
              tw: domTw,
              cr: domCr,
              cg: domCg,
              cb: domCb,
              ca: domCa,
              si: [
                siSlotScratch[0],
                siSlotScratch[1],
                siSlotScratch[2],
                siSlotScratch[3],
              ],
              sw: [
                swSlotScratch[0],
                swSlotScratch[1],
                swSlotScratch[2],
                swSlotScratch[3],
              ],
              templateRawIdx: dominantRawArr[0],
            });

            candidateLoopTris = [];
            for (let i = 0; i < P; i++) {
              candidateLoopTris.push([
                polyVerts[i],
                polyVerts[(i + 1) % P],
                centerVertIdx,
              ]);
            }
          }
        }

        // 5. Mandatory Outward Winding Verification (`dot(faceNormal, avgBoundaryNormal) < 0 -> flip`, `invertedCount === 0`!)
        let emittedForLoop = 0;
        const pA: [number, number, number] = [0, 0, 0];
        const pB: [number, number, number] = [0, 0, 0];
        const pC: [number, number, number] = [0, 0, 0];
        const nA: [number, number, number] = [0, 0, 0];
        const nB: [number, number, number] = [0, 0, 0];
        const nC: [number, number, number] = [0, 0, 0];

        for (let t = 0; t < candidateLoopTris.length; t++) {
          let [ia, ib, ic] = candidateLoopTris[t];
          if (ia === ib || ib === ic || ia === ic) continue;

          getVertPos(ia, pA);
          getVertPos(ib, pB);
          getVertPos(ic, pC);

          const ux = pB[0] - pA[0], uy = pB[1] - pA[1], uz = pB[2] - pA[2];
          const vx = pC[0] - pA[0], vy = pC[1] - pA[1], vz = pC[2] - pA[2];
          const fx = uy * vz - uz * vy;
          const fy = uz * vx - ux * vz;
          const fz = ux * vy - uy * vx;
          const area2 = Math.hypot(fx, fy, fz);
          if (area2 <= 1e-11) continue;

          getVertNorm(ia, nA);
          getVertNorm(ib, nB);
          getVertNorm(ic, nC);

          let snx = nA[0] + nB[0] + nC[0];
          let sny = nA[1] + nB[1] + nC[1];
          let snz = nA[2] + nB[2] + nC[2];
          if (snx * snx + sny * sny + snz * snz <= 1e-12) {
            snx = refNx;
            sny = refNy;
            snz = refNz;
          }

          if (fx * snx + fy * sny + fz * snz < 0) {
            const tmp = ib;
            ib = ic;
            ic = tmp;
          }

          newTris.push({
            a: ia,
            b: ib,
            c: ic,
            materialIndex: domMaterialIndex,
          });
          emittedForLoop += 1;
        }

        if (emittedForLoop > 0) {
          totalFilledHoles += 1;
        }
      }

      if (newTris.length === 0) continue;

      const addedV = newVerts.length;
      const newVCount = oldVCount + addedV;
      totalAddedVertices += addedV;
      totalAddedTriangles += newTris.length;

      // Resize all vertex attributes on `geo` when new centroid vertices were synthesized
      if (addedV > 0) {
        const cloneTypedArrayWithCapacity = (
          src: THREE.TypedArray,
          newLen: number,
        ): THREE.TypedArray => {
          const Ctor = src.constructor as new (len: number) => THREE.TypedArray;
          const out = new Ctor(newLen);
          out.set(src);
          return out;
        };

        for (const attrName of Object.keys(geo.attributes)) {
          if (attrName === 'color') continue;
          const oldAttr = geo.getAttribute(attrName) as THREE.BufferAttribute;
          if (!oldAttr || !oldAttr.isBufferAttribute) continue;
          const itemSize = oldAttr.itemSize;
          const resizedArr = cloneTypedArrayWithCapacity(
            oldAttr.array as THREE.TypedArray,
            newVCount * itemSize,
          );

          for (let nv = 0; nv < addedV; nv++) {
            const pv = newVerts[nv];
            const dstIdx = oldVCount + nv;
            const o = dstIdx * itemSize;

            if (attrName === 'position') {
              resizedArr[o] = pv.px;
              if (itemSize > 1) resizedArr[o + 1] = pv.py;
              if (itemSize > 2) resizedArr[o + 2] = pv.pz;
            } else if (attrName === 'normal') {
              resizedArr[o] = pv.nx;
              if (itemSize > 1) resizedArr[o + 1] = pv.ny;
              if (itemSize > 2) resizedArr[o + 2] = pv.nz;
            } else if (attrName === 'uv') {
              resizedArr[o] = pv.u;
              if (itemSize > 1) resizedArr[o + 1] = pv.v;
            } else if (attrName === 'uv1') {
              resizedArr[o] = pv.u1;
              if (itemSize > 1) resizedArr[o + 1] = pv.v1;
            } else if (attrName === 'uv2') {
              resizedArr[o] = pv.u2;
              if (itemSize > 1) resizedArr[o + 1] = pv.v2;
            } else if (attrName === 'tangent') {
              resizedArr[o] = pv.tx;
              if (itemSize > 1) resizedArr[o + 1] = pv.ty;
              if (itemSize > 2) resizedArr[o + 2] = pv.tz;
              if (itemSize > 3) resizedArr[o + 3] = pv.tw;
            } else if (attrName === 'skinIndex') {
              resizedArr[o] = pv.si[0];
              resizedArr[o + 1] = pv.si[1];
              resizedArr[o + 2] = pv.si[2];
              resizedArr[o + 3] = pv.si[3];
            } else if (attrName === 'skinWeight') {
              resizedArr[o] = pv.sw[0];
              resizedArr[o + 1] = pv.sw[1];
              resizedArr[o + 2] = pv.sw[2];
              resizedArr[o + 3] = pv.sw[3];
            } else {
              // Copy any custom vertex attribute from adjacent boundary vertex `templateRawIdx`
              const srcOff = pv.templateRawIdx * itemSize;
              for (let c = 0; c < itemSize; c++) {
                resizedArr[o + c] = oldAttr.array[srcOff + c];
              }
            }
          }

          const nextAttr = new THREE.BufferAttribute(
            resizedArr,
            itemSize,
            oldAttr.normalized,
          );
          geo.setAttribute(attrName, nextAttr);
        }

        // Pad any morph target attributes with 0 delta on the newly created patch vertices
        for (const [mKey, mList] of Object.entries(geo.morphAttributes)) {
          geo.morphAttributes[mKey] = mList.map((mAttr) => {
            const ba = mAttr as THREE.BufferAttribute;
            const resized = cloneTypedArrayWithCapacity(
              ba.array as THREE.TypedArray,
              newVCount * ba.itemSize,
            );
            return new THREE.BufferAttribute(resized, ba.itemSize, ba.normalized);
          });
        }

        entry.skinIndexAttr = geo.getAttribute('skinIndex') as THREE.BufferAttribute;
        entry.skinWeightAttr = geo.getAttribute('skinWeight') as THREE.BufferAttribute;

        if (entry.originalColorAttr) {
          const cOld = entry.originalColorAttr;
          const cSize = cOld.itemSize;
          const cArr = cloneTypedArrayWithCapacity(
            cOld.array as THREE.TypedArray,
            newVCount * cSize,
          );
          for (let nv = 0; nv < addedV; nv++) {
            const pv = newVerts[nv];
            const o = (oldVCount + nv) * cSize;
            cArr[o] = pv.cr;
            if (cSize > 1) cArr[o + 1] = pv.cg;
            if (cSize > 2) cArr[o + 2] = pv.cb;
            if (cSize > 3) cArr[o + 3] = pv.ca;
          }
          entry.originalColorAttr = new THREE.BufferAttribute(
            cArr,
            cSize,
            cOld.normalized,
          );
        }

        entry.xrayColorAttr = new THREE.BufferAttribute(
          new Float32Array(newVCount * 3),
          3,
        );
        if (this.xrayEnabled && !this.xraySuspendedForExport) {
          geo.setAttribute('color', entry.xrayColorAttr);
        } else if (entry.originalColorAttr) {
          geo.setAttribute('color', entry.originalColorAttr.clone());
        }

        // Update bind-pose `restModelPositions` for appended vertices using exact `bindBonePalette`
        const nextRestPos = new Float32Array(newVCount * 3);
        nextRestPos.set(entry.restModelPositions);
        const pal = entry.bindBonePalette;

        for (let nv = 0; nv < addedV; nv++) {
          const pv = newVerts[nv];
          const dstV = oldVCount + nv;
          let rx = 0;
          let ry = 0;
          let rz = 0;
          for (let k = 0; k < 4; k++) {
            const w = pv.sw[k];
            if (w <= 1e-7) continue;
            const mOff = pv.si[k] * 16;
            rx += w * (pal[mOff] * pv.px + pal[mOff + 4] * pv.py + pal[mOff + 8] * pv.pz + pal[mOff + 12]);
            ry += w * (pal[mOff + 1] * pv.px + pal[mOff + 5] * pv.py + pal[mOff + 9] * pv.pz + pal[mOff + 13]);
            rz += w * (pal[mOff + 2] * pv.px + pal[mOff + 6] * pv.py + pal[mOff + 10] * pv.pz + pal[mOff + 14]);
          }
          nextRestPos[dstV * 3] = rx;
          nextRestPos[dstV * 3 + 1] = ry;
          nextRestPos[dstV * 3 + 2] = rz;
        }
        entry.restModelPositions = nextRestPos;
        entry.liveModelPositions = new Float32Array(newVCount * 3);
      }

      // Append new patch triangles to geometry index buffer (supporting multi-material groups)
      if (geo.groups.length > 1) {
        newTris.sort((a, b) => a.materialIndex - b.materialIndex);
      }

      const oldIdxAttr = geo.getIndex();
      const oldIdxCount = oldIdxAttr ? oldIdxAttr.count : oldVCount;
      const newIdxCount = oldIdxCount + newTris.length * 3;
      const needsU32 =
        newVCount > 65535 || Boolean(oldIdxAttr && oldIdxAttr.array instanceof Uint32Array);
      const nextIdxArr = needsU32
        ? new Uint32Array(newIdxCount)
        : new Uint16Array(newIdxCount);

      if (oldIdxAttr) {
        for (let i = 0; i < oldIdxCount; i++) {
          nextIdxArr[i] = oldIdxAttr.getX(i);
        }
      } else {
        for (let i = 0; i < oldIdxCount; i++) {
          nextIdxArr[i] = i;
        }
      }

      let writePtr = oldIdxCount;
      for (let t = 0; t < newTris.length; t++) {
        const tri = newTris[t];
        nextIdxArr[writePtr++] = tri.a;
        nextIdxArr[writePtr++] = tri.b;
        nextIdxArr[writePtr++] = tri.c;
      }

      geo.setIndex(new THREE.BufferAttribute(nextIdxArr, 1));

      if (geo.groups.length === 1) {
        geo.groups[0].count = newIdxCount - geo.groups[0].start;
      } else if (geo.groups.length > 1) {
        let runStart = 0;
        while (runStart < newTris.length) {
          const mat = newTris[runStart].materialIndex;
          let runEnd = runStart + 1;
          while (runEnd < newTris.length && newTris[runEnd].materialIndex === mat) {
            runEnd += 1;
          }
          geo.addGroup(
            oldIdxCount + runStart * 3,
            (runEnd - runStart) * 3,
            mat,
          );
          runStart = runEnd;
        }
      }

      entry.weldedGraph = null;
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
    }

    return {
      filledHoles: totalFilledHoles,
      addedTriangles: totalAddedTriangles,
      addedVertices: totalAddedVertices,
    };
  }

  /**
   * **B) Açık Delikleri Yama (`3B Hole Fill`):**
   * Finds single-triangle open 3D boundary edges, traces closed boundary hole loops (`<= 64` edges,
   * skipping oversized garment hems), stitches new outward-wound triangles, and interpolates
   * UVs, normals, and top-4 normalized `skinIndex`/`skinWeight` from the surrounding rim.
   */
  public fillOpenHoles(): HoleFillResult {
    if (this.meshes.length === 0) {
      return { filledHoles: 0, addedTriangles: 0, addedVertices: 0 };
    }

    this.pushUndoSnapshot(true);
    const res = this.fillOpenHolesInternal();

    if (res.filledHoles > 0) {
      // Ensure any split vertices along newly closed hole rims also share locked weights
      this.syncSeamWeightsInternal();
      this.isModified = true;
      if (this.xrayEnabled && !this.xraySuspendedForExport) {
        this.refreshXRayHeatmap();
      }
    } else {
      this.undoStack.pop();
    }

    return res;
  }

  /**
   * **A + B Combined) Dikiş Kilitle & Delik Yama (`Seam Weight Sync + 3B Hole Fill`):**
   * Runs `Seam Weight Sync` (`epsilon <= 1e-4`) and `3B Hole Fill` (`<= 64` edges) together
   * as a single atomic Undoable & `.glb`-exportable operation.
   */
  public lockSeamsAndFillHoles(): SeamAndHoleRepairResult {
    if (this.meshes.length === 0) {
      return {
        lockedSeamVertices: 0,
        lockedSeamClusters: 0,
        filledHoles: 0,
        addedTriangles: 0,
        addedVertices: 0,
      };
    }

    this.pushUndoSnapshot(true);
    let lockedSeamVertices = 0;
    let lockedSeamClusters = 0;
    let filledHoles = 0;
    let addedTriangles = 0;
    let addedVertices = 0;

    for (let pass = 0; pass < 3; pass++) {
      const sRes = this.syncSeamWeightsInternal();
      const hRes = this.fillOpenHolesInternal();
      lockedSeamVertices += sRes.lockedSeamVertices;
      lockedSeamClusters += sRes.lockedSeamClusters;
      filledHoles += hRes.filledHoles;
      addedTriangles += hRes.addedTriangles;
      addedVertices += hRes.addedVertices;
      if (sRes.lockedSeamVertices === 0 && hRes.filledHoles === 0) break;
    }
    const finalSeamRes = this.syncSeamWeightsInternal();
    lockedSeamVertices += finalSeamRes.lockedSeamVertices;
    lockedSeamClusters += finalSeamRes.lockedSeamClusters;

    if (lockedSeamVertices > 0 || filledHoles > 0) {
      this.isModified = true;
      if (this.xrayEnabled && !this.xraySuspendedForExport) {
        this.refreshXRayHeatmap();
      }
    } else {
      this.undoStack.pop();
    }

    return {
      lockedSeamVertices,
      lockedSeamClusters,
      filledHoles,
      addedTriangles,
      addedVertices,
    };
  }

  /**
   * **C) Dikiş İzlerini Cilala (`Seam Normal Polish & Taubin Relax`):**
   * 1. Builds a unified 3D position-welded surface graph (`epsilon <= 1e-4`) across all `SkinnedMesh` parts.
   * 2. Runs 2 iterations of shrink-free Taubin surface relaxation (`lambda = 0.35`, `mu = -0.37`) strictly on
   *    locked seam / patched hole vertices and their 1–2 topological neighbor rings (leaving UVs, open outer hems,
   *    sharp `>= 65°` creases, and distant regions untouched).
   * 3. Welds area-weighted triangle normals across split seam vertices where adjacent surfaces meet at `< 65°`,
   *    while preserving intentional `>= 65°` sharp design edges (glasses, shoe soles, armor bevels).
   * 4. Fully integrated with `Undo`, `Restore Original`, and `.glb` export (`Char + Anim` & `Char Only`).
   */
  public polishSeamsAndSurface(): SeamPolishResult {
    if (this.meshes.length === 0) {
      return {
        weldedNormalVertices: 0,
        relaxedVertices: 0,
        preservedSharpEdges: 0,
      };
    }

    this.pushUndoSnapshot(true);

    const COS_CREASE_65 = Math.cos((65 * Math.PI) / 180);
    const TAUBIN_LAMBDA = 0.35;
    const TAUBIN_MU = -0.37;
    const TAUBIN_ITERATIONS = 2;

    // Ensure every managed SkinnedMesh has a standalone mutable Float32Array 'normal' attribute
    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const geo = entry.geometry;
      const vCount = entry.skinWeightAttr.count;
      let normAttr = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
      const isInterleaved = Boolean(
        normAttr &&
          (normAttr as unknown as THREE.InterleavedBufferAttribute)
            .isInterleavedBufferAttribute,
      );
      if (!normAttr || normAttr.count !== vCount) {
        geo.computeVertexNormals();
        normAttr = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
      } else if (isInterleaved || !(normAttr.array instanceof Float32Array)) {
        const arr = new Float32Array(vCount * 3);
        for (let v = 0; v < vCount; v++) {
          arr[v * 3] = normAttr.getX(v);
          arr[v * 3 + 1] = normAttr.getY(v);
          arr[v * 3 + 2] = normAttr.getZ(v);
        }
        geo.setAttribute('normal', new THREE.BufferAttribute(arr, 3));
      }
    }

    const exactEps = this.resolveSeamEpsilon();
    const epsSq = exactEps * exactEps;
    const invCell = 1 / (exactEps * 2);

    // 1. Cluster coincident 3D vertices (`epsilon <= 1e-4`) across ALL SkinnedMesh parts
    const repX: number[] = [];
    const repY: number[] = [];
    const repZ: number[] = [];
    const nodeMembers: Array<Array<{ meshIdx: number; vertIdx: number }>> = [];
    const vertToNodeByMesh: Int32Array[] = new Array(this.meshes.length);
    const gridBuckets = new Map<string, number[]>();

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const restPos = entry.restModelPositions;
      const vCount = entry.skinWeightAttr.count;
      const vMap = new Int32Array(vCount);
      vertToNodeByMesh[m] = vMap;

      for (let v = 0; v < vCount; v++) {
        const x = restPos[v * 3];
        const y = restPos[v * 3 + 1];
        const z = restPos[v * 3 + 2];
        const cx = Math.floor(x * invCell);
        const cy = Math.floor(y * invCell);
        const cz = Math.floor(z * invCell);
        const ox = x * invCell - cx < 0.5 ? -1 : 1;
        const oy = y * invCell - cy < 0.5 ? -1 : 1;
        const oz = z * invCell - cz < 0.5 ? -1 : 1;

        let foundNode = -1;
        for (let dx = 0; dx !== ox * 2; dx += ox) {
          for (let dy = 0; dy !== oy * 2; dy += oy) {
            for (let dz = 0; dz !== oz * 2; dz += oz) {
              const b = gridBuckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
              if (!b) continue;
              for (let k = 0; k < b.length; k++) {
                const cand = b[k];
                const ddx = x - repX[cand];
                const ddy = y - repY[cand];
                const ddz = z - repZ[cand];
                if (ddx * ddx + ddy * ddy + ddz * ddz <= epsSq) {
                  foundNode = cand;
                  break;
                }
              }
              if (foundNode >= 0) break;
            }
            if (foundNode >= 0) break;
          }
          if (foundNode >= 0) break;
        }

        if (foundNode >= 0) {
          vMap[v] = foundNode;
          nodeMembers[foundNode].push({ meshIdx: m, vertIdx: v });
        } else {
          const newId = repX.length;
          repX.push(x);
          repY.push(y);
          repZ.push(z);
          nodeMembers.push([{ meshIdx: m, vertIdx: v }]);
          vMap[v] = newId;
          const ck = `${cx},${cy},${cz}`;
          let b = gridBuckets.get(ck);
          if (!b) {
            b = [];
            gridBuckets.set(ck, b);
          }
          b.push(newId);
        }
      }
    }

    const W = repX.length;
    if (W === 0) {
      this.undoStack.pop();
      return {
        weldedNormalVertices: 0,
        relaxedVertices: 0,
        preservedSharpEdges: 0,
      };
    }

    // Build global welded adjacency, open-hem edge flags, initial face normals, and crease detector
    const adjSets: Array<Set<number>> = new Array(W);
    for (let u = 0; u < W; u++) adjSets[u] = new Set<number>();

    const edgeCounts = new Map<string, { uA: number; uB: number; count: number }>();
    const seedMask = new Uint8Array(W);

    for (let u = 0; u < W; u++) {
      if (nodeMembers[u].length >= 2) {
        seedMask[u] = 1;
      } else {
        const single = nodeMembers[u][0];
        if (single && single.vertIdx >= this.meshes[single.meshIdx].originalVertexCount) {
          seedMask[u] = 1;
        }
      }
    }

    // Track initial unit face normals per raw vertex to detect >= 65° sharp creases before Taubin relax
    const initVertNormSumByMesh: Float32Array[] = this.meshes.map(
      (e) => new Float32Array(e.skinWeightAttr.count * 3),
    );

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const vMap = vertToNodeByMesh[m];
      const restPos = entry.restModelPositions;
      const vCount = entry.skinWeightAttr.count;
      const origTriCount = entry.originalTopologyBackup.indexCopy
        ? Math.floor(entry.originalTopologyBackup.indexCopy.count / 3)
        : Math.floor(entry.originalVertexCount / 3);

      const indexAttr = entry.geometry.getIndex();
      const triCount = indexAttr
        ? Math.floor(indexAttr.count / 3)
        : Math.floor(vCount / 3);
      const vNormSum = initVertNormSumByMesh[m];

      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const i0 = indexAttr ? indexAttr.getX(base) : base;
        const i1 = indexAttr ? indexAttr.getX(base + 1) : base + 1;
        const i2 = indexAttr ? indexAttr.getX(base + 2) : base + 2;

        const u0 = vMap[i0];
        const u1 = vMap[i1];
        const u2 = vMap[i2];
        if (u0 === u1 || u1 === u2 || u2 === u0) continue;

        if (t >= origTriCount) {
          seedMask[u0] = 1;
          seedMask[u1] = 1;
          seedMask[u2] = 1;
        }

        adjSets[u0].add(u1);
        adjSets[u0].add(u2);
        adjSets[u1].add(u0);
        adjSets[u1].add(u2);
        adjSets[u2].add(u0);
        adjSets[u2].add(u1);

        const pairs: ReadonlyArray<readonly [number, number]> = [
          [u0, u1],
          [u1, u2],
          [u2, u0],
        ];
        for (let e = 0; e < 3; e++) {
          const [a, b] = pairs[e];
          const ek = a < b ? `${a}_${b}` : `${b}_${a}`;
          const prev = edgeCounts.get(ek);
          if (prev) prev.count += 1;
          else edgeCounts.set(ek, { uA: a, uB: b, count: 1 });
        }

        const p0x = restPos[i0 * 3], p0y = restPos[i0 * 3 + 1], p0z = restPos[i0 * 3 + 2];
        const ux = restPos[i1 * 3] - p0x;
        const uy = restPos[i1 * 3 + 1] - p0y;
        const uz = restPos[i1 * 3 + 2] - p0z;
        const vx = restPos[i2 * 3] - p0x;
        const vy = restPos[i2 * 3 + 1] - p0y;
        const vz = restPos[i2 * 3 + 2] - p0z;

        const fnx = uy * vz - uz * vy;
        const fny = uz * vx - ux * vz;
        const fnz = ux * vy - uy * vx;

        for (const iv of [i0, i1, i2]) {
          vNormSum[iv * 3] += fnx;
          vNormSum[iv * 3 + 1] += fny;
          vNormSum[iv * 3 + 2] += fnz;
        }
      }
    }

    const isOpenHemNode = new Uint8Array(W);
    edgeCounts.forEach((occ) => {
      if (occ.count === 1) {
        isOpenHemNode[occ.uA] = 1;
        isOpenHemNode[occ.uB] = 1;
      }
    });

    // Detect sharp >= 65° split crease nodes so Taubin relax doesn't round off intentional armor/sole bevels
    const isSharpCreaseNode = new Uint8Array(W);
    for (let u = 0; u < W; u++) {
      const members = nodeMembers[u];
      if (members.length < 2) continue;
      for (let i = 0; i < members.length && !isSharpCreaseNode[u]; i++) {
        const mA = members[i];
        const sA = initVertNormSumByMesh[mA.meshIdx];
        const lA = Math.hypot(
          sA[mA.vertIdx * 3],
          sA[mA.vertIdx * 3 + 1],
          sA[mA.vertIdx * 3 + 2],
        );
        if (lA <= 1e-11) continue;
        const nxA = sA[mA.vertIdx * 3] / lA;
        const nyA = sA[mA.vertIdx * 3 + 1] / lA;
        const nzA = sA[mA.vertIdx * 3 + 2] / lA;

        for (let j = i + 1; j < members.length; j++) {
          const mB = members[j];
          const sB = initVertNormSumByMesh[mB.meshIdx];
          const lB = Math.hypot(
            sB[mB.vertIdx * 3],
            sB[mB.vertIdx * 3 + 1],
            sB[mB.vertIdx * 3 + 2],
          );
          if (lB <= 1e-11) continue;
          const dot =
            nxA * (sB[mB.vertIdx * 3] / lB) +
            nyA * (sB[mB.vertIdx * 3 + 1] / lB) +
            nzA * (sB[mB.vertIdx * 3 + 2] / lB);
          if (dot <= COS_CREASE_65) {
            isSharpCreaseNode[u] = 1;
            break;
          }
        }
      }
    }

    // Flatten CSR adjacency for fast zero-allocation Taubin passes
    let totalAdj = 0;
    for (let u = 0; u < W; u++) totalAdj += adjSets[u].size;
    const adjOffsets = new Int32Array(W + 1);
    const adjFlat = new Int32Array(totalAdj);
    let adjPtr = 0;
    for (let u = 0; u < W; u++) {
      adjOffsets[u] = adjPtr;
      adjSets[u].forEach((nb) => {
        adjFlat[adjPtr++] = nb;
      });
    }
    adjOffsets[W] = adjPtr;

    // Expand 1–2 neighbor rings around seam/patch seeds
    const ringDist = new Int8Array(W).fill(-1);
    for (let u = 0; u < W; u++) {
      if (seedMask[u]) ringDist[u] = 0;
    }
    for (let ring = 0; ring < 2; ring++) {
      for (let u = 0; u < W; u++) {
        if (ringDist[u] !== ring) continue;
        const eStart = adjOffsets[u];
        const eEnd = adjOffsets[u + 1];
        for (let e = eStart; e < eEnd; e++) {
          const nb = adjFlat[e];
          if (ringDist[nb] === -1) {
            ringDist[nb] = ring + 1;
          }
        }
      }
    }

    const relaxWeight = new Float32Array(W);
    const polishNormalMask = new Uint8Array(W);
    for (let u = 0; u < W; u++) {
      if (ringDist[u] < 0) continue;
      polishNormalMask[u] = 1;
      if (isOpenHemNode[u] || isSharpCreaseNode[u]) {
        relaxWeight[u] = 0;
      } else if (ringDist[u] <= 1) {
        relaxWeight[u] = 1.0;
      } else {
        relaxWeight[u] = 0.55;
      }
    }

    // 2. Local Volume-Preserving Taubin Surface Relaxation (`lambda = 0.35`, `mu = -0.37`, 2 iterations)
    const curPos = new Float32Array(W * 3);
    const tmpPos = new Float32Array(W * 3);
    for (let u = 0; u < W; u++) {
      curPos[u * 3] = repX[u];
      curPos[u * 3 + 1] = repY[u];
      curPos[u * 3 + 2] = repZ[u];
    }

    const runUmbrellaSubPass = (
      src: Float32Array,
      dst: Float32Array,
      stepFactor: number,
    ): void => {
      for (let u = 0; u < W; u++) {
        const o3 = u * 3;
        const w = relaxWeight[u];
        const eStart = adjOffsets[u];
        const eEnd = adjOffsets[u + 1];
        const deg = eEnd - eStart;

        if (w <= 0 || deg < 2) {
          dst[o3] = src[o3];
          dst[o3 + 1] = src[o3 + 1];
          dst[o3 + 2] = src[o3 + 2];
          continue;
        }

        let avgX = 0;
        let avgY = 0;
        let avgZ = 0;
        const invDeg = 1 / deg;
        for (let e = eStart; e < eEnd; e++) {
          const nb3 = adjFlat[e] * 3;
          avgX += src[nb3] * invDeg;
          avgY += src[nb3 + 1] * invDeg;
          avgZ += src[nb3 + 2] * invDeg;
        }

        const eff = stepFactor * w;
        dst[o3] = src[o3] + eff * (avgX - src[o3]);
        dst[o3 + 1] = src[o3 + 1] + eff * (avgY - src[o3 + 1]);
        dst[o3 + 2] = src[o3 + 2] + eff * (avgZ - src[o3 + 2]);
      }
    };

    for (let iter = 0; iter < TAUBIN_ITERATIONS; iter++) {
      runUmbrellaSubPass(curPos, tmpPos, TAUBIN_LAMBDA);
      runUmbrellaSubPass(tmpPos, curPos, TAUBIN_MU);
    }

    let relaxedVertices = 0;
    const dirtyPosMeshes = new Set<number>();
    const dirtyNormMeshes = new Set<number>();
    const scratchMat = new THREE.Matrix4();
    const scratchVec = new THREE.Vector3();

    for (let u = 0; u < W; u++) {
      if (relaxWeight[u] <= 0) continue;
      const mx = curPos[u * 3];
      const my = curPos[u * 3 + 1];
      const mz = curPos[u * 3 + 2];
      const members = nodeMembers[u];
      for (let i = 0; i < members.length; i++) {
        const { meshIdx, vertIdx } = members[i];
        if (
          this.setVertexModelRestPosition(
            this.meshes[meshIdx],
            vertIdx,
            mx,
            my,
            mz,
            scratchMat,
            scratchVec,
          )
        ) {
          relaxedVertices += 1;
          dirtyPosMeshes.add(meshIdx);
        }
      }
    }

    // 3. Angle-Protected (< 65°) Area-Weighted Seam Normal Welding (recomputed on post-Taubin positions!)
    interface IncidentFaceNormal {
      ax: number;
      ay: number;
      az: number;
      ux: number;
      uy: number;
      uz: number;
    }

    const rawVertFacesByMesh: Array<Array<IncidentFaceNormal[]>> = this.meshes.map(
      (e) => {
        const count = e.skinWeightAttr.count;
        const arr: Array<IncidentFaceNormal[]> = new Array(count);
        for (let v = 0; v < count; v++) arr[v] = [];
        return arr;
      },
    );

    for (let m = 0; m < this.meshes.length; m++) {
      const entry = this.meshes[m];
      const vMap = vertToNodeByMesh[m];
      const restPos = entry.restModelPositions;
      const vCount = entry.skinWeightAttr.count;
      const indexAttr = entry.geometry.getIndex();
      const triCount = indexAttr
        ? Math.floor(indexAttr.count / 3)
        : Math.floor(vCount / 3);
      const rawFaces = rawVertFacesByMesh[m];

      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const i0 = indexAttr ? indexAttr.getX(base) : base;
        const i1 = indexAttr ? indexAttr.getX(base + 1) : base + 1;
        const i2 = indexAttr ? indexAttr.getX(base + 2) : base + 2;

        if (!polishNormalMask[vMap[i0]] && !polishNormalMask[vMap[i1]] && !polishNormalMask[vMap[i2]]) {
          continue;
        }

        const p0x = restPos[i0 * 3], p0y = restPos[i0 * 3 + 1], p0z = restPos[i0 * 3 + 2];
        const e1x = restPos[i1 * 3] - p0x;
        const e1y = restPos[i1 * 3 + 1] - p0y;
        const e1z = restPos[i1 * 3 + 2] - p0z;
        const e2x = restPos[i2 * 3] - p0x;
        const e2y = restPos[i2 * 3 + 1] - p0y;
        const e2z = restPos[i2 * 3 + 2] - p0z;

        const ax = e1y * e2z - e1z * e2y;
        const ay = e1z * e2x - e1x * e2z;
        const az = e1x * e2y - e1y * e2x;
        const len = Math.hypot(ax, ay, az);
        if (len <= 1e-12) continue;

        const fn: IncidentFaceNormal = {
          ax,
          ay,
          az,
          ux: ax / len,
          uy: ay / len,
          uz: az / len,
        };
        if (polishNormalMask[vMap[i0]]) rawFaces[i0].push(fn);
        if (polishNormalMask[vMap[i1]]) rawFaces[i1].push(fn);
        if (polishNormalMask[vMap[i2]]) rawFaces[i2].push(fn);
      }
    }

    const writeModelNormalToLocalVertex = (
      entry: ManagedSkinnedMesh,
      vertIdx: number,
      mnx: number,
      mny: number,
      mnz: number,
    ): boolean => {
      const normAttr = entry.geometry.getAttribute('normal') as
        | THREE.BufferAttribute
        | undefined;
      if (!normAttr) return false;

      // Exact covariant normal pullback into mesh-local bind space: `n_local = normalize(M_v^T * n_model)`
      const si = entry.skinIndexAttr.array;
      const sw = entry.skinWeightAttr.array;
      const pal = entry.bindBonePalette;
      const numBones = entry.bonesInfo.length;
      const o4 = vertIdx * 4;

      let m00 = 0, m10 = 0, m20 = 0;
      let m01 = 0, m11 = 0, m21 = 0;
      let m02 = 0, m12 = 0, m22 = 0;
      let wSum = 0;

      for (let k = 0; k < 4; k++) {
        const w = sw[o4 + k];
        if (w <= 1e-7) continue;
        const bIdx = si[o4 + k];
        if (bIdx < 0 || bIdx >= numBones) continue;
        wSum += w;
        const off = bIdx * 16;
        // Column-major Matrix4 elements: col0=(0,1,2), col1=(4,5,6), col2=(8,9,10)
        m00 += w * pal[off];
        m10 += w * pal[off + 1];
        m20 += w * pal[off + 2];
        m01 += w * pal[off + 4];
        m11 += w * pal[off + 5];
        m21 += w * pal[off + 6];
        m02 += w * pal[off + 8];
        m12 += w * pal[off + 9];
        m22 += w * pal[off + 10];
      }

      let lnx = mnx;
      let lny = mny;
      let lnz = mnz;
      if (wSum > 1e-6) {
        // M_v^T * n_model = [col0 . n_model, col1 . n_model, col2 . n_model]
        lnx = m00 * mnx + m10 * mny + m20 * mnz;
        lny = m01 * mnx + m11 * mny + m21 * mnz;
        lnz = m02 * mnx + m12 * mny + m22 * mnz;
      }

      const lLen = Math.hypot(lnx, lny, lnz);
      if (lLen <= 1e-10) return false;
      lnx /= lLen;
      lny /= lLen;
      lnz /= lLen;

      const prevX = normAttr.getX(vertIdx);
      const prevY = normAttr.getY(vertIdx);
      const prevZ = normAttr.getZ(vertIdx);
      const diffSq =
        (lnx - prevX) ** 2 + (lny - prevY) ** 2 + (lnz - prevZ) ** 2;

      normAttr.setXYZ(vertIdx, lnx, lny, lnz);
      return diffSq > 1e-12;
    };

    let weldedNormalVertices = 0;
    let preservedSharpEdges = 0;

    for (let u = 0; u < W; u++) {
      if (!polishNormalMask[u]) continue;
      const members = nodeMembers[u];
      const M = members.length;
      if (M === 0) continue;

      // Compute each raw member's own reference face-area normal
      const refNormals: Array<[number, number, number]> = new Array(M);
      const hasValidFaces = new Uint8Array(M);

      for (let i = 0; i < M; i++) {
        const { meshIdx, vertIdx } = members[i];
        const faces = rawVertFacesByMesh[meshIdx][vertIdx];
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (let f = 0; f < faces.length; f++) {
          sx += faces[f].ax;
          sy += faces[f].ay;
          sz += faces[f].az;
        }
        const sLen = Math.hypot(sx, sy, sz);
        if (sLen > 1e-12) {
          refNormals[i] = [sx / sLen, sy / sLen, sz / sLen];
          hasValidFaces[i] = 1;
        } else {
          refNormals[i] = [0, 1, 0];
        }
      }

      if (M === 1) {
        // Single relaxed neighbor vertex: update crease-protected (< 65°) area-weighted smooth normal
        if (!hasValidFaces[0]) continue;
        const { meshIdx, vertIdx } = members[0];
        const faces = rawVertFacesByMesh[meshIdx][vertIdx];
        const [rx, ry, rz] = refNormals[0];
        let ax = 0, ay = 0, az = 0;
        for (let f = 0; f < faces.length; f++) {
          const fn = faces[f];
          if (fn.ux * rx + fn.uy * ry + fn.uz * rz > COS_CREASE_65) {
            ax += fn.ax;
            ay += fn.ay;
            az += fn.az;
          }
        }
        const aLen = Math.hypot(ax, ay, az);
        if (aLen > 1e-12) {
          if (
            writeModelNormalToLocalVertex(
              this.meshes[meshIdx],
              vertIdx,
              ax / aLen,
              ay / aLen,
              az / aLen,
            )
          ) {
            dirtyNormMeshes.add(meshIdx);
          }
        }
        continue;
      }

      // Split seam cluster (M >= 2): group members whose reference normals are within < 65°,
      // keeping >= 65° sharp design creases separated!
      const grpParent = new Int32Array(M);
      for (let i = 0; i < M; i++) grpParent[i] = i;
      const findGrp = (x: number): number => {
        let r = x;
        while (grpParent[r] !== r) r = grpParent[r];
        return r;
      };

      let nodeHadSharpSplit = false;
      for (let i = 0; i < M; i++) {
        if (!hasValidFaces[i]) continue;
        const [ix, iy, iz] = refNormals[i];
        for (let j = i + 1; j < M; j++) {
          if (!hasValidFaces[j]) continue;
          const [jx, jy, jz] = refNormals[j];
          const dot = ix * jx + iy * jy + iz * jz;
          if (dot > COS_CREASE_65) {
            const rI = findGrp(i);
            const rJ = findGrp(j);
            if (rI !== rJ) grpParent[rJ] = rI;
          } else {
            nodeHadSharpSplit = true;
          }
        }
      }
      if (nodeHadSharpSplit) {
        preservedSharpEdges += 1;
      }

      const groups = new Map<number, number[]>();
      for (let i = 0; i < M; i++) {
        if (!hasValidFaces[i]) continue;
        const r = findGrp(i);
        let list = groups.get(r);
        if (!list) {
          list = [];
          groups.set(r, list);
        }
        list.push(i);
      }

      groups.forEach((memberIndices) => {
        let gx = 0, gy = 0, gz = 0;
        for (let k = 0; k < memberIndices.length; k++) {
          const rn = refNormals[memberIndices[k]];
          gx += rn[0];
          gy += rn[1];
          gz += rn[2];
        }
        const gLen = Math.hypot(gx, gy, gz);
        if (gLen <= 1e-12) return;
        gx /= gLen;
        gy /= gLen;
        gz /= gLen;

        // Accumulate area-weighted face normals across ALL split seam sides in this < 65° group
        let wx = 0, wy = 0, wz = 0;
        const seenFaces = new Set<IncidentFaceNormal>();
        for (let k = 0; k < memberIndices.length; k++) {
          const { meshIdx, vertIdx } = members[memberIndices[k]];
          const faces = rawVertFacesByMesh[meshIdx][vertIdx];
          for (let f = 0; f < faces.length; f++) {
            const fn = faces[f];
            if (seenFaces.has(fn)) continue;
            seenFaces.add(fn);
            if (fn.ux * gx + fn.uy * gy + fn.uz * gz > COS_CREASE_65) {
              wx += fn.ax;
              wy += fn.ay;
              wz += fn.az;
            } else {
              nodeHadSharpSplit = true;
            }
          }
        }

        const wLen = Math.hypot(wx, wy, wz);
        if (wLen <= 1e-12) return;
        const sharedNx = wx / wLen;
        const sharedNy = wy / wLen;
        const sharedNz = wz / wLen;

        for (let k = 0; k < memberIndices.length; k++) {
          const { meshIdx, vertIdx } = members[memberIndices[k]];
          const changed = writeModelNormalToLocalVertex(
            this.meshes[meshIdx],
            vertIdx,
            sharedNx,
            sharedNy,
            sharedNz,
          );
          if (changed || memberIndices.length >= 2) {
            weldedNormalVertices += 1;
            dirtyNormMeshes.add(meshIdx);
          }
        }
      });
    }

    dirtyPosMeshes.forEach((mIdx) => {
      const entry = this.meshes[mIdx];
      const posAttr = entry.geometry.getAttribute('position') as
        | THREE.BufferAttribute
        | undefined;
      if (posAttr) posAttr.needsUpdate = true;
      entry.weldedGraph = null;
      entry.geometry.computeBoundingBox();
      entry.geometry.computeBoundingSphere();
    });

    dirtyNormMeshes.forEach((mIdx) => {
      const normAttr = this.meshes[mIdx].geometry.getAttribute('normal') as
        | THREE.BufferAttribute
        | undefined;
      if (normAttr) normAttr.needsUpdate = true;
    });

    if (weldedNormalVertices > 0 || relaxedVertices > 0) {
      this.isModified = true;
      if (this.xrayEnabled && !this.xraySuspendedForExport) {
        this.refreshXRayHeatmap();
      }
    } else {
      this.undoStack.pop();
    }

    return {
      weldedNormalVertices,
      relaxedVertices,
      preservedSharpEdges,
    };
  }
}
