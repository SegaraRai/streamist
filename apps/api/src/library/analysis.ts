import {
  AudioAnalysisSchema,
  LoudnessHistogramSchema,
  integratedLoudness,
  mergeLoudnessHistograms,
  type AlbumAnalysisSummary,
  type AudioAnalysis,
  type TrackAnalysisSummary,
} from "@streamist/core";

import type { LibraryDurableObject } from "./durable-object.ts";
import { fail, ok } from "./result.ts";
import { currentRevision } from "./store.ts";

interface TrackAnalysisRow extends Record<string, SqlStorageValue> {
  track_id: string;
  algorithm: string;
  integrated_lufs: number | null;
  true_peak_dbtp: number | null;
  loudness_range_lu: number | null;
  audible_start_ms: number | null;
  audible_end_ms: number | null;
  mono: number;
}

interface AlbumAnalysisRow extends Record<string, SqlStorageValue> {
  album_id: string;
  integrated_lufs: number | null;
  true_peak_dbtp: number | null;
  track_count: number;
}

/** Record a track's analysis; its album is marked for recomputation by trigger. */
export function storeTrackAnalysis(
  lib: LibraryDurableObject,
  trackId: string,
  analysis: AudioAnalysis,
  now = Date.now(),
): void {
  const { loudness, silence, signal } = analysis;
  lib.sql.exec(
    `INSERT INTO track_analysis(
       track_id, algorithm, integrated_lufs, true_peak_dbtp, loudness_range_lu,
       audible_start_ms, audible_end_ms, mono, loudness_histogram, analysis, measured_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET
       algorithm = excluded.algorithm,
       integrated_lufs = excluded.integrated_lufs,
       true_peak_dbtp = excluded.true_peak_dbtp,
       loudness_range_lu = excluded.loudness_range_lu,
       audible_start_ms = excluded.audible_start_ms,
       audible_end_ms = excluded.audible_end_ms,
       mono = excluded.mono,
       loudness_histogram = excluded.loudness_histogram,
       analysis = excluded.analysis,
       measured_at = excluded.measured_at`,
    trackId,
    analysis.algorithm,
    loudness.integratedLufs,
    loudness.truePeakDbtp,
    loudness.loudnessRangeLu,
    silence.audibleStartMs,
    silence.audibleEndMs,
    signal.mono ? 1 : 0,
    JSON.stringify(loudness.histogram),
    JSON.stringify(analysis),
    now,
  );
  recordAnalysisChange(lib, "track", trackId);
}

function recordAnalysisChange(
  lib: LibraryDurableObject,
  entityType: "album" | "track",
  entityId: string,
): void {
  lib.sql.exec(
    `INSERT OR IGNORE INTO analysis_changes(revision, entity_type, entity_id)
     VALUES (?, ?, ?)`,
    currentRevision(lib),
    entityType,
    entityId,
  );
}

/**
 * Recompute every album a trigger marked. An album is measured as one programme: the gating
 * blocks of its tracks are gated together. Albums whose values change are recorded so that
 * incremental sync delivers them.
 */
export function refreshAlbumAnalyses(lib: LibraryDurableObject, now = Date.now()): void {
  const dirty = [
    ...lib.sql.exec<{ album_id: string }>("SELECT album_id FROM album_analysis_dirty"),
  ];
  if (dirty.length === 0) {
    return;
  }
  // No transaction of its own: callers may already be inside one, and an album left marked by
  // an interruption is simply recomputed by the next reader.
  for (const { album_id: albumId } of dirty) {
    refreshAlbumAnalysis(lib, albumId, now);
    lib.sql.exec("DELETE FROM album_analysis_dirty WHERE album_id = ?", albumId);
  }
}

function refreshAlbumAnalysis(lib: LibraryDurableObject, albumId: string, now: number): void {
  const members = [
    ...lib.sql.exec<{ loudness_histogram: string; true_peak_dbtp: number | null }>(
      `SELECT analysis.loudness_histogram, analysis.true_peak_dbtp
           FROM entities AS track
           JOIN track_analysis AS analysis ON analysis.track_id = track.entity_id
          WHERE track.entity_type = 'track' AND track.deleted = 0
            AND json_extract(track.payload, '$.albumId') = ?`,
      albumId,
    ),
  ];
  const previous = [
    ...lib.sql.exec<AlbumAnalysisRow>("SELECT * FROM album_analysis WHERE album_id = ?", albumId),
  ][0];
  if (members.length === 0) {
    if (previous) {
      lib.sql.exec("DELETE FROM album_analysis WHERE album_id = ?", albumId);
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
  lib.sql.exec(
    `INSERT INTO album_analysis(
         album_id, integrated_lufs, true_peak_dbtp, track_count, updated_at
       ) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(album_id) DO UPDATE SET
         integrated_lufs = excluded.integrated_lufs,
         true_peak_dbtp = excluded.true_peak_dbtp,
         track_count = excluded.track_count,
         updated_at = excluded.updated_at`,
    albumId,
    next.integrated_lufs,
    next.true_peak_dbtp,
    next.track_count,
    now,
  );
  recordAnalysisChange(lib, "album", albumId);
}

export function trackAnalysisSummaries(
  lib: LibraryDurableObject,
  /** Only these tracks; other IDs are ignored. */
  ids?: ReadonlySet<string>,
): Map<string, TrackAnalysisSummary> {
  return new Map(
    [
      ...lib.sql.exec<TrackAnalysisRow>(
        `SELECT track_id, algorithm, integrated_lufs, true_peak_dbtp, loudness_range_lu,
                audible_start_ms, audible_end_ms, mono
           FROM track_analysis
          ${ids ? "WHERE track_id IN (SELECT value FROM json_each(?))" : ""}`,
        ...(ids ? [JSON.stringify([...ids])] : []),
      ),
    ].map((row) => [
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
    ]),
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
): Map<string, AlbumAnalysisSummary> {
  return new Map(
    [
      ...lib.sql.exec<AlbumAnalysisRow>(
        "SELECT album_id, integrated_lufs, true_peak_dbtp, track_count FROM album_analysis",
      ),
    ].map((row) => [
      row.album_id,
      {
        integratedLufs: row.integrated_lufs,
        truePeakDbtp: row.true_peak_dbtp,
        trackCount: row.track_count,
      },
    ]),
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
  return [
    ...lib.sql.exec<{ entity_type: "album" | "track"; entity_id: string }>(
      `SELECT DISTINCT entity_type, entity_id FROM analysis_changes WHERE revision > ?`,
      revision,
    ),
  ].map((row) => ({
    entityType: row.entity_type,
    entityId: row.entity_id,
  }));
}

/** The full analysis of a track, including its waveform, for the owner's library. */
export function readTrackAnalysis(lib: LibraryDurableObject, trackId: string) {
  const row = [
    ...lib.sql.exec<{ analysis: string; measured_at: number }>(
      `SELECT analysis.analysis, analysis.measured_at
         FROM track_analysis AS analysis
         JOIN entities AS track
           ON track.entity_type = 'track' AND track.entity_id = analysis.track_id
        WHERE analysis.track_id = ? AND track.deleted = 0`,
      trackId,
    ),
  ][0];
  if (!row) {
    return fail(404, "Track analysis not found");
  }
  return ok({
    trackId,
    measuredAt: new Date(row.measured_at).toISOString(),
    analysis: AudioAnalysisSchema.parse(JSON.parse(row.analysis)),
  });
}
