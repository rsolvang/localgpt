import { memo } from 'react';
import { Text, type TextProps } from 'react-native';

import { splitUrls } from '@/lib/citations';
import { useTheme } from '@/theme/useTheme';

import { openLink } from './Markdown';

/** Plain text with tappable bare URLs (user bubbles, thinking). */
export const LinkedText = memo(function LinkedText({ children, ...props }: TextProps & { children: string }) {
  const { c } = useTheme();
  const parts = splitUrls(children);
  if (parts.length === 1) return <Text {...props}>{children}</Text>;
  return (
    <Text {...props}>
      {parts.map((p, i) =>
        i % 2 ? (
          <Text key={i} onPress={() => openLink(p)} suppressHighlighting={false} style={{ color: c.accent, textDecorationLine: 'underline' }} accessibilityRole="link">
            {p}
          </Text>
        ) : (
          p
        ),
      )}
    </Text>
  );
});
