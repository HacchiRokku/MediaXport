import browser from 'webextension-polyfill';

declare const __MX_YOUTUBE__: boolean;
declare const __MX_BUILD__: string;

export interface ExtInfo {
  version: string;
  build: string;
  hasYoutube: boolean;
}

declare global {
  interface Window {
    __mediaxportExt?: ExtInfo;
  }
}

const info: ExtInfo = {
  version: browser.runtime.getManifest().version,
  build: __MX_BUILD__,
  hasYoutube: __MX_YOUTUBE__ === true,
};

// Content scripts run in an isolated world: a window property set here is
// invisible to the page, and inline-script injection can be CSP-blocked.
// DOM CustomEvents do cross worlds, so discovery is ping/pong with a
// JSON-string detail (strings cross worlds unambiguously).
function announce() {
  window.dispatchEvent(new CustomEvent('mediaxport:ext-ready', { detail: JSON.stringify(info) }));
}

announce();
window.addEventListener('mediaxport:ext-ping', announce);

const ports = new Map<string, ReturnType<typeof browser.runtime.connect>>();

window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window) return;
  const data = e.data as { __mxExt?: boolean; type?: string; jobId?: string; site?: string; url?: string; format?: string; items?: unknown } | null;
  if (!data || data.__mxExt !== true || !data.jobId) return;
  if (data.type === 'mx:cancel') {
    ports.get(data.jobId)?.disconnect();
    ports.delete(data.jobId);
    return;
  }
  const forwarded: Record<string, string> = { 'mx:extract': 'extract', 'mx:preview': 'preview', 'mx:download': 'download' };
  const swType = data.type ? forwarded[data.type] : undefined;
  if (!swType) return;
  const port = browser.runtime.connect({ name: `mx-${data.jobId}` });
  ports.set(data.jobId, port);
  port.onDisconnect.addListener(() => ports.delete(data.jobId as string));
  port.onMessage.addListener((msg: unknown) => {
    const m = msg as { type?: string; files?: { buffer?: ArrayBuffer }[] };
    if (m.type === 'done') {
      window.postMessage({ __mxExt: true, ...m }, e.origin);
    } else {
      window.postMessage({ __mxExt: true, ...(m as Record<string, unknown>) }, e.origin);
    }
  });
  port.postMessage({ type: swType, jobId: data.jobId, site: data.site, url: data.url, format: data.format, items: data.items });
});
