import { useEffect, useState } from 'react';
import { Image, Linking, Platform, Text, View } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import { EnrichedText } from 'react-native-enriched-html';
import { useAudioPlayer } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { accessToken, apiBase, refreshSession } from '../api';
import { enablePlaybackMode } from '../audioMode';
import { type } from '../theme';
import { Button, Card } from '../ui';

export type IntakeAttachmentView = {
  id: string;
  mime?: string;
  size?: number;
  kind?: string | null;
  originalName?: string | null;
};

export function NotesView({ notes, notesFormat }: { notes?: string | null; notesFormat?: string | null }) {
  if (!notes) return null;
  if (notesFormat === 'html') {
    return (
      <Card>
        <Text style={type.section}>Description</Text>
        <EnrichedText>{notes}</EnrichedText>
      </Card>
    );
  }
  return (
    <Card>
      <Text style={type.section}>Description</Text>
      <Text style={type.body}>{notes}</Text>
    </Card>
  );
}

function RemoteVideoPlayer({ uri, headers }: { uri: string; headers: Record<string, string> }) {
  const player = useVideoPlayer({ uri, headers }, instance => {
    instance.loop = false;
  });
  return <VideoView player={player} style={{ height: 180, borderRadius: 8 }} nativeControls />;
}

function RemoteVideo({ id }: { id: string }) {
  const [source, setSource] = useState<{ uri: string; headers: Record<string, string> } | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let token = await accessToken();
      const probe = await fetch(`${apiBase()}/files/${id}`, {
        method: 'GET',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          Range: 'bytes=0-1'
        }
      });
      if (probe.status === 401) {
        token = await refreshSession();
      }
      if (!cancelled && token) {
        setSource({ uri: `${apiBase()}/files/${id}`, headers: { Authorization: `Bearer ${token}` } });
      }
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [id]);
  if (!source) return <Text style={type.meta}>Loading video…</Text>;
  return <RemoteVideoPlayer uri={source.uri} headers={source.headers} />;
}

async function downloadAuthorizedFile(item: IntakeAttachmentView): Promise<string> {
  let token = await accessToken();
  const dest = `${FileSystem.cacheDirectory ?? ''}${item.originalName || item.id}`;
  let downloaded = await FileSystem.downloadAsync(`${apiBase()}/files/${item.id}`, dest, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined
  });
  if (downloaded.status === 401) {
    token = await refreshSession();
    downloaded = await FileSystem.downloadAsync(`${apiBase()}/files/${item.id}`, dest, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined
    });
  }
  if (downloaded.status >= 400) {
    throw new Error('The attachment could not be opened.');
  }
  return downloaded.uri;
}

function RemoteAudio({ item }: { item: IntakeAttachmentView }) {
  const player = useAudioPlayer(null);
  const [uri, setUri] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    downloadAuthorizedFile(item).then(localUri => {
      if (!cancelled) setUri(localUri);
    }).catch(() => {
      if (!cancelled) setError('The voice note could not be loaded.');
    });
    return () => {
      cancelled = true;
      try {
        player.pause();
      } catch {
        // The shared player may already be released during unmount.
      }
    };
  }, [item.id, item.originalName, player]);

  if (error) return <Text style={type.meta}>{error}</Text>;
  if (!uri) return <Text style={type.meta}>Loading voice note…</Text>;
  return (
    <Button
      label={playing ? 'Pause playback' : 'Play'}
      tone="secondary"
      onPress={() => {
        if (playing) {
          player.pause();
          setPlaying(false);
          return;
        }
        enablePlaybackMode().then(() => {
          player.replace(uri);
          player.play();
          setPlaying(true);
        }).catch(() => {
          setError('The voice note could not be played.');
        });
      }}
    />
  );
}

function RemoteImage({ item }: { item: IntakeAttachmentView }) {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    downloadAuthorizedFile(item).then(localUri => {
      if (!cancelled) setUri(localUri);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [item.id, item.originalName]);
  if (!uri) return <Text style={type.meta}>Loading photo…</Text>;
  return <Image source={{ uri }} style={{ height: 160, borderRadius: 8 }} />;
}

async function openAuthorizedFile(item: IntakeAttachmentView): Promise<void> {
  const localUri = await downloadAuthorizedFile(item);
  if (Platform.OS === 'android') {
    const contentUri = await FileSystem.getContentUriAsync(localUri);
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      flags: 1,
      type: item.mime || 'application/octet-stream'
    });
    return;
  }
  await Linking.openURL(localUri);
}

function formatSize(size?: number): string {
  if (!size) return '';
  return size < 1024 ? `${size} B` : `${Math.round(size / 1024)} KB`;
}

export function IntakeAttachmentList({ attachments, title = 'Intake attachments' }: { attachments?: IntakeAttachmentView[] | null; title?: string }) {
  if (!attachments?.length) return null;
  return (
    <Card>
      <Text style={type.section}>{title}</Text>
      {attachments.map(item => {
        const kind = item.kind || '';
        const mime = item.mime || '';
        return (
          <View key={item.id} style={{ gap: 4, paddingVertical: 6 }}>
            <Text style={type.body}>{item.originalName || item.kind || 'Attachment'}</Text>
            <Text style={type.meta}>Retrievable · {kind || mime} · {formatSize(item.size)}</Text>
            {kind === 'video' || mime.startsWith('video/') ? <RemoteVideo id={item.id} /> : null}
            {kind === 'audio' || mime.startsWith('audio/') ? <RemoteAudio item={item} /> : null}
            {kind === 'image' || mime.startsWith('image/') ? <RemoteImage item={item} /> : null}
            {kind === 'document' || mime === 'application/pdf' || mime.includes('officedocument') ? (
              <Button label="Open" tone="secondary" onPress={() => { openAuthorizedFile(item).catch(() => undefined); }} />
            ) : null}
          </View>
        );
      })}
    </Card>
  );
}
