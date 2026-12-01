import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getActor } from '@shop/auth/session';
import { assertPermission, ForbiddenError } from '@shop/core';
import { AiNotConfiguredError } from '~/lib/ai/client';
import { recordAudit } from '~/lib/audit';
import { invalidForm, invalidJson, localizedMessage, unauthorized } from '~/lib/api/respond';
import { RUN_LIMITS, runReviewAi } from '~/lib/review-ai/run';

/** 시연용 즉시 실행. 한도와 시한을 작게 잡는다 — 사람이 응답을 기다린다 */
export const maxDuration = 60;

const bodySchema = z.object({ productId: z.string().min(1).optional() });

/**
 * 리뷰 AI 를 지금 돌린다. **운영진만** — 가맹점도 review:read 를 갖고 있지만, 이 일은
 * 모든 가맹점의 리뷰를 판정하고 플랫폼의 돈을 쓴다.
 *
 * 상품 하나를 주면 그 상품의 판정과 요약만 다시 한다. 시연할 때 기다리지 않고 보여 주려는 것이다.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const actor = await getActor(request.headers);
  if (!actor) return await unauthorized();

  try {
    assertPermission(actor, 'review:moderate');
  } catch (error) {
    if (error instanceof ForbiddenError) {
      return NextResponse.json({ code: 'FORBIDDEN', message: await localizedMessage(error) }, { status: 403 });
    }
    throw error;
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return await invalidJson();
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return await invalidForm();
  const { productId } = parsed.data;

  try {
    const report = await runReviewAi({ ...RUN_LIMITS.manual, ...(productId ? { productId } : {}) });
    await recordAudit({
      actor, action: 'review-ai.run', targetType: 'review', targetId: productId ?? 'review-ai', after: report, request,
    });
    return NextResponse.json(report);
  } catch (error) {
    if (error instanceof AiNotConfiguredError) {
      return NextResponse.json({ code: error.code, message: error.message }, { status: error.status });
    }
    throw error;
  }
}
