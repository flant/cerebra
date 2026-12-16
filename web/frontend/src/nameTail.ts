const MAX_TAIL = 16;
// A date keeps whatever follows it (a suffix, a rollover counter) up to this
// length, so a date in the middle of a name stays whole.
const MAX_DATE_TAIL = 24;

// A date with the separator before it: -2026.11.19, -2026-11-19, -2026.11; not part of a longer number.
const DATE = /(?:[-_.]|(?<!\d))\d{4}[.-]\d{2}(?:[.-]\d{2})?(?!\d)/g;
// A rollover counter: -000123.
const COUNTER_TAIL = /[-_.]\d{6,}$/;
// The last segment, with the separator before it and any trailing separators.
const SEGMENT_TAIL = /[-_.][^-_.]+[-_.]*$/;

/** From the first date that leaves at most MAX_DATE_TAIL characters to the end. */
function dateTail(name: string): string {
  for (const match of name.matchAll(DATE)) {
    const fromDate = name.slice(match.index);
    if (fromDate.length <= MAX_DATE_TAIL) return fromDate;
  }
  return "";
}

/**
 * Splits a name into a head that may be cut and a tail that tells it apart
 * from its neighbours: from a date to the end (logs-2026.11.19-app keeps
 * "-2026.11.19-app"), else a rollover counter, else the last `-`/`.`/`_`
 * segment of at most 16 characters. The tail is empty when the name has no
 * part worth keeping (it is short, or the tail would be all of it).
 */
export function splitName(name: string): { head: string; tail: string } {
  let tail = dateTail(name);
  if (!tail) {
    const found = COUNTER_TAIL.exec(name) ?? SEGMENT_TAIL.exec(name);
    tail = (found ? found[0] : name).slice(-MAX_TAIL);
  }
  if (tail.length >= name.length) return { head: name, tail: "" };
  return { head: name.slice(0, name.length - tail.length), tail };
}
