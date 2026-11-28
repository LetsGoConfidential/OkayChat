CREATE TYPE "WalletEntryType" AS ENUM ('RECHARGE', 'MESSAGE_CHARGE', 'REFUND', 'ADJUSTMENT');

CREATE TABLE "Wallet" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'INR',
  "balanceInr" DECIMAL(12,4) NOT NULL DEFAULT 0,
  "lowBalanceThresholdInr" DECIMAL(12,4) NOT NULL DEFAULT 100,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WalletEntry" (
  "id" TEXT NOT NULL,
  "walletId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "type" "WalletEntryType" NOT NULL,
  "amountInr" DECIMAL(12,4) NOT NULL,
  "balanceAfterInr" DECIMAL(12,4) NOT NULL,
  "messageId" TEXT,
  "pricingCategory" TEXT,
  "reference" TEXT,
  "note" TEXT,
  "actorId" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WalletEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RateCard" (
  "id" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "country" TEXT NOT NULL DEFAULT 'IN',
  "priceInr" DECIMAL(10,4) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RateCard_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Wallet_workspaceId_key" ON "Wallet"("workspaceId");
CREATE UNIQUE INDEX "WalletEntry_messageId_key" ON "WalletEntry"("messageId");
CREATE INDEX "WalletEntry_workspaceId_createdAt_idx" ON "WalletEntry"("workspaceId", "createdAt");
CREATE INDEX "WalletEntry_walletId_createdAt_idx" ON "WalletEntry"("walletId", "createdAt");
CREATE UNIQUE INDEX "RateCard_category_country_key" ON "RateCard"("category", "country");

ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Every existing workspace starts with an empty prepaid wallet.
INSERT INTO "Wallet" ("id", "workspaceId", "updatedAt")
SELECT md5("id" || ':wallet'), "id", CURRENT_TIMESTAMP
FROM "Workspace";

-- Draft OkayChat sell rates for Indian recipients (INR per delivered message, before GST).
-- Platform admins can change these through the API; review them against the BSP rate before launch.
INSERT INTO "RateCard" ("id", "category", "country", "priceInr", "updatedAt") VALUES
  (md5('rate:MARKETING:IN'), 'MARKETING', 'IN', 1.0500, CURRENT_TIMESTAMP),
  (md5('rate:UTILITY:IN'), 'UTILITY', 'IN', 0.1600, CURRENT_TIMESTAMP),
  (md5('rate:AUTHENTICATION:IN'), 'AUTHENTICATION', 'IN', 0.1600, CURRENT_TIMESTAMP),
  (md5('rate:SERVICE:IN'), 'SERVICE', 'IN', 0.1600, CURRENT_TIMESTAMP);
