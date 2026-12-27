import type {
  BoneEulerOffset,
  FixerAccordionSectionId,
  FixerLayerMode,
  GlbExportMode,
  GlbOptimizeOptions,
  GlbTextureMaxSize,
  KeyframeInterpolationMode,
  ProportionIkSettings,
  ProportionPresetId,
  SkinWeightDiagnosticsReport,
  WeightSmoothScope,
} from '../types';
import {
  getHandFingerBoneKeys,
  getMirroredBoneKey,
  mirrorEulerOffset,
  type AdditiveBoneFixer,
} from '../fixer/BoneFixer';
import {
  DEFAULT_PROPORTION_IK_SETTINGS,
  PROPORTION_PRESET_TABLE,
} from '../retarget/ProportionIkAdapter';
import type { SkinWeightDoctor } from '../weights/SkinWeightDoctor';
import { i18n } from '../i18n/translations';
import { ICONS, escapeText, iconText } from './icons';

export interface BoneFixerPanelCallbacks {
  getFrameInfo: () => { currentFrame: number; totalFrames: number; fps: number };
  pauseForKeyframeEdit: () => void;
  jumpToKeyframeDelta: (dir: -1 | 1) => void;
  onBoneFocusedFromPanel: (boneKey: string) => void;
  onOffsetsChanged: () => void;
  onKeyframesStructureChanged: () => void;
  onPanelToggle: (isOpen: boolean) => void;
  getProportionIkSettings: () => ProportionIkSettings;
  onProportionIkChanged: (next: ProportionIkSettings, immediate: boolean) => void;
  isDebugCapsulesVisible: () => boolean;
  onToggleDebugCapsules: () => boolean;
  onWeightXRayToggled: (enabled: boolean) => void;
  onWeightDoctorActionFeedback: (message: string) => void;
  onExportBakedGlb: (mode: GlbExportMode, optimize: GlbOptimizeOptions) => Promise<void>;
  onCopyOffsetsJson: () => Promise<void>;
}

interface AxisLabels {
  pitch: string;
  yaw: string;
  roll: string;
  rollFirst?: boolean;
}

const HEAD_NECK_KEYS = ['head', 'neck'] as const;
const SPINE_KEYS = ['spine', 'spine1', 'spine2'] as const;
const ARM_KEYS = [
  'leftshoulder',
  'rightshoulder',
  'leftarm',
  'rightarm',
  'leftforearm',
  'rightforearm',
] as const;
const HAND_KEYS = ['righthand', 'lefthand'] as const;
const LEG_FOOT_KEYS = [
  'leftupleg',
  'rightupleg',
  'leftleg',
  'rightleg',
  'leftfoot',
  'rightfoot',
  'lefttoebase',
  'righttoebase',
] as const;

const SINGLE_FINGER_SUFFIXES = [
  'thumb1',
  'thumb2',
  'thumb3',
  'index1',
  'index2',
  'index3',
  'middle1',
  'middle2',
  'middle3',
  'ring1',
  'ring2',
  'ring3',
  'pinky1',
  'pinky2',
  'pinky3',
] as const;

const FINGER_KEY_PARSE_RE = /^(left|right)hand((?:thumb|index|middle|ring|pinky)[1-3])$/;

/** Rounds angle cleanly to 0.5° steps (`-33` or `-33.5`, never `-33.4892` clipped to `-33,`). */
function roundToHalfDeg(val: number): number {
  const r = Math.round(val * 2) / 2;
  return Object.is(r, -0) ? 0 : r;
}

