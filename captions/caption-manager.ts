/**
 * Artone v3 — Caption System
 *
 * 字幕/キャプションシステム
 * - SRT/VTT/ASS 読み込み/書き出し
 * - スタイリング
 * - 焼き込み
 * - 自動同期
 * - 多言語対応
 *
 * @version 1.0.0
 */

import { normalizeCues, type ReadabilityOptions } from './readability';
import { ensureSurface, type DrawSurface } from '../core/canvas-context';

// ============================================================
// Line-break segmentation (CJK-aware)
// ============================================================

/**
 * Cached word segmenter giving line-break opportunities. `undefined` until first
 * use, then an `Intl.Segmenter` or `null` if the runtime lacks it.
 */
let _wordSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
  if (_wordSegmenter === undefined) {
    try {
      // No locale → host default; ICU still applies CJK dictionary rules.
      _wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    } catch {
      _wordSegmenter = null;
    }
  }
  return _wordSegmenter;
}

/**
 * Split a paragraph into line-break tokens. Uses `Intl.Segmenter` so Japanese /
 * Chinese / Thai (which have no inter-word spaces) gain break opportunities;
 * falls back to keeping each trailing space attached for space-delimited text
 * when `Intl.Segmenter` is unavailable.
 */
export function segmentForWrap(text: string): string[] {
  const seg = getWordSegmenter();
  if (seg) return Array.from(seg.segment(text), (s) => s.segment);
  // Fallback: split after each run of whitespace, keeping it attached.
  return text.split(/(?<=\s)(?=\S)/);
}

/**
 * Greedily wrap `text` into lines no wider than `maxWidth`.
 *
 * Pure and DOM-free: `measure` returns a string's rendered width (the caller
 * passes `s => ctx.measureText(s).width`) and `segment` yields break tokens
 * (defaults to the CJK-aware {@link segmentForWrap}). Newlines in `text` are
 * hard breaks. A single token wider than `maxWidth` is left on its own line
 * rather than dropped (it cannot be broken without character-level splitting).
 *
 * # AI generated (reviewed)
 */
export function wrapCaptionLines(
  text: string,
  maxWidth: number,
  measure: (s: string) => number,
  segment: (s: string) => string[] = segmentForWrap,
): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let current = '';
    for (const tok of segment(para)) {
      const test = current + tok;
      if (measure(test) > maxWidth && current.trim() !== '') {
        lines.push(current.trimEnd());
        current = tok.replace(/^\s+/, ''); // don't start a wrapped line with the break space
      } else {
        current = test;
      }
    }
    if (current.trim() !== '') lines.push(current.trimEnd());
  }
  return lines;
}

// ============================================================
// Types
// ============================================================

export interface Caption {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
  style: CaptionStyle;
  position: CaptionPosition;
  layer: number;
  speakerId?: string;
}

export interface CaptionStyle {
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  color: string;
  backgroundColor: string;
  backgroundOpacity: number;
  outlineColor: string;
  outlineWidth: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  letterSpacing: number;
  lineHeight: number;
}

export interface CaptionPosition {
  x: number;           // 0-100%
  y: number;           // 0-100%
  align: 'left' | 'center' | 'right';
  verticalAlign: 'top' | 'middle' | 'bottom';
  maxWidth: number;    // 0-100%
}

export interface CaptionTrack {
  id: string;
  name: string;
  language: string;
  captions: Caption[];
  default: boolean;
  forced: boolean;
}

export interface CaptionPreset {
  id: string;
  name: string;
  style: CaptionStyle;
  position: CaptionPosition;
}

export type CaptionFormat = 'srt' | 'vtt' | 'ass' | 'ttml' | 'dfxp';

/** Subtitle file formats accepted by the product import path. */
export type CaptionImportFormat = 'srt' | 'vtt';

/**
 * Classify a subtitle filename by extension (case-insensitive).
 *
 * Media type detection intentionally lives elsewhere: `.srt` and `.vtt` are
 * caption data, not video/audio/image media, and must be routed to
 * CaptionManager instead of the media browser.
 */
