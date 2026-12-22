// Types for the packages that ship none.

// plist comes with Guidepup; it reads VoiceOver's preferences (screen-readers.ts).
declare module "plist" {
  const plist: { parse(xml: string): unknown };
  export default plist;
}
