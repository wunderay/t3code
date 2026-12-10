import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

class DesktopAutoUpdateLoadError extends Schema.TaggedError<DesktopAutoUpdateLoadError>()(
  "DesktopAutoUpdateLoadError",
  { cause: Schema.Defect() },
) {}

/** The desktop bridge, when its shell is new enough to have the automatic updates setting. */
export function getDesktopAutoUpdateBridge() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  return typeof bridge?.getAutoUpdate === "function" ? bridge : undefined;
}

export const desktopAutoUpdateAtom = Atom.make(
  Effect.suspend(() => {
    const bridge = getDesktopAutoUpdateBridge();
    return bridge
      ? Effect.tryPromise({
          try: () => bridge.getAutoUpdate(),
          catch: (cause) => new DesktopAutoUpdateLoadError({ cause }),
        })
      : Effect.succeed(null);
  }),
).pipe(Atom.keepAlive, Atom.withLabel("desktop:auto-update:load"));
