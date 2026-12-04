import { TelemetryPayload } from '../../types/telemetry';
import { LogEntry } from './LogSink';
import { apiClient } from '../../api/client';

const SENSITIVE_KEYS = new Set(['latitude', 'longitude', 'lat', 'lng', 'raw_location', 'coords']);

function stripSensitive(obj: any): any {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripSensitive);
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!SENSITIVE_KEYS.has(k.toLowerCase())) {
      clean[k] = stripSensitive(v);
    }
  }
  return clean;
}

export class TelemetryOrchestrator {
  private static instance: TelemetryOrchestrator;
  private eventQueue: TelemetryPayload[] = [];
  private logQueue: LogEntry[] = [];
  private batchSize = 10;
  private maxQueueLength = 200;
  private syncInterval: any = null;

  private constructor() {
    this.startSyncEngine();
  }

  static getInstance(): TelemetryOrchestrator {
    if (!this.instance) {
      this.instance = new TelemetryOrchestrator();
    }
    return this.instance;
  }

  enqueueEvent(payload: TelemetryPayload) {
    const sanitized: TelemetryPayload = {
      ...payload,
      data: stripSensitive(payload.data || {}),
    };
    this.eventQueue.push(sanitized);
    if (this.eventQueue.length > this.maxQueueLength) {
      this.eventQueue.shift();
    }
    if (this.eventQueue.length >= this.batchSize) {
      this.flushAll();
    }
  }

  enqueueLog(entry: LogEntry) {
    this.logQueue.push(entry);
    if (this.logQueue.length > this.maxQueueLength) {
      this.logQueue.shift();
    }
    if (this.logQueue.length >= this.batchSize) {
      this.flushAll();
    }
  }

  private startSyncEngine() {
    this.syncInterval = setInterval(() => {
      this.flushAll();
    }, 30000);
  }

  async flushAll() {
    if (this.eventQueue.length === 0 && this.logQueue.length === 0) return;

    const eventsBatch = [...this.eventQueue];
    const logsBatch = [...this.logQueue];
    this.eventQueue = [];
    this.logQueue = [];

    try {
      await apiClient.post('/telemetry/batch', {
        events: eventsBatch,
        logs: logsBatch,
      });
    } catch {
      // Re-queue up to maxQueueLength on network failure without crashing UI
      this.eventQueue = [...eventsBatch, ...this.eventQueue].slice(-this.maxQueueLength);
      this.logQueue = [...logsBatch, ...this.logQueue].slice(-this.maxQueueLength);
    }
  }
}
