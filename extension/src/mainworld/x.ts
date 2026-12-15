import { xMediaFromHtml } from '../lib/parsers';
import type { MediaItem } from '../lib/types';

// MAIN-world X extractor: reads media URLs from the post page's own
// embedded JSON (the visitor is logged into x.com in this tab), so no
// third-party lookup service is involved when this succeeds.

function extractX(): MediaItem[] {
  return xMediaFromHtml(document.documentElement.outerHTML);
}

(globalThis as unknown as Record<string, unknown>).__mxX = extractX;
