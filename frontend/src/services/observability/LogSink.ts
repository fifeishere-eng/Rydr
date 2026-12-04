import { LogLevel } from './SamplingPolicy';

export interface LogEntry {
  level: LogLevel;
  message: string;
  timestamp: string;
  traceId?: string;
  metadata?: Record<string, any>;
}

export interface LogSink {
  emit(entry: LogEntry): void;
}
