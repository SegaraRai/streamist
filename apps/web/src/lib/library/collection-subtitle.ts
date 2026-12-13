export interface CollectionSubtitleParts {
  label: string;
  metadata: string;
}

export function collectionSubtitleParts(subtitle: string): CollectionSubtitleParts {
  const match = /^(.*?)(\s+·\s+\d{4}(?:\s+·\s+.*)?)$/.exec(subtitle);
  return match
    ? {
        label: match[1],
        metadata: match[2],
      }
    : {
        label: subtitle,
        metadata: "",
      };
}

// Cached snapshots and fixtures may append a duration or other metadata to the track count.
export function localizedTrackSubtitle(subtitle: string, countLabel: string): string {
  return subtitle.replace(/^\d+ tracks?(?=\s*·|$)/u, () => countLabel);
}
