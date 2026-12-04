import { LogLevel, SamplingPolicy } from './SamplingPolicy';
import { LogEntry, LogSink } from './LogSink';

export class LoggingService {
  private static instance: LoggingService;
  private sinks: LogSink[] = [];
  private currentTraceId: string | undefined;

  private constructor() {}

  static getInstance(): LoggingService {
    if (!this.instance) {
      this.instance = new LoggingService();
    }
    return this.instance;
  }

  addSink(sink: LogSink) {
    this.sinks.push(sink);
  }

  setTraceId(traceId: string) {
    this.currentTraceId = traceId;
  }
  
  clearTraceId() {
    this.currentTraceId = undefined;
  }

  debug(message: string, metadata?: Record<string, any>) {
    this.log(LogLevel.DEBUG, message, metadata);
  }

  info(message: string, metadata?: Record<string, any>) {
    this.log(LogLevel.INFO, message, metadata);
  }

  warn(message: string, metadata?: Record<string, any>) {
    this.log(LogLevel.WARN, message, metadata);
  }

  error(message: string, metadata?: Record<string, any>) {
    this.log(LogLevel.ERROR, message, metadata);
  }

  fatal(message: string, metadata?: Record<string, any>) {
    this.log(LogLevel.FATAL, message, metadata);
  }

  private log(level: LogLevel, message: string, metadata?: Record<string, any>) {
    if (!SamplingPolicy.shouldLog(level)) {
      return;
    }

    const entry: LogEntry = {
      level,
      message,
      timestamp: new Date().toISOString(),
      traceId: this.currentTraceId,
      metadata
    };

    this.sinks.forEach(sink => {
      try {
        sink.emit(entry);
      } catch (e) {
        console.error('[LoggingService] Sink failed to emit log', e);
      }
    });
  }
}
