# AnimViewer — Local 3D Character & Animation Test Studio

A fast, dark-themed **Local 3D Character & Animation Test Studio** built with **Vite + TypeScript + Three.js**. Instantly browse, retarget, fix, and bake `.glb` / `.fbx` animations on your own 3D character rigs at a rock-solid **60 FPS** (optimized for integrated GPUs with zero heavy post-processing).

![AnimViewer Studio Preview](docs/preview.png)

---

## Features

- **Instant Local Asset Browser & Drag-and-Drop:** Recursively scans your configured local folders (`~/Downloads` out of the box, plus any custom folders via `animviewer.local.json`) and supports instant drag-and-drop for external `.glb` and `.fbx` characters or animation packs.
- **Multi-Clip Library Support:** Automatically expands multi-clip archives (e.g., 250+ `AnimationClip` entries inside a single `.glb`/`.fbx`) with instant filter search and `↑` / `↓` keyboard stepping.
- **Smart 3-DOF World-Space Delta Retargeting:** Normalizes Mixamo (`mixamorig:Hips`), Blender/Rigify (`DEF-`, `ORG-`, `.L`/`.R`), Unreal/Mesh2Motion (`pelvis`, `clavicle_l`, `upperarm_l`, twist/IK helpers), and custom prefixed skeletons with top-down 3-DOF rest-pose calibration (matching limb aim + elbow/knee/palm roll planes), proportional `Hips` scaling, and a 1-click **`Retarget: Smart (Delta) | Simple (Direct)`** comparison toggle.
- **Interactive `Ctrl + Click` 3D Joint Gizmo:** Hold `Ctrl` (or toggle **3D Gizmo**) to display X-ray selectable joint dots (`depthTest: false`) over the character and manipulate any bone directly in 3D via a non-conflicting proxy `TransformControls` X/Y/Z rotation gizmo (`R` Rotate / `T` Move Y on `Hips`).
- **2-Layer Live Additive Bone Fixer (Global + Per-Frame Keyframes):**
  - **Full Clip (Global):** Constant additive angle offsets across the entire clip plus `Hips` ground height (`Y`) and facing (`Yaw`).
  - **Per-Frame (Keyframes):** Frame-accurate pose fixes with **SLERP** or **Step** interpolation, clickable timeline `◆` diamond markers, `[` / `]` keyframe jumping, and one-click **`±3f 0° Anchor`** range isolation.
  - Both layers stack cleanly (`globalOffset * interpolatedKeyframeOffset(t)`) without overwriting each other, plus Before/After (`B`) instant comparison.
- **Finger Fist Grip & Leg/Foot Controls:** Single-slider palm-aware **Quick Fist Grip / Curl (`%`)** with per-phalanx fine-tuning (`Thumb`, `Index`, `Middle`, `Ring`, `Pinky` 1–3), symmetric **Mirror (L/R)** limb editing, and `UpLeg` / `Leg` / `Foot` / `ToeBase` controls.
- **Bake & Export Fixed `.glb` / Offset JSON:** Mathematically bakes both Global and Keyframe layers, `Hips` alignment, and `In-Place` root-motion lock directly into `AnimationClip` keyframes via `GLTFExporter` (**Character + Animation** or **Animation Only** `.glb`), or copies clean offset maps as JSON.
- **Bilingual UI (`EN | TR`):** Defaults to English (`en`) for first-time visitors and persists language choice (`EN | TR`) in `localStorage` without resetting the 3D scene or active edits.

---

## Quick Start

```bash
npm install
npm run dev
```

Open **[http://localhost:5179](http://localhost:5179)** in your browser.

To run a production type-check and bundle build:

```bash
npm run build
```

---

## Linking Local Animation Folders (`animviewer.local.json`)

By default, the localhost-only Vite dev middleware scans your user `~/Downloads` directory. You can also drag & drop `.glb` / `.fbx` files or folders directly onto the browser window at any time.

To permanently mount your own character and animation directories locally (ignored by Git via `.gitignore`), copy `animviewer.local.example.json` to `animviewer.local.json` in the project root:

```json
{
  "scanDirs": [
    "~/Downloads",
    "D:/Projects/MyGame/assets_raw",
    "D:/Projects/MyGame/public/characters"
  ]
}
```

> **Security Note:** The `/api/scan` and `/api/file` dev-server endpoints strictly reject non-loopback requests and only serve `.glb` / `.fbx` files inside the configured `scanDirs` roots.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + Left Click` | Pick joint in 3D viewport & open X/Y/Z rotation gizmo |
| `Esc` | Close active 3D joint gizmo |
| `R` / `T` | Switch `Hips` gizmo between Rotate (`R`) and Y-Height Move (`T`) |
| `↑` / `↓` | Instant switch between animation clips / multi-clip sub-items |
| `Space` | Play / Pause animation |
| `←` / `→` | Step `-1` / `+1` frame (`Shift` + Arrow for `±5` frames) |
| `K` | Add / update keyframe on focused bone at current frame |
| `[` / `]` | Jump to previous / next timeline keyframe (`◆`) |
| `B` | Toggle **Original / Fixed** (Before / After) pose comparison |
| `/` | Focus animation search box |

---

## License

Released under the [MIT License](LICENSE).
