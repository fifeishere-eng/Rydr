import { create } from 'zustand';
import { SafeStorage } from '../utils/storage';
import { JourneyObject } from '../types/routing';

const PROGRESS_STORAGE_KEY = '@rydr_lagos_progress_v1';

export type LagosRegion = 'mainland' | 'island';

export interface CompletedTripRecord {
  journeyId: string;
  originName: string;
  destinationName: string;
  completedAt: string;
  transfers: number;
  modes: string[];
  areasVisited: string[];
  regionsVisited: LagosRegion[];
}

export interface AchievementBadge {
  id:
    | 'first_ride'
    | 'transfer_pro'
    | 'bridge_crosser'
    | 'mainland_explorer'
    | 'island_explorer'
    | 'lagos_regular';
  title: string;
  description: string;
  tag: string;
  unlocked: boolean;
  current: number;
  target: number;
  accent: 'primary' | 'secondary' | 'info';
}

export interface PersistedProgressData {
  completedJourneyIds: string[];
  completedTripsCount: number;
  totalTransfersCompleted: number;
  mainlandAreas: string[];
  islandAreas: string[];
  modesUsed: string[];
  recentCompletedTrips: CompletedTripRecord[];
}

const EMPTY_PROGRESS: PersistedProgressData = {
  completedJourneyIds: [],
  completedTripsCount: 0,
  totalTransfersCompleted: 0,
  mainlandAreas: [],
  islandAreas: [],
  modesUsed: [],
  recentCompletedTrips: [],
};

const ISLAND_AREA_RULES: Array<{ pattern: RegExp; area: string }> = [
  { pattern: /\b(lekki|admiralty|maroko|ikate)\b/i, area: 'Lekki' },
  { pattern: /\b(victoria island|adeola odeku|ahmadu bello|vi)\b/i, area: 'Victoria Island' },
  { pattern: /\b(ajah|jubilee|sangotedo)\b/i, area: 'Ajah' },
  { pattern: /\b(cms|marina|tbs|tafawa balewa|lagos island)\b/i, area: 'Lagos Island' },
  { pattern: /\b(obalende|ikoyi|banana island)\b/i, area: 'Ikoyi / Obalende' },
];

const MAINLAND_AREA_RULES: Array<{ pattern: RegExp; area: string }> = [
  { pattern: /\b(ikeja|agidingbi|computer village|allen)\b/i, area: 'Ikeja' },
  { pattern: /\b(oshodi|mafoluku|isolo)\b/i, area: 'Oshodi' },
  { pattern: /\b(yaba|tejuosho|jibowu|herbert macaulay)\b/i, area: 'Yaba' },
  { pattern: /\b(surulere|stadium|ojuelegba|costain)\b/i, area: 'Surulere' },
  { pattern: /\b(maryland|fadeyi|shomolu)\b/i, area: 'Maryland / Shomolu' },
  { pattern: /\b(ojota|ketu|mile 12|kosofe)\b/i, area: 'Ojota / Ketu' },
  { pattern: /\b(berger|ojodu)\b/i, area: 'Ojodu Berger' },
  { pattern: /\b(ikorodu|agric)\b/i, area: 'Ikorodu' },
  { pattern: /\b(abule egba|iyana ipaja|alimosho)\b/i, area: 'Alimosho' },
  { pattern: /\b(mile 2|festac|amuwo)\b/i, area: 'Festac / Mile 2' },
];

/**
 * Classifies a real Lagos stop or coordinate into its Mainland or Island neighbourhood
 * strictly from actual journey leg names/coordinates (never inventing locations).
 */
export function classifyLagosLocation(
  name: string | null | undefined,
  lat?: number,
  lng?: number
): { region: LagosRegion; area: string } | null {
  const text = (name || '').trim();
  for (const rule of ISLAND_AREA_RULES) {
    if (rule.pattern.test(text)) {
      return { region: 'island', area: rule.area };
    }
  }
  for (const rule of MAINLAND_AREA_RULES) {
    if (rule.pattern.test(text)) {
      return { region: 'mainland', area: rule.area };
    }
  }

  // Geographic fallback within Greater Lagos bounds (Lagos Lagoon divides Island vs Mainland)
  if (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    lat >= 6.36 &&
    lat <= 6.72 &&
    lng >= 3.15 &&
    lng <= 3.68
  ) {
    if (lat <= 6.472 && lng >= 3.382) {
      return { region: 'island', area: 'Lagos Island Corridor' };
    }
    return { region: 'mainland', area: 'Lagos Mainland' };
  }

  return null;
}

