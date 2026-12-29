export type Status = 'working' | 'needs' | 'idle' | 'done' | 'failed' | 'inactive'

export type Session = {
  id: string
  title: string
  /** The folder the session was started in. */
  cwd: string
  status: Status
  /** `background`: run by the daemon. `interactive`: open in some terminal. `saved`: a transcript only. */
  kind: 'background' | 'interactive' | 'saved'
  /** The short id `claude attach` takes; background sessions only. */
  jobId?: string
  /** The process that runs it, when one does. */
  pid?: number
  /** Milliseconds since the epoch. */
  updatedAt: number
  /** The folder of the transcript, which says what `/resume` can reach from here. */
  store?: string
}

export type View = { filter: 'all' | 'needs'; limit: number }

declare module 'claude-code' {
  interface PluginState {
    'command-center': {
      sessions: Shaped<Session[]>
      current: Shaped<string>
      /** The session beneath this one, when this one was switched to in place. */
      host: Shaped<string>
      view: Shaped<View>
    }
  }
}
