import { useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text } from 'react-native';
import { api, apiList } from '../src/api';
import { assignmentCopy } from '../src/copy.js';
import { beginOperation, getPending, sendPending } from '../src/pending';
import { keys } from '../src/query';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import type { Candidate } from '../src/types';
import { Button, Card, Choice, Header, MoneyText, Screen, SearchField, TextField } from '../src/ui';

type CatalogueType = {
  id: string;
  name: string;
  currentVersion?: { requirements?: { pickup?: boolean; destination?: boolean; vehicle?: boolean; photos?: boolean } } | null;
};

type Form = {
  serviceTypeId: string;
  customerId: string;
  customerVehicleId: string;
  address: string;
  destination: string;
  driverId: string;
  notes: string;
};

const empty: Form = { serviceTypeId: '', customerId: '', customerVehicleId: '', address: '', destination: '', driverId: '', notes: '' };

export default function CreateRoute() {
  const session = useSession();
  const [form, setForm] = useState<Form>(empty);
  const [q, setQ] = useState('');
  const [quote, setQuote] = useState<{ netMinor?: number } | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const catalogue = useQuery({
    queryKey: keys.catalogue,
    queryFn: async () => (await api<{ types: CatalogueType[] }>('/catalogue')).data.types
  });
  const customers = useQuery({
    queryKey: keys.customers(q),
    queryFn: async () => (await apiList<{ id: string; name: string }>(`/customers?limit=20${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)).items
  });
  const customer = useQuery({
    queryKey: keys.customer(form.customerId),
    enabled: Boolean(form.customerId),
    queryFn: async () => (await api<{ vehicles: { id: string; plate: string; make?: string | null; model?: string | null }[] }>(`/customers/${form.customerId}`)).data
  });
  const selectedType = useMemo(() => (catalogue.data ?? []).find(item => item.id === form.serviceTypeId), [catalogue.data, form.serviceTypeId]);
  const requirements = selectedType?.currentVersion?.requirements ?? {};

  useEffect(() => {
    AsyncStorage.getItem('draft:create').then(raw => { if (raw) setForm(JSON.parse(raw)); });
  }, []);
  useEffect(() => { AsyncStorage.setItem('draft:create', JSON.stringify(form)); }, [form]);

  function validate(intent: 'assign' | 'queue' | 'draft'): string | null {
    if (!form.serviceTypeId) return 'Choose a service type.';
    if (intent === 'draft') return null;
    if (requirements.pickup && !form.address.trim()) return 'This service requires a pickup address.';
    if (requirements.destination && !form.destination.trim()) return 'This service requires a destination.';
    if (requirements.vehicle && !form.customerVehicleId) return 'This service requires a vehicle.';
    if (intent === 'assign' && !form.driverId) return 'Choose a driver to send an offer.';
    return null;
  }

  async function preview() {
    setError('');
    try {
      const priced = await api<{ netMinor?: number }>('/services/quote', { method: 'POST', body: { serviceTypeId: form.serviceTypeId } });
      setQuote(priced.data);
      if (session.workspace?.capabilities.assign) {
        const recs = await api<{ candidates: Candidate[] }>('/dispatch/recommendations/preview', {
          method: 'POST',
          body: { serviceTypeId: form.serviceTypeId, location: form.address ? { address: form.address } : undefined }
        });
        setCandidates(recs.data.candidates || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed');
    }
  }

  async function submit(intent: 'assign' | 'queue' | 'draft') {
    const problem = validate(intent);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    try {
      const existing = await getPending('intake');
      const operation = existing ?? beginOperation({
        kind: 'intake',
        path: '/services/intake',
        method: 'POST',
        body: {
          intent,
          serviceTypeId: form.serviceTypeId,
          customerId: form.customerId || undefined,
          customerVehicleId: form.customerVehicleId || undefined,
          location: form.address ? { address: form.address } : undefined,
          destination: form.destination ? { address: form.destination } : undefined,
          notes: form.notes || undefined,
          driverId: intent === 'assign' ? form.driverId : undefined
        }
      });
      const response = await sendPending<{ assignmentResult: string; serviceId: string }>(operation);
      const driver = candidates.find(item => item.id === form.driverId);
      setResult(assignmentCopy(response.assignmentResult, driver?.name));
      await AsyncStorage.removeItem('draft:create');
      if (response.serviceId) router.replace(`/service/${response.serviceId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Result not confirmed. Checking the server.');
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Create service" onBack={() => router.back()} />
        <Text style={type.meta}>A local draft is stored on this device. Submit still requires a network connection.</Text>
        {(catalogue.data ?? []).map(item => (
          <Choice key={item.id} label={item.name} selected={form.serviceTypeId === item.id} onPress={() => setForm({ ...form, serviceTypeId: item.id })} />
        ))}
        <SearchField value={q} onChangeText={setQ} placeholder="Search customers" />
        {(customers.data ?? []).map(item => (
          <Choice key={item.id} label={item.name} selected={form.customerId === item.id} onPress={() => setForm({ ...form, customerId: item.id, customerVehicleId: '' })} />
        ))}
        {(customer.data?.vehicles ?? []).map(vehicle => (
          <Choice key={vehicle.id} label={`${vehicle.plate}${vehicle.make ? ` · ${vehicle.make}` : ''}`} selected={form.customerVehicleId === vehicle.id} onPress={() => setForm({ ...form, customerVehicleId: vehicle.id })} />
        ))}
        <TextField label="Pickup address" value={form.address} onChangeText={address => setForm({ ...form, address })} />
        <TextField label="Destination" value={form.destination} onChangeText={destination => setForm({ ...form, destination })} />
        <TextField label="Notes" value={form.notes} onChangeText={notes => setForm({ ...form, notes })} />
        <Button label="Preview price and drivers" onPress={preview} disabled={!form.serviceTypeId || !session.online} />
        {quote ? <Card><MoneyText label="Quote" minor={quote.netMinor} money={session.money} /></Card> : null}
        {candidates.map(candidate => (
          <Choice
            key={candidate.id}
            label={`${candidate.name} · ${candidate.eligible ? candidate.explanation : candidate.excludedReason}`}
            selected={form.driverId === candidate.id}
            disabled={candidate.eligible === false}
            onPress={() => setForm({ ...form, driverId: candidate.id })}
          />
        ))}
        {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
        {result ? <Text style={type.body}>{result}</Text> : null}
        <Button label="Create and assign" onPress={() => submit('assign')} disabled={!session.online} />
        <Button label="Create without assigning" tone="secondary" onPress={() => submit('queue')} disabled={!session.online} />
        <Button label="Save draft" tone="secondary" onPress={() => submit('draft')} disabled={!session.online} />
      </Screen>
    </BootGate>
  );
}
