export const UNIT = 10000000n;
export function formatUsdc(units) {
    return `${String(units / UNIT)}.${String(units % UNIT)
        .padStart(7, '0')
        .replace(/0+$/, '')
        .padEnd(2, '0')}`;
}
