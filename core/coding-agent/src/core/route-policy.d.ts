/** Providers whose login is a subscription: every model they list is allowed. */
export declare const SUBSCRIPTION_PROVIDERS: ReadonlySet<string>;
/** A reseller that is also a subscription: allowed only when the caller says the login is one. */
export declare const SUBSCRIPTION_AGGREGATOR_PROVIDERS: ReadonlySet<string>;
/** The vendors' own APIs: a key there is a paid API unless the caller says the login is a subscription. */
export declare const FIRST_PARTY_PROVIDERS: ReadonlySet<string>;
/**
 * A one-line reason when `route` ("provider/model-id") reaches Claude, GPT or
 * Gemini by anything but a subscription; undefined when the route is allowed.
 */
export declare function forbiddenPaidRoute(route: string, opts?: { subscription?: boolean }): string | undefined;
