declare const __VERSION__: string;

/** The package version (injected at build time). */
export const VERSION: string = typeof __VERSION__ === "string" ? __VERSION__ : "dev";
