export const notStarted = (error) => ({
    code: 1,
    out: `Cannot start: ${error instanceof Error ? error.message : String(error)}\nNothing was run.`,
});
