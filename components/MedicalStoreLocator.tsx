import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMapView,
  Pin,
  useAdvancedMarkerRef,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { askMapsPharmacyAssistant } from '../services/geminiService.ts';
import { GroundingLink } from '../types.ts';

interface MedicalStoreLocatorProps {
  onBack: () => void;
  initialMedicineName?: string | null;
}

interface PharmacyPlace {
  id: string;
  displayName: string;
  formattedAddress: string;
  location: { lat: number; lng: number };
  businessStatus?: string;
  isOpenNow?: boolean | null;
  rating?: number | null;
  userRatingCount?: number | null;
  nationalPhoneNumber?: string | null;
  googleMapsURI?: string | null;
  attributions?: Array<{ provider?: string; providerURI?: string }>;
  distanceMeters?: number;
}

type FilterTab = 'all' | 'open_now' | 'emergency';
type TravelModeType = 'DRIVING' | 'WALKING';

const DEFAULT_CENTER = { lat: 28.6139, lng: 77.209 }; // New Delhi default fallback if geolocation denied

function isQuotaError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null
      ? JSON.stringify(err)
      : String(err);
  const lower = msg.toLowerCase();
  return (
    lower.includes('over_query_limit') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('429')
  );
}

function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
}

const StoreMarkerWithWindow: React.FC<{
  store: PharmacyPlace;
  isSelected: boolean;
  onSelect: () => void;
  onCloseWindow: () => void;
  onRoute: () => void;
}> = ({ store, isSelected, onSelect, onCloseWindow, onRoute }) => {
  const [markerRef, marker] = useAdvancedMarkerRef();

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={store.location}
        title={store.displayName}
        onClick={onSelect}
      >
        <Pin
          background={isSelected ? '#0f766e' : store.isOpenNow === false ? '#64748b' : '#059669'}
          borderColor={isSelected ? '#134e4a' : '#065f46'}
          glyphColor="#ffffff"
          scale={isSelected ? 1.25 : 1.0}
        >
          <span className="text-xs font-black">✚</span>
        </Pin>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} maxWidth={250} onCloseClick={onCloseWindow}>
          <div className="p-1 text-slate-800 space-y-1.5">
            <h4 className="font-black text-sm leading-tight text-slate-900">{store.displayName}</h4>
            <p className="text-xs text-slate-600 leading-snug">{store.formattedAddress}</p>
            <div className="flex items-center space-x-2 text-[11px] font-bold">
              {store.isOpenNow === true && <span className="text-emerald-600">● Open Now</span>}
              {store.isOpenNow === false && <span className="text-rose-500">● Closed</span>}
              {store.rating != null && <span>★ {store.rating.toFixed(1)}</span>}
            </div>
            <div className="flex items-center space-x-2 pt-1">
              <button
                onClick={onRoute}
                className="px-2.5 py-1 bg-teal-600 text-white rounded-lg text-[11px] font-bold"
              >
                Show Route
              </button>
              {store.googleMapsURI && (
                <a
                  href={store.googleMapsURI}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 bg-slate-100 text-slate-700 rounded-lg text-[11px] font-bold"
                >
                  Open Maps ↗
                </a>
              )}
            </div>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

