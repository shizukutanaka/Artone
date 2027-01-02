/**
 * Artone v3 — Project Manager
 * 
 * プロジェクトファイル管理
 * - IndexedDB永続化
 * - 自動保存
 * - バージョン履歴
 * - プロジェクト共有
 * 
 * @version 1.0.0
 */
import { createLogger } from '../app/logger';
import type { Caption, CaptionTrack } from '../captions/caption-manager';

const log = createLogger('ProjectManager');

// ============================================================
// Types
// ============================================================

export interface Project {
  id: string;
  name: string;
  created: number;
  modified: number;
  /** Monotonic save counter (incremented on every save). NOT the file format version. */
  version: number;
  /**
   * On-disk schema/format version. Distinct from {@link version} (a save
   * counter): this identifies the *shape* of the file so old projects can be
   * migrated forward and files from a newer app can be refused rather than
   * silently misread. Optional in memory; always set on load/save.
   */
  schemaVersion?: number;

  settings: ProjectSettings;
  timeline: TimelineData;
  media: MediaReference[];
  markers: Marker[];
  /**
   * Caption tracks owned by CaptionManager while editing. They live outside
   * TimelineData because captions are not video/audio TrackData entries, but
   * they are still project data and must survive save/reload.
   */
  captions: CaptionTrack[];

  metadata: {
    author: string;
    description: string;
    tags: string[];
    thumbnail?: string;
  };
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
  colorSpace: 'rec709' | 'rec2020' | 'dci-p3';
  bitDepth: 8 | 10 | 12;
}

export interface TimelineData {
  tracks: TrackData[];
  clips: ClipData[];
  duration: number;
  playhead: number;
}

export interface TrackData {
  id: string;
  name: string;
  type: 'video' | 'audio';
  height: number;
  muted: boolean;
  locked: boolean;
}

export interface ClipData {
  id: string;
  trackId: string;
  mediaId: string;
  startTime: number;
  duration: number;
  mediaIn: number;
  mediaOut: number;
  transform: {
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
    rotation: number;
    opacity: number;
  };
  effects: EffectData[];
}

export interface EffectData {
  id: string;
  type: string;
  enabled: boolean;
  params: Record<string, unknown>;
}

export interface MediaReference {
  id: string;
  name: string;
  type: 'video' | 'audio' | 'image';
  path: string;
  duration: number;
  width?: number;
  height?: number;
  fps?: number;
  sampleRate?: number;
  channels?: number;
  size: number;
  hash: string;
}

/**
 * 取り込んだ素材の**実体**を IndexedDB に保存するためのレコード。
 *
 * `MediaReference` がプロジェクト側のメタデータ参照 (`path` はブラウザでは
 * 意味を持たない) なのに対し、こちらは**リロードを跨いで素材そのものを残す**。
 * これが無いと、クラッシュ復旧でタイムラインが戻っても全クリップが
 * 「もう存在しない素材」を指すだけになり、再生も書き出しもできない。
 *
 * `blob` を含むため IndexedDB へは構造化複製で保存される (JSON 化しない)。
 */
export interface StoredMedia {
  /** 取り込み時に採番した素材 ID。クリップの `mediaId` と一致する。 */
  id: string;
  name: string;
  type: 'video' | 'audio' | 'image';
  /** 素材の実体。取り込んだ File をそのまま保持する。 */
  blob: Blob;
  /** 再取得せずに済むよう、抽出済みメタデータを添える。 */
  meta: {
    duration: number;
    width?: number;
    height?: number;
    fps?: number;
    rotation?: number;
    codec?: string;
    sampleRate?: number;
    channels?: number;
    /** data URL のサムネイル (再生成は高価なため保存する)。 */
    thumbnail?: string;
  };
  /** 保存時刻 (ms)。 */
  savedAt: number;
  /** 紐づくプロジェクト ID (未保存プロジェクトなら undefined)。 */
  projectId?: string;
}

export interface Marker {
  id: string;
  time: number;
  name: string;
  color: string;
  type: 'standard' | 'chapter' | 'todo';
  notes: string;
}

export interface ProjectVersion {
  id: string;
  projectId: string;
  timestamp: number;
  name: string;
  data: string;
}

