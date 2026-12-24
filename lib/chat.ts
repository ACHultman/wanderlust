import type {
  FunctionTool,
  ResponseCreateParamsStreaming,
  ResponseFunctionToolCall,
  ResponseInput,
  ResponseStreamEvent,
} from 'openai/resources/responses/responses';
import type { ChatEvent } from './chat-events';
import { INSTRUCTIONS } from './instructions';
import { mapToolNames, mapTools, runMapTool, toolParameters } from './map-tools';

export const DEFAULT_MODEL = 'gpt-6-luna';

/** How many times the model may call tools and be called back within one user turn. */
export const MAX_TOOL_ROUNDS = 5;

/** The map tools as Responses API function tools. */
export const openaiTools: FunctionTool[] = mapToolNames.map((name) => ({
  type: 'function',
  name,
  description: mapTools[name].description,
  parameters: toolParameters(name),
  strict: true,
}));

/** `client.responses.create` with `stream: true`, narrowed so tests can fake it. */
export type CreateResponseStream = (
  params: ResponseCreateParamsStreaming,
  options?: { signal?: AbortSignal }
) => Promise<AsyncIterable<ResponseStreamEvent>>;

export type RunChatTurnOptions = {
  createStream: CreateResponseStream;
  message: string;
  previousResponseId?: string | null;
  model?: string;
  signal?: AbortSignal;
  emit: (event: ChatEvent) => void;
};

/**
 * Runs one user turn against the Responses API.
 *
 * Streams the model's text out through `emit` as it arrives. When the model calls a
 * map tool, runs it, emits the resulting map action, and sends the tool output back
 * in a follow-up request chained with `previous_response_id`, until the model answers
 * without calling tools.
 *
 * Returns the id of the last response that left no tool call unanswered. That is the
 * id the next turn can safely chain from; the API rejects a `previous_response_id`
 * whose function calls never got an output.
 */
export async function runChatTurn({
  createStream,
  message,
  previousResponseId = null,
  model = DEFAULT_MODEL,
  signal,
  emit,
}: RunChatTurnOptions): Promise<string | null> {
  let chainFrom = previousResponseId;
  let input: ResponseInput = [{ role: 'user', content: message }];
  let wroteText = false;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    const stream = await createStream(
      {
        model,
        instructions: INSTRUCTIONS,
        input,
        tools: openaiTools,
        // On the last allowed round the model has to answer in text.
        tool_choice: round === MAX_TOOL_ROUNDS ? 'none' : 'auto',
        previous_response_id: chainFrom,
        stream: true,
      },
      { signal }
    );

    const calls: ResponseFunctionToolCall[] = [];
    let responseId: string | null = null;
    let roundWroteText = false;

    for await (const event of stream) {
      switch (event.type) {
        case 'response.output_text.delta':
        case 'response.refusal.delta':
          if (event.delta) {
            // Text from a later round starts on its own paragraph.
            const separator = wroteText && !roundWroteText ? '\n\n' : '';
            emit({ type: 'text', delta: separator + event.delta });
            wroteText = true;
            roundWroteText = true;
          }
          break;
        case 'response.output_item.done':
          if (event.item.type === 'function_call') {
            calls.push(event.item);
          }
          break;
        case 'response.completed':
          responseId = event.response.id;
          break;
        case 'response.incomplete':
          // Ran out of output tokens (or similar). Keep what was streamed and stop;
          // any tool calls in a cut-off response are not trustworthy.
          return previousResponseId;
        case 'response.failed':
          throw new Error(
            `Response failed: ${event.response.error?.message ?? 'no error message given'}`
          );
        case 'error':
          throw new Error(`Stream error: ${event.message}`);
        default:
          break;
      }
    }

    if (!responseId) {
      throw new Error('Stream ended without a response.completed event');
    }

    if (calls.length === 0) {
      return responseId;
    }

    input = calls.map((call) => {
      const result = runMapTool(call.name, parseArguments(call.arguments));
      if (result.ok) {
        emit({ type: 'map', action: result.action });
      }
      return { type: 'function_call_output', call_id: call.call_id, output: result.output };
    });
    chainFrom = responseId;
  }

  // Only reachable if the model called a tool despite `tool_choice: 'none'`.
  return previousResponseId;
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
