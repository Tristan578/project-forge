import { create } from 'zustand';
import { estimateMessageTokens } from '../lib/chat/tokenCounter';
import { showError } from '@/lib/toast';
import { AI_MODEL_PRIMARY, AI_MODEL_FAST, AI_MODEL_PREMIUM } from '@/lib/ai/models';
import { detectGameCreationIntent } from '@/lib/chat/intentDetector';
import { applyPin, pinForApproval, type ApprovalPin } from '@/lib/chat/approvalPin';
import { isDestructiveCommand } from '@/lib/chat/destructiveCommands';
import { formatToolResultOutput } from '@/lib/chat/toolResultOutput';

/**
 * Confidence at or above which a message is routed to the game-creation
 * pipeline instead of the chat tool loop. Set by the integration spec
 * (specs/2026-04-12-e1-pipeline-integration.md, Deliverable 5). Detection is
 * keyword-only, so a miss simply falls through to normal chat — the safe
 * direction, and the reason this can afford to be a plain threshold.
 */
const GAME_CREATION_CONFIDENCE_THRESHOLD = 0.7;

/**
 * Every lifecycle state a tool invocation can be in, as ONE runtime list
 * (PF-950 / #8931). The `status` field below is typed from it, so adding a
 * state here is the only way to add one — and `ToolCallCard.test.tsx` and
 * `chatStore.toolStates.test.ts` iterate it, so a new state without a
 * rendering branch or a wire transition fails a test instead of falling
 * through a `default`.
 *
 * How each state is reached (chunk names are the AI SDK v6 `UIMessageChunk`
 * types `streamOneTurn` switches on; the fixtures in
 * `test/utils/streamingTestUtils.ts` are the canonical bytes):
 *   pending            `tool-input-start`
 *   success | error    local execution after `finish` drains the buffered
 *                      `tool-input-available`; or `tool-input-error` /
 *                      `tool-output-error` from the wire (→ error, errorText)
 *   preview | rejected the client-only `approvalMode` toggle: held for the
 *                      user, then approveToolCalls / rejectToolCalls
 *   undone             the user reverted a successful call
 *   approval-required  `tool-approval-request` (server gate, PF-8860)
 *   denied             `tool-output-denied` on the resumed stream
 */
export const TOOL_CALL_STATUSES = [
  'pending',
  'success',
  'error',
  'preview',
  'rejected',
  'undone',
  'approval-required',
  'denied',
] as const;

export type ToolCallStatusName = (typeof TOOL_CALL_STATUSES)[number];

export interface ToolCallStatus {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /**
   * `'approval-required'` and `'denied'` belong to the SERVER-side tool
   * approval gate (PF-8860) and are not interchangeable with `'preview'` /
   * `'rejected'`, which belong to the client-only `approvalMode` toggle.
   * A `'preview'` call is resolved locally by approveToolCalls/rejectToolCalls
   * and the model is never told about it; an `'approval-required'` call is
   * blocked by the SDK server-side and can only be resolved by resuming the
   * turn with an approval-response — which is what `resumeAfterApproval` does.
   * The full list, with how each state is reached, is `TOOL_CALL_STATUSES`.
   */
  status: ToolCallStatusName;
  result?: unknown;
  /**
   * Admits `undefined` DELIBERATELY (#10306): an execution writes its whole
   * outcome as a unit (`status`, `result`, `error: result.error`), so a
   * success after an earlier failure clears the stale error rather than
   * keeping it under a `'success'` status. The bare-spread merges
   * (`updateToolCall`, the resume's `applyToolCallUpdate`) rely on that.
   */
  error?: string | undefined;
  undoable: boolean;
  /**
   * Set when the server blocks this call (and retained after the decision, so
   * the resume history can be rebuilt). The SDK correlates a resume by this id
   * and throws `InvalidToolApprovalError` for one it never issued, so a
   * decision whose call has no `approvalId` is dropped rather than sent.
   *
   * Exact on purpose (#10306): the tool-call merges use a bare spread, and
   * no writer clears an approvalId, so a patch must not be able to erase it.
   */
  approvalId?: string;
  /**
   * The HMAC the server stamped on the `tool-approval-request` chunk. Carried
   * back verbatim on the resume so `/api/chat` can prove the (approvalId,
   * toolCallId, toolName, input) tuple is the one it signed — the client
   * rebuilds the approval history, so without this a modified client could
   * approve a narrow call and resume with a wider one.
   *
   * Admits `undefined` DELIBERATELY (#10306): a new gate writes the
   * (approvalId, approvalSignature) pair as a unit, so a gate that arrives
   * without a signature clears the previous one instead of pairing a stale
   * signature with the new approvalId, which the server would reject.
   */
  approvalSignature?: string | undefined;
  /** What the question showed besides the arguments, and what then has to run. See `lib/chat/approvalPin.ts`. */
  approvalPin?: ApprovalPin | undefined;
}

/** A tool call the server blocked pending the user's explicit approval. */
export interface ApprovalRequiredTool {
  id: string;
  name: string;
  input: Record<string, unknown>;
  approvalId: string;
  /** See `ToolCallStatus.approvalSignature`. */
  approvalSignature?: string | undefined;
}

/** One user decision on a blocked call, as handed to `resumeAfterApproval`. */
export interface ApprovalDecision {
  toolCallId: string;
  approved: boolean;
  reason?: string;
}

/**
 * Everything needed to restart a turn the server paused on approval. Held on
 * the store because the pause outlives `sendMessage`'s call stack — the user
 * may take minutes to answer.
 */
export interface PausedTurnState {
  assistantMsgId: string;
  apiMessages: { role: string; content: unknown }[];
  /** toolCallIds already reported to the model in an earlier iteration. */
  reportedToolCallIds: string[];
  /** Loop iteration the pause happened on, so the resume keeps the same cap. */
  iteration: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  images?: string[] | undefined;
  toolCalls?: ToolCallStatus[] | undefined;
  thinking?: string;
  tokenCost?: number;
  timestamp: number;
  feedback?: 'positive' | 'negative' | null;
  entityRefs?: Record<string, string> | undefined; // @DisplayName → entity ID
}

export type ChatModel = typeof AI_MODEL_PRIMARY | typeof AI_MODEL_FAST | typeof AI_MODEL_PREMIUM;

export type RightPanelTab = 'inspector' | 'chat' | 'script' | 'ui' | 'modify' | 'gdd' | 'review' | 'behavior';

export interface Conversation {
  id: string;
  name: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

const MAX_LOOP_ITERATIONS = 10;
const PERSISTENCE_KEY = 'forge-chat-';
const CONVERSATIONS_KEY = 'forge-conversations';
const ACTIVE_CONVERSATION_KEY = 'forge-active-conversation';
const MAX_STORED_MESSAGES = 50;
const MAX_CONVERSATIONS = 20;

interface ChatState {
  messages: ChatMessage[];
  isStreaming: boolean;
  activeModel: ChatModel;
  rightPanelTab: RightPanelTab;
  error: string | null;
  abortController: AbortController | null;
  thinkingEnabled: boolean;
  loopIteration: number;
  sessionTokens: { input: number; output: number };
  hasUnreadMessages: boolean;
  approvalMode: boolean;
  showEntityPicker: boolean;
  entityPickerFilter: string;
  pendingEntityRefs: Record<string, string>; // @DisplayName → entity ID for current input
  /**
   * Text waiting to be placed in the composer (#10172). `ChatInput` adopts a
   * non-empty draft once, after any text the user already typed, and clears it.
   * Never sent automatically: the user reviews the token estimate and sends.
   */
  composerDraft: string;
  conversations: Conversation[];
  activeConversationId: string | null;
  /** Non-null while a turn is parked on a server-side tool approval (PF-8860). */
  pausedTurnState: PausedTurnState | null;

  showTokenDepletedModal: boolean;
  setShowTokenDepletedModal: (show: boolean) => void;

