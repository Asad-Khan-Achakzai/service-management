import { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORY_LABELS, type NotificationPreferences } from '@vsp/shared';
import { api } from '../src/api';
import { BootGate } from '../src/screens/Gate';
import { type } from '../src/theme';
import { Button, Card, ErrorState, Header, LoadingState, Screen } from '../src/ui';
import { useAppBack } from '../src/navigation/useAppBack';

export default function NotificationSettingsRoute() {
  const goBack = useAppBack();
  const [form, setForm] = useState<NotificationPreferences | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<NotificationPreferences>('/notifications/preferences')
      .then(result => setForm(result.data))
      .catch(err => setError(err instanceof Error ? err.message : 'Preferences could not be loaded.'));
  }, []);

  return (
    <BootGate>
      <Screen>
        <Header title="Notification settings" onBack={goBack} />
        {!form && !error ? <LoadingState /> : null}
        {error ? <ErrorState message={error} /> : null}
        {form ? (
          <Card>
            <Text style={type.meta}>New service offers, cancellations and account security always appear in the inbox. An incoming service alert cannot be turned off here.</Text>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={type.body}>Send notifications to this phone</Text>
              <Switch value={form.pushEnabled} onValueChange={pushEnabled => { setSaved(false); setForm({ ...form, pushEnabled }); }} />
            </View>
            {NOTIFICATION_CATEGORIES.map(key => (
              <View key={key} style={{ gap: 8 }}>
                <Text style={type.label}>{NOTIFICATION_CATEGORY_LABELS[key]}</Text>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={type.meta}>Inbox</Text>
                  <Switch value={form.categories[key].inApp} onValueChange={inApp => { setSaved(false); setForm({ ...form, categories: { ...form.categories, [key]: { ...form.categories[key], inApp } } }); }} />
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={type.meta}>Phone</Text>
                  <Switch value={form.categories[key].push} disabled={!form.pushEnabled} onValueChange={push => { setSaved(false); setForm({ ...form, categories: { ...form.categories, [key]: { ...form.categories[key], push } } }); }} />
                </View>
              </View>
            ))}
            <Button label="Save" onPress={async () => {
              try {
                const result = await api<NotificationPreferences>('/notifications/preferences', { method: 'PATCH', body: form });
                setForm(result.data);
                setSaved(true);
                setError('');
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Preferences could not be saved.');
              }
            }} />
            {saved ? <Text style={type.meta}>Preferences saved.</Text> : null}
          </Card>
        ) : null}
      </Screen>
    </BootGate>
  );
}
