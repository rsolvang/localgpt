import { Check } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text } from 'react-native';

import { Sheet, SheetItem } from '@/components/ui/Sheet';
import { useTheme } from '@/theme/useTheme';

/** Async list picker (models etc.). */
export function PickerSheet({
  open,
  onClose,
  title,
  load,
  value,
  onPick,
  format = (s) => s,
  extra,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  load: () => Promise<string[]>;
  value: string | null;
  onPick: (v: string) => void;
  format?: (s: string) => string;
  extra?: { label: string; value: string | null };
}) {
  const { c, t } = useTheme();
  const [items, setItems] = useState<string[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    load()
      .then(setItems)
      .catch((e) => setError(e?.message ?? 'Failed to load'));
  }, [open, load]);

  return (
    <Sheet
      open={open}
      onClose={() => {
        setItems(null);
        setError('');
        onClose();
      }}
      title={title}
      scroll
    >
      {!items && !error && <ActivityIndicator color={c.textMuted} style={{ margin: 24 }} />}
      {!!error && <Text style={[t.small, { color: c.danger, paddingHorizontal: 20 }]}>{error}</Text>}
      {extra && (
        <SheetItem
          label={extra.label}
          selected={value === extra.value}
          onPress={() => {
            onPick(extra.value as string);
            onClose();
          }}
          right={value === extra.value ? <Check size={18} color={c.accent} /> : null}
        />
      )}
      {items?.map((m) => (
        <SheetItem
          key={m}
          label={format(m)}
          selected={m === value}
          onPress={() => {
            onPick(m);
            onClose();
          }}
          right={m === value ? <Check size={18} color={c.accent} /> : null}
        />
      ))}
      {items && !items.length && <Text style={[t.small, { color: c.textMuted, paddingHorizontal: 20 }]}>Nothing found on this server.</Text>}
    </Sheet>
  );
}
