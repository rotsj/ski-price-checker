export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  event: string;
  data?: Record<string, unknown>;
}

export class PipelineLogger {
  private readonly entries: StructuredLogEntry[] = [];
  private readonly silent: boolean;

  constructor(options: { silent?: boolean } = {}) {
    this.silent = Boolean(options.silent);
  }

  log(level: LogLevel, event: string, data?: Record<string, unknown>): void {
    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      event,
      data,
    };
    this.entries.push(entry);

    if (!this.silent) {
      const line = JSON.stringify(entry);
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
      else console.log(line);
    }
  }

  info(event: string, data?: Record<string, unknown>): void {
    this.log('info', event, data);
  }

  warn(event: string, data?: Record<string, unknown>): void {
    this.log('warn', event, data);
  }

  error(event: string, data?: Record<string, unknown>): void {
    this.log('error', event, data);
  }

  debug(event: string, data?: Record<string, unknown>): void {
    this.log('debug', event, data);
  }

  getEntries(): StructuredLogEntry[] {
    return [...this.entries];
  }
}