// ============================================================
// Default Project
// ============================================================

const DEFAULT_SETTINGS: ProjectSettings = {
  width: 1920,
  height: 1080,
  fps: 30,
  sampleRate: 48000,
  colorSpace: 'rec709',
  bitDepth: 8
};

/** Current project file schema version. Bump when the on-disk shape changes. */
export const PROJECT_SCHEMA_VERSION = 1;

type UnknownRecord = Record<string, unknown>;

/**
 * Check whether a value is a plain object-like record rather than an array,
 * null, or a primitive.
 *
 * @param value  Value of unknown shape.
 * @returns      True when the value can be treated as a keyed object.
 */
function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Check whether a value is a finite JavaScript number.
 *
 * @param value  Value of unknown shape.
 * @returns      True when the value is numeric and neither NaN nor infinite.
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Check whether a value is a finite positive JavaScript number.
 *
 * @param value  Value of unknown shape.
 * @returns      True when the value is numeric, finite, and greater than zero.
 */
function isPositiveFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

/**
 * Check whether a value is a finite non-negative JavaScript number.
 *
 * @param value  Value of unknown shape.
 * @returns      True when the value is numeric, finite, and at least zero.
 */
function isNonNegativeFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

/**
 * Normalise an entity identifier, replacing missing or empty identifiers with
 * a fresh UUID rather than letting a malformed value through.
 *
 * @param value  Candidate identifier from an untrusted project file.
 * @returns      The original non-empty string or a fresh UUID.
 */
function normalizeEntityId(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : crypto.randomUUID();
}

/**
 * Normalise project settings field-by-field so corrupt numeric or enum values
 * cannot poison rendering, audio, or export pipelines.
 *
 * @param input  Untrusted settings value from a project file.
 * @returns      Settings satisfying the ProjectSettings contract.
 */
function normalizeSettings(input: unknown): ProjectSettings {
  const s = isRecord(input) ? input : {};
  return {
    width: isPositiveFiniteNumber(s.width) ? s.width : DEFAULT_SETTINGS.width,
    height: isPositiveFiniteNumber(s.height) ? s.height : DEFAULT_SETTINGS.height,
    fps: isPositiveFiniteNumber(s.fps) ? s.fps : DEFAULT_SETTINGS.fps,
    sampleRate: isPositiveFiniteNumber(s.sampleRate) ? s.sampleRate : DEFAULT_SETTINGS.sampleRate,
    colorSpace:
      s.colorSpace === 'rec709' || s.colorSpace === 'rec2020' || s.colorSpace === 'dci-p3'
        ? s.colorSpace
        : DEFAULT_SETTINGS.colorSpace,
    bitDepth:
      s.bitDepth === 8 || s.bitDepth === 10 || s.bitDepth === 12
        ? s.bitDepth
        : DEFAULT_SETTINGS.bitDepth,
  };
}

/**
 * Normalise one timeline track, discarding non-object entries entirely.
 *
 * @param input  Untrusted track entry.
 * @returns      A valid track, or null when the entry is not an object.
 */
function normalizeTrack(input: unknown): TrackData | null {
  if (!isRecord(input)) {
    return null;
  }
  return {
    id: normalizeEntityId(input.id),
    name: typeof input.name === 'string' ? input.name : '',
    type: input.type === 'video' || input.type === 'audio' ? input.type : 'video',
    height: isNonNegativeFiniteNumber(input.height) ? input.height : 0,
    muted: input.muted === true,
    locked: input.locked === true,
  };
}

/**
 * Normalise a clip transform, defaulting spatial values to identity values
 * when individual fields are missing or non-finite.
 *
 * @param input  Untrusted transform value.
 * @returns      A transform satisfying the ClipData contract.
 */
function normalizeTransform(input: unknown): ClipData['transform'] {
  const t = isRecord(input) ? input : {};
  return {
    x: isFiniteNumber(t.x) ? t.x : 0,
    y: isFiniteNumber(t.y) ? t.y : 0,
    scaleX: isFiniteNumber(t.scaleX) ? t.scaleX : 1,
    scaleY: isFiniteNumber(t.scaleY) ? t.scaleY : 1,
    rotation: isFiniteNumber(t.rotation) ? t.rotation : 0,
    opacity: isFiniteNumber(t.opacity) ? t.opacity : 1,
  };
}