export function evaluateLagosAchievements(data: PersistedProgressData): AchievementBadge[] {
  const crossRegionCount =
    (data.mainlandAreas.length > 0 ? 1 : 0) + (data.islandAreas.length > 0 ? 1 : 0);

  return [
    {
      id: 'first_ride',
      title: 'First Ride',
      description: 'Complete your first guided journey with Rydr.',
      tag: '1ST',
      unlocked: data.completedTripsCount >= 1,
      current: Math.min(data.completedTripsCount, 1),
      target: 1,
      accent: 'primary',
    },
    {
      id: 'transfer_pro',
      title: 'Transfer Pro',
      description: 'Complete a multi-leg trip with a transit transfer.',
      tag: 'XFER',
      unlocked: data.totalTransfersCompleted >= 1,
      current: Math.min(data.totalTransfersCompleted, 1),
      target: 1,
      accent: 'secondary',
    },
    {
      id: 'bridge_crosser',
      title: 'Bridge Crosser',
      description: 'Complete trips connecting both Mainland and Island Lagos.',
      tag: '3MB',
      unlocked: data.mainlandAreas.length >= 1 && data.islandAreas.length >= 1,
      current: crossRegionCount,
      target: 2,
      accent: 'info',
    },
    {
      id: 'mainland_explorer',
      title: 'Mainland Explorer',
      description: 'Complete trips across 3 Mainland Lagos neighbourhoods.',
      tag: 'MLD',
      unlocked: data.mainlandAreas.length >= 3,
      current: Math.min(data.mainlandAreas.length, 3),
      target: 3,
      accent: 'primary',
    },
    {
      id: 'island_explorer',
      title: 'Island Explorer',
      description: 'Complete trips across 2 Island Lagos neighbourhoods.',
      tag: 'ISL',
      unlocked: data.islandAreas.length >= 2,
      current: Math.min(data.islandAreas.length, 2),
      target: 2,
      accent: 'secondary',
    },
    {
      id: 'lagos_regular',
      title: 'Lagos Regular',
      description: 'Complete 5 guided public transport journeys.',
      tag: '5X',
      unlocked: data.completedTripsCount >= 5,
      current: Math.min(data.completedTripsCount, 5),
      target: 5,
      accent: 'primary',
    },
  ];
}

interface ProgressState extends PersistedProgressData {
  isHydrated: boolean;
  badges: AchievementBadge[];

  hydrateProgress: () => Promise<void>;
  recordCompletedJourney: (journey: JourneyObject) => Promise<{
    recorded: boolean;
    newlyUnlockedBadges: AchievementBadge[];
  }>;
  resetProgress: () => Promise<void>;
}

function addUnique(list: string[], additions: string[]): string[] {
  const seen = new Set(list);
  const next = [...list];
  for (const item of additions) {
    if (item && !seen.has(item)) {
      seen.add(item);
      next.push(item);
    }
  }
  return next;
}

