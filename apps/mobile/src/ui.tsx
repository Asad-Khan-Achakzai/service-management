import { type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, radius, space, touch, type } from './theme';
import { formatMoney, type MoneyConfig } from './money';

export function Screen({ children, scroll = true, footer }: { children: ReactNode; scroll?: boolean; footer?: ReactNode }) {
  const body = scroll ? (
    <ScrollView contentContainerStyle={[styles.page, footer ? styles.pageWithFooter : null]} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.page, { flex: 1 }]}>{children}</View>
  );
  return (
    <SafeAreaView style={styles.shell} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}>
        {body}
        {footer}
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
  return <View style={[styles.card, style]}>{children}</View>;
}

export function SectionHeader({ title }: { title: string }) {
  return <Text style={[type.section, { marginTop: space.xs }]}>{title}</Text>;
}

export function Button({
  label,
  onPress,
  disabled,
  tone = 'primary'
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: 'primary' | 'secondary' | 'danger';
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={[
        styles.button,
        tone === 'secondary' ? styles.buttonSecondary : null,
        tone === 'danger' ? styles.buttonDanger : null,
        disabled ? styles.buttonDisabled : null
      ]}
    >
      <Text style={[styles.buttonLabel, tone === 'secondary' ? styles.buttonSecondaryLabel : null]}>{label}</Text>
    </Pressable>
  );
}

export function TextField({
  label,
  error,
  ...props
}: TextInputProps & { label?: string; error?: string }) {
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={type.label}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={colors.muted}
        {...props}
        style={[styles.input, props.style]}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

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
    <View style={styles.banner}>
      <Text style={styles.bannerText}>
        {stale ? 'Showing the last loaded data. Job and money actions are disabled.' : 'You are offline. Job and money actions are disabled.'}
      </Text>
    </View>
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
  buttonSecondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  buttonDanger: { backgroundColor: colors.danger },
  buttonDisabled: { opacity: 0.5 },
  buttonLabel: { color: colors.white, fontSize: 16, fontWeight: '600' },
  buttonSecondaryLabel: { color: colors.text },
  input: { minHeight: touch, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: space.sm, backgroundColor: colors.card, fontSize: 16, color: colors.text },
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
  chipLabelSelected: { color: colors.primary }
});
