import { forwardRef, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardEvent,
  type TextInputProps,
  type ViewStyle
} from 'react-native';
import { useSegments } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCENE_PADDING } from './navigation/useTabBarLayout';
import Svg, { Rect } from 'react-native-svg';
import { auth, chart, colors, elevation, radius, space, touch, type } from './theme';
import { formatMoney, type MoneyConfig } from './money';

function useTabScenePadding() {
  const segments = useSegments();
  return segments[0] === '(manager)' || segments[0] === '(driver)' ? TAB_SCENE_PADDING : 0;
}

const FIELD_GAP = 12;

type KeyboardFocusTarget = {
  measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void;
};

let registeredKeyboardFocusTarget: KeyboardFocusTarget | null = null;

export function registerKeyboardFocusTarget(target: KeyboardFocusTarget | null) {
  registeredKeyboardFocusTarget = target;
}

function readKeyboardOpen() {
  if (Keyboard.isVisible()) return true;
  const metrics = Keyboard.metrics();
  return Boolean(metrics && metrics.height > 0);
}

function readKeyboardTop() {
  const metrics = Keyboard.metrics();
  return metrics?.screenY ?? null;
}

function focusedKeyboardTarget(): KeyboardFocusTarget | null {
  const textInput = TextInput.State.currentlyFocusedInput() as KeyboardFocusTarget | null;
  if (textInput?.measureInWindow) return textInput;
  return registeredKeyboardFocusTarget;
}

