export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
  FATAL = 4,
}

export class SamplingPolicy {
  // Configured percentages: 0 to 1
  private static samplingRates = {
    [LogLevel.DEBUG]: 0.0,
    [LogLevel.INFO]: 0.05,
    [LogLevel.WARN]: 0.25,
    [LogLevel.ERROR]: 1.0,
    [LogLevel.FATAL]: 1.0,
  };

  static shouldLog(level: LogLevel): boolean {
    const rate = this.samplingRates[level];
    if (rate >= 1.0) return true;
    if (rate <= 0.0) return false;
    return Math.random() < rate;
  }
  
  static shouldLogTelemetryEvent(isCritical: boolean): boolean {
    // 100% sampling for Navigation Critical events
    if (isCritical) return true;
    
    // Otherwise sample non-critical telemetry at maybe 10%
    return Math.random() < 0.1;
  }
}
