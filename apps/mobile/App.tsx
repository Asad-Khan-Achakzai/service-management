import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClientProvider } from '@tanstack/react-query';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { api, apiList, newKey } from './src/api';
import { assignmentCopy, assignmentStateCopy, landingSurface } from './src/copy.js';
import { captureAndUpload } from './src/media';
import { amountDueMinor, formatMoney, parseMajorToMinor } from './src/money';
import { beginOperation, getPending, reconcileComplete, sendPending } from './src/pending';
import { queryClient } from './src/query';
import { SessionProvider, useSession } from './src/session';
import { colors, space, touch } from './src/theme';
import type { ServiceJob, Workspace } from './src/types';
import { readGps } from './src/location';

export default function App() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <Root />
        </SessionProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

function Root() {
  const session = useSession();

  if (session.status === 'booting') {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </SafeAreaView>
    );
  }

  if (session.status === 'signedOut') {
    return <LoginScreen />;
  }

  if (session.status === 'offline' || session.status === 'error') {
    return (
      <SafeAreaView style={[styles.shell, styles.page]}>
        <View style={styles.card}>
          <Text style={styles.title}>{session.status === 'offline' ? 'You are offline' : 'Workspace unavailable'}</Text>
          <Text style={styles.muted}>{session.message || 'The session is still stored. Retry when the connection returns.'}</Text>
          <PrimaryButton label="Retry" onPress={() => session.retry()} />
        </View>
      </SafeAreaView>
    );
  }

  if (!session.workspace) {
    return <LoginScreen />;
  }

  return (
    <SafeAreaView style={styles.shell}>
      <StatusBar style="dark" />
      {!session.online || session.stale ? <Text style={styles.banner}>You are offline. Actions that change jobs or money are disabled.</Text> : null}
      <Shell workspace={session.workspace} offline={!session.online} onRefresh={session.refreshWorkspace} onLogout={session.logout} />
    </SafeAreaView>
  );
}

function LoginScreen() {
  const session = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(session.message);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      await session.login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={[styles.shell, styles.page]}>
      <View style={styles.card}>
        <Text style={styles.title}>Sign in</Text>
        <Text style={styles.muted}>Use your company email. Workspace is chosen automatically.</Text>
        <TextInput style={styles.input} autoCapitalize="none" keyboardType="email-address" placeholder="Email" value={email} onChangeText={setEmail} />
        <TextInput style={styles.input} secureTextEntry placeholder="Password" value={password} onChangeText={setPassword} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <PrimaryButton label={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy} />
      </View>
    </SafeAreaView>
  );
}

