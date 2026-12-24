import 'mapbox-gl/dist/mapbox-gl.css';
import React, { useMemo } from 'react';
import Mapbox, { Marker, NavigationControl } from 'react-map-gl/mapbox';
import mapboxgl from 'mapbox-gl';
import { Box } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import classes from './Map.module.css';
import { useMap, type MapMarker } from '@/context/Map';
import { cssHalfMainSize, cssMainSize } from '@/theme';

function LabelledMarker({ marker }: { marker: MapMarker }) {
  // The label comes from the model (or from a shared link), so it goes in as text,
  // never as HTML.
  const popup = useMemo(() => {
    const heading = document.createElement('h2');
    heading.textContent = marker.label;
    return new mapboxgl.Popup().setDOMContent(heading);
  }, [marker.label]);

  return <Marker latitude={marker.location.lat} longitude={marker.location.lng} popup={popup} />;
}

function Map() {
  const sm = useMediaQuery('(max-width: 48em)');
  const { center, markers, setCenter } = useMap();

  return (
    <Box className={classes.box}>
      <Mapbox
        {...center}
        onMove={(evt) =>
          setCenter({
            longitude: evt.viewState.longitude,
            latitude: evt.viewState.latitude,
            zoom: evt.viewState.zoom,
          })
        }
        mapboxAccessToken={process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN}
        mapStyle="mapbox://styles/mapbox/streets-v11"
        style={{ width: '100%', height: sm ? cssHalfMainSize : cssMainSize }}
        reuseMaps
      >
        <NavigationControl />
        {markers?.map((marker, index) => (
          <LabelledMarker key={index} marker={marker} />
        ))}
      </Mapbox>
    </Box>
  );
}

export default Map;