export function Screen({
  children,
  scroll = true,
  footer,
  hideFooterOnKeyboard = false
}: {
  children: ReactNode;
  scroll?: boolean;
  footer?: ReactNode;
  hideFooterOnKeyboard?: boolean;
}) {
  const tabPad = useTabScenePadding();
  const scrollRef = useRef<ScrollView>(null);
  const viewportRef = useRef<View>(null);
  const scrollOffset = useRef(0);
  const keyboardTop = useRef<number | null>(readKeyboardTop());
  const keyboardOpenRef = useRef(hideFooterOnKeyboard);
  const [keyboardOpen, setKeyboardOpen] = useState(hideFooterOnKeyboard);
  const footerVisible = Boolean(footer) && !(hideFooterOnKeyboard && keyboardOpen);
  const pageStyle = [styles.page, { paddingBottom: space.xl + tabPad }, footerVisible ? styles.pageWithFooter : null];

  const setKeyboardVisible = useCallback((open: boolean) => {
    keyboardOpenRef.current = open;
    setKeyboardOpen(open);
  }, []);

  const revealFocusedInput = useCallback(() => {
    if (!hideFooterOnKeyboard || !keyboardOpenRef.current) return;
    const scroll = scrollRef.current;
    const viewport = viewportRef.current;
    const target = focusedKeyboardTarget();
    if (!scroll || !viewport || !target?.measureInWindow) return;
    const keyboardScreenY = keyboardTop.current ?? readKeyboardTop();
    viewport.measureInWindow((_sx, scrollTop, _sw, scrollHeight) => {
      target.measureInWindow((_fx, fieldTop, _fw, fieldHeight) => {
        const visibleTop = scrollTop + FIELD_GAP;
        const keyboardLimit = keyboardScreenY ?? scrollTop + scrollHeight;
        const visibleBottom = Math.min(scrollTop + scrollHeight, keyboardLimit) - FIELD_GAP;
        const fieldBottom = fieldTop + fieldHeight;
        let delta = 0;
        if (fieldBottom > visibleBottom) delta = fieldBottom - visibleBottom;
        else if (fieldTop < visibleTop) delta = fieldTop - visibleTop;
        if (Math.abs(delta) < 1) return;
        scroll.scrollTo({ y: Math.max(0, scrollOffset.current + delta), animated: true });
      });
    });
  }, [hideFooterOnKeyboard]);

  useEffect(() => {
    if (!hideFooterOnKeyboard) return;
    const syncOpenKeyboard = () => {
      if (!readKeyboardOpen() && !focusedKeyboardTarget()) return false;
      keyboardTop.current = readKeyboardTop() ?? keyboardTop.current;
      setKeyboardVisible(true);
      requestAnimationFrame(() => revealFocusedInput());
      return true;
    };
    const onShow = (event: KeyboardEvent) => {
      keyboardTop.current = event.endCoordinates.screenY;
      setKeyboardVisible(true);
      requestAnimationFrame(() => revealFocusedInput());
    };
    const onHide = () => {
      keyboardTop.current = null;
      setKeyboardVisible(false);
    };
    syncOpenKeyboard();
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', onShow);
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', onHide);
    const frame = requestAnimationFrame(() => {
      syncOpenKeyboard();
    });
    const confirm = setTimeout(() => {
      if (!syncOpenKeyboard()) setKeyboardVisible(false);
    }, 400);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(confirm);
      show.remove();
      hide.remove();
    };
  }, [hideFooterOnKeyboard, revealFocusedInput, setKeyboardVisible]);

  const scrollView = (
    <ScrollView
      ref={scrollRef}
      style={hideFooterOnKeyboard ? { flex: 1 } : undefined}
      contentContainerStyle={pageStyle}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      scrollEventThrottle={hideFooterOnKeyboard ? 16 : undefined}
      onScroll={hideFooterOnKeyboard ? event => {
        scrollOffset.current = event.nativeEvent.contentOffset.y;
      } : undefined}
      onLayout={hideFooterOnKeyboard ? () => {
        if (keyboardOpenRef.current) revealFocusedInput();
      } : undefined}
      onTouchEnd={hideFooterOnKeyboard ? () => {
        if (!keyboardOpenRef.current) return;
        requestAnimationFrame(() => revealFocusedInput());
      } : undefined}
    >
      {children}
    </ScrollView>
  );
  const body = scroll ? (
    hideFooterOnKeyboard ? (
      <View ref={viewportRef} collapsable={false} style={{ flex: 1 }}>
        {scrollView}
      </View>
    ) : scrollView
  ) : (
    <View style={[styles.page, { flex: 1, paddingBottom: space.xl + tabPad }]}>{children}</View>
  );
  return (
    <SafeAreaView style={styles.shell} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}>
        {body}
        {footerVisible ? footer : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function Header({ title, subtitle, onBack }: { title: string; subtitle?: string; onBack?: () => void }) {
  return (
    <View style={styles.header}>
      {onBack ? (
        <Pressable onPress={onBack} style={styles.back} accessibilityRole="button">
          <Text style={styles.backLabel}>Back</Text>
        </Pressable>
      ) : null}
      <Text style={type.title}>{title}</Text>
      {subtitle ? <Text style={type.meta}>{subtitle}</Text> : null}
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, elevation.card, style]}>{children}</View>;
}

export function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <Card style={{ width: '48%', minHeight: 96 }}>
      <Text style={type.meta}>{label}</Text>
      <Text style={type.stat}>{value}</Text>
      {hint ? <Text style={type.meta}>{hint}</Text> : null}
    </Card>
  );
}

export function Pill({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'primary' | 'success' | 'warning' | 'danger' }) {
  return <StatusBadge label={label} tone={tone} />;
}

export function Banner({ text, tone = 'warning' }: { text: string; tone?: 'warning' | 'danger' | 'primary' }) {
  const background = tone === 'danger' ? colors.danger : tone === 'primary' ? colors.primary : colors.warning;
  const color = tone === 'warning' ? colors.text : colors.white;
  return (
    <View style={[styles.banner, { backgroundColor: background }]}>
      <Text style={[styles.bannerText, { color }]}>{text}</Text>
    </View>
  );
}

