import { Text, type TextStyle } from 'react-native';

/** Renders text where \u0001…\u0002 marks highlighted spans (from FTS snippets). */
export function Highlight({ text, style, hl, numberOfLines }: { text: string; style: TextStyle | TextStyle[]; hl: TextStyle; numberOfLines?: number }) {
  const parts = text.split(/(\u0001[^\u0002]*\u0002)/);
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {parts.map((p, i) =>
        p.startsWith('\u0001') ? (
          <Text key={i} style={hl}>
            {p.slice(1, -1)}
          </Text>
        ) : (
          p
        ),
      )}
    </Text>
  );
}
