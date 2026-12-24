import { expect, it } from 'vitest';
import { scriptTimeoutMessage } from '../scriptTimeoutMessage';

const nodes = Object.fromEntries(['Door', 'Lamp', 'Cat', 'Dog', 'Fox'].map((name) => [name.toLowerCase(), { name }]));
const scripts = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, { enabled: true }]));

it.each([
  [scripts('door'), 'The script on "Door" took'],
  [{ ...scripts('door'), lamp: { enabled: false } }, 'The script on "Door" took'],
  [scripts('door', 'lamp'), 'One of the scripts on "Door" and "Lamp" took'],
  [scripts('door', 'lamp', 'cat', 'dog'), 'One of the scripts on "Door", "Lamp", "Cat" and "Dog" took'],
  [scripts('door', 'lamp', 'cat', 'dog', 'fox'), 'One of your scripts took'],
  [{}, 'One of your scripts took'],
  [scripts('constructor'), 'The script on "constructor" took'],
])('names the script, or the few that it can be: %j', (enabled, start) => {
  expect(scriptTimeoutMessage(enabled, nodes)).toBe(`${start} too long, so Play stopped. It may have an endless loop.`);
});
