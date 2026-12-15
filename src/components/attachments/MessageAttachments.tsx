import { View } from 'react-native';

import type { Message } from '@/lib/db';

import { DocCard } from './DocCard';
import { ImageGrid } from './ImageGrid';

export function MessageAttachments({ m }: { m: Message }) {
  const atts = m.attachments ?? [];
  if (!atts.length) return null;
  const images = atts.filter((a) => a.kind === 'image');
  const docs = atts.filter((a) => a.kind === 'document');
  return (
    <View style={{ alignItems: 'flex-end', gap: 6 }}>
      {docs.map((a) => (
        <DocCard key={a.id} a={a} />
      ))}
      <ImageGrid images={images} />
    </View>
  );
}
