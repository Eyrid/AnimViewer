import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { ClipDescriptor, ScannedFileEntry } from '../types';
import {
  captureSkeletonProxy,
  enforceQuaternionTrackContinuity,
  type SkeletonProxy,
} from '../retarget/SmartRetargeter';

// 1x1 neutral white PNG data URI so FBX files with broken external artist hard-drive texture paths
// never spam 404 errors or turn meshes pitch black, while preserving material diffuse colors.
const FALLBACK_WHITE_PIXEL_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0eQAAAAASUVORK5CYII=';

export interface LoadedAssetBundle {
  entry: ScannedFileEntry;
  templateScene: THREE.Object3D;
  animations: THREE.AnimationClip[];
  clipDescriptors: ClipDescriptor[];
  skeletonProxy: SkeletonProxy;
  hasMeshes: boolean;
  isPreBakedClip: boolean;
}

function hasAnimViewerBakedMarker(root: THREE.Object3D): boolean {
  let found = Boolean(root.userData?.animViewerBaked);
  if (found) return true;
  root.traverse((obj) => {
    if (!found && obj.userData?.animViewerBaked) {
      found = true;
    }
  });
  return found;
}

const STANDARD_FPS = [24, 25, 30, 48, 50, 60, 120];

function inferClipFps(clip: THREE.AnimationClip): number {
  const deltas: number[] = [];
  for (let t = 0; t < clip.tracks.length && deltas.length < 60; t++) {
    const times = clip.tracks[t].times;
    for (let i = 1; i < times.length && deltas.length < 60; i++) {
      const dt = times[i] - times[i - 1];
      if (dt > 0.004 && dt < 0.25) {
        deltas.push(dt);
      }
    }
  }
  if (deltas.length === 0) return 30;
  deltas.sort((a, b) => a - b);
  const medianDt = deltas[Math.floor(deltas.length * 0.5)];
  const rawFps = 1 / medianDt;

  for (const std of STANDARD_FPS) {
    if (Math.abs(rawFps - std) / std <= 0.07) {
      return std;
    }
  }
  return Math.max(12, Math.min(120, Math.round(rawFps)));
}

function sanitizeMaterialsForStudio(root: THREE.Object3D): boolean {
  let hasMeshes = false;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    hasMeshes = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // Prevent skinned meshes with offset bounds from popping out

    const fixMat = (mat: THREE.Material): THREE.Material => {
      // Ensure FBX MeshPhongMaterial / MeshLambertMaterial / MeshStandardMaterial renders cleanly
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
      return mat;
    };

    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(fixMat);
    } else if (mesh.material) {
      mesh.material = fixMat(mesh.material);
    } else {
      mesh.material = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.65,
        metalness: 0.1,
      });
    }
  });
  return hasMeshes;
}

export class AssetLoader {
  private readonly gltfLoader: GLTFLoader;
  private readonly fbxLoader: FBXLoader;
  private readonly cache = new Map<string, LoadedAssetBundle>();
  private readonly inflight = new Map<string, Promise<LoadedAssetBundle>>();

  constructor() {
    this.gltfLoader = new GLTFLoader();

    const fbxManager = new THREE.LoadingManager();
    fbxManager.setURLModifier((url) => {
      if (
        url.startsWith('blob:') ||
        url.startsWith('data:') ||
        url.startsWith('/api/file?')
      ) {
        return url;
      }
      // Replace missing external texture paths embedded inside FBX files with clean 1x1 white pixel
      return FALLBACK_WHITE_PIXEL_URI;
    });
    this.fbxLoader = new FBXLoader(fbxManager);
  }

  public getCached(fileId: string): LoadedAssetBundle | undefined {
    return this.cache.get(fileId);
  }

  public clearCacheFor(fileId: string): void {
    this.cache.delete(fileId);
  }

  public async loadAsset(entry: ScannedFileEntry): Promise<LoadedAssetBundle> {
    const existing = this.cache.get(entry.id);
    if (existing) return existing;

    const pending = this.inflight.get(entry.id);
    if (pending) return pending;

    const promise = this.loadInternal(entry)
      .then((bundle) => {
        this.cache.set(entry.id, bundle);
        this.inflight.delete(entry.id);
        return bundle;
      })
      .catch((err) => {
        this.inflight.delete(entry.id);
        throw err;
      });

    this.inflight.set(entry.id, promise);
    return promise;
  }

  private resolveUrl(entry: ScannedFileEntry): string {
    if (entry.localBlobUrl) return entry.localBlobUrl;
    return `/api/file?path=${encodeURIComponent(entry.path)}`;
  }

  private async loadInternal(entry: ScannedFileEntry): Promise<LoadedAssetBundle> {
    const url = this.resolveUrl(entry);
    let templateScene: THREE.Object3D;
    let rawAnimations: THREE.AnimationClip[];

    if (entry.ext === '.glb') {
      const gltf = await this.gltfLoader.loadAsync(url);
      templateScene = gltf.scene || (gltf.scenes && gltf.scenes[0]) || new THREE.Group();
      rawAnimations = gltf.animations ?? [];
    } else {
      const fbxGroup = await this.fbxLoader.loadAsync(url);
      templateScene = fbxGroup;
      rawAnimations = fbxGroup.animations ?? [];
    }

    templateScene.updateMatrixWorld(true);
    const hasMeshes = sanitizeMaterialsForStudio(templateScene);
    const skeletonProxy = captureSkeletonProxy(templateScene);

    const baseName = entry.name.replace(/\.(glb|fbx)$/i, '');
    const animations: THREE.AnimationClip[] = [];
    const clipDescriptors: ClipDescriptor[] = [];

    for (let i = 0; i < rawAnimations.length; i++) {
      const rawClip = rawAnimations[i];
      const cleanName =
        rawClip.name && rawClip.name.trim().length > 0
          ? rawClip.name.trim()
          : rawAnimations.length === 1
            ? baseName
            : `${baseName} #${i + 1}`;

      const clip = rawClip.clone();
      clip.name = cleanName;
      for (let t = 0; t < clip.tracks.length; t++) {
        const tr = clip.tracks[t];
        if (tr instanceof THREE.QuaternionKeyframeTrack || tr.name.endsWith('.quaternion')) {
          enforceQuaternionTrackContinuity(tr as THREE.QuaternionKeyframeTrack);
        }
      }
      if (clip.duration <= 0) {
        clip.resetDuration();
      }
      const fps = inferClipFps(clip);
      const totalFrames = Math.max(1, Math.round(clip.duration * fps));

      animations.push(clip);
      clipDescriptors.push({
        index: i,
        name: cleanName,
        duration: clip.duration,
        fps,
        totalFrames,
        trackCount: clip.tracks.length,
      });
    }

    const isPreBakedClip =
      animations.length > 0 && hasAnimViewerBakedMarker(templateScene);

    return {
      entry,
      templateScene,
      animations,
      clipDescriptors,
      skeletonProxy,
      hasMeshes,
      isPreBakedClip,
    };
  }

  /** Creates an independent clone of a loaded asset's scene graph with isolated geometries, materials & skeletons. */
  public cloneSceneInstance(bundle: LoadedAssetBundle): THREE.Object3D {
    const cloned = SkeletonUtils.clone(bundle.templateScene);
    cloned.animations = [];
    cloned.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      if (mesh.geometry) {
        mesh.geometry = mesh.geometry.clone();
      }
      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map((m) => m.clone());
      } else if (mesh.material) {
        mesh.material = mesh.material.clone();
      }
    });
    cloned.updateMatrixWorld(true);
    return cloned;
  }
}
