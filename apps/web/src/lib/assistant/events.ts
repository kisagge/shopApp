import { z } from 'zod';
import { assistantCardSchema } from './cards';

/**
 * 도우미가 화면에 흘리는 이벤트. SSE 의 `data:` 한 줄에 JSON 하나.
 *
 * 서버(라우트)와 화면(패널)이 같이 쓴다 — `server-only` 를 걸지 않는다.
 */

export const NOTICE_KEYS = [
  'assistant.notice.truncated', 'assistant.notice.timeUp', 'assistant.notice.refused', 'assistant.notice.roundsUp',
  'assistant.notice.dailyLimit',
] as const;

export const assistantEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), delta: z.string() }),
  z.object({ type: z.literal('tool-start'), tool: z.string(), progressKey: z.string() }),
  z.object({ type: z.literal('tool-end'), tool: z.string(), ok: z.boolean() }),
  z.object({ type: z.literal('card'), card: assistantCardSchema }),
  z.object({ type: z.literal('notice'), key: z.enum(NOTICE_KEYS) }),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string(), retryable: z.boolean() }),
  z.object({ type: z.literal('done') }),
]);
export type AssistantEvent = z.infer<typeof assistantEventSchema>;

export function encodeEvent(event: AssistantEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/**
 * 조각을 받아 완성된 이벤트를 돌려주는 디코더.
 *
 * **네트워크는 줄을 마음대로 자른다.** 이벤트는 빈 줄(`\n\n`)로 끝나므로, 그 앞까지만 풀고 나머지는
 * 들고 있다가 다음 조각에 이어 붙인다. 모양이 틀린 줄은 버린다 — 하나 때문에 뒤의 이벤트를 잃지 않는다.
 */
export function createEventDecoder(): (chunk: string) => AssistantEvent[] {
  let buffer = '';
  return (chunk) => {
    buffer += chunk;
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    const events: AssistantEvent[] = [];
    for (const block of blocks) {
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        const parsed = assistantEventSchema.safeParse(JSON.parse(data));
        if (parsed.success) events.push(parsed.data);
      } catch {
        // JSON 이 아니다 — 버린다
      }
    }
    return events;
  };
}
