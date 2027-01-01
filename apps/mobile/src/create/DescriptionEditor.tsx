import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AppState, Pressable, Text, TextInput, View } from 'react-native';
import { EnrichedText, EnrichedTextInput, type EnrichedTextInputInstance, type OnChangeStateEvent } from 'react-native-enriched-html';
import { ATTACHMENT_LIMITS } from '@vsp/shared';
import { colors, type } from '../theme';
import { Button, Card, registerKeyboardFocusTarget } from '../ui';
import { htmlToPlainLocal, normalizeLinkHref } from './draft';

export type DescriptionEditorHandle = {
  flush: () => Promise<{ html: string; plain: string }>;
  getPlainLength: () => number;
};

type Props = {
  defaultHtml: string;
  warning?: string | null;
  onSnapshot: (html: string, plain: string, dirty: boolean) => Promise<void>;
  onDirtyMarker: (plain: string) => Promise<void>;
  onFlushFailed: (plain: string) => Promise<void>;
};

export const DescriptionEditor = forwardRef<DescriptionEditorHandle, Props>(function DescriptionEditor(
  { defaultHtml, warning, onSnapshot, onDirtyMarker, onFlushFailed },
  ref
) {
  const editor = useRef<EnrichedTextInputInstance>(null);
  const [expanded, setExpanded] = useState(false);
  const [plain, setPlain] = useState(htmlToPlainLocal(defaultHtml));
  const [html, setHtml] = useState(defaultHtml);
  const [marks, setMarks] = useState<OnChangeStateEvent | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState('https://');
  const [selection, setSelection] = useState({ start: 0, end: 0, text: '' });
  const undo = useRef<string[]>([defaultHtml]);
  const redo = useRef<string[]>([]);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const lastHtml = useRef(defaultHtml);
  const plainRef = useRef(plain);
  plainRef.current = plain;

  async function currentHtml(): Promise<string> {
    if (!editor.current) return lastHtml.current;
    try {
      const timeout = new Promise<string>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000));
      const nextHtml = await Promise.race([editor.current.getHTML(), timeout]);
      if (nextHtml) lastHtml.current = nextHtml;
      return lastHtml.current;
    } catch {
      if (lastHtml.current || plainRef.current) return lastHtml.current;
      throw new Error('timeout');
    }
  }

  async function persist(nextDirty: boolean): Promise<{ html: string; plain: string }> {
    const nextHtml = await currentHtml();
    const nextPlain = htmlToPlainLocal(nextHtml) || plainRef.current;
    lastHtml.current = nextHtml || lastHtml.current;
    setHtml(lastHtml.current);
    setPlain(nextPlain);
    await onSnapshot(lastHtml.current, nextPlain, nextDirty);
    dirty.current = nextDirty;
    return { html: lastHtml.current, plain: nextPlain };
  }

  async function flush(): Promise<{ html: string; plain: string }> {
    if (debounce.current) clearTimeout(debounce.current);
    try {
      return await persist(false);
    } catch {
      await onFlushFailed(plainRef.current);
      throw new Error('The latest description changes could not be saved.');
    }
  }

  useImperativeHandle(ref, () => ({
    flush,
    getPlainLength: () => plainRef.current.length
  }));

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'inactive' || state === 'background') {
        flush().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, []);

  function schedulePersist() {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      persist(false).catch(() => onFlushFailed(plainRef.current));
    }, 500);
    setTimeout(() => {
      currentHtml().then(value => {
        if (undo.current[undo.current.length - 1] !== value) {
          undo.current = [...undo.current.slice(-49), value];
          redo.current = [];
        }
      }).catch(() => undefined);
    }, 500);
  }

  async function command(run: () => void) {
    try {
      const before = await currentHtml();
      undo.current = [...undo.current.slice(-49), before];
      redo.current = [];
    } catch {
      // Keep going; the command still applies.
    }
    run();
    persist(false).catch(() => onFlushFailed(plainRef.current));
  }

  function applyUndo() {
    const previous = undo.current.pop();
    if (previous == null) return;
    redo.current.push(lastHtml.current);
    editor.current?.setValue(previous);
    lastHtml.current = previous;
    setHtml(previous);
    persist(false).catch(() => onFlushFailed(plainRef.current));
  }

  function applyRedo() {
    const next = redo.current.pop();
    if (next == null) return;
    undo.current.push(lastHtml.current);
    editor.current?.setValue(next);
    lastHtml.current = next;
    setHtml(next);
    persist(false).catch(() => onFlushFailed(plainRef.current));
  }

  const overLimit = plain.length > ATTACHMENT_LIMITS.notesPlainMax;

  return (
    <Card>
      <Text style={type.label}>Description</Text>
      {warning ? <Text style={{ color: colors.danger }}>{warning}</Text> : null}
      {!expanded ? (
        <Pressable onPress={() => setExpanded(true)}>
          {html ? <EnrichedText>{html}</EnrichedText> : <Text style={type.meta}>Add a description</Text>}
        </Pressable>
      ) : null}
      <View
        pointerEvents={expanded ? 'auto' : 'none'}
        style={expanded ? { gap: 8 } : { height: 0, overflow: 'hidden', opacity: 0 }}
      >
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <ToolbarButton label="B" active={marks?.bold.isActive} onPress={() => command(() => editor.current?.toggleBold())} />
          <ToolbarButton label="I" active={marks?.italic.isActive} onPress={() => command(() => editor.current?.toggleItalic())} />
          <ToolbarButton label="H" active={marks?.h2.isActive} onPress={() => command(() => editor.current?.toggleH2())} />
          <ToolbarButton label="•" active={marks?.unorderedList.isActive} onPress={() => command(() => editor.current?.toggleUnorderedList())} />
          <ToolbarButton label="1." active={marks?.orderedList.isActive} onPress={() => command(() => editor.current?.toggleOrderedList())} />
          <ToolbarButton label="Link" active={marks?.link.isActive} onPress={() => setLinkOpen(true)} />
          <ToolbarButton label="Undo" onPress={applyUndo} />
          <ToolbarButton label="Redo" onPress={applyRedo} />
        </View>
        <EnrichedTextInput
          ref={editor}
          defaultValue={defaultHtml}
          placeholder="Add a description"
          style={{ minHeight: 140, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 8 }}
          onChangeText={event => {
            const nextPlain = event.nativeEvent.value;
            setPlain(nextPlain);
            if (!dirty.current) {
              dirty.current = true;
              onDirtyMarker(nextPlain).catch(() => undefined);
            }
            schedulePersist();
          }}
          onChangeHtml={event => {
            const nextHtml = event.nativeEvent.value;
            lastHtml.current = nextHtml;
            setHtml(nextHtml);
            schedulePersist();
          }}
          onChangeState={event => setMarks(event.nativeEvent)}
          onChangeSelection={event => setSelection(event.nativeEvent)}
          onFocus={() => {
            registerKeyboardFocusTarget(editor.current);
          }}
          onBlur={() => {
            registerKeyboardFocusTarget(null);
            flush().catch(() => undefined);
          }}
        />
        {linkOpen ? (
          <View style={{ gap: 8 }}>
            <TextInput value={linkValue} onChangeText={setLinkValue} autoCapitalize="none" placeholder="https://" style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 8 }} />
            <Button
              label="Apply link"
              onPress={() => {
                const href = normalizeLinkHref(linkValue);
                if (!href) return;
                command(() => editor.current?.setLink(selection.start, selection.end, selection.text || href, href));
                setLinkOpen(false);
              }}
            />
            <Button label="Remove link" tone="secondary" onPress={() => command(() => editor.current?.removeLink(selection.start, selection.end))} />
          </View>
        ) : null}
        <Button
          label="Done"
          tone="secondary"
          onPress={() => {
            flush().then(() => setExpanded(false)).catch(() => undefined);
          }}
        />
      </View>
      <Text style={{ color: overLimit ? colors.danger : colors.muted }}>{plain.length} / {ATTACHMENT_LIMITS.notesPlainMax}</Text>
    </Card>
  );
});

function ToolbarButton({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, backgroundColor: active ? colors.primaryMuted : colors.background }}>
      <Text style={{ color: active ? colors.primary : colors.text, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}
