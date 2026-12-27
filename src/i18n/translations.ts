import type { FolderCategory, LanguageCode, StudioThemeId } from '../types';

export const LANG_STORAGE_KEY = 'animviewer_lang';

export interface TranslationSchema {
  pageTitle: string;
  sceneFrontAxisLabel: string;

  topbar: {
    brandSub: string;
    activeCharacter: string;
    charSelectTitle: string;
    charPlaceholder: string;
    externalTag: string;
    addCharBtn: string;
    addCharTitle: string;
    nativeModeBtn: string;
    nativeModeTitle: string;
    retargetLabel: string;
    retargetSmartBtn: string;
    retargetSmartTitle: string;
    retargetDirectBtn: string;
    retargetDirectTitle: string;
    clavicleDampBtn: string;
    clavicleDampTitle: string;
    boneBadgeTitle: string;
    boneWaiting: string;
    boneReady: (count: number) => string;
    boneNative: (count: number) => string;
    boneMatched: (matched: number, total: number) => string;
    fixerBtn: string;
    fixerBtnCount: (count: number) => string;
    fixerBtnTitle: string;
    langSwitchTitle: string;
  };

  popover: {
    reportTitle: string;
    statusLabel: string;
    noAnimSelected: string;
    activeCharBones: string;
    nativeModeTitle: string;
    animBones: string;
    fileRigTotal: string;
    autoRetargetTitle: string;
    retargetMethodLabel: string;
    retargetMethodSmart: string;
    retargetMethodDirect: string;
    sameRigFastPathBadge: string;
    matchedTargetCoverage: string;
    matchedAnimBones: string;
    armPoseDiffLabel: string;
    facingDiffLabel: string;
    clavicleDampLabel: string;
    clavicleDampOn: string;
    clavicleDampOff: string;
    calibratedLimbs: string;
    foldedRootTracks: string;
    skippedHelpersLabel: string;
    idleTargetBones: (count: number) => string;
    allTargetCoreMatched: string;
    unmatchedSourceBones: (count: number) => string;
    unmatchedChannels: (count: number) => string;
    allBonesMatched: string;
  };

  sidebar: {
    collapseTitle: string;
    expandTitle: string;
    addFileBtn: string;
    addFileTitle: string;
    addFolderBtn: string;
    addFolderTitle: string;
    viewTree: string;
    viewList: string;
    viewToggleTitle: string;
    rescanBtn: string;
    rescanTitle: string;
    searchPlaceholder: string;
    searchClearTitle: string;
    categories: Record<FolderCategory, string>;
    droppedFolderTitle: string;
    clipCount: (count: number) => string;
    zeroClips: string;
    noClipsModelNote: string;
    makeCharacterBtn: string;
    subclipFilterPlaceholder: (count: number) => string;
    emptySearch: string;
    emptyCategory: string;
  };

  refProp: {
    sectionTitle: string;
    sectionTitleAttr: string;
    badgeNone: string;
    badgeHidden: string;
    guideOnlyBadge: string;
    loadBtn: string;
    loadBtnTitle: string;
    noFileLoaded: string;
    showBtn: string;
    hideBtn: string;
    visBtnTitle: string;
    removeBtn: string;
    removeBtnTitle: string;
    transformHeader: string;
    resetBtn: string;
    resetBtnTitle: string;
    posX: string;
    posY: string;
    posZ: string;
    rotY: string;
    rot90Btn: string;
    rot90Title: string;
    scale: string;
    opacity: string;
    opacityTitle: string;
    saddleAlignBtn: string;
    saddleAlignReadyBadge: string;
    saddleAlignTitle: string;
    saddleAlignNoAnchorTitle: string;
    animPlayBtn: (clipName: string) => string;
    animPauseBtn: (clipName: string) => string;
    animNoneBtn: string;
    animToggleTitle: string;
    animClipSelectTitle: string;
  };

  viewport: {
    loadingCharacter: string;
    selectOrDropHint: string;
    noCharacterTitle: string;
    noCharacterSub: string;
    charPrefix: (name: string) => string;
    clickAnimHint: string;
    zeroClipsInFile: string;
    nativeRigLabel: (name: string) => string;
    unselected: string;
    loading: string;
    loadingCharNamed: (name: string) => string;
    readingAnimNamed: (name: string) => string;
    camFront: string;
    camRight25d: string;
    camLeft: string;
    camThreeQuarter: string;
    gizmoHipsHint: string;
    gizmoCloseTitle: string;
    shortcuts: {
      ctrlClickKey: string;
      ctrlGizmo: string;
      clipNav: string;
      playPause: string;
      frameStep: string;
      keyframe: string;
      kfJump: string;
      compare: string;
    };
  };

  bottombar: {
    play: string;
    pause: string;
    playPauseTitle: string;
    stepPrevTitle: string;
    stepNextTitle: string;
    prevKfTitle: string;
    nextKfTitle: string;
    loopBtn: string;
    loopTitle: string;
    frameReadout: (curF: string, totF: string, curS: string, totS: string, fps: number) => string;
    speedLabel: string;
    speedTitle: string;
    inPlaceBtn: string;
    inPlaceTitle: string;
    groundSnapBtn: string;
    groundSnapTitle: string;
    gizmoBtn: string;
    gizmoTitle: string;
    weightXrayBtn: string;
    weightXrayTitle: string;
    skeletonBtn: string;
    skeletonTitle: string;
    wireframeBtn: string;
    wireframeTitle: string;
    themePickerTitle: string;
    themeNames: Record<StudioThemeId, string>;
    themeShortNames: Record<StudioThemeId, string>;
    copyClipBtn: string;
    copyClipTitle: string;
    copiedBtn: string;
    clipCopyWord: string;
    framesCopyWord: string;
  };

  dropOverlay: {
    title: string;
    subtitle: string;
  };

  fixer: {
    panelHeaderTitle: string;
    panelTitle: string;
    collapseTitle: string;
    accordions: {
      bonesTitle: string;
      bonesBadgeIdle: (bone: string) => string;
      bonesBadgeActive: (bone: string, count: number) => string;
      proportionTitle: string;
      proportionBadgeOff: string;
      proportionBadgeStandard: string;
      proportionBadgeBulky: string;
      proportionBadgeChibi: string;
      proportionBadgeCustom: (strainPct: number) => string;
      weightsTitle: string;
      weightsBadgeXrayOn: string;
      weightsBadgeStretch: (tris: number) => string;
      weightsBadgeSeamsHoles: (seams: number, holes: number) => string;
      weightsBadgeClean: string;
    };
    tabGlobal: string;
    tabGlobalCount: (count: number) => string;
    tabGlobalTitle: string;
    tabKeyframe: string;
    tabKeyframeCount: (count: number) => string;
    tabKeyframeTitle: string;
    summaryTooltip: string;
    summaryGlobalActive: string;
    summaryGlobalZero: string;
    summaryKfCount: (count: number, keyedHere: boolean) => string;
    summaryKfZero: string;
    kfFrameKeyed: (cur: number, total: number) => string;
    kfFrameIdle: (cur: number, total: number) => string;
    kfPrevTitle: string;
    kfNextTitle: string;
    kfAddBtn: string;
    kfAddTitle: string;
    kfDelTitle: string;
    kfAnchorBtn: string;
    kfAnchorTitle: string;
    slerpTitle: string;
    stepTitle: string;
    compareFixed: string;
    compareOriginal: string;
    compareTitle: string;
    resetAllBtn: string;
    resetAllTitle: string;
    resetSingleTitle: string;
    mirrorFullLabel: string;
    mirrorShortLabel: string;
    mirrorLimbTitle: string;
    mirrorFingerTitle: string;
    awaitingSkeleton: string;
    diamondTooltip: (frame: number, bones: string) => string;

    groups: {
      armClearance: string;
      headNeck: string;
      spine: string;
      arms: string;
      hands: string;
      fingers: string;
      legs: string;
      hips: string;
      allBones: string;
    };

    quickBones: Record<string, string>;

    axes: {
      armClearanceAxis: string;
      armClearanceTooltip: string;
      armClearanceResetTitle: string;
      headPitch: string;
      headYaw: string;
      headRoll: string;
      spinePitch: string;
      spineYaw: string;
      spineRoll: string;
      armRoll: string;
      armPitch: string;
      armYaw: string;
      handPitch: string;
      handYaw: string;
      handRoll: string;
      fingerGrip: string;
      fingerFineSummary: string;
      fingerCurl: string;
      fingerSpread: string;
      fingerTwist: string;
      rightHandFingers: string;
      leftHandFingers: string;
      resetHandTitle: string;
      legPitch: string;
      legYaw: string;
      legRoll: string;
      hipsY: string;
      hipsYaw: string;
      resetHipsTitle: string;
      anyPitch: string;
      anyYaw: string;
      anyRoll: string;
      resetDropdownTitle: string;
    };

    singleFingerLabels: Record<string, string>;
    friendlyBones: Record<string, string>;

    proportion: {
      cardTitle: string;
      presetLabel: string;
      presetOff: string;
      presetOffTitle: string;
      presetStandard: string;
      presetStandardTitle: string;
      presetBulky: string;
      presetBulkyTitle: string;
      presetChibi: string;
      presetChibiTitle: string;
      torsoHeadIkBtn: string;
      torsoHeadIkTitle: string;
      footGroundIkBtn: string;
      footGroundIkTitle: string;
      marginLabel: string;
      strainLabel: string;
      showCapsulesBtn: string;
      hideCapsulesBtn: string;
      capsulesTitle: string;
    };

    weights: {
      cardTitle: string;
      diagnoseBtn: string;
      diagnoseTitle: string;
      xrayOffBtn: string;
      xrayOnBtn: string;
      xrayToggleTitle: string;
      doubleSideOffBtn: string;
      doubleSideOnBtn: string;
      doubleSideTitle: string;
      heatmapBoneLabel: (boneName: string) => string;
      noSkinnedMeshNote: string;
      diagCrossBleedLabel: string;
      diagCrossBleedClean: string;
      diagCrossBleedDetail: (total: number, torsoArm: number, oppSide: number) => string;
      diagStretchLabel: string;
      diagStretchClean: string;
      diagStretchDetail: (tris: number, pair: string | null) => string;
      diagSeamHoleLabel: string;
      diagSeamHoleClean: string;
      diagSeamHoleDetail: (seams: number, holes: number) => string;
      diagTopologyClean: string;
      diagTopologyBridgeWarning: (tris: number) => string;
      seamHoleSectionLabel: string;
      lockSeamsAndFillBtn: string;
      lockSeamsAndFillTitle: string;
      syncSeamsOnlyBtn: string;
      syncSeamsOnlyTitle: string;
      fillHolesOnlyBtn: string;
      fillHolesOnlyTitle: string;
      polishSeamsBtn: string;
      polishSeamsTitle: string;
      cleanBleedBtn: string;
      cleanBleedTitle: string;
      smoothScopeLabel: string;
      scopeShoulderArmpit: string;
      scopeSelectedBone: string;
      scopeWholeModel: string;
      smoothIterLabel: string;
      smoothStrengthLabel: string;
      smoothBtn: string;
      smoothTitle: string;
      undoBtn: (count: number) => string;
      undoTitle: string;
      restoreOrigBtn: string;
      restoreOrigTitle: string;
    };

    export: {
      outputType: string;
      animOnly: string;
      animOnlyTitle: string;
      charAndAnim: string;
      charAndAnimTitle: string;
      charOnly: string;
      charOnlyTitle: string;
      optimizeToggle: string;
      optimizeTitle: string;
      texOriginal: string;
      texLimitTitle: string;
      downloadGlbBtn: string;
      downloadGlbTitle: string;
      bakingProgress: string;
      copyJsonBtn: string;
      copyJsonTitle: string;
    };
  };