function Shell({ workspace, offline, onRefresh, onLogout }: { workspace: Workspace; offline: boolean; onRefresh: () => Promise<void>; onLogout: () => Promise<void> }) {
  const surface = landingSurface(workspace.surfaces, workspace.landing);
  const tabs = useMemo(() => {
    if (surface === 'driver') return ['Home', 'Jobs', 'More'];
    const items = ['Home'];
    if (workspace.capabilities.createService) items.push('Services');
    if (workspace.capabilities.assign) items.push('Dispatch');
    if (workspace.capabilities.team) items.push('Team');
    items.push('More');
    return items;
  }, [surface, workspace]);
  const [tab, setTab] = useState(tabs[0] ?? 'Home');
  const [screen, setScreen] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{workspace.user.name}</Text>
        <Text style={styles.muted}>{surface === 'operations' ? 'Operations' : 'Driver'}</Text>
      </View>
      <View style={{ flex: 1 }}>
        {screen === 'create' ? <CreateScreen offline={offline} onDone={() => setScreen(null)} /> : null}
        {screen === 'service' && selectedId ? <ServiceDetail id={selectedId} workspace={workspace} offline={offline} onBack={() => setScreen(null)} /> : null}
        {screen === 'job' && selectedId ? <DriverJob id={selectedId} offline={offline} onBack={() => setScreen(null)} /> : null}
        {screen === 'jobs' ? <DriverJobs onOpen={id => { setSelectedId(id); setScreen('job'); }} /> : null}
        {screen === 'notifications' ? <NotificationsScreen /> : null}
        {!screen && tab === 'Home' ? <HomeScreen workspace={workspace} onOpenJobs={() => setScreen('jobs')} onRefresh={onRefresh} offline={offline} /> : null}
        {!screen && tab === 'Services' ? <ServicesScreen onCreate={() => setScreen('create')} onOpen={id => { setSelectedId(id); setScreen('service'); }} /> : null}
        {!screen && tab === 'Dispatch' ? <DispatchScreen offline={offline} onOpen={id => { setSelectedId(id); setScreen('service'); }} /> : null}
        {!screen && tab === 'Jobs' ? <DriverJobs onOpen={id => { setSelectedId(id); setScreen('job'); }} /> : null}
        {!screen && tab === 'Team' ? <TeamScreen /> : null}
        {!screen && tab === 'More' ? <MoreScreen workspace={workspace} onJobs={() => setScreen('jobs')} onNotifications={() => setScreen('notifications')} onLogout={onLogout} /> : null}
      </View>
      <View style={styles.tabs}>
        {tabs.map(item => (
          <Pressable key={item} style={styles.tab} onPress={() => { setTab(item); setScreen(null); }}>
            <Text style={[styles.tabLabel, tab === item && !screen ? styles.tabActive : null]}>{item}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function HomeScreen({ workspace, onOpenJobs, onRefresh, offline }: { workspace: Workspace; onOpenJobs: () => void; onRefresh: () => Promise<void>; offline: boolean }) {
  const [dashboard, setDashboard] = useState<{ servicesByStatus?: Record<string, number>; dispatchableDrivers?: number } | null>(null);
  useEffect(() => {
    if (workspace.capabilities.createService || workspace.capabilities.assign) {
      api<{ servicesByStatus?: Record<string, number>; dispatchableDrivers?: number }>('/dashboard').then(result => setDashboard(result.data)).catch(() => undefined);
    }
  }, [workspace]);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Home</Text>
      {dashboard ? <Text style={styles.body}>Pending assignment: {dashboard.servicesByStatus?.pending_assignment ?? 0}</Text> : null}
      {dashboard ? <Text style={styles.body}>Dispatchable drivers: {dashboard.dispatchableDrivers ?? 0}</Text> : null}
      {workspace.hasDriverProfile ? <AttendanceCard checkedIn={workspace.checkedIn} offline={offline} onChanged={onRefresh} workspace={workspace} /> : null}
      {workspace.hasDriverProfile && workspace.surfaces.includes('operations') ? <PrimaryButton label="My jobs" onPress={onOpenJobs} /> : null}
    </ScrollView>
  );
}

function AttendanceCard({ checkedIn, offline, onChanged, workspace }: { checkedIn: boolean; offline: boolean; onChanged: () => Promise<void>; workspace: Workspace }) {
  const requireSelfie = Boolean(workspace.policies?.requireSelfie);
  const requireGps = Boolean(workspace.policies?.requireGps);
  const [message, setMessage] = useState(checkedIn ? 'Checked in. Location sharing starts after check-in.' : 'Not checked in. Login does not start attendance.');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!checkedIn) return;
    const timer = setInterval(() => {
      readGps(false).then(point => {
        if (!point) return;
        return api('/driver/heartbeat', { method: 'POST', body: { lat: point.lat, lng: point.lng, accuracy: point.accuracy } });
      }).catch(() => undefined);
    }, 30000);
    return () => clearInterval(timer);
  }, [checkedIn]);
  async function checkIn() {
    setError('');
    try {
      const point = await readGps(requireGps);
      const selfieAttachmentId = requireSelfie ? await captureAndUpload('selfie') : undefined;
      await api('/driver/check-in', { method: 'POST', body: { ...(point ? { lat: point.lat, lng: point.lng, accuracy: point.accuracy } : {}), selfieAttachmentId } });
      setMessage('Checked in. Location sharing is active.');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-in failed');
    }
  }
  async function checkOut() {
    setError('');
    try {
      await api('/driver/check-out', { method: 'POST' });
      setMessage('Checked out. Location sharing stopped.');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-out failed');
    }
  }
  return (
    <View style={styles.card}>
      <Text style={styles.section}>Attendance</Text>
      <Text style={styles.body}>{message}</Text>
      {workspace.policies?.requireAttendance ? <Text style={styles.muted}>This company requires attendance before dispatch.</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!checkedIn ? <PrimaryButton label="Check in" onPress={checkIn} disabled={offline} /> : <PrimaryButton label="Check out" onPress={checkOut} disabled={offline} />}
    </View>
  );
}