  sendMessage: (text: string, images?: string[], entityRefs?: Record<string, string>) => Promise<void>;
  stopStreaming: () => void;
  setModel: (model: ChatModel) => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  setThinkingEnabled: (enabled: boolean) => void;
  setApprovalMode: (enabled: boolean) => void;
  approveToolCalls: (messageId: string) => Promise<void>;
  rejectToolCalls: (messageId: string) => void;
  /**
   * Answer the server's approval request(s) for a paused turn and resume it.
   * Approved calls are executed locally FIRST and their results ride along in
   * the resume, because the agent's tools have no server-side `execute`.
   */
  resumeAfterApproval: (messageId: string, decisions: ApprovalDecision[]) => Promise<void>;
  setMessageFeedback: (messageId: string, feedback: 'positive' | 'negative' | null) => void;
  batchUndoMessage: (messageId: string) => void;
  clearChat: () => void;
  clearUnread: () => void;
  updateToolCall: (messageId: string, toolCallId: string, update: Partial<ToolCallStatus>) => void;
  saveConversation: (projectId: string) => void;
  loadConversation: (projectId: string) => void;
  setShowEntityPicker: (show: boolean) => void;
  setEntityPickerFilter: (filter: string) => void;
  addEntityRef: (displayName: string, entityId: string) => void;
  clearEntityRefs: () => void;
  setComposerDraft: (text: string) => void;
  createConversation: (name?: string) => string;
  switchConversation: (conversationId: string) => void;
  deleteConversation: (conversationId: string) => void;
  renameConversation: (conversationId: string, name: string) => void;
  loadConversations: () => void;
}

function nextId(): string {
  return crypto.randomUUID();
}

// ---------------------------------------------------------------------------
// Message index — O(1) lookup of a message's position in the messages array.
// Maintained by useChatStore.subscribe() after store creation.
// ---------------------------------------------------------------------------
/** messageId → index in useChatStore.getState().messages */
let msgIndexMap = new Map<string, number>();

function rebuildMsgIndex(msgs: ChatMessage[]): void {
  msgIndexMap = new Map<string, number>();
  for (let i = 0; i < msgs.length; i++) {
    msgIndexMap.set(msgs[i].id, i);
  }
}

// ---------------------------------------------------------------------------
// updateToolCall microtask batching — prevents a re-render per streaming delta
// ---------------------------------------------------------------------------
interface PendingToolUpdate {
  messageId: string;
  toolCallId: string;
  update: Partial<ToolCallStatus>;
}
let pendingToolUpdates: PendingToolUpdate[] = [];
let toolUpdateBatchScheduled = false;

interface DeferredTool {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface StreamResult {
  stopReason: string;
  deferredTools: DeferredTool[];
  /**
   * Calls the SERVER blocked on `tool-approval-request` (PF-8860). Non-empty
   * means the turn is paused and only `resumeAfterApproval` can continue it.
   * Distinct from `deferredTools`, which is the client-side approvalMode
   * pause and resolves without ever telling the model.
   */
  approvalRequiredTools: ApprovalRequiredTool[];
}

/** Stream one API turn — returns the stop_reason and any deferred tools */
async function streamOneTurn(
  apiMessages: { role: string; content: unknown }[],
  model: string,
  sceneContext: string,
  thinking: boolean,
  signal: AbortSignal,
  onUpdate: (cb: (msg: ChatMessage) => ChatMessage) => void,
  onUsage: (input: number, output: number) => void,
  onError: (msg: string) => void,
  deferToolExecution: boolean = false,
): Promise<StreamResult> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: apiMessages, model, sceneContext, thinking }),
    signal,
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({ error: response.statusText }));
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank API error message falls back to a generic one, same as an absent one
    throw new Error(errorData.error || `Chat request failed: ${response.status}`);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('No response body');

  const { executeToolCall } = await import('../lib/chat/executor');
  const decoder = new TextDecoder();
  let buffer = '';
  let stopReason = 'end_turn';
  const deferredTools: DeferredTool[] = [];
  const approvalRequiredTools: ApprovalRequiredTool[] = [];

  // PF-8860: `tool-input-available` and `tool-approval-request` for the SAME
  // toolCallId have no guaranteed order on the wire, so a tool can no longer
  // be executed the moment its input lands — that would race the gate and run
  // a destructive call whose approval-request simply arrived second. Inputs
  // are buffered here and resolved once, after the whole turn has streamed.
  const bufferedToolInputs = new Map<string, { name: string; input: Record<string, unknown> }>();
  /** toolCallId → the approval the server issued, signature included. */
  const gatedApprovalIds = new Map<string, { approvalId: string; signature?: string | undefined }>();

  /**
   * Set only by a terminal `finish` chunk. The drain executes NOTHING without
   * it: a stream that was cut short, aborted, or ended on `error` never
   * reaches a state where the client can prove which calls the server gated,
   * so the only safe reading of a missing `finish` is "do not run anything".
   */
  let terminalFinishSeen = false;

  const str = (v: unknown): string => (typeof v === 'string' ? v : '');

  // Process one fully-resolved tool call. AI SDK v6 delivers the COMPLETE parsed
  // input in the `tool-input-available` chunk, so there is no client-side JSON
  // accumulation (the v0.x underscored protocol streamed partial JSON and
  // assembled it on `content_block_stop` — that path is gone). The server agent
  // has no `execute` functions, so a forwarded tool MUST run here and the turn
  // cannot be `end_turn`: seeing any tool input flips stopReason to `tool_use`
  // so sendMessage's agentic loop continues and feeds the tool_result back.
  const handleToolInput = async (
    id: string,
    name: string,
    parsedInput: Record<string, unknown>,
  ) => {
    stopReason = 'tool_use';

    // Ensure the call is on the message (`tool-input-start` may have created it).
    onUpdate((msg) => {
      if ((msg.toolCalls ?? []).some((t) => t.id === id)) return msg;
      const tc: ToolCallStatus = { id, name, input: parsedInput, status: 'pending', undoable: true };
      return { ...msg, toolCalls: [...(msg.toolCalls ?? []), tc] };
    });

    if (deferToolExecution) {
      // Approval mode — record the parsed input, leave the call pending.
      deferredTools.push({ id, name, input: parsedInput });
      onUpdate((msg) => ({
        ...msg,
        toolCalls: (msg.toolCalls ?? []).map((t) => (t.id === id ? { ...t, input: parsedInput } : t)),
      }));
      return;
    }

    const currentEditorState = (await import('./editorStore')).useEditorStore.getState();
    const result = await executeToolCall(name, parsedInput, currentEditorState);
    onUpdate((msg) => ({
      ...msg,
      toolCalls: (msg.toolCalls ?? []).map((t) =>
        t.id === id
          ? {
              ...t,
              input: parsedInput,
              status: result.success ? ('success' as const) : ('error' as const),
              result: result.result,
              error: result.error,
            }
          : t,
      ),
    }));
  };

  // Resolve every buffered tool input once the turn has finished streaming.
  //
  // FAIL-CLOSED (PF-8860). Two independent conditions must both hold before a
  // buffered input is executed:
  //
  //   1. a terminal `finish` chunk was observed. Anything short of that — a
  //      truncated response, an abort, a stream that ended on `error` — means
  //      the `tool-approval-request` chunks that WOULD have gated these calls
  //      may simply never have arrived. The SDK emits a gated call's
  //      `tool-input-available` BEFORE its `tool-approval-request`, so a cut
  //      between the two is exactly the window where the browser holds a
  //      complete destructive call with no gate attached. Those inputs are
  //      reported as errors, never run.
  //   2. the call is not a `DESTRUCTIVE_COMMANDS` member without an
  //      approvalId. Every destructive command the agent advertises is
  //      `user-approval` in AGENT_TOOL_APPROVAL, so an ungated one is a
  //      contradiction — a stripped chunk, a downgraded server, or a forged
  //      stream — and running it is the failure this whole gate exists to
  //      prevent.
  //
  // Gated calls become 'approval-required' cards carrying their approvalId and
  // are NOT executed either way; everything else runs in stream order (Map
  // preserves insertion order), so execution stays serialized.
  //
  // Idempotent: `bufferDrained` latches, so the post-loop safety call after a
  // stream that ended without a `finish` chunk cannot double-execute anything.
  let bufferDrained = false;
  const drainBufferedToolInputs = async () => {
    if (bufferDrained) return;
    bufferDrained = true;
    for (const [id, { name, input }] of bufferedToolInputs) {
      const gate = gatedApprovalIds.get(id);
      if (gate) {
        const { approvalId, signature } = gate;
        const { useEditorStore } = await import('./editorStore');
        const approvalPin = pinForApproval(name, input, useEditorStore.getState().primaryId);
        approvalRequiredTools.push({ id, name, input, approvalId, approvalSignature: signature });
        onUpdate((msg) => {
          const existing = (msg.toolCalls ?? []).some((t) => t.id === id);
          const gated = {
            status: 'approval-required' as const,
            approvalId,
            approvalSignature: signature,
            approvalPin,
            input,
            name,
          };
          if (!existing) {
            return {
              ...msg,
              toolCalls: [
                ...(msg.toolCalls ?? []),
                {
                  id,
                  name,
                  input,
                  status: 'approval-required' as const,
                  undoable: true,
                  approvalId,
                  approvalSignature: signature,
                  approvalPin,
                },
              ],
            };
          }
          return {
            ...msg,
            toolCalls: (msg.toolCalls ?? []).map((t) => (t.id === id ? { ...t, ...gated } : t)),
          };
        });
        continue;
      }

      const refusal = !terminalFinishSeen
        ? 'Not executed: the response ended before the server confirmed which calls needed approval.'
        : isDestructiveCommand(name)
          ? `Not executed: ${name} requires approval and the server did not issue one.`
          : null;

      if (refusal) {
        onUpdate((msg) => {
          const existing = (msg.toolCalls ?? []).some((t) => t.id === id);
          if (!existing) {
            return {
              ...msg,
              toolCalls: [
                ...(msg.toolCalls ?? []),
                { id, name, input, status: 'error' as const, undoable: false, error: refusal },
              ],
            };
          }
          return {
            ...msg,
            toolCalls: (msg.toolCalls ?? []).map((t) =>
              t.id === id ? { ...t, input, status: 'error' as const, undoable: false, error: refusal } : t,
            ),
          };
        });
        // A refused call still means the turn USED tools — the model is owed a
        // tool-result, and `stopReason` drives whether the loop sends one.
        stopReason = 'tool_use';
        continue;
      }

      await handleToolInput(id, name, input);
    }
    bufferedToolInputs.clear();
  };

  // Usage rides on the `finish` chunk (the route's messageMetadata callback) or a
  // standalone `message-metadata` chunk — read defensively from either shape.
  const readUsage = (meta: unknown) => {
    const usage = (meta as { usage?: { inputTokens?: number; outputTokens?: number } } | undefined)
      ?.usage;
    if (usage) onUsage(usage.inputTokens ?? 0, usage.outputTokens ?? 0);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6);
      if (data === '[DONE]') continue;

      let event: Record<string, unknown>;
      try {
        event = JSON.parse(data);
      } catch {
        continue; // Skip malformed JSON
      }

      // AI SDK v6 UIMessageChunk protocol — HYPHENATED chunk types, v6 field
      // names. `streamingTestUtils.makeChatSSEEvents` is the canonical wire shape
      // this parser is tested against (#8746).
      switch (event.type) {
        case 'text-delta':
          onUpdate((msg) => ({ ...msg, content: msg.content + str(event.delta) }));
          break;

        case 'reasoning-delta':
          onUpdate((msg) => ({ ...msg, thinking: (msg.thinking ?? '') + str(event.delta) }));
          break;

        case 'tool-input-start': {
          const id = str(event.toolCallId);
          const tc: ToolCallStatus = {
            id,
            name: str(event.toolName),
            input: {},
            status: 'pending',
            undoable: true,
          };
          onUpdate((msg) => {
            if ((msg.toolCalls ?? []).some((t) => t.id === id)) return msg;
            return { ...msg, toolCalls: [...(msg.toolCalls ?? []), tc] };
          });
          break;
        }

        // Partial input JSON for live display only — the complete parsed input
        // arrives in `tool-input-available`, so nothing to accumulate here.
        case 'tool-input-delta':
          break;

        // Buffer only — see drainBufferedToolInputs. Executing here would race
        // a `tool-approval-request` that has not arrived yet (PF-8860).
        case 'tool-input-available':
          bufferedToolInputs.set(str(event.toolCallId), {
            name: str(event.toolName),
            input: (event.input as Record<string, unknown>) ?? {},
          });
          break;

        // The server gated this call. Named (not `default`) so a future chunk
        // rename fails a test instead of silently disabling the gate.
        case 'tool-approval-request':
          gatedApprovalIds.set(str(event.toolCallId), {
            approvalId: str(event.approvalId),
            signature: typeof event.signature === 'string' ? event.signature : undefined,
          });
          break;

        // The SDK echoing back a decision this client just sent. Deliberate
        // no-op: the card is already in its post-decision state locally.
        case 'tool-approval-response':
          break;

        // Emitted on the RESUMED stream for a call the user denied — the SDK
        // synthesizes an `execution-denied` result and reports it with this
        // chunk. Undocumented in the ticket; without a case for it the card
        // would sit at 'pending' forever.
        case 'tool-output-denied': {
          const id = str(event.toolCallId);
          onUpdate((msg) => ({
            ...msg,
            toolCalls: (msg.toolCalls ?? []).map((t) =>
              t.id === id ? { ...t, status: 'denied' as const } : t,
            ),
          }));
          break;
        }

        case 'tool-input-error':
        case 'tool-output-error': {
          const id = str(event.toolCallId);
          const errorText = str(event.errorText) || 'Tool error';
          onUpdate((msg) => ({
            ...msg,
            toolCalls: (msg.toolCalls ?? []).map((t) =>
              t.id === id ? { ...t, status: 'error' as const, error: errorText } : t,
            ),
          }));
          break;
        }

        case 'message-metadata':
          readUsage(event.messageMetadata);
          break;

        case 'finish':
          terminalFinishSeen = true;
          await drainBufferedToolInputs();
          readUsage(event.messageMetadata);
          break;

        case 'error':
          onError(str(event.errorText) || 'Unknown streaming error');
          break;

        // start, start-step, text-start, text-end, reasoning-start/end,
        // finish-step, abort, etc. need no client-side handling.
        default:
          break;
      }
    }
  }

  // Safety net for a stream that ends without a terminal `finish` chunk (an
  // abort, or a truncated response). Idempotent — a stream that did emit
  // `finish` already drained. On THIS path `terminalFinishSeen` is false, so
  // the drain reports every ungated buffered input as an error instead of
  // executing it.
  await drainBufferedToolInputs();

  return { stopReason, deferredTools, approvalRequiredTools };
}

