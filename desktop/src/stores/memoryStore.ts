import { create } from 'zustand'
import { ApiError } from '../api/client'
import { memoryApi, type MemoryFileSnapshot } from '../api/memory'
import { t } from '../i18n'
import type { MemoryFile, MemoryProject } from '../types/memory'

function canSelectMemoryProject(project: MemoryProject): boolean {
  return project.exists || project.fileCount > 0
}

function hasDraft(state: MemoryStore): boolean {
  return !!state.selectedFile && state.draftContent !== state.selectedFile.content
}

function fileError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return t('workspace.previewState.missing')
    if (error.status === 409) return t('workspace.review.stale')
  }
  return error instanceof Error ? error.message : String(error)
}

let projectsRequest = 0
let filesRequest = 0
let fileRequest = 0
let saveRequest = 0

function invalidateProjectContext() {
  filesRequest += 1
  fileRequest += 1
  saveRequest += 1
}

type MemoryStore = {
  projects: MemoryProject[]
  files: MemoryFile[]
  selectedProjectId: string | null
  selectedFile: MemoryFileSnapshot | null
  draftContent: string
  isLoadingProjects: boolean
  isLoadingFiles: boolean
  isLoadingFile: boolean
  isSaving: boolean
  error: string | null
  lastSavedAt: string | null

  fetchProjects: (cwd?: string) => Promise<void>
  selectProject: (projectId: string) => void
  fetchFiles: (projectId: string) => Promise<void>
  openFile: (projectId: string, path: string) => Promise<boolean>
  updateDraft: (content: string) => void
  saveFile: () => Promise<boolean>
  createFile: (projectId: string, path: string, content: string) => Promise<void>
}

