export interface CliResult {
  code: number;
  out: string;
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const errorName = (error: unknown, otherwise = 'Error'): string =>
  error instanceof Error ? error.name : otherwise;

export function readIfThere(read: (path: string) => string, path: string): string | undefined {
  try {
    return read(path);
  } catch (error) {
    const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
    if (code === 'ENOENT' || cause?.code === 'ENOENT') return undefined;
    throw error;
  }
}

export const notStarted = (error: unknown): CliResult => ({
  code: 1,
  out: `Cannot start: ${messageOf(error)}\nNothing was run.`,
});
