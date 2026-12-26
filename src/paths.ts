import { fileURLToPath } from 'node:url';

export const root = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));
export const DEPLOYMENTS = 'data/deployments.json';
