export interface CliResult {
  code: number;
  out: string;
}

/** The result of a live command that stopped before sending anything. */
export const notStarted = (error: unknown): CliResult => ({ code: 1, out: `Cannot start: ${error instanceof Error ? error.message : String(error)}\nNothing was run.` });
