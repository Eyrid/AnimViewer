export type LanguageCode = 'en' | 'tr';

export type StudioThemeId = 'graphite' | 'obsidian' | 'light' | 'slate';

export type RetargetMode = 'smart' | 'direct';

export type FolderCategory =
  | 'all'
  | 'Downloads'
  | 'mixamo'
  | 'anim_library'
  | 'mesh2motion_split'
  | 'cascadeur'
  | 'public'
  | 'other'
  | 'dropped';

export type AssetExtension = '.glb' | '.fbx';

export interface ScannedFileEntry {
  id: string;
  name: string;
  ext: AssetExtension;
  /** Absolute disk path for scanned files, or virtual label for dropped files */
  path: string;
  /** Relative path within its scanned root */
  relativePath: string;
  rootId: string;
  rootLabel: string;
  category: Exclude<FolderCategory, 'all'>;
  sizeBytes: number;
  mtimeMs: number;
  isCharacterCandidate: boolean;
  /** Present only for browser drag-and-drop / file-picker items */
  localBlobUrl?: string;
}

export interface FolderTreeNode {
  type: 'folder' | 'file';
  name: string;
  path: string;
  relativePath: string;
  rootId: string;
  category?: Exclude<FolderCategory, 'all'>;
  fileCount: number;
  children?: FolderTreeNode[];
  file?: ScannedFileEntry;
}

export interface ScanRootSummary {
  id: string;
  label: string;
  path: string;
  exists: boolean;
  fileCount: number;
}

export interface ScanApiResponse {
  roots: ScanRootSummary[];
  tree: FolderTreeNode[];
  files: ScannedFileEntry[];
  characterCandidates: ScannedFileEntry[];
  scannedAt: number;
}

export interface ClipDescriptor {
  index: number;
  name: string;
  duration: number;
  fps: number;
  totalFrames: number;
  trackCount: number;
}

export type PoseStanceTag = 'T-Pose' | 'A-Pose' | 'Relaxed';

export interface BoneMatchSummary {
  matchedBones: number;
  totalAnimBones: number;
  targetRigBones: number;
  /** How many of the target character's core 52 humanoid bones were matched & driven */
  matchedCoreTargetBones: number;
  /** Total core humanoid bones (up to 52) present on the target character */
  totalCoreTargetBones: number;
  /** Exact raw bone names on the target character (among core 52) left unmatched/idle */
  unmatchedTargetCoreBones: string[];
  calibratedLimbs: number;
  absorbedRootTracks: number;
  skippedHelperBones: number;
  /** Dynamically detected world-Y facing difference in degrees (e.g. 0, 90, 180) */
  facingDiffDeg: number;
  /** Dynamically detected upper-arm rest-pose elevation difference in degrees */
  armPoseDiffDeg: number;
  sourcePoseTag: PoseStanceTag;
  targetPoseTag: PoseStanceTag;
  isSameRigFastPath: boolean;
  clavicleDampeningActive?: boolean;
  matchedBoneNames: string[];
  unmatchedTracks: string[];
  mode: 'retarget' | 'native' | 'none';
  retargetMode?: RetargetMode;
}

export type CameraPresetId = 'front' | 'right_25d' | 'left' | 'three_quarter';

export interface BoneEulerOffset {
  pitchDeg: number;
  yawDeg: number;
  rollDeg: number;
}

export interface BoneKeyframeEntry {
  frame: number;
  rx: number;
  ry: number;
  rz: number;
}

export type FixerLayerMode = 'global' | 'keyframe';

export type KeyframeInterpolationMode = 'slerp' | 'step';

export interface HipsRootOffset {
  offsetYMeters: number;
  yawDeg: number;
}

export type GlbExportMode = 'anim_only' | 'char_and_anim' | 'char_only';

export type GlbTextureMaxSize = 1024 | 512 | 'original';

export interface GlbOptimizeOptions {
  enabled: boolean;
  maxTextureSize: GlbTextureMaxSize;
  jpegQuality?: number;
}

