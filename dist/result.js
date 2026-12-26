export const messageOf = (error) => (error instanceof Error ? error.message : String(error));
export const errorName = (error, otherwise = 'Error') => error instanceof Error ? error.name : otherwise;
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
