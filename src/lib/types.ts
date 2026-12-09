export type ProgressFn = (pct: number | null, label?: string) => void;

export interface ConvertResult {
  blob: Blob;
  filename: string;
  note?: string;
}

export interface RunOptions {
  quality?: number;
}

export type RunFn = (file: File, onProgress: ProgressFn, opts?: RunOptions) => Promise<ConvertResult>;
