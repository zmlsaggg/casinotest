// The app tsconfig is browser-only (`lib: DOM`, no @types/node), but the live
// scan test writes an artifact report. Declare just the one function it needs
// instead of pulling Node's whole type surface into the app build.
declare module "node:fs" {
  export function writeFileSync(path: string, data: string): void;
}
