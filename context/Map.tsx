import React, { createContext, useContext, ReactNode, useCallback, useEffect } from 'react';
import { useLocalStorage } from '@mantine/hooks';
import {
  applyMapAction,
  DEFAULT_CENTER,
  type MapAction,
  type MapCenter,
  type MapMarker,
} from '@/lib/map-tools';
import { decodeMapState, MAP_LINK_PARAM } from '@/lib/map-link';

export type { MapCenter, MapMarker };

type MapContextType = {
  center: MapCenter;
  markers: MapMarker[];
  setCenter: (center: MapCenter) => void;
  applyAction: (action: MapAction) => void;
};

const MapContext = createContext<MapContextType>({
  center: DEFAULT_CENTER,
  markers: [],
  setCenter: () => {},
  applyAction: () => {},
});

export const MapProvider = ({ children }: { children: ReactNode }) => {
  const [center, setCenter] = useLocalStorage<MapCenter>({
    key: 'mapCenter',
    defaultValue: DEFAULT_CENTER,
  });
  const [markers, setMarkers] = useLocalStorage<MapMarker[]>({
    key: 'mapMarkers',
    defaultValue: [],
  });

  // A `?map=` link (see lib/map-link.ts) replaces whatever was saved locally.
  useEffect(() => {
    const encoded = new URLSearchParams(window.location.search).get(MAP_LINK_PARAM);
    const linked = encoded ? decodeMapState(encoded) : null;
    if (linked) {
      setCenter(linked.center);
      setMarkers(linked.markers);
    }
  }, [setCenter, setMarkers]);

  const applyAction = useCallback(
    (action: MapAction) => {
      // The center and the markers are stored separately, so run the shared reducer
      // on each half. An action only ever changes one of them.
      if (action.type === 'update_map') {
        setCenter((prev) => applyMapAction({ center: prev, markers: [] }, action).center);
      } else {
        setMarkers(
          (prev) => applyMapAction({ center: DEFAULT_CENTER, markers: prev }, action).markers
        );
      }
    },
    [setCenter, setMarkers]
  );

  return (
    <MapContext.Provider value={{ center, markers, setCenter, applyAction }}>
      {children}
    </MapContext.Provider>
  );
};

export const useMap = () => useContext(MapContext);

export default MapContext;
