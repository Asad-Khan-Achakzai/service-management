import { Image, Text, View } from 'react-native';
import { type } from './theme';
import { Button } from './ui';

export function LocalDraftList({
  items,
  onRemove
}: {
  items: Array<{ localId: string; localUri?: string; originalName: string; kind?: string }>;
  onRemove: (localId: string) => void;
}) {
  if (!items.length) return null;
  return (
    <View style={{ gap: 8 }}>
      {items.map(item => {
        const image = item.kind === 'image' || /\.(jpe?g|png|webp)$/i.test(item.originalName);
        return (
          <View key={item.localId} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {image && item.localUri ? <Image source={{ uri: item.localUri }} style={{ width: 64, height: 64, borderRadius: 8 }} /> : null}
            <Text style={[type.meta, { flex: 1 }]}>{item.originalName}</Text>
            <Button label="Remove" tone="secondary" onPress={() => onRemove(item.localId)} />
          </View>
        );
      })}
    </View>
  );
}
