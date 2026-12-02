/**
 * Artone v3 — Main Application
 * 
 * 統合アプリケーションシェル
 * - モジュール統合
 * - レイアウト管理
 * - ショートカット
 * - テーマ
 * 
 * @version 3.0.0
 */

import { color } from './design-system';
import { createLogger } from './logger';
import { t } from '../i18n/i18n-manager';
import { requestPersistentStorage } from './storage-persistence';
import { MagneticTimeline, serializeTimelineState, deserializeTimelineState, type SerializedTimelineState } from '../timeline/magnetic-timeline';
import { TextBasedEditor } from '../timeline/text-based-editing';
import { MarkerManager } from '../timeline/marker-manager';
import { MultiCamEditor } from '../timeline/multicam-editor';
import { ColorGradingEngine } from '../color/grading-engine';
import { AudioEngine } from '../audio/audio-engine';
import { RenderBackend } from '../render/render-backend';
import { VideoPipeline } from '../core/webcodecs-pipeline';
import { planFileProcessing, resolveRoutingCodec } from '../core/codec-router';
import { ExportEngine } from '../export/export-engine';
import { containerForPreset } from '../export/export-container';
import { toTimelineTracks } from './timeline-bridge';
import type { ExportContainer } from '../export/export-container';
import { decideExportSource, explainExportSourceFailure } from '../export/export-source';
import type { ExportSourceDecision } from '../export/export-source';
import type { ExportConfig } from '../export/export-engine';
import { AIEffectsEngine } from '../ai/ai-effects-engine';
import { PluginManager } from '../plugins/plugin-manager';
import { ProjectManager } from '../project/project-manager';
import { MediaBrowser, type MediaItem } from '../media/media-browser';
import { CollaborationEngine } from '../collab/collaboration-engine';
// Session 56: 30%改善モジュール
import { HistoryManager } from '../undo/history-manager';
import { ScopesManager } from '../scopes/video-scopes';
import { PerformanceMonitor, AutoQualityAdjuster } from '../perf/performance-monitor';
import { RecoveryManager, type RecoveryData } from '../recovery/recovery-manager';
import { ProxyWorkflow } from '../media/proxy-workflow';
import { KeyframeAnimator } from '../animation/keyframe-animator';
import { MotionGraphicsEngine } from '../animation/motion-graphics';
import { CaptionManager, captionFormatFromFileName } from '../captions/caption-manager';
import { ShortcutManager } from './shortcut-manager';

// ============================================================
// Types
// ============================================================

const log = createLogger('Main');

export interface AppConfig {
  theme: 'dark' | 'light';
  accentColor: string;
  autoSave: boolean;
  autoSaveInterval: number;
  hardwareAcceleration: boolean;
  proxyEditing: boolean;
  defaultFps: number;
  defaultResolution: { width: number; height: number };
}

export type PanelId = 
  | 'media' | 'timeline' | 'preview' | 'inspector'
  | 'effects' | 'color' | 'audio' | 'text' | 'ai';

export interface LayoutConfig {
  panels: Array<{
    id: PanelId;
    visible: boolean;
    position: 'left' | 'center' | 'right' | 'bottom';
    size: number;
  }>;
}

// ============================================================
// Default Config
// ============================================================

const DEFAULT_CONFIG: AppConfig = {
  theme: 'dark',
  accentColor: color.brand,
  autoSave: true,
  autoSaveInterval: 30000,
  hardwareAcceleration: true,
  proxyEditing: false,
  defaultFps: 30,
  defaultResolution: { width: 1920, height: 1080 }
};


// ============================================================
// Artone Application
// ============================================================


// ============================================================
// Types
// ============================================================

export class ArtoneApp {
  // Core engines
  public timeline: MagneticTimeline;
  public textEditor: TextBasedEditor;
  public multiCam: MultiCamEditor;
  public colorGrading: ColorGradingEngine;
  public audio: AudioEngine;
  public render: RenderBackend;
  public video: VideoPipeline;
  public export: ExportEngine;
  public ai: AIEffectsEngine;
  public plugins: PluginManager;
  public project: ProjectManager;
  public media: MediaBrowser;
  public collab: CollaborationEngine;
  // Session 56: 30%改善モジュール
  public history: HistoryManager;
  public scopes: ScopesManager;
  public perf: PerformanceMonitor;
  public autoQuality: AutoQualityAdjuster;
  public recovery: RecoveryManager;
  public proxy: ProxyWorkflow;
  public keyframes: KeyframeAnimator;
  public motionGfx: MotionGraphicsEngine;
  public captions: CaptionManager;
  public markers: MarkerManager;
  public shortcuts: ShortcutManager;