export interface GlbExportStats {
  byteLength: number;
  unoptimizedByteEstimate: number;
  optimized: boolean;
  texturesRepacked: number;
  jpegTextures: number;
  pngTextures: number;
  keyframesBefore: number;
  keyframesAfter: number;
  removedScaleTracks: number;
}

export type WeightSmoothScope = 'shoulder_armpit' | 'selected_bone' | 'whole_model';

export type FixerAccordionSectionId = 'bones' | 'proportion' | 'weights';

export type ProportionPresetId = 'off' | 'standard' | 'bulky' | 'chibi' | 'custom';

export interface ProportionIkSettings {
  preset: ProportionPresetId;
  /** Push hands/forearms out of dynamically measured Torso & Head ellipsoidal capsules via 2-Bone IK */
  torsoHeadCollisionIk: boolean;
  /** Extra clearance margin around Torso & Head capsules in centimeters (0..10 cm, default 2 cm) */
  capsuleMarginCm: number;
  /** Prevent target Foot / ToeBase from sinking below ground floor Y via 2-Bone Leg IK */
  footGroundIk: boolean;
  /** Softly limit extreme UpperArm cross-body adduction & twist and share load with Shoulder (0..100%) */
  jointStrainLimitPct: number;
}

export interface SkinWeightDiagnosticsReport {
  hasSkinnedMesh: boolean;
  meshCount: number;
  totalVertices: number;
  weldedVertices: number;
  uvSeamSplitVertices: number;
  totalTriangles: number;
  /** Torso/hip vertices carrying ForeArm/Hand/distant UpperArm weights (or arm vertices carrying lower-torso/leg weights) */
  torsoArmBleedVertices: number;
  /** Left/Right limb vertices carrying opposite-side limb weights */
  oppositeSideBleedVertices: number;
  /** Total vertices affected by cross-bleed */
  totalCrossBleedVertices: number;
  /** Active-pose triangles with at least one edge stretched > 2.2x rest length */
  stretchedTriangles: number;
  /** Bone transition pair where > 2.2x stretched triangles concentrate most (e.g. "Spine1 ↔ LeftArm") */
  topStretchBonePair: string | null;
  topStretchPairCount: number;
  /** Triangles physically bridging arm surface vertices directly to lower-torso/hip/leg or forearm/hand to torso */
  topologyBridgeTriangles: number;
  /** Coincident 3D seam vertices (`epsilon <= 1e-4`) whose skin weights currently mismatch and can crack open */
  unweldedSeamVertices: number;
  /** Fillable closed 3D boundary hole loops (`<= 64` edges, non-oversized garment openings) */
  openHoleLoops: number;
  /** Open boundary edges belonging to fillable 3D hole loops */
  openBoundaryEdges: number;
}

export interface WeightCleanResult {
  cleanedVertices: number;
  totalVertices: number;
}

export interface WeightSmoothResult {
  smoothedWeldedNodes: number;
  updatedSplitVertices: number;
  iterations: number;
  strength: number;
}

export interface SeamWeightSyncResult {
  lockedSeamVertices: number;
  lockedSeamClusters: number;
  totalSeamVertices: number;
}

export interface HoleFillResult {
  filledHoles: number;
  addedTriangles: number;
  addedVertices: number;
}

export interface SeamAndHoleRepairResult {
  lockedSeamVertices: number;
  lockedSeamClusters: number;
  filledHoles: number;
  addedTriangles: number;
  addedVertices: number;
}

export interface SeamPolishResult {
  weldedNormalVertices: number;
  relaxedVertices: number;
  preservedSharpEdges: number;
}

export interface ReferencePropTransform {
  x: number;
  y: number;
  z: number;
  rotYDeg: number;
  scale: number;
}

export interface ReferencePropInfo {
  loaded: boolean;
  fileName: string;
  visible: boolean;
  opacity: number;
  transform: ReferencePropTransform;
  hasSaddleAnchor: boolean;
  saddleAnchorName: string | null;
  clipNames: string[];
  activeClipIndex: number;
  isAnimPlaying: boolean;
}



