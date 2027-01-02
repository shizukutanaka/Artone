/**
 * Tests for project/project-manager.ts
 *
 * ProjectDB uses IndexedDB, which is not available in the vitest/jsdom
 * environment. We stub ProjectDB at the module boundary via vi.mock so that
 * all pure-logic tests in ProjectManager can run without a real IDB.
 *
 * # AI generated (reviewed)
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  ProjectManager,
  migrateProject,
  PROJECT_SCHEMA_VERSION,
  type Project,
  type ClipData,
  type MediaReference,
} from '../project/project-manager';

// ============================================================
// Stub IndexedDB dependency
// ============================================================

// ProjectDB uses IndexedDB, unavailable in jsdom. Rather than emulate
// IDBDatabase, we override the private db's methods on each ProjectManager
// instance with an in-memory implementation via type assertion.

/** Patch the internal ProjectDB on a ProjectManager to avoid real IndexedDB. */
async function patchDB(manager: ProjectManager): Promise<void> {
  // Project storage (in-memory)
  const store: Map<string, Project> = new Map();
  const versionStore: Map<string, { id: string; projectId: string; timestamp: number; name: string; data: string }> = new Map();

  const db = (manager as unknown as { db: Record<string, unknown> }).db;

  db.open = async () => {};

  db.saveProject = async (project: Project) => {
    project.modified = Date.now();
    project.version = (project.version ?? 0) + 1;
    store.set(project.id, JSON.parse(JSON.stringify(project)));
  };

  db.loadProject = async (id: string): Promise<Project | null> => {
    return store.get(id) ? JSON.parse(JSON.stringify(store.get(id))) : null;
  };

  db.deleteProject = async (id: string): Promise<void> => {
    store.delete(id);
  };

  db.listProjects = async (): Promise<Project[]> => {
    return Array.from(store.values()).sort((a, b) => b.modified - a.modified);
  };

  db.saveVersion = async (v: { id: string; projectId: string; timestamp: number; name: string; data: string }) => {
    versionStore.set(v.id, { ...v });
  };

  db.getVersions = async (projectId: string) => {
    return Array.from(versionStore.values())
      .filter(v => v.projectId === projectId)
      .sort((a, b) => b.timestamp - a.timestamp);
  };
}

// ============================================================
// ProjectDB.open — concurrency / re-entrancy
// ============================================================

describe('ProjectDB.open() — concurrent first calls', () => {
  it('opens the database only once when methods race before init', async () => {
    // Use the REAL ProjectDB (no patchDB) against the fake-indexeddb global.
    // Several methods lazily open via "if (!this.db) await this.open()"; firing
    // them concurrently must not open multiple connections / leak IDBDatabases.
    const pm = new ProjectManager();
    const db = (pm as unknown as { db: { open(): Promise<void> } }).db;
    const openSpy = vi.spyOn(indexedDB, 'open');

    await Promise.all([db.open(), db.open(), db.open()]);

    expect(openSpy).toHaveBeenCalledTimes(1); // memoised in-flight open
    openSpy.mockRestore();
  });

  it('open() is a no-op once the database is already open', async () => {
    const pm = new ProjectManager();
    const db = (pm as unknown as { db: { open(): Promise<void> } }).db;
    await db.open();
    const openSpy = vi.spyOn(indexedDB, 'open');
    // 直前のテストも同じ global を spy しており、その呼び出し履歴が
    // 引き継がれることがある (vitest 4 で表面化)。このテストが見たいのは
    // 「**この時点以降に**再オープンしないこと」なので、明示的に履歴を空にして
    // 実行順から独立させる。
    openSpy.mockClear();
    await db.open(); // already open → must not reopen
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });
});

// ============================================================
// createProject
// ============================================================

describe('ProjectManager.createProject()', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
  });

  it('creates a project with the given name', async () => {
    const p = await pm.createProject('My Video');
    expect(p.name).toBe('My Video');
  });

  it('sets default 1920×1080 settings', async () => {
    const p = await pm.createProject('Test');
    expect(p.settings.width).toBe(1920);
    expect(p.settings.height).toBe(1080);
  });

  it('merges custom settings', async () => {
    const p = await pm.createProject('4K', { width: 3840, height: 2160 });
    expect(p.settings.width).toBe(3840);
    expect(p.settings.height).toBe(2160);
    expect(p.settings.fps).toBe(30); // default preserved
  });

  it('sets currentProject', async () => {
    const p = await pm.createProject('Proj');
    expect(pm.getCurrentProject()!.name).toBe('Proj');
    expect(pm.getCurrentProject()!.id).toBe(p.id);
  });

  it('notifies listeners on creation', async () => {
    const fn = vi.fn();
    pm.subscribe(fn);
    await pm.createProject('X');
    expect(fn).toHaveBeenCalled();
  });
});

