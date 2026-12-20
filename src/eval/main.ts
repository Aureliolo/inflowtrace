import { evaluate, renderDecisionTable, renderTable } from './ranking-eval.ts';

const tallies = evaluate();
console.log(`${renderDecisionTable(tallies)}\n\n${renderTable(tallies)}`);