export function captionFormatFromFileName(filename: string): CaptionImportFormat | null {
  const ext = filename.toLowerCase().match(/\.(srt|vtt)$/)?.[1];
  if (ext === 'srt' || ext === 'vtt') return ext;
  return null;
}

// ============================================================
// Default Styles
// ============================================================

const DEFAULT_STYLE: CaptionStyle = {
  fontFamily: 'Arial',
  fontSize: 48,
  fontWeight: 400,
  fontStyle: 'normal',
  color: '#ffffff',
  backgroundColor: '#000000',
  backgroundOpacity: 0.75,
  outlineColor: '#000000',
  outlineWidth: 2,
  shadowColor: '#000000',
  shadowBlur: 4,
  shadowOffsetX: 2,
  shadowOffsetY: 2,
  letterSpacing: 0,
  lineHeight: 1.4
};

const DEFAULT_POSITION: CaptionPosition = {
  x: 50,
  y: 90,
  align: 'center',
  verticalAlign: 'bottom',
  maxWidth: 80
};

// ============================================================
// Style Presets
// ============================================================

export const CAPTION_PRESETS: CaptionPreset[] = [
  {
    id: 'default',
    name: 'Default',
    // Copy the shared constants: every other preset spreads them, and addCaption
    // spreads DEFAULT_STYLE into each caption. Referencing the live objects here
    // would let an edit to the "Default" preset mutate DEFAULT_STYLE globally.
    style: { ...DEFAULT_STYLE },
    position: { ...DEFAULT_POSITION }
  },
  {
    id: 'netflix',
    name: 'Netflix Style',
    style: {
      ...DEFAULT_STYLE,
      fontFamily: 'Netflix Sans',
      fontSize: 42,
      backgroundColor: 'transparent',
      backgroundOpacity: 0,
      outlineWidth: 3
    },
    position: { ...DEFAULT_POSITION }
  },
  {
    id: 'youtube',
    name: 'YouTube Style',
    style: {
      ...DEFAULT_STYLE,
      fontFamily: 'Roboto',
      fontSize: 36,
      backgroundColor: '#000000',
      backgroundOpacity: 0.8,
      outlineWidth: 0
    },
    position: { ...DEFAULT_POSITION, y: 85 }
  },
  {
    id: 'karaoke',
    name: 'Karaoke',
    style: {
      ...DEFAULT_STYLE,
      fontSize: 56,
      color: '#ffff00',
      outlineColor: '#ff0000',
      outlineWidth: 4,
      backgroundColor: 'transparent',
      backgroundOpacity: 0
    },
    position: { ...DEFAULT_POSITION, y: 80 }
  },
  {
    id: 'news',
    name: 'News Ticker',
    style: {
      ...DEFAULT_STYLE,
      fontFamily: 'Arial',
      fontSize: 32,
      fontWeight: 700,
      backgroundColor: '#0066cc',
      backgroundOpacity: 1,
      outlineWidth: 0
    },
    position: { x: 50, y: 95, align: 'center', verticalAlign: 'bottom', maxWidth: 100 }
  }
];

// ============================================================
// Caption Manager
// ============================================================

/**
 * 追加する字幕の中身。`startTime` と `endTime` はどちらも `number` で、
 * 位置引数だと**入れ替えても落ちず**、負の長さの字幕が静かに生まれる。
 */
export interface CaptionSpec {
  startTime: number;
  endTime: number;
  text: string;
}

/** 字幕の見た目 (省略時は既定)。 */
export interface CaptionLook {
  style?: Partial<CaptionStyle>;
  position?: Partial<CaptionPosition>;
}