  toasts: {
    dropValidChar: string;
    scannedCount: (count: number) => string;
    scanFailed: string;
    charLoadFailed: (name: string) => string;
    onlyGlbFbxChar: string;
    charLoaded: (name: string) => string;
    noGlbFbxFound: string;
    noAnimLoadedAsChar: (name: string) => string;
    singleFileLoaded: (name: string, clips: number) => string;
    multiFilesAdded: (count: number) => string;
    fileReadFailed: (name: string) => string;
    noKeyframesYet: string;
    selectAnimBeforeCopy: string;
    copiedPrefix: (text: string) => string;
    selectAnimBeforeExport: string;
    selectCharBeforeExport: string;
    bakedAndDownloaded: (name: string, sizeLabel: string, savingsNote?: string) => string;
    exportFailed: string;
    noModifiedOffsets: string;
    copiedOffsetsJson: (count: number) => string;
    crossBleedCleaned: (cleaned: number) => string;
    crossBleedAlreadyClean: string;
    weightsSmoothed: (nodes: number, verts: number) => string;
    seamsLocked: (verts: number, clusters: number) => string;
    seamsAlreadyLocked: (totalSeamVerts: number) => string;
    holesFilled: (holes: number, tris: number) => string;
    noFillableHoles: string;
    seamsAndHolesRepaired: (seamVerts: number, holes: number, tris: number) => string;
    seamsAndHolesAlreadyClean: string;
    seamsPolished: (normals: number, relaxed: number, sharpPreserved: number) => string;
    seamsAlreadyPolished: string;
    doubleSideEnabledToast: string;
    doubleSideRestoredToast: string;
    weightsUndone: string;
    weightsRestoredOrig: string;
    propLoaded: (name: string, hasSaddle: boolean, clipCount: number) => string;
    propLoadFailed: (name: string) => string;
    propOnlyGlbGltf: string;
    propRemoved: string;
    propSaddleAligned: (anchorName: string, x: number, y: number, z: number) => string;
    propNoSaddleAnchor: string;
    propLoadFirst: string;
    propLoadCharFirst: string;
  };
}

