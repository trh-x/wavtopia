// Loads engine.mjs from CommonJS code, such as the media service, which
// TypeScript compiles to CommonJS. Node's own import() loads the ES module.
module.exports = () => import("./engine.mjs");
