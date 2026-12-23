export const html: (strings: TemplateStringsArray, ...values: any[]) => any
export function render(node: any, parent: Element): void
export function useState<T>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void]
export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void
export function useRef<T>(initial: T): { current: T }
