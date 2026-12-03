/**
 * Native (iOS/Android) map components.
 *
 * ZX70 build: these are backed by MapLibre (@maplibre/maplibre-react-native v10) instead of
 * @rnmapbox/maps. The Mapbox v11 renderer crashes the Getac ZX70's Intel GPU driver at start-up
 * (SIGSEGV in libGLES_intel8.so glGetAttribLocation on the MapboxRenderThread). MapLibre v10 keeps
 * the same component API (MapView, Camera, ShapeSource, layers, PointAnnotation, MarkerView...), so
 * every map screen keeps importing from here unchanged. The few differences are bridged below:
 *
 *  - Mapbox-hosted styles (mapbox://styles/...) need a Mapbox token and Mapbox's renderer, so they are
 *    translated to the free OpenFreeMap styles (no key; attribution is always shown, as its terms require).
 *  - rnmapbox's onCameraChanged is rebuilt from MapLibre's region events.
 *  - rnmapbox's animationMode "none" becomes an instant moveTo.
 *  - setAccessToken is a no-op: MapLibre needs no token.
 */
import * as MapLibreRN from '@maplibre/maplibre-react-native';
import React, { forwardRef, useCallback, useImperativeHandle, useRef } from 'react';

const OPENFREEMAP_STYLES = 'https://tiles.openfreemap.org/styles/';

/** Map any style the app or server asks for to one MapLibre can load without a Mapbox token. */
export const toMapLibreStyle = (styleURL?: string | null): string => {
  const value = typeof styleURL === 'string' ? styleURL.trim() : '';
  const lower = value.toLowerCase();

  // A plain https style that is not Mapbox-hosted (for example a MapLibre/OpenMapTiles style) loads as-is.
  if ((lower.startsWith('https://') || lower.startsWith('http://')) && !lower.includes('mapbox.com')) {
    return value;
  }
  if (lower.includes('dark') || lower.includes('night')) {
    return `${OPENFREEMAP_STYLES}dark`;
  }
  if (lower.includes('light')) {
    return `${OPENFREEMAP_STYLES}positron`;
  }
  // Streets, Outdoors, Navigation Day, Satellite (no free satellite source) and anything unknown.
  return `${OPENFREEMAP_STYLES}liberty`;
};

/** The rnmapbox camera-changed payload the app reads (properties.isUserInteraction and friends). */
export interface CameraChangedState {
  properties: {
    center: GeoJSON.Position;
    bounds: { ne: GeoJSON.Position; sw: GeoJSON.Position } | null;
    zoom: number;
    heading: number;
    pitch: number;
    isUserInteraction: boolean;
  };
  gestures: { isGestureActive: boolean };
}

type RegionFeature = GeoJSON.Feature<GeoJSON.Point, MapLibreRN.RegionPayload>;
type MapLibreMapViewProps = React.ComponentProps<typeof MapLibreRN.MapView>;

export interface MapViewProps extends Omit<MapLibreMapViewProps, 'mapStyle'> {
  /** rnmapbox name for the style; translated by toMapLibreStyle. */
  styleURL?: string;
  mapStyle?: string | object;
  onCameraChanged?: (state: CameraChangedState) => void;
  children?: React.ReactNode;
}

const toCameraState = (feature: RegionFeature, isGestureActive: boolean): CameraChangedState => {
  const props = feature?.properties;
  const bounds = props?.visibleBounds;
  return {
    properties: {
      center: feature?.geometry?.coordinates ?? [0, 0],
      bounds: bounds ? { ne: bounds[0], sw: bounds[1] } : null,
      zoom: props?.zoomLevel ?? 0,
      heading: props?.heading ?? 0,
      pitch: props?.pitch ?? 0,
      isUserInteraction: props?.isUserInteraction === true,
    },
    gestures: { isGestureActive },
  };
};

export const MapView = forwardRef<MapLibreRN.MapViewRef, MapViewProps>(function MapView(
  { styleURL, mapStyle, onCameraChanged, onRegionIsChanging, onRegionDidChange, attributionEnabled: _attributionEnabled, logoEnabled: _logoEnabled, children, ...rest },
  ref
) {
  const handleRegionIsChanging = useCallback(
    (feature: RegionFeature) => {
      onRegionIsChanging?.(feature);
      onCameraChanged?.(toCameraState(feature, feature?.properties?.isUserInteraction === true));
    },
    [onCameraChanged, onRegionIsChanging]
  );

  const handleRegionDidChange = useCallback(
    (feature: RegionFeature) => {
      onRegionDidChange?.(feature);
      onCameraChanged?.(toCameraState(feature, false));
    },
    [onCameraChanged, onRegionDidChange]
  );

  return React.createElement(
    MapLibreRN.MapView,
    {
      ...rest,
      ref,
      mapStyle: mapStyle ?? toMapLibreStyle(styleURL),
      // OpenFreeMap / OpenStreetMap require attribution, so it always shows; there is no Mapbox logo to show.
      attributionEnabled: true,
      logoEnabled: false,
      onRegionIsChanging: handleRegionIsChanging,
      onRegionDidChange: handleRegionDidChange,
    } as MapLibreMapViewProps,
    children
  );
});

