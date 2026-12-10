"use strict";
/* Signs in to a console the CI harnesses booted and returns its session
   cookie ({ name, value }). The perf and lighthouse spot checks measure a
   signed-in page load: a ?token= link instead swaps the token for the
   cookie and then reloads the page, so every number would include a login
   round trip and a second full navigation that a returning user never pays. */
const http = require("http");

function consoleCookie(base, token) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ token });
    const req = http.request(base + "/auth/login", { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, res => {
      res.resume();
      res.on("end", () => {
        const first = [].concat(res.headers["set-cookie"] || [])[0] || "";
        const pair = first.split(";")[0];
        const eq = pair.indexOf("=");
        if (res.statusCode !== 200 || eq <= 0) { reject(new Error("console login failed: HTTP " + res.statusCode)); return; }
        resolve({ name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim() });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

module.exports = { consoleCookie };
