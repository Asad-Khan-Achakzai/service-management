const DB_NAME = 'vsp-create-draft'
const DB_VERSION = 1
const DRAFT_STORE = 'drafts'
const BLOB_STORE = 'blobs'

export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

function draftKey(companyId, userId) {
  return `${companyId || 'none'}:${userId || 'none'}`
}

function blobKey(scope, localId) {
  return `${scope}:${localId}`
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'))

      return
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result

      if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE)
      if (!db.objectStoreNames.contains(BLOB_STORE)) db.createObjectStore(BLOB_STORE)
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('IndexedDB could not be opened'))
  })
}

function runStore(db, storeName, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const store = tx.objectStore(storeName)
    const request = fn(store)

    tx.oncomplete = () => resolve(request?.result)
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'))

    if (request) {
      request.onerror = () => reject(request.error || new Error('IndexedDB request failed'))
    }
  })
}

export async function readCreateDraft(companyId, userId) {
  const db = await openDb()
  const key = draftKey(companyId, userId)
  const draft = await runStore(db, DRAFT_STORE, 'readonly', store => store.get(key))

  if (!draft) {
    db.close()

    return null
  }

  const age = Date.now() - new Date(draft.updatedAt || 0).getTime()

  if (!Number.isFinite(age) || age > DRAFT_MAX_AGE_MS) {
    await clearCreateDraft(companyId, userId, db)

    return { expired: true }
  }

  const attachments = []

  for (const item of draft.attachments || []) {
    const blob = await runStore(db, BLOB_STORE, 'readonly', store => store.get(blobKey(key, item.localId)))

    attachments.push({ ...item, blob: blob || null })
  }

  db.close()

  return { ...draft, attachments }
}

export async function writeCreateDraft(companyId, userId, draft) {
  const db = await openDb()
  const key = draftKey(companyId, userId)

  const attachments = (draft.attachments || []).map(item => {
    const { blob, previewUrl, ...meta } = item

    return meta
  })

  await runStore(db, DRAFT_STORE, 'readwrite', store => store.put({ ...draft, attachments, updatedAt: new Date().toISOString() }, key))

  for (const item of draft.attachments || []) {
    if (item.blob) {
      await runStore(db, BLOB_STORE, 'readwrite', store => store.put(item.blob, blobKey(key, item.localId)))
    }
  }

  db.close()
}

export async function deleteDraftBlob(companyId, userId, localId) {
  const db = await openDb()

  await runStore(db, BLOB_STORE, 'readwrite', store => store.delete(blobKey(draftKey(companyId, userId), localId)))
  db.close()
}

export async function clearCreateDraft(companyId, userId, existingDb) {
  const db = existingDb || await openDb()
  const key = draftKey(companyId, userId)
  const draft = await runStore(db, DRAFT_STORE, 'readonly', store => store.get(key))

  for (const item of draft?.attachments || []) {
    await runStore(db, BLOB_STORE, 'readwrite', store => store.delete(blobKey(key, item.localId)))
  }

  await runStore(db, DRAFT_STORE, 'readwrite', store => store.delete(key))
  if (!existingDb) db.close()
}