export class CaptionManager {
  private tracks: Map<string, CaptionTrack> = new Map();
  private activeTrackId: string | null = null;
  private listeners: Set<() => void> = new Set();
  // Cached canvas for burnInCaptions() — recreated only when frame dimensions change.
  // キャンバスとコンテキストは対で扱う (core/canvas-context.ts に集約)。
  private _burnSurface: DrawSurface | null = null;
  // Per-track maximum observed caption duration (seconds). Only grows — a conservative
  // upper bound used as the getCaptionsAtTime lookback window.
  private _trackMaxDuration: Map<string, number> = new Map();

  // ============================================================
  // Track Management
  // ============================================================

  createTrack(name: string, language = 'ja'): CaptionTrack {
    const track: CaptionTrack = {
      id: crypto.randomUUID(),
      name,
      language,
      captions: [],
      default: this.tracks.size === 0,
      forced: false
    };

    this.tracks.set(track.id, track);
    
    if (!this.activeTrackId) {
      this.activeTrackId = track.id;
    }

    this.notify();
    return track;
  }

  deleteTrack(trackId: string): void {
    this.tracks.delete(trackId);
    
    if (this.activeTrackId === trackId) {
      this.activeTrackId = this.tracks.size > 0
        ? this.tracks.keys().next().value ?? null
        : null;
    }

    this.notify();
  }

  /** Rename a track and notify subscribers of the completed change. */
  renameTrack(trackId: string, name: string): void {
    const track = this.tracks.get(trackId);
    if (!track) return;
    track.name = name;
    this.notify();
  }

  setActiveTrack(trackId: string): void {
    if (this.tracks.has(trackId)) {
      this.activeTrackId = trackId;
      this.notify();
    }
  }

  getActiveTrack(): CaptionTrack | null {
    return this.activeTrackId ? this.tracks.get(this.activeTrackId) || null : null;
  }

  getAllTracks(): CaptionTrack[] {
    return Array.from(this.tracks.values());
  }

  /**
   * Deep-copy every track into a JSON-compatible shape for project storage.
   * The live objects remain owned by this manager, so later edits cannot mutate
   * a snapshot already handed to ProjectManager.
   */
  serializeTracks(): CaptionTrack[] {
    return this.getAllTracks().map((track) => ({
      ...track,
      captions: track.captions.map((caption) => ({
        ...caption,
        style: { ...caption.style },
        position: { ...caption.position },
      })),
    }));
  }

