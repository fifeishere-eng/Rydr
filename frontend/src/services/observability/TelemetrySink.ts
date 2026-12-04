import { LogEntry, LogSink } from './LogSink';
import { LogLevel } from './SamplingPolicy';
import { TelemetryOrchestrator } from './TelemetryOrchestrator';

export class TelemetrySink implements LogSink {
  emit(entry: LogEntry): void {
    // We only pipe high-severity developer logs into telemetry 
    // to keep business metrics clean, but ensure we don't miss crashes.
    if (entry.level === LogLevel.ERROR || entry.level === LogLevel.FATAL) {
      TelemetryOrchestrator.getInstance().enqueueLog(entry);
    }
  }
}
