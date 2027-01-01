import { useEffect, useRef, useState } from 'react';
import { AppState, Image, Linking, Text, View } from 'react-native';
import { RecordingPresets, requestRecordingPermissionsAsync, useAudioPlayer, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { ATTACHMENT_LIMITS, type AttachmentKind } from '@vsp/shared';
import { newKey } from '../api';
import { enablePlaybackMode, enableRecordingMode } from '../audioMode';
import { deleteMediaFile, fileSize, mediaBytesUsed, mediaRoot, persistMediaFile, resolveMediaUri } from '../offline/files';
import { deleteMediaRow, listMedia } from '../offline/outbox';
import { getPending } from '../pending';
import { cancelIntakeUpload, discardIntakeFile } from '../upload';
import { colors, type } from '../theme';
import { Button, Card } from '../ui';
import type { DraftAttachment } from './draft';
import { addIntakeDocument, addIntakePhoto, addIntakeVideo, canAddKind, traySummary } from './intakeMedia';
import { validateVoiceFile } from './voice';

type Props = {
  attachments: DraftAttachment[];
  onChange: (next: DraftAttachment[]) => void;
  onError: (message: string) => void;
};

type BusyAction = 'photo' | 'library-photo' | 'video' | 'library-video' | 'document' | 'voice' | 'stop' | 'remove' | null;

function LocalVideoPreview({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, instance => {
    instance.loop = false;
  });
  return <VideoView player={player} style={{ height: 180, borderRadius: 8 }} nativeControls />;
}

export function AttachmentTray({ attachments, onChange, onError }: Props) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder, 250);
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [progressById, setProgressById] = useState<Record<string, { progress: number; state: string; error?: string | null }>>({});
  const player = useAudioPlayer(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const liveVoiceUri = useRef<string | null>(null);
  const busyRef = useRef(false);
  const recordingIdRef = useRef<string | null>(null);
  const pausedRef = useRef(false);
  const replacingIdRef = useRef<string | null>(null);
  const stoppingRef = useRef(false);
  const sawRecordingRef = useRef(false);
  const recordingModeRef = useRef(false);
  const mountedRef = useRef(true);
  recordingIdRef.current = recordingId;
  pausedRef.current = paused;
  replacingIdRef.current = replacingId;

  function beginBusy(action: Exclude<BusyAction, null>): boolean {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusyAction(action);
    return true;
  }

  function endBusy() {
    busyRef.current = false;
    if (mountedRef.current) setBusyAction(null);
  }

  async function restorePlaybackMode(): Promise<void> {
    recordingModeRef.current = false;
    await enablePlaybackMode().catch(() => undefined);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stoppingRef.current = true;
      const activeId = recordingIdRef.current;
      if (activeId) {
        recorder.stop().catch(() => undefined);
      }
      try {
        player.pause();
      } catch {
        // The shared player may already be released during unmount.
      }
      restorePlaybackMode().catch(() => undefined);
    };
  }, [player, recorder]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if ((state === 'inactive' || state === 'background') && recordingId) {
        recorder.pause();
        pausedRef.current = true;
        setPaused(true);
        onChange(attachmentsRef.current.map(item => item.localId === recordingId ? { ...item, recordingState: 'paused', localUri: recorder.uri || item.localUri } : item));
      }
    });
    return () => sub.remove();
  }, [recordingId, recorder, onChange]);

  useEffect(() => {
    if (!recordingId || !recorder.uri) return;
    const source = recorder.uri;
    if (liveVoiceUri.current === source) return;
    persistMediaFile(source, `intake-voice-live-${recordingId}`, 'm4a').then(localUri => {
      liveVoiceUri.current = source;
      const current = attachmentsRef.current.find(item => item.localId === recordingId);
      if (current && current.localUri !== localUri) {
        onChange(attachmentsRef.current.map(item => item.localId === recordingId ? { ...item, localUri } : item));
      }
    }).catch(() => undefined);
  }, [recorder.uri, recordingId, onChange]);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const rows = await listMedia().catch(() => []);
      if (cancelled) return;
      const next: Record<string, { progress: number; state: string; error?: string | null }> = {};
      for (const row of rows) {
        if (row.category !== 'service_intake' || !row.clientUploadId) continue;
        next[row.clientUploadId] = { progress: row.progress ?? 0, state: row.state, error: row.lastError };
      }
      setProgressById(next);
    };
    tick().catch(() => undefined);
    const handle = setInterval(() => {
      tick().catch(() => undefined);
    }, 400);
    return () => {
      cancelled = true;
      clearInterval(handle);
    };
  }, [attachments]);

  useEffect(() => {
    if (recordingId && recorderState.durationMillis >= ATTACHMENT_LIMITS.voice.maxDurationSec * 1000) {
      stopVoice().catch(() => undefined);
    }
  }, [recorderState.durationMillis, recordingId]);

  useEffect(() => {
    if (!recordingId) {
      sawRecordingRef.current = false;
      return;
    }
    if (recorderState.isRecording) sawRecordingRef.current = true;
    if (pausedRef.current || stoppingRef.current) return;
    if (recorderState.mediaServicesDidReset || (sawRecordingRef.current && !recorderState.isRecording)) {
      stopVoice().catch(() => undefined);
    }
  }, [recorderState.isRecording, recorderState.mediaServicesDidReset, recordingId]);

  async function add(action: Exclude<BusyAction, null>, kind: AttachmentKind, factory: (current: DraftAttachment[]) => Promise<DraftAttachment>) {
    if (!beginBusy(action)) return;
    try {
      const blocked = canAddKind(attachmentsRef.current, kind);
      if (blocked) {
        onError(blocked);
        return;
      }
      const item = await factory(attachmentsRef.current);
      onChange([...attachmentsRef.current, item]);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not add the attachment');
    } finally {
      endBusy();
    }
  }

  async function startVoice(replaceLocalId?: string) {
    if (!beginBusy('voice')) return;
    let recordingModeEnabled = false;
    try {
      const current = attachmentsRef.current;
      const voiceCount = current.filter(item => item.kind === 'audio' && item.localId !== replaceLocalId).length;
      if (voiceCount >= ATTACHMENT_LIMITS.voice.maxCount) {
        onError('You can attach at most 2 voice notes.');
        return;
      }
      if (current.length >= ATTACHMENT_LIMITS.combinedCount && !replaceLocalId) {
        onError('A service can have at most 12 attachments.');
        return;
      }
      if ((await mediaBytesUsed()) >= ATTACHMENT_LIMITS.deviceMediaBytes) {
        onError('Local media storage is full. Sync pending work or remove files before adding more.');
        return;
      }
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        onError('Microphone permission is required to record a voice note.');
        return;
      }
      await enableRecordingMode();
      recordingModeEnabled = true;
      recordingModeRef.current = true;
      await recorder.prepareToRecordAsync();
      recorder.record({ forDuration: ATTACHMENT_LIMITS.voice.maxDurationSec });
      const localId = newKey();
      setRecordingId(localId);
      setPaused(false);
      setReplacingId(replaceLocalId ?? null);
      onChange([
        ...attachmentsRef.current,
        {
          localId,
          kind: 'audio',
          localUri: recorder.uri ?? '',
          originalName: 'voice-note.m4a',
          mime: 'audio/mp4',
          byteSize: 0,
          recordingState: 'recording',
          clientUploadId: newKey()
        }
      ]);
    } catch (err) {
      if (recordingModeEnabled) await restorePlaybackMode();
      onError(err instanceof Error ? err.message : 'Could not start the voice note.');
    } finally {
      endBusy();
    }
  }

  async function stopVoice() {
    const activeId = recordingIdRef.current;
    if (!activeId || stoppingRef.current) return;
    stoppingRef.current = true;
    try {
      await recorder.stop();
      await restorePlaybackMode();
      const source = recorder.uri;
      if (!source) {
        onError('This recording is incomplete or damaged. Record it again.');
        onChange(attachmentsRef.current.map(item => item.localId === activeId ? { ...item, recordingState: 'invalid', error: 'This recording is incomplete or damaged. Record it again.' } : item));
        setRecordingId(null);
        setPaused(false);
        return;
      }
      const localUri = await persistMediaFile(source, `intake-voice-${Date.now()}`, 'm4a');
      const liveCopy = `${mediaRoot()}intake-voice-live-${activeId}.m4a`;
      if (liveCopy !== localUri) await deleteMediaFile(liveCopy).catch(() => undefined);
      liveVoiceUri.current = null;
      if ((await mediaBytesUsed()) > ATTACHMENT_LIMITS.deviceMediaBytes) {
        await deleteMediaFile(localUri).catch(() => undefined);
        onError('Local media storage is full. Sync pending work or remove files before adding more.');
        onChange(attachmentsRef.current.map(item => item.localId === activeId ? { ...item, recordingState: 'invalid', error: 'Local media storage is full. Sync pending work or remove files before adding more.' } : item));
        setRecordingId(null);
        setPaused(false);
        return;
      }
      const checked = await validateVoiceFile(localUri);
      const persistedSize = checked.size || (await fileSize(localUri));
      const previous = replacingIdRef.current ? attachmentsRef.current.find(item => item.localId === replacingIdRef.current) : null;
      let next = attachmentsRef.current.map(item => item.localId === activeId
        ? {
            ...item,
            localUri,
            byteSize: persistedSize,
            durationMs: checked.durationMs ?? null,
            recordingState: checked.ok ? 'finalized' as const : 'invalid' as const,
            error: checked.ok ? null : checked.reason
          }
        : item);
      if (checked.ok && previous) {
        if (previous.localUri) await deleteMediaFile(previous.localUri).catch(() => undefined);
        if (previous.attachmentId) await discardIntakeFile(previous.attachmentId).catch(() => undefined);
        next = next.filter(item => item.localId !== previous.localId);
      }
      onChange(next);
      setRecordingId(null);
      setPaused(false);
      setReplacingId(null);
      if (!checked.ok) onError(checked.reason || 'This recording is incomplete or damaged. Record it again.');
    } catch (err) {
      await restorePlaybackMode();
      onError(err instanceof Error ? err.message : 'This recording is incomplete or damaged. Record it again.');
      setRecordingId(null);
      setPaused(false);
    } finally {
      stoppingRef.current = false;
    }
  }

  async function remove(item: DraftAttachment) {
    if (!beginBusy('remove')) return;
    try {
      const pending = await getPending('intake').catch(() => null);
      const frozenIds = pending && pending.body && typeof pending.body === 'object'
        ? (pending.body as { intakeAttachmentIds?: unknown }).intakeAttachmentIds
        : null;
      if (Array.isArray(frozenIds) && frozenIds.length) {
        onError('Finish or discard the pending create before changing attachments.');
        return;
      }
      if (playingId === item.localId) {
        try {
          player.pause();
        } catch {
          // The player may already be released.
        }
        setPlayingId(null);
      }
      if (recordingIdRef.current === item.localId) {
        stoppingRef.current = true;
        await recorder.stop().catch(() => undefined);
        await restorePlaybackMode();
        setRecordingId(null);
        setPaused(false);
        liveVoiceUri.current = null;
        stoppingRef.current = false;
      }
      await cancelIntakeUpload(item.clientUploadId);
      const queued = (await listMedia().catch(() => [])).find(row => row.clientUploadId === item.clientUploadId);
      const attachmentId = queued?.attachmentId || item.attachmentId;
      if (attachmentId) await discardIntakeFile(attachmentId).catch(() => undefined);
      if (queued) await deleteMediaRow(queued.id).catch(() => undefined);
      if (item.localUri) await deleteMediaFile(item.localUri).catch(() => undefined);
      await deleteMediaFile(`${mediaRoot()}intake-voice-live-${item.localId}.m4a`).catch(() => undefined);
      if (item.thumbnailUri) await deleteMediaFile(item.thumbnailUri).catch(() => undefined);
      onChange(attachmentsRef.current.filter(row => row.localId !== item.localId));
    } catch (err) {
      if (recordingModeRef.current) await restorePlaybackMode();
      onError(err instanceof Error ? err.message : 'Could not remove the attachment');
    } finally {
      endBusy();
    }
  }

  async function playVoice(item: DraftAttachment) {
    if (playingId === item.localId) {
      player.pause();
      setPlayingId(null);
      return;
    }
    try {
      await enablePlaybackMode();
      player.replace(resolveMediaUri(item.localUri));
      player.play();
      setPlayingId(item.localId);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'The voice note could not be played.');
    }
  }

  const locked = Boolean(busyAction);

  return (
    <Card>
      <Text style={type.label}>Attachments</Text>
      <Text style={type.meta}>{traySummary(attachments)}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button label="Photo" tone="secondary" loading={busyAction === 'photo'} disabled={locked} onPress={() => add('photo', 'image', current => addIntakePhoto(current, 'camera'))} />
        <Button label="Library photo" tone="secondary" loading={busyAction === 'library-photo'} disabled={locked} onPress={() => add('library-photo', 'image', current => addIntakePhoto(current, 'library'))} />
        <Button label="Video" tone="secondary" loading={busyAction === 'video'} disabled={locked} onPress={() => add('video', 'video', current => addIntakeVideo(current, 'camera'))} />
        <Button label="Library video" tone="secondary" loading={busyAction === 'library-video'} disabled={locked} onPress={() => add('library-video', 'video', current => addIntakeVideo(current, 'library'))} />
        <Button label="Document" tone="secondary" loading={busyAction === 'document'} disabled={locked} onPress={() => add('document', 'document', current => addIntakeDocument(current))} />
        {!recordingId ? <Button label="Voice note" tone="secondary" loading={busyAction === 'voice'} disabled={locked} onPress={() => startVoice()} /> : null}
      </View>
      {recordingId ? (
        <View style={{ gap: 8 }}>
          <Text style={type.body}>{paused ? 'Paused' : 'Recording…'} · {Math.round(recorderState.durationMillis / 1000)}s</Text>
          <Button label={paused ? 'Resume' : 'Pause'} tone="secondary" onPress={() => {
            if (paused) {
              recorder.record();
              pausedRef.current = false;
              setPaused(false);
              onChange(attachmentsRef.current.map(item => item.localId === recordingId ? { ...item, recordingState: 'recording' } : item));
            } else {
              recorder.pause();
              pausedRef.current = true;
              setPaused(true);
              onChange(attachmentsRef.current.map(item => item.localId === recordingId ? { ...item, recordingState: 'paused' } : item));
            }
          }} />
          <Button label="Stop" onPress={stopVoice} />
        </View>
      ) : null}
      {attachments.map(item => (
        <View key={item.localId} style={{ gap: 6, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
          <Text style={type.body}>{item.originalName} · {item.kind}</Text>
          <Text style={type.meta}>{item.error ? 'Upload failed' : item.attachmentId ? 'Upload completed' : 'Selected locally'}</Text>
          {progressById[item.clientUploadId]?.state === 'submitted' ? (
            <Text style={type.meta}>Uploading {progressById[item.clientUploadId]?.progress ?? 0}%</Text>
          ) : null}
          {progressById[item.clientUploadId]?.error ? (
            <Text style={{ color: colors.danger }}>{progressById[item.clientUploadId]?.error}</Text>
          ) : null}
          {item.kind === 'image' ? <Image source={{ uri: item.localUri }} style={{ height: 96, borderRadius: 8 }} /> : null}
          {item.kind === 'document' && item.localUri ? <Button label="Open document" tone="secondary" onPress={() => { Linking.openURL(item.localUri).catch(() => onError('The document could not be opened.')); }} /> : null}
          {item.kind === 'video' && item.localUri ? <LocalVideoPreview uri={item.localUri} /> : null}
          {item.thumbnailUri && item.kind !== 'video' ? <Image source={{ uri: item.thumbnailUri }} style={{ height: 96, borderRadius: 8 }} /> : null}
          {item.durationMs ? <Text style={type.meta}>{Math.round(item.durationMs / 1000)}s</Text> : null}
          {item.error ? <Text style={{ color: colors.danger }}>{item.error}</Text> : null}
          {item.kind === 'audio' && item.recordingState === 'finalized' ? (
            <Button
              label={playingId === item.localId ? 'Pause playback' : 'Play'}
              tone="secondary"
              onPress={() => { playVoice(item).catch(() => undefined); }}
            />
          ) : null}
          {item.kind === 'audio' && item.recordingState !== 'recording' && item.recordingState !== 'paused' && !recordingId ? (
            <Button label="Re-record" tone="secondary" disabled={locked} onPress={() => startVoice(item.localId)} />
          ) : null}
          <Button label="Remove" tone="secondary" disabled={locked} onPress={() => remove(item)} />
        </View>
      ))}
    </Card>
  );
}
