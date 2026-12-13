import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, api } from './api';
import type { TableRow, TablesResponse } from './api';
import {
  aiPlayingSinceByTable,
  aiSetBilledTables,
  aiTableStates,
  readCameraTableMap,
  resolveCameraTableMapping,
  sanitizeCameraTableMap,
  writeCameraTableMap,
} from './cameraAi';
import type { AiSnapshot, AiTable, AiTableState, CameraTableMap } from './cameraAi';
import { useCameraAi } from './useCameraAi';
import type { CameraAiState } from './useCameraAi';
import { useToast } from './ui/components';

export type CameraAiMode = 'confirm' | 'auto';

export interface UnbilledAlertItem {
  tableId: number;
  tableName: string;
  playingSince: string;
}

export interface AutoOpenedNotice {
  tableId: number;
  tableName: string;
}

export interface CameraAiContextValue extends CameraAiState {
  venueId: number;
  isOwner: boolean;
  canOperate: boolean;
  mode: CameraAiMode;
  setMode: (next: CameraAiMode) => void;
  aiStates: Map<number, AiTableState>;
  activeTables: TableRow[];
  tableMap: CameraTableMap;
  setTableMap: (next: CameraTableMap) => void;
  tablesLoaded: boolean;
  tablesVersion: number;
  reloadTables: () => void;
  unbilledAlerts: UnbilledAlertItem[];
  autoOpenedNotices: AutoOpenedNotice[];
  openingTableId: number | null;
  openAlertTable: (tableId: number, tableName: string) => Promise<void>;
  snoozeAlertTable: (tableId: number) => void;
  dismissAutoOpened: (tableId: number) => void;
}

const MODE_KEY = 'sb.cameraAi.mode';
const LOCKED_KEY = 'sb.cameraAi.locked';
const TABLES_POLL_MS = 5000;
const SNOOZE_MS = 5 * 60 * 1000;
const UNLOCK_EXTRA_SECONDS = 15;
const DEFAULT_UNLOCK_SECONDS = 30;

function unlockHoldMs(snapshot: AiSnapshot): number {
  const presence = snapshot.decision_config?.presence_seconds;
  if (typeof presence === 'number' && Number.isFinite(presence) && presence > 0) {
    return (presence + UNLOCK_EXTRA_SECONDS) * 1000;
  }
  return DEFAULT_UNLOCK_SECONDS * 1000;
}

function readMode(): CameraAiMode {
  try {
    return window.localStorage.getItem(MODE_KEY) === 'auto' ? 'auto' : 'confirm';
  } catch {
    return 'confirm';
  }
}

function writeMode(mode: CameraAiMode): void {
  try {
    window.localStorage.setItem(MODE_KEY, mode);
  } catch {
    // Bỏ qua khi trình duyệt chặn bộ nhớ cục bộ.
  }
}

