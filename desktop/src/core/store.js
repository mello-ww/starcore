// What the app keeps between runs: the list of servers, and each server's session token. The
// caller supplies how a file is read and written and how text is encrypted, so the rules here
// run without the shell. A token is only ever written encrypted; where the system offers no
// encryption it lives in memory and the next run signs in again.

import { addServer, emptyState, normalizeOrigin } from "./servers.js";

const SERVERS_FILE = "servers.json";
const TOKENS_FILE = "tokens.json";
const ID = /^[A-Za-z0-9-]{1,64}$/;

function validId(id) {
    return typeof id === "string" && ID.test(id);
}

function parseObject(text) {
    if (typeof text !== "string") return null;
    try {
        const value = JSON.parse(text);
        return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

export function createStore({ read, write, encrypt, decrypt, canEncrypt }) {
    const held = new Map();

    function tokensOnDisk() {
        const tokens = new Map();
        for (const [id, value] of Object.entries(parseObject(read(TOKENS_FILE)) ?? {})) {
            if (validId(id) && typeof value === "string") tokens.set(id, value);
        }
        return tokens;
    }

    function writeTokens(tokens) {
        write(TOKENS_FILE, JSON.stringify(Object.fromEntries(tokens), null, 2));
    }

    // The file is the owner's to edit, so every entry is checked again on the way in: one
    // whose address is no origin, whose id could not name a storage partition, or that
    // repeats an id is left out.
    function state() {
        const saved = parseObject(read(SERVERS_FILE));
        let result = emptyState();
        for (const entry of Array.isArray(saved?.servers) ? saved.servers : []) {
            if (entry === null || typeof entry !== "object" || !validId(entry.id)) continue;
            if (result.servers.some((server) => server.id === entry.id)) continue;
            const address = normalizeOrigin(entry.origin);
            if (!address.ok) continue;
            result = addServer(result, { name: entry.name, origin: address.origin }, () => entry.id);
        }
        const known = result.servers.some((server) => server.id === saved?.active);
        return { servers: result.servers, active: known ? saved.active : (result.servers[0]?.id ?? null) };
    }

    function save(next) {
        write(SERVERS_FILE, JSON.stringify({ servers: next.servers, active: next.active }, null, 2));
    }

    function token(id) {
        if (!validId(id)) return null;
        if (held.has(id)) return held.get(id);
        const stored = tokensOnDisk().get(id);
        if (stored === undefined || !canEncrypt()) return null;
        try {
            const value = decrypt(Buffer.from(stored, "base64"));
            if (typeof value !== "string" || value === "") return null;
            held.set(id, value);
            return value;
        } catch {
            return null;
        }
    }

    function setToken(id, value) {
        if (!validId(id) || typeof value !== "string" || value === "") return;
        held.set(id, value);
        if (!canEncrypt()) return;
        const tokens = tokensOnDisk();
        tokens.set(id, Buffer.from(encrypt(value)).toString("base64"));
        writeTokens(tokens);
    }

    function clearToken(id) {
        held.delete(id);
        const tokens = tokensOnDisk();
        if (tokens.delete(id)) writeTokens(tokens);
    }

    return { state, save, token, setToken, clearToken };
}
