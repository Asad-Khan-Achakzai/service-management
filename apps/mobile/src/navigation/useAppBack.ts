import { useCallback, useEffect } from 'react';
import { BackHandler } from 'react-native';
import { useRouter, useSegments, type Href } from 'expo-router';
import { landingSurface } from '../copy.js';
import { useSession } from '../session';

/**
 * Stack-aware back handler for VSP detail screens.
 * Pops history when it exists. Cold starts fall back to the current shell
 * rather than exiting the app. Android hardware back uses the same path.
 */
export function useAppBack(fallback?: Href) {
  const router = useRouter();
  const segments = useSegments();
  const session = useSession();

  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    if (fallback) {
      router.replace(fallback);
      return;
    }
    if (segments.includes('(driver)')) {
      router.replace('/(driver)');
      return;
    }
    if (segments.includes('(manager)')) {
      router.replace('/(manager)');
      return;
    }
    const surface = landingSurface(session.workspace?.surfaces ?? [], session.workspace?.landing);
    router.replace(surface === 'driver' ? '/(driver)' : '/(manager)');
  }, [router, fallback, segments, session.workspace]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => sub.remove();
  }, [goBack]);

  return goBack;
}
