import * as React from 'react';
import {
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import Svg, { Path } from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming
} from 'react-native-reanimated';
import { colors } from '../theme';
import {
  CENTER_FAB_SIZE,
  TAB_BAR_BODY_HEIGHT,
  useTabBarLayout
} from './useTabBarLayout';

const AnimatedPath = Animated.createAnimatedComponent(Path);

const MAX_NOTCH_HALF = 52;
const MIN_NOTCH_HALF = 38;
const MAX_FAB = CENTER_FAB_SIZE;
const MIN_FAB = 44;
const MAX_DEPTH = 34;
const MIN_DEPTH = 28;

const SPRING = {
  damping: 16,
  stiffness: 160,
  mass: 0.85
};

type TabBarOptions = BottomTabBarProps['descriptors'][string]['options'];

/**
 * Notch / FAB sizes for the current screen width.
 * Ball stays ~55% of notch width so the curve remains clearly visible around it.
 */
function computeTabBarMetrics(barWidth: number, tabCount: number) {
  const tabs = Math.max(tabCount, 1);
  const tabW = barWidth > 0 ? barWidth / tabs : 86;

  const notchHalf = Math.min(
    MAX_NOTCH_HALF,
    Math.max(MIN_NOTCH_HALF, Math.min(tabW * 0.62, tabW * 0.85))
  );
  const fabSize = Math.min(MAX_FAB, Math.max(MIN_FAB, notchHalf * 1.1));
  const depth = Math.min(MAX_DEPTH, Math.max(MIN_DEPTH, notchHalf * 0.65));
  return { notchHalf, fabSize, depth, tabW };
}

function resolveNotchX(width: number, cx: number, fabSize: number): number {
  'worklet';
  const pad = fabSize / 2 + 6;
  const minX = pad;
  const maxX = Math.max(minX, width - pad);
  return Math.min(maxX, Math.max(minX, cx));
}

function buildNotchPath(
  width: number,
  height: number,
  cx: number,
  notchHalf: number,
  depth: number,
  fabSize: number
): string {
  'worklet';
  const center = resolveNotchX(width, cx, fabSize);
  const left = center - notchHalf;
  const right = center + notchHalf;
  const shoulder = Math.min(18, notchHalf * 0.35);
  const ctrl = Math.min(36, notchHalf * 0.7);

  return [
    'M0,0',
    `L${left},0`,
    `C${left + shoulder},0 ${center - ctrl},${depth} ${center},${depth}`,
    `C${center + ctrl},${depth} ${right - shoulder},0 ${right},0`,
    `L${width},0`,
    `L${width},${height}`,
    `L0,${height}`,
    'Z'
  ].join(' ');
}

function isTabVisible(options: TabBarOptions): boolean {
  return (options as { href?: string | null }).href !== null;
}

function tabLabel(options: TabBarOptions, routeName: string): string {
  if (typeof options.tabBarLabel === 'string') return options.tabBarLabel;
  if (typeof options.title === 'string') return options.title;
  return routeName;
}

