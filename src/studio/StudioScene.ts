import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type {
  BoneEulerOffset,
  CameraPresetId,
  ReferencePropInfo,
  ReferencePropTransform,
  StudioThemeId,
} from '../types';
import {
  extractLeafNodeName,
  isContainerNodeKey,
  normalizeBoneKey,
} from '../retarget/BoneAliases';
import { enforceQuaternionTrackContinuity } from '../retarget/SmartRetargeter';
import {
  AdditiveBoneFixer,
  createRigFixerBinding,
  restoreHierarchyToCleanBindPose,
  type BoundRigBone,
} from '../fixer/BoneFixer';
import {
  evaluateLiveProtectionCapsules,
  type CharacterProportionProfile,
  type LiveEllipsoidCapsuleFrame,
} from '../retarget/ProportionIkAdapter';
import { SkinWeightDoctor } from '../weights/SkinWeightDoctor';
import { i18n } from '../i18n/translations';

const TARGET_HUMAN_HEIGHT_M = 1.75;
// 12-degree front camera bias matching the 2.5D fighter gameplay angle (+78° facing right)
const GAME_25D_AZIMUTH_RAD = (78 * Math.PI) / 180;
const PROP_FALLBACK_WHITE_PIXEL_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0eQAAAAASUVORK5CYII=';

interface Studio3DThemePalette {
  background: number;
  fogNear: number;
  fogFar: number;
  floorColor: number;
  floorRoughness: number;
  gridCenter: number;
  gridLine: number;
  gridOpacity: number;
  ringColor: number;
  ringOpacity: number;
  directionColor: number;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
}

const STUDIO_3D_THEMES: Readonly<Record<StudioThemeId, Studio3DThemePalette>> = {
  graphite: {
    background: 0x1c1d20,
    fogNear: 10.5,
    fogFar: 25.0,
    floorColor: 0x18191c,
    floorRoughness: 0.94,
    gridCenter: 0x484a52,
    gridLine: 0x2c2e34,
    gridOpacity: 0.86,
    ringColor: 0x71717a,
    ringOpacity: 0.42,
    directionColor: 0xe08a2c,
    badgeBg: 'rgba(28, 29, 32, 0.94)',
    badgeBorder: 'rgba(224, 138, 44, 0.86)',
    badgeText: '#f09a3e',
    hemiSky: 0xe4e4e7,
    hemiGround: 0x1f2024,
    hemiIntensity: 0.82,
  },
  obsidian: {
    background: 0x111113,
    fogNear: 10.5,
    fogFar: 25.0,
    floorColor: 0x0d0d0f,
    floorRoughness: 0.95,
    gridCenter: 0x35353d,
    gridLine: 0x1e1e24,
    gridOpacity: 0.88,
    ringColor: 0x689cd2,
    ringOpacity: 0.4,
    directionColor: 0x689cd2,
    badgeBg: 'rgba(17, 17, 19, 0.94)',
    badgeBorder: 'rgba(104, 156, 210, 0.82)',
    badgeText: '#93c0eb',
    hemiSky: 0xe4e4e7,
    hemiGround: 0x141417,
    hemiIntensity: 0.8,
  },
  light: {
    background: 0xe4e6ea,
    fogNear: 12.0,
    fogFar: 28.0,
    floorColor: 0xdcdfe5,
    floorRoughness: 0.95,
    gridCenter: 0x8a92a0,
    gridLine: 0xbac0cb,
    gridOpacity: 0.8,
    ringColor: 0x64748b,
    ringOpacity: 0.45,
    directionColor: 0x2563eb,
    badgeBg: 'rgba(244, 244, 242, 0.95)',
    badgeBorder: 'rgba(37, 99, 235, 0.78)',
    badgeText: '#1e40af',
    hemiSky: 0xffffff,
    hemiGround: 0xb2b8c4,
    hemiIntensity: 0.96,
  },
  slate: {
    background: 0x111722,
    fogNear: 10.5,
    fogFar: 25.0,
    floorColor: 0x0e141e,
    floorRoughness: 0.93,
    gridCenter: 0x32425a,
    gridLine: 0x1d2738,
    gridOpacity: 0.86,
    ringColor: 0x3b82f6,
    ringOpacity: 0.42,
    directionColor: 0x3b82f6,
    badgeBg: 'rgba(17, 23, 34, 0.94)',
    badgeBorder: 'rgba(59, 130, 246, 0.82)',
    badgeText: '#60a5fa',
    hemiSky: 0xdbeafe,
    hemiGround: 0x18202e,
    hemiIntensity: 0.82,
  },
};

export interface PlaybackStateSnapshot {
  currentTime: number;
  duration: number;
  currentFrame: number;
  totalFrames: number;
  fps: number;
  isPlaying: boolean;
}

export interface JointHoverPayload {
  boneKey: string;
  label: string;
  clientX: number;
  clientY: number;
}

interface GroundSensor {
  node: THREE.Object3D;
  clearanceY: number;
}

interface BoneSegment {
  parent: THREE.Object3D;
  child: THREE.Object3D;
}

/**
 * Lightweight 2-draw-call InstancedMesh 3D Mannequin for skinless animation skeletons
 * (e.g. `mesh2motion_250.glb` or Mixamo "Without Skin" `.fbx` files) AND X-ray bone overlay fallback.
 */
class ProceduralRigVisualizer {
  public readonly group = new THREE.Group();
  private readonly jointsMesh: THREE.InstancedMesh;
  private readonly bonesMesh: THREE.InstancedMesh;
  private readonly jointNodes: THREE.Object3D[] = [];
  private readonly segments: BoneSegment[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly pA = new THREE.Vector3();
  private readonly pB = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly quat = new THREE.Quaternion();

  constructor(root: THREE.Object3D, xrayOverlay: boolean) {
    const nodes: THREE.Object3D[] = [];
    root.traverse((obj) => {
      if (obj === root) return;
      if ((obj as THREE.Mesh).isMesh) return;
      const key = normalizeBoneKey(obj.name);
      if (!obj.name || isContainerNodeKey(key)) return;
      nodes.push(obj);
    });

    const nodeSet = new Set<THREE.Object3D>(nodes);
    for (const n of nodes) {
      this.jointNodes.push(n);
      if (n.parent && nodeSet.has(n.parent)) {
        this.segments.push({ parent: n.parent, child: n });
      }
    }

    const jointCount = Math.max(1, this.jointNodes.length);
    const segCount = Math.max(1, this.segments.length);

    const jointGeo = new THREE.SphereGeometry(xrayOverlay ? 0.016 : 0.026, 10, 8);
    // Unit cylinder from y=0 to y=1 so scaling Y by bone length connects parent -> child cleanly
    const limbGeo = new THREE.CylinderGeometry(
      xrayOverlay ? 0.005 : 0.012,
      xrayOverlay ? 0.011 : 0.024,
      1,
      6,
      1,
    );
    limbGeo.translate(0, 0.5, 0);

    const jointMat = xrayOverlay
      ? new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.9,
        })
      : new THREE.MeshStandardMaterial({
          color: 0x38bdf8,
          roughness: 0.35,
          metalness: 0.2,
        });

    const limbMat = xrayOverlay
      ? new THREE.MeshBasicMaterial({
          color: 0xfbbf24,
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.78,
        })
      : new THREE.MeshStandardMaterial({
          color: 0x94a3b8,
          roughness: 0.45,
          metalness: 0.15,
        });

    this.jointsMesh = new THREE.InstancedMesh(jointGeo, jointMat, jointCount);
    this.bonesMesh = new THREE.InstancedMesh(limbGeo, limbMat, segCount);
    this.jointsMesh.frustumCulled = false;
    this.bonesMesh.frustumCulled = false;

    if (xrayOverlay) {
      this.jointsMesh.renderOrder = 999;
      this.bonesMesh.renderOrder = 998;
    } else {
      this.jointsMesh.castShadow = true;
      this.bonesMesh.castShadow = true;
    }

    this.jointsMesh.count = this.jointNodes.length;
    this.bonesMesh.count = this.segments.length;
    this.group.add(this.bonesMesh, this.jointsMesh);
    this.update();
  }

  public update(): void {
    for (let i = 0; i < this.jointNodes.length; i++) {
      this.jointNodes[i].getWorldPosition(this.pA);
      const key = normalizeBoneKey(this.jointNodes[i].name);
      const isFinger =
        key.includes('thumb') ||
        key.includes('index') ||
        key.includes('middle') ||
        key.includes('ring') ||
        key.includes('pinky');
      const rScale = isFinger ? 0.48 : key === 'head' || key === 'hips' ? 1.35 : 1.0;

      this.dummy.position.copy(this.pA);
      this.dummy.quaternion.identity();
      this.dummy.scale.setScalar(rScale);
      this.dummy.updateMatrix();
      this.jointsMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.jointsMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i];
      seg.parent.getWorldPosition(this.pA);
      seg.child.getWorldPosition(this.pB);
      this.dir.subVectors(this.pB, this.pA);
      const len = this.dir.length();
      if (len < 1e-5) {
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.bonesMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      const childKey = normalizeBoneKey(seg.child.name);
      const isFinger =
        childKey.includes('thumb') ||
        childKey.includes('index') ||
        childKey.includes('middle') ||
        childKey.includes('ring') ||
        childKey.includes('pinky');
      const thickness = isFinger ? 0.45 : 1.0;

      this.dir.multiplyScalar(1 / len);
      this.quat.setFromUnitVectors(this.up, this.dir);
      this.dummy.position.copy(this.pA);
      this.dummy.quaternion.copy(this.quat);
      this.dummy.scale.set(thickness, len, thickness);
      this.dummy.updateMatrix();
      this.bonesMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.bonesMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.jointsMesh.geometry.dispose();
    this.bonesMesh.geometry.dispose();
    (this.jointsMesh.material as THREE.Material).dispose();
    (this.bonesMesh.material as THREE.Material).dispose();
  }
}

/**
 * 1-draw-call X-ray turquoise joint dots (`depthTest: false`) for `Ctrl + Click` or `3D Gizmo` picking.
 */
class SelectableJointDotsOverlay {
  public readonly mesh: THREE.InstancedMesh;
  private readonly bones: BoundRigBone[];
  private readonly dummy = new THREE.Object3D();
  private readonly worldPos = new THREE.Vector3();
  private readonly projVec = new THREE.Vector3();
  private readonly colorCyan = new THREE.Color(0x22d3ee);
  private readonly colorModified = new THREE.Color(0x34d399);
  private readonly colorHover = new THREE.Color(0xfef08a);
  private readonly colorSelected = new THREE.Color(0xfbbf24);

