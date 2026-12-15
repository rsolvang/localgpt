import { useNetworkState } from 'expo-network';
import { ArrowUp, Check, RotateCw, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';

import { Pulsing } from '@/components/chat/Bits';
import { IconButton } from '@/components/ui/IconButton';
import type { SttState } from '@/components/useStt';
import { useTheme } from '@/theme/useTheme';

import { Waveform } from './Waveform';

export function DictationBar({
  state,
  level,
  partial,
  showPartial,
  slow,
  onCancel,
  onDone,
  onSend,
}: {
  state: SttState;
  level: SharedValue<number>;
  partial: string;
  showPartial: boolean;
  slow: boolean;
  onCancel: () => void;
  onDone: () => void;
  onSend: () => void;
}) {
  const { c, t } = useTheme();
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (state !== 'listening') return;
    const h = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(h);
  }, [state]);
  const transcribing = state === 'transcribing';
  const failed = state === 'failed';
  // the label flips when the connection returns, offering the retry
  const offline = useNetworkState().isConnected === false;
  return (
    <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(120)} style={{ gap: 6, paddingHorizontal: 4, paddingVertical: 4 }}>
      {showPartial && !!partial && (
        <Text style={[t.body, { color: c.textMuted, paddingHorizontal: 10 }]} numberOfLines={2} ellipsizeMode="head">
          {partial}
        </Text>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
        <IconButton icon={X} label={failed ? 'Discard recording' : 'Cancel dictation'} haptic="tick" onPress={onCancel} bg={c.surface2} diameter={38} size={19} disabled={transcribing} />
        {failed ? (
          <Text style={[t.small, { flex: 1, textAlign: 'center', color: c.textMuted }]} numberOfLines={2}>
            {offline ? 'No connection · recording saved' : 'Recording saved · tap retry to transcribe'}
          </Text>
        ) : transcribing ? (
          <View style={{ flex: 1, alignItems: 'center' }}>
            <Pulsing style={[t.small, { color: c.textMuted }]}>{slow ? 'Loading speech model…' : 'Transcribing…'}</Pulsing>
          </View>
        ) : (
          <>
            <Waveform level={level} active={state === 'listening'} />
            {!showPartial && (
              <Text
                style={[t.caption, { color: c.textMuted, fontVariant: ['tabular-nums'], minWidth: 30 }]}
              >{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</Text>
            )}
          </>
        )}
        <IconButton
          icon={failed ? RotateCw : Check}
          label={failed ? 'Retry transcription' : 'Finish dictation'}
          haptic="light"
          onPress={onDone}
          bg={c.text}
          color={c.bg}
          diameter={38}
          size={20}
          strokeWidth={2.6}
          disabled={transcribing}
        />
        <IconButton
          icon={ArrowUp}
          label="Transcribe and send"
          haptic="light"
          onPress={onSend}
          bg={c.accent}
          color={c.bg}
          diameter={38}
          size={20}
          strokeWidth={2.6}
          disabled={transcribing}
        />
      </View>
    </Animated.View>
  );
}