// ============================================================
// openProject / closeProject
// ============================================================

describe('openProject() / closeProject()', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
  });

  it('openProject returns null for unknown id', async () => {
    const result = await pm.openProject('nonexistent');
    expect(result).toBeNull();
    expect(pm.getCurrentProject()).toBeNull();
  });

  it('openProject sets currentProject', async () => {
    const p = await pm.createProject('Proj');
    await pm.closeProject();
    const reopened = await pm.openProject(p.id);
    expect(reopened!.name).toBe('Proj');
    expect(pm.getCurrentProject()!.id).toBe(p.id);
  });

  it('closeProject clears currentProject', async () => {
    await pm.createProject('Proj');
    await pm.closeProject();
    expect(pm.getCurrentProject()).toBeNull();
  });

  it('closeProject saves when dirty', async () => {
    await pm.createProject('Proj');
    pm.markDirty();
    expect(pm.isProjectDirty()).toBe(true);
    await pm.closeProject();
    expect(pm.isProjectDirty()).toBe(false);
  });
});

// ============================================================
// saveProjectAs — REGRESSION: deep copy of nested objects
// ============================================================

describe('saveProjectAs()', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
  });

  it('creates a project with a new id', async () => {
    const orig = await pm.createProject('Original');
    const copy = await pm.saveProjectAs('Copy');
    expect(copy.id).not.toBe(orig.id);
  });

  it('uses the new name', async () => {
    await pm.createProject('Original');
    const copy = await pm.saveProjectAs('My Copy');
    expect(copy.name).toBe('My Copy');
  });

  it('REGRESSION: addClip after saveProjectAs does not mutate the original in-memory project', async () => {
    // Hold a reference to the original in-memory project object.
    const orig = await pm.createProject('Original');

    // Add a clip — this mutates currentProject, which is `orig`.
    const clip1: ClipData = {
      id: 'c1', trackId: 'v1', mediaId: 'm1', startTime: 0, duration: 5,
      mediaIn: 0, mediaOut: 5,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
      effects: []
    };
    pm.addClip(clip1);
    expect(orig.timeline.clips.map(c => c.id)).toEqual(['c1']);

    // Save as a copy — currentProject becomes the (deep-cloned) copy.
    await pm.saveProjectAs('Copy');

    // Add a clip to the copy only.
    const clip2: ClipData = {
      id: 'c2', trackId: 'v1', mediaId: 'm2', startTime: 5, duration: 5,
      mediaIn: 0, mediaOut: 5,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
      effects: []
    };
    pm.addClip(clip2); // mutates the COPY (currentProject)

    // With the shallow-copy bug, copy.timeline === orig.timeline so clip2 would
    // also appear in orig. With the deep-clone fix, orig is untouched.
    expect(orig.timeline.clips.map(c => c.id)).toEqual(['c1']);
  });

  it('REGRESSION: updateTimeline on copy does not affect original in-memory project', async () => {
    const orig = await pm.createProject('Original');

    await pm.saveProjectAs('Copy');
    pm.updateTimeline({ duration: 999 });

    // updateTimeline replaces currentProject.timeline; with shallow copy the
    // original shared the same timeline object. Verify the original's duration
    // is unchanged (it was 0 at creation).
    expect(orig.timeline.duration).toBe(0);
  });

  it('saveProjectAs with no current project creates a new one', async () => {
    const p = await pm.saveProjectAs('New');
    expect(p.name).toBe('New');
  });
});

// ============================================================
// deleteProject
// ============================================================

describe('deleteProject()', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
  });

  it('deletes the project from storage', async () => {
    const p = await pm.createProject('Proj');
    await pm.deleteProject(p.id);
    const projects = await pm.listProjects();
    expect(projects.find(x => x.id === p.id)).toBeUndefined();
  });

  it('clears currentProject when current is deleted', async () => {
    const p = await pm.createProject('Proj');
    await pm.deleteProject(p.id);
    expect(pm.getCurrentProject()).toBeNull();
  });
});

// ============================================================
// listProjects
// ============================================================

describe('listProjects()', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
  });

  it('lists all saved projects', async () => {
    await pm.createProject('A');
    await pm.saveProjectAs('B');
    await pm.saveProjectAs('C');
    const list = await pm.listProjects();
    expect(list.length).toBeGreaterThanOrEqual(3);
  });
});

// ============================================================
// Timeline operations
// ============================================================

