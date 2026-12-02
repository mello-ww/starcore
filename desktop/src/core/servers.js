// The servers the app knows, and which one is active. Plain data and plain functions: every
// change returns a new state, nothing here touches the disk or Electron.

const NAME_LIMIT = 60;
const ADDRESS_LIMIT = 2000;
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function refused(error) {
    return { ok: false, error };
}

// What a person types becomes a server's origin (scheme, host, port), or is refused. An
// address without a scheme is taken as http, the way a server on a home network is reached.
export function normalizeOrigin(text) {
    if (typeof text !== "string") return refused("Enter the server's address.");
    const typed = text.trim();
    if (!typed) return refused("Enter the server's address.");
    if (typed.length > ADDRESS_LIMIT) return refused("This address is too long.");
    let url;
    try {
        url = new URL(SCHEME.test(typed) ? typed : `http://${typed}`);
    } catch {
        return refused("This is not an address the app can reach.");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return refused("The address must start with http:// or https://.");
    }
    if (url.username || url.password) {
        return refused("The address must not carry a user name or a password.");
    }
    if (!url.hostname || url.href !== `${url.origin}/`) {
        return refused("Enter the server's address alone, with nothing after the host and port.");
    }
    return { ok: true, origin: url.origin };
}

export function emptyState() {
    return { servers: [], active: null };
}

function cleanName(name, origin) {
    const typed = typeof name === "string" ? name.trim().slice(0, NAME_LIMIT).trim() : "";
    return typed || new URL(origin).host;
}

// The server just added is the one the app shows.
export function addServer(state, { name, origin }, makeId) {
    const id = makeId();
    const server = { id, name: cleanName(name, origin), origin };
    return { servers: [...state.servers, server], active: id };
}

// Removing the active server moves on to the first one left, or to none.
export function removeServer(state, id) {
    const servers = state.servers.filter((server) => server.id !== id);
    const active = state.active === id ? (servers[0]?.id ?? null) : state.active;
    return { servers, active };
}

export function setActive(state, id) {
    const known = state.servers.some((server) => server.id === id);
    return { servers: [...state.servers], active: known ? id : state.active };
}

export function activeServer(state) {
    const server = state.servers.find((entry) => entry.id === state.active);
    return server ? { id: server.id, name: server.name, origin: server.origin } : null;
}

// Each server has its own storage partition, so nothing one server's pages keep (cache,
// local storage) is ever visible to another's.
export function partitionFor(id) {
    return `persist:server-${id}`;
}
