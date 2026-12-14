import 'fake-indexeddb/auto';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { beforeEach, describe, expect, it } from 'vitest';
import { DESIGN_PALETTES } from '../../data/presets';
import {
  clearAllDatabaseStores,
  getAllBranches,
  getAllGroups,
  getAllJournals,
  getAllMediaAssets,
  getAllResidents,
} from '../../db/storage';
import {
  Branch,
  MediaAsset,
  ResidentRecord,
  StudentGroup,
} from '../../types/journal';
import { analyzeBackupImport, executeAnalyzedBackupImport } from '../backupMerge';
import { inspectBackupFile, inspectBackupFiles } from '../backupService';
import { createStudentJournal } from '../journalProgress';
import {
  buildEmbeddedPdfBundle,
  encodeEmbeddedPdfBundle,
  extractEmbeddedPdfBundle,
  PDF_SOURCE_XML_NAMESPACE,
} from '../pdfSourceCodec';

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function setupMockLocalStorage() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: mockLocalStorage },
    configurable: true,
    writable: true,
  });
}

async function createSamplePdfWithEmbeddedData(
  studentName: string,
  studentId: string,
  group: StudentGroup,
  branch: Branch,
  mediaAsset: MediaAsset
): Promise<Uint8Array> {
  const resident: ResidentRecord = {
    id: studentId,
    groupId: group.id,
    branchId: branch.id,
    fullName: studentName,
    age: '10 лет',
    ageCategory: '9-11',
    mentorName: group.mentorName,
    status: 'active',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
  };
  const journal = createStudentJournal(resident, group, branch);
  resident.journalId = journal.id;
  journal.page1.projects[0] = {
    ...journal.page1.projects[0],
    title: `Проект ${studentName}`,
    isRealScreenshot: true,
    imageUrl: SAMPLE_PNG_DATA_URL,
  };
  journal.page2.mentorNote.greeting = `${studentName}, отличный результат!`;

  const bundle = buildEmbeddedPdfBundle(journal, {
    group,
    resident,
    branch,
    mediaAssets: [mediaAsset],
  });
  const encoded = await encodeEmbeddedPdfBundle(bundle);

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  pdf.text(`Journal: ${studentName}`, 15, 20);
  pdf.addMetadata(encoded, PDF_SOURCE_XML_NAMESPACE);
  return new Uint8Array(pdf.output('arraybuffer'));
}

