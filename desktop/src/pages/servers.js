// The servers page: the list of servers, and the form that adds one. Everything it knows and
// does goes through the four calls of window.starcoreShell; what a server is called and where
// it lives is only ever written as text.

(() => {
    const shell = window.starcoreShell;
    const list = document.getElementById("servers");
    const empty = document.getElementById("empty");
    const form = document.getElementById("add");
    const nameField = document.getElementById("name");
    const addressField = document.getElementById("address");
    const error = document.getElementById("error");
    const CONFIRM_MS = 4000;

    function element(tag, className, text) {
        const made = document.createElement(tag);
        if (className) made.className = className;
        if (text !== undefined) made.textContent = text;
        return made;
    }

    function button(label, action, className = "button") {
        const made = element("button", className, label);
        made.type = "button";
        made.dataset.action = action;
        return made;
    }

    // Removing asks once more, in place: the first press arms the button for a few seconds.
    function removeButton(server) {
        const made = button("Remove", "remove");
        let armed = null;
        made.addEventListener("click", async () => {
            if (armed === null) {
                made.textContent = "Remove it?";
                made.classList.add("confirm");
                armed = setTimeout(() => {
                    armed = null;
                    made.textContent = "Remove";
                    made.classList.remove("confirm");
                }, CONFIRM_MS);
                return;
            }
            clearTimeout(armed);
            await shell.remove(server.id);
            await refresh();
        });
        return made;
    }

    function row(server, active) {
        const item = element("li", active ? "server active" : "server");
        item.dataset.server = server.id;
        const mark = element("span", "server-mark");
        mark.setAttribute("aria-hidden", "true");
        const text = element("div", "server-text");
        text.append(element("div", "server-name", server.name), element("div", "server-address", server.origin));
        const open = button("Open", "open", "button accent");
        open.addEventListener("click", () => shell.open(server.id));
        item.append(mark, text, open, removeButton(server));
        return item;
    }

    async function refresh() {
        const state = await shell.list();
        list.replaceChildren(...state.servers.map((server) => row(server, server.id === state.active)));
        empty.hidden = state.servers.length > 0;
    }

    function show(message) {
        error.textContent = message;
        error.hidden = message === "";
    }

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        show("");
        const result = await shell.add(nameField.value, addressField.value);
        if (!result.ok) {
            show(result.error || "This server could not be added.");
            addressField.focus();
            return;
        }
        form.reset();
        await refresh();
    });

    refresh();
})();
