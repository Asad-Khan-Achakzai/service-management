import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Icon + label row height (excluding system bottom inset). */
export const TAB_BAR_BODY_HEIGHT = 58;

/** Diameter of the elevated active-tab button on the curved bar. */
export const CENTER_FAB_SIZE = 58;

/** How far the active tab ball sits above the flat top of the bar (overflows into the screen). */
export const FAB_PROTRUSION = Math.ceil(CENTER_FAB_SIZE / 2);

/** Extra scene padding so the last tab-screen rows clear the overhanging ball. */
export const TAB_SCENE_PADDING = FAB_PROTRUSION + 16;

/**
 * Bottom tab metrics for edge-to-edge Android (and iOS home indicator).
 * Tab screens sit above the tab bar, so scene padding only needs to clear the overhanging ball.
 */
export function useTabBarLayout() {
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, Platform.OS === 'android' ? 8 : 0);
  const totalHeight = TAB_BAR_BODY_HEIGHT + bottomInset;

  return {
    bottomInset,
    totalHeight,
    scenePaddingBottom: TAB_SCENE_PADDING
  };
}
