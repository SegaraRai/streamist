import {
  AudioAnalysisSchema,
  LoudnessHistogramSchema,
  integratedLoudness,
  mergeLoudnessHistograms,
  type AlbumAnalysisSummary,
  type AudioAnalysis,
  type TrackAnalysisSummary,
} from "@streamist/core/media";

import type { LibraryDurableObject } from "./durable-object.ts";
import deleteAlbumAnalysis from "./queries/analysis/delete-album-analysis.sql";
import deleteDirtyAlbum from "./queries/analysis/delete-dirty-album.sql";
import getAlbumAnalysis from "./queries/analysis/get-album-analysis.sql";
import getTrackAnalysis from "./queries/analysis/get-track-analysis.sql";
import insertAnalysisChange from "./queries/analysis/insert-analysis-change.sql";
import listAlbumAnalysesByIds from "./queries/analysis/list-album-analyses-by-ids.sql";
import listAlbumAnalyses from "./queries/analysis/list-album-analyses.sql";
import listAlbumMemberAnalyses from "./queries/analysis/list-album-member-analyses.sql";
import listAnalysisChangesAfter from "./queries/analysis/list-analysis-changes-after.sql";
import listDirtyAlbums from "./queries/analysis/list-dirty-albums.sql";
import listTrackAnalysesByIds from "./queries/analysis/list-track-analyses-by-ids.sql";
import listTrackAnalyses from "./queries/analysis/list-track-analyses.sql";
import upsertAlbumAnalysis from "./queries/analysis/upsert-album-analysis.sql";
import upsertTrackAnalysis from "./queries/analysis/upsert-track-analysis.sql";
import { fail, ok } from "./result.ts";
import { currentRevision } from "./store.ts";

/** Record a track's analysis; its album is marked for recomputation by trigger. */
export function storeTrackAnalysis(
  lib: LibraryDurableObject,
  trackId: string,
  analysis: AudioAnalysis,
  now = Date.now(),
): void {
  const { loudness, silence, signal } = analysis;
  upsertTrackAnalysis.runSync(lib.sql, {
    trackId,
    algorithm: analysis.algorithm,
    integratedLufs: loudness.integratedLufs,
    truePeakDbtp: loudness.truePeakDbtp,
    loudnessRangeLu: loudness.loudnessRangeLu,
    audibleStartMs: silence.audibleStartMs,
    audibleEndMs: silence.audibleEndMs,
    mono: signal.mono ? 1 : 0,
    loudnessHistogram: JSON.stringify(loudness.histogram),
    analysis: JSON.stringify(analysis),
    measuredAt: now,
  });
  recordAnalysisChange(lib, "track", trackId);
}

function recordAnalysisChange(
  lib: LibraryDurableObject,
  entityType: "album" | "track",
  entityId: string,
): void {
  insertAnalysisChange.runSync(lib.sql, {
    revision: currentRevision(lib),
    entityType,
    entityId,
  });
}

/**
 * Recompute every album a trigger marked. An album is measured as one programme: the gating
 * blocks of its tracks are gated together. Albums whose values change are recorded so that
 * incremental sync delivers them.
 */
export function refreshAlbumAnalyses(lib: LibraryDurableObject, now = Date.now()): void {
  const dirty = listDirtyAlbums.runSync(lib.sql);
  if (dirty.length === 0) {
    return;
  }
  // No transaction of its own: callers may already be inside one, and an album left marked by
  // an interruption is simply recomputed by the next reader.
  for (const { album_id: albumId } of dirty) {
    refreshAlbumAnalysis(lib, albumId, now);
    deleteDirtyAlbum.runSync(lib.sql, {
      albumId,
    });
  }
}

