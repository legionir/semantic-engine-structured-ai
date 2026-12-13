"use strict";

const loader = require("./McpConfigLoader");
const secretStore = require("../secrets/SecretStore");

function commitRegistryInstall(manager, localName, stored, pendingSecrets) {
    const selected = manager;
    selected.invalidate();
    if (selected.client(localName) || loader.readUserServer(localName)) {
        throw Object.assign(new Error("the MCP server name is already in use"), { status: 409 });
    }
    const referenced = secretStore.referencesIn(stored);
    const savedSecrets = [];
    let file;
    try {
        for (const [name, value] of pendingSecrets) {
            if (!referenced.has(name)) continue;
            if (secretStore.has(name)) throw new Error("generated MCP secret reference already exists");
            savedSecrets.push(name);
            secretStore.set(name, value);
        }
        file = loader.writeUserServer(localName, stored);
    } catch (error) {
        const committed = loader.readUserServer(localName);
        const used = secretStore.referencesIn(committed);
        for (const name of savedSecrets) if (!used.has(name)) secretStore.remove(name);
        throw error;
    }
    return file;
}

module.exports = { commitRegistryInstall };