/**
 * Normalise one clip effect, discarding non-object entries and replacing
 * malformed fields with safe defaults so a corrupt params/enabled value
 * cannot reach the render pipeline typed as EffectData.
 *
 * @param input  Untrusted effect entry.
 * @returns      A valid effect, or null when the entry is not an object.
 */
function normalizeEffect(input: unknown): EffectData | null {
  if (!isRecord(input)) {
    return null;
  }
  return {
    id: normalizeEntityId(input.id),
    type: typeof input.type === 'string' ? input.type : '',
    enabled: input.enabled === true,
    params: isRecord(input.params) ? input.params : {},
  };
}

/**
 * Normalise one timeline clip, discarding non-object entries and replacing
 * malformed scalar fields with safe neutral values.
 *
 * @param input  Untrusted clip entry.
 * @returns      A valid clip, or null when the entry is not an object.
 */
function normalizeClip(input: unknown): ClipData | null {
  if (!isRecord(input)) {
    return null;
  }
  const startTime = isNonNegativeFiniteNumber(input.startTime) ? input.startTime : 0;
  const duration = isNonNegativeFiniteNumber(input.duration) ? input.duration : 0;
  const mediaIn = isNonNegativeFiniteNumber(input.mediaIn) ? input.mediaIn : 0;
  let mediaOut = isNonNegativeFiniteNumber(input.mediaOut) ? input.mediaOut : 0;
  if (mediaOut < mediaIn) {
    mediaOut = mediaIn;
  }
  return {
    id: typeof input.id === 'string' ? input.id : crypto.randomUUID(),
    trackId: typeof input.trackId === 'string' ? input.trackId : '',
    mediaId: typeof input.mediaId === 'string' ? input.mediaId : '',
    startTime,
    duration,
    mediaIn,
    mediaOut,
    transform: normalizeTransform(input.transform),
    effects: normalizeObjectArray(input.effects, normalizeEffect),
  };
}

/**
 * Normalise one media reference, dropping non-object entries and omitting
 * optional metadata unless it is numerically valid.
 *
 * @param input  Untrusted media entry.
 * @returns      A valid media reference, or null when the entry is not an object.
 */
function normalizeMediaReference(input: unknown): MediaReference | null {
  if (!isRecord(input)) {
    return null;
  }
  const media: MediaReference = {
    id: normalizeEntityId(input.id),
    name: typeof input.name === 'string' ? input.name : '',
    type: input.type === 'video' || input.type === 'audio' || input.type === 'image' ? input.type : 'video',
    path: typeof input.path === 'string' ? input.path : '',
    duration: isNonNegativeFiniteNumber(input.duration) ? input.duration : 0,
    size: isNonNegativeFiniteNumber(input.size) ? input.size : 0,
    hash: typeof input.hash === 'string' ? input.hash : '',
  };
  if (isNonNegativeFiniteNumber(input.width)) {
    media.width = input.width;
  }
  if (isNonNegativeFiniteNumber(input.height)) {
    media.height = input.height;
  }
  if (isNonNegativeFiniteNumber(input.fps)) {
    media.fps = input.fps;
  }
  if (isNonNegativeFiniteNumber(input.sampleRate)) {
    media.sampleRate = input.sampleRate;
  }
  if (isNonNegativeFiniteNumber(input.channels)) {
    media.channels = input.channels;
  }
  return media;
}

/**
 * Normalise one marker, discarding non-object entries and replacing malformed
 * scalar or enum fields with safe defaults.
 *
 * @param input  Untrusted marker entry.
 * @returns      A valid marker, or null when the entry is not an object.
 */
function normalizeMarker(input: unknown): Marker | null {
  if (!isRecord(input)) {
    return null;
  }
  return {
    id: normalizeEntityId(input.id),
    time: isNonNegativeFiniteNumber(input.time) ? input.time : 0,
    name: typeof input.name === 'string' ? input.name : '',
    color: typeof input.color === 'string' ? input.color : '',
    type: input.type === 'standard' || input.type === 'chapter' || input.type === 'todo' ? input.type : 'standard',
    notes: typeof input.notes === 'string' ? input.notes : '',
  };
}

