// Unfolded code blocks, as `<message id>:<block index>`.
export type Expanded = string[]

declare module 'claude-code' {
  interface PluginState {
    reader: {
      expanded: Expanded
    }
  }
}
