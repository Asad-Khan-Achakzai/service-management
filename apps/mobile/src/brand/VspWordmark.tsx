import { StyleSheet, Text, View } from 'react-native';
import { auth, colors, radius } from '../theme';

export function VspWordmark() {
  return (
    <View style={styles.lockup} accessibilityRole="header" accessibilityLabel="VSP">
      <View style={styles.monogram} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={styles.monogramText}>V</Text>
      </View>
      <Text style={styles.wordmark}>VSP</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  lockup: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  monogram: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center'
  },
  monogramText: { color: colors.white, fontSize: 18, fontWeight: '700', letterSpacing: 0.2 },
  wordmark: auth.wordmark
});