/**
 * Normalise one caption cue, dropping entries whose timing cannot produce a
 * positive finite-duration cue. A negative startTime is repaired to 0 before
 * the duration check — the caption parsers cannot produce one and the
 * timeline starts at 0, so (like normalizeClip) the cue is repaired rather
 * than kept with a value the exporters would silently clamp to 0. Style and
 * position defaults are intentionally left to CaptionManager.restoreTracks();
 * migration only guarantees object shapes so restoration can merge its
 * defaults safely.
 *
 * @param input  Untrusted caption entry.
 * @returns      A structurally valid caption, or null when it must be dropped.
 */
function normalizeCaption(input: unknown): Caption | null {
  if (!isRecord(input)) {
    return null;
  }
  if (!isFiniteNumber(input.startTime) || !isFiniteNumber(input.endTime)) {
    return null;
  }
  const startTime = Math.max(0, input.startTime);
  if (input.endTime <= startTime) {
    return null;
  }
  const caption: Caption = {
    id: normalizeEntityId(input.id),
    startTime,
    endTime: input.endTime,
    text: typeof input.text === 'string' ? input.text : '',
    style: (isRecord(input.style) ? input.style : {}) as unknown as Caption['style'],
    position: (isRecord(input.position) ? input.position : {}) as unknown as Caption['position'],
    layer: isFiniteNumber(input.layer) ? input.layer : 0,
  };
  if (typeof input.speakerId === 'string') {
    caption.speakerId = input.speakerId;
  }
  return caption;
}

/**
 * Normalise one caption track, including its nested caption collection.
 *
 * @param input  Untrusted caption track entry.
 * @returns      A valid caption track, or null when the entry is not an object.
 */
function normalizeCaptionTrack(input: unknown): CaptionTrack | null {
  if (!isRecord(input)) {
    return null;
  }
  return {
    id: normalizeEntityId(input.id),
    name: typeof input.name === 'string' ? input.name : '',
    language: typeof input.language === 'string' ? input.language : 'ja',
    captions: normalizeObjectArray(input.captions, normalizeCaption),
    default: input.default === true,
    forced: input.forced === true,
  };
}

/**
 * Normalise an array-like collection element-by-element, dropping entries the
 * element normaliser rejects while preserving the order of usable entries.
 *
 * @param input      Untrusted collection value.
 * @param normalize  Element normaliser returning null for entries to drop.
 * @returns          Normalised elements only.
 */
function normalizeObjectArray<T>(input: unknown, normalize: (item: unknown) => T | null): T[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const normalized: T[] = [];
  for (const item of input) {
    const value = normalize(item);
    if (value !== null) {
      normalized.push(value);
    }
  }
  return normalized;
}

/**
 * Normalise timeline data and its owned track/clip collections.
 *
 * @param input  Untrusted timeline value.
 * @returns      Timeline data satisfying the TimelineData contract.
 */
function normalizeTimeline(input: unknown): TimelineData {
  const t = isRecord(input) ? input : {};
  return {
    tracks: normalizeObjectArray(t.tracks, normalizeTrack),
    clips: normalizeObjectArray(t.clips, normalizeClip),
    duration: isNonNegativeFiniteNumber(t.duration) ? t.duration : 0,
    playhead: isNonNegativeFiniteNumber(t.playhead) ? t.playhead : 0,
  };
}

/**
 * Normalise project metadata, retaining only string tag entries.
 *
 * @param input  Untrusted metadata value.
 * @returns      Metadata satisfying the Project metadata contract.
 */
function normalizeMetadata(input: unknown): Project['metadata'] {
  const m = isRecord(input) ? input : {};
  return {
    author: typeof m.author === 'string' ? m.author : '',
    description: typeof m.description === 'string' ? m.description : '',
    tags: Array.isArray(m.tags) ? m.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    thumbnail: typeof m.thumbnail === 'string' ? m.thumbnail : undefined,
  };
}

