import React, { useCallback, useEffect, useRef, useState } from 'react';
import { WorkspaceTab } from './components/AppHeader';
import { BackupRestoreModal } from './components/BackupRestoreModal';
import { MediaLibraryModal } from './components/MediaLibraryModal';
import { JournalPageOne } from './components/journal/JournalPageOne';
import { JournalPageTwo } from './components/journal/JournalPageTwo';
import { GroupEditorView } from './components/views/GroupEditorView';
import { HomeView } from './components/views/HomeView';
import { ModulesLibraryView } from './components/views/ModulesLibraryView';
import { PreviewView } from './components/views/PreviewView';
import { TemplatesView } from './components/views/TemplatesView';
import { DESIGN_PALETTES } from './data/presets';
import {
  EditorTourDirective,
  hasCompletedOnboarding,
  markOnboardingCompleted,
  ONBOARDING_STEPS,
  OnboardingStepConfig,
} from './data/onboardingTour';
import {
  HelpCenterLocation,
  HelpCenterModal,
} from './components/onboarding/HelpCenterModal';
import {
  HelpMenuButton,
  OnboardingTourOverlay,
  WelcomeScreen,
} from './components/onboarding/OnboardingSystem';
import {
  deleteBranch,
  deleteCategory,
  deleteGroupCascade,
  deleteGroupTemplate,
  deleteLibraryModule,
  deleteMediaAsset,
  deleteResidentCascade,
  deleteSkillDefinition,
  deleteTemplate,
  getAllBranches,
  getAllCategories,
  getAllGroups,
  getAllGroupTemplates,
  getAllJournals,
  getAllLibraryModules,
  getAllMediaAssets,
  getAllResidents,
  getAllSkillsCatalog,
  getAllTemplates,
  saveBranch,
  saveCategory,
  saveGroup,
  saveGroupTemplate,
  saveJournal,
  saveLibraryModule,
  saveMediaAsset,
  saveResident,
  saveSkillDefinition,
  saveTemplate,
} from './db/storage';
import {
  createBackupZipBlob,
  removeSyncBaselineKeys,
  requestPersistentStorage,
} from './utils/backupService';
import {
  AnalyzedBackupImport,
  ConflictResolutionChoice,
  executeAnalyzedBackupImport,
  restoreFromLastAutoSafetyBackup,
} from './utils/backupMerge';
import {
  Branch,
  BulkDesignUndoState,
  DesignScope,
  GroupCommonCurriculum,
  GroupCurriculumTemplate,
  JournalDocument,
  JournalStatus,
  JournalTemplate,
  LibraryModule,
  MediaAsset,
  MediaCategory,
  ModuleCategoryConfig,
  ResidentRecord,
  SkillDefinition,
  StudentGroup,
} from './types/journal';
import {
  buildJournalPdfUint8Array,
  exportGroupZipPdf,
  formatJournalPdfFilename,
} from './utils/exportService';
import {
  applyDesignSnapshotToJournal,
  applyGroupCommonDataToJournal,
  computeJournalProgress,
  createStudentJournal,
  formatGroupPeriod,
  normalizeStudentStatus,
} from './utils/journalProgress';

type AppRoute = WorkspaceTab | 'groupEditor' | 'preview';