function readLocked(): Set<number> {
  try {
    const raw = window.localStorage.getItem(LOCKED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    const ids = new Set<number>();
    for (const item of parsed) {
      if (typeof item === 'number' && Number.isInteger(item) && item > 0) {
        ids.add(item);
      }
    }
    return ids;
  } catch {
    return new Set();
  }
}

function writeLocked(ids: Set<number>): void {
  try {
    window.localStorage.setItem(LOCKED_KEY, JSON.stringify(Array.from(ids).sort((a, b) => a - b)));
  } catch {
    // Bỏ qua khi trình duyệt chặn bộ nhớ cục bộ.
  }
}

const CameraAiContext = createContext<CameraAiContextValue | null>(null);

export function useCameraAiContext(): CameraAiContextValue | null {
  return useContext(CameraAiContext);
}

export function CameraAiProvider({
  venueId,
  isOwner,
  canOperate = true,
  children,
}: {
  venueId: number;
  isOwner: boolean;
  canOperate?: boolean;
  children: ReactNode;
}) {
  const ai = useCameraAi();
  const toast = useToast();

  const [mode, setModeState] = useState<CameraAiMode>(readMode);
  const [tableMap, setTableMapState] = useState<CameraTableMap>(() => readCameraTableMap(venueId));
  const [tables, setTables] = useState<TableRow[]>([]);
  const [tablesLoaded, setTablesLoaded] = useState(false);
  const [tablesVersion, setTablesVersion] = useState(0);
  const [snoozedUntil, setSnoozedUntil] = useState<Record<number, number>>({});
  const [snoozeTick, setSnoozeTick] = useState(0);
  const [autoOpenedNotices, setAutoOpenedNotices] = useState<AutoOpenedNotice[]>([]);
  const [openingTableId, setOpeningTableId] = useState<number | null>(null);

  const mountedRef = useRef(true);
  const fetchReqIdRef = useRef(0);
  const lockedRef = useRef<Set<number>>(readLocked());
  const emptySinceRef = useRef<Map<number, number>>(new Map());
  const lastSentBilledKeyRef = useRef<string | null>(null);
  const autoOpenForbiddenToastAtRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fetchReqIdRef.current += 1;
    };
  }, []);

  const setMode = useCallback((next: CameraAiMode) => {
    writeMode(next);
    setModeState(next);
  }, []);

  useEffect(() => {
    setTableMapState(readCameraTableMap(venueId));
  }, [venueId]);

  const setTableMap = useCallback((next: CameraTableMap) => {
    const clean = sanitizeCameraTableMap(next);
    writeCameraTableMap(venueId, clean);
    setTableMapState(clean);
  }, [venueId]);

  const fetchTables = useCallback(async () => {
    if (!venueId) return;
    const reqId = ++fetchReqIdRef.current;
    try {
      const response = await api<TablesResponse>(`/venues/${venueId}/tables`);
      if (!mountedRef.current || fetchReqIdRef.current !== reqId) return;
      setTables(response.tables);
      setTablesLoaded(true);
    } catch {
      // Giữ dữ liệu gần nhất; lượt poll sau sẽ thử lại.
    }
  }, [venueId]);

  const reloadTables = useCallback(() => {
    if (ai.phase === 'on') {
      void fetchTables();
    }
  }, [ai.phase, fetchTables]);

  // Chỉ tải bàn của quán mỗi 5 giây khi Camera AI đang bật.
  useEffect(() => {
    if (ai.phase !== 'on') {
      fetchReqIdRef.current += 1;
      if (ai.phase === 'off') {
        setTables([]);
        setTablesLoaded(false);
      }
      return;
    }
    void fetchTables();
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void fetchTables();
      }
    }, TABLES_POLL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [ai.phase, fetchTables]);

  const activeTables = useMemo(
    () => tables.filter(table => table.status === 'ACTIVE'),
    [tables],
  );
  const activeTableIds = useMemo(
    () => activeTables.map(table => table.id),
    [activeTables],
  );
  const resolvedMapping = useMemo(
    () => resolveCameraTableMapping(activeTableIds, tableMap),
    [activeTableIds, tableMap],
  );
  const aiStates = useMemo(
    () => aiTableStates(ai.snapshot, activeTableIds, tableMap),
    [ai.snapshot, activeTableIds, tableMap],
  );
  const playingSinceMap = useMemo(
    () => aiPlayingSinceByTable(ai.snapshot, activeTableIds, tableMap),
    [ai.snapshot, activeTableIds, tableMap],
  );

  // Đồng bộ tập bàn đang có phiên sang dịch vụ AI cục bộ để chặn cảnh báo Telegram trùng.
  const billedAiTableIds = useMemo(() => {
    if (!tablesLoaded) return null;
    const snapshotIds = ai.snapshot && ai.snapshot.tables.length > 0
      ? new Set(ai.snapshot.tables.map(item => item.id))
      : null;
    const venueById = new Map(activeTables.map(t => [t.id, t]));
    const ids: number[] = [];
    for (const [camId, venueTableId] of resolvedMapping.entries()) {
      const table = venueById.get(venueTableId);
      if (table && table.session !== null) {
        if (!snapshotIds || snapshotIds.has(camId)) {
          ids.push(camId);
        }
      }
    }
    return ids.sort((a, b) => a - b);
  }, [tablesLoaded, activeTables, resolvedMapping, ai.snapshot]);

  useEffect(() => {
    if (ai.phase !== 'on') {
      lastSentBilledKeyRef.current = null;
      return;
    }
    if (billedAiTableIds === null) return;
    const key = billedAiTableIds.join(',');
    if (lastSentBilledKeyRef.current === key) return;
    lastSentBilledKeyRef.current = key;
    void aiSetBilledTables(billedAiTableIds).catch(() => {
      if (lastSentBilledKeyRef.current === key) {
        lastSentBilledKeyRef.current = null;
      }
    });
  }, [ai.phase, billedAiTableIds]);

  // Chống mở lại (khoá / mở khoá) và tự động mở bàn khi ở chế độ 'auto'.
  useEffect(() => {
    const emptySince = emptySinceRef.current;
    const aiOnlineReady = ai.phase === 'on' && ai.snapshot !== null && ai.snapshot.camera_ready;
    if (!aiOnlineReady) {
      emptySince.clear();
    }
    if (!tablesLoaded) return;

    const locked = lockedRef.current;
    let lockedChanged = false;

    for (const table of activeTables) {
      if (table.session !== null) {
        emptySince.delete(table.id);
        if (!locked.has(table.id)) {
          locked.add(table.id);
          lockedChanged = true;
        }
      }
    }

    if (aiOnlineReady && ai.snapshot) {
      const now = Date.now();
      const holdMs = unlockHoldMs(ai.snapshot);
      const byAiId = new Map<number, AiTable>();
      for (const item of ai.snapshot.tables) {
        byAiId.set(item.id, item);
      }
      const tracked = new Set<number>();
      const camByVenueId = new Map<number, number>();
      for (const [camId, venueTableId] of resolvedMapping.entries()) {
        camByVenueId.set(venueTableId, camId);
      }
      for (const table of activeTables) {
        if (table.session !== null || !locked.has(table.id)) continue;
        const camId = camByVenueId.get(table.id);
        const aiTable = camId !== undefined ? byAiId.get(camId) : undefined;
        if (aiTable && aiTable.playing_since === null) {
          const since = emptySince.get(table.id);
          if (since === undefined || now < since) {
            emptySince.set(table.id, now);
            tracked.add(table.id);
          } else if (now - since >= holdMs) {
            locked.delete(table.id);
            emptySince.delete(table.id);
            lockedChanged = true;
          } else {
            tracked.add(table.id);
          }
        } else {
          emptySince.delete(table.id);
        }
      }
      for (const id of Array.from(emptySince.keys())) {
        if (!tracked.has(id)) {
          emptySince.delete(id);
        }
      }
    }

    if (lockedChanged) {
      writeLocked(locked);
    }

    if (mode !== 'auto' || !aiOnlineReady || !canOperate) return;

    const toAutoOpen: TableRow[] = [];
    for (const table of activeTables) {
      if (table.session !== null) continue;
      if (locked.has(table.id)) continue;
      const state = aiStates.get(table.id);
      if (state === 'playing' || state === 'unbilled') {
        locked.add(table.id);
        emptySince.delete(table.id);
        toAutoOpen.push(table);
      }
    }

    if (toAutoOpen.length === 0) return;
    writeLocked(locked);

    for (const table of toAutoOpen) {
      void api(`/venues/${venueId}/tables/${table.id}/open`, { body: {} })
        .then(() => {
          if (!mountedRef.current) return;
          setAutoOpenedNotices(prev => [
            { tableId: table.id, tableName: table.name },
            ...prev.filter(item => item.tableId !== table.id),
          ]);
          setTablesVersion(v => v + 1);
          void fetchTables();
        })
        .catch(failure => {
          if (!mountedRef.current) return;
          if (failure instanceof ApiError && failure.status === 403) {
            const now = Date.now();
            if (now - autoOpenForbiddenToastAtRef.current >= 60_000) {
              autoOpenForbiddenToastAtRef.current = now;
              toast('error', `Không tự mở được ${table.name}: ${(failure as Error).message}`);
            }
          } else if (!(failure instanceof ApiError && failure.status === 409)) {
            toast('error', `Không tự mở được ${table.name}: ${(failure as Error).message}`);
          }
          setTablesVersion(v => v + 1);
          void fetchTables();
        });
    }
  }, [tablesLoaded, activeTables, ai.phase, ai.snapshot, aiStates, mode, canOperate, venueId, fetchTables, toast]);

  // Hẹn giờ hết hạn ẩn tạm ("Để sau") 5 phút.
  useEffect(() => {
    const now = Date.now();
    const expiries = Object.values(snoozedUntil).filter(ts => ts > now);
    if (expiries.length === 0) return;
    const delay = Math.max(50, Math.min(...expiries) - now);
    const timer = window.setTimeout(() => {
      setSnoozeTick(t => t + 1);
      setSnoozedUntil(prev => {
        const cutoff = Date.now();
        const next: Record<number, number> = {};
        let changed = false;
        for (const [key, ts] of Object.entries(prev)) {
          if (ts > cutoff) next[Number(key)] = ts;
          else changed = true;
        }
        return changed ? next : prev;
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [snoozedUntil]);

  const snoozeAlertTable = useCallback((tableId: number) => {
    const until = Date.now() + SNOOZE_MS;
    setSnoozedUntil(prev => ({ ...prev, [tableId]: until }));
  }, []);

  const dismissAutoOpened = useCallback((tableId: number) => {
    setAutoOpenedNotices(prev => prev.filter(item => item.tableId !== tableId));
  }, []);

  const openAlertTable = useCallback(async (tableId: number, tableName: string) => {
    if (!canOperate) return;
    setOpeningTableId(tableId);
    try {
      await api(`/venues/${venueId}/tables/${tableId}/open`, { body: {} });
      lockedRef.current.add(tableId);
      emptySinceRef.current.delete(tableId);
      writeLocked(lockedRef.current);
      setSnoozedUntil(prev => {
        if (!(tableId in prev)) return prev;
        const next = { ...prev };
        delete next[tableId];
        return next;
      });
      toast('success', `Đã mở ${tableName}.`);
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) {
        setOpeningTableId(null);
        setTablesVersion(v => v + 1);
      }
      void fetchTables();
    }
  }, [venueId, canOperate, fetchTables, toast]);

  const unbilledAlerts = useMemo<UnbilledAlertItem[]>(() => {
    if (ai.phase !== 'on' || !tablesLoaded || !ai.snapshot?.camera_ready) return [];
    const now = Date.now();
    const items: UnbilledAlertItem[] = [];
    for (const table of activeTables) {
      if (table.session !== null) continue;
      if (aiStates.get(table.id) !== 'unbilled') continue;
      const until = snoozedUntil[table.id];
      if (until !== undefined && until > now) continue;
      const playingSince = playingSinceMap.get(table.id);
      if (!playingSince) continue;
      items.push({
        tableId: table.id,
        tableName: table.name,
        playingSince,
      });
    }
    return items;
  }, [ai.phase, tablesLoaded, ai.snapshot, activeTables, aiStates, playingSinceMap, snoozedUntil, snoozeTick]);

  const value = useMemo<CameraAiContextValue>(() => ({
    ...ai,
    venueId,
    isOwner,
    canOperate,
    mode,
    setMode,
    aiStates,
    activeTables,
    tableMap,
    setTableMap,
    tablesLoaded,
    tablesVersion,
    reloadTables,
    unbilledAlerts,
    autoOpenedNotices,
    openingTableId,
    openAlertTable,
    snoozeAlertTable,
    dismissAutoOpened,
  }), [
    ai,
    venueId,
    isOwner,
    canOperate,
    mode,
    setMode,
    aiStates,
    activeTables,
    tableMap,
    setTableMap,
    tablesLoaded,
    tablesVersion,
    reloadTables,
    unbilledAlerts,
    autoOpenedNotices,
    openingTableId,
    openAlertTable,
    snoozeAlertTable,
    dismissAutoOpened,
  ]);

  return <CameraAiContext.Provider value={value}>{children}</CameraAiContext.Provider>;
}
