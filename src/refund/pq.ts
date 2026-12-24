import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { Address, hash, nativeToScVal, type xdr } from '@stellar/stellar-sdk';
import { invoke, type StellarAccess } from '../relayer/stellar.ts';
import { sentOf, type Sent, type Settler } from './stellar.ts';

export const SANDBOX_PQ_KEY_FILE = 'data/sandbox-pq-approver.json';

interface SandboxPqKey {
  publicKey: string;
  secret: string;
}

const CONTEXT = new TextEncoder().encode('inflowtrace-approval-v1');
const ACTION = { refund: 1, credit: 2 } as const;

const be = (value: bigint, bytes: number): Buffer =>
  Buffer.from(
    BigInt.asUintN(bytes * 8, value)
      .toString(16)
      .padStart(bytes * 2, '0'),
    'hex',
  );

export const pqKeyId = (publicKey: string): string => Buffer.from(hash(Buffer.from(publicKey, 'hex'))).toString('hex');

export const pqApproverMatches = (listed: string | undefined, publicKey: string): boolean =>
  listed !== undefined && listed === pqKeyId(publicKey);

export interface ApprovalFields {
  networkPassphrase: string;
  treasury: string;
  action: keyof typeof ACTION;
  domain: number;
  nonce: string;
  amount: bigint;
  target: Buffer;
}

export const approvalMessage = (f: ApprovalFields): Buffer =>
  Buffer.concat([
    hash(Buffer.from(f.networkPassphrase)),
    new Address(f.treasury).toScVal().toXdr(),
    Buffer.from([ACTION[f.action]]),
    be(BigInt(f.domain), 4),
    Buffer.from(f.nonce.replace(/^0x/, ''), 'hex'),
    be(f.amount, 16),
    f.target,
  ]);

export const signApproval = (secret: string, fields: ApprovalFields): Buffer =>
  Buffer.from(
    ml_dsa44.sign(approvalMessage(fields), ml_dsa44.keygen(Buffer.from(secret, 'hex')).secretKey, { context: CONTEXT }),
  );

export const verifyApproval = (publicKey: string, fields: ApprovalFields, signature: string): boolean =>
  ml_dsa44.verify(Buffer.from(signature, 'hex'), approvalMessage(fields), Buffer.from(publicKey, 'hex'), {
    context: CONTEXT,
  });

export interface PqSettlerOptions extends StellarAccess {
  treasury: string;
  key: SandboxPqKey;
  amount: bigint;
  burner: string;
}

export function createPqSettler(options: PqSettlerOptions): Pick<Settler, 'settleRefund' | 'settleCredit'> {
  const { treasury, key, amount, networkPassphrase } = options;
  const publicKey = Buffer.from(key.publicKey, 'hex');
  const settle = async (
    method: string,
    action: keyof typeof ACTION,
    domain: number,
    nonce: string,
    target: Buffer,
    extra: xdr.ScVal[],
    onSigned?: (hash: string, expires: number) => void,
  ): Promise<Sent> => {
    const signature = signApproval(key.secret, { networkPassphrase, treasury, action, domain, nonce, amount, target });
    const args = [
      nativeToScVal(publicKey, { type: 'bytes' }),
      nativeToScVal(signature, { type: 'bytes' }),
      nativeToScVal(domain, { type: 'u32' }),
      nativeToScVal(Buffer.from(nonce.replace(/^0x/, ''), 'hex'), { type: 'bytes' }),
      ...extra,
    ];
    return sentOf(await invoke(options, treasury, method, args, onSigned));
  };
  return {
    settleRefund: (domain, nonce, onSigned) =>
      settle(
        'settle_refund_pq',
        'refund',
        domain,
        nonce,
        Buffer.concat([Buffer.alloc(12), Buffer.from(options.burner.replace(/^0x/, ''), 'hex')]),
        [],
        onSigned,
      ),
    settleCredit: (domain, nonce, customerId, onSigned) =>
      settle(
        'settle_credit_pq',
        'credit',
        domain,
        nonce,
        be(customerId, 8),
        [nativeToScVal(customerId, { type: 'u64' })],
        onSigned,
      ),
  };
}
