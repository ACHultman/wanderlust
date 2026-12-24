import 'mapbox-gl/dist/mapbox-gl.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Mapbox, { Marker, NavigationControl, type MapRef } from 'react-map-gl/mapbox';
import mapboxgl from 'mapbox-gl';
import { useComputedColorScheme } from '@mantine/core';
import classes from './Map.module.css';
import { useMap, type MapMarker } from '@/context/Map';

const STYLES = {
  light: 'mapbox://styles/mapbox/streets-v11',
  dark: 'mapbox://styles/mapbox/dark-v11',
};

/** Room for a marker pin above its point, and for the zoom buttons on the right. */
const FIT_PADDING = { top: 56, bottom: 24, left: 28, right: 72 };

/**
 * Whether every marker would be inside the padded viewport of a `width` x `height`
 * map centered on `view`. Works on the destination of an animation, which the map
 * itself cannot answer until it gets there.
 */
function allVisibleAt(
  view: { longitude: number; latitude: number; zoom: number },
  markers: MapMarker[],
  width: number,
  height: number
): boolean {
  const worldSize = 512 * 2 ** view.zoom;
  const centre = mapboxgl.MercatorCoordinate.fromLngLat([view.longitude, view.latitude]);

  return markers.every((marker) => {
    const point = mapboxgl.MercatorCoordinate.fromLngLat([
      marker.location.lng,
      marker.location.lat,
    ]);
    const dx = (point.x - centre.x) * worldSize;
    const dy = (point.y - centre.y) * worldSize;
    return (
      dx >= -(width / 2 - FIT_PADDING.left) &&
      dx <= width / 2 - FIT_PADDING.right &&
      dy >= -(height / 2 - FIT_PADDING.top) &&
      dy <= height / 2 - FIT_PADDING.bottom
    );
  });
}

function LabelledMarker({ marker }: { marker: MapMarker }) {
  // The label comes from the model (or from a shared link), so it goes in as text,
  // never as HTML.
  const popup = useMemo(() => {
    const label = document.createElement('p');
    label.className = classes.popupLabel;
    label.textContent = marker.label;
    return new mapboxgl.Popup({ offset: 28, maxWidth: '240px' }).setDOMContent(label);
  }, [marker.label]);

  // Mapbox makes a marker with a popup focusable and toggles it on Enter and Space.
  // It names every one "Map marker", so give each its own name.
  const name = useCallback(
    (instance: mapboxgl.Marker | null) => {
      instance?.getElement().setAttribute('aria-label', `Map marker: ${marker.label}`);
    },
    [marker.label]
  );

  return (
    <Marker
      ref={name}
      latitude={marker.location.lat}
      longitude={marker.location.lng}
      color="#e8590c"
      popup={popup}
    />
  );
}

function Map() {
  const { center, markers, target, addedSinceTarget, setCenter } = useMap();
  const colorScheme = useComputedColorScheme('light');
  const mapRef = useRef<MapRef>(null);
  const [loaded, setLoaded] = useState(false);
  const handled = useRef(0);

  // A tool call asked for a new view. Fly there if the map is up; otherwise just
  // record the new center so the state is right when it does come up.
  useEffect(() => {
    if (!target || target.id === handled.current) {
      return;
    }
    handled.current = target.id;
    const { longitude, latitude, zoom } = target;
    const map = loaded ? mapRef.current : null;

    if (map) {
      // Without `essential`, Mapbox jumps instead of animating when the visitor has
      // asked their system for reduced motion.
      map.flyTo({ center: [longitude, latitude], zoom, duration: 2200 });
    } else {
      setCenter({ longitude, latitude, zoom });
    }
  }, [target, loaded, setCenter]);

  // The model picks one center and zoom without knowing how big this map is. On a
  // phone, markers it just placed can land off screen. Once they stop arriving, check
  // the view the map is heading for, and only if a new marker would be out of sight,
  // go to the view that holds them all instead (never closer than the model asked).
  useEffect(() => {
    const map = loaded ? mapRef.current : null;
    if (!map || addedSinceTarget === 0) {
      return undefined;
    }

    const timer = setTimeout(() => {
      const fresh = markers.slice(-addedSinceTarget);
      const { clientWidth: width, clientHeight: height } = map.getContainer();
      const heading =
        map.isMoving() && target
          ? target
          : { longitude: map.getCenter().lng, latitude: map.getCenter().lat, zoom: map.getZoom() };

      if (fresh.length === 0 || allVisibleAt(heading, fresh, width, height)) {
        return;
      }

      const bounds = new mapboxgl.LngLatBounds();
      fresh.forEach((marker) => bounds.extend([marker.location.lng, marker.location.lat]));
      const camera = map.cameraForBounds(bounds, { padding: FIT_PADDING, maxZoom: heading.zoom });
      if (camera) {
        map.flyTo({ ...camera, duration: 1400 });
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [markers, addedSinceTarget, target, loaded]);

  return (
    <section className={classes.box} data-testid="map">
      <Mapbox
        ref={mapRef}
        {...center}
        onMove={(evt) =>
          setCenter({
            longitude: evt.viewState.longitude,
            latitude: evt.viewState.latitude,
            zoom: evt.viewState.zoom,
          })
        }
        onLoad={() => setLoaded(true)}
        mapboxAccessToken={process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN}
        mapStyle={STYLES[colorScheme]}
        style={{ width: '100%', height: '100%' }}
        reuseMaps
      >
        <NavigationControl />
        {markers?.map((marker, index) => (
          <LabelledMarker key={`${index}:${marker.label}`} marker={marker} />
        ))}
      </Mapbox>
    </section>
  );
}

export default Map;
