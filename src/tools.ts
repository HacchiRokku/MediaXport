import { convertImage } from './lib/images';
import { convertMedia } from './lib/media';
import { convertOfficeToPdf } from './lib/office';
import { convertPsToPdf, convertPsdToPdf } from './lib/ps';
import type { RunFn } from './lib/types';

export interface Tool {
  id: string;
  label: string;
  category: 'Media' | 'Office' | 'Adobe' | 'Download';
  from: string;
  to: string;
  accept: string;
  note: string;
  run: RunFn;
  /** Link tools render the URL panel instead of the file panel. */
  link?: boolean;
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
    id: 'save-link',
    label: 'Save from a link',
    category: 'Download',
    from: 'URL',
    to: 'FILE',
    accept: '',
    note: 'Fetched through our proxy (see privacy note). Social sites are not supported yet.',
    run: async () => {
      throw new Error('Use the URL field for this tool');
    },
    link: true,
  },
];
