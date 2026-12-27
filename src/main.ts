import './style.css';
import type {
  AssetExtension,
  BoneMatchSummary,
  CameraPresetId,
  ClipDescriptor,
  FolderCategory,
  FolderTreeNode,
  GlbExportMode,
  GlbOptimizeOptions,
  LanguageCode,
  ProportionIkSettings,
  RetargetMode,
  ScanApiResponse,
  ScannedFileEntry,
  StudioThemeId,
} from './types';
import { AssetLoader, type LoadedAssetBundle } from './loaders/AssetLoader';
import { DEFAULT_PROPORTION_IK_SETTINGS } from './retarget/ProportionIkAdapter';
import {
  prepareNativeSkeletonClip,
  retargetAnimationClip,
  type RetargetOutput,
} from './retarget/SmartRetargeter';
import { StudioScene, type PlaybackStateSnapshot } from './studio/StudioScene';
import { BoneFixerPanel } from './ui/BoneFixerPanel';
import { ICONS, escapeText, iconText } from './ui/icons';
import { i18n } from './i18n/translations';

export const THEME_STORAGE_KEY = 'animviewer_theme';
export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'animviewer_sidebar_collapsed';
const STUDIO_THEME_IDS: readonly StudioThemeId[] = [
  'graphite',
  'obsidian',
  'light',
  'slate',
];

function readInitialStudioTheme(): StudioThemeId {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY) as StudioThemeId | null;
      if (saved && (STUDIO_THEME_IDS as readonly string[]).includes(saved)) {
        return saved;
      }
    }
  } catch {
    // Ignore restricted storage errors
  }
  return 'graphite';
}

function readInitialSidebarCollapsed(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1';
    }
  } catch {
    // Ignore restricted storage errors
  }
  return false;
}

function formatByteSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const FILTER_CATEGORIES: readonly FolderCategory[] = [
  'all',
  'Downloads',
  'mixamo',
  'anim_library',
  'mesh2motion_split',
  'cascadeur',
  'public',
  'other',
];

const SPEED_PRESETS = [0.1, 0.25, 0.5, 1.0, 1.5, 2.0] as const;

class AnimStudioApp {
  private readonly rootEl: HTMLElement;
  private readonly eventsAbort = new AbortController();
  private readonly loader = new AssetLoader();
  private studio!: StudioScene;
  private fixerPanel!: BoneFixerPanel;
  private unsubscribeI18n: (() => void) | null = null;

  // Scanned + dropped file catalog
  private scannedTree: FolderTreeNode[] = [];
  private allFiles: ScannedFileEntry[] = [];
  private droppedFiles: ScannedFileEntry[] = [];
  private characterOptions: ScannedFileEntry[] = [];

  // UI & filter state
  private activeTheme: StudioThemeId = readInitialStudioTheme();
  private sidebarCollapsed: boolean = readInitialSidebarCollapsed();
  private activeCategory: FolderCategory = 'all';
  private searchQuery = '';
  private subclipFilterQuery = '';
  private viewMode: 'tree' | 'flat' = 'tree';
  private collapsedFolders = new Set<string>();

  // Active Character & Animation state
  private activeCharacterEntry: ScannedFileEntry | null = null;
  private activeCharacterBundle: LoadedAssetBundle | null = null;
  private nativeSkeletonOnly = false;

  private selectedAnimFile: ScannedFileEntry | null = null;
  private selectedAnimBundle: LoadedAssetBundle | null = null;
  private selectedClipIndex = 0;
  private knownClipCounts = new Map<string, number>();

  // Cached snapshots so in-place language switching updates 100% of dynamic labels without touching 3D state
  private lastBoneSummary: BoneMatchSummary | null = null;
  private lastClipDescriptor: ClipDescriptor | undefined = undefined;
  private lastPlaybackSnapshot: PlaybackStateSnapshot | null = null;

  // Playback / Retarget toggles
  private retargetMode: RetargetMode = 'smart';
  private clavicleDampeningEnabled = true;
  private proportionIkSettings: ProportionIkSettings = {
    ...DEFAULT_PROPORTION_IK_SETTINGS,
  };
  private proportionReapplyTimer = 0;
  private inPlaceEnabled = true;
  private groundSnapEnabled = true;
  private skeletonEnabled = false;
  private wireframeEnabled = false;
  private loopEnabled = true;

  // Retarget cache: `${charId}|${animFileId}|${clipIdx}|${inPlace}|${native}`
  private retargetCache = new Map<string, RetargetOutput>();
  private mountedRigKey = '';
  private isScrubbing = false;
  private lastRenderedPlayState: boolean | null = null;
  private lastRenderedReadout = '';
  private lastDiamondHighlightFrame = -1;
  private loadSeq = 0;
  private toastTimer = 0;

  // DOM Elements
  private charSelectEl!: HTMLSelectElement;
  private charDropzoneEl!: HTMLElement;
  private nativeModeBtnEl!: HTMLButtonElement;
  private retargetSwitcherEl!: HTMLElement;
  private clavicleDampBtnEl!: HTMLButtonElement;
  private boneBadgeEl!: HTMLButtonElement;
  private bonePopoverEl!: HTMLElement;
  private fixerTopToggleBtnEl!: HTMLButtonElement;
  private langSwitcherEl!: HTMLElement;

  private filterPillsEl!: HTMLElement;
  private searchInputEl!: HTMLInputElement;
  private searchClearEl!: HTMLButtonElement;
  private browserListEl!: HTMLElement;
  private viewModeBtnEl!: HTMLButtonElement;
  private sidebarCollapseBtnEl!: HTMLButtonElement;

  // Reference Prop (Guide Only — Never Exported) UI state & DOM Elements
  private refPropOpen = false;
  private refPropSectionEl!: HTMLElement;
  private refPropToggleBtnEl!: HTMLButtonElement;
  private refPropBadgeEl!: HTMLElement;
  private refPropLoadBtnEl!: HTMLButtonElement;
  private refPropFilenameEl!: HTMLElement;
  private refPropVisBtnEl!: HTMLButtonElement;
  private refPropRemoveBtnEl!: HTMLButtonElement;
  private refPropResetBtnEl!: HTMLButtonElement;
  private refPropPosXRangeEl!: HTMLInputElement;
  private refPropPosXNumEl!: HTMLInputElement;
  private refPropPosYRangeEl!: HTMLInputElement;
  private refPropPosYNumEl!: HTMLInputElement;
  private refPropPosZRangeEl!: HTMLInputElement;
  private refPropPosZNumEl!: HTMLInputElement;
  private refPropRotYRangeEl!: HTMLInputElement;
  private refPropRotYNumEl!: HTMLInputElement;
  private refPropRot90BtnEl!: HTMLButtonElement;
  private refPropScaleRangeEl!: HTMLInputElement;
  private refPropScaleNumEl!: HTMLInputElement;
  private refPropOpacityRangeEl!: HTMLInputElement;
  private refPropOpacityNumEl!: HTMLInputElement;
  private refPropSaddleBtnEl!: HTMLButtonElement;
  private refPropAnimBtnEl!: HTMLButtonElement;
  private refPropClipSelectEl!: HTMLSelectElement;

  private hudTitleEl!: HTMLElement;
  private hudSubtitleEl!: HTMLElement;
  private gizmoStatusPillEl!: HTMLElement;
  private gizmoStatusTextEl!: HTMLElement;
  private fpsPillEl!: HTMLElement;
  private loadingBannerEl!: HTMLElement;
  private jointHoverTooltipEl!: HTMLElement;
  private gizmoToggleBtnEl!: HTMLButtonElement;
  private weightXrayBtnEl!: HTMLButtonElement;
  private themeSwitcherEl!: HTMLElement;
  private themeShortLabelEl!: HTMLElement;

  private playBtnEl!: HTMLButtonElement;
  private scrubberEl!: HTMLInputElement;
  private kfDiamondTrackEl!: HTMLElement;
  private timeReadoutEl!: HTMLElement;
  private speedSliderEl!: HTMLInputElement;
  private speedPillsContainerEl!: HTMLElement;
  private copyPathBtnEl!: HTMLButtonElement;
  private globalDropOverlayEl!: HTMLElement;
  private toastEl!: HTMLElement;

  // Hidden file inputs
  private charFileInputEl!: HTMLInputElement;
  private animFilesInputEl!: HTMLInputElement;
  private animFolderInputEl!: HTMLInputElement;
  private propFileInputEl!: HTMLInputElement;

  constructor(rootEl: HTMLElement) {
    this.rootEl = rootEl;
    document.documentElement.dataset.theme = this.activeTheme;
    this.rootEl.classList.add('fixer-open');
    this.rootEl.classList.toggle('sidebar-collapsed', this.sidebarCollapsed);
    this.renderShell(rootEl);
    this.bindDomReferences(rootEl);
    this.initStudioScene(rootEl.querySelector('#viewport') as HTMLElement);
    this.studio.applyStudioTheme(this.activeTheme);
    this.initBoneFixerPanel(rootEl.querySelector('#rightpanel') as HTMLElement);
    this.bindEvents();
    this.syncReferencePropUi();
    this.unsubscribeI18n = i18n.subscribe(() => this.applyLanguageInPlace());
    void this.bootstrap();
  }

