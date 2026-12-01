CREATE TYPE "WalletRechargeStatus" AS ENUM ('CREATED', 'PAID', 'FAILED');

CREATE TABLE "WalletRecharge" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "createdById" TEXT,
  "status" "WalletRechargeStatus" NOT NULL DEFAULT 'CREATED',
  "amountInr" DECIMAL(12,2) NOT NULL,
  "gstInr" DECIMAL(12,2) NOT NULL,
  "totalInr" DECIMAL(12,2) NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'RAZORPAY',
  "providerOrderId" TEXT NOT NULL,
  "providerPaymentId" TEXT,
  "failureReason" TEXT,
  "walletEntryId" TEXT,
  "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WalletRecharge_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WalletRecharge_providerOrderId_key" ON "WalletRecharge"("providerOrderId");
CREATE UNIQUE INDEX "WalletRecharge_providerPaymentId_key" ON "WalletRecharge"("providerPaymentId");
CREATE UNIQUE INDEX "WalletRecharge_walletEntryId_key" ON "WalletRecharge"("walletEntryId");
CREATE INDEX "WalletRecharge_workspaceId_createdAt_idx" ON "WalletRecharge"("workspaceId", "createdAt");

ALTER TABLE "WalletRecharge" ADD CONSTRAINT "WalletRecharge_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletRecharge" ADD CONSTRAINT "WalletRecharge_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
