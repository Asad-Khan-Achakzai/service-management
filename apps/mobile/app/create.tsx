import { useEffect, useRef, useState } from 'react';
import { router, useNavigation } from 'expo-router';
import { Text, View } from 'react-native';
import { ATTACHMENT_LIMITS, isValidCoordinatePair, looksLikeMapsLink } from '@vsp/shared';
import { AttachmentTray } from '../src/create/AttachmentTray';
import { DescriptionEditor, type DescriptionEditorHandle } from '../src/create/DescriptionEditor';
import { clearCreateDraft, emptyDraft, readCreateDraft, writeCreateDraft, type CreateDraftSnapshot, type DraftAttachment } from '../src/create/draft';
import { validateVoiceFile } from '../src/create/voice';
import { enqueueMedia } from '../src/offline/outbox';
import { rememberAssignmentKey } from '../src/offline/sync';
import { newKey } from '../src/api';
import MapView, { Marker } from 'react-native-maps';
import { api } from '../src/api';
import { assignmentCopy } from '../src/copy.js';
import { geocodeAddress, readGps, reverseGeocodePlace } from '../src/location';
import { placeSummary, resolveMapsLinkInput } from '../src/mapsLink';
import { parseMajorToMinor } from '../src/money';
import { pendingBodiesMatch } from '../src/offline/logic';
import { beginOperation, clearPending, getPending, savePending, sendPending } from '../src/pending';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import type { Candidate } from '../src/types';
import { useAppBack } from '../src/navigation/useAppBack';
import { Button, Card, Choice, Header, MapCard, Screen, SearchField, SectionHeader, StickyAction, TextField } from '../src/ui';
import { EmployeeAvatar } from '../src/EmployeeAvatar';

type Pin = { lat: number; lng: number };

type Form = CreateDraftSnapshot;

const DEFAULT_REGION = { latitude: 25.2048, longitude: 55.2708, latitudeDelta: 0.08, longitudeDelta: 0.08 };

function pinOf(lat: number | null, lng: number | null): Pin | null {
  if (lat == null || lng == null) return null;
  return { lat, lng };
}

function stripUploadIds(body: unknown): unknown {
  if (!body || typeof body !== 'object') return body;
  const copy = { ...(body as Record<string, unknown>) };
  delete copy.intakeAttachmentIds;
  return copy;
}

