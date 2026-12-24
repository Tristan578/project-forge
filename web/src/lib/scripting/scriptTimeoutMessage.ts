/**
 * What the author reads when the script worker stops answering. All scripts share one
 * worker, and a worker that hangs cannot say which one it was in. So this names the
 * script when there is one, and the candidates when there are a few.
 */
export function scriptTimeoutMessage(
  scripts: Record<string, { enabled: boolean }>,
  nodes: Record<string, { name: string }>,
): string {
  const names = Object.keys(scripts)
    .filter((id) => scripts[id].enabled)
    .map((id) => `"${Object.hasOwn(nodes, id) ? nodes[id].name : id}"`);
  const which =
    names.length === 1 ? `The script on ${names[0]}`
    : names.length === 0 || names.length > 4 ? 'One of your scripts'
    : `One of the scripts on ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${which} took too long, so Play stopped. It may have an endless loop.`;
}
