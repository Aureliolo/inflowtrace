import { muxedContractAddress } from "../strkey.js";
import { customerOf, unknownOption, usageError } from "./args.js";
export const W_USAGE = 'inflowtrace w <customerId>';
export function runW(args, deployments) {
    try {
        const flag = args.find((a) => a.startsWith('--'));
        if (flag !== undefined)
            throw new Error(unknownOption(flag));
        if (args.length > 1)
            throw new Error('Unexpected argument.');
        const id = customerOf(args[0]);
        return { code: 0, out: muxedContractAddress(deployments().treasury.id, id) };
    }
    catch (error) {
        return usageError(error, W_USAGE);
    }
}