type MapLibreCameraProps = React.ComponentProps<typeof MapLibreRN.Camera>;
type AppAnimationMode = MapLibreRN.CameraAnimationMode | 'none';
type AppCameraStop = Omit<MapLibreRN.CameraStop, 'animationMode'> & { animationMode?: AppAnimationMode };

export interface CameraProps extends Omit<MapLibreCameraProps, 'animationMode' | 'defaultSettings'> {
  animationMode?: AppAnimationMode;
  defaultSettings?: AppCameraStop;
}

/** rnmapbox accepts animationMode "none"; MapLibre's equivalent is an instant moveTo. */
const toMapLibreStop = <T extends { animationMode?: AppAnimationMode; animationDuration?: number }>(stop: T): Omit<T, 'animationMode'> & { animationMode?: MapLibreRN.CameraAnimationMode } => {
  if (stop?.animationMode === 'none') {
    return { ...stop, animationMode: 'moveTo', animationDuration: 0 };
  }
  return stop as Omit<T, 'animationMode'> & { animationMode?: MapLibreRN.CameraAnimationMode };
};

export const Camera = forwardRef<MapLibreRN.CameraRef, CameraProps>(function Camera(props, ref) {
  const innerRef = useRef<MapLibreRN.CameraRef>(null);

  useImperativeHandle(
    ref,
    () => ({
      setCamera: (config: AppCameraStop | MapLibreRN.CameraStop[]) => {
        const next = Array.isArray(config) ? config : toMapLibreStop(config);
        innerRef.current?.setCamera(next as MapLibreRN.CameraStop);
      },
      fitBounds: (...args: Parameters<MapLibreRN.CameraRef['fitBounds']>) => innerRef.current?.fitBounds(...args),
      flyTo: (...args: Parameters<MapLibreRN.CameraRef['flyTo']>) => innerRef.current?.flyTo(...args),
      moveTo: (...args: Parameters<MapLibreRN.CameraRef['moveTo']>) => innerRef.current?.moveTo(...args),
      zoomTo: (...args: Parameters<MapLibreRN.CameraRef['zoomTo']>) => innerRef.current?.zoomTo(...args),
    }),
    []
  );

  const { defaultSettings, ...rest } = props;
  const cameraProps = toMapLibreStop(rest) as MapLibreCameraProps;
  return React.createElement(MapLibreRN.Camera, {
    ...cameraProps,
    ref: innerRef,
    defaultSettings: defaultSettings ? (toMapLibreStop(defaultSettings) as MapLibreRN.CameraStop) : undefined,
  });
});

export const PointAnnotation = MapLibreRN.PointAnnotation;
export const UserLocation = MapLibreRN.UserLocation;
export const MarkerView = MapLibreRN.MarkerView;
export const ShapeSource = MapLibreRN.ShapeSource;
export const SymbolLayer = MapLibreRN.SymbolLayer;
export const CircleLayer = MapLibreRN.CircleLayer;
export const LineLayer = MapLibreRN.LineLayer;
export const FillLayer = MapLibreRN.FillLayer;
export const Images = MapLibreRN.Images;
export const Callout = MapLibreRN.Callout;
export const RasterLayer = MapLibreRN.RasterLayer;
export const RasterSource = MapLibreRN.RasterSource;
export const ImageSource = MapLibreRN.ImageSource;

/** The rnmapbox style constants the app references; MapView translates them with toMapLibreStyle. */
export const StyleURL = {
  Street: 'mapbox://styles/mapbox/streets-v12',
  Outdoors: 'mapbox://styles/mapbox/outdoors-v12',
  Light: 'mapbox://styles/mapbox/light-v11',
  Dark: 'mapbox://styles/mapbox/dark-v11',
  Satellite: 'mapbox://styles/mapbox/satellite-v9',
  SatelliteStreet: 'mapbox://styles/mapbox/satellite-streets-v12',
} as const;

export const UserTrackingMode = MapLibreRN.UserTrackingMode;

/** MapLibre loads OpenFreeMap without a token; kept so token-handling code keeps working. */
export const setAccessToken = (_token: string | null): Promise<string | null> => Promise.resolve(_token);

export type { CameraRef as MapboxCameraRef } from '@maplibre/maplibre-react-native';

const MapboxExports = {
  MapView,
  Camera,
  PointAnnotation,
  UserLocation,
  MarkerView,
  ShapeSource,
  SymbolLayer,
  CircleLayer,
  LineLayer,
  FillLayer,
  Images,
  Callout,
  RasterLayer,
  RasterSource,
  ImageSource,
  StyleURL,
  UserTrackingMode,
  setAccessToken,
};

export default MapboxExports;
