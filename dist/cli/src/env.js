import { existsSync } from 'node:fs';
export function loadDotEnv(path = '.env') {
    if (!existsSync(path))
        return false;
    process.loadEnvFile(path);
    return true;
}
