import { Check, Play, Square } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { IconButton } from '@/components/ui/IconButton';
import { Sheet, SheetItem } from '@/components/ui/Sheet';
import { listVoices, speakText, stopSpeaking, useTts } from '@/lib/tts';
import { useApp } from '@/store/app';
import { useTheme } from '@/theme/useTheme';

import { groupVoices, voiceName } from './voices';

/** Voice picker with per-row preview. Selecting applies immediately. */
export function VoiceSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { c, t } = useTheme();
  const { ttsUrl, voice, speed } = useApp((s) => s.settings);
  const set = useApp((s) => s.set);
  const [voices, setVoices] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const playing = useTts((s) => s.playingKey);

  useEffect(() => {
    if (!open) return;
    listVoices(ttsUrl)
      .then(setVoices)
      .catch(() => setError(`Can't reach ${ttsUrl}`));
    return stopSpeaking;
  }, [open, ttsUrl]);

  return (
    <Sheet
      open={open}
      onClose={() => {
        setError('');
        onClose();
      }}
      title="Voice"
      scroll
    >
      {!voices && !error && <ActivityIndicator color={c.textMuted} style={{ margin: 24 }} />}
      {!!error && <Text style={[t.small, { color: c.danger, paddingHorizontal: 20 }]}>{error}</Text>}
      {voices &&
        groupVoices(voices).map(([group, list]) => (
          <View key={group} style={{ marginBottom: 8 }}>
            <Text style={[t.caption, { color: c.textFaint, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4 }]}>{group}</Text>
            {list.map((v) => {
              const key = `preview:${v}`;
              return (
                <SheetItem
                  key={v}
                  label={voiceName(v)}
                  selected={v === voice}
                  onPress={() => set('voice', v)}
                  right={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                      {v === voice && <Check size={18} color={c.accent} />}
                      <IconButton
                        icon={playing === key ? Square : Play}
                        size={16}
                        diameter={36}
                        label={playing === key ? `Stop ${voiceName(v)} preview` : `Preview ${voiceName(v)}`}
                        onPress={() =>
                          playing === key
                            ? stopSpeaking()
                            : speakText(`Hi, I'm ${voiceName(v)}. How can I help?`, key, () => ({ engine: 'kokoro', baseUrl: ttsUrl, voice: v, speed }))
                        }
                      />
                    </View>
                  }
                />
              );
            })}
          </View>
        ))}
    </Sheet>
  );
}