export function CurvedTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const { bottomInset, totalHeight } = useTabBarLayout();
  const [barWidth, setBarWidth] = React.useState(0);
  const [layoutTick, setLayoutTick] = React.useState(0);

  const tabCentersRef = React.useRef<number[]>([]);
  const prevActiveIndexRef = React.useRef<number | null>(null);
  const notchX = useSharedValue(0);
  const fabScale = useSharedValue(1);
  const positioned = useSharedValue(0);
  const barWidthSV = useSharedValue(0);
  const svgHeightSV = useSharedValue(TAB_BAR_BODY_HEIGHT);
  const notchHalfSV = useSharedValue(MAX_NOTCH_HALF);
  const fabSizeSV = useSharedValue(MAX_FAB);
  const depthSV = useSharedValue(MAX_DEPTH);

  const visibleRoutes = React.useMemo(
    () => state.routes.filter((route) => isTabVisible(descriptors[route.key].options)),
    [state.routes, descriptors]
  );

  const metrics = React.useMemo(
    () => computeTabBarMetrics(barWidth, visibleRoutes.length),
    [barWidth, visibleRoutes.length]
  );

  const activeVisibleIndex = React.useMemo(() => {
    const activeKey = state.routes[state.index]?.key;
    const idx = visibleRoutes.findIndex((r) => r.key === activeKey);
    return idx >= 0 ? idx : 0;
  }, [state.index, state.routes, visibleRoutes]);

  const activeRoute = visibleRoutes[activeVisibleIndex];
  const activeOptions = activeRoute ? descriptors[activeRoute.key].options : null;
  const svgHeight = TAB_BAR_BODY_HEIGHT + bottomInset;
  const fabProtrusion = Math.ceil(metrics.fabSize / 2);

  React.useEffect(() => {
    barWidthSV.value = barWidth;
    svgHeightSV.value = svgHeight;
    notchHalfSV.value = metrics.notchHalf;
    fabSizeSV.value = metrics.fabSize;
    depthSV.value = metrics.depth;
  }, [
    barWidth,
    svgHeight,
    metrics.notchHalf,
    metrics.fabSize,
    metrics.depth,
    barWidthSV,
    svgHeightSV,
    notchHalfSV,
    fabSizeSV,
    depthSV
  ]);

  React.useEffect(() => {
    tabCentersRef.current = [];
    prevActiveIndexRef.current = null;
    positioned.value = 0;
  }, [visibleRoutes.length, positioned]);

  React.useEffect(() => {
    const target = tabCentersRef.current[activeVisibleIndex];
    if (target == null || barWidth <= 0) return;

    const indexChanged = prevActiveIndexRef.current !== activeVisibleIndex;
    prevActiveIndexRef.current = activeVisibleIndex;

    if (positioned.value === 0) {
      notchX.value = target;
      positioned.value = 1;
      return;
    }

    if (indexChanged) {
      notchX.value = withSpring(target, SPRING);
      fabScale.value = withSequence(
        withTiming(0.88, { duration: 90, easing: Easing.out(Easing.quad) }),
        withSpring(1, { damping: 14, stiffness: 220 })
      );
      return;
    }

    notchX.value = withTiming(target, { duration: 140 });
  }, [
    activeVisibleIndex,
    barWidth,
    layoutTick,
    visibleRoutes.length,
    notchX,
    fabScale,
    positioned
  ]);

  const pathProps = useAnimatedProps(() => {
    const w = barWidthSV.value;
    const h = svgHeightSV.value;
    if (w <= 0) return { d: 'M0,0' };
    return {
      d: buildNotchPath(
        w,
        h,
        notchX.value,
        notchHalfSV.value,
        depthSV.value,
        fabSizeSV.value
      )
    };
  });

  const fabStyle = useAnimatedStyle(() => {
    const size = fabSizeSV.value;
    const x = resolveNotchX(barWidthSV.value, notchX.value, size) - size / 2;
    return {
      transform: [{ translateX: x }, { scale: fabScale.value }],
      opacity: positioned.value
    };
  });

  const onTabLayout = (index: number, e: LayoutChangeEvent) => {
    const { x, width } = e.nativeEvent.layout;
    const center = x + width / 2;
    const prev = tabCentersRef.current[index];
    if (prev != null && Math.abs(prev - center) < 0.5) return;

    tabCentersRef.current[index] = center;

    const measured = tabCentersRef.current.filter((c) => typeof c === 'number').length;
    if (measured >= visibleRoutes.length) {
      setLayoutTick((t) => t + 1);
    }
  };

  const iconSize = metrics.fabSize >= 54 ? 26 : 22;

  return (
    <View
      onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
      style={[styles.wrapper, { height: totalHeight }]}
    >
      <View
        pointerEvents="none"
        style={[styles.svgHost, { height: svgHeight, backgroundColor: colors.background }]}
      >
        {barWidth > 0 ? (
          <Svg width={barWidth} height={svgHeight}>
            <AnimatedPath animatedProps={pathProps} fill={colors.card} />
          </Svg>
        ) : null}
      </View>

      {activeRoute && activeOptions ? (
        <Animated.View
          pointerEvents="box-none"
          style={[styles.fabWrap, fabStyle, { top: -fabProtrusion }]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: true }}
            accessibilityLabel={
              activeOptions.tabBarAccessibilityLabel ?? tabLabel(activeOptions, activeRoute.name)
            }
            onPress={() => {
              const event = navigation.emit({
                type: 'tabPress',
                target: activeRoute.key,
                canPreventDefault: true
              });
              if (!event.defaultPrevented) {
                navigation.navigate(activeRoute.name, activeRoute.params);
              }
            }}
            style={[
              styles.centerFab,
              {
                width: metrics.fabSize,
                height: metrics.fabSize,
                borderRadius: metrics.fabSize / 2,
                backgroundColor: colors.card,
                borderColor: colors.border,
                shadowColor: '#1a1a2e'
              }
            ]}
          >
            {activeOptions.tabBarIcon?.({
              focused: true,
              color: colors.primary,
              size: iconSize
            })}
          </Pressable>
        </Animated.View>
      ) : null}

      <View style={[styles.row, { height: TAB_BAR_BODY_HEIGHT }]} pointerEvents="box-none">
        {visibleRoutes.map((route, visibleIndex) => {
          const { options } = descriptors[route.key];
          const routeIndex = state.routes.findIndex((r) => r.key === route.key);
          const focused = state.index === routeIndex;
          const label = tabLabel(options, route.name);

          return (
            <Pressable
              key={route.key}
              onLayout={(e) => onTabLayout(visibleIndex, e)}
              accessibilityRole="button"
              accessibilityState={focused ? { selected: true } : {}}
              accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
              onPress={() => {
                const event = navigation.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true
                });
                if (!focused && !event.defaultPrevented) {
                  navigation.navigate(route.name, route.params);
                }
              }}
              onLongPress={() => {
                navigation.emit({ type: 'tabLongPress', target: route.key });
              }}
              style={styles.tab}
            >
              <View style={[styles.iconSlot, focused ? styles.iconHidden : null]}>
                {options.tabBarIcon?.({
                  focused: false,
                  color: colors.muted,
                  size: 22
                })}
              </View>
              <Text
                numberOfLines={1}
                style={[
                  styles.label,
                  {
                    color: focused ? colors.primary : colors.muted,
                    opacity: focused ? 0 : 1
                  }
                ]}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    overflow: 'visible'
  },
  svgHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    zIndex: 2
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 8,
    minHeight: TAB_BAR_BODY_HEIGHT
  },
  iconSlot: {
    height: 24,
    alignItems: 'center',
    justifyContent: 'center'
  },
  iconHidden: {
    opacity: 0
  },
  label: {
    fontSize: 10,
    fontWeight: '500',
    marginTop: 2
  },
  fabWrap: {
    position: 'absolute',
    left: 0,
    zIndex: 3
  },
  centerFab: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 10,
    elevation: 10
  }
});
