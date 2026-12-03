// How a request reaches the server. A request without a body goes through the browser
// engine's network stack (the system's proxy and certificates, its cache); a request with a
// body goes through Node's http and https, which stream it with the Content-Length the server
// reads a body by. Either way the answer comes back as a Response whose body, when the page
// abandons it, abandons the server's.

import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import tls from "node:tls";

import { net } from "electron";

import { redirectAllowed, storedHeaders, upstreamUrl } from "../core/relay-rules.js";

const NO_BODY = new Set([204, 205, 304]);
const MAX_REDIRECTS = 5;
const PIECE = 256 * 1024;

const UNREACHABLE = "The server cannot be reached.";
const REDIRECTED = "The server redirected the request, which the app does not follow here.";
const TOO_LARGE = "The request is too large to send without its length.";
const LENGTH_MISMATCH = "The request's body did not match its declared length.";
const BAD_ADDRESS = "This address cannot be asked of the server.";

export function refusal(status, error) {
    return new Response(JSON.stringify({ error }), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
}

let authorities = null;

// Node does not read the system's certificate store by itself: a server whose certificate
// comes from an authority the owner installed there must be trusted here as it is by the
// browser engine. Nothing ever turns verification off: it is asked for outright below, since
// Node would otherwise let the environment switch it off (NODE_TLS_REJECT_UNAUTHORIZED).
function trusted() {
    if (authorities === null) {
        const system = typeof tls.getCACertificates === "function" ? tls.getCACertificates("system") : [];
        authorities = [...tls.rootCertificates, ...system];
    }
    return authorities;
}

function headerPairs(raw) {
    const headers = new Headers();
    for (let index = 0; index + 1 < raw.length; index += 2) {
        try {
            headers.append(raw[index], raw[index + 1]);
        } catch {
            // a header the server sent malformed is left out rather than failing the answer
        }
    }
    return headers;
}

// The answer's body as the page reads it. Cancelling a stream made from the answer does not
// by itself end the request below, so the stream handed out says so explicitly.
function bodyOf(readable, abandon) {
    const reader = Readable.toWeb(readable).getReader();
    return new ReadableStream({
        async pull(controller) {
            const { done, value } = await reader.read();
            if (done) controller.close();
            else controller.enqueue(value);
        },
        cancel(reason) {
            abandon();
            return reader.cancel(reason).catch(() => {});
        },
    });
}

function answer(method, status, rawHeaders, readable, abandon) {
    if (!Number.isInteger(status) || status < 200 || status > 599) {
        abandon();
        return refusal(502, UNREACHABLE);
    }
    const headers = headerPairs(rawHeaders);
    if (method === "HEAD" || NO_BODY.has(status)) {
        readable.resume();
        return new Response(null, { status, headers });
    }
    return new Response(bodyOf(readable, abandon), { status, headers });
}

// A request without a body. Redirects are followed here, one by one, and only while they
// stay on the server.
function ask({ ses, url, origin, method, headers, signal }) {
    return new Promise((resolve) => {
        let hops = 0;
        const request = net.request({ url, method, session: ses, redirect: "manual", credentials: "omit" });
        for (const [name, value] of headers) {
            try {
                request.setHeader(name, value);
            } catch {
                // a header the network stack keeps for itself
            }
        }
        request.on("redirect", (_status, _method, target) => {
            hops += 1;
            if (hops <= MAX_REDIRECTS && redirectAllowed(target, origin)) {
                request.followRedirect();
            } else {
                resolve(refusal(502, REDIRECTED));
                request.abort();
            }
        });
        request.on("response", (response) => {
            try {
                // a copy the server called unchanged keeps its own type and length
                const headers = storedHeaders(response.rawHeaders, response.headers);
                resolve(answer(method, response.statusCode, headers, response, () => request.abort()));
            } catch {
                request.abort();
                resolve(refusal(502, UNREACHABLE));
            }
        });
        request.on("error", () => resolve(refusal(502, UNREACHABLE)));
        request.on("abort", () => resolve(refusal(502, UNREACHABLE)));
        if (signal?.aborted) request.abort();
        else signal?.addEventListener("abort", () => request.abort(), { once: true });
        request.end();
    });
}

// A body in pieces of a bounded size. The engine below hands over a body made in the page's
// memory as one block, however large: written in one go, all of it would already be on its
// way when the page abandons the request, and its progress would jump from nothing to all.
async function* inPieces(body) {
    for await (const chunk of body) {
        for (let start = 0; start < chunk.length; start += PIECE) yield chunk.subarray(start, start + PIECE);
    }
}

// A request with a body, streamed with its length. `body` is a Node stream of exactly
// `length` bytes; one that ends short of it or runs past it ends the request.
function send({ url, method, headers, body, length, onSent, signal }) {
    return new Promise((resolve) => {
        const source = Readable.from(inPieces(body), { objectMode: false, highWaterMark: PIECE });
        const secure = url.startsWith("https:");
        const request = (secure ? https : http).request(url, {
            method,
            headers: { ...Object.fromEntries(headers), "content-length": String(length) },
            ...(secure ? { ca: trusted(), rejectUnauthorized: true } : {}),
        });
        let sent = 0;
        const fail = (response) => {
            source.destroy();
            request.destroy();
            resolve(response);
        };
        source.on("data", (chunk) => {
            sent += chunk.length;
            if (sent > length) return fail(refusal(502, LENGTH_MISMATCH));
            if (!request.write(chunk)) {
                source.pause();
                request.once("drain", () => source.resume());
            }
            return onSent?.(sent);
        });
        source.on("end", () => {
            if (sent === length) request.end();
            else fail(refusal(502, LENGTH_MISMATCH));
        });
        source.on("error", () => {
            // an empty file's body cannot be read at all: that is the end of it, not a failure
            if (length === 0 && sent === 0) request.end();
            else fail(refusal(502, UNREACHABLE));
        });
        // the page abandoned the request: so does the shell, wherever the request has got to
        if (signal?.aborted) fail(refusal(502, UNREACHABLE));
        else signal?.addEventListener("abort", () => fail(refusal(502, UNREACHABLE)), { once: true });
        request.on("response", (response) => {
            response.on("close", () => source.destroy());
            // a body is sent once: a redirect of such a request is not followed, by the shell
            // or by the page, which would take it straight to the address named
            if (response.statusCode >= 300 && response.statusCode < 400 && response.statusCode !== 304) {
                return fail(refusal(502, REDIRECTED));
            }
            try {
                resolve(answer(method, response.statusCode, response.rawHeaders, response, () => request.destroy()));
            } catch {
                fail(refusal(502, UNREACHABLE));
            }
            return undefined;
        });
        request.on("error", () => fail(refusal(502, UNREACHABLE)));
    });
}

// Reads a body whose length the page did not declare, up to the limit; null beyond it.
async function readSmall(body, limit) {
    const chunks = [];
    let size = 0;
    if (body) {
        const reader = body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > limit) {
                reader.cancel().catch(() => {});
                return null;
            }
            chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
    }
    return Buffer.concat(chunks, size);
}

