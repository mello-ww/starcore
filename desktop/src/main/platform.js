// What depends on the system the app runs on. The only file of the shell allowed a call that
// exists on one system and not another.

import { safeStorage } from "electron";

// The name a session opened from this app shows under in the server's list of sessions.
export function deviceName() {
    return "Desktop app";
}

// Whether a token can be written to disk encrypted for the signed-in user. On Linux the
// system's facility can fall back to a key written in plain text beside the data, which is
// no protection: that counts as none, and the token then lives in memory only.
export function canEncrypt() {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform === "linux") return safeStorage.getSelectedStorageBackend() !== "basic_text";
    return true;
}