export const useProgressStore = create<ProgressState>((set, get) => ({
  ...EMPTY_PROGRESS,
  isHydrated: false,
  badges: evaluateLagosAchievements(EMPTY_PROGRESS),

  hydrateProgress: async () => {
    try {
      const raw = await SafeStorage.getItemAsync(PROGRESS_STORAGE_KEY);
      if (!raw) {
        set({ isHydrated: true, badges: evaluateLagosAchievements(EMPTY_PROGRESS) });
        return;
      }
      const parsed = JSON.parse(raw) as Partial<PersistedProgressData>;
      const hydrated: PersistedProgressData = {
        completedJourneyIds: Array.isArray(parsed.completedJourneyIds)
          ? parsed.completedJourneyIds
          : [],
        completedTripsCount: Number(parsed.completedTripsCount || 0),
        totalTransfersCompleted: Number(parsed.totalTransfersCompleted || 0),
        mainlandAreas: Array.isArray(parsed.mainlandAreas) ? parsed.mainlandAreas : [],
        islandAreas: Array.isArray(parsed.islandAreas) ? parsed.islandAreas : [],
        modesUsed: Array.isArray(parsed.modesUsed) ? parsed.modesUsed : [],
        recentCompletedTrips: Array.isArray(parsed.recentCompletedTrips)
          ? parsed.recentCompletedTrips
          : [],
      };
      set({
        ...hydrated,
        isHydrated: true,
        badges: evaluateLagosAchievements(hydrated),
      });
    } catch {
      set({ isHydrated: true, badges: evaluateLagosAchievements(EMPTY_PROGRESS) });
    }
  },

  recordCompletedJourney: async (journey: JourneyObject) => {
    if (!get().isHydrated) {
      await get().hydrateProgress();
    }

    const current = get();
    if (!journey?.id || current.completedJourneyIds.includes(journey.id)) {
      return { recorded: false, newlyUnlockedBadges: [] };
    }

    const prevUnlockedIds = new Set(
      current.badges.filter((b) => b.unlocked).map((b) => b.id)
    );

    const tripMainland: string[] = [];
    const tripIsland: string[] = [];
    const tripModes: string[] = [];

    for (const leg of journey.legs || []) {
      const mode = (leg.mode || '').toLowerCase();
      if (mode) tripModes.push(mode);

      const startCls = classifyLagosLocation(leg.start_name, leg.start_lat, leg.start_lng);
      if (startCls) {
        if (startCls.region === 'island') tripIsland.push(startCls.area);
        else tripMainland.push(startCls.area);
      }

      const endCls = classifyLagosLocation(leg.end_name, leg.end_lat, leg.end_lng);
      if (endCls) {
        if (endCls.region === 'island') tripIsland.push(endCls.area);
        else tripMainland.push(endCls.area);
      }
    }

    const uniqueTripAreas = addUnique([], [...tripMainland, ...tripIsland]);
    const regionsVisited: LagosRegion[] = [];
    if (tripMainland.length > 0) regionsVisited.push('mainland');
    if (tripIsland.length > 0) regionsVisited.push('island');

    const transitLegsCount = (journey.legs || []).filter(
      (l) => (l.mode || '').toLowerCase() !== 'walk'
    ).length;
    const transfersCompleted = Math.max(
      journey.number_of_transfers || 0,
      Math.max(0, transitLegsCount - 1)
    );

    const record: CompletedTripRecord = {
      journeyId: journey.id,
      originName: journey.origin_name || journey.legs?.[0]?.start_name || 'Origin',
      destinationName:
        journey.destination_name ||
        journey.legs?.[journey.legs.length - 1]?.end_name ||
        'Destination',
      completedAt: new Date().toISOString(),
      transfers: transfersCompleted,
      modes: addUnique([], tripModes),
      areasVisited: uniqueTripAreas,
      regionsVisited,
    };

    const nextData: PersistedProgressData = {
      completedJourneyIds: [...current.completedJourneyIds, journey.id].slice(-100),
      completedTripsCount: current.completedTripsCount + 1,
      totalTransfersCompleted: current.totalTransfersCompleted + transfersCompleted,
      mainlandAreas: addUnique(current.mainlandAreas, tripMainland),
      islandAreas: addUnique(current.islandAreas, tripIsland),
      modesUsed: addUnique(current.modesUsed, tripModes),
      recentCompletedTrips: [record, ...current.recentCompletedTrips].slice(0, 10),
    };

    const nextBadges = evaluateLagosAchievements(nextData);
    const newlyUnlockedBadges = nextBadges.filter(
      (b) => b.unlocked && !prevUnlockedIds.has(b.id)
    );

    set({
      ...nextData,
      isHydrated: true,
      badges: nextBadges,
    });
    await SafeStorage.setItemAsync(PROGRESS_STORAGE_KEY, JSON.stringify(nextData));

    return { recorded: true, newlyUnlockedBadges };
  },

  resetProgress: async () => {
    set({
      ...EMPTY_PROGRESS,
      isHydrated: true,
      badges: evaluateLagosAchievements(EMPTY_PROGRESS),
    });
    await SafeStorage.setItemAsync(PROGRESS_STORAGE_KEY, JSON.stringify(EMPTY_PROGRESS));
  },
}));
