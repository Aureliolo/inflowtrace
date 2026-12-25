export const messageOf = (error) => (error instanceof Error ? error.message : String(error));
export function readIfThere(read, path) {
    try {
        return read(path);
    }
    catch (error) {
        const { code, cause } = error;
        if (code === 'ENOENT' || cause?.code === 'ENOENT')
            return undefined;
        throw error;
    }
}
export const notStarted = (error) => ({
    code: 1,
    out: `Cannot start: ${messageOf(error)}\nNothing was run.`,
});
