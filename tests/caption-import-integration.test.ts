/**
 * Integration tests for the product caption-import path.
 *
 * Fixtures mirror Mojika's exact SRT/VTT emitter shape (sequence-numbered SRT,
 * WEBVTT header, full hh:mm:ss.mmm timestamps). The assertions exercise the
 * product routing boundary (ArtoneApp.importFile), not CaptionManager's parser
 * in isolation.
 *
 * # AI generated (reviewed)
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ArtoneApp } from '../app/main';
import { CaptionPanel } from '../app/CaptionPanel';
import { acceptsFile, IMPORT_FILE_ACCEPT } from '../app/drop-zone';
import { captionFormatFromFileName, type CaptionTrack } from '../captions/caption-manager';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../i18n/i18n-manager', () => ({
  t: (key: string) => key,
}));

const FIXTURE_DIR = resolve(__dirname, 'fixtures');
const FIXTURES = ['mojika-sample.srt', 'mojika-sample.vtt'] as const;

/** jsdom's File lacks .text(); this wrapper injects it. */
function makeTextFile(content: string, name: string): File {
  const file = new File([content], name, { type: '' });
  if (typeof (file as unknown as { text?: unknown }).text !== 'function') {
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(content) });
  }
  return file;
}

function fixtureFile(name: (typeof FIXTURES)[number]): File {
  const text = readFileSync(resolve(FIXTURE_DIR, name), 'utf-8');
  // Browsers often report an empty or platform-specific MIME type for subtitle
  // sidecars; routing must therefore be extension-based.
  return makeTextFile(text, name);
}

async function cleanupApp(app: ArtoneApp): Promise<void> {
  await app.project.closeProject().catch(() => undefined);
  app.dispose();
}

describe('caption file import routing', () => {
  const apps: ArtoneApp[] = [];

  afterEach(async () => {
    const app = apps.pop();
    if (app) await cleanupApp(app);
  });

  function makeApp(): ArtoneApp {
    const app = new ArtoneApp();
    apps.push(app);
    return app;
  }

  it.each(FIXTURES)('routes %s through the product import path into CaptionManager', async (name) => {
    const app = makeApp();

    await app.importFile(fixtureFile(name));

    const tracks = app.captions.getAllTracks();
    expect(tracks).toHaveLength(1);
    expect(tracks[0].name).toBe(name);
    expect(tracks[0].captions).toHaveLength(2);
    expect(tracks[0].captions[0].text).toBe('Hello world.');
    expect(tracks[0].captions[1].startTime).toBeCloseTo(61.25, 3);
    expect(app.media.getItems()).toHaveLength(0);
    expect(app.timeline.getState().clips.size).toBe(0);
  });

  it.each(FIXTURES)('round-trips %s through project save and restore', async (name) => {
    const app = makeApp();
    await app.project.init();
    const project = await app.project.createProject(`caption-roundtrip-${name}`);

    await app.importFile(fixtureFile(name));
    await app.save();

    app.captions.restoreTracks([]);
    expect(app.captions.getAllTracks()).toHaveLength(0);

    await expect(app.openProject(project.id)).resolves.toBe(true);

    const tracks = app.captions.getAllTracks();
    expect(tracks).toHaveLength(1);
    expect(tracks[0].captions.map((caption) => caption.text)).toEqual([
      'Hello world.',
      'Second line.',
    ]);
    expect(tracks[0].captions[1].startTime).toBeCloseTo(61.25, 3);
    expect(tracks[0].captions[1].endTime).toBeCloseTo(63, 3);
  });

  it('rejects a subtitle file with no readable cues instead of keeping an empty track', async () => {
    const app = makeApp();
    const invalid = makeTextFile('WEBVTT\n\nnot a cue\n', 'broken.vtt');

    await expect(app.importFile(invalid)).rejects.toThrow('captions.importNoCues');
    expect(app.captions.getAllTracks()).toHaveLength(0);
  });

  it('drop-zone accept logic admits extension-based SRT/VTT files with empty MIME types', () => {
    for (const name of FIXTURES) {
      expect(acceptsFile(fixtureFile(name), IMPORT_FILE_ACCEPT)).toBe(true);
    }
  });

  it('classifies subtitle extensions case-insensitively without treating bare names as extensions', () => {
    expect(captionFormatFromFileName('UPPER.SRT')).toBe('srt');
    expect(captionFormatFromFileName('UPPER.VTT')).toBe('vtt');
    expect(captionFormatFromFileName('srt')).toBeNull();
    expect(captionFormatFromFileName('vtt')).toBeNull();
  });
});

describe('CaptionPanel', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root?.unmount());
    container?.remove();
    container = null;
    root = null;
  });

  function render(tracks: CaptionTrack[]): void {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(React.createElement(CaptionPanel, { tracks }));
    });
  }

  it('lists imported caption text and timings instead of the placeholder', async () => {
    const app = new ArtoneApp();
    try {
      await app.importFile(fixtureFile('mojika-sample.vtt'));
      render(app.captions.getAllTracks());

      expect(container?.textContent).toContain('Hello world.');
      expect(container?.textContent).toContain('Second line.');
      expect(container?.textContent).toContain('mojika-sample.vtt');
      expect(container?.textContent).not.toContain('common.comingSoon');
      expect(container?.querySelectorAll('[data-testid="caption-item"]')).toHaveLength(2);
    } finally {
      await cleanupApp(app);
    }
  });

  it('shows the empty state when no captions have been imported', () => {
    render([]);
    expect(container?.textContent).toContain('captions.empty');
  });
});