// ---------------------------------------------------------------------------
// Follow-up message construction (AI SDK ModelMessage format)
// ---------------------------------------------------------------------------

/**
 * Build the assistant + tool messages that report a finished tool round back
 * to the model.
 *
 * These MUST be AI SDK `ModelMessage`s, not Anthropic content blocks. The old
 * shape — `{role:'user', content:[{type:'tool_result', tool_use_id, ...}]}` —
 * is rejected outright by the SDK's `modelMessageSchema`, which
 * `standardizePrompt` runs on every `agent.stream({messages})`. Because
 * standardization happens inside `streamText`'s detached async body the
 * rejection surfaced as a stream `error` chunk rather than a request failure,
 * so the second iteration of every tool-calling turn failed quietly. Verified
 * against the installed ai@7.x schema; `route.test.ts` pins it.
 *
 * `reported` carries the toolCallIds already sent in a previous iteration.
 * `ChatMessage.toolCalls` accumulates across the whole turn, so without it
 * each iteration would re-send earlier `tool-call` parts and the provider
 * would see duplicate tool_use ids.
 *
 * The tool message is always LAST — `collectToolApprovals` returns nothing
 * unless `messages.at(-1).role === 'tool'`, which would silently drop every
 * approval decision.
 */
function appendToolTurn(
  apiMessages: { role: string; content: unknown }[],
  msg: ChatMessage,
  reported: Set<string>,
  decisions?: ApprovalDecision[],
): { role: string; content: unknown }[] {
  const toolCalls = (msg.toolCalls ?? []).filter((tc) => !reported.has(tc.id));
  if (toolCalls.length === 0) return apiMessages;

  const assistantContent: unknown[] = [];
  if (msg.content) {
    assistantContent.push({ type: 'text', text: msg.content });
  }
  for (const tc of toolCalls) {
    assistantContent.push({
      type: 'tool-call',
      toolCallId: tc.id,
      toolName: tc.name,
      input: tc.input,
    });
    if (tc.approvalId) {
      assistantContent.push({
        type: 'tool-approval-request',
        approvalId: tc.approvalId,
        toolCallId: tc.id,
        // Echoed verbatim so the route can re-derive the HMAC over this exact
        // (approvalId, toolCallId, toolName, input). Dropping it makes the
        // resume unverifiable, and `/api/chat` rejects an approved resume
        // whose request carries no signature.
        ...(tc.approvalSignature ? { signature: tc.approvalSignature } : {}),
      });
    }
  }

  const decisionByToolCallId = new Map(
    (decisions ?? []).map((d) => [d.toolCallId, d] as const),
  );

  const toolContent: unknown[] = [];
  for (const tc of toolCalls) {
    const decision = decisionByToolCallId.get(tc.id);
    if (decision && tc.approvalId) {
      toolContent.push({
        type: 'tool-approval-response',
        approvalId: tc.approvalId,
        approved: decision.approved,
        ...(decision.reason ? { reason: decision.reason } : {}),
      });
      // A DENIED call carries no tool-result: the SDK synthesizes an
      // `execution-denied` output and emits `tool-output-denied`. An APPROVED
      // call must carry one, because these tools have no server-side
      // `execute` — `executeToolCall` returns undefined for them, so if the
      // client did not supply the result the assistant `tool_use` would reach
      // the provider with nothing answering it and the request would 400.
      // Supplying it also short-circuits the SDK's re-execution attempt.
      if (!decision.approved) continue;
    }

    // Report what actually happened. Anything that did not run reports as an
    // error rather than the blanket "Success" the previous implementation sent
    // for every non-error status — telling the model a blocked call succeeded
    // is how a denied destructive action gets narrated as done.
    let output: { type: 'text' | 'error-text'; value: string };
    if (tc.status === 'error') {
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank tool-call error message falls back to a generic one, same as an absent one
      output = { type: 'error-text', value: `Error: ${tc.error || 'Unknown error'}` };
    } else if (tc.status === 'success' || tc.status === 'undone') {
      // Serialised, not `String()`-coerced: most handlers return an object
      // here, and `String({...})` handed the model "[object Object]" for every
      // one of them, so query tools returned nothing (#10143).
      output = { type: 'text', value: formatToolResultOutput(tc.result) };
    } else {
      output = { type: 'error-text', value: `Not executed (status: ${tc.status}).` };
    }

    toolContent.push({
      type: 'tool-result',
      toolCallId: tc.id,
      toolName: tc.name,
      output,
    });
  }

  for (const tc of toolCalls) reported.add(tc.id);

  return [
    ...apiMessages,
    { role: 'assistant', content: assistantContent },
    { role: 'tool', content: toolContent },
  ];
}

