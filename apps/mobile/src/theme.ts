export const colors = {
  primary: '#7367F0',
  primaryDark: '#675DD8',
  primaryMuted: 'rgba(115, 103, 240, 0.12)',
  success: '#28C76F',
  warning: '#FF9F43',
  danger: '#EA5455',
  text: '#2F2B3D',
  muted: '#6F6B7D',
  border: '#E6E6E8',
  background: '#F8F7FA',
  card: '#FFFFFF',
  white: '#FFFFFF'
};

export const space = { xs: 8, sm: 12, md: 16, lg: 24, xl: 32 };
export const touch = 48;
export const radius = { sm: 10, md: 12, lg: 16, pill: 999 };

export const type = {
  title: { fontSize: 24, fontWeight: '700' as const, color: colors.text },
  section: { fontSize: 18, fontWeight: '600' as const, color: colors.text },
  body: { fontSize: 16, fontWeight: '400' as const, color: colors.text },
  meta: { fontSize: 14, fontWeight: '400' as const, color: colors.muted },
  label: { fontSize: 14, fontWeight: '600' as const, color: colors.text }
};