function formatDegreeValue(val: number): string {
  const r = roundToHalfDeg(val);
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

export class BoneFixerPanel {
  private readonly container: HTMLElement;
  private readonly fixer: AdditiveBoneFixer;
  private readonly weightDoctor: SkinWeightDoctor;
  private readonly callbacks: BoneFixerPanelCallbacks;

  private isOpen = true;
  private readonly openAccordions = new Set<FixerAccordionSectionId>(['bones']);
  private activeFocusedBoneKey = 'head';

  private selectedHeadBone = 'head';
  private selectedSpineBone = 'spine1';
  private selectedArmBone = 'leftarm';
  private selectedHandBone = 'righthand';
  private selectedFingerSide: 'right' | 'left' = 'right';
  private selectedSingleFingerSuffix = 'index1';
  private selectedLegBone = 'leftupleg';
  private selectedAnyBone = 'head';

  private armMirrorEnabled = true;
  private handMirrorEnabled = false;
  private fingerMirrorEnabled = false;
  private legMirrorEnabled = false;

  private exportMode: GlbExportMode = 'char_and_anim';
  private optimizeGlbEnabled = true;
  private optimizeMaxTextureSize: GlbTextureMaxSize = 1024;
  private smoothScope: WeightSmoothScope = 'shoulder_armpit';
  private smoothIterations = 3;
  private smoothStrength = 0.5;
  private isExporting = false;
  private lastSyncedFrame = -1;

  // Header, Layer Tabs & Always-Accessible Compact Keyframe Strip DOM refs
  private beforeAfterBtn!: HTMLButtonElement;
  private resetAllBtn!: HTMLButtonElement;
  private activeCountBadgeEl!: HTMLElement;
  private layerGlobalTabBtn!: HTMLButtonElement;
  private layerKeyframeTabBtn!: HTMLButtonElement;
  private summaryBoneNameEl!: HTMLElement;
  private summaryGlobalTagEl!: HTMLElement;
  private summaryKfTagEl!: HTMLElement;
  private kfToolbarEl!: HTMLElement;
  private kfFrameStatusEl!: HTMLElement;
  private interpSlerpBtn!: HTMLButtonElement;
  private interpStepBtn!: HTMLButtonElement;

  private exportGlbBtn!: HTMLButtonElement;
  private copyJsonBtn!: HTMLButtonElement;
  private anyBoneSelectEl!: HTMLSelectElement;
  private fingerFineDetailsEl!: HTMLDetailsElement;
  private fingerSelectEl!: HTMLSelectElement;

  private accBadgeBonesEl!: HTMLElement;
  private accBadgeProportionEl!: HTMLElement;
  private accBadgeWeightsEl!: HTMLElement;
  private readonly accordionEls = new Map<FixerAccordionSectionId, HTMLElement>();

  // Card elements by group so `Ctrl + Click` in 3D smoothly scrolls the relevant group card into view
  private readonly cardByGroup = new Map<string, HTMLElement>();
  private groupSyncFns: Array<() => void> = [];

  constructor(
    container: HTMLElement,
    fixer: AdditiveBoneFixer,
    weightDoctor: SkinWeightDoctor,
    callbacks: BoneFixerPanelCallbacks,
  ) {
    this.container = container;
    this.fixer = fixer;
    this.weightDoctor = weightDoctor;
    this.callbacks = callbacks;
    this.weightDoctor.setActiveBoneKey(this.activeFocusedBoneKey);
    this.render();
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public setOpen(open: boolean): void {
    this.isOpen = open;
    this.callbacks.onPanelToggle(this.isOpen);
  }

  public toggleOpen(): boolean {
    this.setOpen(!this.isOpen);
    return this.isOpen;
  }

  public toggleBeforeAfter(): void {
    const nextOriginal = !this.fixer.isBypassOriginalMode();
    this.fixer.setBypassOriginalMode(nextOriginal);
    this.syncAllControls();
    this.callbacks.onOffsetsChanged();
  }

  /** Re-renders all localized panel texts while preserving active bone selections, scroll offset, and edits. */
  public refreshLocalization(): void {
    const prevScrollEl = this.container.querySelector('#fixer-scroll-body') as HTMLElement | null;
    const prevScrollTop = prevScrollEl?.scrollTop ?? 0;
    const wasFingerFineOpen = this.fingerFineDetailsEl?.open ?? false;

    this.render();
    if (this.fingerFineDetailsEl) {
      this.fingerFineDetailsEl.open = wasFingerFineOpen;
    }
    if (this.fingerSelectEl) {
      this.fingerSelectEl.value = this.selectedSingleFingerSuffix;
    }
    this.refreshRigBonesList();

    const nextScrollEl = this.container.querySelector('#fixer-scroll-body') as HTMLElement | null;
    if (nextScrollEl) {
      nextScrollEl.scrollTop = prevScrollTop;
    }
  }

  /** Called by main loop ONLY when integer `currentFrame` changes. */
  public notifyPlaybackFrameChanged(currentFrame: number): void {
    if (this.lastSyncedFrame === currentFrame) return;
    this.lastSyncedFrame = currentFrame;
    this.syncHeaderSummaryAndKeyframeBar();
    if (this.fixer.getLayerMode() === 'keyframe') {
      for (const fn of this.groupSyncFns) {
        fn();
      }
    }
  }

  /** Returns whether Mirror L/R is currently enabled in the UI group owning `boneKey`. */
  public isMirrorEnabledForBone(boneKey: string): boolean {
    if ((ARM_KEYS as readonly string[]).includes(boneKey)) return this.armMirrorEnabled;
    if ((HAND_KEYS as readonly string[]).includes(boneKey)) return this.handMirrorEnabled;
    if ((LEG_FOOT_KEYS as readonly string[]).includes(boneKey)) return this.legMirrorEnabled;
    if (FINGER_KEY_PARSE_RE.test(boneKey)) return this.fingerMirrorEnabled;
    return false;
  }

  public isAccordionOpen(sectionId: FixerAccordionSectionId): boolean {
    return this.openAccordions.has(sectionId);
  }

  public setAccordionOpen(
    sectionId: FixerAccordionSectionId,
    open: boolean,
    exclusive = false,
  ): void {
    if (exclusive && open) {
      this.openAccordions.clear();
      this.openAccordions.add(sectionId);
    } else if (open) {
      this.openAccordions.add(sectionId);
    } else {
      this.openAccordions.delete(sectionId);
    }
    this.syncAccordionOpenDomState();
  }

  public toggleAccordion(sectionId: FixerAccordionSectionId): boolean {
    const next = !this.openAccordions.has(sectionId);
    this.setAccordionOpen(sectionId, next, false);
    return next;
  }

  private syncAccordionOpenDomState(): void {
    this.accordionEls.forEach((secEl, id) => {
      const isExpanded = this.openAccordions.has(id);
      secEl.classList.toggle('open', isExpanded);
      const headerBtn = secEl.querySelector<HTMLButtonElement>(
        `[data-accordion-toggle="${id}"]`,
      );
      if (headerBtn) {
        headerBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      }
    });
  }

  /**
   * Smart Focus when user activates `Weight X-Ray` from the bottom toolbar:
   * Opens the right panel if collapsed, opens `Skin Weights & Repair`, and scrolls it into view.
   */
  public focusWeightXRaySection(): void {
    if (!this.isOpen) {
      this.setOpen(true);
    }
    this.setAccordionOpen('weights', true, true);
    this.syncAllControls();
    this.accordionEls
      .get('weights')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /**
   * Called when user `Ctrl + Left Click`s a joint dot in the 3D scene:
   * Opens the panel if closed, smart-focuses ONLY `Live Bone Fixer` accordion so other sections
   * don't overwhelm the user, selects the bone, and scrolls its control card smoothly into view!
   */
  public activateBoneFromGizmo(boneKey: string): void {
    if (!this.isOpen) {
      this.setOpen(true);
    }
    this.setAccordionOpen('bones', true, true);

    this.activeFocusedBoneKey = boneKey;
    this.weightDoctor.setActiveBoneKey(boneKey);
    this.selectedAnyBone = boneKey;
    if (this.anyBoneSelectEl) {
      this.anyBoneSelectEl.value = boneKey;
    }

    let targetCard: HTMLElement | undefined;
    const mirror = this.isMirrorEnabledForBone(boneKey);
    const focusKeys = [boneKey];
    if (mirror) {
      const twin = getMirroredBoneKey(boneKey);
      if (twin) focusKeys.push(twin);
    }
    this.fixer.setFocusedBoneKeys(focusKeys);

    if ((HEAD_NECK_KEYS as readonly string[]).includes(boneKey)) {
      this.selectedHeadBone = boneKey;
      targetCard = this.cardByGroup.get('head');
    } else if ((SPINE_KEYS as readonly string[]).includes(boneKey)) {
      this.selectedSpineBone = boneKey;
      targetCard = this.cardByGroup.get('spine');
    } else if ((ARM_KEYS as readonly string[]).includes(boneKey)) {
      this.selectedArmBone = boneKey;
      targetCard = this.cardByGroup.get('arm');
    } else if ((HAND_KEYS as readonly string[]).includes(boneKey)) {
      this.selectedHandBone = boneKey;
      targetCard = this.cardByGroup.get('hand');
    } else if ((LEG_FOOT_KEYS as readonly string[]).includes(boneKey)) {
      this.selectedLegBone = boneKey;
      targetCard = this.cardByGroup.get('leg');
    } else if (boneKey === 'hips') {
      targetCard = this.cardByGroup.get('hips');
    } else {
      const fingerMatch = boneKey.match(FINGER_KEY_PARSE_RE);
      if (fingerMatch) {
        this.selectedFingerSide = fingerMatch[1] as 'left' | 'right';
        this.selectedSingleFingerSuffix = fingerMatch[2];
        if (this.fingerSelectEl) {
          this.fingerSelectEl.value = this.selectedSingleFingerSuffix;
        }
        if (this.fingerFineDetailsEl) {
          this.fingerFineDetailsEl.open = true;
        }
        targetCard = this.cardByGroup.get('finger');
      } else {
        targetCard = this.cardByGroup.get('all');
      }
    }

    this.syncAllControls();
    this.callbacks.onKeyframesStructureChanged();
    targetCard?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  /**
   * Called live while dragging the 3D X/Y/Z `TransformControls` rotation rings:
   * Writes solved Euler angles into the active layer (`Full Clip` or `Per-Frame`) and updates sliders live!
   */
  public applyGizmoRotationToActiveLayer(
    boneKey: string,
    angles: BoneEulerOffset,
  ): void {
    const { currentFrame } = this.callbacks.getFrameInfo();
    const mirror = this.isMirrorEnabledForBone(boneKey);
    const rounded: BoneEulerOffset = {
      pitchDeg: roundToHalfDeg(angles.pitchDeg),
      yawDeg: roundToHalfDeg(angles.yawDeg),
      rollDeg: roundToHalfDeg(angles.rollDeg),
    };

    this.activeFocusedBoneKey = boneKey;
    this.fixer.setActiveLayerBoneOffset(boneKey, rounded, mirror, currentFrame);
    this.syncAllControls();
    if (this.fixer.getLayerMode() === 'keyframe') {
      this.callbacks.onKeyframesStructureChanged();
    }
    this.callbacks.onOffsetsChanged();
  }

  public applyGizmoHipsYTranslation(offsetYMeters: number): void {
    this.activeFocusedBoneKey = 'hips';
    this.fixer.setHipsRootOffset({ offsetYMeters });
    this.syncAllControls();
    this.callbacks.onOffsetsChanged();
  }

  public addKeyframeForFocusedBones(): void {
    if (this.fixer.getLayerMode() !== 'keyframe') {
      this.fixer.setLayerMode('keyframe');
    }
    const { currentFrame } = this.callbacks.getFrameInfo();
    const keys = this.fixer.getFocusedBoneKeys();
    this.fixer.addExplicitKeyframeAtFrame(keys, currentFrame);
    this.syncAllControls();
    this.callbacks.onKeyframesStructureChanged();
    this.callbacks.onOffsetsChanged();
  }

  public setLayerMode(mode: FixerLayerMode): void {
    this.fixer.setLayerMode(mode);
    this.syncAllControls();
  }

  public refreshRigBonesList(): void {
    if (!this.anyBoneSelectEl) return;
    const binding = this.fixer.getRigBinding();
    const prevVal = this.selectedAnyBone;
    this.anyBoneSelectEl.innerHTML = '';

    if (!binding || binding.bonesList.length === 0) {
      const opt = document.createElement('option');
      opt.value = 'head';
      opt.textContent = i18n.t().fixer.awaitingSkeleton;
      this.anyBoneSelectEl.appendChild(opt);
      this.runWeightDiagnostics();
      return;
    }

    let matchedPrev = false;
    for (const b of binding.bonesList) {
      const opt = document.createElement('option');
      opt.value = b.key;
      opt.textContent = `${this.getBoneDirtyMarker(b.key)}${b.label}`;
      if (b.key === prevVal) {
        opt.selected = true;
        matchedPrev = true;
      }
      this.anyBoneSelectEl.appendChild(opt);
    }

    if (!matchedPrev && binding.bonesList.length > 0) {
      const fallback = binding.bonesByKey.has('head')
        ? 'head'
        : binding.bonesList[0].key;
      this.selectedAnyBone = fallback;
      this.anyBoneSelectEl.value = fallback;
    }

    this.weightDoctor.setActiveBoneKey(this.activeFocusedBoneKey);
    this.runWeightDiagnostics();
    this.syncAllControls();
  }

  public runWeightDiagnostics(): SkinWeightDiagnosticsReport {
    const report = this.weightDoctor.diagnoseCurrentState();
    this.syncAllControls();
    return report;
  }

  private getBoneDirtyMarker(boneKey: string): string {
    const hasG = this.fixer.hasGlobalBoneOffset(boneKey);
    const hasK = this.fixer.hasKeyframeBoneOffset(boneKey);
    if (hasG && hasK) return '●◆ ';
    if (hasK) return '◆ ';
    if (hasG) return '● ';
    return '';
  }

  private render(): void {
    const f = i18n.t().fixer;
    const isAnimOnly = this.exportMode === 'anim_only';
    const isCharAndAnim = this.exportMode === 'char_and_anim';
    const isCharOnly = this.exportMode === 'char_only';

    const bonesOpen = this.openAccordions.has('bones');
    const propOpen = this.openAccordions.has('proportion');
    const weightsOpen = this.openAccordions.has('weights');

    this.container.innerHTML = `
      <div class="fixer-header compact-panel-topbar">
        <div class="fixer-title-row">
          <div class="fixer-title">
            ${ICONS.inspector}
            <span>${escapeText(f.panelHeaderTitle)}</span>
            <span id="fixer-count-badge" class="fixer-count-badge" style="display:none;">0</span>
          </div>
          <button id="fixer-close-btn" type="button" class="small-btn" title="${escapeText(f.collapseTitle)}">${ICONS.chevronDoubleRight}</button>
        </div>

        <div class="fixer-compare-row">
          <button id="fixer-before-after-btn" type="button" class="compare-toggle-btn corrected" title="${escapeText(f.compareTitle)}">
            ${iconText(ICONS.check, f.compareFixed)}
          </button>
          <button id="fixer-reset-all-btn" type="button" class="small-btn danger-hover" title="${escapeText(f.resetAllTitle)}">
            ${iconText(ICONS.reset, f.resetAllBtn)}
          </button>
        </div>
      </div>

      <div id="fixer-scroll-body" class="fixer-body">
        <!-- ACCORDION 1: LIVE BONE FIXER -->
        <section class="fixer-accordion${bonesOpen ? ' open' : ''}" data-accordion="bones">
          <button type="button" class="fixer-accordion-header" data-accordion-toggle="bones" aria-expanded="${bonesOpen ? 'true' : 'false'}">
            <div class="fixer-accordion-heading">
              <span class="fixer-accordion-caret">${ICONS.caretRight}</span>
              <span class="fixer-accordion-icon">${ICONS.bone}</span>
              <span class="fixer-accordion-title">${escapeText(f.accordions.bonesTitle)}</span>
            </div>
            <span id="acc-badge-bones" class="fixer-accordion-badge">Head</span>
          </button>
          <div id="acc-body-bones" class="fixer-accordion-body">
            <div class="fixer-bones-layer-controls">
              <!-- CLEAN 2-PILL SEGMENTED LAYER SELECTOR -->
              <div class="layer-tabs-bar">
                <button id="layer-tab-global" type="button" class="layer-tab-btn active" title="${escapeText(f.tabGlobalTitle)}">
                  ${iconText(ICONS.globe, f.tabGlobal)}
                </button>
                <button id="layer-tab-keyframe" type="button" class="layer-tab-btn" title="${escapeText(f.tabKeyframeTitle)}">
                  ${iconText(ICONS.diamond, f.tabKeyframe)}
                </button>
              </div>

              <!-- SIMULTANEOUS TWO-LAYER SUMMARY FOR SELECTED BONE -->
              <div class="active-bone-summary-pill" title="${escapeText(f.summaryTooltip)}">
                <span id="summary-bone-name" class="summary-bone-name">Head</span>
                <div class="summary-layers-badges">
                  <span id="summary-global-tag" class="layer-mini-tag">${escapeText(f.summaryGlobalZero)}</span>
                  <span id="summary-kf-tag" class="layer-mini-tag">${escapeText(f.summaryKfZero)}</span>
                </div>
              </div>

              <!-- COMPACT 2-ROW DARK KEYFRAME STRIP -->
              <div id="kf-toolbar" class="kf-toolbar">
                <div class="kf-grid-row1">
                  <span id="kf-frame-status" class="kf-frame-status">${escapeText(f.kfFrameIdle(0, 0))}</span>
                  <button id="kf-prev-btn" type="button" class="mini-kf-btn" title="${escapeText(f.kfPrevTitle)}">${ICONS.chevronLeft}[</button>
                  <button id="kf-next-btn" type="button" class="mini-kf-btn" title="${escapeText(f.kfNextTitle)}">]${ICONS.chevronRight}</button>
                  <div style="display:flex; gap:3px;">
                    <button id="kf-add-btn" type="button" class="mini-kf-btn accent" title="${escapeText(f.kfAddTitle)}">
                      ${iconText(ICONS.diamond, f.kfAddBtn)}
                    </button>
                    <button id="kf-del-btn" type="button" class="mini-kf-btn danger" title="${escapeText(f.kfDelTitle)}">
                      ${ICONS.trash}
                    </button>
                  </div>
                </div>

                <div class="kf-grid-row2">
                  <button id="kf-anchor-btn" type="button" class="kf-anchor-btn" title="${escapeText(f.kfAnchorTitle)}">
                    ${iconText(ICONS.anchor, f.kfAnchorBtn)}
                  </button>
                  <div class="kf-interp-compact">
                    <button id="interp-slerp-btn" type="button" class="seg-btn active" title="${escapeText(f.slerpTitle)}">
                      SLERP
                    </button>
                    <button id="interp-step-btn" type="button" class="seg-btn" title="${escapeText(f.stepTitle)}">
                      Step
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ACCORDION 2: PROPORTION & IK ADAPTATION -->
        <section class="fixer-accordion${propOpen ? ' open' : ''}" data-accordion="proportion">
          <button type="button" class="fixer-accordion-header" data-accordion-toggle="proportion" aria-expanded="${propOpen ? 'true' : 'false'}">
            <div class="fixer-accordion-heading">
              <span class="fixer-accordion-caret">${ICONS.caretRight}</span>
              <span class="fixer-accordion-icon">${ICONS.proportion}</span>
              <span class="fixer-accordion-title">${escapeText(f.accordions.proportionTitle)}</span>
            </div>
            <span id="acc-badge-proportion" class="fixer-accordion-badge">${escapeText(f.accordions.proportionBadgeOff)}</span>
          </button>
          <div id="acc-body-proportion" class="fixer-accordion-body"></div>
        </section>

        <!-- ACCORDION 3: SKIN WEIGHTS X-RAY & REPAIR -->
        <section class="fixer-accordion${weightsOpen ? ' open' : ''}" data-accordion="weights">
          <button type="button" class="fixer-accordion-header" data-accordion-toggle="weights" aria-expanded="${weightsOpen ? 'true' : 'false'}">
            <div class="fixer-accordion-heading">
              <span class="fixer-accordion-caret">${ICONS.caretRight}</span>
              <span class="fixer-accordion-icon">${ICONS.xray}</span>
              <span class="fixer-accordion-title">${escapeText(f.accordions.weightsTitle)}</span>
            </div>
            <span id="acc-badge-weights" class="fixer-accordion-badge">${escapeText(f.accordions.weightsBadgeClean)}</span>
          </button>
          <div id="acc-body-weights" class="fixer-accordion-body"></div>
        </section>
      </div>

      <div class="fixer-footer">
        <div class="export-mode-col">
          <span class="field-label">${escapeText(f.export.outputType)}</span>
          <div class="export-mode-segmented three-way">
            <button type="button" class="seg-btn${isAnimOnly ? ' active' : ''}" data-exp-mode="anim_only" title="${escapeText(f.export.animOnlyTitle)}">
              ${escapeText(f.export.animOnly)}
            </button>
            <button type="button" class="seg-btn${isCharAndAnim ? ' active' : ''}" data-exp-mode="char_and_anim" title="${escapeText(f.export.charAndAnimTitle)}">
              ${escapeText(f.export.charAndAnim)}
            </button>
            <button type="button" class="seg-btn${isCharOnly ? ' active' : ''}" data-exp-mode="char_only" title="${escapeText(f.export.charOnlyTitle)}">
              ${escapeText(f.export.charOnly)}
            </button>
          </div>
        </div>

        <div class="export-optimize-row">
          <button id="export-optimize-toggle" type="button" class="optimize-toggle-btn${this.optimizeGlbEnabled ? ' active' : ''}" aria-pressed="${this.optimizeGlbEnabled ? 'true' : 'false'}" title="${escapeText(f.export.optimizeTitle)}">
            <span class="optimize-check-dot"></span>
            ${ICONS.optimize}
            <span class="ui-icon-label">${escapeText(f.export.optimizeToggle)}</span>
          </button>
          <div id="export-tex-cap-group" class="tex-cap-segmented${!this.optimizeGlbEnabled || isAnimOnly ? ' disabled' : ''}" title="${escapeText(f.export.texLimitTitle)}">
            <button type="button" class="tex-cap-btn${this.optimizeMaxTextureSize === 1024 ? ' active' : ''}" data-tex-cap="1024">1024px</button>
            <button type="button" class="tex-cap-btn${this.optimizeMaxTextureSize === 512 ? ' active' : ''}" data-tex-cap="512">512px</button>
            <button type="button" class="tex-cap-btn${this.optimizeMaxTextureSize === 'original' ? ' active' : ''}" data-tex-cap="original">${escapeText(f.export.texOriginal)}</button>
          </div>
        </div>

        <div class="fixer-export-actions">
          <button id="fixer-export-glb-btn" class="export-glb-btn" type="button" title="${escapeText(f.export.downloadGlbTitle)}">
            ${iconText(ICONS.download, f.export.downloadGlbBtn)}
          </button>
          <button id="fixer-copy-json-btn" class="small-btn copy-json-btn" type="button" title="${escapeText(f.export.copyJsonTitle)}">
            ${iconText(ICONS.copy, f.export.copyJsonBtn)}
          </button>
        </div>
      </div>
    `;

    this.beforeAfterBtn = this.container.querySelector('#fixer-before-after-btn') as HTMLButtonElement;
    this.resetAllBtn = this.container.querySelector('#fixer-reset-all-btn') as HTMLButtonElement;
    this.activeCountBadgeEl = this.container.querySelector('#fixer-count-badge') as HTMLElement;
    this.layerGlobalTabBtn = this.container.querySelector('#layer-tab-global') as HTMLButtonElement;
    this.layerKeyframeTabBtn = this.container.querySelector('#layer-tab-keyframe') as HTMLButtonElement;
    this.summaryBoneNameEl = this.container.querySelector('#summary-bone-name') as HTMLElement;
    this.summaryGlobalTagEl = this.container.querySelector('#summary-global-tag') as HTMLElement;
    this.summaryKfTagEl = this.container.querySelector('#summary-kf-tag') as HTMLElement;
    this.kfToolbarEl = this.container.querySelector('#kf-toolbar') as HTMLElement;
    this.kfFrameStatusEl = this.container.querySelector('#kf-frame-status') as HTMLElement;
    this.interpSlerpBtn = this.container.querySelector('#interp-slerp-btn') as HTMLButtonElement;
    this.interpStepBtn = this.container.querySelector('#interp-step-btn') as HTMLButtonElement;
    this.exportGlbBtn = this.container.querySelector('#fixer-export-glb-btn') as HTMLButtonElement;
    this.copyJsonBtn = this.container.querySelector('#fixer-copy-json-btn') as HTMLButtonElement;

    this.accBadgeBonesEl = this.container.querySelector('#acc-badge-bones') as HTMLElement;
    this.accBadgeProportionEl = this.container.querySelector('#acc-badge-proportion') as HTMLElement;
    this.accBadgeWeightsEl = this.container.querySelector('#acc-badge-weights') as HTMLElement;

    this.accordionEls.clear();
    for (const id of ['bones', 'proportion', 'weights'] as const) {
      const secEl = this.container.querySelector<HTMLElement>(`[data-accordion="${id}"]`);
      if (secEl) {
        this.accordionEls.set(id, secEl);
      }
      this.container
        .querySelector<HTMLButtonElement>(`[data-accordion-toggle="${id}"]`)
        ?.addEventListener('click', () => {
          this.toggleAccordion(id);
        });
    }

    this.container.querySelector('#fixer-close-btn')?.addEventListener('click', () => {
      this.setOpen(false);
    });

    this.layerGlobalTabBtn.addEventListener('click', () => this.setLayerMode('global'));
    this.layerKeyframeTabBtn.addEventListener('click', () => this.setLayerMode('keyframe'));

    this.container.querySelector('#kf-prev-btn')?.addEventListener('click', () => {
      this.callbacks.jumpToKeyframeDelta(-1);
    });
    this.container.querySelector('#kf-next-btn')?.addEventListener('click', () => {
      this.callbacks.jumpToKeyframeDelta(1);
    });
    this.container.querySelector('#kf-add-btn')?.addEventListener('click', () => {
      this.addKeyframeForFocusedBones();
    });
    this.container.querySelector('#kf-del-btn')?.addEventListener('click', () => {
      const { currentFrame } = this.callbacks.getFrameInfo();
      this.fixer.deleteKeyframeAtFrame(this.fixer.getFocusedBoneKeys(), currentFrame);
      this.syncAllControls();
      this.callbacks.onKeyframesStructureChanged();
      this.callbacks.onOffsetsChanged();
    });
    this.container.querySelector('#kf-anchor-btn')?.addEventListener('click', () => {
      if (this.fixer.getLayerMode() !== 'keyframe') {
        this.fixer.setLayerMode('keyframe');
      }
      const { currentFrame, totalFrames } = this.callbacks.getFrameInfo();
      this.fixer.insertZeroAnchorsAroundFrame(
        this.fixer.getFocusedBoneKeys(),
        currentFrame,
        totalFrames,
        3,
      );
      this.syncAllControls();
      this.callbacks.onKeyframesStructureChanged();
      this.callbacks.onOffsetsChanged();
    });

    const setInterp = (mode: KeyframeInterpolationMode): void => {
      this.fixer.setInterpolationMode(mode);
      this.syncAllControls();
      this.callbacks.onOffsetsChanged();
    };
    this.interpSlerpBtn.addEventListener('click', () => setInterp('slerp'));
    this.interpStepBtn.addEventListener('click', () => setInterp('step'));

    this.beforeAfterBtn.addEventListener('click', () => this.toggleBeforeAfter());

    this.resetAllBtn.addEventListener('click', () => {
      this.fixer.resetAll();
      this.callbacks.onProportionIkChanged({ ...DEFAULT_PROPORTION_IK_SETTINGS }, true);
      this.syncAllControls();
      this.callbacks.onKeyframesStructureChanged();
      this.callbacks.onOffsetsChanged();
    });

    const texCapGroupEl = this.container.querySelector('#export-tex-cap-group') as HTMLElement | null;
    const syncOptimizeControls = (): void => {
      texCapGroupEl?.classList.toggle(
        'disabled',
        !this.optimizeGlbEnabled || this.exportMode === 'anim_only',
      );
    };

    this.container.querySelectorAll<HTMLButtonElement>('[data-exp-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.exportMode = btn.dataset.expMode as GlbExportMode;
        this.container
          .querySelectorAll('[data-exp-mode]')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        syncOptimizeControls();
      });
    });

    const optimizeToggleBtn = this.container.querySelector('#export-optimize-toggle') as HTMLButtonElement | null;
    optimizeToggleBtn?.addEventListener('click', () => {
      this.optimizeGlbEnabled = !this.optimizeGlbEnabled;
      optimizeToggleBtn.classList.toggle('active', this.optimizeGlbEnabled);
      optimizeToggleBtn.setAttribute('aria-pressed', this.optimizeGlbEnabled ? 'true' : 'false');
      syncOptimizeControls();
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-tex-cap]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.texCap;
        this.optimizeMaxTextureSize =
          raw === '512' ? 512 : raw === 'original' ? 'original' : 1024;
        this.container
          .querySelectorAll('[data-tex-cap]')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    this.exportGlbBtn.addEventListener('click', async () => {
      if (this.isExporting) return;
      this.isExporting = true;
      this.exportGlbBtn.innerHTML = iconText(
        ICONS.spinner,
        i18n.t().fixer.export.bakingProgress,
      );
      this.exportGlbBtn.disabled = true;
      try {
        await this.callbacks.onExportBakedGlb(this.exportMode, {
          enabled: this.optimizeGlbEnabled,
          maxTextureSize: this.optimizeMaxTextureSize,
          jpegQuality: 0.85,
        });
      } finally {
        this.isExporting = false;
        this.exportGlbBtn.disabled = false;
        this.exportGlbBtn.innerHTML = iconText(
          ICONS.download,
          i18n.t().fixer.export.downloadGlbBtn,
        );
      }
    });

    this.copyJsonBtn.addEventListener('click', () => {
      void this.callbacks.onCopyOffsetsJson();
    });

    const bonesAccBody = this.container.querySelector('#acc-body-bones') as HTMLElement;
    const propAccBody = this.container.querySelector('#acc-body-proportion') as HTMLElement;
    const weightsAccBody = this.container.querySelector('#acc-body-weights') as HTMLElement;
    this.groupSyncFns = [];
    this.cardByGroup.clear();

    // Accordion 2 Body: Universal Proportion Adaptation, Torso/Head Collision IK, Foot Ground IK & Presets
    const proportionCard = this.buildProportionIkGroup();
    this.cardByGroup.set('proportion', proportionCard);
    propAccBody.appendChild(proportionCard);

    // Accordion 3 Body: Skin Weights X-Ray, Seam Lock & Hole Fill, Cross-Bleed Cleaner & UV-Welded Smooth
    const skinWeightsCard = this.buildSkinWeightsGroup();
    this.cardByGroup.set('weights', skinWeightsCard);
    weightsAccBody.appendChild(skinWeightsCard);

    // Accordion 1 Body: Wide-Torso Symmetric Arm Clearance (0°..25°, default 0°) + Quick Bone Groups
    const clearanceCard = this.buildArmClearanceGroup();
    this.cardByGroup.set('clearance', clearanceCard);
    bonesAccBody.appendChild(clearanceCard);

    // 1. Head & Neck
    const headCard = this.buildQuickEulerGroup({
      title: f.groups.headNeck,
      boneKeys: HEAD_NECK_KEYS,
      getSelectedKey: () => this.selectedHeadBone,
      setSelectedKey: (k) => {
        this.selectedHeadBone = k;
        this.focusBoneFromPanel(k, false);
      },
      labels: {
        pitch: f.axes.headPitch,
        yaw: f.axes.headYaw,
        roll: f.axes.headRoll,
      },
    });
    this.cardByGroup.set('head', headCard);
    bonesAccBody.appendChild(headCard);

    // 2. Spine / Torso
    const spineCard = this.buildQuickEulerGroup({
      title: f.groups.spine,
      boneKeys: SPINE_KEYS,
      getSelectedKey: () => this.selectedSpineBone,
      setSelectedKey: (k) => {
        this.selectedSpineBone = k;
        this.focusBoneFromPanel(k, false);
      },
      labels: {
        pitch: f.axes.spinePitch,
        yaw: f.axes.spineYaw,
        roll: f.axes.spineRoll,
      },
    });
    this.cardByGroup.set('spine', spineCard);
    bonesAccBody.appendChild(spineCard);

    // 3. Shoulders & Arms
    const armCard = this.buildQuickEulerGroup({
      title: f.groups.arms,
      boneKeys: ARM_KEYS,
      gridCols: 2,
      getSelectedKey: () => this.selectedArmBone,
      setSelectedKey: (k) => {
        this.selectedArmBone = k;
        this.focusBoneFromPanel(k, this.armMirrorEnabled);
      },
      mirrorConfig: {
        label: f.mirrorFullLabel,
        isEnabled: () => this.armMirrorEnabled,
        setEnabled: (v) => {
          this.armMirrorEnabled = v;
          this.focusBoneFromPanel(this.selectedArmBone, v);
          if (v) {
            const { currentFrame } = this.callbacks.getFrameInfo();
            const cur = this.fixer.getActiveLayerBoneOffset(this.selectedArmBone, currentFrame);
            const twin = getMirroredBoneKey(this.selectedArmBone);
            if (twin && this.fixer.hasBoneOffset(this.selectedArmBone) && !this.fixer.hasBoneOffset(twin)) {
              this.fixer.setActiveLayerBoneOffset(twin, mirrorEulerOffset(cur), false, currentFrame);
              this.syncAllControls();
              this.callbacks.onKeyframesStructureChanged();
              this.callbacks.onOffsetsChanged();
            }
          }
        },
      },
      labels: {
        roll: f.axes.armRoll,
        pitch: f.axes.armPitch,
        yaw: f.axes.armYaw,
        rollFirst: true,
      },
    });
    this.cardByGroup.set('arm', armCard);
    bonesAccBody.appendChild(armCard);

    // 4. Hands
    const handCard = this.buildQuickEulerGroup({
      title: f.groups.hands,
      boneKeys: HAND_KEYS,
      getSelectedKey: () => this.selectedHandBone,
      setSelectedKey: (k) => {
        this.selectedHandBone = k;
        this.focusBoneFromPanel(k, this.handMirrorEnabled);
      },
      mirrorConfig: {
        label: f.mirrorShortLabel,
        isEnabled: () => this.handMirrorEnabled,
        setEnabled: (v) => {
          this.handMirrorEnabled = v;
          this.focusBoneFromPanel(this.selectedHandBone, v);
        },
      },
      labels: {
        pitch: f.axes.handPitch,
        yaw: f.axes.handYaw,
        roll: f.axes.handRoll,
      },
    });
    this.cardByGroup.set('hand', handCard);
    bonesAccBody.appendChild(handCard);

    // 5. Fingers
    const fingerCard = this.buildFingersGroup();
    this.cardByGroup.set('finger', fingerCard);
    bonesAccBody.appendChild(fingerCard);

    // 6. Legs & Feet
    const legCard = this.buildQuickEulerGroup({
      title: f.groups.legs,
      boneKeys: LEG_FOOT_KEYS,
      gridCols: 2,
      getSelectedKey: () => this.selectedLegBone,
      setSelectedKey: (k) => {
        this.selectedLegBone = k;
        this.focusBoneFromPanel(k, this.legMirrorEnabled);
      },
      mirrorConfig: {
        label: f.mirrorFullLabel,
        isEnabled: () => this.legMirrorEnabled,
        setEnabled: (v) => {
          this.legMirrorEnabled = v;
          this.focusBoneFromPanel(this.selectedLegBone, v);
        },
      },
      labels: {
        pitch: f.axes.legPitch,
        yaw: f.axes.legYaw,
        roll: f.axes.legRoll,
      },
    });
    this.cardByGroup.set('leg', legCard);
    bonesAccBody.appendChild(legCard);

    // 7. Hips Root & Alignment
    const hipsCard = this.buildHipsRootGroup();
    this.cardByGroup.set('hips', hipsCard);
    bonesAccBody.appendChild(hipsCard);

    // 8. All Bones Dropdown
    const allCard = this.buildAllBonesDropdownGroup();
    this.cardByGroup.set('all', allCard);
    bonesAccBody.appendChild(allCard);

    this.syncAccordionOpenDomState();
    this.syncAllControls();
  }

  private focusBoneFromPanel(boneKey: string, mirror: boolean, notifySceneGizmo = true): void {
    this.activeFocusedBoneKey = boneKey;
    this.weightDoctor.setActiveBoneKey(boneKey);
    const keys = [boneKey];
    if (mirror) {
      const twin = getMirroredBoneKey(boneKey);
      if (twin) keys.push(twin);
    }
    this.fixer.setFocusedBoneKeys(keys);
    this.syncHeaderSummaryAndKeyframeBar();
    this.callbacks.onKeyframesStructureChanged();
    if (notifySceneGizmo) {
      this.callbacks.onBoneFocusedFromPanel(boneKey);
    }
  }

  private prepareForLayerEdit(boneKey?: string): number {
    if (boneKey) {
      this.activeFocusedBoneKey = boneKey;
      this.weightDoctor.setActiveBoneKey(boneKey);
    }
    if (this.fixer.isBypassOriginalMode()) {
      this.fixer.setBypassOriginalMode(false);
    }
    if (this.fixer.getLayerMode() === 'keyframe') {
      this.callbacks.pauseForKeyframeEdit();
    }
    return this.callbacks.getFrameInfo().currentFrame;
  }

  private buildQuickEulerGroup(cfg: {
    title: string;
    boneKeys: readonly string[];
    gridCols?: number;
    getSelectedKey: () => string;
    setSelectedKey: (k: string) => void;
    mirrorConfig?: {
      label: string;
      isEnabled: () => boolean;
      setEnabled: (v: boolean) => void;
    };
    labels: AxisLabels;
  }): HTMLElement {
    const f = i18n.t().fixer;
    const card = document.createElement('section');
    card.className = 'fixer-card';

    const header = document.createElement('div');
    header.className = 'fixer-card-header';

    const titleEl = document.createElement('span');
    titleEl.className = 'fixer-card-title';
    titleEl.textContent = cfg.title;
    header.appendChild(titleEl);

    const headerRight = document.createElement('div');
    headerRight.className = 'fixer-card-actions';

    let mirrorBtn: HTMLButtonElement | null = null;
    if (cfg.mirrorConfig) {
      const mCfg = cfg.mirrorConfig;
      mirrorBtn = document.createElement('button');
      mirrorBtn.type = 'button';
      mirrorBtn.className = `mini-mirror-btn${mCfg.isEnabled() ? ' active' : ''}`;
      mirrorBtn.innerHTML = iconText(ICONS.mirror, mCfg.label);
      mirrorBtn.title = f.mirrorLimbTitle;
      mirrorBtn.addEventListener('click', () => {
        const next = !mCfg.isEnabled();
        mCfg.setEnabled(next);
        mirrorBtn!.classList.toggle('active', next);
      });
      headerRight.appendChild(mirrorBtn);
    }

    const resetBoneBtn = document.createElement('button');
    resetBoneBtn.type = 'button';
    resetBoneBtn.className = 'mini-reset-btn';
    resetBoneBtn.innerHTML = ICONS.reset;
    resetBoneBtn.title = f.resetSingleTitle;
    resetBoneBtn.addEventListener('click', (e) => {
      const mirror = cfg.mirrorConfig?.isEnabled() ?? false;
      const { currentFrame } = this.callbacks.getFrameInfo();
      this.fixer.resetBoneInActiveLayer(
        cfg.getSelectedKey(),
        mirror,
        currentFrame,
        e.shiftKey,
      );
      this.syncAllControls();
      this.callbacks.onKeyframesStructureChanged();
      this.callbacks.onOffsetsChanged();
    });
    headerRight.appendChild(resetBoneBtn);

    header.appendChild(headerRight);
    card.appendChild(header);

    const pillsWrap = document.createElement('div');
    pillsWrap.className = cfg.gridCols === 2 ? 'bone-pills-grid2' : 'bone-pills-row';

    const pillBtns: Array<{ key: string; btn: HTMLButtonElement }> = [];
    for (const key of cfg.boneKeys) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bone-tab-pill';
      btn.addEventListener('click', () => {
        cfg.setSelectedKey(key);
        this.syncAllControls();
      });
      pillBtns.push({ key, btn });
      pillsWrap.appendChild(btn);
    }
    card.appendChild(pillsWrap);

    const axesOrder: Array<keyof BoneEulerOffset> = cfg.labels.rollFirst
      ? ['rollDeg', 'pitchDeg', 'yawDeg']
      : ['pitchDeg', 'yawDeg', 'rollDeg'];

    const labelForAxis = (axis: keyof BoneEulerOffset): string => {
      if (axis === 'pitchDeg') return cfg.labels.pitch;
      if (axis === 'yawDeg') return cfg.labels.yaw;
      return cfg.labels.roll;
    };

    const axisControls: Array<{
      axis: keyof BoneEulerOffset;
      range: HTMLInputElement;
      num: HTMLInputElement;
    }> = [];

    for (const axis of axesOrder) {
      const row = this.createSliderNumberRow({
        label: labelForAxis(axis),
        min: -60,
        max: 60,
        numMin: -180,
        numMax: 180,
        step: 0.5,
        unit: '°',
        isDegree: true,
        onChange: (val) => {
          const key = cfg.getSelectedKey();
          const currentFrame = this.prepareForLayerEdit(key);
          const cur = this.fixer.getActiveLayerBoneOffset(key, currentFrame);
          cur[axis] = roundToHalfDeg(val);
          const mirror = cfg.mirrorConfig?.isEnabled() ?? false;
          this.fixer.setActiveLayerBoneOffset(key, cur, mirror, currentFrame);
          this.syncAllControls();
          if (this.fixer.getLayerMode() === 'keyframe') {
            this.callbacks.onKeyframesStructureChanged();
          }
          this.callbacks.onOffsetsChanged();
        },
      });
      axisControls.push({ axis, range: row.range, num: row.num });
      card.appendChild(row.el);
    }

    this.groupSyncFns.push(() => {
      const { currentFrame } = this.callbacks.getFrameInfo();
      const activeKey = cfg.getSelectedKey();
      const quickLabels = i18n.t().fixer.quickBones;
      for (const p of pillBtns) {
        const isSel = p.key === activeKey;
        const marker = this.getBoneDirtyMarker(p.key);
        const shortLabel = quickLabels[p.key] ?? p.key;
        p.btn.className = `bone-tab-pill${isSel ? ' active' : ''}${marker ? ' dirty' : ''}`;
        p.btn.textContent = `${marker}${shortLabel}`;
      }

      const cur = this.fixer.getActiveLayerBoneOffset(activeKey, currentFrame);
      for (const ctrl of axisControls) {
        const v = roundToHalfDeg(cur[ctrl.axis]);
        ctrl.range.value = String(Math.max(-60, Math.min(60, v)));
        if (document.activeElement !== ctrl.num) {
          ctrl.num.value = formatDegreeValue(v);
        }
      }
    });

    return card;
  }

  private buildFingersGroup(): HTMLElement {
    const f = i18n.t().fixer;
    const card = document.createElement('section');
    card.className = 'fixer-card';

    const header = document.createElement('div');
    header.className = 'fixer-card-header';
    header.innerHTML = `<span class="fixer-card-title">${f.groups.fingers}</span>`;

    const headerRight = document.createElement('div');
    headerRight.className = 'fixer-card-actions';

    const mirrorBtn = document.createElement('button');
    mirrorBtn.type = 'button';
    mirrorBtn.className = `mini-mirror-btn${this.fingerMirrorEnabled ? ' active' : ''}`;
    mirrorBtn.innerHTML = iconText(ICONS.mirror, f.mirrorShortLabel);
    mirrorBtn.title = f.mirrorFingerTitle;
    mirrorBtn.addEventListener('click', () => {
      this.fingerMirrorEnabled = !this.fingerMirrorEnabled;
      mirrorBtn.classList.toggle('active', this.fingerMirrorEnabled);
    });
    headerRight.appendChild(mirrorBtn);

    const resetHandBtn = document.createElement('button');
    resetHandBtn.type = 'button';
    resetHandBtn.className = 'mini-reset-btn';
    resetHandBtn.innerHTML = ICONS.reset;
    resetHandBtn.title = f.axes.resetHandTitle;
    resetHandBtn.addEventListener('click', () => {
      const { currentFrame } = this.callbacks.getFrameInfo();
      this.fixer.resetHandFingers(
        this.selectedFingerSide,
        this.fingerMirrorEnabled,
        currentFrame,
      );
      this.syncAllControls();
      this.callbacks.onKeyframesStructureChanged();
      this.callbacks.onOffsetsChanged();
    });
    headerRight.appendChild(resetHandBtn);

    header.appendChild(headerRight);
    card.appendChild(header);

    const sideRow = document.createElement('div');
    sideRow.className = 'bone-pills-grid2';
    const rightSideBtn = document.createElement('button');
    rightSideBtn.type = 'button';
    rightSideBtn.className = 'bone-tab-pill active';
    const leftSideBtn = document.createElement('button');
    leftSideBtn.type = 'button';
    leftSideBtn.className = 'bone-tab-pill';

    const setSide = (side: 'right' | 'left'): void => {
      this.selectedFingerSide = side;
      this.activeFocusedBoneKey = `${side}hand${this.selectedSingleFingerSuffix}`;
      this.weightDoctor.setActiveBoneKey(this.activeFocusedBoneKey);
      const focusKeys = this.fingerMirrorEnabled
        ? [...getHandFingerBoneKeys('right'), ...getHandFingerBoneKeys('left')]
        : getHandFingerBoneKeys(side);
      this.fixer.setFocusedBoneKeys(focusKeys);
      this.syncAllControls();
      this.callbacks.onKeyframesStructureChanged();
    };
    rightSideBtn.addEventListener('click', () => setSide('right'));
    leftSideBtn.addEventListener('click', () => setSide('left'));
    sideRow.appendChild(rightSideBtn);
    sideRow.appendChild(leftSideBtn);
    card.appendChild(sideRow);

    const gripRow = this.createSliderNumberRow({
      label: f.axes.fingerGrip,
      min: -30,
      max: 100,
      numMin: -40,
      numMax: 120,
      step: 1,
      unit: '%',
      isDegree: false,
      onChange: (pct) => {
        const currentFrame = this.prepareForLayerEdit(
          `${this.selectedFingerSide}handmiddle1`,
        );
        this.fixer.applyHandGripCurl(
          this.selectedFingerSide,
          Math.round(pct),
          this.fingerMirrorEnabled,
          currentFrame,
        );
        this.syncAllControls();
        if (this.fixer.getLayerMode() === 'keyframe') {
          this.callbacks.onKeyframesStructureChanged();
        }
        this.callbacks.onOffsetsChanged();
      },
    });
    card.appendChild(gripRow.el);

    const fineDetails = document.createElement('details');
    fineDetails.className = 'finger-fine-details';
    this.fingerFineDetailsEl = fineDetails;
    const summary = document.createElement('summary');
    summary.textContent = f.axes.fingerFineSummary;
    fineDetails.appendChild(summary);

    const fineBody = document.createElement('div');
    fineBody.className = 'finger-fine-body';

    const fingerSelect = document.createElement('select');
    fingerSelect.className = 'any-bone-select';
    this.fingerSelectEl = fingerSelect;
    for (const suffix of SINGLE_FINGER_SUFFIXES) {
      const opt = document.createElement('option');
      opt.value = suffix;
      opt.textContent = f.singleFingerLabels[suffix] ?? suffix;
      if (suffix === this.selectedSingleFingerSuffix) {
        opt.selected = true;
      }
      fingerSelect.appendChild(opt);
    }
    fingerSelect.addEventListener('change', () => {
      this.selectedSingleFingerSuffix = fingerSelect.value;
      const singleKey = `${this.selectedFingerSide}hand${this.selectedSingleFingerSuffix}`;
      this.focusBoneFromPanel(singleKey, this.fingerMirrorEnabled);
      this.syncAllControls();
    });
    fineBody.appendChild(fingerSelect);

    const fingerAxes: Array<{
      axis: keyof BoneEulerOffset;
      label: string;
      min: number;
      max: number;
    }> = [
      { axis: 'pitchDeg', label: f.axes.fingerCurl, min: -45, max: 95 },
      { axis: 'rollDeg', label: f.axes.fingerSpread, min: -45, max: 45 },
      { axis: 'yawDeg', label: f.axes.fingerTwist, min: -45, max: 45 },
    ];

    const singleControls: Array<{
      axis: keyof BoneEulerOffset;
      min: number;
      max: number;
      range: HTMLInputElement;
      num: HTMLInputElement;
    }> = [];

    for (const fa of fingerAxes) {
      const row = this.createSliderNumberRow({
        label: fa.label,
        min: fa.min,
        max: fa.max,
        numMin: -120,
        numMax: 120,
        step: 0.5,
        unit: '°',
        isDegree: true,
        onChange: (val) => {
          const boneKey = `${this.selectedFingerSide}hand${this.selectedSingleFingerSuffix}`;
          const currentFrame = this.prepareForLayerEdit(boneKey);
          const cur = this.fixer.getActiveLayerBoneOffset(boneKey, currentFrame);
          cur[fa.axis] = roundToHalfDeg(val);
          this.fixer.setActiveLayerBoneOffset(
            boneKey,
            cur,
            this.fingerMirrorEnabled,
            currentFrame,
          );
          this.syncAllControls();
          if (this.fixer.getLayerMode() === 'keyframe') {
            this.callbacks.onKeyframesStructureChanged();
          }
          this.callbacks.onOffsetsChanged();
        },
      });
      singleControls.push({
        axis: fa.axis,
        min: fa.min,
        max: fa.max,
        range: row.range,
        num: row.num,
      });
      fineBody.appendChild(row.el);
    }

    fineDetails.appendChild(fineBody);
    card.appendChild(fineDetails);

    this.groupSyncFns.push(() => {
      const { currentFrame } = this.callbacks.getFrameInfo();
      const fx = i18n.t().fixer;

      const rightDirty = getHandFingerBoneKeys('right').some((k) => this.fixer.hasBoneOffset(k));
      const leftDirty = getHandFingerBoneKeys('left').some((k) => this.fixer.hasBoneOffset(k));

      rightSideBtn.className = `bone-tab-pill${this.selectedFingerSide === 'right' ? ' active' : ''}${rightDirty ? ' dirty' : ''}`;
      rightSideBtn.textContent = `${rightDirty ? '● ' : ''}${fx.axes.rightHandFingers}`;

      leftSideBtn.className = `bone-tab-pill${this.selectedFingerSide === 'left' ? ' active' : ''}${leftDirty ? ' dirty' : ''}`;
      leftSideBtn.textContent = `${leftDirty ? '● ' : ''}${fx.axes.leftHandFingers}`;

      const estGrip = this.fixer.estimateHandGripPercent(
        this.selectedFingerSide,
        currentFrame,
      );
      gripRow.range.value = String(Math.max(-30, Math.min(100, estGrip)));
      if (document.activeElement !== gripRow.num) {
        gripRow.num.value = String(estGrip);
      }

      for (let i = 0; i < SINGLE_FINGER_SUFFIXES.length; i++) {
        const suffix = SINGLE_FINGER_SUFFIXES[i];
        const opt = fingerSelect.options[i];
        if (opt) {
          const fk = `${this.selectedFingerSide}hand${suffix}`;
          const label = fx.singleFingerLabels[suffix] ?? suffix;
          opt.textContent = `${this.getBoneDirtyMarker(fk)}${label}`;
        }
      }

      const activeFingerKey = `${this.selectedFingerSide}hand${this.selectedSingleFingerSuffix}`;
      const curSingle = this.fixer.getActiveLayerBoneOffset(activeFingerKey, currentFrame);
      for (const sc of singleControls) {
        const v = roundToHalfDeg(curSingle[sc.axis]);
        sc.range.value = String(Math.max(sc.min, Math.min(sc.max, v)));
        if (document.activeElement !== sc.num) {
          sc.num.value = formatDegreeValue(v);
        }
      }
    });

    return card;
  }

  private buildProportionIkGroup(): HTMLElement {
    const p = i18n.t().fixer.proportion;
    const card = document.createElement('section');
    card.className = 'fixer-card proportion-ik-card';

    const header = document.createElement('div');
    header.className = 'fixer-card-header';
    header.innerHTML = `<span class="fixer-card-title">${ICONS.proportion}<span>${escapeText(p.cardTitle)}</span></span>`;

    const capsulesBtn = document.createElement('button');
    capsulesBtn.type = 'button';
    capsulesBtn.className = 'mini-mirror-btn';
    capsulesBtn.title = p.capsulesTitle;
    capsulesBtn.addEventListener('click', () => {
      this.callbacks.onToggleDebugCapsules();
      this.syncAllControls();
    });
    header.appendChild(capsulesBtn);
    card.appendChild(header);

    // 1. One-Click Quick Presets (2x2 Grid)
    const presetDefs: ReadonlyArray<{
      id: Exclude<ProportionPresetId, 'custom'>;
      label: () => string;
      title: () => string;
    }> = [
      {
        id: 'off',
        label: () => i18n.t().fixer.proportion.presetOff,
        title: () => i18n.t().fixer.proportion.presetOffTitle,
      },
      {
        id: 'standard',
        label: () => i18n.t().fixer.proportion.presetStandard,
        title: () => i18n.t().fixer.proportion.presetStandardTitle,
      },
      {
        id: 'bulky',
        label: () => i18n.t().fixer.proportion.presetBulky,
        title: () => i18n.t().fixer.proportion.presetBulkyTitle,
      },
      {
        id: 'chibi',
        label: () => i18n.t().fixer.proportion.presetChibi,
        title: () => i18n.t().fixer.proportion.presetChibiTitle,
      },
    ];

    const presetGrid = document.createElement('div');
    presetGrid.className = 'bone-pills-grid2';
    const presetBtns: Array<{
      id: Exclude<ProportionPresetId, 'custom'>;
      btn: HTMLButtonElement;
      label: () => string;
      title: () => string;
    }> = [];

    for (const def of presetDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bone-tab-pill';
      btn.textContent = def.label();
      btn.title = def.title();
      btn.addEventListener('click', () => {
        const entry = PROPORTION_PRESET_TABLE[def.id];
        if (this.fixer.isBypassOriginalMode() && entry.recommendedArmClearanceDeg > 0) {
          this.fixer.setBypassOriginalMode(false);
        }
        this.fixer.setArmClearanceDeg(entry.recommendedArmClearanceDeg);
        this.callbacks.onProportionIkChanged({ ...entry.settings }, true);
        this.callbacks.onOffsetsChanged();
        this.syncAllControls();
      });
      presetBtns.push({ ...def, btn });
      presetGrid.appendChild(btn);
    }
    card.appendChild(presetGrid);

    const resolveCustomOrOffPreset = (s: ProportionIkSettings): ProportionPresetId => {
      if (!s.torsoHeadCollisionIk && !s.footGroundIk && s.jointStrainLimitPct <= 0.1) {
        return 'off';
      }
      return 'custom';
    };

    // 2. IK Toggles Row (Torso/Head Collision IK & Foot Ground IK)
    const togglesRow = document.createElement('div');
    togglesRow.className = 'proportion-ik-toggles';

    const torsoIkBtn = document.createElement('button');
    torsoIkBtn.type = 'button';
    torsoIkBtn.className = 'prop-ik-toggle';
    torsoIkBtn.innerHTML = iconText(ICONS.shield, p.torsoHeadIkBtn);
    torsoIkBtn.title = p.torsoHeadIkTitle;
    torsoIkBtn.addEventListener('click', () => {
      const cur = this.callbacks.getProportionIkSettings();
      const next: ProportionIkSettings = {
        ...cur,
        torsoHeadCollisionIk: !cur.torsoHeadCollisionIk,
      };
      next.preset = resolveCustomOrOffPreset(next);
      this.callbacks.onProportionIkChanged(next, true);
      this.syncAllControls();
    });

    const footIkBtn = document.createElement('button');
    footIkBtn.type = 'button';
    footIkBtn.className = 'prop-ik-toggle';
    footIkBtn.innerHTML = iconText(ICONS.footGround, p.footGroundIkBtn);
    footIkBtn.title = p.footGroundIkTitle;
    footIkBtn.addEventListener('click', () => {
      const cur = this.callbacks.getProportionIkSettings();
      const next: ProportionIkSettings = {
        ...cur,
        footGroundIk: !cur.footGroundIk,
      };
      next.preset = resolveCustomOrOffPreset(next);
      this.callbacks.onProportionIkChanged(next, true);
      this.syncAllControls();
    });

    togglesRow.appendChild(torsoIkBtn);
    togglesRow.appendChild(footIkBtn);
    card.appendChild(togglesRow);

    // 3. Capsule Margin Slider (0..10 cm, default 2 cm)
    const marginRow = this.createSliderNumberRow({
      label: p.marginLabel,
      min: 0,
      max: 10,
      numMin: 0,
      numMax: 15,
      step: 0.5,
      unit: 'cm',
      isDegree: false,
      onChange: (val, immediate = false) => {
        const cur = this.callbacks.getProportionIkSettings();
        const clamped = Math.max(0, Math.min(10, Math.round(val * 2) / 2));
        const next: ProportionIkSettings = {
          ...cur,
          capsuleMarginCm: clamped,
        };
        next.preset = resolveCustomOrOffPreset(next);
        this.callbacks.onProportionIkChanged(next, immediate);
        this.syncAllControls();
      },
    });
    card.appendChild(marginRow.el);

    // 4. Joint Strain Limiter Slider (0..100%)
    const strainRow = this.createSliderNumberRow({
      label: p.strainLabel,
      min: 0,
      max: 100,
      numMin: 0,
      numMax: 100,
      step: 5,
      unit: '%',
      isDegree: false,
      onChange: (val, immediate = false) => {
        const cur = this.callbacks.getProportionIkSettings();
        const clamped = Math.max(0, Math.min(100, Math.round(val)));
        const next: ProportionIkSettings = {
          ...cur,
          jointStrainLimitPct: clamped,
        };
        next.preset = resolveCustomOrOffPreset(next);
        this.callbacks.onProportionIkChanged(next, immediate);
        this.syncAllControls();
      },
    });
    card.appendChild(strainRow.el);

    this.groupSyncFns.push(() => {
      const pt = i18n.t().fixer.proportion;
      const cur = this.callbacks.getProportionIkSettings();
      const capsVis = this.callbacks.isDebugCapsulesVisible();

      capsulesBtn.classList.toggle('active', capsVis);
      capsulesBtn.innerHTML = iconText(
        ICONS.capsule,
        capsVis ? pt.hideCapsulesBtn : pt.showCapsulesBtn,
      );
      capsulesBtn.title = pt.capsulesTitle;

      for (const pb of presetBtns) {
        pb.btn.textContent = pb.label();
        pb.btn.title = pb.title();
        pb.btn.classList.toggle('active', cur.preset === pb.id);
      }

      torsoIkBtn.innerHTML = iconText(ICONS.shield, pt.torsoHeadIkBtn);
      torsoIkBtn.title = pt.torsoHeadIkTitle;
      torsoIkBtn.classList.toggle('active', cur.torsoHeadCollisionIk);

      footIkBtn.innerHTML = iconText(ICONS.footGround, pt.footGroundIkBtn);
      footIkBtn.title = pt.footGroundIkTitle;
      footIkBtn.classList.toggle('active', cur.footGroundIk);

      marginRow.range.value = String(cur.capsuleMarginCm);
      if (document.activeElement !== marginRow.num) {
        marginRow.num.value = Number.isInteger(cur.capsuleMarginCm)
          ? String(cur.capsuleMarginCm)
          : cur.capsuleMarginCm.toFixed(1);
      }

      strainRow.range.value = String(Math.round(cur.jointStrainLimitPct));
      if (document.activeElement !== strainRow.num) {
        strainRow.num.value = String(Math.round(cur.jointStrainLimitPct));
      }
    });

    return card;
  }

  private buildSkinWeightsGroup(): HTMLElement {
    const f = i18n.t().fixer;
    const w = f.weights;
    const card = document.createElement('section');
    card.className = 'fixer-card skin-weights-card';

    const header = document.createElement('div');
    header.className = 'fixer-card-header';
    header.innerHTML = `<span class="fixer-card-title">${ICONS.xray}<span>${escapeText(w.cardTitle)}</span></span>`;

    const diagnoseBtn = document.createElement('button');
    diagnoseBtn.type = 'button';
    diagnoseBtn.className = 'mini-kf-btn';
    diagnoseBtn.innerHTML = iconText(ICONS.search, w.diagnoseBtn);
    diagnoseBtn.title = w.diagnoseTitle;
    diagnoseBtn.addEventListener('click', () => {
      this.runWeightDiagnostics();
    });
    header.appendChild(diagnoseBtn);
    card.appendChild(header);

    // 1. Live Weight X-Ray Toggle + 5-Stop Legend Bar
    const xrayBtn = document.createElement('button');
    xrayBtn.type = 'button';
    xrayBtn.className = 'weight-xray-toggle-btn';
    xrayBtn.title = w.xrayToggleTitle;
    xrayBtn.addEventListener('click', () => {
      const enabled = this.weightDoctor.toggleXRay();
      this.callbacks.onWeightXRayToggled(enabled);
      this.syncAllControls();
    });
    card.appendChild(xrayBtn);

    const legendBox = document.createElement('div');
    legendBox.className = 'weight-heatmap-legend';
    const boneTagEl = document.createElement('div');
    boneTagEl.className = 'weight-heatmap-bone';
    const rampBar = document.createElement('div');
    rampBar.className = 'weight-heatmap-bar';
    const rampLabels = document.createElement('div');
    rampLabels.className = 'weight-heatmap-stops';
    rampLabels.innerHTML = `<span>0.0</span><span>0.25</span><span>0.50</span><span>0.75</span><span>1.0</span>`;
    legendBox.appendChild(boneTagEl);
    legendBox.appendChild(rampBar);
    legendBox.appendChild(rampLabels);
    card.appendChild(legendBox);

    // 2. Automatic Diagnostics Summary Box
    const diagBox = document.createElement('div');
    diagBox.className = 'weight-diag-box';
    card.appendChild(diagBox);

    // 2b. 3D Seam Weight Sync (`<= 1e-4`) & 3D Hole Fill (`<= 64` edges) Permanent `.glb` Repair Box
    const seamHoleBox = document.createElement('div');
    seamHoleBox.className = 'weight-seam-hole-subbox';

    const seamHoleLabel = document.createElement('div');
    seamHoleLabel.className = 'weight-scope-label';
    seamHoleLabel.textContent = w.seamHoleSectionLabel;
    seamHoleBox.appendChild(seamHoleLabel);

    const seamHoleComboBtn = document.createElement('button');
    seamHoleComboBtn.id = 'weight-seam-hole-btn';
    seamHoleComboBtn.type = 'button';
    seamHoleComboBtn.className = 'weight-action-btn seam-hole-combo';
    seamHoleComboBtn.innerHTML = iconText(ICONS.seamStitch, w.lockSeamsAndFillBtn);
    seamHoleComboBtn.title = w.lockSeamsAndFillTitle;
    seamHoleComboBtn.addEventListener('click', () => {
      const res = this.weightDoctor.lockSeamsAndFillHoles();
      this.callbacks.onOffsetsChanged();
      this.runWeightDiagnostics();
      const t = i18n.t().toasts;
      if (res.lockedSeamVertices > 0 || res.filledHoles > 0) {
        this.callbacks.onWeightDoctorActionFeedback(
          t.seamsAndHolesRepaired(
            res.lockedSeamVertices,
            res.filledHoles,
            res.addedTriangles,
          ),
        );
      } else {
        this.callbacks.onWeightDoctorActionFeedback(t.seamsAndHolesAlreadyClean);
      }
    });
    seamHoleBox.appendChild(seamHoleComboBtn);

    const seamHoleSplitRow = document.createElement('div');
    seamHoleSplitRow.className = 'weight-seam-hole-split';

    const seamSyncBtn = document.createElement('button');
    seamSyncBtn.id = 'weight-seam-sync-btn';
    seamSyncBtn.type = 'button';
    seamSyncBtn.className = 'small-btn seam-only-btn';
    seamSyncBtn.innerHTML = iconText(ICONS.seamLink, w.syncSeamsOnlyBtn);
    seamSyncBtn.title = w.syncSeamsOnlyTitle;
    seamSyncBtn.addEventListener('click', () => {
      const res = this.weightDoctor.syncSeamWeights();
      this.callbacks.onOffsetsChanged();
      this.runWeightDiagnostics();
      const t = i18n.t().toasts;
      this.callbacks.onWeightDoctorActionFeedback(
        res.lockedSeamVertices > 0
          ? t.seamsLocked(res.lockedSeamVertices, res.lockedSeamClusters)
          : t.seamsAlreadyLocked(res.totalSeamVertices),
      );
    });

    const holeFillBtn = document.createElement('button');
    holeFillBtn.id = 'weight-hole-fill-btn';
    holeFillBtn.type = 'button';
    holeFillBtn.className = 'small-btn hole-only-btn';
    holeFillBtn.innerHTML = iconText(ICONS.holePatch, w.fillHolesOnlyBtn);
    holeFillBtn.title = w.fillHolesOnlyTitle;
    holeFillBtn.addEventListener('click', () => {
      const res = this.weightDoctor.fillOpenHoles();
      this.callbacks.onOffsetsChanged();
      this.runWeightDiagnostics();
      const t = i18n.t().toasts;
      this.callbacks.onWeightDoctorActionFeedback(
        res.filledHoles > 0
          ? t.holesFilled(res.filledHoles, res.addedTriangles)
          : t.noFillableHoles,
      );
    });

    seamHoleSplitRow.appendChild(seamSyncBtn);
    seamHoleSplitRow.appendChild(holeFillBtn);
    seamHoleBox.appendChild(seamHoleSplitRow);

    const seamPolishBtn = document.createElement('button');
    seamPolishBtn.id = 'weight-seam-polish-btn';
    seamPolishBtn.type = 'button';
    seamPolishBtn.className = 'weight-action-btn polish-seams';
    seamPolishBtn.innerHTML = iconText(ICONS.surfacePolish, w.polishSeamsBtn);
    seamPolishBtn.title = w.polishSeamsTitle;
    seamPolishBtn.addEventListener('click', () => {
      const res = this.weightDoctor.polishSeamsAndSurface();
      this.callbacks.onOffsetsChanged();
      this.runWeightDiagnostics();
      const t = i18n.t().toasts;
      this.callbacks.onWeightDoctorActionFeedback(
        res.weldedNormalVertices > 0 || res.relaxedVertices > 0
          ? t.seamsPolished(
              res.weldedNormalVertices,
              res.relaxedVertices,
              res.preservedSharpEdges,
            )
          : t.seamsAlreadyPolished,
      );
    });
    seamHoleBox.appendChild(seamPolishBtn);

    const doubleSideBtn = document.createElement('button');
    doubleSideBtn.id = 'weight-doubleside-btn';
    doubleSideBtn.type = 'button';
    doubleSideBtn.className = 'weight-doubleside-toggle-btn';
    doubleSideBtn.title = w.doubleSideTitle;
    doubleSideBtn.addEventListener('click', () => {
      const enabled = this.weightDoctor.toggleDoubleSide();
      this.syncAllControls();
      const t = i18n.t().toasts;
      this.callbacks.onWeightDoctorActionFeedback(
        enabled ? t.doubleSideEnabledToast : t.doubleSideRestoredToast,
      );
    });
    seamHoleBox.appendChild(doubleSideBtn);

    card.appendChild(seamHoleBox);

    // 3. One-Click Cross-Bleed Cleaner Button
    const cleanBtn = document.createElement('button');
    cleanBtn.type = 'button';
    cleanBtn.className = 'weight-action-btn clean-bleed';
    cleanBtn.innerHTML = iconText(ICONS.cleanSweep, w.cleanBleedBtn);
    cleanBtn.title = w.cleanBleedTitle;
    cleanBtn.addEventListener('click', () => {
      const res = this.weightDoctor.cleanCrossBleed();
      this.callbacks.onOffsetsChanged();
      this.runWeightDiagnostics();
      const t = i18n.t().toasts;
      this.callbacks.onWeightDoctorActionFeedback(
        res.cleanedVertices > 0
          ? t.crossBleedCleaned(res.cleanedVertices)
          : t.crossBleedAlreadyClean,
      );
    });
    card.appendChild(cleanBtn);

    // 4. UV-Seam-Safe Position-Welded Laplacian Smoother
    const smoothBox = document.createElement('div');
    smoothBox.className = 'weight-smooth-subbox';

    const scopeLabel = document.createElement('div');
    scopeLabel.className = 'weight-scope-label';
    scopeLabel.textContent = w.smoothScopeLabel;
    smoothBox.appendChild(scopeLabel);

    const scopeRow = document.createElement('div');
    scopeRow.className = 'weight-scope-pills';
    const scopeDefs: ReadonlyArray<{ id: WeightSmoothScope; label: () => string }> = [
      { id: 'shoulder_armpit', label: () => i18n.t().fixer.weights.scopeShoulderArmpit },
      { id: 'selected_bone', label: () => i18n.t().fixer.weights.scopeSelectedBone },
      { id: 'whole_model', label: () => i18n.t().fixer.weights.scopeWholeModel },
    ];
    const scopeBtns: Array<{ id: WeightSmoothScope; btn: HTMLButtonElement; label: () => string }> = [];
    for (const sd of scopeDefs) {
      const sb = document.createElement('button');
      sb.type = 'button';
      sb.className = `bone-tab-pill${this.smoothScope === sd.id ? ' active' : ''}`;
      sb.textContent = sd.label();
      sb.addEventListener('click', () => {
        this.smoothScope = sd.id;
        this.syncAllControls();
      });
      scopeBtns.push({ id: sd.id, btn: sb, label: sd.label });
      scopeRow.appendChild(sb);
    }
    smoothBox.appendChild(scopeRow);

    const iterRow = this.createSliderNumberRow({
      label: w.smoothIterLabel,
      min: 1,
      max: 8,
      numMin: 1,
      numMax: 8,
      step: 1,
      unit: 'x',
      isDegree: false,
      onChange: (val) => {
        this.smoothIterations = Math.max(1, Math.min(8, Math.round(val)));
        this.syncAllControls();
      },
    });
    smoothBox.appendChild(iterRow.el);

    const strengthRow = this.createSliderNumberRow({
      label: w.smoothStrengthLabel,
      min: 0.1,
      max: 1.0,
      numMin: 0.1,
      numMax: 1.0,
      step: 0.05,
      unit: '',
      isDegree: false,
      onChange: (val) => {
        this.smoothStrength = Math.max(0.1, Math.min(1.0, Math.round(val * 100) / 100));
        this.syncAllControls();
      },
    });
    smoothBox.appendChild(strengthRow.el);

    const smoothBtn = document.createElement('button');
    smoothBtn.type = 'button';
    smoothBtn.className = 'weight-action-btn smooth-weights';
    smoothBtn.innerHTML = iconText(ICONS.smoothWave, w.smoothBtn);
    smoothBtn.title = w.smoothTitle;
    smoothBtn.addEventListener('click', () => {
      const res = this.weightDoctor.smoothWeights({
        scope: this.smoothScope,
        iterations: this.smoothIterations,
        strength: this.smoothStrength,
      });
      this.callbacks.onOffsetsChanged();
      this.runWeightDiagnostics();
      this.callbacks.onWeightDoctorActionFeedback(
        i18n.t().toasts.weightsSmoothed(res.smoothedWeldedNodes, res.updatedSplitVertices),
      );
    });
    smoothBox.appendChild(smoothBtn);
    card.appendChild(smoothBox);

    // 5. Undo & Restore Original Weights Row
    const historyRow = document.createElement('div');
    historyRow.className = 'weight-history-row';

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'small-btn';
    undoBtn.title = w.undoTitle;
    undoBtn.addEventListener('click', () => {
      if (this.weightDoctor.undoLastOperation()) {
        this.callbacks.onOffsetsChanged();
        this.runWeightDiagnostics();
        this.callbacks.onWeightDoctorActionFeedback(i18n.t().toasts.weightsUndone);
      }
    });

    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'small-btn danger-hover';
    restoreBtn.innerHTML = iconText(ICONS.reset, w.restoreOrigBtn);
    restoreBtn.title = w.restoreOrigTitle;
    restoreBtn.addEventListener('click', () => {
      if (this.weightDoctor.restoreOriginalWeights()) {
        this.callbacks.onOffsetsChanged();
        this.runWeightDiagnostics();
        this.callbacks.onWeightDoctorActionFeedback(i18n.t().toasts.weightsRestoredOrig);
      }
    });

    historyRow.appendChild(undoBtn);
    historyRow.appendChild(restoreBtn);
    card.appendChild(historyRow);

    this.groupSyncFns.push(() => {
      const wt = i18n.t().fixer.weights;
      const hasMesh = this.weightDoctor.hasSkinnedMeshes();
      const xrayOn = this.weightDoctor.isXRayEnabled();

      xrayBtn.classList.toggle('active', xrayOn);
      xrayBtn.innerHTML = iconText(
        ICONS.xray,
        xrayOn ? wt.xrayOnBtn : wt.xrayOffBtn,
      );
      xrayBtn.disabled = !hasMesh;
      diagnoseBtn.disabled = !hasMesh;
      seamHoleLabel.textContent = wt.seamHoleSectionLabel;
      seamHoleComboBtn.innerHTML = iconText(ICONS.seamStitch, wt.lockSeamsAndFillBtn);
      seamHoleComboBtn.title = wt.lockSeamsAndFillTitle;
      seamHoleComboBtn.disabled = !hasMesh;
      seamSyncBtn.innerHTML = iconText(ICONS.seamLink, wt.syncSeamsOnlyBtn);
      seamSyncBtn.title = wt.syncSeamsOnlyTitle;
      seamSyncBtn.disabled = !hasMesh;
      holeFillBtn.innerHTML = iconText(ICONS.holePatch, wt.fillHolesOnlyBtn);
      holeFillBtn.title = wt.fillHolesOnlyTitle;
      holeFillBtn.disabled = !hasMesh;
      seamPolishBtn.innerHTML = iconText(ICONS.surfacePolish, wt.polishSeamsBtn);
      seamPolishBtn.title = wt.polishSeamsTitle;
      seamPolishBtn.disabled = !hasMesh;
      const doubleSideOn = this.weightDoctor.isDoubleSideEnabled();
      doubleSideBtn.classList.toggle('active', doubleSideOn);
      doubleSideBtn.innerHTML = iconText(
        ICONS.doubleSide,
        doubleSideOn ? wt.doubleSideOnBtn : wt.doubleSideOffBtn,
      );
      doubleSideBtn.title = wt.doubleSideTitle;
      doubleSideBtn.disabled = !hasMesh;
      cleanBtn.innerHTML = iconText(ICONS.cleanSweep, wt.cleanBleedBtn);
      cleanBtn.disabled = !hasMesh;
      smoothBtn.innerHTML = iconText(ICONS.smoothWave, wt.smoothBtn);
      smoothBtn.disabled = !hasMesh;

      const binding = this.fixer.getRigBinding();
      const bound = binding?.bonesByKey.get(this.activeFocusedBoneKey);
      const boneDisplay = bound ? bound.rawName : this.activeFocusedBoneKey;
      boneTagEl.textContent = wt.heatmapBoneLabel(boneDisplay);
      legendBox.classList.toggle('active', xrayOn && hasMesh);

      for (const sc of scopeBtns) {
        sc.btn.classList.toggle('active', this.smoothScope === sc.id);
        sc.btn.textContent = sc.label();
      }

      iterRow.range.value = String(this.smoothIterations);
      if (document.activeElement !== iterRow.num) {
        iterRow.num.value = String(this.smoothIterations);
      }
      strengthRow.range.value = String(this.smoothStrength);
      if (document.activeElement !== strengthRow.num) {
        strengthRow.num.value = this.smoothStrength.toFixed(2);
      }

      const undoCount = this.weightDoctor.getUndoCount();
      undoBtn.innerHTML = iconText(ICONS.undo, wt.undoBtn(undoCount));
      undoBtn.disabled = !hasMesh || undoCount === 0;
      restoreBtn.innerHTML = iconText(ICONS.reset, wt.restoreOrigBtn);
      restoreBtn.disabled = !hasMesh || !this.weightDoctor.hasWeightModifications();

      const diag = this.weightDoctor.getLastDiagnostics();
      if (!hasMesh || !diag || !diag.hasSkinnedMesh) {
        diagBox.innerHTML = `<div class="weight-diag-empty">${wt.noSkinnedMeshNote}</div>`;
        return;
      }

      const bleedClean = diag.totalCrossBleedVertices === 0;
      const stretchClean = diag.stretchedTriangles === 0;
      const seamHoleClean =
        diag.unweldedSeamVertices === 0 && diag.openHoleLoops === 0;
      const bleedVal = bleedClean
        ? wt.diagCrossBleedClean
        : wt.diagCrossBleedDetail(
            diag.totalCrossBleedVertices,
            diag.torsoArmBleedVertices,
            diag.oppositeSideBleedVertices,
          );
      const stretchVal = stretchClean
        ? wt.diagStretchClean
        : wt.diagStretchDetail(diag.stretchedTriangles, diag.topStretchBonePair);
      const seamHoleVal = seamHoleClean
        ? wt.diagSeamHoleClean
        : wt.diagSeamHoleDetail(diag.unweldedSeamVertices, diag.openHoleLoops);

      const bridgeHtml =
        diag.topologyBridgeTriangles > 0
          ? `<div class="weight-topology-warning">${wt.diagTopologyBridgeWarning(diag.topologyBridgeTriangles)}</div>`
          : `<div class="weight-topology-ok">${wt.diagTopologyClean}</div>`;

      diagBox.innerHTML = `
        <div class="weight-diag-row">
          <span>${wt.diagCrossBleedLabel}</span>
          <strong class="${bleedClean ? 'ok' : 'warn'}">${bleedVal}</strong>
        </div>
        <div class="weight-diag-row">
          <span>${wt.diagStretchLabel}</span>
          <strong class="${stretchClean ? 'ok' : 'warn'}">${stretchVal}</strong>
        </div>
        <div class="weight-diag-row">
          <span>${wt.diagSeamHoleLabel}</span>
          <strong class="${seamHoleClean ? 'ok' : 'warn'}">${seamHoleVal}</strong>
        </div>
        ${bridgeHtml}
      `;
    });

    return card;
  }

  private buildArmClearanceGroup(): HTMLElement {
    const f = i18n.t().fixer;
    const card = document.createElement('section');
    card.className = 'fixer-card';
    card.title = f.axes.armClearanceTooltip;

    const header = document.createElement('div');
    header.className = 'fixer-card-header';
    header.innerHTML = `<span class="fixer-card-title">${ICONS.armExpand}<span>${escapeText(f.groups.armClearance)}</span></span>`;

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mini-reset-btn';
    resetBtn.innerHTML = ICONS.reset;
    resetBtn.title = f.axes.armClearanceResetTitle;
    resetBtn.addEventListener('click', () => {
      this.fixer.resetArmClearance();
      this.syncAllControls();
      this.callbacks.onOffsetsChanged();
    });
    header.appendChild(resetBtn);
    card.appendChild(header);

    const row = this.createSliderNumberRow({
      label: f.axes.armClearanceAxis,
      min: 0,
      max: 25,
      numMin: 0,
      numMax: 25,
      step: 0.5,
      unit: '°',
      isDegree: true,
      onChange: (val) => {
        if (this.fixer.isBypassOriginalMode()) {
          this.fixer.setBypassOriginalMode(false);
        }
        this.fixer.setArmClearanceDeg(Math.max(0, Math.min(25, roundToHalfDeg(val))));
        this.syncAllControls();
        this.callbacks.onOffsetsChanged();
      },
    });
    card.appendChild(row.el);

    this.groupSyncFns.push(() => {
      const deg = roundToHalfDeg(this.fixer.getArmClearanceDeg());
      row.range.value = String(Math.max(0, Math.min(25, deg)));
      if (document.activeElement !== row.num) {
        row.num.value = formatDegreeValue(deg);
      }
    });

    return card;
  }

  private buildHipsRootGroup(): HTMLElement {
    const f = i18n.t().fixer;
    const card = document.createElement('section');
    card.className = 'fixer-card';

    const header = document.createElement('div');
    header.className = 'fixer-card-header';
    header.innerHTML = `<span class="fixer-card-title">${f.groups.hips}</span>`;

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mini-reset-btn';
    resetBtn.innerHTML = ICONS.reset;
    resetBtn.title = f.axes.resetHipsTitle;
    resetBtn.addEventListener('click', () => {
      this.fixer.resetHipsRoot();
      this.syncAllControls();
      this.callbacks.onOffsetsChanged();
    });
    header.appendChild(resetBtn);
    card.appendChild(header);

    const yRow = this.createSliderNumberRow({
      label: f.axes.hipsY,
      min: -0.5,
      max: 0.5,
      numMin: -0.5,
      numMax: 0.5,
      step: 0.01,
      unit: 'm',
      isDegree: false,
      onChange: (val) => {
        this.activeFocusedBoneKey = 'hips';
        this.weightDoctor.setActiveBoneKey('hips');
        if (this.fixer.isBypassOriginalMode()) {
          this.fixer.setBypassOriginalMode(false);
        }
        this.fixer.setHipsRootOffset({ offsetYMeters: val });
        this.syncAllControls();
        this.callbacks.onOffsetsChanged();
      },
    });

    const yawRow = this.createSliderNumberRow({
      label: f.axes.hipsYaw,
      min: -180,
      max: 180,
      numMin: -180,
      numMax: 180,
      step: 0.5,
      unit: '°',
      isDegree: true,
      onChange: (val) => {
        this.activeFocusedBoneKey = 'hips';
        this.weightDoctor.setActiveBoneKey('hips');
        if (this.fixer.isBypassOriginalMode()) {
          this.fixer.setBypassOriginalMode(false);
        }
        this.fixer.setHipsRootOffset({ yawDeg: roundToHalfDeg(val) });
        this.syncAllControls();
        this.callbacks.onOffsetsChanged();
      },
    });

    card.appendChild(yRow.el);
    card.appendChild(yawRow.el);

    this.groupSyncFns.push(() => {
      const h = this.fixer.getHipsRootOffset();
      yRow.range.value = String(h.offsetYMeters);
      if (document.activeElement !== yRow.num) {
        yRow.num.value = String(+h.offsetYMeters.toFixed(2));
      }
      yawRow.range.value = String(h.yawDeg);
      if (document.activeElement !== yawRow.num) {
        yawRow.num.value = formatDegreeValue(h.yawDeg);
      }
    });

    return card;
  }

  private buildAllBonesDropdownGroup(): HTMLElement {
    const f = i18n.t().fixer;
    const card = document.createElement('section');
    card.className = 'fixer-card';

    const header = document.createElement('div');
    header.className = 'fixer-card-header';
    header.innerHTML = `<span class="fixer-card-title">${f.groups.allBones}</span>`;

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mini-reset-btn';
    resetBtn.innerHTML = ICONS.reset;
    resetBtn.title = f.axes.resetDropdownTitle;
    resetBtn.addEventListener('click', (e) => {
      const { currentFrame } = this.callbacks.getFrameInfo();
      this.fixer.resetBoneInActiveLayer(
        this.selectedAnyBone,
        false,
        currentFrame,
        e.shiftKey,
      );
      this.syncAllControls();
      this.callbacks.onKeyframesStructureChanged();
      this.callbacks.onOffsetsChanged();
    });
    header.appendChild(resetBtn);
    card.appendChild(header);

    const select = document.createElement('select');
    select.className = 'any-bone-select';
    select.addEventListener('change', () => {
      this.selectedAnyBone = select.value;
      this.focusBoneFromPanel(this.selectedAnyBone, false);
      this.syncAllControls();
    });
    this.anyBoneSelectEl = select;
    card.appendChild(select);

    const axes: Array<{ axis: keyof BoneEulerOffset; label: string }> = [
      { axis: 'pitchDeg', label: f.axes.anyPitch },
      { axis: 'yawDeg', label: f.axes.anyYaw },
      { axis: 'rollDeg', label: f.axes.anyRoll },
    ];

    const controls: Array<{
      axis: keyof BoneEulerOffset;
      range: HTMLInputElement;
      num: HTMLInputElement;
    }> = [];

    for (const a of axes) {
      const row = this.createSliderNumberRow({
        label: a.label,
        min: -60,
        max: 60,
        numMin: -180,
        numMax: 180,
        step: 0.5,
        unit: '°',
        isDegree: true,
        onChange: (val) => {
          const currentFrame = this.prepareForLayerEdit(this.selectedAnyBone);
          const cur = this.fixer.getActiveLayerBoneOffset(
            this.selectedAnyBone,
            currentFrame,
          );
          cur[a.axis] = roundToHalfDeg(val);
          this.fixer.setActiveLayerBoneOffset(
            this.selectedAnyBone,
            cur,
            false,
            currentFrame,
          );
          this.syncAllControls();
          if (this.fixer.getLayerMode() === 'keyframe') {
            this.callbacks.onKeyframesStructureChanged();
          }
          this.callbacks.onOffsetsChanged();
        },
      });
      controls.push({ axis: a.axis, range: row.range, num: row.num });
      card.appendChild(row.el);
    }

    this.groupSyncFns.push(() => {
      const { currentFrame } = this.callbacks.getFrameInfo();
      const binding = this.fixer.getRigBinding();
      if (binding && this.anyBoneSelectEl.options.length === binding.bonesList.length) {
        for (let i = 0; i < binding.bonesList.length; i++) {
          const b = binding.bonesList[i];
          const opt = this.anyBoneSelectEl.options[i];
          if (opt) {
            opt.textContent = `${this.getBoneDirtyMarker(b.key)}${b.label}`;
          }
        }
      }

      const cur = this.fixer.getActiveLayerBoneOffset(
        this.selectedAnyBone,
        currentFrame,
      );
      for (const c of controls) {
        const v = roundToHalfDeg(cur[c.axis]);
        c.range.value = String(Math.max(-60, Math.min(60, v)));
        if (document.activeElement !== c.num) {
          c.num.value = formatDegreeValue(v);
        }
      }
    });

    return card;
  }

  private createSliderNumberRow(opts: {
    label: string;
    min: number;
    max: number;
    numMin: number;
    numMax: number;
    step: number;
    unit: string;
    isDegree: boolean;
    onChange: (val: number, immediate?: boolean) => void;
  }): { el: HTMLElement; range: HTMLInputElement; num: HTMLInputElement } {
    const wrap = document.createElement('div');
    wrap.className = 'axis-control-row';

    const topLine = document.createElement('div');
    topLine.className = 'axis-label-line';

    const lbl = document.createElement('span');
    lbl.className = 'axis-name';
    lbl.textContent = opts.label;

    const numWrap = document.createElement('div');
    numWrap.className = 'axis-num-wrap';

    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'axis-num-input';
    num.min = String(opts.numMin);
    num.max = String(opts.numMax);
    num.step = String(opts.step);
    num.value = '0';

    const unitSpan = document.createElement('span');
    unitSpan.className = 'axis-unit';
    unitSpan.textContent = opts.unit;

    numWrap.appendChild(num);
    numWrap.appendChild(unitSpan);
    topLine.appendChild(lbl);
    topLine.appendChild(numWrap);

    const range = document.createElement('input');
    range.type = 'range';
    range.className = 'axis-range';
    range.min = String(opts.min);
    range.max = String(opts.max);
    range.step = String(opts.step);
    range.value = '0';

    range.addEventListener('dblclick', () => {
      range.value = '0';
      num.value = '0';
      opts.onChange(0, true);
    });

    range.addEventListener('input', () => {
      const raw = parseFloat(range.value);
      if (Number.isFinite(raw)) {
        const v = opts.isDegree ? roundToHalfDeg(raw) : raw;
        num.value = opts.isDegree ? formatDegreeValue(v) : String(v);
        opts.onChange(v, false);
      }
    });

    num.addEventListener('change', () => {
      const raw = parseFloat(num.value);
      if (Number.isFinite(raw)) {
        const clamped = Math.max(opts.numMin, Math.min(opts.numMax, raw));
        const v = opts.isDegree ? roundToHalfDeg(clamped) : clamped;
        num.value = opts.isDegree ? formatDegreeValue(v) : String(v);
        range.value = String(Math.max(opts.min, Math.min(opts.max, v)));
        opts.onChange(v, true);
      }
    });

    num.addEventListener('input', () => {
      const raw = parseFloat(num.value);
      if (Number.isFinite(raw)) {
        const clamped = Math.max(opts.numMin, Math.min(opts.numMax, raw));
        const v = opts.isDegree ? roundToHalfDeg(clamped) : clamped;
        range.value = String(Math.max(opts.min, Math.min(opts.max, v)));
        opts.onChange(v, false);
      }
    });

    num.addEventListener('blur', () => {
      const raw = parseFloat(num.value);
      if (num.value.trim() === '' || !Number.isFinite(raw)) {
        num.value = opts.isDegree
          ? formatDegreeValue(parseFloat(range.value) || 0)
          : range.value;
      } else if (opts.isDegree) {
        num.value = formatDegreeValue(raw);
      }
    });

    wrap.appendChild(topLine);
    wrap.appendChild(range);
    return { el: wrap, range, num };
  }

  private syncHeaderSummaryAndKeyframeBar(): void {
    const f = i18n.t().fixer;
    const modCount = this.fixer.getModifiedCount();
    this.activeCountBadgeEl.style.display = modCount > 0 ? 'inline-flex' : 'none';
    this.activeCountBadgeEl.textContent = String(modCount);

    const layer = this.fixer.getLayerMode();
    const globalCount = this.fixer.getGlobalModifiedBoneCount();
    const kfTotal = this.fixer.getTotalKeyframeCount();

    this.layerGlobalTabBtn.classList.toggle('active', layer === 'global');
    this.layerGlobalTabBtn.innerHTML = iconText(
      ICONS.globe,
      globalCount > 0 ? f.tabGlobalCount(globalCount) : f.tabGlobal,
    );

    this.layerKeyframeTabBtn.classList.toggle('active', layer === 'keyframe');
    this.layerKeyframeTabBtn.innerHTML = iconText(
      ICONS.diamond,
      kfTotal > 0 ? f.tabKeyframeCount(kfTotal) : f.tabKeyframe,
    );

    this.kfToolbarEl.classList.toggle('kf-mode-active', layer === 'keyframe');

    const { currentFrame, totalFrames } = this.callbacks.getFrameInfo();
    const binding = this.fixer.getRigBinding();
    const bound = binding?.bonesByKey.get(this.activeFocusedBoneKey);
    const shortBoneTitle = bound ? bound.rawName : this.activeFocusedBoneKey;
    this.summaryBoneNameEl.textContent = shortBoneTitle;

    const hasGlobalHere =
      this.activeFocusedBoneKey === 'hips'
        ? this.fixer.hasGlobalBoneOffset('hips') ||
          Math.abs(this.fixer.getHipsRootOffset().offsetYMeters) > 1e-4 ||
          Math.abs(this.fixer.getHipsRootOffset().yawDeg) > 1e-4
        : this.fixer.hasGlobalBoneOffset(this.activeFocusedBoneKey);

    const kfListHere = this.fixer.getBoneKeyframeList(this.activeFocusedBoneKey);
    const hasExplicitOnFrame = this.fixer.hasExplicitKeyframeAtFrame(
      this.activeFocusedBoneKey,
      currentFrame,
    );

    this.summaryGlobalTagEl.className = `layer-mini-tag${hasGlobalHere ? ' global-on' : ''}`;
    this.summaryGlobalTagEl.textContent = hasGlobalHere
      ? f.summaryGlobalActive
      : f.summaryGlobalZero;

    this.summaryKfTagEl.className = `layer-mini-tag${kfListHere.length > 0 ? ' kf-on' : ''}`;
    this.summaryKfTagEl.textContent =
      kfListHere.length > 0
        ? f.summaryKfCount(kfListHere.length, hasExplicitOnFrame)
        : f.summaryKfZero;

    const focused = this.fixer.getFocusedBoneKeys();
    const anyFocusedKeyedHere = focused.some((k) =>
      this.fixer.hasExplicitKeyframeAtFrame(k, currentFrame),
    );
    this.kfFrameStatusEl.className = `kf-frame-status${anyFocusedKeyedHere ? ' keyed' : ''}`;
    this.kfFrameStatusEl.textContent = anyFocusedKeyedHere
      ? f.kfFrameKeyed(currentFrame, totalFrames)
      : f.kfFrameIdle(currentFrame, totalFrames);

    const interp = this.fixer.getInterpolationMode();
    this.interpSlerpBtn.classList.toggle('active', interp === 'slerp');
    this.interpStepBtn.classList.toggle('active', interp === 'step');

    this.syncAccordionSummaryBadges(shortBoneTitle, modCount);
  }

  private syncAccordionSummaryBadges(
    shortBoneTitle: string,
    boneModCount: number,
  ): void {
    const acc = i18n.t().fixer.accordions;

    // 1. Live Bone Fixer badge (selected bone + active edit count)
    if (this.accBadgeBonesEl) {
      this.accBadgeBonesEl.textContent =
        boneModCount > 0
          ? acc.bonesBadgeActive(shortBoneTitle, boneModCount)
          : acc.bonesBadgeIdle(shortBoneTitle);
      this.accBadgeBonesEl.className = `fixer-accordion-badge${boneModCount > 0 ? ' active' : ''}`;
    }

    // 2. Proportion & IK Adaptation badge (preset or custom strain/IK state)
    if (this.accBadgeProportionEl) {
      const p = this.callbacks.getProportionIkSettings();
      const isPropActive =
        p.torsoHeadCollisionIk || p.footGroundIk || p.jointStrainLimitPct > 0.2;
      let propText = acc.proportionBadgeOff;
      if (p.preset === 'standard') propText = acc.proportionBadgeStandard;
      else if (p.preset === 'bulky') propText = acc.proportionBadgeBulky;
      else if (p.preset === 'chibi') propText = acc.proportionBadgeChibi;
      else if (isPropActive) {
        propText = acc.proportionBadgeCustom(Math.round(p.jointStrainLimitPct));
      }
      this.accBadgeProportionEl.textContent = propText;
      this.accBadgeProportionEl.className = `fixer-accordion-badge${isPropActive ? ' active' : ''}`;
    }

    // 3. Skin Weights X-Ray & Repair badge
    if (this.accBadgeWeightsEl) {
      const xrayOn = this.weightDoctor.isXRayEnabled();
      const diag = this.weightDoctor.getLastDiagnostics();
      if (xrayOn) {
        this.accBadgeWeightsEl.textContent = acc.weightsBadgeXrayOn;
        this.accBadgeWeightsEl.className = 'fixer-accordion-badge xray-on';
      } else if (diag && diag.stretchedTriangles > 0) {
        this.accBadgeWeightsEl.textContent = acc.weightsBadgeStretch(
          diag.stretchedTriangles,
        );
        this.accBadgeWeightsEl.className = 'fixer-accordion-badge warn';
      } else if (
        diag &&
        (diag.unweldedSeamVertices > 0 || diag.openHoleLoops > 0)
      ) {
        this.accBadgeWeightsEl.textContent = acc.weightsBadgeSeamsHoles(
          diag.unweldedSeamVertices,
          diag.openHoleLoops,
        );
        this.accBadgeWeightsEl.className = 'fixer-accordion-badge warn';
      } else {
        this.accBadgeWeightsEl.textContent = acc.weightsBadgeClean;
        this.accBadgeWeightsEl.className = 'fixer-accordion-badge ok';
      }
    }
  }

  public syncAllControls(): void {
    const f = i18n.t().fixer;
    this.syncHeaderSummaryAndKeyframeBar();

    const isOriginal = this.fixer.isBypassOriginalMode();
    this.beforeAfterBtn.classList.toggle('original', isOriginal);
    this.beforeAfterBtn.classList.toggle('corrected', !isOriginal);
    this.beforeAfterBtn.innerHTML = iconText(
      isOriginal ? ICONS.eye : ICONS.check,
      isOriginal ? f.compareOriginal : f.compareFixed,
    );

    for (const fn of this.groupSyncFns) {
      fn();
    }
  }
}