/**
 * Normalise a loaded/imported project to the current schema.
 *
 * Serves the "10年読める / スキーマバージョニングで後方互換" requirement:
 * - Files written by an OLDER app (missing fields) are backfilled with safe
 *   defaults so they stay loadable.
 * - Files written by a NEWER app (schemaVersion ahead of this build) are
 *   refused with a clear error instead of being silently misread.
 * - Malformed collections are repaired element-by-element: non-object entries
 *   are dropped while malformed fields in otherwise usable entries are reset
 *   to neutral defaults.
 * - Forward-only migrations (v1→v2…) slot in as the schema evolves.
 *
 * @param raw  Parsed project data of unknown vintage/shape.
 * @returns    A project conforming to the current schema.
 */
export function migrateProject(raw: unknown): Project {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid project file: expected an object');
  }
  const p = raw as UnknownRecord;
  const fileSchema = typeof p.schemaVersion === 'number' ? p.schemaVersion : 1;
  if (fileSchema > PROJECT_SCHEMA_VERSION) {
    throw new Error(
      `Project schema v${fileSchema} is newer than supported v${PROJECT_SCHEMA_VERSION}; please update Artone to open it.`,
    );
  }

  // Backfill structure so a project from an older build stays usable. As the
  // schema grows, forward-only migration steps keyed on fileSchema go here.
  return {
    id: typeof p.id === 'string' ? p.id : crypto.randomUUID(),
    name: typeof p.name === 'string' ? p.name : 'Untitled',
    created: isFiniteNumber(p.created) ? p.created : Date.now(),
    modified: isFiniteNumber(p.modified) ? p.modified : Date.now(),
    version: isFiniteNumber(p.version) ? p.version : 1,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    settings: normalizeSettings(p.settings),
    timeline: normalizeTimeline(p.timeline),
    media: normalizeObjectArray(p.media, normalizeMediaReference),
    markers: normalizeObjectArray(p.markers, normalizeMarker),
    captions: normalizeObjectArray(p.captions, normalizeCaptionTrack),
    metadata: normalizeMetadata(p.metadata),
  };
}

function createDefaultProject(name: string): Project {
  return {
    id: crypto.randomUUID(),
    name,
    created: Date.now(),
    modified: Date.now(),
    version: 1,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    settings: { ...DEFAULT_SETTINGS },
    timeline: {
      tracks: [
        { id: 'v1', name: 'Video 1', type: 'video', height: 80, muted: false, locked: false },
        { id: 'a1', name: 'Audio 1', type: 'audio', height: 50, muted: false, locked: false },
        { id: 'a2', name: 'Audio 2', type: 'audio', height: 50, muted: false, locked: false }
      ],
      clips: [],
      duration: 0,
      playhead: 0
    },
    media: [],
    markers: [],
    captions: [],
    metadata: {
      author: '',
      description: '',
      tags: []
    }
  };
}

// ============================================================
// IndexedDB Storage
// ============================================================

const DB_NAME = 'artone-projects';
const DB_VERSION = 1;

class ProjectDB {
  private db: IDBDatabase | null = null;
  /**
   * In-flight open() promise. Methods open lazily via `if (!this.db) await
   * this.open()`, so concurrent first calls would otherwise each fire a
   * separate indexedDB.open() — opening multiple connections, running
   * onupgradeneeded more than once, and leaking all but the last IDBDatabase.
   * Memoising the promise makes open() idempotent under concurrency.
   */
  private opening: Promise<void> | null = null;

  /** this.db が null なら例外。open() 前のDB操作を防ぐ。 */
  private requireDB(): IDBDatabase {
    if (!this.db) throw new Error('Database not initialized. Call open() first.');
    return this.db;
  }

