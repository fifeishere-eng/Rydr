import { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MOCK_TRANSIT_ENV } from '../../../lib/mock-data';

export interface MapLayerVisibility {
  stops: boolean;
  routes: boolean;
  incidents: boolean;
  demoVehicles: boolean;
}

export interface TopologyData {
  stops: Array<{ id: string; name: string; lat: number; lng: number }>;
  edges: Array<{ id: string; mode: string; coordinates: number[][] }>;
  incidents: Array<{ id: string; title: string; lat: number; lng: number; severity: string }>;
}

interface OperationsMapProps {
  layers?: MapLayerVisibility;
  topology?: TopologyData | null;
}

const DEFAULT_LAYERS: MapLayerVisibility = {
  stops: true,
  routes: true,
  incidents: true,
  demoVehicles: false,
};

export function OperationsMap({ layers = DEFAULT_LAYERS, topology = null }: OperationsMapProps) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const loadedRef = useRef(false);

  const applyLayerVisibility = (vis: MapLayerVisibility) => {
    const m = map.current;
    if (!m || !loadedRef.current) return;
    const mapping: Array<[string, boolean]> = [
      ['rydr-routes-line', vis.routes],
      ['rydr-stops-circle', vis.stops],
      ['rydr-incidents-circle', vis.incidents],
      ['rydr-demo-vehicles-circle', vis.demoVehicles],
    ];
    for (const [layerId, visible] of mapping) {
      if (m.getLayer(layerId)) {
        m.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
      }
    }
  };

  useEffect(() => {
    if (map.current || !mapContainer.current) return;

    map.current = new maplibregl.Map({
      container: mapContainer.current,
      style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
      center: [3.3792, 6.5244], // Lagos, Nigeria
      zoom: 11.2,
      attributionControl: false,
    });

    map.current.on('load', () => {
      loadedRef.current = true;
      const m = map.current;
      if (!m) return;

      const stopsList =
        topology && topology.stops.length > 0
          ? topology.stops
          : MOCK_TRANSIT_ENV.stops.map((s) => ({ id: s.id, name: s.name, lat: s.lat, lng: s.lng }));

      const routeFeatures =
        topology && topology.edges.length > 0
          ? topology.edges.map((e) => ({
              type: 'Feature' as const,
              properties: { id: e.id, mode: e.mode },
              geometry: { type: 'LineString' as const, coordinates: e.coordinates },
            }))
          : [
              {
                type: 'Feature' as const,
                properties: { id: 'demo-route', mode: 'brt' },
                geometry: {
                  type: 'LineString' as const,
                  coordinates: MOCK_TRANSIT_ENV.stops.map((s) => [s.lng, s.lat]),
                },
              },
            ];

      const incidentFeatures =
        topology && topology.incidents.length > 0
          ? topology.incidents.map((inc) => ({
              type: 'Feature' as const,
              properties: { id: inc.id, title: inc.title, severity: inc.severity },
              geometry: { type: 'Point' as const, coordinates: [inc.lng, inc.lat] },
            }))
          : [
              {
                type: 'Feature' as const,
                properties: { id: 'demo-inc', title: MOCK_TRANSIT_ENV.incidents[0].title, severity: 'High' },
                geometry: { type: 'Point' as const, coordinates: [3.395, 6.495] },
              },
            ];

      m.addSource('rydr-routes', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: routeFeatures },
      });
      m.addLayer({
        id: 'rydr-routes-line',
        type: 'line',
        source: 'rydr-routes',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#0F9D68', 'line-width': 3.5, 'line-opacity': 0.78 },
      });

      m.addSource('rydr-stops', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: stopsList.map((s) => ({
            type: 'Feature' as const,
            properties: { id: s.id, name: s.name },
            geometry: { type: 'Point' as const, coordinates: [s.lng, s.lat] },
          })),
        },
      });
      m.addLayer({
        id: 'rydr-stops-circle',
        type: 'circle',
        source: 'rydr-stops',
        paint: {
          'circle-radius': 6,
          'circle-color': '#38BDF8',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#0B1815',
        },
      });

      m.addSource('rydr-incidents', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: incidentFeatures },
      });
      m.addLayer({
        id: 'rydr-incidents-circle',
        type: 'circle',
        source: 'rydr-incidents',
        paint: {
          'circle-radius': 9,
          'circle-color': '#F59E0B',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#FFFFFF',
        },
      });

      m.addSource('rydr-demo-vehicles', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: MOCK_TRANSIT_ENV.vehicles.map((v) => ({
            type: 'Feature' as const,
            properties: { id: v.id, routeId: v.routeId },
            geometry: { type: 'Point' as const, coordinates: [v.lng, v.lat] },
          })),
        },
      });
      m.addLayer({
        id: 'rydr-demo-vehicles-circle',
        type: 'circle',
        source: 'rydr-demo-vehicles',
        paint: {
          'circle-radius': 7,
          'circle-color': '#10B981',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#FFFFFF',
        },
      });

      applyLayerVisibility(layers);
    });

    return () => {
      loadedRef.current = false;
      map.current?.remove();
      map.current = null;
    };
  }, [topology]);

  useEffect(() => {
    applyLayerVisibility(layers);
  }, [layers]);

  return <div ref={mapContainer} className="w-full h-full rounded-xl overflow-hidden border border-white/10" />;
}
