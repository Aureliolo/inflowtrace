const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CONTRACT_VERSION = 2 << 3;
const MUXED_CONTRACT_VERSION = 22 << 3;
function crc16(data) {
    let crc = 0;
    for (const byte of data) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++)
            crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc;
}
function encode(version, payload) {
    const body = Uint8Array.from([version, ...payload]);
    const checksum = crc16(body);
    const all = Uint8Array.from([...body, checksum & 0xff, checksum >> 8]);
    let out = '';
    let buffer = 0;
    let bits = 0;
    for (const byte of all) {
        buffer = (buffer << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            out += ALPHABET.charAt((buffer >> bits) & 31);
        }
        buffer &= (1 << bits) - 1;
    }
    return bits > 0 ? out + ALPHABET.charAt((buffer << (5 - bits)) & 31) : out;
}
function decode(address) {
    if (!/^[A-Z2-7]+$/.test(address))
        return undefined;
    const bytes = [];
    let buffer = 0;
    let bits = 0;
    for (const char of address) {
        buffer = (buffer << 5) | ALPHABET.indexOf(char);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((buffer >> bits) & 0xff);
            buffer &= (1 << bits) - 1;
        }
    }
    return Uint8Array.from(bytes);
}
function decodeContract(address) {
    const bytes = decode(address);
    if (bytes?.length !== 35 || bytes[0] !== CONTRACT_VERSION)
        return undefined;
    const checksum = crc16(bytes.subarray(0, 33));
    if ((bytes[33] ?? -1) !== (checksum & 0xff) || (bytes[34] ?? -1) !== checksum >> 8)
        return undefined;
    if (encode(CONTRACT_VERSION, bytes.subarray(1, 33)) !== address)
        return undefined;
    return bytes.subarray(1, 33);
}
export const isValidContract = (address) => decodeContract(address) !== undefined;
export function muxedContractAddress(contract, id) {
    const raw = decodeContract(contract);
    if (raw === undefined)
        throw new Error('The treasury is not a contract address.');
    const idBytes = new Uint8Array(8);
    new DataView(idBytes.buffer).setBigUint64(0, id);
    return encode(MUXED_CONTRACT_VERSION, Uint8Array.from([...raw, ...idBytes]));
}