  async open(): Promise<void> {
    if (this.db) return;
    if (this.opening) return this.opening; // a concurrent open is already running

    this.opening = new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onerror = () => {
        this.opening = null; // allow a later retry after a failed open
        reject(request.error);
      };

      request.onsuccess = () => {
        this.db = request.result;
        resolve();
      };

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;

        // Projects store
        if (!db.objectStoreNames.contains('projects')) {
          const projectStore = db.createObjectStore('projects', { keyPath: 'id' });
          projectStore.createIndex('name', 'name', { unique: false });
          projectStore.createIndex('modified', 'modified', { unique: false });
        }

        // Versions store
        if (!db.objectStoreNames.contains('versions')) {
          const versionStore = db.createObjectStore('versions', { keyPath: 'id' });
          versionStore.createIndex('projectId', 'projectId', { unique: false });
          versionStore.createIndex('timestamp', 'timestamp', { unique: false });
        }

        // Media store (for offline caching)
        if (!db.objectStoreNames.contains('media')) {
          const mediaStore = db.createObjectStore('media', { keyPath: 'id' });
          mediaStore.createIndex('projectId', 'projectId', { unique: false });
        }
      };
    });

    return this.opening;
  }

  async saveProject(project: Project): Promise<void> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');

      project.modified = Date.now();
      project.version++;

      store.put(project);

      // Resolve on tx.oncomplete (durable commit), not request.onsuccess (write enqueued).
      // tx.onabort covers both request errors and explicit aborts.
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('saveProject: transaction aborted'));
    });
  }

  async loadProject(id: string): Promise<Project | null> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('projects', 'readonly');
      const store = tx.objectStore('projects');
      const request = store.get(id);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || null);
    });
  }

  async deleteProject(id: string): Promise<void> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');

      store.delete(id);

      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('deleteProject: transaction aborted'));
    });
  }

  async listProjects(): Promise<Project[]> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('projects', 'readonly');
      const store = tx.objectStore('projects');
      const index = store.index('modified');
      const request = index.getAll();

      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const projects = request.result as Project[];
        // Sort by modified descending — spread to avoid mutating the IDB result
        resolve([...projects].sort((a, b) => b.modified - a.modified));
      };
    });
  }

  async saveVersion(version: ProjectVersion): Promise<void> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('versions', 'readwrite');
      const store = tx.objectStore('versions');

      store.put(version);

      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('saveVersion: transaction aborted'));
    });
  }

  async getVersions(projectId: string): Promise<ProjectVersion[]> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('versions', 'readonly');
      const store = tx.objectStore('versions');
      const index = store.index('projectId');
      const request = index.getAll(projectId);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const versions = request.result as ProjectVersion[];
        resolve([...versions].sort((a, b) => b.timestamp - a.timestamp));
      };
    });
  }

  // ============================================================
  // Media blobs — 取り込んだ素材の実体をリロード後も残す
  // ============================================================

  /** 素材の実体を保存する (同じ ID なら上書き)。 */
  async putMedia(record: StoredMedia): Promise<void> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('media', 'readwrite');
      tx.objectStore('media').put(record);
      // 書き込みの受理 (onsuccess) ではなく確定 (oncomplete) を待つ。
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('putMedia: transaction aborted'));
    });
  }

  /** 素材の実体を取り出す (無ければ null)。 */
  async getMedia(id: string): Promise<StoredMedia | null> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('media', 'readonly');
      const request = tx.objectStore('media').get(id);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve((request.result as StoredMedia | undefined) ?? null);
    });
  }

  /** 保存済み素材を取り込み順 (古い順) に列挙する。 */
  async listMedia(): Promise<StoredMedia[]> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('media', 'readonly');
      const request = tx.objectStore('media').getAll();
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const records = request.result as StoredMedia[];
        resolve([...records].sort((a, b) => a.savedAt - b.savedAt));
      };
    });
  }

  /** 素材の実体を削除する。 */
  async deleteMedia(id: string): Promise<void> {
    if (!this.db) await this.open();

    return new Promise((resolve, reject) => {
      const tx = this.requireDB().transaction('media', 'readwrite');
      tx.objectStore('media').delete(id);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('deleteMedia: transaction aborted'));
    });
  }
}

// ============================================================
// Project Manager
// ============================================================

export class ProjectManager {
  private db: ProjectDB;
  private currentProject: Project | null = null;
  private autosaveInterval: number | null = null;
  private isDirty = false;
  private listeners: Set<() => void> = new Set();

  constructor() {
    this.db = new ProjectDB();
  }

  async init(): Promise<void> {
    await this.db.open();
  }

  // ============================================================
  // Project Operations
  // ============================================================

  async createProject(name: string, settings?: Partial<ProjectSettings>): Promise<Project> {
    const project = createDefaultProject(name);
    
    if (settings) {
      project.settings = { ...project.settings, ...settings };
    }

    await this.db.saveProject(project);
    this.currentProject = project;
    this.startAutosave();
    this.notify();
    
    return project;
  }

