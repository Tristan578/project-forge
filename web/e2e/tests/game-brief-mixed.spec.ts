/**
 * A brief that the author and the assistant both change (idea.FR-1.OP-01, #10183): what the
 * author corrected and locked is still theirs afterwards, also in the next session.
 *
 * The assistant's answer is recorded, and the server that stores the project is the test's own.
 * Everything between them is the editor's.
 */
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_PIPELINE_LIVE_MS } from '../constants';
import { storedProject } from '../helpers/gameBrief';
import { makeChatSSEEvents } from '../../src/test/utils/streamingTestUtils';
import fixture from '../../src/lib/game-creation/__fixtures__/idea-score3-v1-win.json';

const [mine, , theirs] = fixture.systems;
const upsert = (call: string, id: string, type: string) => ({ id: call, name: 'brief_upsert_system', input: { id, type } });
/** The assistant tries to change both systems, then says that it is done. */
const TURNS = [
  makeChatSSEEvents({ toolCalls: [upsert('call-1', mine.id, 'teleport'), upsert('call-2', theirs.id, 'orbit')] }),
  makeChatSSEEvents({ text: 'The camera is changed. The movement is locked.' }),
];

test.describe('Game brief by hand and by the assistant [substituted: chat model] [substituted: project server] @engine @engine-smoke', {
  annotation: [{ type: 'substitution', description: 'chat model' }, { type: 'substitution', description: 'project server' }],
}, () => {
  test('a locked correction outlives the assistant and the session', async ({ browser }) => {
    // Two cold boots of the engine.
    test.setTimeout(E2E_TIMEOUT_PIPELINE_LIVE_MS);
    let turn = 0;
    const project = storedProject(browser, (page) => page.route('**/api/chat', (route) => {
      const events = TURNS[Math.min(turn, TURNS.length - 1)].map((event) => `data: ${JSON.stringify(event)}\n\n`);
      turn += 1;
      return route.fulfill({ contentType: 'text/event-stream', body: `${events.join('')}data: [DONE]\n\n` });
    }), fixture);

    await project.session(async (page, panel) => {
      await panel.getByRole('button', { name: /^Systems/ }).click();
      await panel.getByRole('button', { name: `Movement: ${mine.type}`, exact: true }).click();
      const field = panel.getByLabel('How it works, in a word or two', { exact: true });
      await field.fill('stroll');
      await field.press('Tab');
      const lock = panel.getByLabel('Keep the AI from changing this system', { exact: true });
      await lock.focus();
      await lock.press('Space');
      await expect(lock).toBeChecked();

      await page.keyboard.press('Control+k');
      await page.getByRole('textbox', { name: 'Chat message' }).fill('Change how the systems of the brief work');
      await page.keyboard.press('Enter');
      await expect(page.getByText('The camera is changed. The movement is locked.')).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Camera: orbit', exact: true })).toBeVisible();
    });

    await project.session(async (_page, panel) => {
      await panel.getByRole('button', { name: /^Systems/ }).click();
      await panel.getByRole('button', { name: 'Movement: stroll (locked)', exact: true }).click();
      await expect(panel.getByLabel('Keep the AI from changing this system', { exact: true })).toBeChecked();
      const field = panel.getByLabel('How it works, in a word or two', { exact: true });
      await field.fill('walk again');
      await field.press('Tab');
      await panel.getByRole('button', { name: 'Camera: orbit', exact: true }).click();
      await field.fill('follow again');
      await field.press('Tab');
      await expect(panel.getByRole('button', { name: 'Camera: follow again', exact: true })).toBeVisible();
    });
    expect(project.brief()).toMatchObject({
      lockedIds: [mine.id],
      systems: [{ id: mine.id, type: 'walk again' }, {}, { id: theirs.id, type: 'follow again' }, {}],
    });
  });
});
