'use client'

import { useEffect } from 'react'

import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'

import 'leaflet/dist/leaflet.css'

import { locationProvider } from './locationProvider'

const markerIcon = L.icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41]
})

function Recenter({ lat, lng }) {
  const map = useMap()

  useEffect(() => {
    map.setView([lat, lng], map.getZoom() || 13)
  }, [lat, lng, map])

  return null
}

function ClickHandler({ onPick, disabled }) {
  useMapEvents({
    click(event) {
      if (disabled) return
      onPick(event.latlng.lat, event.latlng.lng)
    }
  })

  return null
}

export default function LocationMap({ center, pin, onPick, disabled, height = 280 }) {
  const provider = locationProvider()
  const lat = pin?.lat ?? center.lat
  const lng = pin?.lng ?? center.lng

  return (
    <div style={{ height, width: '100%' }} aria-label='Map'>
      <MapContainer center={[lat, lng]} zoom={13} scrollWheelZoom style={{ height: '100%', width: '100%' }}>
        <TileLayer attribution={provider.attribution} url={provider.tileUrl} />
        <Recenter lat={lat} lng={lng} />
        <ClickHandler onPick={onPick} disabled={disabled} />
        {pin ? (
          <Marker
            position={[pin.lat, pin.lng]}
            draggable={!disabled}
            icon={markerIcon}
            eventHandlers={{
              dragend(event) {
                const next = event.target.getLatLng()

                onPick(next.lat, next.lng)
              }
            }}
          />
        ) : null}
      </MapContainer>
    </div>
  )
}
