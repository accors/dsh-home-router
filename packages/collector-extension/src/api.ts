/** Firefox exposes promise-based `browser.*`; Chrome and Edge expose `chrome.*`. Same shape for what we use. */
export const ext: typeof chrome = (globalThis as { browser?: typeof chrome }).browser ?? chrome
