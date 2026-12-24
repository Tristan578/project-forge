/**
 * The script an object gets from "Add Script" (#10689): short, commented, and it already does
 * something you can see when you press Play.
 * @param objectName The name shown in the comments and in the first message.
 */
export function starterScript(objectName: string | null | undefined): string {
  // A line break in a name would end the comment it stands in.
  const oneLine = (objectName ?? '').replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  const name = oneLine === '' ? 'This object' : oneLine;
  return `// The script of ${name}. It runs when you press Play.

// onStart runs once, when the game starts.
function onStart() {
  forge.log(${JSON.stringify(`${name} is ready!`)});
}

// onUpdate runs many times a second. dt is the time since the last run, in seconds.
function onUpdate(dt) {
  // Take away the two slashes on the next line to make it move to the right.
  // forge.translate(entityId, 1 * dt, 0, 0);
}
`;
}