  async openProject(id: string): Promise<Project | null> {
    const loaded = await this.db.loadProject(id);
    if (!loaded) return null;

    // Migrate forward: a project stored by an older build must still open.
    const project = migrateProject(loaded);
    this.currentProject = project;
    this.isDirty = false;
    this.startAutosave();
    this.notify();

    return project;
  }

  async saveProject(): Promise<void> {
    if (!this.currentProject) return;

    await this.db.saveProject(this.currentProject);
    this.isDirty = false;
    this.notify();
  }

  async saveProjectAs(name: string): Promise<Project> {
    if (!this.currentProject) {
      return this.createProject(name);
    }

    // Deep clone via JSON round-trip to prevent nested objects (timeline.clips,
    // media, markers, settings) being shared between the original and the copy.
    // Shallow spread would cause addClip/addMedia to mutate both projects.
    const newProject: Project = {
      ...(JSON.parse(JSON.stringify(this.currentProject)) as Project),
      id: crypto.randomUUID(),
      name,
      created: Date.now(),
      modified: Date.now(),
      version: 1,
    };

    await this.db.saveProject(newProject);
    this.currentProject = newProject;
    this.isDirty = false;
    this.notify();

    return newProject;
  }

  async closeProject(): Promise<void> {
    if (this.isDirty && this.currentProject) {
      await this.saveProject();
    }

    this.stopAutosave();
    this.currentProject = null;
    this.isDirty = false;
    this.notify();
  }

  async deleteProject(id: string): Promise<void> {
    await this.db.deleteProject(id);
    
    if (this.currentProject?.id === id) {
      this.currentProject = null;
      this.stopAutosave();
    }
    
    this.notify();
  }

  async listProjects(): Promise<Project[]> {
    return this.db.listProjects();
  }

  // ============================================================
  // Version Control
  // ============================================================

  async createVersion(name: string): Promise<ProjectVersion | null> {
    if (!this.currentProject) return null;

    const version: ProjectVersion = {
      id: crypto.randomUUID(),
      projectId: this.currentProject.id,
      timestamp: Date.now(),
      name,
      data: JSON.stringify(this.currentProject)
    };

    await this.db.saveVersion(version);
    return version;
  }

  async restoreVersion(versionId: string): Promise<boolean> {
    const versions = await this.getVersions();
    const version = versions.find(v => v.id === versionId);
    
    if (!version) return false;

    try {
      const project = migrateProject(JSON.parse(version.data));
      project.modified = Date.now();
      project.version++;

      this.currentProject = project;
      await this.db.saveProject(project);
      this.notify();

      return true;
    } catch {
      return false;
    }
  }

  async getVersions(): Promise<ProjectVersion[]> {
    if (!this.currentProject) return [];
    return this.db.getVersions(this.currentProject.id);
  }

  // ============================================================
  // Autosave
  // ============================================================

  private startAutosave(): void {
    this.stopAutosave();
    
    // Autosave every 30 seconds
    this.autosaveInterval = window.setInterval(() => {
      if (this.isDirty && this.currentProject) {
        this.saveProject().catch(e => log.error('Autosave failed:', e));
      }
    }, 30000);
  }

  private stopAutosave(): void {
    if (this.autosaveInterval) {
      clearInterval(this.autosaveInterval);
      this.autosaveInterval = null;
    }
  }

  markDirty(): void {
    this.isDirty = true;
  }

  // ============================================================
  // Export/Import
  // ============================================================

  async exportProject(): Promise<Blob> {
    if (!this.currentProject) {
      throw new Error('No project open');
    }

    const data = JSON.stringify(this.currentProject, null, 2);
    return new Blob([data], { type: 'application/json' });
  }