export default function App() {
  const [route, setRoute] = useState<AppRoute>('home');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [journals, setJournals] = useState<JournalDocument[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [groups, setGroups] = useState<StudentGroup[]>([]);
  const [residents, setResidents] = useState<ResidentRecord[]>([]);
  const [libraryModules, setLibraryModules] = useState<LibraryModule[]>([]);
  const [categories, setCategories] = useState<ModuleCategoryConfig[]>([]);
  const [skillsCatalog, setSkillsCatalog] = useState<SkillDefinition[]>([]);
  const [groupTemplates, setGroupTemplates] = useState<GroupCurriculumTemplate[]>([]);
  const [templates, setTemplates] = useState<JournalTemplate[]>([]);

  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editorEntryTarget, setEditorEntryTarget] = useState<{
    tab: 'common' | 'individual';
    journalId: string | null;
    studentId?: string | null;
  }>({ tab: 'common', journalId: null, studentId: null });
  const [createGroupSignal, setCreateGroupSignal] = useState(0);
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved');
  const [bulkDesignUndo, setBulkDesignUndo] =
    useState<BulkDesignUndoState | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [backupModalOpen, setBackupModalOpen] = useState(false);

  // Onboarding Welcome, Help Center & Interactive Tour state (localStorage persisted, zero data mutation)
  const [onboardingPhase, setOnboardingPhase] = useState<
    'closed' | 'welcome' | 'tour'
  >(() => (hasCompletedOnboarding() ? 'closed' : 'welcome'));
  const [helpCenterOpen, setHelpCenterOpen] = useState(false);
  const [helpCenterLocation, setHelpCenterLocation] =
    useState<HelpCenterLocation>({ kind: 'home' });
  const [activeTourSteps, setActiveTourSteps] =
    useState<OnboardingStepConfig[]>(ONBOARDING_STEPS);
  const [tourOrigin, setTourOrigin] = useState<'full' | 'help'>('full');
  const [tourStepIndex, setTourStepIndex] = useState(0);
  const [editorTourDirective, setEditorTourDirective] =
    useState<EditorTourDirective | null>(null);
  const [previewTourLayout, setPreviewTourLayout] = useState<
    'spread' | 'page1' | 'page2' | null
  >(null);
  const tourReturnRouteRef = useRef<AppRoute>('home');
  const tourDirectiveSeqRef = useRef(0);

  // Batch offscreen rendering override for ZIP export
  const [batchRenderDoc, setBatchRenderDoc] = useState<JournalDocument | null>(
    null
  );
  const [batchProgress, setBatchProgress] = useState<{
    active: boolean;
    current: number;
    total: number;
    groupName: string;
    groupId?: string;
  } | null>(null);

  // Media Library Modal state
  const [mediaModal, setMediaModal] = useState<{
    open: boolean;
    category: MediaCategory | 'all';
    onSelect?: (url: string, asset?: MediaAsset) => void;
  }>({ open: false, category: 'all' });

  const exportPage1Ref = useRef<HTMLDivElement | null>(null);
  const exportPage2Ref = useRef<HTMLDivElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveMapRef = useRef<Map<string, JournalDocument>>(new Map());
  const journalsRef = useRef<JournalDocument[]>([]);
  journalsRef.current = journals;
  const residentsRef = useRef<ResidentRecord[]>([]);
  residentsRef.current = residents;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3400);
  }, []);

  useEffect(() => {
    let mounted = true;
    Promise.all([
      getAllBranches(),
      getAllJournals(),
      getAllMediaAssets(),
      getAllGroups(),
      getAllResidents(),
      getAllLibraryModules(),
      getAllCategories(),
      getAllSkillsCatalog(),
      getAllGroupTemplates(),
      getAllTemplates(),
    ])
      .then(
        async ([
          loadedBranches,
          loadedJournals,
          loadedMedia,
          loadedGroups,
          loadedResidents,
          loadedModules,
          loadedCategories,
          loadedSkills,
          loadedGroupTemplates,
          loadedTemplates,
        ]) => {
          // Ensure every active student in a group automatically has a journal
          const branchMap = new Map(loadedBranches.map((b) => [b.id, b]));
          const groupMap = new Map(loadedGroups.map((g) => [g.id, g]));
          const nextJournals = [...loadedJournals];
          const nextResidents = loadedResidents.map((r) => ({
            ...r,
            status: normalizeStudentStatus(r.status),
          }));
          const newlyCreatedJournals: JournalDocument[] = [];
          const updatedResidentsToSave: ResidentRecord[] = [];

          for (let i = 0; i < nextResidents.length; i++) {
            const res = nextResidents[i];
            const hasJournal = nextJournals.some(
              (j) => j.id === res.journalId || j.residentId === res.id
            );
            if (!hasJournal) {
              const grp = groupMap.get(res.groupId);
              if (grp) {
                const br = branchMap.get(grp.branchId);
                const generated = createStudentJournal(
                  res,
                  grp,
                  br,
                  loadedSkills
                );
                newlyCreatedJournals.push(generated);
                nextJournals.push(generated);
                const linkedRes: ResidentRecord = {
                  ...res,
                  journalId: generated.id,
                  updatedAt: new Date().toISOString(),
                };
                nextResidents[i] = linkedRes;
                updatedResidentsToSave.push(linkedRes);
              }
            }
          }

          if (newlyCreatedJournals.length > 0) {
            await Promise.all([
              ...newlyCreatedJournals.map((j) => saveJournal(j)),
              ...updatedResidentsToSave.map((r) => saveResident(r)),
            ]);
          }

          if (!mounted) return;
          setBranches(loadedBranches);
          setJournals(nextJournals);
          setMediaAssets(loadedMedia);
          setGroups(loadedGroups);
          setResidents(nextResidents);
          setLibraryModules(loadedModules);
          setCategories(loadedCategories);
          setSkillsCatalog(loadedSkills);
          setGroupTemplates(loadedGroupTemplates);
          setTemplates(loadedTemplates);
          if (loadedGroups.length > 0) {
            setActiveGroupId(loadedGroups[0].id);
          }
          if (nextJournals.length > 0) {
            setActiveId(nextJournals[0].id);
          }
        }
      )
      .catch(() => {
        if (mounted) showToast('Ошибка загрузки локальной базы данных.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    void requestPersistentStorage();
    return () => {
      mounted = false;
    };
  }, [showToast]);

  const activeGroup =
    groups.find((g) => g.id === activeGroupId) ?? groups[0] ?? null;
  const activeDoc =
    journals.find((j) => j.id === activeId) ?? journals[0] ?? null;

  const getExportPageElements = useCallback(
    () => ({
      page1: exportPage1Ref.current,
      page2: exportPage2Ref.current,
    }),
    []
  );

  const collectScopeTargets = useCallback(
    (sourceDoc: JournalDocument, scope: DesignScope): JournalDocument[] => {
      if (scope === 'student') return [];
      const currentJournals = journalsRef.current;
      if (scope === 'all') {
        return currentJournals.filter((j) => j.id !== sourceDoc.id);
      }
      const targetGroupId = sourceDoc.groupId || activeGroupId;
      if (!targetGroupId) return [];
      const groupResIds = new Set(
        residentsRef.current
          .filter((r) => r.groupId === targetGroupId)
          .map((r) => r.id)
      );
      return currentJournals.filter((j) => {
        if (j.id === sourceDoc.id) return false;
        if (j.groupId) {
          return j.groupId === targetGroupId;
        }
        return Boolean(j.residentId) && groupResIds.has(j.residentId!);
      });
    },
    [activeGroupId]
  );

  const flushPendingSaves = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const batch = Array.from(pendingSaveMapRef.current.values());
    if (batch.length === 0) return;
    pendingSaveMapRef.current.clear();
    setSaveState('saving');
    try {
      await Promise.all(batch.map((doc) => saveJournal(doc)));
      setSaveState('saved');
    } catch {
      showToast('Не удалось сохранить изменения в IndexedDB.');
    }
  }, [showToast]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      void flushPendingSaves();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void flushPendingSaves();
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [flushPendingSaves]);

  // Autosave journal edits to IndexedDB immediately on discrete actions (short debounce only during active pointer drag)
  const handleUpdateJournal = useCallback(
    (
      updated: JournalDocument,
      designScope: DesignScope = 'student',
      options?: { debounce?: boolean }
    ) => {
      const progress = computeJournalProgress(updated);
      const stamped: JournalDocument = {
        ...updated,
        completionProgress: progress,
        updatedAt: new Date().toISOString(),
      };

      const targets =
        designScope === 'student' ? [] : collectScopeTargets(stamped, designScope);
      const replicatedMap = new Map<string, JournalDocument>();
      targets.forEach((target) => {
        replicatedMap.set(target.id, applyDesignSnapshotToJournal(target, stamped));
      });

      const nextList = journalsRef.current.map((j) => {
        if (j.id === stamped.id) return stamped;
        return replicatedMap.get(j.id) ?? j;
      });
      journalsRef.current = nextList;
      setJournals(nextList);

      pendingSaveMapRef.current.set(stamped.id, stamped);
      replicatedMap.forEach((doc, id) => {
        pendingSaveMapRef.current.set(id, doc);
      });

      setSaveState('saving');
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      if (options?.debounce) {
        saveTimerRef.current = window.setTimeout(() => {
          void flushPendingSaves();
        }, 180);
      } else {
        void flushPendingSaves();
      }
    },
    [collectScopeTargets, flushPendingSaves]
  );

  const handleApplyDesignToScope = useCallback(
    async (
      sourceDoc: JournalDocument,
      scope: DesignScope,
      options?: { silent?: boolean }
    ): Promise<number> => {
      await flushPendingSaves();
      const stamped: JournalDocument = {
        ...sourceDoc,
        completionProgress: computeJournalProgress(sourceDoc),
        updatedAt: new Date().toISOString(),
      };

      if (scope === 'student') {
        await saveJournal(stamped);
        const nextList = journalsRef.current.map((j) =>
          j.id === stamped.id ? stamped : j
        );
        journalsRef.current = nextList;
        setJournals(nextList);
        pendingSaveMapRef.current.delete(stamped.id);
        setSaveState('saved');
        if (!options?.silent) {
          showToast('Дизайн сохранён для текущего резидента.');
        }
        return 0;
      }

      const targets = collectScopeTargets(stamped, scope);
      const previousSnapshot: JournalDocument[] = targets.map(
        (t) => JSON.parse(JSON.stringify(t)) as JournalDocument
      );

      const replicatedMap = new Map<string, JournalDocument>();
      targets.forEach((target) => {
        replicatedMap.set(target.id, applyDesignSnapshotToJournal(target, stamped));
      });

      const nextList = journalsRef.current.map((j) => {
        if (j.id === stamped.id) return stamped;
        return replicatedMap.get(j.id) ?? j;
      });
      journalsRef.current = nextList;
      setJournals(nextList);

      const docsToPersist = [stamped, ...Array.from(replicatedMap.values())];
      setSaveState('saving');
      try {
        await Promise.all(docsToPersist.map((doc) => saveJournal(doc)));
        docsToPersist.forEach((doc) => pendingSaveMapRef.current.delete(doc.id));
        setSaveState('saved');
        if (previousSnapshot.length > 0) {
          setBulkDesignUndo({
            id: `bulk-${Date.now()}`,
            scope,
            affectedCount: previousSnapshot.length,
            sourceJournalId: stamped.id,
            previousJournals: previousSnapshot,
            createdAt: new Date().toISOString(),
          });
        }
      } catch {
        showToast('Не удалось сохранить дизайн для всех журналов.');
      }

      if (!options?.silent) {
        if (targets.length > 0) {
          showToast(
            `Дизайн применён к ${targets.length} ${
              targets.length === 1 ? 'журналу' : 'журналам'
            } (${scope === 'group' ? 'вся группа' : 'все группы'})`
          );
        } else {
          showToast('В выбранной области нет других журналов для обновления.');
        }
      }
      return targets.length;
    },
    [collectScopeTargets, flushPendingSaves, showToast]
  );

  const handleUndoBulkDesignApply = useCallback(async () => {
    if (!bulkDesignUndo || bulkDesignUndo.previousJournals.length === 0) {
      return;
    }
    const restoreMap = new Map(
      bulkDesignUndo.previousJournals.map((j) => [j.id, j])
    );
    const nextList = journalsRef.current.map(
      (j) => restoreMap.get(j.id) ?? j
    );
    journalsRef.current = nextList;
    setJournals(nextList);
    setSaveState('saving');
    try {
      await Promise.all(
        bulkDesignUndo.previousJournals.map((j) => saveJournal(j))
      );
      setSaveState('saved');
      const count = bulkDesignUndo.previousJournals.length;
      setBulkDesignUndo(null);
      showToast(
        `Массовое применение дизайна отменено (восстановлено журналов: ${count})`
      );
    } catch {
      showToast('Не удалось отменить массовое применение дизайна.');
    }
  }, [bulkDesignUndo, showToast]);

  const handleUpdateJournalStatus = useCallback(
    async (journalId: string, status: JournalStatus) => {
      const target = journals.find((j) => j.id === journalId);
      if (!target) return;
      const updated: JournalDocument = {
        ...target,
        status,
        completionProgress: computeJournalProgress({ ...target, status }),
        updatedAt: new Date().toISOString(),
      };
      await saveJournal(updated);
      setJournals((prev) =>
        prev.map((j) => (j.id === journalId ? updated : j))
      );
    },
    [journals]
  );

  const handleUploadMedia = async (
    file: File,
    category: MediaCategory
  ): Promise<MediaAsset | null> => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      showToast('Поддерживаются только PNG, JPG и WEBP');
      return null;
    }
    const dataUrl = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
    if (!dataUrl) return null;

    const asset: MediaAsset = {
      id: `media-${Date.now()}`,
      name: file.name.replace(/\.[^.]+$/, ''),
      category,
      url: dataUrl,
      mimeType: file.type,
      isBuiltIn: false,
      createdAt: new Date().toISOString(),
    };
    await saveMediaAsset(asset);
    setMediaAssets((prev) => [asset, ...prev]);
    return asset;
  };

  const handleDeleteMedia = async (id: string) => {
    await deleteMediaAsset(id);
    setMediaAssets((prev) => prev.filter((m) => m.id !== id));
  };

  // Branches handlers
  const handleSaveBranch = async (branch: Branch) => {
    await saveBranch(branch);
    setBranches((prev) => [branch, ...prev.filter((b) => b.id !== branch.id)]);
    showToast(`Локация «${branch.name}» сохранена`);
  };

  const handleDeleteBranch = async (branchId: string) => {
    await deleteBranch(branchId);
    setBranches((prev) => prev.filter((b) => b.id !== branchId));
    showToast('Локация удалена');
  };

  // Groups handlers
  const handleSaveGroup = async (grp: StudentGroup) => {
    await saveGroup(grp);
    setGroups((prev) => [grp, ...prev.filter((g) => g.id !== grp.id)]);

    // Sync updated branch/period/mentorName to existing journals of this group
    const branch = branches.find((b) => b.id === grp.branchId);
    const periodStr = formatGroupPeriod(grp.startDate, grp.endDate);
    const groupJournals = journals.filter((j) => j.groupId === grp.id);
    if (groupJournals.length > 0) {
      const updatedJournals = groupJournals.map((j) => ({
        ...j,
        updatedAt: new Date().toISOString(),
        resident: {
          ...j.resident,
          ageCategory: grp.ageCategory,
          period: periodStr,
          mentorName: grp.mentorName || j.resident.mentorName,
          branch: branch ? branch.name : j.resident.branch,
        },
      }));
      await Promise.all(updatedJournals.map((j) => saveJournal(j)));
      const map = new Map(updatedJournals.map((j) => [j.id, j]));
      setJournals((prev) => prev.map((j) => map.get(j.id) ?? j));
    }

    showToast(`Группа «${grp.name}» сохранена`);
  };

  const handleDeleteGroup = async (groupId: string) => {
    const stateResidents = residentsRef.current.filter(
      (r) => r.groupId === groupId
    );
    const stateResIds = new Set(stateResidents.map((r) => r.id));
    const stateLinkedJIds = new Set(
      stateResidents
        .map((r) => r.journalId)
        .filter((id): id is string => Boolean(id))
    );
    const stateGroupJournals = journalsRef.current.filter(
      (j) =>
        j.groupId === groupId ||
        (j.residentId && stateResIds.has(j.residentId)) ||
        stateLinkedJIds.has(j.id)
    );

    // Prevent any pending debounced autosave from writing deleted journals back to IndexedDB
    for (const j of stateGroupJournals) {
      pendingSaveMapRef.current.delete(j.id);
    }
    if (pendingSaveMapRef.current.size === 0 && saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      setSaveState('saved');
    }

    const { deletedResidentIds, deletedJournalIds } =
      await deleteGroupCascade(groupId);

    const allDeletedResIds = new Set([
      ...stateResIds,
      ...deletedResidentIds,
    ]);
    const allDeletedJIds = new Set([
      ...stateGroupJournals.map((j) => j.id),
      ...deletedJournalIds,
    ]);

    removeSyncBaselineKeys([
      `group:${groupId}`,
      ...Array.from(allDeletedResIds).map((id) => `resident:${id}`),
      ...Array.from(allDeletedJIds).map((id) => `journal:${id}`),
    ]);

    const nextResidents = residentsRef.current.filter(
      (r) => r.groupId !== groupId && !allDeletedResIds.has(r.id)
    );
    const nextJournals = journalsRef.current.filter(
      (j) => !allDeletedJIds.has(j.id)
    );
    residentsRef.current = nextResidents;
    journalsRef.current = nextJournals;

    setGroups((prev) => prev.filter((g) => g.id !== groupId));
    setResidents(nextResidents);
    setJournals(nextJournals);

    if (activeId && allDeletedJIds.has(activeId)) {
      setActiveId(null);
    }
    if (activeGroupId === groupId) {
      setActiveGroupId(null);
      if (route === 'groupEditor' || route === 'preview') {
        setRoute('home');
      }
    }
    showToast('Группа и её журналы удалены');
  };

  // Quick Add Student -> automatically generates their JournalDocument
  const handleQuickAddStudent = async (
    groupId: string,
    fullName: string,
    age?: string
  ): Promise<ResidentRecord | null> => {
    const grp = groups.find((g) => g.id === groupId);
    if (!grp) return null;
    const branch = branches.find((b) => b.id === grp.branchId);
    const now = new Date().toISOString();
    const defaultAge =
      age?.trim() ||
      (grp.ageCategory === '8-10'
        ? '9 лет'
        : grp.ageCategory === '14-15'
        ? '14 лет'
        : '11 лет');

    const newRes: ResidentRecord = {
      id: `res-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      groupId: grp.id,
      fullName: fullName.trim(),
      age: defaultAge,
      ageCategory: grp.ageCategory,
      mentorName: grp.mentorName,
      branchId: grp.branchId,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };

    const newJournal = createStudentJournal(newRes, grp, branch, skillsCatalog);
    const linkedRes: ResidentRecord = {
      ...newRes,
      journalId: newJournal.id,
    };

    await Promise.all([saveResident(linkedRes), saveJournal(newJournal)]);
    setResidents((prev) =>
      [linkedRes, ...prev].sort((a, b) =>
        a.fullName.localeCompare(b.fullName, 'ru')
      )
    );
    setJournals((prev) => [newJournal, ...prev]);
    setActiveId(newJournal.id);
    showToast(`Добавлен ученик «${linkedRes.fullName}» и создан журнал`);
    return linkedRes;
  };

  const handleUpdateStudent = async (updated: ResidentRecord) => {
    const stamped: ResidentRecord = {
      ...updated,
      updatedAt: new Date().toISOString(),
    };
    await saveResident(stamped);
    setResidents((prev) =>
      prev
        .map((r) => (r.id === stamped.id ? stamped : r))
        .sort((a, b) => a.fullName.localeCompare(b.fullName, 'ru'))
    );

    // Sync student name / age with their journal
    const targetJournal = journals.find(
      (j) => j.id === stamped.journalId || j.residentId === stamped.id
    );
    if (targetJournal) {
      const nextJournal: JournalDocument = {
        ...targetJournal,
        updatedAt: new Date().toISOString(),
        resident: {
          ...targetJournal.resident,
          fullName: stamped.fullName,
          age: stamped.age,
        },
      };
      nextJournal.completionProgress = computeJournalProgress(nextJournal);
      await saveJournal(nextJournal);
      setJournals((prev) =>
        prev.map((j) => (j.id === nextJournal.id ? nextJournal : j))
      );
    }
  };

  const handleTransferStudent = async (
    residentId: string,
    targetGroupId: string
  ) => {
    const res = residents.find((r) => r.id === residentId);
    const targetGroup = groups.find((g) => g.id === targetGroupId);
    if (!res || !targetGroup) return;

    const targetBranch = branches.find((b) => b.id === targetGroup.branchId);
    const now = new Date().toISOString();

    const updatedRes: ResidentRecord = {
      ...res,
      groupId: targetGroup.id,
      branchId: targetGroup.branchId,
      mentorName: targetGroup.mentorName || res.mentorName,
      ageCategory: targetGroup.ageCategory,
      status: 'active',
      updatedAt: now,
    };

    const existingJournal = journals.find(
      (j) => j.id === res.journalId || j.residentId === res.id
    );

    if (existingJournal) {
      updatedRes.journalId = existingJournal.id;
      const nextMentor =
        targetGroup.mentorName || existingJournal.resident.mentorName;
      const prevSig = existingJournal.page2.mentorNote.signature || '';
      const nextSig =
        targetGroup.mentorName &&
        (!prevSig.trim() || prevSig.trim().startsWith('Твой наставник,'))
          ? `Твой наставник, ${targetGroup.mentorName.split(' ')[0]}`
          : prevSig;

      const updatedJournal: JournalDocument = {
        ...existingJournal,
        groupId: targetGroup.id,
        updatedAt: now,
        resident: {
          ...existingJournal.resident,
          branch: targetBranch ? targetBranch.name : existingJournal.resident.branch,
          period: formatGroupPeriod(targetGroup.startDate, targetGroup.endDate),
          mentorName: nextMentor,
          ageCategory: targetGroup.ageCategory,
        },
        page1: {
          ...existingJournal.page1,
          showBranch: Boolean(targetBranch) || existingJournal.page1.showBranch,
        },
        page2: {
          ...existingJournal.page2,
          mentorNote: {
            ...existingJournal.page2.mentorNote,
            signature: nextSig,
          },
        },
      };
      updatedJournal.completionProgress = computeJournalProgress(updatedJournal);
      await Promise.all([saveResident(updatedRes), saveJournal(updatedJournal)]);
      setJournals((prev) =>
        prev.map((j) => (j.id === updatedJournal.id ? updatedJournal : j))
      );
    } else {
      const created = createStudentJournal(
        updatedRes,
        targetGroup,
        targetBranch,
        skillsCatalog
      );
      updatedRes.journalId = created.id;
      await Promise.all([saveResident(updatedRes), saveJournal(created)]);
      setJournals((prev) => [created, ...prev]);
    }

    setResidents((prev) =>
      prev.map((r) => (r.id === updatedRes.id ? updatedRes : r))
    );
    showToast(`Ученик «${res.fullName}» переведён в группу «${targetGroup.name}»`);
  };

  const handleDeleteStudent = async (residentId: string) => {
    const target = residentsRef.current.find((r) => r.id === residentId);
    const relatedJournals = journalsRef.current.filter(
      (j) =>
        j.residentId === residentId ||
        (target?.journalId && j.id === target.journalId)
    );

    for (const j of relatedJournals) {
      pendingSaveMapRef.current.delete(j.id);
    }
    if (pendingSaveMapRef.current.size === 0 && saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      setSaveState('saved');
    }

    const { deletedJournalIds } = await deleteResidentCascade(residentId);
    const removedIds = new Set([
      ...relatedJournals.map((j) => j.id),
      ...deletedJournalIds,
    ]);

    removeSyncBaselineKeys([
      `resident:${residentId}`,
      ...Array.from(removedIds).map((id) => `journal:${id}`),
    ]);

    const nextResidents = residentsRef.current.filter(
      (r) => r.id !== residentId
    );
    const nextJournals = journalsRef.current.filter(
      (j) => !removedIds.has(j.id)
    );
    residentsRef.current = nextResidents;
    journalsRef.current = nextJournals;

    setResidents(nextResidents);
    setJournals(nextJournals);
    if (activeId && removedIds.has(activeId)) {
      setActiveId(null);
    }
    showToast('Ученик и его журнал удалены');
  };

  // Save Group Common Curriculum & propagate to all active students in the group
  const handleSaveGroupAndApplyCommon = async (
    updatedGroup: StudentGroup,
    commonData: GroupCommonCurriculum
  ) => {
    await flushPendingSaves();

    const stampedGroup: StudentGroup = {
      ...updatedGroup,
      commonData,
      updatedAt: new Date().toISOString(),
    };
    await saveGroup(stampedGroup);
    setGroups((prev) =>
      prev.map((g) => (g.id === stampedGroup.id ? stampedGroup : g))
    );

    const branch = branches.find((b) => b.id === stampedGroup.branchId);
    const groupResidents = residents.filter(
      (r) => r.groupId === stampedGroup.id && r.status !== 'completed'
    );

    const nextJournals = [...journals];
    const nextResidents = [...residents];
    const journalsToSave: JournalDocument[] = [];
    const residentsToSave: ResidentRecord[] = [];

    for (const res of groupResidents) {
      const jIdx = nextJournals.findIndex(
        (j) => j.id === res.journalId || j.residentId === res.id
      );
      if (jIdx !== -1) {
        const patched = applyGroupCommonDataToJournal(
          nextJournals[jIdx],
          stampedGroup,
          branch,
          commonData
        );
        nextJournals[jIdx] = patched;
        journalsToSave.push(patched);
      } else {
        const created = createStudentJournal(
          res,
          stampedGroup,
          branch,
          skillsCatalog
        );
        nextJournals.unshift(created);
        journalsToSave.push(created);
        const rIdx = nextResidents.findIndex((r) => r.id === res.id);
        if (rIdx !== -1) {
          nextResidents[rIdx] = {
            ...res,
            journalId: created.id,
            updatedAt: new Date().toISOString(),
          };
          residentsToSave.push(nextResidents[rIdx]);
        }
      }
    }

    await Promise.all([
      ...journalsToSave.map((j) => saveJournal(j)),
      ...residentsToSave.map((r) => saveResident(r)),
    ]);

    setJournals(nextJournals);
    setResidents(nextResidents);
    setSaveState('saved');
    showToast(
      `Данные применены к ${journalsToSave.length} ученикам. Индивидуальные изменения не затронуты`
    );
  };

  const handleOpenGroupEditor = (
    groupId: string,
    journalId?: string | null,
    studentId?: string | null
  ) => {
    setActiveGroupId(groupId);
    if (journalId || studentId) {
      setActiveId(journalId ?? null);
      setEditorEntryTarget({
        tab: 'individual',
        journalId: journalId ?? null,
        studentId: studentId ?? null,
      });
    } else {
      setActiveId(null);
      setEditorEntryTarget({ tab: 'common', journalId: null, studentId: null });
    }
    setRoute('groupEditor');
  };

  const handleCreateGroupFromTemplate = async (tpl: JournalTemplate) => {
    const now = new Date().toISOString();
    const defaultBranch = branches[0];
    const matchedPalette =
      DESIGN_PALETTES.find(
        (p) =>
          p.coverStart === tpl.snapshot.page1.coverBgStart &&
          p.p2Teal === tpl.snapshot.page2.headerTealColor
      ) ?? DESIGN_PALETTES[0];

    const commonData: GroupCommonCurriculum = {
      paletteId: matchedPalette.id,
      modules: JSON.parse(JSON.stringify(tpl.snapshot.page1.modules)),
      skills: JSON.parse(JSON.stringify(tpl.snapshot.page1.skills)),
      nextChapterTitle: tpl.snapshot.page2.nextChapter.title,
      nextChapterDescription: tpl.snapshot.page2.nextChapter.description,
      nextChapterTopics: JSON.parse(
        JSON.stringify(tpl.snapshot.page2.nextChapter.topics)
      ),
    };

    const newGroup: StudentGroup = {
      id: `grp-${Date.now()}`,
      name: `${tpl.name} · Новая группа`,
      branchId: defaultBranch?.id || 'branch-1',
      mentorName: tpl.snapshot.resident.mentorName || 'Наставник KIBERone',
      startDate: '2026-09-01',
      endDate: '2026-12-25',
      ageCategory: tpl.ageCategory,
      commonData,
      createdAt: now,
      updatedAt: now,
    };

    await saveGroup(newGroup);
    setGroups((prev) => [newGroup, ...prev]);
    setActiveGroupId(newGroup.id);
    setEditorEntryTarget({ tab: 'common', journalId: null });
    setRoute('groupEditor');
    showToast(`Создана группа по шаблону «${tpl.name}»`);
  };

  // Sequential offscreen rendering + ZIP packaging of ready group PDFs
  const handleBatchExportGroupZip = async (group: StudentGroup) => {
    const groupRes = residents.filter(
      (r) => r.groupId === group.id && r.status === 'active'
    );
    const docsToExport = groupRes
      .map((r) =>
        journals.find((j) => j.id === r.journalId || j.residentId === r.id)
      )
      .filter((d): d is JournalDocument => {
        if (!d) return false;
        const progress = computeJournalProgress(d);
        return (
          d.status === 'ready' ||
          d.status === 'exported' ||
          progress.filledBlocks >= progress.totalBlocks
        );
      });

    if (docsToExport.length === 0) {
      showToast(
        'В этой группе пока нет готовых журналов (нужен статус «Готов к выгрузке» или 5/5 блоков).'
      );
      return;
    }

    setBatchProgress({
      active: true,
      current: 0,
      total: docsToExport.length,
      groupName: group.name,
      groupId: group.id,
    });

    const files: Array<{ filename: string; pdfBytes: Uint8Array }> = [];
    const usedNames = new Set<string>();

    try {
      for (let i = 0; i < docsToExport.length; i++) {
        const doc = docsToExport[i];
        setBatchProgress({
          active: true,
          current: i + 1,
          total: docsToExport.length,
          groupName: group.name,
          groupId: group.id,
        });
        setBatchRenderDoc(doc);

        await new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => setTimeout(resolve, 140))
          )
        );

        if (exportPage1Ref.current && exportPage2Ref.current) {
          const resident = groupRes.find(
            (r) => r.id === doc.residentId || r.journalId === doc.id
          );
          const branch = branches.find((b) => b.id === group.branchId);
          const bytes = await buildJournalPdfUint8Array(
            exportPage1Ref.current,
            exportPage2Ref.current,
            doc,
            {
              group,
              resident,
              branch,
              mediaAssets,
            }
          );
          files.push({
            filename: formatJournalPdfFilename(
              doc.resident.fullName,
              usedNames
            ),
            pdfBytes: bytes,
          });
        }
      }

      if (files.length > 0) {
        await exportGroupZipPdf(files, group.name);
        const exportedIds = new Set(docsToExport.map((d) => d.id));
        const stamp = new Date().toISOString();
        const updatedList = journals.map((j) =>
          exportedIds.has(j.id)
            ? {
                ...j,
                status: 'exported' as const,
                completionProgress: computeJournalProgress({
                  ...j,
                  status: 'exported',
                }),
                updatedAt: stamp,
              }
            : j
        );
        await Promise.all(
          updatedList
            .filter((j) => exportedIds.has(j.id))
            .map((j) => saveJournal(j))
        );
        setJournals(updatedList);
        showToast(`ZIP-архив сформирован (${files.length} PDF)`);
      }
    } catch {
      showToast('Ошибка при пакетном экспорте группы в ZIP');
    } finally {
      setBatchRenderDoc(null);
      setBatchProgress(null);
    }
  };

  // Module Library & Curriculum handlers
  const handleSaveLibraryModule = async (mod: LibraryModule) => {
    await saveLibraryModule(mod);
    setLibraryModules((prev) => [mod, ...prev.filter((m) => m.id !== mod.id)]);
    showToast('Модуль библиотеки сохранён');
  };

  const handleDeleteLibraryModule = async (id: string) => {
    await deleteLibraryModule(id);
    setLibraryModules((prev) => prev.filter((m) => m.id !== id));
    showToast('Модуль удалён из библиотеки');
  };

  const handleSaveCategory = async (cat: ModuleCategoryConfig) => {
    await saveCategory(cat);
    setCategories((prev) =>
      [...prev.filter((c) => c.id !== cat.id), cat].sort((a, b) => a.order - b.order)
    );
    showToast('Категория сохранена');
  };

  const handleDeleteCategory = async (id: string) => {
    await deleteCategory(id);
    setCategories((prev) => prev.filter((c) => c.id !== id));
    showToast('Категория удалена');
  };

  const handleSaveSkill = async (skill: SkillDefinition) => {
    await saveSkillDefinition(skill);
    setSkillsCatalog((prev) => [...prev.filter((s) => s.id !== skill.id), skill]);
    showToast('Навык сохранён в справочнике');
  };

  const handleDeleteSkill = async (id: string) => {
    await deleteSkillDefinition(id);
    setSkillsCatalog((prev) => prev.filter((s) => s.id !== id));
    showToast('Навык удалён из справочника');
  };

  const handleSaveGroupTemplate = async (tpl: GroupCurriculumTemplate) => {
    await saveGroupTemplate(tpl);
    setGroupTemplates((prev) => [...prev.filter((t) => t.id !== tpl.id), tpl]);
    showToast('Групповой шаблон сохранён');
  };

  const handleDeleteGroupTemplate = async (id: string) => {
    await deleteGroupTemplate(id);
    setGroupTemplates((prev) => prev.filter((t) => t.id !== id));
    showToast('Групповой шаблон удалён');
  };

  // Templates handlers
  const handleSaveTemplate = async (tpl: JournalTemplate) => {
    await saveTemplate(tpl);
    setTemplates((prev) => [...prev.filter((t) => t.id !== tpl.id), tpl]);
    showToast('Шаблон сохранён');
  };

  const handleDeleteTemplate = async (id: string) => {
    await deleteTemplate(id);
    setTemplates((prev) => prev.filter((t) => t.id !== id));
    showToast('Шаблон удалён');
  };

  const reloadAllStoresFromIdb = useCallback(async () => {
    const [
      refreshedBranches,
      refreshedJournals,
      refreshedGroups,
      refreshedResidents,
      refreshedModules,
      refreshedCategories,
      refreshedSkills,
      refreshedGroupTemplates,
      refreshedTemplates,
      refreshedMedia,
    ] = await Promise.all([
      getAllBranches(),
      getAllJournals(),
      getAllGroups(),
      getAllResidents(),
      getAllLibraryModules(),
      getAllCategories(),
      getAllSkillsCatalog(),
      getAllGroupTemplates(),
      getAllTemplates(),
      getAllMediaAssets(),
    ]);

    setBranches(refreshedBranches);
    setJournals(refreshedJournals);
    setGroups(refreshedGroups);
    setResidents(refreshedResidents);
    setLibraryModules(refreshedModules);
    setCategories(refreshedCategories);
    setSkillsCatalog(refreshedSkills);
    setGroupTemplates(refreshedGroupTemplates);
    setTemplates(refreshedTemplates);
    setMediaAssets(refreshedMedia);
    setActiveGroupId((prev) =>
      prev && refreshedGroups.some((g) => g.id === prev)
        ? prev
        : refreshedGroups[0]?.id ?? null
    );
    setActiveId((prev) =>
      prev && refreshedJournals.some((j) => j.id === prev)
        ? prev
        : refreshedJournals[0]?.id ?? null
    );
    setBulkDesignUndo(null);
    setSaveState('saved');
    setOnboardingPhase(hasCompletedOnboarding() ? 'closed' : 'welcome');

    return {
      groupsCount: refreshedGroups.length,
      residentsCount: refreshedResidents.length,
      journalsCount: refreshedJournals.length,
    };
  }, []);

  // Full ZIP backup & 3-mode restore/merge
  const handleExportAllBackup = async () => {
    await flushPendingSaves();
    const { blob, filename, manifest } = await createBackupZipBlob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(
      `Резервная копия ZIP создана (групп: ${manifest.counts.groups}, журналов: ${manifest.counts.journals}, изображений: ${manifest.counts.extractedImages})`
    );
  };

  const handleExecuteBackupImport = async (
    analysis: AnalyzedBackupImport,
    conflictChoices: Record<string, ConflictResolutionChoice>
  ) => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveMapRef.current.clear();

    const outcome = await executeAnalyzedBackupImport(analysis, conflictChoices);
    const refreshed = await reloadAllStoresFromIdb();

    const modeLabel =
      outcome.mode === 'replace'
        ? 'База полностью восстановлена'
        : outcome.mode === 'updates_only'
        ? 'Обновления импортированы'
        : 'Данные объединены';

    showToast(
      `${modeLabel} (групп: ${refreshed.groupsCount}, резидентов: ${refreshed.residentsCount}, журналов: ${refreshed.journalsCount})`
    );
  };

  const handleRollbackSafetyBackup = async () => {
    const restored = await restoreFromLastAutoSafetyBackup();
    if (!restored) {
      showToast('Страхующая резервная копия недоступна');
      return;
    }
    const refreshed = await reloadAllStoresFromIdb();
    showToast(
      `База восстановлена из страхующей копии (групп: ${refreshed.groupsCount}, журналов: ${refreshed.journalsCount})`
    );
  };

  const triggerCreateGroupFromSubTab = () => {
    setRoute('home');
    setCreateGroupSignal((n) => n + 1);
  };

  const applyTourStepView = useCallback(
    (stepIdx: number, stepsList: OnboardingStepConfig[] = activeTourSteps) => {
      const safeSteps = stepsList.length > 0 ? stepsList : ONBOARDING_STEPS;
      const clampedIdx = Math.max(0, Math.min(safeSteps.length - 1, stepIdx));
      const step = safeSteps[clampedIdx];
      setTourStepIndex(clampedIdx);

      if (step.requiresExistingGroup) {
        const targetGroup =
          groups.find((g) => g.id === activeGroupId) ?? groups[0] ?? null;
        if (!targetGroup) {
          setRoute('home');
          return;
        }

        const groupJournal =
          journals.find(
            (j) =>
              j.id === activeId &&
              (j.groupId === targetGroup.id ||
                residents.some(
                  (r) => r.groupId === targetGroup.id && r.id === j.residentId
                ))
          ) ??
          journals.find((j) => j.groupId === targetGroup.id) ??
          journals[0] ??
          null;

        if (step.route === 'groupEditor') {
          setActiveGroupId(targetGroup.id);
          if (groupJournal) {
            setActiveId(groupJournal.id);
          }
          if (step.editorDirective) {
            tourDirectiveSeqRef.current += 1;
            setEditorEntryTarget({
              tab: step.editorDirective.tab,
              journalId: groupJournal?.id ?? null,
              studentId: null,
            });
            setEditorTourDirective({
              ...step.editorDirective,
              nonce: tourDirectiveSeqRef.current,
            });
          }
          setRoute('groupEditor');
          return;
        }

        if (step.route === 'preview') {
          if (!groupJournal) {
            setRoute('home');
            return;
          }
          setActiveGroupId(groupJournal.groupId || targetGroup.id);
          setActiveId(groupJournal.id);
          setPreviewTourLayout(step.previewLayout ?? 'spread');
          setRoute('preview');
          return;
        }
      }

      setRoute(step.route);
    },
    [activeGroupId, activeId, activeTourSteps, groups, journals, residents]
  );

  const handleOpenHelpCenter = useCallback(() => {
    setHelpCenterLocation({ kind: 'home' });
    setHelpCenterOpen(true);
  }, []);

  const handleOpenWelcomeFromHelp = useCallback(() => {
    setHelpCenterOpen(false);
    setTourOrigin('full');
    setActiveTourSteps(ONBOARDING_STEPS);
    tourReturnRouteRef.current = route;
    setOnboardingPhase('welcome');
  }, [route]);

  const handleStartTourFromWelcome = useCallback(() => {
    setTourOrigin('full');
    setActiveTourSteps(ONBOARDING_STEPS);
    setOnboardingPhase('tour');
    applyTourStepView(0, ONBOARDING_STEPS);
  }, [applyTourStepView]);

  const handleJumpToTourStep = useCallback(
    (stepIdx: number) => {
      setHelpCenterOpen(false);
      setTourOrigin('full');
      setActiveTourSteps(ONBOARDING_STEPS);
      tourReturnRouteRef.current = route;
      setOnboardingPhase('tour');
      applyTourStepView(stepIdx, ONBOARDING_STEPS);
    },
    [applyTourStepView, route]
  );

  const handleStartMiniTourFromHelp = useCallback(
    (steps: OnboardingStepConfig[], returnLocation: HelpCenterLocation) => {
      const miniSteps = steps.length > 0 ? steps : ONBOARDING_STEPS;
      tourReturnRouteRef.current = route;
      setHelpCenterLocation(returnLocation);
      setHelpCenterOpen(false);
      setTourOrigin('help');
      setActiveTourSteps(miniSteps);
      setOnboardingPhase('tour');
      applyTourStepView(0, miniSteps);
    },
    [applyTourStepView, route]
  );

  const handleCloseOrFinishOnboarding = useCallback(() => {
    const wasInTour = onboardingPhase === 'tour';
    const wasFromHelp = tourOrigin === 'help';
    markOnboardingCompleted();
    setOnboardingPhase('closed');
    setPreviewTourLayout(null);
    if (wasInTour && route !== tourReturnRouteRef.current) {
      setRoute(tourReturnRouteRef.current);
    }
    if (wasInTour && wasFromHelp) {
      setHelpCenterOpen(true);
    }
  }, [onboardingPhase, route, tourOrigin]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F6F6F3] flex items-center justify-center text-sm text-zinc-500">
        Загрузка рабочей среды KIBERone Student Journey...
      </div>
    );
  }

  const stageDoc = batchRenderDoc ?? activeDoc;

  return (
    <>
      <div className="no-print">
        {route === 'home' && (
          <HomeView
            branches={branches}
            groups={groups}
            residents={residents}
            journals={journals}
            onNavigate={(tab) => setRoute(tab)}
            onOpenGroupEditor={handleOpenGroupEditor}
            onSaveGroup={handleSaveGroup}
            onDeleteGroup={handleDeleteGroup}
            onSaveBranch={handleSaveBranch}
            onDeleteBranch={handleDeleteBranch}
            onQuickAddStudent={async (groupId, fullName, age) => {
              await handleQuickAddStudent(groupId, fullName, age);
            }}
            onTransferStudent={handleTransferStudent}
            onDeleteStudent={handleDeleteStudent}
            onOpenMediaLibrary={() =>
              setMediaModal({ open: true, category: 'all' })
            }
            templatesCount={templates.filter((t) => !t.isBuiltIn).length}
            mediaCount={mediaAssets.filter((m) => !m.isBuiltIn).length}
            onExportAllBackup={handleExportAllBackup}
            onExecuteImport={handleExecuteBackupImport}
            onRollbackSafetyBackup={handleRollbackSafetyBackup}
            onBatchExportGroupZip={handleBatchExportGroupZip}
            batchProgress={batchProgress}
            openCreateGroupSignal={createGroupSignal}
            onOpenBackup={() => setBackupModalOpen(true)}
            helpTrigger={
              <HelpMenuButton
                onOpenHelpCenter={handleOpenHelpCenter}
                onStartWelcome={handleOpenWelcomeFromHelp}
                onJumpToStep={handleJumpToTourStep}
              />
            }
          />
        )}

        {route === 'modules' && (
          <ModulesLibraryView
            modules={libraryModules}
            categories={categories}
            skillsCatalog={skillsCatalog}
            groupTemplates={groupTemplates}
            mediaAssets={mediaAssets}
            onNavigate={(tab) => setRoute(tab)}
            onCreateGroup={triggerCreateGroupFromSubTab}
            onOpenMediaLibrary={() =>
              setMediaModal({ open: true, category: 'all' })
            }
            onSaveModule={handleSaveLibraryModule}
            onDeleteModule={handleDeleteLibraryModule}
            onSaveCategory={handleSaveCategory}
            onDeleteCategory={handleDeleteCategory}
            onSaveSkill={handleSaveSkill}
            onDeleteSkill={handleDeleteSkill}
            onSaveGroupTemplate={handleSaveGroupTemplate}
            onDeleteGroupTemplate={handleDeleteGroupTemplate}
            onOpenMediaPicker={(category, onSelect) =>
              setMediaModal({
                open: true,
                category,
                onSelect: (url, asset) => {
                  onSelect(url, asset);
                  setMediaModal({ open: false, category: 'all' });
                },
              })
            }
            onOpenBackup={() => setBackupModalOpen(true)}
            helpTrigger={
              <HelpMenuButton
                onOpenHelpCenter={handleOpenHelpCenter}
                onStartWelcome={handleOpenWelcomeFromHelp}
                onJumpToStep={handleJumpToTourStep}
              />
            }
          />
        )}

        {route === 'templates' && (
          <TemplatesView
            templates={templates}
            journals={journals}
            onNavigate={(tab) => setRoute(tab)}
            onCreateGroup={triggerCreateGroupFromSubTab}
            onCreateFromTemplate={handleCreateGroupFromTemplate}
            onSaveTemplate={handleSaveTemplate}
            onDeleteTemplate={handleDeleteTemplate}
            onOpenMediaLibrary={() =>
              setMediaModal({ open: true, category: 'all' })
            }
            onOpenBackup={() => setBackupModalOpen(true)}
            helpTrigger={
              <HelpMenuButton
                onOpenHelpCenter={handleOpenHelpCenter}
                onStartWelcome={handleOpenWelcomeFromHelp}
                onJumpToStep={handleJumpToTourStep}
              />
            }
          />
        )}

        {route === 'groupEditor' && activeGroup && (
          <GroupEditorView
            group={activeGroup}
            branches={branches}
            residents={residents}
            journals={journals}
            libraryModules={libraryModules}
            categories={categories}
            skillsCatalog={skillsCatalog}
            groupTemplates={groupTemplates}
            mediaAssets={mediaAssets}
            saveState={saveState}
            batchProgress={batchProgress}
            activeJournalId={activeId}
            initialTab={editorEntryTarget.tab}
            initialJournalId={editorEntryTarget.journalId}
            initialStudentId={editorEntryTarget.studentId ?? null}
            bulkDesignUndo={bulkDesignUndo}
            onUndoBulkDesignApply={handleUndoBulkDesignApply}
            onSaveTemplate={handleSaveTemplate}
            onFlushSaves={flushPendingSaves}
            onNotifyToast={showToast}
            onSelectActiveJournal={(journalId) => {
              void flushPendingSaves();
              setActiveId(journalId);
            }}
            onChangeJournal={handleUpdateJournal}
            onApplyDesignToScope={handleApplyDesignToScope}
            onSaveGroupAndApplyCommon={handleSaveGroupAndApplyCommon}
            onQuickAddStudent={handleQuickAddStudent}
            onUpdateStudent={handleUpdateStudent}
            onDeleteStudent={handleDeleteStudent}
            onBackHome={() => {
              void flushPendingSaves();
              setRoute('home');
            }}
            onOpenPreview={(journalId) => {
              void flushPendingSaves();
              setActiveId(journalId);
              setEditorEntryTarget({ tab: 'individual', journalId });
              setRoute('preview');
            }}
            onPrint={() => window.print()}
            onExportSuccess={(journalId) =>
              handleUpdateJournalStatus(journalId, 'exported')
            }
            onBatchExportGroupZip={handleBatchExportGroupZip}
            getExportPageElements={getExportPageElements}
            onOpenMediaPicker={(category, onSelect) =>
              setMediaModal({
                open: true,
                category,
                onSelect: (url, asset) => {
                  onSelect(url, asset);
                  setMediaModal({ open: false, category: 'all' });
                },
              })
            }
            onOpenBackup={() => setBackupModalOpen(true)}
            tourDirective={editorTourDirective}
            helpTrigger={
              <HelpMenuButton
                compact
                onOpenHelpCenter={handleOpenHelpCenter}
                onStartWelcome={handleOpenWelcomeFromHelp}
                onJumpToStep={handleJumpToTourStep}
              />
            }
          />
        )}

        {route === 'preview' && activeDoc && (
          <PreviewView
            doc={activeDoc}
            mediaAssets={mediaAssets}
            pdfContext={(() => {
              const grp =
                groups.find((g) => g.id === activeDoc.groupId) ??
                activeGroup ??
                undefined;
              const res = residents.find(
                (r) =>
                  r.id === activeDoc.residentId || r.journalId === activeDoc.id
              );
              const br = branches.find(
                (b) => b.id === (grp?.branchId ?? res?.branchId)
              );
              return {
                group: grp,
                resident: res,
                branch: br,
                mediaAssets,
              };
            })()}
            onBackToEditor={() => {
              const targetGroupId = activeDoc.groupId || activeGroupId;
              if (targetGroupId) {
                setActiveGroupId(targetGroupId);
                setActiveId(activeDoc.id);
                setEditorEntryTarget({
                  tab: 'individual',
                  journalId: activeDoc.id,
                });
                setRoute('groupEditor');
              } else {
                setRoute('home');
              }
            }}
            onBackHome={() => setRoute('home')}
            onPrint={() => window.print()}
            onExportSuccess={() =>
              handleUpdateJournalStatus(activeDoc.id, 'exported')
            }
            onOpenBackup={() => setBackupModalOpen(true)}
            getExportPageElements={getExportPageElements}
            tourLayout={previewTourLayout}
            helpTrigger={
              <HelpMenuButton
                variant="dark"
                compact
                onOpenHelpCenter={handleOpenHelpCenter}
                onStartWelcome={handleOpenWelcomeFromHelp}
                onJumpToStep={handleJumpToTourStep}
              />
            }
          />
        )}
      </div>

      {/* GLOBAL BACKUP, RESTORE & PDF IMPORT MODAL */}
      {backupModalOpen && (
        <BackupRestoreModal
          counts={{
            branches: branches.length,
            groups: groups.length,
            residents: residents.length,
            journals: journals.length,
            templates: templates.filter((t) => !t.isBuiltIn).length,
            media: mediaAssets.filter((m) => !m.isBuiltIn).length,
          }}
          onCreateBackup={handleExportAllBackup}
          onExecuteImport={handleExecuteBackupImport}
          onRollbackSafetyBackup={handleRollbackSafetyBackup}
          onClose={() => setBackupModalOpen(false)}
        />
      )}

      {/* HELP CENTER MODAL */}
      {helpCenterOpen && (
        <HelpCenterModal
          initialLocation={helpCenterLocation}
          onStartFullOnboarding={handleOpenWelcomeFromHelp}
          onStartMiniTour={handleStartMiniTourFromHelp}
          onClose={() => setHelpCenterOpen(false)}
        />
      )}

      {/* ONBOARDING WELCOME SCREEN & INTERACTIVE TOUR */}
      {onboardingPhase === 'welcome' && (
        <WelcomeScreen
          onStartTour={handleStartTourFromWelcome}
          onSkip={handleCloseOrFinishOnboarding}
        />
      )}

      {onboardingPhase === 'tour' && (
        <OnboardingTourOverlay
          stepIndex={tourStepIndex}
          steps={activeTourSteps}
          isMiniTutorial={tourOrigin === 'help'}
          hasGroupData={groups.length > 0 && journals.length > 0}
          onNext={() => applyTourStepView(tourStepIndex + 1, activeTourSteps)}
          onPrev={() => applyTourStepView(tourStepIndex - 1, activeTourSteps)}
          onSkip={handleCloseOrFinishOnboarding}
          onFinish={handleCloseOrFinishOnboarding}
        />
      )}

      {/* MEDIA LIBRARY MODAL */}
      {mediaModal.open && (
        <MediaLibraryModal
          assets={mediaAssets}
          initialCategory={mediaModal.category}
          selectionTitle={
            mediaModal.onSelect
              ? 'Выберите изображение'
              : 'Медиатека KIBERone Student Journey'
          }
          onSelect={
            mediaModal.onSelect
              ? (asset) => mediaModal.onSelect?.(asset.url, asset)
              : undefined
          }
          onUpload={handleUploadMedia}
          onDelete={handleDeleteMedia}
          onClose={() => setMediaModal({ open: false, category: 'all' })}
        />
      )}

      {/* TOAST NOTIFICATION */}
      {toast && (
        <div className="no-print fixed bottom-5 right-5 z-50 bg-zinc-900 text-white text-xs font-medium px-4 py-2.5 rounded-xl shadow-lg">
          {toast}
        </div>
      )}

      {/* DEDICATED OFFSCREEN UNSCALED EXPORT & A4 PRINT STAGE */}
      {stageDoc && (
        <div
          aria-hidden="true"
          className="print-only-stage fixed -left-[9999px] top-0 pointer-events-none"
        >
          <div ref={exportPage1Ref} className="print-page-wrapper">
            <JournalPageOne doc={stageDoc} mediaAssets={mediaAssets} />
          </div>
          <div ref={exportPage2Ref} className="print-page-wrapper">
            <JournalPageTwo doc={stageDoc} />
          </div>
        </div>
      )}
    </>
  );
}