describe('PDF Embedded Source Codec & Restore', () => {
  beforeEach(async () => {
    setupMockLocalStorage();
    await clearAllDatabaseStores();
  });

  const branch: Branch = {
    id: 'branch-pdf-1',
    name: 'Центральный кампус',
    address: 'ул. Примерная, 1',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
  };

  const mediaAsset: MediaAsset = {
    id: 'media-pdf-1',
    name: 'Иконка модуля',
    category: 'modules',
    url: SAMPLE_PNG_DATA_URL,
    mimeType: 'image/png',
    isBuiltIn: false,
    createdAt: '2026-11-01T10:00:00.000Z',
  };

  const group: StudentGroup = {
    id: 'grp-pdf-1',
    name: 'Суббота 12:00 · Python',
    branchId: branch.id,
    mentorName: 'Алексей Наставник',
    startDate: '2026-09-01',
    endDate: '2026-12-25',
    ageCategory: '9-11',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    commonData: {
      paletteId: DESIGN_PALETTES[0].id,
      modules: [
        {
          id: 'mod-pdf-1',
          title: 'Python Start',
          subtitle: 'Основы',
          description: 'Первые скрипты',
          cardBgColor: '#B8F2F5',
          size: 'normal',
          order: 1,
          visualMode: 'image',
          imageMediaId: mediaAsset.id,
          customImageUrl: SAMPLE_PNG_DATA_URL,
        },
      ],
      skills: [],
      nextChapterTitle: 'Следующий шаг',
      nextChapterDescription: 'Веб-разработка',
      nextChapterTopics: [],
    },
  };

  it('вшивает и точно извлекает данные журнала из одного PDF, восстанавливая их в IndexedDB', async () => {
    const pdfBytes = await createSamplePdfWithEmbeddedData(
      'Дарья Иванова',
      'res-pdf-1',
      group,
      branch,
      mediaAsset
    );

    const extracted = await extractEmbeddedPdfBundle(pdfBytes);
    expect(extracted).not.toBeNull();
    expect(extracted!.journal.resident.fullName).toBe('Дарья Иванова');
    expect(extracted!.journal.page1.projects[0].imageUrl).toBe(
      SAMPLE_PNG_DATA_URL
    );
    expect(extracted!.group?.id).toBe(group.id);
    expect(extracted!.mediaAssets).toHaveLength(1);

    const inspected = await inspectBackupFile(pdfBytes, 'Журнал_Дарья_Иванова.pdf');
    expect(inspected.kind).toBe('pdf');
    expect(inspected.counts.journals).toBe(1);
    expect(inspected.counts.groups).toBe(1);
    expect(inspected.counts.residents).toBe(1);

    const analysis = await analyzeBackupImport(inspected, 'merge');
    expect(analysis.summary.newCounts.journals).toBe(1);
    await executeAnalyzedBackupImport(analysis, {});

    const [journals, groups, residents, branches, media] = await Promise.all([
      getAllJournals(),
      getAllGroups(),
      getAllResidents(),
      getAllBranches(),
      getAllMediaAssets(),
    ]);

    const restoredJournal = journals.find(
      (j) => j.resident.fullName === 'Дарья Иванова'
    );
    expect(restoredJournal).toBeDefined();
    expect(restoredJournal!.page2.mentorNote.greeting).toBe(
      'Дарья Иванова, отличный результат!'
    );
    expect(groups.some((g) => g.id === group.id)).toBe(true);
    expect(residents.some((r) => r.id === 'res-pdf-1')).toBe(true);
    expect(branches.some((b) => b.id === branch.id)).toBe(true);
    expect(media.some((m) => m.id === mediaAsset.id)).toBe(true);
  });

  it('восстанавливает всю группу из группового ZIP-архива с PDF-журналами без manifest.json', async () => {
    const pdf1 = await createSamplePdfWithEmbeddedData(
      'Артём Первый',
      'res-pdf-a',
      group,
      branch,
      mediaAsset
    );
    const pdf2 = await createSamplePdfWithEmbeddedData(
      'Мария Вторая',
      'res-pdf-b',
      group,
      branch,
      mediaAsset
    );

    const groupZip = new JSZip();
    groupZip.file('Журнал_Артём_Первый.pdf', pdf1);
    groupZip.file('Журнал_Мария_Вторая.pdf', pdf2);
    const zipBytes = await groupZip.generateAsync({ type: 'uint8array' });

    const inspected = await inspectBackupFile(
      zipBytes,
      'kiberone-group-saturday-journals.zip'
    );
    expect(inspected.kind).toBe('pdf-zip');
    expect(inspected.counts.groups).toBe(1);
    expect(inspected.counts.residents).toBe(2);
    expect(inspected.counts.journals).toBe(2);

    const analysis = await analyzeBackupImport(inspected, 'merge');
    await executeAnalyzedBackupImport(analysis, {});

    const [journals, residents, groups] = await Promise.all([
      getAllJournals(),
      getAllResidents(),
      getAllGroups(),
    ]);

    expect(groups.some((g) => g.id === group.id)).toBe(true);
    expect(residents.some((r) => r.id === 'res-pdf-a')).toBe(true);
    expect(residents.some((r) => r.id === 'res-pdf-b')).toBe(true);
    expect(
      journals.some((j) => j.resident.fullName === 'Артём Первый')
    ).toBe(true);
    expect(
      journals.some((j) => j.resident.fullName === 'Мария Вторая')
    ).toBe(true);
  });

  it('поддерживает выбор сразу нескольких PDF-файлов и отклоняет старый PDF без встроенных данных', async () => {
    const pdf1 = await createSamplePdfWithEmbeddedData(
      'Иван Петров',
      'res-pdf-c',
      group,
      branch,
      mediaAsset
    );
    const pdf2 = await createSamplePdfWithEmbeddedData(
      'Ольга Сидорова',
      'res-pdf-d',
      group,
      branch,
      mediaAsset
    );

    const multi = await inspectBackupFiles([pdf1, pdf2]);
    expect(multi.kind).toBe('pdf');
    expect(multi.counts.journals).toBe(2);

    const legacyPdf = new jsPDF();
    legacyPdf.text('Legacy PDF without embedded source', 10, 10);
    const legacyBytes = new Uint8Array(legacyPdf.output('arraybuffer'));

    await expect(
      inspectBackupFile(legacyBytes, 'old-journal.pdf')
    ).rejects.toThrow(/нет встроенных данных/i);
  });
});
