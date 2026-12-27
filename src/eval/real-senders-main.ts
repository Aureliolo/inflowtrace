import { readFileSync } from 'node:fs';
import { measure, renderClasses, renderNotes, renderPeriods } from './real-senders.ts';

const result = measure(readFileSync(new URL('../../docs/real-senders.txt', import.meta.url), 'utf8'));
console.log(`${renderPeriods(result)}\n\n${renderClasses(result)}\n\n${renderNotes(result)}`);