// ---------------------------------------------------------------------------
// Agentic loop — shared by sendMessage and resumeAfterApproval
// ---------------------------------------------------------------------------

interface AgenticLoopParams {
  get: () => ChatState;
  set: (partial: Partial<ChatState>) => void;
  assistantMsgId: string;
  apiMessages: { role: string; content: unknown }[];
  /** Mutated as iterations report calls; carried across an approval pause. */
  reportedToolCallIds: Set<string>;
  model: string;
  thinking: boolean;
  signal: AbortSignal;
  turnTokens: { input: number; output: number };
  startIteration?: number;
}

/**
 * Run the model/tool loop until the model stops, the iteration cap is hit, or
 * the turn is paused.
 *
 * Extracted from `sendMessage` so the approval resume re-enters the SAME
 * semantics rather than a parallel copy — a resumed turn can call more tools,
 * and can be gated again on the next step.
 */
async function runAgenticLoop(params: AgenticLoopParams): Promise<void> {
  const {
    get, set, assistantMsgId, reportedToolCallIds, model, thinking, signal, turnTokens,
  } = params;

  const { useEditorStore } = await import('./editorStore');
  const { buildSceneContext } = await import('../lib/chat/context');

  const updateAssistant = (cb: (msg: ChatMessage) => ChatMessage) => {
    const msgs = get().messages.map((m) => (m.id === assistantMsgId ? cb(m) : m));
    set({ messages: msgs });
  };
  const handleUsage = (input: number, output: number) => {
    turnTokens.input += input;
    turnTokens.output += output;
  };
  const handleError = (msg: string) => set({ error: msg });

  let iteration = params.startIteration ?? 0;
  let currentApiMessages = params.apiMessages;

  while (iteration < MAX_LOOP_ITERATIONS) {
    set({ loopIteration: iteration });

    // Re-read approval mode and scene context each iteration so changes
    // mid-loop take effect immediately (#7516, #7515).
    const currentApprovalMode = get().approvalMode;
    const currentSceneContext = buildSceneContext(useEditorStore.getState());

    const { stopReason, deferredTools, approvalRequiredTools } = await streamOneTurn(
      currentApiMessages,
      model,
      currentSceneContext,
      thinking,
      signal,
      updateAssistant,
      handleUsage,
      handleError,
      currentApprovalMode,
    );

    // SERVER-side approval gate (PF-8860). Tested FIRST and separately from
    // the approvalMode pause below: a gated call never reaches
    // `handleToolInput`, so `stopReason` stays 'end_turn' for a turn whose
    // only calls were blocked — the `stopReason !== 'tool_use'` test further
    // down would exit the loop as if the model had simply finished, and the
    // pause would be lost. Their resume semantics also differ: this one has to
    // go back to the model, approvalMode never does.
    if (approvalRequiredTools.length > 0) {
      // With approvalMode ON, the same turn can produce both server-gated
      // calls and client-deferred ones. This `return` happens BEFORE the
      // approvalMode branch below, so without this promotion every ungated
      // call of the turn would be stranded at 'pending' forever: the loop
      // never comes back here, and approveToolCalls/rejectToolCalls only act
      // on 'preview'. Promoting them makes them resolvable exactly as they
      // would have been had no call been gated — the user answers the server
      // gate and the previews independently.
      if (currentApprovalMode && deferredTools.length > 0) {
        updateAssistant((msg) => ({
          ...msg,
          toolCalls: (msg.toolCalls ?? []).map((t) =>
            t.status === 'pending' ? { ...t, status: 'preview' as const } : t,
          ),
        }));
      }
      set({
        pausedTurnState: {
          assistantMsgId,
          apiMessages: currentApiMessages,
          reportedToolCallIds: [...reportedToolCallIds],
          iteration,
        },
      });
      return;
    }

    // Approval mode: when the turn produced tool calls (which always means
    // the model returned stop_reason 'tool_use' — a turn with no tools cannot
    // populate deferredTools), pause the loop. Present every pending call as a
    // 'preview' and stop to wait for the user. There is deliberately no
    // "auto-execute mid-loop" path: approval mode exists precisely so nothing
    // runs without an explicit OK. approveToolCalls() executes the previews and
    // rejectToolCalls() marks them rejected.
    if (currentApprovalMode && deferredTools.length > 0) {
      updateAssistant((msg) => ({
        ...msg,
        toolCalls: (msg.toolCalls ?? []).map((t) =>
          t.status === 'pending' ? { ...t, status: 'preview' as const } : t,
        ),
      }));
      return; // Wait for user to approve/reject
    }

    // If Claude finished (end_turn) or max iterations, stop
    if (stopReason !== 'tool_use') break;

    iteration++;

    const currentMsg = get().messages.find((m) => m.id === assistantMsgId);
    if (!currentMsg?.toolCalls?.length) break;

    const next = appendToolTurn(currentApiMessages, currentMsg, reportedToolCallIds);
    if (next === currentApiMessages) break; // nothing new to report
    currentApiMessages = next;

    // Reset the assistant message content for the next turn's text
    // but keep existing tool calls (they accumulate across turns)
    updateAssistant((msg) => ({ ...msg, content: '' }));
  }
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  isStreaming: false,
  activeModel: AI_MODEL_PRIMARY,
  rightPanelTab: 'inspector',
  error: null,
  abortController: null,
  thinkingEnabled: false,
  loopIteration: 0,
  sessionTokens: { input: 0, output: 0 },
  hasUnreadMessages: false,
  approvalMode: false,
  showEntityPicker: false,
  entityPickerFilter: '',
  pendingEntityRefs: {},
  composerDraft: '',
  conversations: [],
  activeConversationId: null,
  pausedTurnState: null,
  showTokenDepletedModal: false,

  setShowTokenDepletedModal: (show) => set({ showTokenDepletedModal: show }),

  sendMessage: async (text: string, images?: string[], entityRefs?: Record<string, string>) => {
    const { messages, activeModel, isStreaming, thinkingEnabled, rightPanelTab, pausedTurnState } = get();
    if (isStreaming) return;

    // Check token balance before sending — show depletion modal if zero
    try {
      const { useUserStore } = await import('@/stores/userStore');
      const balance = useUserStore.getState().tokenBalance;
      if (balance !== null && balance.total === 0) {
        set({ showTokenDepletedModal: true });
        return;
      }
    } catch {
      // Non-critical — proceed if store unavailable
    }

    // Append entity reference context to the message if @-mentions were used
    let messageContent = text;
    if (entityRefs && Object.keys(entityRefs).length > 0) {
      const refList = Object.entries(entityRefs)
        .map(([name, id]) => `${name} (id: ${id})`)
        .join(', ');
      messageContent += `\n\n[Referenced entities: ${refList}]`;
    }

    const userMessage: ChatMessage = {
      id: nextId(),
      role: 'user',
      content: messageContent,
      images,
      entityRefs,
      timestamp: Date.now(),
    };

    // ---- Game-creation routing (spec Deliverable 5) ----
    // "Make me a platformer" belongs to the creation pipeline, not the tool
    // loop. This runs on the raw text, before entity-reference decoration, so
    // an @-mention cannot perturb the classifier.
    const intent = detectGameCreationIntent(text);
    if (
      intent.intent === 'game_creation' &&
      intent.confidence >= GAME_CREATION_CONFIDENCE_THRESHOLD
    ) {
      set({ messages: [...messages, userMessage], error: null });
      try {
        const [{ useEditorStore }, { useWorkspaceStore }, { useUserStore }, { GAME_PLAN_TOKEN_COST }, { describeNewGameIn, dimensionForChat }] = await Promise.all([
          import('./editorStore'),
          import('./workspaceStore'),
          import('./userStore'),
          import('@/lib/tokens/pricing'),
          import('@/lib/onboarding/gameDimension'),
        ]);
        const editor = useEditorStore.getState();
        const projectType = dimensionForChat(text, editor);
        // Which kind it is, and what it changes, stands here before the plan can be built.
        const content = [
          `Planning a ${projectType.toUpperCase()} game. Follow along in the Game Creator panel.`,
          // On a paid plan people can have a key of their own. Whether they do is not known here.
          `Planning costs ${GAME_PLAN_TOKEN_COST} tokens${useUserStore.getState().tier === 'starter' ? '' : ', or none with your own Anthropic key'}. Nothing is built until you agree.`,
          `If you want it in ${projectType === '2d' ? '3D' : '2D'}, discard the plan and ask for that, which is planned and paid anew.`,
          describeNewGameIn(editor, projectType),
        ].filter(Boolean).join(' ');
        set((state) => ({
          messages: [...state.messages, { id: nextId(), role: 'assistant', content, timestamp: Date.now() }],
          hasUnreadMessages: rightPanelTab !== 'chat',
        }));
        // The panel owns the approval gate, so a plan produced without it on
        // screen strands the user at `awaiting_approval` with no way forward.
        useWorkspaceStore.getState().openPanel('orchestrator');
        await editor.startDecomposition(intent.extractedPrompt ?? text, projectType);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : 'Failed to start game creation.' });
      }
      return;
    }

    // Track AI chat usage
    try { const { trackAIChatMessageSent } = await import('@/lib/analytics/events'); trackAIChatMessageSent(activeModel); } catch { /* analytics non-critical */ }

    const assistantMessage: ChatMessage = {
      id: nextId(),
      role: 'assistant',
      content: '',
      toolCalls: [],
      timestamp: Date.now(),
    };

    const abortController = new AbortController();

    // Sending a new message abandons any turn parked on an approval — the
    // paused history no longer ends where the SDK expects, so a later resume
    // of it would throw InvalidToolApprovalError. The abandonment must be
    // VISIBLE: dropping only `pausedTurnState` left the old card sitting at
    // 'approval-required' with live Approve/Deny buttons that silently did
    // nothing, so the user could not tell the destructive call had been
    // cancelled rather than quietly performed. Retire those cards to a
    // terminal state here, in the same `set` as the abandonment itself.
    const abandonedMsgId = pausedTurnState?.assistantMsgId;
    const priorMessages = abandonedMsgId
      ? messages.map((m) =>
          m.id === abandonedMsgId
            ? {
                ...m,
                toolCalls: (m.toolCalls ?? []).map((tc) =>
                  tc.status === 'approval-required'
                    ? {
                        ...tc,
                        status: 'error' as const,
                        undoable: false,
                        error: 'Not executed: approval cancelled by a new message.',
                      }
                    : tc,
                ),
              }
            : m,
        )
      : messages;

    set({
      messages: [...priorMessages, userMessage, assistantMessage],
      isStreaming: true,
      error: null,
      abortController,
      loopIteration: 0,
      hasUnreadMessages: rightPanelTab !== 'chat',
      pausedTurnState: null,
    });

    try {
      // Build initial API messages from conversation history (with context truncation)
      const allMessages = [...messages, userMessage];
      const apiMessages = buildTruncatedApiMessages(allMessages);

      const assistantMsgId = assistantMessage.id;
      const turnTokens = { input: 0, output: 0 };

      const updateAssistant = (cb: (msg: ChatMessage) => ChatMessage) => {
        const msgs = get().messages.map((m) => (m.id === assistantMsgId ? cb(m) : m));
        set({ messages: msgs });
      };

      await runAgenticLoop({
        get,
        set,
        assistantMsgId,
        apiMessages,
        reportedToolCallIds: new Set<string>(),
        model: activeModel,
        thinking: thinkingEnabled,
        signal: abortController.signal,
        turnTokens,
      });

      // Store final token cost on the message
      const totalTokens = turnTokens.input + turnTokens.output;
      updateAssistant((msg) => ({ ...msg, tokenCost: totalTokens }));

      // Update session totals
      const prev = get().sessionTokens;
      set({
        sessionTokens: {
          input: prev.input + turnTokens.input,
          output: prev.output + turnTokens.output,
        },
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        // User cancelled
      } else {
        const errorMessage = err instanceof Error ? err.message : 'Chat request failed';
        set({ error: errorMessage });
        showError(`AI chat error: ${errorMessage}`);
      }
    } finally {
      set({ isStreaming: false, abortController: null, loopIteration: 0 });

      // Sync current messages to the active conversation so they persist
      const { messages: finalMessages, activeConversationId: convId, conversations: convs } = get();
      if (convId) {
        const syncedConversations = convs.map((c) =>
          c.id === convId
            ? { ...c, messages: finalMessages.slice(-MAX_STORED_MESSAGES), updatedAt: Date.now() }
            : c
        );
        set({ conversations: syncedConversations });
        saveConversationsToStorage(syncedConversations, convId);
      }
    }
  },

  stopStreaming: () => {
    const { abortController } = get();
    if (abortController) {
      abortController.abort();
      set({ isStreaming: false, abortController: null, loopIteration: 0 });
    }
  },

  setModel: (model) => set({ activeModel: model }),

  setRightPanelTab: (tab) => {
    set({ rightPanelTab: tab });
    if (tab === 'chat') set({ hasUnreadMessages: false });
  },

  setThinkingEnabled: (enabled) => set({ thinkingEnabled: enabled }),

  clearChat: () => set({ messages: [], error: null, sessionTokens: { input: 0, output: 0 }, pausedTurnState: null }),

  clearUnread: () => set({ hasUnreadMessages: false }),

  updateToolCall: (messageId, toolCallId, update) => {
    pendingToolUpdates.push({ messageId, toolCallId, update });
    if (!toolUpdateBatchScheduled) {
      toolUpdateBatchScheduled = true;
      queueMicrotask(() => {
        toolUpdateBatchScheduled = false;
        const updates = pendingToolUpdates;
        pendingToolUpdates = [];

        // Group pending updates by messageId to avoid rescanning the full array
        // for each update. Each messageId gets at most one O(1) index lookup
        // and one targeted array splice — O(messages_touched) not O(N*updates).
        const updatesByMsg = new Map<string, PendingToolUpdate[]>();
        for (const u of updates) {
          const bucket = updatesByMsg.get(u.messageId);
          if (bucket) {
            bucket.push(u);
          } else {
            updatesByMsg.set(u.messageId, [u]);
          }
        }

        const msgs = get().messages.slice(); // shallow copy of the array
        let changed = false;
        for (const [msgId, msgUpdates] of updatesByMsg) {
          const idx = msgIndexMap.get(msgId);
          if (idx === undefined) continue; // message not found — skip
          const msg = msgs[idx];
          // Build a Map of toolCallId → merged update for this message
          const tcUpdates = new Map<string, Partial<ToolCallStatus>>();
          for (const u of msgUpdates) {
            const existing = tcUpdates.get(u.toolCallId);
            tcUpdates.set(u.toolCallId, existing ? { ...existing, ...u.update } : u.update);
          }
          const newToolCalls = (msg.toolCalls ?? []).map((tc) => {
            const u = tcUpdates.get(tc.id);
            return u ? { ...tc, ...u } : tc;
          });
          msgs[idx] = { ...msg, toolCalls: newToolCalls };
          changed = true;
        }
        if (changed) set({ messages: msgs });
      });
    }
  },

  saveConversation: (projectId: string) => {
    const { messages } = get();
    const toStore = messages.slice(-MAX_STORED_MESSAGES);
    debouncedSaveProjectConversation(projectId, toStore);
  },

  loadConversation: (projectId: string) => {
    try {
      const stored = localStorage.getItem(PERSISTENCE_KEY + projectId);
      if (stored) {
        const parsed = JSON.parse(stored) as ChatMessage[];
        set({ messages: parsed, error: null });
      }
    } catch {
      // Corrupt data
    }
  },

  setApprovalMode: (enabled) => set({ approvalMode: enabled }),

  approveToolCalls: async (messageId: string) => {
    // O(1) message lookup via index map (PF-870)
    const idx = msgIndexMap.get(messageId);
    if (idx === undefined) return;
    const messages = get().messages;
    const message = messages[idx];
    if (!message?.toolCalls) return;

    const previewTools = message.toolCalls.filter((tc) => tc.status === 'preview');
    if (previewTools.length === 0) return;

    const { executeToolCall } = await import('../lib/chat/executor');
    const { useEditorStore } = await import('./editorStore');

    type ExecutionResult = Awaited<ReturnType<typeof executeToolCall>>;
    const results = new Map<string, ExecutionResult>();
    for (const tc of previewTools) {
      const editorState = useEditorStore.getState();
      results.set(tc.id, await executeToolCall(tc.name, tc.input, editorState));
    }

    // Single set() with results applied to the targeted message only (PF-870)
    const msgs = get().messages.slice();
    const currentIdx = msgIndexMap.get(messageId);
    if (currentIdx === undefined) return; // message removed while awaiting
    const current = msgs[currentIdx];
    msgs[currentIdx] = {
      ...current,
      toolCalls: (current.toolCalls ?? []).map((t) => {
        const r = results.get(t.id);
        return r
          ? {
              ...t,
              status: r.success ? 'success' as const : 'error' as const,
              result: r.result,
              error: r.error,
            }
          : t;
      }),
    };
    set({ messages: msgs });
  },

  rejectToolCalls: (messageId: string) => {
    // O(1) message lookup via index map (PF-870)
    const idx = msgIndexMap.get(messageId);
    if (idx === undefined) return;
    const msgs = get().messages.slice();
    const msg = msgs[idx];
    msgs[idx] = {
      ...msg,
      toolCalls: (msg.toolCalls ?? []).map((tc) =>
        tc.status === 'preview' ? { ...tc, status: 'rejected' as const } : tc
      ),
    };
    set({ messages: msgs });
  },

  resumeAfterApproval: async (messageId: string, decisions: ApprovalDecision[]) => {
    const state = get();
    const paused = state.pausedTurnState;
    // Stale-call guard: the pause may have been abandoned by a new message, or
    // this may be a card from an older turn. `sendMessage` retires the card at
    // the same moment it drops the pause, so reaching here means the UI is out
    // of step with the store — say so rather than no-op'ing, which is how a
    // dead Approve button reads as "nothing happened".
    if (!paused || paused.assistantMsgId !== messageId) {
      set({ error: 'That approval is no longer active — the turn it belonged to has ended.' });
      return;
    }
    if (state.isStreaming) return;

    const idx = msgIndexMap.get(messageId);
    if (idx === undefined) return;
    const message = state.messages[idx];

    // Only calls the SERVER actually gated can be answered. A call with no
    // approvalId has no request for the SDK to correlate against, and sending
    // one would throw InvalidToolApprovalError for the whole turn.
    const gated = (message?.toolCalls ?? []).filter(
      (tc): tc is ToolCallStatus & { approvalId: string } =>
        tc.status === 'approval-required' && typeof tc.approvalId === 'string' && tc.approvalId.length > 0,
    );
    if (gated.length === 0) return;

    const byToolCallId = new Map(decisions.map((d) => [d.toolCallId, d] as const));
    // A gated call the caller said nothing about is DENIED, never assumed
    // approved. Resuming with an unanswered destructive call would let the
    // model proceed as if the user had agreed.
    const effective: ApprovalDecision[] = gated.map(
      (tc) => byToolCallId.get(tc.id) ?? { toolCallId: tc.id, approved: false, reason: 'No decision provided' },
    );

    const abortController = new AbortController();
    set({ isStreaming: true, error: null, abortController, pausedTurnState: null, loopIteration: paused.iteration });

    const turnTokens = { input: 0, output: 0 };

    try {
      const { executeToolCall } = await import('../lib/chat/executor');
      const { useEditorStore } = await import('./editorStore');

      const applyToolCallUpdate = (id: string, update: Partial<ToolCallStatus>) => {
        const msgs = get().messages.slice();
        const currentIdx = msgIndexMap.get(messageId);
        if (currentIdx === undefined) return;
        const current = msgs[currentIdx];
        msgs[currentIdx] = {
          ...current,
          toolCalls: (current.toolCalls ?? []).map((t) => (t.id === id ? { ...t, ...update } : t)),
        };
        set({ messages: msgs });
      };

      // Execute the approved calls HERE, before resuming. The agent's tools
      // carry no server-side `execute`, so the SDK's own re-execution of an
      // approved call returns undefined and appends no result — the resumed
      // request would then carry an assistant tool_use with nothing answering
      // it and the provider would reject the whole turn. Supplying the result
      // in the resume also short-circuits that re-execution attempt.
      for (const decision of effective) {
        const tc = gated.find((t) => t.id === decision.toolCallId);
        if (!tc) continue;
        if (!decision.approved) {
          applyToolCallUpdate(tc.id, { status: 'denied' });
          continue;
        }
        // `tc.input` itself stays as it was signed, because the resume sends it back.
        const run = applyPin(tc.name, tc.input, tc.approvalPin);
        const result: Awaited<ReturnType<typeof executeToolCall>> = 'error' in run
          ? { success: false, error: run.error }
          : await executeToolCall(tc.name, run.input, useEditorStore.getState());
        applyToolCallUpdate(tc.id, {
          status: result.success ? 'success' : 'error',
          result: result.result,
          error: result.error,
        });
      }

      const updatedMessage = get().messages.find((m) => m.id === messageId);
      if (!updatedMessage) return;

      const reportedToolCallIds = new Set(paused.reportedToolCallIds);
      const resumedApiMessages = appendToolTurn(
        paused.apiMessages,
        updatedMessage,
        reportedToolCallIds,
        effective,
      );

      // Reset the visible assistant text for the resumed turn's output, the
      // same way the loop does between iterations — the text just sent is now
      // part of the history the model sees.
      const msgsAfterReset = get().messages.map((m) =>
        m.id === messageId ? { ...m, content: '' } : m,
      );
      set({ messages: msgsAfterReset });

      await runAgenticLoop({
        get,
        set,
        assistantMsgId: messageId,
        apiMessages: resumedApiMessages,
        reportedToolCallIds,
        model: state.activeModel,
        thinking: state.thinkingEnabled,
        signal: abortController.signal,
        turnTokens,
        startIteration: paused.iteration + 1,
      });

      const msgs = get().messages.map((m) =>
        m.id === messageId
          ? { ...m, tokenCost: (m.tokenCost ?? 0) + turnTokens.input + turnTokens.output }
          : m,
      );
      set({ messages: msgs });

      const prev = get().sessionTokens;
      set({
        sessionTokens: {
          input: prev.input + turnTokens.input,
          output: prev.output + turnTokens.output,
        },
      });
    } catch (err: unknown) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        const errorMessage = err instanceof Error ? err.message : 'Chat request failed';
        set({ error: errorMessage });
        showError(`AI chat error: ${errorMessage}`);
      }
    } finally {
      set({ isStreaming: false, abortController: null, loopIteration: 0 });
    }
  },

  setMessageFeedback: (messageId: string, feedback: 'positive' | 'negative' | null) => {
    // O(1) message lookup via index map
    const idx = msgIndexMap.get(messageId);
    if (idx === undefined) return;
    const msgs = get().messages.slice();
    msgs[idx] = { ...msgs[idx], feedback };
    set({ messages: msgs });
  },

  batchUndoMessage: (messageId: string) => {
    // O(1) message lookup via index map
    const idx = msgIndexMap.get(messageId);
    if (idx === undefined) return;
    const message = get().messages[idx];
    if (!message?.toolCalls) return;

    const undoableCompleted = message.toolCalls.filter(
      (tc) => tc.status === 'success' && tc.undoable
    );
    if (undoableCompleted.length === 0) return;

    // Import editorStore and call undo N times
    import('./editorStore').then(({ useEditorStore }) => {
      const editorState = useEditorStore.getState();
      let undoneCount = 0;
      for (let i = 0; i < undoableCompleted.length; i++) {
        if (!editorState.canUndo) break;
        editorState.undo();
        undoneCount++;
      }

      if (undoneCount > 0) {
        // Mark all successful+undoable tool calls as undone (O(1) lookup)
        const toolIdsToUndo = new Set(
          undoableCompleted.slice(0, undoneCount).map((tc) => tc.id)
        );
        const currentIdx = msgIndexMap.get(messageId);
        if (currentIdx === undefined) return; // message removed while awaiting
        const msgs = get().messages.slice();
        const msg = msgs[currentIdx];
        msgs[currentIdx] = {
          ...msg,
          toolCalls: (msg.toolCalls ?? []).map((tc) =>
            toolIdsToUndo.has(tc.id)
              ? { ...tc, status: 'undone' as const }
              : tc
          ),
        };
        set({ messages: msgs });
      }
    }).catch((err: unknown) => {
      console.error('Failed to load editorStore for batch undo:', err);
    });
  },

  setShowEntityPicker: (show) => set({ showEntityPicker: show }),
  setEntityPickerFilter: (filter) => set({ entityPickerFilter: filter }),
  addEntityRef: (displayName, entityId) => {
    const refs = { ...get().pendingEntityRefs, [displayName]: entityId };
    set({ pendingEntityRefs: refs });
  },
  clearEntityRefs: () => set({ pendingEntityRefs: {} }),
  setComposerDraft: (text) => set({ composerDraft: text }),

  createConversation: (name?: string) => {
    const { messages, conversations, activeConversationId } = get();
    const now = Date.now();
    const id = `conv_${now}_${Math.random().toString(36).slice(2, 8)}`;
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank requested chat name is unset; falls back to a generated name
    const newName = name || `Chat ${conversations.length + 1}`;

    // Save current messages to the active conversation before creating new one
    let updatedConversations = [...conversations];
    if (activeConversationId) {
      updatedConversations = updatedConversations.map((c) =>
        c.id === activeConversationId
          ? { ...c, messages: messages.slice(-MAX_STORED_MESSAGES), updatedAt: now }
          : c
      );
    } else if (messages.length > 0) {
      // Auto-create conversation for existing messages
      const autoId = `conv_${now - 1}_auto`;
      const autoName = messages[0]?.content?.slice(0, 30) || 'Untitled';
      updatedConversations.push({
        id: autoId,
        name: autoName,
        messages: messages.slice(-MAX_STORED_MESSAGES),
        createdAt: now - 1,
        updatedAt: now - 1,
      });
    }

    const newConv: Conversation = {
      id,
      name: newName,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };

    // Keep within max conversations limit
    updatedConversations.push(newConv);
    if (updatedConversations.length > MAX_CONVERSATIONS) {
      updatedConversations = updatedConversations.slice(-MAX_CONVERSATIONS);
    }

    set({
      conversations: updatedConversations,
      activeConversationId: id,
      messages: [],
      error: null,
      sessionTokens: { input: 0, output: 0 },
    });

    saveConversationsToStorage(updatedConversations, id);
    return id;
  },

  switchConversation: (conversationId: string) => {
    const { messages, conversations, activeConversationId } = get();
    const now = Date.now();

    // Save current conversation first — handle null activeConversationId
    const updatedConversations = conversations.map((c) =>
      c.id === activeConversationId
        ? { ...c, messages: messages.slice(-MAX_STORED_MESSAGES), updatedAt: now }
        : c
    );

    // If there are unsaved messages with no active conversation, auto-create one
    if (!activeConversationId && messages.length > 0) {
      const autoId = `conv_${now}_auto`;
      const autoName = messages[0]?.content?.slice(0, 30) || 'Untitled';
      updatedConversations.push({
        id: autoId,
        name: autoName,
        messages: messages.slice(-MAX_STORED_MESSAGES),
        createdAt: now,
        updatedAt: now,
      });
    }

    // Load the target conversation
    const target = updatedConversations.find((c) => c.id === conversationId);
    if (!target) return;

    set({
      conversations: updatedConversations,
      activeConversationId: conversationId,
      messages: target.messages,
      error: null,
      sessionTokens: { input: 0, output: 0 },
    });

    saveConversationsToStorage(updatedConversations, conversationId);
  },

  deleteConversation: (conversationId: string) => {
    const { conversations, activeConversationId } = get();
    const updatedConversations = conversations.filter((c) => c.id !== conversationId);

    // If deleting the active conversation, switch to the latest or clear
    if (conversationId === activeConversationId) {
      const latest = updatedConversations[updatedConversations.length - 1];
      const newActiveId = latest?.id ?? null;
      set({
        conversations: updatedConversations,
        activeConversationId: newActiveId,
        messages: latest?.messages ?? [],
        error: null,
      });
      saveConversationsToStorage(updatedConversations, newActiveId);
    } else {
      set({ conversations: updatedConversations });
      saveConversationsToStorage(updatedConversations);
    }
  },

  renameConversation: (conversationId: string, name: string) => {
    const { conversations } = get();
    const updatedConversations = conversations.map((c) =>
      c.id === conversationId ? { ...c, name } : c
    );
    set({ conversations: updatedConversations });
    saveConversationsToStorage(updatedConversations);
  },

  loadConversations: () => {
    try {
      const stored = localStorage.getItem(CONVERSATIONS_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Conversation[];
        // Restore persisted active conversation, falling back to most recently updated
        const persistedId = localStorage.getItem(ACTIVE_CONVERSATION_KEY);
        const restoredId = persistedId && parsed.some((c) => c.id === persistedId)
          ? persistedId
          : [...parsed].sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null;
        const activeConv = restoredId ? parsed.find((c) => c.id === restoredId) : null;
        set({
          conversations: parsed,
          activeConversationId: restoredId,
          messages: activeConv?.messages ?? [],
        });
      }
    } catch {
      // Corrupt data
    }
  },
}));

