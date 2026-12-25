// @vitest-environment jsdom
/** What the question listed goes along with the answer, until every question of the turn is answered. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useChatStore, type ChatMessage as Message } from '@/stores/chatStore';
import { ChatMessage } from '../ChatMessage';

vi.mock('../ToolCallCard', () => ({
  ToolCallCard: ({ toolCall, onApproveGated }: { toolCall: { id: string }; onApproveGated: (id: string, conversations?: string[]) => void }) => (
    <button onClick={() => (toolCall.id === 'publish' ? onApproveGated('publish', ['gate']) : onApproveGated(toolCall.id))}>{toolCall.id}</button>
  ),
}));
afterEach(cleanup);

it('passes on the conversations that a question listed', () => {
  const resumeAfterApproval = vi.fn(async () => {});
  useChatStore.setState({ resumeAfterApproval });
  const call = (id: string) => ({ id, name: id, input: {}, status: 'approval-required' as const, undoable: false, approvalId: id });
  const message: Message = { id: 'm', role: 'assistant', content: '', timestamp: 0, toolCalls: [call('publish'), call('delete')] };
  render(<ChatMessage message={message} />);
  fireEvent.click(screen.getByText('publish'));
  expect(resumeAfterApproval).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('delete'));
  expect(resumeAfterApproval).toHaveBeenCalledExactlyOnceWith('m', [
    { toolCallId: 'publish', approved: true, conversations: ['gate'] }, { toolCallId: 'delete', approved: true, conversations: undefined },
  ]);
});
