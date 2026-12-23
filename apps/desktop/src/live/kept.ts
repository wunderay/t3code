interface State {
  readonly version: number;
  readonly value: unknown;
}
const states: Map<string, State> = ((globalThis as Record<symbol, any>)[
  Symbol.for("t3/desktop/live/kept")
] ??= new Map());

/**
 * What a module remembers while the app runs. The copy of the module in a live build uses the same
 * value, so raise `version` with any change to its shape or meaning: such a build is then refused.
 */
export const kept = <A>(name: string, version: number, make: () => A): A => {
  const state = states.get(name) ?? { version, value: make() };
  if (state.version !== version) {
    throw new Error(`The running app remembers "${name}" in another form.`);
  }
  states.set(name, state);
  return state.value as A;
};