export function FreshnessBadge({ stale, fetchedAt }: { stale?: boolean; fetchedAt?: string | null }) {
  if (!fetchedAt) return null;
  return <Pill label={stale ? `Stale · last updated ${new Date(fetchedAt).toLocaleTimeString()}` : `Updated ${new Date(fetchedAt).toLocaleTimeString()}`} tone={stale ? 'warning' : 'muted'} />;
}

export function SyncBadge({ state }: { state?: string | null }) {
  if (!state) return null;
  const label =
    state === 'saved' ? 'Saved locally' :
    state === 'waiting' ? 'Waiting to sync' :
    state === 'submitted' ? 'Submitted' :
    state === 'confirmed' ? 'Confirmed by server' :
    state === 'rejected' ? 'Rejected' : state;
  const tone = state === 'confirmed' ? 'success' : state === 'rejected' ? 'danger' : 'warning';
  return <Pill label={label} tone={tone} />;
}

export function Skeleton({ height = 16, width = '100%' }: { height?: number; width?: number | `${number}%` }) {
  return <View style={{ height, width, borderRadius: radius.sm, backgroundColor: colors.border }} />;
}

export function SkeletonList({ rows = 3 }: { rows?: number }) {
  return (
    <Card>
      {Array.from({ length: rows }).map((_, index) => <Skeleton key={index} height={18} />)}
    </Card>
  );
}

export function MapCard({ children }: { children: ReactNode }) {
  return <Card style={{ padding: 0, overflow: 'hidden', minHeight: 220 }}>{children}</Card>;
}

export function Chart({ values, height = 96 }: { values: number[]; height?: number }) {
  const max = Math.max(1, ...values);
  const width = 240;
  const gap = 8;
  const bar = values.length ? (width - gap * (values.length + 1)) / values.length : width;
  return (
    <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
      {values.map((value, index) => {
        const h = Math.max(4, (value / max) * (height - 12));
        return <Rect key={index} x={gap + index * (bar + gap)} y={height - h} width={bar} height={h} rx={4} fill={chart.series[index % chart.series.length]} />;
      })}
    </Svg>
  );
}

export function SectionHeader({ title }: { title: string }) {
  return <Text style={[type.section, { marginTop: space.xs }]}>{title}</Text>;
}

export function Button({
  label,
  onPress,
  disabled,
  loading,
  appearance = 'default',
  tone = 'primary'
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  appearance?: 'default' | 'auth';
  tone?: 'primary' | 'secondary' | 'danger';
}) {
  const busy = Boolean(disabled || loading);
  const authBusy = appearance === 'auth' && loading;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: busy, busy: Boolean(loading) }}
      style={[
        styles.button,
        appearance === 'auth' ? styles.buttonAuth : null,
        loading ? styles.buttonLoading : null,
        tone === 'secondary' ? styles.buttonSecondary : null,
        tone === 'danger' ? styles.buttonDanger : null,
        busy && !authBusy ? styles.buttonDisabled : null
      ]}
    >
      {loading ? <ActivityIndicator color={tone === 'secondary' ? colors.primary : colors.white} /> : null}
      <Text style={[styles.buttonLabel, tone === 'secondary' ? styles.buttonSecondaryLabel : null]}>{label}</Text>
    </Pressable>
  );
}

