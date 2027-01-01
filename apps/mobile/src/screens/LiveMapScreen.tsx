import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Text, View } from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import { api } from '../api';
import { locationPermissionState, type LocationState } from '../location';
import { useAppBack } from '../navigation/useAppBack';
import { keys } from '../query';
import { hasPermission } from '../role';
import { useSession } from '../session';
import { type } from '../theme';
import { Button, Card, EmptyState, ErrorState, Header, ListRow, LoadingState, MapCard, Screen } from '../ui';

type ActiveService = {
  id: string;
  reference?: string;
  status?: string;
  location?: { coordinates?: number[] } | null;
  destination?: { coordinates?: number[] } | null;
};

type PresenceRow = {
  driverId: string;
  name?: string;
  status: string;
  live: boolean;
  workState?: string;
  freshness?: string;
  interrupted?: boolean;
  deviceHealth?: string | null;
  serverHealth?: string | null;
  activeServices?: ActiveService[];
  location: { lng: number; lat: number; accuracy?: number | null; recordedAt?: string | null } | null;
  lastHeartbeatAt?: string | null;
};

type HistoryPoint = { coordinates: number[]; accuracy?: number | null; recordedAt: string };

function locationCopy(state: LocationState | null): string {
  if (state === 'denied') return 'Location permission is denied. Driver pins still load from the server.';
  if (state === 'services-disabled') return 'Location services are off on this device.';
  if (state === 'undetermined') return 'Location permission has not been requested yet.';
  if (state === 'unavailable') return 'A location fix is unavailable.';
  return 'Only drivers on an accepted active service are shown.';
}

function freshnessLabel(row: PresenceRow): string {
  if (row.interrupted) return 'Interrupted';
  if (row.freshness === 'live') return 'Live';
  if (row.freshness === 'stale') return 'Stale location';
  if (row.freshness === 'offline') return 'Offline';
  if (row.freshness === 'no_location' || !row.location) return 'No location recorded';
  return row.live ? 'Live' : 'Not live';
}