function ServicesScreen({ onCreate, onOpen }: { onCreate: () => void; onOpen: (id: string) => void }) {
  const session = useSession();
  const [rows, setRows] = useState<ServiceJob[]>([]);
  useEffect(() => { apiList<ServiceJob>('/services?limit=20').then(result => setRows(result.items)).catch(() => undefined); }, []);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Services</Text>
      <PrimaryButton label="Create service" onPress={onCreate} />
      {rows.map(row => (
        <Pressable key={row.id} style={styles.card} onPress={() => onOpen(row.id)}>
          <Text style={styles.section}>{row.reference}</Text>
          <Text style={styles.body}>{assignmentStateCopy(row.status, null)}</Text>
          <Text style={styles.muted}>{row.customer?.name || 'No customer'} · {formatMoney(row.pricing?.netMinor, session.money)}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

function CreateScreen({ offline, onDone }: { offline: boolean; onDone: () => void }) {
  const session = useSession();
  const [types, setTypes] = useState<{ id: string; name: string; currentVersion?: { requirements?: { pickup?: boolean; destination?: boolean; vehicle?: boolean } } }[]>([]);
  const [customers, setCustomers] = useState<{ id: string; name: string }[]>([]);
  const [vehicles, setVehicles] = useState<{ id: string; plate: string }[]>([]);
  const [candidates, setCandidates] = useState<{ id: string; name?: string; eligible?: boolean; excludedReason?: string; explanation?: string }[]>([]);
  const [form, setForm] = useState({ serviceTypeId: '', customerId: '', customerVehicleId: '', address: '', destination: '', driverId: '', notes: '' });
  const [quote, setQuote] = useState<{ netMinor?: number } | null>(null);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    AsyncStorage.getItem('draft:create').then(raw => { if (raw) setForm(JSON.parse(raw)); });
    api<{ types: typeof types }>('/catalogue').then(result => setTypes(result.data.types)).catch(() => undefined);
    apiList<{ id: string; name: string }>('/customers?limit=20').then(result => setCustomers(result.items)).catch(() => undefined);
  }, []);

  useEffect(() => { AsyncStorage.setItem('draft:create', JSON.stringify(form)); }, [form]);

  async function loadVehicles(customerId: string) {
    const detail = await api<{ vehicles: { id: string; plate: string }[] }>(`/customers/${customerId}`);
    setVehicles(detail.data.vehicles || []);
  }

  async function preview() {
    const priced = await api<{ netMinor?: number }>('/services/quote', { method: 'POST', body: { serviceTypeId: form.serviceTypeId } });
    setQuote(priced.data);
    const recs = await api<{ candidates: typeof candidates }>('/dispatch/recommendations/preview', { method: 'POST', body: { serviceTypeId: form.serviceTypeId, location: { address: form.address } } });
    setCandidates(recs.data.candidates || []);
  }

  async function submit(intent: 'assign' | 'queue' | 'draft') {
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
      const response = await sendPending<{ assignmentResult: string }>(operation);
      const driver = candidates.find(item => item.id === form.driverId);
      setResult(assignmentCopy(response.assignmentResult, driver?.name));
      await AsyncStorage.removeItem('draft:create');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Result not confirmed. Checking the server.');
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Create service</Text>
      <Text style={styles.muted}>Choose a type, customer, and vehicle when the catalogue requires it.</Text>
      {types.map(type => <Choice key={type.id} label={type.name} selected={form.serviceTypeId === type.id} onPress={() => setForm({ ...form, serviceTypeId: type.id })} />)}
      {customers.map(customer => <Choice key={customer.id} label={customer.name} selected={form.customerId === customer.id} onPress={() => { setForm({ ...form, customerId: customer.id, customerVehicleId: '' }); loadVehicles(customer.id); }} />)}
      {vehicles.map(vehicle => <Choice key={vehicle.id} label={vehicle.plate} selected={form.customerVehicleId === vehicle.id} onPress={() => setForm({ ...form, customerVehicleId: vehicle.id })} />)}
      <TextInput style={styles.input} placeholder="Pickup address" value={form.address} onChangeText={address => setForm({ ...form, address })} />
      <TextInput style={styles.input} placeholder="Destination address" value={form.destination} onChangeText={destination => setForm({ ...form, destination })} />
      <TextInput style={styles.input} placeholder="Notes" value={form.notes} onChangeText={notes => setForm({ ...form, notes })} />
      <PrimaryButton label="Preview price and drivers" onPress={preview} disabled={!form.serviceTypeId} />
      {quote ? <Text style={styles.body}>Quote: {formatMoney(quote.netMinor, session.money)}</Text> : null}
      {candidates.map(candidate => <Choice key={candidate.id} label={`${candidate.name} · ${candidate.eligible ? candidate.explanation : candidate.excludedReason}`} selected={form.driverId === candidate.id} onPress={() => setForm({ ...form, driverId: candidate.id })} />)}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {result ? <Text style={styles.body}>{result}</Text> : null}
      <PrimaryButton label="Create and assign" onPress={() => submit('assign')} disabled={offline || !form.driverId} />
      <PrimaryButton label="Create without assigning" onPress={() => submit('queue')} disabled={offline} />
      <PrimaryButton label="Save draft" onPress={() => submit('draft')} disabled={offline} />
      <PrimaryButton label="Back" onPress={onDone} />
    </ScrollView>
  );
}

function DispatchScreen({ offline, onOpen }: { offline: boolean; onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<ServiceJob[]>([]);
  const [recs, setRecs] = useState<{ id: string; name?: string; eligible?: boolean; excludedReason?: string }[]>([]);
  const [selected, setSelected] = useState<ServiceJob | null>(null);
  useEffect(() => { apiList<ServiceJob>('/services?status=pending_assignment&limit=20').then(result => setRows(result.items)).catch(() => undefined); }, []);
  async function open(row: ServiceJob) {
    setSelected(row);
    const result = await api<{ candidates: { id: string; name?: string; eligible?: boolean; excludedReason?: string }[] }>(`/services/${row.id}/recommendations`);
    setRecs(result.data.candidates || []);
  }
  async function assign(driverId: string) {
    if (!selected) return;
    const existing = await getPending('assign', selected.id);
    const operation = existing ?? beginOperation({
      kind: 'assign',
      path: `/services/${selected.id}/assign`,
      method: 'POST',
      serviceId: selected.id,
      body: { driverId, version: selected.version }
    });
    await sendPending(operation);
    onOpen(selected.id);
  }
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Dispatch</Text>
      {rows.map(row => <Pressable key={row.id} style={styles.card} onPress={() => open(row)}><Text style={styles.section}>{row.reference}</Text></Pressable>)}
      {recs.map(driver => <PrimaryButton key={driver.id} label={driver.eligible === false ? `${driver.name || driver.id} · ${driver.excludedReason}` : `Offer ${driver.name || driver.id}`} onPress={() => assign(driver.id)} disabled={offline || driver.eligible === false} />)}
    </ScrollView>
  );
}

function ServiceDetail({ id, workspace, offline, onBack }: { id: string; workspace: Workspace; offline: boolean; onBack: () => void }) {
  const session = useSession();
  const [row, setRow] = useState<ServiceJob | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  async function load() { setRow((await api<ServiceJob>(`/services/${id}`)).data); }
  useEffect(() => { load().catch(() => undefined); }, [id]);
  if (!row) return <ActivityIndicator color={colors.primary} />;
  const latest = row.assignments?.[row.assignments.length - 1];
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>{row.reference}</Text>
      <Text style={styles.body}>{assignmentStateCopy(row.status, latest?.state)}</Text>
      <Text style={styles.body}>{row.customer?.name || 'No customer'} · {row.vehicle?.plate || 'No vehicle'}</Text>
      <Text style={styles.body}>Total {formatMoney(row.pricing?.netMinor, session.money)}</Text>
      <Text style={styles.body}>Due {formatMoney(amountDueMinor(row), session.money)}</Text>
      {workspace.capabilities.review && row.status === 'pending_review' ? (
        <>
          <PrimaryButton label="Verify" disabled={offline} onPress={async () => {
            const existing = await getPending('verify', id);
            const operation = existing ?? beginOperation({ kind: 'verify', path: `/services/${id}/verify`, method: 'POST', serviceId: id, body: { version: row.version } });
            await sendPending(operation);
            await load();
          }} />
          <TextInput style={styles.input} placeholder="Return reason" value={reason} onChangeText={setReason} />
          <PrimaryButton label="Return for correction" disabled={offline || !reason.trim()} onPress={async () => {
            setError('');
            try {
              await api(`/services/${id}/return`, { method: 'POST', body: { version: row.version, reason: reason.trim() } });
              await load();
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Return failed');
            }
          }} />
        </>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <PrimaryButton label="Back" onPress={onBack} />
    </ScrollView>
  );
}

function DriverJobs({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<ServiceJob[]>([]);
  useEffect(() => { apiList<ServiceJob>('/driver/services?active=1&limit=20').then(result => setRows(result.items)).catch(() => undefined); }, []);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Jobs</Text>
      {rows.map(row => (
        <Pressable key={row.id} style={styles.card} onPress={() => onOpen(row.id)}>
          <Text style={styles.section}>{row.reference}</Text>
          <Text style={styles.body}>{assignmentStateCopy(row.status, null)}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

function DriverJob({ id, offline, onBack }: { id: string; offline: boolean; onBack: () => void }) {
  const session = useSession();
  const [row, setRow] = useState<ServiceJob | null>(null);
  const [amount, setAmount] = useState('');
  const [tip, setTip] = useState('');
  const [notes, setNotes] = useState('');
  const [method, setMethod] = useState('cash');
  const [receiver, setReceiver] = useState<'driver' | 'company'>('driver');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  async function load() { setRow((await api<ServiceJob>(`/driver/services/${id}`)).data); }
  useEffect(() => {
    load().catch(() => undefined);
    reconcileComplete(id).then(result => {
      if (result.outcome === 'committed') load().catch(() => undefined);
    }).catch(() => undefined);
    AsyncStorage.getItem(`draft:reject:${id}`).then(value => { if (value) setReason(value); });
    AsyncStorage.getItem(`draft:complete:${id}`).then(value => { if (value) setNotes(value); });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [id]);
  if (!row) return <ActivityIndicator color={colors.primary} />;
  const next = row.status === 'accepted' ? 'en_route' : row.status === 'en_route' ? 'arrived' : row.status === 'arrived' ? 'in_progress' : null;
  const offer = row.assignments?.find(item => item.id === row.currentAssignmentId) ?? row.assignments?.[0];
  const remaining = offer?.expiresAt ? Math.max(0, Math.floor((new Date(offer.expiresAt).getTime() - now) / 1000)) : null;
  const custody = session.workspace?.policies?.defaultTipCustody;

  async function complete() {
    if (!row) return;
    setBusy(true);
    setError('');
    try {
      const recovered = await reconcileComplete(id);
      if (recovered.outcome === 'committed') {
        await load();
        return;
      }
      const amountMinor = amount.trim() ? parseMajorToMinor(amount) : null;
      const tipMinor = tip.trim() ? parseMajorToMinor(tip) : null;
      if (amount.trim() && (amountMinor == null || amountMinor <= 0)) throw new Error('Enter the collected amount in major units, for example 12.50');
      if (tip.trim() && (tipMinor == null || tipMinor <= 0)) throw new Error('Enter the tip in major units, for example 2.00');
      const existing = recovered.operation ?? await getPending('complete', id);
      let photoAttachmentIds = (existing?.body as { photoAttachmentIds?: string[] } | undefined)?.photoAttachmentIds;
      if (!existing && row.type?.requirements?.photos) photoAttachmentIds = [await captureAndUpload('service')];
      const body = existing?.body ?? {
        version: row.version,
        payments: amountMinor ? [{ sourceKey: newKey(), amountMinor, method, receiverType: receiver }] : [],
        tips: tipMinor ? [{ sourceKey: newKey(), amountMinor: tipMinor, ...(custody ? { custody } : {}) }] : [],
        photoAttachmentIds
      };
      const operation = existing ?? beginOperation({
        kind: 'complete',
        path: `/driver/services/${id}/complete`,
        method: 'POST',
        serviceId: id,
        body
      });
      await sendPending(operation);
      await AsyncStorage.removeItem(`draft:complete:${id}`);
      onBack();
    } catch (err) {
      const recovered = await reconcileComplete(id).catch(() => null);
      if (recovered?.outcome === 'committed') {
        onBack();
        return;
      }
      setError(err instanceof Error ? err.message : 'Result not confirmed. Checking the server.');
      await load().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>{row.reference}</Text>
      <Text style={styles.body}>{assignmentStateCopy(row.status, row.assignments?.[0]?.state)}</Text>
      <Text style={styles.body}>{row.customer?.name || 'No customer'}</Text>
      <Text style={styles.body}>Due {formatMoney(amountDueMinor(row), session.money)}</Text>
      {row.status === 'assigned' ? (
        <>
          {remaining != null ? <Text style={styles.body}>Offer expires in {remaining}s</Text> : null}
          <PrimaryButton label="Accept offer" disabled={offline} onPress={async () => { await api(`/driver/assignments/${row.currentAssignmentId}/respond`, { method: 'POST', body: { decision: 'accepted' } }); await load(); }} />
          <TextInput style={styles.input} placeholder="Rejection reason" value={reason} onChangeText={value => { setReason(value); AsyncStorage.setItem(`draft:reject:${id}`, value); }} />
          <PrimaryButton label="Reject offer" disabled={offline || !reason} onPress={async () => { await api(`/driver/assignments/${row.currentAssignmentId}/respond`, { method: 'POST', body: { decision: 'rejected', reason } }); onBack(); }} />
        </>
      ) : null}
      {next ? <PrimaryButton label={`Mark ${next.replace('_', ' ')}`} disabled={offline} onPress={async () => { await api(`/driver/services/${id}/advance`, { method: 'POST', body: { to: next, version: row.version } }); await load(); }} /> : null}
      {row.status === 'in_progress' ? (
        <View style={styles.card}>
          <Text style={styles.section}>Collection</Text>
          <Text style={styles.muted}>Leave the amount blank to complete unpaid. Partial amounts are allowed. Enter major units.</Text>
          <TextInput style={styles.input} keyboardType="decimal-pad" placeholder="Amount collected" value={amount} onChangeText={setAmount} />
          <TextInput style={styles.input} keyboardType="decimal-pad" placeholder="Tip" value={tip} onChangeText={setTip} />
          <TextInput style={styles.input} placeholder="Completion notes stay on this device" value={notes} onChangeText={value => { setNotes(value); AsyncStorage.setItem(`draft:complete:${id}`, value); }} />
          <Choice label="Cash" selected={method === 'cash'} onPress={() => setMethod('cash')} />
          <Choice label="Card" selected={method === 'card'} onPress={() => setMethod('card')} />
          <Choice label="Driver collects" selected={receiver === 'driver'} onPress={() => setReceiver('driver')} />
          <Choice label="Company collects" selected={receiver === 'company'} onPress={() => setReceiver('company')} />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <PrimaryButton label={busy ? 'Completing…' : 'Complete service'} disabled={offline || busy} onPress={complete} />
        </View>
      ) : null}
      <PrimaryButton label="Back" onPress={onBack} />
    </ScrollView>
  );
}

function TeamScreen() {
  const [employees, setEmployees] = useState<{ id: string; name: string; employmentStatus: string }[]>([]);
  const [attendance, setAttendance] = useState<{ id: string; date: string; result: string }[]>([]);
  useEffect(() => {
    apiList<{ id: string; name: string; employmentStatus: string }>('/employees?limit=20').then(result => setEmployees(result.items)).catch(() => undefined);
    apiList<{ id: string; date: string; result: string }>('/attendance?limit=20').then(result => setAttendance(result.items)).catch(() => undefined);
  }, []);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Team</Text>
      {employees.map(row => <View key={row.id} style={styles.card}><Text style={styles.section}>{row.name}</Text><Text style={styles.body}>{row.employmentStatus}</Text></View>)}
      <Text style={styles.section}>Attendance</Text>
      {attendance.map(row => <View key={row.id} style={styles.card}><Text style={styles.body}>{row.date} · {row.result}</Text></View>)}
    </ScrollView>
  );
}

function NotificationsScreen() {
  const [rows, setRows] = useState<{ id: string; title: string; body: string }[]>([]);
  useEffect(() => { apiList<{ id: string; title: string; body: string }>('/notifications?limit=20').then(result => setRows(result.items)).catch(() => undefined); }, []);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>Notifications</Text>
      {rows.map(row => <View key={row.id} style={styles.card}><Text style={styles.section}>{row.title}</Text><Text style={styles.body}>{row.body}</Text></View>)}
    </ScrollView>
  );
}

function MoreScreen({ workspace, onJobs, onNotifications, onLogout }: { workspace: Workspace; onJobs: () => void; onNotifications: () => void; onLogout: () => Promise<void> }) {
  const [devices, setDevices] = useState<{ deviceId: string }[]>([]);
  useEffect(() => { api<{ deviceId: string }[]>('/auth/devices').then(result => setDevices(result.data)).catch(() => undefined); }, []);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.title}>More</Text>
      <Text style={styles.body}>{workspace.user.email}</Text>
      {workspace.hasDriverProfile && workspace.surfaces.includes('operations') ? <PrimaryButton label="My jobs" onPress={onJobs} /> : null}
      <PrimaryButton label="Notifications" onPress={onNotifications} />
      {devices.map(device => (
        <PrimaryButton key={device.deviceId} label={`Revoke ${device.deviceId}`} onPress={async () => { await api(`/auth/devices/${device.deviceId}/revoke`, { method: 'POST' }); }} />
      ))}
      <PrimaryButton label="Sign out" onPress={onLogout} />
    </ScrollView>
  );
}

function PrimaryButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.button, disabled ? styles.buttonDisabled : null]}>
      <Text style={styles.buttonLabel}>{label}</Text>
    </Pressable>
  );
}

function Choice({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.choice, selected ? styles.choiceSelected : null]}>
      <Text style={styles.body}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  page: { padding: space.md, gap: space.sm },
  card: { backgroundColor: colors.card, borderRadius: 12, padding: space.md, gap: space.sm, borderWidth: 1, borderColor: colors.border },
  title: { fontSize: 24, fontWeight: '700', color: colors.text },
  section: { fontSize: 18, fontWeight: '600', color: colors.text },
  body: { fontSize: 16, color: colors.text },
  muted: { fontSize: 16, color: colors.muted },
  error: { fontSize: 16, color: colors.danger },
  input: { minHeight: touch, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: space.sm, backgroundColor: colors.card, fontSize: 16 },
  button: { minHeight: touch, borderRadius: 10, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.md },
  buttonDisabled: { opacity: 0.5 },
  buttonLabel: { color: '#fff', fontSize: 16, fontWeight: '600' },
  choice: { minHeight: touch, borderWidth: 1, borderColor: colors.border, borderRadius: 10, justifyContent: 'center', paddingHorizontal: space.sm, backgroundColor: colors.card },
  choiceSelected: { borderColor: colors.primary },
  header: { padding: space.md, backgroundColor: colors.card, borderBottomWidth: 1, borderBottomColor: colors.border },
  headerTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  tabs: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.card },
  tab: { flex: 1, minHeight: touch, alignItems: 'center', justifyContent: 'center' },
  tabLabel: { fontSize: 14, color: colors.muted },
  tabActive: { color: colors.primary, fontWeight: '700' },
  banner: { backgroundColor: colors.warning, color: colors.text, padding: space.sm, fontSize: 16 }
});
