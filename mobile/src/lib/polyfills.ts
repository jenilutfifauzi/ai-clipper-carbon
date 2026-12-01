// Web globals the shared modules (ports of frontend/src) use that Hermes lacks or only stubs.
// Imported first by the root layout, before any shared module is evaluated.
import * as Crypto from "expo-crypto";
import "react-native-url-polyfill/auto";

type WebCrypto = { randomUUID?: () => string; getRandomValues?: <T extends ArrayBufferView | null>(array: T) => T };
const scope = globalThis as unknown as { crypto?: WebCrypto };
scope.crypto ??= {};
scope.crypto.randomUUID ??= () => Crypto.randomUUID();
scope.crypto.getRandomValues ??= (array) => Crypto.getRandomValues(array as never) as typeof array;