  async importProject(file: File): Promise<Project> {
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`Invalid project file: ${(err as Error).message}`);
    }
    // Migrate/validate untrusted external project data; refuses newer-schema
    // files and backfills older ones instead of casting blindly.
    const data = migrateProject(parsed);

    // Generate new ID to avoid conflicts
    data.id = crypto.randomUUID();
    data.created = Date.now();
    data.modified = Date.now();

    await this.db.saveProject(data);
    this.currentProject = data;
    this.startAutosave();
    this.notify();

    return data;
  }

  // ============================================================
  // State Access
  // ============================================================

  getCurrentProject(): Project | null {
    return this.currentProject;
  }

  isProjectDirty(): boolean {
    return this.isDirty;
  }

  // ============================================================
  // Timeline Operations
  // ============================================================

  updateTimeline(timeline: Partial<TimelineData>): void {
    if (!this.currentProject) return;

    this.currentProject.timeline = {
      ...this.currentProject.timeline,
      ...timeline
    };
    this.isDirty = true;
    this.notify();
  }

  /**
   * Replace the project's caption snapshot.
   *
   * CaptionManager remains the editing-time owner; this method stores a deep
   * copy so subsequent caption edits do not mutate the project object until the
   * next explicit synchronization/save.
   */
  updateCaptions(captions: CaptionTrack[]): void {
    if (!this.currentProject) return;

    this.currentProject.captions = captions.map((track) => ({
      ...track,
      captions: track.captions.map((caption) => ({
        ...caption,
        style: { ...caption.style },
        position: { ...caption.position },
      })),
    }));
    this.isDirty = true;
    this.notify();
  }

  addClip(clip: ClipData): void {
    if (!this.currentProject) return;

    this.currentProject.timeline.clips.push(clip);
    this.isDirty = true;
    this.notify();
  }

  updateClip(clipId: string, updates: Partial<ClipData>): void {
    if (!this.currentProject) return;

    const clip = this.currentProject.timeline.clips.find(c => c.id === clipId);
    if (clip) {
      Object.assign(clip, updates);
      this.isDirty = true;
      this.notify();
    }
  }

  removeClip(clipId: string): void {
    if (!this.currentProject) return;

    this.currentProject.timeline.clips = this.currentProject.timeline.clips.filter(
      c => c.id !== clipId
    );
    this.isDirty = true;
    this.notify();
  }

  // ============================================================
  // Media Operations
  // ============================================================

  addMedia(media: MediaReference): void {
    if (!this.currentProject) return;

    this.currentProject.media.push(media);
    this.isDirty = true;
    this.notify();
  }

  removeMedia(mediaId: string): void {
    if (!this.currentProject) return;

    this.currentProject.media = this.currentProject.media.filter(m => m.id !== mediaId);
    // Drop clips referencing the removed media too, or they'd point at a
    // MediaReference that no longer exists once the project is saved/reloaded.
    this.currentProject.timeline.clips = this.currentProject.timeline.clips.filter(
      c => c.mediaId !== mediaId
    );
    this.isDirty = true;
    this.notify();
  }

  // ============================================================
  // Media Blobs — 素材の実体をリロード後も残す
  // ============================================================

  /**
   * 取り込んだ素材の実体を保存する。
   *
   * `addMedia()` が保存するのはメタデータ参照だけで、実体 (File) はメモリ上の
   * blob URL にしか存在しない。リロードするとその URL は無効になり、復元された
   * タイムラインは**存在しない素材を指すクリップの集まり**になってしまう。
   * 実体を IndexedDB に置くことで、編集の続きが翌日でも成立する。
   *
   * 保存に失敗しても取り込み自体は成立させたいため、呼び出し側が握り潰せるよう
   * 例外はそのまま伝える (呼び出し側で warn するだけにできる)。
   */
  async saveMediaBlob(record: Omit<StoredMedia, 'savedAt' | 'projectId'>): Promise<void> {
    await this.db.putMedia({
      ...record,
      savedAt: Date.now(),
      projectId: this.currentProject?.id,
    });
  }

  /** 保存済み素材を取り込み順に返す (起動時の復元用)。 */
  async listMediaBlobs(): Promise<StoredMedia[]> {
    return this.db.listMedia();
  }

  /** 保存済み素材を1件返す (無ければ null)。 */
  async getMediaBlob(id: string): Promise<StoredMedia | null> {
    return this.db.getMedia(id);
  }

  /** 保存済み素材の実体を削除する。 */
  async deleteMediaBlob(id: string): Promise<void> {
    await this.db.deleteMedia(id);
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

export default ProjectManager;
