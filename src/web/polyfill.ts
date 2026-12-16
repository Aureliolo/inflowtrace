// The trailing slash picks the npm package, not Node's built-in.
import { Buffer } from 'buffer/';

// The Stellar SDK and the scan read Buffer as a global, which browsers do not have.
Object.assign(globalThis, { Buffer });
