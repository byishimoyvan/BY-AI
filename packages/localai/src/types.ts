/**
 * Public types for the managed local-model runtime.
 *
 * The rule that shapes every field here: the app reports what it has actually
 * observed on this machine, never what it wishes were true. There is no
 * `ready: true` unless a real server answered a real request, and no model is
 * listed unless the runtime itself listed it.
 */

/** How BY AI obtained a working local model server. */
export type LocalRuntimeOwner = 'app' | 'user' | 'none';

export interface InstalledModel {
  /** Ollama model tag, e.g. `qwen2.5:0.5b`. */
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
  modifiedAt?: string;
  /** True when the catalog knows this model accepts images. */
  vision?: boolean;
  /** True when the catalog knows this model produces embeddings. */
  embeddings?: boolean;
  /** Set when the model came from our recommended catalog. */
  recommended?: boolean;
}

export interface LocalModelStatus {
  /** A server answered `/api/tags` on loopback during the last probe. */
  serverRunning: boolean;
  /** BY AI started this server process, so BY AI may also stop it. */
  managedByApp: boolean;
  /** `user` = the user's own Ollama is serving; `app` = we started it. */
  owner: LocalRuntimeOwner;
  baseUrl: string;
  /** The ollama executable found on this machine, if any. */
  binaryPath?: string;
  binaryVersion?: string;
  /** An executable exists, but no server answered. */
  installed: boolean;
  models: InstalledModel[];
  modelCount: number;
  /** The model the AI layer will actually pick up. */
  selectedModel?: string;
  /** One honest sentence describing the current state. */
  detail: string;
  /** Actionable problems, empty when nothing is wrong. */
  problems: string[];
  /** A download/install/pull is in flight. */
  busy?: boolean;
  lastError?: string;
}

export interface PullProgress {
  model: string;
  status: string;
  percent?: number;
  completedBytes?: number;
  totalBytes?: number;
  done: boolean;
  error?: string;
}

export interface DownloadProgress {
  /** 0-100 when the total size is known. */
  percent?: number;
  receivedBytes: number;
  totalBytes?: number;
  done: boolean;
  error?: string;
}

export interface CatalogEntry {
  name: string;
  label: string;
  /** Approximate download size, for honest expectations before pulling. */
  approxBytes: number;
  vision?: boolean;
  embeddings?: boolean;
  note?: string;
}

export interface LocalModelEvents {
  onStatus?: (status: LocalModelStatus) => void;
  onPull?: (progress: PullProgress) => void;
  onDownload?: (progress: DownloadProgress) => void;
  onLog?: (line: string) => void;
}