const LocatorInner: React.FC<{
  initialMedicineName?: string | null;
}> = ({ initialMedicineName }) => {
  const map = useMap();
  const placesLib = useMapsLibrary('places');
  const routesLib = useMapsLibrary('routes');
  const coreLib = useMapsLibrary('core');

  const [userCenter, setUserCenter] = useState<{ lat: number; lng: number }>(DEFAULT_CENTER);
  const [hasUserFix, setHasUserFix] = useState(false);
  const [locating, setLocating] = useState(true);

  const [stores, setStores] = useState<PharmacyPlace[]>([]);
  const [selectedStore, setSelectedStore] = useState<PharmacyPlace | null>(null);
  const [activeFilter, setActiveFilter] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [routeTarget, setRouteTarget] = useState<PharmacyPlace | null>(null);
  const [travelMode, setTravelMode] = useState<TravelModeType>('DRIVING');
  const [routeSummary, setRouteSummary] = useState<{ distanceKm: string; durationMins: number } | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const polylinesRef = useRef<Array<{ setMap: (m: any) => void; setOptions?: (opts: any) => void }>>([]);

  // Gemini Maps Grounding Assistant inside Medical Store Locator
  const [aiQuery, setAiQuery] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiAnswer, setAiAnswer] = useState<{ text: string; links: GroundingLink[] } | null>(null);

  const clearPolylines = useCallback(() => {
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];
  }, []);

  // Acquire browser geolocation once
  useEffect(() => {
    if (!navigator.geolocation) {
      setLocating(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserCenter(coords);
        setHasUserFix(true);
        setLocating(false);
        map?.panTo(coords);
      },
      () => {
        setLocating(false);
      },
      { timeout: 6000, maximumAge: 60000 }
    );
  }, [map]);

  const mapRawPlaces = useCallback(
    async (rawPlaces: any[], origin: { lat: number; lng: number }) => {
      const mapped: PharmacyPlace[] = [];
      for (const p of rawPlaces) {
        if (!p.location) continue;
        const lat = typeof p.location.lat === 'function' ? p.location.lat() : Number(p.location.lat);
        const lng = typeof p.location.lng === 'function' ? p.location.lng() : Number(p.location.lng);

        let isOpenNow: boolean | null = null;
        try {
          if (typeof p.isOpen === 'function') {
            const openRes = await p.isOpen();
            if (typeof openRes === 'boolean') isOpenNow = openRes;
          }
        } catch {
          isOpenNow = null;
        }

        mapped.push({
          id: p.id,
          displayName: p.displayName || 'Medical Store',
          formattedAddress: p.formattedAddress || 'Address unavailable',
          location: { lat, lng },
          businessStatus: p.businessStatus || undefined,
          isOpenNow,
          rating: p.rating ?? null,
          userRatingCount: p.userRatingCount ?? null,
          nationalPhoneNumber: p.nationalPhoneNumber ?? null,
          googleMapsURI: p.googleMapsURI ?? null,
          attributions: Array.isArray((p as any).attributions) ? (p as any).attributions : undefined,
          distanceMeters: haversineMeters(origin, { lat, lng }),
        });
      }
      mapped.sort((a, b) => (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0));
      return mapped;
    },
    []
  );

  const runNearbySearch = useCallback(
    async (center: { lat: number; lng: number }, tab: FilterTab) => {
      if (!placesLib) return;
      setSearching(true);
      setSearchError(null);
      clearPolylines();
      setRouteSummary(null);
      setRouteTarget(null);

      try {
        const includedPrimaryTypes =
          tab === 'emergency' ? ['hospital', 'pharmacy'] : ['pharmacy', 'drugstore'];

        const request: any = {
          fields: [
            'id',
            'displayName',
            'location',
            'formattedAddress',
            'businessStatus',
            'regularOpeningHours',
            'rating',
            'userRatingCount',
            'nationalPhoneNumber',
            'googleMapsURI',
          ],
          locationRestriction: {
            center,
            radius: tab === 'emergency' ? 8000 : 5000,
          },
          includedPrimaryTypes,
          maxResultCount: 15,
          internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
        };

        const { places } = await placesLib.Place.searchNearby(request);
        let processed = await mapRawPlaces(places || [], center);

        if (tab === 'open_now' || tab === 'emergency') {
          // 24/7 & Hospitals: sirf abhi khule hue dikhao (band dukaan emergency me kaam ki nahi)
          processed = processed.filter((p) => p.isOpenNow === true);
        }

        setStores(processed);
        if (processed.length > 0 && map && coreLib) {
          const bounds = new coreLib.LatLngBounds();
          bounds.extend(center);
          processed.forEach((s) => bounds.extend(s.location));
          map.fitBounds(bounds, 48);
        }
      } catch (err) {
        console.error('Nearby search error:', err);
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setSearchError('Could not load nearby medical stores right now. Please try again.');
      } finally {
        setSearching(false);
      }
    },
    [placesLib, coreLib, map, clearPolylines, mapRawPlaces]
  );

  const runTextSearch = useCallback(
    async (textQuery: string) => {
      if (!placesLib || !textQuery.trim()) return;
      setSearching(true);
      setSearchError(null);
      clearPolylines();
      setRouteSummary(null);
      setRouteTarget(null);

      try {
        const request: any = {
          textQuery: `${textQuery.trim()} pharmacy medical store`,
          fields: [
            'id',
            'displayName',
            'location',
            'formattedAddress',
            'businessStatus',
            'regularOpeningHours',
            'rating',
            'userRatingCount',
            'nationalPhoneNumber',
            'googleMapsURI',
          ],
          locationBias: userCenter,
          isOpenNow: activeFilter === 'open_now' ? true : undefined,
          maxResultCount: 15,
          internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
        };

        const { places } = await placesLib.Place.searchByText(request);
        const processed = await mapRawPlaces(places || [], userCenter);
        setStores(processed);

        if (processed.length > 0 && map && coreLib) {
          const bounds = new coreLib.LatLngBounds();
          bounds.extend(userCenter);
          processed.forEach((s) => bounds.extend(s.location));
          map.fitBounds(bounds, 48);
        }
      } catch (err) {
        console.error('Text search error:', err);
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setSearchError('Search failed. Please refine the area or store name.');
      } finally {
        setSearching(false);
      }
    },
    [placesLib, coreLib, map, userCenter, activeFilter, clearPolylines, mapRawPlaces]
  );

  // Trigger initial nearby search when library & initial location settle
  useEffect(() => {
    if (!placesLib || locating) return;
    void runNearbySearch(userCenter, activeFilter);
  }, [placesLib, locating, userCenter, activeFilter, runNearbySearch]);

  // Pre-run Maps AI check if navigated from a specific medicine
  useEffect(() => {
    if (!initialMedicineName) return;
    setAiQuery(`Where can I find ${initialMedicineName} at an open medical store near me?`);
  }, [initialMedicineName]);

  // Compute Routes API polyline & travel details when routeTarget changes
  useEffect(() => {
    if (!routesLib || !map || !routeTarget) return;

    clearPolylines();
    setRouteLoading(true);
    setRouteSummary(null);

    const request = {
      origin: userCenter,
      destination: routeTarget.location,
      travelMode,
      fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
    };

    (routesLib.Route as any)
      .computeRoutes(request)
      .then(({ routes }: { routes: any[] }) => {
        setRouteLoading(false);
        if (!routes || routes.length === 0) {
          setSearchError('No drivable/walkable route found to this store.');
          return;
        }
        const primaryRoute = routes[0];
        const newPolylines = primaryRoute.createPolylines();
        newPolylines.forEach((polyline: any) => {
          polyline.setOptions({
            strokeColor: '#0d9488',
            strokeWeight: 6,
            strokeOpacity: 0.9,
          });
          polyline.setMap(map);
        });
        polylinesRef.current = newPolylines;

        if (primaryRoute.viewport) {
          map.fitBounds(primaryRoute.viewport, 48);
        }

        setRouteSummary({
          distanceKm: ((primaryRoute.distanceMeters ?? 0) / 1000).toFixed(2),
          durationMins: Math.max(1, Math.round((primaryRoute.durationMillis ?? 0) / 60000)),
        });
      })
      .catch((err: unknown) => {
        setRouteLoading(false);
        console.error('Route calculation failed:', err);
        if (isQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setSearchError('Could not calculate in-app route. Try opening directly in Google Maps.');
      });

    return () => {
      clearPolylines();
    };
  }, [routesLib, map, routeTarget, travelMode, userCenter, clearPolylines]);

  const handleAskMapsAI = async () => {
    if (!aiQuery.trim() || aiLoading) return;
    setAiLoading(true);
    try {
      const res = await askMapsPharmacyAssistant(
        aiQuery,
        userCenter,
        initialMedicineName || undefined
      );
      setAiAnswer({ text: res.text, links: res.groundingLinks });
    } catch (err: any) {
      setAiAnswer({
        text: err?.message || 'Unable to query Maps assistant right now.',
        links: [],
      });
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Search Bar & Filter Tabs */}
      <div className="bg-white p-4 rounded-3xl shadow-sm border border-slate-100 space-y-3">
        <div className="flex space-x-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && runTextSearch(searchQuery)}
            placeholder="Area, PIN code ya dukaan ka naam likho..."
            className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-800 outline-none focus:ring-2 focus:ring-teal-500"
          />
          <button
            onClick={() => runTextSearch(searchQuery)}
            disabled={searching || !searchQuery.trim()}
            className="px-4 py-2.5 bg-teal-600 text-white rounded-xl font-black text-xs uppercase tracking-wider disabled:opacity-50"
          >
            Find
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex space-x-1.5 overflow-x-auto no-scrollbar">
            {[
              { id: 'all' as FilterTab, label: 'All Medical Stores' },
              { id: 'open_now' as FilterTab, label: 'Open Now' },
              { id: 'emergency' as FilterTab, label: '24/7 & Hospitals' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveFilter(tab.id)}
                className={`shrink-0 px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider border transition-all ${
                  activeFilter === tab.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-500 border-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            onClick={() => {
              setSearchQuery('');
              void runNearbySearch(userCenter, activeFilter);
            }}
            className="shrink-0 p-2 rounded-xl bg-teal-50 text-teal-700 text-xs font-black"
            title="Refresh near my location"
            aria-label="Refresh near my location"
          >
            ↻
          </button>
        </div>

        {!hasUserFix && !locating && (
          <p className="text-[11px] font-bold text-slate-600">
            Location permission nahi mili — ye New Delhi ka default area hai, tumhari location nahi. Upar apna area/PIN search karo!
          </p>
        )}
      </div>

      {/* Explicit Height Interactive Google Map */}
      <div className="bg-white rounded-3xl overflow-hidden shadow-md border border-slate-200 relative">
        <div className="w-full h-[360px]">
          <GoogleMapView
            defaultCenter={userCenter}
            defaultZoom={14}
            mapId="DEMO_MAP_ID"
            gestureHandling="greedy"
            disableDefaultUI={false}
            streetViewControl={false}
            mapTypeControl={false}
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            style={{ width: '100%', height: '100%' }}
          >
            {/* Current User Position Marker */}
            <AdvancedMarker position={userCenter} title={hasUserFix ? "Your Location" : "Default area: New Delhi (not your location)"}>
              <div className="w-4 h-4 bg-blue-600 border-2 border-white rounded-full shadow-lg ring-4 ring-blue-500/30" />
            </AdvancedMarker>

            {stores.map((store) => (
              <StoreMarkerWithWindow
                key={store.id}
                store={store}
                isSelected={selectedStore?.id === store.id}
                onSelect={() => {
                  setSelectedStore(store);
                  map?.panTo(store.location);
                }}
                onCloseWindow={() => setSelectedStore(null)}
                onRoute={() => setRouteTarget(store)}
              />
            ))}
          </GoogleMapView>
        </div>

        {(locating || searching) && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 bg-white/95 backdrop-blur px-4 py-1.5 rounded-xl shadow text-xs font-black text-teal-700">
            {locating ? 'Getting your GPS location...' : 'Scanning medical stores...'}
          </div>
        )}
      </div>

      {/* Active Route Summary Panel */}
      {(routeLoading || routeSummary) && routeTarget && (
        <div className="bg-teal-900 text-white p-4 rounded-3xl shadow-lg space-y-3">
          <div className="flex items-start justify-between">
            <div>
              <span className="text-[10px] font-black uppercase tracking-widest text-teal-300">
                Directions To
              </span>
              <h4 className="font-black text-sm">{routeTarget.displayName}</h4>
            </div>
            <button
              onClick={() => {
                clearPolylines();
                setRouteTarget(null);
                setRouteSummary(null);
              }}
              className="text-teal-200 text-xs font-black px-2 py-1"
            >
              Close
            </button>
          </div>

          <div className="flex items-center justify-between">
            {routeLoading ? (
              <span className="text-xs font-bold text-teal-200">Calculating route...</span>
            ) : (
              routeSummary && (
                <div className="flex items-center space-x-4 text-sm font-black">
                  <span>{routeSummary.distanceKm} km</span>
                  <span>•</span>
                  <span>{routeSummary.durationMins} mins</span>
                </div>
              )
            )}

            <div className="flex space-x-1.5">
              {(['DRIVING', 'WALKING'] as TravelModeType[]).map((m) => (
                <button
                  key={m}
                  onClick={() => setTravelMode(m)}
                  className={`px-3 py-1 rounded-lg text-[10px] font-black uppercase ${
                    travelMode === m ? 'bg-white text-teal-900' : 'bg-teal-800 text-teal-200'
                  }`}
                >
                  {m === 'DRIVING' ? 'Drive' : 'Walk'}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {searchError && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 p-3.5 rounded-2xl text-xs font-bold">
          {searchError}
        </div>
      )}

      {/* Ask Google Maps Grounded AI Assistant */}
      <div className="bg-white p-5 rounded-3xl shadow-sm border border-indigo-100 space-y-3">
        <div className="flex items-center space-x-2">
          <span className="text-lg">🗺️</span>
          <div>
            <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider">
              Ask Maps Store Assistant
            </h3>
            <p className="text-[10px] text-slate-400 font-bold">
              Ask about 24/7 chemists, Jan Aushadhi Kendras, or specialty pharmacies near you
            </p>
          </div>
        </div>

        <div className="flex space-x-2">
          <input
            type="text"
            value={aiQuery}
            onChange={(e) => setAiQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAskMapsAI()}
            placeholder="Jaise: paas me der raat khuli dukaan kaun si hai?"
            className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            onClick={handleAskMapsAI}
            disabled={aiLoading || !aiQuery.trim()}
            className="px-4 py-2.5 bg-indigo-600 text-white rounded-xl font-black text-xs uppercase tracking-wider disabled:opacity-50"
          >
            {aiLoading ? '...' : 'Ask AI'}
          </button>
        </div>

        {aiAnswer && (
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/80 space-y-3 text-xs text-slate-700 leading-relaxed">
            <div className="space-y-1.5">
              {aiAnswer.text.split('\n').map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
            {aiAnswer.links.length > 0 && (
              <div className="pt-2 border-t border-slate-200 space-y-1.5">
                <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">
                  Google Maps Place Links
                </span>
                {aiAnswer.links.map((link, idx) => (
                  <a
                    key={`${link.uri}_${idx}`}
                    href={link.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block p-2.5 bg-white rounded-xl border border-slate-200 text-indigo-700 font-bold hover:bg-indigo-50"
                  >
                    <div className="flex items-center justify-between">
                      <span>📍 {link.title}</span>
                      <span>↗</span>
                    </div>
                    {link.snippet && (
                      <p className="text-[11px] text-slate-500 mt-1 font-normal">{link.snippet}</p>
                    )}
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Store Results List */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-black text-slate-500 uppercase tracking-widest">
            Nearby Results ({stores.length})
          </h3>
        </div>

        {stores.length === 0 && !searching && (
          <div className="bg-white p-8 rounded-3xl text-center border border-slate-100">
            <p className="text-sm font-bold text-slate-500">
              No medical stores matched this filter here. Try switching to All Stores or searching your neighborhood.
            </p>
          </div>
        )}

        {stores.map((store) => (
          <div
            key={store.id}
            onClick={() => {
              setSelectedStore(store);
              map?.panTo(store.location);
            }}
            className={`bg-white p-4 rounded-3xl border transition-all cursor-pointer ${
              selectedStore?.id === store.id
                ? 'border-teal-500 shadow-md ring-2 ring-teal-500/15'
                : 'border-slate-100 shadow-sm hover:border-teal-200'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="font-black text-slate-900 text-sm leading-snug">{store.displayName}</h4>
                <p className="text-xs text-slate-500 mt-1">{store.formattedAddress}</p>
              </div>
              {store.distanceMeters != null && (
                <span className="shrink-0 text-[10px] font-black bg-slate-100 text-slate-600 px-2.5 py-1 rounded-lg">
                  {store.distanceMeters < 1000
                    ? `${store.distanceMeters} m`
                    : `${(store.distanceMeters / 1000).toFixed(1)} km`}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 mt-3 text-[11px] font-bold">
              {store.isOpenNow === true && (
                <span className="text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-md">Abhi khuli hai</span>
              )}
              {store.isOpenNow === false && (
                <span className="text-rose-500 bg-rose-50 px-2 py-0.5 rounded-md">Band hai</span>
              )}
              {store.rating != null && (
                <span className="text-amber-600">
                  ★ {store.rating.toFixed(1)}
                  {store.userRatingCount ? ` (${store.userRatingCount})` : ''}
                </span>
              )}
            </div>

            {store.attributions && store.attributions.length > 0 && (
              <div className="mt-2 text-[10px] text-slate-400">
                Source:{' '}
                {store.attributions.map((attr, idx) => (
                  <span key={idx}>
                    {attr.providerURI ? (
                      <a
                        href={attr.providerURI}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {attr.provider}
                      </a>
                    ) : (
                      attr.provider
                    )}
                    {idx < store.attributions!.length - 1 ? ', ' : ''}
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2 mt-4">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedStore(store);
                  setRouteTarget(store);
                }}
                className="flex-1 py-2.5 bg-teal-600 text-white rounded-xl text-xs font-black uppercase tracking-wider"
              >
                Route Here
              </button>

              {store.nationalPhoneNumber && (
                <a
                  href={`tel:${store.nationalPhoneNumber}`}
                  onClick={(e) => e.stopPropagation()}
                  className="px-3.5 py-2.5 bg-slate-100 text-slate-700 rounded-xl text-xs font-black"
                >
                  Call
                </a>
              )}

              {store.googleMapsURI && (
                <a
                  href={store.googleMapsURI}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="px-3.5 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-black"
                >
                  Maps ↗
                </a>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};


interface OsmStore {
  id: number;
  name: string;
  address: string;
  lat: number;
  lng: number;
  distanceMeters: number;
  openingHours?: string;
  phone?: string;
}

/**
 * Keyless store finder used when no Google Maps API key is configured.
 * Uses OpenStreetMap data (Overpass + Nominatim) and an OSM map embed,
 * with directions handed off to Google Maps search (no key needed).
 */
const KeylessStoreFinder: React.FC<{ initialMedicineName?: string | null }> = ({
  initialMedicineName,
}) => {
  const [center, setCenter] = useState<{ lat: number; lng: number }>(DEFAULT_CENTER);
  const [hasFix, setHasFix] = useState(false);
  const [stores, setStores] = useState<OsmStore[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [only247, setOnly247] = useState(false);
  const [mapLoaded, setMapLoaded] = useState(false);

  const loadStores = useCallback(async (c: { lat: number; lng: number }) => {
    setLoading(true);
    try {
      const q = `[out:json][timeout:20];(node["amenity"="pharmacy"](around:6000,${c.lat},${c.lng});way["amenity"="pharmacy"](around:6000,${c.lat},${c.lng}););out center 40;`;
      let data: any = null;
      for (const endpoint of [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
        'https://overpass.nchc.org.tw/api/interpreter',
        'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
      ]) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 12000);
          const res = await fetch(endpoint, {
            method: 'POST',
            body: `data=${encodeURIComponent(q)}`,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            signal: ctrl.signal,
          }).finally(() => clearTimeout(timer));
          if (!res.ok) continue;
          const parsed = await res.json().catch(() => null);
          if (parsed?.elements) { data = parsed; break; }
        } catch { /* try next endpoint */ }
      }
      if (!data) throw new Error('overpass');
      const list: OsmStore[] = (data.elements || [])
        .map((el: any) => {
          const lat = el.lat ?? el.center?.lat;
          const lng = el.lon ?? el.center?.lon;
          if (lat == null || lng == null) return null;
          const tags = el.tags || {};
          const address = [tags['addr:street'], tags['addr:suburb'], tags['addr:city']]
            .filter(Boolean)
            .join(', ');
          return {
            id: el.id,
            name: tags.name || 'Medical Store',
            address: address || 'Address not listed on OpenStreetMap',
            lat,
            lng,
            distanceMeters: haversineMeters(c, { lat, lng }),
            openingHours: tags.opening_hours,
            phone: tags.phone || tags['contact:phone'],
          } as OsmStore;
        })
        .filter(Boolean)
        .sort((a: OsmStore, b: OsmStore) => a.distanceMeters - b.distanceMeters)
        .slice(0, 20);
      setStores(list);
      setNotice(
        list.length === 0
          ? 'No pharmacies are mapped near this spot yet. Use the buttons below to search in Google Maps.'
          : null
      );
    } catch {
      setStores([]);
      setNotice('The in-app store list could not be loaded right now — the map above and the Google Maps buttons below still work.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!navigator.geolocation) {
      void loadStores(DEFAULT_CENTER);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const c = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setCenter(c);
        setHasFix(true);
        void loadStores(c);
      },
      () => {
        setNotice('Location permission nahi mili — neeche New Delhi ka default area dikh raha hai, ye tumhari location NAHI hai. Apna area/PIN upar search karo.');
        void loadStores(DEFAULT_CENTER);
      },
      { timeout: 6000, maximumAge: 60000 }
    );
  }, [loadStores]);

  const searchArea = async () => {
    if (!query.trim()) return;
    setLoading(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query.trim())}`
      );
      const data = await res.json();
      if (!data?.[0]) {
        setNotice('That area was not found. Try a nearby town, area name or PIN code.');
        setLoading(false);
        return;
      }
      const c = { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
      setCenter(c);
      setHasFix(true);
      await loadStores(c);
    } catch {
      setNotice('Area search failed. Please try again.');
      setLoading(false);
    }
  };

  const mapsSearchUrl = `https://www.google.com/maps/search/${encodeURIComponent(
    `medical store pharmacy${initialMedicineName ? ` ${initialMedicineName}` : ''}`
  )}/@${center.lat},${center.lng},14z`;
  const d = 0.03;
  const osmEmbed = `https://www.openstreetmap.org/export/embed.html?bbox=${center.lng - d}%2C${center.lat - d}%2C${center.lng + d}%2C${center.lat + d}&layer=mapnik&marker=${center.lat}%2C${center.lng}`;

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-3xl shadow-sm border border-slate-100 space-y-3">
        <div className="flex space-x-2">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void searchArea()}
            placeholder="Area, kasba ya PIN code likho..."
            aria-label="Search area, town or PIN code"
            className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm font-bold text-slate-800 outline-none focus:ring-2 focus:ring-teal-500"
          />
          <button
            onClick={() => void searchArea()}
            disabled={loading || !query.trim()}
            className="px-4 py-2.5 bg-teal-600 text-white rounded-xl font-black text-xs uppercase tracking-wider disabled:opacity-50"
          >
            Find
          </button>
        </div>
        <p className="text-[11px] font-bold text-slate-600">
          {hasFix
            ? 'Tumhare aas-paas ki dukaanen (OpenStreetMap data).'
            : '⚠️ Ye New Delhi ka default area hai — tumhari location nahi. Location allow karo ya apna area search karo.'}
        </p>
        <div className="flex gap-2">
          <button onClick={() => setOnly247(!only247)} className={`px-3.5 py-2 rounded-xl text-[11px] font-black uppercase tracking-wide border ${only247 ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}>
            Sirf 24/7 wali {only247 ? '✓' : ''}
          </button>
          <button onClick={() => void loadStores(center)} disabled={loading} className="px-3.5 py-2 rounded-xl text-[11px] font-black uppercase tracking-wide bg-teal-50 border border-teal-200 text-teal-800 disabled:opacity-50">
            ↻ List Dobara Load Karo
          </button>
        </div>
      </div>

      <div className="bg-white rounded-3xl overflow-hidden shadow-md border border-slate-200">
        <iframe
          title="Map of nearby medical stores"
          src={osmEmbed}
          className="w-full h-[320px] border-0 block"
          loading="lazy"
          onLoad={() => setMapLoaded(true)}
        />
        {!mapLoaded && (
          <p className="p-3 text-[11px] font-bold text-slate-500">Map load ho raha hai… agar safed/khaali dikhe to neeche Google Maps wala button use karo, wo hamesha chalta hai.</p>
        )}
      </div>

      <a
        href={mapsSearchUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="block w-full py-3.5 bg-slate-900 text-white text-center rounded-2xl text-xs font-black uppercase tracking-wider"
      >
        Open nearby stores in Google Maps ↗
      </a>

      <div className="grid grid-cols-3 gap-2">
        {[
          { label: 'Open now', q: 'pharmacy open now' },
          { label: '24/7 chemist', q: '24 hour pharmacy chemist' },
          { label: 'Jan Aushadhi', q: 'Jan Aushadhi Kendra' },
        ].map((chip) => (
          <a
            key={chip.label}
            href={`https://www.google.com/maps/search/${encodeURIComponent(chip.q)}/@${center.lat},${center.lng},14z`}
            target="_blank"
            rel="noopener noreferrer"
            className="py-2.5 bg-teal-50 border border-teal-200 text-teal-800 text-center rounded-xl text-[11px] font-black uppercase tracking-wide"
          >
            {chip.label} ↗
          </a>
        ))}
      </div>

      {notice && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 p-3.5 rounded-2xl text-xs font-bold">
          {notice}
        </div>
      )}

      <div className="space-y-3">
        <h3 className="text-xs font-black text-slate-600 uppercase tracking-widest px-1">
          Nearby Results ({stores.length})
        </h3>
        {loading && (
          <div className="bg-white p-8 rounded-3xl text-center border border-slate-100">
            <p className="text-sm font-bold text-slate-600 animate-pulse">Finding medical stores…</p>
          </div>
        )}
        {!loading && stores.length === 0 && (
          <div className="bg-white p-8 rounded-3xl text-center border border-slate-100 space-y-3">
            <p className="text-sm font-bold text-slate-600">
              Yahan ki dukaan list load nahi hui. Dobara try karo, apna area search karo, ya Google Maps use karo.
            </p>
            <button onClick={() => void loadStores(center)} className="px-4 py-2.5 bg-teal-600 text-white rounded-xl text-xs font-black uppercase tracking-wider">↻ Retry</button>
          </div>
        )}
        {only247 && !loading && stores.filter((s) => /24\/7|00:00\s*-\s*24:00|24 hours/i.test(s.openingHours || '')).length === 0 && stores.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl text-xs font-bold text-amber-900">
            In dukaanon ke time me koi pakki 24/7 nahi mili (jinka time likha hi nahi, wo is filter me nahi aati). Upar "24/7 chemist" Google Maps button se dekho.
          </div>
        )}
        {stores.filter((s) => !only247 || /24\/7|00:00\s*-\s*24:00|24 hours/i.test(s.openingHours || '')).map((store) => (
          <div key={store.id} className="bg-white p-4 rounded-3xl border border-slate-100 shadow-sm">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="font-black text-slate-900 text-sm leading-snug">{store.name}</h4>
                <p className="text-xs text-slate-600 mt-1">{store.address}</p>
                {store.openingHours && (
                  <p className="text-[11px] font-bold text-slate-600 mt-1">🕐 {store.openingHours}</p>
                )}
              </div>
              <span className="shrink-0 text-[10px] font-black bg-slate-100 text-slate-700 px-2.5 py-1 rounded-lg">
                {store.distanceMeters < 1000
                  ? `${store.distanceMeters} m`
                  : `${(store.distanceMeters / 1000).toFixed(1)} km`}
              </span>
            </div>
            <div className="flex items-center gap-2 mt-4">
              <a
                href={`https://www.google.com/maps/dir/?api=1&destination=${store.lat},${store.lng}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 py-2.5 bg-teal-600 text-white text-center rounded-xl text-xs font-black uppercase tracking-wider"
              >
                Directions
              </a>
              {store.phone && (
                <a
                  href={`tel:${store.phone}`}
                  className="px-3.5 py-2.5 bg-slate-100 text-slate-800 rounded-xl text-xs font-black"
                >
                  Call
                </a>
              )}
            </div>
          </div>
        ))}
        <p className="text-[10px] font-bold text-slate-500 px-1">
          Store data © OpenStreetMap contributors. Always call ahead to confirm a medicine is in stock.
        </p>
      </div>
    </div>
  );
};

const MedicalStoreLocator: React.FC<MedicalStoreLocatorProps> = ({
  onBack,
  initialMedicineName,
}) => {
  const [apiKey, setApiKey] = useState<string>(
    () => ((import.meta as any).env?.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || ''
  );
  const [loadingKey, setLoadingKey] = useState<boolean>(!apiKey);
  const [keyError, setKeyError] = useState<string | null>(null);

  useEffect(() => {
    if (apiKey) return;
    fetch('/api/config')
      .then((res) => res.json())
      .then((data: { mapsApiKey?: string }) => {
        if (data.mapsApiKey) {
          setApiKey(data.mapsApiKey);
        } else {
          setKeyError('Google Maps API key is not configured yet.');
        }
      })
      .catch(() => {
        setKeyError('Could not load Maps configuration.');
      })
      .finally(() => setLoadingKey(false));
  }, [apiKey]);

  return (
    <div className="min-h-screen bg-slate-50 pb-28 animate-fade-in relative z-40">
      <header className="sticky top-0 z-40 bg-white/90 backdrop-blur-md px-6 py-4 flex items-center justify-between border-b border-slate-100">
        <button onClick={onBack} className="flex items-center text-slate-600 font-bold text-sm">
          <svg className="w-5 h-5 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
          </svg>
          Home
        </button>
        <div className="text-right">
          <h2 className="text-base font-black text-teal-700 tracking-tight">Paas ki dawaai dukaan</h2>
          {initialMedicineName && (
            <p className="text-[10px] font-bold text-slate-400">Dukaan me dhundh rahe hain: {initialMedicineName}</p>
          )}
        </div>
      </header>

      <div className="p-4 max-w-lg mx-auto">
        {loadingKey ? (
          <div className="bg-white p-10 rounded-3xl text-center shadow-sm border border-slate-100">
            <p className="text-sm font-bold text-slate-600 animate-pulse">Paas ki dukaanen load ho rahi hain...</p>
          </div>
        ) : keyError || !apiKey ? (
          <KeylessStoreFinder initialMedicineName={initialMedicineName} />
        ) : (
          <APIProvider apiKey={apiKey} libraries={['places', 'routes', 'marker', 'core']}>
            <LocatorInner initialMedicineName={initialMedicineName} />
          </APIProvider>
        )}
      </div>
    </div>
  );
};

export default MedicalStoreLocator;