// ---------------------------------------------------------------------------
// Keep msgIndexMap in sync with every messages array change.
// Zustand 5.x base subscribe receives (state, prevState). We compare array
// references so the rebuild only runs when messages actually changed.
// This is O(N) — no worse than the full messages.map() scans it replaces,
// but eliminates repeated O(N) scans inside each per-message operation.
// ---------------------------------------------------------------------------
useChatStore.subscribe((state, prevState) => {
  if (state.messages !== prevState.messages) {
    rebuildMsgIndex(state.messages);
  }
});

// ---------------------------------------------------------------------------
// Debounced localStorage persistence — avoids blocking the main thread when
// conversation state is updated repeatedly (e.g. during streaming).
// We keep the latest pending write args and flush them via requestIdleCallback
// (with a 2 s deadline) or setTimeout(0) as a fallback.
// ---------------------------------------------------------------------------
let _pendingSaveArgs: { conversations: Conversation[]; activeId?: string | null | undefined } | null = null;
let _saveScheduled = false;

// Per-project save debouncing — coalesces rapid saveConversation() calls so
// only the latest messages are written, using the same requestIdleCallback
// pattern as saveConversationsToStorage. Uses a Map so concurrent saves for
// different projects don't overwrite each other.
const _pendingProjectSaves = new Map<string, ChatMessage[]>();
let _projectSaveScheduled = false;

