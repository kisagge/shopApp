-- CreateIndex
CREATE INDEX "ai_call_logs_kind_targetId_createdAt_idx" ON "ai_call_logs"("kind", "targetId", "createdAt");
