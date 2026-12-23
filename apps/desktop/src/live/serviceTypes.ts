/** Stands before the key of a service among the parts of a bundle. */
export const SERVICE = "service ";

const COMMENT = /^\s*(?:\/\*\*[^]*?\*\/|\/\/.*$)/gm;
const DECLARATION = /^(?:export )?(?:const|interface|type|(?:abstract )?class) ([A-Z]\w*)/;

/** The types, schemas and classes that `sources` declare at their top level, each with its text. */
export const declarations = (sources: Iterable<string>): ReadonlyMap<string, string> => {
  const found = new Map<string, string>();
  for (const source of sources) {
    for (const text of source.replace(COMMENT, "").split(/^(?=[a-z])/m)) {
      const name = DECLARATION.exec(text)?.[1];
      if (name !== undefined) found.set(name, (found.get(name) ?? "") + text);
    }
  }
  return found;
};

/**
 * The services that `source` defines, by key, each with the text of its type and of what that names
 * among `declared`. Handlers of a live build use the services of the installed app, so both must
 * agree on it (liveShell.ts).
 */
export const serviceTypes = (
  source: string,
  declared: ReadonlyMap<string, string>,
): ReadonlyArray<readonly [string, string]> =>
  [...source.matchAll(/Context\.Service<([^]*?)>\(\)\(\s*"([^"]+)"/g)].map(([, type, key]) => {
    const texts = new Map([["", type!]]);
    // Goes on over what it adds. The contracts declare some types beside their schema.
    for (const text of texts.values()) {
      for (const [name] of text.matchAll(/\b[A-Z]\w*/g)) {
        for (const one of [name, `${name}Schema`]) {
          const next = declared.get(one);
          if (next !== undefined) texts.set(one, next);
        }
      }
    }
    return [key!, [...texts.values()].join("\n")];
  });