function refreshAlbumAnalysis(lib: LibraryDurableObject, albumId: string, now: number): void {
  const members = listAlbumMemberAnalyses.runSync(lib.sql, {
    albumId,
  });
  const previous = getAlbumAnalysis.runSync(lib.sql, {
    albumId,
  });
  if (members.length === 0) {
    if (previous) {
      deleteAlbumAnalysis.runSync(lib.sql, {
        albumId,
      });
      recordAnalysisChange(lib, "album", albumId);
    }
    return;
  }
  const histogram = mergeLoudnessHistograms(
    members.map((member) => LoudnessHistogramSchema.parse(JSON.parse(member.loudness_histogram))),
  );
  const integrated = integratedLoudness(histogram);
  const peaks = members.flatMap((member) =>
    member.true_peak_dbtp === null ? [] : [member.true_peak_dbtp],
  );
  const next = {
    integrated_lufs: integrated === null ? null : Math.round(integrated * 100) / 100,
    true_peak_dbtp: peaks.length === 0 ? null : Math.max(...peaks),
    track_count: members.length,
  };
  if (
    previous?.integrated_lufs === next.integrated_lufs &&
    previous.true_peak_dbtp === next.true_peak_dbtp &&
    previous.track_count === next.track_count
  ) {
    return;
  }
  upsertAlbumAnalysis.runSync(lib.sql, {
    albumId,
    integratedLufs: next.integrated_lufs,
    truePeakDbtp: next.true_peak_dbtp,
    trackCount: next.track_count,
    updatedAt: now,
  });
  recordAnalysisChange(lib, "album", albumId);
}

export function trackAnalysisSummaries(
  lib: LibraryDurableObject,
  /** Only these tracks; other IDs are ignored. */
  ids?: ReadonlySet<string>,
): Map<string, TrackAnalysisSummary> {
  const rows = ids
    ? listTrackAnalysesByIds.runSync(lib.sql, {
        ids: JSON.stringify([...ids]),
      })
    : listTrackAnalyses.runSync(lib.sql);
  return new Map(
    rows.flatMap((row) =>
      row.track_id === null
        ? []
        : [
            [
              row.track_id,
              {
                algorithm: row.algorithm,
                integratedLufs: row.integrated_lufs,
                truePeakDbtp: row.true_peak_dbtp,
                loudnessRangeLu: row.loudness_range_lu,
                audibleStartMs: row.audible_start_ms,
                audibleEndMs: row.audible_end_ms,
                mono: row.mono === 1,
              },
            ] as const,
          ],
    ),
  );
}

/** An album with no analysed tracks: nothing to gate, no peak. */
export const EMPTY_ALBUM_ANALYSIS: AlbumAnalysisSummary = {
  integratedLufs: null,
  truePeakDbtp: null,
  trackCount: 0,
};

export function albumAnalysisSummaries(
  lib: LibraryDurableObject,
  /** Only these albums; other IDs are ignored. */
  ids?: ReadonlySet<string>,
): Map<string, AlbumAnalysisSummary> {
  const rows = ids
    ? listAlbumAnalysesByIds.runSync(lib.sql, {
        ids: JSON.stringify([...ids]),
      })
    : listAlbumAnalyses.runSync(lib.sql);
  return new Map(
    rows.flatMap((row) =>
      row.album_id === null
        ? []
        : [
            [
              row.album_id,
              {
                integratedLufs: row.integrated_lufs,
                truePeakDbtp: row.true_peak_dbtp,
                trackCount: row.track_count,
              },
            ] as const,
          ],
    ),
  );
}

/** Albums and tracks whose analysis changed after `revision`, for incremental sync. */
export function analysisChangesAfter(
  lib: LibraryDurableObject,
  revision: number,
): {
  entityType: "album" | "track";
  entityId: string;
}[] {
  return listAnalysisChangesAfter.runSync(lib.sql, { revision }).map((row) => ({
    entityType: row.entity_type as "album" | "track",
    entityId: row.entity_id,
  }));
}

/** The full analysis of a track, including its waveform, for the owner's library. */
export function readTrackAnalysis(lib: LibraryDurableObject, trackId: string) {
  const row = getTrackAnalysis.runSync(lib.sql, {
    trackId,
  });
  if (!row) {
    return fail(404, "Track analysis not found");
  }
  return ok({
    trackId,
    measuredAt: new Date(row.measured_at).toISOString(),
    analysis: AudioAnalysisSchema.parse(JSON.parse(row.analysis)),
  });
}