function flushProjectSave() {
  _projectSaveScheduled = false;
  if (_pendingProjectSaves.size === 0) return;
  for (const [projectId, messages] of _pendingProjectSaves) {
    try {
      localStorage.setItem(PERSISTENCE_KEY + projectId, JSON.stringify(messages));
    } catch {
      // localStorage full or unavailable
    }
  }
  _pendingProjectSaves.clear();
}

function debouncedSaveProjectConversation(projectId: string, messages: ChatMessage[]) {
  _pendingProjectSaves.set(projectId, messages);
  if (!_projectSaveScheduled) {
    _projectSaveScheduled = true;
    if (typeof requestIdleCallback !== 'undefined') {
      requestIdleCallback(flushProjectSave, { timeout: 2000 });
    } else {
      setTimeout(flushProjectSave, 0);
    }
  }
}

/** @internal Exposed for tests to flush the pending save synchronously. */
export function flushConversationSaveForTesting() {
  flushConversationSave();
  flushProjectSave();
}

function flushConversationSave() {
  _saveScheduled = false;
  if (!_pendingSaveArgs) return;
  const { conversations, activeId } = _pendingSaveArgs;
  _pendingSaveArgs = null;
  try {
    const toStore = conversations.map((c) => ({
      ...c,
      messages: c.messages.slice(-MAX_STORED_MESSAGES),
    }));
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(toStore));
    if (activeId !== undefined) {
      if (activeId) {
        localStorage.setItem(ACTIVE_CONVERSATION_KEY, activeId);
      } else {
        localStorage.removeItem(ACTIVE_CONVERSATION_KEY);
      }
    }
  } catch {
    // localStorage full or unavailable
  }
}

