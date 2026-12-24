import React, {
  createContext,
  useContext,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useLocalStorage } from '@mantine/hooks';
import {
  applyMapAction,
  DEFAULT_CENTER,
  MAX_MARKERS,
  type MapAction,
  type MapCenter,
  type MapMarker,
} from '@/lib/map-tools';
import { decodeMapState, MAP_LINK_PARAM } from '@/lib/map-link';

export type { MapCenter, MapMarker };

type MapContextType = {
  center: MapCenter;
  markers: MapMarker[];
  /**
   * Where a tool call last asked the map to go. The map component animates to it;
   * `id` changes on every request so the same place can be asked for twice.
   */
  target: (MapCenter & { id: number }) | null;
  /** How many markers tool calls have added since the last `update_map`. */
  addedSinceTarget: number;
  setCenter: (center: MapCenter) => void;
  applyAction: (action: MapAction) => void;
  clearMarkers: () => void;
};

const MapContext = createContext<MapContextType>({
  center: DEFAULT_CENTER,
  markers: [],
  target: null,
  addedSinceTarget: 0,
  setCenter: () => {},
  applyAction: () => {},
  clearMarkers: () => {},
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

  const [target, setTarget] = useState<MapContextType['target']>(null);
  const [addedSinceTarget, setAddedSinceTarget] = useState(0);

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
      if (action.type === 'update_map') {
        // Not applied to `center` here: the map component animates to the target and
        // reports the camera back through `setCenter` as it moves.
        setTarget((prev) => ({ ...action.center, id: (prev?.id ?? 0) + 1 }));
        setAddedSinceTarget(0);
      } else {
        setAddedSinceTarget((count) => Math.min(count + 1, MAX_MARKERS));
        setMarkers(
          (prev) => applyMapAction({ center: DEFAULT_CENTER, markers: prev }, action).markers
        );
      }
    },
    [setMarkers]
  );

  const clearMarkers = useCallback(() => {
    setMarkers([]);
    setAddedSinceTarget(0);
  }, [setMarkers]);

  const value = useMemo(
    () => ({
      center,
      markers,
      target,
      addedSinceTarget,
      setCenter,
      applyAction,
      clearMarkers,
    }),
    [center, markers, target, addedSinceTarget, setCenter, applyAction, clearMarkers]
  );

  return <MapContext.Provider value={value}>{children}</MapContext.Provider>;
};

export const useMap = () => useContext(MapContext);

export default MapContext;
