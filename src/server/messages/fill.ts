/** Text that Discord shows as it is meant. Only this file makes it. */
export type Shown = string & { readonly shown: unique symbol };

/** What a message says on each place. Null when pulse has nothing for it. */
export type Places = Readonly<Record<string, Shown | null>>;

/** Discord takes no longer message. */
const MOST = 2_000;
/** Room for the mention in front. */
const MOST_TEXT = MOST - 50;

/**
 * Makes plain text of what a sender wrote: on one line, and with a backslash before
 * everything that Discord gives a meaning, such as a mention, a link or bold text. A
 * mention that would slip through still notifies nobody, because `discord.ts` names the
 * only one who may be.
 */
export function plain(value: string, most = 500): Shown {
  const line = value
    // Nobody sees these, and some turn around the text that comes after them.
    // Only the two that join letters and emoji stay.
    .replace(/(?![\u200C\u200D])\p{Cf}/gu, '')
    // The ones with a number are letters that show as a space.
    .replace(/[\s\p{Cc}\u115F\u1160\u2800\u3164\uFFA0]+/gu, ' ')
    // A pile of accents covers the lines around it.
    .replace(/(\p{M}{5})\p{M}+/gu, '$1')
    .trim();
  return (
    cut(line, most)
      .replace(/[\\*_~`|<>[\]:/@]/g, '\\$&')
      // What starts a heading or a list does so only here.
      .replace(/^(\d*)([-+#.)])(?=[ #])/, '$1\\$2') as Shown
  );
}

/** For what pulse makes itself, such as a time or a number. */
export const own = (value: string | number): Shown => `${value}` as Shown;

/** Fills in the places of a text, and leaves out what has none. */
export function fill(text: string, places: Places): Shown {
  const filled = text
    .replace(/\[([^\]]*)\]/g, (_all, optional: string) =>
      placesIn(optional).every((name) => places[name]) ? optional : '',
    )
    .replace(PLACE, (_all, name: string) => places[name] ?? '?')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .join('\n');
  return filled as Shown;
}

const PLACE = /\{(\w+)\}/g;
export const placesIn = (text: string): string[] =>
  [...text.matchAll(PLACE)].map(([, name = '']) => name);

/** A title with what comes under it. */
export const join = (...lines: string[]): Shown =>
  cut(lines.filter((line) => line !== '').join('\n'), MOST_TEXT) as Shown;

/** Not in the middle of an emoji. */
const cut = (value: string, most: number): string =>
  value.length <= most ? value : `${value.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