function saveConversationsToStorage(conversations: Conversation[], activeId?: string | null) {
  // Overwrite any previously queued write — the latest state wins.
  _pendingSaveArgs = { conversations, activeId };
  if (!_saveScheduled) {
    _saveScheduled = true;
    if (typeof requestIdleCallback !== 'undefined') {
      requestIdleCallback(flushConversationSave, { timeout: 2000 });
    } else {
      setTimeout(flushConversationSave, 0);
    }
  }
}

// Flush pending saves on page unload to prevent data loss.
// Uses 'pagehide' (fires reliably on mobile + desktop) over 'beforeunload'.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    flushConversationSave();
    flushProjectSave();
  });
}

/** Convert ChatMessages to Anthropic API format */
function buildApiMessages(messages: ChatMessage[]): { role: string; content: unknown }[] {
  return messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.role === 'user' && m.images && m.images.length > 0) {
        return {
          role: m.role as 'user',
          content: [
            ...m.images.map((img) => ({
              type: 'image' as const,
              source: {
                type: 'base64' as const,
                media_type: 'image/png' as const,
                data: img.replace(/^data:image\/\w+;base64,/, ''),
              },
            })),
            { type: 'text' as const, text: m.content },
          ],
        };
      }
      return { role: m.role as 'user' | 'assistant', content: m.content };
    });
}

