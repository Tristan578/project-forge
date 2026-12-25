import { PUBLISHED_GAMES_TODAY } from '@/lib/publishing/missingWhenPublished';
import type { PublicConversation } from '@/lib/publishing/linesArePublic';

const MAX_LISTED = 20;

/** Names the conversations that go out with a game, for the publish dialog and the assistant's question. */
export function PublicLinesNotice({ conversations, button, isExport = false }: {
  conversations: readonly PublicConversation[]; button: string;
  /** For a file, which shows conversations whatever published games do. */
  isExport?: boolean;
}) {
  if (conversations.length === 0) return null;
  return (
    <>
      <p>
        {isExport ? 'Players can read every line of these conversations, also those that no path reaches:' : PUBLISHED_GAMES_TODAY.scriptsOn
          ? 'Visitors can read every line of these conversations, also those that no path reaches. Whoever makes a copy of the game sees their names too:'
          : 'Published games do not show conversations yet. These are part of the game all the same, and whoever makes a copy of it can read every line, and their names:'}
      </p>
      <ul className="mt-1 list-disc break-words pl-4">
        {conversations.slice(0, MAX_LISTED).map(({ id, name }) => <li key={id}>{name}</li>)}
        {conversations.length > MAX_LISTED && <li>and {conversations.length - MAX_LISTED} more</li>}
      </ul>
      <p className="mt-1">With “{button}” you agree to that.</p>
    </>
  );
}
