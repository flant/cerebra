import { Fragment } from "react";

/** A name that wraps only after a dot, dash or underscore, never in the middle of a word. */
export function BreakableName({ name }: { name: string }) {
  return (
    <>
      {name.split(/(?<=[.\-_])/).map((part, i) => (
        <Fragment key={i}>
          {part}
          <wbr />
        </Fragment>
      ))}
    </>
  );
}
