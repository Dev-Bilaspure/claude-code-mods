export type Sidecar = { pane: string; inbox: string }

declare module 'claude-code' {
  interface PluginState {
    sidecar: {
      isOn: boolean
      target: string | null
    }
  }
}