  private renderShell(rootEl: HTMLElement): void {
    const t = i18n.t();
    const curLang = i18n.getLang();
    const sbCollapsed = this.sidebarCollapsed;

    rootEl.innerHTML = `
      <!-- TOP BAR -->
      <header class="topbar">
        <div class="topbar-left">
          <div class="brand">
            <span class="brand-dot"></span>
            <span>AnimViewer</span>
            <span id="brand-sub-text" class="brand-sub">${escapeText(t.topbar.brandSub)}</span>
          </div>

          <span id="topbar-char-label" class="field-label">${escapeText(t.topbar.activeCharacter)}</span>
          <select id="char-select" class="char-select" title="${escapeText(t.topbar.charSelectTitle)}"></select>

          <div id="char-dropzone" class="char-dropzone" title="${escapeText(t.topbar.addCharTitle)}">
            ${ICONS.plus}
            <span id="char-dropzone-label">${escapeText(t.topbar.addCharBtn)}</span>
          </div>
        </div>

        <div class="topbar-right">
          <div id="retarget-switcher" class="retarget-mode-switcher">
            <span id="retarget-mode-label" class="retarget-mode-label">${escapeText(t.topbar.retargetLabel)}</span>
            <button id="retarget-smart-btn" type="button" class="retarget-mode-btn active" data-retarget="smart" title="${escapeText(t.topbar.retargetSmartTitle)}">
              ${escapeText(t.topbar.retargetSmartBtn)}
            </button>
            <button id="retarget-direct-btn" type="button" class="retarget-mode-btn" data-retarget="direct" title="${escapeText(t.topbar.retargetDirectTitle)}">
              ${escapeText(t.topbar.retargetDirectBtn)}
            </button>
            <span class="retarget-mode-sep"></span>
            <button id="clavicle-damp-btn" type="button" class="retarget-sub-toggle active" title="${escapeText(t.topbar.clavicleDampTitle)}">
              ${escapeText(t.topbar.clavicleDampBtn)}
            </button>
          </div>

          <div class="bone-badge-wrap">
            <button id="bone-badge" type="button" class="bone-badge" title="${escapeText(t.topbar.boneBadgeTitle)}">
              ${escapeText(t.topbar.boneWaiting)}
            </button>
            <div id="bone-popover" class="bone-popover"></div>
          </div>

          <button id="native-mode-btn" type="button" class="mode-toggle-btn" title="${escapeText(t.topbar.nativeModeTitle)}">
            <span id="native-mode-label">${escapeText(t.topbar.nativeModeBtn)}</span>
          </button>

          <button id="fixer-top-toggle" type="button" class="fixer-toggle-topbtn active" title="${escapeText(t.topbar.fixerBtnTitle)}">
            ${iconText(ICONS.bone, t.topbar.fixerBtn)}
          </button>

          <div id="lang-switcher" class="lang-switcher" title="${escapeText(t.topbar.langSwitchTitle)}">
            <button type="button" class="lang-btn${curLang === 'en' ? ' active' : ''}" data-lang="en">EN</button>
            <button type="button" class="lang-btn${curLang === 'tr' ? ' active' : ''}" data-lang="tr">TR</button>
          </div>
        </div>
      </header>

      <!-- LEFT SIDEBAR -->
      <aside class="sidebar">
        <div class="sidebar-header">
          <div class="sidebar-actions">
            <div style="display:flex; gap:5px;">
              <button id="pick-files-btn" type="button" class="small-btn" title="${escapeText(t.sidebar.addFileTitle)}">${iconText(ICONS.plus, t.sidebar.addFileBtn)}</button>
              <button id="pick-folder-btn" type="button" class="small-btn" title="${escapeText(t.sidebar.addFolderTitle)}">${iconText(ICONS.folder, t.sidebar.addFolderBtn)}</button>
            </div>
            <div style="display:flex; gap:5px;">
              <button id="view-mode-btn" type="button" class="small-btn" title="${escapeText(t.sidebar.viewToggleTitle)}">${escapeText(t.sidebar.viewTree)}</button>
              <button id="rescan-btn" type="button" class="small-btn" title="${escapeText(t.sidebar.rescanTitle)}">${iconText(ICONS.refresh, t.sidebar.rescanBtn)}</button>
            </div>
          </div>

          <div class="search-box">
            <input id="search-input" class="search-input" type="text" placeholder="${escapeText(t.sidebar.searchPlaceholder)}" autocomplete="off" />
            <button id="search-clear" type="button" class="search-clear" title="${escapeText(t.sidebar.searchClearTitle)}">×</button>
          </div>

          <div id="filter-pills" class="filter-pills"></div>
        </div>

        <!-- COLLAPSIBLE REFERENCE PROP (VISUAL GUIDE ONLY — NEVER EXPORTED) -->
        <section id="ref-prop-section" class="ref-prop-section">
          <button
            id="ref-prop-toggle-btn"
            type="button"
            class="ref-prop-header"
            aria-expanded="false"
            title="${escapeText(t.refProp.sectionTitleAttr)}"
          >
            <div class="ref-prop-heading">
              <span class="ref-prop-caret">${ICONS.caretRight}</span>
              <span class="ref-prop-icon">${ICONS.cube}</span>
              <span id="ref-prop-section-title" class="ref-prop-title">${escapeText(t.refProp.sectionTitle)}</span>
            </div>
            <span id="ref-prop-badge" class="ref-prop-badge">${escapeText(t.refProp.badgeNone)}</span>
          </button>

          <div id="ref-prop-body" class="ref-prop-body">
            <div id="ref-prop-guide-note" class="ref-prop-guide-note">${escapeText(t.refProp.guideOnlyBadge)}</div>

            <div class="ref-prop-load-row">
              <button id="ref-prop-load-btn" type="button" class="ref-prop-load-btn" title="${escapeText(t.refProp.loadBtnTitle)}">
                ${iconText(ICONS.plus, t.refProp.loadBtn)}
              </button>
            </div>

            <div class="ref-prop-file-status-row">
              <span id="ref-prop-filename" class="ref-prop-filename">${escapeText(t.refProp.noFileLoaded)}</span>
              <div class="ref-prop-file-btns">
                <button id="ref-prop-vis-btn" type="button" class="small-btn" disabled title="${escapeText(t.refProp.visBtnTitle)}">
                  ${iconText(ICONS.eye, t.refProp.hideBtn)}
                </button>
                <button id="ref-prop-remove-btn" type="button" class="small-btn danger-hover" disabled title="${escapeText(t.refProp.removeBtnTitle)}">
                  ${iconText(ICONS.trash, t.refProp.removeBtn)}
                </button>
              </div>
            </div>

            <div class="ref-prop-card">
              <div class="ref-prop-card-header">
                <span id="ref-prop-trs-title" class="ref-prop-card-title">${escapeText(t.refProp.transformHeader)}</span>
                <button id="ref-prop-reset-btn" type="button" class="small-btn ref-prop-reset-btn" title="${escapeText(t.refProp.resetBtnTitle)}">
                  ${iconText(ICONS.reset, t.refProp.resetBtn)}
                </button>
              </div>

              <div class="axis-control-row">
                <div class="axis-label-line">
                  <span id="ref-prop-posx-label" class="axis-name">${escapeText(t.refProp.posX)}</span>
                  <div class="axis-num-wrap">
                    <input id="ref-prop-posx-num" class="axis-num-input" type="number" min="-20" max="20" step="0.01" value="0.00" />
                    <span class="axis-unit">m</span>
                  </div>
                </div>
                <input id="ref-prop-posx-range" class="axis-range" type="range" min="-3" max="3" step="0.01" value="0" />
              </div>

              <div class="axis-control-row">
                <div class="axis-label-line">
                  <span id="ref-prop-posy-label" class="axis-name">${escapeText(t.refProp.posY)}</span>
                  <div class="axis-num-wrap">
                    <input id="ref-prop-posy-num" class="axis-num-input" type="number" min="-20" max="20" step="0.01" value="0.00" />
                    <span class="axis-unit">m</span>
                  </div>
                </div>
                <input id="ref-prop-posy-range" class="axis-range" type="range" min="-2" max="2" step="0.01" value="0" />
              </div>

              <div class="axis-control-row">
                <div class="axis-label-line">
                  <span id="ref-prop-posz-label" class="axis-name">${escapeText(t.refProp.posZ)}</span>
                  <div class="axis-num-wrap">
                    <input id="ref-prop-posz-num" class="axis-num-input" type="number" min="-20" max="20" step="0.01" value="0.00" />
                    <span class="axis-unit">m</span>
                  </div>
                </div>
                <input id="ref-prop-posz-range" class="axis-range" type="range" min="-3" max="3" step="0.01" value="0" />
              </div>

              <div class="axis-control-row">
                <div class="axis-label-line">
                  <span id="ref-prop-roty-label" class="axis-name">${escapeText(t.refProp.rotY)}</span>
                  <div class="axis-num-wrap">
                    <button id="ref-prop-rot90-btn" type="button" class="ref-prop-rot90-btn" title="${escapeText(t.refProp.rot90Title)}">
                      ${ICONS.rotate90}<span id="ref-prop-rot90-label">${escapeText(t.refProp.rot90Btn)}</span>
                    </button>
                    <input id="ref-prop-roty-num" class="axis-num-input" type="number" min="-180" max="180" step="1" value="0" />
                    <span class="axis-unit">°</span>
                  </div>
                </div>
                <input id="ref-prop-roty-range" class="axis-range" type="range" min="-180" max="180" step="1" value="0" />
              </div>

              <div class="axis-control-row">
                <div class="axis-label-line">
                  <span id="ref-prop-scale-label" class="axis-name">${escapeText(t.refProp.scale)}</span>
                  <div class="axis-num-wrap">
                    <input id="ref-prop-scale-num" class="axis-num-input" type="number" min="0.1" max="3.0" step="0.01" value="1.00" />
                    <span class="axis-unit">×</span>
                  </div>
                </div>
                <input id="ref-prop-scale-range" class="axis-range" type="range" min="0.1" max="3.0" step="0.01" value="1" />
              </div>
            </div>

            <div class="ref-prop-card">
              <div id="ref-prop-opacity-row" class="axis-control-row" title="${escapeText(t.refProp.opacityTitle)}">
                <div class="axis-label-line">
                  <span id="ref-prop-opacity-label" class="axis-name">${escapeText(t.refProp.opacity)}</span>
                  <div class="axis-num-wrap">
                    <input id="ref-prop-opacity-num" class="axis-num-input" type="number" min="0.2" max="1.0" step="0.05" value="1.00" />
                    <span class="axis-unit">α</span>
                  </div>
                </div>
                <input id="ref-prop-opacity-range" class="axis-range" type="range" min="0.2" max="1.0" step="0.01" value="1" />
              </div>
            </div>

            <div class="ref-prop-actions-col">
              <button id="ref-prop-saddle-btn" type="button" class="ref-prop-saddle-btn" disabled title="${escapeText(t.refProp.saddleAlignTitle)}">
                ${iconText(ICONS.anchor, t.refProp.saddleAlignBtn)}
              </button>

              <div class="ref-prop-anim-row">
                <button id="ref-prop-anim-btn" type="button" class="ref-prop-anim-btn" disabled title="${escapeText(t.refProp.animToggleTitle)}">
                  ${iconText(ICONS.play, t.refProp.animNoneBtn)}
                </button>
                <select id="ref-prop-clip-select" class="ref-prop-clip-select" style="display:none;" title="${escapeText(t.refProp.animClipSelectTitle)}"></select>
              </div>
            </div>
          </div>
        </section>

        <div id="browser-list" class="browser-list"></div>
      </aside>

      <!-- 3D STUDIO VIEWPORT -->
      <main id="viewport" class="viewport">
        <button
          id="sidebar-collapse-btn"
          type="button"
          class="sidebar-collapse-handle"
          aria-expanded="${sbCollapsed ? 'false' : 'true'}"
          title="${escapeText(sbCollapsed ? t.sidebar.expandTitle : t.sidebar.collapseTitle)}"
        >${sbCollapsed ? ICONS.chevronRight : ICONS.chevronLeft}</button>

        <div class="viewport-hud-topbar">
          <div class="viewport-hud-top-left">
            <div class="hud-card">
              <div id="hud-title" class="hud-title">${escapeText(t.viewport.loadingCharacter)}</div>
              <div id="hud-subtitle" class="hud-subtitle">${escapeText(t.viewport.selectOrDropHint)}</div>
            </div>
            <div id="gizmo-status-pill" class="gizmo-status-pill">
              <span id="gizmo-status-text">${iconText(ICONS.gizmo, 'Gizmo: Head')}</span>
              <button id="gizmo-close-btn" type="button" class="gizmo-close-mini" title="${escapeText(t.viewport.gizmoCloseTitle)}">✕ Esc</button>
            </div>
          </div>

          <div class="viewport-hud-top-right">
            <div class="cam-presets">
              <button type="button" class="cam-btn" data-cam="front">${escapeText(t.viewport.camFront)}</button>
              <button type="button" class="cam-btn" data-cam="right_25d">${escapeText(t.viewport.camRight25d)}</button>
              <button type="button" class="cam-btn" data-cam="left">${escapeText(t.viewport.camLeft)}</button>
              <button type="button" class="cam-btn active" data-cam="three_quarter">${escapeText(t.viewport.camThreeQuarter)}</button>
            </div>
            <div id="fps-pill" class="fps-pill">60 FPS</div>
          </div>
        </div>

        <div id="loading-banner" class="loading-banner">${escapeText(t.viewport.loading)}</div>

        <div id="shortcut-hint-bar" class="shortcut-hint-bar">
          ${this.buildShortcutHintHtml()}
        </div>
      </main>

      <!-- RIGHT COLLAPSIBLE BONE FIXER & BAKE PANEL -->
      <aside id="rightpanel" class="rightpanel"></aside>

      <!-- BOTTOM PLAYBACK BAR -->
      <footer class="bottombar">
        <div class="timeline-row">
          <div class="transport-group">
            <button id="play-btn" type="button" class="play-btn" title="${escapeText(t.bottombar.playPauseTitle)}">${iconText(ICONS.pause, t.bottombar.pause)}</button>
            <button id="step-prev-btn" type="button" class="icon-btn" title="${escapeText(t.bottombar.stepPrevTitle)}">${ICONS.stepPrev}<span>-1</span></button>
            <button id="step-next-btn" type="button" class="icon-btn" title="${escapeText(t.bottombar.stepNextTitle)}"><span>+1</span>${ICONS.stepNext}</button>
            <button id="prev-kf-bar-btn" type="button" class="icon-btn" title="${escapeText(t.bottombar.prevKfTitle)}">${ICONS.chevronLeft}${ICONS.diamond}</button>
            <button id="next-kf-bar-btn" type="button" class="icon-btn" title="${escapeText(t.bottombar.nextKfTitle)}">${ICONS.diamond}${ICONS.chevronRight}</button>
            <button id="loop-btn" type="button" class="icon-btn active" title="${escapeText(t.bottombar.loopTitle)}">${iconText(ICONS.loop, t.bottombar.loopBtn)}</button>
          </div>

          <div class="scrubber-wrap">
            <div class="scrubber-track-col">
              <div id="kf-diamond-track" class="kf-diamond-track"></div>
              <input id="scrubber" class="scrubber" type="range" min="0" max="1" step="0.0005" value="0" />
            </div>
            <div id="time-readout" class="time-readout">${escapeText(t.bottombar.frameReadout('00', '00', '0.00', '0.00', 30))}</div>
          </div>
        </div>

        <div class="controls-row">
          <div class="speed-group">
            <span id="speed-field-label" class="field-label">${escapeText(t.bottombar.speedLabel)}</span>
            <div id="speed-pills" style="display:flex; gap:4px;"></div>
            <input id="speed-slider" class="speed-slider" type="range" min="0.1" max="2.0" step="0.05" value="1.0" title="${escapeText(t.bottombar.speedTitle)}" />
          </div>

          <div class="toggles-group">
            <button id="inplace-btn" type="button" class="toggle-chip active" title="${escapeText(t.bottombar.inPlaceTitle)}">
              ${escapeText(t.bottombar.inPlaceBtn)}
            </button>
            <button id="ground-btn" type="button" class="toggle-chip active" title="${escapeText(t.bottombar.groundSnapTitle)}">
              ${escapeText(t.bottombar.groundSnapBtn)}
            </button>
            <button id="gizmo-mode-btn" type="button" class="toggle-chip" title="${escapeText(t.bottombar.gizmoTitle)}">
              ${iconText(ICONS.gizmo, t.bottombar.gizmoBtn)}
            </button>
            <button id="weight-xray-btn" type="button" class="toggle-chip" title="${escapeText(t.bottombar.weightXrayTitle)}">
              ${iconText(ICONS.xray, t.bottombar.weightXrayBtn)}
            </button>
            <button id="skeleton-btn" type="button" class="toggle-chip" title="${escapeText(t.bottombar.skeletonTitle)}">
              ${escapeText(t.bottombar.skeletonBtn)}
            </button>
            <button id="wireframe-btn" type="button" class="toggle-chip" title="${escapeText(t.bottombar.wireframeTitle)}">
              ${escapeText(t.bottombar.wireframeBtn)}
            </button>
          </div>

          <div id="theme-switcher" class="theme-switcher" title="${escapeText(t.bottombar.themePickerTitle)}">
            ${ICONS.theme}
            <span id="theme-short-label" class="theme-switcher-label">${escapeText(t.bottombar.themeShortNames[this.activeTheme])}</span>
            ${STUDIO_THEME_IDS.map(
              (th) => `
              <button
                type="button"
                class="theme-swatch-btn${this.activeTheme === th ? ' active' : ''}"
                data-theme-opt="${th}"
                aria-label="${escapeText(t.bottombar.themeNames[th])}"
                title="${escapeText(t.bottombar.themeNames[th])}"
              ><span class="theme-swatch-dot swatch-${th}"></span></button>
            `,
            ).join('')}
          </div>

          <button id="copy-path-btn" type="button" class="copy-path-btn" title="${escapeText(t.bottombar.copyClipTitle)}">
            ${iconText(ICONS.copy, t.bottombar.copyClipBtn)}
          </button>
        </div>
      </footer>

      <!-- DRAG & DROP OVERLAY + TOAST + HIDDEN INPUTS -->
      <div id="global-drop-overlay" class="global-drop-overlay">
        <div class="drop-box-msg">
          <h3 id="drop-overlay-title">${escapeText(t.dropOverlay.title)}</h3>
          <p id="drop-overlay-sub">${escapeText(t.dropOverlay.subtitle)}</p>
        </div>
      </div>

      <div id="toast" class="toast"></div>
      <div id="joint-hover-tooltip" class="joint-hover-tooltip"></div>

      <input id="char-file-input" type="file" accept=".glb,.fbx" hidden />
      <input id="anim-files-input" type="file" accept=".glb,.fbx" multiple hidden />
      <input id="anim-folder-input" type="file" webkitdirectory directory multiple hidden />
      <input id="prop-file-input" type="file" accept=".glb,.gltf" multiple hidden />
    `;
  }

  private buildShortcutHintHtml(): string {
    const s = i18n.t().viewport.shortcuts;
    return `
      <span><span class="kbd">${s.ctrlClickKey}</span> ${s.ctrlGizmo}</span>
      <span><span class="kbd">↑</span> <span class="kbd">↓</span> ${s.clipNav}</span>
      <span><span class="kbd">Space</span> ${s.playPause}</span>
      <span><span class="kbd">←</span> <span class="kbd">→</span> ${s.frameStep}</span>
      <span><span class="kbd">K</span> ${s.keyframe}</span>
      <span><span class="kbd">[</span> <span class="kbd">]</span> ${s.kfJump}</span>
      <span><span class="kbd">B</span> ${s.compare}</span>
    `;
  }

