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
  label: { fontSize: 14, fontWeight: '600' as const, color: colors.text },
  stat: { fontSize: 28, fontWeight: '700' as const, color: colors.text }
};

export const elevation = {
  card: {
    shadowColor: '#2F2B3D',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2
  }
};

export const chart = {
  series: ['#7367F0', '#28C76F', '#FF9F43', '#00CFE8', '#EA5455']
};

export const auth = {
  maxWidth: 400,
  inputHeight: 52,
  wordmark: { fontSize: 30, fontWeight: '700' as const, color: colors.text, letterSpacing: 0.4 },
  heading: { fontSize: 26, fontWeight: '700' as const, color: colors.text, letterSpacing: -0.2 },
  support: { fontSize: 15, fontWeight: '400' as const, color: colors.muted, lineHeight: 22 }
};
