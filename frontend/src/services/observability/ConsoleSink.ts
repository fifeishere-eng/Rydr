import { LogEntry, LogSink } from './LogSink';
import { LogLevel } from './SamplingPolicy';

export class ConsoleSink implements LogSink {
  emit(entry: LogEntry): void {
    const prefix = entry.traceId ? `[Trace: ${entry.traceId}]` : '[Sys]';
    
    switch (entry.level) {
      case LogLevel.DEBUG:
        console.debug(`${prefix} ${entry.message}`, entry.metadata || '');
        break;
      case LogLevel.INFO:
        console.info(`${prefix} ${entry.message}`, entry.metadata || '');
        break;
      case LogLevel.WARN:
        console.warn(`${prefix} ${entry.message}`, entry.metadata || '');
        break;
      case LogLevel.ERROR:
      case LogLevel.FATAL:
        console.error(`${prefix} ${entry.message}`, entry.metadata || '');
        break;
    }
  }
}
