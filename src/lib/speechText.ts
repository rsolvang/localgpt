import { hostOf } from './citations';

/** Markdown → plain text suitable for TTS. */
export function toSpeakable(md: string) {
  return md
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/```[\s\S]*?(```|$)/g, '\n(code omitted).\n')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[(\d{1,2})\](\(cite:\d+\))?/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s)]+/g, (u) => hostOf(u))
    .replace(/^\s{0,3}#{1,6}\s*(.+)$/gm, '$1.')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^[-:|\s]{3,}$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|\*|_|~~)([\s\S]+?)\1/g, '$2')
    .replace(/\*+|_{2,}|~~/g, '') // stray/unbalanced emphasis markers (e.g. mid-stream)
    .replace(/([^\s.!?:;,])[ \t]*\n/g, '$1.\n') // line ends (list items, bold labels) become pauses
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/([.!?])\.+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