  /**
   * Updates 100% of interface strings in-place when switching EN <-> TR.
   * Never touches WebGL renderer, loaded character, active clip, current frame, camera, or bone offsets.
   */
  private applyLanguageInPlace(): void {
    const t = i18n.t();
    const curLang = i18n.getLang();

    // Update EN | TR active buttons
    this.langSwitcherEl.title = t.topbar.langSwitchTitle;
    this.langSwitcherEl.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === curLang);
    });

    // Top bar static strings
    const setTxt = (sel: string, txt: string, title?: string): void => {
      const el = this.rootEl.querySelector<HTMLElement>(sel);
      if (!el) return;
      el.textContent = txt;
      if (title !== undefined) el.title = title;
    };

    setTxt('#brand-sub-text', t.topbar.brandSub);
    setTxt('#topbar-char-label', t.topbar.activeCharacter);
    this.charSelectEl.title = t.topbar.charSelectTitle;
    this.charDropzoneEl.title = t.topbar.addCharTitle;
    setTxt('#char-dropzone-label', t.topbar.addCharBtn);
    this.nativeModeBtnEl.title = t.topbar.nativeModeTitle;
    setTxt('#native-mode-label', t.topbar.nativeModeBtn);
    setTxt('#retarget-mode-label', t.topbar.retargetLabel);
    setTxt('#retarget-smart-btn', t.topbar.retargetSmartBtn, t.topbar.retargetSmartTitle);
    setTxt('#retarget-direct-btn', t.topbar.retargetDirectBtn, t.topbar.retargetDirectTitle);
    setTxt('#clavicle-damp-btn', t.topbar.clavicleDampBtn, t.topbar.clavicleDampTitle);
    this.boneBadgeEl.title = t.topbar.boneBadgeTitle;
    this.fixerTopToggleBtnEl.title = t.topbar.fixerBtnTitle;
    this.updateFixerTopButtonText();

    // Left sidebar static strings & collapse handle
    const setIconBtn = (sel: string, icon: string, txt: string, title?: string): void => {
      const el = this.rootEl.querySelector<HTMLElement>(sel);
      if (!el) return;
      el.innerHTML = iconText(icon, txt);
      if (title !== undefined) el.title = title;
    };

    setIconBtn('#pick-files-btn', ICONS.plus, t.sidebar.addFileBtn, t.sidebar.addFileTitle);
    setIconBtn('#pick-folder-btn', ICONS.folder, t.sidebar.addFolderBtn, t.sidebar.addFolderTitle);
    setTxt(
      '#view-mode-btn',
      this.viewMode === 'tree' ? t.sidebar.viewTree : t.sidebar.viewList,
      t.sidebar.viewToggleTitle,
    );
    setIconBtn('#rescan-btn', ICONS.refresh, t.sidebar.rescanBtn, t.sidebar.rescanTitle);
    this.searchInputEl.placeholder = t.sidebar.searchPlaceholder;
    this.searchClearEl.title = t.sidebar.searchClearTitle;
    this.sidebarCollapseBtnEl.title = this.sidebarCollapsed
      ? t.sidebar.expandTitle
      : t.sidebar.collapseTitle;

    // Viewport camera buttons, shortcut bar, gizmo pill
    setTxt('[data-cam="front"]', t.viewport.camFront);
    setTxt('[data-cam="right_25d"]', t.viewport.camRight25d);
    setTxt('[data-cam="left"]', t.viewport.camLeft);
    setTxt('[data-cam="three_quarter"]', t.viewport.camThreeQuarter);
    const gizmoCloseBtn = this.rootEl.querySelector<HTMLElement>('#gizmo-close-btn');
    if (gizmoCloseBtn) gizmoCloseBtn.title = t.viewport.gizmoCloseTitle;
    const hintBar = this.rootEl.querySelector<HTMLElement>('#shortcut-hint-bar');
    if (hintBar) hintBar.innerHTML = this.buildShortcutHintHtml();

    // Bottom playback bar & theme switcher
    this.playBtnEl.title = t.bottombar.playPauseTitle;
    const stepPrev = this.rootEl.querySelector<HTMLElement>('#step-prev-btn');
    if (stepPrev) stepPrev.title = t.bottombar.stepPrevTitle;
    const stepNext = this.rootEl.querySelector<HTMLElement>('#step-next-btn');
    if (stepNext) stepNext.title = t.bottombar.stepNextTitle;
    const prevKf = this.rootEl.querySelector<HTMLElement>('#prev-kf-bar-btn');
    if (prevKf) prevKf.title = t.bottombar.prevKfTitle;
    const nextKf = this.rootEl.querySelector<HTMLElement>('#next-kf-bar-btn');
    if (nextKf) nextKf.title = t.bottombar.nextKfTitle;
    setIconBtn('#loop-btn', ICONS.loop, t.bottombar.loopBtn, t.bottombar.loopTitle);
    setTxt('#speed-field-label', t.bottombar.speedLabel);
    this.speedSliderEl.title = t.bottombar.speedTitle;
    setTxt('#inplace-btn', t.bottombar.inPlaceBtn, t.bottombar.inPlaceTitle);
    setTxt('#ground-btn', t.bottombar.groundSnapBtn, t.bottombar.groundSnapTitle);
    setIconBtn('#gizmo-mode-btn', ICONS.gizmo, t.bottombar.gizmoBtn, t.bottombar.gizmoTitle);
    setIconBtn('#weight-xray-btn', ICONS.xray, t.bottombar.weightXrayBtn, t.bottombar.weightXrayTitle);
    setTxt('#skeleton-btn', t.bottombar.skeletonBtn, t.bottombar.skeletonTitle);
    setTxt('#wireframe-btn', t.bottombar.wireframeBtn, t.bottombar.wireframeTitle);
    this.themeSwitcherEl.title = t.bottombar.themePickerTitle;
    this.themeShortLabelEl.textContent = t.bottombar.themeShortNames[this.activeTheme];
    this.themeSwitcherEl
      .querySelectorAll<HTMLButtonElement>('[data-theme-opt]')
      .forEach((btn) => {
        const th = btn.dataset.themeOpt as StudioThemeId;
        if (th && t.bottombar.themeNames[th]) {
          btn.title = t.bottombar.themeNames[th];
          btn.setAttribute('aria-label', t.bottombar.themeNames[th]);
        }
      });
    if (!this.copyPathBtnEl.classList.contains('copied')) {
      setIconBtn('#copy-path-btn', ICONS.copy, t.bottombar.copyClipBtn, t.bottombar.copyClipTitle);
    }

    // Drag & drop overlay
    setTxt('#drop-overlay-title', t.dropOverlay.title);
    setTxt('#drop-overlay-sub', t.dropOverlay.subtitle);

    // 3D floor +Z label + bound bone labels + Right Bone Fixer panel
    this.studio.refreshLocalization();
    this.fixerPanel.refreshLocalization();

    // Update active 3D gizmo pill text if visible
    const activeGizmoKey = this.studio.getSelectedGizmoBoneKey();
    if (activeGizmoKey) {
      const bound = this.studio.boneFixer.getRigBinding()?.bonesByKey.get(activeGizmoKey);
      const hipsHint = activeGizmoKey === 'hips' ? t.viewport.gizmoHipsHint : '';
      this.gizmoStatusTextEl.innerHTML = iconText(
        ICONS.gizmo,
        `${bound?.label ?? activeGizmoKey}${hipsHint}`,
      );
    }

    // Refresh dynamic lists & HUD readouts without touching loaded assets or mixer playback
    this.syncReferencePropUi();
    this.renderCharacterSelect();
    this.renderFilterPills();
    this.renderBrowser();
    this.renderTimelineDiamonds();
    this.updateBoneBadge(this.lastBoneSummary);
    if (this.activeCharacterEntry || this.selectedAnimFile) {
      this.updateHudText(this.lastClipDescriptor);
    } else if (this.characterOptions.length === 0) {
      this.setHudStrings(t.viewport.noCharacterTitle, t.viewport.noCharacterSub);
    }

    this.lastRenderedPlayState = null;
    this.lastRenderedReadout = '';
    if (this.lastPlaybackSnapshot) {
      this.handlePlaybackSnapshot(this.lastPlaybackSnapshot);
    } else {
      const playing = this.studio.getIsPlaying();
      this.playBtnEl.innerHTML = iconText(
        playing ? ICONS.pause : ICONS.play,
        playing ? t.bottombar.pause : t.bottombar.play,
      );
      this.timeReadoutEl.textContent = t.bottombar.frameReadout('00', '00', '0.00', '0.00', 30);
    }
  }

  private bindDomReferences(root: HTMLElement): void {
    this.charSelectEl = root.querySelector('#char-select') as HTMLSelectElement;
    this.charDropzoneEl = root.querySelector('#char-dropzone') as HTMLElement;
    this.nativeModeBtnEl = root.querySelector('#native-mode-btn') as HTMLButtonElement;
    this.retargetSwitcherEl = root.querySelector('#retarget-switcher') as HTMLElement;
    this.clavicleDampBtnEl = root.querySelector('#clavicle-damp-btn') as HTMLButtonElement;
    this.boneBadgeEl = root.querySelector('#bone-badge') as HTMLButtonElement;
    this.bonePopoverEl = root.querySelector('#bone-popover') as HTMLElement;
    this.fixerTopToggleBtnEl = root.querySelector('#fixer-top-toggle') as HTMLButtonElement;
    this.langSwitcherEl = root.querySelector('#lang-switcher') as HTMLElement;

    this.filterPillsEl = root.querySelector('#filter-pills') as HTMLElement;
    this.searchInputEl = root.querySelector('#search-input') as HTMLInputElement;
    this.searchClearEl = root.querySelector('#search-clear') as HTMLButtonElement;
    this.browserListEl = root.querySelector('#browser-list') as HTMLElement;
    this.viewModeBtnEl = root.querySelector('#view-mode-btn') as HTMLButtonElement;
    this.sidebarCollapseBtnEl = root.querySelector('#sidebar-collapse-btn') as HTMLButtonElement;

    this.refPropSectionEl = root.querySelector('#ref-prop-section') as HTMLElement;
    this.refPropToggleBtnEl = root.querySelector('#ref-prop-toggle-btn') as HTMLButtonElement;
    this.refPropBadgeEl = root.querySelector('#ref-prop-badge') as HTMLElement;
    this.refPropLoadBtnEl = root.querySelector('#ref-prop-load-btn') as HTMLButtonElement;
    this.refPropFilenameEl = root.querySelector('#ref-prop-filename') as HTMLElement;
    this.refPropVisBtnEl = root.querySelector('#ref-prop-vis-btn') as HTMLButtonElement;
    this.refPropRemoveBtnEl = root.querySelector('#ref-prop-remove-btn') as HTMLButtonElement;
    this.refPropResetBtnEl = root.querySelector('#ref-prop-reset-btn') as HTMLButtonElement;
    this.refPropPosXRangeEl = root.querySelector('#ref-prop-posx-range') as HTMLInputElement;
    this.refPropPosXNumEl = root.querySelector('#ref-prop-posx-num') as HTMLInputElement;
    this.refPropPosYRangeEl = root.querySelector('#ref-prop-posy-range') as HTMLInputElement;
    this.refPropPosYNumEl = root.querySelector('#ref-prop-posy-num') as HTMLInputElement;
    this.refPropPosZRangeEl = root.querySelector('#ref-prop-posz-range') as HTMLInputElement;
    this.refPropPosZNumEl = root.querySelector('#ref-prop-posz-num') as HTMLInputElement;
    this.refPropRotYRangeEl = root.querySelector('#ref-prop-roty-range') as HTMLInputElement;
    this.refPropRotYNumEl = root.querySelector('#ref-prop-roty-num') as HTMLInputElement;
    this.refPropRot90BtnEl = root.querySelector('#ref-prop-rot90-btn') as HTMLButtonElement;
    this.refPropScaleRangeEl = root.querySelector('#ref-prop-scale-range') as HTMLInputElement;
    this.refPropScaleNumEl = root.querySelector('#ref-prop-scale-num') as HTMLInputElement;
    this.refPropOpacityRangeEl = root.querySelector('#ref-prop-opacity-range') as HTMLInputElement;
    this.refPropOpacityNumEl = root.querySelector('#ref-prop-opacity-num') as HTMLInputElement;
    this.refPropSaddleBtnEl = root.querySelector('#ref-prop-saddle-btn') as HTMLButtonElement;
    this.refPropAnimBtnEl = root.querySelector('#ref-prop-anim-btn') as HTMLButtonElement;
    this.refPropClipSelectEl = root.querySelector('#ref-prop-clip-select') as HTMLSelectElement;

    this.hudTitleEl = root.querySelector('#hud-title') as HTMLElement;
    this.hudSubtitleEl = root.querySelector('#hud-subtitle') as HTMLElement;
    this.gizmoStatusPillEl = root.querySelector('#gizmo-status-pill') as HTMLElement;
    this.gizmoStatusTextEl = root.querySelector('#gizmo-status-text') as HTMLElement;
    this.fpsPillEl = root.querySelector('#fps-pill') as HTMLElement;
    this.loadingBannerEl = root.querySelector('#loading-banner') as HTMLElement;
    this.jointHoverTooltipEl = root.querySelector('#joint-hover-tooltip') as HTMLElement;
    this.gizmoToggleBtnEl = root.querySelector('#gizmo-mode-btn') as HTMLButtonElement;
    this.weightXrayBtnEl = root.querySelector('#weight-xray-btn') as HTMLButtonElement;
    this.themeSwitcherEl = root.querySelector('#theme-switcher') as HTMLElement;
    this.themeShortLabelEl = root.querySelector('#theme-short-label') as HTMLElement;

    this.playBtnEl = root.querySelector('#play-btn') as HTMLButtonElement;
    this.scrubberEl = root.querySelector('#scrubber') as HTMLInputElement;
    this.kfDiamondTrackEl = root.querySelector('#kf-diamond-track') as HTMLElement;
    this.timeReadoutEl = root.querySelector('#time-readout') as HTMLElement;
    this.speedSliderEl = root.querySelector('#speed-slider') as HTMLInputElement;
    this.speedPillsContainerEl = root.querySelector('#speed-pills') as HTMLElement;
    this.copyPathBtnEl = root.querySelector('#copy-path-btn') as HTMLButtonElement;
    this.globalDropOverlayEl = root.querySelector('#global-drop-overlay') as HTMLElement;
    this.toastEl = root.querySelector('#toast') as HTMLElement;

    this.charFileInputEl = root.querySelector('#char-file-input') as HTMLInputElement;
    this.animFilesInputEl = root.querySelector('#anim-files-input') as HTMLInputElement;
    this.animFolderInputEl = root.querySelector('#anim-folder-input') as HTMLInputElement;
    this.propFileInputEl = root.querySelector('#prop-file-input') as HTMLInputElement;

    this.renderSpeedPills(1.0);
  }

  private initStudioScene(viewportEl: HTMLElement): void {
    this.studio = new StudioScene(viewportEl);
    this.studio.onFpsUpdate = (fps) => {
      this.fpsPillEl.textContent = `${fps} FPS`;
    };
    this.studio.onPlaybackUpdate = (snap) => this.handlePlaybackSnapshot(snap);

    this.studio.onJointHover = (hover) => {
      if (!hover) {
        this.jointHoverTooltipEl.classList.remove('visible');
        return;
      }
      this.jointHoverTooltipEl.innerHTML = iconText(ICONS.gizmo, hover.label);
      this.jointHoverTooltipEl.style.left = `${hover.clientX + 14}px`;
      this.jointHoverTooltipEl.style.top = `${hover.clientY - 12}px`;
      this.jointHoverTooltipEl.classList.add('visible');
    };

    this.studio.onBoneSelectedFromGizmo = (boneKey, boneLabel) => {
      if (!boneKey) {
        this.gizmoStatusPillEl.classList.remove('visible');
        return;
      }
      const hipsHint = boneKey === 'hips' ? i18n.t().viewport.gizmoHipsHint : '';
      this.gizmoStatusTextEl.innerHTML = iconText(
        ICONS.gizmo,
        `${boneLabel ?? boneKey}${hipsHint}`,
      );
      this.gizmoStatusPillEl.classList.add('visible');
      this.fixerPanel.activateBoneFromGizmo(boneKey);
    };

    this.studio.onGizmoDragStart = () => {
      if (this.studio.boneFixer.isBypassOriginalMode()) {
        this.studio.boneFixer.setBypassOriginalMode(false);
      }
      if (this.studio.boneFixer.getLayerMode() === 'keyframe' && this.studio.getIsPlaying()) {
        this.studio.setPlaying(false);
      }
    };

    this.studio.onGizmoRotatedBone = (boneKey, angles) => {
      this.fixerPanel.applyGizmoRotationToActiveLayer(boneKey, angles);
    };

    this.studio.onGizmoTranslatedHipsY = (offsetYMeters) => {
      this.fixerPanel.applyGizmoHipsYTranslation(offsetYMeters);
    };
  }

  private initBoneFixerPanel(panelEl: HTMLElement): void {
    this.fixerPanel = new BoneFixerPanel(
      panelEl,
      this.studio.boneFixer,
      this.studio.skinWeightDoctor,
      {
        getFrameInfo: () => this.studio.getCurrentFrameInfo(),
        pauseForKeyframeEdit: () => {
          if (this.studio.getIsPlaying()) {
            this.studio.setPlaying(false);
          }
        },
        jumpToKeyframeDelta: (dir) => {
          this.jumpToAdjacentKeyframe(dir);
        },
        onBoneFocusedFromPanel: (boneKey) => {
          // If a 3D gizmo is already active or 3D Gizmo mode is pinned ON, follow the panel selection!
          if (
            this.studio.getSelectedGizmoBoneKey() !== null ||
            this.studio.isGizmoPickerPinned()
          ) {
            this.studio.selectGizmoBone(boneKey, false);
            const binding = this.studio.boneFixer.getRigBinding();
            const bound = binding?.bonesByKey.get(boneKey);
            if (bound) {
              const hipsHint = boneKey === 'hips' ? i18n.t().viewport.gizmoHipsHint : '';
              this.gizmoStatusTextEl.innerHTML = iconText(
                ICONS.gizmo,
                `${bound.label}${hipsHint}`,
              );
              this.gizmoStatusPillEl.classList.add('visible');
            }
          }
        },
        onOffsetsChanged: () => {
          this.studio.refreshPoseNow();
          this.updateFixerTopButtonText();
        },
        onKeyframesStructureChanged: () => {
          this.renderTimelineDiamonds();
          this.updateFixerTopButtonText();
        },
        onPanelToggle: (isOpen) => {
          this.rootEl.classList.toggle('fixer-open', isOpen);
          this.fixerTopToggleBtnEl.classList.toggle('active', isOpen);
        },
        getProportionIkSettings: () => this.proportionIkSettings,
        onProportionIkChanged: (next, immediate) => {
          this.handleProportionIkSettingsChanged(next, immediate);
        },
        isDebugCapsulesVisible: () => this.studio.isDebugCapsulesVisible(),
        onToggleDebugCapsules: () => {
          const next = !this.studio.isDebugCapsulesVisible();
          this.studio.setDebugCapsulesVisible(next);
          return next;
        },
        onWeightXRayToggled: (enabled) => {
          this.weightXrayBtnEl.classList.toggle('active', enabled);
        },
        onWeightDoctorActionFeedback: (message) => {
          this.showToast(message);
        },
        onExportBakedGlb: async (mode, optimize) => {
          await this.exportFixedGlb(mode, optimize);
        },
        onCopyOffsetsJson: async () => {
          await this.copyFixerOffsetsJson();
        },
      },
    );
  }

  private renderTimelineDiamonds(): void {
    if (!this.kfDiamondTrackEl) return;
    this.kfDiamondTrackEl.innerHTML = '';

    const { currentFrame, totalFrames } = this.studio.getCurrentFrameInfo();
    if (totalFrames <= 0) return;

    const markers = this.studio.boneFixer.getTimelineKeyframeSummary(
      this.studio.boneFixer.getFocusedBoneKeys(),
    );
    if (markers.length === 0) return;

    const frag = document.createDocumentFragment();
    for (const m of markers) {
      if (m.frame < 0 || m.frame > totalFrames) continue;
      const pct = totalFrames > 0 ? (m.frame / totalFrames) * 100 : 0;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.kfFrame = String(m.frame);
      btn.className = `kf-diamond-marker${m.isFocusedBone ? ' focused' : ''}${m.frame === currentFrame ? ' current' : ''}`;
      btn.style.left = `${pct}%`;
      btn.textContent = '◆';
      btn.title = i18n.t().fixer.diamondTooltip(m.frame, m.boneKeys.join(', '));
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.studio.seekToFrame(m.frame, true);
      });
      frag.appendChild(btn);
    }
    this.kfDiamondTrackEl.appendChild(frag);
    this.lastDiamondHighlightFrame = currentFrame;
  }

  private highlightCurrentDiamondFrame(currentFrame: number): void {
    if (this.lastDiamondHighlightFrame === currentFrame || !this.kfDiamondTrackEl) {
      return;
    }
    this.lastDiamondHighlightFrame = currentFrame;
    const nodes = this.kfDiamondTrackEl.querySelectorAll<HTMLElement>('.kf-diamond-marker');
    for (let i = 0; i < nodes.length; i++) {
      const f = Number(nodes[i].dataset.kfFrame);
      nodes[i].classList.toggle('current', f === currentFrame);
    }
  }

  private jumpToAdjacentKeyframe(dir: -1 | 1): void {
    const markers = this.studio.boneFixer.getTimelineKeyframeSummary(
      this.studio.boneFixer.getFocusedBoneKeys(),
    );
    if (markers.length === 0) {
      this.showToast(i18n.t().toasts.noKeyframesYet);
      return;
    }

    const { currentFrame } = this.studio.getCurrentFrameInfo();
    if (dir > 0) {
      const next = markers.find((m) => m.frame > currentFrame) ?? markers[0];
      this.studio.seekToFrame(next.frame, true);
    } else {
      let prev = markers[markers.length - 1];
      for (let i = markers.length - 1; i >= 0; i--) {
        if (markers[i].frame < currentFrame) {
          prev = markers[i];
          break;
        }
      }
      this.studio.seekToFrame(prev.frame, true);
    }
  }

  private hasActiveProportionIk(): boolean {
    const p = this.proportionIkSettings;
    return (
      p.torsoHeadCollisionIk ||
      p.footGroundIk ||
      p.jointStrainLimitPct > 0.2
    );
  }

  private handleProportionIkSettingsChanged(
    next: ProportionIkSettings,
    immediate: boolean,
  ): void {
    this.proportionIkSettings = { ...next };
    this.studio.setDebugCapsuleMarginCm(next.capsuleMarginCm);
    this.updateFixerTopButtonText();

    window.clearTimeout(this.proportionReapplyTimer);
    const applyNow = (): void => {
      const normTime = this.studio.getNormalizedTime();
      const exactTime = this.studio.getCurrentTime();
      const wasPlaying = this.studio.getIsPlaying();
      void this.applyActiveClipToStage(normTime, wasPlaying, exactTime);
    };

    if (immediate) {
      applyNow();
    } else {
      this.proportionReapplyTimer = window.setTimeout(applyNow, 25);
    }
  }

  private updateFixerTopButtonText(): void {
    const t = i18n.t().topbar;
    const count =
      this.studio.boneFixer.getModifiedCount() +
      (this.hasActiveProportionIk() ? 1 : 0);
    this.fixerTopToggleBtnEl.innerHTML = iconText(
      ICONS.bone,
      count > 0 ? t.fixerBtnCount(count) : t.fixerBtn,
    );
  }

  public setStudioTheme(themeId: StudioThemeId): void {
    if (!(STUDIO_THEME_IDS as readonly string[]).includes(themeId)) return;
    this.activeTheme = themeId;
    document.documentElement.dataset.theme = themeId;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themeId);
    } catch {
      // Ignore storage errors
    }
    this.studio.applyStudioTheme(themeId);
    this.themeShortLabelEl.textContent = i18n.t().bottombar.themeShortNames[themeId];
    this.themeSwitcherEl
      .querySelectorAll<HTMLButtonElement>('[data-theme-opt]')
      .forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.themeOpt === themeId);
      });
  }

  public setSidebarCollapsed(collapsed: boolean): void {
    this.sidebarCollapsed = collapsed;
    this.rootEl.classList.toggle('sidebar-collapsed', collapsed);
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    const sb = i18n.t().sidebar;
    this.sidebarCollapseBtnEl.innerHTML = collapsed
      ? ICONS.chevronRight
      : ICONS.chevronLeft;
    this.sidebarCollapseBtnEl.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    this.sidebarCollapseBtnEl.title = collapsed ? sb.expandTitle : sb.collapseTitle;
  }

  private renderSpeedPills(activeSpeed: number): void {
    this.speedPillsContainerEl.innerHTML = '';
    for (const preset of SPEED_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `speed-pill${Math.abs(activeSpeed - preset) < 0.01 ? ' active' : ''}`;
      btn.textContent = `${preset.toFixed(preset === 0.25 ? 2 : 1)}x`;
      btn.addEventListener('click', () => this.setSpeed(preset));
      this.speedPillsContainerEl.appendChild(btn);
    }
  }

  private setSpeed(speed: number): void {
    this.studio.setPlaybackSpeed(speed);
    this.speedSliderEl.value = String(speed);
    this.renderSpeedPills(speed);
  }

  private bindEvents(): void {
    // Language switcher (`EN | TR`, persisted to localStorage)
    this.langSwitcherEl.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lang = btn.dataset.lang as LanguageCode;
        i18n.setLang(lang);
      });
    });

    // Character selection
    this.charSelectEl.addEventListener('change', () => {
      const id = this.charSelectEl.value;
      const found = this.characterOptions.find((c) => c.id === id);
      if (found) {
        void this.selectCharacter(found);
      }
    });

    // Character dropzone click + drag & drop
    this.charDropzoneEl.addEventListener('click', () => this.charFileInputEl.click());
    this.charFileInputEl.addEventListener('change', () => {
      const file = this.charFileInputEl.files?.[0];
      if (file) void this.ingestExternalCharacterFile(file);
      this.charFileInputEl.value = '';
    });

    this.charDropzoneEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.charDropzoneEl.classList.add('drag-over');
      this.globalDropOverlayEl.classList.remove('visible');
    });
    this.charDropzoneEl.addEventListener('dragleave', () => {
      this.charDropzoneEl.classList.remove('drag-over');
    });
    this.charDropzoneEl.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.charDropzoneEl.classList.remove('drag-over');
      this.globalDropOverlayEl.classList.remove('visible');
      const file = Array.from(e.dataTransfer?.files ?? []).find((f) =>
        /\.(glb|fbx)$/i.test(f.name),
      );
      if (file) {
        void this.ingestExternalCharacterFile(file);
      } else {
        this.showToast(i18n.t().toasts.dropValidChar);
      }
    });

    // Retarget mode comparison toggle (`Smart (Delta)` | `Simple (Direct)`) + Clavicle Dampening (~60%)
    this.retargetSwitcherEl
      .querySelectorAll<HTMLButtonElement>('[data-retarget]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextMode = btn.dataset.retarget as RetargetMode;
          if (this.retargetMode === nextMode) return;
          this.retargetMode = nextMode;
          this.retargetSwitcherEl
            .querySelectorAll('[data-retarget]')
            .forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.retarget === nextMode));
          this.clavicleDampBtnEl.disabled = nextMode === 'direct';
          const normTime = this.studio.getNormalizedTime();
          const wasPlaying = this.studio.getIsPlaying();
          void this.applyActiveClipToStage(normTime, wasPlaying);
        });
      });

    this.clavicleDampBtnEl.addEventListener('click', () => {
      this.clavicleDampeningEnabled = !this.clavicleDampeningEnabled;
      this.clavicleDampBtnEl.classList.toggle('active', this.clavicleDampeningEnabled);
      const normTime = this.studio.getNormalizedTime();
      const wasPlaying = this.studio.getIsPlaying();
      void this.applyActiveClipToStage(normTime, wasPlaying);
    });

    // Native skeleton comparison toggle
    this.nativeModeBtnEl.addEventListener('click', () => {
      this.nativeSkeletonOnly = !this.nativeSkeletonOnly;
      this.nativeModeBtnEl.classList.toggle('active', this.nativeSkeletonOnly);
      this.retargetSwitcherEl.classList.toggle('disabled', this.nativeSkeletonOnly);
      this.charSelectEl.disabled = this.nativeSkeletonOnly;
      const normTime = this.studio.getNormalizedTime();
      void this.refreshStageAndClip(normTime);
    });

    // Bone badge popover & Fixer panel toggle
    this.fixerTopToggleBtnEl.addEventListener('click', () => {
      this.fixerPanel.toggleOpen();
    });

    this.boneBadgeEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.bonePopoverEl.classList.toggle('open');
    });
    document.addEventListener(
      'click',
      (e) => {
        if (!this.bonePopoverEl.contains(e.target as Node)) {
          this.bonePopoverEl.classList.remove('open');
        }
      },
      { signal: this.eventsAbort.signal },
    );

    // Sidebar collapse edge handle (`<` / `>`)
    this.sidebarCollapseBtnEl.addEventListener('click', () => {
      this.setSidebarCollapsed(!this.sidebarCollapsed);
    });

    // Studio 4-Theme Switcher (`graphite`, `obsidian`, `light`, `slate`)
    this.themeSwitcherEl
      .querySelectorAll<HTMLButtonElement>('[data-theme-opt]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const th = btn.dataset.themeOpt as StudioThemeId;
          if (th) this.setStudioTheme(th);
        });
      });

    // Sidebar controls
    this.rootEl.querySelector('#pick-files-btn')?.addEventListener('click', () => {
      this.animFilesInputEl.click();
    });
    this.rootEl.querySelector('#pick-folder-btn')?.addEventListener('click', () => {
      this.animFolderInputEl.click();
    });
    this.animFilesInputEl.addEventListener('change', () => {
      if (this.animFilesInputEl.files?.length) {
        void this.ingestDroppedAnimationFiles(Array.from(this.animFilesInputEl.files));
      }
      this.animFilesInputEl.value = '';
    });
    this.animFolderInputEl.addEventListener('change', () => {
      if (this.animFolderInputEl.files?.length) {
        void this.ingestDroppedAnimationFiles(Array.from(this.animFolderInputEl.files), false);
      }
      this.animFolderInputEl.value = '';
    });

    this.viewModeBtnEl.addEventListener('click', () => {
      this.viewMode = this.viewMode === 'tree' ? 'flat' : 'tree';
      const s = i18n.t().sidebar;
      this.viewModeBtnEl.textContent = this.viewMode === 'tree' ? s.viewTree : s.viewList;
      this.renderBrowser();
    });

    this.rootEl.querySelector('#rescan-btn')?.addEventListener('click', () => {
      void this.scanLocalDirectories(true);
    });

    // Instant Search
    this.searchInputEl.addEventListener('input', () => {
      this.searchQuery = this.searchInputEl.value.trim();
      this.searchClearEl.classList.toggle('visible', this.searchQuery.length > 0);
      this.renderBrowser();
    });
    this.searchClearEl.addEventListener('click', () => {
      this.searchInputEl.value = '';
      this.searchQuery = '';
      this.searchClearEl.classList.remove('visible');
      this.renderBrowser();
      this.searchInputEl.focus();
    });

    // Camera Presets
    this.rootEl.querySelectorAll<HTMLButtonElement>('.cam-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.cam as CameraPresetId;
        this.rootEl.querySelectorAll('.cam-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.studio.applyCameraPreset(preset, false);
      });
    });

    // Transport & Scrubber (action.time ONLY modified on manual user scrub or -1/+1 frame step!)
    this.playBtnEl.addEventListener('click', () => {
      this.studio.togglePlayPause();
    });
    this.rootEl.querySelector('#step-prev-btn')?.addEventListener('click', () => {
      this.studio.stepFrames(-1);
    });
    this.rootEl.querySelector('#step-next-btn')?.addEventListener('click', () => {
      this.studio.stepFrames(1);
    });
    this.rootEl.querySelector('#prev-kf-bar-btn')?.addEventListener('click', () => {
      this.jumpToAdjacentKeyframe(-1);
    });
    this.rootEl.querySelector('#next-kf-bar-btn')?.addEventListener('click', () => {
      this.jumpToAdjacentKeyframe(1);
    });

    const loopBtn = this.rootEl.querySelector('#loop-btn') as HTMLButtonElement;
    loopBtn.addEventListener('click', () => {
      this.loopEnabled = !this.loopEnabled;
      loopBtn.classList.toggle('active', this.loopEnabled);
      this.studio.setLoopEnabled(this.loopEnabled);
    });

    this.scrubberEl.addEventListener('pointerdown', () => {
      this.isScrubbing = true;
    });
    this.scrubberEl.addEventListener('input', () => {
      if (!this.isScrubbing) return;
      const val = parseFloat(this.scrubberEl.value);
      if (Number.isFinite(val)) {
        this.studio.seekTime(val, true);
      }
    });
    const endScrub = (): void => {
      this.isScrubbing = false;
    };
    window.addEventListener('pointerup', endScrub, { signal: this.eventsAbort.signal });
    window.addEventListener('pointercancel', endScrub, { signal: this.eventsAbort.signal });

    this.speedSliderEl.addEventListener('input', () => {
      const s = parseFloat(this.speedSliderEl.value);
      if (Number.isFinite(s)) {
        this.studio.setPlaybackSpeed(s);
        this.renderSpeedPills(s);
      }
    });

    // Studio toggles
    const inPlaceBtn = this.rootEl.querySelector('#inplace-btn') as HTMLButtonElement;
    inPlaceBtn.addEventListener('click', () => {
      this.inPlaceEnabled = !this.inPlaceEnabled;
      this.studio.setInPlaceMode(this.inPlaceEnabled);
      inPlaceBtn.classList.toggle('active', this.inPlaceEnabled);
      const normTime = this.studio.getNormalizedTime();
      const wasPlaying = this.studio.getIsPlaying();
      void this.applyActiveClipToStage(normTime, wasPlaying);
    });

    const groundBtn = this.rootEl.querySelector('#ground-btn') as HTMLButtonElement;
    groundBtn.addEventListener('click', () => {
      this.groundSnapEnabled = !this.groundSnapEnabled;
      groundBtn.classList.toggle('active', this.groundSnapEnabled);
      this.studio.setGroundSnap(this.groundSnapEnabled);
    });

    this.gizmoToggleBtnEl.addEventListener('click', () => {
      const nextPinned = !this.studio.isGizmoPickerPinned();
      this.studio.setGizmoPickerPinned(nextPinned);
      this.gizmoToggleBtnEl.classList.toggle('active', nextPinned);
      if (!nextPinned && this.studio.getSelectedGizmoBoneKey() !== null) {
        this.studio.selectGizmoBone(null, true);
      }
    });

    this.rootEl.querySelector('#gizmo-close-btn')?.addEventListener('click', () => {
      this.studio.selectGizmoBone(null, true);
    });

    this.weightXrayBtnEl.addEventListener('click', () => {
      const enabled = this.studio.toggleWeightXRay();
      this.weightXrayBtnEl.classList.toggle('active', enabled);
      if (enabled) {
        this.fixerPanel.focusWeightXRaySection();
      } else {
        this.fixerPanel.syncAllControls();
      }
    });

    const skelBtn = this.rootEl.querySelector('#skeleton-btn') as HTMLButtonElement;
    skelBtn.addEventListener('click', () => {
      this.skeletonEnabled = !this.skeletonEnabled;
      skelBtn.classList.toggle('active', this.skeletonEnabled);
      this.studio.setSkeletonVisible(this.skeletonEnabled);
    });

    const wireBtn = this.rootEl.querySelector('#wireframe-btn') as HTMLButtonElement;
    wireBtn.addEventListener('click', () => {
      this.wireframeEnabled = !this.wireframeEnabled;
      wireBtn.classList.toggle('active', this.wireframeEnabled);
      this.studio.setWireframe(this.wireframeEnabled);
    });

    // Copy Clip Name & Path
    this.copyPathBtnEl.addEventListener('click', () => {
      void this.copyCurrentClipInfo();
    });

    // Reference Prop (Guide Only — Never Exported) collapsible section & controls
    this.bindReferencePropEvents();

    // Global window Drag & Drop
    const sig = { signal: this.eventsAbort.signal };
    let dragDepth = 0;
    window.addEventListener(
      'dragenter',
      (e) => {
        if (!e.dataTransfer?.types.includes('Files')) return;
        dragDepth += 1;
        if (
          !this.charDropzoneEl.contains(e.target as Node) &&
          !this.refPropSectionEl.contains(e.target as Node)
        ) {
          this.globalDropOverlayEl.classList.add('visible');
        }
      },
      sig,
    );
    window.addEventListener(
      'dragover',
      (e) => {
        if (!e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
      },
      sig,
    );
    window.addEventListener(
      'dragleave',
      () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) {
          this.globalDropOverlayEl.classList.remove('visible');
        }
      },
      sig,
    );
    window.addEventListener(
      'drop',
      (e) => {
        dragDepth = 0;
        this.globalDropOverlayEl.classList.remove('visible');
        if (
          this.charDropzoneEl.contains(e.target as Node) ||
          this.refPropSectionEl.contains(e.target as Node)
        ) {
          return;
        }
        e.preventDefault();
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length > 0) {
          void this.ingestDroppedAnimationFiles(files, true);
        }
      },
      sig,
    );

    // Track Ctrl key state for 3D Joint Picker dots
    window.addEventListener(
      'keyup',
      (e) => {
        if (e.key === 'Control' || !e.ctrlKey) {
          this.studio.setCtrlKeyHeld(false);
        }
      },
      sig,
    );
    window.addEventListener(
      'blur',
      () => {
        this.studio.setCtrlKeyHeld(false);
      },
      sig,
    );

    // Keyboard Shortcuts: Space, Left/Right Frame Step, Up/Down Clip Nav, 'K' Keyframe, '[/]' KF Nav, 'B' Compare, 'Esc' Gizmo Close, '/' Search
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Control' || e.ctrlKey) {
          this.studio.setCtrlKeyHeld(true);
        }

        const target = e.target as HTMLElement | null;
        const isTextInput =
          target instanceof HTMLInputElement &&
          (target.type === 'text' || target.type === 'search');
        const isNumberInput =
          target instanceof HTMLInputElement && target.type === 'number';
        const isRangeInput =
          target instanceof HTMLInputElement && target.type === 'range';
        const isSelect = target instanceof HTMLSelectElement;

        if (e.key === 'Escape') {
          if (isTextInput || isNumberInput || isRangeInput) {
            target.blur();
            return;
          }
          if (this.studio.getSelectedGizmoBoneKey() !== null) {
            e.preventDefault();
            this.studio.selectGizmoBone(null, true);
            return;
          }
        }

        if (isNumberInput) {
          return;
        }

        if (e.key === '/' && !isTextInput) {
          e.preventDefault();
          this.searchInputEl.focus();
          this.searchInputEl.select();
          return;
        }

        if (isTextInput || isSelect) {
          // Still allow ArrowUp / ArrowDown clip stepping while typing in search/subclip filter!
          if (isTextInput && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            this.navigateAdjacentClip(e.key === 'ArrowDown' ? 1 : -1);
          }
          return;
        }

        if (e.code === 'Space') {
          e.preventDefault();
          this.studio.togglePlayPause();
        } else if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          this.fixerPanel.toggleBeforeAfter();
        } else if ((e.key === 'k' || e.key === 'K') && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          this.fixerPanel.addKeyframeForFocusedBones();
        } else if (
          (e.key === 'r' || e.key === 'R') &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          this.studio.getSelectedGizmoBoneKey() === 'hips'
        ) {
          e.preventDefault();
          this.studio.setGizmoTransformMode('rotate');
        } else if (
          (e.key === 't' || e.key === 'T') &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          this.studio.getSelectedGizmoBoneKey() === 'hips'
        ) {
          e.preventDefault();
          this.studio.setGizmoTransformMode('translate');
        } else if (e.key === '[' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          this.jumpToAdjacentKeyframe(-1);
        } else if (e.key === ']' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          this.jumpToAdjacentKeyframe(1);
        } else if (e.key === 'ArrowLeft' && !isRangeInput) {
          e.preventDefault();
          this.studio.stepFrames(e.shiftKey ? -5 : -1);
        } else if (e.key === 'ArrowRight' && !isRangeInput) {
          e.preventDefault();
          this.studio.stepFrames(e.shiftKey ? 5 : 1);
        } else if (e.key === 'ArrowDown' && !isRangeInput) {
          e.preventDefault();
          this.navigateAdjacentClip(1);
        } else if (e.key === 'ArrowUp' && !isRangeInput) {
          e.preventDefault();
          this.navigateAdjacentClip(-1);
        }
      },
      sig,
    );
  }

  private async bootstrap(): Promise<void> {
    await this.scanLocalDirectories(false);

    // Auto-load first discovered `.glb` character model or first candidate
    if (this.characterOptions.length > 0) {
      const preferred =
        this.characterOptions.find((c) => c.rootId === 'public' && c.ext === '.glb') ??
        this.characterOptions.find((c) => c.ext === '.glb') ??
        this.characterOptions[0];
      await this.selectCharacter(preferred);
    } else {
      const vp = i18n.t().viewport;
      this.setHudStrings(vp.noCharacterTitle, vp.noCharacterSub);
    }
  }

  private async scanLocalDirectories(notifyToast: boolean): Promise<void> {
    try {
      const res = await fetch('/api/scan');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ScanApiResponse;

      this.scannedTree = data.tree;
      this.allFiles = [...this.droppedFiles, ...data.files];

      // Merge discovered character models with any custom dropped characters
      const droppedChars = this.characterOptions.filter((c) => Boolean(c.localBlobUrl));
      const seenPaths = new Set<string>(droppedChars.map((c) => c.id));
      const mergedChars = [...droppedChars];
      for (const c of data.characterCandidates) {
        if (!seenPaths.has(c.id)) {
          seenPaths.add(c.id);
          mergedChars.push(c);
        }
      }
      this.characterOptions = mergedChars;

      this.renderCharacterSelect();
      this.renderFilterPills();
      this.renderBrowser();

      if (notifyToast) {
        this.showToast(i18n.t().toasts.scannedCount(data.files.length));
      }
    } catch (err) {
      console.error('Local directory scan error:', err);
      this.showToast(i18n.t().toasts.scanFailed);
    }
  }

  private formatCharacterLabel(entry: ScannedFileEntry): string {
    if (entry.localBlobUrl) {
      return `${entry.name} [${i18n.t().topbar.externalTag}]`;
    }
    const stem = entry.name.replace(/\.(glb|fbx)$/i, '');
    const cleanStem = stem.replace(/^char_\d+[_-]+/i, '');
    if (cleanStem && cleanStem.toLowerCase() !== stem.toLowerCase()) {
      const pretty = cleanStem
        .split(/[_-]+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      return `${pretty} — ${entry.name}`;
    }
    const tag = entry.rootId === 'downloads' ? 'Downloads' : entry.rootId;
    return `${entry.name} [${tag}]`;
  }

  private renderCharacterSelect(): void {
    this.charSelectEl.innerHTML = '';
    if (this.characterOptions.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = i18n.t().topbar.charPlaceholder;
      this.charSelectEl.appendChild(opt);
      return;
    }

    for (const c of this.characterOptions) {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = this.formatCharacterLabel(c);
      if (this.activeCharacterEntry?.id === c.id) {
        opt.selected = true;
      }
      this.charSelectEl.appendChild(opt);
    }
  }

  private async selectCharacter(entry: ScannedFileEntry): Promise<void> {
    const seq = ++this.loadSeq;
    this.setLoading(true, i18n.t().viewport.loadingCharNamed(entry.name));
    try {
      const bundle = await this.loader.loadAsset(entry);
      if (seq !== this.loadSeq) return;

      this.activeCharacterEntry = entry;
      this.activeCharacterBundle = bundle;
      this.charSelectEl.value = entry.id;

      if (this.nativeSkeletonOnly) {
        this.nativeSkeletonOnly = false;
        this.nativeModeBtnEl.classList.remove('active');
        this.retargetSwitcherEl.classList.remove('disabled');
        this.charSelectEl.disabled = false;
      }

      const preserveNorm = this.studio.getNormalizedTime();
      this.mountedRigKey = '';
      await this.refreshStageAndClip(preserveNorm);
    } catch (err) {
      console.error('Character load error:', err);
      this.showToast(i18n.t().toasts.charLoadFailed(entry.name));
    } finally {
      if (seq === this.loadSeq) this.setLoading(false);
    }
  }

  private async ingestExternalCharacterFile(file: File): Promise<void> {
    const extMatch = file.name.toLowerCase().match(/\.(glb|fbx)$/);
    if (!extMatch) {
      this.showToast(i18n.t().toasts.onlyGlbFbxChar);
      return;
    }
    const blobUrl = URL.createObjectURL(file);
    const entry: ScannedFileEntry = {
      id: `char-drop:${Date.now()}:${file.name}`,
      name: file.name,
      ext: extMatch[0] as AssetExtension,
      path: file.name,
      relativePath: file.name,
      rootId: 'dropped',
      rootLabel: 'Dropped',
      category: 'dropped',
      sizeBytes: file.size,
      mtimeMs: file.lastModified,
      isCharacterCandidate: true,
      localBlobUrl: blobUrl,
    };

    this.characterOptions.unshift(entry);
    this.renderCharacterSelect();
    await this.selectCharacter(entry);
    this.showToast(i18n.t().toasts.charLoaded(file.name));
  }

  private async ingestDroppedAnimationFiles(
    rawFiles: File[],
    autoPlayFirst = true,
  ): Promise<void> {
    const valid = rawFiles.filter((f) => /\.(glb|fbx)$/i.test(f.name));
    if (valid.length === 0) {
      this.showToast(i18n.t().toasts.noGlbFbxFound);
      return;
    }

    const added: ScannedFileEntry[] = [];
    for (const file of valid) {
      const ext = (file.name.toLowerCase().endsWith('.glb') ? '.glb' : '.fbx') as AssetExtension;
      const rel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const entry: ScannedFileEntry = {
        id: `dropped:${Date.now()}:${Math.random().toString(36).slice(2, 7)}:${rel}`,
        name: file.name,
        ext,
        path: rel,
        relativePath: rel,
        rootId: 'dropped',
        rootLabel: 'Dropped',
        category: 'dropped',
        sizeBytes: file.size,
        mtimeMs: file.lastModified,
        isCharacterCandidate: false,
        localBlobUrl: URL.createObjectURL(file),
      };
      this.droppedFiles.unshift(entry);
      added.push(entry);
    }

    this.allFiles = [
      ...this.droppedFiles,
      ...this.allFiles.filter((f) => !f.localBlobUrl),
    ];

    if (this.activeCategory !== 'all' && this.activeCategory !== 'dropped') {
      this.activeCategory = 'all';
    }
    this.renderFilterPills();
    this.renderBrowser();

    if (autoPlayFirst && added.length > 0) {
      const first = added[0];
      const bundle = await this.loader.loadAsset(first);
      // Smart convenience: if user dragged a pure character model (0 animations + meshes), load as Active Character!
      if (bundle.animations.length === 0 && bundle.hasMeshes && added.length === 1) {
        this.characterOptions.unshift(first);
        this.renderCharacterSelect();
        await this.selectCharacter(first);
        this.showToast(i18n.t().toasts.noAnimLoadedAsChar(first.name));
        return;
      }
      await this.selectAnimationFile(first, 0);
      this.showToast(
        added.length === 1
          ? i18n.t().toasts.singleFileLoaded(first.name, bundle.animations.length)
          : i18n.t().toasts.multiFilesAdded(added.length),
      );
    } else {
      this.showToast(i18n.t().toasts.multiFilesAdded(added.length));
    }
  }

  private resetLiveAdjustmentsForPreBakedBundle(bundle: LoadedAssetBundle): void {
    if (!bundle.isPreBakedClip) return;
    if (!this.studio.boneFixer.hasAnyOffset() && !this.hasActiveProportionIk()) {
      return;
    }
    window.clearTimeout(this.proportionReapplyTimer);
    this.studio.boneFixer.resetAll();
    this.proportionIkSettings = { ...DEFAULT_PROPORTION_IK_SETTINGS };
    this.studio.setDebugCapsuleMarginCm(this.proportionIkSettings.capsuleMarginCm);
    this.fixerPanel.syncAllControls();
    this.updateFixerTopButtonText();
  }

  private async selectAnimationFile(
    entry: ScannedFileEntry,
    clipIndex = 0,
  ): Promise<void> {
    const isSameFile = this.selectedAnimFile?.id === entry.id && this.selectedAnimBundle !== null;
    if (isSameFile && this.selectedAnimBundle) {
      this.resetLiveAdjustmentsForPreBakedBundle(this.selectedAnimBundle);
      const clampedIdx = Math.max(
        0,
        Math.min(clipIndex, Math.max(0, this.selectedAnimBundle.animations.length - 1)),
      );
      this.selectedClipIndex = clampedIdx;
      await this.refreshStageAndClip();
      this.updateActiveSelectionClasses();
      return;
    }

    const seq = ++this.loadSeq;
    this.setLoading(true, i18n.t().viewport.readingAnimNamed(entry.name));
    try {
      const bundle = await this.loader.loadAsset(entry);
      if (seq !== this.loadSeq) return;

      this.resetLiveAdjustmentsForPreBakedBundle(bundle);
      this.knownClipCounts.set(entry.id, bundle.animations.length);
      this.selectedAnimFile = entry;
      this.selectedAnimBundle = bundle;
      this.subclipFilterQuery = '';
      this.selectedClipIndex = Math.max(
        0,
        Math.min(clipIndex, Math.max(0, bundle.animations.length - 1)),
      );

      this.renderBrowser();
      await this.refreshStageAndClip();
      this.scrollSelectedIntoView();
    } catch (err) {
      console.error('Animation load error:', err);
      this.showToast(i18n.t().toasts.fileReadFailed(entry.name));
    } finally {
      if (seq === this.loadSeq) this.setLoading(false);
    }
  }

  private async refreshStageAndClip(preserveNormalizedTime?: number): Promise<void> {
    // 1. Ensure proper rig is mounted on the 3D stage
    if (this.nativeSkeletonOnly) {
      if (!this.selectedAnimBundle) {
        this.updateBoneBadge(null);
        this.updateHudText();
        return;
      }
      const rigKey = `native:${this.selectedAnimBundle.entry.id}`;
      if (this.mountedRigKey !== rigKey) {
        const cloned = this.loader.cloneSceneInstance(this.selectedAnimBundle);
        this.studio.setStageRig(cloned, this.selectedAnimBundle.hasMeshes);
        this.studio.setActiveProportionProfile(
          this.selectedAnimBundle.skeletonProxy.proportionProfile,
        );
        this.studio.setDebugCapsuleMarginCm(this.proportionIkSettings.capsuleMarginCm);
        this.mountedRigKey = rigKey;
        this.fixerPanel.refreshRigBonesList();
      }
    } else {
      if (!this.activeCharacterBundle) {
        this.updateBoneBadge(null);
        this.updateHudText();
        return;
      }
      const rigKey = `char:${this.activeCharacterBundle.entry.id}`;
      if (this.mountedRigKey !== rigKey) {
        const cloned = this.loader.cloneSceneInstance(this.activeCharacterBundle);
        this.studio.setStageRig(cloned, this.activeCharacterBundle.hasMeshes);
        this.studio.setActiveProportionProfile(
          this.activeCharacterBundle.skeletonProxy.proportionProfile,
        );
        this.studio.setDebugCapsuleMarginCm(this.proportionIkSettings.capsuleMarginCm);
        this.mountedRigKey = rigKey;
        this.fixerPanel.refreshRigBonesList();
      }
    }

    // 2. Apply selected clip if any
    await this.applyActiveClipToStage(preserveNormalizedTime);
  }

  private getOrComputeRetargetOutput(
    clipIdx: number,
    mode: RetargetMode,
  ): RetargetOutput | null {
    if (!this.selectedAnimBundle || this.selectedAnimBundle.animations.length === 0) {
      return null;
    }
    const sourceClip = this.selectedAnimBundle.animations[clipIdx];

    const p = this.proportionIkSettings;
    const propKey = `${p.torsoHeadCollisionIk ? 1 : 0}:${p.capsuleMarginCm.toFixed(1)}:${p.footGroundIk ? 1 : 0}:${Math.round(p.jointStrainLimitPct)}`;

    if (this.nativeSkeletonOnly) {
      const cacheKey = `native|${this.selectedAnimBundle.entry.id}|${clipIdx}|${this.inPlaceEnabled}|${propKey}`;
      let cached = this.retargetCache.get(cacheKey);
      if (!cached) {
        cached = prepareNativeSkeletonClip(
          sourceClip,
          this.selectedAnimBundle.skeletonProxy,
          {
            inPlace: this.inPlaceEnabled,
            proportionIk: this.proportionIkSettings,
          },
        );
        this.retargetCache.set(cacheKey, cached);
      }
      return cached;
    }

    if (!this.activeCharacterBundle) return null;
    const cacheKey = `${this.activeCharacterBundle.entry.id}|${this.selectedAnimBundle.entry.id}|${clipIdx}|${this.inPlaceEnabled}|${mode}|${this.clavicleDampeningEnabled}|${propKey}`;
    let cached = this.retargetCache.get(cacheKey);
    if (!cached) {
      cached = retargetAnimationClip(
        sourceClip,
        this.selectedAnimBundle.skeletonProxy,
        this.activeCharacterBundle.skeletonProxy,
        {
          inPlace: this.inPlaceEnabled,
          mode,
          clavicleDampening: this.clavicleDampeningEnabled,
          proportionIk: this.proportionIkSettings,
        },
      );
      this.retargetCache.set(cacheKey, cached);
    }
    return cached;
  }

  private async applyActiveClipToStage(
    preserveNormalizedTime?: number,
    playStateOverride = true,
    preserveExactTimeSec?: number,
  ): Promise<void> {
    if (!this.selectedAnimBundle || this.selectedAnimBundle.animations.length === 0) {
      this.updateBoneBadge(
        this.activeCharacterBundle
          ? {
              matchedBones: 0,
              totalAnimBones: 0,
              targetRigBones: this.activeCharacterBundle.skeletonProxy.boneCount,
              matchedCoreTargetBones: 0,
              totalCoreTargetBones: 52,
              unmatchedTargetCoreBones: [],
              calibratedLimbs: 0,
              absorbedRootTracks: 0,
              skippedHelperBones: 0,
              facingDiffDeg: 0,
              armPoseDiffDeg: 0,
              sourcePoseTag: 'T-Pose',
              targetPoseTag: 'A-Pose',
              isSameRigFastPath: false,
              matchedBoneNames: [],
              unmatchedTracks: [],
              mode: 'none',
            }
          : null,
      );
      this.updateHudText();
      return;
    }

    const clipIdx = Math.max(
      0,
      Math.min(this.selectedClipIndex, this.selectedAnimBundle.animations.length - 1),
    );
    const descriptor = this.selectedAnimBundle.clipDescriptors[clipIdx];
    const output = this.getOrComputeRetargetOutput(clipIdx, this.retargetMode);
    if (!output) return;

    this.studio.setPlaying(playStateOverride);
    this.studio.playClip(
      output.clip,
      descriptor.fps,
      preserveNormalizedTime,
      preserveExactTimeSec,
    );
    this.renderTimelineDiamonds();
    this.fixerPanel.runWeightDiagnostics();
    this.updateBoneBadge(output.summary);
    this.updateHudText(descriptor);
  }

  private setHudStrings(title: string, subtitle: string): void {
    this.hudTitleEl.textContent = title;
    this.hudTitleEl.title = title;
    this.hudSubtitleEl.textContent = subtitle;
    this.hudSubtitleEl.title = subtitle;
  }

  private updateHudText(clipDesc?: ClipDescriptor): void {
    this.lastClipDescriptor = clipDesc;
    const vp = i18n.t().viewport;
    const charName = this.nativeSkeletonOnly
      ? vp.nativeRigLabel(this.selectedAnimFile?.name ?? vp.unselected)
      : (this.activeCharacterEntry?.name ?? vp.unselected);

    if (!this.selectedAnimFile) {
      this.setHudStrings(vp.charPrefix(charName), vp.clickAnimHint);
      return;
    }

    if (!clipDesc) {
      this.setHudStrings(`${charName}  •  ${this.selectedAnimFile.name}`, vp.zeroClipsInFile);
      return;
    }

    const totalClips = this.selectedAnimBundle?.animations.length ?? 1;
    const clipBadge =
      totalClips > 1 ? ` [${clipDesc.index + 1}/${totalClips}]` : '';
    this.setHudStrings(
      `${clipDesc.name}${clipBadge}`,
      `${charName}  •  ${this.selectedAnimFile.relativePath}`,
    );
  }

  private updateBoneBadge(summary: BoneMatchSummary | null): void {
    this.lastBoneSummary = summary;
    const tb = i18n.t().topbar;
    const pop = i18n.t().popover;

    this.boneBadgeEl.className = 'bone-badge';
    if (!summary || summary.mode === 'none') {
      const rigBones = summary?.targetRigBones ?? 0;
      this.boneBadgeEl.textContent =
        rigBones > 0 ? tb.boneReady(rigBones) : tb.boneWaiting;
      this.bonePopoverEl.innerHTML = `
        <h4>${pop.reportTitle}</h4>
        <div class="bone-popover-row"><span>${pop.statusLabel}</span><span>${pop.noAnimSelected}</span></div>
        <div class="bone-popover-row"><span>${pop.activeCharBones}</span><span>${rigBones}</span></div>
      `;
      return;
    }

    if (summary.mode === 'native') {
      this.boneBadgeEl.classList.add('native');
      this.boneBadgeEl.textContent = tb.boneNative(summary.totalAnimBones);
      this.bonePopoverEl.innerHTML = `
        <h4>${pop.nativeModeTitle}</h4>
        <div class="bone-popover-row"><span>${pop.animBones}</span><span>${summary.totalAnimBones}</span></div>
        <div class="bone-popover-row"><span>${pop.fileRigTotal}</span><span>${summary.targetRigBones}</span></div>
      `;
      return;
    }

    const { matchedBones, totalAnimBones, matchedCoreTargetBones, totalCoreTargetBones } = summary;
    const coreDenom = totalCoreTargetBones > 0 ? totalCoreTargetBones : totalAnimBones;
    const coreNum = totalCoreTargetBones > 0 ? matchedCoreTargetBones : matchedBones;
    const ratio = coreDenom > 0 ? coreNum / coreDenom : 0;

    if (totalAnimBones === 0) {
      this.boneBadgeEl.classList.add('bad');
      this.boneBadgeEl.textContent = `${tb.boneMatched(0, coreDenom)} ▾`;
    } else if (coreNum === coreDenom || ratio >= 0.9) {
      this.boneBadgeEl.classList.add('good');
      this.boneBadgeEl.textContent = `${tb.boneMatched(matchedBones, totalAnimBones)} ▾`;
    } else if (ratio >= 0.5) {
      this.boneBadgeEl.classList.add('warn');
      this.boneBadgeEl.textContent = `${tb.boneMatched(matchedBones, totalAnimBones)} ▾`;
    } else {
      this.boneBadgeEl.classList.add('bad');
      this.boneBadgeEl.textContent = `${tb.boneMatched(matchedBones, totalAnimBones)} ▾`;
    }

    const methodLabel =
      summary.retargetMode === 'direct'
        ? pop.retargetMethodDirect
        : pop.retargetMethodSmart;
    const fastPathPill = summary.isSameRigFastPath
      ? `<span class="popover-fastpath-pill">${pop.sameRigFastPathBadge}</span>`
      : '';

    const posePairText = `${summary.armPoseDiffDeg}° (${summary.sourcePoseTag} ↔ ${summary.targetPoseTag})`;
    const facingText = `${summary.facingDiffDeg}°`;

    const skippedRowHtml =
      summary.skippedHelperBones > 0
        ? `<div class="bone-popover-row"><span>${pop.skippedHelpersLabel}</span><span>${summary.skippedHelperBones}</span></div>`
        : '';

    const idleTargetHtml =
      summary.unmatchedTargetCoreBones.length > 0
        ? `<div class="popover-section-label danger">${pop.idleTargetBones(summary.unmatchedTargetCoreBones.length)}</div>
           <div class="popover-tags-wrap">${summary.unmatchedTargetCoreBones
             .map((b) => `<span class="popover-bone-chip missing-target">${this.escapeHtml(b)}</span>`)
             .join('')}</div>`
        : `<div style="margin-top:6px; font-size:11.3px; color:var(--emerald);">${pop.allTargetCoreMatched}</div>`;

    const unmatchedSourceHtml =
      summary.unmatchedTracks.length > 0
        ? `<div class="popover-section-label">${pop.unmatchedSourceBones(summary.unmatchedTracks.length)}</div>
           <div class="popover-tags-wrap">${summary.unmatchedTracks
             .map((u) => `<span class="popover-bone-chip unmatched-source">${this.escapeHtml(u)}</span>`)
             .join('')}</div>`
        : `<div style="margin-top:5px; font-size:11.2px; color:var(--emerald);">${pop.allBonesMatched}</div>`;

    const clavicleRowHtml =
      summary.retargetMode !== 'direct' && !summary.isSameRigFastPath
        ? `<div class="bone-popover-row"><span>${pop.clavicleDampLabel}</span><strong>${summary.clavicleDampeningActive ? pop.clavicleDampOn : pop.clavicleDampOff}</strong></div>`
        : '';

    this.bonePopoverEl.innerHTML = `
      <h4><span>${pop.autoRetargetTitle}</span>${fastPathPill}</h4>
      <div class="bone-popover-row"><span>${pop.retargetMethodLabel}</span><strong>${methodLabel}</strong></div>
      <div class="bone-popover-row"><span>${pop.matchedTargetCoverage}</span><strong>${matchedCoreTargetBones} / ${totalCoreTargetBones}</strong></div>
      <div class="bone-popover-row"><span>${pop.matchedAnimBones}</span><span>${matchedBones} / ${totalAnimBones}</span></div>
      <div class="popover-divider"></div>
      <div class="bone-popover-row"><span>${pop.armPoseDiffLabel}</span><strong>${posePairText}</strong></div>
      <div class="bone-popover-row"><span>${pop.facingDiffLabel}</span><strong>${facingText}</strong></div>
      ${clavicleRowHtml}
      <div class="bone-popover-row"><span>${pop.calibratedLimbs}</span><span>${summary.calibratedLimbs}</span></div>
      ${skippedRowHtml}
      <div class="popover-divider"></div>
      ${idleTargetHtml}
      ${unmatchedSourceHtml}
    `;
  }

  private handlePlaybackSnapshot(snap: PlaybackStateSnapshot): void {
    this.lastPlaybackSnapshot = snap;
    const bb = i18n.t().bottombar;

    if (this.lastRenderedPlayState !== snap.isPlaying) {
      this.lastRenderedPlayState = snap.isPlaying;
      this.playBtnEl.innerHTML = iconText(
        snap.isPlaying ? ICONS.pause : ICONS.play,
        snap.isPlaying ? bb.pause : bb.play,
      );
    }
    if (!this.isScrubbing) {
      const nextMax = String(Math.max(0.001, snap.duration));
      if (this.scrubberEl.max !== nextMax) {
        this.scrubberEl.max = nextMax;
      }
      this.scrubberEl.value = String(snap.currentTime);
    }
    const padFrame = (n: number, max: number): string =>
      String(n).padStart(Math.max(2, String(max).length), '0');

    const readout = bb.frameReadout(
      padFrame(snap.currentFrame, snap.totalFrames),
      padFrame(snap.totalFrames, snap.totalFrames),
      snap.currentTime.toFixed(2),
      snap.duration.toFixed(2),
      snap.fps,
    );
    if (this.lastRenderedReadout !== readout) {
      this.lastRenderedReadout = readout;
      this.timeReadoutEl.textContent = readout;
    }

    this.highlightCurrentDiamondFrame(snap.currentFrame);
    this.fixerPanel.notifyPlaybackFrameChanged(snap.currentFrame);
  }

  // ================= LEFT PANEL FILTERING & MULTI-CLIP RENDERING =================

  private renderFilterPills(): void {
    this.filterPillsEl.innerHTML = '';
    const catLabels = i18n.t().sidebar.categories;

    const counts = new Map<FolderCategory, number>();
    counts.set('all', this.allFiles.length);
    for (const f of this.allFiles) {
      counts.set(f.category, (counts.get(f.category) ?? 0) + 1);
    }

    const categories: FolderCategory[] = [];
    for (const cat of FILTER_CATEGORIES) {
      const count = counts.get(cat) ?? 0;
      const alwaysVisible = cat === 'all' || cat === 'Downloads';
      if (alwaysVisible || count > 0 || this.activeCategory === cat) {
        categories.push(cat);
      }
    }
    if (this.droppedFiles.length > 0 || this.activeCategory === 'dropped') {
      categories.push('dropped');
    }

    for (const cat of categories) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-pill${this.activeCategory === cat ? ' active' : ''}`;
      const label = catLabels[cat] ?? cat;
      const count = counts.get(cat) ?? 0;
      btn.innerHTML = `<span>${label}</span><span class="pill-count">${count}</span>`;
      btn.addEventListener('click', () => {
        this.activeCategory = cat;
        this.renderFilterPills();
        this.renderBrowser();
      });
      this.filterPillsEl.appendChild(btn);
    }
  }

  private fileMatchesFilter(file: ScannedFileEntry): boolean {
    if (this.activeCategory !== 'all' && file.category !== this.activeCategory) {
      return false;
    }
    if (!this.searchQuery) return true;

    const q = this.searchQuery.toLowerCase();
    if (
      file.name.toLowerCase().includes(q) ||
      file.relativePath.toLowerCase().includes(q)
    ) {
      return true;
    }

    // Also match cached multi-clip internal clip names (e.g. searching "Zombie" matches mesh2motion_250.glb)
    const cached = this.loader.getCached(file.id);
    if (cached) {
      return cached.clipDescriptors.some((c) => c.name.toLowerCase().includes(q));
    }
    return false;
  }

  private getFilteredFlatFiles(): ScannedFileEntry[] {
    return this.allFiles.filter((f) => this.fileMatchesFilter(f));
  }

  private renderBrowser(): void {
    this.browserListEl.innerHTML = '';
    const sb = i18n.t().sidebar;

    const useFlat =
      this.viewMode === 'flat' ||
      this.searchQuery.length > 0 ||
      this.activeCategory === 'dropped';

    if (useFlat) {
      const matching = this.getFilteredFlatFiles();
      if (matching.length === 0) {
        this.browserListEl.innerHTML = `<div class="empty-state">${sb.emptySearch}</div>`;
        return;
      }
      const frag = document.createDocumentFragment();
      for (const file of matching) {
        frag.appendChild(this.createFileRowElement(file, true));
      }
      this.browserListEl.appendChild(frag);
      return;
    }

    // Tree view mode
    const frag = document.createDocumentFragment();
    let renderedAny = false;

    if (this.droppedFiles.length > 0 && this.activeCategory === 'all') {
      const dropFolder: FolderTreeNode = {
        type: 'folder',
        name: sb.droppedFolderTitle,
        path: 'dropped',
        relativePath: 'dropped',
        rootId: 'dropped',
        fileCount: this.droppedFiles.length,
        children: this.droppedFiles.map((f) => ({
          type: 'file',
          name: f.name,
          path: f.path,
          relativePath: f.relativePath,
          rootId: 'dropped',
          category: 'dropped',
          fileCount: 1,
          file: f,
        })),
      };
      const el = this.renderTreeFolder(dropFolder);
      if (el) {
        frag.appendChild(el);
        renderedAny = true;
      }
    }

    for (const rootNode of this.scannedTree) {
      const el = this.renderTreeFolder(rootNode);
      if (el) {
        frag.appendChild(el);
        renderedAny = true;
      }
    }

    if (!renderedAny) {
      this.browserListEl.innerHTML = `<div class="empty-state">${sb.emptyCategory}</div>`;
      return;
    }
    this.browserListEl.appendChild(frag);
  }

  private renderTreeFolder(node: FolderTreeNode): HTMLElement | null {
    if (node.type === 'file' && node.file) {
      if (!this.fileMatchesFilter(node.file)) return null;
      return this.createFileRowElement(node.file, false);
    }

    const childElements: HTMLElement[] = [];
    for (const child of node.children ?? []) {
      const rendered = this.renderTreeFolder(child);
      if (rendered) childElements.push(rendered);
    }
    if (childElements.length === 0) return null;

    const folderKey = `${node.rootId}:${node.relativePath}`;
    const isCollapsed = this.collapsedFolders.has(folderKey);

    const wrap = document.createElement('div');
    wrap.className = 'folder-group';

    const header = document.createElement('div');
    header.className = 'folder-header';
    header.innerHTML = `
      <span class="folder-caret${isCollapsed ? '' : ' open'}">▶</span>
      <span style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${this.escapeHtml(node.name)}</span>
      <span class="pill-count">${childElements.length}</span>
    `;

    const childrenBox = document.createElement('div');
    childrenBox.className = 'folder-children';
    childrenBox.style.display = isCollapsed ? 'none' : 'block';
    for (const el of childElements) {
      childrenBox.appendChild(el);
    }

    header.addEventListener('click', () => {
      const nowCollapsed = !this.collapsedFolders.has(folderKey);
      if (nowCollapsed) {
        this.collapsedFolders.add(folderKey);
      } else {
        this.collapsedFolders.delete(folderKey);
      }
      const caret = header.querySelector('.folder-caret');
      caret?.classList.toggle('open', !nowCollapsed);
      childrenBox.style.display = nowCollapsed ? 'none' : 'block';
    });

    wrap.appendChild(header);
    wrap.appendChild(childrenBox);
    return wrap;
  }

  private createFileRowElement(file: ScannedFileEntry, showSubpath: boolean): HTMLElement {
    const sb = i18n.t().sidebar;
    const isSelected = this.selectedAnimFile?.id === file.id;
    const wrap = document.createElement('div');
    wrap.className = 'file-item-wrap';
    wrap.dataset.fileId = file.id;

    const row = document.createElement('div');
    row.className = `file-row${isSelected ? ' selected' : ''}`;
    row.dataset.fileRowId = file.id;

    const extClass = file.ext === '.glb' ? 'glb' : 'fbx';
    const knownCount = this.knownClipCounts.get(file.id);
    const badgeHtml =
      knownCount !== undefined && knownCount > 1
        ? `<span class="clip-count-badge">${sb.clipCount(knownCount)}</span>`
        : knownCount === 0
          ? `<span class="clip-count-badge" style="color:var(--amber)">${sb.zeroClips}</span>`
          : '';

    const subHtml = showSubpath
      ? `<span class="file-subpath">${this.escapeHtml(file.rootId === 'dropped' ? sb.categories.dropped : `${file.rootId}/${file.relativePath}`)}</span>`
      : '';

    row.innerHTML = `
      <div class="file-main">
        <span class="ext-tag ${extClass}">${extClass}</span>
        <div class="file-title-col">
          <span class="file-name" title="${this.escapeHtml(file.path)}">${this.escapeHtml(file.name)}</span>
          ${subHtml}
        </div>
      </div>
      ${badgeHtml}
    `;

    row.addEventListener('click', () => {
      void this.selectAnimationFile(file, 0);
    });
    wrap.appendChild(row);

    // Multi-Clip Sub-List Expansion (e.g. mesh2motion_250.glb with 250 AnimationClips!)
    if (isSelected && this.selectedAnimBundle) {
      const clips = this.selectedAnimBundle.clipDescriptors;
      if (clips.length > 1) {
        wrap.appendChild(this.createSubclipPanel(file, clips));
      } else if (clips.length === 0 && this.selectedAnimBundle.hasMeshes) {
        const note = document.createElement('div');
        note.className = 'subclip-panel';
        note.innerHTML = `
          <div class="no-clips-note">
            <span>${sb.noClipsModelNote}</span>
            <button class="small-btn" type="button">${sb.makeCharacterBtn}</button>
          </div>
        `;
        note.querySelector('button')?.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!this.characterOptions.some((c) => c.id === file.id)) {
            this.characterOptions.unshift(file);
            this.renderCharacterSelect();
          }
          void this.selectCharacter(file);
        });
        wrap.appendChild(note);
      }
    }

    return wrap;
  }

  private createSubclipPanel(
    file: ScannedFileEntry,
    clips: ClipDescriptor[],
  ): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'subclip-panel';

    const listEl = document.createElement('div');
    listEl.className = 'subclip-list';

    const renderSubclipRows = (): void => {
      listEl.innerHTML = '';
      const q = (this.subclipFilterQuery || this.searchQuery).trim().toLowerCase();
      for (const clip of clips) {
        if (q && !clip.name.toLowerCase().includes(q) && !file.name.toLowerCase().includes(q)) {
          continue;
        }
        const subRow = document.createElement('div');
        subRow.className = `subclip-row${this.selectedClipIndex === clip.index ? ' active' : ''}`;
        subRow.dataset.clipIndex = String(clip.index);
        subRow.innerHTML = `
          <span class="subclip-name" title="${this.escapeHtml(clip.name)}">${clip.index + 1}. ${this.escapeHtml(clip.name)}</span>
          <span class="subclip-meta">${clip.duration.toFixed(2)}s</span>
        `;
        subRow.addEventListener('click', (e) => {
          e.stopPropagation();
          void this.selectAnimationFile(file, clip.index);
        });
        listEl.appendChild(subRow);
      }
    };

    if (clips.length > 10) {
      const filterWrap = document.createElement('div');
      filterWrap.className = 'subclip-filter-wrap';
      const filterInput = document.createElement('input');
      filterInput.type = 'text';
      filterInput.className = 'subclip-filter';
      filterInput.placeholder = i18n.t().sidebar.subclipFilterPlaceholder(clips.length);
      filterInput.value = this.subclipFilterQuery;
      filterInput.addEventListener('click', (e) => e.stopPropagation());
      filterInput.addEventListener('input', () => {
        this.subclipFilterQuery = filterInput.value;
        renderSubclipRows();
      });
      filterWrap.appendChild(filterInput);
      panel.appendChild(filterWrap);
    }

    renderSubclipRows();
    panel.appendChild(listEl);
    return panel;
  }

  private updateActiveSelectionClasses(): void {
    this.browserListEl.querySelectorAll<HTMLElement>('.subclip-row').forEach((row) => {
      const idx = Number(row.dataset.clipIndex);
      const isAct = idx === this.selectedClipIndex;
      row.classList.toggle('active', isAct);
      if (isAct) {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  private scrollSelectedIntoView(): void {
    const activeSub = this.browserListEl.querySelector<HTMLElement>('.subclip-row.active');
    if (activeSub) {
      activeSub.scrollIntoView({ block: 'nearest' });
      return;
    }
    const activeRow = this.browserListEl.querySelector<HTMLElement>('.file-row.selected');
    activeRow?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Keyboard Up/Down Arrow Instant Navigation:
   * - Steps directly through visible sub-clips inside multi-clip files (`mesh2motion_250.glb`),
   * - Seamlessly moves to the next/previous visible file in the browser list when reaching boundary!
   */
  private navigateAdjacentClip(delta: -1 | 1): void {
    // 1. If a multi-clip file is currently open, navigate its visible sub-clips first!
    if (this.selectedAnimFile && this.selectedAnimBundle && this.selectedAnimBundle.clipDescriptors.length > 1) {
      const q = (this.subclipFilterQuery || this.searchQuery).trim().toLowerCase();
      const visibleClips = this.selectedAnimBundle.clipDescriptors.filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          this.selectedAnimFile!.name.toLowerCase().includes(q),
      );

      if (visibleClips.length > 0) {
        const curPos = visibleClips.findIndex((c) => c.index === this.selectedClipIndex);
        const nextPos = curPos >= 0 ? curPos + delta : 0;
        if (nextPos >= 0 && nextPos < visibleClips.length) {
          void this.selectAnimationFile(this.selectedAnimFile, visibleClips[nextPos].index);
          return;
        }
      }
    }

    // 2. Otherwise step to the next/previous visible file in the browser DOM order
    //    (works seamlessly even when the left sidebar is collapsed to width: 0!)
    const visibleFileRows = Array.from(
      this.browserListEl.querySelectorAll<HTMLElement>('[data-file-row-id]'),
    ).filter((el) => !el.closest('.folder-children[style*="none"]'));

    if (visibleFileRows.length === 0) return;

    const currentId = this.selectedAnimFile?.id ?? '';
    const curIdx = visibleFileRows.findIndex((el) => el.dataset.fileRowId === currentId);
    const nextIdx =
      curIdx < 0
        ? 0
        : Math.max(0, Math.min(visibleFileRows.length - 1, curIdx + delta));

    const nextFileId = visibleFileRows[nextIdx]?.dataset.fileRowId;
    const nextEntry = this.allFiles.find((f) => f.id === nextFileId);
    if (nextEntry && nextEntry.id !== currentId) {
      void this.selectAnimationFile(nextEntry, 0);
    }
  }

  private async copyCurrentClipInfo(): Promise<void> {
    const t = i18n.t();
    if (!this.selectedAnimFile) {
      this.showToast(t.toasts.selectAnimBeforeCopy);
      return;
    }

    const clipDesc =
      this.selectedAnimBundle?.clipDescriptors[this.selectedClipIndex] ?? null;
    const totalClips = this.selectedAnimBundle?.clipDescriptors.length ?? 0;

    let copyText = this.selectedAnimFile.path;
    if (clipDesc) {
      const cw = t.bottombar.clipCopyWord;
      const fw = t.bottombar.framesCopyWord;
      if (totalClips > 1) {
        copyText = `${this.selectedAnimFile.path} | ${cw}: "${clipDesc.name}" (#${clipDesc.index + 1}, ${clipDesc.duration.toFixed(2)}s, ${clipDesc.totalFrames} ${fw})`;
      } else {
        copyText = `${this.selectedAnimFile.path} | ${cw}: "${clipDesc.name}" (${clipDesc.duration.toFixed(2)}s, ${clipDesc.totalFrames} ${fw})`;
      }
    }

    try {
      await navigator.clipboard.writeText(copyText);
      this.copyPathBtnEl.classList.add('copied');
      this.copyPathBtnEl.innerHTML = iconText(ICONS.check, t.bottombar.copiedBtn);
      this.showToast(t.toasts.copiedPrefix(copyText));
      window.setTimeout(() => {
        this.copyPathBtnEl.classList.remove('copied');
        this.copyPathBtnEl.innerHTML = iconText(
          ICONS.copy,
          i18n.t().bottombar.copyClipBtn,
        );
      }, 1600);
    } catch {
      this.showToast(copyText);
    }
  }

  private resolveCleanClipBaseName(): string {
    const clipDesc =
      this.selectedAnimBundle?.clipDescriptors[this.selectedClipIndex] ?? null;
    const fileBase = (this.selectedAnimFile?.name ?? 'animation').replace(/\.(glb|fbx)$/i, '');
    const rawClipName = clipDesc?.name?.trim() ?? '';
    const isGenericTake =
      !rawClipName ||
      rawClipName.toLowerCase() === 'mixamo.com' ||
      /^take\s*0*\d+$/i.test(rawClipName);

    const chosen = isGenericTake ? fileBase : rawClipName;
    return chosen
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'animation';
  }

  private resolveCleanCharacterBaseName(): string {
    const raw = (
      this.nativeSkeletonOnly
        ? (this.selectedAnimFile?.name ?? 'character')
        : (this.activeCharacterEntry?.name ?? 'character')
    ).replace(/\.(glb|fbx)$/i, '');
    return (
      raw
        .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '') || 'character'
    );
  }

  private async exportFixedGlb(
    mode: GlbExportMode,
    optimize: GlbOptimizeOptions = {
      enabled: true,
      maxTextureSize: 1024,
      jpegQuality: 0.85,
    },
  ): Promise<void> {
    const targetBundle = this.nativeSkeletonOnly
      ? this.selectedAnimBundle
      : this.activeCharacterBundle;

    if (!targetBundle) {
      this.showToast(i18n.t().toasts.selectCharBeforeExport);
      return;
    }

    if (mode !== 'char_only' && (!this.selectedAnimFile || !this.selectedAnimBundle)) {
      this.showToast(i18n.t().toasts.selectAnimBeforeExport);
      return;
    }

    let bakedClip: import('three').AnimationClip | null = null;
    let outFileName: string;

    if (mode === 'char_only') {
      outFileName = `${this.resolveCleanCharacterBaseName()}_repaired.glb`;
    } else {
      window.clearTimeout(this.proportionReapplyTimer);
      const animBundle = this.selectedAnimBundle!;
      const clipIdx = Math.max(
        0,
        Math.min(this.selectedClipIndex, animBundle.animations.length - 1),
      );
      // Bake onto the exact active retarget + Proportion/IK output currently shown on stage
      const activeOutput = this.getOrComputeRetargetOutput(clipIdx, this.retargetMode);
      const baseClipForExport = activeOutput?.clip ?? this.studio.getActiveClip();

      if (!baseClipForExport) {
        this.showToast(i18n.t().toasts.selectAnimBeforeExport);
        return;
      }

      const baseClipName = this.resolveCleanClipBaseName();
      bakedClip = this.studio.boneFixer.bakeIntoClip(
        baseClipForExport,
        this.inPlaceEnabled,
        this.studio.getActiveClipFps(),
        baseClipName,
      );
      outFileName = `${baseClipName}_fixed.glb`;
    }

    // Temporarily suspend live Weight X-Ray (restoring original PBR materials) during export, then restore in finally
    this.studio.skinWeightDoctor.suspendXRayForExport();
    try {
      const cleanClone = this.loader.cloneSceneInstance(targetBundle);
      if (mode !== 'anim_only') {
        this.studio.skinWeightDoctor.copyCurrentSkinAttributesToClone(cleanClone);
      }
      const { buffer: glbBuffer, stats } = await this.studio.boneFixer.exportBakedGlbBuffer(
        cleanClone,
        bakedClip,
        mode,
        optimize,
      );

      const blob = new Blob([glbBuffer], { type: 'model/gltf-binary' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = outFileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);

      const sizeLabel = formatByteSizeLabel(stats.byteLength);
      let savingsNote: string | undefined;
      if (stats.optimized) {
        const isTr = i18n.getLang() === 'tr';
        const parts: string[] = [];
        if (stats.unoptimizedByteEstimate > stats.byteLength * 1.04) {
          const pct = Math.round(
            (1 - stats.byteLength / stats.unoptimizedByteEstimate) * 100,
          );
          if (pct > 0) {
            parts.push(isTr ? `-%${pct} boyut` : `-${pct}% size`);
          }
        }
        if (
          stats.keyframesBefore > 0 &&
          stats.keyframesAfter < stats.keyframesBefore
        ) {
          const kfPct = Math.round(
            (1 - stats.keyframesAfter / stats.keyframesBefore) * 100,
          );
          if (kfPct > 0) {
            parts.push(isTr ? `-%${kfPct} keyframe` : `-${kfPct}% keyframes`);
          }
        }
        if (parts.length > 0) {
          savingsNote = parts.join(', ');
        }
      }
      this.showToast(
        i18n.t().toasts.bakedAndDownloaded(outFileName, sizeLabel, savingsNote),
      );
    } catch (err) {
      console.error('GLB export error:', err);
      this.showToast(i18n.t().toasts.exportFailed);
    } finally {
      this.studio.skinWeightDoctor.resumeXRayAfterExport();
    }
  }

  private async copyFixerOffsetsJson(): Promise<void> {
    if (!this.studio.boneFixer.hasAnyOffset() && !this.hasActiveProportionIk()) {
      this.showToast(i18n.t().toasts.noModifiedOffsets);
      return;
    }

    const clipDesc =
      this.selectedAnimBundle?.clipDescriptors[this.selectedClipIndex] ?? null;
    const jsonObj = this.studio.boneFixer.toCleanJsonObject({
      clipName: clipDesc?.name ?? this.resolveCleanClipBaseName(),
      fileName: this.selectedAnimFile?.name ?? '',
      characterName: this.nativeSkeletonOnly
        ? (this.selectedAnimFile?.name ?? 'NativeSkeleton')
        : (this.activeCharacterEntry?.name ?? ''),
      inPlace: this.inPlaceEnabled,
      fps: this.studio.getActiveClipFps(),
      proportionIk: this.proportionIkSettings,
      clavicleDampening: this.clavicleDampeningEnabled,
    });
    const jsonText = JSON.stringify(jsonObj, null, 2);

    try {
      await navigator.clipboard.writeText(jsonText);
      const count =
        this.studio.boneFixer.getModifiedCount() +
        (this.hasActiveProportionIk() ? 1 : 0);
      this.showToast(i18n.t().toasts.copiedOffsetsJson(count));
    } catch {
      this.showToast(jsonText);
    }
  }

  // ================= REFERENCE PROP (GUIDE ONLY — NEVER EXPORTED) =================

  private bindReferencePropEvents(): void {
    this.refPropToggleBtnEl.addEventListener('click', () => {
      this.refPropOpen = !this.refPropOpen;
      this.syncReferencePropUi();
    });

    this.refPropLoadBtnEl.addEventListener('click', () => {
      this.propFileInputEl.click();
    });

    this.propFileInputEl.addEventListener('change', () => {
      const files = Array.from(this.propFileInputEl.files ?? []);
      if (files.length > 0) {
        void this.ingestReferencePropFiles(files);
      }
      this.propFileInputEl.value = '';
    });

    this.refPropSectionEl.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      this.refPropSectionEl.classList.add('drag-over');
      this.globalDropOverlayEl.classList.remove('visible');
    });

    this.refPropSectionEl.addEventListener('dragleave', (e) => {
      if (!this.refPropSectionEl.contains(e.relatedTarget as Node | null)) {
        this.refPropSectionEl.classList.remove('drag-over');
      }
    });

    this.refPropSectionEl.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.refPropSectionEl.classList.remove('drag-over');
      this.globalDropOverlayEl.classList.remove('visible');
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) {
        void this.ingestReferencePropFiles(files);
      }
    });

    this.refPropVisBtnEl.addEventListener('click', () => {
      this.studio.toggleReferencePropVisible();
      this.syncReferencePropUi();
    });

    this.refPropRemoveBtnEl.addEventListener('click', () => {
      this.studio.removeReferenceProp();
      this.syncReferencePropUi();
      this.showToast(i18n.t().toasts.propRemoved);
    });

    this.refPropResetBtnEl.addEventListener('click', () => {
      this.studio.resetReferencePropTransform();
      this.syncReferencePropUi();
    });

    const wirePair = (
      rangeEl: HTMLInputElement,
      numEl: HTMLInputElement,
      applyValue: (v: number) => void,
    ): void => {
      rangeEl.addEventListener('input', () => {
        const val = parseFloat(rangeEl.value);
        if (Number.isFinite(val)) {
          applyValue(val);
          this.syncReferencePropUi();
        }
      });
      const commitNum = (): void => {
        const val = parseFloat(numEl.value);
        if (Number.isFinite(val)) {
          applyValue(val);
          this.syncReferencePropUi();
        }
      };
      numEl.addEventListener('input', commitNum);
      numEl.addEventListener('change', () => {
        commitNum();
        this.syncReferencePropUi(true);
      });
    };

    wirePair(this.refPropPosXRangeEl, this.refPropPosXNumEl, (x) => {
      this.studio.setReferencePropTransform({ x });
    });
    wirePair(this.refPropPosYRangeEl, this.refPropPosYNumEl, (y) => {
      this.studio.setReferencePropTransform({ y });
    });
    wirePair(this.refPropPosZRangeEl, this.refPropPosZNumEl, (z) => {
      this.studio.setReferencePropTransform({ z });
    });
    wirePair(this.refPropRotYRangeEl, this.refPropRotYNumEl, (rotYDeg) => {
      this.studio.setReferencePropTransform({ rotYDeg });
    });
    wirePair(this.refPropScaleRangeEl, this.refPropScaleNumEl, (scale) => {
      this.studio.setReferencePropTransform({ scale });
    });
    wirePair(this.refPropOpacityRangeEl, this.refPropOpacityNumEl, (opacity) => {
      this.studio.setReferencePropOpacity(opacity);
    });

    this.refPropRot90BtnEl.addEventListener('click', () => {
      this.studio.rotateReferencePropY90();
      this.syncReferencePropUi(true);
    });

    this.refPropSaddleBtnEl.addEventListener('click', () => {
      const toasts = i18n.t().toasts;
      const res = this.studio.alignReferencePropSaddleToPelvis();
      if (res.ok && res.transform) {
        this.syncReferencePropUi(true);
        this.showToast(
          toasts.propSaddleAligned(
            res.anchorName ?? 'saddle_anchor',
            res.transform.x,
            res.transform.y,
            res.transform.z,
          ),
        );
      } else if (res.reason === 'no_anchor') {
        this.showToast(toasts.propNoSaddleAnchor);
      } else if (res.reason === 'no_character') {
        this.showToast(toasts.propLoadCharFirst);
      } else {
        this.showToast(toasts.propLoadFirst);
      }
    });

    this.refPropAnimBtnEl.addEventListener('click', () => {
      this.studio.toggleReferencePropAnimPlaying();
      this.syncReferencePropUi();
    });

    this.refPropClipSelectEl.addEventListener('change', () => {
      const idx = Number(this.refPropClipSelectEl.value);
      if (Number.isFinite(idx)) {
        this.studio.setReferencePropClipIndex(idx);
        this.syncReferencePropUi();
      }
    });
  }

  private async ingestReferencePropFiles(files: File[]): Promise<void> {
    const toasts = i18n.t().toasts;
    const primary = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
    if (!primary) {
      this.showToast(toasts.propOnlyGlbGltf);
      return;
    }

    this.refPropOpen = true;
    this.syncReferencePropUi();
    this.setLoading(true, `${primary.name}...`);
    try {
      const info = await this.studio.loadReferenceProp(files);
      this.syncReferencePropUi(true);
      this.showToast(
        toasts.propLoaded(
          info.fileName,
          info.hasSaddleAnchor,
          info.clipNames.length,
        ),
      );
    } catch (err) {
      console.error('Reference prop load error:', err);
      this.showToast(toasts.propLoadFailed(primary.name));
    } finally {
      this.setLoading(false);
    }
  }

  private syncReferencePropUi(forceNumberSync = false): void {
    const rp = i18n.t().refProp;
    const info = this.studio.getReferencePropInfo();

    this.refPropSectionEl.classList.toggle('open', this.refPropOpen);
    this.refPropToggleBtnEl.setAttribute(
      'aria-expanded',
      this.refPropOpen ? 'true' : 'false',
    );
    this.refPropToggleBtnEl.title = rp.sectionTitleAttr;

    const setTxt = (sel: string, txt: string): void => {
      const el = this.refPropSectionEl.querySelector<HTMLElement>(sel);
      if (el) el.textContent = txt;
    };

    setTxt('#ref-prop-section-title', rp.sectionTitle);
    setTxt('#ref-prop-guide-note', rp.guideOnlyBadge);
    setTxt('#ref-prop-trs-title', rp.transformHeader);
    setTxt('#ref-prop-posx-label', rp.posX);
    setTxt('#ref-prop-posy-label', rp.posY);
    setTxt('#ref-prop-posz-label', rp.posZ);
    setTxt('#ref-prop-roty-label', rp.rotY);
    setTxt('#ref-prop-rot90-label', rp.rot90Btn);
    setTxt('#ref-prop-scale-label', rp.scale);
    setTxt('#ref-prop-opacity-label', rp.opacity);

    this.refPropBadgeEl.className = 'ref-prop-badge';
    if (!info.loaded) {
      this.refPropBadgeEl.textContent = rp.badgeNone;
    } else if (!info.visible) {
      this.refPropBadgeEl.classList.add('hidden-prop');
      this.refPropBadgeEl.textContent = rp.badgeHidden;
    } else {
      this.refPropBadgeEl.classList.add('loaded');
      this.refPropBadgeEl.textContent = info.fileName;
    }

    const setHtmlIfChanged = (el: HTMLElement, html: string): void => {
      if (el.dataset.renderedHtml !== html) {
        el.dataset.renderedHtml = html;
        el.innerHTML = html;
      }
    };

    setHtmlIfChanged(this.refPropLoadBtnEl, iconText(ICONS.plus, rp.loadBtn));
    this.refPropLoadBtnEl.title = rp.loadBtnTitle;

    this.refPropFilenameEl.textContent = info.loaded
      ? info.fileName
      : rp.noFileLoaded;
    this.refPropFilenameEl.title = info.loaded ? info.fileName : rp.noFileLoaded;
    this.refPropFilenameEl.classList.toggle('loaded', info.loaded);

    this.refPropVisBtnEl.disabled = !info.loaded;
    this.refPropVisBtnEl.title = rp.visBtnTitle;
    this.refPropVisBtnEl.classList.toggle('active', info.loaded && !info.visible);
    setHtmlIfChanged(
      this.refPropVisBtnEl,
      info.loaded && !info.visible
        ? iconText(ICONS.eyeOff, rp.showBtn)
        : iconText(ICONS.eye, rp.hideBtn),
    );

    this.refPropRemoveBtnEl.disabled = !info.loaded;
    this.refPropRemoveBtnEl.title = rp.removeBtnTitle;
    setHtmlIfChanged(this.refPropRemoveBtnEl, iconText(ICONS.trash, rp.removeBtn));

    this.refPropResetBtnEl.title = rp.resetBtnTitle;
    setHtmlIfChanged(this.refPropResetBtnEl, iconText(ICONS.reset, rp.resetBtn));
    this.refPropRot90BtnEl.title = rp.rot90Title;

    const opacityRowEl = this.refPropSectionEl.querySelector<HTMLElement>(
      '#ref-prop-opacity-row',
    );
    if (opacityRowEl) opacityRowEl.title = rp.opacityTitle;

    const syncSliderAndNumber = (
      rangeEl: HTMLInputElement,
      numEl: HTMLInputElement,
      val: number,
      rangeMin: number,
      rangeMax: number,
      decimals: number,
    ): void => {
      rangeEl.value = String(Math.max(rangeMin, Math.min(rangeMax, val)));
      if (forceNumberSync || document.activeElement !== numEl) {
        numEl.value = decimals === 0 ? String(Math.round(val)) : val.toFixed(decimals);
      }
    };

    const trs = info.transform;
    syncSliderAndNumber(this.refPropPosXRangeEl, this.refPropPosXNumEl, trs.x, -3, 3, 2);
    syncSliderAndNumber(this.refPropPosYRangeEl, this.refPropPosYNumEl, trs.y, -2, 2, 2);
    syncSliderAndNumber(this.refPropPosZRangeEl, this.refPropPosZNumEl, trs.z, -3, 3, 2);
    syncSliderAndNumber(
      this.refPropRotYRangeEl,
      this.refPropRotYNumEl,
      trs.rotYDeg,
      -180,
      180,
      0,
    );
    syncSliderAndNumber(
      this.refPropScaleRangeEl,
      this.refPropScaleNumEl,
      trs.scale,
      0.1,
      3.0,
      2,
    );
    syncSliderAndNumber(
      this.refPropOpacityRangeEl,
      this.refPropOpacityNumEl,
      info.opacity,
      0.2,
      1.0,
      2,
    );

    // Saddle Alignment button state
    this.refPropSaddleBtnEl.disabled = !info.loaded;
    this.refPropSaddleBtnEl.classList.toggle(
      'ready',
      info.loaded && info.hasSaddleAnchor,
    );
    this.refPropSaddleBtnEl.title =
      info.loaded && !info.hasSaddleAnchor
        ? rp.saddleAlignNoAnchorTitle
        : rp.saddleAlignTitle;
    setHtmlIfChanged(
      this.refPropSaddleBtnEl,
      info.loaded && info.hasSaddleAnchor
        ? `${iconText(ICONS.anchor, rp.saddleAlignBtn)}<span class="ref-prop-saddle-tag">${escapeText(rp.saddleAlignReadyBadge)}</span>`
        : iconText(ICONS.anchor, rp.saddleAlignBtn),
    );

    // Embedded Prop Animation toggle & optional multi-clip selector
    const hasClips = info.loaded && info.clipNames.length > 0;
    const activeClipName = hasClips
      ? (info.clipNames[info.activeClipIndex] ?? 'Idle')
      : '';
    this.refPropAnimBtnEl.disabled = !hasClips;
    this.refPropAnimBtnEl.title = rp.animToggleTitle;
    this.refPropAnimBtnEl.classList.toggle('playing', hasClips && info.isAnimPlaying);
    setHtmlIfChanged(
      this.refPropAnimBtnEl,
      !hasClips
        ? iconText(ICONS.play, rp.animNoneBtn)
        : info.isAnimPlaying
          ? iconText(ICONS.pause, rp.animPauseBtn(activeClipName))
          : iconText(ICONS.play, rp.animPlayBtn(activeClipName)),
    );

    this.refPropClipSelectEl.title = rp.animClipSelectTitle;
    if (info.loaded && info.clipNames.length > 1) {
      this.refPropClipSelectEl.style.display = '';
      const existingSig = Array.from(this.refPropClipSelectEl.options)
        .map((o) => o.text)
        .join('|');
      const nextSig = info.clipNames.join('|');
      if (existingSig !== nextSig) {
        this.refPropClipSelectEl.innerHTML = '';
        info.clipNames.forEach((name, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = name;
          this.refPropClipSelectEl.appendChild(opt);
        });
      }
      this.refPropClipSelectEl.value = String(info.activeClipIndex);
    } else {
      this.refPropClipSelectEl.style.display = 'none';
    }
  }

  private setLoading(loading: boolean, text = i18n.t().viewport.loading): void {
    this.loadingBannerEl.textContent = text;
    this.loadingBannerEl.classList.toggle('visible', loading);
  }

  private showToast(msg: string): void {
    window.clearTimeout(this.toastTimer);
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('show');
    }, 2800);
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  public dispose(): void {
    this.unsubscribeI18n?.();
    this.unsubscribeI18n = null;
    this.eventsAbort.abort();
    window.clearTimeout(this.toastTimer);
    window.clearTimeout(this.proportionReapplyTimer);
    this.studio.dispose();
  }
}

declare global {
  interface Window {
    __ANIM_VIEWER_APP__?: AnimStudioApp;
  }
}

if (window.__ANIM_VIEWER_APP__) {
  window.__ANIM_VIEWER_APP__.dispose();
  window.__ANIM_VIEWER_APP__ = undefined;
}

const appRoot = document.querySelector<HTMLElement>('#app');
if (appRoot) {
  const app = new AnimStudioApp(appRoot);
  window.__ANIM_VIEWER_APP__ = app;

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      app.dispose();
      if (window.__ANIM_VIEWER_APP__ === app) {
        window.__ANIM_VIEWER_APP__ = undefined;
      }
    });
  }
}
