/**
 * Artone v3 — Caption Panel
 *
 * 取り込んだ字幕トラックとキューの最小表示。編集機能は持たず、
 * CaptionManager に実際に入っている内容をそのまま確認できることを目的にする。
 *
 * # AI generated (reviewed)
 */

import React from 'react';
import { color, ds, radius, space } from './design-system';
import { formatTimecode } from './utils';
import type { CaptionTrack } from '../captions/caption-manager';
import { t } from '../i18n/i18n-manager';

export interface CaptionPanelProps {
  tracks: CaptionTrack[];
  fps?: number;
}

/** Read-only list of caption tracks and cues imported into the project. */
export const CaptionPanel: React.FC<CaptionPanelProps> = ({ tracks, fps = 30 }) => {
  const visibleTracks = tracks.filter((track) => track.captions.length > 0);

  if (visibleTracks.length === 0) {
    return (
      <div data-testid="caption-panel-empty" style={{
        color: color.textTertiary,
        textAlign: 'center',
        padding: `${space[6]}px ${space[3]}px`,
        ...ds.text('caption'),
      }}>
        {t('captions.empty')}
      </div>
    );
  }

  return (
    <div data-testid="caption-panel" style={{ display: 'flex', flexDirection: 'column', gap: space[4] }}>
      {visibleTracks.map((track) => (
        <section key={track.id} style={{ display: 'flex', flexDirection: 'column', gap: space[2] }}>
          <div style={{
            ...ds.text('caption'),
            color: color.textSecondary,
            borderBottom: `1px solid ${color.borderSubtle}`,
            paddingBottom: space[1],
          }}>
            {track.name} · {track.captions.length}
          </div>
          {track.captions.map((caption) => (
            <div
              key={caption.id}
              data-testid="caption-item"
              style={{
                background: color.surface1,
                border: `1px solid ${color.borderSubtle}`,
                borderRadius: radius.md,
                padding: space[2],
              }}
            >
              <div style={{ ...ds.text('mono'), color: color.textTertiary, marginBottom: space[1] }}>
                {formatTimecode(caption.startTime, fps)} → {formatTimecode(caption.endTime, fps)}
              </div>
              <div style={{ ...ds.text('body'), color: color.textPrimary, whiteSpace: 'pre-wrap' }}>
                {caption.text}
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
};

export default CaptionPanel;
