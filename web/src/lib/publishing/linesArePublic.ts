/** What a creator has to know before a game with conversations is published. The server asks for it. */
export const LINES_ARE_PUBLIC = 'Visitors can read every line of your conversations, also those that no path reaches.';
/** The server's refusal of a request that does not say that the creator knows. */
export const LINES_ARE_PUBLIC_CODE = 'LINES_NOT_CONFIRMED';

/** A conversation that is published with the game. */
export interface PublicConversation {
  id: string;
  name: string;
}
