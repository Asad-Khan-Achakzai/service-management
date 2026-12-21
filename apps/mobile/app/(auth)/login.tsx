import { useState } from 'react';
import { Text } from 'react-native';
import { Redirect } from 'expo-router';
import { useSession } from '../../src/session';
import { type } from '../../src/theme';
import { Button, Card, Screen, TextField } from '../../src/ui';

export default function LoginRoute() {
  const session = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(session.message);
  const [busy, setBusy] = useState(false);

  if (session.status === 'ready') return <Redirect href="/" />;

  async function submit() {
    setBusy(true);
    setError('');
    try {
      if (!email.trim() || !password) throw new Error('Enter your email and password.');
      await session.login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Text style={type.title}>VSP</Text>
      <Text style={type.meta}>Field service for operations and drivers.</Text>
      <Card>
        <Text style={type.section}>Sign in</Text>
        <Text style={type.meta}>Use your company email. Workspace is chosen automatically.</Text>
        <TextField label="Email" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
        <TextField label="Password" secureTextEntry value={password} onChangeText={setPassword} />
        {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
        <Button label={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy} />
      </Card>
    </Screen>
  );
}
