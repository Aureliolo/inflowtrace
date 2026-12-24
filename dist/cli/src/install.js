import { dispatch, netIo } from "./help.js";
import { memosCommand } from "./memos/command.js";
const CLONE_ONLY = new Set(('guard recover approve w deposit-address burn relay watch refund receive-refund credit release ' +
    'payout pay scan attack demo deploy-factory deploy').split(' '));
const args = process.argv.slice(2);
const [name = ''] = args;
if (CLONE_ONLY.has(name)) {
    const clone = 'git clone https://github.com/Aureliolo/inflowtrace.git';
    console.error(`inflowtrace ${name} needs a clone. Run "${clone}", then "npm ci" in the inflowtrace folder.`);
    process.exitCode = 2;
}
else {
    const manifest = new URL('../../../package.json', import.meta.url);
    const { code, out } = await dispatch(args, { memos: memosCommand }, manifest, () => netIo);
    if (out !== '')
        console.log(out.trimEnd());
    process.exitCode = code;
}