// Sends one request to the server and resolves with its answer; never rejects. `headers` are
// the ones to send, already filtered. `plan` says how the body goes out (the relay's rules);
// `rewrite`, when given, is applied to the text of a small body before it is sent; `signal`
// aborts the request, body and answer alike, when the page has abandoned it.
export async function forward({ ses, server, method, pathname, search, headers, body = null, plan, rewrite = null, signal, onSent }) {
    const url = upstreamUrl(server.origin, pathname, search);
    if (url === null) return refusal(400, BAD_ADDRESS);
    try {
        if (plan.kind === "none") {
            return await ask({ ses, url, origin: server.origin, method, headers, signal });
        }
        if (plan.kind === "buffer") {
            let bytes = await readSmall(body, plan.limit);
            if (bytes === null) return refusal(413, TOO_LARGE);
            if (rewrite) bytes = Buffer.from(rewrite(bytes.toString("utf8")), "utf8");
            return await send({ url, method, headers, body: Readable.from([bytes], { objectMode: false }), length: bytes.length, signal });
        }
        const stream = body ? Readable.fromWeb(body) : Readable.from([], { objectMode: false });
        return await send({ url, method, headers, body: stream, length: plan.length, onSent, signal });
    } catch {
        return refusal(502, UNREACHABLE);
    }
}