describe('Timeline operations', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    await pm.createProject('Proj');
  });

  const clip: ClipData = {
    id: 'c1', trackId: 'v1', mediaId: 'm1', startTime: 0, duration: 5,
    mediaIn: 0, mediaOut: 5,
    transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
    effects: []
  };

  it('addClip appends clip and marks dirty', () => {
    pm.addClip(clip);
    expect(pm.getCurrentProject()!.timeline.clips).toHaveLength(1);
    expect(pm.isProjectDirty()).toBe(true);
  });

  it('updateClip modifies existing clip', () => {
    pm.addClip(clip);
    pm.updateClip('c1', { duration: 10 });
    expect(pm.getCurrentProject()!.timeline.clips[0].duration).toBe(10);
  });

  it('removeClip removes the clip', () => {
    pm.addClip(clip);
    pm.removeClip('c1');
    expect(pm.getCurrentProject()!.timeline.clips).toHaveLength(0);
  });

  it('updateTimeline merges partial update', () => {
    pm.updateTimeline({ duration: 60 });
    expect(pm.getCurrentProject()!.timeline.duration).toBe(60);
    // Existing tracks preserved
    expect(pm.getCurrentProject()!.timeline.tracks.length).toBeGreaterThan(0);
  });
});

// ============================================================
// Media operations
// ============================================================

describe('Media operations', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    await pm.createProject('Proj');
  });

  const media: MediaReference = {
    id: 'm1', name: 'video.mp4', type: 'video', path: '/media/video.mp4',
    duration: 60, width: 1920, height: 1080, fps: 30, size: 1024, hash: 'abc'
  };

  it('addMedia adds a media reference', () => {
    pm.addMedia(media);
    expect(pm.getCurrentProject()!.media).toHaveLength(1);
    expect(pm.isProjectDirty()).toBe(true);
  });

  it('removeMedia removes the reference', () => {
    pm.addMedia(media);
    pm.removeMedia('m1');
    expect(pm.getCurrentProject()!.media).toHaveLength(0);
  });

  it('REGRESSION: removeMedia also drops clips referencing the removed media', () => {
    pm.addMedia(media);
    const clip: ClipData = {
      id: 'c1', trackId: 'v1', mediaId: 'm1', startTime: 0, duration: 5,
      mediaIn: 0, mediaOut: 5,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
      effects: []
    };
    pm.addClip(clip);
    pm.removeMedia('m1');
    expect(pm.getCurrentProject()!.media).toHaveLength(0);
    expect(pm.getCurrentProject()!.timeline.clips).toHaveLength(0);
  });

  it('removeMedia leaves clips referencing other media untouched', () => {
    pm.addMedia(media);
    pm.addMedia({ ...media, id: 'm2' });
    const keep: ClipData = {
      id: 'c1', trackId: 'v1', mediaId: 'm2', startTime: 0, duration: 5,
      mediaIn: 0, mediaOut: 5,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
      effects: []
    };
    pm.addClip(keep);
    pm.removeMedia('m1');
    expect(pm.getCurrentProject()!.timeline.clips.map(c => c.id)).toEqual(['c1']);
  });
});

// ============================================================
// exportProject
// ============================================================

describe('exportProject()', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
  });

  it('returns a JSON blob with the project data', async () => {
    const created = await pm.createProject('Export Test');
    const blob = await pm.exportProject();
    expect(blob.type).toBe('application/json');
    // The serialized project name length is reflected in the blob size; jsdom's
    // Blob lacks a working .text()/Response reader, so verify size + identity.
    const expectedJson = JSON.stringify(created, null, 2);
    expect(blob.size).toBe(expectedJson.length);
    expect(expectedJson).toContain('"name": "Export Test"');
  });

  it('throws when no project is open', async () => {
    await expect(pm.exportProject()).rejects.toThrow('No project open');
  });
});

// ============================================================
// Version control
// ============================================================

