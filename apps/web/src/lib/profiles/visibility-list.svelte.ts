import type { ArtworkSource, Collection, Track } from "@streamist/client";
import type {
  ProfileVisibilitySubjectType,
  VisibilityPreview,
  VisibilityPreviewRequest,
} from "@streamist/core/library";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { libraryContents } from "#lib/library/library-contents.ts";
import { RemoteList } from "#lib/library/remote-list.svelte.ts";
import type { ReportFailure } from "#lib/loading/turns.svelte.ts";
import { previewVisibility, type EditedRule } from "#lib/settings/settings.ts";

export type VisibilitySubject = VisibilityPreview["items"][number] & {
  type: ProfileVisibilitySubjectType;
  label: string;
  /** The album or track that it is, or how much a tag is used. */
  about:
    | {
        kind: "collection";
        collection: Collection;
      }
    | {
        kind: "track";
        track: Track;
      }
    | {
        kind: "tag";
        albums: number;
        tracks: number;
      };
  artwork?: ArtworkSource | undefined;
};

/** What the editor shows of a profile: everything but which stretch of it. */
export type VisibilityQuestion = Omit<VisibilityPreviewRequest, "offset" | "limit" | "rules"> & {
  rules: readonly EditedRule[];
};

/** Numbers about the kind of subjects that is listed. */
export type VisibilityNumbers = Pick<VisibilityPreview, "counts" | "visible" | "overrides">;

/** The subjects of a profile's rules, with whether rules that are not saved yet show each. */
export class VisibilityList extends RemoteList<VisibilitySubject, VisibilityQuestion> {
  readonly #numbers: { value: VisibilityNumbers | null };

  constructor(client: () => ClientContext, onfail: ReportFailure) {
    let numbers = $state.raw<VisibilityNumbers | null>(null);
    super(
      async (question, at, signal) => {
        const { entities, items, total, revision, tagUsage, ...rest } = await previewVisibility(
          client(),
          {
            ...question,
            ...at,
          },
          signal,
        );
        if (!signal.aborted) {
          numbers = rest;
        }
        const { tracks, collections, tags } = libraryContents(entities);
        const abouts = new Map<string, Pick<VisibilitySubject, "label" | "about" | "artwork">>([
          ...tracks.map(
            (track) =>
              [
                track.id,
                {
                  label: track.title,
                  about: {
                    kind: "track",
                    track,
                  },
                  artwork: track.artwork,
                },
              ] as const,
          ),
          ...collections.map(
            (collection) =>
              [
                collection.id,
                {
                  label: collection.title,
                  about: {
                    kind: "collection",
                    collection,
                  },
                  artwork: collection.artwork,
                },
              ] as const,
          ),
          ...tags.map(
            ({ id, name }) =>
              [
                id,
                {
                  label: name,
                  about: {
                    kind: "tag",
                    ...(tagUsage?.[id] ?? { albums: 0, tracks: 0 }),
                  },
                },
              ] as const,
          ),
        ]);
        return {
          total,
          revision,
          items: items.flatMap((item) => {
            const about = abouts.get(item.id);
            return about ? [{ ...item, ...about, type: question.type }] : [];
          }),
        };
      },
      { onfail },
    );
    this.#numbers = {
      get value() {
        return numbers;
      },
    };
  }

  get numbers(): VisibilityNumbers | null {
    return this.#numbers.value;
  }
}
