// Where one page load's files come from: the server's own copy of the web client when the
// server answers, the copy shipped in the app when it does not. The choice is made once, when
// the page itself is asked for, and holds for every other file of that load, so a load never
// mixes the two copies.

export class LoadSource {
    #probe;
    #timeoutMs;
    #mode = "shipped";
    #load = 0;

    constructor({ probe, timeoutMs = 3000 }) {
        this.#probe = probe;
        this.#timeoutMs = timeoutMs;
    }

    get mode() {
        return this.#mode;
    }

    // Called for each request of the page itself. When two loads overlap (a reload before the
    // first one finished), the later one decides.
    async begin() {
        const load = ++this.#load;
        const mode = (await this.#answers()) ? "server" : "shipped";
        if (load === this.#load) this.#mode = mode;
        return mode;
    }

    async #answers() {
        let timer;
        const late = new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), this.#timeoutMs);
        });
        try {
            return (await Promise.race([Promise.resolve().then(() => this.#probe()), late])) === true;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
        }
    }
}
