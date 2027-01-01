import { useState } from 'react';
import { Platform, Text } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { api } from '../src/api';
import { BootGate } from '../src/screens/Gate';
import { incomingOfferNative } from '../src/push/native';
import { readCapabilities } from '../src/push/capabilities';
import { pushProjectConfigured, registerThisPhone } from '../src/push/register';
import { postponeAlertSetup } from '../src/push/setupPrompt';
import { type } from '../src/theme';
import { Button, Card, Header, Screen } from '../src/ui';
import { useAppBack } from '../src/navigation/useAppBack';

export default function AlertSetupRoute() {
  const goBack = useAppBack();
  const { nonce } = useLocalSearchParams<{ nonce?: string }>();
  const [message, setMessage] = useState(nonce ? 'Confirm that you saw and heard the test alert.' : '');
  const [busy, setBusy] = useState(false);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'This step could not be completed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Alert setup" onBack={goBack} />
        <Card>
          <Text style={type.body}>Incoming service alerts need notification permission. Silent Mode and Focus can still hide the sound. VSP cannot override those settings.</Text>
          {Platform.OS === 'android' ? <Text style={type.meta}>If alerts stop after the phone has been idle, allow VSP to run without battery restrictions. Tracking during a service uses a separate notification and is not replaced by this alert.</Text> : null}
          {!pushProjectConfigured() ? <Text style={type.meta}>This build has no Expo project id. Registration stays off until one is configured.</Text> : null}
          <Button label="Allow notifications and register this phone" loading={busy} onPress={() => run(async () => {
            const result = await registerThisPhone();
            setMessage(result.message || `Registration: ${result.status}`);
          })} />
          {Platform.OS === 'android' && Number(Platform.Version) >= 34 ? (
            <Button label="Allow full-screen alerts" tone="secondary" onPress={() => incomingOfferNative.openFullScreenSettings()} />
          ) : null}
          <Button label="Send a test alert" tone="secondary" loading={busy} onPress={() => run(async () => {
            await api('/push/test', { method: 'POST' });
            setMessage('A test alert was sent. Confirm it only after you have seen and heard it.');
          })} />
          {nonce ? <Button label="I saw and heard the test" loading={busy} onPress={() => run(async () => {
            await api('/push/test/confirm', { method: 'POST', body: { nonce } });
            setMessage('This phone is ready for incoming service alerts.');
          })} /> : null}
          <Button label="Check this phone" tone="secondary" onPress={() => run(async () => {
            const caps = await readCapabilities();
            setMessage(`Notifications: ${caps.notifications}. Incoming alerts: ${caps.incomingChannel ?? 'unknown'}.`);
          })} />
          <Button label="Later" tone="secondary" onPress={() => { void postponeAlertSetup(); router.back(); }} />
          {message ? <Text style={type.meta}>{message}</Text> : null}
        </Card>
      </Screen>
    </BootGate>
  );
}
