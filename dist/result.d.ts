export interface CliResult {
    code: number;
    out: string;
}
export declare const messageOf: (error: unknown) => string;
export declare const errorName: (error: unknown, otherwise?: string) => string;
export declare function readIfThere(read: (path: string) => string, path: string): string | undefined;
export declare const notStarted: (error: unknown) => CliResult;
