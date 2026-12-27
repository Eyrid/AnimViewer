# AnimViewer — Browser-Based 3D Character & Animation Studio

> **Language / Dil:** [English](#english) | [Türkçe](#türkçe)

---

<a id="english"></a>

A fast, rig-agnostic **3D Animation Retargeting, IK Adaptation, Mesh Repair & GLB Optimization Studio** built with **Vite + TypeScript + Three.js**.

Inspect, retarget, fix, and export `.glb` / `.fbx` animations on any humanoid rig directly in your browser at **60 FPS** — designed for game developers, technical artists, and AI-generated 3D character workflows (Tripo, Meshy, Mixamo, Mesh2Motion, Blender) without needing to open a heavy DCC suite.

## Key Features

### 1. Cross-Rig Retargeting & Spine Anti-Kink

* **Smart 3-DOF World-Space Delta Retargeting:** Normalizes Mixamo (`mixamorig:`), Blender/Rigify (`DEF-`, `ORG-`, `.L/.R`), Unreal/Mesh2Motion (`pelvis`, `clavicle_l`, `upperarm_l`), and custom skeletons with top-down rest-pose calibration.
* **Canonical Upright Spine Protection (Anti-Kink):** Prevents artificial chest hyper-extension / posture distortion caused by mismatched spine pivot angles between different rigs while preserving natural forward leans.
* **1-Click Comparison:** Toggle `Smart (Delta)` vs `Simple (Direct)`, `Before / After (B)`, or inspect the raw clip with `Show Native Skeleton`.

### 2. Proportion & 2-Bone IK Adaptation

* **Torso & Head Collision Capsules:** Pushes clipping arms/hands cleanly outside bulky, stylized, or armored torsos using analytic 2-Bone IK.
* **Foot Ground IK:** Locks feet to the floor plane during crouches, jumps, and ground-contact clips.
* **Joint Strain Limiter:** C1 `tanh` soft-clamp with balanced clavicle (shoulder) sharing to eliminate extreme shoulder/armpit pinching.

### 3. Live 2-Layer Bone Fixer & 3D Joint Gizmo

* **Interactive `Ctrl + Click` 3D Gizmo:** Pick any joint directly in the viewport via X-ray joint dots and rotate/move (`R` Rotate / `T` Move Y on Hips).
* **Stacked Global + Keyframe Layers:** Combine full-clip additive offsets with per-frame SLERP/Step keyframes (`K`, `[` / `]`), `±3f` anchor isolation, symmetric `Mirror (L/R)`, and single-slider **Fist Grip / Finger Curl**.

### 4. Skin Weight X-Ray & 3D Mesh Repair (Permanent `.glb` Fix)

Built specifically to rescue broken AI-generated or poorly skinned `.glb` characters:

* **Skin Weight X-Ray & Smoothing:** Visualize triangle stretch and cross-bleed (Torso ↔ Arm, Left ↔ Right) and smooth weights with UV-seam protection.
* **Adaptive Seam Weight Locking (`v2`):** Locks split UV/material seams and near-boundary T-junctions so wrists, hoodies, and joints don't tear open during animation.
* **UV-Safe 3D Hole Filling (`v2`):** Closes open mesh holes with outward-facing half-edge winding (`0` inverted normals) and dominant UV-island matching (zero texture-atlas color jumps).
* **Seam Normal Polish & Taubin Relax:** Welds smooth normals across seams (`< 65°`, preserving sharp design edges) and applies shrink-free local Taubin surface relaxation.
* **Double-Sided Material Toggle:** Optional `THREE.DoubleSide` preview and export (`doubleSided: true`).

### 5. Clean & Optimized `.glb` Export

* **3 Export Modes:** `Character + Animation`, `Animation Only` (clean bind-pose round-trip ready), and `Character Only (Repaired Mesh)`.
* **In-Browser Optimization:** Downscales embedded textures (`1024px` / `512px` / `Original`), repacks opaque textures as standard glTF 2.0 JPEG (avoiding `GLTFExporter` PNG bloat), and runs antipodal-safe angular keyframe pruning with zero custom extensions (`extensionsUsed: []`).
* **Zero Debug Leakage:** Debug capsules and X-ray materials are strictly stripped before export.

### 6. Desktop-Grade DCC Studio UI

* **4 Synchronized Themes:** `Studio Graphite` (default), `Obsidian Pro`, `Studio Light`, and `Blueprint Slate` — automatically syncing the 3D viewport background and grid.
* **Ergonomic Workspace:** Collapsible left asset browser (`<` / `>`), smart auto-focusing right accordion inspector, sticky export footer, crisp inline SVG icons, and **Bilingual UI (`EN | TR`)**.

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

## Roadmap

* **v1.1:** Proportion & IK optimization pass (refining solver accuracy and performance).

## License

MIT — see [LICENSE](LICENSE) for details.

---

<a id="türkçe"></a>

# AnimViewer — Tarayıcı Tabanlı 3B Karakter & Animasyon Stüdyosu

**Vite + TypeScript + Three.js** ile geliştirilmiş; hızlı, iskelet (rig) bağımsız bir **3B Animasyon Retargeting, IK Adaptasyonu, Mesh Onarım ve GLB Optimizasyon Stüdyosu**.

Ağır 3B yazılımları açmaya gerek kalmadan; oyun geliştiricileri, teknik sanatçılar ve yapay zekâ destekli 3B karakter iş akışları (Tripo, Meshy, Mixamo, Mesh2Motion, Blender) için herhangi bir insansı iskelet üzerinde `.glb` / `.fbx` animasyonlarını doğrudan tarayıcıda **60 FPS** hızında inceleyin, uyarlayın, onarın ve dışa aktarın.

## Temel Özellikler

### 1. İskeletler Arası Retargeting & Omurga Koruması (Anti-Kink)

* **Akıllı 3-DOF Dünya Uzayı Delta Retargeting:** Mixamo (`mixamorig:`), Blender/Rigify (`DEF-`, `ORG-`, `.L/.R`), Unreal/Mesh2Motion (`pelvis`, `clavicle_l`, `upperarm_l`) ve özel iskeletleri üstten alta rest-pose kalibrasyonuyla normalize eder.
* **Kanonik Dik Omurga Koruması (Anti-Kink):** Farklı iskeletler arasındaki omurga pivot açısı uyuşmazlıklarının yarattığı yapay göğüs fırlaması / duruş kırılmasını engeller; doğal öne eğilmeleri bozmaz.
* **Tek Tıkla Kıyaslama:** `Akıllı (Delta)` ve `Basit (Direkt)` arasında geçiş yapın, `B` tuşuyla Önce/Sonra karşılaştırın veya `Kendi İskeletiyle Göster` ile ham klibi inceleyin.

### 2. Orantı & 2-Bone IK Adaptasyonu

* **Gövde & Kafa Çarpışma Kapsülleri:** Geniş, stilize veya zırhlı gövdelerin içine gömülen kol ve elleri analitik 2-Bone IK ile temizce dışarı iter.
* **Ayak Zemin IK:** Çömelme, zıplama ve yer teması içeren kliplerde ayakları zemin düzlemine kilitler.
* **Eklem Gerilme Sınırı:** Dengeli köprücük (omuz) paylaşımı ve C1 `tanh` yumuşak sınırlandırma ile aşırı omuz/koltuk altı sıkışmasını önler.

### 3. Canlı 2 Katmanlı Kemik Düzeltici & 3B Eklem Gizmosu

* **Etkileşimli `Ctrl + Tık` 3B Gizmo:** Röntgen eklem noktaları üzerinden herhangi bir kemiği doğrudan sahnede seçip döndürün veya taşıyın (`R` Döndür / `T` Hips Y-Yüksekliği).
* **Üst Üste Binen Genel + Keyframe Katmanları:** Tüm klibe uygulanan eklemeli ofsetleri kare bazlı SLERP/Step keyframe'lerle (`K`, `[` / `]`), `±3` kare çapa izolasyonu, simetrik `Ayna (Sol/Sağ)` ve tek sürgülü **Yumruk / Parmak Bükme** ile birleştirin.

### 4. Ağırlık Röntgeni & 3B Mesh Onarımı (Kalıcı `.glb` Düzeltme)

Özellikle yapay zekâ ile üretilmiş veya ağırlıkları (skin weights) bozuk `.glb` karakterleri kurtarmak için tasarlandı:

* **Ağırlık Röntgeni & Yumuşatma:** Üçgen gerilmelerini ve çapraz bulaşmaları (Gövde ↔ Kol, Sol ↔ Sağ) görselleştirin; UV dikişlerini koruyarak ağırlıkları yumuşatın.
* **Adaptif Dikiş Ağırlık Kilidi (`v2`):** Ayrık UV/materyal dikişlerini ve sınır kenarlarına yaslanan T-junction köşelerini kilitleyerek bilek, kapüşon ve eklemlerdeki yırtılmaları engeller.
* **UV Korumalı 3B Delik Yamama (`v2`):** Açık mesh deliklerini dışa dönük yarı-kenar yönüyle (`0` ters normal) ve baskın UV adası eşleştirmesiyle (doku atlası renk sıçraması olmadan) kapatır.
* **Dikiş Normal Cilası & Taubin Yumuşatma:** Dikiş hatlarında yumuşak normalleri birleştirir (`< 65°`, keskin tasarım kenarlarını korur) ve hacim küçültmeyen lokal Taubin yüzey cilası uygular.
* **Çift Yüzey (DoubleSide) Seçeneği:** İsteğe bağlı `THREE.DoubleSide` önizleme ve `.glb` dışa aktarımı (`doubleSided: true`).

### 5. Temiz & Optimize `.glb` Dışa Aktarma

* **3 Çıktı Modu:** `Karakter + Anim`, `Sadece Anim` (temiz bind-pose ile geri yüklemeye hazır) ve `Sadece Karakter (Onarılmış Mesh)`.
* **Tarayıcı İçi Optimizasyon:** Gömülü dokuları boyutlandırır (`1024px` / `512px` / `Orijinal`), opak dokuları standart glTF 2.0 JPEG olarak yeniden paketler (`GLTFExporter` PNG şişmesini önler) ve özel eklenti kullanmadan (`extensionsUsed: []`) açısal keyframe budaması yapar.
* **Sıfır Debug Sızıntısı:** Koruma kapsülleri ve röntgen materyalleri dışa aktarım öncesi tamamen temizlenir.

### 6. Masaüstü Kalitesinde DCC Stüdyo Arayüzü

* **4 Senkronize Tema:** `Studio Graphite` (varsayılan), `Obsidian Pro`, `Studio Light` ve `Blueprint Slate` — 3B sahne arka planı ve zemin ızgarasıyla otomatik senkronize olur.
* **Ergonomik Çalışma Alanı:** Katlanabilir sol animasyon paneli (`<` / `>`), akıllı otomatik odaklanan sağ akordeon denetçi, sabit alt export çubuğu, keskin inline SVG ikonlar ve **Çift Dil Desteği (`EN | TR`)**.

## Hızlı Başlangıç

```bash
npm install
npm run dev
```

Tarayıcınızda `http://localhost:5179` adresini açın.

Tip kontrolü ve üretim derlemesi için:

```bash
npm run build
```

## Yerel Klasör Bağlama (`animviewer.local.json`)

Varsayılan olarak yalnızca yerel çalışan Vite ara katmanı `~/Downloads` klasörünü tarar; ayrıca herhangi bir `.glb` veya `.fbx` dosyasını/klasörünü doğrudan 3B sahneye sürükleyip bırakabilirsiniz.

Kendi proje klasörlerinizi kalıcı olarak bağlamak için (Git tarafından yok sayılır) `animviewer.local.example.json` dosyasını `animviewer.local.json` olarak kopyalayın:

```json
{
  "scanDirs": [
    "~/Downloads",
    "D:/Projects/MyGame/assets"
  ]
}
```

> **Güvenlik:** Yerel `/api/scan` ve `/api/file` geliştirme uç noktaları loopback dışındaki istekleri reddeder ve yalnızca `scanDirs` içinde tanımlı `.glb` / `.fbx` dosyalarına erişir.

## Klavye Kısayolları

| Kısayol | İşlev |
| :--- | :--- |
| `Ctrl + Sol Tık` | 3B sahnede eklem seç ve döndürme gizmosunu aç |
| `Esc` | Aktif 3B eklem gizmosunu kapat |
| `R` / `T` | Hips gizmosunu Döndür (`R`) ve Y-Yüksekliği (`T`) arasında değiştir |
| `↑` / `↓` | Animasyon klipleri / çoklu klip öğeleri arasında geçiş yap |
| `Space` | Animasyonu Oynat / Duraklat |
| `←` / `→` | `-1` / `+1` kare ilerle (`±5` kare için `Shift`) |
| `K` | Odaklı kemikte mevcut kareye keyframe ekle / güncelle |
| `[` / `]` | Önceki / sonraki keyframe'e atla |
| `B` | Orijinal / Düzeltilmiş (Önce / Sonra) kıyaslamasını aç/kapa |
| `/` | Animasyon arama kutusuna odaklan |

## Yol Haritası

* **v1.1:** Orantı & IK optimizasyonu (çözücü doğruluğu ve performans iyileştirmesi).

## Lisans

MIT — ayrıntılar için [LICENSE](LICENSE) dosyasına bakın.
