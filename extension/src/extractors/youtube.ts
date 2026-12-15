import { ExtractorError, type MediaItem } from '../lib/types';
import type { ExtractCtx } from '../lib/fetchers';

// YouTube extraction is gated behind the §18.3 spike (Route A avi12-pattern
// first). Until a route passes its gate this extractor intentionally
// returns an honest unsupported error in every build.
export async function extractYoutube(_ctx: ExtractCtx, _url: string): Promise<MediaItem[]> {
  throw new ExtractorError(
    'unsupported',
    'YouTube downloading is not available in the extension yet. Use the desktop/server build for YouTube for now.',
  );
}