  constructor(bones: BoundRigBone[]) {
    this.bones = bones;
    const count = Math.max(1, bones.length);
    const geo = new THREE.SphereGeometry(1, 12, 10);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.94,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, count);
    this.mesh.count = bones.length;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1002;
    this.mesh.visible = false;
  }

  public update(
    fixer: AdditiveBoneFixer,
    hoveredKey: string | null,
    selectedKey: string | null,
  ): void {
    if (!this.mesh.visible) return;

    for (let i = 0; i < this.bones.length; i++) {
      const b = this.bones[i];
      b.node.getWorldPosition(this.worldPos);

      const isFinger = Boolean(b.fingerAxes);
      const isLeafEnd = b.key.endsWith('end') || b.key.endsWith('4');
      let radius = isFinger ? 0.011 : isLeafEnd ? 0.013 : 0.022;

      const isSelected = b.key === selectedKey;
      const isHovered = b.key === hoveredKey;

      if (isSelected) {
        radius *= 1.65;
        this.mesh.setColorAt(i, this.colorSelected);
      } else if (isHovered) {
        radius *= 1.6;
        this.mesh.setColorAt(i, this.colorHover);
      } else if (fixer.hasBoneOffset(b.key)) {
        radius *= 1.15;
        this.mesh.setColorAt(i, this.colorModified);
      } else {
        this.mesh.setColorAt(i, this.colorCyan);
      }

      this.dummy.position.copy(this.worldPos);
      this.dummy.quaternion.identity();
      this.dummy.scale.setScalar(radius);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Fast 2D screen-space joint picking (immune to zoom distance & inside-mesh occlusion). */
  public pickJointAtScreen(
    localX: number,
    localY: number,
    width: number,
    height: number,
    camera: THREE.Camera,
  ): BoundRigBone | null {
    if (width <= 0 || height <= 0) return null;
    const maxRadiusPx = 18;
    let bestBone: BoundRigBone | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < this.bones.length; i++) {
      const b = this.bones[i];
      b.node.getWorldPosition(this.projVec);
      this.projVec.project(camera);
      if (this.projVec.z < -1 || this.projVec.z > 1) continue;

      const sx = (this.projVec.x * 0.5 + 0.5) * width;
      const sy = (-this.projVec.y * 0.5 + 0.5) * height;
      const distPx = Math.hypot(sx - localX, sy - localY);
      if (distPx > maxRadiusPx) continue;

      // Slight priority to primary joints over un-editable *_End tips when overlapping
      const leafPenalty = b.key.endsWith('end') || b.key.endsWith('4') ? 4.5 : 0;
      const fingerPenalty = b.fingerAxes ? 1.5 : 0;
      const score = distPx + leafPenalty + fingerPenalty + this.projVec.z * 0.25;

      if (score < bestScore) {
        bestScore = score;
        bestBone = b;
      }
    }

    return bestBone;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/**
 * Lightweight 2-mesh wireframe overlay (`this.scene`-level, NEVER inside `activeModelRoot` or `.glb` exports!)
 * visualizing the dynamically measured Torso & Head ellipsoidal protection capsules live during playback.
 */
class ProtectionCapsuleDebugOverlay {
  public readonly group = new THREE.Group();
  private readonly torsoMesh: THREE.Mesh;
  private readonly headMesh: THREE.Mesh;
  private readonly torsoGeo: THREE.BufferGeometry;
  private readonly torsoUnitNormals: Float32Array;
  private readonly torsoCapSigns: Float32Array;
  private readonly rotMat = new THREE.Matrix4();

  constructor() {
    this.group.name = '__DebugProtectionCapsules';
    this.group.visible = false;

    // Pre-build a 20x14 unit sphere whose upper/lower hemispheres split cleanly along the equator
    // so arbitrary ellipsoidal segment capsules `(rx, ry, rz, segmentLength)` deform in 0.002 ms!
    const baseSphere = new THREE.SphereGeometry(1, 20, 14);
    const pos = baseSphere.getAttribute('position');
    const count = pos.count;
    this.torsoUnitNormals = new Float32Array(count * 3);
    this.torsoCapSigns = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      this.torsoUnitNormals[i * 3] = x;
      this.torsoUnitNormals[i * 3 + 1] = y;
      this.torsoUnitNormals[i * 3 + 2] = z;
      // Smoothly split hemispheres across equator (`y > 0` -> top cap `+0.5`, `y < 0` -> bottom cap `-0.5`)
      this.torsoCapSigns[i] = Math.abs(y) < 1e-4 ? 0 : y > 0 ? 0.5 : -0.5;
    }

    this.torsoGeo = baseSphere;
    const torsoMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      wireframe: true,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    this.torsoMesh = new THREE.Mesh(this.torsoGeo, torsoMat);
    this.torsoMesh.frustumCulled = false;
    this.torsoMesh.renderOrder = 996;

    const headGeo = new THREE.SphereGeometry(1, 16, 12);
    const headMat = new THREE.MeshBasicMaterial({
      color: 0xa78bfa,
      wireframe: true,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.headMesh = new THREE.Mesh(headGeo, headMat);
    this.headMesh.frustumCulled = false;
    this.headMesh.renderOrder = 997;

    this.group.add(this.torsoMesh, this.headMesh);
  }

  public update(
    torso: LiveEllipsoidCapsuleFrame,
    head: LiveEllipsoidCapsuleFrame,
  ): void {
    this.torsoMesh.visible = torso.valid;
    if (torso.valid) {
      const posAttr = this.torsoGeo.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const count = posAttr.count;
      const rx = torso.rx;
      const ry = torso.ry;
      const rz = torso.rz;
      const segLen = torso.segmentLength;

      for (let i = 0; i < count; i++) {
        const o3 = i * 3;
        arr[o3] = this.torsoUnitNormals[o3] * rx;
        arr[o3 + 1] =
          this.torsoUnitNormals[o3 + 1] * ry + this.torsoCapSigns[i] * segLen;
        arr[o3 + 2] = this.torsoUnitNormals[o3 + 2] * rz;
      }
      posAttr.needsUpdate = true;

      this.rotMat.makeBasis(torso.leftAxis, torso.upAxis, torso.forwardAxis);
      this.torsoMesh.position.copy(torso.center);
      this.torsoMesh.quaternion.setFromRotationMatrix(this.rotMat);
      this.torsoMesh.scale.set(1, 1, 1);
    }

    this.headMesh.visible = head.valid;
    if (head.valid) {
      this.rotMat.makeBasis(head.leftAxis, head.upAxis, head.forwardAxis);
      this.headMesh.position.copy(head.center);
      this.headMesh.quaternion.setFromRotationMatrix(this.rotMat);
      this.headMesh.scale.set(head.rx, head.ry, head.rz);
    }
  }

  public dispose(): void {
    this.torsoGeo.dispose();
    (this.torsoMesh.material as THREE.Material).dispose();
    this.headMesh.geometry.dispose();
    (this.headMesh.material as THREE.Material).dispose();
  }
}

export class StudioScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;

  private readonly characterStageGroup = new THREE.Group();
  private readonly normalizedPivot = new THREE.Group();
  private activeModelRoot: THREE.Object3D | null = null;
  private activeHasMeshes = true;
  private activeNormScale = 1.0;

  // Completely isolated Reference Prop guide group (sibling of characterStageGroup; NEVER exported!)
  public readonly referencePropGroup = new THREE.Group();
  private propModelRoot: THREE.Object3D | null = null;
  private propFileName = '';
  private propBlobUrls: string[] = [];
  private propMaterialStates: Array<{
    material: THREE.Material;
    origTransparent: boolean;
    origOpacity: number;
    origDepthWrite: boolean;
  }> = [];
  private propOpacity = 1.0;
  private propTransform: ReferencePropTransform = {
    x: 0,
    y: 0,
    z: 0,
    rotYDeg: 0,
    scale: 1.0,
  };
  private propSaddleAnchorNode: THREE.Object3D | null = null;
  private propAnimations: THREE.AnimationClip[] = [];
  private propMixer: THREE.AnimationMixer | null = null;
  private propAction: THREE.AnimationAction | null = null;
  private propActiveClipIndex = 0;
  private propAnimPlaying = false;
  private propLoadToken = 0;

  private activeProportionProfile: CharacterProportionProfile | null = null;
  private debugCapsuleMarginCm = 2.0;
  private readonly capsuleDebugOverlay = new ProtectionCapsuleDebugOverlay();
  private readonly scratchDebugTorso: LiveEllipsoidCapsuleFrame = {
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
  private readonly scratchDebugHead: LiveEllipsoidCapsuleFrame = {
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

  private mixer: THREE.AnimationMixer | null = null;
  private activeAction: THREE.AnimationAction | null = null;
  private activeClip: THREE.AnimationClip | null = null;
  private activeClipFps = 30;

  // Single mutable live settings ref read directly inside the single rAF loop (zero loop restarts)
  private readonly liveState = {
    isPlaying: true,
    playbackSpeed: 1.0,
    loopEnabled: true,
    wireframeEnabled: false,
    skeletonVisible: false,
    groundSnapEnabled: true,
    inPlaceEnabled: true,
  };

  public readonly boneFixer = new AdditiveBoneFixer();
  public readonly skinWeightDoctor = new SkinWeightDoctor();

  private skeletonHelper: THREE.SkeletonHelper | null = null;
  private xrayRigOverlay: ProceduralRigVisualizer | null = null;
  private skinlessMannequin: ProceduralRigVisualizer | null = null;

  // Non-conflicting Proxy 3D Gizmo (TransformControls NEVER binds directly to SkinnedMesh bones!)
  private readonly gizmoProxy = new THREE.Object3D();
  private readonly transformControls: TransformControls;
  private jointPickerOverlay: SelectableJointDotsOverlay | null = null;
  private ctrlKeyHeld = false;
  private gizmoPickerPinned = false;
  private hoveredJointKey: string | null = null;
  private selectedGizmoBoneKey: string | null = null;
  private hipsDragStartProxyY = 0;
  private hipsDragStartOffsetY = 0;
  private readonly scratchGizmoQuat = new THREE.Quaternion();
  private readonly scratchTargetBoneWorld = new THREE.Quaternion();
  private readonly pointerAbort = new AbortController();

  private groundSensors: GroundSensor[] = [];
  // Constant ground offset computed ONCE per loaded clip (never mutated frame-by-frame!)
  private clipConstantGroundOffsetY = 0;
  private currentThemeId: StudioThemeId = 'graphite';
  private floorMat: THREE.MeshStandardMaterial | null = null;
  private gridHelper: THREE.GridHelper | null = null;
  private originRingMat: THREE.MeshBasicMaterial | null = null;
  private frontArrowMat: THREE.MeshBasicMaterial | null = null;
  private frontArrowHelper: THREE.ArrowHelper | null = null;
  private hemiLight: THREE.HemisphereLight | null = null;
  private frontAxisCanvas: HTMLCanvasElement | null = null;
  private frontAxisTexture: THREE.CanvasTexture | null = null;

  // Smooth camera preset transition state
  private camAnimElapsed = -1;
  private readonly camAnimDuration = 0.24;
  private readonly camStartPos = new THREE.Vector3();
  private readonly camEndPos = new THREE.Vector3();
  private readonly camStartTarget = new THREE.Vector3();
  private readonly camEndTarget = new THREE.Vector3();

  // Strictly single rAF loop & single mixer.update(dt) per frame guard
  private rafId = 0;
  private isDisposed = false;
  private frameToken = 0;
  private lastMixedFrameToken = -1;
  private lastTimestamp = 0;
  private fpsFrames = 0;
  private fpsAccumSec = 0;

  public onPlaybackUpdate?: (snapshot: PlaybackStateSnapshot) => void;
  public onFpsUpdate?: (fps: number) => void;
  public onJointHover?: (hover: JointHoverPayload | null) => void;
  public onBoneSelectedFromGizmo?: (boneKey: string | null, boneLabel: string | null) => void;
  public onGizmoDragStart?: () => void;
  public onGizmoRotatedBone?: (boneKey: string, angles: BoneEulerOffset) => void;
  public onGizmoTranslatedHipsY?: (offsetYMeters: number) => void;

  constructor(container: HTMLElement) {
    this.container = container;

    // Vega 8 iGPU optimized WebGLRenderer (NO UnrealBloomPass / heavy postprocessing)
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const initTheme = STUDIO_3D_THEMES[this.currentThemeId];
    this.scene.background = new THREE.Color(initTheme.background);
    this.scene.fog = new THREE.Fog(initTheme.background, initTheme.fogNear, initTheme.fogFar);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 80);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.minDistance = 0.7;
    this.controls.maxDistance = 14.0;
    this.controls.maxPolarAngle = Math.PI * 0.52;

    this.buildStudioEnvironment();
    this.buildThreePointLighting();

    this.characterStageGroup.add(this.normalizedPivot);
    this.scene.add(this.characterStageGroup);

    this.referencePropGroup.name = '__ReferencePropGroup';
    this.scene.add(this.referencePropGroup);

    this.scene.add(this.capsuleDebugOverlay.group);

    // Setup detached proxy 3D TransformControls gizmo
    this.gizmoProxy.name = '__BoneGizmoProxy';
    this.scene.add(this.gizmoProxy);
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setMode('rotate');
    this.transformControls.setSpace('local');
    this.transformControls.setSize(0.68);
    this.scene.add(this.transformControls.getHelper());
    this.bindGizmoAndJointPickerEvents();

    // Default initial 3/4 studio camera
    this.applyCameraPreset('three_quarter', true);
    this.handleResize();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.startSingleRenderLoop();
  }

  private startSingleRenderLoop(): void {
    if (this.isDisposed) return;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.lastTimestamp = performance.now();
    this.rafId = requestAnimationFrame(this.animate);
  }

  private buildStudioEnvironment(): void {
    const pal = STUDIO_3D_THEMES[this.currentThemeId];

    // Matte studio floor plane for crisp contact shadow
    const floorGeo = new THREE.CircleGeometry(12, 48);
    floorGeo.rotateX(-Math.PI * 0.5);
    const floorMat = new THREE.MeshStandardMaterial({
      color: pal.floorColor,
      roughness: pal.floorRoughness,
      metalness: 0.03,
    });
    this.floorMat = floorMat;
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = -0.002;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // 1-Meter Floor Grid (16m x 16m, 16 divisions -> exact 1.0m cells)
    this.rebuildFloorGrid(pal);

    // Origin standing ring (radius 0.42m)
    const ringGeo = new THREE.RingGeometry(0.4, 0.425, 48);
    ringGeo.rotateX(-Math.PI * 0.5);
    const ringMat = new THREE.MeshBasicMaterial({
      color: pal.ringColor,
      transparent: true,
      opacity: pal.ringOpacity,
      side: THREE.DoubleSide,
    });
    this.originRingMat = ringMat;
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.003;
    this.scene.add(ring);

    // Clear +Z Forward Direction Floor Arrow + 3D ArrowHelper + "+Z ÖN" Badge
    const arrowGroup = new THREE.Group();

    const shaftGeo = new THREE.PlaneGeometry(0.055, 0.92);
    shaftGeo.rotateX(-Math.PI * 0.5);
    shaftGeo.translate(0, 0.004, 0.88);
    const arrowMat = new THREE.MeshBasicMaterial({
      color: pal.directionColor,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
    });
    this.frontArrowMat = arrowMat;
    const shaft = new THREE.Mesh(shaftGeo, arrowMat);

    const headShape = new THREE.Shape();
    headShape.moveTo(0, 0.24);
    headShape.lineTo(-0.14, 0);
    headShape.lineTo(0.14, 0);
    headShape.closePath();
    const headGeo = new THREE.ShapeGeometry(headShape);
    headGeo.rotateX(Math.PI * 0.5);
    headGeo.translate(0, 0.004, 1.34);
    const head = new THREE.Mesh(headGeo, arrowMat);

    const arrowHelper = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0.012, 0.12),
      1.38,
      pal.directionColor,
      0.22,
      0.13,
    );
    this.frontArrowHelper = arrowHelper;

    const labelSprite = this.createTextBadgeSprite(i18n.t().sceneFrontAxisLabel);
    labelSprite.position.set(0, 0.09, 1.72);

    arrowGroup.add(shaft, head, arrowHelper, labelSprite);
    this.scene.add(arrowGroup);
  }

  private rebuildFloorGrid(pal: Studio3DThemePalette): void {
    if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.gridHelper.geometry.dispose();
      const prevMat = this.gridHelper.material;
      if (Array.isArray(prevMat)) {
        prevMat.forEach((m) => m.dispose());
      } else if (prevMat) {
        prevMat.dispose();
      }
      this.gridHelper = null;
    }

    const grid = new THREE.GridHelper(16, 16, pal.gridCenter, pal.gridLine);
    grid.position.y = 0.001;
    const gridMat = grid.material as THREE.Material;
    if (gridMat) {
      gridMat.transparent = true;
      gridMat.opacity = pal.gridOpacity;
    }
    this.gridHelper = grid;
    this.scene.add(grid);
  }

  private drawFrontAxisBadgeCanvas(canvas: HTMLCanvasElement, text: string): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pal = STUDIO_3D_THEMES[this.currentThemeId];
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = pal.badgeBg;
    ctx.strokeStyle = pal.badgeBorder;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(12, 12, 232, 56, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pal.badgeText;
    ctx.font = '700 27px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 41);
  }

  /** Synchronizes 3D scene background, fog, studio floor, 1m grid, direction gizmo, and fill bounce with the active UI theme. */
  public applyStudioTheme(themeId: StudioThemeId): void {
    const pal = STUDIO_3D_THEMES[themeId] ?? STUDIO_3D_THEMES.graphite;
    this.currentThemeId = themeId;

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.setHex(pal.background);
    } else {
      this.scene.background = new THREE.Color(pal.background);
    }

    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.setHex(pal.background);
      this.scene.fog.near = pal.fogNear;
      this.scene.fog.far = pal.fogFar;
    }

    if (this.floorMat) {
      this.floorMat.color.setHex(pal.floorColor);
      this.floorMat.roughness = pal.floorRoughness;
    }

    this.rebuildFloorGrid(pal);

    if (this.originRingMat) {
      this.originRingMat.color.setHex(pal.ringColor);
      this.originRingMat.opacity = pal.ringOpacity;
    }
    if (this.frontArrowMat) {
      this.frontArrowMat.color.setHex(pal.directionColor);
    }
    if (this.frontArrowHelper) {
      this.frontArrowHelper.setColor(pal.directionColor);
    }
    if (this.hemiLight) {
      this.hemiLight.color.setHex(pal.hemiSky);
      this.hemiLight.groundColor.setHex(pal.hemiGround);
      this.hemiLight.intensity = pal.hemiIntensity;
    }
    if (this.frontAxisCanvas && this.frontAxisTexture) {
      this.drawFrontAxisBadgeCanvas(this.frontAxisCanvas, i18n.t().sceneFrontAxisLabel);
      this.frontAxisTexture.needsUpdate = true;
    }

    this.renderer.render(this.scene, this.camera);
  }

  public getSceneBackgroundHex(): string {
    if (this.scene.background instanceof THREE.Color) {
      return `#${this.scene.background.getHexString()}`;
    }
    return '#1c1d20';
  }

  private createTextBadgeSprite(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 80;
    this.drawFrontAxisBadgeCanvas(canvas, text);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.frontAxisCanvas = canvas;
    this.frontAxisTexture = tex;

    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: true,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.46, 0.145, 1);
    return sprite;
  }

  /** Updates the 3D floor direction badge and bound bone labels in-place without resetting the scene. */
  public refreshLocalization(): void {
    if (this.frontAxisCanvas && this.frontAxisTexture) {
      this.drawFrontAxisBadgeCanvas(this.frontAxisCanvas, i18n.t().sceneFrontAxisLabel);
      this.frontAxisTexture.needsUpdate = true;
    }
    this.boneFixer.refreshRigBindingLabels();
  }

  private buildThreePointLighting(): void {
    const pal = STUDIO_3D_THEMES[this.currentThemeId];
    // Ambient sky-ground hemisphere bounce
    const hemi = new THREE.HemisphereLight(pal.hemiSky, pal.hemiGround, pal.hemiIntensity);
    this.hemiLight = hemi;
    this.scene.add(hemi);

    // 1. Key Light (warm-neutral front-right-top, single lightweight 1024 shadow map)
    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.9);
    keyLight.position.set(2.6, 4.4, 3.2);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 12.0;
    keyLight.shadow.camera.left = -2.4;
    keyLight.shadow.camera.right = 2.4;
    keyLight.shadow.camera.top = 2.8;
    keyLight.shadow.camera.bottom = -1.2;
    keyLight.shadow.bias = -0.0005;
    this.scene.add(keyLight);

    // 2. Fill Light (soft cool front-left)
    const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.85);
    fillLight.position.set(-3.2, 2.3, 2.2);
    this.scene.add(fillLight);

    // 3. Rim / Back Light (crisp silhouette separation against dark backdrop)
    const rimLight = new THREE.DirectionalLight(0xc4b5fd, 1.15);
    rimLight.position.set(-0.5, 3.2, -3.5);
    this.scene.add(rimLight);
  }

  public applyCameraPreset(preset: CameraPresetId, instant = false): void {
    const target = new THREE.Vector3(0, 0.92, 0);
    const pos = new THREE.Vector3();
    const dist = 3.35;

    switch (preset) {
      case 'front':
        pos.set(0, 1.06, dist);
        break;
      case 'right_25d':
        // Exact 2.5D Gameplay Angle: camera on -X side with 12° front bias so +Z points right across screen
        pos.set(
          -dist * Math.sin(GAME_25D_AZIMUTH_RAD),
          1.14,
          dist * Math.cos(GAME_25D_AZIMUTH_RAD),
        );
        break;
      case 'left':
        pos.set(dist, 1.06, 0);
        break;
      case 'three_quarter':
      default:
        pos.set(2.1, 1.36, 2.45);
        break;
    }

    if (instant) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      this.camAnimElapsed = -1;
      return;
    }

    this.camStartPos.copy(this.camera.position);
    this.camEndPos.copy(pos);
    this.camStartTarget.copy(this.controls.target);
    this.camEndTarget.copy(target);
    this.camAnimElapsed = 0;
  }

  /**
   * Mounts a cloned character (or native animation skeleton) onto the studio stage,
   * normalizing visual height to 1.75m on the 1-meter grid and calibrating ground sensors.
   */
  public setStageRig(modelRoot: THREE.Object3D, hasMeshes: boolean): void {
    this.clearStageRig();

    this.activeModelRoot = modelRoot;
    this.activeHasMeshes = hasMeshes;
    restoreHierarchyToCleanBindPose(modelRoot);
    this.characterStageGroup.position.set(0, 0, 0);
    this.normalizedPivot.position.set(0, 0, 0);
    this.normalizedPivot.scale.setScalar(1);
    this.normalizedPivot.add(modelRoot);
    this.characterStageGroup.updateMatrixWorld(true);

    // Measure bind-pose bounds (mesh box if textured character, joint box if skinless skeleton)
    const bounds = this.computeRigWorldBounds(modelRoot, hasMeshes);
    const rawHeight = bounds.max.y - bounds.min.y;
    const normScale =
      Number.isFinite(rawHeight) && rawHeight > 1e-4
        ? TARGET_HUMAN_HEIGHT_M / rawHeight
        : 1.0;

    const centerX = (bounds.min.x + bounds.max.x) * 0.5;
    const centerZ = (bounds.min.z + bounds.max.z) * 0.5;

    this.activeNormScale = normScale;
    this.normalizedPivot.scale.setScalar(normScale);
    this.normalizedPivot.position.set(
      -centerX * normScale,
      -bounds.min.y * normScale,
      -centerZ * normScale,
    );
    this.characterStageGroup.updateMatrixWorld(true);

    // Calibrate foot & body ground clearance sensors in grounded bind pose (feet at Y=0)
    this.buildGroundSensors(modelRoot);

    // Bind AdditiveBoneFixer to the newly mounted rig's bind-pose hierarchy
    const fixerBinding = createRigFixerBinding(modelRoot, normScale);
    this.boneFixer.setRigBinding(fixerBinding);

    // Build selectable turquoise joint picker overlay (depthTest: false)
    this.jointPickerOverlay = new SelectableJointDotsOverlay(fixerBinding.bonesList);
    this.scene.add(this.jointPickerOverlay.mesh);
    this.updateJointDotsVisibility();

    // Build procedural 3D mannequin automatically when viewing a skinless animation rig
    if (!hasMeshes) {
      this.skinlessMannequin = new ProceduralRigVisualizer(modelRoot, false);
      this.scene.add(this.skinlessMannequin.group);
    }

    this.mixer = new THREE.AnimationMixer(modelRoot);
    this.resetModelToCleanBindPose();

    // Bind SkinWeightDoctor in pristine bind pose so rest positions, capsules, and backups are exact
    this.skinWeightDoctor.setWireframeState(this.liveState.wireframeEnabled);
    this.skinWeightDoctor.bindToRig(modelRoot, fixerBinding);

    // Re-attach gizmo cleanly if previously selected bone exists on the newly mounted character
    if (this.selectedGizmoBoneKey) {
      if (fixerBinding.bonesByKey.has(this.selectedGizmoBoneKey)) {
        this.selectGizmoBone(this.selectedGizmoBoneKey, false);
      } else {
        this.selectGizmoBone(null, true);
      }
    }

    // Re-apply active visual toggles (Wireframe, SkeletonHelper, and live BoneFixer offsets)
    this.applyWireframeToRig();
    this.rebuildSkeletonOverlay();
    this.refreshPoseNow();
  }

  private computeRigWorldBounds(root: THREE.Object3D, hasMeshes: boolean): THREE.Box3 {
    const boneBox = new THREE.Box3();
    const tmp = new THREE.Vector3();
    let bonePts = 0;

    root.traverse((obj) => {
      if (obj === root || (obj as THREE.Mesh).isMesh) return;
      const key = normalizeBoneKey(obj.name);
      if (!obj.name || isContainerNodeKey(key)) return;
      obj.getWorldPosition(tmp);
      if (Number.isFinite(tmp.x) && Number.isFinite(tmp.y) && Number.isFinite(tmp.z)) {
        boneBox.expandByPoint(tmp);
        bonePts += 1;
      }
    });

    if (hasMeshes) {
      const meshBox = new THREE.Box3().setFromObject(root);
      const mh = meshBox.max.y - meshBox.min.y;
      if (Number.isFinite(mh) && mh > 1e-4 && mh < 5000) {
        return meshBox;
      }
    }

    if (bonePts >= 2) {
      const bh = boneBox.max.y - boneBox.min.y;
      // Add ~6% crown padding above head bone if no HeadTop_End leaf
      boneBox.max.y += bh * 0.05;
      return boneBox;
    }

    return new THREE.Box3(new THREE.Vector3(-0.4, 0, -0.4), new THREE.Vector3(0.4, 1.75, 0.4));
  }

  private buildGroundSensors(root: THREE.Object3D): void {
    this.groundSensors = [];
    const footSensorKeys = new Set([
      'lefttoeend',
      'righttoeend',
      'lefttoebase',
      'righttoebase',
      'leftfoot',
      'rightfoot',
    ]);
    const bodyRadiusByKey: Record<string, number> = {
      hips: 0.09,
      spine1: 0.1,
      spine2: 0.11,
      head: 0.1,
      lefthand: 0.04,
      righthand: 0.04,
    };

    const allJoints: { node: THREE.Object3D; y: number }[] = [];
    const pos = new THREE.Vector3();

    root.traverse((obj) => {
      if (obj === root || (obj as THREE.Mesh).isMesh) return;
      const key = normalizeBoneKey(obj.name);
      if (!key || isContainerNodeKey(key)) return;
      obj.getWorldPosition(pos);
      allJoints.push({ node: obj, y: pos.y });

      if (footSensorKeys.has(key)) {
        const clearance = Math.max(0.01, Math.min(0.18, pos.y));
        this.groundSensors.push({ node: obj, clearanceY: clearance });
      } else if (key in bodyRadiusByKey) {
        this.groundSensors.push({ node: obj, clearanceY: bodyRadiusByKey[key] });
      }
    });

    // Fallback for non-humanoid rigs: pick the 4 lowest joints in bind pose
    if (this.groundSensors.length === 0 && allJoints.length > 0) {
      allJoints.sort((a, b) => a.y - b.y);
      for (let i = 0; i < Math.min(4, allJoints.length); i++) {
        this.groundSensors.push({
          node: allJoints[i].node,
          clearanceY: Math.max(0.01, Math.min(0.16, allJoints[i].y)),
        });
      }
    }
  }

  private clearStageRig(): void {
    this.boneFixer.clearAppliedSnapshot();
    if (this.mixer) {
      if (this.activeAction && this.activeModelRoot) {
        this.activeAction.stop();
        this.mixer.uncacheAction(this.activeAction.getClip(), this.activeModelRoot);
      }
      this.mixer.stopAllAction();
      if (this.activeModelRoot) {
        this.mixer.uncacheRoot(this.activeModelRoot);
      }
      this.mixer = null;
    }
    this.activeAction = null;
    this.activeClip = null;

    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
      this.skeletonHelper = null;
    }
    if (this.xrayRigOverlay) {
      this.scene.remove(this.xrayRigOverlay.group);
      this.xrayRigOverlay.dispose();
      this.xrayRigOverlay = null;
    }
    if (this.skinlessMannequin) {
      this.scene.remove(this.skinlessMannequin.group);
      this.skinlessMannequin.dispose();
      this.skinlessMannequin = null;
    }
    if (this.jointPickerOverlay) {
      this.scene.remove(this.jointPickerOverlay.mesh);
      this.jointPickerOverlay.dispose();
      this.jointPickerOverlay = null;
    }
    this.transformControls.detach();

    while (this.normalizedPivot.children.length > 0) {
      this.normalizedPivot.remove(this.normalizedPivot.children[0]);
    }
    this.skinWeightDoctor.bindToRig(null, null);
    this.boneFixer.setRigBinding(null);
    this.activeProportionProfile = null;
    this.activeNormScale = 1.0;
    this.activeModelRoot = null;
    this.groundSensors = [];
    this.clipConstantGroundOffsetY = 0;
  }

  /**
   * Stops and uncaches all previous or embedded AnimationActions and restores pristine bind pose
   * via `skeleton.pose()` + bind transform table so strictly ONE active AnimationAction runs cleanly.
   */
  private resetModelToCleanBindPose(): void {
    if (!this.activeModelRoot) return;
    this.boneFixer.clearAppliedSnapshot();

    if (this.mixer) {
      if (this.activeAction) {
        this.activeAction.stop();
        this.mixer.uncacheAction(this.activeAction.getClip(), this.activeModelRoot);
        this.activeAction = null;
      }
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.activeModelRoot);
    }

    this.boneFixer.resetAllBonesToBindPose();
    this.activeModelRoot.traverse((obj) => {
      const skinned = obj as THREE.SkinnedMesh;
      if (skinned.isSkinnedMesh && skinned.skeleton) {
        // Only invoke skeleton.pose() when bindMatrix is upright/near-identity (guards against FBX Z-bindMatrix)
        const e = skinned.bindMatrix.elements;
        if (Math.abs(e[5] - 1) < 0.25 && Math.abs(e[10] - 1) < 0.25) {
          skinned.skeleton.pose();
        }
      }
    });
    this.activeModelRoot.updateMatrixWorld(true);
  }

  public getActiveClip(): THREE.AnimationClip | null {
    return this.activeClip;
  }

  public getActiveClipFps(): number {
    return this.activeClipFps;
  }

  private getCurrentFloatFrame(): number {
    const duration = this.activeClip?.duration ?? 0;
    if (!this.activeAction || duration <= 0) return 0;
    return this.getCurrentTime() * this.activeClipFps;
  }

  public getCurrentFrameInfo(): {
    currentFrame: number;
    totalFrames: number;
    fps: number;
  } {
    const duration = this.activeClip?.duration ?? 0;
    const fps = this.activeClipFps;
    if (duration <= 0) {
      return { currentFrame: 0, totalFrames: 0, fps };
    }
    const totalFrames = Math.max(1, Math.round(duration * fps));
    const currentFrame = Math.min(
      totalFrames,
      Math.max(0, Math.round(this.getCurrentFloatFrame())),
    );
    return { currentFrame, totalFrames, fps };
  }

  public setInPlaceMode(enabled: boolean): void {
    this.liveState.inPlaceEnabled = enabled;
  }

  /**
   * Updates post-mixer bone offsets instantaneously (even while paused) without invoking `mixer.update(0)`
   * or resetting non-offset bones to bind pose (preserving Three.js PropertyMixer cache integrity).
   */
  public refreshPoseNow(): void {
    if (!this.activeModelRoot) return;
    this.boneFixer.undoLastAppliedOffsets();
    this.boneFixer.applyPostMixerOffsets(
      this.liveState.inPlaceEnabled,
      this.getCurrentFloatFrame(),
    );
    this.syncStageHelpers();
  }

  public playClip(
    clip: THREE.AnimationClip,
    fps: number,
    preserveNormalizedTime?: number,
    preserveExactTimeSec?: number,
  ): void {
    if (!this.mixer || !this.activeModelRoot) return;

    // 1. Completely purge any previous/embedded actions & restore skeleton.pose()
    this.resetModelToCleanBindPose();

    this.activeClip = clip;
    this.activeClipFps = fps > 0 ? fps : 30;
    this.boneFixer.notifyActiveClipChanged(clip);

    // 2. Measure ONE constant clipGroundOffsetY across the clip, then reset cleanly before live playback
    this.clipConstantGroundOffsetY = this.computeConstantClipGroundOffsetY(clip);
    this.resetModelToCleanBindPose();
    this.applyConstantGroundOffset();

    // 3. Create and play strictly ONE active AnimationAction
    this.mixer.setTime(0);
    const action = this.mixer.clipAction(clip);
    action.reset();
    action.setLoop(
      this.liveState.loopEnabled ? THREE.LoopRepeat : THREE.LoopOnce,
      this.liveState.loopEnabled ? Infinity : 1,
    );
    action.clampWhenFinished = !this.liveState.loopEnabled;
    action.enabled = true;
    action.paused = false;
    action.setEffectiveWeight(1);
    action.setEffectiveTimeScale(1);
    action.play();
    this.activeAction = action;

    const rawStartSec =
      preserveExactTimeSec !== undefined && clip.duration > 0
        ? Math.max(0, Math.min(clip.duration, preserveExactTimeSec))
        : preserveNormalizedTime !== undefined && clip.duration > 0
          ? Math.max(0, Math.min(clip.duration, preserveNormalizedTime * clip.duration))
          : 0;

    // Prevent LoopRepeat setTime(duration) from wrapping end-of-clip 1.0 back to 0.0
    const safeStartSec =
      this.liveState.loopEnabled && clip.duration > 1e-4 && rawStartSec >= clip.duration
        ? Math.max(0, clip.duration - 1e-5)
        : rawStartSec;

    this.mixer.setTime(safeStartSec);
    action.time = safeStartSec;
    this.mixer.update(0);
    this.boneFixer.applyPostMixerOffsets(
      this.liveState.inPlaceEnabled,
      this.getCurrentFloatFrame(),
    );
    this.characterStageGroup.updateMatrixWorld(true);
    this.syncStageHelpers();
    this.renderer.render(this.scene, this.camera);
    this.emitPlaybackSnapshot();
  }

  /**
   * Computes a single constant `groundOffsetY` once on clip load so `Ground Snap` never
   * bobs `characterStageGroup.position.y` up and down frame-by-frame during playback.
   */
  private computeConstantClipGroundOffsetY(clip: THREE.AnimationClip): number {
    if (!this.mixer || !this.activeModelRoot || this.groundSensors.length === 0) {
      return 0;
    }

    this.characterStageGroup.position.y = 0;
    const probeAction = this.mixer.clipAction(clip);
    probeAction.reset();
    probeAction.play();

    const samples = 24;
    let minSoleY = Infinity;
    const dur = Math.max(0.001, clip.duration);

    for (let s = 0; s <= samples; s++) {
      probeAction.time = (s / samples) * dur;
      this.mixer.update(0);
      this.characterStageGroup.updateMatrixWorld(true);
      const low = this.measureLowestSoleYAtZeroStage();
      if (low < minSoleY) minSoleY = low;
    }

    probeAction.stop();
    this.mixer.uncacheAction(clip, this.activeModelRoot);

    if (!Number.isFinite(minSoleY) || Math.abs(minSoleY) < 0.004) {
      return 0;
    }
    return -Math.max(-0.45, Math.min(0.45, minSoleY));
  }

  private measureLowestSoleYAtZeroStage(): number {
    if (this.groundSensors.length === 0) return 0;
    const stageY = this.characterStageGroup.position.y;
    let minY = Infinity;
    for (let i = 0; i < this.groundSensors.length; i++) {
      const s = this.groundSensors[i];
      const worldY = s.node.matrixWorld.elements[13] - stageY - s.clearanceY;
      if (worldY < minY) minY = worldY;
    }
    return Number.isFinite(minY) ? minY : 0;
  }

  private applyConstantGroundOffset(): void {
    this.characterStageGroup.position.y = this.liveState.groundSnapEnabled
      ? this.clipConstantGroundOffsetY
      : 0;
    this.characterStageGroup.updateMatrixWorld(true);
  }

  private syncStageHelpers(): void {
    const showCapsules =
      this.capsuleDebugOverlay.group.visible &&
      Boolean(this.activeProportionProfile);
    const needsWorldSync = Boolean(
      this.skinlessMannequin ||
        this.xrayRigOverlay ||
        (this.jointPickerOverlay && this.jointPickerOverlay.mesh.visible) ||
        this.selectedGizmoBoneKey ||
        showCapsules,
    );
    if (needsWorldSync) {
      this.characterStageGroup.updateMatrixWorld(true);
      if (this.skinlessMannequin) this.skinlessMannequin.update();
      if (this.xrayRigOverlay) this.xrayRigOverlay.update();
      if (this.jointPickerOverlay && this.jointPickerOverlay.mesh.visible) {
        this.jointPickerOverlay.update(
          this.boneFixer,
          this.hoveredJointKey,
          this.selectedGizmoBoneKey,
        );
      }
      if (showCapsules && this.activeProportionProfile) {
        const binding = this.boneFixer.getRigBinding();
        evaluateLiveProtectionCapsules(
          this.activeProportionProfile,
          (k) => binding?.bonesByKey.get(k)?.node,
          this.debugCapsuleMarginCm,
          this.activeNormScale,
          this.scratchDebugTorso,
          this.scratchDebugHead,
        );
        this.capsuleDebugOverlay.update(
          this.scratchDebugTorso,
          this.scratchDebugHead,
        );
      }
      this.syncGizmoProxyToSelectedBone();
    }
  }

  public setActiveProportionProfile(
    profile: CharacterProportionProfile | null,
  ): void {
    this.activeProportionProfile = profile;
    this.syncStageHelpers();
  }

  public setDebugCapsulesVisible(visible: boolean): void {
    this.capsuleDebugOverlay.group.visible = visible;
    this.syncStageHelpers();
  }

  public isDebugCapsulesVisible(): boolean {
    return this.capsuleDebugOverlay.group.visible;
  }

  public setDebugCapsuleMarginCm(marginCm: number): void {
    this.debugCapsuleMarginCm = Math.max(0, Math.min(15, marginCm));
    if (this.capsuleDebugOverlay.group.visible) {
      this.syncStageHelpers();
    }
  }

  // ================= 3D JOINT PICKER (`Ctrl + Click`) & PROXY GIZMO =================

  private bindGizmoAndJointPickerEvents(): void {
    const sig = { signal: this.pointerAbort.signal };
    const dom = this.renderer.domElement;

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(event.value);
      this.controls.enabled = !dragging;
      if (dragging) {
        this.hipsDragStartProxyY = this.gizmoProxy.position.y;
        this.hipsDragStartOffsetY = this.boneFixer.getHipsRootOffset().offsetYMeters;
        this.onGizmoDragStart?.();
      } else {
        this.syncGizmoProxyToSelectedBone();
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      if (!this.transformControls.dragging || !this.selectedGizmoBoneKey) return;
      const binding = this.boneFixer.getRigBinding();
      const boundBone = binding?.bonesByKey.get(this.selectedGizmoBoneKey);
      if (!binding || !boundBone) return;

      if (this.transformControls.getMode() === 'translate' && boundBone.key === 'hips') {
        const deltaY = this.gizmoProxy.position.y - this.hipsDragStartProxyY;
        const clampedY = Math.max(
          -0.5,
          Math.min(0.5, Math.round((this.hipsDragStartOffsetY + deltaY) * 100) / 100),
        );
        this.onGizmoTranslatedHipsY?.(clampedY);
        // Keep X/Z locked to Hips world X/Z during vertical drag
        this.characterStageGroup.updateMatrixWorld(true);
        const liveWorldPos = boundBone.node.getWorldPosition(this.scratchTargetBoneWorldPosition);
        this.gizmoProxy.position.x = liveWorldPos.x;
        this.gizmoProxy.position.z = liveWorldPos.z;
        return;
      }

      // Rotate mode: extract desired world quaternion from detached gizmoProxy -> solve active layer Euler
      this.characterStageGroup.updateMatrixWorld(true);
      this.scratchTargetBoneWorld
        .copy(this.gizmoProxy.quaternion)
        .multiply(boundBone.bindWorldQuat)
        .normalize();

      const solved = this.boneFixer.solveActiveLayerEulerFromWorldQuat(
        boundBone.key,
        this.scratchTargetBoneWorld,
        this.getCurrentFloatFrame(),
      );
      if (solved) {
        this.onGizmoRotatedBone?.(boundBone.key, solved);
      }
    });

    dom.addEventListener(
      'pointermove',
      (e) => {
        const pickingActive =
          (e.ctrlKey || this.ctrlKeyHeld || this.gizmoPickerPinned) &&
          !this.transformControls.dragging;

        if (!pickingActive || !this.jointPickerOverlay) {
          if (this.hoveredJointKey !== null) {
            this.hoveredJointKey = null;
            dom.style.cursor = '';
            this.onJointHover?.(null);
            this.syncStageHelpers();
          }
          return;
        }

        if (this.ctrlKeyHeld !== e.ctrlKey && e.ctrlKey) {
          this.setCtrlKeyHeld(true);
        }

        const rect = dom.getBoundingClientRect();
        const hit = this.jointPickerOverlay.pickJointAtScreen(
          e.clientX - rect.left,
          e.clientY - rect.top,
          rect.width,
          rect.height,
          this.camera,
        );

        const nextKey = hit?.key ?? null;
        if (nextKey !== this.hoveredJointKey) {
          this.hoveredJointKey = nextKey;
          this.syncStageHelpers();
        }

        if (hit && this.transformControls.axis === null) {
          dom.style.cursor = 'pointer';
          this.onJointHover?.({
            boneKey: hit.key,
            label: hit.label,
            clientX: e.clientX,
            clientY: e.clientY,
          });
        } else {
          dom.style.cursor = '';
          this.onJointHover?.(null);
        }
      },
      sig,
    );

    dom.addEventListener(
      'pointerleave',
      () => {
        if (this.hoveredJointKey !== null) {
          this.hoveredJointKey = null;
          dom.style.cursor = '';
          this.onJointHover?.(null);
          this.syncStageHelpers();
        }
      },
      sig,
    );

    dom.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 || !this.jointPickerOverlay) return;
        // Let TransformControls handle ring dragging when cursor is on an X/Y/Z axis ring
        if (this.transformControls.axis !== null || this.transformControls.dragging) {
          return;
        }

        const isPickAttempt = e.ctrlKey || this.ctrlKeyHeld || this.gizmoPickerPinned;
        if (!isPickAttempt) return;

        const rect = dom.getBoundingClientRect();
        const hit = this.jointPickerOverlay.pickJointAtScreen(
          e.clientX - rect.left,
          e.clientY - rect.top,
          rect.width,
          rect.height,
          this.camera,
        );

        if (hit) {
          e.stopPropagation();
          this.selectGizmoBone(hit.key, true);
        } else if (e.ctrlKey || this.ctrlKeyHeld) {
          // Ctrl + Click on empty space dismisses the active gizmo
          this.selectGizmoBone(null, true);
        }
      },
      sig,
    );
  }

  private readonly scratchTargetBoneWorldPosition = new THREE.Vector3();

  public setCtrlKeyHeld(held: boolean): void {
    if (this.ctrlKeyHeld === held) return;
    this.ctrlKeyHeld = held;
    if (!held && !this.gizmoPickerPinned) {
      this.hoveredJointKey = null;
      this.renderer.domElement.style.cursor = '';
      this.onJointHover?.(null);
    }
    this.updateJointDotsVisibility();
  }

  public setGizmoPickerPinned(pinned: boolean): void {
    this.gizmoPickerPinned = pinned;
    if (!pinned && !this.ctrlKeyHeld) {
      this.hoveredJointKey = null;
      this.renderer.domElement.style.cursor = '';
      this.onJointHover?.(null);
    }
    this.updateJointDotsVisibility();
  }

  public isGizmoPickerPinned(): boolean {
    return this.gizmoPickerPinned;
  }

  private updateJointDotsVisibility(): void {
    if (!this.jointPickerOverlay) return;
    const showDots = this.ctrlKeyHeld || this.gizmoPickerPinned;
    this.jointPickerOverlay.mesh.visible = showDots;
    if (showDots) {
      this.characterStageGroup.updateMatrixWorld(true);
      this.jointPickerOverlay.update(
        this.boneFixer,
        this.hoveredJointKey,
        this.selectedGizmoBoneKey,
      );
    }
  }

  public getSelectedGizmoBoneKey(): string | null {
    return this.selectedGizmoBoneKey;
  }

  public selectGizmoBone(boneKey: string | null, emitCallback = true): void {
    const binding = this.boneFixer.getRigBinding();
    if (!boneKey || !binding) {
      this.selectedGizmoBoneKey = null;
      this.transformControls.detach();
      this.updateJointDotsVisibility();
      if (emitCallback) {
        this.onBoneSelectedFromGizmo?.(null, null);
      }
      return;
    }

    const bound =
      binding.bonesByKey.get(boneKey) ??
      binding.bonesByRawName.get(boneKey);
    if (!bound) {
      this.selectedGizmoBoneKey = null;
      this.transformControls.detach();
      if (emitCallback) {
        this.onBoneSelectedFromGizmo?.(null, null);
      }
      return;
    }

    this.selectedGizmoBoneKey = bound.key;
    this.skinWeightDoctor.setActiveBoneKey(bound.key);
    // Reset to rotate mode whenever switching to any non-Hips bone
    if (bound.key !== 'hips' || this.transformControls.getMode() !== 'translate') {
      this.setGizmoTransformMode('rotate');
    }

    this.characterStageGroup.updateMatrixWorld(true);
    this.syncGizmoProxyToSelectedBone();
    this.transformControls.attach(this.gizmoProxy);
    this.updateJointDotsVisibility();

    if (emitCallback) {
      this.onBoneSelectedFromGizmo?.(bound.key, bound.label);
    }
  }

  public setGizmoTransformMode(mode: 'rotate' | 'translate'): void {
    if (mode === 'translate' && this.selectedGizmoBoneKey === 'hips') {
      this.transformControls.setMode('translate');
      this.transformControls.setSpace('world');
      this.transformControls.showX = false;
      this.transformControls.showY = true;
      this.transformControls.showZ = false;
    } else {
      this.transformControls.setMode('rotate');
      this.transformControls.setSpace('local');
      this.transformControls.showX = true;
      this.transformControls.showY = true;
      this.transformControls.showZ = true;
    }
  }

  private syncGizmoProxyToSelectedBone(): void {
    if (this.transformControls.dragging || !this.selectedGizmoBoneKey) return;
    const binding = this.boneFixer.getRigBinding();
    const bound = binding?.bonesByKey.get(this.selectedGizmoBoneKey);
    if (!bound) return;

    bound.node.getWorldPosition(this.gizmoProxy.position);
    bound.node.getWorldQuaternion(this.scratchGizmoQuat);
    this.gizmoProxy.quaternion
      .copy(this.scratchGizmoQuat)
      .multiply(bound.bindWorldQuatInv)
      .normalize();
    this.gizmoProxy.updateMatrixWorld(true);
  }

  public togglePlayPause(): boolean {
    if (this.activeAction && !this.liveState.loopEnabled && !this.liveState.isPlaying) {
      const dur = this.activeClip?.duration ?? 0;
      if (dur > 0 && this.activeAction.time >= dur - 1e-4) {
        this.boneFixer.undoLastAppliedOffsets();
        this.activeAction.reset();
        this.activeAction.play();
      }
    }
    this.liveState.isPlaying = !this.liveState.isPlaying;
    this.emitPlaybackSnapshot();
    return this.liveState.isPlaying;
  }

  public setPlaying(playing: boolean): void {
    this.liveState.isPlaying = playing;
    this.emitPlaybackSnapshot();
  }

  public getIsPlaying(): boolean {
    return this.liveState.isPlaying;
  }

  public setPlaybackSpeed(speed: number): void {
    this.liveState.playbackSpeed = Math.max(0.05, Math.min(4.0, speed));
  }

  public getPlaybackSpeed(): number {
    return this.liveState.playbackSpeed;
  }

  public setLoopEnabled(loop: boolean): void {
    this.liveState.loopEnabled = loop;
    if (this.activeAction) {
      this.activeAction.setLoop(
        loop ? THREE.LoopRepeat : THREE.LoopOnce,
        loop ? Infinity : 1,
      );
      this.activeAction.clampWhenFinished = !loop;
    }
  }

  public seekTime(timeSec: number, pausePlayback = false): void {
    if (!this.mixer || !this.activeAction || !this.activeClip) return;
    if (pausePlayback) this.liveState.isPlaying = false;

    const dur = Math.max(0, this.activeClip.duration);
    const clamped = Math.max(0, Math.min(dur, timeSec));
    this.boneFixer.undoLastAppliedOffsets();
    this.activeAction.paused = false;
    this.activeAction.time = clamped;
    this.mixer.update(0);
    this.boneFixer.applyPostMixerOffsets(
      this.liveState.inPlaceEnabled,
      this.getCurrentFloatFrame(),
    );
    this.syncStageHelpers();
    this.emitPlaybackSnapshot();
  }

  public seekToFrame(frameIndex: number, pausePlayback = true): void {
    if (!this.activeClip || this.activeClip.duration <= 0) return;
    const fps = Math.max(1, this.activeClipFps);
    const targetSec = Math.max(0, Math.min(this.activeClip.duration, frameIndex / fps));
    this.seekTime(targetSec, pausePlayback);
  }

  public stepFrames(deltaFrames: number): void {
    if (!this.activeAction || !this.activeClip) return;
    this.liveState.isPlaying = false;
    const dur = Math.max(0, this.activeClip.duration);
    if (dur <= 0) return;

    const frameDt = 1 / Math.max(1, this.activeClipFps);
    let nextTime = this.activeAction.time + deltaFrames * frameDt;
    if (this.liveState.loopEnabled) {
      nextTime = ((nextTime % dur) + dur) % dur;
    } else {
      nextTime = Math.max(0, Math.min(dur, nextTime));
    }
    this.seekTime(nextTime, true);
  }

  public getCurrentTime(): number {
    const dur = this.activeClip?.duration ?? 0;
    if (!this.activeAction || dur <= 0) return 0;
    const raw = this.activeAction.time;
    if (!this.liveState.loopEnabled) {
      return Math.max(0, Math.min(dur, raw));
    }
    if (raw >= dur && Math.abs(raw % dur) < 1e-6) {
      return dur;
    }
    return ((raw % dur) + dur) % dur;
  }

  public getNormalizedTime(): number {
    if (!this.activeAction || !this.activeClip || this.activeClip.duration <= 0) return 0;
    return this.getCurrentTime() / this.activeClip.duration;
  }

  public setWireframe(enabled: boolean): void {
    this.liveState.wireframeEnabled = enabled;
    this.skinWeightDoctor.setWireframeState(enabled);
    this.applyWireframeToRig();
  }

  public setWeightXRayEnabled(enabled: boolean): void {
    this.skinWeightDoctor.setXRayEnabled(enabled);
  }

  public toggleWeightXRay(): boolean {
    return this.skinWeightDoctor.toggleXRay();
  }

  public isWeightXRayEnabled(): boolean {
    return this.skinWeightDoctor.isXRayEnabled();
  }

  private applyWireframeToRig(): void {
    if (!this.activeModelRoot) return;
    this.activeModelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (m && 'wireframe' in m) {
          (m as THREE.MeshStandardMaterial).wireframe = this.liveState.wireframeEnabled;
        }
      }
    });
  }

  public setSkeletonVisible(visible: boolean): void {
    this.liveState.skeletonVisible = visible;
    this.rebuildSkeletonOverlay();
  }

  private rebuildSkeletonOverlay(): void {
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
      this.skeletonHelper = null;
    }
    if (this.xrayRigOverlay) {
      this.scene.remove(this.xrayRigOverlay.group);
      this.xrayRigOverlay.dispose();
      this.xrayRigOverlay = null;
    }

    if (!this.liveState.skeletonVisible || !this.activeModelRoot) return;

    // Check if activeModelRoot has native THREE.Bone instances for SkeletonHelper
    let nativeBoneCount = 0;
    this.activeModelRoot.traverse((o) => {
      if ((o as THREE.Bone).isBone) nativeBoneCount += 1;
    });

    if (nativeBoneCount >= 2) {
      const helper = new THREE.SkeletonHelper(this.activeModelRoot);
      const mat = helper.material as THREE.LineBasicMaterial;
      mat.depthTest = false;
      mat.depthWrite = false;
      mat.transparent = true;
      mat.opacity = 0.92;
      helper.renderOrder = 999;
      this.skeletonHelper = helper;
      this.scene.add(helper);
    }

    // Also attach lightweight instanced X-ray joint markers (works on both Bone & Object3D rigs!)
    if (this.activeHasMeshes || nativeBoneCount < 2) {
      this.xrayRigOverlay = new ProceduralRigVisualizer(this.activeModelRoot, true);
      this.scene.add(this.xrayRigOverlay.group);
    }
  }

  public setGroundSnap(enabled: boolean): void {
    this.liveState.groundSnapEnabled = enabled;
    this.applyConstantGroundOffset();
    this.syncStageHelpers();
  }

  private emitPlaybackSnapshot(): void {
    if (!this.onPlaybackUpdate) return;
    const duration = this.activeClip?.duration ?? 0;
    const currentTime = this.getCurrentTime();
    const fps = this.activeClipFps;
    const totalFrames = duration > 0 ? Math.max(1, Math.round(duration * fps)) : 0;
    const currentFrame =
      duration > 0 ? Math.min(totalFrames, Math.round(currentTime * fps)) : 0;

    this.onPlaybackUpdate({
      currentTime,
      duration,
      currentFrame,
      totalFrames,
      fps,
      isPlaying: this.liveState.isPlaying,
    });
  }

  private handleResize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.renderer.render(this.scene, this.camera);
  }

  private animate = (now: number): void => {
    if (this.isDisposed) {
      this.rafId = 0;
      return;
    }
    this.rafId = requestAnimationFrame(this.animate);
    this.frameToken += 1;

    const dt = Math.min(0.05, Math.max(0, (now - this.lastTimestamp) * 0.001));
    this.lastTimestamp = now;

    // Smooth camera preset tween
    if (this.camAnimElapsed >= 0) {
      this.camAnimElapsed += dt;
      const u = Math.min(1, this.camAnimElapsed / this.camAnimDuration);
      const ease = 1 - (1 - u) * (1 - u) * (1 - u);
      this.camera.position.lerpVectors(this.camStartPos, this.camEndPos, ease);
      this.controls.target.lerpVectors(this.camStartTarget, this.camEndTarget, ease);
      if (u >= 1) this.camAnimElapsed = -1;
    }

    this.controls.update();

    if (
      this.mixer &&
      this.activeAction &&
      this.activeClip &&
      this.liveState.isPlaying &&
      this.lastMixedFrameToken !== this.frameToken
    ) {
      this.lastMixedFrameToken = this.frameToken;

      // Zero-op when sliders are 0; reverts only last frame's additive delta when sliders != 0
      this.boneFixer.undoLastAppliedOffsets();
      this.mixer.update(dt * this.liveState.playbackSpeed);

      if (
        !this.liveState.loopEnabled &&
        this.activeClip.duration > 0 &&
        this.activeAction.time >= this.activeClip.duration - 1e-4
      ) {
        this.liveState.isPlaying = false;
      }

      // Zero-op when sliders are 0 or "Orijinal" mode is active
      this.boneFixer.applyPostMixerOffsets(
        this.liveState.inPlaceEnabled,
        this.getCurrentFloatFrame(),
      );
      this.syncStageHelpers();
      this.emitPlaybackSnapshot();
    }

    if (this.propMixer && this.propAction && this.propAnimPlaying) {
      this.propMixer.update(dt * this.liveState.playbackSpeed);
    }

    this.renderer.render(this.scene, this.camera);

    // Lightweight FPS counter (updates UI every 0.4s)
    this.fpsFrames += 1;
    this.fpsAccumSec += dt;
    if (this.fpsAccumSec >= 0.4) {
      const fps = Math.round(this.fpsFrames / this.fpsAccumSec);
      this.fpsFrames = 0;
      this.fpsAccumSec = 0;
      this.onFpsUpdate?.(fps);
    }
  };

  // ================= REFERENCE PROP GUIDE (ISOLATED STAGE GROUP — NEVER EXPORTED) =================

  public getReferencePropInfo(): ReferencePropInfo {
    return {
      loaded: this.propModelRoot !== null,
      fileName: this.propFileName,
      visible: this.referencePropGroup.visible,
      opacity: this.propOpacity,
      transform: { ...this.propTransform },
      hasSaddleAnchor: this.propSaddleAnchorNode !== null,
      saddleAnchorName: this.propSaddleAnchorNode?.name || null,
      clipNames: this.propAnimations.map((c) => c.name),
      activeClipIndex: this.propActiveClipIndex,
      isAnimPlaying: this.propAnimPlaying,
    };
  }

  private findSaddleAnchorNode(root: THREE.Object3D): THREE.Object3D | null {
    let exactMatch: THREE.Object3D | null = null;
    let leafMatch: THREE.Object3D | null = null;
    let fuzzyMatch: THREE.Object3D | null = null;

    root.traverse((obj) => {
      if (exactMatch || !obj.name) return;
      const trimmedLower = obj.name.trim().toLowerCase();
      if (trimmedLower === 'saddle_anchor') {
        exactMatch = obj;
        return;
      }
      const leafLower = extractLeafNodeName(obj.name)
        .replace(/\.\d{3}$/, '')
        .trim()
        .toLowerCase();
      if (!leafMatch && leafLower === 'saddle_anchor') {
        leafMatch = obj;
        return;
      }
      const compact = leafLower.replace(/[^a-z0-9]/g, '');
      if (!fuzzyMatch && compact === 'saddleanchor') {
        fuzzyMatch = obj;
      }
    });

    return exactMatch ?? leafMatch ?? fuzzyMatch;
  }

  public async loadReferenceProp(input: File | File[]): Promise<ReferencePropInfo> {
    const files = Array.isArray(input) ? input : [input];
    const primaryFile = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
    if (!primaryFile) {
      throw new Error('Invalid reference prop format (.glb or .gltf expected).');
    }

    const token = ++this.propLoadToken;
    const tempBlobUrls: string[] = [];
    const companionMap = new Map<string, string>();

    for (const f of files) {
      const url = URL.createObjectURL(f);
      tempBlobUrls.push(url);
      companionMap.set(f.name.toLowerCase(), url);
    }
    const primaryUrl = companionMap.get(primaryFile.name.toLowerCase())!;

    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      if (
        url.startsWith('blob:') ||
        url.startsWith('data:') ||
        url.startsWith('http://') ||
        url.startsWith('https://') ||
        url.startsWith('/api/')
      ) {
        return url;
      }
      const cleanPath = decodeURIComponent(url.split('?')[0] ?? url);
      const baseName = (cleanPath.split(/[\\/]/).pop() ?? cleanPath).toLowerCase();
      const companion = companionMap.get(baseName);
      if (companion) return companion;
      if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(baseName)) {
        return PROP_FALLBACK_WHITE_PIXEL_URI;
      }
      return url;
    });

    let gltf: Awaited<ReturnType<GLTFLoader['loadAsync']>>;
    try {
      const loader = new GLTFLoader(manager);
      gltf = await loader.loadAsync(primaryUrl);
    } catch (err) {
      for (const u of tempBlobUrls) URL.revokeObjectURL(u);
      throw err;
    }

    if (token !== this.propLoadToken || this.isDisposed) {
      for (const u of tempBlobUrls) URL.revokeObjectURL(u);
      return this.getReferencePropInfo();
    }

    this.disposeReferencePropInternal();

    const propRoot = gltf.scene || (gltf.scenes && gltf.scenes[0]) || new THREE.Group();
    propRoot.name = propRoot.name || '__ReferencePropModel';
    this.propBlobUrls = tempBlobUrls;
    this.propFileName = primaryFile.name;
    this.propModelRoot = propRoot;

    // Clone & sanitize materials on prop meshes and capture pristine transparency state for live opacity slider
    const seenMaterials = new Set<THREE.Material>();
    propRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;

      const cloneAndSanitizeMat = (srcMat: THREE.Material): THREE.Material => {
        const mat = srcMat.clone();
        const std = mat as THREE.MeshStandardMaterial & THREE.MeshPhongMaterial;
        if ('shininess' in std && typeof std.shininess === 'number') {
          std.shininess = Math.min(std.shininess, 35);
        }
        if ('roughness' in std && typeof std.roughness === 'number') {
          std.roughness = Math.max(0.22, std.roughness);
        }
        if ('metalness' in std && typeof std.metalness === 'number') {
          std.metalness = Math.min(0.85, std.metalness);
        }
        mat.needsUpdate = true;

        if (!seenMaterials.has(mat)) {
          seenMaterials.add(mat);
          this.propMaterialStates.push({
            material: mat,
            origTransparent: mat.transparent,
            origOpacity: mat.opacity,
            origDepthWrite: mat.depthWrite,
          });
        }
        return mat;
      };

      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map(cloneAndSanitizeMat);
      } else if (mesh.material) {
        mesh.material = cloneAndSanitizeMat(mesh.material);
      } else {
        const fallback = new THREE.MeshStandardMaterial({
          color: 0x94a3b8,
          roughness: 0.65,
          metalness: 0.1,
        });
        mesh.material = fallback;
        seenMaterials.add(fallback);
        this.propMaterialStates.push({
          material: fallback,
          origTransparent: false,
          origOpacity: 1.0,
          origDepthWrite: true,
        });
      }
    });

    this.propSaddleAnchorNode = this.findSaddleAnchorNode(propRoot);

    const baseStem = primaryFile.name.replace(/\.(glb|gltf)$/i, '') || 'Prop';
    const rawClips = gltf.animations ?? [];
    this.propAnimations = rawClips.map((rawClip, idx) => {
      const clip = rawClip.clone();
      clip.name =
        rawClip.name && rawClip.name.trim().length > 0
          ? rawClip.name.trim()
          : rawClips.length === 1
            ? baseStem
            : `${baseStem} #${idx + 1}`;
      for (let t = 0; t < clip.tracks.length; t++) {
        const tr = clip.tracks[t];
        if (
          tr instanceof THREE.QuaternionKeyframeTrack ||
          tr.name.endsWith('.quaternion')
        ) {
          enforceQuaternionTrackContinuity(tr as THREE.QuaternionKeyframeTrack);
        }
      }
      if (clip.duration <= 0) clip.resetDuration();
      return clip;
    });

    // Prefer an 'Idle' clip by default if embedded animations exist, posed cleanly at frame 0 (paused)
    const idleIdx = this.propAnimations.findIndex((c) => /idle/i.test(c.name));
    this.propActiveClipIndex = idleIdx >= 0 ? idleIdx : 0;
    this.propAnimPlaying = false;

    this.referencePropGroup.visible = true;
    this.propTransform = { x: 0, y: 0, z: 0, rotYDeg: 0, scale: 1.0 };
    this.referencePropGroup.add(propRoot);
    this.applyReferencePropTransformInternal();
    this.applyReferencePropOpacityInternal();

    if (this.propAnimations.length > 0) {
      this.propMixer = new THREE.AnimationMixer(propRoot);
      this.mountActivePropClipAtFrameZero();
    }

    this.referencePropGroup.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.camera);
    return this.getReferencePropInfo();
  }

  private mountActivePropClipAtFrameZero(): void {
    if (!this.propMixer || !this.propModelRoot || this.propAnimations.length === 0) {
      return;
    }
    if (this.propAction) {
      this.propAction.stop();
      this.propMixer.uncacheAction(this.propAction.getClip(), this.propModelRoot);
      this.propAction = null;
    }
    this.propMixer.stopAllAction();

    const idx = Math.max(
      0,
      Math.min(this.propActiveClipIndex, this.propAnimations.length - 1),
    );
    this.propActiveClipIndex = idx;
    const clip = this.propAnimations[idx];
    const action = this.propMixer.clipAction(clip);
    action.reset();
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.enabled = true;
    action.paused = false;
    action.setEffectiveWeight(1);
    action.setEffectiveTimeScale(1);
    action.play();
    action.time = 0;
    this.propMixer.setTime(0);
    this.propMixer.update(0);
    this.propAction = action;
  }

  public removeReferenceProp(): ReferencePropInfo {
    this.propLoadToken += 1;
    this.disposeReferencePropInternal();
    this.referencePropGroup.visible = true;
    this.renderer.render(this.scene, this.camera);
    return this.getReferencePropInfo();
  }

  private disposeReferencePropInternal(): void {
    if (this.propMixer) {
      this.propMixer.stopAllAction();
      if (this.propModelRoot) {
        this.propMixer.uncacheRoot(this.propModelRoot);
      }
      this.propMixer = null;
    }
    this.propAction = null;
    this.propAnimations = [];
    this.propActiveClipIndex = 0;
    this.propAnimPlaying = false;
    this.propSaddleAnchorNode = null;
    this.propFileName = '';
    this.propMaterialStates = [];

    if (this.propModelRoot) {
      this.referencePropGroup.remove(this.propModelRoot);
      const disposedGeos = new Set<THREE.BufferGeometry>();
      const disposedMats = new Set<THREE.Material>();
      const disposedTexs = new Set<THREE.Texture>();

      this.propModelRoot.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        const mats = Array.isArray(mesh.material)
          ? mesh.material
          : mesh.material
            ? [mesh.material]
            : [];
        for (const mat of mats) {
          if (!mat || disposedMats.has(mat)) continue;
          disposedMats.add(mat);
          const rec = mat as unknown as Record<string, unknown>;
          for (const val of Object.values(rec)) {
            const tex = val as THREE.Texture | null | undefined;
            if (tex && tex.isTexture && !disposedTexs.has(tex)) {
              disposedTexs.add(tex);
              tex.dispose();
            }
          }
          mat.dispose();
        }
      });
      this.propModelRoot = null;
    }

    while (this.referencePropGroup.children.length > 0) {
      this.referencePropGroup.remove(this.referencePropGroup.children[0]);
    }

    for (const url of this.propBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.propBlobUrls = [];
  }

  public setReferencePropVisible(visible: boolean): boolean {
    this.referencePropGroup.visible = visible;
    this.renderer.render(this.scene, this.camera);
    return this.referencePropGroup.visible;
  }

  public toggleReferencePropVisible(): boolean {
    return this.setReferencePropVisible(!this.referencePropGroup.visible);
  }

  public setReferencePropTransform(
    partial: Partial<ReferencePropTransform>,
  ): ReferencePropTransform {
    if (partial.x !== undefined && Number.isFinite(partial.x)) {
      this.propTransform.x = Math.max(-50, Math.min(50, partial.x));
    }
    if (partial.y !== undefined && Number.isFinite(partial.y)) {
      this.propTransform.y = Math.max(-50, Math.min(50, partial.y));
    }
    if (partial.z !== undefined && Number.isFinite(partial.z)) {
      this.propTransform.z = Math.max(-50, Math.min(50, partial.z));
    }
    if (partial.rotYDeg !== undefined && Number.isFinite(partial.rotYDeg)) {
      let deg = partial.rotYDeg;
      while (deg > 180) deg -= 360;
      while (deg < -180) deg += 360;
      this.propTransform.rotYDeg = Object.is(deg, -0) ? 0 : deg;
    }
    if (partial.scale !== undefined && Number.isFinite(partial.scale)) {
      this.propTransform.scale = Math.max(0.1, Math.min(3.0, partial.scale));
    }

    this.applyReferencePropTransformInternal();
    this.renderer.render(this.scene, this.camera);
    return { ...this.propTransform };
  }

  public rotateReferencePropY90(): ReferencePropTransform {
    let nextRot = Math.round((this.propTransform.rotYDeg + 90) * 10) / 10;
    while (nextRot > 180) nextRot -= 360;
    while (nextRot < -180) nextRot += 360;
    return this.setReferencePropTransform({ rotYDeg: nextRot });
  }

  public resetReferencePropTransform(): ReferencePropTransform {
    this.propTransform = { x: 0, y: 0, z: 0, rotYDeg: 0, scale: 1.0 };
    this.applyReferencePropTransformInternal();
    this.renderer.render(this.scene, this.camera);
    return { ...this.propTransform };
  }

  private applyReferencePropTransformInternal(): void {
    const { x, y, z, rotYDeg, scale } = this.propTransform;
    this.referencePropGroup.position.set(x, y, z);
    this.referencePropGroup.rotation.set(0, (rotYDeg * Math.PI) / 180, 0);
    this.referencePropGroup.scale.setScalar(scale);
    this.referencePropGroup.updateMatrixWorld(true);
  }

  public setReferencePropOpacity(opacity: number): number {
    if (!Number.isFinite(opacity)) return this.propOpacity;
    this.propOpacity = Math.max(0.2, Math.min(1.0, Math.round(opacity * 100) / 100));
    this.applyReferencePropOpacityInternal();
    this.renderer.render(this.scene, this.camera);
    return this.propOpacity;
  }

  private applyReferencePropOpacityInternal(): void {
    const semiTransparent = this.propOpacity < 0.999;
    for (const entry of this.propMaterialStates) {
      const mat = entry.material;
      const nextTransparent = semiTransparent ? true : entry.origTransparent;
      const nextDepthWrite = semiTransparent ? false : entry.origDepthWrite;
      const nextOpacity = semiTransparent
        ? entry.origOpacity * this.propOpacity
        : entry.origOpacity;

      const modeChanged =
        mat.transparent !== nextTransparent || mat.depthWrite !== nextDepthWrite;
      mat.transparent = nextTransparent;
      mat.depthWrite = nextDepthWrite;
      mat.opacity = nextOpacity;
      if (modeChanged) {
        mat.needsUpdate = true;
      }
    }
  }

  /**
   * Aligns `referencePropGroup.position` `(X, Y, Z)` so the prop's `saddle_anchor` node sits directly
   * underneath the active character's pelvis/hips WITHOUT moving the character a single millimeter
   * (keeping the character root pristine at the origin for clean `.glb` export).
   */
  public alignReferencePropSaddleToPelvis(): {
    ok: boolean;
    reason?: 'no_prop' | 'no_anchor' | 'no_character';
    transform?: ReferencePropTransform;
    anchorName?: string;
  } {
    if (!this.propModelRoot) {
      return { ok: false, reason: 'no_prop' };
    }
    if (!this.propSaddleAnchorNode) {
      return { ok: false, reason: 'no_anchor' };
    }
    if (!this.activeModelRoot) {
      return { ok: false, reason: 'no_character' };
    }

    this.characterStageGroup.updateMatrixWorld(true);
    this.referencePropGroup.updateMatrixWorld(true);

    const binding = this.boneFixer.getRigBinding();
    let hipsNode: THREE.Object3D | null =
      binding?.hips?.bone.node ?? binding?.bonesByKey.get('hips')?.node ?? null;
    let leftUpLegNode: THREE.Object3D | null =
      binding?.bonesByKey.get('leftupleg')?.node ?? null;
    let rightUpLegNode: THREE.Object3D | null =
      binding?.bonesByKey.get('rightupleg')?.node ?? null;

    if (!hipsNode) {
      this.activeModelRoot.traverse((obj) => {
        if (obj === this.activeModelRoot || (obj as THREE.Mesh).isMesh) return;
        const k = normalizeBoneKey(obj.name);
        if (!hipsNode && (k === 'hips' || k === 'spine')) hipsNode = obj;
        if (!leftUpLegNode && k === 'leftupleg') leftUpLegNode = obj;
        if (!rightUpLegNode && k === 'rightupleg') rightUpLegNode = obj;
      });
    }

    const targetWorld = new THREE.Vector3();
    if (hipsNode) {
      hipsNode.getWorldPosition(targetWorld);
      // When rig places Hips at waist/belt slightly above LeftUpLeg/RightUpLeg hip sockets (e.g. Mixamo),
      // seat the saddle directly under the lower pelvis / hip-socket plane so it doesn't bury into the torso.
      if (leftUpLegNode && rightUpLegNode) {
        const pL = leftUpLegNode.getWorldPosition(new THREE.Vector3());
        const pR = rightUpLegNode.getWorldPosition(new THREE.Vector3());
        const midHipSocketY = (pL.y + pR.y) * 0.5;
        const drop = targetWorld.y - midHipSocketY;
        if (drop > 0 && drop <= 0.14) {
          targetWorld.y = midHipSocketY;
        }
      }
    } else {
      const charBounds = this.computeRigWorldBounds(
        this.activeModelRoot,
        this.activeHasMeshes,
      );
      targetWorld.set(
        (charBounds.min.x + charBounds.max.x) * 0.5,
        charBounds.min.y + (charBounds.max.y - charBounds.min.y) * 0.53,
        (charBounds.min.z + charBounds.max.z) * 0.5,
      );
    }

    const anchorWorld = this.propSaddleAnchorNode.getWorldPosition(
      new THREE.Vector3(),
    );
    const deltaX = targetWorld.x - anchorWorld.x;
    const deltaY = targetWorld.y - anchorWorld.y;
    const deltaZ = targetWorld.z - anchorWorld.z;

    const roundMm = (v: number): number => {
      const r = Math.round(v * 1000) / 1000;
      return Object.is(r, -0) ? 0 : r;
    };

    const nextTransform = this.setReferencePropTransform({
      x: roundMm(this.propTransform.x + deltaX),
      y: roundMm(this.propTransform.y + deltaY),
      z: roundMm(this.propTransform.z + deltaZ),
    });

    return {
      ok: true,
      transform: nextTransform,
      anchorName: this.propSaddleAnchorNode.name || 'saddle_anchor',
    };
  }

  public setReferencePropAnimPlaying(playing: boolean): boolean {
    if (this.propAnimations.length === 0 || !this.propMixer) {
      this.propAnimPlaying = false;
      return false;
    }
    this.propAnimPlaying = playing;
    return this.propAnimPlaying;
  }

  public toggleReferencePropAnimPlaying(): boolean {
    return this.setReferencePropAnimPlaying(!this.propAnimPlaying);
  }

  public setReferencePropClipIndex(clipIndex: number): ReferencePropInfo {
    if (this.propAnimations.length === 0) {
      return this.getReferencePropInfo();
    }
    const clamped = Math.max(
      0,
      Math.min(clipIndex, this.propAnimations.length - 1),
    );
    if (clamped !== this.propActiveClipIndex || !this.propAction) {
      this.propActiveClipIndex = clamped;
      this.mountActivePropClipAtFrameZero();
      this.referencePropGroup.updateMatrixWorld(true);
      this.renderer.render(this.scene, this.camera);
    }
    return this.getReferencePropInfo();
  }

  public dispose(): void {
    this.isDisposed = true;
    this.pointerAbort.abort();
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.resizeObserver.disconnect();
    this.disposeReferencePropInternal();
    this.clearStageRig();
    this.frontAxisTexture?.dispose();
    this.frontAxisTexture = null;
    this.frontAxisCanvas = null;
    this.scene.remove(this.transformControls.getHelper());
    this.transformControls.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