  // State
  public readonly config: AppConfig;
  /** Optional event emitter hook wired up by the host (React layer). When unset, emits are no-ops. */
  public emit?: (event: string, payload?: unknown) => void;
  private isPlaying = false;
  private playbackFrame = 0;
  private animationId: number | null = null;
  /** Wall-clock time (performance.now()) when play() was last called, for drift-free frame advance. */
  private playbackStartWallTime = 0;
  /** Timeline frame at the moment play() was called, so elapsed wall-time maps to the right frame. */
  private playbackStartFrame = 0;
  /** Unsubscribes from RecoveryManager status changes; set in initialize(), torn down in dispose(). */
  private recoveryStatusUnsubscribe: (() => void) | null = null;

  // Crash snapshots (error / unhandledrejection / beforeunload) and the periodic
  // auto-save timer are owned by RecoveryManager (transactional IndexedDB). The
  // only event RecoveryManager does not cover is tab-hide, so we keep a single
  // named handler here that snapshots when the page becomes hidden. Named so it
  // can be removed in dispose() without leaking a closure that pins the instance.
  private readonly _onVisibilityChange = (): void => {
    if (!document.hidden) return;
    const proj = this.project.getCurrentProject();
    void this.recovery.saveSnapshot('auto', proj?.id, proj?.name, this.buildRecoveryData());
  };

  constructor(config: Partial<AppConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };

    // Initialize engines
    this.timeline = new MagneticTimeline();
    this.textEditor = new TextBasedEditor();
    this.multiCam = new MultiCamEditor();
    this.colorGrading = new ColorGradingEngine();
    this.audio = new AudioEngine();
    this.render = new RenderBackend({
      maxHotFrames: 300,
      maxWarmFrames: 900,
      sinkFrames: [0],
    });
    this.video = new VideoPipeline();
    this.export = new ExportEngine();
    this.ai = new AIEffectsEngine();
    this.plugins = new PluginManager();
    this.project = new ProjectManager();
    this.media = new MediaBrowser();
    this.collab = new CollaborationEngine();
    // Session 56: 30%改善モジュール
    this.history = new HistoryManager({ autoPersist: true });
    this.scopes = new ScopesManager();
    this.perf = new PerformanceMonitor({ fpsTarget: this.config.defaultFps });
    this.autoQuality = new AutoQualityAdjuster(this.perf);
    this.recovery = new RecoveryManager({ autoSaveInterval: this.config.autoSaveInterval });
    this.proxy = new ProxyWorkflow();
    this.keyframes = new KeyframeAnimator();
    this.motionGfx = new MotionGraphicsEngine();
    this.captions = new CaptionManager();
    this.markers = new MarkerManager();
    this.shortcuts = new ShortcutManager();
  }

  // ============================================================
  // Initialization
  // ============================================================

  async init(_container: HTMLElement): Promise<void> {
    const errors: Array<{ module: string; error: unknown }> = [];

    // Request persistent storage FIRST so the upcoming IndexedDB writes
    // (project / recovery / proxies) land in a bucket protected from
    // eviction. Best-effort only — never blocks editor startup.
    try {
      const persist = await requestPersistentStorage();
      if (persist.supported && !persist.persisted) {
        log.warn('Persistent storage not granted — project data may be evicted under disk pressure');
      }
    } catch (e) {
      errors.push({ module: 'storage-persistence', error: e });
    }

    // Open the recovery IndexedDB (sets up crash detection) BEFORE checking for
    // a previous session's snapshot — checkRecovery() reads from it.
    try {
      await this.recovery.init();
    } catch (e) {
      errors.push({ module: 'recovery-init', error: e });
    }

    // Check for crash recovery
    try {
      await this.checkRecovery();
    } catch (e) {
      errors.push({ module: 'recovery', error: e });
    }

    // Initialize engines (部分失敗でも続行 — エディタは開ける)
    try { await this.project.init(); } catch (e) { errors.push({ module: 'project', error: e }); }
    // 素材の復元はプロジェクト DB を開いた後。復旧したタイムラインが参照する
    // 素材をライブラリへ戻す (失敗しても編集は開始できる)。
    try { await this.restorePersistedMedia(); } catch (e) { errors.push({ module: 'media-restore', error: e }); }
    try { await this.audio.init(); } catch (e) { errors.push({ module: 'audio', error: e }); }

    // Initialize GPU profiling (オプショナル — WebGPU バックエンド時のみ)
    try {
      // RenderBackend が WebGPU を選択している場合のみ GPU プロファイリング有効
      if (this.render.getActiveBackend?.() === 'webgpu') {
        // GPU profiling は将来の RenderBackend.getDevice() で対応
      }
    } catch (e) {
      errors.push({ module: 'gpu', error: e });
    }

    // Enable default scopes
    try {
      this.scopes.enable('waveform');
      this.scopes.enable('histogram');
    } catch (e) {
      errors.push({ module: 'scopes', error: e });
    }

    // Setup keyboard shortcuts
    this.setupKeyboardShortcuts();

    // Setup auto-save & recovery
    try {
      this.setupAutoSave();
      this.setupCrashRecovery();
    } catch (e) {
      errors.push({ module: 'autosave', error: e });
    }

    // UI rendering is now handled by React (entry.tsx → shell.tsx)
    // Emit ready event for the React layer

    // 初期化結果をイベントで通知 (UI が表示可能)
    if (errors.length > 0) {
      const formatted = errors.map((e) => `${e.module}: ${(e.error as Error)?.message ?? e.error}`);
      log.warn(`init completed with ${errors.length} error(s):`, formatted);
      this.emit?.('init:partial', { errors: formatted });
    }
  }

  private setupKeyboardShortcuts(): void {
    const sm = this.shortcuts;
    const tl = this.timeline;

    // REGRESSION fix: ShortcutManager.activeContext defaults to 'global',
    // and nothing ever called setContext() anywhere in the app -- every
    // shortcut registered with context:'timeline' (split, in/out points,
    // zoom, markers, tools, snap-toggle -- the large majority of non-global
    // shortcuts) was permanently unreachable, even though its callback was
    // correctly registered. This app has a single, always-active editing
    // surface (no separate per-panel focus tracking), so the timeline
    // context is the natural default to activate at startup.
    sm.setContext('timeline');

    sm.registerCallback('play',         () => this.togglePlayback());
    sm.registerCallback('stop',         () => this.pause());
    sm.registerCallback('frameForward', () => tl.stepFrame(true));
    sm.registerCallback('frameBack',    () => tl.stepFrame(false));
    // step 10 frames: call stepFrame 10 times (no bulk API)
    sm.registerCallback('forward10', () => { for (let i = 0; i < 10; i++) tl.stepFrame(true); });
    sm.registerCallback('back10',    () => { for (let i = 0; i < 10; i++) tl.stepFrame(false); });
    sm.registerCallback('jklJ',         () => tl.jklControl('j'));
    sm.registerCallback('jklK',         () => tl.jklControl('k'));
    sm.registerCallback('jklL',         () => tl.jklControl('l'));
    sm.registerCallback('goToStart',    () => tl.setPlayhead(0));
    sm.registerCallback('goToEnd',      () => {
      const allClips = Array.from(tl.getState().clips.values());
      const end = allClips.reduce((m, c) => Math.max(m, c.startTime + c.duration), 0);
      tl.setPlayhead(end);
    });
    sm.registerCallback('undo',         () => this.history.undo());
    sm.registerCallback('redo',         () => this.history.redo());
    // All structural edits go through history (CLAUDE.md: クリップ操作は全て Command Pattern 経由).
    sm.registerCallback('split',        () => this.splitAtPlayhead());
    sm.registerCallback('delete',       () => { const c = tl.deleteSelectedCommand(); if (c) this.history.execute(c); });
    sm.registerCallback('rippleDelete', () => { const c = tl.deleteSelectedCommand(); if (c) this.history.execute(c); });
    sm.registerCallback('lift',         () => { const c = tl.liftCommand();    if (c) this.history.execute(c); });
    sm.registerCallback('extract',      () => { const c = tl.extractCommand(); if (c) this.history.execute(c); });
    sm.registerCallback('selectAll',    () => tl.selectRange(0, Infinity));
    sm.registerCallback('deselect',     () => tl.deselectAll());
    sm.registerCallback('setInPoint',   () => tl.setInPoint());
    sm.registerCallback('setOutPoint',  () => tl.setOutPoint());
    sm.registerCallback('save',         () => this.save());
    sm.registerCallback('saveAs',       () => this.emit?.('saveAs'));
    sm.registerCallback('export',       () => this.emit?.('showExport'));
    sm.registerCallback('import',       () => this.emit?.('showImport'));
    sm.registerCallback('newProject',   () => this.emit?.('newProject'));
    sm.registerCallback('open',         () => this.emit?.('openProject'));
    sm.registerCallback('fullscreen',   () => this.emit?.('toggleFullscreen'));
    sm.registerCallback('toggleTimeline',  () => this.emit?.('togglePanel', 'timeline'));
    sm.registerCallback('toggleMedia',     () => this.emit?.('togglePanel', 'media'));
    sm.registerCallback('toggleInspector', () => this.emit?.('togglePanel', 'inspector'));
    sm.registerCallback('toggleEffects',   () => this.emit?.('togglePanel', 'effects'));
    sm.registerCallback('zoomIn',  () => this.emit?.('zoomTimeline', 1.25));
    sm.registerCallback('zoomOut', () => this.emit?.('zoomTimeline', 0.8));
    sm.registerCallback('zoomFit', () => this.emit?.('zoomTimelineFit'));
    sm.registerCallback('addMarker',  () => this.emit?.('addMarker'));
    sm.registerCallback('nextMarker', () => this.emit?.('nextMarker'));
    sm.registerCallback('prevMarker', () => this.emit?.('prevMarker'));
    sm.registerCallback('snapToggle', () => this.emit?.('toggleSnap'));
    // Multi-cam camera switches: delegate to React layer with angle index
    for (let i = 1; i <= 9; i++) {
      sm.registerCallback(`cam${i}`, () => this.emit?.('switchCamera', i - 1));
    }
  }

  // ============================================================
  // Playback
  // ============================================================

  togglePlayback(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  play(): void {
    this.isPlaying = true;
    // Record the wall-clock origin and the frame we're starting from so the RAF
    // loop can derive the correct frame index without accumulating delta-error.
    this.playbackStartWallTime = performance.now();
    this.playbackStartFrame = this.playbackFrame;
    this.timeline.play();
    this.startPlaybackLoop();
  }

  pause(): void {
    this.isPlaying = false;
    this.timeline.pause();
    this.stopPlaybackLoop();
  }

  private startPlaybackLoop(): void {
    const fps = this.config.defaultFps;

    const loop = (currentTime: number) => {
      if (!this.isPlaying) return;

      this.perf.beginFrame();

      // Derive the current frame from wall-clock elapsed time so we don't
      // accumulate per-RAF rounding error (the old delta-based approach drifted).
      const elapsedSec = (currentTime - this.playbackStartWallTime) / 1000;
      const newFrame = this.playbackStartFrame + Math.floor(elapsedSec * fps);

      if (newFrame !== this.playbackFrame) {
        this.playbackFrame = newFrame;
        const timeSec = newFrame / fps;
        this.timeline.setPlayhead(timeSec);
        this.emit?.('playhead', { frame: newFrame, time: timeSec });

        this.perf.markPhase('timeline');
        this.renderPreviewFrame();

        this.autoQuality.update();
      }

      this.perf.endFrame();
      this.animationId = requestAnimationFrame(loop);
    };

    this.animationId = requestAnimationFrame(loop);
  }

  private stopPlaybackLoop(): void {
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
  }

  private async renderPreviewFrame(): Promise<void> {
    this.perf.markPhase('render');
    // Would render the current frame based on timeline state
    
    // Update video scopes
    const currentFrame = await this.getCurrentVideoFrame();
    if (currentFrame) {
      this.perf.markPhase('scopes');
      this.scopes.analyze(currentFrame);
    }
  }

  private async getCurrentVideoFrame(): Promise<VideoFrame | null> {
    // Get current frame from timeline for scope analysis
    return null; // Implemented in actual video pipeline
  }

  // ============================================================
  // Edit Operations
  // ============================================================

  splitAtPlayhead(): void {
    const { playhead } = this.timeline.getState();
    for (const clip of this.timeline.getClipsAtTime(playhead)) {
      if (!clip.locked) {
        const cmd = this.timeline.splitClipCommand(clip.id, playhead);
        if (cmd) this.history.execute(cmd);
      }
    }
  }


  // Stats
  // ============================================================

  getStats(): {
    version: string;
    modules: number;
    mediaItems: number;
    projectName: string;
    performance: ReturnType<PerformanceMonitor['getMetrics']>;
    historyStats: ReturnType<HistoryManager['getStats']>;
  } {
    return {
      version: '3.0.0',
      modules: 17, // Updated count
      mediaItems: this.media.getStats().totalItems,
      projectName: this.project.getCurrentProject()?.name || 'None',
      performance: this.perf.getMetrics(),
      historyStats: this.history.getStats()
    };
  }

  // ============================================================
  // Auto-Save & Recovery
  // ============================================================

  private setupAutoSave(): void {
    if (!this.config.autoSave) return;

    // Delegate the periodic auto-save AND crash snapshots to RecoveryManager,
    // which persists to a transactional IndexedDB store (checksum-verified,
    // multi-snapshot, capacity-bounded) — far more robust than localStorage.
    const proj = this.project.getCurrentProject();
    this.recovery.startAutoSave(
      () => this.buildRecoveryData(),
      proj?.id ?? 'untitled',
      proj?.name ?? 'Untitled',
    );
  }

  private setupCrashRecovery(): void {
    // error / unhandledrejection / beforeunload crash snapshots are installed by
    // RecoveryManager.init() → setupCrashDetection(). Tab-hide is the only case
    // it does not cover, so we attach just that here (named handler for cleanup).
    document.addEventListener('visibilitychange', this._onVisibilityChange);
  }

  /**
   * Build the recovery payload from live engine state.
   *
   * The authoritative timeline lives in `timeline` as a serialized form (Maps →
   * entries, Set → array) so the IndexedDB JSON round-trip cannot silently
   * flatten it to `{}`. The typed clip/track/selection arrays mirror that data
   * in a self-describing shape for inspection and forward compatibility.
   */
  private buildRecoveryData(): RecoveryData {
    const state = this.timeline.getState();
    return {
      timeline: serializeTimelineState(state),
      clips: [...state.clips.values()],
      tracks: [...state.tracks.values()],
      // No effect state source exists yet: Clip carries no effects field and
      // no effect registry is wired into the app, so there is nothing to
      // capture here (tracked as a separate integration gap).
      effects: [],
      markers: this.markers.getAllMarkers(),
      playhead: this.playbackFrame,
      selection: [...state.selection],
      historyPosition: this.history.getPosition(),
      settings: { fps: this.config.defaultFps },
    };
  }

  private async checkRecovery(): Promise<void> {
    try {
      const snapshot = await this.recovery.getLatestSnapshot();
      if (!snapshot) return;

      // REGRESSION fix: this used to hardcode a 1-hour cutoff, independent of
      // RecoveryManager's actual retention window (config.maxAge, 7 days by
      // default). A snapshot 3 hours old is still very much alive in
      // IndexedDB (enforceLimit() only purges past maxAge) but this check
      // silently stopped offering it to the user well before it was ever
      // actually deleted -- valid recovery data the user could still restore
      // was simply never surfaced. Use the manager's real retention window.
      if (Date.now() - snapshot.timestamp > this.recovery.getMaxAge()) return;

      const shouldRecover = await this.showRecoveryDialog(snapshot.timestamp);
      if (!shouldRecover) return;

      const data = await this.recovery.restoreSnapshot(snapshot.id);
      if (data) await this.restoreFromRecovery(data, snapshot.projectId);
    } catch (e) {
      log.warn('Recovery check failed:', e);
    }
  }

  private async showRecoveryDialog(timestamp: number): Promise<boolean> {
    const time = new Date(timestamp).toLocaleTimeString();
    return confirm(t('recovery.restorePrompt', { time }));
  }

  private async restoreFromRecovery(data: RecoveryData, projectId?: string): Promise<void> {
    if (projectId && projectId !== 'unknown') {
      try {
        await this.openProject(projectId);
      } catch (e) {
        // The project may have been deleted since the snapshot — keep the
        // recovered playhead/timeline rather than aborting the whole restore.
        log.warn('Recovery: failed to reopen project', e);
      }
    }

    // data.timeline is `unknown` (RecoveryData crosses an IndexedDB/JSON trust
    // boundary) — deserializeTimelineState() is defensive against missing or
    // malformed fields, so an untyped cast here is safe. Previously only
    // data.playhead was restored and this call was missing entirely, silently
    // discarding every recovered track/clip/selection.
    this.timeline.loadState(
      deserializeTimelineState(data.timeline as Partial<SerializedTimelineState> | null | undefined)
    );

    // importJSON() validates the payload is an array and normalizes each
    // entry's tags/metadata (defensive against corrupt snapshots). Restore
    // happens on a freshly constructed MarkerManager, so its additive
    // semantics are correct here; regenerated marker ids are acceptable
    // because nothing external references marker ids across a reload.
    if (Array.isArray(data.markers) && data.markers.length > 0) {
      this.markers.importJSON(JSON.stringify(data.markers));
    }

    if (typeof data.playhead === 'number') {
      this.playbackFrame = data.playhead;
      this.timeline.setPlayhead(data.playhead);
    }

    // Recovery restore complete — emit event for UI notification
  }

  // ============================================================
  // Context API (engine-context.tsx が呼ぶ薄いファサード)
  // ============================================================

  /** DOM 不要の初期化。React Context 用。 */
  async initialize(): Promise<void> {
    const errors: Array<{ module: string; error: unknown }> = [];
    try { await this.project.init?.(); } catch (e) { errors.push({ module: 'project', error: e }); }
    try { await this.audio.init?.(); } catch (e) { errors.push({ module: 'audio', error: e }); }
    // Open the recovery DB before checking for a prior snapshot or starting
    // auto-save — both depend on the IndexedDB connection being live.
    try { await this.recovery.init(); } catch (e) { errors.push({ module: 'recovery-init', error: e }); }
    try { await this.checkRecovery(); } catch (e) { errors.push({ module: 'recovery', error: e }); }
    // Missing here meant the ShortcutManager's document keydown listener was
    // live (its constructor wires it unconditionally) but `callbacks` stayed
    // empty forever — every J/K/L, split, in/out-point, marker, zoom, etc.
    // shortcut silently did nothing in the shipping React app (entry.tsx →
    // EngineProvider → ArtoneApp.initialize(), never the legacy init() path).
    try { this.setupKeyboardShortcuts(); } catch (e) { errors.push({ module: 'shortcuts', error: e }); }
    try { this.setupAutoSave(); this.setupCrashRecovery(); } catch (e) { errors.push({ module: 'autosave', error: e }); }
    if (errors.length > 0) {
      log.warn(`headless init: ${errors.length} error(s)`);
      this.emit?.('init:partial', { errors: errors.map((e) => `${e.module}: ${(e.error as Error)?.message ?? e.error}`) });
    }
    // REGRESSION fix: RecoveryManager.getStatus()/subscribe() existed but
    // nothing ever consumed them — if auto-save started failing every cycle
    // (e.g. IndexedDB quota exceeded) the user got zero indication that their
    // session was no longer crash-protected. Surface it the same way as any
    // other engine error.
    this.recoveryStatusUnsubscribe = this.recovery.subscribe((status) => {
      if (status === 'error') this.emit?.('recoveryError');
    });
  }

  getCurrentTime(): number {
    return this.timeline.getState().playhead;
  }

  getDuration(): number {
    return this.timeline.getTimelineDuration();
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  seek(time: number): void {
    const fps = this.config.defaultFps;
    this.playbackFrame = Math.floor(time * fps);
    this.timeline.setPlayhead(time);
    // Re-anchor the RAF scheduler so playback continues from the new position
    // without a jump when play() was active during the seek.
    if (this.isPlaying) {
      this.playbackStartWallTime = performance.now();
      this.playbackStartFrame = this.playbackFrame;
    }
    this.emit?.('playhead', { frame: this.playbackFrame, time });
  }

  async save(): Promise<void> {
    // CaptionManager is the editing-time owner of subtitle state, while
    // ProjectManager owns persistence. Synchronize immediately before the save
    // so an imported/edited caption track cannot silently vanish on reload.
    this.project.updateCaptions(this.captions.serializeTracks());
    await this.project.saveProject?.();
  }

  /**
   * Open a project and restore caption tracks into the live CaptionManager.
   * Timeline/media restoration have separate recovery/import paths; this method
   * is the caption-aware project-open boundary for product code.
   */
  async openProject(projectId: string): Promise<boolean> {
    const project = await this.project.openProject(projectId);
    if (!project) return false;
    this.captions.restoreTracks(project.captions);
    return true;
  }

  undo(): void {
    this.history.undo();
  }

  redo(): void {
    this.history.redo();
  }

  /**
   * Import a user-selected file through the product routing boundary.
   * Caption sidecar files go to CaptionManager; all other files keep the
   * existing media import path.
   */
  async importFile(file: File): Promise<void> {
    if (captionFormatFromFileName(file.name)) {
      return this.importCaption(file);
    }
    return this.importMedia(file);
  }

  async importMedia(file: File): Promise<void> {
    if (!this.media.importFiles) {
      throw new Error(`Media import not available — MediaBrowser.importFiles is undefined`);
    }

    // importFiles は未対応/失敗ファイルを握りつぶして空配列を返すため、
    // 1件も取り込めなければ呼び出し側にエラーを伝播する (silent failure 防止)。
    const imported = await this.media.importFiles([file]);
    if (imported.length === 0) {
      throw new Error(`Import failed — "${file.name}" is unsupported or could not be processed`);
    }

    // コーデック処理経路を判定 (WebCodecs ネイティブ or FFmpeg WASM transcode)。
    //
    // 取り込み時にデマルチプレクサがコンテナから読んだ**実コーデック**を使う。
    // 以前は拡張子推測 (`.mov → prores`) を使っており、iPhone が標準で出力する
    // H.264 の .mov が実体のない FFmpeg 経路へ振られていた。
    // 判定を取り込み後に行うのは、既に抽出済みのメタデータを再利用してコンテナの
    // 二重パースを避けるため (この判定結果は現状ログ専用で、取り込み処理を
    // 分岐させていないため順序を入れ替えても挙動は変わらない)。
    // 素材の実体を IndexedDB へ残す。これが無いとリロードで blob URL が無効になり、
    // クラッシュ復旧でタイムラインが戻っても全クリップが「存在しない素材」を指す。
    // 保存に失敗しても取り込み自体は成立させる (編集は続けられる)。
    await this.persistImportedMedia(imported[0], file);

    const routingCodec = resolveRoutingCodec(imported[0]?.codec, file.name);
    const plan = await planFileProcessing(file.name, routingCodec);
    if (plan.route === 'ffmpeg-transcode') {
      log.info(`Import: ${file.name} → FFmpeg WASM transcode`, { reason: plan.reason });
    }
  }

  /**
   * Import an SRT/VTT subtitle file into CaptionManager.
   *
   * Subtitle files are caption data, not media assets: they must not pass
   * through MediaBrowser's video/audio/image probe path. The parser is the
   * existing CaptionManager implementation, so Mojika's standard SRT/VTT output
   * is consumed without any format-conversion layer.
   */
  async importCaption(file: File): Promise<void> {
    const format = captionFormatFromFileName(file.name);
    if (!format) {
      throw new Error(t('captions.importUnsupported', { name: file.name }));
    }

    const content = await file.text();
    const track = format === 'srt'
      ? this.captions.importSRT(content)
      : this.captions.importVTT(content);

    if (track.captions.length === 0) {
      // The parser skips malformed cues by design. If every cue was skipped,
      // keeping an empty track would look like a successful import while
      // discarding the user's file contents.
      this.captions.deleteTrack(track.id);
      throw new Error(t('captions.importNoCues', { name: file.name }));
    }

    this.captions.renameTrack(track.id, file.name);
    // Keep the project snapshot current immediately (not only at manual save)
    // so ProjectManager autosave cannot write a project that omits the import.
    this.project.updateCaptions(this.captions.serializeTracks());
    this.project.markDirty();
  }

  /**
   * 取り込んだ素材の実体を保存する (best-effort)。
   *
   * 保存できなくても取り込みは成功扱いにする — ストレージ枯渇や権限で保存に
   * 失敗しただけで編集を始められないのは過剰。失敗は警告として残す。
   */
  private async persistImportedMedia(item: MediaItem | undefined, file: File): Promise<void> {
    if (!item) return;
    try {
      await this.project.saveMediaBlob({
        id: item.id,
        name: item.name,
        type: item.type as 'video' | 'audio' | 'image',
        blob: file,
        meta: {
          duration: item.duration,
          width: item.width,
          height: item.height,
          fps: item.fps,
          rotation: item.rotation,
          codec: item.codec,
          sampleRate: item.sampleRate,
          channels: item.channels,
          thumbnail: item.thumbnail,
        },
      });
    } catch (e) {
      log.warn('Import: failed to persist media blob (editing continues)', e);
    }
  }

  /**
   * 保存済み素材をライブラリへ戻す (起動時)。
   *
   * **取り込み時の ID を保ったまま**復元することが要点で、ID が変わると
   * 復旧したタイムラインのクリップが指す `mediaId` と一致せず、素材があるのに
   * 「見つからない」状態になる。
   */
  private async restorePersistedMedia(): Promise<void> {
    const records = await this.project.listMediaBlobs();
    if (records.length === 0) return;
    const restored = this.media.restoreItems?.(records) ?? 0;
    if (restored > 0) log.info(`Restored ${restored} media item(s) from storage`);
  }

  async exportProject(preset?: string): Promise<void> {
    // 'youtube-1080p' は EXPORT_PRESETS に存在する有効な既定値。
    const presetId = preset ?? 'youtube-1080p';
    const exportPreset = this.export.getPresetById(presetId);
    if (!exportPreset) {
      throw new Error(`Export failed — unknown preset "${presetId}"`);
    }
    // 複数クリップを合成した「タイムライン書き出し」はレンダリング配線待ち。
    // ただし**取り込んだメディアをそのまま書き出す**ことはデコード不要の
    // コンテナ変換 (パケット階層) で今できるため、そちらを提供する。
    // 合成が要るケースだけ明示的に失敗させ、無音・無映像の空ファイルを黙って
    // 出すことは決してしない (silent data loss 防止)。
    const container = containerForPreset(exportPreset.config.format);
    if (!container) {
      throw new Error(
        `Export failed — "${exportPreset.config.format}" output is not supported by the media exporter yet (mp4/webm only).`
      );
    }

    // 単一クリップならコンテナ変換 (速く、区間指定もフレーム正確)。
    // 連結・前方の空白・変形が要るならフレームを組み立て直す。
    const decision = this.exportDecision();
    if (decision.kind === 'needs-rendering') {
      return this.exportRenderedTimeline(exportPreset.config, container);
    }

    const source = this.exportSourceMedia();
    if (!source?.file) {
      throw new Error('Export failed — the timeline clip has no backing file to export.');
    }

    const { exportMediaFile } = await import('../export/media-export');
    const result = await exportMediaFile(source.file, {
      format: container,
      // トリムされたクリップは、その区間だけを書き出す (素材まるごとではなく)。
      trim: source.trim,
      onProgress: (p) => this.emit?.('exportProgress', { progress: p }),
    });

    const base = source.name.replace(/\.[^.]+$/, '') || 'export';
    this.export.download(result.blob, `${base}.${container}`);
    if (result.discardedTracks.length > 0) {
      log.warn('Export completed with discarded tracks', { discardedTracks: result.discardedTracks });
    }
  }

  /**
   * 書き出し元のメディアを選ぶ。現状は取り込み済みの先頭 (単一クリップ書き出し)。
   * タイムライン合成が配線されたらここをタイムライン参照へ差し替える。
   */
  /** タイムラインから書き出し方針を決める (素材の尺はライブラリから引く)。 */
  private exportDecision(): ExportSourceDecision {
    const clips = [...this.timeline.getState().clips.values()];
    const items = this.media.getItems?.() ?? [];
    return decideExportSource(clips, (mediaId) => items.find((m) => m.id === mediaId)?.duration);
  }

  /**
   * 連結・前方の空白・変形を含むタイムラインを、フレームを組み立て直して書き出す。
   *
   * 素材を素通しできないケースは以前**明示的に失敗**させていた (編集と違うファイルを
   * 黙って出すより良い、という判断)。組み立て経路ができたので、失敗させる代わりに
   * 実際に編集どおりのファイルを出す。組み立てでも表現できないもの (クリップの
   * 重なり = 合成、音声付き素材) は renderTimeline が明示的に失敗させる。
   */
  private async exportRenderedTimeline(config: ExportConfig, container: ExportContainer): Promise<void> {
    const items = this.media.getItems?.() ?? [];
    const state = this.timeline.getState();

    // 重ね順はトラックの並びで決める。UI が表示している順 (toTimelineTracks —
    // 映像が先、次に音声) をそのまま使い、**上に表示されているトラックほど手前**に
    // なるよう反転する (編集ソフトの慣例)。並び規則を二重に持たないよう、UI と
    // 同じ関数から引く。
    const displayed = toTimelineTracks(state);
    const layerOf = new Map(displayed.map((track, index) => [track.id, displayed.length - 1 - index]));

    const renderClips = [...state.clips.values()].map((clip) => {
      const item = items.find((m) => m.id === clip.mediaId);
      if (!item?.file) {
        throw new Error(
          `Export failed — the timeline references media "${clip.mediaId}" that is no longer in the library.`
        );
      }
      return {
        source: item.file,
        startTime: clip.startTime,
        duration: clip.duration,
        mediaIn: clip.mediaIn,
        transform: clip.transform,
        layer: layerOf.get(clip.trackId) ?? 0,
      };
    });

    const { renderTimeline } = await import('../export/timeline-render');
    const result = await renderTimeline(renderClips, {
      width: config.width,
      height: config.height,
      fps: config.fps,
      format: container,
      bitrate: config.bitrate,
      audioBitrate: config.audioBitrate,
      onProgress: (p) => this.emit?.('exportProgress', { progress: p }),
    });
    this.export.download(result.blob, `timeline.${container}`);
    log.info('Rendered timeline export complete', {
      frames: result.frames, blankFrames: result.blankFrames,
    });
  }

  private exportSourceMedia(): { file: File | null; name: string; trim?: { start: number; end: number } } | undefined {
    // 書き出しは**タイムラインの内容**を反映しなければならない。以前はメディア
    // ライブラリの先頭を無条件に選んでおり、素材 A を取り込んだ後 B だけを
    // タイムラインに置いても A が書き出される誤出力になっていた。
    // 素材の尺も渡す — 末尾のトリムはクリップ単体からは判別できず (mediaOut は
    // 常に mediaIn + duration)、素材の尺と突き合わせて初めて検出できる。
    const decision = this.exportDecision();
    if (decision.kind !== 'ok') {
      throw new Error(explainExportSourceFailure(decision));
    }
    const item = this.media.getItems?.().find((m) => m.id === decision.mediaId);
    if (!item) {
      throw new Error(
        `Export failed — the timeline references media "${decision.mediaId}" that is no longer in the library.`
      );
    }
    return { file: item.file, name: item.name, trim: decision.trim };
  }

  // ============================================================
  // Cleanup
  // ============================================================

  dispose(): void {
    this.stopPlaybackLoop();

    this.recoveryStatusUnsubscribe?.();
    this.recoveryStatusUnsubscribe = null;

    // RecoveryManager owns the auto-save timer + crash listeners; dispose() stops
    // the timer and closes the IndexedDB connection.
    this.recovery.dispose();

    // Remove our tab-hide listener so disposed instances are not kept alive by a
    // listener closure (prevents stale callbacks during HMR / test teardown).
    document.removeEventListener('visibilitychange', this._onVisibilityChange);

    this.shortcuts.dispose();
    this.history.clear();
    this.scopes.dispose();
    this.perf.dispose();
    this.audio.destroy?.();
    this.render.destroy();
  }
}

// ============================================================
// Export
// ============================================================

export default ArtoneApp;

// Quick start
export function createArtone(container: HTMLElement, config?: Partial<AppConfig>): Promise<ArtoneApp> {
  const app = new ArtoneApp(config);
  return app.init(container).then(() => app);
}
