import JSZip from 'jszip';
import {
  Branch,
  JournalDocument,
  MediaAsset,
  ResidentRecord,
  StudentGroup,
} from '../types/journal';

export const PDF_SOURCE_FORMAT = 'kiberone-pdf-journal' as const;
export const PDF_SOURCE_VERSION = 1;
export const PDF_SOURCE_XML_NAMESPACE =
  'https://kiberone.one/student-journey/1.0';
export const PDF_SOURCE_MARKER_START = 'KIBERONE_PDF_SOURCE_V1:';
export const PDF_SOURCE_MARKER_END = ':END_KIBERONE_PDF_SOURCE_V1';

export interface PdfExportContext {
  group?: StudentGroup;
  resident?: ResidentRecord;
  branch?: Branch;
  mediaAssets?: MediaAsset[];
}

export interface EmbeddedPdfJournalBundle {
  format: typeof PDF_SOURCE_FORMAT;
  version: number;
  exportedAt: string;
  journal: JournalDocument;
  group?: StudentGroup;
  resident?: ResidentRecord;
  branch?: Branch;
  mediaAssets?: MediaAsset[];
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const chunk = bytes.subarray(i, i + CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(cleaned, 'base64'));
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function buildEmbeddedPdfBundle(
  doc: JournalDocument,
  context?: PdfExportContext
): EmbeddedPdfJournalBundle {
  const { completionProgress: _ignored, ...cleanJournal } = doc;

  const referencedMediaIds = new Set<string>();
  for (const mod of doc.page1?.modules ?? []) {
    if (mod.imageMediaId) {
      referencedMediaIds.add(mod.imageMediaId);
    }
  }

  const usedMediaAssets = (context?.mediaAssets ?? []).filter(
    (asset) => !asset.isBuiltIn && referencedMediaIds.has(asset.id)
  );

  return {
    format: PDF_SOURCE_FORMAT,
    version: PDF_SOURCE_VERSION,
    exportedAt: new Date().toISOString(),
    journal: cleanJournal,
    group: context?.group,
    resident: context?.resident,
    branch: context?.branch,
    mediaAssets: usedMediaAssets.length > 0 ? usedMediaAssets : undefined,
  };
}

export async function encodeEmbeddedPdfBundle(
  bundle: EmbeddedPdfJournalBundle
): Promise<string> {
  const zip = new JSZip();
  zip.file('bundle.json', JSON.stringify(bundle));
  const compressed = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  const base64 = uint8ArrayToBase64(compressed);
  return `${PDF_SOURCE_MARKER_START}${base64}${PDF_SOURCE_MARKER_END}`;
}

export async function extractEmbeddedPdfBundle(
  pdfBytes: Uint8Array
): Promise<EmbeddedPdfJournalBundle | null> {
  if (!pdfBytes || pdfBytes.byteLength === 0) return null;

  const latinText = new TextDecoder('latin1').decode(pdfBytes);
  const startIdx = latinText.indexOf(PDF_SOURCE_MARKER_START);
  if (startIdx === -1) return null;

  const contentStart = startIdx + PDF_SOURCE_MARKER_START.length;
  const endIdx = latinText.indexOf(PDF_SOURCE_MARKER_END, contentStart);
  if (endIdx === -1) return null;

  const base64Payload = latinText.slice(contentStart, endIdx).replace(/\s+/g, '');
  if (!base64Payload) return null;

  try {
    const zipBytes = base64ToUint8Array(base64Payload);
    const zip = await JSZip.loadAsync(zipBytes);
    const entry = zip.file('bundle.json');
    if (!entry) return null;

    const rawJson = await entry.async('string');
    const parsed = JSON.parse(rawJson) as Partial<EmbeddedPdfJournalBundle>;
    if (
      parsed.format !== PDF_SOURCE_FORMAT ||
      !parsed.journal ||
      typeof parsed.journal !== 'object' ||
      typeof parsed.journal.id !== 'string' ||
      !parsed.journal.resident
    ) {
      return null;
    }

    return parsed as EmbeddedPdfJournalBundle;
  } catch {
    return null;
  }
}