describe('createVersion() / getVersions() / restoreVersion()', () => {
  let pm: ProjectManager;

  beforeEach(async () => {
    pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    await pm.createProject('Versioned');
  });

  it('createVersion returns null when no current project', async () => {
    await pm.closeProject();
    expect(await pm.createVersion('v1')).toBeNull();
  });

  it('createVersion returns a version with the given name', async () => {
    const v = await pm.createVersion('First Save');
    expect(v!.name).toBe('First Save');
    expect(v!.projectId).toBe(pm.getCurrentProject()!.id);
  });

  it('getVersions returns created versions', async () => {
    await pm.createVersion('v1');
    await pm.createVersion('v2');
    const versions = await pm.getVersions();
    expect(versions.length).toBeGreaterThanOrEqual(2);
  });

  it('getVersions returns empty when no current project', async () => {
    await pm.closeProject();
    expect(await pm.getVersions()).toEqual([]);
  });

  it('restoreVersion restores the project state', async () => {
    // Capture version before adding clip
    const v = await pm.createVersion('before-clip');

    pm.addClip({
      id: 'c1', trackId: 'v1', mediaId: 'm1', startTime: 0, duration: 5,
      mediaIn: 0, mediaOut: 5,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
      effects: []
    });
    expect(pm.getCurrentProject()!.timeline.clips).toHaveLength(1);

    const success = await pm.restoreVersion(v!.id);
    expect(success).toBe(true);
    // After restore, clips should be gone
    expect(pm.getCurrentProject()!.timeline.clips).toHaveLength(0);
  });

  it('restoreVersion returns false for unknown version', async () => {
    expect(await pm.restoreVersion('nonexistent')).toBe(false);
  });
});

// ============================================================
// markDirty / isProjectDirty
// ============================================================

describe('markDirty / isProjectDirty', () => {
  it('starts not dirty', async () => {
    const pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    await pm.createProject('X');
    // After createProject, the project was just saved so isDirty should be false
    expect(pm.isProjectDirty()).toBe(false);
  });

  it('markDirty sets dirty flag', async () => {
    const pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    await pm.createProject('X');
    pm.markDirty();
    expect(pm.isProjectDirty()).toBe(true);
  });
});

// ============================================================
// subscribe / unsubscribe
// ============================================================

describe('subscribe()', () => {
  it('listener receives notifications on mutations', async () => {
    const pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    const fn = vi.fn();
    pm.subscribe(fn);
    await pm.createProject('A');
    expect(fn).toHaveBeenCalled();
  });

  it('unsubscribe stops notifications', async () => {
    const pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    const fn = vi.fn();
    const unsub = pm.subscribe(fn);
    unsub();
    await pm.createProject('A');
    expect(fn).not.toHaveBeenCalled();
  });
});

// ============================================================
// Schema versioning / migration (10-year backward & forward compat)
// ============================================================

const COMPLETE_VALID_PROJECT = {
  id: 'project-1',
  name: 'Complete',
  created: 1000,
  modified: 2000,
  version: 7,
  schemaVersion: PROJECT_SCHEMA_VERSION,
  settings: {
    width: 3840,
    height: 2160,
    fps: 60,
    sampleRate: 96000,
    colorSpace: 'rec2020',
    bitDepth: 10,
  },
  timeline: {
    tracks: [
      { id: 'v1', name: 'Video 1', type: 'video', height: 80, muted: false, locked: true },
    ],
    clips: [
      {
        id: 'clip-1',
        trackId: 'v1',
        mediaId: 'media-1',
        startTime: 1,
        duration: 5,
        mediaIn: 2,
        mediaOut: 7,
        transform: { x: 10, y: 20, scaleX: 2, scaleY: 0.5, rotation: 45, opacity: 0.8 },
        effects: [{ id: 'fx-1', type: 'blur', enabled: true, params: { amount: 3 } }],
      },
    ],
    duration: 20,
    playhead: 4,
  },
  media: [
    {
      id: 'media-1',
      name: 'video.mp4',
      type: 'video',
      path: '/media/video.mp4',
      duration: 60,
      width: 3840,
      height: 2160,
      fps: 60,
      sampleRate: 48000,
      channels: 2,
      size: 1024,
      hash: 'abc',
    },
  ],
  markers: [
    { id: 'marker-1', time: 3, name: 'Chapter', color: '#fff', type: 'chapter', notes: 'note' },
  ],
  captions: [],
  metadata: {
    author: 'author',
    description: 'description',
    tags: ['tag-a', 'tag-b'],
    thumbnail: 'data:image/png;base64,abc',
  },
};

