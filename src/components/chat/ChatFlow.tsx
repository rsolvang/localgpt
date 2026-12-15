import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { KeyboardAvoidingView, useKeyboardState } from 'react-native-keyboard-controller';
import { useSharedValue } from 'react-native-reanimated';

import { Composer, type ComposerHandle, type ComposerTool } from '@/components/composer/Composer';
import type { Draft } from '@/lib/attachments';
import type { Message } from '@/lib/db';
import type { Live } from '@/store/chat';
import type { SharedValue } from 'react-native-reanimated';
import { useTheme } from '@/theme/useTheme';

import { MessageAttachments } from '@/components/attachments/MessageAttachments';

import { EditBubble } from './EditBubble';
import { EmptyState } from './EmptyState';
import { ActionRow, MessageSheet, SelectTextSheet } from './MessageActions';
import { MessageList, type MessageListHandle } from './MessageList';
import { ChatSessionContext, type ChatSession } from './ChatSessionContext';

type Props = {
  messages: Message[];
  live?: Live;
  highlightId?: string;
  header: (scrollY: SharedValue<number>) => React.ReactNode;
  onSend: (text: string, drafts: Draft[], tool: ComposerTool) => Promise<void>;
  onStop: () => void;
  onCall?: () => void;
  onEdit: (message: Message, text: string) => void;
  onRegenerate: (message: Message) => void;
  onDelete: (message: Message) => void;
  onUnsavedWorkChange?: (unsaved: boolean) => void;
  onSheetOpenChange?: (open: boolean) => void;
  session?: ChatSession;
};

/** The identical chat surface for public and private storage adapters. */
export function ChatFlow({ messages, live, highlightId, header, onSend, onStop, onCall, onEdit, onRegenerate, onDelete, onSheetOpenChange, onUnsavedWorkChange, session }: Props) {
  const { c } = useTheme();
  const list = useRef<MessageListHandle>(null);
  const composer = useRef<ComposerHandle>(null);
  const scrollY = useSharedValue(0);
  const keyboardOpen = useKeyboardState((s) => s.isVisible);
  const [sheetMsg, setSheetMsg] = useState<Message | null>(null);
  const [selectMsg, setSelectMsg] = useState<Message | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  useEffect(() => { onSheetOpenChange?.(!!sheetMsg || !!selectMsg); }, [sheetMsg, selectMsg, onSheetOpenChange]);
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;

  const [fromEmpty, setFromEmpty] = useState(false);
  const send = async (text: string, drafts: Draft[], tool: ComposerTool) => {
    setFromEmpty(!messages.length);
    list.current?.anchorLatest();
    await onSend(text, drafts, tool);
  };

  return (
    <ChatSessionContext.Provider value={session ?? null}><View style={{ flex: 1, backgroundColor: c.bg }}>
      {header(scrollY)}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        {messages.length ? (
          <MessageList
            ref={list}
            anchorOnMount={fromEmpty}
            messages={messages}
            live={live}
            highlightId={highlightId}
            onScrolled={(y) => scrollY.set(y)}
            onLongPress={setSheetMsg}
            onRetry={onRegenerate}
            renderAssistantFooter={(m, isLast) => <ActionRow msg={m} isLast={isLast} onRegenerate={() => onRegenerate(m)} />}
            renderUserExtras={(m) => <MessageAttachments m={m} />}
            renderUserOverride={(m) =>
              m.id === editingId ? (
                <EditBubble
                  msg={m}
                  onCancel={() => setEditingId(null)}
                  onSave={(text) => {
                    setEditingId(null);
                    list.current?.anchorLatest(messages.findIndex((x) => x.id === m.id));
                    onEdit(m, text);
                  }}
                />
              ) : undefined
            }
          />
        ) : (
          <EmptyState
            onSuggestion={(s) => {
              if (s.action === 'search') return send(s.prompt, [], null);
              composer.current?.setText(s.prompt);
              if (s.action === 'image') composer.current?.setTool('image');
              if (s.action === 'attach') composer.current?.attach('files');
              else composer.current?.focus();
            }}
          />
        )}
        <MessageSheet
          msg={sheetMsg}
          isLastAssistant={!!sheetMsg && sheetMsg.id === lastAssistantId}
          onClose={() => setSheetMsg(null)}
          onEdit={(m) => {
            setEditingId(m.id);
            setTimeout(() => list.current?.reveal(m.id), 350); // after the keyboard has opened
          }}
          onSelect={setSelectMsg}
          onRegenerate={onRegenerate}
          onDelete={onDelete}
        />
        <SelectTextSheet msg={selectMsg} onClose={() => setSelectMsg(null)} />
        <Composer
          ref={composer}
          streaming={!!live}
          keyboardOpen={keyboardOpen}
          onSend={send}
          onStop={onStop}
          onCall={onCall}
          onUnsavedWorkChange={onUnsavedWorkChange}
        />
      </KeyboardAvoidingView>
    </View></ChatSessionContext.Provider>
  );
}
