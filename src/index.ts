import { StrKey } from '@stellar/stellar-sdk/base';

export function isContractAddress(address: string): boolean {
  return StrKey.isValidContract(address);
}
