import type { TransformCommand } from "@streamist/core/ingest";

import type { TranscoderContainer } from "./jobs/transcoder.ts";
import type { LibraryDurableObject } from "./library/durable-object.ts";
import type { LibraryQuerySandbox } from "./library/query-sandbox.ts";
import type { PlaybackDurableObject } from "./playback/durable-object.ts";

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  locale: string;
  createdAt: number;
  updatedAt: number;
  durableObjectName: string;
  /** Whether the account owns the instance and so manages its members. */
  owner: boolean;
}

export type TransformQueueMessage = TransformCommand & {
  dispatchToken?: string;
  dispatchExpiresAt?: number;
};

export interface TransformWorkflowBinding {
  get(id: string): Promise<{
    status(): Promise<{
      status: string;
    }>;
  }>;
  create(options: {
    id?: string;
    params: TransformQueueMessage;
    retention?: {
      successRetention?: string;
      errorRetention?: string;
    };
  }): Promise<{ id: string }>;
}

export interface BackupWorkflowParams {
  generation: string;
  startedAt: number;
}

export interface Env {
  ACCOUNTS: D1Database;
  MEDIA: R2Bucket;
  BACKUPS: R2Bucket;
  LIBRARY_CACHE: KVNamespace;
  LIBRARIES: DurableObjectNamespace<LibraryDurableObject>;
  PLAYBACK: DurableObjectNamespace<PlaybackDurableObject>;
  LIBRARY_QUERIES: DurableObjectNamespace<LibraryQuerySandbox>;
  TRANSFORM_QUEUE: Queue<TransformQueueMessage>;
  TRANSFORM_WORKFLOW: TransformWorkflowBinding;
  BACKUP_WORKFLOW: {
    create(options: { params: BackupWorkflowParams }): Promise<{ id: string }>;
  };
  TRANSCODERS: DurableObjectNamespace<TranscoderContainer>;
  STAGE: "local" | "production";
  RELEASE_ID: string;
  TRANSCODER_CONCURRENCY?: string;
  TRANSCODER_RELEASE_ID?: string;
  APP_ORIGIN: string;
  DEVELOPMENT_ORIGIN?: string;
  RP_ID: string;
  BOOTSTRAP_TOKEN?: string;
  MIGRATION_IMPORT_TOKEN?: string;
  RESTORE_TOKEN?: string;
  R2_ACCOUNT_ID?: string;
  R2_BUCKET_NAME?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  /** Rate limiting namespaces; absent in local development and tests. */
  RATE_LIMIT_AUTH?: RateLimit;
  RATE_LIMIT_PUBLIC?: RateLimit;
  RATE_LIMIT_INTERNAL?: RateLimit;
  RATE_LIMIT_API?: RateLimit;
  RATE_LIMIT_AGENT?: RateLimit;
  RATE_LIMIT_MEDIA?: RateLimit;
}
