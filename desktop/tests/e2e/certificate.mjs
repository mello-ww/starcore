// A certificate no one trusts, made on the spot for the end-to-end run's https stand-in: its
// own key signs it, so no store of the system knows it. Nothing is read from or written to
// disk, and no key ever lives in the repository. Just enough of X.509 for a server on the
// loopback address: one name, one year, the names it answers to.

import { X509Certificate, generateKeyPairSync, randomBytes, sign } from "node:crypto";

function der(tag, ...parts) {
    const body = Buffer.concat(parts);
    if (body.length < 128) return Buffer.concat([Buffer.from([tag, body.length]), body]);
    const size = [];
    for (let left = body.length; left > 0; left = Math.floor(left / 256)) size.unshift(left % 256);
    return Buffer.concat([Buffer.from([tag, 0x80 | size.length, ...size]), body]);
}

function oid(dotted) {
    const [first, second, ...rest] = dotted.split(".").map(Number);
    const bytes = [first * 40 + second];
    for (const value of rest) {
        const digits = [value % 128];
        for (let left = Math.floor(value / 128); left > 0; left = Math.floor(left / 128)) digits.unshift(0x80 | (left % 128));
        bytes.push(...digits);
    }
    return der(0x06, Buffer.from(bytes));
}

const sequence = (...parts) => der(0x30, ...parts);
const time = (date) => der(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));

// Returns { key, cert } as PEM text, for `https.createServer`.
export function selfSigned(commonName = "StarCore end-to-end stand-in") {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const algorithm = sequence(oid("1.2.840.10045.4.3.2")); // ECDSA with SHA-256
    const name = sequence(der(0x31, sequence(oid("2.5.4.3"), der(0x0c, Buffer.from(commonName)))));
    const serial = randomBytes(8);
    serial[0] = (serial[0] & 0x7f) | 0x40;
    const from = new Date(Date.now() - 3600000);
    const until = new Date(Date.now() + 365 * 86400000);
    const names = sequence(der(0x82, Buffer.from("localhost")), der(0x87, Buffer.from([127, 0, 0, 1])));
    const extensions = der(0xa3, sequence(sequence(oid("2.5.29.17"), der(0x04, names))));
    const body = sequence(
        der(0xa0, der(0x02, Buffer.from([2]))),
        der(0x02, serial),
        algorithm,
        name,
        sequence(time(from), time(until)),
        name,
        publicKey.export({ type: "spki", format: "der" }),
        extensions,
    );
    const signature = sign("sha256", body, privateKey);
    const certificate = sequence(body, algorithm, der(0x03, Buffer.from([0]), signature));
    return {
        key: privateKey.export({ type: "pkcs8", format: "pem" }),
        cert: new X509Certificate(certificate).toString(),
    };
}