  /**
   * Replace the manager contents with tracks loaded from a project file.
   *
   * Captions are deep-copied, sorted, and normalized with default style/position
   * values; malformed non-positive-duration cues are dropped using the same rule
   * as addCaption(), and a negative startTime is repaired to 0 before that rule
   * is applied. Track ids are preserved because project files may reference
   * them in future integrations. Duplicate track/caption ids are reassigned to
   * fresh UUIDs so no data is silently overwritten or mass-deleted.
   */
  restoreTracks(tracks: CaptionTrack[]): void {
    this.tracks.clear();
    this.activeTrackId = null;
    this._trackMaxDuration.clear();

    // Track ids must be unique: a duplicate id would overwrite the earlier
    // track in the Map and silently discard all of its captions.
    const usedTrackIds = new Set<string>();

    for (const track of tracks) {
      if (!track || typeof track !== 'object') continue;
      const sourceCaptions = Array.isArray(track.captions) ? track.captions : [];
      // Caption ids must be unique within a track: deleteCaption(id) removes
      // every caption carrying that id, so duplicates would mass-delete.
      const usedCaptionIds = new Set<string>();
      const captions = sourceCaptions
        // startTime/endTime must both be finite numbers — non-numeric (e.g.
        // string-typed) or non-finite (NaN/Infinity) times corrupt sorting
        // and make exporters emit broken timecodes like NaN:NaN:NaN,NaN.
        // A negative startTime is repaired to 0 (below) before this duration
        // check, matching ProjectManager's normalizeCaption: parsers cannot
        // produce one, and keeping it would diverge from the value the
        // exporters clamp to 0.
        .filter((caption) =>
          caption &&
          typeof caption.startTime === 'number' && Number.isFinite(caption.startTime) &&
          typeof caption.endTime === 'number' && Number.isFinite(caption.endTime) &&
          caption.endTime > Math.max(0, caption.startTime)
        )
        .map((caption) => {
          let id = typeof caption.id === 'string' && caption.id ? caption.id : crypto.randomUUID();
          while (usedCaptionIds.has(id)) id = crypto.randomUUID();
          usedCaptionIds.add(id);
          return {
            ...caption,
            id,
            startTime: Math.max(0, caption.startTime),
            text: typeof caption.text === 'string' ? caption.text : '',
            style: { ...DEFAULT_STYLE, ...caption.style },
            position: { ...DEFAULT_POSITION, ...caption.position },
            layer: typeof caption.layer === 'number' ? caption.layer : 0,
          };
        })
        .sort((a, b) => a.startTime - b.startTime);
      let trackId = typeof track.id === 'string' && track.id ? track.id : crypto.randomUUID();
      while (usedTrackIds.has(trackId)) trackId = crypto.randomUUID();
      usedTrackIds.add(trackId);
      const restored: CaptionTrack = {
        ...track,
        id: trackId,
        name: typeof track.name === 'string' ? track.name : '',
        language: typeof track.language === 'string' ? track.language : 'ja',
        captions,
        default: track.default === true,
        forced: track.forced === true,
      };
      this.tracks.set(restored.id, restored);

      let maxDuration = 0;
      for (const caption of captions) {
        maxDuration = Math.max(maxDuration, caption.endTime - caption.startTime);
      }
      if (maxDuration > 0) this._trackMaxDuration.set(restored.id, maxDuration);
      if (!this.activeTrackId || restored.default) this.activeTrackId = restored.id;
    }

    this.notify();
  }

  // ============================================================
  // Caption Operations
  // ============================================================

  addCaption(trackId: string, cue: CaptionSpec, look: CaptionLook = {}): Caption | null {
    const { startTime, endTime, text } = cue;
    const { style, position } = look;
    const track = this.tracks.get(trackId);
    if (!track) return null;

    // A zero- or negative-duration caption is invisible and can cause
    // downstream renderers to loop or produce NaN/Infinity in time calculations.
    if (!(endTime > startTime)) return null;

    const caption: Caption = {
      id: crypto.randomUUID(),
      startTime,
      endTime,
      text,
      style: { ...DEFAULT_STYLE, ...style },
      position: { ...DEFAULT_POSITION, ...position },
      layer: 0
    };

    track.captions.push(caption);
    // Skip the O(N log N) sort when appending in chronological order — the
    // common case during bulk SRT/VTT/ASS import. Sort only when the new caption
    // is out of order relative to what came before it.
    const len = track.captions.length;
    if (len > 1 && caption.startTime < track.captions[len - 2].startTime) {
      track.captions.sort((a, b) => a.startTime - b.startTime);
    }
    const dur = endTime - startTime;
    const prev = this._trackMaxDuration.get(trackId) ?? 0;
    if (dur > prev) this._trackMaxDuration.set(trackId, dur);

    this.notify();
    return caption;
  }

  updateCaption(trackId: string, captionId: string, updates: Partial<Caption>): void {
    const track = this.tracks.get(trackId);
    if (!track) return;

    const caption = track.captions.find(c => c.id === captionId);
    if (caption) {
      // Validate the time range only when both endpoints are being set together.
      // Single-field updates (e.g. move startTime while keeping endTime) are
      // allowed: the caller may follow with a second update for the other field,
      // or may intentionally set an open-ended start before clamping the end.
      if (updates.startTime !== undefined && updates.endTime !== undefined) {
        if (!(updates.endTime > updates.startTime)) return;
      }
      const prevStart = caption.startTime;
      Object.assign(caption, updates);
      // Only resort when startTime changed — style and text updates never
      // affect ordering, so the O(N log N) sort is wasted in that case.
      if (caption.startTime !== prevStart) {
        track.captions.sort((a, b) => a.startTime - b.startTime);
      }
      // REGRESSION fix: _trackMaxDuration is the lookback window used by
      // getCaptionsAtTime's binary search — it was only ever updated in
      // addCaption(), so lengthening a caption's span here (moving endTime
      // later or startTime earlier) left the window stale. A caption
      // extended well past the cached max duration would fall outside the
      // backward scan and silently stop being returned as "active".
      const dur = caption.endTime - caption.startTime;
      const prevMax = this._trackMaxDuration.get(trackId) ?? 0;
      if (dur > prevMax) this._trackMaxDuration.set(trackId, dur);
      this.notify();
    }
  }

