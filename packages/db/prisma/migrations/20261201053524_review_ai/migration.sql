-- CreateTable
CREATE TABLE "review_digests" (
    "productId" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "sourceReviewCount" INTEGER NOT NULL,
    "inputReviewIds" TEXT[],
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL,
    "lastError" TEXT,
    "lastAttemptAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "review_digests_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "review_verdicts" (
    "reviewId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "label" TEXT,
    "evidence" TEXT,
    "reason" TEXT,
    "reviewEditedAt" TIMESTAMP(3),
    "model" TEXT,
    "promptVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "review_verdicts_pkey" PRIMARY KEY ("reviewId")
);

-- CreateTable
CREATE TABLE "ai_call_logs" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_call_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "review_verdicts_label_idx" ON "review_verdicts"("label");

-- CreateIndex
CREATE INDEX "review_verdicts_status_idx" ON "review_verdicts"("status");

-- CreateIndex
CREATE INDEX "ai_call_logs_createdAt_idx" ON "ai_call_logs"("createdAt");

-- AddForeignKey
ALTER TABLE "review_digests" ADD CONSTRAINT "review_digests_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_verdicts" ADD CONSTRAINT "review_verdicts_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "reviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;
