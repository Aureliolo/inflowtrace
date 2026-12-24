#!/usr/bin/env node
// Node refuses to strip types under node_modules, so an install runs the committed build.
await import(import.meta.url.includes('/node_modules/') ? '../dist/cli/src/install.js' : '../src/main.ts');
