import * as FileSystem from 'expo-file-system/legacy';
import { accessToken, apiBase, ApiError, refreshSession } from './api';

export type UploadHandle = {
  cancel: () => Promise<void>;
};

const uploadHandles = new Map<string, UploadHandle>();
const cancelledUploads = new Set<string>();

export function isIntakeUploadCancelled(clientUploadId: string): boolean {
  return cancelledUploads.has(clientUploadId);
}

export async function cancelIntakeUpload(clientUploadId: string): Promise<void> {
  cancelledUploads.add(clientUploadId);
  const handle = uploadHandles.get(clientUploadId);
  if (handle) await handle.cancel().catch(() => undefined);
}

export function clearIntakeUploadCancel(clientUploadId: string): void {
  cancelledUploads.delete(clientUploadId);
  uploadHandles.delete(clientUploadId);
}

export async function uploadIntakeFile(input: {
  uri: string;
  clientUploadId: string;
  kind: string;
  originalName: string;
  durationMs?: number | null;
  category?: string;
  onProgress?: (percent: number) => void;
  handle?: { current: UploadHandle | null };
}): Promise<{ id: string; mime: string; size: number }> {
  const send = async (token: string | null) => {
    const task = FileSystem.createUploadTask(
      `${apiBase()}/files/upload`,
      input.uri,
      {
        httpMethod: 'POST',
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: 'file',
        mimeType: undefined,
        parameters: {
          clientUploadId: input.clientUploadId,
          category: input.category ?? 'service_intake',
          kind: input.kind,
          ...(input.durationMs != null ? { durationMs: String(input.durationMs) } : {})
        },
        headers: token ? { Authorization: `Bearer ${token}` } : undefined
      },
      progress => {
        if (!progress.totalBytesExpectedToSend) return;
        input.onProgress?.(Math.round((progress.totalBytesSent / progress.totalBytesExpectedToSend) * 100));
      }
    );
    const handle = { cancel: () => task.cancelAsync() };
    uploadHandles.set(input.clientUploadId, handle);
    if (input.handle) input.handle.current = handle;
    if (cancelledUploads.has(input.clientUploadId)) {
      await task.cancelAsync().catch(() => undefined);
      throw new ApiError(0, 'CANCELLED', 'The upload was cancelled.', false);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      task.uploadAsync(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          task.cancelAsync().catch(() => undefined);
          reject(new ApiError(0, 'TIMEOUT', 'The upload timed out.', true));
        }, 60_000);
      })
    ]).finally(() => {
      if (timer) clearTimeout(timer);
      uploadHandles.delete(input.clientUploadId);
    });
    if (cancelledUploads.has(input.clientUploadId)) {
      throw new ApiError(0, 'CANCELLED', 'The upload was cancelled.', false);
    }
    if (!result) throw new ApiError(0, 'NETWORK', 'The upload did not finish.', true);
    const json = JSON.parse(result.body || '{}') as { data?: { id: string; mime: string; size: number }; error?: { code?: string; message?: string } };
    if (result.status === 401) throw new ApiError(401, 'UNAUTHENTICATED', 'Session is no longer valid');
    if (result.status >= 400) throw new ApiError(result.status, json.error?.code ?? 'ERROR', json.error?.message ?? 'Upload failed');
    if (!json.data?.id) throw new ApiError(result.status, 'ERROR', 'Upload did not return an attachment');
    return json.data;
  };

  try {
    return await send(await accessToken());
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      const next = await refreshSession();
      if (next) return send(next);
    }
    throw error;
  }
}

export async function discardIntakeFile(id: string): Promise<void> {
  const { api } = await import('./api');
  try {
    await api(`/files/${id}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return;
    throw error;
  }
}