describe('migrateProject() — version evolution', () => {
  it('stamps the current schema version on a normalised project', () => {
    const p = migrateProject({ id: 'x', name: 'N', timeline: { tracks: [], clips: [] } });
    expect(p.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
  });

  it('backfills fields missing from an older-shaped project', () => {
    // A project written before metadata/markers/settings existed must still load.
    const old = { id: 'legacy', name: 'Legacy', timeline: { tracks: [{ id: 'v1' }] } };
    const p = migrateProject(old);
    expect(p.settings.width).toBe(1920);       // default settings filled in
    expect(p.settings.fps).toBe(30);
    expect(p.media).toEqual([]);               // missing arrays default to empty
    expect(p.markers).toEqual([]);
    expect(p.captions).toEqual([]);
    expect(p.metadata.tags).toEqual([]);       // missing metadata filled in
    expect(p.timeline.clips).toEqual([]);
    expect(p.timeline.duration).toBe(0);
    expect((p.timeline.tracks[0] as { id: string }).id).toBe('v1'); // real data preserved
  });

  it('preserves a partial settings object while filling the rest', () => {
    const p = migrateProject({ id: 'x', name: 'N', settings: { fps: 60 } });
    expect(p.settings.fps).toBe(60);           // provided value kept
    expect(p.settings.height).toBe(1080);      // missing value defaulted
  });

  it('refuses a project written by a NEWER app instead of misreading it', () => {
    expect(() =>
      migrateProject({ id: 'x', name: 'Future', schemaVersion: PROJECT_SCHEMA_VERSION + 1 }),
    ).toThrow(/newer than supported/i);
  });

  it('rejects non-object input with a clear error', () => {
    expect(() => migrateProject(null)).toThrow(/expected an object/i);
    expect(() => migrateProject('nope')).toThrow(/expected an object/i);
  });

  it('treats a missing schemaVersion as v1 (legacy files)', () => {
    const p = migrateProject({ id: 'x', name: 'N' });
    expect(p.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
  });

  it('passes a complete valid project through unchanged', () => {
    expect(migrateProject(COMPLETE_VALID_PROJECT)).toEqual(COMPLETE_VALID_PROJECT);
  });

  it('REGRESSION: normalises corrupt settings and scalar project/timeline fields', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(123456789);
    try {
      const p = migrateProject({
        created: NaN,
        modified: Infinity,
        version: 'not-a-number',
        settings: {
          width: '1920',
          height: -1080,
          fps: NaN,
          sampleRate: Infinity,
          colorSpace: 'srgb',
          bitDepth: 16,
        },
        timeline: { tracks: [], clips: [], duration: Infinity, playhead: -1 },
      });

      expect(p.settings).toEqual({
        width: 1920,
        height: 1080,
        fps: 30,
        sampleRate: 48000,
        colorSpace: 'rec709',
        bitDepth: 8,
      });
      expect(p.created).toBe(123456789);
      expect(p.modified).toBe(123456789);
      expect(p.version).toBe(1);
      expect(p.timeline.duration).toBe(0);
      expect(p.timeline.playhead).toBe(0);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('REGRESSION: drops malformed track elements and normalises corrupt track fields', () => {
    const validTrack = { id: 'a1', name: 'Audio 1', type: 'audio', height: 50, muted: true, locked: false };
    const p = migrateProject({
      timeline: {
        tracks: [
          null,
          'track-as-string',
          { id: 42, name: 99, type: 'subtitle', height: '80', muted: 1, locked: true },
          validTrack,
        ],
        clips: [],
      },
    });

    expect(p.timeline.tracks).toHaveLength(2);
    const repaired = p.timeline.tracks[0];
    expect(typeof repaired.id).toBe('string');
    expect(repaired.id.length).toBeGreaterThan(0);
    expect(repaired).toMatchObject({ name: '', type: 'video', height: 0, muted: false, locked: true });
    expect(p.timeline.tracks[1]).toEqual(validTrack);
  });

  it('REGRESSION: repairs negative track height to zero and preserves non-negative heights', () => {
    const p = migrateProject({
      timeline: {
        tracks: [
          { id: 'negative-height', height: -50 },
          { id: 'zero-height', height: 0 },
          { id: 'positive-height', height: 80 },
        ],
        clips: [],
      },
    });

    expect(p.timeline.tracks.map((track) => track.height)).toEqual([0, 0, 80]);
  });

  it('REGRESSION: drops malformed clip elements and normalises corrupt clip fields', () => {
    const validEffect = { id: 'fx-1', type: 'blur', enabled: true, params: { amount: 3 } };
    const p = migrateProject({
      timeline: {
        tracks: [],
        clips: [
          null,
          7,
          {
            id: 123,
            trackId: 456,
            mediaId: {},
            startTime: '0',
            duration: Infinity,
            mediaIn: NaN,
            mediaOut: undefined,
            transform: {
              x: NaN,
              y: '20',
              scaleX: Infinity,
              scaleY: null,
              rotation: '45',
              opacity: '0.8',
            },
            effects: [null, 'effect-as-string', validEffect],
          },
          { id: 'clip-2', effects: 'not-an-array' },
        ],
      },
    });

    expect(p.timeline.clips).toHaveLength(2);
    const repaired = p.timeline.clips[0];
    expect(typeof repaired.id).toBe('string');
    expect(repaired.id.length).toBeGreaterThan(0);
    expect(repaired.trackId).toBe('');
    expect(repaired.mediaId).toBe('');
    expect(repaired.startTime).toBe(0);
    expect(repaired.duration).toBe(0);
    expect(repaired.mediaIn).toBe(0);
    expect(repaired.mediaOut).toBe(0);
    expect(repaired.transform).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 });
    expect(repaired.effects).toEqual([validEffect]);
    expect(p.timeline.clips[1].effects).toEqual([]);
  });

  it('REGRESSION: repairs negative clip time fields to zero', () => {
    const p = migrateProject({
      timeline: {
        tracks: [],
        clips: [
          {
            id: 'clip-negative-times',
            trackId: 'v1',
            mediaId: 'm1',
            startTime: -5,
            duration: -2,
            mediaIn: -1,
            mediaOut: -3,
          },
        ],
      },
    });

    expect(p.timeline.clips[0]).toMatchObject({
      startTime: 0,
      duration: 0,
      mediaIn: 0,
      mediaOut: 0,
    });
  });

  it('REGRESSION: repairs clip mediaOut earlier than mediaIn', () => {
    const p = migrateProject({
      timeline: {
        tracks: [],
        clips: [
          {
            id: 'clip-crossed-media-range',
            trackId: 'v1',
            mediaId: 'm1',
            startTime: 0,
            duration: 5,
            mediaIn: 4,
            mediaOut: 2,
          },
        ],
      },
    });

    expect(p.timeline.clips[0].mediaIn).toBe(4);
    expect(p.timeline.clips[0].mediaOut).toBe(4);
  });

  it('REGRESSION: preserves a valid clip time range unchanged', () => {
    const validClip = {
      id: 'clip-valid-times',
      trackId: 'v1',
      mediaId: 'm1',
      startTime: 0,
      duration: 5,
      mediaIn: 2,
      mediaOut: 7,
      transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 },
      effects: [],
    };
    const p = migrateProject({
      timeline: {
        tracks: [],
        clips: [validClip],
      },
    });

    expect(p.timeline.clips[0]).toEqual(validClip);
  });

  it('REGRESSION: normalises corrupt effect fields inside clips instead of trusting element shape', () => {
    // Bug: clip effects were only filtered with isRecord, so any object —
    // including { foo: 'bar' } or fields of the wrong type — passed through
    // claiming to be EffectData (non-string id/type, non-boolean enabled,
    // non-Record params) and reached the render pipeline unvalidated.
    const validEffect = { id: 'fx-ok', type: 'blur', enabled: true, params: { amount: 3 } };
    const p = migrateProject({
      timeline: {
        tracks: [],
        clips: [
          {
            id: 'clip-1',
            effects: [
              null,
              'effect-as-string',
              42,
              { id: 123, type: 42, enabled: 'yes', params: 'nope' },
              { foo: 'bar' },
              { id: 'fx-partial', type: 'glow' },
              validEffect,
            ],
          },
        ],
      },
    });

    const effects = p.timeline.clips[0].effects;
    expect(effects).toHaveLength(4);

    // Corrupt fields are reset to safe defaults; a fresh id is assigned.
    expect(typeof effects[0].id).toBe('string');
    expect(effects[0].id.length).toBeGreaterThan(0);
    expect(effects[0]).toMatchObject({ type: '', enabled: false, params: {} });

    // An object with no valid fields still becomes a well-formed EffectData.
    expect(typeof effects[1].id).toBe('string');
    expect(effects[1].id.length).toBeGreaterThan(0);
    expect(effects[1]).toMatchObject({ type: '', enabled: false, params: {} });

    // A partially-valid effect keeps its good fields and fills the rest.
    expect(effects[2]).toEqual({ id: 'fx-partial', type: 'glow', enabled: false, params: {} });

    // A fully valid effect passes through unchanged.
    expect(effects[3]).toEqual(validEffect);
  });

  it('REGRESSION: preserves a fully valid clip effect unchanged', () => {
    const validEffect = { id: 'fx-1', type: 'blur', enabled: true, params: { amount: 3, curve: 'ease' } };
    const p = migrateProject({
      timeline: { tracks: [], clips: [{ id: 'clip-1', effects: [validEffect] }] },
    });
    expect(p.timeline.clips[0].effects).toEqual([validEffect]);
  });

  it('REGRESSION: drops malformed media elements and normalises corrupt media fields', () => {
    const p = migrateProject({
      media: [
        null,
        12,
        {
          id: 99,
          name: null,
          type: 'subtitle',
          path: false,
          duration: Infinity,
          size: NaN,
          hash: [],
          width: NaN,
          height: 1080,
          fps: '30',
          sampleRate: 48000,
          channels: Infinity,
        },
      ],
    });

    expect(p.media).toHaveLength(1);
    const repaired = p.media[0];
    expect(typeof repaired.id).toBe('string');
    expect(repaired.id.length).toBeGreaterThan(0);
    expect(repaired).toMatchObject({
      name: '',
      type: 'video',
      path: '',
      duration: 0,
      size: 0,
      hash: '',
      height: 1080,
      sampleRate: 48000,
    });
    expect(repaired).not.toHaveProperty('width');
    expect(repaired).not.toHaveProperty('fps');
    expect(repaired).not.toHaveProperty('channels');
  });

  it('REGRESSION: repairs negative media duration/size and omits negative optional metadata', () => {
    const p = migrateProject({
      media: [
        {
          id: 'negative-media-values',
          duration: -3,
          size: -100,
          width: -640,
          height: -480,
          fps: -24,
          sampleRate: -44100,
          channels: -2,
        },
      ],
    });

    const repaired = p.media[0];
    expect(repaired.duration).toBe(0);
    expect(repaired.size).toBe(0);
    expect(repaired).not.toHaveProperty('width');
    expect(repaired).not.toHaveProperty('height');
    expect(repaired).not.toHaveProperty('fps');
    expect(repaired).not.toHaveProperty('sampleRate');
    expect(repaired).not.toHaveProperty('channels');
  });

  it('REGRESSION: preserves non-negative media numeric fields unchanged', () => {
    const validMedia = {
      id: 'valid-media-values',
      name: 'video.mp4',
      type: 'video',
      path: '/media/video.mp4',
      duration: 0,
      width: 0,
      height: 1080,
      fps: 0,
      sampleRate: 48000,
      channels: 0,
      size: 0,
      hash: 'abc',
    };
    const p = migrateProject({ media: [validMedia] });

    expect(p.media[0]).toEqual(validMedia);
  });

  it('REGRESSION: drops malformed marker elements and normalises corrupt marker fields', () => {
    const p = migrateProject({
      markers: [
        null,
        5,
        { id: 0, time: Infinity, name: null, color: 42, type: 'section', notes: false },
      ],
    });

    expect(p.markers).toHaveLength(1);
    const repaired = p.markers[0];
    expect(typeof repaired.id).toBe('string');
    expect(repaired.id.length).toBeGreaterThan(0);
    expect(repaired).toMatchObject({ time: 0, name: '', color: '', type: 'standard', notes: '' });
  });

  it('REGRESSION: repairs negative marker time to zero and preserves non-negative times', () => {
    const p = migrateProject({
      markers: [
        { id: 'negative-time', time: -7 },
        { id: 'zero-time', time: 0 },
        { id: 'positive-time', time: 3 },
      ],
    });

    expect(p.markers.map((marker) => marker.time)).toEqual([0, 0, 3]);
  });

  it('REGRESSION: drops malformed caption tracks and normalises corrupt track fields', () => {
    const validTrack = {
      id: 'track-valid',
      name: 'Japanese',
      language: 'ja',
      captions: [],
      default: true,
      forced: false,
    };
    const p = migrateProject({
      captions: [
        null,
        'track-as-string',
        42,
        {
          id: 99,
          name: null,
          language: 42,
          captions: 'not-an-array',
          default: 1,
          forced: true,
        },
        validTrack,
      ],
    });

    expect(p.captions).toHaveLength(2);
    const repaired = p.captions[0];
    expect(typeof repaired.id).toBe('string');
    expect(repaired.id.length).toBeGreaterThan(0);
    expect(repaired).toEqual({
      id: repaired.id,
      name: '',
      language: 'ja',
      captions: [],
      default: false,
      forced: true,
    });
    expect(p.captions[1]).toEqual(validTrack);
  });

  it('REGRESSION: drops malformed caption cues and normalises corrupt caption fields', () => {
    const validStyle = { fontFamily: 'Arial', fontSize: 48 };
    const validPosition = { x: 50, y: 90 };
    const p = migrateProject({
      captions: [
        {
          id: 'track-1',
          captions: [
            null,
            'caption-as-string',
            42,
            { id: 'string-start', startTime: '1', endTime: 2 },
            { id: 'infinite-end', startTime: 1, endTime: Infinity },
            { id: 'zero-duration', startTime: 2, endTime: 2 },
            { id: 'negative-duration', startTime: 3, endTime: 2 },
            {
              id: 123,
              startTime: 1,
              endTime: 3,
              text: 42,
              style: null,
              position: 'invalid',
              layer: NaN,
              speakerId: 99,
            },
            {
              id: 'caption-valid',
              startTime: 4,
              endTime: 6,
              text: 'hello',
              style: validStyle,
              position: validPosition,
              layer: 2,
              speakerId: 'speaker-1',
            },
          ],
        },
      ],
    });

    expect(p.captions).toHaveLength(1);
    const captions = p.captions[0].captions;
    expect(captions).toHaveLength(2);
    expect(captions[0].id).not.toBe('123');
    expect(typeof captions[0].id).toBe('string');
    expect(captions[0]).toEqual({
      id: captions[0].id,
      startTime: 1,
      endTime: 3,
      text: '',
      style: {},
      position: {},
      layer: 0,
    });
    expect(captions[1]).toEqual({
      id: 'caption-valid',
      startTime: 4,
      endTime: 6,
      text: 'hello',
      style: validStyle,
      position: validPosition,
      layer: 2,
      speakerId: 'speaker-1',
    });
  });

  it('REGRESSION: repairs negative caption startTime to zero and drops cues left without duration', () => {
    // Judgment record 013: parsers cannot produce negative times and the
    // exporters clamp them to 0, so keeping -5 silently diverged the stored
    // value from the exported one. Repair to 0 (the normalizeClip pattern)
    // keeps the displayable part (-5..3 -> 0..3); a cue with nothing at or
    // after 0 (-5..-1, -5..0) is dropped by the existing endTime <= startTime
    // rule once repaired. Positive cues pass through unchanged.
    const p = migrateProject({
      captions: [
        {
          id: 'track-1',
          captions: [
            { id: 'neg-partial', startTime: -5, endTime: 3, text: 'partial' },
            { id: 'neg-full', startTime: -5, endTime: -1, text: 'fully negative' },
            { id: 'neg-zero-end', startTime: -5, endTime: 0, text: 'ends at zero' },
            { id: 'normal', startTime: 1, endTime: 3, text: 'normal' },
          ],
        },
      ],
    });

    const captions = p.captions[0].captions;
    expect(captions.map((c) => [c.id, c.startTime, c.endTime])).toEqual([
      ['neg-partial', 0, 3],
      ['normal', 1, 3],
    ]);
  });

  it('passes a complete valid caption track through unchanged', () => {
    const captionTrack = {
      id: 'caption-track-1',
      name: 'Japanese',
      language: 'ja',
      default: true,
      forced: false,
      captions: [
        {
          id: 'caption-1',
          startTime: 1,
          endTime: 3,
          text: 'こんにちは',
          style: {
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
            lineHeight: 1.4,
          },
          position: {
            x: 50,
            y: 90,
            align: 'center',
            verticalAlign: 'bottom',
            maxWidth: 80,
          },
          layer: 0,
          speakerId: 'speaker-1',
        },
      ],
    };

    const p = migrateProject({ captions: [captionTrack] });
    expect(p.captions).toEqual([captionTrack]);
  });

  it('REGRESSION: keeps only string entries in metadata.tags', () => {
    const p = migrateProject({ metadata: { tags: ['keep', 42, null, 'also-keep', {}, false] } });
    expect(p.metadata.tags).toEqual(['keep', 'also-keep']);
  });
});

describe('importProject() — schema safety', () => {
  function fakeFile(json: string): File {
    return { text: async () => json } as unknown as File;
  }

  it('imports a legacy project missing fields without crashing', async () => {
    const pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    const legacy = JSON.stringify({ id: 'old', name: 'Old', timeline: { tracks: [], clips: [] } });
    const p = await pm.importProject(fakeFile(legacy));
    expect(p.name).toBe('Old');
    expect(p.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(p.metadata.tags).toEqual([]);
  });

  it('rejects importing a newer-schema project file', async () => {
    const pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    const future = JSON.stringify({ id: 'f', name: 'F', schemaVersion: PROJECT_SCHEMA_VERSION + 99 });
    await expect(pm.importProject(fakeFile(future))).rejects.toThrow(/newer than supported/i);
  });

  it('REGRESSION: importProject rejects malformed JSON with a clear error (not raw SyntaxError)', async () => {
    // Bug: importProject called JSON.parse(text) without try/catch. A file with
    // truncated/invalid JSON threw a raw SyntaxError with no "Invalid project
    // file:" prefix, and the error propagated unhandled past the public API.
    const pm = new ProjectManager();
    await patchDB(pm);
    await pm.init();
    await expect(pm.importProject(fakeFile('{broken json::'))).rejects.toThrow(/Invalid project file/i);
  });
});
