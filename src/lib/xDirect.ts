import { fxtwitterMedia } from '../../extension/src/lib/parsers';
import { sanitizeFilename } from '../../extension/src/lib/types';

// X/Twitter downloads with no extension and no server: fxtwitter's public
// API and the twimg CDNs are both CORS-open (probed), so the page can fetch
// the media JSON and the files directly.

export interface DirectFile {
  name: string;
  size: number;
  kind: string;
  blob: Blob;
}

function codedError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

export async function extractXDirect(
  url: string,
  onProgress?: (label: string, percent: number | null) => void,
): Promise<DirectFile[]> {
  const id = new URL(url).pathname.match(/\/status\/(\d+)/)?.[1];
  if (!id) throw codedError('invalid_url', "That doesn't look like an X/Twitter post link.");
  onProgress?.('Reading the post via fxtwitter…', null);
  let data: unknown;
  try {
    const res = await fetch(`https://api.fxtwitter.com/2/status/${id}`, {
      headers: { accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) {
      throw codedError(
        'login_required',
        'This post needs a logged-in session. Open the post logged in in this browser and try again (extension or local extractor).',
      );
    }
    if (!res.ok) throw new Error(`fx ${res.status}`);
    data = await res.json();
  } catch (e) {
    if (e instanceof Error && 'code' in e) throw e;
    // Network failure / fxtwitter down / deleted post — not a login problem.
    throw codedError(
      'extractor_broken',
      "Couldn't read this post — the source may be unavailable, or the post needs a logged-in session. Try again later.",
    );
  }
  const items = fxtwitterMedia(data);
  if (!items.length) {
    throw codedError(
      'extractor_broken',
      'This post has no downloadable media, or it needs a logged-in session to view.',
    );
  }
  const files: DirectFile[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    onProgress?.(`Downloading ${i + 1} of ${items.length}…`, Math.round((i / items.length) * 100));
    const res = await fetch(item.url);
    if (!res.ok) throw codedError('extractor_broken', "The extractor couldn't read this post — the site may have changed. Try again later.");
    const blob = await res.blob();
    if (blob.size === 0) throw codedError('empty_output', 'The extractor produced an empty file.');
    files.push({ name: sanitizeFilename(item.filename), size: blob.size, kind: item.kind, blob });
  }
  return files;
}
