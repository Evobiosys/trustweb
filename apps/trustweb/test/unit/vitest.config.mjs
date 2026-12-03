// Standalone vitest config for the meeting tests, so the run never loads
// apps/trustweb/vite.config.mjs. No imports: apps/trustweb has no
// node_modules, so the tests use vitest globals.
//
// Run from apps/demo (it has the toolchain):
//   cd <repo>/apps/demo && node_modules/.bin/vitest run \
//     --config ../trustweb/test/unit/vitest.config.mjs --root ../trustweb
// c31: matrix_engine.ts imports matrix-js-sdk, which lives in apps/demo/node_modules (the engine unit test stubs it).
const sdk = new URL('../../../demo/node_modules/matrix-js-sdk', import.meta.url).pathname
export default {
  resolve: { alias: { 'matrix-js-sdk': sdk } },
  test: {
    globals: true,
    environment: 'node',
    include: ['test/unit/**/*.test.mjs'],
  },
}
