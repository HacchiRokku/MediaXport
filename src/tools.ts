import { convertImage } from './lib/images';
import { convertMedia } from './lib/media';
import { convertOfficeToPdf } from './lib/office';
import { convertPsToPdf, convertPsdToPdf } from './lib/ps';
import type { DownloadConfig } from './lib/extractor';
import type { RunFn } from './lib/types';

export interface Tool {
  id: string;
  label: string;
  category: 'Media' | 'Office' | 'Adobe' | 'Download';
  from: string;
  to: string;
  accept: string;
  note: string;
  run?: RunFn;
  /** Download tools render the URL panel (extractor service) instead of the file panel. */
  download?: DownloadConfig;
}

const imageRun =
  (format: 'png' | 'jpeg'): RunFn =>
  (file, onProgress, opts) =>
    convertImage(file, format, opts?.quality ?? 0.92, onProgress);

export const tools: Tool[] = [
  {
    id: 'jpeg-to-png',
    label: 'JPEG to PNG',
    category: 'Media',
    from: 'JPG',
    to: 'PNG',
    accept: '.jpg,.jpeg',
    note: 'Lossless re-encode, runs instantly on-device.',
    run: imageRun('png'),
  },
  {
    id: 'png-to-jpeg',
    label: 'PNG to JPEG',
    category: 'Media',
    from: 'PNG',
    to: 'JPG',
    accept: '.png',
    note: 'Quality slider below. Transparent areas flatten onto white.',
    run: imageRun('jpeg'),
  },
  {
    id: 'webp-to-png',
    label: 'WebP to PNG',
    category: 'Media',
    from: 'WEBP',
    to: 'PNG',
    accept: '.webp',
    note: 'Animated WebP exports its first frame.',
    run: imageRun('png'),
  },
  {
    id: 'gif-to-mp4',
    label: 'GIF to MP4',
    category: 'Media',
    from: 'GIF',
    to: 'MP4',
    accept: '.gif',
    note: 'Engine (~40 MB) downloads on first use. Desktop recommended for big files.',
    run: (f, p) => convertMedia(f, 'gif', p),
  },
  {
    id: 'webm-to-mp4',
    label: 'WebM to MP4',
    category: 'Media',
    from: 'WEBM',
    to: 'MP4',
    accept: '.webm',
    note: 'Audio is carried over as AAC. Desktop recommended for big files.',
    run: (f, p) => convertMedia(f, 'webm', p),
  },
  {
    id: 'docx-to-pdf',
    label: 'DOCX to PDF',
    category: 'Office',
    from: 'DOCX',
    to: 'PDF',
    accept: '.docx',
    note: 'Good fidelity, not Word-identical. Fonts are self-hosted.',
    run: convertOfficeToPdf,
  },
  {
    id: 'xlsx-to-pdf',
    label: 'XLSX to PDF',
    category: 'Office',
    from: 'XLSX',
    to: 'PDF',
    accept: '.xlsx',
    note: 'Print areas and charts may simplify. Fonts are self-hosted.',
    run: convertOfficeToPdf,
  },
  {
    id: 'pptx-to-pdf',
    label: 'PPTX to PDF',
    category: 'Office',
    from: 'PPTX',
    to: 'PDF',
    accept: '.pptx',
    note: 'Slides render as PDF pages; SmartArt/animations may drift.',
    run: convertOfficeToPdf,
  },
  {
    id: 'ps-to-pdf',
    label: 'PS / EPS to PDF',
    category: 'Adobe',
    from: 'PS·EPS',
    to: 'PDF',
    accept: '.ps,.eps',
    note: 'PostScript via Ghostscript (AGPL, ~17 MB first use).',
    run: convertPsToPdf,
  },
  {
    id: 'psd-to-pdf',
    label: 'PSD to PDF',
    category: 'Adobe',
    from: 'PSD',
    to: 'PDF',
    accept: '.psd',
    note: 'Flattened composite only — layers are not preserved.',
    run: convertPsdToPdf,
  },
  {
    id: 'yt-mp4',
    label: 'YouTube → MP4',
    category: 'Download',
    from: 'URL',
    to: 'MP4',
    accept: '',
    note: 'Best MP4 up to 1080p, in your browser via the extension.',
    download: {
      site: 'youtube',
      hosts: ['youtube.com', 'youtu.be', 'music.youtube.com', 'm.youtube.com'],
      format: 'mp4',
      help: 'Paste a YouTube or Shorts link. The extractor fetches and merges the best MP4 up to 1080p.',
    },
  },
  {
    id: 'yt-mp3',
    label: 'YouTube → MP3',
    category: 'Download',
    from: 'URL',
    to: 'MP3',
    accept: '',
    note: 'Audio only (VBR best), extracted in your browser via the extension.',
    download: {
      site: 'youtube',
      hosts: ['youtube.com', 'youtu.be', 'music.youtube.com', 'm.youtube.com'],
      format: 'mp3',
      help: 'Paste a YouTube link. The extractor pulls the audio track and converts it to MP3 (VBR best).',
    },
  },
  {
    id: 'facebook-download',
    label: 'Facebook post',
    category: 'Download',
    from: 'URL',
    to: 'IMG·MP4',
    accept: '',
    note: 'Pictures and videos. Private posts: log in with browser if prompted.',
    download: {
      site: 'facebook',
      hosts: ['facebook.com', 'fb.com', 'fb.watch', 'm.facebook.com'],
      format: 'media',
      help: 'Paste a Facebook post, video, or reel link. Pictures stay in their original format.',
    },
  },
  {
    id: 'instagram-download',
    label: 'Instagram post',
    category: 'Download',
    from: 'URL',
    to: 'IMG·MP4',
    accept: '',
    note: 'Pictures and videos. Private posts: log in with browser if prompted.',
    download: {
      site: 'instagram',
      hosts: ['instagram.com', 'instagr.am'],
      format: 'media',
      help: 'Paste an Instagram post or reel link. Carousels download every item.',
    },
  },
  {
    id: 'twitter-download',
    label: 'X / Twitter post',
    category: 'Download',
    from: 'URL',
    to: 'IMG·MP4',
    accept: '',
    note: 'Videos and original-quality pictures.',
    download: {
      site: 'twitter',
      hosts: ['x.com', 'twitter.com', 'mobile.twitter.com'],
      format: 'media',
      help: 'Paste an X/Twitter post link. Videos and pictures download in original quality.',
    },
  },
  {
    id: 'reddit-download',
    label: 'Reddit post',
    category: 'Download',
    from: 'URL',
    to: 'IMG·MP4',
    accept: '',
    note: 'Videos (audio merged) and gallery pictures.',
    download: {
      site: 'reddit',
      hosts: ['reddit.com', 'old.reddit.com', 'new.reddit.com', 'sh.reddit.com', 'redd.it', 'v.redd.it'],
      format: 'media',
      help: 'Paste a Reddit post link — video posts (audio merged), image posts, and galleries.',
    },
  },
  {
    id: 'threads-download',
    label: 'Threads post',
    category: 'Download',
    from: 'URL',
    to: 'IMG·MP4',
    accept: '',
    note: 'Experimental — may break when Threads changes.',
    download: {
      site: 'threads',
      hosts: ['threads.net', 'threads.com'],
      format: 'media',
      help: 'Paste a Threads post link. Single photos/videos only for now; carousels aren\'t supported yet.',
      beta: true,
    },
  },
  {
    id: 'tiktok-download',
    label: 'TikTok post',
    category: 'Download',
    from: 'URL',
    to: 'IMG·MP4',
    accept: '',
    note: 'Videos and photo slideshows.',
    download: {
      site: 'tiktok',
      hosts: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'm.tiktok.com'],
      format: 'media',
      help: 'Paste a TikTok video or photo slideshow link.',
    },
  },
  {
    id: 'pixiv-download',
    label: 'Pixiv artwork',
    category: 'Download',
    from: 'URL',
    to: 'IMG·MP4',
    accept: '',
    note: 'All pages; animated ugoira becomes MP4. Login may be needed for some works.',
    download: {
      site: 'pixiv',
      hosts: ['pixiv.net', 'pixiv.me'],
      format: 'media',
      help: 'Paste a Pixiv artwork link. Multi-page works download every page; ugoira animations become MP4.',
    },
  },
];