function placePoint(place?: { coordinates?: number[] } | null): { latitude: number; longitude: number } | null {
  const coords = place?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const latitude = coords[1]!;
  const longitude = coords[0]!;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

function trailSegments(points: HistoryPoint[]): { latitude: number; longitude: number }[][] {
  const segments: { latitude: number; longitude: number }[][] = [];
  let current: { latitude: number; longitude: number; recordedAt: string }[] = [];
  for (const row of points) {
    const latitude = row.coordinates[1]!;
    const longitude = row.coordinates[0]!;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    const previous = current[current.length - 1];
    if (previous && new Date(row.recordedAt).getTime() - new Date(previous.recordedAt).getTime() > 120_000) {
      if (current.length > 1) segments.push(current.map(item => ({ latitude: item.latitude, longitude: item.longitude })));
      current = [];
    }
    current.push({ latitude, longitude, recordedAt: row.recordedAt });
  }
  if (current.length > 1) segments.push(current.map(item => ({ latitude: item.latitude, longitude: item.longitude })));
  return segments;
}

export function LiveMapScreen({ embedded }: { embedded?: boolean }) {
  const session = useSession();
  const goBack = useAppBack();
  const [selected, setSelected] = useState<string | null>(null);
  const [locationState, setLocationState] = useState<LocationState | null>(null);
  const allowed = hasPermission(session.workspace, 'tracking.view');
  const presence = useQuery({
    queryKey: keys.presence,
    enabled: allowed,
    refetchInterval: 15_000,
    queryFn: async () => (await api<PresenceRow[]>('/presence')).data
  });
  const selectedRow = (presence.data ?? []).find(row => row.driverId === selected) ?? null;
  const historyServiceId = selectedRow?.activeServices?.[0]?.id ?? '';
  const history = useQuery({
    queryKey: [...keys.locations(selected ?? ''), historyServiceId],
    enabled: Boolean(selected && historyServiceId && hasPermission(session.workspace, 'tracking.history')),
    queryFn: async () => (await api<HistoryPoint[]>(`/drivers/${selected}/locations?serviceId=${encodeURIComponent(historyServiceId)}`)).data
  });

  useEffect(() => {
    locationPermissionState().then(setLocationState).catch(() => setLocationState('unavailable'));
  }, []);

  const rows = presence.data ?? [];
  const points = useMemo(() => rows.filter(row => row.location), [rows]);
  const servicePins = (selectedRow?.activeServices ?? rows.flatMap(row => row.activeServices ?? [])).flatMap(service => {
    const pins: { id: string; title: string; status?: string; coordinate: { latitude: number; longitude: number }; color: string }[] = [];
    const pickup = placePoint(service.location);
    const destination = placePoint(service.destination);
    if (pickup) pins.push({ id: `${service.id}-pickup`, title: `${service.reference || 'Service'} pickup`, status: service.status, coordinate: pickup, color: '#00CFE8' });
    if (destination) pins.push({ id: `${service.id}-destination`, title: `${service.reference || 'Service'} destination`, status: service.status, coordinate: destination, color: '#FF9F43' });
    return pins;
  });
  const segments = trailSegments(history.data ?? []);
  const region = points[0]?.location
    ? { latitude: points[0].location.lat, longitude: points[0].location.lng, latitudeDelta: 0.2, longitudeDelta: 0.2 }
    : { latitude: 25.2048, longitude: 55.2708, latitudeDelta: 0.4, longitudeDelta: 0.4 };

  return (
    <Screen>
      <Header title="Live map" subtitle={locationCopy(locationState)} onBack={embedded ? undefined : goBack} />
      {!allowed ? <EmptyState title="Tracking is not available" body="This account does not have tracking.view." /> : null}
      {presence.isLoading ? <LoadingState /> : null}
      {presence.error ? <ErrorState message={presence.error instanceof Error ? presence.error.message : 'Could not load presence'} onRetry={() => presence.refetch()} /> : null}
      {allowed && !presence.isLoading && rows.length === 0 ? <EmptyState title="No active services" body="Drivers appear here only while an accepted service is in progress." /> : null}
      {allowed ? (
        <MapCard>
          <MapView style={{ height: 280 }} initialRegion={region}>
            {points.map(row => (
              <Marker
                key={row.driverId}
                coordinate={{ latitude: row.location!.lat, longitude: row.location!.lng }}
                title={row.name || row.driverId}
                description={`${row.workState || row.status} · ${freshnessLabel(row)}`}
                onPress={() => setSelected(row.driverId)}
              />
            ))}
            {servicePins.map(pin => (
              <Marker
                key={pin.id}
                pinColor={pin.color}
                coordinate={pin.coordinate}
                title={pin.title}
                description={pin.status}
              />
            ))}
            {segments.map((segment, index) => (
              <Polyline key={`trail-${index}`} coordinates={segment} strokeColor="#7367F0" strokeWidth={3} />
            ))}
          </MapView>
        </MapCard>
      ) : null}
      {rows.map(row => (
        <ListRow
          key={row.driverId}
          title={row.name || row.driverId}
          subtitle={`${row.activeServices?.[0]?.reference || 'Active service'} · ${row.workState || row.status}`}
          meta={`${freshnessLabel(row)}${row.location?.accuracy != null ? ` · ${Math.round(row.location.accuracy)} m` : ''}${row.deviceHealth ? ` · ${row.deviceHealth}` : ''}`}
          onPress={() => {
            setSelected(row.driverId);
            router.push(`/driver/${row.driverId}`);
          }}
        />
      ))}
      {selectedRow ? (
        <Card>
          <Text style={type.section}>{selectedRow.name || 'Selected driver'}</Text>
          <Text style={type.meta}>{freshnessLabel(selectedRow)}</Text>
          <Text style={type.meta}>Device: {selectedRow.deviceHealth || 'Not reported'}</Text>
          <Text style={type.meta}>Server: {selectedRow.serverHealth || 'ok'}</Text>
          <Text style={type.meta}>{(history.data ?? []).length} recorded points for the selected service</Text>
        </Card>
      ) : null}
      <Button label="Refresh" tone="secondary" onPress={() => presence.refetch()} />
      <View />
    </Screen>
  );
}
