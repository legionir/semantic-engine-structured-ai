"use strict";

const protocol = require("./protocol");

/*
| A large tools/list catalogue arrives in pages, and a server that never
| stops paging must not spin forever: at most 50 pages, then whatever was
| collected so far is returned.
*/
async function listToolPages(connection) {

    const collected = [];
    let cursor;

    for (let page = 0; page < 50; page += 1) {

        const result =
            await connection.transport.request(
                protocol.request(
                    "tools/list",
                    cursor ? { cursor } : {}
                ),
                { timeoutMs: connection.timeout("list") }
            );

        for (const tool of (result && result.tools) || []) {
            collected.push(tool);
        }

        cursor = result && result.nextCursor;

        if (!cursor) {
            break;
        }
    }

    return collected;
}


module.exports = { listToolPages };
