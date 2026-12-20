// Test-only resolve hook for `node --import ./src/core/test-resolve.mjs --test ...`. Not bundled into the app.
// 1. Lets node load the extensionless relative imports that the Forge bundler and tsc expect ("./x" → "./x.ts").
// 2. Loads .ts files as ES modules whatever package.json "type" says.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    let r;
    try {
      r = next(specifier, context);
    } catch (err) {
      if (err?.code !== "ERR_MODULE_NOT_FOUND" || !/^\.\.?\//.test(specifier)) throw err;
      r = next(`${specifier}.ts`, context);
    }
    return r.url.endsWith(".ts") ? { ...r, format: "module-typescript" } : r;
  },
});
