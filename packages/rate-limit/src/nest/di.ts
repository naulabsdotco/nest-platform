// Internal wiring token: the module binds it and the guard reads it; not exported from the barrel.
export const RATE_LIMIT_OPTIONS = Symbol.for('@naulabsco/rate-limit/options');
