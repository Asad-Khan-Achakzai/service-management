'use client'

import { useEffect, useMemo, useRef } from 'react'

import { CircleMarker, MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from 'react-leaflet'
import L from 'leaflet'

import 'leaflet/dist/leaflet.css'

import { locationProvider } from './create/locationProvider'

const pickupIcon = L.divIcon({
  className: '',
  html: '<span style="display:block;width:14px;height:14px;border-radius:50%;background:#00CFE8;border:2px solid #fff;box-shadow:0 0 0 1px #00CFE8"></span>',
  iconSize: [14, 14],
  iconAnchor: [7, 7]
})

const destinationIcon = L.divIcon({
  className: '',
  html: '<span style="display:block;width:14px;height:14px;border-radius:50%;background:#FF9F43;border:2px solid #fff;box-shadow:0 0 0 1px #FF9F43"></span>',
  iconSize: [14, 14],
  iconAnchor: [7, 7]
})

function clusterPoints(points) {
  if (points.length < 2) return points
  const lats = points.map(point => point[0]).sort((a, b) => a - b)
  const lngs = points.map(point => point[1]).sort((a, b) => a - b)
  const latSpan = lats[lats.length - 1] - lats[0]
  const lngSpan = lngs[lngs.length - 1] - lngs[0]
  if (latSpan < 8 && lngSpan < 8) return points
  const midLat = lats[Math.floor(lats.length / 2)]
  const midLng = lngs[Math.floor(lngs.length / 2)]
  const local = points.filter(point => Math.abs(point[0] - midLat) < 2 && Math.abs(point[1] - midLng) < 2)
  return local.length ? local : points
}

function FitBounds({ points, fitKey }) {
  const map = useMap()
  const lastFitKey = useRef(null)

  useEffect(() => {
    map.invalidateSize()
  }, [map])

  useEffect(() => {
    if (!points.length) return
    if (lastFitKey.current === fitKey) return
    lastFitKey.current = fitKey
    const fitted = clusterPoints(points)
    if (fitted.length === 1) {
      map.setView(fitted[0], Math.max(map.getZoom() || 13, 13))
      return
    }
    map.fitBounds(fitted, { padding: [36, 36], maxZoom: 15 })
  }, [map, points, fitKey])

  return null
}

function driverColor(row, selected) {
  if (selected) return '#7367F0'
  if (row.freshness === 'offline' || row.interrupted) return '#EA5455'
  if (row.freshness === 'stale') return '#FF9F43'
  if (row.workState === 'en_route') return '#00CFE8'
  if (row.workState === 'arrived') return '#28C76F'
  return '#7367F0'
}

export default function PresenceMap({ drivers, selectedId, onSelect, trailSegments = [], servicePins, fitKey }) {
  const provider = locationProvider()
  const points = useMemo(() => {
    const coords = []
    const selected = drivers.find(row => row.driverId === selectedId)
    if (selected?.location) {
      coords.push([selected.location.lat, selected.location.lng])
      for (const pin of servicePins) coords.push([pin.lat, pin.lng])
      for (const segment of trailSegments) {
        for (const point of segment) coords.push(point)
      }
      return coords
    }
    for (const row of drivers) {
      if (row.location) coords.push([row.location.lat, row.location.lng])
    }
    for (const pin of servicePins) coords.push([pin.lat, pin.lng])
    return coords
  }, [drivers, selectedId, servicePins, trailSegments])

  const center = points[0] || [25.2048, 55.2708]

  return (
    <div style={{ height: '100%', minHeight: 420, width: '100%' }} aria-label='Live tracking map'>
      <MapContainer center={center} zoom={12} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
        <TileLayer attribution={provider.attribution} url={provider.tileUrl} />
        <FitBounds points={points} fitKey={fitKey} />
        {drivers.map(row => row.location ? (
          <CircleMarker
            key={row.driverId}
            center={[row.location.lat, row.location.lng]}
            radius={selectedId === row.driverId ? 12 : 9}
            pathOptions={{ color: '#fff', weight: 2, fillColor: driverColor(row, selectedId === row.driverId), fillOpacity: 0.95 }}
            eventHandlers={{ click: () => onSelect(row.driverId) }}
          >
            <Popup>
              <strong>{row.name}</strong>
              <div>{row.workState}</div>
            </Popup>
          </CircleMarker>
        ) : null)}
        {servicePins.map(pin => (
          <Marker key={pin.id} position={[pin.lat, pin.lng]} icon={pin.kind === 'destination' ? destinationIcon : pickupIcon}>
            <Popup>{pin.label}</Popup>
          </Marker>
        ))}
        {trailSegments.map((segment, index) => (
          <Polyline key={`trail-${index}`} positions={segment} pathOptions={{ color: '#7367F0', weight: 4, opacity: 0.85 }} />
        ))}
      </MapContainer>
    </div>
  )
}
