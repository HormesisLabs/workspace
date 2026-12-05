/// <reference types="vite/client" />

import type { WorkspaceAPI } from '../preload/index'

declare global {
  interface Window {
    workspace: WorkspaceAPI
  }
}
