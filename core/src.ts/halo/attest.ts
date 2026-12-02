/**
 * LibHaLo - Programmatically interact with HaLo tags from the web browser, mobile application or the desktop.
 * Copyright by Arx Research, Inc., a Delaware corporation
 * License: MIT
 */

import {Buffer} from 'buffer';
import {sha256} from "js-sha256";
import {secp256k1} from '@noble/curves/secp256k1';
import {HaloLogicError} from "./exceptions.js";

const HALO_ATTEST_ROOT_KEYS = [
    '029502cb849e4d9e451687a239f3feee74e0c0cdebb10dc8c2a00b3744ffdafb35'
];

interface VerifyKeyAttestArgs {
    keyNo: number
    publicKey: string
    attestSig: string
    attestPublicKey: string
    rootAttestSig: string
    rootPublicKeys?: string[]
}

function hexToBuf(value: string, name: string) {
    if (typeof value !== "string" || !/^([0-9a-fA-F]{2})+$/.test(value)) {
        throw new HaloLogicError("The " + name + " parameter must be a hex string.");
    }

    return Buffer.from(value, 'hex');
}

function verifyDER(sig: Buffer, digest: string, publicKey: string) {
    try {
        return secp256k1.verify(sig, Buffer.from(digest, 'hex'), Buffer.from(publicKey, 'hex'), {lowS: false});
    } catch (e) {
        return false;
    }
}

function verifyRootAttest(attestPublicKey: string, rootAttestSig: string, rootPublicKeys?: string[]) {
    const pkBuf = hexToBuf(attestPublicKey, "attestPublicKey");
    const sigBuf = hexToBuf(rootAttestSig, "rootAttestSig");
    const digest = sha256(Buffer.concat([
        Buffer.from([0x19]),
        Buffer.from("Attest pk2:\n"),
        pkBuf
    ]));

    return (rootPublicKeys ?? HALO_ATTEST_ROOT_KEYS)
        .some((root) => verifyDER(sigBuf.subarray(2), digest, root));
}

function verifySlotAttest(keyNo: number, publicKey: string, attestSig: string, attestPublicKey: string) {
    if (!Number.isInteger(keyNo) || keyNo < 0 || keyNo > 255) {
        throw new HaloLogicError("The keyNo parameter must be an integer between 0 and 255.");
    }

    const digest = sha256(Buffer.concat([
        Buffer.from([0x19]),
        Buffer.from("Key attest:\n"),
        Buffer.from([keyNo]),
        hexToBuf(publicKey, "publicKey")
    ]));

    return verifyDER(hexToBuf(attestSig, "attestSig"), digest, hexToBuf(attestPublicKey, "attestPublicKey").toString('hex'));
}

function verifyKeyAttest(args: VerifyKeyAttestArgs) {
    return verifyRootAttest(args.attestPublicKey, args.rootAttestSig, args.rootPublicKeys)
        && verifySlotAttest(args.keyNo, args.publicKey, args.attestSig, args.attestPublicKey);
}

export {
    HALO_ATTEST_ROOT_KEYS,
    verifyRootAttest,
    verifySlotAttest,
    verifyKeyAttest
};
