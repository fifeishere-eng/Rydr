export interface TrustedShareLocation {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  capturedAtIso: string;
}

export interface TrustedShareSession {
  isActive: boolean;
  startedAtIso: string | null;
  lastSharedAtIso: string | null;
  lastSharedMessage: string | null;
  lastSharedCoords: TrustedShareLocation | null;
}

export interface BuildTrustedShareInput {
  originName: string;
  destinationName: string;
  currentStageTitle: string;
  currentModeLabel?: string | null;
  boardingOrAlightingStop?: string | null;
  passengerCoords: {
    latitude: number;
    longitude: number;
    accuracy?: number | null;
  } | null;
  timestampIso?: string;
}

export interface SafetyGuidanceItem {
  id: string;
  title: string;
  detail: string;
}

export const SAFETY_GUIDANCE_ITEMS: SafetyGuidanceItem[] = [
  {
    id: 'confirm-route',
    title: 'Confirm destination before boarding',
    detail:
      'State your alighting stop clearly to the conductor or driver and confirm it matches your route direction before entering the vehicle.',
  },
  {
    id: 'watch-direction',
    title: 'Check direction on unfamiliar corridors',
    detail:
      'Rydr checks whether your device GPS appears off route or moving away from your intended stop, but one-way detours happen in Lagos — confirm calmly with passengers or the conductor if unsure.',
  },
  {
    id: 'share-trusted',
    title: 'Share a trip update with someone you trust',
    detail:
      'Before or during an unfamiliar trip, share your route summary and last known GPS point with a trusted friend or family member.',
  },
  {
    id: 'safe-alighting',
    title: 'Alight at busy, well-lit public stops',
    detail:
      'Especially after dusk or in an area you do not know well, wait inside populated terminals or known stops if you need to re-check directions.',
  },
  {
    id: 'honest-limits',
    title: 'Honest scope & emergency disclaimer',
    detail:
      'Rydr tracks your own device location only. It does not monitor buses or drivers, guarantee physical safety, or dispatch emergency services. In an urgent situation, reach out directly to trusted contacts or official local authorities.',
  },
];

export function formatShareTimestamp(isoString: string): string {
  try {
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return isoString;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return isoString;
  }
}

export function buildTrustedJourneyShareMessage(input: BuildTrustedShareInput): string {
  const ts = input.timestampIso || new Date().toISOString();
  const timeLabel = formatShareTimestamp(ts);

  const lines: string[] = [
    `Rydr Trip Update (shared at ${timeLabel})`,
    `From: ${input.originName || 'Starting location'}`,
    `To: ${input.destinationName || 'Destination'}`,
    `Current step: ${input.currentStageTitle}`,
  ];

  if (input.currentModeLabel) {
    lines.push(`Mode: ${input.currentModeLabel}`);
  }
  if (input.boardingOrAlightingStop) {
    lines.push(`Stop reference: ${input.boardingOrAlightingStop}`);
  }

  if (
    input.passengerCoords &&
    Number.isFinite(input.passengerCoords.latitude) &&
    Number.isFinite(input.passengerCoords.longitude)
  ) {
    const lat = input.passengerCoords.latitude.toFixed(5);
    const lng = input.passengerCoords.longitude.toFixed(5);
    const accPart =
      typeof input.passengerCoords.accuracy === 'number' &&
      Number.isFinite(input.passengerCoords.accuracy) &&
      input.passengerCoords.accuracy > 0
        ? ` (±${Math.round(input.passengerCoords.accuracy)}m)`
        : '';
    lines.push(`Last passenger GPS: ${lat}, ${lng}${accPart}`);
    lines.push(`Map link: https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`);
  } else {
    lines.push('Last passenger GPS: Unavailable on device right now (route summary only).');
  }

  lines.push(
    'Note: This is a manual trip snapshot shared from Rydr, not continuous live vehicle tracking.'
  );
  return lines.join('\n');
}

export function createStoppedShareSession(): TrustedShareSession {
  return {
    isActive: false,
    startedAtIso: null,
    lastSharedAtIso: null,
    lastSharedMessage: null,
    lastSharedCoords: null,
  };
}
