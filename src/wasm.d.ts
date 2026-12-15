// The Cloudflare adapter bundles a .wasm import as a compiled WebAssembly.Module
// (used by src/pages/d/[id]/og.png.ts).
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