export const TRANSLATIONS: Readonly<Record<LanguageCode, TranslationSchema>> = {
  en: {
    pageTitle: 'AnimViewer — Local 3D Character & Animation Test Studio',
    sceneFrontAxisLabel: '+Z  FRONT',

    topbar: {
      brandSub: '3D Test Studio',
      activeCharacter: 'Character',
      charSelectTitle: 'Select active 3D character model',
      charPlaceholder: 'Select character model...',
      externalTag: 'External',
      addCharBtn: 'Character (.glb/.fbx)',
      addCharTitle: 'Pick or drag & drop an external character .glb / .fbx file here',
      nativeModeBtn: 'Show Native Rig',
      nativeModeTitle: 'Play directly on the animation file’s own skeleton without retargeting',
      retargetLabel: 'Retarget:',
      retargetSmartBtn: 'Smart (Delta)',
      retargetSmartTitle: '3-DOF Top-Down World-Space Rest-Pose Delta retargeting (fixes cross-rig arm/wrist twist and Z-up root drift)',
      retargetDirectBtn: 'Simple (Direct)',
      retargetDirectTitle: 'Direct local track copy by bone name without rest-pose delta compensation (for visual comparison)',
      clavicleDampBtn: 'Clavicle 60%',
      clavicleDampTitle: 'Clavicle Dampening (~60% weight): softens shoulder/clavicle crunch on bulky models and transfers remaining world orientation cleanly to UpperArm',
      boneBadgeTitle: 'Click to inspect bone match details',
      boneWaiting: 'Awaiting rig',
      boneReady: (n) => `Rig ready (${n} bones)`,
      boneNative: (n) => `Native Rig (${n} bones)`,
      boneMatched: (m, t) => `${m}/${t} bones matched`,
      fixerBtn: 'Bone Fixer',
      fixerBtnCount: (n) => `Bone Fixer (${n})`,
      fixerBtnTitle: 'Toggle Live Bone Fixer & Bake .glb panel',
      langSwitchTitle: 'Switch interface language (persisted in localStorage)',
    },

    popover: {
      reportTitle: 'Bone Match Report',
      statusLabel: 'Status',
      noAnimSelected: 'No animation selected',
      activeCharBones: 'Active Character Bones',
      nativeModeTitle: 'Native Animation Skeleton Mode',
      animBones: 'Animated Bones',
      fileRigTotal: 'File Skeleton Total',
      autoRetargetTitle: 'Auto-Retarget Diagnostics',
      retargetMethodLabel: 'Retarget Method',
      retargetMethodSmart: 'Smart (3-Axis Basis)',
      retargetMethodDirect: 'Simple (Direct Local)',
      sameRigFastPathBadge: 'Same-Rig Lossless',
      matchedTargetCoverage: 'Matched Target (Core)',
      matchedAnimBones: 'Matched Source Tracks',
      armPoseDiffLabel: 'Arm Angle Delta',
      facingDiffLabel: 'Facing Delta',
      clavicleDampLabel: 'Clavicle Dampening',
      clavicleDampOn: '60% + Twist Guard ✓',
      clavicleDampOff: 'Off (100%)',
      calibratedLimbs: 'Calibrated Anatomical Bases',
      foldedRootTracks: 'Root Tracks Folded to Hips',
      skippedHelpersLabel: 'Skipped Twist / Helper Bones',
      idleTargetBones: (n) => `Idle Target Bones (${n}):`,
      allTargetCoreMatched: 'All 52 core target humanoid bones active ✓',
      unmatchedSourceBones: (n) => `Unmatched Source Bones (${n}):`,
      unmatchedChannels: (n) => `Unmatched Channels (${n}):`,
      allBonesMatched: 'All animation bones matched cleanly ✓',
    },

    sidebar: {
      collapseTitle: 'Collapse animation library panel',
      expandTitle: 'Expand animation library panel',
      addFileBtn: 'File',
      addFileTitle: 'Pick extra .glb / .fbx files from your computer',
      addFolderBtn: 'Folder',
      addFolderTitle: 'Pick an extra folder from your computer',
      viewTree: 'Tree',
      viewList: 'List',
      viewToggleTitle: 'Toggle Folder Tree / Flat List view',
      rescanBtn: 'Scan',
      rescanTitle: 'Rescan configured local directories',
      searchPlaceholder: 'Search animation or folder... ( / )',
      searchClearTitle: 'Clear search',
      categories: {
        all: 'All',
        Downloads: 'Downloads',
        mixamo: 'mixamo',
        anim_library: 'anim_library',
        mesh2motion_split: 'mesh2motion_split',
        cascadeur: 'cascadeur',
        public: 'public',
        other: 'Other',
        dropped: 'Dropped',
      },
      droppedFolderTitle: 'Dropped / Picked Files',
      clipCount: (n) => `${n} clips`,
      zeroClips: '0 clips',
      noClipsModelNote: 'No animations (Model file)',
      makeCharacterBtn: 'Use as Character',
      subclipFilterPlaceholder: (n) => `Filter within ${n} clips... (↑/↓ nav)`,
      emptySearch: 'No .glb / .fbx files match your search or filter.',
      emptyCategory: 'No .glb / .fbx files found in this category.',
    },

    refProp: {
      sectionTitle: 'Reference Prop (Guide Only)',
      sectionTitleAttr: 'Expand/collapse visual reference prop guide (never included in .glb exports)',
      badgeNone: 'None',
      badgeHidden: 'Hidden',
      guideOnlyBadge: 'Visual guide only • Never exported to .glb',
      loadBtn: 'Load Prop (.glb / .gltf)',
      loadBtnTitle: 'Pick or drag & drop a reference prop (.glb / .gltf) into an isolated stage group',
      noFileLoaded: 'No prop loaded',
      showBtn: 'Show',
      hideBtn: 'Hide',
      visBtnTitle: 'Show / Hide reference prop in the 3D viewport',
      removeBtn: 'Remove',
      removeBtnTitle: 'Remove reference prop from the scene and free GPU memory',
      transformHeader: 'Transform (Pos / Rot / Scale)',
      resetBtn: 'Reset',
      resetBtnTitle: 'Reset prop Position (0, 0, 0), Rotation Y (0°), and Scale (1.0)',
      posX: 'Pos X',
      posY: 'Pos Y',
      posZ: 'Pos Z',
      rotY: 'Rot Y',
      rot90Btn: '+90°',
      rot90Title: 'Quickly rotate reference prop +90° around Y axis',
      scale: 'Scale',
      opacity: 'Opacity',
      opacityTitle: 'Adjust prop transparency (0.2–1.0) to clearly inspect leg and hand penetration',
      saddleAlignBtn: 'Align Saddle (saddle_anchor)',
      saddleAlignReadyBadge: '✓ Found',
      saddleAlignTitle:
        'Move the prop so its saddle_anchor node sits directly beneath the character’s pelvis/hips without moving the character from the origin',
      saddleAlignNoAnchorTitle:
        'No saddle_anchor node detected in the loaded prop',
      animPlayBtn: (clip) => `Play Prop Anim (${clip})`,
      animPauseBtn: (clip) => `Pause Prop Anim (${clip})`,
      animNoneBtn: 'Prop Anim (No Embedded Clip)',
      animToggleTitle: 'Play or pause embedded prop animation (defaults to frame 0 paused)',
      animClipSelectTitle: 'Select embedded prop animation clip',
    },

    viewport: {
      loadingCharacter: 'Loading character...',
      selectOrDropHint: 'Select an animation from the left panel or drag & drop a file',
      noCharacterTitle: 'No character loaded',
      noCharacterSub: 'Drag & drop a character (.glb / .fbx) onto the Top Bar',
      charPrefix: (name) => `Character: ${name}`,
      clickAnimHint: 'Click a .glb / .fbx animation on the left (↑/↓ for instant switch)',
      zeroClipsInFile: 'No AnimationClip found in this file (0 clips)',
      nativeRigLabel: (name) => `Native Rig (${name})`,
      unselected: 'None',
      loading: 'Loading...',
      loadingCharNamed: (name) => `Loading character: ${name}`,
      readingAnimNamed: (name) => `Loading animation: ${name}`,
      camFront: 'Front',
      camRight25d: 'Right [2.5D Game]',
      camLeft: 'Left',
      camThreeQuarter: '3/4',
      gizmoHipsHint: '  [R: Rotate | T: Move Y]',
      gizmoCloseTitle: 'Close 3D Gizmo (Esc)',
      shortcuts: {
        ctrlClickKey: 'Ctrl+Click',
        ctrlGizmo: '3D Joint Gizmo',
        clipNav: 'Clip',
        playPause: 'Play',
        frameStep: 'Frame',
        keyframe: 'Keyframe',
        kfJump: 'KF',
        compare: 'Compare',
      },
    },

    bottombar: {
      play: 'Play',
      pause: 'Pause',
      playPauseTitle: 'Play / Pause (Space)',
      stepPrevTitle: 'Step 1 Frame Back (Left Arrow)',
      stepNextTitle: 'Step 1 Frame Forward (Right Arrow)',
      prevKfTitle: 'Jump to Previous Keyframe ( [ )',
      nextKfTitle: 'Jump to Next Keyframe ( ] )',
      loopBtn: 'Loop',
      loopTitle: 'Toggle loop playback',
      frameReadout: (cF, tF, cS, tS, fps) => `Frame ${cF} / ${tF} • ${cS}s / ${tS}s (${fps} FPS)`,
      speedLabel: 'Speed',
      speedTitle: 'Playback speed',
      inPlaceBtn: 'Lock In-Place',
      inPlaceTitle: 'Lock horizontal X/Z root motion drift in place',
      groundSnapBtn: 'Ground Snap',
      groundSnapTitle: 'Align character feet to the Y=0 studio grid',
      gizmoBtn: '3D Gizmo',
      gizmoTitle: 'Show selectable turquoise joint dots and open 3D X/Y/Z rotation gizmo (or hold Ctrl + Left Click)',
      weightXrayBtn: 'Weight X-Ray',
      weightXrayTitle: 'Toggle live skin-weight heatmap X-Ray for the currently selected bone (restores PBR materials when off)',
      skeletonBtn: 'Skeleton',
      skeletonTitle: 'Show skeleton bone overlay (SkeletonHelper)',
      wireframeBtn: 'Wireframe',
      wireframeTitle: 'Render character meshes in wireframe mode',
      themePickerTitle: 'Studio UI & 3D Viewport Theme (persisted in localStorage)',
      themeNames: {
        graphite: 'Studio Graphite',
        obsidian: 'Obsidian Pro',
        light: 'Studio Light',
        slate: 'Blueprint Slate',
      },
      themeShortNames: {
        graphite: 'Graphite',
        obsidian: 'Obsidian',
        light: 'Light',
        slate: 'Slate',
      },
      copyClipBtn: 'Copy Clip & Path',
      copyClipTitle: 'Copy selected clip name and full file path to clipboard',
      copiedBtn: 'Copied!',
      clipCopyWord: 'Clip',
      framesCopyWord: 'frames',
    },

    dropOverlay: {
      title: 'Drop .GLB / .FBX File',
      subtitle: 'Drop anywhere to preview animation immediately (drop onto Top Bar Character box to load as character)',
    },

    fixer: {
      panelHeaderTitle: 'Studio Inspector',
      panelTitle: 'Live Bone Fixer',
      collapseTitle: 'Collapse Bone Fixer panel',
      accordions: {
        bonesTitle: 'Live Bone Fixer',
        bonesBadgeIdle: (bone) => bone,
        bonesBadgeActive: (bone, n) => `${bone} • +${n}`,
        proportionTitle: 'Proportion & IK Adaptation',
        proportionBadgeOff: 'Off',
        proportionBadgeStandard: 'Standard',
        proportionBadgeBulky: 'Wide / Armored',
        proportionBadgeChibi: 'Short / Stylized',
        proportionBadgeCustom: (pct) => `Custom (${pct}%)`,
        weightsTitle: 'Skin Weights & Repair',
        weightsBadgeXrayOn: 'X-Ray: On',
        weightsBadgeStretch: (tris) => `Stretch: ${tris}`,
        weightsBadgeSeamsHoles: (seams, holes) => `Seam:${seams} • Hole:${holes}`,
        weightsBadgeClean: 'Clean ✓',
      },
      tabGlobal: 'Full Clip (Global)',
      tabGlobalCount: (n) => `Full Clip (${n})`,
      tabGlobalTitle: 'Apply constant bone offsets across every frame of the clip',
      tabKeyframe: 'Per-Frame',
      tabKeyframeCount: (n) => `Per-Frame (${n})`,
      tabKeyframeTitle: 'Record per-frame keyframe offsets at the current timeline frame',
      summaryTooltip: 'Both layers (Full Clip * Per-Frame) stack cleanly on the selected bone without overwriting each other',
      summaryGlobalActive: 'Full Clip: Active',
      summaryGlobalZero: 'Full Clip: 0°',
      summaryKfCount: (n, here) => `Bone: ${n} KF${here ? ' ◆' : ''}`,
      summaryKfZero: 'Frame: 0 KF',
      kfFrameKeyed: (c, t) => `◆ Frame #${c}/${t}`,
      kfFrameIdle: (c, t) => `◇ Frame #${c}/${t}`,
      kfPrevTitle: 'Jump to Previous Keyframe ( [ )',
      kfNextTitle: 'Jump to Next Keyframe ( ] )',
      kfAddBtn: 'Add (K)',
      kfAddTitle: 'Insert/update keyframe on selected bone at this frame (K)',
      kfDelTitle: 'Delete keyframe on selected bone at this frame',
      kfAnchorBtn: '±3f 0° Anchor',
      kfAnchorTitle: 'Place 0° anchors at currentFrame - 3 and currentFrame + 3 to isolate this pose range',
      slerpTitle: 'Smooth spherical quaternion interpolation (SLERP) between keyframes',
      stepTitle: 'Sharp discrete step hold without blending',
      compareFixed: 'Fixed (Active)',
      compareOriginal: 'Original (Raw)',
      compareTitle: 'Toggle Before / After comparison (B key)',
      resetAllBtn: 'Reset All',
      resetAllTitle: 'Reset all Full Clip and Per-Frame adjustments',
      resetSingleTitle: 'Reset selected bone in active layer (Shift+Click: clear all keyframes on this bone)',
      mirrorFullLabel: 'Mirror (L/R)',
      mirrorShortLabel: 'Mirror L/R',
      mirrorLimbTitle: 'Mirror Left and Right limbs symmetrically along opposite lateral axes',
      mirrorFingerTitle: 'Curl / open Left and Right hand fingers symmetrically together',
      awaitingSkeleton: 'Awaiting skeleton...',
      diamondTooltip: (f, bones) => `Frame #${f} (${bones}) — Click to jump`,

      groups: {
        armClearance: 'Arm Clearance (Wide Torso)',
        headNeck: 'Head & Neck',
        spine: 'Torso / Spine',
        arms: 'Shoulders & Arms',
        hands: 'Hands (Weapon Grip)',
        fingers: 'Fingers (Fist & Joints)',
        legs: 'Legs & Feet',
        hips: 'Root & Align (Hips • Global)',
        allBones: 'All Bones Selector',
      },

      quickBones: {
        head: 'Head',
        neck: 'Neck',
        spine: 'Spine (Low)',
        spine1: 'Spine1 (Mid)',
        spine2: 'Spine2 (Chest)',
        leftshoulder: 'L. Shoulder',
        rightshoulder: 'R. Shoulder',
        leftarm: 'L. Upper Arm',
        rightarm: 'R. Upper Arm',
        leftforearm: 'L. Forearm',
        rightforearm: 'R. Forearm',
        righthand: 'RightHand',
        lefthand: 'LeftHand',
        leftupleg: 'L. Thigh (UpLeg)',
        rightupleg: 'R. Thigh (UpLeg)',
        leftleg: 'L. Knee (Leg)',
        rightleg: 'R. Knee (Leg)',
        leftfoot: 'L. Ankle (Foot)',
        rightfoot: 'R. Ankle (Foot)',
        lefttoebase: 'L. ToeBase',
        righttoebase: 'R. ToeBase',
      },

      axes: {
        armClearanceAxis: 'Symmetric Outward Abduction',
        armClearanceTooltip: 'Opens both upper arms symmetrically (0°–25°) away from wide chests/armor and bakes into .glb export',
        armClearanceResetTitle: 'Reset Arm Clearance to 0°',
        headPitch: 'Up / Down (Pitch)',
        headYaw: 'Left / Right (Yaw)',
        headRoll: 'Side Tilt (Roll)',
        spinePitch: 'Forward / Back (Pitch)',
        spineYaw: 'Torso Twist (Yaw)',
        spineRoll: 'Side Lean (Roll)',
        armRoll: 'Abduct Out / In (Roll)',
        armPitch: 'Forward / Back (Pitch)',
        armYaw: 'Inner / Outer Twist (Yaw)',
        handPitch: 'Wrist Tilt (Pitch)',
        handYaw: 'Wrist Turn (Yaw)',
        handRoll: 'Wrist Roll (Roll)',
        fingerGrip: 'Quick Fist Grip / Curl',
        fingerFineSummary: 'Single Finger Bone Fine-Tune (1–3)',
        fingerCurl: 'Joint Curl / Open',
        fingerSpread: 'Side Spread',
        fingerTwist: 'Twist',
        rightHandFingers: 'Right Hand Fingers',
        leftHandFingers: 'Left Hand Fingers',
        resetHandTitle: 'Reset all finger joints of selected hand in active layer',
        legPitch: 'Forward / Back (Pitch)',
        legYaw: 'In / Out Turn (Yaw)',
        legRoll: 'Side Abduct / Tilt (Roll)',
        hipsY: 'Ground Height Y (m)',
        hipsYaw: 'Character Facing Yaw (°)',
        resetHipsTitle: 'Reset Hips Y height and Yaw facing',
        anyPitch: 'X Axis (Pitch / Curl)',
        anyYaw: 'Y Axis (Yaw / Twist)',
        anyRoll: 'Z Axis (Roll / Spread)',
        resetDropdownTitle: 'Reset selected dropdown bone in active layer',
      },

      singleFingerLabels: {
        thumb1: 'Thumb 1 (Proximal)',
        thumb2: 'Thumb 2 (Mid)',
        thumb3: 'Thumb 3 (Distal)',
        index1: 'Index 1 (Proximal)',
        index2: 'Index 2 (Mid)',
        index3: 'Index 3 (Distal)',
        middle1: 'Middle 1 (Proximal)',
        middle2: 'Middle 2 (Mid)',
        middle3: 'Middle 3 (Distal)',
        ring1: 'Ring 1 (Proximal)',
        ring2: 'Ring 2 (Mid)',
        ring3: 'Ring 3 (Distal)',
        pinky1: 'Pinky 1 (Proximal)',
        pinky2: 'Pinky 2 (Mid)',
        pinky3: 'Pinky 3 (Distal)',
      },

      friendlyBones: {
        hips: 'Hips (Root / Pelvis)',
        spine: 'Spine (Lower Back)',
        spine1: 'Spine1 (Mid Back)',
        spine2: 'Spine2 (Upper Chest)',
        neck: 'Neck',
        head: 'Head',
        leftshoulder: 'LeftShoulder (Clavicle)',
        rightshoulder: 'RightShoulder (Clavicle)',
        leftarm: 'LeftArm (Upper Arm)',
        rightarm: 'RightArm (Upper Arm)',
        leftforearm: 'LeftForeArm',
        rightforearm: 'RightForeArm',
        lefthand: 'LeftHand (Wrist)',
        righthand: 'RightHand (Wrist)',
        leftupleg: 'LeftUpLeg (Thigh)',
        rightupleg: 'RightUpLeg (Thigh)',
        leftleg: 'LeftLeg (Shin / Knee)',
        rightleg: 'RightLeg (Shin / Knee)',
        leftfoot: 'LeftFoot (Ankle)',
        rightfoot: 'RightFoot (Ankle)',
        lefttoebase: 'LeftToeBase',
        righttoebase: 'RightToeBase',
      },

      proportion: {
        cardTitle: 'Proportion & IK Adaptation',
        presetLabel: 'Quick Profile',
        presetOff: 'Off (Raw)',
        presetOffTitle: 'Default raw retargeting with zero IK push-out or strain clamping (100% untouched Mixamo clips)',
        presetStandard: 'Standard Humanoid',
        presetStandardTitle: 'Light Torso/Head IK (1.5 cm margin) + Foot Ground IK + 15% Joint Strain Limiter',
        presetBulky: 'Wide / Armored',
        presetBulkyTitle: 'Torso/Head IK (3.5 cm margin) + Foot Ground IK + 45% Strain Limiter + 6° Arm Clearance',
        presetChibi: 'Short / Stylized',
        presetChibiTitle: 'Torso/Head IK (4.5 cm margin) + Foot Ground IK + 55% Strain Limiter + 10° Arm Clearance',
        torsoHeadIkBtn: 'Torso/Head IK',
        torsoHeadIkTitle: 'Push hands and forearms outside dynamically measured Torso & Head capsules via 2-Bone IK',
        footGroundIkBtn: 'Foot Ground IK',
        footGroundIkTitle: 'Prevent target Foot / ToeBase from dipping below Y=0 ground floor via 2-Bone Leg IK',
        marginLabel: 'Capsule Margin',
        strainLabel: 'Joint Strain Limiter',
        showCapsulesBtn: 'Show Capsules',
        hideCapsulesBtn: 'Hide Capsules',
        capsulesTitle: 'Show semi-transparent 3D wireframe of dynamically measured Torso & Head protection capsules (never exported to .glb)',
      },

      weights: {
        cardTitle: 'Skin Weights & X-Ray',
        diagnoseBtn: 'Diagnose',
        diagnoseTitle: 'Measure cross-bleed vertices, active-pose >2.2x stretched triangles, and physical underarm mesh fusion',
        xrayOffBtn: 'Weight X-Ray: OFF',
        xrayOnBtn: 'Weight X-Ray: ACTIVE',
        xrayToggleTitle: 'Paint live vertex-weight heatmap (0.0 navy → 1.0 red) for the selected bone; restores original PBR textures when turned off',
        doubleSideOffBtn: 'DoubleSide (Hide Inner Gaps): OFF',
        doubleSideOnBtn: 'DoubleSide (Hide Inner Gaps): ON',
        doubleSideTitle:
          'When enabled, renders original PBR materials as THREE.DoubleSide to hide inner shell gaps and writes doubleSided: true on .glb export; restores original material side when turned off',
        heatmapBoneLabel: (name) => `Bone: ${name}`,
        noSkinnedMeshNote: 'No SkinnedMesh on stage (load a skinned character model to inspect/repair weights).',
        diagCrossBleedLabel: 'Cross-Bleed',
        diagCrossBleedClean: '0 verts ✓',
        diagCrossBleedDetail: (tot, ta, lr) => `${tot} v (Torso↔Arm: ${ta} | L↔R: ${lr})`,
        diagStretchLabel: 'Stretch (>2.2x)',
        diagStretchClean: '0 tris ✓',
        diagStretchDetail: (tris, pair) => (pair ? `${tris} tris (${pair})` : `${tris} tris`),
        diagSeamHoleLabel: 'Seams & Holes',
        diagSeamHoleClean: '0 open seams • 0 holes ✓',
        diagSeamHoleDetail: (seams, holes) => `${seams} seam v • ${holes} holes`,
        diagTopologyClean: 'Topology: Separate limbs clean ✓',
        diagTopologyBridgeWarning: (tris) =>
          `Physical mesh fusion detected between underarm / arm–torso (${tris} triangles); a separate-arm T-Pose mesh is required for a permanent topology fix.`,
        seamHoleSectionLabel: '3D Seam Lock, Hole Patch & Surface Polish',
        lockSeamsAndFillBtn: 'Lock Seams & Patch Holes',
        lockSeamsAndFillTitle:
          'Sync coincident 3D seam skin weights (≤1e-4) and stitch open boundary holes (≤64 edges) with interpolated UVs & skin weights permanently for .glb export',
        syncSeamsOnlyBtn: 'Lock Seams',
        syncSeamsOnlyTitle:
          'Seam Weight Sync: equalize skinIndex & skinWeight across split UV/material vertices sharing the same 3D coordinate (≤1e-4)',
        fillHolesOnlyBtn: 'Patch 3D Holes',
        fillHolesOnlyTitle:
          '3D Hole Fill: triangulate closed boundary loops (≤64 edges) with interpolated edge UVs, normals, and skin weights',
        polishSeamsBtn: 'Polish Seam Normals (Surface Relax)',
        polishSeamsTitle:
          'Weld split seam normals (< 65° smooth, ≥ 65° sharp edges preserved) and apply 2-iteration shrink-free Taubin surface relax (λ=0.35, μ=-0.37) along seam & patch rings without touching UVs',
        cleanBleedBtn: 'Clean Cross-Bleed',
        cleanBleedTitle: 'Isolate Left/Right limbs and strip Torso↔ForeArm/Hand/distant-UpperArm bleed while keeping top-4 sum = 1.0',
        smoothScopeLabel: 'Smooth Scope',
        scopeShoulderArmpit: 'Shoulder & Armpit',
        scopeSelectedBone: 'Selected Bone Area',
        scopeWholeModel: 'Whole Model',
        smoothIterLabel: 'Iterations',
        smoothStrengthLabel: 'Strength',
        smoothBtn: 'Smooth Weights (UV-Safe)',
        smoothTitle: 'Position-welded (≤1e-5) Laplacian weight smoothing — keeps split UV seams locked together without tearing',
        undoBtn: (n) => (n > 0 ? `Undo (${n})` : 'Undo'),
        undoTitle: 'Revert last weight, seam, hole, or surface polish step',
        restoreOrigBtn: 'Original Weights',
        restoreOrigTitle: 'Restore original unmodified geometry, normals, skinIndex, and skinWeight buffers',
      },

      export: {
        outputType: 'Output Type',
        animOnly: 'Anim Only',
        animOnlyTitle: 'Export lightweight bone hierarchy + baked animation clip only',
        charAndAnim: 'Char + Anim',
        charAndAnimTitle: 'Export active 3D character (with repaired skin weights & PBR textures) + baked animation clip',
        charOnly: 'Char Only (Fixed)',
        charOnlyTitle: 'Export repaired 3D character model (.glb) with original PBR materials and cleaned/smoothed skin weights only',
        optimizeToggle: 'Optimize .glb',
        optimizeTitle:
          'Compress opaque textures to JPEG (q=0.85), keep transparent textures as resized PNG, pack core glTF 2.0 skin buffers, and prune redundant keyframes (<0.0005 error) without touching live scene textures',
        texOriginal: 'Orig',
        texLimitTitle: 'Maximum texture resolution on exported .glb clone (live viewport textures are never modified)',
        downloadGlbBtn: 'Download Fixed .glb',
        downloadGlbTitle: 'Bake Global + Keyframe layers, Hips Y/Yaw, and In-Place lock into keyframes and download .glb',
        bakingProgress: 'Baking .glb...',
        copyJsonBtn: 'Copy Offset JSON',
        copyJsonTitle: 'Copy both Global and Keyframe offset maps as clean JSON',
      },
    },

    toasts: {
      dropValidChar: 'Please drop a .glb or .fbx character file.',
      scannedCount: (n) => `Scanned ${n} local .glb / .fbx files.`,
      scanFailed: 'Local directory scan failed.',
      charLoadFailed: (name) => `Failed to load character: ${name}`,
      onlyGlbFbxChar: 'Only .glb or .fbx character files are supported.',
      charLoaded: (name) => `Active character loaded: ${name}`,
      noGlbFbxFound: 'No .glb or .fbx files found among selected items.',
      noAnimLoadedAsChar: (name) => `${name} has no animations — loaded as Active Character.`,
      singleFileLoaded: (name, c) => `Loaded ${name} (${c} clips)`,
      multiFilesAdded: (n) => `Added ${n} files to browser.`,
      fileReadFailed: (name) => `Failed to read file: ${name}`,
      noKeyframesYet: 'No keyframes (◆) recorded on the timeline yet.',
      selectAnimBeforeCopy: 'Select an animation clip first to copy.',
      copiedPrefix: (txt) => `Copied: ${txt}`,
      selectAnimBeforeExport: 'Select an animation clip before exporting.',
      selectCharBeforeExport: 'Load a 3D character model before exporting.',
      bakedAndDownloaded: (name, sizeLabel, savingsNote) =>
        savingsNote
          ? `Baked & downloaded: ${name} (${sizeLabel} • ${savingsNote})`
          : `Baked & downloaded: ${name} (${sizeLabel})`,
      exportFailed: 'An error occurred while exporting .glb.',
      noModifiedOffsets: 'No modified bone or root offsets yet.',
      copiedOffsetsJson: (n) => `Copied ${n} bone/root offset entries as JSON.`,
      crossBleedCleaned: (n) => `Cleaned cross-bleed weights on ${n} vertices (sum = 1.0 normalized).`,
      crossBleedAlreadyClean: 'No cross-bleed weight contamination detected ✓',
      weightsSmoothed: (nodes, verts) => `Smoothed ${nodes} welded nodes (${verts} UV-locked vertices).`,
      seamsLocked: (verts, clusters) =>
        `Locked ${verts} split seam vertices across ${clusters} 3D seam points (top-4 normalized).`,
      seamsAlreadyLocked: (tot) => `All ${tot} UV/material seam vertices are already weight-locked ✓`,
      holesFilled: (holes, tris) =>
        `Patched ${holes} open 3D holes (+${tris} triangles with interpolated UVs & skin weights).`,
      noFillableHoles: 'No open 3D boundary holes (≤64 edges) found — mesh surface is watertight ✓',
      seamsAndHolesRepaired: (seams, holes, tris) =>
        `Locked ${seams} seam vertices & patched ${holes} holes (+${tris} triangles).`,
      seamsAndHolesAlreadyClean: 'Seams are already locked and no open 3D holes (≤64 edges) were found ✓',
      seamsPolished: (normals, relaxed, sharp) =>
        `Polished ${normals} seam normals & Taubin-relaxed ${relaxed} vertices (${sharp} sharp edges ≥65° preserved).`,
      seamsAlreadyPolished: 'No split seam or patched surface vertices required normal polishing ✓',
      doubleSideEnabledToast: 'DoubleSide enabled on PBR materials (exports doubleSided: true to .glb).',
      doubleSideRestoredToast: 'Restored original PBR material culling sides.',
      weightsUndone: 'Reverted last skin weight / mesh repair change.',
      weightsRestoredOrig: 'Restored original character geometry, normals, and skin weights.',
      propLoaded: (name, hasSaddle, clips) =>
        `Reference prop loaded: ${name}${hasSaddle ? ' • saddle_anchor ✓' : ''}${clips > 0 ? ` • ${clips} anim` : ''} (excluded from export)`,
      propLoadFailed: (name) => `Failed to load reference prop: ${name}`,
      propOnlyGlbGltf: 'Please select a .glb or .gltf file for Reference Prop.',
      propRemoved: 'Reference prop removed from stage.',
      propSaddleAligned: (anchor, x, y, z) =>
        `Aligned ${anchor} under character pelvis → Prop (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`,
      propNoSaddleAnchor: 'No "saddle_anchor" node found in the loaded reference prop.',
      propLoadFirst: 'Load a reference prop (.glb / .gltf) first.',
      propLoadCharFirst: 'Load a character model first before aligning saddle_anchor.',
    },
  },

  tr: {
    pageTitle: 'AnimViewer — Yerel 3D Karakter & Animasyon Test Stüdyosu',
    sceneFrontAxisLabel: '+Z  ÖN',

    topbar: {
      brandSub: '3D Test Stüdyosu',
      activeCharacter: 'Aktif Karakter',
      charSelectTitle: 'Aktif 3D karakter modelini seç',
      charPlaceholder: 'Karakter modeli seçin...',
      externalTag: 'Dışarıdan',
      addCharBtn: 'Karakter (.glb/.fbx)',
      addCharTitle: 'Dışarıdan karakter .glb / .fbx dosyası seç veya buraya sürükle',
      nativeModeBtn: 'Kendi İskeletiyle Göster',
      nativeModeTitle: 'Retarget yapmadan doğrudan animasyon dosyasının kendi iskeletiyle oynat',
      retargetLabel: 'Retarget:',
      retargetSmartBtn: 'Akıllı (Delta)',
      retargetSmartTitle: '3-Eksenli Top-Down Dünya-Uzayı Rest-Pose Delta retargeting (farklı iskeletlerde kol/omuz/el burkulmasını ve Z-up kök fırlamasını düzeltir)',
      retargetDirectBtn: 'Basit (Direkt)',
      retargetDirectTitle: 'Rest-pose delta düzeltmesi olmadan yalnızca kemik adıyla doğrudan yerel kuaterniyon kopyalama (farkı kıyaslamak için)',
      clavicleDampBtn: 'Omuz %60',
      clavicleDampTitle: 'Omuz Sönümleme (~%60 ağırlık): kalın omuzlu/hoodie modellerde köprücük sıkışmasını önler, kalan dünya yönelimini otomatik olarak üst kola (UpperArm) devreder',
      boneBadgeTitle: 'Kemik eşleşme raporunu görmek için tıkla',
      boneWaiting: 'Kemik bekleniyor',
      boneReady: (n) => `İskelet hazır (${n} kemik)`,
      boneNative: (n) => `Kendi İskeleti (${n} kemik)`,
      boneMatched: (m, t) => `${m}/${t} kemik eşleşti`,
      fixerBtn: 'Kemik Düzeltici',
      fixerBtnCount: (n) => `Kemik Düzeltici (${n})`,
      fixerBtnTitle: 'Sağdaki Canlı Kemik Düzeltici ve Bake .glb panelini aç / kapat',
      langSwitchTitle: 'Arayüz dilini değiştir (localStorage üzerinde kalıcı saklanır)',
    },

    popover: {
      reportTitle: 'Kemik Eşleşme Raporu',
      statusLabel: 'Durum',
      noAnimSelected: 'Animasyon seçilmedi',
      activeCharBones: 'Aktif Karakter Kemiği',
      nativeModeTitle: 'Ham Animasyon İskeleti Modu',
      animBones: 'Animasyon Kemiği',
      fileRigTotal: 'Dosya İskeleti Toplam',
      autoRetargetTitle: 'Otomatik Retarget Teşhisi',
      retargetMethodLabel: 'Retarget Yöntemi',
      retargetMethodSmart: 'Akıllı (3-Eksen Anatomik)',
      retargetMethodDirect: 'Basit (Direkt Yerel)',
      sameRigFastPathBadge: 'Eş-İskelet Kayıpsız',
      matchedTargetCoverage: 'Eşleşen Hedef (Çekirdek)',
      matchedAnimBones: 'Eşleşen Kaynak Kanalı',
      armPoseDiffLabel: 'Kol Açı Farkı',
      facingDiffLabel: 'Yönelim Farkı',
      clavicleDampLabel: 'Omuz Sönümleme',
      clavicleDampOn: '%60 + Twist Koruması ✓',
      clavicleDampOff: 'Kapalı (%100)',
      calibratedLimbs: 'Kalibre Anatomik Çerçeve',
      foldedRootTracks: "Hips'e Katlanan Kök Kanalı",
      skippedHelpersLabel: 'Atlanan Twist / Yardımcı Kemik',
      idleTargetBones: (n) => `Boşta Kalan Hedef Kemikler (${n}):`,
      allTargetCoreMatched: '52 çekirdek hedef kemiğin tamamı aktif ✓',
      unmatchedSourceBones: (n) => `Eşleşmeyen Kaynak Kemikleri (${n}):`,
      unmatchedChannels: (n) => `Eşleşmeyen Kanallar (${n}):`,
      allBonesMatched: 'Tüm animasyon kemikleri eksiksiz eşleşti ✓',
    },

    sidebar: {
      collapseTitle: 'Sol animasyon panelini katla',
      expandTitle: 'Sol animasyon panelini aç',
      addFileBtn: 'Dosya',
      addFileTitle: 'Bilgisayardan ekstra .glb / .fbx dosyaları seç',
      addFolderBtn: 'Klasör',
      addFolderTitle: 'Bilgisayardan ekstra bir klasör seç',
      viewTree: 'Ağaç',
      viewList: 'Liste',
      viewToggleTitle: 'Klasör Ağacı / Düz Liste görünümü',
      rescanBtn: 'Tara',
      rescanTitle: 'Yerel klasörleri yeniden tara',
      searchPlaceholder: 'Animasyon veya klasör ara... ( / )',
      searchClearTitle: 'Aramayı temizle',
      categories: {
        all: 'Tümü',
        Downloads: 'Downloads',
        mixamo: 'mixamo',
        anim_library: 'anim_library',
        mesh2motion_split: 'mesh2motion_split',
        cascadeur: 'cascadeur',
        public: 'public',
        other: 'Diğer',
        dropped: 'Sürüklenen',
      },
      droppedFolderTitle: 'Sürüklenen / Seçilen Dosyalar',
      clipCount: (n) => `${n} klip`,
      zeroClips: '0 klip',
      noClipsModelNote: 'Animasyon yok (Model dosyası)',
      makeCharacterBtn: 'Karakter Yap',
      subclipFilterPlaceholder: (n) => `${n} klip içinde filtrele... (↑/↓ geçiş)`,
      emptySearch: 'Arama veya filtreyle eşleşen .glb / .fbx dosyası bulunamadı.',
      emptyCategory: 'Bu kategoride .glb / .fbx dosyası bulunamadı.',
    },

    refProp: {
      sectionTitle: 'Referans Prop (Sadece Kılavuz)',
      sectionTitleAttr: 'Görsel kılavuz referans prop panelini aç/kapat (.glb dışa aktarımına asla dahil edilmez)',
      badgeNone: 'Yok',
      badgeHidden: 'Gizli',
      guideOnlyBadge: 'Yalnızca görsel kılavuz • Bake / .glb çıktısına dahil edilmez',
      loadBtn: 'Prop Yükle (.glb / .gltf)',
      loadBtnTitle: 'Ayrı bir sahne grubuna (.glb / .gltf) referans prop seçin veya buraya sürükleyin',
      noFileLoaded: 'Prop yüklenmedi',
      showBtn: 'Göster',
      hideBtn: 'Gizle',
      visBtnTitle: 'Referans prop modelini sahnede göster / gizle',
      removeBtn: 'Kaldır',
      removeBtnTitle: 'Referans prop modelini sahneden kaldır ve belleği temizle',
      transformHeader: 'Konum / Dönüş / Ölçek',
      resetBtn: 'Sıfırla',
      resetBtnTitle: 'Prop Pozisyon (0, 0, 0), Dönüş Y (0°) ve Ölçek (1.0) değerlerini sıfırla',
      posX: 'Poz X',
      posY: 'Poz Y',
      posZ: 'Poz Z',
      rotY: 'Rot Y',
      rot90Btn: '+90°',
      rot90Title: 'Referans prop modelini Y ekseninde hızlıca +90° döndür',
      scale: 'Ölçek',
      opacity: 'Opaklık',
      opacityTitle: 'Bacak ve el gömülmelerini net görmek için prop yarı saydamlığını ayarla (0.2–1.0)',
      saddleAlignBtn: 'Eyer Hizala (saddle_anchor)',
      saddleAlignReadyBadge: '✓ Hazır',
      saddleAlignTitle:
        'Ana karakteri orijinden HİÇ oynatmadan, prop içindeki saddle_anchor düğümü tam karakterin pelvis/hips yüksekliğinin altına oturacak şekilde prop (X, Y, Z) konumunu hizalar',
      saddleAlignNoAnchorTitle:
        'Yüklenen prop içinde saddle_anchor adında bir düğüm bulunamadı',
      animPlayBtn: (clip) => `Prop Animasyonu Oynat (${clip})`,
      animPauseBtn: (clip) => `Prop Animasyonu Durdur (${clip})`,
      animNoneBtn: 'Prop Animasyonu (Gömülü Klip Yok)',
      animToggleTitle: 'Prop içindeki gömülü animasyonu oynat / durdur (varsayılan: 0. karede sabit)',
      animClipSelectTitle: 'Prop içindeki gömülü animasyon klibini seç',
    },

    viewport: {
      loadingCharacter: 'Karakter yükleniyor...',
      selectOrDropHint: 'Sol panelden bir animasyon seçin veya dosya sürükleyin',
      noCharacterTitle: 'Karakter bulunamadı',
      noCharacterSub: 'Üst bardan bir karakter (.glb / .fbx) sürükleyin',
      charPrefix: (name) => `Karakter: ${name}`,
      clickAnimHint: 'Sol panelden bir .glb / .fbx animasyonuna tıklayın (↑/↓ ile hızlı geçiş)',
      zeroClipsInFile: 'Bu dosyada AnimationClip bulunamadı (0 klip)',
      nativeRigLabel: (name) => `Kendi İskeleti (${name})`,
      unselected: 'Seçilmedi',
      loading: 'Yükleniyor...',
      loadingCharNamed: (name) => `Karakter yükleniyor: ${name}`,
      readingAnimNamed: (name) => `Animasyon okunuyor: ${name}`,
      camFront: 'Ön',
      camRight25d: 'Sağ Yan [2.5D Oyun]',
      camLeft: 'Sol Yan',
      camThreeQuarter: '3/4',
      gizmoHipsHint: '  [R: Döndür | T: Y Taşı]',
      gizmoCloseTitle: "3D Gizmo'yu kapat (Esc)",
      shortcuts: {
        ctrlClickKey: 'Ctrl+Tık',
        ctrlGizmo: '3D Eklem Gizmo',
        clipNav: 'Klip',
        playPause: 'Oynat',
        frameStep: 'Kare',
        keyframe: 'Keyframe',
        kfJump: 'KF',
        compare: 'Kıyas',
      },
    },

    bottombar: {
      play: 'Oynat',
      pause: 'Duraklat',
      playPauseTitle: 'Oynat / Duraklat (Space)',
      stepPrevTitle: '1 Kare Geri (Sol Ok)',
      stepNextTitle: '1 Kare İleri (Sağ Ok)',
      prevKfTitle: "Önceki Keyframe'e Atla ( [ )",
      nextKfTitle: "Sonraki Keyframe'e Atla ( ] )",
      loopBtn: 'Loop',
      loopTitle: 'Döngüsel oynatma (Loop)',
      frameReadout: (cF, tF, cS, tS, fps) => `Kare ${cF} / ${tF} • ${cS}s / ${tS}s (${fps} FPS)`,
      speedLabel: 'Hız',
      speedTitle: 'Oynatma hızı',
      inPlaceBtn: 'Yerinde Kilitle (In-Place)',
      inPlaceTitle: 'Animasyonun ileri/yana X-Z kök hareketini yerinde kilitle (In-Place)',
      groundSnapBtn: 'Zemin Hizala',
      groundSnapTitle: 'Karakterin ayak tabanını Y=0 zemin ızgarasına hizala',
      gizmoBtn: '3D Gizmo',
      gizmoTitle: 'Eklemlerde seçilebilir turkuaz noktaları göster ve tıklanan kemiğe 3D X/Y/Z dönme gizmosu aç (Ctrl + Sol Tık)',
      weightXrayBtn: 'Ağırlık Röntgeni',
      weightXrayTitle: 'Seçili kemiğin köşe ağırlıklarını (0.0 lacivert → 1.0 kırmızı) canlı ısı haritası olarak göster; kapatınca PBR dokuları geri yükler',
      skeletonBtn: 'İskelet Göster',
      skeletonTitle: 'İskelet yardımcı çizgilerini göster (SkeletonHelper)',
      wireframeBtn: 'Wireframe',
      wireframeTitle: 'Model yüzeyini tel kafes (Wireframe) olarak göster',
      themePickerTitle: 'Stüdyo Arayüz & 3B Sahne Teması (localStorage üzerinde kalıcı saklanır)',
      themeNames: {
        graphite: 'Studio Graphite',
        obsidian: 'Obsidian Pro',
        light: 'Studio Light',
        slate: 'Blueprint Slate',
      },
      themeShortNames: {
        graphite: 'Graphite',
        obsidian: 'Obsidian',
        light: 'Light',
        slate: 'Slate',
      },
      copyClipBtn: 'Klip Adı & Yolunu Kopyala',
      copyClipTitle: 'Seçili animasyon klibinin adını ve tam dosya yolunu panoya kopyala',
      copiedBtn: 'Kopyalandı!',
      clipCopyWord: 'Klip',
      framesCopyWord: 'kare',
    },

    dropOverlay: {
      title: '.GLB / .FBX Dosyasını Bırakın',
      subtitle: "Animasyonu anında sahnede önizlemek için bırakın (Karakter yüklemek için Üst Bar'daki Karakter kutusuna bırakın)",
    },

    fixer: {
      panelHeaderTitle: 'Stüdyo Denetçisi',
      panelTitle: 'Canlı Kemik Düzeltici',
      collapseTitle: 'Kemik Düzeltici panelini daralt',
      accordions: {
        bonesTitle: 'Canlı Kemik Düzeltici',
        bonesBadgeIdle: (bone) => bone,
        bonesBadgeActive: (bone, n) => `${bone} • +${n}`,
        proportionTitle: 'Orantı & IK Adaptasyonu',
        proportionBadgeOff: 'Kapalı',
        proportionBadgeStandard: 'Standart',
        proportionBadgeBulky: 'Geniş / Zırhlı',
        proportionBadgeChibi: 'Kısa / Stilize',
        proportionBadgeCustom: (pct) => `Özel (%${pct})`,
        weightsTitle: 'Ağırlık Röntgeni & Onarım',
        weightsBadgeXrayOn: 'Röntgen: Açık',
        weightsBadgeStretch: (tris) => `Gerilme: ${tris}`,
        weightsBadgeSeamsHoles: (seams, holes) => `Dikiş:${seams} • Delik:${holes}`,
        weightsBadgeClean: 'Temiz ✓',
      },
      tabGlobal: 'Tüm Klip (Sabit)',
      tabGlobalCount: (n) => `Tüm Klip (${n})`,
      tabGlobalTitle: 'Ayarları klibin tüm karelerinde sabit ofset olarak uygula',
      tabKeyframe: 'Kare Bazlı',
      tabKeyframeCount: (n) => `Kare Bazlı (${n})`,
      tabKeyframeTitle: 'Yalnızca o anki kare (currentFrame) için keyframe ofseti kaydet',
      summaryTooltip: 'Seçili kemikte her iki katman (Tüm Klip * Kare Bazlı) birbirini ezmeden üst üste birleşir',
      summaryGlobalActive: 'Tüm Klip: Aktif',
      summaryGlobalZero: 'Tüm Klip: 0°',
      summaryKfCount: (n, here) => `Bu Kemik: ${n} KF${here ? ' ◆' : ''}`,
      summaryKfZero: 'Kare: 0 KF',
      kfFrameKeyed: (c, t) => `◆ Kare #${c}/${t}`,
      kfFrameIdle: (c, t) => `◇ Kare #${c}/${t}`,
      kfPrevTitle: "Önceki Keyframe'e Atla ( [ )",
      kfNextTitle: "Sonraki Keyframe'e Atla ( ] )",
      kfAddBtn: 'Ekle (K)',
      kfAddTitle: 'Seçili kemiğe bu karede anahtar kare ekle (K)',
      kfDelTitle: 'Seçili kemiğin bu karedeki anahtar karesini sil',
      kfAnchorBtn: '±3 Kare 0° Çapa',
      kfAnchorTitle: 'currentFrame - 3 ve currentFrame + 3 karelerine 0° çapa atarak düzeltmeyi yalnızca bu aralığa izole et',
      slerpTitle: "Keyframe'ler arasında kuaterniyon SLERP ile yumuşak geçiş",
      stepTitle: 'Ara geçiş yapmadan keskin kare değişimi',
      compareFixed: 'Düzeltilmiş (Aktif)',
      compareOriginal: 'Orijinal (Ham Kıyas)',
      compareTitle: 'Orijinal ham animasyon ile düzeltilmiş pozu tek tıkla kıyasla (B tuşu)',
      resetAllBtn: 'Tümünü Sıfırla',
      resetAllTitle: 'Hem Tüm Klip hem Kare Bazlı tüm düzeltmeleri sıfırla',
      resetSingleTitle: 'Seçili kemiğin aktif katmandaki ofsetini sıfırla (Shift+Tık: bu kemiğin tüm keyframe’lerini temizler)',
      mirrorFullLabel: 'Simetrik Ayna (L/R)',
      mirrorShortLabel: 'Ayna L/R',
      mirrorLimbTitle: 'Sol ve sağ uzuvları zıt eksende simetrik olarak birlikte hareket ettir',
      mirrorFingerTitle: 'Sol ve sağ el parmaklarını birlikte simetrik kapat / aç',
      awaitingSkeleton: 'İskelet bekleniyor...',
      diamondTooltip: (f, bones) => `Kare #${f} (${bones}) — Gitmek için tıkla`,

      groups: {
        armClearance: 'Kol Açıklığı (Geniş Gövde)',
        headNeck: 'Kafa & Boyun',
        spine: 'Gövde / Sırt',
        arms: 'Omuz & Kollar',
        hands: 'Eller (Silah / Balta Tutuşu)',
        fingers: 'Parmaklar (Yumruk & Boğum)',
        legs: 'Bacak & Ayaklar',
        hips: 'Kök & Hizalama (Hips • Tüm Klip)',
        allBones: 'Tüm Kemikler Seçicisi',
      },

      quickBones: {
        head: 'Head (Kafa)',
        neck: 'Neck (Boyun)',
        spine: 'Spine (Alt)',
        spine1: 'Spine1 (Orta)',
        spine2: 'Spine2 (Göğüs)',
        leftshoulder: 'Sol Omuz',
        rightshoulder: 'Sağ Omuz',
        leftarm: 'Sol Üst Kol',
        rightarm: 'Sağ Üst Kol',
        leftforearm: 'Sol Ön Kol',
        rightforearm: 'Sağ Ön Kol',
        righthand: 'RightHand (Sağ El)',
        lefthand: 'LeftHand (Sol El)',
        leftupleg: 'Sol Üst Bacak',
        rightupleg: 'Sağ Üst Bacak',
        leftleg: 'Sol Diz / Alt',
        rightleg: 'Sağ Diz / Alt',
        leftfoot: 'Sol Ayak Bileği',
        rightfoot: 'Sağ Ayak Bileği',
        lefttoebase: 'Sol Ayak Ucu',
        righttoebase: 'Sağ Ayak Ucu',
      },

      axes: {
        armClearanceAxis: 'Simetrik Dışa Açıklık',
        armClearanceTooltip: 'Geniş gövdeli karakterlerde göğse sürtmeyi önlemek için iki üst kolu simetrik dışa açar (0°–25°) ve .glb çıktısına işler',
        armClearanceResetTitle: 'Kol Açıklığını 0° olarak sıfırla',
        headPitch: 'Yukarı / Aşağı (Pitch)',
        headYaw: 'Sağa / Sola (Yaw)',
        headRoll: 'Yana Yatırma (Roll)',
        spinePitch: 'Öne / Arkaya Eğim (Pitch)',
        spineYaw: 'Gövde Dönüşü (Yaw)',
        spineRoll: 'Yana Eğim (Roll)',
        armRoll: 'Dışa Aç / Kapat (Roll)',
        armPitch: 'İleri / Geri (Pitch)',
        armYaw: 'İç / Dış Burgu (Yaw)',
        handPitch: 'Bilek Eğim (Pitch)',
        handYaw: 'Bilek Dönüş (Yaw)',
        handRoll: 'Bilek Yatırma (Roll)',
        fingerGrip: 'Hızlı Yumruk Sık / Aç (Grip)',
        fingerFineSummary: 'Tekil Parmak Kemiği İnce Ayarı (1–3)',
        fingerCurl: 'Boğum Bük / Aç (Curl)',
        fingerSpread: 'Yana Aç (Spread)',
        fingerTwist: 'Burgu (Twist)',
        rightHandFingers: 'Sağ El Parmakları',
        leftHandFingers: 'Sol El Parmakları',
        resetHandTitle: 'Seçili elin tüm parmak boğumlarını aktif katmanda sıfırla',
        legPitch: 'İleri / Geri (Pitch)',
        legYaw: 'İç / Dış Dönüş (Yaw)',
        legRoll: 'Yana Aç / Yatır (Roll)',
        hipsY: 'Zemin Yüksekliği Y (m)',
        hipsYaw: 'Karakter Yönü Yaw (°)',
        resetHipsTitle: 'Hips Y yüksekliği ve Yaw yönünü sıfırla',
        anyPitch: 'X Eksen (Pitch / Curl)',
        anyYaw: 'Y Eksen (Yaw / Twist)',
        anyRoll: 'Z Eksen (Roll / Spread)',
        resetDropdownTitle: 'Dropdown’da seçili kemiğin aktif katmandaki açılarını sıfırla',
      },

      singleFingerLabels: {
        thumb1: 'Thumb 1 (Başparmak Kök)',
        thumb2: 'Thumb 2 (Başparmak Orta)',
        thumb3: 'Thumb 3 (Başparmak Uç)',
        index1: 'Index 1 (İşaret Kök)',
        index2: 'Index 2 (İşaret Orta)',
        index3: 'Index 3 (İşaret Uç)',
        middle1: 'Middle 1 (Orta Kök)',
        middle2: 'Middle 2 (Orta Boğum)',
        middle3: 'Middle 3 (Orta Uç)',
        ring1: 'Ring 1 (Yüzük Kök)',
        ring2: 'Ring 2 (Yüzük Orta)',
        ring3: 'Ring 3 (Yüzük Uç)',
        pinky1: 'Pinky 1 (Serçe Kök)',
        pinky2: 'Pinky 2 (Serçe Orta)',
        pinky3: 'Pinky 3 (Serçe Uç)',
      },

      friendlyBones: {
        hips: 'Hips (Kalça / Kök)',
        spine: 'Spine (Alt Sırt)',
        spine1: 'Spine1 (Orta Sırt)',
        spine2: 'Spine2 (Göğüs)',
        neck: 'Neck (Boyun)',
        head: 'Head (Kafa)',
        leftshoulder: 'LeftShoulder (Sol Omuz)',
        rightshoulder: 'RightShoulder (Sağ Omuz)',
        leftarm: 'LeftArm (Sol Üst Kol)',
        rightarm: 'RightArm (Sağ Üst Kol)',
        leftforearm: 'LeftForeArm (Sol Ön Kol)',
        rightforearm: 'RightForeArm (Sağ Ön Kol)',
        lefthand: 'LeftHand (Sol El)',
        righthand: 'RightHand (Sağ El)',
        leftupleg: 'LeftUpLeg (Sol Üst Bacak)',
        rightupleg: 'RightUpLeg (Sağ Üst Bacak)',
        leftleg: 'LeftLeg (Sol Diz / Alt Bacak)',
        rightleg: 'RightLeg (Sağ Diz / Alt Bacak)',
        leftfoot: 'LeftFoot (Sol Ayak Bileği)',
        rightfoot: 'RightFoot (Sağ Ayak Bileği)',
        lefttoebase: 'LeftToeBase (Sol Ayak Ucu)',
        righttoebase: 'RightToeBase (Sağ Ayak Ucu)',
      },

      proportion: {
        cardTitle: 'Orantı & IK Adaptasyonu',
        presetLabel: 'Hazır Profil',
        presetOff: 'Kapalı (Ham)',
        presetOffTitle: 'Varsayılan ham retargeting — ek IK itmesi veya gerilme sınırı uygulanmaz (Mixamo kliplerine sıfır müdahale)',
        presetStandard: 'Standart İnsansı',
        presetStandardTitle: 'Hafif Gövde/Kafa IK (1.5 cm pay) + Ayak Zemin IK + %15 Eklem Gerilme Sınırı',
        presetBulky: 'Geniş / Zırhlı',
        presetBulkyTitle: 'Gövde/Kafa IK (3.5 cm pay) + Ayak Zemin IK + %45 Gerilme Sınırı + 6° Kol Açıklığı',
        presetChibi: 'Kısa / Stilize (Chibi)',
        presetChibiTitle: 'Gövde/Kafa IK (4.5 cm pay) + Ayak Zemin IK + %55 Gerilme Sınırı + 10° Kol Açıklığı',
        torsoHeadIkBtn: 'Gövde/Kafa Çarpışma IK',
        torsoHeadIkTitle: 'El ve önkolları dinamik ölçülen Gövde ve Kafa kapsüllerinin dışına 2-Bone IK ile iter',
        footGroundIkBtn: 'Ayak Zemin IK',
        footGroundIkTitle: 'Hedef karakterin ayak ve ayak ucunun zemin (Y=0) altına gömülmesini 2-Bone IK ile önler',
        marginLabel: 'Kapsül Payı (Margin)',
        strainLabel: 'Eklem Gerilme Sınırı',
        showCapsulesBtn: 'Kapsülleri Göster',
        hideCapsulesBtn: 'Kapsülleri Gizle',
        capsulesTitle: 'Karakterin gerçek dış hacminden ölçülen Gövde ve Kafa koruma kapsüllerini yarı saydam tel kafes olarak göster (.glb çıktısına asla dahil edilmez)',
      },

      weights: {
        cardTitle: 'Ağırlık Röntgeni & Onarım',
        diagnoseBtn: 'Teşhis Et',
        diagnoseTitle: 'Çapraz ağırlık bulaşmasını, aktif pozda >2.2x uzayan üçgenleri ve koltuk altı fiziksel mesh kaynamasını ölç',
        xrayOffBtn: 'Ağırlık Röntgeni: Kapalı',
        xrayOnBtn: 'Ağırlık Röntgeni: Açık',
        xrayToggleTitle: 'Seçili kemiğin köşe ağırlıklarını (0.0 koyu lacivert → 1.0 parlak kırmızı) canlı boyar; kapatıldığında orijinal PBR materyaller kayıpsız geri döner',
        doubleSideOffBtn: 'Çift Yüzey (İç Boşluk Gizle): Kapalı',
        doubleSideOnBtn: 'Çift Yüzey (İç Boşluk Gizle): Açık',
        doubleSideTitle:
          'Açıldığında orijinal PBR materyalleri çift taraflı (THREE.DoubleSide) çizer ve .glb dışa aktarımına doubleSided: true yazar; kapatıldığında orijinal materyal yönünü geri yükler',
        heatmapBoneLabel: (name) => `Kemik: ${name}`,
        noSkinnedMeshNote: 'Sahnede SkinnedMesh yok (ağırlık incelemek/onarmak için bir karakter modeli yükleyin).',
        diagCrossBleedLabel: 'Çapraz Bulaşma',
        diagCrossBleedClean: '0 köşe ✓',
        diagCrossBleedDetail: (tot, ta, lr) => `${tot} köşe (Gövde↔Kol: ${ta} | Sol↔Sağ: ${lr})`,
        diagStretchLabel: 'Gerilme (>2.2x)',
        diagStretchClean: '0 üçgen ✓',
        diagStretchDetail: (tris, pair) => (pair ? `${tris} üçgen (${pair})` : `${tris} üçgen`),
        diagSeamHoleLabel: 'Dikiş & Delikler',
        diagSeamHoleClean: '0 açık dikiş • 0 delik ✓',
        diagSeamHoleDetail: (seams, holes) => `${seams} dikiş k • ${holes} delik`,
        diagTopologyClean: 'Topoloji: Ayrık uzuv yüzeyi temiz ✓',
        diagTopologyBridgeWarning: (tris) =>
          `Koltuk altı / kol–gövde arası fiziksel mesh kaynaması tespit edildi (${tris} üçgen); kesin çözüm için ayrık kollu T-Pose mesh gerekir.`,
        seamHoleSectionLabel: '3B Dikiş Kilidi, Delik Yama & Yüzey Cilası',
        lockSeamsAndFillBtn: 'Dikiş Kilitle & Delik Yama',
        lockSeamsAndFillTitle:
          'Çakışık 3B dikiş köşelerinin ağırlıklarını (≤1e-4) birebir eşitle ve açık sınır deliklerini (≤64 kenar) çevre UV/normal/skin ağırlığıyla kalıcı olarak yama (.glb çıktısına işlenir)',
        syncSeamsOnlyBtn: 'Dikiş Yırtığını Kilitle',
        syncSeamsOnlyTitle:
          'Seam Weight Sync: Aynı 3B rest-pose koordinatındaki (≤1e-4) bölünmüş UV/materyal köşelerinin skinIndex ve skinWeight değerlerini top-4 ortalama ile birebir eşitle',
        fillHolesOnlyBtn: 'Açık Delikleri Yama',
        fillHolesOnlyTitle:
          '3B Hole Fill: Tek üçgene ait açık sınır kenarlarından kapalı delik halkalarını (≤64 kenar) bulup çevre UV, normal ve skin ağırlıklarıyla yama',
        polishSeamsBtn: 'Dikiş İzlerini Cilala (Yüzey Pürüzsüzleştir)',
        polishSeamsTitle:
          'Bölünmüş dikiş köşelerinin normallerini açı korumalı (< 65° yumuşak, ≥ 65° keskin kenar korumalı) birleştir ve dikiş/yama çevresine UV bozmadan 2 iterasyon hacim korumalı Taubin yüzey cilası (λ=0.35, μ=-0.37) uygula',
        cleanBleedBtn: 'Çapraz Bulaşmayı Temizle',
        cleanBleedTitle: 'Sol/Sağ uzuvları ve Gövde↔Önkol/El/uzak-ÜstKol ağırlık bulaşmalarını temizleyip top-4 toplamını 1.0 olarak normalize et',
        smoothScopeLabel: 'Yumuşatma Kapsamı',
        scopeShoulderArmpit: 'Omuz & Koltuk Altı',
        scopeSelectedBone: 'Seçili Kemik Çevresi',
        scopeWholeModel: 'Tüm Model',
        smoothIterLabel: 'Yineleme (Iterations)',
        smoothStrengthLabel: 'Şiddet (Strength)',
        smoothBtn: 'Ağırlıkları Yumuşat (Smooth)',
        smoothTitle: 'Aynı 3B konumdaki (≤1e-5) bölünmüş UV köşelerini ortak düğümde kaynaştırarak dikiş yırtmadan Laplacian ağırlık yumuşatma uygular',
        undoBtn: (n) => (n > 0 ? `Geri Al (${n})` : 'Geri Al'),
        undoTitle: 'Son ağırlık, dikiş, delik veya yüzey cilalama işlemini geri al',
        restoreOrigBtn: 'Orijinal Ağırlığa Dön',
        restoreOrigTitle: 'Karakterin ilk yüklendiği orijinal geometri, normal, skinIndex ve skinWeight tamponlarını geri yükle',
      },

      export: {
        outputType: 'Çıktı Tipi',
        animOnly: 'Sadece Anim',
        animOnlyTitle: 'Yalnızca kemik hiyerarşisi + bake edilmiş animasyon klibini dışa aktar (Hafif dosya)',
        charAndAnim: 'Karakter + Anim',
        charAndAnimTitle: 'Onarılmış skin ağırlıklı ve PBR dokulu 3D karakter + bake edilmiş animasyon klibini tek .glb olarak dışa aktar',
        charOnly: 'Sadece Karakter (Onarılmış)',
        charOnlyTitle: 'Ağırlıkları temizlenmiş/yumuşatılmış karakter modelini orijinal PBR materyalleriyle temel .glb olarak dışa aktar',
        optimizeToggle: 'Optimize .glb',
        optimizeTitle:
          'Opak dokuları JPEG (q=0.85), şeffaf dokuları boyutlandırılmış PNG olarak paketler, glTF 2.0 skin tamponlarını sıkıştırır ve gereksiz ara keyframe’leri (<0.0005 hata) budar; canlı sahne dokularına asla dokunmaz',
        texOriginal: 'Orijinal',
        texLimitTitle: 'Dışa aktarılan .glb klonu üzerindeki maksimum doku çözünürlüğü (canlı sahne dokuları değişmez)',
        downloadGlbBtn: 'Düzeltilmiş .glb İndir',
        downloadGlbTitle: 'Global + Keyframe katmanlarının birleşimini, Hips Y/Yaw ayarını ve In-Place kilidini bake edip .glb indir',
        bakingProgress: 'Bake & .glb Hazırlanıyor...',
        copyJsonBtn: 'Ofset JSON Kopyala',
        copyJsonTitle: 'Global ve Keyframe ofset haritalarını birlikte temiz JSON olarak kopyala',
      },
    },

    toasts: {
      dropValidChar: 'Lütfen .glb veya .fbx uzantılı bir karakter dosyası bırakın.',
      scannedCount: (n) => `${n} yerel .glb / .fbx dosyası tarandı.`,
      scanFailed: 'Yerel klasör taraması başarısız oldu.',
      charLoadFailed: (name) => `Karakter yüklenemedi: ${name}`,
      onlyGlbFbxChar: 'Yalnızca .glb veya .fbx karakter dosyaları desteklenir.',
      charLoaded: (name) => `Aktif karakter yüklendi: ${name}`,
      noGlbFbxFound: 'Seçilen dosyalar arasında .glb veya .fbx bulunamadı.',
      noAnimLoadedAsChar: (name) => `${name} içinde animasyon yok — Aktif Karakter olarak yüklendi.`,
      singleFileLoaded: (name, c) => `${name} yüklendi (${c} klip)`,
      multiFilesAdded: (n) => `${n} dosya listeye eklendi.`,
      fileReadFailed: (name) => `Dosya okunamadı: ${name}`,
      noKeyframesYet: 'Zaman çizelgesinde henüz kayıtlı keyframe (◆) yok.',
      selectAnimBeforeCopy: 'Kopyalamak için önce bir animasyon seçin.',
      copiedPrefix: (txt) => `Kopyalandı: ${txt}`,
      selectAnimBeforeExport: 'Dışa aktarmak için önce bir animasyon klibi seçin.',
      selectCharBeforeExport: 'Dışa aktarmak için önce bir 3D karakter modeli yükleyin.',
      bakedAndDownloaded: (name, sizeLabel, savingsNote) =>
        savingsNote
          ? `Bake edildi & indirildi: ${name} (${sizeLabel} • ${savingsNote})`
          : `Bake edildi & indirildi: ${name} (${sizeLabel})`,
      exportFailed: 'GLB dışa aktarma sırasında bir hata oluştu.',
      noModifiedOffsets: 'Henüz değiştirilmiş bir kemik veya kök ofseti yok.',
      copiedOffsetsJson: (n) => `${n} kemik/kök ofseti JSON olarak panoya kopyalandı.`,
      crossBleedCleaned: (n) => `${n} köşede çapraz ağırlık bulaşması temizlendi (sum = 1.0 normalize edildi).`,
      crossBleedAlreadyClean: 'Çapraz ağırlık bulaşması bulunamadı ✓',
      weightsSmoothed: (nodes, verts) => `${nodes} kaynaşmış düğüm (${verts} UV dikiş korumalı köşe) yumuşatıldı.`,
      seamsLocked: (verts, clusters) =>
        `${clusters} dikiş noktasında ${verts} bölünmüş dikiş köşesi birebir kilitlendi (top-4 normalize).`,
      seamsAlreadyLocked: (tot) => `Tüm ${tot} UV/materyal dikiş köşesi zaten birebir kilitli ✓`,
      holesFilled: (holes, tris) =>
        `${holes} açık 3B delik yamandı (+${tris} yeni üçgen; kenar UV ve skin ağırlıkları enterpole edildi).`,
      noFillableHoles: 'Yamalanacak açık 3B delik (≤64 kenar) bulunamadı — mesh yüzeyi kapalı ✓',
      seamsAndHolesRepaired: (seams, holes, tris) =>
        `${seams} dikiş köşesi kilitlendi, ${holes} açık delik (+${tris} üçgen) yamandı.`,
      seamsAndHolesAlreadyClean: 'Tüm dikişler zaten kilitli ve yamalanacak açık 3B delik (≤64 kenar) yok ✓',
      seamsPolished: (normals, relaxed, sharp) =>
        `${normals} dikiş normali birleştirildi ve ${relaxed} köşe Taubin ile cilalandı (${sharp} keskin kenar ≥65° korundu).`,
      seamsAlreadyPolished: 'Cilalanacak bölünmüş dikiş veya yama köşesi bulunamadı ✓',
      doubleSideEnabledToast: 'Çift Yüzey (DoubleSide) aktif edildi (.glb çıktısına doubleSided: true yazılır).',
      doubleSideRestoredToast: 'Materyallerin orijinal tek/çift yüzey ayarı geri yüklendi.',
      weightsUndone: 'Son ağırlık / mesh onarım işlemi geri alındı.',
      weightsRestoredOrig: 'Karakterin orijinal geometrisi, normalleri ve skin ağırlıkları geri yüklendi.',
      propLoaded: (name, hasSaddle, clips) =>
        `Referans prop yüklendi: ${name}${hasSaddle ? ' • saddle_anchor ✓' : ''}${clips > 0 ? ` • ${clips} anim` : ''} (dışa aktarılmaz)`,
      propLoadFailed: (name) => `Referans prop yüklenemedi: ${name}`,
      propOnlyGlbGltf: 'Referans prop için lütfen .glb veya .gltf dosyası seçin.',
      propRemoved: 'Referans prop sahneden kaldırıldı.',
      propSaddleAligned: (anchor, x, y, z) =>
        `${anchor} karakter pelvisi altına hizalandı → Prop (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`,
      propNoSaddleAnchor: 'Yüklenen prop içinde "saddle_anchor" düğümü bulunamadı.',
      propLoadFirst: 'Önce bir referans prop (.glb / .gltf) yükleyin.',
      propLoadCharFirst: 'saddle_anchor hizalaması için önce bir karakter modeli yükleyin.',
    },
  },
};