export const TextField = forwardRef<TextInput, TextInputProps & {
  label?: string;
  error?: string;
  appearance?: 'default' | 'auth';
  leading?: ReactNode;
  trailing?: ReactNode;
  invalid?: boolean;
}>(function TextField({
  label,
  error,
  appearance = 'default',
  leading,
  trailing,
  invalid,
  editable,
  onFocus,
  onBlur,
  ...props
}, ref) {
  const [focused, setFocused] = useState(false);
  if (appearance !== 'auth') {
    return (
      <View style={{ gap: 6 }}>
        {label ? <Text style={type.label}>{label}</Text> : null}
        <TextInput
          ref={ref}
          placeholderTextColor={colors.muted}
          editable={editable}
          onFocus={onFocus}
          onBlur={onBlur}
          {...props}
          style={[styles.input, props.style]}
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    );
  }

  const showError = Boolean(error || invalid);
  return (
    <View style={{ gap: 8 }}>
      {label ? <Text style={type.label}>{label}</Text> : null}
      <View
        style={[
          styles.authInputWrap,
          focused ? styles.authInputFocused : null,
          showError ? styles.authInputInvalid : null,
          editable === false ? styles.authInputDisabled : null
        ]}
      >
        {leading ? <View style={styles.authAdornment}>{leading}</View> : null}
        <TextInput
          ref={ref}
          placeholderTextColor={colors.muted}
          editable={editable}
          {...props}
          onFocus={event => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={event => {
            setFocused(false);
            onBlur?.(event);
          }}
          style={[styles.authInput, props.style]}
        />
        {trailing}
      </View>
      {error ? <Text style={styles.authError}>{error}</Text> : null}
    </View>
  );
});

export function SearchField(props: TextInputProps) {
  return <TextField {...props} placeholder={props.placeholder ?? 'Search'} autoCapitalize="none" />;
}

export function Choice({ label, selected, onPress, disabled }: { label: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.choice, selected ? styles.choiceSelected : null]}>
      <Text style={type.body}>{label}</Text>
    </Pressable>
  );
}

export function ListRow({
  title,
  subtitle,
  meta,
  onPress
}: {
  title: string;
  subtitle?: string;
  meta?: string;
  onPress?: () => void;
}) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={styles.card}>
      <Text style={type.section}>{title}</Text>
      {subtitle ? <Text style={type.body}>{subtitle}</Text> : null}
      {meta ? <Text style={type.meta}>{meta}</Text> : null}
    </Pressable>
  );
}

export function MenuRow({
  title,
  subtitle,
  icon,
  onPress,
  tone = 'default',
  chevron = true
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  onPress?: () => void;
  tone?: 'default' | 'danger';
  chevron?: boolean;
}) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole="button" style={styles.menuRow}>
      {icon ? <View style={styles.menuIcon}>{icon}</View> : null}
      <View style={styles.menuCopy}>
        <Text style={[type.body, { fontWeight: '600', color: tone === 'danger' ? colors.danger : colors.text }]}>{title}</Text>
        {subtitle ? <Text style={type.meta}>{subtitle}</Text> : null}
      </View>
      {chevron ? <ChevronRight size={18} color={colors.muted} /> : null}
    </Pressable>
  );
}

export function StatusBadge({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'primary' | 'success' | 'warning' | 'danger' }) {
  const background =
    tone === 'success' ? 'rgba(40,199,111,0.14)' :
    tone === 'warning' ? 'rgba(255,159,67,0.16)' :
    tone === 'danger' ? 'rgba(234,84,85,0.14)' :
    tone === 'primary' ? colors.primaryMuted : colors.background;
  const color =
    tone === 'success' ? colors.success :
    tone === 'warning' ? colors.warning :
    tone === 'danger' ? colors.danger :
    tone === 'primary' ? colors.primary : colors.muted;
  return (
    <View style={[styles.badge, { backgroundColor: background }]}>
      <Text style={{ color, fontSize: 13, fontWeight: '600' }}>{label}</Text>
    </View>
  );
}

export function MoneyText({ minor, money, label }: { minor: number | null | undefined; money: MoneyConfig; label?: string }) {
  return (
    <View style={styles.moneyRow}>
      {label ? <Text style={type.meta}>{label}</Text> : null}
      <Text style={type.body}>{formatMoney(minor, money)}</Text>
    </View>
  );
}

export function EmptyState({ title, body }: { title: string; body?: string }) {
  return (
    <Card>
      <Text style={type.section}>{title}</Text>
      {body ? <Text style={type.meta}>{body}</Text> : null}
    </Card>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Card>
      <Text style={styles.error}>{message}</Text>
      {onRetry ? <Button label="Retry" onPress={onRetry} /> : null}
    </Card>
  );
}

