import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type KeyboardEvent
} from 'react-native';
import { Redirect } from 'expo-router';
import { Eye, EyeOff } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { VspWordmark } from '../brand/VspWordmark';
import { useSession } from '../session';
import { auth, colors, radius, space } from '../theme';
import { Button, LoadingState, TextField } from '../ui';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELD_GAP = 12;

function isSessionNotice(message: string) {
  return (
    message === 'Your session is no longer valid. Sign in again.' ||
    message.startsWith('Signed out.')
  );
}

export function LoginScreen() {
  const session = useSession();
  const { width } = useWindowDimensions();
  const scrollRef = useRef<ScrollView>(null);
  const viewportRef = useRef<View>(null);
  const columnRef = useRef<View>(null);
  const emailFieldRef = useRef<View>(null);
  const passwordFieldRef = useRef<View>(null);
  const passwordRef = useRef<TextInput>(null);
  const focusedField = useRef<'email' | 'password' | null>(null);
  const scrollY = useRef(0);
  const keyboardTop = useRef<number | null>(null);
  const closedOffset = useRef(0);
  const closedViewportHeight = useRef(0);
  const syncTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  const [restingOffset, setRestingOffset] = useState(0);

  const captureClosedOffset = useCallback(() => {
    if (keyboardTop.current != null) return;
    const viewport = viewportRef.current;
    const column = columnRef.current;
    if (!viewport || !column) return;
    viewport.measureInWindow((_vx, viewportY, _vw, viewportHeight) => {
      closedViewportHeight.current = viewportHeight;
      column.measureInWindow((_cx, columnY) => {
        const offset = Math.max(0, columnY - viewportY);
        closedOffset.current = offset;
        setRestingOffset(current => (Math.abs(current - offset) < 1 ? current : offset));
      });
    });
  }, []);

  const syncKeyboardTop = useCallback(() => {
    const metrics = Keyboard.metrics();
    if (metrics?.screenY != null) keyboardTop.current = metrics.screenY;
    return keyboardTop.current;
  }, []);

  const measureOverlap = useCallback(() => {
    const viewport = viewportRef.current;
    const top = syncKeyboardTop();
    if (!viewport || top == null) {
      setKeyboardOverlap(0);
      return;
    }
    viewport.measureInWindow((_x, y, _width, height) => {
      const resized = closedViewportHeight.current > 0 && height < closedViewportHeight.current - 2;
      const obstructionTop = resized ? Math.min(top, y + height) : top;
      const overlap = Math.max(0, y + height - obstructionTop);
      setKeyboardOverlap(current => (Math.abs(current - overlap) < 1 ? current : overlap));
    });
  }, [syncKeyboardTop]);

  const revealFocusedField = useCallback(() => {
    const viewport = viewportRef.current;
    const field = focusedField.current === 'password' ? passwordFieldRef.current : emailFieldRef.current;
    const top = syncKeyboardTop();
    if (!viewport || !field || top == null) return;

    viewport.measureInWindow((_vx, viewportY, _vw, viewportHeight) => {
      field.measureInWindow((_fx, fieldY, _fw, fieldHeight) => {
        const visibleTop = viewportY + FIELD_GAP;
        const visibleBottom = Math.min(viewportY + viewportHeight, top) - FIELD_GAP;
        const fieldBottom = fieldY + fieldHeight;
        let delta = 0;
        if (fieldBottom > visibleBottom) delta = fieldBottom - visibleBottom;
        else if (fieldY < visibleTop) delta = fieldY - visibleTop;
        if (Math.abs(delta) < 1) return;
        scrollRef.current?.scrollTo({ y: Math.max(0, scrollY.current + delta), animated: true });
      });
    });
  }, [syncKeyboardTop]);

  const scheduleKeyboardSync = useCallback(() => {
    syncTimers.current.forEach(clearTimeout);
    const run = () => {
      measureOverlap();
      revealFocusedField();
    };
    run();
    syncTimers.current = [50, 160, 320].map(delay => setTimeout(run, delay));
  }, [measureOverlap, revealFocusedField]);

  useEffect(() => {
    const onShow = (event: KeyboardEvent) => {
      keyboardTop.current = event.endCoordinates.screenY;
      setKeyboardOpen(true);
      scheduleKeyboardSync();
    };
    const onHide = () => {
      syncTimers.current.forEach(clearTimeout);
      keyboardTop.current = null;
      setKeyboardOpen(false);
      setKeyboardOverlap(0);
      scrollY.current = 0;
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    };
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', onShow);
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', onHide);
    const change = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidChangeFrame', event => {
      if (event.endCoordinates.height <= 0) return;
      keyboardTop.current = event.endCoordinates.screenY;
      scheduleKeyboardSync();
    });
    return () => {
      syncTimers.current.forEach(clearTimeout);
      show.remove();
      hide.remove();
      change.remove();
    };
  }, [scheduleKeyboardSync]);

  useEffect(() => {
    if (!keyboardOpen) return;
    const frame = requestAnimationFrame(() => revealFocusedField());
    return () => cancelAnimationFrame(frame);
  }, [keyboardOpen, keyboardOverlap, revealFocusedField]);

  if (session.status === 'ready') return <Redirect href="/" />;
  if (session.status === 'booting') return <LoadingState label="Restoring session" />;

  const compact = width < 360;
  const sessionBlocked = session.status === 'offline' || session.status === 'error';
  const sessionNotice = session.status === 'signedOut' && isSessionNotice(session.message) ? session.message : '';
  const sessionProblem = sessionBlocked
    ? session.message || 'Credentials are still stored. Retry when the connection returns.'
    : '';

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const identifier = email.trim();
      if (!identifier || !password) {
        if (identifier && !EMAIL_PATTERN.test(identifier)) throw new Error('Enter a valid email address.');
        throw new Error('Enter your email and password.');
      }
      if (!EMAIL_PATTERN.test(identifier)) throw new Error('Enter a valid email address.');
      await session.login(identifier, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }

  function focusField(field: 'email' | 'password') {
    focusedField.current = field;
    if (keyboardTop.current != null) scheduleKeyboardSync();
  }

  return (
    <SafeAreaView style={styles.shell} edges={['top', 'right', 'bottom', 'left']}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View
          ref={viewportRef}
          collapsable={false}
          style={styles.flex}
          onLayout={() => {
            if (keyboardTop.current == null) {
              captureClosedOffset();
              return;
            }
            measureOverlap();
            revealFocusedField();
          }}
        >
          <ScrollView
            ref={scrollRef}
            style={styles.flex}
            contentContainerStyle={[
              styles.scroll,
              compact ? styles.scrollCompact : null,
              keyboardOpen
                ? {
                    justifyContent: 'flex-start',
                    paddingTop: restingOffset || (compact ? space.md : space.lg),
                    paddingBottom: (compact ? space.md : space.lg) + keyboardOverlap
                  }
                : null
            ]}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
            onScroll={event => {
              scrollY.current = event.nativeEvent.contentOffset.y;
            }}
            scrollEventThrottle={16}
          >
            <View
              ref={columnRef}
              collapsable={false}
              style={styles.column}
              onLayout={() => captureClosedOffset()}
            >
              <VspWordmark />
              <View style={styles.headingBlock}>
                <Text style={auth.heading}>Sign in</Text>
                <Text style={auth.support}>Use your company email.</Text>
              </View>

              {sessionNotice ? (
                <View style={styles.notice} accessibilityLiveRegion="polite">
                  <Text style={styles.noticeText}>{sessionNotice}</Text>
                </View>
              ) : null}

              {sessionProblem ? (
                <View style={[styles.notice, styles.noticeDanger]} accessibilityLiveRegion="polite">
                  <Text style={styles.noticeDangerText}>{sessionProblem}</Text>
                  <Button label="Retry" tone="secondary" onPress={() => session.retry()} />
                </View>
              ) : null}

              <View style={styles.form}>
                <View ref={emailFieldRef} collapsable={false}>
                  <TextField
                    appearance="auth"
                    label="Email"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    textContentType="emailAddress"
                    keyboardType="email-address"
                    returnKeyType="next"
                    blurOnSubmit={false}
                    value={email}
                    editable={!busy}
                    invalid={Boolean(error)}
                    onFocus={() => focusField('email')}
                    onChangeText={value => {
                      setEmail(value);
                      if (error) setError('');
                    }}
                    onSubmitEditing={() => passwordRef.current?.focus()}
                  />
                </View>
                <View ref={passwordFieldRef} collapsable={false}>
                  <TextField
                    ref={passwordRef}
                    appearance="auth"
                    label="Password"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="password"
                    textContentType="password"
                    secureTextEntry={!passwordVisible}
                    returnKeyType="go"
                    value={password}
                    editable={!busy}
                    invalid={Boolean(error)}
                    onFocus={() => focusField('password')}
                    onChangeText={value => {
                      setPassword(value);
                      if (error) setError('');
                    }}
                    onSubmitEditing={submit}
                    trailing={
                      <Pressable
                        onPress={() => setPasswordVisible(visible => !visible)}
                        disabled={busy}
                        accessibilityRole="button"
                        accessibilityLabel={passwordVisible ? 'Hide password' : 'Show password'}
                        style={styles.toggle}
                      >
                        {passwordVisible ? <EyeOff size={20} color={colors.muted} /> : <Eye size={20} color={colors.muted} />}
                      </Pressable>
                    }
                  />
                </View>
                {error ? (
                  <Text style={styles.error} accessibilityLiveRegion="polite">
                    {error}
                  </Text>
                ) : null}
                <Button
                  appearance="auth"
                  label={busy ? 'Signing in…' : 'Sign in'}
                  onPress={submit}
                  loading={busy}
                />
              </View>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: space.lg,
    paddingVertical: space.lg
  },
  scrollCompact: { paddingHorizontal: space.md, paddingVertical: space.md },
  column: { width: '100%', maxWidth: auth.maxWidth, alignSelf: 'center', gap: space.lg },
  headingBlock: { gap: 8 },
  form: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 20,
    gap: space.md
  },
  notice: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    gap: space.sm
  },
  noticeText: { color: colors.text, fontSize: 14, lineHeight: 20 },
  noticeDanger: { borderColor: 'rgba(234,84,85,0.28)', backgroundColor: 'rgba(234,84,85,0.08)' },
  noticeDangerText: { color: colors.danger, fontSize: 14, fontWeight: '500', lineHeight: 20 },
  error: { color: colors.danger, fontSize: 14, fontWeight: '500', lineHeight: 20 },
  toggle: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }
});
