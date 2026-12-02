/**
 * LibHaLo - Programmatically interact with HaLo tags from the web browser, mobile application or the desktop.
 * Copyright by Arx Research, Inc., a Delaware corporation
 * License: MIT
 */

import {
    HaloTagError,
    HaloLogicError,
    NFCPermissionRequestDenied,
    NFCMethodNotSupported,
    NFCAbortedError,
    NFCOperationError,
    NFCBadTransportError,
    NFCBridgeConsentError
} from "../halo/exceptions.js";
import {BaseHaloAPI} from "../halo/cmd_exec.js";
import {HaloSimulator, SimHaloAPI} from "../halo/simulator.js";
import {
    parsePublicKeys, convertSignature, recoverPublicKey, sigToDer,
    SECP256k1_ORDER, BJJ_ORDER
} from "../halo/util.js";
import {verifySignResult} from "../halo/commands.js";
import {
    HALO_ATTEST_ROOT_KEYS, verifyKeyAttest, verifyRootAttest, verifySlotAttest
} from "../halo/attest.js";
import {ISO7816_SELECT_CMDS} from "../aid.js";

/**
 * The LibHaLo stable API. Please don't depend on the functions imported from anywhere else
 * except the lib's api/ subdirectory. The library's structure is subject to change in the next versions.
 */
export {
    BaseHaloAPI,

    // internal - for testing
    HaloSimulator,
    SimHaloAPI,

    // exported utils
    parsePublicKeys as haloParsePublicKeys,
    convertSignature as haloConvertSignature,
    recoverPublicKey as haloRecoverPublicKey,
    sigToDer as haloSignatureToDer,
    verifySignResult as haloVerifySignResult,
    verifyKeyAttest as haloVerifyKeyAttest,
    verifyRootAttest as haloVerifyRootAttest,
    verifySlotAttest as haloVerifySlotAttest,
    HALO_ATTEST_ROOT_KEYS,

    SECP256k1_ORDER,
    BJJ_ORDER,
    ISO7816_SELECT_CMDS,

    // exceptions
    HaloTagError,
    HaloLogicError,
    NFCPermissionRequestDenied,
    NFCMethodNotSupported,
    NFCAbortedError,
    NFCOperationError,
    NFCBadTransportError,
    NFCBridgeConsentError
};