export const useMemoryStore = create<MemoryStore>((set, get) => ({
  projects: [],
  files: [],
  selectedProjectId: null,
  selectedFile: null,
  draftContent: '',
  isLoadingProjects: false,
  isLoadingFiles: false,
  isLoadingFile: false,
  isSaving: false,
  error: null,
  lastSavedAt: null,

  fetchProjects: async (cwd) => {
    const request = ++projectsRequest
    set({ isLoadingProjects: true, error: null })
    try {
      const { projects } = await memoryApi.listProjects(cwd)
      if (request !== projectsRequest) return
      const selectableProjects = projects.filter(canSelectMemoryProject)
      const current = selectableProjects.find((project) => project.isCurrent)
      const state = get()
      const previousSelectedProjectId = state.selectedProjectId
      const previous = state.projects.find(project => project.id === previousSelectedProjectId)
      const stillExists = selectableProjects.some(project => project.id === previousSelectedProjectId)
      if (!stillExists && previousSelectedProjectId && (hasDraft(state) || state.isSaving)) {
        const missing = previous && !projects.some(project => project.id === previous.id)
        set({
          projects: missing ? [{ ...previous, exists: false, fileCount: 0 }, ...projects] : projects,
          isLoadingProjects: false,
        })
        return
      }
      const selectedProjectId =
        previousSelectedProjectId && stillExists
          ? previousSelectedProjectId
          : current?.id ?? selectableProjects[0]?.id ?? null
      if (selectedProjectId !== previousSelectedProjectId) {
        invalidateProjectContext()
      }
      set({
        projects,
        selectedProjectId,
        isLoadingProjects: false,
        ...(selectedProjectId === previousSelectedProjectId
          ? {}
          : {
              files: [],
              selectedFile: null,
              draftContent: '',
              lastSavedAt: null,
              isLoadingFiles: false,
              isLoadingFile: false,
              isSaving: false,
            }),
      })
    } catch (err) {
      if (request !== projectsRequest) return
      set({ error: (err as Error).message, isLoadingProjects: false })
    }
  },

  selectProject: (projectId) => {
    if (get().selectedProjectId === projectId) return
    projectsRequest += 1
    invalidateProjectContext()
    set({
      selectedProjectId: projectId,
      isLoadingProjects: false,
      files: [],
      selectedFile: null,
      draftContent: '',
      isLoadingFiles: false,
      isLoadingFile: false,
      isSaving: false,
      error: null,
      lastSavedAt: null,
    })
  },

  fetchFiles: async (projectId) => {
    if (get().selectedProjectId !== projectId) return
    const request = ++filesRequest
    const selection = get().selectedFile
    set({ isLoadingFiles: true, error: null })
    try {
      const { files } = await memoryApi.listFiles(projectId)
      if (request !== filesRequest || get().selectedProjectId !== projectId) return
      set((state) => {
        const removed = selection && selection === state.selectedFile &&
          !state.isLoadingFile && !state.isSaving && !hasDraft(state) &&
          !files.some(file => file.path === selection.path)
        return {
          files,
          ...(removed && { selectedFile: null, draftContent: '', lastSavedAt: null }),
          isLoadingFiles: false,
        }
      })
    } catch (err) {
      if (request !== filesRequest || get().selectedProjectId !== projectId) return
      set({ error: (err as Error).message, isLoadingFiles: false })
    }
  },

  openFile: async (projectId, path) => {
    if (get().selectedProjectId !== projectId) return false
    const request = ++fileRequest
    set({ isLoadingFile: true, error: null })
    try {
      const { file } = await memoryApi.readFile(projectId, path)
      if (
        request !== fileRequest ||
        get().selectedProjectId !== projectId
      ) {
        return false
      }
      set({
        selectedFile: file,
        draftContent: file.content,
        isLoadingFile: false,
        lastSavedAt: null,
      })
      return true
    } catch (err) {
      if (
        request !== fileRequest ||
        get().selectedProjectId !== projectId
      ) {
        return false
      }
      const state = get()
      const missing = err instanceof ApiError && err.status === 404 &&
        state.selectedFile?.path === path && !hasDraft(state)
      set({
        error: fileError(err),
        isLoadingFile: false,
        ...(missing && { selectedFile: null, draftContent: '', lastSavedAt: null }),
      })
      return false
    }
  },

  updateDraft: (content) => {
    // A read may only replace the draft that was confirmed when it started.
    fileRequest += 1
    set({ draftContent: content, isLoadingFile: false })
  },

  saveFile: async () => {
    const { selectedProjectId, selectedFile, draftContent, isSaving } = get()
    if (!selectedProjectId || !selectedFile || isSaving) return false
    const request = ++saveRequest
    fileRequest += 1
    set({ isSaving: true, isLoadingFile: false, error: null })
    try {
      const { file } = await memoryApi.saveFile({
        projectId: selectedProjectId,
        path: selectedFile.path,
        content: draftContent,
        expectedUpdatedAt: selectedFile.updatedAt,
        expectedBytes: selectedFile.bytes,
        ...(selectedFile.revision && { expectedRevision: selectedFile.revision }),
      })
      if (request !== saveRequest || get().selectedFile !== selectedFile) {
        if (request === saveRequest) set({ isSaving: false })
        return false
      }
      set({
        selectedFile: {
          ...file,
          content: draftContent,
        },
        isSaving: false,
        lastSavedAt: file.updatedAt,
      })
      await get().fetchFiles(selectedProjectId)
      return true
    } catch (err) {
      if (request !== saveRequest) return false
      set({
        isSaving: false,
        ...(get().selectedFile === selectedFile && { error: fileError(err) }),
      })
      return false
    }
  },

  createFile: async (projectId, path, content) => {
    if (get().isSaving) return
    const request = ++saveRequest
    const selection = fileRequest
    set({ isSaving: true, error: null })
    try {
      await memoryApi.saveFile({ projectId, path, content, createOnly: true })
      if (request !== saveRequest) return
      set({ isSaving: false })
      await get().fetchFiles(projectId)
      if (request !== saveRequest || selection !== fileRequest || hasDraft(get())) return
      await get().openFile(projectId, path)
    } catch (err) {
      if (request !== saveRequest) return
      set({ error: fileError(err), isSaving: false })
    }
  },
}))
