export interface SyncableLocation {
  id?: string;
  name?: string;
  address: string;
  city?: string;
  latitude: number;
  longitude: number;
  last_visited_at?: string;
  category?: string;
  isTransitStop?: boolean;
  busStopId?: string | null;
  syncPending?: boolean;
}

export interface ReconcileSavedPlacesResult {
  merged: SyncableLocation[];
  toCreate: SyncableLocation[];
  toUpdate: SyncableLocation[];
  toDeleteIds: string[];
}

function normalizeLabel(name?: string): string {
  return (name || '').trim().toLowerCase();
}

function sameLocationIdentity(a: SyncableLocation, b: SyncableLocation): boolean {
  if (a.id && b.id && !a.id.startsWith('saved-') && !b.id.startsWith('saved-') && a.id === b.id) {
    return true;
  }
  const nameA = normalizeLabel(a.name);
  const nameB = normalizeLabel(b.name);
  if (nameA && nameB && nameA === nameB) {
    return true;
  }
  const addrA = (a.address || '').trim().toLowerCase();
  const addrB = (b.address || '').trim().toLowerCase();
  if (addrA && addrB && addrA === addrB) {
    return Math.abs(a.latitude - b.latitude) < 0.001 && Math.abs(a.longitude - b.longitude) < 0.001;
  }
  return false;
}

export function isLocalOnlySavedPlaceId(id?: string): boolean {
  return !id || id.startsWith('saved-');
}

/**
 * Reconciles device-local saved places against cloud records without losing
 * offline/guest local-only entries or pending local edits.
 */
export function reconcileSavedLocations(input: {
  localSaved: SyncableLocation[];
  remoteSaved: SyncableLocation[];
  pendingDeletedIds?: string[];
}): ReconcileSavedPlacesResult {
  const deletedSet = new Set(input.pendingDeletedIds || []);
  const toCreate: SyncableLocation[] = [];
  const toUpdate: SyncableLocation[] = [];
  const toDeleteIds: string[] = [];
  const merged: SyncableLocation[] = [];

  for (const remote of input.remoteSaved) {
    if (remote.id && deletedSet.has(remote.id)) {
      toDeleteIds.push(remote.id);
      continue;
    }

    const matchingLocal = input.localSaved.find((loc) => sameLocationIdentity(loc, remote));
    if (matchingLocal && matchingLocal.syncPending) {
      const updatedRecord: SyncableLocation = {
        ...remote,
        ...matchingLocal,
        id: remote.id,
        syncPending: true,
      };
      toUpdate.push(updatedRecord);
      merged.push(updatedRecord);
    } else {
      merged.push({ ...remote, syncPending: false });
    }
  }

  for (const local of input.localSaved) {
    if (local.id && deletedSet.has(local.id)) {
      continue;
    }
    const alreadyInMerged = merged.some((m) => sameLocationIdentity(m, local));
    if (alreadyInMerged) {
      continue;
    }

    const isUnsyncedLocalRecord =
      Boolean(local.syncPending) || isLocalOnlySavedPlaceId(local.id);
    if (isUnsyncedLocalRecord) {
      const pendingCopy: SyncableLocation = { ...local, syncPending: true };
      toCreate.push(pendingCopy);
      merged.push(pendingCopy);
    }
  }

  return { merged, toCreate, toUpdate, toDeleteIds };
}

export function reconcileRecentDestinations(
  localRecents: SyncableLocation[],
  remoteRecents: SyncableLocation[],
  limit = 6
): SyncableLocation[] {
  const combined: SyncableLocation[] = [];

  const all = [...localRecents, ...remoteRecents].sort((a, b) => {
    const timeA = a.last_visited_at ? Date.parse(a.last_visited_at) : 0;
    const timeB = b.last_visited_at ? Date.parse(b.last_visited_at) : 0;
    return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
  });

  for (const item of all) {
    const duplicate = combined.some(
      (existing) =>
        (item.id && existing.id === item.id) ||
        (item.address || '').trim().toLowerCase() === (existing.address || '').trim().toLowerCase() ||
        (item.name &&
          existing.name &&
          item.name.trim().toLowerCase() === existing.name.trim().toLowerCase())
    );
    if (!duplicate) {
      combined.push(item);
    }
    if (combined.length >= limit) {
      break;
    }
  }

  return combined;
}
