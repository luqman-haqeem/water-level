// Type declarations for Netlify Edge Functions
declare module "https://edge.netlify.com/v1/mod.ts" {
    export interface Context {
        request: Request;
        next: () => Promise<Response>;
        params: Record<string, string>;
        geo?: {
            country?: {
                code?: string;
                name?: string;
            };
            subdivision?: {
                code?: string;
                name?: string;
            };
            city?: string;
            latitude?: number;
            longitude?: number;
            timezone?: string;
        };
        ip?: string;
        cookies: {
            get: (name: string) => string | undefined;
            set: (name: string, value: string, options?: any) => void;
            delete: (name: string, options?: any) => void;
        };
        log: (message: string, ...args: any[]) => void;
        rewrite: (url: string) => Response;
    }

    export interface Config {
        path: string;
        cache?: 'manual' | 'no-cache';
        onError?: 'fail' | 'bypass';
        method?: string | string[];
    }
}

// Deno global for Netlify Edge Functions
declare var Deno: {
    env: {
        get(key: string): string | undefined;
        toObject(): Record<string, string>;
    };
};

// Netlify global available inside Edge Functions
declare const Netlify: {
    env: {
        get(key: string): string | undefined;
    };
};