function readInitialLanguage(): LanguageCode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
      if (saved === 'en' || saved === 'tr') {
        return saved;
      }
    }
  } catch {
    // Ignore storage restriction errors
  }
  // Open-source default for first-time visitors
  return 'en';
}

class I18nStore {
  private currentLang: LanguageCode = readInitialLanguage();
  private readonly listeners = new Set<(lang: LanguageCode) => void>();

  constructor() {
    this.syncDocumentMeta();
  }

  public getLang(): LanguageCode {
    return this.currentLang;
  }

  public t(): TranslationSchema {
    return TRANSLATIONS[this.currentLang];
  }

  public formatFriendlyBoneLabel(key: string, rawName: string): string {
    const friendly = TRANSLATIONS[this.currentLang].fixer.friendlyBones[key];
    return friendly ? `${friendly} [${rawName}]` : rawName;
  }

  public setLang(lang: LanguageCode): void {
    if (lang !== 'en' && lang !== 'tr') return;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(LANG_STORAGE_KEY, lang);
      }
    } catch {
      // Ignore storage errors
    }
    if (this.currentLang === lang) return;
    this.currentLang = lang;
    this.syncDocumentMeta();
    this.listeners.forEach((cb) => cb(lang));
  }

  public subscribe(cb: (lang: LanguageCode) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private syncDocumentMeta(): void {
    if (typeof document !== 'undefined') {
      if (document.documentElement) {
        document.documentElement.lang = this.currentLang;
      }
      document.title = TRANSLATIONS[this.currentLang].pageTitle;
    }
  }
}

export const i18n = new I18nStore();