export default function CreateRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const [form, setForm] = useState<Form>(emptyDraft());
  const [hydrated, setHydrated] = useState(false);
  const [draftWarning, setDraftWarning] = useState<string | null>(null);
  const editor = useRef<DescriptionEditorHandle>(null);
  const navigation = useNavigation();
  const formRef = useRef(form);
  formRef.current = form;
  const [placeQuery, setPlaceQuery] = useState('');
  const [destQuery, setDestQuery] = useState('');
  const [placeLink, setPlaceLink] = useState('');
  const [destLink, setDestLink] = useState('');
  const [linkBusy, setLinkBusy] = useState<'location' | 'destination' | null>(null);
  const [linkNotice, setLinkNotice] = useState('');
  const [showDestination, setShowDestination] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  const [showIneligible, setShowIneligible] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [recsError, setRecsError] = useState('');
  const [recsLoading, setRecsLoading] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const recommended = candidates.find(item => item.eligible);
  const selectedDriver = candidates.find(item => item.id === form.driverId) ?? recommended;
  const priceMinor = parseMajorToMinor(form.price);
  const locationReady = form.lat != null && form.lng != null;
  const canSubmit = Boolean(form.title.trim() && locationReady && priceMinor != null && priceMinor >= 0);

  useEffect(() => {
    readCreateDraft().then(async restored => {
      const attachments = [];
      for (const item of restored.draft.attachments) {
        if (item.kind === 'audio') {
          const checked = await validateVoiceFile(item.localUri).catch(() => ({ ok: false as const, size: item.byteSize, durationMs: item.durationMs ?? undefined, reason: 'This recording is incomplete or damaged. Record it again.' }));
          attachments.push({ ...item, recordingState: checked.ok ? 'finalized' as const : 'invalid' as const, error: checked.ok ? null : checked.reason, byteSize: checked.size, durationMs: checked.durationMs ?? item.durationMs });
        } else attachments.push(item);
      }
      setForm({ ...restored.draft, attachments });
      if (restored.draft.destLat != null && restored.draft.destLng != null) setShowDestination(true);
      setDraftWarning(restored.warning);
      setHydrated(true);
    }).catch(() => setHydrated(true));
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    writeCreateDraft(formRef.current).catch(() => setDraftWarning('The latest description changes could not be saved.'));
  }, [form, hydrated]);
  useEffect(() => {
    const unsub = navigation.addListener('beforeRemove', event => {
      event.preventDefault();
      editor.current?.flush().catch(() => undefined).finally(() => navigation.dispatch(event.data.action));
    });
    return unsub;
  }, [navigation]);

  useEffect(() => {
    if (!session.online || !session.workspace?.capabilities.assign || !form.title.trim() || !locationReady) {
      setCandidates([]);
      setRecsError(session.online ? '' : 'Live recommendation needs a connection.');
      return;
    }
    const handle = setTimeout(() => {
      setRecsLoading(true);
      setRecsError('');
      api<{ candidates: Candidate[] }>('/dispatch/recommendations/preview', {
        method: 'POST',
        body: {
          location: { address: form.address || undefined, lat: form.lat, lng: form.lng }
        }
      }).then(result => {
        const rows = result.data.candidates || [];
        setCandidates(rows);
        const first = rows.find(item => item.eligible);
        setForm(current => ({ ...current, driverId: current.driverId && rows.some(item => item.id === current.driverId && item.eligible) ? current.driverId : first?.id ?? '' }));
      }).catch(err => {
        setCandidates([]);
        setRecsError(err instanceof Error ? err.message : 'Could not load recommendations');
      }).finally(() => setRecsLoading(false));
    }, 350);
    return () => clearTimeout(handle);
  }, [session.online, session.workspace?.capabilities.assign, form.title, form.address, form.lat, form.lng, locationReady]);

  function patch(next: Partial<Form>) {
    setForm(current => ({ ...current, ...next }));
  }

  async function applyPin(lat: number, lng: number, target: 'location' | 'destination') {
    if (!isValidCoordinatePair(lat, lng)) {
      setError('Latitude must be between -90 and 90 and longitude between -180 and 180.');
      return;
    }
    if (target === 'location') patch({ lat, lng });
    else patch({ destLat: lat, destLng: lng });
    const address = await reverseGeocodePlace(lat, lng);
    if (!address) return;
    if (target === 'location') patch({ address });
    else patch({ destination: address });
  }

  async function applyMapsLink(raw: string, target: 'location' | 'destination') {
    setError('');
    setLinkNotice('');
    setLinkBusy(target);
    try {
      const found = await resolveMapsLinkInput(raw, session.online);
      await applyPin(found.lat, found.lng, target);
      setLinkNotice(target === 'location' ? 'Pickup pin updated from the Maps link.' : 'Destination pin updated from the Maps link.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This Maps link could not be used.');
    } finally {
      setLinkBusy(null);
    }
  }

  async function pasteMapsLink(target: 'location' | 'destination') {
    try {
      const Clipboard = await import('expo-clipboard');
      const text = (await Clipboard.getStringAsync()).trim();
      if (!text) {
        setError('The clipboard is empty. Copy a Google Maps or WhatsApp location link first.');
        return;
      }
      if (target === 'location') setPlaceLink(text);
      else setDestLink(text);
      await applyMapsLink(text, target);
    } catch {
      setError('The clipboard could not be read. Paste the link into the field instead.');
    }
  }

  async function searchPlace(target: 'location' | 'destination') {
    setError('');
    const query = target === 'location' ? placeQuery : destQuery;
    if (looksLikeMapsLink(query)) {
      await applyMapsLink(query, target);
      return;
    }
    try {
      const found = await geocodeAddress(query);
      if (!found) {
        setError('No matching place was found. Drop a pin on the map instead.');
        return;
      }
      await applyPin(found.lat, found.lng, target);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Place search failed');
    }
  }

  async function useCurrentLocation() {
    setError('');
    try {
      const fix = await readGps(true);
      if (!fix) return;
      await applyPin(fix.lat, fix.lng, 'location');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Current location is unavailable');
    }
  }

  function validate(intent: 'assign' | 'queue' | 'draft'): string | null {
    if (intent === 'draft') return null;
    if (!form.title.trim()) return 'Enter a service title.';
    if (looksLikeMapsLink(placeLink) && !locationReady) return 'Paste a valid Google Maps location link or drop a pin.';
    if (looksLikeMapsLink(placeQuery) && !locationReady) return 'That Maps link is not valid. Paste a Google Maps location link or drop a pin.';
    if (!locationReady) return 'Set a service location with a map pin.';
    const destReady = form.destLat != null && form.destLng != null;
    if ((looksLikeMapsLink(destLink) || looksLikeMapsLink(destQuery) || looksLikeMapsLink(form.destination)) && !destReady) {
      return 'That destination Maps link is not valid. Paste a Google Maps location link or drop a pin.';
    }
    if (priceMinor == null || priceMinor < 0) return 'Enter the agreed price.';
    if (intent === 'assign' && !selectedDriver?.id) return 'Choose an eligible driver to send an offer.';
    if (form.notesPlainLocal.length > ATTACHMENT_LIMITS.notesPlainMax) return 'Description cannot exceed 8,000 characters.';
    if (form.attachments.some(item => item.kind === 'audio' && item.recordingState !== 'finalized')) return 'Finish or remove incomplete voice notes before submitting.';
    if (form.attachments.some(item => item.error)) return 'Remove or replace invalid attachments before submitting.';
    return null;
  }

  function intakeBody(intent: 'assign' | 'queue' | 'draft') {
    const current = formRef.current;
    const currentPrice = parseMajorToMinor(current.price);
    const currentLocation = current.lat != null && current.lng != null;
    return {
      intent,
      title: current.title.trim() || undefined,
      customerName: current.customerName.trim() || undefined,
      contactPhone: current.contactPhone.trim() || undefined,
      agreedPriceMinor: currentPrice ?? undefined,
      location: currentLocation ? { address: current.address || undefined, lat: current.lat, lng: current.lng } : (current.address ? { address: current.address } : undefined),
      destination: current.destLat != null && current.destLng != null
        ? { address: current.destination || undefined, lat: current.destLat, lng: current.destLng }
        : (current.destination ? { address: current.destination } : undefined),
      notes: current.notesHtml || current.notes.trim() || undefined,
      notesFormat: 'html' as const,
      driverId: intent === 'assign' ? selectedDriver?.id : undefined,
      intakeClientUploadIds: current.attachments.map(item => item.clientUploadId)
    };
  }

  async function persistDraftNow() {
    const flushed = await editor.current?.flush();
    const next = {
      ...formRef.current,
      notesHtml: flushed?.html ?? formRef.current.notesHtml,
      notesPlainLocal: flushed?.plain ?? formRef.current.notesPlainLocal,
      notes: flushed?.plain ?? formRef.current.notes
    };
    await writeCreateDraft(next);
    setForm(next);
    return next;
  }

  async function queueIntakeMedia(parentKey: string, attachments: DraftAttachment[]) {
    for (const item of attachments) {
      await enqueueMedia({
        parentOpId: parentKey,
        category: 'service_intake',
        localUri: item.localUri,
        mime: item.mime,
        clientUploadId: item.clientUploadId,
        kind: item.kind,
        originalName: item.originalName,
        byteSize: item.byteSize,
        durationMs: item.durationMs,
        recordingState: item.recordingState ?? 'finalized'
      });
    }
  }

  async function submit(intent: 'assign' | 'queue' | 'draft') {
    const problem = validate(intent);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    setBusy(true);
    try {
      const current = await persistDraftNow();
      if (!session.online) {
        if (intent === 'draft') {
          await writeCreateDraft(current);
          setResult(assignmentCopy('local_draft'));
          return;
        }
        if (intent === 'assign') {
          setError(assignmentCopy('offline_assign'));
          return;
        }
        const body = intakeBody('queue');
        const existing = await getPending('intake');
        if (existing && !pendingBodiesMatch(stripUploadIds(existing.body), stripUploadIds(body))) {
          setError(assignmentCopy('stale_pending'));
          return;
        }
        const operation = existing ?? beginOperation({ kind: 'intake', path: '/services/intake', method: 'POST', body });
        const saved = await savePending(operation);
        if (!existing) {
          await queueIntakeMedia(saved.key, current.attachments);
        }
        setResult(assignmentCopy('queued_offline'));
        return;
      }

      const body = intakeBody(intent);
      const existing = await getPending('intake');
      if (existing && !pendingBodiesMatch(stripUploadIds(existing.body), stripUploadIds(body))) {
        setError(assignmentCopy('stale_pending'));
        return;
      }
      const operation = existing ?? beginOperation({ kind: 'intake', path: '/services/intake', method: 'POST', body });
      const saved = await savePending(operation);
      if (!existing) {
        await queueIntakeMedia(saved.key, current.attachments);
        if (intent === 'assign') await rememberAssignmentKey(saved.key, newKey());
      }
      const response = await sendPending<{ assignmentResult: string; serviceId: string }>(saved);
      setResult(assignmentCopy(response.assignmentResult, selectedDriver?.name));
      await clearCreateDraft();
      if (response.serviceId) router.replace(`/service/${response.serviceId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Result not confirmed. Checking the server.');
    } finally {
      setBusy(false);
    }
  }

  async function retryPending() {
    const existing = await getPending('intake');
    if (!existing) return;
    setBusy(true);
    setError('');
    try {
      const response = await sendPending<{ assignmentResult: string; serviceId: string }>(existing);
      setResult(assignmentCopy(response.assignmentResult, selectedDriver?.name));
      await clearCreateDraft();
      if (response.serviceId) router.replace(`/service/${response.serviceId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setBusy(false);
    }
  }

  async function discardPending() {
    const existing = await getPending('intake');
    if (existing) await clearPending(existing.id);
    setError('');
    setResult('Previous create discarded. You can submit the current form.');
  }

  const locationPin = pinOf(form.lat, form.lng);
  const destPin = pinOf(form.destLat, form.destLng);
  const eligible = candidates.filter(item => item.eligible);
  const ineligible = candidates.filter(item => item.eligible === false);

  return (
    <BootGate>
      <Screen
        hideFooterOnKeyboard
        footer={(
          <StickyAction>
            <Button
              label={selectedDriver?.name ? `Create and offer ${selectedDriver.name}` : 'Create and offer recommended driver'}
              onPress={() => submit('assign')}
              disabled={busy || !session.online || !session.workspace?.capabilities.assign || !canSubmit || !selectedDriver?.eligible}
              loading={busy}
            />
            <Button label="Create without assigning" tone="secondary" onPress={() => submit('queue')} disabled={busy || !canSubmit} />
            <Button label="Save draft" tone="secondary" onPress={() => submit('draft')} disabled={busy} />
          </StickyAction>
        )}
      >
        <Header title="Create service" onBack={goBack} />
        <Text style={type.meta}>Title, location, and agreed price are required to submit. A draft can be saved earlier.</Text>

        <SectionHeader title="Service" />
        <TextField label="Title" value={form.title} onChangeText={title => patch({ title })} autoFocus />
        {hydrated ? (
          <DescriptionEditor
            ref={editor}
            defaultHtml={form.notesHtml}
            warning={draftWarning}
            onSnapshot={async (html, plain) => {
              const next = { ...formRef.current, notesHtml: html, notesPlainLocal: plain, notes: plain, dirty: false, draftFlushFailed: false, draftRevision: formRef.current.draftRevision + 1 };
              await writeCreateDraft(next);
              setForm(next);
              setDraftWarning(null);
            }}
            onDirtyMarker={async plain => {
              const next = { ...formRef.current, notesPlainLocalFallback: plain, dirty: true };
              await writeCreateDraft(next);
              setForm(next);
            }}
            onFlushFailed={async plain => {
              const next = { ...formRef.current, draftFlushFailed: true, notesPlainLocalFallback: plain };
              await writeCreateDraft(next).catch(() => undefined);
              setDraftWarning('The latest description changes could not be saved.');
            }}
          />
        ) : null}
        <AttachmentTray
          attachments={form.attachments}
          onChange={attachments => patch({ attachments })}
          onError={setError}
        />
        <SectionHeader title="Customer and contact" />
        <TextField label="Customer" value={form.customerName} onChangeText={customerName => patch({ customerName })} />
        <TextField label="Customer phone number" value={form.contactPhone} onChangeText={contactPhone => patch({ contactPhone })} keyboardType="phone-pad" />

        <SectionHeader title="Service location" />
        <TextField
          label="Paste Google Maps / WhatsApp Location Link"
          value={placeLink}
          onChangeText={setPlaceLink}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Button label="Paste" tone="secondary" onPress={() => pasteMapsLink('location')} loading={linkBusy === 'location'} />
        <Button label="Use pasted link" tone="secondary" onPress={() => applyMapsLink(placeLink, 'location')} disabled={!placeLink.trim()} loading={linkBusy === 'location'} />
        {linkNotice ? <Text style={type.meta}>{linkNotice}</Text> : null}
        <SearchField value={placeQuery} onChangeText={setPlaceQuery} placeholder="Search place" />
        <Button label="Search place" tone="secondary" onPress={() => searchPlace('location')} />
        <MapCard>
          <MapView
            style={{ height: 220 }}
            initialRegion={locationPin ? { latitude: locationPin.lat, longitude: locationPin.lng, latitudeDelta: 0.04, longitudeDelta: 0.04 } : DEFAULT_REGION}
            region={locationPin ? { latitude: locationPin.lat, longitude: locationPin.lng, latitudeDelta: 0.04, longitudeDelta: 0.04 } : undefined}
            onPress={event => applyPin(event.nativeEvent.coordinate.latitude, event.nativeEvent.coordinate.longitude, 'location')}
          >
            {locationPin ? (
              <Marker
                coordinate={{ latitude: locationPin.lat, longitude: locationPin.lng }}
                draggable
                onDragEnd={event => applyPin(event.nativeEvent.coordinate.latitude, event.nativeEvent.coordinate.longitude, 'location')}
              />
            ) : null}
          </MapView>
        </MapCard>
        <Text style={type.meta}>{placeSummary(form.address, form.lat, form.lng, 'Tap the map, search, or paste a Maps link to set the pin.')}</Text>
        <Button label="Use current location" tone="secondary" onPress={useCurrentLocation} />
        <Button label={showDestination ? 'Hide destination' : 'Destination optional'} tone="secondary" onPress={() => setShowDestination(value => !value)} />
        {showDestination ? (
          <View style={{ gap: 8 }}>
            <TextField
              label="Paste Google Maps / WhatsApp Location Link"
              value={destLink}
              onChangeText={setDestLink}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Button label="Paste destination link" tone="secondary" onPress={() => pasteMapsLink('destination')} loading={linkBusy === 'destination'} />
            <Button label="Use pasted destination link" tone="secondary" onPress={() => applyMapsLink(destLink, 'destination')} disabled={!destLink.trim()} loading={linkBusy === 'destination'} />
            <SearchField value={destQuery} onChangeText={setDestQuery} placeholder="Search destination" />
            <Button label="Search destination" tone="secondary" onPress={() => searchPlace('destination')} />
            <MapCard>
              <MapView
                style={{ height: 180 }}
                initialRegion={destPin ? { latitude: destPin.lat, longitude: destPin.lng, latitudeDelta: 0.04, longitudeDelta: 0.04 } : DEFAULT_REGION}
                region={destPin ? { latitude: destPin.lat, longitude: destPin.lng, latitudeDelta: 0.04, longitudeDelta: 0.04 } : undefined}
                onPress={event => applyPin(event.nativeEvent.coordinate.latitude, event.nativeEvent.coordinate.longitude, 'destination')}
              >
                {destPin ? <Marker coordinate={{ latitude: destPin.lat, longitude: destPin.lng }} draggable onDragEnd={event => applyPin(event.nativeEvent.coordinate.latitude, event.nativeEvent.coordinate.longitude, 'destination')} /> : null}
              </MapView>
            </MapCard>
            <Text style={type.meta}>{placeSummary(form.destination, form.destLat, form.destLng, 'Destination is optional.')}</Text>
          </View>
        ) : null}

        <SectionHeader title="Agreed price" />
        <TextField label={`Amount${session.money.currency ? ` (${session.money.currency})` : ''}`} value={form.price} onChangeText={price => patch({ price })} keyboardType="decimal-pad" />

        <SectionHeader title="Recommended driver" />
        {!session.online ? <Text style={type.meta}>Live recommendation is hidden while offline. Assignment needs a connection.</Text> : null}
        {session.online && !session.workspace?.capabilities.assign ? <Text style={type.meta}>You can create the service. Assignment needs dispatch permission.</Text> : null}
        {recsLoading ? <Text style={type.meta}>Finding a driver…</Text> : null}
        {recsError ? <Text style={{ color: '#EA5455' }}>{recsError}</Text> : null}
        {recommended ? (
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <EmployeeAvatar name={recommended.name} photoAttachmentId={recommended.photoAttachmentId} />
              <Text style={type.section}>{recommended.name || recommended.id}</Text>
            </View>
            <Text style={type.body}>{recommended.explanation}</Text>
            <Text style={type.meta}>
              {recommended.checkedIn ? 'Checked in' : 'Not checked in'}
              {recommended.distanceUnknown ? ' · location unknown' : recommended.distanceKm != null ? ` · ${recommended.distanceKm.toFixed(1)} km` : ''}
              {` · ${recommended.liveServiceCount ?? 0} live`}
              {recommended.assignedToday != null ? ` · ${recommended.assignedToday} today` : ''}
            </Text>
          </Card>
        ) : session.online && locationReady && form.title.trim() && !recsLoading ? <Text style={type.meta}>No eligible driver is available right now.</Text> : null}
        {eligible.length > 1 ? <Button label={showOthers ? 'Hide other drivers' : 'Other eligible drivers'} tone="secondary" onPress={() => setShowOthers(value => !value)} /> : null}
        {showOthers ? eligible.filter(item => item.id !== recommended?.id).map(item => (
          <Choice
            key={item.id}
            label={`${item.name || item.id} · ${item.explanation}`}
            selected={form.driverId === item.id}
            onPress={() => patch({ driverId: item.id })}
          />
        )) : null}
        {ineligible.length ? <Button label={showIneligible ? 'Hide unavailable drivers' : 'Unavailable drivers'} tone="secondary" onPress={() => setShowIneligible(value => !value)} /> : null}
        {showIneligible ? ineligible.map(item => (
          <Text key={item.id} style={type.meta}>{item.name || item.id} · {item.excludedReason}</Text>
        )) : null}

        {error ? <Text style={{ color: '#EA5455' }}>{error}</Text> : null}
        {result ? <Text style={type.body}>{result}</Text> : null}
        {error === assignmentCopy('stale_pending') || result === assignmentCopy('queued_offline') ? (
          <Card>
            <Button label="Retry pending create" onPress={retryPending} disabled={!session.online || busy} />
            <Button label="Discard pending create" tone="secondary" onPress={discardPending} />
          </Card>
        ) : null}
      </Screen>
    </BootGate>
  );
}
