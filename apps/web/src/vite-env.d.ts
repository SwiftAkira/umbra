/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Paddle's client-side token for the checkout page (test_… sandbox, live_… production) */
  readonly VITE_PADDLE_CLIENT_TOKEN?: string;
}
