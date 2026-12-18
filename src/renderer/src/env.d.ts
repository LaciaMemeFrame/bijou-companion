/// <reference types="vite/client" />

import type { BijouApi } from '@shared/api'

declare global {
  interface Window {
    bijou: BijouApi
  }
}

export {}
