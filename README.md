# AnimViewer — Browser-Based 3D Character & Animation Studio

A fast, rig-agnostic **3D Animation Retargeting, IK Adaptation, Mesh Repair & GLB Optimization Studio** built with **Vite + TypeScript + Three.js**.

Inspect, retarget, fix, and export `.glb` / `.fbx` animations on any humanoid rig directly in your browser at **60 FPS** — designed for game developers, technical artists, and AI-generated 3D character workflows (Tripo, Meshy, Mixamo, Mesh2Motion, Blender) without needing to open a heavy DCC suite.

<!-- Drop a royalty-free screenshot or Before/After GIF here (e.g. docs/preview.png) -->
<!-- ![AnimViewer Studio Preview](docs/preview.png) -->

---

## Key Features

### 1. Cross-Rig Retargeting & Spine Anti-Kink
- **Smart 3-DOF World-Space Delta Retargeting:** Normalizes Mixamo (`mixamorig:`), Blender/Rigify (`DEF-`, `ORG-`, `.L/.R`), Unreal/Mesh2Motion (`pelvis`, `clavicle_l`, `upperarm_l`), and custom skeletons with top-down rest-pose calibration.
- **Canonical Upright Spine Protection (Anti-Kink):** Prevents artificial chest hyper-extension / posture distortion caused by mismatched spine pivot angles between different rigs while preserving natural forward leans.
- **1-Click Comparison:** Toggle `Smart (Delta)` vs `Simple (Direct)`, `Before / After (B)`, or inspect the raw clip with `Show Native Skeleton`.

### 2. Proportion & 2-Bone IK Adaptation
- **Torso & Head Collision Capsules:** Pushes clipping arms/hands cleanly outside bulky, stylized, or armored torsos using analytic 2-Bone IK.
- **Foot Ground IK:** Locks feet to the floor plane during crouches, jumps, and ground-contact clips.
- **Joint Strain Limiter:** C1 `tanh` soft-clamp with balanced clavicle (shoulder) sharing to eliminate extreme shoulder/armpit pinching.

### 3. Live 2-Layer Bone Fixer & 3D Joint Gizmo
- **Interactive `Ctrl + Click` 3D Gizmo:** Pick any joint directly in the viewport via X-ray joint dots and rotate/move (`R` Rotate / `T` Move Y on Hips).
- **Stacked Global + Keyframe Layers:** Combine full-clip additive offsets with per-frame SLERP/Step keyframes (`K`, `[` / `]`), `±3f` anchor isolation, symmetric `Mirror (L/R)`, and single-slider **Fist Grip / Finger Curl**.

### 4. Skin Weight X-Ray & 3D Mesh Repair (Permanent `.glb` Fix)
Built specifically to rescue broken AI-generated or poorly skinned `.glb` characters:
- **Skin Weight X-Ray & Smoothing:** Visualize triangle stretch and cross-bleed (Torso ↔ Arm, Left ↔ Right) and smooth weights with UV-seam protection.
- **Adaptive Seam Weight Locking (`v2`):** Locks split UV/material seams and near-boundary T-junctions so wrists, hoodies, and joints don't tear open during animation.
- **UV-Safe 3D Hole Filling (`v2`):** Closes open mesh holes with outward-facing half-edge winding (`0` inverted normals) and dominant UV-island matching (zero texture-atlas color jumps).
- **Seam Normal Polish & Taubin Relax:** Welds smooth normals across seams (`< 65°`, preserving sharp design edges) and applies shrink-free local Taubin surface relaxation.
- **Double-Sided Material Toggle:** Optional `THREE.DoubleSide` preview and export (`doubleSided: true`).

### 5. Clean & Optimized `.glb` Export
- **3 Export Modes:** `Character + Animation`, `Animation Only` (clean bind-pose round-trip ready), and `Character Only (Repaired Mesh)`.
- **In-Browser Optimization:** Downscales embedded textures (`1024px` / `512px` / `Original`), repacks opaque textures as standard glTF 2.0 JPEG (avoiding `GLTFExporter` PNG bloat), and runs antipodal-safe angular keyframe pruning with zero custom extensions (`extensionsUsed: []`).
- **Zero Debug Leakage:** Debug capsules and X-ray materials are strictly stripped before export.

### 6. Desktop-Grade DCC Studio UI
- **4 Synchronized Themes:** `Studio Graphite` (default), `Obsidian Pro`, `Studio Light`, and `Blueprint Slate` — automatically syncing the 3D viewport background and grid.
- **Ergonomic Workspace:** Collapsible left asset browser (`<` / `>`), smart auto-focusing right accordion inspector, sticky export footer, crisp inline SVG icons, and **Bilingual UI (`EN | TR`)**.

---

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:5179` in your browser.

To run type-checking and a production build:

```bash
npm run build
```

---

## Linking Local Asset Folders (`animviewer.local.json`)

By default, the local-only Vite middleware scans `~/Downloads`, and you can drag-and-drop any `.glb` or `.fbx` file/folder directly into the viewport.

To permanently mount local project directories (ignored by Git), copy `animviewer.local.example.json` to `animviewer.local.json`:

```json
{
  "scanDirs": [
    "~/Downloads",
    "D:/Projects/MyGame/assets"
  ]
}
```

> **Security:** Local `/api/scan` and `/api/file` dev endpoints strictly reject non-loopback requests and only serve `.glb` / `.fbx` files inside configured `scanDirs`.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + Left Click` | Pick joint in 3D viewport & open rotation gizmo |
| `Esc` | Close active 3D joint gizmo |
| `R` / `T` | Switch Hips gizmo between Rotate (`R`) and Y-Height (`T`) |
| `↑` / `↓` | Switch between animation clips / multi-clip entries |
| `Space` | Play / Pause animation |
| `←` / `→` | Step `-1` / `+1` frame (`Shift` for `±5` frames) |
| `K` | Add / update keyframe on focused bone |
| `[` / `]` | Jump to previous / next keyframe |
| `B` | Toggle Before / After (Original vs Fixed) comparison |
| `/` | Focus animation search bar |

---

## Roadmap

- **v1.1:** Proportion & IK optimization pass (refining solver accuracy and performance).

## License

MIT — see [LICENSE](LICENSE) for details.