// System prompt + tools overhead estimate (tokens)
const SYSTEM_OVERHEAD_TOKENS = 6000;
// Max context window tokens, aligned with /api/chat MAX_INPUT_CHARS (600k chars ≈ 150k tokens)
const MAX_CONTEXT_TOKENS = 150000;

/**
 * Build API messages with context window truncation.
 * Drops oldest messages to fit within budget and inserts a
 * "[Earlier conversation summarized]" marker when messages are dropped.
 *
 * The input comes from buildApiMessages, which emits plain text (plus image
 * blocks for user uploads). tool_use/tool_result turns exist only inside the
 * per-turn agent loop (appendToolTurn) and never reach this function, so there
 * are no block pairs to keep together here.
 */
export function buildTruncatedApiMessages(
  messages: ChatMessage[],
  maxTokens: number = MAX_CONTEXT_TOKENS,
  systemOverhead: number = SYSTEM_OVERHEAD_TOKENS
): { role: string; content: unknown }[] {
  const allApiMessages = buildApiMessages(messages);
  const budget = maxTokens - systemOverhead;

  if (budget <= 0) return allApiMessages.slice(-2);

  // Estimate tokens for each message
  const tokenCounts: number[] = allApiMessages.map((m) =>
    estimateMessageTokens(m)
  );

  const totalTokens = tokenCounts.reduce((a: number, b: number) => a + b, 0);

  // If everything fits, return as-is
  if (totalTokens <= budget) return allApiMessages;

  // Drop oldest messages from the front until we fit.
  // Always keep the last message (the current user message).
  let droppedCount = 0;
  let droppedTokens = 0;
  let currentTokens = totalTokens;
  let i = 0;
  while (currentTokens > budget && i < allApiMessages.length - 1) {
    currentTokens -= tokenCounts[i];
    droppedTokens += tokenCounts[i];
    droppedCount += 1;
    i += 1;
  }

  if (droppedCount === 0) return allApiMessages;

  // Build result with summary marker
  const remaining = allApiMessages.slice(i);
  const summaryContent = `[Earlier conversation summarized: ${droppedCount} messages (~${droppedTokens} tokens) were truncated to fit context window]`;

  if (remaining.length > 0 && remaining[0].role === 'assistant') {
    // First remaining is assistant — insert a user summary before it to maintain alternation
    return [
      { role: 'user' as const, content: summaryContent },
      ...remaining,
    ];
  }

  if (remaining.length > 0 && remaining[0].role === 'user') {
    // First remaining is user — merge summary into it to avoid two consecutive user messages
    let mergedContent: typeof remaining[0]['content'];
    if (typeof remaining[0].content === 'string') {
      mergedContent = `${summaryContent}\n\n${remaining[0].content}`;
    } else if (Array.isArray(remaining[0].content)) {
      // Content is an array (e.g., text + image blocks) — prepend summary as a text block
      mergedContent = [
        { type: 'text' as const, text: summaryContent },
        ...(remaining[0].content as Array<Record<string, unknown>>),
      ];
    } else {
      mergedContent = remaining[0].content;
    }
    const merged = { ...remaining[0], content: mergedContent };
    return [merged, ...remaining.slice(1)];
  }

  // Fallback: just prepend the summary as a user message
  return [{ role: 'user' as const, content: summaryContent }, ...remaining];
}
