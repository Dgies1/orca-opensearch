// The few Node calls the worker and its tests make, so type-checking needs no packages.
declare module 'node:fs/promises' {
  export function access(path: string): Promise<void>
  export function mkdir(path: string, options?: { recursive: boolean }): Promise<unknown>
  export function rm(path: string, options: { recursive: boolean }): Promise<void>
  export function writeFile(path: string, text: string, options: { flag: 'a' }): Promise<void>
}
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { timeout: number },
    done: (error: Error | null, stdout: string, stderr: string) => void
  ): void
}
declare module 'node:os' {
  export function homedir(): string
}
declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...parts: string[]): string
}
declare module 'node:http' {
  export type Incoming = AsyncIterable<Uint8Array> & {
    statusCode?: number
    method?: string
    url?: string
    headers: Record<string, string | undefined>
  }
  export type Outgoing = {
    on(event: 'error', handler: (error: Error & { code?: string }) => void): void
    end(body?: string): void
  }
  export type RequestOptions = {
    method: string
    headers: Record<string, string | number>
    signal: AbortSignal
    rejectUnauthorized?: boolean
  }
  export function request(url: URL, options: RequestOptions, done: (r: Incoming) => void): Outgoing
  export function createServer(
    handler: (
      request: Incoming,
      response: { writeHead(status: number, headers?: object): void; end(body?: string): void }
    ) => void
  ): {
    listen(port: number, host: string, done: () => void): void
    address(): { port: number }
    close(): void
  }
}
declare module 'node:https' {
  export { request } from 'node:http'
}
declare const process: {
  platform: string
  execPath: string
  resourcesPath?: string
  env: Record<string, string | undefined>
}