export function LoadingState({ label = 'Loading' }: { label?: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.primary} />
      <Text style={type.meta}>{label}</Text>
    </View>
  );
}

export function OfflineBanner({ visible, stale }: { visible: boolean; stale?: boolean }) {
  if (!visible) return null;
  return (
    <Banner
      text={stale
        ? 'Showing the last loaded data. Attendance, offers, and money posting stay online. Driver steps can be saved locally.'
        : 'You are offline. Attendance, offers, and money posting stay online. Driver steps can be saved locally.'}
    />
  );
}

export function StickyAction({ children }: { children: ReactNode }) {
  return <SafeAreaView edges={['bottom']} style={styles.sticky}>{children}</SafeAreaView>;
}

export function Chip({ label, selected, onPress }: { label: string; selected?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected ? styles.chipSelected : null]}>
      <Text style={[styles.chipLabel, selected ? styles.chipLabelSelected : null]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.background },
  page: { padding: space.md, gap: space.sm, paddingBottom: space.xl },
  pageWithFooter: { paddingBottom: 120 },
  header: { gap: 4, marginBottom: space.xs },
  back: { minHeight: touch, justifyContent: 'center', alignSelf: 'flex-start' },
  backLabel: { color: colors.primary, fontSize: 16, fontWeight: '600' },
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: space.md, gap: space.xs, borderWidth: 1, borderColor: colors.border },
  button: { minHeight: touch, borderRadius: radius.sm, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.md },
  buttonAuth: { minHeight: auth.inputHeight, borderRadius: radius.md },
  buttonLoading: { flexDirection: 'row', gap: 8 },
  buttonSecondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  buttonDanger: { backgroundColor: colors.danger },
  buttonDisabled: { opacity: 0.5 },
  buttonLabel: { color: colors.white, fontSize: 16, fontWeight: '600' },
  buttonSecondaryLabel: { color: colors.text },
  input: { minHeight: touch, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: space.sm, backgroundColor: colors.card, fontSize: 16, color: colors.text },
  authInputWrap: { minHeight: auth.inputHeight, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingLeft: 14, paddingRight: 6, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center' },
  authInputFocused: { borderColor: colors.primary, borderWidth: 1.5 },
  authInputInvalid: { borderColor: colors.danger },
  authInputDisabled: { backgroundColor: colors.background },
  authInput: { flex: 1, minHeight: auth.inputHeight - 2, paddingVertical: 0, paddingHorizontal: 0, fontSize: 16, color: colors.text },
  authAdornment: { marginRight: 10, alignItems: 'center', justifyContent: 'center' },
  authError: { fontSize: 14, fontWeight: '500', color: colors.danger },
  choice: { minHeight: touch, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, justifyContent: 'center', paddingHorizontal: space.sm, backgroundColor: colors.card },
  choiceSelected: { borderColor: colors.primary, backgroundColor: colors.primaryMuted },
  badge: { alignSelf: 'flex-start', borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  moneyRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  error: { fontSize: 16, color: colors.danger },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.sm, backgroundColor: colors.background, padding: space.lg },
  banner: { backgroundColor: colors.warning, padding: space.sm },
  bannerText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  sticky: { padding: space.md, backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border, gap: space.sm },
  chip: { minHeight: 40, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, paddingHorizontal: space.sm, justifyContent: 'center', backgroundColor: colors.card },
  chipSelected: { borderColor: colors.primary, backgroundColor: colors.primaryMuted },
  chipLabel: { color: colors.muted, fontSize: 14, fontWeight: '600' },
  chipLabelSelected: { color: colors.primary },
  menuRow: { minHeight: touch, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 10 },
  menuIcon: { width: 28, alignItems: 'center', justifyContent: 'center' },
  menuCopy: { flex: 1, gap: 2 }
});
