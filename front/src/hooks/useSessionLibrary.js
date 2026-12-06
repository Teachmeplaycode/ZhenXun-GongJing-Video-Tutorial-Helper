import { useCallback, useRef, useState } from 'react'
import {
  createSessionFolder,
  deleteSession,
  deleteSessionFolder,
  listSessionsWithFolders,
  moveSessionToFolder,
  renameSessionFolder,
} from '../api/client'

export default function useSessionLibrary() {
  const [sessions, setSessions] = useState([])
  const [sessionFolders, setSessionFolders] = useState([])
  const [sessionsError, setSessionsError] = useState('')
  const revisionRef = useRef(0)

  const refreshSessions = useCallback(async ({ signal, rethrow = false } = {}) => {
    const revision = ++revisionRef.current
    try {
      const { sessions: list, folders } = await listSessionsWithFolders(signal ? { signal } : undefined)
      if (signal?.aborted) return null
      if (revision === revisionRef.current) {
        setSessions(list)
        setSessionFolders(folders)
        setSessionsError('')
      }
      return list
    } catch (err) {
      if (signal?.aborted) return null
      if (rethrow) throw err
      if (revision === revisionRef.current) setSessionsError(err.message)
      return null
    }
  }, [])

  const dropSessionLocal = useCallback((id) => {
    setSessions((list) => list.filter((session) => session.id !== id))
  }, [])

  const removeSession = useCallback(async (id, onDeleted) => {
    try {
      await deleteSession(id)
      onDeleted?.(id)
      await refreshSessions()
    } catch (err) {
      setSessionsError(err.message)
    }
  }, [refreshSessions])

  const handleCreateFolder = useCallback(async (name) => {
    const folder = await createSessionFolder(name)
    setSessionFolders((prev) => [...prev, folder])
    return folder
  }, [])

  const handleRenameFolder = useCallback(async (id, name) => {
    const folder = await renameSessionFolder(id, name)
    setSessionFolders((prev) => prev.map((item) => (item.id === id ? folder : item)))
    return folder
  }, [])

  const handleDeleteFolder = useCallback(async (id) => {
    await deleteSessionFolder(id)
    setSessionFolders((prev) => prev.filter((item) => item.id !== id))
    setSessions((prev) => prev.map((item) => (item.folder_id === id ? { ...item, folder_id: null } : item)))
  }, [])

  const handleMoveSession = useCallback(async (sessionId, folderId) => {
    const target = folderId ?? null
    setSessions((prev) => prev.map((item) => (item.id === sessionId ? { ...item, folder_id: target } : item)))
    try {
      await moveSessionToFolder(sessionId, target)
    } catch (err) {
      await refreshSessions()
      setSessionsError(err.message)
      throw err
    }
  }, [refreshSessions])

  return {
    sessions,
    sessionFolders,
    sessionsError,
    setSessionsError,
    refreshSessions,
    dropSessionLocal,
    removeSession,
    handleCreateFolder,
    handleRenameFolder,
    handleDeleteFolder,
    handleMoveSession,
  }
}
