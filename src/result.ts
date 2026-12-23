export interface CliResult {
  code: number;
  out: string;
}

export const notStarted = (error: unknown): CliResult => ({
  code: 1,
  out: `Cannot start: ${error instanceof Error ? error.message : String(error)}\nNothing was run.`,
});