  deleteCaption(trackId: string, captionId: string): void {
    const track = this.tracks.get(trackId);
    if (!track) return;

    track.captions = track.captions.filter(c => c.id !== captionId);
    this.notify();
  }

  getCaptionsAtTime(trackId: string, time: number): Caption[] {
    const track = this.tracks.get(trackId);
    if (!track) return [];

    const captions = track.captions;
    const n = captions.length;
    if (n === 0) return [];

    // Binary search for the first caption with startTime > time.
    // Active captions must have startTime <= time, so they're all in [0, lo).
    let lo = 0, hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (captions[mid].startTime <= time) lo = mid + 1;
      else hi = mid;
    }
    // Walk backwards from lo-1: active captions have endTime > time.
    // Use the maximum observed duration for this track as the lookback window so
    // long title cards (>60 s) are never missed. Falls back to 60 s on an empty track.
    // This gives O(log N + window) instead of O(N) for late playback positions.
    const maxDur = this._trackMaxDuration.get(trackId) ?? 60;
    const lookBack = time - Math.max(60, maxDur);
    const result: Caption[] = [];
    for (let i = lo - 1; i >= 0 && captions[i].startTime >= lookBack; i--) {
      if (captions[i].endTime > time) result.push(captions[i]);
    }
    return result;
  }

  // ============================================================
  // Import/Export
  // ============================================================

  /**
   * ASR (音声認識) のセグメントから自動字幕トラックを生成する。
   * 生セグメントを broadcast-spec に正規化してから追加する (CPS/行長/行数制限)。
   * `ai-effects-engine` の TranscriptionSegment と構造的に互換 (start/end/text)。
   * @param cues - { start, end, text } の配列 (秒)
   * @param trackId - 既存トラックに追記する場合に指定。未指定なら新規作成。
   * @param readability - 正規化オプション (省略時 netflix プロファイル)
   */
  importFromTranscription(
    cues: Array<{ start: number; end: number; text: string }>,
    trackId?: string,
    readability?: ReadabilityOptions
  ): CaptionTrack {
    const track = trackId
      ? this.tracks.get(trackId) || this.createTrack('Auto Captions')
      : this.createTrack('Auto Captions');

    const normalized = normalizeCues(cues, readability ?? { profile: 'netflix' });
    for (const cue of normalized) {
      this.addCaption(track.id, { startTime: cue.start, endTime: cue.end, text: cue.text });
    }

    track.captions.sort((a, b) => a.startTime - b.startTime);
    this.notify();
    return track;
  }

  /**
   * Normalize CRLF / lone-CR line endings to LF.
   *
   * SRT/VTT files are very commonly authored on Windows with CRLF endings, so
   * blocks are separated by "\r\n\r\n". The block splitter uses /\n\n+/, which
   * never matches inside "\r\n\r\n" (no two adjacent \n) — without this the whole
   * file collapses into a single block and only the first cue is parsed.
   */
  private normalizeLineEndings(content: string): string {
    return content.replace(/\r\n?/g, '\n');
  }

  importSRT(content: string, trackId?: string): CaptionTrack {
    const track = trackId
      ? this.tracks.get(trackId) || this.createTrack('Imported')
      : this.createTrack('Imported SRT');

    const blocks = this.normalizeLineEndings(content).trim().split(/\n\n+/);

    for (const block of blocks) {
      const lines = block.split('\n');
      if (lines.length < 3) continue;

      // Parse timecode line
      const timeLine = lines[1];
      const match = timeLine.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
      if (!match) continue;

      const startTime = this.timeToSeconds(match[1], match[2], match[3], match[4]);
      const endTime = this.timeToSeconds(match[5], match[6], match[7], match[8]);
      const text = lines.slice(2).join('\n');

      this.addCaption(track.id, { startTime: startTime, endTime: endTime, text: text });
    }

    return track;
  }

  importVTT(content: string, trackId?: string): CaptionTrack {
    const track = trackId 
      ? this.tracks.get(trackId) || this.createTrack('Imported')
      : this.createTrack('Imported VTT');

    // Normalize line endings first (CRLF files would otherwise not split into
    // blocks), then remove the WEBVTT header.
    const normalized = this.normalizeLineEndings(content);
    const lines = normalized.replace(/^WEBVTT.*\n\n?/, '').trim().split(/\n\n+/);

    for (const block of lines) {
      const blockLines = block.split('\n');
      
      // Find timecode line
      let timeLineIndex = 0;
      for (let i = 0; i < blockLines.length; i++) {
        if (blockLines[i].includes('-->')) {
          timeLineIndex = i;
          break;
        }
      }

      const timeLine = blockLines[timeLineIndex];
      // WebVTT cue timings allow the hours component to be omitted for cues
      // under one hour (mm:ss.ttt), and may carry trailing cue settings after
      // the end timestamp (e.g. "align:start position:10%"). Capture the two
      // timestamps loosely and parse each with the spec-compliant helper.
      const match = timeLine.match(/([\d:.]+)\s*-->\s*([\d:.]+)/);
      if (!match) continue;

      const startTime = this.vttTimeToSeconds(match[1]);
      const endTime = this.vttTimeToSeconds(match[2]);
      if (startTime === null || endTime === null) continue;
      const text = blockLines.slice(timeLineIndex + 1).join('\n').replace(/<[^>]+>/g, '');

      this.addCaption(track.id, { startTime: startTime, endTime: endTime, text: text });
    }

    return track;
  }

  importASS(content: string, trackId?: string): CaptionTrack {
    const track = trackId 
      ? this.tracks.get(trackId) || this.createTrack('Imported')
      : this.createTrack('Imported ASS');

    // Normalize CRLF so trailing \r does not leak into dialogue text / styles.
    const lines = this.normalizeLineEndings(content).split('\n');
    let inEvents = false;

    for (const line of lines) {
      if (line.startsWith('[Events]')) {
        inEvents = true;
        continue;
      }

      if (inEvents && line.startsWith('Dialogue:')) {
        const parts = line.substring(10).split(',');
        if (parts.length < 10) continue;

        const startTime = this.assTimeToSeconds(parts[1].trim());
        const endTime = this.assTimeToSeconds(parts[2].trim());
        const text = parts.slice(9).join(',').replace(/\\N/g, '\n').replace(/\{[^}]+\}/g, '');

        this.addCaption(track.id, { startTime: startTime, endTime: endTime, text: text });
      }
    }

    return track;
  }

  exportSRT(trackId: string): string {
    const track = this.tracks.get(trackId);
    if (!track) return '';

    const lines: string[] = [];

    track.captions.forEach((caption, index) => {
      lines.push(String(index + 1));
      lines.push(`${this.secondsToSRTTime(caption.startTime)} --> ${this.secondsToSRTTime(caption.endTime)}`);
      lines.push(caption.text);
      lines.push('');
    });

    return lines.join('\n');
  }

  exportVTT(trackId: string): string {
    const track = this.tracks.get(trackId);
    if (!track) return '';

    const lines: string[] = ['WEBVTT', ''];

    for (const caption of track.captions) {
      lines.push(`${this.secondsToVTTTime(caption.startTime)} --> ${this.secondsToVTTTime(caption.endTime)}`);
      lines.push(caption.text);
      lines.push('');
    }

    return lines.join('\n');
  }

  exportASS(trackId: string): string {
    const track = this.tracks.get(trackId);
    if (!track) return '';

    const header = `[Script Info]
Title: Artone Export
ScriptType: v4.00+
WrapStyle: 0
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,10,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

    const events = track.captions.map(c => {
      const text = c.text.replace(/\n/g, '\\N');
      return `Dialogue: 0,${this.secondsToASSTime(c.startTime)},${this.secondsToASSTime(c.endTime)},Default,,0,0,0,,${text}`;
    });

    return header + events.join('\n');
  }

  // ============================================================
  // Time Utilities
  // ============================================================

  private timeToSeconds(h: string, m: string, s: string, ms: string): number {
    return parseInt(h) * 3600 + parseInt(m) * 60 + parseInt(s) + parseInt(ms) / 1000;
  }

  /**
   * Parse a single WebVTT timestamp into seconds. Per the WebVTT spec the
   * hours component is optional for cues shorter than one hour, so both
   * `hh:mm:ss.ttt` and `mm:ss.ttt` are accepted. Returns null when the string
   * is not a valid timestamp so the caller can skip the cue.
   */
  private vttTimeToSeconds(ts: string): number | null {
    const m = ts.match(/^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/);
    if (!m) return null;
    const h = m[1] ? parseInt(m[1]) : 0;
    return h * 3600 + parseInt(m[2]) * 60 + parseInt(m[3]) + parseInt(m[4]) / 1000;
  }

  private assTimeToSeconds(time: string): number {
    const match = time.match(/(\d+):(\d{2}):(\d{2})\.(\d{2})/);
    if (!match) return 0;
    return parseInt(match[1]) * 3600 + parseInt(match[2]) * 60 + parseInt(match[3]) + parseInt(match[4]) / 100;
  }

  private secondsToSRTTime(seconds: number): string {
    // REGRESSION fix: the previous `Math.floor((seconds % 1) * 1000)`
    // truncated the millisecond component DOWN by float-representation error
    // for common values — e.g. (5.005 % 1) * 1000 = 4.9999… → floor 4, so
    // 5.005s serialized as "…05,004"; 3.456s as "…03,455". Round the whole
    // duration to integer milliseconds ONCE, then derive h/m/s/ms with exact
    // integer arithmetic — this is float-error-free and also carries a
    // rounding-induced rollover (e.g. 59.9996s → 00:01:00,000) correctly.
    const totalMs = Math.max(0, Math.round(seconds * 1000));
    const ms = totalMs % 1000;
    const totalS = (totalMs - ms) / 1000;
    const s = totalS % 60;
    const totalM = (totalS - s) / 60;
    const m = totalM % 60;
    const h = (totalM - m) / 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
  }

  private secondsToVTTTime(seconds: number): string {
    return this.secondsToSRTTime(seconds).replace(',', '.');
  }

  private secondsToASSTime(seconds: number): string {
    // Same float-truncation fix as secondsToSRTTime, at centisecond
    // resolution (ASS uses h:mm:ss.cc). Round to integer centiseconds first.
    const totalCs = Math.max(0, Math.round(seconds * 100));
    const cs = totalCs % 100;
    const totalS = (totalCs - cs) / 100;
    const s = totalS % 60;
    const totalM = (totalS - s) / 60;
    const m = totalM % 60;
    const h = (totalM - m) / 60;
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${cs.toString().padStart(2, '0')}`;
  }

  // ============================================================
  // Rendering
  // ============================================================

  renderCaption(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    caption: Caption,
    width: number,
    height: number
  ): void {
    const { style, position, text } = caption;

    // Calculate position
    const x = (position.x / 100) * width;
    const y = (position.y / 100) * height;
    const maxWidth = (position.maxWidth / 100) * width;

    // Setup font
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize}px "${style.fontFamily}"`;
    ctx.textAlign = position.align;
    ctx.textBaseline = position.verticalAlign === 'top' ? 'top' : position.verticalAlign === 'bottom' ? 'bottom' : 'middle';

    // Word wrap
    const lines = this.wrapText(ctx, text, maxWidth);
    // Guard: Math.max(...[]) returns -Infinity, making fillRect width -Infinity.
    if (lines.length === 0) return;

    // Calculate background bounds
    const lineHeight = style.fontSize * style.lineHeight;
    const textHeight = lines.length * lineHeight;
    
    let bgY = y;
    if (position.verticalAlign === 'bottom') {
      bgY = y - textHeight;
    } else if (position.verticalAlign === 'middle') {
      bgY = y - textHeight / 2;
    }

    // Draw background
    if (style.backgroundOpacity > 0) {
      const padding = 10;
      // Avoid lines.map() array allocation + spread; measureText N times in a loop.
      let maxLineWidth = 0;
      for (let li = 0; li < lines.length; li++) {
        const w = ctx.measureText(lines[li]).width;
        if (w > maxLineWidth) maxLineWidth = w;
      }
      
      let bgX = x - padding;
      if (position.align === 'center') {
        bgX = x - maxLineWidth / 2 - padding;
      } else if (position.align === 'right') {
        bgX = x - maxLineWidth - padding;
      }

      ctx.fillStyle = style.backgroundColor;
      ctx.globalAlpha = style.backgroundOpacity;
      ctx.fillRect(bgX, bgY - padding, maxLineWidth + padding * 2, textHeight + padding * 2);
      ctx.globalAlpha = 1;
    }

    // Draw text
    for (let i = 0; i < lines.length; i++) {
      const lineY = bgY + i * lineHeight + lineHeight / 2;
      
      // Shadow
      if (style.shadowBlur > 0) {
        ctx.shadowColor = style.shadowColor;
        ctx.shadowBlur = style.shadowBlur;
        ctx.shadowOffsetX = style.shadowOffsetX;
        ctx.shadowOffsetY = style.shadowOffsetY;
      }

      // Outline
      if (style.outlineWidth > 0) {
        ctx.strokeStyle = style.outlineColor;
        ctx.lineWidth = style.outlineWidth * 2;
        ctx.lineJoin = 'round';
        ctx.strokeText(lines[i], x, lineY);
      }

      // Fill
      ctx.fillStyle = style.color;
      ctx.shadowBlur = 0;
      ctx.fillText(lines[i], x, lineY);
    }

    // Ensure all shadow state is cleared so subsequent canvas draws are unaffected.
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }

  private wrapText(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    return wrapCaptionLines(text, maxWidth, (s) => ctx.measureText(s).width);
  }

  // ============================================================
  // Burn-in
  // ============================================================

  async burnInCaptions(
    videoFrame: VideoFrame,
    trackId: string,
    time: number
  ): Promise<VideoFrame> {
    const captions = this.getCaptionsAtTime(trackId, time);
    if (captions.length === 0) return videoFrame;

    const width = videoFrame.displayWidth;
    const height = videoFrame.displayHeight;

    this._burnSurface = ensureSurface(this._burnSurface, width, height);
    const { canvas, ctx } = this._burnSurface;

    // Draw video frame (overwrites canvas from previous call)
    ctx.drawImage(videoFrame, 0, 0);

    // Draw captions
    for (const caption of captions) {
      this.renderCaption(ctx, caption, width, height);
    }

    // Create new frame, then release the source — caller owns newFrame.
    // try/finally guarantees videoFrame.close() even if VideoFrame() throws (e.g. OOM).
    try {
      return new VideoFrame(canvas, {
        timestamp: videoFrame.timestamp,
        duration: videoFrame.duration || undefined
      });
    } finally {
      videoFrame.close();
    }
  }

  // ============================================================
  // Listeners
  // ============================================================

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export default CaptionManager;
