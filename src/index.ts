import { StrKey } from '@stellar/stellar-sdk';

export function isContractAddress(address: string): boolean {
  return StrKey.isValidContract(address);
}
