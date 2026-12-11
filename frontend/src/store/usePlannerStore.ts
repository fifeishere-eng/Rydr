import { create } from 'zustand';
import { PlannerLocation } from '../utils/locationSearch';

interface PlannerState {
  useCurrentLocation: boolean;
  origin: PlannerLocation | null;
  destination: PlannerLocation | null;

  setOriginLocation: (location: PlannerLocation) => void;
  setOriginCurrentLocation: () => void;
  clearOrigin: () => void;
  setDestinationLocation: (location: PlannerLocation) => void;
  clearDestination: () => void;
  swapEndpoints: (gpsFallbackOrigin?: PlannerLocation | null) => void;
  resetPlanner: () => void;
}

export const usePlannerStore = create<PlannerState>((set, get) => ({
  useCurrentLocation: true,
  origin: null,
  destination: null,

  setOriginLocation: (location) =>
    set({
      useCurrentLocation: false,
      origin: location,
    }),

  setOriginCurrentLocation: () =>
    set({
      useCurrentLocation: true,
      origin: null,
    }),

  clearOrigin: () =>
    set({
      useCurrentLocation: false,
      origin: null,
    }),

  setDestinationLocation: (location) =>
    set({
      destination: location,
    }),

  clearDestination: () =>
    set({
      destination: null,
    }),

  swapEndpoints: (gpsFallbackOrigin = null) => {
    const { useCurrentLocation, origin, destination } = get();
    const effectiveOrigin = useCurrentLocation ? gpsFallbackOrigin : origin;

    if (!destination && !effectiveOrigin) {
      return;
    }

    if (destination) {
      set({
        useCurrentLocation: false,
        origin: destination,
        destination: effectiveOrigin,
      });
    } else if (effectiveOrigin) {
      set({
        useCurrentLocation: true,
        origin: null,
        destination: effectiveOrigin,
      });
    }
  },

  resetPlanner: () =>
    set({
      useCurrentLocation: true,
      origin: null,
      destination: null,
    }),
}));
