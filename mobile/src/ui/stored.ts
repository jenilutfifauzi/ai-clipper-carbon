/**
 * A remembered store's value as a React hook. The stores' own hook is a method named `use`, which
 * React Compiler doesn't take for a hook: it caches the call, the hook runs on the first render only,
 * and the next render throws "Rendered fewer hooks than expected". Under this name it is called on
 * every render.
 */
export function useStored<T>(store: { use: () => T }): T {
  "use no memo";
  return store.use();
}
